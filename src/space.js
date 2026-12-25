// Foundry City V3 — space lane (Phase B): planet VELA-9, clouds, atmosphere,
// Milky Way sky dome, star layers, relay satellite and the shared world clock.
//
// Fully procedural (no textures, no models, no external assets, no new deps).
// createSpace({ scene, camera, renderer, reducedMotion, seed, quality }) -> handle
//
// Integration notes for the parent scene:
//  - camera.far must be >= 1100 (sky dome radius is 600); the old initAtmosphere()
//    sky dome + star points must be removed so they do not overlap this group.
//  - The planet is lit by the clock's sun vector inside its own shader; it does not
//    read scene lights and it is not affected by scene.fog (ShaderMaterials, fog off).
//  - Call space.update(dt, t) once per frame from the main animate() loop.
//  - All colours are authored in linear space and passed through three's
//    tonemapping/colorspace chunks, so the group matches built-in materials both
//    when rendered straight to the canvas and through EffectComposer + OutputPass.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const SPACE_RADIUS = 22;
export const SPACE_PLANET_Y = -22.6;
export const SPACE_LOOP_PERIOD = 160; // planet day/dusk loop (seconds, accelerated)
export const SPACE_SKY_PERIOD = 640; // galaxy precession, 4x slower than the loop
export const SPACE_SAT_PERIOD = 48; // relay satellite orbit
export const SPACE_HERO_PHASE = 0.32; // reduced-motion freeze phase (warm rim, core in view)
export const SPACE_SAT_ORBIT = 26; // 1.2 R
export const SPACE_SAT_INCLINATION = (18 * Math.PI) / 180;
export const SPACE_SKY_RADIUS = 600;

// Camera framing validated in the probe (fov 35 at aspect 1.6, far >= 1100).
export const SPACE_CAMERA_HINT = Object.freeze({
  position: [7, 22, 78],
  target: [0, 1.5, -1],
  fov: 35,
  aspect: 1.6,
  farMin: 1100,
  note: 'parent RIG_BASE_POS (3, 12.4, 49.8) -> (0.55, 3, 0) frames equally well at fov 35',
});

// Milky Way orientation solved for the Foundry City default camera: the core sits
// just above the planet limb in the upper-left, the band sweeps across the top to the
// right. The sky precesses around `precessionAxis` (8 deg off the core) so the core
// stays in frame through the whole loop while the band pivots around it.
export const SPACE_GALAXY = Object.freeze({
  coreDir: [-0.2821, -0.1317, -0.9503],
  bandGuide: [0.1353, 0.0363, -0.9901],
  bandNormal: [0.3747, -0.927, 0.0173],
  precessionAxis: [-0.2896, -0.0634, -0.955],
});

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fabric = (v, m) => ((v % m) + m) % m;

// Deterministic PRNG (mulberry32) so every star / seed is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure world-clock evaluation. All animated space state is derived from one
 * elapsed time (seconds) so the loop is seamless at t = 0 / 160 s and every
 * angle is deterministic.
 * @param {number} elapsedSeconds
 * @returns {{loopPhase:number,dayPhase:number,sunDir:number[],solarFactor:number,galaxyAngle:number,satAngle:number,period:number,cloudAngleA:number,cloudAngleB:number,elapsed:number}}
 */
export function spaceClockAt(elapsedSeconds = 0) {
  const elapsed = Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0;
  const loopPhase = fabric(elapsed, SPACE_LOOP_PERIOD) / SPACE_LOOP_PERIOD;
  const dayPhase = loopPhase;
  const a = dayPhase * TAU;
  // Sun rides a tilted orbit around the planet: elevation swings from -0.14 (polar
  // night at the city) to +0.86 (high noon), so the city pole sees day, dusk and night.
  const elev = 0.36 + 0.5 * Math.cos(a);
  const az = a - 1.324;
  const ce = Math.sqrt(Math.max(0, 1 - elev * elev));
  const sunDir = [Math.sin(az) * ce, elev, Math.cos(az) * ce];
  // City sits on the north pole -> cityNormal = (0, 1, 0) -> dot = sunDir.y.
  const solarFactor = clamp(0.18 + 0.82 * Math.max(0, sunDir[1]), 0.18, 1.0);
  const galaxyAngle = fabric((elapsed / SPACE_SKY_PERIOD) * TAU, TAU);
  const satAngle = fabric((elapsed / SPACE_SAT_PERIOD) * TAU, TAU);
  const cloudAngleA = fabric((elapsed / SPACE_LOOP_PERIOD) * TAU, TAU);
  const cloudAngleB = fabric((elapsed / SPACE_LOOP_PERIOD) * 1.32 * TAU, TAU);
  return {
    loopPhase,
    dayPhase,
    sunDir,
    solarFactor,
    galaxyAngle,
    satAngle,
    period: SPACE_LOOP_PERIOD,
    cloudAngleA,
    cloudAngleB,
    elapsed,
  };
}

// ------------------------------------------------------------------ GLSL

const GLSL_NOISE = /* glsl */ `
  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i);
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    return mix(
      mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
      mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
      f.z
    );
  }
  float fbm3(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      s += a * vnoise(p);
      p = p * 2.07 + vec3(1.7, 9.2, 3.4);
      a *= 0.5;
    }
    return s / 0.875;
  }
  float fbm4(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * vnoise(p);
      p = p * 2.03 + vec3(1.7, 9.2, 3.4);
      a *= 0.5;
    }
    return s / 0.9375;
  }
`;

const PLANET_VERT = /* glsl */ `
  varying vec3 vObjDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vObjDir = normalize(position);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PLANET_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uSeed;
  uniform float uGain;
  varying vec3 vObjDir;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  ${GLSL_NOISE}
  void main() {
    vec3 p = normalize(vObjDir);
    float lat = p.y;

    // --- terrain: domain-warped 4-octave fbm on the unit sphere (no seams, no uv)
    vec3 q = p * 1.62 + vec3(uSeed * 0.013, 3.1, uSeed * 0.007);
    vec3 warp = vec3(
      vnoise(p * 1.15 + vec3(0.0, 4.2, 1.3)),
      vnoise(p * 1.15 + vec3(5.7, 0.4, 8.8)),
      vnoise(p * 1.15 + vec3(9.1, 2.6, 0.7))
    ) - 0.5;
    q += warp * 0.62;
    float elev = fbm4(q);
    float fine = fbm3(q * 3.4 + vec3(11.0, 4.0, 7.0));
    float coast = fbm3(q * 6.2 + vec3(3.0, 8.0, 5.0));
    elev = elev + (fine - 0.5) * 0.20 + (coast - 0.5) * 0.075;

    float land = smoothstep(0.532, 0.572, elev);
    float shelf = smoothstep(0.470, 0.540, elev) * (1.0 - land);

    // --- ice: broken pale-cyan sheets toward both poles (peek out around the crown)
    float iceN = fbm3(p * 4.6 + vec3(uSeed * 0.005, 21.0, 5.0));
    float ice = smoothstep(0.78, 0.93, abs(lat) + (iceN - 0.5) * 0.26);

    // --- albedo palette (linear)
    vec3 deep = vec3(0.0040, 0.014, 0.058);
    vec3 mid  = vec3(0.0065, 0.038, 0.100);
    vec3 shal = vec3(0.018, 0.135, 0.160);
    vec3 ocean = mix(deep, mid, smoothstep(0.30, 0.52, elev));
    ocean = mix(ocean, shal, shelf * 0.85);
    // slow latitudinal current bands in the open ocean
    float swirl = fbm3(vec3(p.x * 2.4, p.y * 7.5, p.z * 2.4) + vec3(5.0, 1.0, 2.0));
    ocean += vec3(0.008, 0.048, 0.058) * smoothstep(0.50, 0.74, swirl) * 0.8;

    vec3 landLow  = vec3(0.018, 0.026, 0.050);
    vec3 landHigh = vec3(0.050, 0.062, 0.092);
    vec3 landC = mix(landLow, landHigh, smoothstep(0.56, 0.80, elev));
    landC += vec3(0.020, 0.038, 0.046) * smoothstep(0.52, 0.78, fine);

    vec3 albedo = mix(ocean, landC, land);
    vec3 iceC = mix(vec3(0.13, 0.30, 0.40), vec3(0.44, 0.66, 0.76), smoothstep(0.42, 0.82, iceN));
    albedo = mix(albedo, iceC, ice);

    // --- lighting from the clock sun (world space)
    vec3 N = normalize(vWorldNormal);
    float ndl = dot(N, uSunDir);
    float wrap = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);
    float day = smoothstep(-0.14, 0.30, ndl);
    float dusk = smoothstep(-0.24, 0.02, ndl) * (1.0 - smoothstep(0.02, 0.36, ndl));
    vec3 sunCol = vec3(1.0, 0.94, 0.86);
    vec3 duskCol = vec3(1.0, 0.46, 0.28);
    vec3 lightCol = mix(sunCol, duskCol, dusk * 0.9);
    float diff = 0.08 + 1.02 * pow(wrap, 1.9);
    vec3 col = albedo * lightCol * diff * day * uGain;

    // faint blue night-side fill so the sphere silhouette never goes fully black
    col += albedo * vec3(0.10, 0.17, 0.34) * 0.30;

    // subtle ocean glint near the sub-solar point (smooth water only)
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(V + uSunDir);
    float spec = pow(max(dot(N, H), 0.0), 64.0);
    col += vec3(0.24, 0.44, 0.55) * spec * (1.0 - land) * (1.0 - ice) * (0.25 + shelf) * day * 0.42;

    gl_FragColor = vec4(max(col, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const CLOUD_VERT = /* glsl */ `
  varying vec3 vObjDir;
  varying vec3 vWorldNormal;
  void main() {
    vObjDir = normalize(position);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CLOUD_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uSeed;
  uniform float uOpacity;
  uniform float uGain;
  varying vec3 vObjDir;
  varying vec3 vWorldNormal;
  ${GLSL_NOISE}
  void main() {
    vec3 p = normalize(vObjDir);
    // shear by latitude -> sweeping cloud bands that curl like a gas-giant/ocean world
    float shear = (p.y * p.y) * 2.4 + p.y * 0.9;
    float cs = cos(shear);
    float sn = sin(shear);
    vec3 q = vec3(cs * p.x - sn * p.z, p.y, sn * p.x + cs * p.z);
    vec3 n = vec3(q.x, q.y * 2.9, q.z) * 2.35 + vec3(uSeed * 0.011, 0.0, uSeed * 0.007);
    float bands = fbm4(n);
    float fine = fbm3(n * 3.2 + vec3(17.0, 3.0, 9.0));
    float grain = vnoise(n * 11.0 + vec3(3.0, 1.0, 7.0));
    float cover = bands + (fine - 0.5) * 0.30 + (grain - 0.5) * 0.17;
    float a = smoothstep(0.560, 0.715, cover);
    // thin feathery edges
    a *= 0.58 + 0.42 * smoothstep(0.32, 0.78, fine);
    // keep a faint clear halo right above the crown so the city edge stays crisp
    a *= 1.0 - 0.55 * smoothstep(0.74, 0.92, p.y);

    vec3 N = normalize(vWorldNormal);
    float ndl = dot(N, uSunDir);
    float day = smoothstep(-0.12, 0.30, ndl);
    float dusk = smoothstep(-0.22, 0.02, ndl) * (1.0 - smoothstep(0.02, 0.34, ndl));
    vec3 cool = vec3(0.25, 0.39, 0.55);
    vec3 warm = vec3(0.90, 0.48, 0.30);
    vec3 col = mix(cool, warm, dusk * 0.9) * (0.06 + 0.76 * day * (0.45 + 0.55 * clamp(ndl * 0.5 + 0.5, 0.0, 1.0)));
    col += vec3(0.025, 0.045, 0.085); // ambient
    float alpha = a * uOpacity * mix(0.16, 1.0, day);
    gl_FragColor = vec4(col * uGain, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const ATMO_VERT = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ATMO_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uGain;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  void main() {
    vec3 N = normalize(vWorldNormal);       // outward normal on the far shell (BackSide)
    vec3 V = normalize(cameraPosition - vWorldPos);
    float nv = clamp(-dot(N, V), 0.0, 1.0); // 1 at disc centre, ~0.29 at planet limb, 0 at shell edge
    float rim = pow(1.0 - nv, 3.0) * smoothstep(0.0, 0.34, nv);
    float sunFacing = dot(N, uSunDir);
    float day = smoothstep(-0.28, 0.55, sunFacing);
    float dusk = smoothstep(-0.38, 0.04, sunFacing) * (1.0 - smoothstep(0.04, 0.46, sunFacing));
    vec3 cool = vec3(0.16, 0.46, 0.95);
    vec3 warm = vec3(0.95, 0.42, 0.20);
    vec3 col = mix(cool, warm, dusk * 0.88);
    float inten = rim * (0.14 + 0.90 * day + 0.82 * dusk);
    gl_FragColor = vec4(col * inten * uGain, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uBandNormal;
  uniform vec3 uBandTangent;
  uniform vec3 uCoreDir;
  uniform float uSeed;
  uniform float uGain;
  varying vec3 vDir;
  ${GLSL_NOISE}
  void main() {
    vec3 dir = normalize(vDir);
    float u = dot(dir, uBandTangent); // coordinate along the galactic plane
    float h = dot(dir, uBandNormal);
    float coreDot = clamp(dot(dir, uCoreDir), -1.0, 1.0);
    float c01 = clamp(coreDot * 0.5 + 0.5, 0.0, 1.0);
    float coreTight = pow(c01, 700.0);
    float coreWide = pow(c01, 46.0);

    // warp the galactic plane a little so the band is organic, never a ruler line
    vec3 wq = dir * 2.7 + vec3(uSeed * 0.0037, 0.0, uSeed * 0.0051);
    float w1 = vnoise(wq) - 0.5;
    float w2 = vnoise(wq * 2.3 + vec3(3.7, 1.1, 8.2)) - 0.5;
    float hw = h + w1 * 0.040 + w2 * 0.016;

    float spine = exp(-hw * hw / 0.0014); // thin bright ridge in the galactic plane
    float band = exp(-hw * hw / 0.0105); // sigma ~0.10 in dot space
    float halo = exp(-hw * hw / 0.085);

    vec3 col = vec3(0.0035, 0.0050, 0.0125); // deep space floor (never pure black)
    float bright = 0.0;
    float dust = 0.0;
    float detail = 0.5;

    if (band + halo * 0.35 + spine > 0.018) {
      vec3 q2 = dir * 9.5 + vec3(1.3, 7.1, 2.9);
      float f1 = fbm4(q2);
      float f2 = fbm3(q2 * 2.7 + vec3(4.0, 9.0, 2.0));
      float f3 = vnoise(dir * 52.0 + vec3(6.0, 2.0, 9.0)); // stellar granulation
      detail = f1;
      // dust lanes: noise stretched ALONG the galactic plane -> long dark rifts
      float laneA = vnoise(vec3(u * 5.5, hw * 34.0, 2.0 + uSeed * 0.01));
      float laneB = vnoise(vec3(u * 13.0, hw * 62.0, 7.0));
      float laneC = vnoise(vec3(u * 3.1 + 4.0, hw * 16.0, 11.0));
      dust = smoothstep(0.50, 0.70, laneA * 0.62 + laneB * 0.38);
      dust = clamp(dust + smoothstep(0.56, 0.78, laneC) * 0.35, 0.0, 1.0) * exp(-hw * hw / 0.016);

      // star-cloud granulation: bright speckle clumps inside the band
      float clumps = smoothstep(0.62, 0.86, f3 * 0.6 + f2 * 0.55);
      float mottled = 0.10 + 0.92 * f1 + 0.66 * (f2 - 0.5) + 0.55 * clumps;
      float coreBoost = 0.30 + 0.90 * coreWide;
      bright = band * mottled * coreBoost;
      bright += spine * (0.16 + 0.34 * f1);
      bright += halo * 0.035 * (0.30 + 0.70 * f1);
      bright *= 1.0 - 0.86 * dust;
      // compact warm bulge + medium glow, added after dust so the centre stays bright
      bright += coreTight * (0.72 + 0.28 * band) * (0.55 + 0.55 * f1) * 2.3;
      bright += coreWide * band * 0.42 * (0.45 + 0.55 * f1);
      // dark rift splitting the band through the arms (weaker inside the bulge)
      bright *= 1.0 - 0.66 * exp(-pow((hw - 0.004) / 0.015, 2.0)) * smoothstep(0.28, 0.66, f2) * (1.0 - 0.85 * coreTight);
    }

    // colour grade: cool blue arms -> grey-violet -> ivory/warm amber core
    vec3 coolBlue = vec3(0.26, 0.42, 0.80);
    vec3 armGrey  = vec3(0.60, 0.68, 0.88);
    vec3 ivory    = vec3(1.00, 0.90, 0.74);
    vec3 amber    = vec3(1.00, 0.60, 0.34);
    vec3 bandCol = mix(coolBlue, armGrey, smoothstep(0.30, 0.80, detail));
    bandCol = mix(bandCol, ivory, clamp(coreWide * 0.85, 0.0, 1.0));
    bandCol = mix(bandCol, amber, clamp(coreTight * 0.7, 0.0, 1.0));
    col += bandCol * bright * 0.44;

    // soft violet/blue nebulosity away from the band
    float neb = vnoise(dir * 2.1 + vec3(31.0, 12.0, 4.0));
    col += vec3(0.012, 0.018, 0.050) * smoothstep(0.52, 0.90, neb) * (0.35 + 0.65 * halo);

    // dither to kill 8-bit banding in the dark gradients
    float dither = (hash13(vec3(gl_FragCoord.xy, 1.7)) - 0.5) * (1.6 / 255.0);
    col = max(col * uGain + dither, 0.0);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const STAR_VERT = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uPixelRatio;
  uniform float uTime;
  uniform float uTwinkle;
  uniform float uBrightness;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(-mv.z, 1.0);
    gl_PointSize = clamp(aSize * uPixelRatio * (700.0 / dist), 1.0, 9.0);
    float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * (0.7 + aSize * 0.55) + position.x * 0.37 + position.y * 0.21));
    vColor = aColor * uBrightness * tw;
  }
`;

const STAR_FRAG = /* glsl */ `
  varying vec3 vColor;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = length(d) * 2.0;
    if (r > 1.0) discard;
    float soft = pow(1.0 - r, 2.6);
    float core = smoothstep(0.42, 0.0, r);
    gl_FragColor = vec4(vColor * (soft + core * 0.85), soft + core * 0.4);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ------------------------------------------------------------------ factory

/**
 * Build the VELA-9 space layer and add it to `scene`.
 * @param {object} opts
 * @param {THREE.Scene} opts.scene
 * @param {THREE.Camera} [opts.camera]
 * @param {THREE.WebGLRenderer} [opts.renderer]
 * @param {boolean} [opts.reducedMotion=false]
 * @param {number} [opts.seed=9009]
 * @param {'high'|'low'} [opts.quality='high']
 */
export function createSpace({ scene, camera = null, renderer = null, reducedMotion = false, seed = 9009, quality = 'high' } = {}) {
  if (!scene || typeof scene.add !== 'function') throw new Error('createSpace: { scene } is required');
  const q = quality === 'low' ? 'low' : 'high';
  const low = q === 'low';
  const R = SPACE_RADIUS;
  const rand = rng(seed);

  const pixelRatio =
    typeof window !== 'undefined'
      ? clamp(Math.min(renderer?.getPixelRatio?.() ?? window.devicePixelRatio ?? 1, 1.5), 1, 1.5)
      : 1;

  const group = new THREE.Group();
  group.name = 'space-v3';

  const shared = {
    uSunDir: { value: new THREE.Vector3(0, 0.86, 0.5) },
    uSeed: { value: (seed % 997) * 0.37 },
    uTime: { value: 0 },
  };

  // ---------------------------------------------------------------- sky root (galaxy + stars)
  const skyRoot = new THREE.Group();
  skyRoot.name = 'space-sky-root';
  group.add(skyRoot);

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uBandNormal: { value: new THREE.Vector3(...SPACE_GALAXY.bandNormal).normalize() },
      uBandTangent: {
        value: new THREE.Vector3(...SPACE_GALAXY.bandNormal).normalize().cross(new THREE.Vector3(...SPACE_GALAXY.coreDir).normalize()).normalize(),
      },
      uCoreDir: { value: new THREE.Vector3(...SPACE_GALAXY.coreDir).normalize() },
      uSeed: shared.uSeed,
      uGain: { value: 1.0 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: true,
  });
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(SPACE_SKY_RADIUS, low ? 32 : 48, low ? 20 : 32), skyMat);
  skyDome.name = 'space-milkyway-dome';
  skyDome.renderOrder = -20;
  skyDome.frustumCulled = false;
  skyRoot.add(skyDome);

  // ---------------------------------------------------------------- star layers
  const bandN = new THREE.Vector3(...SPACE_GALAXY.bandNormal).normalize();
  function makeStarLayer({ count, radiusMin, radiusMax, sizeMin, sizeMax, brightness, twinkle, bandBias = 0 }) {
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      // uniform on the sphere, optionally squeezed toward the galactic band so
      // the Milky Way reads as a dense star cloud, not just a glow
      const z = rand() * 2 - 1;
      const phi = rand() * TAU;
      const s = Math.sqrt(Math.max(0, 1 - z * z));
      let dx = Math.cos(phi) * s;
      let dy = z;
      let dz = Math.sin(phi) * s;
      if (bandBias > 0) {
        const k = rand() < bandBias ? rand() * 0.085 : 0.3 + rand() * 0.7;
        const d = dx * bandN.x + dy * bandN.y + dz * bandN.z;
        dx -= bandN.x * d * (1 - k);
        dy -= bandN.y * d * (1 - k);
        dz -= bandN.z * d * (1 - k);
        const inv = 1 / Math.max(1e-5, Math.hypot(dx, dy, dz));
        dx *= inv; dy *= inv; dz *= inv;
      }
      const r = radiusMin + Math.pow(rand(), 0.7) * (radiusMax - radiusMin);
      pos[i * 3] = dx * r;
      pos[i * 3 + 1] = dy * r;
      pos[i * 3 + 2] = dz * r;
      // muted colour temperatures: blue-white / white / peach
      const t = rand();
      if (t < 0.42) c.setRGB(0.78, 0.86, 1.0);
      else if (t < 0.74) c.setRGB(0.95, 0.95, 1.0);
      else if (t < 0.92) c.setRGB(1.0, 0.86, 0.72);
      else c.setRGB(1.0, 0.72, 0.56);
      const mag = 0.55 + Math.pow(rand(), 2.2) * 0.45;
      col[i * 3] = c.r * mag;
      col[i * 3 + 1] = c.g * mag;
      col[i * 3 + 2] = c.b * mag;
      size[i] = sizeMin + Math.pow(rand(), 3.0) * (sizeMax - sizeMin);
      if (rand() < 0.02) size[i] = sizeMax * (1.0 + rand() * 0.45); // a few bright hero stars
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radiusMax + 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: pixelRatio },
        uTime: shared.uTime,
        uTwinkle: { value: twinkle },
        uBrightness: { value: brightness },
      },
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
      toneMapped: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = -19;
    return pts;
  }

  const brightCount = low ? 2200 : 5200;
  const faintCount = low ? 2800 : 6500;
  const starsBright = makeStarLayer({ count: brightCount, radiusMin: 500, radiusMax: 560, sizeMin: 1.7, sizeMax: 4.8, brightness: 1.55, twinkle: 0.16, bandBias: 0.42 });
  starsBright.name = 'space-stars-bright';
  skyRoot.add(starsBright);

  // second, denser layer lives in its own root so it can drift at a slightly
  // different rate around the same celestial pole (parallax between the layers)
  const starFaintRoot = new THREE.Group();
  starFaintRoot.name = 'space-stars-faint-root';
  skyRoot.add(starFaintRoot);
  const starsFaint = makeStarLayer({ count: faintCount, radiusMin: 470, radiusMax: 555, sizeMin: 1.0, sizeMax: 2.2, brightness: 1.05, twinkle: 0.10, bandBias: 0.60 });
  starsFaint.name = 'space-stars-faint';
  starFaintRoot.add(starsFaint);

  // ---------------------------------------------------------------- planet
  const planetMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: shared.uSunDir,
      uSeed: shared.uSeed,
      uGain: { value: 1.0 },
    },
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    fog: false,
    toneMapped: true,
  });
  const planetGeo = new THREE.SphereGeometry(R, low ? 64 : 128, low ? 40 : 80);
  const planet = new THREE.Mesh(planetGeo, planetMat);
  planet.name = 'space-planet-vela9';
  planet.position.set(0, SPACE_PLANET_Y, 0);
  planet.renderOrder = 0;
  group.add(planet);

  // ---------------------------------------------------------------- cloud shells (differential drift)
  function makeCloudShell({ radius, seedOffset, opacity, driftKey }) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: shared.uSunDir,
        uSeed: { value: shared.uSeed.value + seedOffset },
        uOpacity: { value: opacity },
        uGain: { value: 1.0 },
      },
      vertexShader: CLOUD_VERT,
      fragmentShader: CLOUD_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      fog: false,
      toneMapped: true,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, low ? 48 : 96, low ? 32 : 64), mat);
    mesh.position.set(0, SPACE_PLANET_Y, 0);
    mesh.renderOrder = driftKey;
    mesh.name = driftKey === 1 ? 'space-clouds-outer' : 'space-clouds-inner';
    return mesh;
  }
  const cloudsA = makeCloudShell({ radius: R * 1.008, seedOffset: 0.0, opacity: 0.74, driftKey: 1 });
  const cloudsB = makeCloudShell({ radius: R * 1.018, seedOffset: 41.7, opacity: 0.42, driftKey: 2 });
  group.add(cloudsA, cloudsB);

  // ---------------------------------------------------------------- atmosphere rim
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: shared.uSunDir,
      uGain: { value: 1.0 },
    },
    vertexShader: ATMO_VERT,
    fragmentShader: ATMO_FRAG,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: true,
  });
  const atmosphere = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, low ? 48 : 96, low ? 32 : 64), atmoMat);
  atmosphere.name = 'space-atmosphere-rim';
  atmosphere.position.set(0, SPACE_PLANET_Y, 0);
  atmosphere.renderOrder = 3;
  group.add(atmosphere);

  // ---------------------------------------------------------------- relay satellite on an inclined orbit
  const satOrbit = new THREE.Group();
  satOrbit.name = 'space-relay-orbit';
  satOrbit.position.set(0, SPACE_PLANET_Y, 0);
  group.add(satOrbit);

  const satAxis = new THREE.Vector3(0, Math.cos(SPACE_SAT_INCLINATION), -Math.sin(SPACE_SAT_INCLINATION)).normalize();
  const orbitPoint = (a, r = SPACE_SAT_ORBIT) =>
    new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * Math.sin(SPACE_SAT_INCLINATION) * r, Math.sin(a) * Math.cos(SPACE_SAT_INCLINATION) * r);

  // faint full orbit ring
  {
    const segs = 160;
    const pts = new Float32Array(segs * 3);
    for (let i = 0; i < segs; i++) {
      const p = orbitPoint((i / segs) * TAU);
      pts[i * 3] = p.x; pts[i * 3 + 1] = p.y; pts[i * 3 + 2] = p.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const ring = new THREE.LineLoop(
      g,
      new THREE.LineBasicMaterial({ color: 0x3f78b8, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })
    );
    ring.name = 'space-relay-orbit-ring';
    ring.frustumCulled = false;
    satOrbit.add(ring);
  }

  // satellite body (built at orbit parameter a = 0)
  // one merged, vertex-coloured mesh keeps the whole relay bus in a single draw call
  const satBody = new THREE.Group();
  satBody.name = 'space-relay-satellite';
  satBody.position.copy(orbitPoint(0));
  satOrbit.add(satBody);
  {
    const painted = (geo, rgb) => {
      const g = geo.index ? geo.toNonIndexed() : geo;
      const n = g.getAttribute('position').count;
      const c = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { c[i * 3] = rgb[0]; c[i * 3 + 1] = rgb[1]; c[i * 3 + 2] = rgb[2]; }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return g;
    };
    const hull = painted(new THREE.IcosahedronGeometry(0.78, 1), [0.58, 0.64, 0.74]);
    const panelGeo = new THREE.BoxGeometry(1.25, 0.05, 0.66);
    const panelL = painted(panelGeo.clone().translate(-1.35, 0, 0), [0.14, 0.32, 0.58]);
    const panelR = painted(panelGeo.clone().translate(1.35, 0, 0), [0.14, 0.32, 0.58]);
    const mast = painted(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 6).translate(0, -0.95, 0), [0.40, 0.46, 0.54]);
    panelGeo.dispose();
    const merged = mergeGeometries([hull, panelL, panelR, mast], false);
    hull.dispose(); panelL.dispose(); panelR.dispose(); mast.dispose();
    const bus = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
    bus.name = 'relay-bus';
    satBody.add(bus);
  }
  const beaconMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 1.6, 2.6), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: true });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 8), beaconMat);
  beacon.name = 'relay-beacon';
  beacon.position.set(0, -1.55, 0);
  satBody.add(beacon);

  // additive gradient trail behind the satellite (fixed geometry, moves with satOrbit)
  {
    const N = 26;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const k = i / (N - 1);
      const p = orbitPoint(-0.02 - k * 0.72);
      pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
      const f = Math.pow(1 - k, 2.2);
      col[i * 3] = 0.32 * f; col[i * 3 + 1] = 0.72 * f; col[i * 3 + 2] = 1.0 * f;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const trail = new THREE.Line(
      g,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: true })
    );
    trail.name = 'relay-trail';
    trail.frustumCulled = false;
    satOrbit.add(trail);
  }

  // ---------------------------------------------------------------- attach
  scene.add(group);

  // ---------------------------------------------------------------- clock state + apply
  const skyAxis = new THREE.Vector3(...SPACE_GALAXY.precessionAxis).normalize();
  let elapsed = reducedMotion ? SPACE_HERO_PHASE * SPACE_LOOP_PERIOD : 0;
  let pinned = !!reducedMotion; // pinned = clock holds its current time (setPhase / reduced motion)
  let frozen = !!reducedMotion; // frozen = reduced motion: update() does no work at all
  let disposed = false;
  let current = spaceClockAt(elapsed);

  function apply() {
    current = spaceClockAt(elapsed);
    const s = current.sunDir;
    shared.uSunDir.value.set(s[0], s[1], s[2]);
    shared.uTime.value = elapsed;

    // sky precession (galaxy + bright stars) and the faint layer's slower drift
    skyRoot.quaternion.setFromAxisAngle(skyAxis, current.galaxyAngle);
    starFaintRoot.quaternion.setFromAxisAngle(skyAxis, -current.galaxyAngle * 0.16);

    // differential cloud drift
    cloudsA.rotation.y = current.cloudAngleA;
    cloudsB.rotation.y = current.cloudAngleB;

    // relay satellite orbit + beacon pulse (period 6 s, derived from the same clock)
    satOrbit.quaternion.setFromAxisAngle(satAxis, -current.satAngle);
    beacon.scale.setScalar(0.85 + 0.28 * Math.sin((elapsed / 6) * TAU));
    beaconMat.opacity = 0.72 + 0.24 * Math.sin((elapsed / 6) * TAU);
  }
  apply();

  // ---------------------------------------------------------------- public API
  function update(dt = 0, t) {
    if (disposed || frozen) return current;
    if (!pinned) {
      if (dt > 0) elapsed += dt;
      else if (typeof t === 'number' && Number.isFinite(t) && t >= 0) elapsed = t; // fixed-time fallback
    }
    apply();
    return current;
  }

  /** Pin the clock to a deterministic loop phase (0..1). Pass null to unpin. */
  function setPhase(p) {
    if (disposed) return current;
    if (p === null || p === undefined) {
      pinned = false;
      return current;
    }
    elapsed = fabric(Number(p) || 0, 1) * SPACE_LOOP_PERIOD;
    pinned = true;
    apply();
    return current;
  }

  function reset() {
    if (disposed) return current;
    elapsed = frozen ? SPACE_HERO_PHASE * SPACE_LOOP_PERIOD : 0;
    pinned = frozen;
    apply();
    return current;
  }

  function setReducedMotion(flag) {
    if (disposed) return;
    const on = !!flag;
    if (on) {
      frozen = true;
      pinned = true;
      elapsed = SPACE_HERO_PHASE * SPACE_LOOP_PERIOD;
      apply();
    } else {
      frozen = false;
      pinned = false;
    }
  }

  function getClock() {
    const c = spaceClockAt(elapsed);
    return {
      loopPhase: c.loopPhase,
      dayPhase: c.dayPhase,
      sunDir: c.sunDir,
      solarFactor: c.solarFactor,
      galaxyAngle: c.galaxyAngle,
      satAngle: c.satAngle,
      period: c.period,
      cloudAngleA: c.cloudAngleA,
      cloudAngleB: c.cloudAngleB,
      elapsed: c.elapsed,
      pinned,
      frozen,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(group);
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.dispose();
      }
    });
    group.clear();
  }

  // ---------------------------------------------------------------- stats
  let triangles = 0;
  let draws = 0;
  group.traverse((o) => {
    if (o.isMesh || o.isPoints || o.isLine) {
      draws += 1;
      const g = o.geometry;
      if (g) {
        const n = g.index ? g.index.count : g.getAttribute('position')?.count || 0;
        triangles += o.isMesh ? n / 3 : 0;
      }
    }
  });

  const stats = {
    quality: q,
    draws,
    triangles: Math.round(triangles),
    planet: { radius: R, centerY: SPACE_PLANET_Y, segments: low ? [64, 40] : [128, 80] },
    clouds: 2,
    stars: { bright: brightCount, faint: faintCount, total: brightCount + faintCount },
    skyRadius: SPACE_SKY_RADIUS,
    loopPeriod: SPACE_LOOP_PERIOD,
    skyPeriod: SPACE_SKY_PERIOD,
    satPeriod: SPACE_SAT_PERIOD,
    satOrbitRadius: SPACE_SAT_ORBIT,
    heroPhase: SPACE_HERO_PHASE,
    pixelRatioCap: 1.5,
    pixelRatioUsed: pixelRatio,
    farPlaneMin: 1100,
    seed,
    usesTextures: false,
    usesExternalAssets: false,
  };

  return {
    group,
    update,
    getClock,
    setPhase,
    reset,
    setReducedMotion,
    dispose,
    stats,
    // handy handles for QA / parent wiring (not required by the contract)
    objects: { skyRoot, skyDome, starsBright, starsFaint, planet, cloudsA, cloudsB, atmosphere, satOrbit, beacon },
    camera: camera || null,
  };
}

export default createSpace;
