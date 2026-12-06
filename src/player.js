import * as THREE from 'three';
import {
  WATER_LEVEL,
  WORLD_RADIUS,
  PLAYER_SPAWN,
  FLOATING_ISLANDS,
  TREE_CANOPY_ZONES,
  getTerrainHeight,
  getSupportHeight
} from './terrain_math.js';

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const SIGHTLINE_FRACS = Object.freeze([0.48, 0.78]);

// Movement & flight tuning constants
const WALK_SPEED = 9.8;
const SPRINT_MULTIPLIER = 1.65;
const SWIM_SPEED = 6.6;
const SWIM_SPRINT_SPEED = 9.8;

const GROUND_ACCEL = 44.0;
const GROUND_DECEL = 34.0;
const SWIM_ACCEL = 18.0;
const SWIM_DECEL = 12.0;
const AIR_ACCEL = 17.5;
const AIR_DRAG = 1.0;

const JUMP_IMPULSE = 14.0;
const SWIM_JUMP_IMPULSE = 13.0;
const GRAVITY = 31.0;
const BOOST_RISE_GRAVITY = 14.2;
const GLIDE_GRAVITY = 10.2;
const GLIDE_MAX_FALL = 2.15;
const GLIDE_DIVE_FALL = 3.55;

const GLIDE_CRUISE_SPEED = 15.2;
const GLIDE_IDLE_SPEED = 12.6;
const GLIDE_SPRINT_SPEED = 21.2;
const GLIDE_BRAKE_SPEED = 7.6;
const GLIDE_STEER_RATE = 4.4;

const AUTO_GLIDE_FALL_SPEED = -3.9;
const AUTO_GLIDE_MIN_CLEARANCE = 3.4;

const COYOTE_TIME = 0.13;
const JUMP_BUFFER_TIME = 0.13;
const STEP_DOWN_SNAP = 0.82;
const MAX_WORLD_RADIUS = WORLD_RADIUS - 4;

// Ring boost feel constants
const BOOST_DURATION = 1.4;
const BOOST_FOV_IMPULSE = 13.0;
const BASE_FOV = 56.0;
const MAX_SPEED_FOV = 68.0;
const MAX_BOOST_FOV = 75.0;

// Camera defaults (golden heroic slightly upward framing)
const FOLLOW_DISTANCE = 9.6;
const FOLLOW_GLIDE_DISTANCE = 11.8;
const FOLLOW_MIN_DISTANCE = 7.0;
const FOLLOW_MAX_DISTANCE = 16.0;
const FOLLOW_DEFAULT_PITCH = 0.06;

const ORBIT_DEFAULT_DISTANCE = 14.0;
const ORBIT_MIN_DISTANCE = 6.8;
const ORBIT_MAX_DISTANCE = 28.0;
const ORBIT_DEFAULT_PITCH = 0.21;
const ORBIT_AUTO_SPEED = 0.22;

// Pre-allocated pool sizes
const SCARF_NODES = 9; // 8 smoothly connected segments
const SCARF_SEG_LEN = 0.215;
const TRAIL_POINTS = 26;
const LEAF_POOL_SIZE = 160;
const SPRAY_POOL_SIZE = 96;
const SHOCKWAVE_POOL_SIZE = 3;
const CANOPY_COOLDOWN_SEC = 1.85;

// Species palette RGB triples (0..1) for canopy-grazing leaf/petal bursts
const SPECIES_PALETTES = Object.freeze({
  sakura: [
    1.0, 0.72, 0.82,
    1.0, 0.86, 0.91,
    0.98, 0.58, 0.72,
    1.0, 0.94, 0.92
  ],
  autumn: [
    1.0, 0.70, 0.28,
    0.93, 0.43, 0.22,
    1.0, 0.83, 0.36,
    0.88, 0.52, 0.24
  ],
  pine: [
    0.34, 0.69, 0.44,
    0.48, 0.79, 0.52,
    0.26, 0.57, 0.37,
    0.62, 0.83, 0.55
  ],
  meadow: [
    0.45, 0.82, 0.47,
    0.64, 0.88, 0.45,
    0.34, 0.74, 0.44,
    0.78, 0.92, 0.52
  ]
});

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function normalizeAngle(angle) {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function dampAngle(current, target, lambda, dt) {
  const diff = normalizeAngle(target - current);
  return current + diff * (1 - Math.exp(-lambda * dt));
}

function damp(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function computeSpawnYaw() {
  const sx = Number.isFinite(PLAYER_SPAWN?.x) ? PLAYER_SPAWN.x : 0;
  const sz = Number.isFinite(PLAYER_SPAWN?.z) ? PLAYER_SPAWN.z : 5.0;
  if (Math.hypot(sx, sz) < 0.5) {
    return Math.PI;
  }
  return Math.atan2(-sx, -sz);
}

/**
 * Bakes soft Ghibli gouache vertex AO into a geometry once at init.
 * Warm sunlit highlight on upper surfaces, cool blue-violet pigment shadow in recesses.
 */
function bakeVertexAO(geometry, opts = {}) {
  const pos = geometry.attributes.position;
  if (!pos) return geometry;
  if (!geometry.attributes.normal) {
    geometry.computeVertexNormals();
  }
  const norm = geometry.attributes.normal;
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const minY = bb ? bb.min.y : -1;
  const spanY = Math.max(1e-4, bb ? bb.max.y - bb.min.y : 2);

  const shadowStrength = opts.shadowStrength ?? 0.28;
  const bottomAO = opts.bottomAO ?? 0.22;
  const topLift = opts.topLift ?? 0.05;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const yNorm = clamp((pos.getY(i) - minY) / spanY, 0, 1);
    const ny = norm ? norm.getY(i) : 0;

    // Combine upward normal exposure and vertical position
    const skyVis = clamp(0.5 + ny * 0.5, 0, 1);
    const ao = clamp(
      1.0 - (1.0 - skyVis) * shadowStrength - (1.0 - yNorm) * bottomAO + yNorm * topLift,
      0.58,
      1.06
    );

    // Subtle cool blue-violet shadow tint vs warm sunlit highlight
    const shadowAmt = clamp(1.0 - ao, 0, 0.42);
    const warmAmt = clamp(ao - 0.92, 0, 0.14);
    colors[i * 3] = clamp(ao - shadowAmt * 0.14 + warmAmt * 0.25, 0.48, 1.08);
    colors[i * 3 + 1] = clamp(ao - shadowAmt * 0.07 + warmAmt * 0.14, 0.50, 1.06);
    colors[i * 3 + 2] = clamp(ao + shadowAmt * 0.14 - warmAmt * 0.08, 0.56, 1.06);
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function scaleGeometryUVs(geometry, sx, sy) {
  const uv = geometry.attributes.uv;
  if (!uv) return geometry;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sy);
  }
  uv.needsUpdate = true;
  return geometry;
}

function setAtlasCellUVs(geometry, col, row, cols, rows, flipY) {
  const uv = geometry.attributes.uv;
  if (!uv) return geometry;
  const padU = 0.008;
  const padV = 0.012;
  const u0 = col / cols + padU;
  const u1 = (col + 1) / cols - padU;
  const v0 = flipY ? 1 - (row + 1) / rows + padV : row / rows + padV;
  const v1 = flipY ? 1 - row / rows - padV : (row + 1) / rows - padV;
  for (let i = 0; i < uv.count; i++) {
    const ou = uv.getX(i);
    const ov = uv.getY(i);
    uv.setXY(i, u0 + ou * (u1 - u0), v0 + ov * (v1 - v0));
  }
  uv.needsUpdate = true;
  return geometry;
}

/**
 * Creates a smooth closed 3D cambered gull-wing fabric airfoil shell with scalloped
 * trailing bays and painterly vertex colors (sunlit warm cream + crimson outer trim
 * on top, cool sky-bounced warm backlit shading underneath).
 */
function createCamberedWingGeometry(side) {
  const segU = 20; // spanwise
  const segV = 8;  // chordwise
  const span = 1.94;
  const layerVerts = (segU + 1) * (segV + 1);
  const vertCount = layerVerts * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);
  const indices = [];

  for (let layer = 0; layer < 2; layer++) {
    const isBottom = layer === 1;
    const vOffset = layer * layerVerts;

    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU;
      const x = side * (0.045 + u * span);

      // Swept organic gull leading & scalloped trailing edges
      const zLead = 0.50 - 0.30 * u - 0.44 * u * u;
      const scallop = Math.abs(Math.sin(u * Math.PI * 4.0)) * (1.0 - 0.32 * u);
      const zTrail = -0.58 + 0.16 * Math.sin(u * Math.PI) - 0.25 * u - 0.085 * scallop;

      // Gentle gull-wing dihedral arch along span
      const gullY = 0.13 * Math.sin(u * Math.PI * 0.82) - 0.035 * u * u;

      for (let iv = 0; iv <= segV; iv++) {
        const v = iv / segV;
        const z = zLead + (zTrail - zLead) * v;

        // Smooth airfoil camber + real finite wing thickness tapering to crisp edges
        const chordArch = Math.sin(v * Math.PI);
        const camber = chordArch * (0.125 * (1.0 - 0.46 * u));
        const ribCrest = 0.011 * Math.cos(u * Math.PI * 8.0) * chordArch;
        const halfThick = (0.004 + 0.022 * chordArch) * (1.0 - 0.45 * u);
        const y = gullY + camber + ribCrest + (isBottom ? -halfThick : halfThick);

        const idx = vOffset + iu * (segV + 1) + iv;
        positions[idx * 3 + 0] = x;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = z;

        uvs[idx * 2 + 0] = u * 1.35;
        uvs[idx * 2 + 1] = v * 0.85;

        // Painterly cream canvas with crimson outer wingtip band & subtle rib shading
        let r = 0.99;
        let g = 0.95;
        let b = 0.86;

        if (u > 0.72) {
          const blend = clamp((u - 0.72) / 0.06, 0, 1);
          r = r * (1 - blend) + 0.86 * blend;
          g = g * (1 - blend) + 0.24 * blend;
          b = b * (1 - blend) + 0.19 * blend;
        } else if (u > 0.655 && u <= 0.695) {
          r = 0.96;
          g = 0.78;
          b = 0.39;
        }

        const ribShadow = 1.0 - 0.07 * (1.0 - Math.abs(Math.cos(u * Math.PI * 4.0))) * chordArch;
        const trailAO = 1.0 - 0.08 * v * v;
        const shade = ribShadow * trailAO * (isBottom ? 0.86 : 1.0);

        colors[idx * 3 + 0] = clamp(r * shade, 0, 1);
        colors[idx * 3 + 1] = clamp(g * shade, 0, 1);
        colors[idx * 3 + 2] = clamp(
          b * (shade + (isBottom ? 0.09 : (1 - shade) * 0.32)),
          0,
          1
        );
      }
    }
  }

  // Top & bottom wing skins (proper outward winding for both sides)
  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * (segV + 1) + iv;
      const b = (iu + 1) * (segV + 1) + iv;
      const c = iu * (segV + 1) + (iv + 1);
      const d = (iu + 1) * (segV + 1) + (iv + 1);

      const ba = layerVerts + a;
      const bb = layerVerts + b;
      const bc = layerVerts + c;
      const bd = layerVerts + d;

      if (side > 0) {
        indices.push(a, b, c, c, b, d);
        indices.push(ba, bc, bb, bc, bd, bb);
      } else {
        indices.push(a, c, b, c, d, b);
        indices.push(ba, bb, bc, bc, bb, bd);
      }
    }
  }

  // Stitch leading, trailing, and tip perimeter edges cleanly
  for (let iu = 0; iu < segU; iu++) {
    // Leading edge (iv = 0)
    const t0 = iu * (segV + 1);
    const t1 = (iu + 1) * (segV + 1);
    const b0 = layerVerts + t0;
    const b1 = layerVerts + t1;
    if (side > 0) {
      indices.push(t0, b0, t1, t1, b0, b1);
    } else {
      indices.push(t0, t1, b0, t1, b1, b0);
    }
    // Trailing edge (iv = segV)
    const tt0 = iu * (segV + 1) + segV;
    const tt1 = (iu + 1) * (segV + 1) + segV;
    const bt0 = layerVerts + tt0;
    const bt1 = layerVerts + tt1;
    if (side > 0) {
      indices.push(tt0, tt1, bt0, tt1, bt1, bt0);
    } else {
      indices.push(tt0, bt0, tt1, tt1, bt0, bt1);
    }
  }
  for (let iv = 0; iv < segV; iv++) {
    // Outer wingtip edge (iu = segU)
    const t0 = segU * (segV + 1) + iv;
    const t1 = segU * (segV + 1) + (iv + 1);
    const b0 = layerVerts + t0;
    const b1 = layerVerts + t1;
    if (side > 0) {
      indices.push(t0, b0, t1, t1, b0, b1);
    } else {
      indices.push(t0, t1, b0, t1, b1, b0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Evaluates a point on the curved wing surface for matching wooden ribs & spars.
 */
function evalWingPoint(side, u, v, yOffset = 0) {
  const span = 1.94;
  const x = side * (0.045 + u * span);
  const zLead = 0.50 - 0.30 * u - 0.44 * u * u;
  const scallop = Math.abs(Math.sin(u * Math.PI * 4.0)) * (1.0 - 0.32 * u);
  const zTrail = -0.58 + 0.16 * Math.sin(u * Math.PI) - 0.25 * u - 0.085 * scallop;
  const gullY = 0.13 * Math.sin(u * Math.PI * 0.82) - 0.035 * u * u;
  const z = zLead + (zTrail - zLead) * v;
  const chordArch = Math.sin(v * Math.PI);
  const camber = chordArch * (0.125 * (1.0 - 0.46 * u));
  const y = gullY + camber + yOffset;
  return new THREE.Vector3(x, y, z);
}

/**
 * Creates a smoothly curved aviator cap visor crescent (zero boxes).
 */
function createCurvedVisorGeometry() {
  const segU = 14;
  const segV = 4;
  const vertCount = (segU + 1) * (segV + 1);
  const positions = new Float32Array(vertCount * 3);
  const indices = [];
  let ptr = 0;

  for (let iu = 0; iu <= segU; iu++) {
    const u = iu / segU;
    const ang = (u - 0.5) * Math.PI * 0.82;
    const sinA = Math.sin(ang);
    const cosA = Math.cos(ang);
    const edgeTaper = Math.cos((u - 0.5) * Math.PI);

    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      const r = 0.22 + v * 0.115 * edgeTaper;
      const x = sinA * r;
      const z = cosA * r;
      const y = 0.095 - v * 0.042 - (1 - edgeTaper) * 0.03;
      positions[ptr++] = x;
      positions[ptr++] = y;
      positions[ptr++] = z;
    }
  }

  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * (segV + 1) + iv;
      const b = (iu + 1) * (segV + 1) + iv;
      const c = iu * (segV + 1) + (iv + 1);
      const d = (iu + 1) * (segV + 1) + (iv + 1);
      indices.push(a, c, b, c, d, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return bakeVertexAO(geo, { shadowStrength: 0.25, bottomAO: 0.15 });
}

/**
 * Fallback procedural leaf/mist canvas texture if bakedAssets.foliageAtlas isn't passed.
 */
function createFallbackAtlasTexture() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, 256, 128);

  // Cell 6 (col 2, row 1): painted leaf/petal
  ctx.save();
  ctx.translate(160, 96);
  ctx.rotate(-0.35);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(-22, 0);
  ctx.quadraticCurveTo(0, -18, 24, 0);
  ctx.quadraticCurveTo(0, 18, -22, 0);
  ctx.fill();
  ctx.restore();

  // Cell 7 (col 3, row 1): soft mist puff
  const grad = ctx.createRadialGradient(224, 96, 2, 224, 96, 28);
  grad.addColorStop(0, 'rgba(255,255,255,0.92)');
  grad.addColorStop(0.55, 'rgba(245,252,255,0.48)');
  grad.addColorStop(1, 'rgba(235,248,255,0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(224, 96, 28, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Applies bakedAssets.brushTex (centered near mid-tone parchment #8b8882)
 * as subtle centered painterly color & impasto modulation so sunlit cream cloth
 * gains authentic gouache brushwork without darkening its value.
 */
function applyPainterlyBrushMod(material, brushTex, strength = 0.36, bumpScale = 0.016) {
  if (!brushTex) return material;
  material.map = brushTex;
  material.bumpMap = brushTex;
  material.bumpScale = bumpScale;
  const isLinear = brushTex.colorSpace === THREE.NoColorSpace || !brushTex.colorSpace;
  const gain = isLinear ? '1.85' : '3.75';
  const s = strength.toFixed(3);
  material.customProgramCacheKey = () => `skyfarer-brush-mod-${s}-${gain}`;
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        vec3 brushNorm = clamp( sampledDiffuseColor.rgb * ${gain}, vec3( 0.58 ), vec3( 1.42 ) );
        diffuseColor.rgb *= mix( vec3( 1.0 ), brushNorm, ${s} );
      #endif`
    );
  };
  return material;
}

/**
 * Builds the cinema-silhouette Ghibli Skyfarer protagonist inside heroGroup.
 * Local forward is +Z, feet rest cleanly at y = 0.
 * Zero boxy primitives, smooth sculpted shading, subtle baked vertex AO throughout.
 */
function buildHeroRig(bakedAssets) {
  const heroGroup = new THREE.Group();
  heroGroup.name = 'SkyfarerHero';

  const bodyPivot = new THREE.Group();
  heroGroup.add(bodyPivot);

  const brushTex = bakedAssets?.brushTex || null;

  const enableShadows = (mesh, receive = true) => {
    mesh.castShadow = true;
    mesh.receiveShadow = receive;
    return mesh;
  };

  // Painterly Materials (brushTex applied centered via brush-mod so colors remain sunlit)
  const tunicMat = applyPainterlyBrushMod(
    new THREE.MeshStandardMaterial({
      color: 0xf6ecda,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.03
    }),
    brushTex,
    0.34,
    0.016
  );

  const mantleMat = applyPainterlyBrushMod(
    new THREE.MeshStandardMaterial({
      color: 0x296a85,
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.06
    }),
    brushTex,
    0.32,
    0.014
  );

  const trouserMat = new THREE.MeshStandardMaterial({
    color: 0x2d3e5b,
    vertexColors: true,
    roughness: 0.82,
    metalness: 0.04
  });

  const leatherMat = new THREE.MeshStandardMaterial({
    color: 0x6b3f26,
    bumpMap: brushTex,
    bumpScale: 0.016,
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.08
  });

  const darkLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x452818,
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.06
  });

  const packCanvasMat = applyPainterlyBrushMod(
    new THREE.MeshStandardMaterial({
      color: 0xb68d57,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.03
    }),
    brushTex,
    0.38,
    0.018
  );

  const bedrollMat = new THREE.MeshStandardMaterial({
    color: 0xdca55a,
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02
  });

  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xebb94d,
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.72
  });

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xf4c7a3,
    vertexColors: true,
    roughness: 0.66,
    metalness: 0.02
  });

  const hairMat = new THREE.MeshStandardMaterial({
    color: 0x4c2d1e,
    vertexColors: true,
    roughness: 0.76,
    metalness: 0.04
  });

  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0x1d1b26,
    roughness: 0.2,
    metalness: 0.1
  });

  const lensMat = new THREE.MeshStandardMaterial({
    color: 0x76efff,
    emissive: 0x219bc4,
    emissiveIntensity: 0.65,
    roughness: 0.12,
    metalness: 0.32
  });

  const scarfMat = new THREE.MeshStandardMaterial({
    color: 0xe33a2c,
    emissive: 0x5c1109,
    emissiveIntensity: 0.22,
    bumpMap: brushTex,
    bumpScale: 0.01,
    roughness: 0.66,
    metalness: 0.03,
    side: THREE.DoubleSide
  });

  const gliderSailMat = applyPainterlyBrushMod(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      emissive: 0x5c4224,
      emissiveIntensity: 0.14,
      roughness: 0.60,
      metalness: 0.04,
      side: THREE.DoubleSide
    }),
    brushTex,
    0.36,
    0.015
  );

  const sparWoodMat = new THREE.MeshStandardMaterial({
    color: 0x7d4c2a,
    vertexColors: true,
    roughness: 0.66,
    metalness: 0.12
  });

  // === LEGS (Articulated Hip + Knee + Sculpted Explorer Boots) ===
  const buildLeg = (xOffset) => {
    const hip = new THREE.Group();
    hip.position.set(xOffset, 0.74, 0);

    const thighGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.095, 0.22, 8, 14), {
      shadowStrength: 0.26,
      bottomAO: 0.18
    });
    const thigh = enableShadows(new THREE.Mesh(thighGeo, trouserMat));
    thigh.position.y = -0.17;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.35, 0);
    hip.add(knee);

    const calfGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.082, 0.18, 8, 14), {
      shadowStrength: 0.25,
      bottomAO: 0.16
    });
    const calf = enableShadows(new THREE.Mesh(calfGeo, trouserMat));
    calf.position.y = -0.13;
    knee.add(calf);

    // Sculpted cuffed leather boot via LatheGeometry + rounded toe capsule
    const bootProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.098, 0.0),
      new THREE.Vector2(0.102, 0.06),
      new THREE.Vector2(0.088, 0.14),
      new THREE.Vector2(0.096, 0.22),
      new THREE.Vector2(0.114, 0.245),
      new THREE.Vector2(0.108, 0.275),
      new THREE.Vector2(0.085, 0.275)
    ];
    const bootShaftGeo = bakeVertexAO(new THREE.LatheGeometry(bootProfile, 16), {
      shadowStrength: 0.28,
      bottomAO: 0.24
    });
    const bootShaft = enableShadows(new THREE.Mesh(bootShaftGeo, leatherMat));
    bootShaft.position.set(0, -0.39, -0.01);
    knee.add(bootShaft);

    const toeGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.078, 0.09, 8, 12), {
      shadowStrength: 0.26,
      bottomAO: 0.26
    });
    toeGeo.rotateX(Math.PI / 2);
    const toe = enableShadows(new THREE.Mesh(toeGeo, leatherMat));
    toe.position.set(0, -0.315, 0.075);
    toe.scale.set(1.06, 0.88, 1.0);
    knee.add(toe);

    const soleGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.082, 0.11, 6, 12), {
      shadowStrength: 0.3,
      bottomAO: 0.3
    });
    soleGeo.rotateX(Math.PI / 2);
    const sole = enableShadows(new THREE.Mesh(soleGeo, darkLeatherMat));
    sole.position.set(0, -0.365, 0.055);
    sole.scale.set(1.06, 0.36, 1.05);
    knee.add(sole);

    return { hip, knee };
  };

  const leftLeg = buildLeg(0.135);
  const rightLeg = buildLeg(-0.135);
  bodyPivot.add(leftLeg.hip, rightLeg.hip);

  // === TORSO / SCULPTED GHIBLI ADVENTURER COAT ===
  const torsoGroup = new THREE.Group();
  torsoGroup.position.set(0, 0.72, 0);
  bodyPivot.add(torsoGroup);

  // Sculpted flared coat/tunic via LatheGeometry
  const coatProfile = [
    new THREE.Vector2(0.0, -0.10),
    new THREE.Vector2(0.355, -0.10),
    new THREE.Vector2(0.34, 0.02),
    new THREE.Vector2(0.285, 0.15),
    new THREE.Vector2(0.245, 0.24),
    new THREE.Vector2(0.265, 0.40),
    new THREE.Vector2(0.275, 0.56),
    new THREE.Vector2(0.22, 0.65),
    new THREE.Vector2(0.13, 0.69),
    new THREE.Vector2(0.0, 0.69)
  ];
  const coatGeo = scaleGeometryUVs(
    bakeVertexAO(new THREE.LatheGeometry(coatProfile, 20), {
      shadowStrength: 0.28,
      bottomAO: 0.24,
      topLift: 0.06
    }),
    1.5,
    1.1
  );
  const coatMesh = enableShadows(new THREE.Mesh(coatGeo, tunicMat));
  coatMesh.scale.set(1.0, 1.0, 0.88);
  torsoGroup.add(coatMesh);

  // Sky-indigo shoulder mantle / capelet draped over upper chest & shoulders
  const mantleProfile = [
    new THREE.Vector2(0.33, 0.42),
    new THREE.Vector2(0.34, 0.47),
    new THREE.Vector2(0.31, 0.56),
    new THREE.Vector2(0.255, 0.635),
    new THREE.Vector2(0.16, 0.675),
    new THREE.Vector2(0.13, 0.675)
  ];
  const mantleGeo = scaleGeometryUVs(
    bakeVertexAO(new THREE.LatheGeometry(mantleProfile, 20), {
      shadowStrength: 0.3,
      bottomAO: 0.22,
      topLift: 0.07
    }),
    1.6,
    0.8
  );
  const mantleMesh = enableShadows(new THREE.Mesh(mantleGeo, mantleMat));
  mantleMesh.scale.set(1.04, 1.0, 0.92);
  torsoGroup.add(mantleMesh);

  // Sculpted waist belt & crimson-trimmed adventurer sash
  const beltGeo = bakeVertexAO(new THREE.TorusGeometry(0.252, 0.048, 10, 22), {
    shadowStrength: 0.3,
    bottomAO: 0.2
  });
  beltGeo.rotateX(Math.PI / 2);
  const beltMesh = enableShadows(new THREE.Mesh(beltGeo, leatherMat));
  beltMesh.position.y = 0.22;
  beltMesh.scale.set(1.0, 1.12, 0.88);
  torsoGroup.add(beltMesh);

  // Rounded hammered brass buckle
  const buckleGeo = bakeVertexAO(new THREE.TorusGeometry(0.052, 0.017, 8, 16), {
    shadowStrength: 0.2
  });
  const buckle = enableShadows(new THREE.Mesh(buckleGeo, goldMat));
  buckle.position.set(0, 0.22, 0.245);
  torsoGroup.add(buckle);

  const bucklePin = enableShadows(
    new THREE.Mesh(bakeVertexAO(new THREE.SphereGeometry(0.025, 10, 8)), goldMat)
  );
  bucklePin.position.set(0, 0.22, 0.255);
  torsoGroup.add(bucklePin);

  // Hip leather compass pouch (organic rounded capsule)
  const pouchGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.062, 0.06, 8, 12), {
    shadowStrength: 0.28,
    bottomAO: 0.22
  });
  const pouch = enableShadows(new THREE.Mesh(pouchGeo, leatherMat));
  pouch.position.set(-0.25, 0.16, 0.06);
  pouch.rotation.z = 0.18;
  torsoGroup.add(pouch);

  // Brass chest skyfarer medallion
  const badgeGeo = bakeVertexAO(new THREE.SphereGeometry(0.048, 14, 10), {
    shadowStrength: 0.18
  });
  const chestBadge = enableShadows(new THREE.Mesh(badgeGeo, goldMat));
  chestBadge.position.set(0, 0.50, 0.268);
  chestBadge.scale.set(1.0, 1.15, 0.35);
  torsoGroup.add(chestBadge);

  // === ROUNDED TRAVEL BACKPACK + BEDROLL (ZERO BOXES) ===
  const packGroup = new THREE.Group();
  packGroup.position.set(0, 0.40, -0.265);
  torsoGroup.add(packGroup);

  const packBodyGeo = scaleGeometryUVs(
    bakeVertexAO(new THREE.SphereGeometry(0.215, 18, 14), {
      shadowStrength: 0.32,
      bottomAO: 0.26
    }),
    1.2,
    1.2
  );
  const packBody = enableShadows(new THREE.Mesh(packBodyGeo, packCanvasMat));
  packBody.scale.set(0.95, 1.15, 0.64);
  packGroup.add(packBody);

  // Rounded leather flap hood on backpack
  const flapGeo = bakeVertexAO(
    new THREE.SphereGeometry(0.205, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.52),
    { shadowStrength: 0.25 }
  );
  const packFlap = enableShadows(new THREE.Mesh(flapGeo, leatherMat));
  packFlap.position.set(0, 0.055, -0.01);
  packFlap.scale.set(0.97, 0.92, 0.66);
  packGroup.add(packFlap);

  // Rolled traveler bedroll perched atop the backpack
  const bedrollGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.072, 0.25, 8, 14), {
    shadowStrength: 0.28,
    bottomAO: 0.2
  });
  bedrollGeo.rotateZ(Math.PI / 2);
  const bedroll = enableShadows(new THREE.Mesh(bedrollGeo, bedrollMat));
  bedroll.position.set(0, 0.24, 0.01);
  packGroup.add(bedroll);

  // Leather straps around bedroll & pack clasp
  for (const bx of [-0.095, 0.095]) {
    const strapRing = enableShadows(
      new THREE.Mesh(
        bakeVertexAO(new THREE.TorusGeometry(0.076, 0.013, 8, 14)),
        leatherMat
      )
    );
    strapRing.rotation.y = Math.PI / 2;
    strapRing.position.set(bx, 0.24, 0.01);
    packGroup.add(strapRing);
  }
  const packClasp = enableShadows(
    new THREE.Mesh(bakeVertexAO(new THREE.TorusGeometry(0.036, 0.012, 8, 12)), goldMat)
  );
  packClasp.position.set(0, 0.03, -0.145);
  packGroup.add(packClasp);

  // === ARTICULATED ARMS (Shoulder + Elbow + Aviator Gloves) ===
  const buildArm = (xOffset) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(xOffset, 1.30, 0.01);

    const puffGeo = bakeVertexAO(new THREE.SphereGeometry(0.105, 14, 12), {
      shadowStrength: 0.24
    });
    const puff = enableShadows(new THREE.Mesh(puffGeo, mantleMat));
    puff.scale.set(0.95, 1.0, 0.95);
    shoulder.add(puff);

    const upperGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.076, 0.16, 8, 12), {
      shadowStrength: 0.26,
      bottomAO: 0.18
    });
    const upper = enableShadows(new THREE.Mesh(upperGeo, tunicMat));
    upper.position.y = -0.14;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.26, 0);
    shoulder.add(elbow);

    const foreGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.068, 0.14, 8, 12), {
      shadowStrength: 0.26,
      bottomAO: 0.16
    });
    const forearm = enableShadows(new THREE.Mesh(foreGeo, tunicMat));
    forearm.position.y = -0.11;
    elbow.add(forearm);

    const cuffGeo = bakeVertexAO(new THREE.TorusGeometry(0.072, 0.02, 8, 14), {
      shadowStrength: 0.22
    });
    cuffGeo.rotateX(Math.PI / 2);
    const cuff = enableShadows(new THREE.Mesh(cuffGeo, leatherMat));
    cuff.position.y = -0.19;
    elbow.add(cuff);

    const gloveGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.066, 0.05, 8, 12), {
      shadowStrength: 0.25,
      bottomAO: 0.2
    });
    const glove = enableShadows(new THREE.Mesh(gloveGeo, leatherMat));
    glove.position.y = -0.255;
    elbow.add(glove);

    return { shoulder, elbow };
  };

  const leftArm = buildArm(0.305);
  const rightArm = buildArm(-0.305);
  bodyPivot.add(leftArm.shoulder, rightArm.shoulder);

  // === HEAD + HAIR + LEATHER AVIATOR CAP + CYAN/GOLD GOGGLES ===
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.59, 0.01);
  bodyPivot.add(headGroup);

  // Subtle neck
  const neckGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.088, 0.08, 8, 12), {
    shadowStrength: 0.32
  });
  const neck = enableShadows(new THREE.Mesh(neckGeo, skinMat));
  neck.position.y = -0.16;
  headGroup.add(neck);

  // Organic slightly sculpted head (gentle chin taper)
  const headGeo = new THREE.SphereGeometry(0.225, 20, 16);
  const hPos = headGeo.attributes.position;
  for (let i = 0; i < hPos.count; i++) {
    const vx = hPos.getX(i);
    const vy = hPos.getY(i);
    const vz = hPos.getZ(i);
    // Slight warm Ghibli chin taper & cheek fullness
    const chinFactor = vy < 0 ? 1.0 + vy * 0.42 : 1.0;
    const jawForward = vy < -0.05 && vz > 0 ? 1.06 : 1.0;
    hPos.setXYZ(i, vx * 0.96 * chinFactor, vy * 1.02, vz * 0.96 * jawForward);
  }
  headGeo.computeVertexNormals();
  bakeVertexAO(headGeo, { shadowStrength: 0.22, bottomAO: 0.16, topLift: 0.05 });
  const headMesh = enableShadows(new THREE.Mesh(headGeo, skinMat));
  headGroup.add(headMesh);

  // Subtle charming eyes on +Z front face (visible in orbit mode)
  const eyeGeo = new THREE.SphereGeometry(0.024, 10, 8);
  for (const ex of [-0.072, 0.072]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(ex, -0.018, 0.205);
    eye.scale.set(0.9, 1.15, 0.55);
    headGroup.add(eye);
  }

  // Swept hair locks peeking below the aviator cap
  for (const side of [-1, 1]) {
    const lockGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.048, 0.09, 6, 10), {
      shadowStrength: 0.28
    });
    const lock = enableShadows(new THREE.Mesh(lockGeo, hairMat));
    lock.position.set(side * 0.185, -0.04, 0.07);
    lock.rotation.set(0.25, 0, side * -0.22);
    headGroup.add(lock);
  }
  const backHairGeo = bakeVertexAO(new THREE.SphereGeometry(0.215, 16, 12), {
    shadowStrength: 0.3
  });
  const backHair = enableShadows(new THREE.Mesh(backHairGeo, hairMat));
  backHair.position.set(0, -0.04, -0.05);
  backHair.scale.set(1.0, 0.92, 0.9);
  headGroup.add(backHair);

  // Sculpted leather aviator cap dome
  const capDomeGeo = bakeVertexAO(
    new THREE.SphereGeometry(0.244, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.62),
    { shadowStrength: 0.28, bottomAO: 0.18, topLift: 0.08 }
  );
  const capDome = enableShadows(new THREE.Mesh(capDomeGeo, leatherMat));
  capDome.position.set(0, 0.025, -0.005);
  capDome.rotation.x = -0.14;
  headGroup.add(capDome);

  // Leather ear-flaps & brass rivets
  for (const side of [-1, 1]) {
    const flapGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.056, 0.11, 8, 12), {
      shadowStrength: 0.28
    });
    const earFlap = enableShadows(new THREE.Mesh(flapGeo, darkLeatherMat));
    earFlap.position.set(side * 0.215, -0.04, -0.02);
    earFlap.rotation.z = side * 0.18;
    earFlap.scale.set(0.65, 1.0, 1.05);
    headGroup.add(earFlap);
  }

  // Curved stitched cap visor (zero boxes)
  const visorMesh = enableShadows(new THREE.Mesh(createCurvedVisorGeometry(), darkLeatherMat));
  visorMesh.position.set(0, 0.025, 0.0);
  headGroup.add(visorMesh);

  // Flying Goggles perched on aviator cap brow (+Z)
  const goggleStrapGeo = bakeVertexAO(new THREE.TorusGeometry(0.24, 0.026, 8, 24), {
    shadowStrength: 0.25
  });
  goggleStrapGeo.rotateX(Math.PI / 2);
  const goggleStrap = enableShadows(new THREE.Mesh(goggleStrapGeo, darkLeatherMat));
  goggleStrap.position.set(0, 0.095, -0.005);
  goggleStrap.rotation.x = -0.12;
  headGroup.add(goggleStrap);

  const rimGeo = bakeVertexAO(new THREE.TorusGeometry(0.068, 0.019, 10, 18), {
    shadowStrength: 0.15
  });
  const lensGeo = new THREE.SphereGeometry(0.060, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
  lensGeo.rotateX(Math.PI / 2);

  for (const gx of [-0.084, 0.084]) {
    const rim = enableShadows(new THREE.Mesh(rimGeo, goldMat));
    rim.position.set(gx, 0.105, 0.218);
    rim.rotation.set(-0.18, gx > 0 ? 0.16 : -0.16, 0);
    headGroup.add(rim);

    const lens = new THREE.Mesh(lensGeo, lensMat);
    lens.position.set(gx, 0.105, 0.212);
    lens.rotation.set(-0.18, gx > 0 ? 0.16 : -0.16, 0);
    lens.scale.set(1.0, 1.0, 0.42);
    headGroup.add(lens);
  }

  // Brass nose bridge linking goggle rims
  const bridgeGeo = bakeVertexAO(new THREE.CapsuleGeometry(0.012, 0.038, 6, 8));
  bridgeGeo.rotateZ(Math.PI / 2);
  const bridge = enableShadows(new THREE.Mesh(bridgeGeo, goldMat));
  bridge.position.set(0, 0.108, 0.228);
  headGroup.add(bridge);

  // === CRIMSON SCARF COLLAR + 8-SEGMENT PHYSICS VERLET RIBBON (INSIDE heroGroup!) ===
  const scarfCollarGeo = bakeVertexAO(new THREE.TorusGeometry(0.185, 0.072, 12, 22), {
    shadowStrength: 0.26,
    bottomAO: 0.2
  });
  scarfCollarGeo.rotateX(Math.PI / 2);
  const scarfCollar = enableShadows(new THREE.Mesh(scarfCollarGeo, scarfMat));
  scarfCollar.position.set(0, 1.38, 0.01);
  scarfCollar.scale.set(1.08, 0.92, 1.04);
  bodyPivot.add(scarfCollar);

  // Smooth scarf knot tucked behind neck
  const scarfKnot = enableShadows(
    new THREE.Mesh(bakeVertexAO(new THREE.SphereGeometry(0.082, 12, 10)), scarfMat)
  );
  scarfKnot.position.set(0, 1.35, -0.17);
  scarfKnot.scale.set(1.15, 0.85, 0.9);
  bodyPivot.add(scarfKnot);

  // Continuous 8-segment (9-node × 3-width) curved tapered cloth ribbon in heroGroup local space
  const scarfVertCount = SCARF_NODES * 3;
  const scarfPositions = new Float32Array(scarfVertCount * 3);
  const scarfNormals = new Float32Array(scarfVertCount * 3);
  const scarfUvs = new Float32Array(scarfVertCount * 2);
  const scarfIndices = [];
  for (let i = 0; i < SCARF_NODES; i++) {
    const v = i / (SCARF_NODES - 1);
    scarfUvs[(i * 3 + 0) * 2] = 0.0;
    scarfUvs[(i * 3 + 0) * 2 + 1] = v;
    scarfUvs[(i * 3 + 1) * 2] = 0.5;
    scarfUvs[(i * 3 + 1) * 2 + 1] = v;
    scarfUvs[(i * 3 + 2) * 2] = 1.0;
    scarfUvs[(i * 3 + 2) * 2 + 1] = v;
  }
  for (let i = 0; i < SCARF_NODES - 1; i++) {
    const row0 = i * 3;
    const row1 = (i + 1) * 3;
    // Left strip
    scarfIndices.push(row0, row1, row0 + 1, row0 + 1, row1, row1 + 1);
    // Right strip
    scarfIndices.push(row0 + 1, row1 + 1, row0 + 2, row0 + 2, row1 + 1, row1 + 2);
  }
  const scarfGeo = new THREE.BufferGeometry();
  const scarfPosAttr = new THREE.BufferAttribute(scarfPositions, 3);
  scarfPosAttr.setUsage(THREE.DynamicDrawUsage);
  const scarfNormAttr = new THREE.BufferAttribute(scarfNormals, 3);
  scarfNormAttr.setUsage(THREE.DynamicDrawUsage);
  scarfGeo.setAttribute('position', scarfPosAttr);
  scarfGeo.setAttribute('normal', scarfNormAttr);
  scarfGeo.setAttribute('uv', new THREE.BufferAttribute(scarfUvs, 2));
  scarfGeo.setIndex(scarfIndices);

  const scarfRibbonMesh = enableShadows(new THREE.Mesh(scarfGeo, scarfMat), false);
  scarfRibbonMesh.frustumCulled = false;
  heroGroup.add(scarfRibbonMesh);

  // === DEPLOYABLE PAINTERLY GLIDER WINGS (CURVED CAMBER + WOODEN RIBS + TRAPEZE) ===
  const gliderPivot = new THREE.Group();
  gliderPivot.position.set(0, 1.66, -0.10);
  bodyPivot.add(gliderPivot);

  // Curved wooden keel spine along smooth CatmullRomCurve3
  const keelCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.16, -0.78),
    new THREE.Vector3(0, 0.25, -0.12),
    new THREE.Vector3(0, 0.26, 0.42),
    new THREE.Vector3(0, 0.21, 0.72)
  ]);
  const keelGeo = bakeVertexAO(new THREE.TubeGeometry(keelCurve, 16, 0.032, 10, false), {
    shadowStrength: 0.24
  });
  const keelMesh = enableShadows(new THREE.Mesh(keelGeo, sparWoodMat));
  gliderPivot.add(keelMesh);

  // Sculpted brass nose finial via LatheGeometry
  const finialProfile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.056, 0.02),
    new THREE.Vector2(0.048, 0.08),
    new THREE.Vector2(0.025, 0.17),
    new THREE.Vector2(0.0, 0.24)
  ];
  const finialGeo = bakeVertexAO(new THREE.LatheGeometry(finialProfile, 14), {
    shadowStrength: 0.15
  });
  finialGeo.rotateX(Math.PI / 2);
  const noseCap = enableShadows(new THREE.Mesh(finialGeo, goldMat));
  noseCap.position.set(0, 0.21, 0.68);
  gliderPivot.add(noseCap);

  // Sleek curved trapeze struts & wooden handlebar
  const trapezeGroup = new THREE.Group();
  gliderPivot.add(trapezeGroup);

  for (const sx of [-0.31, 0.31]) {
    const strutCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.24, 0.08),
      new THREE.Vector3(sx * 0.56, 0.04, 0.10),
      new THREE.Vector3(sx, -0.16, 0.08)
    ]);
    const strutGeo = bakeVertexAO(new THREE.TubeGeometry(strutCurve, 10, 0.018, 8, false));
    trapezeGroup.add(enableShadows(new THREE.Mesh(strutGeo, goldMat)));
  }

  const gripCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.37, -0.16, 0.08),
    new THREE.Vector3(0, -0.175, 0.11),
    new THREE.Vector3(0.37, -0.16, 0.08)
  ]);
  const gripBar = enableShadows(
    new THREE.Mesh(
      bakeVertexAO(new THREE.TubeGeometry(gripCurve, 12, 0.022, 8, false)),
      sparWoodMat
    )
  );
  trapezeGroup.add(gripBar);

  // Build left & right curved aerodynamic glider wings
  const buildWing = (side) => {
    const wingPivot = new THREE.Group();
    wingPivot.position.set(side * 0.02, 0.24, 0.10);

    const sailGeo = createCamberedWingGeometry(side);
    const sailMesh = enableShadows(new THREE.Mesh(sailGeo, gliderSailMat), false);
    wingPivot.add(sailMesh);

    // Curved wooden leading-edge spar following wing camber
    const leadPts = [];
    for (let i = 0; i <= 8; i++) {
      leadPts.push(evalWingPoint(side, i / 8, 0.02, 0.008));
    }
    const leadCurve = new THREE.CatmullRomCurve3(leadPts);
    const leadGeo = bakeVertexAO(new THREE.TubeGeometry(leadCurve, 18, 0.024, 8, false));
    wingPivot.add(enableShadows(new THREE.Mesh(leadGeo, sparWoodMat)));

    // 4 arched wooden chordwise ribs hugging the cambered fabric
    const ribStations = [0.25, 0.50, 0.75, 0.96];
    for (let rIdx = 0; rIdx < ribStations.length; rIdx++) {
      const uVal = ribStations[rIdx];
      const ribPts = [];
      for (let j = 0; j <= 5; j++) {
        ribPts.push(evalWingPoint(side, uVal, j / 5, -0.006));
      }
      const ribCurve = new THREE.CatmullRomCurve3(ribPts);
      const ribGeo = bakeVertexAO(new THREE.TubeGeometry(ribCurve, 10, 0.013, 6, false));
      wingPivot.add(enableShadows(new THREE.Mesh(ribGeo, sparWoodMat)));
    }

    // Brass wingtip cap & trail emission anchor
    const tipPos = evalWingPoint(side, 1.0, 0.28, 0.005);
    const tipCap = enableShadows(
      new THREE.Mesh(bakeVertexAO(new THREE.SphereGeometry(0.032, 10, 8)), goldMat)
    );
    tipCap.position.copy(tipPos);
    tipCap.scale.set(0.85, 0.7, 1.45);
    wingPivot.add(tipCap);

    return { wingPivot, tipLocalPos: tipPos };
  };

  const leftWing = buildWing(1);
  const rightWing = buildWing(-1);
  gliderPivot.add(leftWing.wingPivot, rightWing.wingPivot);

  return {
    heroGroup,
    bodyPivot,
    leftHipPivot: leftLeg.hip,
    leftKneePivot: leftLeg.knee,
    rightHipPivot: rightLeg.hip,
    rightKneePivot: rightLeg.knee,
    leftShoulderPivot: leftArm.shoulder,
    leftElbowPivot: leftArm.elbow,
    rightShoulderPivot: rightArm.shoulder,
    rightElbowPivot: rightArm.elbow,
    headGroup,
    scarfGeo,
    scarfPosAttr,
    scarfNormAttr,
    scarfRibbonMesh,
    gliderPivot,
    leftWingPivot: leftWing.wingPivot,
    rightWingPivot: rightWing.wingPivot,
    leftTipLocalPos: leftWing.tipLocalPos,
    rightTipLocalPos: rightWing.tipLocalPos,
    gliderSailMat
  };
}

/**
 * Creates one pre-allocated dynamic world-space wingtip airflow ribbon mesh.
 * Updated strictly in-place with zero per-frame allocations.
 */
function createWingtipTrailRibbon(scene) {
  const vertCount = TRAIL_POINTS * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const alphas = new Float32Array(vertCount);
  const indices = [];

  for (let i = 0; i < TRAIL_POINTS; i++) {
    const t = i / (TRAIL_POINTS - 1);
    uvs[i * 4 + 0] = 0;
    uvs[i * 4 + 1] = t;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = t;
  }
  for (let i = 0; i < TRAIL_POINTS - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aAlpha', alphaAttr);
  geo.setIndex(indices);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uOpacity: { value: 0.0 },
      uBoost: { value: 0.0 }
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vUv = uv;
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform float uBoost;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        float across = sin(vUv.x * 3.14159265);
        float softEdge = across * across;
        float tailFade = pow(1.0 - vUv.y, 1.65);
        float headSoft = smoothstep(0.0, 0.08, vUv.y);
        float alpha = softEdge * tailFade * headSoft * vAlpha * uOpacity;
        if (alpha < 0.004) discard;
        vec3 baseCol = vec3(1.0, 0.97, 0.88);
        vec3 boostCol = vec3(0.58, 0.96, 1.0);
        vec3 col = mix(baseCol, boostCol, uBoost * 0.65);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'WingtipAirflowTrail';
  mesh.frustumCulled = false;
  mesh.visible = false;
  scene.add(mesh);

  return {
    mesh,
    geo,
    mat,
    posAttr,
    alphaAttr,
    px: new Float32Array(TRAIL_POINTS),
    py: new Float32Array(TRAIL_POINTS),
    pz: new Float32Array(TRAIL_POINTS),
    sx: new Float32Array(TRAIL_POINTS),
    sy: new Float32Array(TRAIL_POINTS),
    sz: new Float32Array(TRAIL_POINTS),
    sa: new Float32Array(TRAIL_POINTS),
    initialized: false
  };
}

/**
 * Pre-allocated pool of expanding aerodynamic sonic-boom shockwave rings.
 */
function createShockwavePool(scene) {
  // Smooth contoured flared vapor cone/ring profile via LatheGeometry
  const profile = [
    new THREE.Vector2(0.76, -0.32),
    new THREE.Vector2(0.92, -0.14),
    new THREE.Vector2(1.02, 0.0),
    new THREE.Vector2(0.95, 0.14),
    new THREE.Vector2(0.78, 0.24)
  ];
  const sharedGeo = new THREE.LatheGeometry(profile, 36);

  const pool = [];
  for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i++) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uProgress: { value: 1.0 }
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uProgress;
        varying vec2 vUv;
        void main() {
          float band = sin(vUv.y * 3.14159265);
          float core = pow(band, 1.8);
          float ripple = 0.78 + 0.22 * sin(vUv.x * 25.1327 + uProgress * 9.0);
          float fade = pow(1.0 - clamp(uProgress, 0.0, 1.0), 1.55);
          float alpha = core * ripple * fade * 0.85;
          if (alpha < 0.005) discard;
          vec3 goldCol = vec3(1.0, 0.94, 0.72);
          vec3 cyanCol = vec3(0.48, 0.94, 1.0);
          vec3 col = mix(goldCol, cyanCol, smoothstep(0.05, 0.75, uProgress));
          gl_FragColor = vec4(col * 1.45, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending
    });

    const mesh = new THREE.Mesh(sharedGeo, mat);
    mesh.name = `SonicBoomRing_${i}`;
    mesh.visible = false;
    mesh.frustumCulled = false;
    scene.add(mesh);

    pool.push({
      mesh,
      mat,
      active: false,
      age: 0,
      duration: 0.56,
      vx: 0,
      vy: 0,
      vz: 0
    });
  }

  return { sharedGeo, pool, cursor: 0 };
}

/**
 * Pre-allocated InstancedMesh pool for canopy-grazing painted leaf/petal bursts
 * sampling foliageAtlas cell 6 (col 2, row 1).
 */
function createLeafBurstPool(scene, atlasTex) {
  // Gently cupped 2x2 leaf/petal card so sunlight models each swirling petal
  const geo = new THREE.PlaneGeometry(0.46, 0.46, 2, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    pos.setZ(i, (x * x + y * y) * 0.45);
  }
  geo.computeVertexNormals();
  const flipY = atlasTex ? atlasTex.flipY !== false : true;
  setAtlasCellUVs(geo, 2, 1, 4, 2, flipY);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: atlasTex,
    alphaTest: 0.32,
    roughness: 0.68,
    metalness: 0.02,
    emissive: 0x3b2a1e,
    emissiveIntensity: 0.22,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.InstancedMesh(geo, mat, LEAF_POOL_SIZE);
  mesh.name = 'CanopyLeafBurstPool';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.count = 0;
  mesh.visible = false;

  // Pre-allocate instanceColor attribute once so zero runtime color allocations occur
  const colorArray = new Float32Array(LEAF_POOL_SIZE * 3);
  colorArray.fill(1.0);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colorArray, 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);

  scene.add(mesh);

  return {
    mesh,
    geo,
    mat,
    activeCount: 0,
    x: new Float32Array(LEAF_POOL_SIZE),
    y: new Float32Array(LEAF_POOL_SIZE),
    z: new Float32Array(LEAF_POOL_SIZE),
    vx: new Float32Array(LEAF_POOL_SIZE),
    vy: new Float32Array(LEAF_POOL_SIZE),
    vz: new Float32Array(LEAF_POOL_SIZE),
    rx: new Float32Array(LEAF_POOL_SIZE),
    ry: new Float32Array(LEAF_POOL_SIZE),
    rz: new Float32Array(LEAF_POOL_SIZE),
    sx: new Float32Array(LEAF_POOL_SIZE),
    sy: new Float32Array(LEAF_POOL_SIZE),
    sz: new Float32Array(LEAF_POOL_SIZE),
    age: new Float32Array(LEAF_POOL_SIZE),
    life: new Float32Array(LEAF_POOL_SIZE),
    baseScale: new Float32Array(LEAF_POOL_SIZE),
    phase: new Float32Array(LEAF_POOL_SIZE),
    cr: new Float32Array(LEAF_POOL_SIZE),
    cg: new Float32Array(LEAF_POOL_SIZE),
    cb: new Float32Array(LEAF_POOL_SIZE)
  };
}

/**
 * Pre-allocated InstancedMesh pool for water-skimming mist puffs
 * sampling foliageAtlas cell 7 (col 3, row 1) with smooth per-instance alpha fade.
 */
function createWaterSprayPool(scene, atlasTex) {
  const geo = new THREE.PlaneGeometry(1.0, 1.0);
  const flipY = atlasTex ? atlasTex.flipY !== false : true;
  setAtlasCellUVs(geo, 3, 1, 4, 2, flipY);

  const alphas = new Float32Array(SPRAY_POOL_SIZE);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aAlpha', alphaAttr);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlasTex }
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vUv = uv;
        vAlpha = aAlpha;
        #ifdef USE_INSTANCING
          vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
        #endif
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float a = tex.a * vAlpha;
        if (a < 0.008) discard;
        vec3 tint = mix(vec3(0.76, 0.95, 0.99), vec3(1.0, 0.99, 0.96), tex.r);
        gl_FragColor = vec4(tint, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  const mesh = new THREE.InstancedMesh(geo, mat, SPRAY_POOL_SIZE);
  mesh.name = 'WaterSkimSprayPool';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.count = 0;
  mesh.visible = false;
  scene.add(mesh);

  return {
    mesh,
    geo,
    mat,
    alphaAttr,
    activeCount: 0,
    x: new Float32Array(SPRAY_POOL_SIZE),
    y: new Float32Array(SPRAY_POOL_SIZE),
    z: new Float32Array(SPRAY_POOL_SIZE),
    vx: new Float32Array(SPRAY_POOL_SIZE),
    vy: new Float32Array(SPRAY_POOL_SIZE),
    vz: new Float32Array(SPRAY_POOL_SIZE),
    roll: new Float32Array(SPRAY_POOL_SIZE),
    spin: new Float32Array(SPRAY_POOL_SIZE),
    age: new Float32Array(SPRAY_POOL_SIZE),
    life: new Float32Array(SPRAY_POOL_SIZE),
    startScale: new Float32Array(SPRAY_POOL_SIZE),
    endScale: new Float32Array(SPRAY_POOL_SIZE)
  };
}

export function createPlayer(scene, camera, bakedAssets = {}, options = {}) {
  const rig = buildHeroRig(bakedAssets);
  scene.add(rig.heroGroup);

  const fallbackAtlas = bakedAssets?.foliageAtlas ? null : createFallbackAtlasTexture();
  const atlasTex = bakedAssets?.foliageAtlas || fallbackAtlas;

  const leftTrail = createWingtipTrailRibbon(scene);
  const rightTrail = createWingtipTrailRibbon(scene);
  const shockwaves = createShockwavePool(scene);
  const leafPool = createLeafBurstPool(scene, atlasTex);
  const sprayPool = createWaterSprayPool(scene, atlasTex);

  const canopyZones = Array.isArray(TREE_CANOPY_ZONES) ? TREE_CANOPY_ZONES : [];
  const canopyCooldowns = new Float32Array(canopyZones.length);

  // Optional event callback registry (works alongside polled getState() edge flags)
  let eventHandlers = {
    onCanopyGraze: options?.onCanopyGraze || null,
    onWaterSkim: options?.onWaterSkim || null,
    onJump: options?.onJump || null,
    onLand: options?.onLand || null,
    onGliderOpen: options?.onGliderOpen || null,
    onBoost: options?.onBoost || null
  };

  // Physics state
  const position = new THREE.Vector3();
  const velocity = new THREE.Vector3();
  const publicPosition = new THREE.Vector3();

  let grounded = true;
  let gliding = false;
  let sprinting = false;
  let swimming = false;
  let skimmingWater = false;
  let canopyGrazed = false;
  let canopySpecies = null;
  let hasMoved = false;
  let currentIslandId = null;
  let controlsEnabled = true;

  // One-frame edge pulse flags
  let justJumped = false;
  let justLanded = false;
  let justOpenedGlider = false;
  let pendingOpenedGlider = false;

  let facingYaw = computeSpawnYaw();
  let coyoteTimer = 0;
  let jumpBufferTimer = 0;
  let boostTimer = 0;
  let boostIntensity = 0;
  let boostGlideActive = false;
  let spaceHeldSinceJump = false;
  let userDismissedAutoGlide = false;
  let flightPitch = 0;

  // Ring boost camera feel spring & shake
  let fovKick = 0;
  let fovKickVel = 0;
  let currentFov = BASE_FOV;
  let boostShake = 0;
  let sprayEmitAccum = 0;

  // Animation state
  let animTime = 0;
  let walkPhase = 0;
  let gliderDeploy = 0;
  let gliderBank = 0;
  let landingSquash = 0;
  let swimDip = 0;
  let prevYaw = facingYaw;
  let trailSampleAccum = 0;
  let prngState = 133791;

  // Physics-simulated 8-segment crimson scarf state (world space Verlet arrays)
  const scarfX = new Float32Array(SCARF_NODES);
  const scarfY = new Float32Array(SCARF_NODES);
  const scarfZ = new Float32Array(SCARF_NODES);
  const scarfPrevX = new Float32Array(SCARF_NODES);
  const scarfPrevY = new Float32Array(SCARF_NODES);
  const scarfPrevZ = new Float32Array(SCARF_NODES);
  const scarfLocalX = new Float32Array(SCARF_NODES);
  const scarfLocalY = new Float32Array(SCARF_NODES);
  const scarfLocalZ = new Float32Array(SCARF_NODES);
  const scarfWidths = new Float32Array([0.11, 0.125, 0.13, 0.122, 0.112, 0.10, 0.086, 0.068, 0.036]);

  // Camera state
  let cameraMode = 'follow';
  let cameraYaw = facingYaw;
  let cameraPitch = FOLLOW_DEFAULT_PITCH;
  let followDistance = FOLLOW_DISTANCE;
  let orbitYaw = facingYaw + 0.52;
  let orbitPitch = ORBIT_DEFAULT_PITCH;
  let orbitDistance = ORBIT_DEFAULT_DISTANCE;
  let pointerDragging = false;
  let activePointerId = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let timeSinceDrag = 10;

  // Pre-allocated scratch math objects (ZERO per-frame allocations inside update!)
  const camForward = new THREE.Vector3();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const moveInput = new THREE.Vector3();
  const desiredCamPos = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  const smoothLookTarget = new THREE.Vector3();
  const invHeroMatrix = new THREE.Matrix4();
  const scratchVecA = new THREE.Vector3();
  const scratchVecB = new THREE.Vector3();
  const scratchVecC = new THREE.Vector3();
  const scratchVecD = new THREE.Vector3();
  const scratchQuatA = new THREE.Quaternion();
  const scratchQuatB = new THREE.Quaternion();
  const scratchEuler = new THREE.Euler();
  const scratchScale = new THREE.Vector3();
  const scratchMatrix = new THREE.Matrix4();

  // Fast deterministic PRNG (zero allocations, visually organic scatter)
  function nextRand() {
    prngState = (prngState * 1664525 + 1013904223) >>> 0;
    return prngState / 4294967296;
  }

  // Input state (C, T, R, M are intentionally NOT bound here; main.js handles them)
  const keys = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    sprint: false,
    jump: false
  };

  function clearKeys() {
    keys.forward = false;
    keys.backward = false;
    keys.left = false;
    keys.right = false;
    keys.sprint = false;
    keys.jump = false;
    spaceHeldSinceJump = false;
  }

  function mapKey(event) {
    const code = event.code || '';
    const key = (event.key || '').toLowerCase();

    if (code === 'KeyW' || code === 'ArrowUp' || key === 'w' || key === 'arrowup') {
      return 'forward';
    }
    if (code === 'KeyS' || code === 'ArrowDown' || key === 's' || key === 'arrowdown') {
      return 'backward';
    }
    if (code === 'KeyA' || code === 'ArrowLeft' || key === 'a' || key === 'arrowleft') {
      return 'left';
    }
    if (code === 'KeyD' || code === 'ArrowRight' || key === 'd' || key === 'arrowright') {
      return 'right';
    }
    if (code === 'ShiftLeft' || code === 'ShiftRight' || key === 'shift') {
      return 'sprint';
    }
    if (code === 'Space' || key === ' ' || key === 'spacebar') {
      return 'jump';
    }
    return null;
  }

  function shouldPreventDefault(event) {
    const code = event.code || '';
    const key = event.key || '';
    return (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      key === ' ' ||
      key === 'Spacebar' ||
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowRight'
    );
  }

  function onKeyDown(event) {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!controlsEnabled) return;

    if (shouldPreventDefault(event)) {
      event.preventDefault();
    }

    const action = mapKey(event);
    if (!action) return;

    if (action === 'jump') {
      if (!event.repeat && !keys.jump) {
        jumpBufferTimer = JUMP_BUFFER_TIME;
        if (!grounded && !swimming && coyoteTimer <= 0) {
          if (!gliding) {
            gliding = true;
            pendingOpenedGlider = true;
            userDismissedAutoGlide = false;
            eventHandlers.onGliderOpen?.();
          }
          spaceHeldSinceJump = false;
        }
      }
      keys.jump = true;
    } else {
      keys[action] = true;
    }
  }

  function onKeyUp(event) {
    const action = mapKey(event);
    if (!action) return;

    keys[action] = false;
    if (action === 'jump') {
      spaceHeldSinceJump = false;
      if (gliding && boostTimer <= 0.75) {
        gliding = false;
        boostGlideActive = false;
        userDismissedAutoGlide = true;
      }
    }
  }

  function onBlur() {
    clearKeys();
    pointerDragging = false;
    activePointerId = null;
  }

  function isCanvasTarget(target) {
    return Boolean(target && target.tagName === 'CANVAS');
  }

  function onPointerDown(event) {
    if (!isCanvasTarget(event.target)) return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 2) return;
    pointerDragging = true;
    activePointerId = event.pointerId;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    timeSinceDrag = 0;
  }

  function onPointerMove(event) {
    if (!pointerDragging || event.pointerId !== activePointerId) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    timeSinceDrag = 0;

    const sensitivity = 0.0055;
    if (cameraMode === 'orbit') {
      orbitYaw -= dx * sensitivity;
      orbitPitch = clamp(orbitPitch + dy * sensitivity, -0.10, 1.20);
    } else {
      cameraYaw -= dx * sensitivity;
      cameraPitch = clamp(cameraPitch + dy * sensitivity, -0.22, 1.02);
    }
  }

  function onPointerUp(event) {
    if (event.pointerId === activePointerId) {
      pointerDragging = false;
      activePointerId = null;
    }
  }

  function onWheel(event) {
    if (!isCanvasTarget(event.target)) return;
    const delta = clamp(event.deltaY * 0.01, -2.5, 2.5);
    if (cameraMode === 'orbit') {
      orbitDistance = clamp(orbitDistance + delta, ORBIT_MIN_DISTANCE, ORBIT_MAX_DISTANCE);
    } else {
      followDistance = clamp(followDistance + delta * 0.5, FOLLOW_MIN_DISTANCE, FOLLOW_MAX_DISTANCE);
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('wheel', onWheel, { passive: true });
  }

  // === SCARF VERLET PHYSICS ===
  function snapScarfToHero() {
    rig.heroGroup.updateMatrixWorld(true);
    scratchVecA.set(0, 1.35, -0.18).applyMatrix4(rig.bodyPivot.matrixWorld);
    const bx = -Math.sin(facingYaw);
    const bz = -Math.cos(facingYaw);

    for (let i = 0; i < SCARF_NODES; i++) {
      const dist = i * SCARF_SEG_LEN;
      const sx = scratchVecA.x + bx * dist;
      const sy = scratchVecA.y - i * 0.045;
      const sz = scratchVecA.z + bz * dist;
      scarfX[i] = sx;
      scarfY[i] = sy;
      scarfZ[i] = sz;
      scarfPrevX[i] = sx;
      scarfPrevY[i] = sy;
      scarfPrevZ[i] = sz;
    }
    rebuildScarfGeometry(0);
  }

  function updateScarfPhysics(dt, horizSpeed, turnRate) {
    // Collar anchor & backpack collision sphere center in world space
    scratchVecA.set(0, 1.35, -0.18).applyMatrix4(rig.bodyPivot.matrixWorld);
    scratchVecB.set(0, 1.12, -0.25).applyMatrix4(rig.bodyPivot.matrixWorld);

    scarfX[0] = scratchVecA.x;
    scarfY[0] = scratchVecA.y;
    scarfZ[0] = scratchVecA.z;
    scarfPrevX[0] = scratchVecA.x;
    scarfPrevY[0] = scratchVecA.y;
    scarfPrevZ[0] = scratchVecA.z;

    const bx = -Math.sin(facingYaw);
    const bz = -Math.cos(facingYaw);
    const rx = Math.cos(facingYaw);
    const rz = -Math.sin(facingYaw);

    const windSpeed = horizSpeed + (gliding ? 8.5 : 2.6) + boostIntensity * 14.0;
    const flutterFreq = 5.2 + Math.min(windSpeed * 0.55, 13.5);
    const damping = gliding ? 0.89 : 0.84;
    const dt2 = dt * dt;
    const gravY = gliding ? -4.2 : -9.8;
    const maxStep = 0.65;

    for (let i = 1; i < SCARF_NODES; i++) {
      const t = i / (SCARF_NODES - 1);
      let vx = (scarfX[i] - scarfPrevX[i]) * damping;
      let vy = (scarfY[i] - scarfPrevY[i]) * damping;
      let vz = (scarfZ[i] - scarfPrevZ[i]) * damping;

      // Clamp Verlet velocity so sudden impulses stay silky
      const vLen = Math.hypot(vx, vy, vz);
      if (vLen > maxStep) {
        const s = maxStep / vLen;
        vx *= s;
        vy *= s;
        vz *= s;
      }

      scarfPrevX[i] = scarfX[i];
      scarfPrevY[i] = scarfY[i];
      scarfPrevZ[i] = scarfZ[i];

      // Apparent aerodynamic drag + lively crosswind flutter + banking whip
      const dragForce = 11.0 + windSpeed * 2.15;
      const waveLat = Math.sin(animTime * flutterFreq - i * 0.85) * (3.2 + windSpeed * 0.42) * t;
      const waveVert = Math.cos(animTime * (flutterFreq * 0.82) - i * 0.72) * (1.8 + windSpeed * 0.22) * t;
      const bankWhip = -turnRate * (4.0 + windSpeed * 0.25) * t;

      const ax = bx * dragForce - velocity.x * 1.15 + rx * (waveLat + bankWhip);
      const ay = gravY - velocity.y * 0.75 + waveVert + (gliding ? 2.4 : 0.6);
      const az = bz * dragForce - velocity.z * 1.15 + rz * (waveLat + bankWhip);

      scarfX[i] += vx + ax * dt2;
      scarfY[i] += vy + ay * dt2;
      scarfZ[i] += vz + az * dt2;
    }

    // Distance constraints + backpack keepout + floor safety (4 Gauss-Seidel passes)
    const packCenterX = scratchVecB.x;
    const packCenterY = scratchVecB.y;
    const packCenterZ = scratchVecB.z;
    const packMinR = 0.36;
    const minScarfY = position.y + 0.16;

    for (let iter = 0; iter < 4; iter++) {
      scarfX[0] = scratchVecA.x;
      scarfY[0] = scratchVecA.y;
      scarfZ[0] = scratchVecA.z;

      for (let i = 1; i < SCARF_NODES; i++) {
        const dx = scarfX[i] - scarfX[i - 1];
        const dy = scarfY[i] - scarfY[i - 1];
        const dz = scarfZ[i] - scarfZ[i - 1];
        const dist = Math.hypot(dx, dy, dz);
        if (dist > 1e-5) {
          const inv = SCARF_SEG_LEN / dist;
          scarfX[i] = scarfX[i - 1] + dx * inv;
          scarfY[i] = scarfY[i - 1] + dy * inv;
          scarfZ[i] = scarfZ[i - 1] + dz * inv;
        }

        // Prevent scarf clipping through backpack/torso
        if (i <= 5) {
          const px = scarfX[i] - packCenterX;
          const py = scarfY[i] - packCenterY;
          const pz = scarfZ[i] - packCenterZ;
          const pDist = Math.hypot(px, py, pz);
          if (pDist < packMinR && pDist > 1e-4) {
            const push = packMinR / pDist;
            scarfX[i] = packCenterX + px * push;
            scarfY[i] = packCenterY + py * push;
            scarfZ[i] = packCenterZ + pz * push;
          }
        }

        if (scarfY[i] < minScarfY) {
          scarfY[i] = minScarfY;
        }
      }
    }

    rebuildScarfGeometry(turnRate);
  }

  function rebuildScarfGeometry(turnRate) {
    invHeroMatrix.copy(rig.heroGroup.matrixWorld).invert();

    for (let i = 0; i < SCARF_NODES; i++) {
      scratchVecC.set(scarfX[i], scarfY[i], scarfZ[i]).applyMatrix4(invHeroMatrix);
      scarfLocalX[i] = scratchVecC.x;
      scarfLocalY[i] = scratchVecC.y;
      scarfLocalZ[i] = scratchVecC.z;
    }

    const posArr = rig.scarfPosAttr.array;
    const normArr = rig.scarfNormAttr.array;

    for (let i = 0; i < SCARF_NODES; i++) {
      const iPrev = i > 0 ? i - 1 : 0;
      const iNext = i < SCARF_NODES - 1 ? i + 1 : SCARF_NODES - 1;
      let tx = scarfLocalX[iNext] - scarfLocalX[iPrev];
      let ty = scarfLocalY[iNext] - scarfLocalY[iPrev];
      let tz = scarfLocalZ[iNext] - scarfLocalZ[iPrev];
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-5) {
        tx /= tLen;
        ty /= tLen;
        tz /= tLen;
      } else {
        tx = 0;
        ty = 0;
        tz = -1;
      }

      // Compute cloth width axis = tangent x up (with slight organic cloth roll)
      const twist = Math.sin(animTime * 4.2 - i * 0.65) * 0.28 * (i / (SCARF_NODES - 1)) - turnRate * 0.06;
      const upX = Math.sin(twist);
      const upY = Math.cos(twist);
      const upZ = 0;

      let sx = ty * upZ - tz * upY;
      let sy = tz * upX - tx * upZ;
      let sz = tx * upY - ty * upX;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 1e-5) {
        sx /= sLen;
        sy /= sLen;
        sz /= sLen;
      } else {
        sx = 1;
        sy = 0;
        sz = 0;
      }

      // Smooth face normal = side x tangent
      let nx = sy * tz - sz * ty;
      let ny = sz * tx - sx * tz;
      let nz = sx * ty - sy * tx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-5) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }

      const halfW = scarfWidths[i];
      const camber = 0.016 * (1 - (i / SCARF_NODES) * 0.5);
      const cx = scarfLocalX[i];
      const cy = scarfLocalY[i];
      const cz = scarfLocalZ[i];

      const base = i * 9;
      // Left edge vertex
      posArr[base + 0] = cx - sx * halfW;
      posArr[base + 1] = cy - sy * halfW;
      posArr[base + 2] = cz - sz * halfW;
      // Center slightly cambered vertex
      posArr[base + 3] = cx + nx * camber;
      posArr[base + 4] = cy + ny * camber;
      posArr[base + 5] = cz + nz * camber;
      // Right edge vertex
      posArr[base + 6] = cx + sx * halfW;
      posArr[base + 7] = cy + sy * halfW;
      posArr[base + 8] = cz + sz * halfW;

      normArr[base + 0] = nx;
      normArr[base + 1] = ny;
      normArr[base + 2] = nz;
      normArr[base + 3] = nx;
      normArr[base + 4] = ny;
      normArr[base + 5] = nz;
      normArr[base + 6] = nx;
      normArr[base + 7] = ny;
      normArr[base + 8] = nz;
    }

    rig.scarfPosAttr.needsUpdate = true;
    rig.scarfNormAttr.needsUpdate = true;
  }

  // === WINGTIP AIRFLOW TRAILS ===
  function resetTrail(trail) {
    trail.initialized = false;
    trail.mat.uniforms.uOpacity.value = 0;
    trail.mesh.visible = false;
  }

  function updateTrailRibbon(trail, tipWorldPos, rightWorldVec, dt, shouldShift, targetOpacity) {
    const curOpacity = damp(trail.mat.uniforms.uOpacity.value, targetOpacity, targetOpacity > 0.05 ? 8.5 : 5.5, dt);
    trail.mat.uniforms.uOpacity.value = curOpacity;
    trail.mat.uniforms.uBoost.value = boostIntensity;

    if (curOpacity < 0.01) {
      trail.mesh.visible = false;
      if (gliderDeploy < 0.08) trail.initialized = false;
      return;
    }

    if (!trail.initialized) {
      for (let i = 0; i < TRAIL_POINTS; i++) {
        trail.px[i] = tipWorldPos.x;
        trail.py[i] = tipWorldPos.y;
        trail.pz[i] = tipWorldPos.z;
        trail.sx[i] = rightWorldVec.x;
        trail.sy[i] = rightWorldVec.y;
        trail.sz[i] = rightWorldVec.z;
        trail.sa[i] = 0;
      }
      trail.initialized = true;
    } else if (shouldShift) {
      for (let i = TRAIL_POINTS - 1; i > 0; i--) {
        trail.px[i] = trail.px[i - 1];
        trail.py[i] = trail.py[i - 1];
        trail.pz[i] = trail.pz[i - 1];
        trail.sx[i] = trail.sx[i - 1];
        trail.sy[i] = trail.sy[i - 1];
        trail.sz[i] = trail.sz[i - 1];
        trail.sa[i] = trail.sa[i - 1] * 0.96;
      }
    }

    // Head always locks onto live wingtip position
    trail.px[0] = tipWorldPos.x;
    trail.py[0] = tipWorldPos.y;
    trail.pz[0] = tipWorldPos.z;
    trail.sx[0] = rightWorldVec.x;
    trail.sy[0] = rightWorldVec.y;
    trail.sz[0] = rightWorldVec.z;
    trail.sa[0] = gliderDeploy > 0.35 ? 1.0 : 0.0;

    const posArr = trail.posAttr.array;
    const alphaArr = trail.alphaAttr.array;

    for (let i = 0; i < TRAIL_POINTS; i++) {
      const t = i / (TRAIL_POINTS - 1);
      const halfWidth = (0.045 + Math.sin(t * Math.PI) * 0.115) * (1.0 + boostIntensity * 0.55);
      const ox = trail.sx[i] * halfWidth;
      const oy = trail.sy[i] * halfWidth;
      const oz = trail.sz[i] * halfWidth;

      const base = i * 6;
      posArr[base + 0] = trail.px[i] - ox;
      posArr[base + 1] = trail.py[i] - oy;
      posArr[base + 2] = trail.pz[i] - oz;
      posArr[base + 3] = trail.px[i] + ox;
      posArr[base + 4] = trail.py[i] + oy;
      posArr[base + 5] = trail.pz[i] + oz;

      alphaArr[i * 2] = trail.sa[i];
      alphaArr[i * 2 + 1] = trail.sa[i];
    }

    trail.posAttr.needsUpdate = true;
    trail.alphaAttr.needsUpdate = true;
    trail.mesh.visible = true;
  }

  // === POOLED SONIC-BOOM SHOCKWAVE RING ===
  function spawnSonicBoom(dirX, dirY, dirZ) {
    const slot = shockwaves.pool[shockwaves.cursor];
    shockwaves.cursor = (shockwaves.cursor + 1) % SHOCKWAVE_POOL_SIZE;

    scratchVecA.set(dirX, dirY, dirZ);
    if (scratchVecA.lengthSq() < 1e-4) {
      scratchVecA.set(Math.sin(facingYaw), 0.25, Math.cos(facingYaw));
    }
    scratchVecA.normalize();

    slot.active = true;
    slot.age = 0;
    slot.duration = 0.56;
    slot.vx = scratchVecA.x * 4.5;
    slot.vy = scratchVecA.y * 4.5;
    slot.vz = scratchVecA.z * 4.5;

    slot.mesh.position.set(
      position.x - scratchVecA.x * 0.9,
      position.y + 1.15 - scratchVecA.y * 0.6,
      position.z - scratchVecA.z * 0.9
    );
    scratchQuatA.setFromUnitVectors(WORLD_UP, scratchVecA);
    slot.mesh.quaternion.copy(scratchQuatA);
    slot.mesh.scale.set(0.85, 0.85, 0.85);
    slot.mat.uniforms.uProgress.value = 0.0;
    slot.mesh.visible = true;
  }

  function updateShockwaves(dt) {
    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i++) {
      const slot = shockwaves.pool[i];
      if (!slot.active) continue;
      slot.age += dt;
      const t = slot.age / slot.duration;
      if (t >= 1.0) {
        slot.active = false;
        slot.mesh.visible = false;
        continue;
      }
      const ease = 1.0 - Math.pow(1.0 - t, 3.0);
      const rad = 0.85 + ease * 7.2;
      const len = 1.0 + ease * 1.4;
      slot.mesh.scale.set(rad, len, rad);
      slot.mesh.position.x += slot.vx * dt * (1.0 - t);
      slot.mesh.position.y += slot.vy * dt * (1.0 - t);
      slot.mesh.position.z += slot.vz * dt * (1.0 - t);
      slot.mat.uniforms.uProgress.value = t;
    }
  }

  // === CANOPY-GRAZING LEAF / PETAL BURST POOL ===
  function spawnLeafBurst(cx, cy, cz, species, count) {
    const palette = SPECIES_PALETTES[species] || SPECIES_PALETTES.meadow;
    const paletteLen = palette.length / 3;

    for (let n = 0; n < count; n++) {
      let idx;
      if (leafPool.activeCount < LEAF_POOL_SIZE) {
        idx = leafPool.activeCount++;
      } else {
        idx = Math.floor(nextRand() * LEAF_POOL_SIZE);
      }

      const angle = nextRand() * Math.PI * 2;
      const elev = (nextRand() - 0.22) * Math.PI * 0.7;
      const burstSpeed = 2.6 + nextRand() * 5.6;
      const cosE = Math.cos(elev);

      leafPool.x[idx] = cx + (nextRand() - 0.5) * 2.2;
      leafPool.y[idx] = cy + (nextRand() - 0.5) * 1.8;
      leafPool.z[idx] = cz + (nextRand() - 0.5) * 2.2;

      leafPool.vx[idx] = Math.cos(angle) * cosE * burstSpeed + velocity.x * 0.38;
      leafPool.vy[idx] = Math.sin(elev) * burstSpeed + 2.4 + velocity.y * 0.25;
      leafPool.vz[idx] = Math.sin(angle) * cosE * burstSpeed + velocity.z * 0.38;

      leafPool.rx[idx] = nextRand() * Math.PI * 2;
      leafPool.ry[idx] = nextRand() * Math.PI * 2;
      leafPool.rz[idx] = nextRand() * Math.PI * 2;
      leafPool.sx[idx] = (nextRand() - 0.5) * 6.5;
      leafPool.sy[idx] = (nextRand() - 0.5) * 6.5;
      leafPool.sz[idx] = (nextRand() - 0.5) * 6.5;

      leafPool.age[idx] = 0;
      leafPool.life[idx] = 1.45 + nextRand() * 0.95;
      leafPool.baseScale[idx] = 0.65 + nextRand() * 0.78;
      leafPool.phase[idx] = nextRand() * Math.PI * 2;

      const cIdx = Math.floor(nextRand() * paletteLen) * 3;
      leafPool.cr[idx] = palette[cIdx];
      leafPool.cg[idx] = palette[cIdx + 1];
      leafPool.cb[idx] = palette[cIdx + 2];
    }
  }

  function updateCanopyGrazing(dt, horizSpeed) {
    canopyGrazed = false;
    canopySpecies = null;

    const len = canopyZones.length;
    if (len === 0) return;

    const hx = position.x;
    const hy = position.y + 1.05;
    const hz = position.z;
    const movingEnough = horizSpeed > 1.6 || !grounded;

    for (let i = 0; i < len; i++) {
      if (canopyCooldowns[i] > 0) {
        canopyCooldowns[i] = Math.max(0, canopyCooldowns[i] - dt);
        continue;
      }
      if (!movingEnough) continue;

      const zone = canopyZones[i];
      const hitR = (zone.radius || 2.5) + 1.15;
      const dx = hx - zone.x;
      const dy = hy - zone.y;
      const dz = hz - zone.z;
      if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
        canopyCooldowns[i] = CANOPY_COOLDOWN_SEC;
        const species = zone.species || 'meadow';
        const burstCount = 26 + Math.floor(nextRand() * 6);
        spawnLeafBurst(
          (hx + zone.x) * 0.5,
          (hy + zone.y) * 0.5,
          (hz + zone.z) * 0.5,
          species,
          burstCount
        );
        canopyGrazed = true;
        canopySpecies = species;
        eventHandlers.onCanopyGraze?.(species, position);
      }
    }
  }

  function updateLeafParticles(dt) {
    let count = leafPool.activeCount;
    if (count === 0) {
      leafPool.mesh.visible = false;
      leafPool.mesh.count = 0;
      return;
    }

    const colArr = leafPool.mesh.instanceColor.array;
    const drag = Math.exp(-1.55 * dt);

    let i = 0;
    while (i < count) {
      leafPool.age[i] += dt;
      if (leafPool.age[i] >= leafPool.life[i]) {
        // Swap-remove into compacted active window (zero allocations)
        const last = count - 1;
        if (i !== last) {
          leafPool.x[i] = leafPool.x[last];
          leafPool.y[i] = leafPool.y[last];
          leafPool.z[i] = leafPool.z[last];
          leafPool.vx[i] = leafPool.vx[last];
          leafPool.vy[i] = leafPool.vy[last];
          leafPool.vz[i] = leafPool.vz[last];
          leafPool.rx[i] = leafPool.rx[last];
          leafPool.ry[i] = leafPool.ry[last];
          leafPool.rz[i] = leafPool.rz[last];
          leafPool.sx[i] = leafPool.sx[last];
          leafPool.sy[i] = leafPool.sy[last];
          leafPool.sz[i] = leafPool.sz[last];
          leafPool.age[i] = leafPool.age[last];
          leafPool.life[i] = leafPool.life[last];
          leafPool.baseScale[i] = leafPool.baseScale[last];
          leafPool.phase[i] = leafPool.phase[last];
          leafPool.cr[i] = leafPool.cr[last];
          leafPool.cg[i] = leafPool.cg[last];
          leafPool.cb[i] = leafPool.cb[last];
        }
        count--;
        continue;
      }

      const age = leafPool.age[i];
      const t = age / leafPool.life[i];
      const ph = leafPool.phase[i] + age * 4.4;

      // Swirling aerodynamic flutter + gentle descent
      leafPool.vx[i] = leafPool.vx[i] * drag + Math.cos(ph) * 2.4 * dt;
      leafPool.vy[i] = (leafPool.vy[i] - 2.6 * dt) * (1.0 - 0.45 * dt);
      leafPool.vz[i] = leafPool.vz[i] * drag + Math.sin(ph * 1.15) * 2.4 * dt;

      leafPool.x[i] += leafPool.vx[i] * dt;
      leafPool.y[i] += leafPool.vy[i] * dt;
      leafPool.z[i] += leafPool.vz[i] * dt;

      leafPool.rx[i] += leafPool.sx[i] * dt;
      leafPool.ry[i] += leafPool.sy[i] * dt;
      leafPool.rz[i] += leafPool.sz[i] * dt;

      const fadeScale = t < 0.12 ? t / 0.12 : 1.0 - Math.max(0, (t - 0.62) / 0.38);
      const s = Math.max(0.001, leafPool.baseScale[i] * fadeScale);

      scratchVecA.set(leafPool.x[i], leafPool.y[i], leafPool.z[i]);
      scratchEuler.set(leafPool.rx[i], leafPool.ry[i], leafPool.rz[i]);
      scratchQuatA.setFromEuler(scratchEuler);
      scratchScale.set(s, s, s);
      scratchMatrix.compose(scratchVecA, scratchQuatA, scratchScale);
      leafPool.mesh.setMatrixAt(i, scratchMatrix);

      colArr[i * 3] = leafPool.cr[i];
      colArr[i * 3 + 1] = leafPool.cg[i];
      colArr[i * 3 + 2] = leafPool.cb[i];
      i++;
    }

    leafPool.activeCount = count;
    leafPool.mesh.count = count;
    leafPool.mesh.visible = count > 0;
    if (count > 0) {
      leafPool.mesh.instanceMatrix.needsUpdate = true;
      leafPool.mesh.instanceColor.needsUpdate = true;
    }
  }

  // === WATER-SKIMMING SPRAY POOL ===
  function spawnSprayPuff(x, y, z, vx, vy, vz, startScale, endScale, life) {
    let idx;
    if (sprayPool.activeCount < SPRAY_POOL_SIZE) {
      idx = sprayPool.activeCount++;
    } else {
      idx = Math.floor(nextRand() * SPRAY_POOL_SIZE);
    }
    sprayPool.x[idx] = x;
    sprayPool.y[idx] = y;
    sprayPool.z[idx] = z;
    sprayPool.vx[idx] = vx;
    sprayPool.vy[idx] = vy;
    sprayPool.vz[idx] = vz;
    sprayPool.roll[idx] = nextRand() * Math.PI * 2;
    sprayPool.spin[idx] = (nextRand() - 0.5) * 2.4;
    sprayPool.age[idx] = 0;
    sprayPool.life[idx] = life;
    sprayPool.startScale[idx] = startScale;
    sprayPool.endScale[idx] = endScale;
  }

  function spawnWaterSplashRing(cx, cz) {
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + nextRand() * 0.4;
      const spd = 2.0 + nextRand() * 2.8;
      spawnSprayPuff(
        cx + Math.cos(ang) * 0.4,
        WATER_LEVEL + 0.16,
        cz + Math.sin(ang) * 0.4,
        Math.cos(ang) * spd,
        2.0 + nextRand() * 1.8,
        Math.sin(ang) * spd,
        0.55,
        2.05,
        0.55 + nextRand() * 0.35
      );
    }
  }

  function updateWaterSkimming(dt, terrainH, horizSpeed) {
    const waterAlt = position.y - WATER_LEVEL;
    const isOverOpenWater = terrainH < WATER_LEVEL;
    skimmingWater =
      !grounded &&
      !swimming &&
      isOverOpenWater &&
      waterAlt >= 0.25 &&
      waterAlt <= 2.8 &&
      horizSpeed >= 6.5;

    if (skimmingWater) {
      const altProximity = clamp(1.0 - (waterAlt - 0.25) / 2.55, 0.12, 1.0);
      const speedFactor = clamp(horizSpeed / 18.0, 0.35, 1.35);
      const wakeStrength = clamp(altProximity * speedFactor, 0.15, 1.0);
      eventHandlers.onWaterSkim?.(position.x, position.z, wakeStrength);

      sprayEmitAccum += dt * (22.0 + Math.min(horizSpeed, 28.0) * 1.15) * (0.5 + altProximity * 0.7);
      const rx = Math.cos(facingYaw);
      const rz = -Math.sin(facingYaw);
      const bx = -Math.sin(facingYaw);
      const bz = -Math.cos(facingYaw);

      while (sprayEmitAccum >= 1.0) {
        sprayEmitAccum -= 1.0;
        const side = nextRand() < 0.5 ? -1 : 1;
        const spread = 0.45 + nextRand() * 0.65;
        const outSpeed = 2.0 + nextRand() * 2.8;
        spawnSprayPuff(
          position.x + rx * side * spread + bx * 0.45,
          WATER_LEVEL + 0.12 + nextRand() * 0.2,
          position.z + rz * side * spread + bz * 0.45,
          velocity.x * 0.25 + rx * side * outSpeed + bx * 1.2,
          1.35 + altProximity * 1.85 + nextRand() * 1.1,
          velocity.z * 0.25 + rz * side * outSpeed + bz * 1.2,
          0.52 + nextRand() * 0.25,
          2.05 + nextRand() * 0.85,
          0.58 + nextRand() * 0.36
        );
      }
    } else if (swimming && horizSpeed > 2.2) {
      sprayEmitAccum += dt * 7.5;
      while (sprayEmitAccum >= 1.0) {
        sprayEmitAccum -= 1.0;
        spawnSprayPuff(
          position.x + (nextRand() - 0.5) * 0.65,
          WATER_LEVEL + 0.1,
          position.z + (nextRand() - 0.5) * 0.65,
          -velocity.x * 0.25 + (nextRand() - 0.5) * 1.1,
          0.8 + nextRand() * 0.6,
          -velocity.z * 0.25 + (nextRand() - 0.5) * 1.1,
          0.38,
          1.35,
          0.48 + nextRand() * 0.25
        );
      }
    } else {
      sprayEmitAccum = Math.min(sprayEmitAccum, 0.5);
    }
  }

  function updateSprayParticles(dt) {
    let count = sprayPool.activeCount;
    if (count === 0) {
      sprayPool.mesh.visible = false;
      sprayPool.mesh.count = 0;
      return;
    }

    const alphaArr = sprayPool.alphaAttr.array;
    const drag = Math.exp(-2.2 * dt);

    // Camera billboard base quaternion
    if (camera) {
      scratchQuatB.copy(camera.quaternion);
    } else {
      scratchQuatB.identity();
    }

    let i = 0;
    while (i < count) {
      sprayPool.age[i] += dt;
      if (sprayPool.age[i] >= sprayPool.life[i]) {
        const last = count - 1;
        if (i !== last) {
          sprayPool.x[i] = sprayPool.x[last];
          sprayPool.y[i] = sprayPool.y[last];
          sprayPool.z[i] = sprayPool.z[last];
          sprayPool.vx[i] = sprayPool.vx[last];
          sprayPool.vy[i] = sprayPool.vy[last];
          sprayPool.vz[i] = sprayPool.vz[last];
          sprayPool.roll[i] = sprayPool.roll[last];
          sprayPool.spin[i] = sprayPool.spin[last];
          sprayPool.age[i] = sprayPool.age[last];
          sprayPool.life[i] = sprayPool.life[last];
          sprayPool.startScale[i] = sprayPool.startScale[last];
          sprayPool.endScale[i] = sprayPool.endScale[last];
        }
        count--;
        continue;
      }

      const t = sprayPool.age[i] / sprayPool.life[i];
      sprayPool.vx[i] *= drag;
      sprayPool.vz[i] *= drag;
      sprayPool.vy[i] = (sprayPool.vy[i] - 3.6 * dt) * drag;

      sprayPool.x[i] += sprayPool.vx[i] * dt;
      sprayPool.y[i] = Math.max(WATER_LEVEL + 0.05, sprayPool.y[i] + sprayPool.vy[i] * dt);
      sprayPool.z[i] += sprayPool.vz[i] * dt;
      sprayPool.roll[i] += sprayPool.spin[i] * dt;

      const s = sprayPool.startScale[i] + (sprayPool.endScale[i] - sprayPool.startScale[i]) * (1 - (1 - t) * (1 - t));
      const fadeIn = Math.min(1.0, t / 0.14);
      const fadeOut = Math.pow(1.0 - t, 1.55);
      alphaArr[i] = fadeIn * fadeOut * 0.72;

      scratchVecA.set(sprayPool.x[i], sprayPool.y[i], sprayPool.z[i]);
      scratchEuler.set(0, 0, sprayPool.roll[i]);
      scratchQuatA.setFromEuler(scratchEuler);
      scratchQuatA.premultiply(scratchQuatB);
      scratchScale.set(s, s, s);
      scratchMatrix.compose(scratchVecA, scratchQuatA, scratchScale);
      sprayPool.mesh.setMatrixAt(i, scratchMatrix);
      i++;
    }

    sprayPool.activeCount = count;
    sprayPool.mesh.count = count;
    sprayPool.mesh.visible = count > 0;
    if (count > 0) {
      sprayPool.mesh.instanceMatrix.needsUpdate = true;
      sprayPool.alphaAttr.needsUpdate = true;
    }
  }

  // === CAMERA SAFETY & GOLDEN CINEMA SPRING FRAMING ===
  function computeSafeCameraPosition(target, yaw, pitch, distance, outVec) {
    const horizDist = Math.cos(pitch) * distance;
    const vertDist = Math.sin(pitch) * distance;

    const camX = target.x - Math.sin(yaw) * horizDist;
    const camZ = target.z - Math.cos(yaw) * horizDist;
    let camY = target.y + vertDist;

    const minGroundY = Math.max(getTerrainHeight(camX, camZ) + 1.85, WATER_LEVEL + 1.55);
    if (camY < minGroundY) {
      camY = minGroundY;
    }

    // Sightline ridge protection (pre-allocated module constant array)
    for (let i = 0; i < SIGHTLINE_FRACS.length; i++) {
      const frac = SIGHTLINE_FRACS[i];
      const sx = target.x + (camX - target.x) * frac;
      const sz = target.z + (camZ - target.z) * frac;
      const ridgeFloor = Math.max(getTerrainHeight(sx, sz) + 1.4, WATER_LEVEL + 1.25);
      const lineY = target.y + (camY - target.y) * frac;
      if (lineY < ridgeFloor) {
        camY += (ridgeFloor - lineY) / frac;
      }
    }

    // Floating island clearance protection
    if (Array.isArray(FLOATING_ISLANDS)) {
      for (let i = 0; i < FLOATING_ISLANDS.length; i++) {
        const island = FLOATING_ISLANDS[i];
        const dx = camX - island.x;
        const dz = camZ - island.z;
        const dist = Math.hypot(dx, dz);
        const padRadius = island.radius + 1.65;
        if (dist < padRadius) {
          const taper = Math.max(0.18, 1 - (dist / padRadius) * 0.82);
          const undersideY = island.y - island.thickness * taper - 1.4;
          const topClearY = island.y + 2.0;
          if (camY > undersideY && camY < topClearY) {
            if (position.y >= island.y - 2.6 || camY >= (undersideY + topClearY) * 0.45) {
              camY = Math.max(camY, topClearY);
            } else {
              camY = Math.max(minGroundY, Math.min(camY, undersideY));
            }
          }
        }
      }
    }

    camY = Math.max(camY, minGroundY);
    outVec.set(camX, camY, camZ);
    return outVec;
  }

  function updateCamera(dt, snap = false) {
    if (!camera) return;

    timeSinceDrag += dt;
    const horizSpeed = Math.hypot(velocity.x, velocity.z);

    // Golden heroic upward composition: slight forward lead & raised look target
    // places protagonist + crimson scarf + glider in lower-center foreground while
    // floating islands, boost rings, and sunlit cumulus clouds soar above!
    const leadAmount = cameraMode === 'follow' ? (gliding ? 2.4 : 1.5) : 0.0;
    const lookYOffset =
      cameraMode === 'orbit'
        ? 1.85
        : gliding
          ? 2.25 + clamp(velocity.y * 0.05, -0.35, 0.55)
          : swimming
            ? 1.75
            : 2.75;

    const leadYaw = cameraMode === 'follow' ? cameraYaw : facingYaw;
    lookTarget.set(
      position.x + Math.sin(leadYaw) * leadAmount,
      position.y + lookYOffset,
      position.z + Math.cos(leadYaw) * leadAmount
    );

    if (snap) {
      smoothLookTarget.copy(lookTarget);
    } else {
      const lookRate = gliding ? 9.5 : 11.5;
      smoothLookTarget.x = damp(smoothLookTarget.x, lookTarget.x, lookRate, dt);
      smoothLookTarget.y = damp(smoothLookTarget.y, lookTarget.y, lookRate, dt);
      smoothLookTarget.z = damp(smoothLookTarget.z, lookTarget.z, lookRate, dt);
    }

    let activeYaw;
    let activePitch;
    let activeDist;

    if (cameraMode === 'orbit') {
      if (!pointerDragging && timeSinceDrag > 1.35) {
        orbitYaw = normalizeAngle(orbitYaw + ORBIT_AUTO_SPEED * dt);
      }
      activeYaw = orbitYaw;
      activePitch = orbitPitch;
      activeDist = orbitDistance;
    } else {
      if (!pointerDragging && timeSinceDrag > 0.72 && horizSpeed > 0.6) {
        const camDirX = Math.sin(cameraYaw);
        const camDirZ = Math.cos(cameraYaw);
        const moveDot = (velocity.x * camDirX + velocity.z * camDirZ) / horizSpeed;
        if (gliding || boostTimer > 0) {
          cameraYaw = dampAngle(cameraYaw, facingYaw, 2.8, dt);
        } else if (moveDot > -0.35) {
          cameraYaw = dampAngle(cameraYaw, facingYaw, 1.9, dt);
        }
      }
      const targetFollowDist =
        gliding || boostTimer > 0
          ? Math.max(followDistance, FOLLOW_GLIDE_DISTANCE)
          : followDistance;
      activeYaw = cameraYaw;
      activePitch = cameraPitch;
      activeDist = targetFollowDist;
    }

    computeSafeCameraPosition(
      smoothLookTarget,
      activeYaw,
      activePitch,
      activeDist,
      desiredCamPos
    );

    if (snap) {
      camera.position.copy(desiredCamPos);
      fovKick = 0;
      fovKickVel = 0;
      boostShake = 0;
    } else {
      const posRate = cameraMode === 'orbit' ? 9.5 : 7.8;
      camera.position.x = damp(camera.position.x, desiredCamPos.x, posRate, dt);
      camera.position.y = damp(camera.position.y, desiredCamPos.y, posRate + 1.2, dt);
      camera.position.z = damp(camera.position.z, desiredCamPos.z, posRate, dt);
    }

    // Damped spring FOV kick + smooth speed-reactive FOV (56..68, up to 75 on ring boost)
    const springK = 24.0;
    const springC = 7.4;
    const fovAccel = -springK * fovKick - springC * fovKickVel;
    fovKickVel += fovAccel * dt;
    fovKick = Math.max(-1.0, fovKick + fovKickVel * dt);

    const speedNorm = clamp((horizSpeed - 4.0) / 20.0, 0, 1);
    const speedFov = BASE_FOV + speedNorm * (MAX_SPEED_FOV - BASE_FOV) + (gliding && sprinting ? 2.2 : 0);
    const targetFov = clamp(speedFov + Math.max(0, fovKick), BASE_FOV, MAX_BOOST_FOV);
    currentFov = snap ? BASE_FOV : damp(currentFov, targetFov, 11.0, dt);

    if (Math.abs(camera.fov - currentFov) > 0.02) {
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }

    // Hard post-damp safety clamp: camera NEVER dips below terrain or water
    const finalFloorY = Math.max(
      getTerrainHeight(camera.position.x, camera.position.z) + 1.8,
      WATER_LEVEL + 1.5
    );
    if (camera.position.y < finalFloorY) {
      camera.position.y = finalFloorY;
    }

    camera.lookAt(smoothLookTarget);

    // Subtle damped camera shake on ring boost (in camera local right/up axes, zero allocation)
    if (boostShake > 0.002) {
      boostShake = Math.max(0, boostShake - dt * 2.35);
      const amp = boostShake * boostShake * 0.17;
      const sx = (Math.sin(animTime * 47.0) * 0.65 + Math.cos(animTime * 73.0) * 0.35) * amp;
      const sy = (Math.cos(animTime * 53.0) * 0.65 + Math.sin(animTime * 67.0) * 0.35) * amp;
      camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
      camera.position.addScaledVector(camRight, sx).addScaledVector(camUp, sy);
      if (camera.position.y < finalFloorY) {
        camera.position.y = finalFloorY;
      }
    }
  }

  // === CHARACTER & GLIDER ANIMATION ===
  function updateAnimation(dt) {
    animTime += dt;
    const horizSpeed = Math.hypot(velocity.x, velocity.z);

    const yawDelta = normalizeAngle(facingYaw - prevYaw);
    prevYaw = facingYaw;
    const turnRate = dt > 1e-4 ? clamp(yawDelta / dt, -5.5, 5.5) : 0;

    // Flight pitch (radians) for state & audio pitch modulation
    const targetPitch =
      !grounded && !swimming
        ? Math.atan2(velocity.y, Math.max(1.5, horizSpeed))
        : 0;
    flightPitch = damp(flightPitch, targetPitch, 8.0, dt);

    // Glider unfurl & aerodynamic banking
    const deployTarget = gliding ? 1.0 : 0.0;
    gliderDeploy = damp(gliderDeploy, deployTarget, gliding ? 13.5 : 11.0, dt);

    const targetBank = gliding ? clamp(-turnRate * 0.24, -0.56, 0.56) : 0;
    gliderBank = damp(gliderBank, targetBank, 9.5, dt);

    landingSquash = damp(landingSquash, 0, 12.0, dt);
    swimDip = damp(swimDip, swimming ? -0.56 : 0, 10.0, dt);

    rig.heroGroup.position.copy(position);
    rig.heroGroup.rotation.y = facingYaw;

    let bodyBob = 0;
    let bodyLeanX = 0;
    let bodyBankZ = 0;

    if (gliding) {
      const diveFactor = sprinting ? 0.22 : 0.0;
      const skimExtra = skimmingWater ? 0.16 : 0.0;
      bodyLeanX = 0.32 + diveFactor + skimExtra + clamp(-velocity.y * 0.024, -0.18, 0.24);
      bodyBankZ = gliderBank * 0.68;
      bodyBob = Math.sin(animTime * 3.6) * 0.045;

      // Hands grip overhead glider trapeze bar cleanly
      rig.leftShoulderPivot.rotation.x = damp(rig.leftShoulderPivot.rotation.x, -2.35, 13, dt);
      rig.rightShoulderPivot.rotation.x = damp(rig.rightShoulderPivot.rotation.x, -2.35, 13, dt);
      rig.leftShoulderPivot.rotation.z = damp(rig.leftShoulderPivot.rotation.z, 0.09, 12, dt);
      rig.rightShoulderPivot.rotation.z = damp(rig.rightShoulderPivot.rotation.z, -0.09, 12, dt);
      rig.leftElbowPivot.rotation.x = damp(rig.leftElbowPivot.rotation.x, -0.35, 12, dt);
      rig.rightElbowPivot.rotation.x = damp(rig.rightElbowPivot.rotation.x, -0.35, 12, dt);

      // Graceful trailing legs (lowered slightly during thrilling water-skim pose)
      const kickWave = Math.sin(animTime * 4.8) * 0.09;
      const legTrail = skimmingWater ? 0.66 : 0.46 + diveFactor * 0.4;
      rig.leftHipPivot.rotation.x = damp(rig.leftHipPivot.rotation.x, legTrail + kickWave, 10, dt);
      rig.rightHipPivot.rotation.x = damp(rig.rightHipPivot.rotation.x, legTrail + 0.08 - kickWave, 10, dt);
      rig.leftKneePivot.rotation.x = damp(rig.leftKneePivot.rotation.x, skimmingWater ? 0.42 : 0.26, 10, dt);
      rig.rightKneePivot.rotation.x = damp(rig.rightKneePivot.rotation.x, skimmingWater ? 0.22 : 0.34, 10, dt);
      rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, -bodyLeanX * 0.55, 10, dt);
    } else if (swimming) {
      walkPhase += dt * (4.4 + horizSpeed * 0.65);
      bodyBob = Math.sin(animTime * 3.1) * 0.08;
      bodyLeanX = 0.36 + Math.min(horizSpeed * 0.04, 0.26);

      const stroke = Math.sin(walkPhase);
      rig.leftShoulderPivot.rotation.x = damp(rig.leftShoulderPivot.rotation.x, -0.95 + stroke * 0.68, 10, dt);
      rig.rightShoulderPivot.rotation.x = damp(rig.rightShoulderPivot.rotation.x, -0.95 - stroke * 0.68, 10, dt);
      rig.leftShoulderPivot.rotation.z = damp(rig.leftShoulderPivot.rotation.z, 0.36, 10, dt);
      rig.rightShoulderPivot.rotation.z = damp(rig.rightShoulderPivot.rotation.z, -0.36, 10, dt);
      rig.leftElbowPivot.rotation.x = damp(rig.leftElbowPivot.rotation.x, -0.55, 10, dt);
      rig.rightElbowPivot.rotation.x = damp(rig.rightElbowPivot.rotation.x, -0.55, 10, dt);

      rig.leftHipPivot.rotation.x = damp(rig.leftHipPivot.rotation.x, 0.32 + stroke * 0.48, 10, dt);
      rig.rightHipPivot.rotation.x = damp(rig.rightHipPivot.rotation.x, 0.32 - stroke * 0.48, 10, dt);
      rig.leftKneePivot.rotation.x = damp(rig.leftKneePivot.rotation.x, 0.38, 10, dt);
      rig.rightKneePivot.rotation.x = damp(rig.rightKneePivot.rotation.x, 0.38, 10, dt);
      rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, -0.22, 10, dt);
    } else if (!grounded) {
      // Dynamic mid-air leap tuck pose
      bodyLeanX = clamp(horizSpeed * 0.016, 0, 0.22);
      const riseFactor = clamp(velocity.y / JUMP_IMPULSE, -1, 1);

      rig.leftShoulderPivot.rotation.x = damp(rig.leftShoulderPivot.rotation.x, -0.58 - riseFactor * 0.58, 11, dt);
      rig.rightShoulderPivot.rotation.x = damp(rig.rightShoulderPivot.rotation.x, -0.42 - riseFactor * 0.58, 11, dt);
      rig.leftShoulderPivot.rotation.z = damp(rig.leftShoulderPivot.rotation.z, 0.34, 11, dt);
      rig.rightShoulderPivot.rotation.z = damp(rig.rightShoulderPivot.rotation.z, -0.34, 11, dt);
      rig.leftElbowPivot.rotation.x = damp(rig.leftElbowPivot.rotation.x, -0.65, 11, dt);
      rig.rightElbowPivot.rotation.x = damp(rig.rightElbowPivot.rotation.x, -0.55, 11, dt);

      // Expressive asymmetric knee tuck on jump rise
      rig.leftHipPivot.rotation.x = damp(rig.leftHipPivot.rotation.x, -0.55 * Math.max(0, riseFactor) + 0.14, 11, dt);
      rig.rightHipPivot.rotation.x = damp(rig.rightHipPivot.rotation.x, 0.34 * riseFactor - 0.08, 11, dt);
      rig.leftKneePivot.rotation.x = damp(rig.leftKneePivot.rotation.x, 0.85 * Math.max(0, riseFactor) + 0.18, 11, dt);
      rig.rightKneePivot.rotation.x = damp(rig.rightKneePivot.rotation.x, 0.32, 11, dt);
      rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, -riseFactor * 0.14, 10, dt);
    } else {
      // Grounded idle / brisk walk / sprint stride
      const speedNorm = clamp(horizSpeed / (WALK_SPEED * SPRINT_MULTIPLIER), 0, 1);
      let strideAmp = 0;
      if (horizSpeed > 0.25) {
        walkPhase += dt * (6.8 + horizSpeed * 0.72);
        strideAmp = clamp(horizSpeed / WALK_SPEED, 0.2, 1.18) * 0.74;
        bodyBob = Math.abs(Math.sin(walkPhase)) * 0.095 * Math.min(1, horizSpeed / 5);
        bodyLeanX = speedNorm * 0.22;
        bodyBankZ = clamp(-turnRate * 0.075, -0.2, 0.2);
      } else {
        bodyBob = Math.sin(animTime * 2.3) * 0.024;
      }

      const swing = Math.sin(walkPhase) * strideAmp;
      const leftLift = Math.max(0, -Math.cos(walkPhase)) * strideAmp;
      const rightLift = Math.max(0, Math.cos(walkPhase)) * strideAmp;

      rig.leftHipPivot.rotation.x = damp(rig.leftHipPivot.rotation.x, swing, 16, dt);
      rig.rightHipPivot.rotation.x = damp(rig.rightHipPivot.rotation.x, -swing, 16, dt);
      rig.leftKneePivot.rotation.x = damp(rig.leftKneePivot.rotation.x, leftLift * 0.85, 16, dt);
      rig.rightKneePivot.rotation.x = damp(rig.rightKneePivot.rotation.x, rightLift * 0.85, 16, dt);

      rig.leftShoulderPivot.rotation.x = damp(rig.leftShoulderPivot.rotation.x, -swing * 0.88, 16, dt);
      rig.rightShoulderPivot.rotation.x = damp(rig.rightShoulderPivot.rotation.x, swing * 0.88, 16, dt);
      rig.leftShoulderPivot.rotation.z = damp(rig.leftShoulderPivot.rotation.z, 0.11, 14, dt);
      rig.rightShoulderPivot.rotation.z = damp(rig.rightShoulderPivot.rotation.z, -0.11, 14, dt);
      rig.leftElbowPivot.rotation.x = damp(rig.leftElbowPivot.rotation.x, -0.22 - speedNorm * 0.65, 14, dt);
      rig.rightElbowPivot.rotation.x = damp(rig.rightElbowPivot.rotation.x, -0.22 - speedNorm * 0.65, 14, dt);
      rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, -bodyLeanX * 0.35, 10, dt);
    }

    rig.headGroup.rotation.y = damp(rig.headGroup.rotation.y, clamp(-turnRate * 0.1, -0.32, 0.32), 9, dt);

    // Body pivot pose & landing squash-stretch
    rig.bodyPivot.position.y = bodyBob + swimDip;
    rig.bodyPivot.rotation.x = damp(rig.bodyPivot.rotation.x, bodyLeanX, 11, dt);
    rig.bodyPivot.rotation.z = damp(rig.bodyPivot.rotation.z, bodyBankZ, 11, dt);
    const sy = 1.0 - landingSquash * 0.18;
    const sxz = 1.0 + landingSquash * 0.10;
    rig.bodyPivot.scale.set(sxz, sy, sxz);

    // Glider unfurl, wing dihedral flex & aerodynamic bank
    const deployScale = 0.08 + gliderDeploy * 0.92;
    rig.gliderPivot.visible = gliderDeploy > 0.025;
    rig.gliderPivot.scale.set(deployScale, deployScale, deployScale);
    rig.gliderPivot.position.set(
      0,
      1.36 + gliderDeploy * 0.44,
      -0.28 + gliderDeploy * 0.20
    );
    rig.gliderPivot.rotation.z = gliderBank;
    rig.gliderPivot.rotation.x = -bodyLeanX * 0.72 + clamp(velocity.y * 0.02, -0.22, 0.26);

    const foldSweep = (1.0 - gliderDeploy) * 1.12;
    const speedFlex = gliding ? clamp((horizSpeed - 10) * 0.008, 0, 0.12) + boostIntensity * 0.08 : 0;
    const flutter = gliding ? Math.sin(animTime * (9.0 + boostIntensity * 6.0)) * 0.032 : 0;
    rig.leftWingPivot.rotation.y = -foldSweep;
    rig.rightWingPivot.rotation.y = foldSweep;
    rig.leftWingPivot.rotation.z = 0.07 + speedFlex + flutter;
    rig.rightWingPivot.rotation.z = -0.07 - speedFlex - flutter;

    // Warm sunlit translucency boost glow on sail
    rig.gliderSailMat.emissiveIntensity = 0.12 + (gliding ? 0.10 : 0) + boostIntensity * 0.55;

    // Sync world matrices once before scarf Verlet & wingtip world positions
    rig.heroGroup.updateMatrixWorld(true);

    // Physics-simulated crimson scarf
    updateScarfPhysics(dt, horizSpeed, turnRate);

    // Wingtip airflow trails
    trailSampleAccum += dt;
    let shouldShift = false;
    if (trailSampleAccum >= 0.018) {
      trailSampleAccum -= 0.018;
      if (trailSampleAccum > 0.036) trailSampleAccum = 0;
      shouldShift = true;
    }

    const trailTargetOpacity =
      gliding && gliderDeploy > 0.45
        ? clamp((horizSpeed - 9.5) / 14.0, 0.16, 0.58) + boostIntensity * 0.42
        : 0.0;

    scratchVecC.set(Math.cos(facingYaw), 0, -Math.sin(facingYaw));
    scratchVecA.copy(rig.leftTipLocalPos).applyMatrix4(rig.leftWingPivot.matrixWorld);
    updateTrailRibbon(leftTrail, scratchVecA, scratchVecC, dt, shouldShift, clamp(trailTargetOpacity, 0, 0.92));

    scratchVecB.copy(rig.rightTipLocalPos).applyMatrix4(rig.rightWingPivot.matrixWorld);
    updateTrailRibbon(rightTrail, scratchVecB, scratchVecC, dt, shouldShift, clamp(trailTargetOpacity, 0, 0.92));
  }

  function applyWorldBoundary() {
    const dist = Math.hypot(position.x, position.z);
    if (dist > MAX_WORLD_RADIUS && dist > 1e-5) {
      const nx = position.x / dist;
      const nz = position.z / dist;
      position.x = nx * MAX_WORLD_RADIUS;
      position.z = nz * MAX_WORLD_RADIUS;
      const outwardDot = velocity.x * nx + velocity.z * nz;
      if (outwardDot > 0) {
        velocity.x -= nx * outwardDot;
        velocity.z -= nz * outwardDot;
      }
    }
  }

  // === MAIN PER-FRAME UPDATE (ZERO ALLOCATIONS) ===
  function update(rawDt, _elapsed) {
    const dt = Number.isFinite(rawDt) ? clamp(rawDt, 0.0001, 0.05) : 0.016;

    // Reset one-frame event pulses (consuming any between-frame input pulses)
    justJumped = false;
    justLanded = false;
    justOpenedGlider = pendingOpenedGlider;
    pendingOpenedGlider = false;

    // Decay timers & boost intensity (~1.4s smooth decay for Pass 7 motion blur)
    if (coyoteTimer > 0) coyoteTimer = Math.max(0, coyoteTimer - dt);
    if (jumpBufferTimer > 0) jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    if (boostTimer > 0) {
      boostTimer = Math.max(0, boostTimer - dt);
      const norm = boostTimer / BOOST_DURATION;
      boostIntensity = norm * norm * (3.0 - 2.0 * norm); // smooth Hermite decay
    } else {
      boostIntensity = 0;
    }

    // Build camera-relative movement vector in XZ
    const activeYaw = cameraMode === 'orbit' ? orbitYaw : cameraYaw;
    camForward.set(Math.sin(activeYaw), 0, Math.cos(activeYaw));
    camRight.crossVectors(camForward, WORLD_UP).normalize();

    moveInput.set(0, 0, 0);
    if (controlsEnabled) {
      const forwardAxis = (keys.forward ? 1 : 0) - (keys.backward ? 1 : 0);
      const rightAxis = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (forwardAxis !== 0 || rightAxis !== 0) {
        moveInput
          .addScaledVector(camForward, forwardAxis)
          .addScaledVector(camRight, rightAxis);
        if (moveInput.lengthSq() > 1e-6) {
          moveInput.normalize();
          hasMoved = true;
        }
      }
    }

    const hasDirectionalInput = moveInput.lengthSq() > 0.01;
    sprinting = controlsEnabled && keys.sprint && (hasDirectionalInput || gliding);

    // Jump execution (grounded, swimming, or within 0.13s coyote time)
    if (controlsEnabled && jumpBufferTimer > 0 && (grounded || swimming || coyoteTimer > 0)) {
      const wasSwimming = swimming;
      velocity.y = wasSwimming ? SWIM_JUMP_IMPULSE : JUMP_IMPULSE;
      grounded = false;
      swimming = false;
      gliding = false;
      boostGlideActive = false;
      userDismissedAutoGlide = false;
      currentIslandId = null;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
      spaceHeldSinceJump = true;
      hasMoved = true;
      justJumped = true;
      eventHandlers.onJump?.();
    }

    // Glider deployment:
    // 1) Holding/pressing Space in air past jump apex
    // 2) Automatically unfurling smoothly when falling past cliff edges after jump apex!
    if (!grounded && !swimming) {
      if (controlsEnabled && keys.jump) {
        if (!gliding && (!spaceHeldSinceJump || velocity.y <= 0.65)) {
          gliding = true;
          justOpenedGlider = true;
          spaceHeldSinceJump = false;
          userDismissedAutoGlide = false;
          eventHandlers.onGliderOpen?.();
        }
      } else if (!gliding && !userDismissedAutoGlide && velocity.y < AUTO_GLIDE_FALL_SPEED) {
        const belowSupport = getSupportHeight(position.x, position.z, position.y);
        const clearance = position.y - Math.max(belowSupport.height, WATER_LEVEL);
        if (clearance >= AUTO_GLIDE_MIN_CLEARANCE) {
          gliding = true;
          justOpenedGlider = true;
          boostGlideActive = true; // keep glider open until landing or Space press/release
          eventHandlers.onGliderOpen?.();
        }
      } else if (!keys.jump && !boostGlideActive && boostTimer <= 0) {
        gliding = false;
      }
    }

    // Horizontal velocity update
    if (gliding) {
      const baseGlideTarget = sprinting ? GLIDE_SPRINT_SPEED : GLIDE_CRUISE_SPEED;
      let targetSpeed = hasDirectionalInput ? baseGlideTarget : GLIDE_IDLE_SPEED;

      if (hasDirectionalInput) {
        const desiredYaw = Math.atan2(moveInput.x, moveInput.z);
        const angleDiff = Math.abs(normalizeAngle(desiredYaw - facingYaw));
        if (angleDiff > Math.PI * 0.72 && !sprinting && boostTimer <= 0) {
          targetSpeed = GLIDE_BRAKE_SPEED;
        }
        facingYaw = dampAngle(facingYaw, desiredYaw, GLIDE_STEER_RATE, dt);
      }

      const currentHorizSpeed = Math.hypot(velocity.x, velocity.z);
      const nextSpeed =
        currentHorizSpeed > targetSpeed
          ? damp(currentHorizSpeed, targetSpeed, boostTimer > 0 ? 0.62 : 1.85, dt)
          : damp(currentHorizSpeed, targetSpeed, 4.6, dt);

      velocity.x = Math.sin(facingYaw) * nextSpeed;
      velocity.z = Math.cos(facingYaw) * nextSpeed;
    } else if (grounded) {
      const maxSpeed = WALK_SPEED * (sprinting ? SPRINT_MULTIPLIER : 1.0);
      if (hasDirectionalInput) {
        const targetVx = moveInput.x * maxSpeed;
        const targetVz = moveInput.z * maxSpeed;
        const step = GROUND_ACCEL * dt;
        const dvx = targetVx - velocity.x;
        const dvz = targetVz - velocity.z;
        const dvLen = Math.hypot(dvx, dvz);
        if (dvLen <= step) {
          velocity.x = targetVx;
          velocity.z = targetVz;
        } else {
          velocity.x += (dvx / dvLen) * step;
          velocity.z += (dvz / dvLen) * step;
        }
        const desiredYaw = Math.atan2(moveInput.x, moveInput.z);
        facingYaw = dampAngle(facingYaw, desiredYaw, 14.5, dt);
      } else {
        const speed = Math.hypot(velocity.x, velocity.z);
        const drop = GROUND_DECEL * dt;
        if (speed <= drop) {
          velocity.x = 0;
          velocity.z = 0;
        } else {
          const scale = (speed - drop) / speed;
          velocity.x *= scale;
          velocity.z *= scale;
        }
      }
    } else if (swimming) {
      const maxSpeed = sprinting ? SWIM_SPRINT_SPEED : SWIM_SPEED;
      if (hasDirectionalInput) {
        const targetVx = moveInput.x * maxSpeed;
        const targetVz = moveInput.z * maxSpeed;
        velocity.x = damp(velocity.x, targetVx, SWIM_ACCEL * 0.45, dt);
        velocity.z = damp(velocity.z, targetVz, SWIM_ACCEL * 0.45, dt);
        const desiredYaw = Math.atan2(moveInput.x, moveInput.z);
        facingYaw = dampAngle(facingYaw, desiredYaw, 9.0, dt);
      } else {
        velocity.x = damp(velocity.x, 0, SWIM_DECEL * 0.5, dt);
        velocity.z = damp(velocity.z, 0, SWIM_DECEL * 0.5, dt);
      }
    } else {
      // Non-gliding mid-air control
      const maxAirSpeed = WALK_SPEED * (sprinting ? SPRINT_MULTIPLIER : 1.08);
      if (hasDirectionalInput) {
        velocity.x += moveInput.x * AIR_ACCEL * dt;
        velocity.z += moveInput.z * AIR_ACCEL * dt;
        const airHoriz = Math.hypot(velocity.x, velocity.z);
        if (airHoriz > maxAirSpeed && boostTimer <= 0) {
          const clampedSpeed = damp(airHoriz, maxAirSpeed, 4.0, dt);
          velocity.x = (velocity.x / airHoriz) * clampedSpeed;
          velocity.z = (velocity.z / airHoriz) * clampedSpeed;
        }
        const desiredYaw = Math.atan2(moveInput.x, moveInput.z);
        facingYaw = dampAngle(facingYaw, desiredYaw, 8.8, dt);
      } else {
        const dragFactor = Math.exp(-AIR_DRAG * dt);
        velocity.x *= dragFactor;
        velocity.z *= dragFactor;
      }
    }

    // Vertical velocity update (gravity / aerodynamic glide & dive surge)
    if (!grounded && !swimming) {
      if (gliding) {
        const maxSink = sprinting && boostTimer <= 0.25 ? GLIDE_DIVE_FALL : GLIDE_MAX_FALL;
        if (velocity.y > 0) {
          velocity.y -= BOOST_RISE_GRAVITY * dt;
        } else if (velocity.y > -maxSink) {
          velocity.y = Math.max(-maxSink, velocity.y - GLIDE_GRAVITY * dt);
        } else {
          velocity.y = damp(velocity.y, -maxSink, 11.5, dt);
        }
      } else {
        velocity.y -= GRAVITY * dt;
      }
    }

    // Integrate horizontal motion & enforce soft world boundary
    const prevY = position.y;
    const prevGrounded = grounded;
    const prevSwimming = swimming;
    position.x += velocity.x * dt;
    position.z += velocity.z * dt;
    applyWorldBoundary();

    // Support surface & collision resolution (main islands + 4 floating islands + ocean)
    const terrainH = getTerrainHeight(position.x, position.z);
    const support = getSupportHeight(position.x, position.z, prevY);

    if (grounded) {
      if (support.surfaceType === 'water') {
        if (prevY > WATER_LEVEL + STEP_DOWN_SNAP) {
          grounded = false;
          coyoteTimer = COYOTE_TIME;
          currentIslandId = null;
          userDismissedAutoGlide = false;
        } else if (terrainH < WATER_LEVEL - 0.12) {
          grounded = false;
          swimming = true;
          gliding = false;
          boostGlideActive = false;
          position.y = WATER_LEVEL;
          velocity.y = 0;
          currentIslandId = null;
        } else {
          position.y = Math.max(terrainH, WATER_LEVEL);
          velocity.y = 0;
          currentIslandId = support.islandId ?? null;
        }
      } else {
        const heightDiff = support.height - prevY;
        if (heightDiff < -STEP_DOWN_SNAP) {
          grounded = false;
          coyoteTimer = COYOTE_TIME;
          currentIslandId = null;
          userDismissedAutoGlide = false;
        } else {
          position.y = support.height;
          velocity.y = 0;
          grounded = true;
          swimming = false;
          currentIslandId = support.islandId ?? null;
        }
      }
    } else if (swimming) {
      if (support.surfaceType === 'terrain' && support.height >= WATER_LEVEL - 0.04) {
        swimming = false;
        grounded = true;
        position.y = support.height;
        velocity.y = 0;
        currentIslandId = support.islandId ?? null;
      } else {
        position.y = WATER_LEVEL;
        velocity.y = 0;
        currentIslandId = null;
      }
    } else {
      // Airborne vertical integration
      position.y += velocity.y * dt;

      // Prevent flying upward straight through a floating island's rocky underside
      if (velocity.y > 0 && Array.isArray(FLOATING_ISLANDS)) {
        for (let i = 0; i < FLOATING_ISLANDS.length; i++) {
          const island = FLOATING_ISLANDS[i];
          const dist = Math.hypot(position.x - island.x, position.z - island.z);
          if (dist < island.radius * 0.7 && prevY < island.y - 2.2) {
            const taper = Math.max(0.22, 1 - dist / island.radius);
            const undersideY = island.y - island.thickness * taper;
            if (position.y + 1.8 > undersideY) {
              position.y = Math.min(position.y, undersideY - 1.8);
              velocity.y = Math.min(velocity.y, -1.2);
            }
          }
        }
      }

      if (support.surfaceType === 'floating') {
        if (
          velocity.y <= 0 &&
          position.y <= support.height + 0.08 &&
          prevY >= support.height - 1.35
        ) {
          const impact = Math.abs(velocity.y);
          position.y = support.height;
          velocity.y = 0;
          grounded = true;
          swimming = false;
          gliding = false;
          boostGlideActive = false;
          spaceHeldSinceJump = false;
          userDismissedAutoGlide = false;
          currentIslandId = support.islandId ?? null;
          landingSquash = clamp(impact / 18.0, 0.2, 1.0);
        }
      } else if (support.surfaceType === 'terrain') {
        if (position.y <= support.height) {
          const impact = Math.abs(velocity.y);
          position.y = support.height;
          if (velocity.y <= 0) {
            velocity.y = 0;
            grounded = true;
            swimming = false;
            gliding = false;
            boostGlideActive = false;
            spaceHeldSinceJump = false;
            userDismissedAutoGlide = false;
            currentIslandId = support.islandId ?? null;
            landingSquash = clamp(impact / 18.0, 0.2, 1.0);
          }
        }
      } else if (support.surfaceType === 'water') {
        if (position.y <= WATER_LEVEL && velocity.y <= 0) {
          position.y = WATER_LEVEL;
          velocity.y = 0;
          swimming = true;
          grounded = false;
          gliding = false;
          boostGlideActive = false;
          spaceHeldSinceJump = false;
          userDismissedAutoGlide = false;
          currentIslandId = null;
          if (!prevSwimming) {
            spawnWaterSplashRing(position.x, position.z);
          }
        }
      }

      // Hard terrain floor safety
      if (position.y < terrainH) {
        position.y = terrainH;
        if (velocity.y <= 0) {
          velocity.y = 0;
          if (terrainH >= WATER_LEVEL - 0.1) {
            grounded = true;
            gliding = false;
            boostGlideActive = false;
            userDismissedAutoGlide = false;
          }
        }
      }
    }

    if (!prevGrounded && grounded) {
      justLanded = true;
      eventHandlers.onLand?.();
    }

    // Immediate jump if jump buffer was triggered right before touchdown
    if (!prevGrounded && grounded && controlsEnabled && jumpBufferTimer > 0) {
      velocity.y = JUMP_IMPULSE;
      grounded = false;
      gliding = false;
      boostGlideActive = false;
      userDismissedAutoGlide = false;
      currentIslandId = null;
      jumpBufferTimer = 0;
      coyoteTimer = 0;
      spaceHeldSinceJump = true;
      hasMoved = true;
      justJumped = true;
      eventHandlers.onJump?.();
    }

    const horizSpeed = Math.hypot(velocity.x, velocity.z);

    // Interactive world feedback: canopy-grazing leaves & water-skim mist spray
    updateCanopyGrazing(dt, horizSpeed);
    updateWaterSkimming(dt, terrainH, horizSpeed);

    // Character, scarf, glider & trails animation
    updateAnimation(dt);

    // Cinema spring camera (must run before billboarded spray particles align to camera!)
    updateCamera(dt, false);

    // Update pre-allocated VFX pools
    updateShockwaves(dt);
    updateLeafParticles(dt);
    updateSprayParticles(dt);
  }

  function applyBoost(direction, forwardSpeed = 26, upwardSpeed = 12.5) {
    let dx = 0;
    let dy = 0;
    let dz = 0;

    if (direction && typeof direction === 'object') {
      dx = Number.isFinite(direction.x) ? direction.x : 0;
      dy = Number.isFinite(direction.y) ? direction.y : 0;
      dz = Number.isFinite(direction.z) ? direction.z : 0;
    }

    const horizLen = Math.hypot(dx, dz);
    let hx;
    let hz;
    if (horizLen > 1e-4) {
      hx = dx / horizLen;
      hz = dz / horizLen;
    } else {
      hx = Math.sin(facingYaw);
      hz = Math.cos(facingYaw);
    }

    const totalLen = Math.hypot(dx, dy, dz);
    const normY = totalLen > 1e-4 ? dy / totalLen : 0;

    const fwd = Number.isFinite(forwardSpeed) ? forwardSpeed : 26;
    const up = Number.isFinite(upwardSpeed) ? upwardSpeed : 12.5;

    const wasGliding = gliding;

    velocity.x = hx * fwd;
    velocity.z = hz * fwd;
    velocity.y = Math.max(up, up + Math.max(0, normY) * 7.5);

    facingYaw = Math.atan2(hx, hz);
    grounded = false;
    swimming = false;
    gliding = true;
    boostTimer = BOOST_DURATION;
    boostIntensity = 1.0;
    boostGlideActive = true;
    userDismissedAutoGlide = false;
    coyoteTimer = 0;
    currentIslandId = null;
    hasMoved = true;

    if (!wasGliding) {
      justOpenedGlider = true;
      eventHandlers.onGliderOpen?.();
    }

    // Ring boost cinema game feel: FOV spring kick + damped shake + sonic-boom shockwave!
    fovKick = Math.min(BOOST_FOV_IMPULSE, Math.max(fovKick, BOOST_FOV_IMPULSE * 0.85));
    fovKickVel = 28.0;
    boostShake = 1.0;

    spawnSonicBoom(hx, clamp(normY + 0.18, -0.35, 0.7), hz);
    eventHandlers.onBoost?.(position, velocity);
  }

  function teleportTo(x, y, z, yaw) {
    const tx = Number.isFinite(x) ? x : position.x;
    const tz = Number.isFinite(z) ? z : position.z;
    const terrainY = getTerrainHeight(tx, tz);
    const ty = Number.isFinite(y) ? Math.max(y, WATER_LEVEL) : Math.max(terrainY, WATER_LEVEL);

    position.set(tx, ty, tz);
    velocity.set(0, 0, 0);

    const support = getSupportHeight(tx, tz, ty + 0.5);
    const onSurface = Math.abs(ty - support.height) <= 0.45 && support.surfaceType !== 'water';
    grounded = onSurface;
    swimming = !onSurface && ty <= WATER_LEVEL + 0.12 && support.surfaceType === 'water';
    gliding = !grounded && !swimming && ty > support.height + 1.2;
    skimmingWater = false;
    canopyGrazed = false;
    canopySpecies = null;
    currentIslandId = grounded ? (support.islandId ?? null) : null;

    if (Number.isFinite(yaw)) {
      facingYaw = normalizeAngle(yaw);
      prevYaw = facingYaw;
      cameraYaw = facingYaw;
      orbitYaw = facingYaw + 0.45;
    }

    rig.heroGroup.position.copy(position);
    rig.heroGroup.rotation.y = facingYaw;
    resetTrail(leftTrail);
    resetTrail(rightTrail);
    snapScarfToHero();
    updateAnimation(0.016);
    updateCamera(0.016, true);
  }

  function setCameraMode(mode) {
    const nextMode = mode === 'orbit' ? 'orbit' : 'follow';
    if (nextMode === cameraMode) return cameraMode;
    if (nextMode === 'orbit') {
      orbitYaw = cameraYaw;
      orbitPitch = clamp(cameraPitch + 0.08, 0.12, 1.1);
      timeSinceDrag = 1.5;
    } else {
      cameraYaw = orbitYaw;
      cameraPitch = clamp(orbitPitch, -0.14, 0.85);
      timeSinceDrag = 0.2;
    }
    cameraMode = nextMode;
    return cameraMode;
  }

  function toggleCameraMode() {
    return setCameraMode(cameraMode === 'follow' ? 'orbit' : 'follow');
  }

  function reset() {
    const sx = Number.isFinite(PLAYER_SPAWN?.x) ? PLAYER_SPAWN.x : 0;
    const sz = Number.isFinite(PLAYER_SPAWN?.z) ? PLAYER_SPAWN.z : 5.0;
    const terrainAtSpawn = getTerrainHeight(sx, sz);
    const sy = Number.isFinite(PLAYER_SPAWN?.y)
      ? Math.max(PLAYER_SPAWN.y, terrainAtSpawn)
      : Math.max(terrainAtSpawn, WATER_LEVEL);

    position.set(sx, sy, sz);
    velocity.set(0, 0, 0);

    const support = getSupportHeight(sx, sz, sy + 0.5);
    grounded = support.surfaceType !== 'water';
    swimming = !grounded;
    gliding = false;
    sprinting = false;
    skimmingWater = false;
    canopyGrazed = false;
    canopySpecies = null;
    hasMoved = false;
    justJumped = false;
    justLanded = false;
    justOpenedGlider = false;
    pendingOpenedGlider = false;
    currentIslandId = support.islandId ?? null;

    coyoteTimer = 0;
    jumpBufferTimer = 0;
    boostTimer = 0;
    boostIntensity = 0;
    boostGlideActive = false;
    spaceHeldSinceJump = false;
    userDismissedAutoGlide = false;
    flightPitch = 0;
    fovKick = 0;
    fovKickVel = 0;
    boostShake = 0;
    sprayEmitAccum = 0;
    canopyCooldowns.fill(0);

    clearKeys();

    facingYaw = computeSpawnYaw();
    prevYaw = facingYaw;
    cameraYaw = facingYaw;
    cameraPitch = FOLLOW_DEFAULT_PITCH;
    followDistance = FOLLOW_DISTANCE;
    orbitYaw = facingYaw + 0.45;
    orbitPitch = ORBIT_DEFAULT_PITCH;
    orbitDistance = ORBIT_DEFAULT_DISTANCE;
    timeSinceDrag = 10;

    gliderDeploy = 0;
    gliderBank = 0;
    landingSquash = 0;
    swimDip = swimming ? -0.56 : 0;

    // Clear active VFX pools cleanly
    leafPool.activeCount = 0;
    leafPool.mesh.count = 0;
    leafPool.mesh.visible = false;

    sprayPool.activeCount = 0;
    sprayPool.mesh.count = 0;
    sprayPool.mesh.visible = false;

    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i++) {
      shockwaves.pool[i].active = false;
      shockwaves.pool[i].mesh.visible = false;
    }

    resetTrail(leftTrail);
    resetTrail(rightTrail);

    rig.heroGroup.position.copy(position);
    rig.heroGroup.rotation.y = facingYaw;
    snapScarfToHero();
    updateAnimation(0.016);
    updateCamera(0.016, true);
  }

  function setControlsEnabled(enabled) {
    controlsEnabled = Boolean(enabled);
    if (!controlsEnabled) {
      clearKeys();
    }
  }

  function setEventHandlers(handlers) {
    if (!handlers || typeof handlers !== 'object') return;
    if ('onCanopyGraze' in handlers) eventHandlers.onCanopyGraze = handlers.onCanopyGraze;
    if ('onWaterSkim' in handlers) eventHandlers.onWaterSkim = handlers.onWaterSkim;
    if ('onJump' in handlers) eventHandlers.onJump = handlers.onJump;
    if ('onLand' in handlers) eventHandlers.onLand = handlers.onLand;
    if ('onGliderOpen' in handlers) eventHandlers.onGliderOpen = handlers.onGliderOpen;
    if ('onBoost' in handlers) eventHandlers.onBoost = handlers.onBoost;
  }

  function getPosition(target) {
    if (target && typeof target.copy === 'function') {
      return target.copy(position);
    }
    return publicPosition.copy(position);
  }

  function getHeroGroup() {
    return rig.heroGroup;
  }

  function getState() {
    const speed = Math.hypot(velocity.x, velocity.z);
    return {
      position: { x: position.x, y: position.y, z: position.z },
      velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
      grounded,
      gliding,
      sprinting,
      swimming,
      skimmingWater,
      canopyGrazed,
      canopySpecies,
      speed,
      altitude: Math.max(0, position.y - WATER_LEVEL),
      pitch: flightPitch,
      boostIntensity,
      cameraMode,
      currentIslandId,
      hasMoved,
      justJumped,
      justLanded,
      justOpenedGlider
    };
  }

  function dispose() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('wheel', onWheel);
    }

    scene.remove(rig.heroGroup);
    scene.remove(leftTrail.mesh);
    scene.remove(rightTrail.mesh);
    scene.remove(leafPool.mesh);
    scene.remove(sprayPool.mesh);

    for (let i = 0; i < SHOCKWAVE_POOL_SIZE; i++) {
      scene.remove(shockwaves.pool[i].mesh);
      shockwaves.pool[i].mat.dispose();
    }
    shockwaves.sharedGeo.dispose();

    leftTrail.geo.dispose();
    leftTrail.mat.dispose();
    rightTrail.geo.dispose();
    rightTrail.mat.dispose();
    leafPool.geo.dispose();
    leafPool.mat.dispose();
    sprayPool.geo.dispose();
    sprayPool.mat.dispose();
    fallbackAtlas?.dispose?.();

    const disposedMats = new Set();
    rig.heroGroup.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry?.dispose?.();
        if (Array.isArray(obj.material)) {
          for (let i = 0; i < obj.material.length; i++) {
            const m = obj.material[i];
            if (m && !disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose?.();
            }
          }
        } else if (obj.material && !disposedMats.has(obj.material)) {
          disposedMats.add(obj.material);
          obj.material.dispose?.();
        }
      }
    });
  }

  // Initialize cleanly at spawn
  reset();

  return {
    update,
    getPosition,
    getHeroGroup,
    getState,
    toggleCameraMode,
    setCameraMode,
    applyBoost,
    teleportTo,
    reset,
    setControlsEnabled,
    setEventHandlers,
    dispose
  };
}
