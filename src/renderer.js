/**
 * src/renderer.js — WebGL2 Renderer, Split Static/Dynamic Texel-Snapped Shadows,
 * Optional Half-Res Planar Ocean Reflection & 8-Pass Pipeline Orchestrator.
 *
 * ZERO per-frame allocations; locks pixelRatio = 1, antialias = false,
 * toneMapping = NoToneMapping, outputColorSpace = SRGBColorSpace.
 */

import * as THREE from 'three';
import { createPerfMonitor } from './perf.js';
import { createPostProcess } from './postprocess.js';

const STATIC_SHADOW_SIZE = 2048;
const STATIC_SHADOW_EXTENT = 112;
const STATIC_SHADOW_NEAR = 1;
const STATIC_SHADOW_FAR = 280;
const STATIC_SHADOW_DIST = 140;

const DYNAMIC_SHADOW_SIZE = 1024;
const DYNAMIC_SHADOW_HALF = 22;
const DYNAMIC_SHADOW_TEXEL = (DYNAMIC_SHADOW_HALF * 2) / DYNAMIC_SHADOW_SIZE;
const DYNAMIC_SHADOW_DIST = 62;

const LOOK_LIGHT_INTENSITY = {
  golden: 2.15,
  azure: 2.35,
  aurora: 1.05,
};

function normalizePresetId(id) {
  if (id === 'golden' || id === 'sunset') return 'golden';
  if (id === 'azure' || id === 'daylight') return 'azure';
  if (id === 'aurora' || id === 'starlight') return 'aurora';
  return 'golden';
}

function createDummyDepthFallback() {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });

  // Ironclad renderer configuration
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = true;
  // Disable per-render autoReset so multi-pass draws accumulate true total draw calls & triangles
  renderer.info.autoReset = false;

  let viewportWidth = Math.max(
    1,
    typeof window !== 'undefined' ? window.innerWidth : (canvas && canvas.clientWidth) || 1280
  );
  let viewportHeight = Math.max(
    1,
    typeof window !== 'undefined' ? window.innerHeight : (canvas && canvas.clientHeight) || 720
  );

  // -------------------------------------------------------------------------
  // Split Shadow System: 1) Static 2048x2048 Archipelago Shadow Map
  // -------------------------------------------------------------------------
  const staticShadowCam = new THREE.OrthographicCamera(
    -STATIC_SHADOW_EXTENT,
    STATIC_SHADOW_EXTENT,
    STATIC_SHADOW_EXTENT,
    -STATIC_SHADOW_EXTENT,
    STATIC_SHADOW_NEAR,
    STATIC_SHADOW_FAR
  );

  const staticShadowDepthTex = new THREE.DepthTexture(
    STATIC_SHADOW_SIZE,
    STATIC_SHADOW_SIZE,
    THREE.UnsignedIntType
  );
  staticShadowDepthTex.format = THREE.DepthFormat;
  staticShadowDepthTex.minFilter = THREE.NearestFilter;
  staticShadowDepthTex.magFilter = THREE.NearestFilter;
  staticShadowDepthTex.generateMipmaps = false;

  const staticShadowRT = new THREE.WebGLRenderTarget(STATIC_SHADOW_SIZE, STATIC_SHADOW_SIZE, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture: staticShadowDepthTex,
    generateMipmaps: false,
  });

  const dummyShadowTex = createDummyDepthFallback();

  const staticDepthMaterial = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2.0,
    polygonOffsetUnits: 2.0,
    fog: false,
  });

  // -------------------------------------------------------------------------
  // Split Shadow System: 2) Dynamic 1024x1024 Texel-Snapped Hero Sun Light
  // -------------------------------------------------------------------------
  const dynamicSunLight = new THREE.DirectionalLight(0xffdfa8, LOOK_LIGHT_INTENSITY.golden);
  dynamicSunLight.name = 'SkycrestDynamicSunLight';
  dynamicSunLight.castShadow = true;
  dynamicSunLight.shadow.mapSize.set(DYNAMIC_SHADOW_SIZE, DYNAMIC_SHADOW_SIZE);
  dynamicSunLight.shadow.camera.left = -DYNAMIC_SHADOW_HALF;
  dynamicSunLight.shadow.camera.right = DYNAMIC_SHADOW_HALF;
  dynamicSunLight.shadow.camera.top = DYNAMIC_SHADOW_HALF;
  dynamicSunLight.shadow.camera.bottom = -DYNAMIC_SHADOW_HALF;
  dynamicSunLight.shadow.camera.near = 1;
  dynamicSunLight.shadow.camera.far = 140;
  dynamicSunLight.shadow.bias = -0.00045;
  dynamicSunLight.shadow.normalBias = 0.032;
  dynamicSunLight.position.set(34, 24, -46);
  dynamicSunLight.target.position.set(0, 0, 0);

  // -------------------------------------------------------------------------
  // Shared Stable Shadow & Atmosphere Uniforms Reference
  // -------------------------------------------------------------------------
  const shadowUniforms = {
    uStaticShadowMap: { value: staticShadowRT.depthTexture },
    uStaticShadowMatrix: { value: new THREE.Matrix4() },
    uStaticShadowTexelSize: { value: new THREE.Vector2(1 / STATIC_SHADOW_SIZE, 1 / STATIC_SHADOW_SIZE) },
    uSunDirection: { value: new THREE.Vector3(0.55, 0.36, -0.75).normalize() },
    uSunColor: { value: new THREE.Color(0xffdfa8) },
    uShadowTint: { value: new THREE.Color(0x4b568a) },
    uCloudShadowMap: { value: null },
    uCloudOffset: { value: new THREE.Vector2(0, 0) },
    uAerialColor: { value: new THREE.Color(0x889ec9) },
    uAerialDensity: { value: 0.0042 },
  };

  // -------------------------------------------------------------------------
  // Optional Half-Res Planar Ocean Reflection Rig (zero per-frame allocs)
  // -------------------------------------------------------------------------
  let planarReflRT = new THREE.WebGLRenderTarget(320, 180, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  const reflCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 900);
  const _waterClipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.05);
  const _waterClipPlanes = [_waterClipPlane];
  const _emptyClipPlanes = [];
  const _planarResult = { texture: planarReflRT.texture, active: false };

  // Pre-allocated scratch math objects (strictly zero per-frame allocations)
  const _biasMatrix = new THREE.Matrix4().set(
    0.5, 0.0, 0.0, 0.5,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );
  const _sunDir = new THREE.Vector3();
  const _projSunDir = new THREE.Vector3();
  const _worldUpY = new THREE.Vector3(0, 1, 0);
  const _worldUpX = new THREE.Vector3(1, 0, 0);
  const _lightRight = new THREE.Vector3();
  const _lightOrthoUp = new THREE.Vector3();
  const _snappedTarget = new THREE.Vector3();
  const _targetVec = new THREE.Vector3();
  const _staticCenter = new THREE.Vector3(0, 12, 0);
  const _camForward = new THREE.Vector3();
  const _camUp = new THREE.Vector3();
  const _reflPos = new THREE.Vector3();
  const _reflForward = new THREE.Vector3();
  const _reflUp = new THREE.Vector3();
  const _reflTarget = new THREE.Vector3();

  // Pre-allocated scratch arrays for static shadow bake traversal
  const _bakeStack = [];
  const _hiddenObjects = [];
  const _swappedMeshes = [];
  const _swappedMaterials = [];

  // -------------------------------------------------------------------------
  // Perf Monitor & 8-Pass Post-Processing Initialization
  // -------------------------------------------------------------------------
  let postprocess = null;

  function resizePlanarTarget(w, h, scale) {
    const rw = Math.max(64, Math.round(w * scale) >> 1);
    const rh = Math.max(64, Math.round(h * scale) >> 1);
    if (planarReflRT.width !== rw || planarReflRT.height !== rh) {
      planarReflRT.setSize(rw, rh);
    }
    _planarResult.texture = planarReflRT.texture;
  }

  function handleScaleChange(newScale) {
    if (postprocess) {
      postprocess.resize(viewportWidth, viewportHeight, newScale);
    }
    resizePlanarTarget(viewportWidth, viewportHeight, newScale);
  }

  const perf = createPerfMonitor({ onScaleChange: handleScaleChange });
  postprocess = createPostProcess(renderer, perf);
  perf.setCapabilitiesInfo(postprocess.getCapabilities());

  function resize(w, h) {
    viewportWidth = Math.max(1, Math.floor(w));
    viewportHeight = Math.max(1, Math.floor(h));
    renderer.setPixelRatio(1);
    renderer.setSize(viewportWidth, viewportHeight, false);
    const scale = perf.getScale();
    postprocess.resize(viewportWidth, viewportHeight, scale);
    resizePlanarTarget(viewportWidth, viewportHeight, scale);
  }

  resize(viewportWidth, viewportHeight);

  // -------------------------------------------------------------------------
  // Static Archipelago Shadow Map Bake (called ONCE at boot & on sun angle change)
  // -------------------------------------------------------------------------
  function ensureDynamicLightInScene(scene) {
    if (!scene) return;
    if (!dynamicSunLight.parent) {
      scene.add(dynamicSunLight);
    }
    if (!dynamicSunLight.target.parent) {
      scene.add(dynamicSunLight.target);
    }
  }

  function bakeStaticShadow(scene, sunDirection, heroGroup = null) {
    if (!scene) return;
    ensureDynamicLightInScene(scene);

    if (sunDirection) {
      _sunDir.copy(sunDirection).normalize();
      shadowUniforms.uSunDirection.value.copy(_sunDir);
    } else {
      _sunDir.copy(shadowUniforms.uSunDirection.value).normalize();
    }

    // Ensure minimum elevation so shadows remain well-conditioned near horizon
    _projSunDir.copy(_sunDir);
    if (_projSunDir.y < 0.16) {
      _projSunDir.y = 0.16;
      _projSunDir.normalize();
    }

    staticShadowCam.position.copy(_staticCenter).addScaledVector(_projSunDir, STATIC_SHADOW_DIST);
    staticShadowCam.up.copy(Math.abs(_projSunDir.y) > 0.98 ? _worldUpX : _worldUpY);
    staticShadowCam.lookAt(_staticCenter);
    staticShadowCam.updateMatrixWorld(true);
    staticShadowCam.updateProjectionMatrix();

    // uStaticShadowMatrix = biasMatrix * proj * view
    shadowUniforms.uStaticShadowMatrix.value
      .copy(_biasMatrix)
      .multiply(staticShadowCam.projectionMatrix)
      .multiply(staticShadowCam.matrixWorldInverse);

    // Hide heroGroup and non-shadow-casting objects, swap materials & unbind staticShadowTex
    // to guarantee ZERO WebGL2 framebuffer-texture feedback loops!
    const prevHeroVisible = heroGroup ? heroGroup.visible : true;
    const prevShadowEnabled = renderer.shadowMap.enabled;
    const prevBackground = scene.background;
    const prevAutoClear = renderer.autoClear;
    const prevTarget = renderer.getRenderTarget();

    if (heroGroup) {
      heroGroup.visible = false;
    }

    _bakeStack.length = 0;
    _hiddenObjects.length = 0;
    _swappedMeshes.length = 0;
    _swappedMaterials.length = 0;

    _bakeStack.push(scene);
    while (_bakeStack.length > 0) {
      const obj = _bakeStack.pop();
      if (!obj || !obj.visible) continue;
      if (obj === heroGroup) continue;

      if (obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) {
        if (!obj.castShadow) {
          _hiddenObjects.push(obj);
          obj.visible = false;
        } else if (obj.isMesh) {
          _swappedMeshes.push(obj);
          _swappedMaterials.push(obj.material);
          obj.material = obj.customDepthMaterial || staticDepthMaterial;
        }
      }

      const children = obj.children;
      for (let i = 0; i < children.length; i += 1) {
        _bakeStack.push(children[i]);
      }
    }

    shadowUniforms.uStaticShadowMap.value = dummyShadowTex;
    renderer.shadowMap.enabled = false;
    scene.background = null;
    renderer.autoClear = true;

    try {
      renderer.setRenderTarget(staticShadowRT);
      renderer.clear(true, true, false);
      renderer.render(scene, staticShadowCam);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.shadowMap.enabled = prevShadowEnabled;
      scene.background = prevBackground;
      renderer.autoClear = prevAutoClear;

      for (let i = 0; i < _swappedMeshes.length; i += 1) {
        _swappedMeshes[i].material = _swappedMaterials[i];
      }
      for (let i = 0; i < _hiddenObjects.length; i += 1) {
        _hiddenObjects[i].visible = true;
      }
      _swappedMeshes.length = 0;
      _swappedMaterials.length = 0;
      _hiddenObjects.length = 0;

      if (heroGroup) {
        heroGroup.visible = prevHeroVisible;
      }

      shadowUniforms.uStaticShadowMap.value = staticShadowRT.depthTexture;
    }
  }

  // -------------------------------------------------------------------------
  // Dynamic Hero-Following Local Shadow with World-Space Texel Snapping
  // -------------------------------------------------------------------------
  function updateDynamicShadow(targetPos, sunDirection) {
    if (sunDirection) {
      _sunDir.copy(sunDirection).normalize();
    } else {
      _sunDir.copy(shadowUniforms.uSunDirection.value).normalize();
    }

    _projSunDir.copy(_sunDir);
    if (_projSunDir.y < 0.16) {
      _projSunDir.y = 0.16;
      _projSunDir.normalize();
    }

    if (targetPos) {
      _targetVec.set(targetPos.x || 0, targetPos.y || 0, targetPos.z || 0);
    } else {
      _targetVec.set(0, 0, 0);
    }

    // Orthonormal light-view basis matching DirectionalLight's shadow camera axes
    const refUp = Math.abs(_projSunDir.y) > 0.98 ? _worldUpX : _worldUpY;
    _lightRight.crossVectors(refUp, _projSunDir).normalize();
    _lightOrthoUp.crossVectors(_projSunDir, _lightRight).normalize();

    // Snap target in light-view XY plane to integer multiples of (44 / 1024)
    const snappedX = Math.round(_targetVec.dot(_lightRight) / DYNAMIC_SHADOW_TEXEL) * DYNAMIC_SHADOW_TEXEL;
    const snappedY = Math.round(_targetVec.dot(_lightOrthoUp) / DYNAMIC_SHADOW_TEXEL) * DYNAMIC_SHADOW_TEXEL;
    const depthZ = _targetVec.dot(_projSunDir);

    _snappedTarget
      .set(0, 0, 0)
      .addScaledVector(_lightRight, snappedX)
      .addScaledVector(_lightOrthoUp, snappedY)
      .addScaledVector(_projSunDir, depthZ);

    dynamicSunLight.target.position.copy(_snappedTarget);
    dynamicSunLight.position.copy(_snappedTarget).addScaledVector(_projSunDir, DYNAMIC_SHADOW_DIST);
    dynamicSunLight.target.updateMatrixWorld();
    dynamicSunLight.updateMatrixWorld();
  }

  function setCloudShadowMap(tex) {
    shadowUniforms.uCloudShadowMap.value = tex || null;
  }

  function setLookPreset(presetId, options = null) {
    const id = normalizePresetId(presetId);
    const immediate = Boolean(options && options.immediate);
    postprocess.setPresetGrading(id, immediate);
    dynamicSunLight.intensity = LOOK_LIGHT_INTENSITY[id] || LOOK_LIGHT_INTENSITY.golden;
    dynamicSunLight.color.copy(shadowUniforms.uSunColor.value);
  }

  // -------------------------------------------------------------------------
  // Optional Half-Res Planar Ocean Reflection Helper
  // Automatically skipped when camera.position.y > 15 or DRS scale < 0.75
  // -------------------------------------------------------------------------
  function renderPlanarReflection(scene, mainCamera, waterMesh, waterLevel = 0) {
    _planarResult.texture = planarReflRT.texture;
    if (
      !scene ||
      !mainCamera ||
      !waterMesh ||
      mainCamera.position.y > 15 ||
      mainCamera.position.y <= waterLevel + 0.15 ||
      perf.getScale() < 0.75
    ) {
      _planarResult.active = false;
      return _planarResult;
    }

    mainCamera.updateMatrixWorld();
    reflCamera.fov = mainCamera.fov;
    reflCamera.aspect = mainCamera.aspect;
    reflCamera.near = mainCamera.near;
    reflCamera.far = mainCamera.far;

    // Mirror camera position, forward, and up across horizontal plane y = waterLevel
    _reflPos.set(mainCamera.position.x, 2 * waterLevel - mainCamera.position.y, mainCamera.position.z);
    _camForward.set(0, 0, -1).applyQuaternion(mainCamera.quaternion);
    _reflForward.set(_camForward.x, -_camForward.y, _camForward.z);
    _camUp.set(0, 1, 0).applyQuaternion(mainCamera.quaternion);
    _reflUp.set(_camUp.x, -_camUp.y, _camUp.z);
    _reflTarget.copy(_reflPos).add(_reflForward);

    reflCamera.position.copy(_reflPos);
    reflCamera.up.copy(_reflUp);
    reflCamera.lookAt(_reflTarget);
    reflCamera.updateMatrixWorld(true);
    reflCamera.updateProjectionMatrix();

    const prevWaterVis = waterMesh.visible;
    const prevShadowEnabled = renderer.shadowMap.enabled;
    const prevClipPlanes = renderer.clippingPlanes;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    _waterClipPlane.constant = -waterLevel + 0.05;
    waterMesh.visible = false;
    renderer.shadowMap.enabled = false;
    renderer.clippingPlanes = _waterClipPlanes;
    renderer.autoClear = true;

    try {
      renderer.setRenderTarget(planarReflRT);
      renderer.clear(true, true, false);
      renderer.render(scene, reflCamera);
      _planarResult.active = true;
    } finally {
      renderer.setRenderTarget(prevTarget);
      waterMesh.visible = prevWaterVis;
      renderer.shadowMap.enabled = prevShadowEnabled;
      renderer.clippingPlanes = prevClipPlanes && prevClipPlanes.length > 0 ? prevClipPlanes : _emptyClipPlanes;
      renderer.autoClear = prevAutoClear;
    }

    return _planarResult;
  }

  // -------------------------------------------------------------------------
  // Main Frame Render Entry Point (supports object or positional call)
  // -------------------------------------------------------------------------
  const _renderArgs = {
    scene: null,
    camera: null,
    heroGroup: null,
    shadowUniforms,
    sunDirection: null,
    skyPresetId: null,
    dt: 0.016,
  };

  function renderFrame(sceneOrOptions, maybeCamera, maybeOpts) {
    let scene;
    let camera;
    let heroGroup = null;
    let sunDirection = null;
    let skyPresetId = null;
    let dt = 0.016;
    let motionBoost;

    if (sceneOrOptions && sceneOrOptions.isScene) {
      scene = sceneOrOptions;
      camera = maybeCamera;
      if (maybeOpts) {
        heroGroup = maybeOpts.heroGroup || null;
        sunDirection = maybeOpts.sunDirection || null;
        skyPresetId = maybeOpts.skyPresetId || null;
        if (maybeOpts.dt !== undefined) dt = maybeOpts.dt;
        motionBoost = maybeOpts.motionBoost;
      }
    } else if (sceneOrOptions) {
      scene = sceneOrOptions.scene;
      camera = sceneOrOptions.camera;
      heroGroup = sceneOrOptions.heroGroup || null;
      sunDirection = sceneOrOptions.sunDirection || null;
      skyPresetId = sceneOrOptions.skyPresetId || null;
      if (sceneOrOptions.dt !== undefined) dt = sceneOrOptions.dt;
      motionBoost = sceneOrOptions.motionBoost;
    }

    if (!scene || !camera) return;

    ensureDynamicLightInScene(scene);
    dynamicSunLight.color.copy(shadowUniforms.uSunColor.value);

    perf.beginFrame();
    renderer.info.reset();

    if (motionBoost !== undefined) {
      postprocess.setMotionBoost(motionBoost);
    }

    _renderArgs.scene = scene;
    _renderArgs.camera = camera;
    _renderArgs.heroGroup = heroGroup;
    _renderArgs.shadowUniforms = shadowUniforms;
    _renderArgs.sunDirection = sunDirection || shadowUniforms.uSunDirection.value;
    _renderArgs.skyPresetId = skyPresetId;
    _renderArgs.dt = dt;

    postprocess.render(_renderArgs);
    perf.endFrame(renderer);
  }

  function getMetrics() {
    return perf.getStats();
  }

  function setRenderScale(val) {
    return perf.setScale(val);
  }

  function dispose() {
    postprocess.dispose();
    perf.dispose();
    staticShadowDepthTex.dispose();
    staticShadowRT.dispose();
    staticDepthMaterial.dispose();
    dummyShadowTex.dispose();
    planarReflRT.dispose();
    renderer.dispose();
  }

  return {
    renderer,
    perf,
    postprocess,
    shadowUniforms,
    dynamicSunLight,
    bakeStaticShadow,
    updateDynamicShadow,
    setCloudShadowMap,
    setLookPreset,
    renderPlanarReflection,
    renderFrame,
    resize,
    getMetrics,
    setRenderScale,
    dispose,
  };
}
