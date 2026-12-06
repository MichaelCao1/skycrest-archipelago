/**
 * src/postprocess.js — 8-Pass WebGL2 HDR Post-Processing Pipeline
 * Passes:
 *   1. Scene      — Main HDR + DepthTexture render + Half-Res Hero Silhouette Mask
 *   2. SSAO       — Half-Res 12-tap Golden-Angle Spiral SSAO + Depth-Aware H/V Bilateral Blur
 *   3. GodRays    — Quarter-Res 18-step IGN Volumetric Raymarch (Henyey-Greenstein g=0.72) + Bilateral Smooth
 *   4. Bloom      — 4-Level Progressive Downsample (Karis Avg) + Tent-Filter Additive Upsample
 *   5. Grade      — HDR*SSAO + Bilateral GodRays + Bloom -> AgX Filmic Tone Map + Split Toning + Vignette
 *   6. Kuwahara   — 8-Sector Anisotropic Kuwahara Gouache Filter (~78% world / ~45% hero)
 *   7. MotionBlur — Hero-Masked Depth-Reconstructed Velocity Motion Blur + Boost Impulse
 *   8. FXAA       — Lightweight FXAA + Micro Unsharp Mask + 1/255 Triangular Dither -> Screen
 *
 * ZERO per-frame allocations; pure GLSL ES 3.00 (WebGL2) via RawShaderMaterial.
 */

import * as THREE from 'three';

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
precision highp int;

in vec3 position;
in vec2 uv;
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 2: Half-Res SSAO (12-tap golden-angle spiral + derivative normals)
// ---------------------------------------------------------------------------
const SSAO_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDepth;
uniform mat4 uInvProjection;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uRadius;
uniform float uBias;
uniform float uIntensity;
uniform float uProjScale;

vec3 reconstructViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewH = uInvProjection * clip;
  return viewH.xyz / max(abs(viewH.w), 1e-6);
}

float ignHash(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  float depth = texture(tDepth, vUv).r;
  if (depth >= 0.99985) {
    fragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  vec3 viewPos = reconstructViewPos(vUv, depth);
  float eyeZ = max(-viewPos.z, 0.1);

  // Fade out AO softly beyond 145 world units
  float distFade = 1.0 - smoothstep(105.0, 165.0, eyeZ);
  if (distFade <= 0.001) {
    fragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  // Edge-aware screen-space derivative normal reconstruction (eliminates 2x2 quad facets & silhouette halos)
  vec2 px = vec2(1.0) / max(uResolution, vec2(1.0));
  float dR = texture(tDepth, clamp(vUv + vec2( px.x, 0.0), vec2(0.001), vec2(0.999))).r;
  float dL = texture(tDepth, clamp(vUv + vec2(-px.x, 0.0), vec2(0.001), vec2(0.999))).r;
  float dU = texture(tDepth, clamp(vUv + vec2( 0.0,  px.y), vec2(0.001), vec2(0.999))).r;
  float dD = texture(tDepth, clamp(vUv + vec2( 0.0, -px.y), vec2(0.001), vec2(0.999))).r;

  vec3 dpdx;
  if (abs(dR - depth) < abs(dL - depth) && dR < 0.99985) {
    dpdx = reconstructViewPos(vUv + vec2(px.x, 0.0), dR) - viewPos;
  } else if (dL < 0.99985) {
    dpdx = viewPos - reconstructViewPos(vUv - vec2(px.x, 0.0), dL);
  } else {
    dpdx = dFdx(viewPos);
  }

  vec3 dpdy;
  if (abs(dU - depth) < abs(dD - depth) && dU < 0.99985) {
    dpdy = reconstructViewPos(vUv + vec2(0.0, px.y), dU) - viewPos;
  } else if (dD < 0.99985) {
    dpdy = viewPos - reconstructViewPos(vUv - vec2(0.0, px.y), dD);
  } else {
    dpdy = dFdy(viewPos);
  }

  vec3 rawN = cross(dpdx, dpdy);
  float nLen = length(rawN);
  vec3 viewNormal = nLen > 1e-6 ? (rawN / nLen) : vec3(0.0, 0.0, 1.0);

  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float baseRadiusUv = clamp((uRadius * uProjScale) / max(eyeZ, 1.2), 0.004, 0.052);
  vec2 radiusVec = vec2(baseRadiusUv / max(aspect, 0.5), baseRadiusUv);

  float baseAngle = ignHash(gl_FragCoord.xy) * 6.28318530718;
  const float GOLDEN_ANGLE = 2.39996322973;

  float occlusion = 0.0;
  float maxRange = uRadius * 2.35;

  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float r = (fi + 0.5) / 12.0;
    float spiralR = sqrt(r);
    float angle = baseAngle + fi * GOLDEN_ANGLE;
    vec2 offset = vec2(cos(angle), sin(angle)) * (spiralR * radiusVec);
    vec2 sampleUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

    float sampleDepth = texture(tDepth, sampleUv).r;
    if (sampleDepth >= 0.99985) {
      continue;
    }

    vec3 samplePos = reconstructViewPos(sampleUv, sampleDepth);
    vec3 diff = samplePos - viewPos;
    float dist = length(diff);
    if (dist > 1e-4 && dist < maxRange) {
      float ndotd = dot(viewNormal, diff / dist);
      float horizon = max(0.0, ndotd - uBias);
      float rangeAtten = 1.0 - smoothstep(uRadius * 0.25, maxRange, dist);
      occlusion += horizon * rangeAtten;
    }
  }

  float rawAo = 1.0 - clamp((occlusion / 12.0) * uIntensity * 2.15 * distFade, 0.0, 0.84);
  fragColor = vec4(rawAo, rawAo, rawAo, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 2b: Depth-Aware Separable Bilateral Blur for SSAO
// ---------------------------------------------------------------------------
const SSAO_BLUR_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tAo;
uniform sampler2D tDepth;
uniform vec2 uTexelStep;
uniform float uCameraNear;
uniform float uCameraFar;

float linearizeDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
         max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-5);
}

void main() {
  float centerDepth = texture(tDepth, vUv).r;
  if (centerDepth >= 0.99985) {
    fragColor = vec4(1.0);
    return;
  }

  float centerLin = linearizeDepth(centerDepth);
  float invTolerance = 1.0 / max(centerLin * 0.075, 0.35);

  const float weights[5] = float[5](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);

  float aoSum = texture(tAo, vUv).r * weights[0];
  float wSum = weights[0];

  for (int i = 1; i <= 4; i++) {
    vec2 stepUv = uTexelStep * float(i);
    vec2 uvPos = clamp(vUv + stepUv, vec2(0.001), vec2(0.999));
    vec2 uvNeg = clamp(vUv - stepUv, vec2(0.001), vec2(0.999));

    float dPos = texture(tDepth, uvPos).r;
    float dNeg = texture(tDepth, uvNeg).r;

    if (dPos < 0.99985) {
      float dz = abs(linearizeDepth(dPos) - centerLin) * invTolerance;
      float w = weights[i] * exp(-dz * dz * 2.8);
      aoSum += texture(tAo, uvPos).r * w;
      wSum += w;
    }

    if (dNeg < 0.99985) {
      float dz = abs(linearizeDepth(dNeg) - centerLin) * invTolerance;
      float w = weights[i] * exp(-dz * dz * 2.8);
      aoSum += texture(tAo, uvNeg).r * w;
      wSum += w;
    }
  }

  float finalAo = aoSum / max(wSum, 1e-5);
  fragColor = vec4(finalAo, finalAo, finalAo, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 3: Quarter-Res Volumetric Tyndall God Rays (18 IGN-jittered steps)
// ---------------------------------------------------------------------------
const GODRAYS_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDepth;
uniform sampler2D uStaticShadowMap;
uniform sampler2D uCloudShadowMap;
uniform mat4 uInvViewProj;
uniform mat4 uStaticShadowMatrix;
uniform vec3 uCameraPos;
uniform vec3 uSunDirection;
uniform vec3 uGodRayColor;
uniform vec2 uCloudOffset;
uniform float uGodRayIntensity;
uniform float uScatterG;
uniform float uMaxDistance;
uniform float uHasShadowMap;
uniform float uHasCloudShadow;

float ignHash(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec3 reconstructWorldPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * clip;
  return worldH.xyz / max(abs(worldH.w), 1e-6);
}

float henyeyGreenstein(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(0.004, 1.0 + g2 - 2.0 * g * cosTheta);
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(denom, 1.5));
}

void main() {
  float depth = texture(tDepth, vUv).r;
  vec3 farPos = reconstructWorldPos(vUv, min(depth, 0.9995));
  vec3 toPixel = farPos - uCameraPos;
  float pixelDist = length(toPixel);
  vec3 rayDir = toPixel / max(pixelDist, 1e-5);

  float marchDist = (depth >= 0.99985) ? uMaxDistance : min(pixelDist, uMaxDistance);
  float tStart = 1.6;
  if (marchDist <= tStart + 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  const int STEPS = 18;
  float span = marchDist - tStart;
  float stepLen = span / float(STEPS);
  float jitter = ignHash(gl_FragCoord.xy);

  float accum = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float t = tStart + (float(i) + jitter) * stepLen;
    vec3 p = uCameraPos + rayDir * t;

    float lit = 1.0;
    if (uHasShadowMap > 0.5) {
      vec4 sc = uStaticShadowMatrix * vec4(p, 1.0);
      if (sc.x >= 0.002 && sc.x <= 0.998 && sc.y >= 0.002 && sc.y <= 0.998 && sc.z >= 0.0 && sc.z <= 1.0) {
        float shadowDepth = texture(uStaticShadowMap, sc.xy).r;
        lit = (sc.z - 0.0024 <= shadowDepth) ? 1.0 : 0.0;
      }
    }

    if (lit > 0.01 && uHasCloudShadow > 0.5) {
      vec2 cloudUv = p.xz * 0.0048 + uCloudOffset;
      float cloudMask = texture(uCloudShadowMap, cloudUv).r;
      lit *= mix(0.42, 1.0, cloudMask);
    }

    // Painterly misty density concentrated around islands & sea level, thinning high up
    float hDensity = exp(-max(0.0, p.y - 3.0) * 0.028) * (0.45 + 0.55 * smoothstep(-3.0, 6.0, p.y));
    // Gentle distance falloff so foreground isn't overly milky
    float dWeight = smoothstep(1.5, 14.0, t);
    accum += lit * hDensity * dWeight * stepLen;
  }

  float normScatter = accum / max(uMaxDistance, 1.0);

  vec3 sunDir = normalize(uSunDirection);
  float cosTheta = dot(rayDir, sunDir);
  float primaryPhase = henyeyGreenstein(cosTheta, uScatterG);
  float widePhase = henyeyGreenstein(cosTheta, 0.30);
  float forwardMask = smoothstep(0.32, 0.97, cosTheta);
  float phase = mix(0.008, 0.28 * widePhase + 0.95 * min(primaryPhase, 1.45), forwardMask);

  // Tightly damp sky pixels so night/day sky domes retain rich color & sculpted contrast
  float skyScale = (depth >= 0.99985) ? 0.20 : 1.0;

  vec3 rayColor = uGodRayColor * (normScatter * phase * uGodRayIntensity * 1.4 * skyScale);
  // Soft highlight compression to prevent blowout when facing sun directly
  rayColor = rayColor / (vec3(1.0) + rayColor * 0.55);

  fragColor = vec4(max(rayColor, vec3(0.0)), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 3b: Quarter-Res Bilateral Smooth for God Rays (melts IGN jitter)
// ---------------------------------------------------------------------------
const GODRAYS_BLUR_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tGodRays;
uniform sampler2D tDepth;
uniform vec2 uTexelStep;
uniform float uCameraNear;
uniform float uCameraFar;

float linearizeDepth(float d) {
  if (d >= 0.99985) return uCameraFar;
  float z = d * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
         max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-5);
}

void main() {
  float centerLin = linearizeDepth(texture(tDepth, vUv).r);
  float invTol = 1.0 / max(centerLin * 0.16, 2.5);

  const float wKernel[4] = float[4](0.32, 0.24, 0.12, 0.04);
  vec3 acc = texture(tGodRays, vUv).rgb * wKernel[0];
  float wSum = wKernel[0];

  for (int i = 1; i <= 3; i++) {
    vec2 ofs = uTexelStep * float(i);
    vec2 uvA = clamp(vUv + ofs, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(vUv - ofs, vec2(0.001), vec2(0.999));

    float dzA = abs(linearizeDepth(texture(tDepth, uvA).r) - centerLin) * invTol;
    float wA = wKernel[i] * exp(-dzA * dzA * 2.0);
    acc += texture(tGodRays, uvA).rgb * wA;
    wSum += wA;

    float dzB = abs(linearizeDepth(texture(tDepth, uvB).r) - centerLin) * invTol;
    float wB = wKernel[i] * exp(-dzB * dzB * 2.0);
    acc += texture(tGodRays, uvB).rgb * wB;
    wSum += wB;
  }

  fragColor = vec4(acc / max(wSum, 1e-5), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 4a: Progressive Bloom Downsample (13-tap + Karis average on mip 0)
// ---------------------------------------------------------------------------
const BLOOM_DOWN_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uUseThreshold;
uniform float uThreshold;
uniform float uKnee;

float luminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 prefilter(vec3 c) {
  // Clamp extreme HDR outliers to prevent NaN/firefly bleed
  c = clamp(c, vec3(0.0), vec3(14.0));
  if (uUseThreshold < 0.5) {
    return c;
  }
  float br = max(c.r, max(c.g, c.b));
  float soft = br - uThreshold + uKnee;
  soft = clamp(soft, 0.0, 2.0 * uKnee);
  soft = (soft * soft) / max(4.0 * uKnee, 1e-5);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  return c * contrib;
}

float karisWeight(vec3 c) {
  return 1.0 / (1.0 + luminance(c));
}

void main() {
  vec2 d = uTexelSize;

  vec3 a = prefilter(texture(tInput, vUv + vec2(-2.0,  2.0) * d).rgb);
  vec3 b = prefilter(texture(tInput, vUv + vec2( 0.0,  2.0) * d).rgb);
  vec3 c = prefilter(texture(tInput, vUv + vec2( 2.0,  2.0) * d).rgb);

  vec3 d0 = prefilter(texture(tInput, vUv + vec2(-2.0,  0.0) * d).rgb);
  vec3 e = prefilter(texture(tInput, vUv).rgb);
  vec3 f = prefilter(texture(tInput, vUv + vec2( 2.0,  0.0) * d).rgb);

  vec3 g = prefilter(texture(tInput, vUv + vec2(-2.0, -2.0) * d).rgb);
  vec3 h = prefilter(texture(tInput, vUv + vec2( 0.0, -2.0) * d).rgb);
  vec3 i = prefilter(texture(tInput, vUv + vec2( 2.0, -2.0) * d).rgb);

  vec3 j = prefilter(texture(tInput, vUv + vec2(-1.0,  1.0) * d).rgb);
  vec3 k = prefilter(texture(tInput, vUv + vec2( 1.0,  1.0) * d).rgb);
  vec3 l = prefilter(texture(tInput, vUv + vec2(-1.0, -1.0) * d).rgb);
  vec3 m = prefilter(texture(tInput, vUv + vec2( 1.0, -1.0) * d).rgb);

  vec3 g0 = (j + k + l + m) * 0.25;
  vec3 g1 = (a + b + d0 + e) * 0.25;
  vec3 g2 = (b + c + e + f) * 0.25;
  vec3 g3 = (d0 + e + g + h) * 0.25;
  vec3 g4 = (e + f + h + i) * 0.25;

  vec3 outColor;
  if (uUseThreshold > 0.5) {
    float w0 = karisWeight(g0) * 0.5;
    float w1 = karisWeight(g1) * 0.125;
    float w2 = karisWeight(g2) * 0.125;
    float w3 = karisWeight(g3) * 0.125;
    float w4 = karisWeight(g4) * 0.125;
    outColor = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 1e-5);
  } else {
    outColor = g0 * 0.5 + (g1 + g2 + g3 + g4) * 0.125;
  }

  fragColor = vec4(max(outColor, vec3(0.0)), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 4b: Tent-Filter Progressive Bloom Upsample (Additive Blending)
// ---------------------------------------------------------------------------
const BLOOM_UP_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uFilterRadius;

void main() {
  vec2 d = uTexelSize * uFilterRadius;

  vec3 c = texture(tInput, vUv + vec2(-d.x,  d.y)).rgb * 1.0;
  c += texture(tInput, vUv + vec2( 0.0,  d.y)).rgb * 2.0;
  c += texture(tInput, vUv + vec2( d.x,  d.y)).rgb * 1.0;

  c += texture(tInput, vUv + vec2(-d.x,  0.0)).rgb * 2.0;
  c += texture(tInput, vUv).rgb * 4.0;
  c += texture(tInput, vUv + vec2( d.x,  0.0)).rgb * 2.0;

  c += texture(tInput, vUv + vec2(-d.x, -d.y)).rgb * 1.0;
  c += texture(tInput, vUv + vec2( 0.0, -d.y)).rgb * 2.0;
  c += texture(tInput, vUv + vec2( d.x, -d.y)).rgb * 1.0;

  fragColor = vec4(c * (1.0 / 16.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 5: Combine (HDR * SSAO + Bilateral GodRays + Bloom) + AgX + Split Tone
// ---------------------------------------------------------------------------
const GRADE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tHdr;
uniform sampler2D tDepth;
uniform sampler2D tSsao;
uniform sampler2D tGodRays;
uniform sampler2D tBloom;
uniform vec2 uGodRayTexelSize;
uniform float uCameraNear;
uniform float uCameraFar;

uniform vec3 uSsaoTint;
uniform float uBloomStrength;
uniform float uExposure;
uniform vec3 uShadowColor;
uniform vec3 uHighlightColor;
uniform float uSplitStrength;
uniform float uSaturation;
uniform float uContrast;
uniform float uVignette;

float linearizeDepth(float d) {
  if (d >= 0.99985) return uCameraFar;
  float z = d * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
         max(uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear), 1e-5);
}

vec3 sampleGodRaysBilateral(vec2 uv, float fullLinZ) {
  vec2 h = uGodRayTexelSize * 0.5;
  vec2 uv0 = clamp(uv + vec2(-h.x, -h.y), vec2(0.001), vec2(0.999));
  vec2 uv1 = clamp(uv + vec2( h.x, -h.y), vec2(0.001), vec2(0.999));
  vec2 uv2 = clamp(uv + vec2(-h.x,  h.y), vec2(0.001), vec2(0.999));
  vec2 uv3 = clamp(uv + vec2( h.x,  h.y), vec2(0.001), vec2(0.999));

  float invTol = 1.0 / max(fullLinZ * 0.22, 3.0);

  float w0 = exp(-abs(linearizeDepth(texture(tDepth, uv0).r) - fullLinZ) * invTol);
  float w1 = exp(-abs(linearizeDepth(texture(tDepth, uv1).r) - fullLinZ) * invTol);
  float w2 = exp(-abs(linearizeDepth(texture(tDepth, uv2).r) - fullLinZ) * invTol);
  float w3 = exp(-abs(linearizeDepth(texture(tDepth, uv3).r) - fullLinZ) * invTol);

  vec3 sum = texture(tGodRays, uv0).rgb * w0 +
             texture(tGodRays, uv1).rgb * w1 +
             texture(tGodRays, uv2).rgb * w2 +
             texture(tGodRays, uv3).rgb * w3;
  float wSum = w0 + w1 + w2 + w3;
  if (wSum < 1e-4) {
    return texture(tGodRays, uv).rgb;
  }
  return sum / wSum;
}

vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2
       - 40.14 * x4 * x
       + 31.96 * x4
       - 6.868 * x2 * x
       + 0.4298 * x2
       + 0.1191 * x
       - vec3(0.00232);
}

// Outputs display-referred sRGB-encoded color (~0.50 at 0.18 mid-gray)
vec3 agxTonemap(vec3 val) {
  const mat3 agxMat = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 agxMatInv = mat3(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  const float minEv = -12.47393;
  const float maxEv = 4.026069;

  val = max(val, vec3(0.0));
  val = agxMat * val;
  val = clamp(log2(max(val, vec3(1e-6))), minEv, maxEv);
  val = (val - minEv) / (maxEv - minEv);
  val = agxDefaultContrastApprox(val);
  val = agxMatInv * val;
  return clamp(val, 0.0, 1.0);
}

void main() {
  vec3 hdr = max(texture(tHdr, vUv).rgb, vec3(0.0));
  float depth = texture(tDepth, vUv).r;
  float linZ = linearizeDepth(depth);

  // Cool blue-violet Ghibli SSAO tint on world surfaces (protects sky & bright emissives)
  if (depth < 0.99985) {
    float ao = texture(tSsao, vUv).r;
    float maxComp = max(hdr.r, max(hdr.g, hdr.b));
    float emissiveProtect = smoothstep(1.05, 2.4, maxComp);
    vec3 aoTint = mix(uSsaoTint, vec3(1.0), ao);
    hdr *= mix(aoTint, vec3(1.0), emissiveProtect);
  }

  // Add volumetric Tyndall shafts (bilaterally upsampled) + soft progressive bloom
  vec3 godRays = sampleGodRaysBilateral(vUv, linZ);
  vec3 bloom = max(texture(tBloom, vUv).rgb, vec3(0.0));

  vec3 color = (hdr + godRays + bloom * uBloomStrength) * uExposure;

  // Cinematic AgX filmic tone mapping (display sRGB space)
  color = agxTonemap(color);

  // Split Toning: cool blue-violet shadows / warm golden highlights (zero additive floor lift!)
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float shadowMask = smoothstep(0.56, 0.04, luma);
  float highlightMask = smoothstep(0.36, 0.94, luma);
  vec3 shadowLift = mix(color, color * uShadowColor * 2.15, shadowMask * uSplitStrength * 0.55);
  color = mix(shadowLift, shadowLift * uHighlightColor, highlightMask * uSplitStrength);

  // Painterly saturation & gentle film contrast
  float luma2 = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = mix(vec3(luma2), color, uSaturation);
  color = (color - vec3(0.5)) * uContrast + vec3(0.5);

  // Subtle cinema vignette (never crushes corners to muddy black)
  vec2 centered = (vUv - vec2(0.5)) * vec2(1.15, 1.0);
  float vig = 1.0 - smoothstep(0.34, 0.98, dot(centered, centered)) * uVignette;
  color *= mix(uShadowColor * 0.5 + vec3(0.5), vec3(1.0), vig);

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 6: 8-Sector Anisotropic Kuwahara Gouache Painterly Filter
// ---------------------------------------------------------------------------
const KUWAHARA_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform sampler2D tHeroMask;
uniform sampler2D tDepth;
uniform vec2 uTexelSize;
uniform float uRadius;
uniform float uWorldBlend;
uniform float uHeroBlend;
uniform float uSkyBlend;
uniform float uSharpness;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

float paperGrain(vec2 p) {
  vec2 q = floor(p * 0.5);
  float h = fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453);
  return (h - 0.5) * 0.016;
}

void main() {
  vec3 centerCol = texture(tInput, vUv).rgb;
  float heroMask = smoothstep(0.15, 0.75, texture(tHeroMask, vUv).r);
  float depth = texture(tDepth, vUv).r;
  bool isSky = (depth >= 0.99985);

  // Structure tensor from 3x3 Sobel luminance gradients (slightly dilated 1.35px for smooth brushstroke flow)
  vec2 sd = uTexelSize * 1.35;
  float tl = luma(texture(tInput, vUv + vec2(-sd.x,  sd.y)).rgb);
  float tc = luma(texture(tInput, vUv + vec2( 0.0,   sd.y)).rgb);
  float tr = luma(texture(tInput, vUv + vec2( sd.x,  sd.y)).rgb);
  float ml = luma(texture(tInput, vUv + vec2(-sd.x,  0.0 )).rgb);
  float mr = luma(texture(tInput, vUv + vec2( sd.x,  0.0 )).rgb);
  float bl = luma(texture(tInput, vUv + vec2(-sd.x, -sd.y)).rgb);
  float bc = luma(texture(tInput, vUv + vec2( 0.0,  -sd.y)).rgb);
  float br = luma(texture(tInput, vUv + vec2( sd.x, -sd.y)).rgb);

  float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
  float gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);

  float E = gx * gx;
  float F = gx * gy;
  float G = gy * gy;

  float diff = E - G;
  float disc = sqrt(max(0.0, diff * diff + 4.0 * F * F));
  float lambda1 = 0.5 * (E + G + disc);
  float lambda2 = 0.5 * (E + G - disc);
  float anisotropy = (lambda1 + lambda2 > 1e-5) ? ((lambda1 - lambda2) / (lambda1 + lambda2)) : 0.0;
  anisotropy = clamp(anisotropy, 0.0, 0.92);

  float phi = (abs(F) + abs(diff) > 1e-6) ? (0.5 * atan(2.0 * F, diff)) : 0.0;
  // Brush tangent runs perpendicular to gradient (along edges)
  float cosP = cos(phi);
  float sinP = sin(phi);

  // Tighten kernel slightly on hero for crisp silhouette while keeping world lushly painted
  float localRadius = uRadius * mix(1.0, 0.68, heroMask) * (isSky ? 0.85 : 1.0);
  float alpha = 1.0;
  float a = localRadius * clamp((alpha + anisotropy) / alpha, 0.65, 1.85);
  float b = localRadius * clamp(alpha / (alpha + anisotropy), 0.42, 1.0);

  // Local anisotropic basis (tangent axis scaled by a, normal axis scaled by b)
  vec2 axisT = vec2(-sinP, cosP) * a * uTexelSize;
  vec2 axisN = vec2( cosP, sinP) * b * uTexelSize;

  // 8 directional unit vectors around the circle (45 deg steps)
  const vec2 DIRS[8] = vec2[8](
    vec2( 1.0,        0.0),
    vec2( 0.70710678, 0.70710678),
    vec2( 0.0,        1.0),
    vec2(-0.70710678, 0.70710678),
    vec2(-1.0,        0.0),
    vec2(-0.70710678,-0.70710678),
    vec2( 0.0,       -1.0),
    vec2( 0.70710678,-0.70710678)
  );

  // Fetch 3 radial samples per direction (24 taps total) and store for overlapping 8-sector aggregation
  vec3 sInner[8];
  vec3 sMid[8];
  vec3 sOuter[8];

  for (int k = 0; k < 8; k++) {
    vec2 dir = DIRS[k];
    vec2 basisOffset = axisT * dir.x + axisN * dir.y;
    sInner[k] = texture(tInput, clamp(vUv + basisOffset * 0.36, vec2(0.001), vec2(0.999))).rgb;
    sMid[k]   = texture(tInput, clamp(vUv + basisOffset * 0.68, vec2(0.001), vec2(0.999))).rgb;
    sOuter[k] = texture(tInput, clamp(vUv + basisOffset * 1.00, vec2(0.001), vec2(0.999))).rgb;
  }

  vec3 colorSum = vec3(0.0);
  float weightSum = 0.0;

  // Center + primary ray (inner, mid, outer) + overlapping neighbor rays (inner, mid) per sector
  const float invSecW = 1.0 / (0.5 + 1.0 + 0.9 + 0.75 + 2.0 * (0.45 + 0.30));

  for (int k = 0; k < 8; k++) {
    int kPrev = (k + 7) & 7;
    int kNext = (k + 1) & 7;

    vec3 c0 = centerCol;
    vec3 c1 = sInner[k];
    vec3 c2 = sMid[k];
    vec3 c3 = sOuter[k];
    vec3 c4 = sInner[kPrev];
    vec3 c5 = sMid[kPrev];
    vec3 c6 = sInner[kNext];
    vec3 c7 = sMid[kNext];

    vec3 mean = (c0 * 0.5 + c1 * 1.0 + c2 * 0.9 + c3 * 0.75 +
                 (c4 + c6) * 0.45 + (c5 + c7) * 0.30) * invSecW;

    vec3 sqMean = (c0 * c0 * 0.5 + c1 * c1 * 1.0 + c2 * c2 * 0.9 + c3 * c3 * 0.75 +
                   (c4 * c4 + c6 * c6) * 0.45 + (c5 * c5 + c7 * c7) * 0.30) * invSecW;

    vec3 varRgb = max(sqMean - mean * mean, vec3(0.0));
    float variance = dot(varRgb, vec3(0.30, 0.59, 0.11));

    float w = exp(-variance * uSharpness) + 1e-5;
    colorSum += mean * w;
    weightSum += w;
  }

  vec3 painted = colorSum / max(weightSum, 1e-5);

  // Subtle gouache paper micro-texture to unify broad painted regions
  painted += vec3(paperGrain(gl_FragCoord.xy));

  // Protect crisp pinpoint stars in dark sky from Kuwahara smudging
  float starProtect = 0.0;
  if (isSky) {
    float cLuma = luma(centerCol);
    float avgNbr = (tl + tc + tr + ml + mr + bl + bc + br) * 0.125;
    starProtect = smoothstep(0.06, 0.22, cLuma - avgNbr) * smoothstep(0.45, 0.12, avgNbr);
  }

  float baseBlend = isSky ? (uSkyBlend * (1.0 - starProtect)) : uWorldBlend;
  float finalBlend = mix(baseBlend, uHeroBlend, heroMask);
  vec3 result = mix(centerCol, painted, finalBlend);

  fragColor = vec4(clamp(result, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 7: Hero-Masked Velocity Motion Blur (Depth + PrevViewProj + Boost)
// ---------------------------------------------------------------------------
const MOTION_BLUR_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform sampler2D tDepth;
uniform sampler2D tHeroMask;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform float uMotionScale;
uniform float uMotionBoost;
uniform float uMaxVelocity;

void main() {
  vec3 baseCol = texture(tInput, vUv).rgb;
  float heroMask = smoothstep(0.12, 0.62, texture(tHeroMask, vUv).r);
  float blurAllow = 1.0 - heroMask;

  if (blurAllow <= 0.01 || (uMotionScale <= 0.001 && uMotionBoost <= 0.001)) {
    fragColor = vec4(baseCol, 1.0);
    return;
  }

  float depth = texture(tDepth, vUv).r;
  vec4 clipPos = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * clipPos;
  vec3 worldPos = worldH.xyz / max(abs(worldH.w), 1e-6);

  vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
  vec2 velocity = vec2(0.0);
  if (prevClip.w > 1e-4) {
    vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
    velocity = (vUv - prevUv) * uMotionScale;
  }

  // Sky gets slightly softer rotational streak
  if (depth >= 0.99985) {
    velocity *= 0.72;
  }

  // Ring-boost forward speed-streak impulse (strictly hero-masked!)
  if (uMotionBoost > 0.005) {
    vec2 radial = vUv - vec2(0.5);
    velocity += radial * (uMotionBoost * 0.028);
  }

  velocity *= blurAllow;
  float velLen = length(velocity);
  if (velLen < 0.00055) {
    fragColor = vec4(baseCol, 1.0);
    return;
  }

  if (velLen > uMaxVelocity) {
    velocity *= (uMaxVelocity / velLen);
  }

  // 9-tap centered gather excluding hero pixels from bleeding into background
  vec3 accum = baseCol;
  float weightSum = 1.0;

  for (int i = -4; i <= 4; i++) {
    if (i == 0) continue;
    float t = float(i) * 0.25;
    vec2 sampleUv = clamp(vUv + velocity * t, vec2(0.001), vec2(0.999));
    float sampleHero = smoothstep(0.15, 0.65, texture(tHeroMask, sampleUv).r);
    float w = (1.0 - sampleHero) * (1.0 - abs(t) * 0.35);
    if (w > 0.01) {
      accum += texture(tInput, sampleUv).rgb * w;
      weightSum += w;
    }
  }

  fragColor = vec4(accum / max(weightSum, 1e-5), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Pass 8: Lightweight FXAA + Micro Unsharp Mask + 1/255 Triangular Dithering
// ---------------------------------------------------------------------------
const FXAA_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform vec2 uInvTexSize;
uniform float uSharpenAmount;

float luma(vec3 rgb) {
  return dot(rgb, vec3(0.299, 0.587, 0.114));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 px = uInvTexSize;

  vec3 rgbM  = texture(tInput, vUv).rgb;
  vec3 rgbNW = texture(tInput, clamp(vUv + vec2(-px.x,  px.y), vec2(0.0005), vec2(0.9995))).rgb;
  vec3 rgbNE = texture(tInput, clamp(vUv + vec2( px.x,  px.y), vec2(0.0005), vec2(0.9995))).rgb;
  vec3 rgbSW = texture(tInput, clamp(vUv + vec2(-px.x, -px.y), vec2(0.0005), vec2(0.9995))).rgb;
  vec3 rgbSE = texture(tInput, clamp(vUv + vec2( px.x, -px.y), vec2(0.0005), vec2(0.9995))).rgb;

  float lumaM  = luma(rgbM);
  float lumaNW = luma(rgbNW);
  float lumaNE = luma(rgbNE);
  float lumaSW = luma(rgbSW);
  float lumaSE = luma(rgbSE);

  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  float lumaRange = lumaMax - lumaMin;

  vec3 aaColor = rgbM;

  if (lumaRange >= max(0.0312, lumaMax * 0.125)) {
    vec2 dir;
    dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
    dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));

    float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * px;

    vec3 rgbA = 0.5 * (
      texture(tInput, clamp(vUv + dir * (1.0 / 3.0 - 0.5), vec2(0.0005), vec2(0.9995))).rgb +
      texture(tInput, clamp(vUv + dir * (2.0 / 3.0 - 0.5), vec2(0.0005), vec2(0.9995))).rgb
    );
    vec3 rgbB = rgbA * 0.5 + 0.25 * (
      texture(tInput, clamp(vUv + dir * -0.5, vec2(0.0005), vec2(0.9995))).rgb +
      texture(tInput, clamp(vUv + dir *  0.5, vec2(0.0005), vec2(0.9995))).rgb
    );

    float lumaB = luma(rgbB);
    aaColor = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
  }

  // Micro unsharp mask (reuses corner taps for zero extra fetches)
  vec3 neighborAvg = 0.25 * (rgbNW + rgbNE + rgbSW + rgbSE);
  vec3 detail = clamp(aaColor - neighborAvg, vec3(-0.065), vec3(0.065));
  vec3 color = aaColor + detail * uSharpenAmount;

  // 1/255 triangular-PDF dithering to eliminate 8-bit sky gradient banding
  float r1 = hash12(gl_FragCoord.xy);
  float r2 = hash12(gl_FragCoord.xy + vec2(17.3, 41.9));
  float triDither = (r1 + r2 - 1.0) / 255.0;
  color += vec3(triDither);

  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// Per-Preset Cinematic Look-Dev Grading Configs
// ---------------------------------------------------------------------------
const GRADING_PRESETS = {
  golden: {
    exposure: 1.08,
    ssaoTint: [0.27, 0.31, 0.57],
    ssaoIntensity: 1.18,
    godRayColor: [1.0, 0.78, 0.44],
    godRayIntensity: 0.36,
    bloomThreshold: 1.12,
    bloomStrength: 0.22,
    shadowColor: [0.24, 0.28, 0.50],
    highlightColor: [1.06, 0.96, 0.80],
    splitStrength: 0.22,
    saturation: 1.14,
    contrast: 1.05,
    vignette: 0.20,
  },
  azure: {
    exposure: 1.06,
    ssaoTint: [0.28, 0.39, 0.64],
    ssaoIntensity: 1.12,
    godRayColor: [1.0, 0.95, 0.80],
    godRayIntensity: 0.22,
    bloomThreshold: 1.16,
    bloomStrength: 0.18,
    shadowColor: [0.22, 0.35, 0.58],
    highlightColor: [1.03, 1.01, 0.94],
    splitStrength: 0.18,
    saturation: 1.15,
    contrast: 1.04,
    vignette: 0.16,
  },
  aurora: {
    exposure: 1.04,
    ssaoTint: [0.15, 0.18, 0.40],
    ssaoIntensity: 1.06,
    godRayColor: [0.46, 0.90, 0.88],
    godRayIntensity: 0.10,
    bloomThreshold: 0.88,
    bloomStrength: 0.32,
    shadowColor: [0.15, 0.18, 0.42],
    highlightColor: [0.88, 0.99, 1.06],
    splitStrength: 0.20,
    saturation: 1.16,
    contrast: 1.06,
    vignette: 0.22,
  },
};

function normalizePresetId(id) {
  if (id === 'golden' || id === 'sunset') return 'golden';
  if (id === 'azure' || id === 'daylight') return 'azure';
  if (id === 'aurora' || id === 'starlight') return 'aurora';
  return 'golden';
}

function createFullscreenTriangleGeometry() {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]);
  const uvs = new Float32Array([0, 0, 2, 0, 0, 2]);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

function createDummyTexture(r, g, b, a) {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function probeCapabilities(renderer) {
  const gl = renderer.getContext();
  const isWebGL2 = Boolean(renderer.capabilities && renderer.capabilities.isWebGL2);
  const extCBF = isWebGL2 ? gl.getExtension('EXT_color_buffer_float') : null;
  const extCBHF = isWebGL2 ? gl.getExtension('EXT_color_buffer_half_float') : null;

  const hasHalfFloatRender = Boolean(extCBF || extCBHF);
  const hdrType = hasHalfFloatRender ? THREE.HalfFloatType : THREE.UnsignedByteType;

  let msaaSamples = 0;

  if (isWebGL2 && typeof gl.getInternalformatParameter === 'function') {
    // Only request MSAA on RGBA16F when EXT_color_buffer_float guarantees multisampled RGBA16F renderbuffers
    const colorInternal = hasHalfFloatRender
      ? (extCBF ? gl.RGBA16F : null)
      : gl.RGBA8;

    if (colorInternal !== null) {
      try {
        const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, colorInternal, gl.SAMPLES);
        const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES);
        const maxSupported = Math.min(4, renderer.capabilities.maxSamples || 0);

        const supportsCount = (arr, n) => {
          if (!arr) return false;
          for (let i = 0; i < arr.length; i += 1) {
            if (arr[i] === n) return true;
          }
          return false;
        };

        if (maxSupported >= 4 && supportsCount(colorSamples, 4) && supportsCount(depthSamples, 4)) {
          msaaSamples = 4;
        } else if (maxSupported >= 2 && supportsCount(colorSamples, 2) && supportsCount(depthSamples, 2)) {
          msaaSamples = 2;
        }
      } catch {
        msaaSamples = 0;
      }
    }
  }

  // Empirical 4x4 probe to guarantee zero GL_INVALID_OPERATION on MSAA color+depth blitFramebuffer
  if (msaaSamples > 0) {
    while (gl.getError() !== gl.NO_ERROR) {
      // Drain pre-existing GL errors
    }
    const probeDepth = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    probeDepth.format = THREE.DepthFormat;
    probeDepth.minFilter = THREE.NearestFilter;
    probeDepth.magFilter = THREE.NearestFilter;
    probeDepth.generateMipmaps = false;

    const probeRT = new THREE.WebGLRenderTarget(4, 4, {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: probeDepth,
      samples: msaaSamples,
    });
    probeRT.resolveDepthBuffer = true;

    const prevTarget = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(probeRT);
      renderer.clear(true, true, false);
      // Switching away forces Three.js updateMultisampleRenderTarget (gl.blitFramebuffer color+depth)
      renderer.setRenderTarget(null);
      if (gl.getError() !== gl.NO_ERROR) {
        msaaSamples = 0;
      }
    } catch {
      msaaSamples = 0;
    } finally {
      renderer.setRenderTarget(prevTarget);
      probeRT.dispose();
      probeDepth.dispose();
      while (gl.getError() !== gl.NO_ERROR) {
        // Clear any probe error
      }
    }
  }

  const hdrLabel = hasHalfFloatRender ? 'RGBA16F' : 'RGBA8';
  const msaaLabel = msaaSamples > 0 ? `${msaaSamples}xMSAA` : 'NoMSAA';

  return {
    isWebGL2,
    hdr: hasHalfFloatRender,
    hdrType,
    msaaSamples,
    modeLabel: `${hdrLabel} ${msaaLabel}`,
  };
}

function makeRawPassMaterial(fragmentShader, uniforms, extra = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: FULLSCREEN_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    ...extra,
  });
}

export function createPostProcess(renderer, perf) {
  const caps = probeCapabilities(renderer);

  // Fullscreen pass rig (zero allocations per frame)
  const fsGeometry = createFullscreenTriangleGeometry();
  const fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const fsMesh = new THREE.Mesh(fsGeometry);
  fsMesh.frustumCulled = false;
  const fsScene = new THREE.Scene();
  fsScene.add(fsMesh);

  // Fallback 1x1 white texture so unbound samplers never emit WebGL2 warnings
  const dummyWhiteTex = createDummyTexture(255, 255, 255, 255);

  // Pre-allocated Hero Mask material & traversal scratch stacks (zero per-frame allocations)
  const heroMaskMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
  const _traverseStack = [];
  const _savedHeroMeshes = [];
  const _savedHeroMaterials = [];
  const _savedClearColor = new THREE.Color();

  // Pre-allocated matrix/vector scratch objects
  const _invProjection = new THREE.Matrix4();
  const _curViewProj = new THREE.Matrix4();
  const _invViewProj = new THREE.Matrix4();
  const _prevViewProj = new THREE.Matrix4();
  const _prevCamPos = new THREE.Vector3();
  const _camPos = new THREE.Vector3();
  const _identityMat4 = new THREE.Matrix4();
  const _defaultSunDir = new THREE.Vector3(0.55, 0.36, -0.75).normalize();
  const _defaultCloudOffset = new THREE.Vector2(0, 0);

  let hasPrevViewProj = false;
  let canvasWidth = 1;
  let canvasHeight = 1;
  let renderWidth = 0;
  let renderHeight = 0;
  let currentScale = 1.0;

  // Dynamic grading state (smoothly blended between golden / azure / aurora)
  let targetPresetId = 'golden';
  let motionBoost = 0.0;

  const gradeState = {
    exposure: GRADING_PRESETS.golden.exposure,
    ssaoTint: new THREE.Color(...GRADING_PRESETS.golden.ssaoTint),
    ssaoIntensity: GRADING_PRESETS.golden.ssaoIntensity,
    godRayColor: new THREE.Color(...GRADING_PRESETS.golden.godRayColor),
    godRayIntensity: GRADING_PRESETS.golden.godRayIntensity,
    bloomThreshold: GRADING_PRESETS.golden.bloomThreshold,
    bloomStrength: GRADING_PRESETS.golden.bloomStrength,
    shadowColor: new THREE.Color(...GRADING_PRESETS.golden.shadowColor),
    highlightColor: new THREE.Color(...GRADING_PRESETS.golden.highlightColor),
    splitStrength: GRADING_PRESETS.golden.splitStrength,
    saturation: GRADING_PRESETS.golden.saturation,
    contrast: GRADING_PRESETS.golden.contrast,
    vignette: GRADING_PRESETS.golden.vignette,
  };

  // Render targets (allocated on resize; zero per-frame allocations)
  let hdrTarget = null;
  let heroMaskTarget = null;
  let ssaoTargetA = null;
  let ssaoTargetB = null;
  let godRaysTargetA = null;
  let godRaysTargetB = null;
  const bloomMips = [null, null, null, null];
  let gradeTarget = null;
  let kuwaharaTarget = null;
  let motionBlurTarget = null;

  // -------------------------------------------------------------------------
  // Pass Materials (created once at init)
  // -------------------------------------------------------------------------
  const ssaoMat = makeRawPassMaterial(SSAO_FRAG, {
    tDepth: { value: dummyWhiteTex },
    uInvProjection: { value: _invProjection },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 900.0 },
    uRadius: { value: 1.65 },
    uBias: { value: 0.085 },
    uIntensity: { value: gradeState.ssaoIntensity },
    uProjScale: { value: 1.0 },
  });

  const ssaoBlurMat = makeRawPassMaterial(SSAO_BLUR_FRAG, {
    tAo: { value: dummyWhiteTex },
    tDepth: { value: dummyWhiteTex },
    uTexelStep: { value: new THREE.Vector2(0, 0) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 900.0 },
  });

  const godRaysMat = makeRawPassMaterial(GODRAYS_FRAG, {
    tDepth: { value: dummyWhiteTex },
    uStaticShadowMap: { value: dummyWhiteTex },
    uCloudShadowMap: { value: dummyWhiteTex },
    uInvViewProj: { value: _invViewProj },
    uStaticShadowMatrix: { value: _identityMat4 },
    uCameraPos: { value: _camPos },
    uSunDirection: { value: _defaultSunDir },
    uGodRayColor: { value: gradeState.godRayColor },
    uCloudOffset: { value: _defaultCloudOffset },
    uGodRayIntensity: { value: gradeState.godRayIntensity },
    uScatterG: { value: 0.72 },
    uMaxDistance: { value: 130.0 },
    uHasShadowMap: { value: 0.0 },
    uHasCloudShadow: { value: 0.0 },
  });

  const godRaysBlurMat = makeRawPassMaterial(GODRAYS_BLUR_FRAG, {
    tGodRays: { value: dummyWhiteTex },
    tDepth: { value: dummyWhiteTex },
    uTexelStep: { value: new THREE.Vector2(0, 0) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 900.0 },
  });

  const bloomDownMat = makeRawPassMaterial(BLOOM_DOWN_FRAG, {
    tInput: { value: dummyWhiteTex },
    uTexelSize: { value: new THREE.Vector2(1, 1) },
    uUseThreshold: { value: 1.0 },
    uThreshold: { value: gradeState.bloomThreshold },
    uKnee: { value: 0.45 },
  });

  const bloomUpMat = makeRawPassMaterial(
    BLOOM_UP_FRAG,
    {
      tInput: { value: dummyWhiteTex },
      uTexelSize: { value: new THREE.Vector2(1, 1) },
      uFilterRadius: { value: 1.35 },
    },
    {
      transparent: true,
      blending: THREE.AdditiveBlending,
    }
  );

  const gradeMat = makeRawPassMaterial(GRADE_FRAG, {
    tHdr: { value: dummyWhiteTex },
    tDepth: { value: dummyWhiteTex },
    tSsao: { value: dummyWhiteTex },
    tGodRays: { value: dummyWhiteTex },
    tBloom: { value: dummyWhiteTex },
    uGodRayTexelSize: { value: new THREE.Vector2(1, 1) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 900.0 },
    uSsaoTint: { value: gradeState.ssaoTint },
    uBloomStrength: { value: gradeState.bloomStrength },
    uExposure: { value: gradeState.exposure },
    uShadowColor: { value: gradeState.shadowColor },
    uHighlightColor: { value: gradeState.highlightColor },
    uSplitStrength: { value: gradeState.splitStrength },
    uSaturation: { value: gradeState.saturation },
    uContrast: { value: gradeState.contrast },
    uVignette: { value: gradeState.vignette },
  });

  const kuwaharaMat = makeRawPassMaterial(KUWAHARA_FRAG, {
    tInput: { value: dummyWhiteTex },
    tHeroMask: { value: dummyWhiteTex },
    tDepth: { value: dummyWhiteTex },
    uTexelSize: { value: new THREE.Vector2(1, 1) },
    uRadius: { value: 3.1 },
    uWorldBlend: { value: 0.78 },
    uHeroBlend: { value: 0.45 },
    uSkyBlend: { value: 0.18 },
    uSharpness: { value: 185.0 },
  });

  const motionBlurMat = makeRawPassMaterial(MOTION_BLUR_FRAG, {
    tInput: { value: dummyWhiteTex },
    tDepth: { value: dummyWhiteTex },
    tHeroMask: { value: dummyWhiteTex },
    uInvViewProj: { value: _invViewProj },
    uPrevViewProj: { value: _prevViewProj },
    uMotionScale: { value: 0.42 },
    uMotionBoost: { value: 0.0 },
    uMaxVelocity: { value: 0.032 },
  });

  const fxaaMat = makeRawPassMaterial(FXAA_FRAG, {
    tInput: { value: dummyWhiteTex },
    uInvTexSize: { value: new THREE.Vector2(1, 1) },
    uSharpenAmount: { value: 0.24 },
  });

  // -------------------------------------------------------------------------
  // Render Target Lifecycle
  // -------------------------------------------------------------------------
  function disposeTargets() {
    if (hdrTarget) {
      if (hdrTarget.depthTexture) hdrTarget.depthTexture.dispose();
      hdrTarget.dispose();
      hdrTarget = null;
    }
    if (heroMaskTarget) {
      heroMaskTarget.dispose();
      heroMaskTarget = null;
    }
    if (ssaoTargetA) {
      ssaoTargetA.dispose();
      ssaoTargetA = null;
    }
    if (ssaoTargetB) {
      ssaoTargetB.dispose();
      ssaoTargetB = null;
    }
    if (godRaysTargetA) {
      godRaysTargetA.dispose();
      godRaysTargetA = null;
    }
    if (godRaysTargetB) {
      godRaysTargetB.dispose();
      godRaysTargetB = null;
    }
    for (let i = 0; i < 4; i += 1) {
      if (bloomMips[i]) {
        bloomMips[i].dispose();
        bloomMips[i] = null;
      }
    }
    if (gradeTarget) {
      gradeTarget.dispose();
      gradeTarget = null;
    }
    if (kuwaharaTarget) {
      kuwaharaTarget.dispose();
      kuwaharaTarget = null;
    }
    if (motionBlurTarget) {
      motionBlurTarget.dispose();
      motionBlurTarget = null;
    }
  }

  function makeColorRT(w, h, type, withDepth = false) {
    return new THREE.WebGLRenderTarget(w, h, {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: withDepth,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  function resize(width, height, scale = currentScale) {
    canvasWidth = Math.max(1, Math.floor(width));
    canvasHeight = Math.max(1, Math.floor(height));
    currentScale = Math.max(0.4, Math.min(1.5, Number(scale) || 1.0));

    const nextRW = Math.max(64, Math.round(canvasWidth * currentScale));
    const nextRH = Math.max(64, Math.round(canvasHeight * currentScale));

    if (perf && typeof perf.setRenderDimensions === 'function') {
      perf.setRenderDimensions(nextRW, nextRH);
    }

    if (hdrTarget && nextRW === renderWidth && nextRH === renderHeight) {
      return;
    }

    renderWidth = nextRW;
    renderHeight = nextRH;
    disposeTargets();

    const depthTex = new THREE.DepthTexture(renderWidth, renderHeight, THREE.UnsignedIntType);
    depthTex.format = THREE.DepthFormat;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.generateMipmaps = false;

    hdrTarget = new THREE.WebGLRenderTarget(renderWidth, renderHeight, {
      type: caps.hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex,
      samples: caps.msaaSamples,
      generateMipmaps: false,
    });
    hdrTarget.resolveDepthBuffer = true;

    const hw = Math.max(32, renderWidth >> 1);
    const hh = Math.max(32, renderHeight >> 1);
    const qw = Math.max(16, renderWidth >> 2);
    const qh = Math.max(16, renderHeight >> 2);

    heroMaskTarget = makeColorRT(hw, hh, THREE.UnsignedByteType, true);
    ssaoTargetA = makeColorRT(hw, hh, THREE.UnsignedByteType, false);
    ssaoTargetB = makeColorRT(hw, hh, THREE.UnsignedByteType, false);
    godRaysTargetA = makeColorRT(qw, qh, caps.hdrType, false);
    godRaysTargetB = makeColorRT(qw, qh, caps.hdrType, false);

    let mw = hw;
    let mh = hh;
    for (let i = 0; i < 4; i += 1) {
      bloomMips[i] = makeColorRT(mw, mh, caps.hdrType, false);
      mw = Math.max(4, mw >> 1);
      mh = Math.max(4, mh >> 1);
    }

    gradeTarget = makeColorRT(renderWidth, renderHeight, THREE.UnsignedByteType, false);
    kuwaharaTarget = makeColorRT(renderWidth, renderHeight, THREE.UnsignedByteType, false);
    motionBlurTarget = makeColorRT(renderWidth, renderHeight, THREE.UnsignedByteType, false);

    // Update static resolution-dependent uniforms once on resize
    ssaoMat.uniforms.uResolution.value.set(hw, hh);
    gradeMat.uniforms.uGodRayTexelSize.value.set(1 / qw, 1 / qh);
    kuwaharaMat.uniforms.uTexelSize.value.set(1 / renderWidth, 1 / renderHeight);
    kuwaharaMat.uniforms.uRadius.value = 3.1 * Math.max(0.75, Math.min(1.15, currentScale));
    fxaaMat.uniforms.uInvTexSize.value.set(1 / renderWidth, 1 / renderHeight);
    // Boost micro-unsharp slightly when DRS scales down so imagery remains crisp
    fxaaMat.uniforms.uSharpenAmount.value = currentScale < 0.9 ? 0.34 : 0.22;

    hasPrevViewProj = false;
  }

  // -------------------------------------------------------------------------
  // Preset Grading Smooth Blend
  // -------------------------------------------------------------------------
  function applyPresetImmediate(preset) {
    gradeState.exposure = preset.exposure;
    gradeState.ssaoTint.setRGB(preset.ssaoTint[0], preset.ssaoTint[1], preset.ssaoTint[2]);
    gradeState.ssaoIntensity = preset.ssaoIntensity;
    gradeState.godRayColor.setRGB(preset.godRayColor[0], preset.godRayColor[1], preset.godRayColor[2]);
    gradeState.godRayIntensity = preset.godRayIntensity;
    gradeState.bloomThreshold = preset.bloomThreshold;
    gradeState.bloomStrength = preset.bloomStrength;
    gradeState.shadowColor.setRGB(preset.shadowColor[0], preset.shadowColor[1], preset.shadowColor[2]);
    gradeState.highlightColor.setRGB(preset.highlightColor[0], preset.highlightColor[1], preset.highlightColor[2]);
    gradeState.splitStrength = preset.splitStrength;
    gradeState.saturation = preset.saturation;
    gradeState.contrast = preset.contrast;
    gradeState.vignette = preset.vignette;
  }

  function setPresetGrading(presetId, immediate = false) {
    targetPresetId = normalizePresetId(presetId);
    if (immediate) {
      applyPresetImmediate(GRADING_PRESETS[targetPresetId]);
    }
  }

  function stepGrading(dt) {
    const p = GRADING_PRESETS[targetPresetId];
    const alpha = dt > 0 ? 1.0 - Math.exp(-3.8 * Math.min(dt, 0.1)) : 1.0;

    gradeState.exposure += (p.exposure - gradeState.exposure) * alpha;
    gradeState.ssaoTint.r += (p.ssaoTint[0] - gradeState.ssaoTint.r) * alpha;
    gradeState.ssaoTint.g += (p.ssaoTint[1] - gradeState.ssaoTint.g) * alpha;
    gradeState.ssaoTint.b += (p.ssaoTint[2] - gradeState.ssaoTint.b) * alpha;
    gradeState.ssaoIntensity += (p.ssaoIntensity - gradeState.ssaoIntensity) * alpha;

    gradeState.godRayColor.r += (p.godRayColor[0] - gradeState.godRayColor.r) * alpha;
    gradeState.godRayColor.g += (p.godRayColor[1] - gradeState.godRayColor.g) * alpha;
    gradeState.godRayColor.b += (p.godRayColor[2] - gradeState.godRayColor.b) * alpha;
    gradeState.godRayIntensity += (p.godRayIntensity - gradeState.godRayIntensity) * alpha;

    gradeState.bloomThreshold += (p.bloomThreshold - gradeState.bloomThreshold) * alpha;
    gradeState.bloomStrength += (p.bloomStrength - gradeState.bloomStrength) * alpha;

    gradeState.shadowColor.r += (p.shadowColor[0] - gradeState.shadowColor.r) * alpha;
    gradeState.shadowColor.g += (p.shadowColor[1] - gradeState.shadowColor.g) * alpha;
    gradeState.shadowColor.b += (p.shadowColor[2] - gradeState.shadowColor.b) * alpha;

    gradeState.highlightColor.r += (p.highlightColor[0] - gradeState.highlightColor.r) * alpha;
    gradeState.highlightColor.g += (p.highlightColor[1] - gradeState.highlightColor.g) * alpha;
    gradeState.highlightColor.b += (p.highlightColor[2] - gradeState.highlightColor.b) * alpha;

    gradeState.splitStrength += (p.splitStrength - gradeState.splitStrength) * alpha;
    gradeState.saturation += (p.saturation - gradeState.saturation) * alpha;
    gradeState.contrast += (p.contrast - gradeState.contrast) * alpha;
    gradeState.vignette += (p.vignette - gradeState.vignette) * alpha;

    ssaoMat.uniforms.uIntensity.value = gradeState.ssaoIntensity;
    godRaysMat.uniforms.uGodRayIntensity.value = gradeState.godRayIntensity;
    bloomDownMat.uniforms.uThreshold.value = gradeState.bloomThreshold;
    gradeMat.uniforms.uBloomStrength.value = gradeState.bloomStrength;
    gradeMat.uniforms.uExposure.value = gradeState.exposure;
    gradeMat.uniforms.uSplitStrength.value = gradeState.splitStrength;
    gradeMat.uniforms.uSaturation.value = gradeState.saturation;
    gradeMat.uniforms.uContrast.value = gradeState.contrast;
    gradeMat.uniforms.uVignette.value = gradeState.vignette;
  }

  function setMotionBoost(amount) {
    const clamped = Number.isFinite(amount) ? Math.max(0, Math.min(2.0, amount)) : 0;
    motionBoost = clamped;
  }

  // -------------------------------------------------------------------------
  // Pass Helpers (Zero Per-Frame Allocations)
  // -------------------------------------------------------------------------
  function runFullScreenPass(material, target) {
    fsMesh.material = material;
    renderer.setRenderTarget(target);
    renderer.render(fsScene, fsCamera);
  }

  function renderHeroMask(heroGroup, camera) {
    renderer.getClearColor(_savedClearColor);
    const savedClearAlpha = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;

    renderer.setRenderTarget(heroMaskTarget);
    renderer.autoClear = true;
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);

    if (heroGroup && heroGroup.visible) {
      _traverseStack.length = 0;
      _savedHeroMeshes.length = 0;
      _savedHeroMaterials.length = 0;

      _traverseStack.push(heroGroup);
      while (_traverseStack.length > 0) {
        const obj = _traverseStack.pop();
        if (!obj || !obj.visible) continue;
        if (obj.isMesh && !(obj.userData && obj.userData.excludeHeroMask)) {
          _savedHeroMeshes.push(obj);
          _savedHeroMaterials.push(obj.material);
          obj.material = heroMaskMaterial;
        }
        const children = obj.children;
        for (let i = 0; i < children.length; i += 1) {
          _traverseStack.push(children[i]);
        }
      }

      const prevMatrixAuto = heroGroup.matrixWorldAutoUpdate;
      const prevShadowAuto = renderer.shadowMap.autoUpdate;
      heroGroup.matrixWorldAutoUpdate = false;
      renderer.shadowMap.autoUpdate = false;
      try {
        renderer.render(heroGroup, camera);
      } finally {
        heroGroup.matrixWorldAutoUpdate = prevMatrixAuto;
        renderer.shadowMap.autoUpdate = prevShadowAuto;
        for (let i = 0; i < _savedHeroMeshes.length; i += 1) {
          _savedHeroMeshes[i].material = _savedHeroMaterials[i];
        }
        _savedHeroMeshes.length = 0;
        _savedHeroMaterials.length = 0;
      }
    }

    renderer.setClearColor(_savedClearColor, savedClearAlpha);
    renderer.autoClear = prevAutoClear;
  }

  // -------------------------------------------------------------------------
  // Main 8-Pass Render Execution
  // -------------------------------------------------------------------------
  function render({
    scene,
    camera,
    heroGroup = null,
    shadowUniforms = null,
    sunDirection = null,
    skyPresetId = null,
    dt = 0.016,
  }) {
    if (!hdrTarget) {
      resize(canvasWidth, canvasHeight, currentScale);
    }

    if (skyPresetId) {
      setPresetGrading(skyPresetId, false);
    }
    stepGrading(dt);

    // Update camera transforms once for all depth-reconstructing passes
    camera.updateMatrixWorld();
    _invProjection.copy(camera.projectionMatrixInverse);
    _curViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _invViewProj.copy(_curViewProj).invert();
    _camPos.setFromMatrixPosition(camera.matrixWorld);

    // Detect first frame or camera teleport to prevent motion-blur spikes
    if (!hasPrevViewProj || _camPos.distanceToSquared(_prevCamPos) > 625.0) {
      _prevViewProj.copy(_curViewProj);
      _prevCamPos.copy(_camPos);
      hasPrevViewProj = true;
    }

    const near = camera.near;
    const far = camera.far;

    // -----------------------------------------------------------------------
    // PASS 1: Scene (HDR + DepthTexture) + Half-Res Hero Mask
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('Scene');
    renderer.autoClear = true;
    renderer.setRenderTarget(hdrTarget);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);

    // Switching target to heroMaskTarget automatically resolves hdrTarget MSAA color + depth
    renderHeroMask(heroGroup, camera);
    if (perf) perf.endPass('Scene');

    const depthTex = hdrTarget.depthTexture;

    // -----------------------------------------------------------------------
    // PASS 2: Half-Res SSAO + Depth-Aware H/V Bilateral Blur
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('SSAO');
    ssaoMat.uniforms.tDepth.value = depthTex;
    ssaoMat.uniforms.uCameraNear.value = near;
    ssaoMat.uniforms.uCameraFar.value = far;
    // projectionMatrix.elements[5] is cot(fov / 2)
    ssaoMat.uniforms.uProjScale.value = 0.5 * camera.projectionMatrix.elements[5];
    runFullScreenPass(ssaoMat, ssaoTargetA);

    const hw = ssaoTargetA.width;
    const hh = ssaoTargetA.height;
    ssaoBlurMat.uniforms.tDepth.value = depthTex;
    ssaoBlurMat.uniforms.uCameraNear.value = near;
    ssaoBlurMat.uniforms.uCameraFar.value = far;

    // Horizontal bilateral blur
    ssaoBlurMat.uniforms.tAo.value = ssaoTargetA.texture;
    ssaoBlurMat.uniforms.uTexelStep.value.set(1 / hw, 0);
    runFullScreenPass(ssaoBlurMat, ssaoTargetB);

    // Vertical bilateral blur
    ssaoBlurMat.uniforms.tAo.value = ssaoTargetB.texture;
    ssaoBlurMat.uniforms.uTexelStep.value.set(0, 1 / hh);
    runFullScreenPass(ssaoBlurMat, ssaoTargetA);
    if (perf) perf.endPass('SSAO');

    // -----------------------------------------------------------------------
    // PASS 3: Quarter-Res Volumetric God Rays + Bilateral Smooth
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('GodRays');
    godRaysMat.uniforms.tDepth.value = depthTex;

    const staticShadowTex =
      shadowUniforms && shadowUniforms.uStaticShadowMap ? shadowUniforms.uStaticShadowMap.value : null;
    if (staticShadowTex) {
      godRaysMat.uniforms.uStaticShadowMap.value = staticShadowTex;
      godRaysMat.uniforms.uStaticShadowMatrix.value = shadowUniforms.uStaticShadowMatrix.value;
      godRaysMat.uniforms.uHasShadowMap.value = 1.0;
    } else {
      godRaysMat.uniforms.uStaticShadowMap.value = dummyWhiteTex;
      godRaysMat.uniforms.uStaticShadowMatrix.value = _identityMat4;
      godRaysMat.uniforms.uHasShadowMap.value = 0.0;
    }

    const cloudTex =
      shadowUniforms && shadowUniforms.uCloudShadowMap ? shadowUniforms.uCloudShadowMap.value : null;
    if (cloudTex) {
      godRaysMat.uniforms.uCloudShadowMap.value = cloudTex;
      godRaysMat.uniforms.uCloudOffset.value = shadowUniforms.uCloudOffset
        ? shadowUniforms.uCloudOffset.value
        : _defaultCloudOffset;
      godRaysMat.uniforms.uHasCloudShadow.value = 1.0;
    } else {
      godRaysMat.uniforms.uCloudShadowMap.value = dummyWhiteTex;
      godRaysMat.uniforms.uHasCloudShadow.value = 0.0;
    }

    if (sunDirection) {
      godRaysMat.uniforms.uSunDirection.value.copy(sunDirection).normalize();
    } else if (shadowUniforms && shadowUniforms.uSunDirection) {
      godRaysMat.uniforms.uSunDirection.value.copy(shadowUniforms.uSunDirection.value).normalize();
    }

    runFullScreenPass(godRaysMat, godRaysTargetA);

    const qw = godRaysTargetA.width;
    const qh = godRaysTargetA.height;
    godRaysBlurMat.uniforms.tDepth.value = depthTex;
    godRaysBlurMat.uniforms.uCameraNear.value = near;
    godRaysBlurMat.uniforms.uCameraFar.value = far;

    // Horizontal quarter-res bilateral smooth
    godRaysBlurMat.uniforms.tGodRays.value = godRaysTargetA.texture;
    godRaysBlurMat.uniforms.uTexelStep.value.set(1 / qw, 0);
    runFullScreenPass(godRaysBlurMat, godRaysTargetB);

    // Vertical quarter-res bilateral smooth
    godRaysBlurMat.uniforms.tGodRays.value = godRaysTargetB.texture;
    godRaysBlurMat.uniforms.uTexelStep.value.set(0, 1 / qh);
    runFullScreenPass(godRaysBlurMat, godRaysTargetA);
    if (perf) perf.endPass('GodRays');

    // -----------------------------------------------------------------------
    // PASS 4: 4-Level Progressive Bloom (Karis Downsample + Tent Upsample)
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('Bloom');
    // Mip 0: Karis prefilter downsample from full HDR
    bloomDownMat.uniforms.tInput.value = hdrTarget.texture;
    bloomDownMat.uniforms.uTexelSize.value.set(1 / renderWidth, 1 / renderHeight);
    bloomDownMat.uniforms.uUseThreshold.value = 1.0;
    runFullScreenPass(bloomDownMat, bloomMips[0]);

    // Mips 1..3: progressive box downsample
    bloomDownMat.uniforms.uUseThreshold.value = 0.0;
    for (let i = 1; i < 4; i += 1) {
      const src = bloomMips[i - 1];
      bloomDownMat.uniforms.tInput.value = src.texture;
      bloomDownMat.uniforms.uTexelSize.value.set(1 / src.width, 1 / src.height);
      runFullScreenPass(bloomDownMat, bloomMips[i]);
    }

    // Additive tent-filter upsample 3 -> 2 -> 1 -> 0
    renderer.autoClear = false;
    for (let i = 3; i > 0; i -= 1) {
      const src = bloomMips[i];
      const dst = bloomMips[i - 1];
      bloomUpMat.uniforms.tInput.value = src.texture;
      bloomUpMat.uniforms.uTexelSize.value.set(1 / src.width, 1 / src.height);
      runFullScreenPass(bloomUpMat, dst);
    }
    renderer.autoClear = true;
    if (perf) perf.endPass('Bloom');

    // -----------------------------------------------------------------------
    // PASS 5: Combine + AgX Tone Mapping + Split Toning + Vignette
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('Grade');
    gradeMat.uniforms.tHdr.value = hdrTarget.texture;
    gradeMat.uniforms.tDepth.value = depthTex;
    gradeMat.uniforms.tSsao.value = ssaoTargetA.texture;
    gradeMat.uniforms.tGodRays.value = godRaysTargetA.texture;
    gradeMat.uniforms.tBloom.value = bloomMips[0].texture;
    gradeMat.uniforms.uCameraNear.value = near;
    gradeMat.uniforms.uCameraFar.value = far;
    runFullScreenPass(gradeMat, gradeTarget);
    if (perf) perf.endPass('Grade');

    // -----------------------------------------------------------------------
    // PASS 6: 8-Sector Anisotropic Kuwahara Painterly Filter
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('Kuwahara');
    kuwaharaMat.uniforms.tInput.value = gradeTarget.texture;
    kuwaharaMat.uniforms.tHeroMask.value = heroMaskTarget.texture;
    kuwaharaMat.uniforms.tDepth.value = depthTex;
    runFullScreenPass(kuwaharaMat, kuwaharaTarget);
    if (perf) perf.endPass('Kuwahara');

    // -----------------------------------------------------------------------
    // PASS 7: Hero-Masked Velocity Motion Blur
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('MotionBlur');
    motionBlurMat.uniforms.tInput.value = kuwaharaTarget.texture;
    motionBlurMat.uniforms.tDepth.value = depthTex;
    motionBlurMat.uniforms.tHeroMask.value = heroMaskTarget.texture;
    // Scale camera velocity dynamically with boost impulse
    motionBlurMat.uniforms.uMotionScale.value = 0.36 + motionBoost * 0.72;
    motionBlurMat.uniforms.uMotionBoost.value = motionBoost;
    runFullScreenPass(motionBlurMat, motionBlurTarget);
    if (perf) perf.endPass('MotionBlur');

    // -----------------------------------------------------------------------
    // PASS 8: FXAA + Micro Unsharp + 1/255 Triangular Dither -> Screen
    // -----------------------------------------------------------------------
    if (perf) perf.beginPass('FXAA');
    fxaaMat.uniforms.tInput.value = motionBlurTarget.texture;
    fsMesh.material = fxaaMat;
    renderer.setRenderTarget(null);
    renderer.setViewport(0, 0, canvasWidth, canvasHeight);
    renderer.render(fsScene, fsCamera);
    if (perf) perf.endPass('FXAA');

    // Latch previous-frame matrix & camera position for next frame's motion vectors
    _prevViewProj.copy(_curViewProj);
    _prevCamPos.copy(_camPos);
  }

  function getCapabilities() {
    return caps;
  }

  function dispose() {
    disposeTargets();
    fsGeometry.dispose();
    dummyWhiteTex.dispose();
    heroMaskMaterial.dispose();
    ssaoMat.dispose();
    ssaoBlurMat.dispose();
    godRaysMat.dispose();
    godRaysBlurMat.dispose();
    bloomDownMat.dispose();
    bloomUpMat.dispose();
    gradeMat.dispose();
    kuwaharaMat.dispose();
    motionBlurMat.dispose();
    fxaaMat.dispose();
  }

  return {
    resize,
    setPresetGrading,
    setMotionBoost,
    render,
    getCapabilities,
    dispose,
  };
}
