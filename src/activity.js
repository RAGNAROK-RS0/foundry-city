// FOUNDRY CITY — Phase C crew activity (one VRM operator per ring block).
//
//   const activity = createCityActivity({ crewRecords, scene, THREE, model, blockCenters, reducedMotion });
//   activity.update(dt, t)                     // every frame
//   activity.getStatus(idOrRecord)             // { task, detail, phase, mode }
//   activity.getAllStatus()                    // [{ id, name, role, task, detail, phase, mode }]
//   activity.setPaused(bool) / isPaused()
//   activity.dispose()
//
// One operator per block, placed at a per-block work spot on the terrace (y = 0), facing the
// device cluster. Everything shown reads the pure city model (`model.state.agents[id]` /
// `model.state.blocks[block]`):
//   working      → task gesture chosen from agent.task (and progress) at the work spot
//   held / idle  → idle pose at the work spot (held agents stay put on the terrace)
//   service      → walks to / stands on the block's safe-line spot (hub-side inner edge) and idles
//                  while block.service.active; returns to the work spot when service closes
//   dispatching  → walks the polyline work spot → block inner edge → bridge → hub ring arc →
//                  target bridge → target work spot using agent.travel (0..1) as arc-length
//   reducedMotion → no walking: operators are placed at their work/safe/target spot with idle poses
//   paused        → positions and pose clock are frozen (static idle pose)
//
// Geometry: block centres sit on the ring radius 11 around the hub; local frame = (tangent,
// radial-out).  Work spots / safe spots are local (tan, rad) offsets in metres on the terrace
// strip (7 wide × 6 deep → |tan| ≤ 3.5, |rad| ≤ 3) and were picked against the manifest part
// pivots: work spots sit ~1.9 m hub-side of the block centre with clear sight of the cluster;
// safe-line spots sit near the inner (hub) edge at rad −2.8, outside every block's exploded
// footprint (radial min of exploded parts is ≥ −2.11 in all six blocks).
//
// Pose deltas are authored in the normalized-rig frame used by src/characters.js
// (crew.update(dt, t, pose); see characters.js for the axis conventions).
//
// Exports: createCityActivity (primary), createCrewActivity (alias for older callers),
// CITY_BLOCK_CENTERS / CITY_WORK_SPOTS / CITY_SAFE_SPOTS, _internals (test helpers).
// No scene objects are created; dispose() clears internal state only.

import * as THREE_MOD from 'three';
import { CREW_ARM_DOWN } from './characters.js';

const TAU = Math.PI * 2;
const ARM_L = CREW_ARM_DOWN.left; // +1.34 lowers the left upper arm
const ARM_R = CREW_ARM_DOWN.right; // -1.34 lowers the right upper arm

// ------------------------------------------------------------------ small math helpers
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, k) => a + (b - a) * k;
const smoothstep = (a, b, x) => { const k = clamp((x - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
const wrapPi = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const dist2 = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

function hashStr(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ block layout (ring world)
export const CITY_BLOCK_CENTERS = Object.freeze({
  gate: [0, 0, 11],
  depot: [9.53, 0, 5.5],
  comms: [9.53, 0, -5.5],
  core: [0, 0, -11],
  power: [-9.53, 0, -5.5],
  fab: [-9.53, 0, 5.5],
});
const BLOCK_IDS = ['gate', 'depot', 'comms', 'core', 'power', 'fab'];
const HOME_BLOCK = {
  shino: 'core', shibu: 'gate', fumiriya: 'comms', vita: 'power',
  'darkness-shibu': 'depot', 'victoria-rubin': 'fab',
};

// Local offsets in metres from the block centre: tan = +tangent (counter-clockwise from outside),
// rad = +radially outward from the hub. Terrace strip: |tan| ≤ 3.5, |rad| ≤ 3.
export const CITY_WORK_SPOTS = Object.freeze({
  gate: { tan: 0.4, rad: -1.9 },
  depot: { tan: 1.2, rad: -1.9 },
  comms: { tan: 0.8, rad: -1.9 },
  core: { tan: 0.5, rad: -1.9 },
  power: { tan: -0.8, rad: -1.9 },
  fab: { tan: -1.8, rad: -1.9 },
});
export const CITY_SAFE_SPOTS = Object.freeze({
  gate: { tan: 2.1, rad: -2.8 },
  depot: { tan: -1.4, rad: -2.8 },
  comms: { tan: -1.2, rad: -2.8 },
  core: { tan: 2.2, rad: -2.8 },
  power: { tan: -2.8, rad: -2.8 },
  fab: { tan: 0.6, rad: -2.8 },
});

// Ring-road lane radius (hub r 2.1, ring road r 2.4..6.9, bridges hub→block inner edge r≈7.3).
const RING_R = 2.6;
const BRIDGE_EDGE_RAD = -3.2; // r = 11 − 3.2 = 7.8 (block inner edge / bridge head)
const BRIDGE_MID_RAD = -6.6;  // r = 4.4 (mid-bridge, over the ring road)
const HUB_NODE_RAD = -8.4;    // r = 2.6 (bridge foot on the hub/ring lane)

/** Normalise a block centre given as [x,y,z], Vector3, {center:[...]} or {x,z}. */
function normCenter(c) {
  if (!c) return null;
  if (Array.isArray(c)) return [num(c[0]), num(c.length > 2 ? c[2] : c[1])];
  if (Array.isArray(c.center)) return normCenter(c.center);
  if (Number.isFinite(c.x)) return [num(c.x), num(c.z)];
  return null;
}

// ------------------------------------------------------------------ pose helpers
const POSE_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
];

/** Relaxed standing pose (arms down at the sides). All values are deltas from the rest pose. */
function basePose() {
  return {
    hipsPos: [0, 0, 0],
    hips: [0, 0, 0],
    spine: [0, 0, 0], chest: [0, 0, 0], upperChest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
    leftShoulder: [0, 0, 0], rightShoulder: [0, 0, 0],
    leftUpperArm: [0.05, 0, 1.3], rightUpperArm: [0.05, 0, -1.3],
    leftLowerArm: [0, -0.18, 0], rightLowerArm: [0, 0.18, 0],
    leftHand: [0, 0, 0], rightHand: [0, 0, 0],
    leftUpperLeg: [0, 0, 0], leftLowerLeg: [0, 0, 0], leftFoot: [0, 0, 0],
    rightUpperLeg: [0, 0, 0], rightLowerLeg: [0, 0, 0], rightFoot: [0, 0, 0],
  };
}
const setB = (p, name, x, y, z) => { p[name] = [x || 0, y || 0, z || 0]; };
const addB = (p, name, dx, dy, dz) => {
  const a = p[name] || (p[name] = [0, 0, 0]);
  a[0] += dx || 0; a[1] += dy || 0; a[2] += dz || 0;
};

/** Subtle breathing + head drift layered on top of any pose. */
function breathe(p, t, ph, amt = 1) {
  addB(p, 'spine', Math.sin(t * 1.25 + ph) * 0.012 * amt, 0, 0);
  addB(p, 'chest', Math.sin(t * 1.25 + ph + 0.5) * 0.016 * amt, 0, 0);
  addB(p, 'head', Math.sin(t * 0.52 + ph * 1.3) * 0.018 * amt, Math.sin(t * 0.37 + ph) * 0.06 * amt, 0);
  addB(p, 'leftUpperArm', Math.sin(t * 0.8 + ph) * 0.012 * amt, 0, Math.sin(t * 0.8 + ph * 0.5) * 0.02 * amt);
  addB(p, 'rightUpperArm', -Math.sin(t * 0.8 + ph) * 0.012 * amt, 0, -Math.sin(t * 0.8 + ph * 0.5) * 0.02 * amt);
}

/** Gentle idle used for pause / reduced-motion / held / service safe line. */
function idlePose(p, t, ph, amt = 1) {
  setB(p, 'leftUpperArm', 0.05, 0, 1.3);
  setB(p, 'rightUpperArm', 0.05, 0, -1.3);
  setB(p, 'leftLowerArm', 0, -0.2, 0);
  setB(p, 'rightLowerArm', 0, 0.2, 0);
  breathe(p, t, ph, amt);
  p.hipsPos[1] += Math.sin(t * 1.7 + ph) * 0.004 * amt;
}

// ------------------------------------------------------------------ task gestures
// Each gesture fills a pose (starting from basePose()) for an operator stopped at a work spot.
// t = shared clock seconds, u = unused legacy arg, a = { taskU, taskDur, progress, blockId, phase0 }
// where taskU/taskDur = model task progress (0..1) so progress-driven gestures stay in sync.
const GESTURES = {
  /** Core console: leans to the keypad terminal, right hand taps keys, tablet in the left. */
  type(p, t) {
    const tap = 0.5 * Math.sin(t * 8.4) + 0.5 * Math.sin(t * 13.1);
    setB(p, 'spine', -0.1, 0.06, 0);
    setB(p, 'chest', -0.08, 0.05, 0);
    setB(p, 'neck', -0.1, 0.05, 0);
    setB(p, 'head', -0.17 + Math.sin(t * 1.1) * 0.03, 0.1 + Math.sin(t * 0.55) * 0.1, 0);
    setB(p, 'leftUpperArm', 0.84, 0, 1.0);
    setB(p, 'leftLowerArm', 0, -1.42, 0);
    setB(p, 'leftHand', 0.12, 0, 0);
    setB(p, 'rightUpperArm', 1.14 + tap * 0.025, -0.16, -1.0);
    setB(p, 'rightLowerArm', 0, 0.74 + tap * 0.1, 0);
    setB(p, 'rightHand', 0.16 + tap * 0.14, 0, 0);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Sweeping arm scan across a ring / hatch / interlock housing. */
  scan(p, t) {
    const sw = Math.sin(t * 1.45);
    setB(p, 'spine', -0.04, 0.16 * sw, 0);
    setB(p, 'chest', -0.03, 0.12 * sw, 0);
    setB(p, 'neck', 0.06, 0.1 * sw, 0);
    setB(p, 'head', 0.1 + Math.sin(t * 0.9) * 0.03, 0.24 * sw, 0);
    setB(p, 'leftUpperArm', 0.5, 0, 1.16);
    setB(p, 'leftLowerArm', 0, -1.15, 0);
    setB(p, 'rightUpperArm', 1.92 + Math.sin(t * 0.8) * 0.06, 0.42 * sw, -0.92);
    setB(p, 'rightLowerArm', 0, 0.14, 0);
    setB(p, 'rightHand', -0.1, 0, 0);
    setB(p, 'leftUpperLeg', 0.08, 0, 0);
    setB(p, 'rightUpperLeg', -0.08, 0, 0);
    setB(p, 'hipsPos', 0, 0, 0);
  },

  /** Logs a readout on a tablet, glancing up at the block. */
  tablet(p, t) {
    const tap = Math.sin(t * 7.6) * 0.5 + Math.sin(t * 11.3) * 0.5;
    const glance = smoothstep(0.55, 0.95, Math.sin(t * 0.62));
    setB(p, 'spine', -0.04, 0.03, 0);
    setB(p, 'chest', -0.05, 0, 0);
    setB(p, 'neck', lerp(-0.16, 0.04, glance), 0, 0);
    setB(p, 'head', lerp(-0.22, 0.08, glance), 0.08 * Math.sin(t * 0.5), 0);
    setB(p, 'leftUpperArm', 0.95, 0, 0.92);
    setB(p, 'leftLowerArm', 0, -1.55, 0);
    setB(p, 'leftHand', 0.2, 0, 0);
    setB(p, 'rightUpperArm', 0.86 + tap * 0.03, -0.24, -0.98);
    setB(p, 'rightLowerArm', 0, 1.34 + tap * 0.1, 0);
    setB(p, 'rightHand', 0.2 + tap * 0.12, 0, 0);
    setB(p, 'leftUpperLeg', 0.04, 0, 0);
    setB(p, 'rightUpperLeg', -0.04, 0, 0);
  },

  /** Hail: right arm raised out to the side, waving the hand signal. */
  hail(p, t) {
    const wave = Math.sin(t * 7.2);
    setB(p, 'spine', 0.02, 0.06 * Math.sin(t * 1.1), 0);
    setB(p, 'chest', 0, 0.05 * Math.sin(t * 1.1), 0);
    setB(p, 'neck', 0.03, 0, 0);
    setB(p, 'head', 0.05 + Math.sin(t * 0.8) * 0.03, 0.12 * Math.sin(t * 0.9), 0.04 * wave);
    setB(p, 'rightUpperArm', -0.06, 0, 0.38 + 0.06 * Math.sin(t * 1.6));
    setB(p, 'rightLowerArm', 0, 0.1, 1.3 + 0.3 * wave);
    setB(p, 'rightHand', 0, 0, 0.15 * wave);
    setB(p, 'leftUpperArm', 0.08, 0, 1.2);
    setB(p, 'leftLowerArm', 0, -0.55, -0.25);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Checks a shutter / seal interlock housing. */
  seal(p, t) {
    const push = 0.5 + 0.5 * Math.sin(t * 1.3);
    setB(p, 'spine', -0.08, 0.04 * Math.sin(t * 0.6), 0);
    setB(p, 'chest', -0.06, 0, 0);
    setB(p, 'neck', 0.06, 0, 0);
    setB(p, 'head', 0.12 + 0.04 * push, 0.14 * Math.sin(t * 0.55), 0);
    setB(p, 'rightUpperArm', 1.55 + 0.16 * push, 0.1, -1.08);
    setB(p, 'rightLowerArm', 0, 0.36 + 0.16 * push, 0);
    setB(p, 'rightHand', 0.2, 0, 0);
    setB(p, 'leftUpperArm', 0.92, 0, 1.12);
    setB(p, 'leftLowerArm', 0, -0.62, 0);
    setB(p, 'leftUpperLeg', 0.06, 0, 0);
    setB(p, 'rightUpperLeg', -0.06, 0, 0);
  },

  /** Shades the eyes and sweeps the approach / tower horizon. */
  watch(p, t) {
    const sw = Math.sin(t * 0.72);
    setB(p, 'spine', -0.02, 0.1 * sw, 0);
    setB(p, 'chest', 0, 0.08 * sw, 0);
    setB(p, 'neck', 0.04, 0.16 * sw, 0);
    setB(p, 'head', 0.06, 0.42 * sw, 0);
    setB(p, 'leftUpperArm', 0.62, -0.12, 0.5);
    setB(p, 'leftLowerArm', 0, -0.55, -2.05);
    setB(p, 'leftHand', 0, 0, -0.25);
    setB(p, 'rightUpperArm', 0.06, 0, -1.12);
    setB(p, 'rightLowerArm', 0, 0.5, 0.55);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Hand to the headset, other arm pointing up at the mast / dish. */
  headset(p, t) {
    const sw = Math.sin(t * 0.85);
    setB(p, 'spine', 0.03, 0.05 * sw, 0);
    setB(p, 'chest', 0.02, 0.04 * sw, 0);
    setB(p, 'neck', 0.08, 0.05 * sw, 0);
    setB(p, 'head', 0.14 + Math.sin(t * 0.7) * 0.03, 0.1 * sw, 0.07);
    setB(p, 'leftUpperArm', 0.32, -0.05, 0.34);
    setB(p, 'leftLowerArm', 0, -0.25, -2.22);
    setB(p, 'leftHand', 0, 0, -0.2);
    setB(p, 'rightUpperArm', 1.86 + 0.05 * Math.sin(t * 1.3), 0.08 * sw, -0.98);
    setB(p, 'rightLowerArm', 0, 0.12, 0);
    setB(p, 'rightHand', -0.12, 0, 0);
    setB(p, 'leftUpperLeg', 0.06, 0, 0);
    setB(p, 'rightUpperLeg', -0.06, 0, 0);
  },

  /** Handset to the mouth, other arm pointing skyward at the dish/beacon. */
  pointsky(p, t) {
    setB(p, 'spine', 0.05, 0, 0);
    setB(p, 'chest', 0.04, 0, 0);
    setB(p, 'neck', 0.16, 0, 0);
    setB(p, 'head', 0.3 + Math.sin(t * 0.8) * 0.03, 0.1 * Math.sin(t * 0.5), 0);
    setB(p, 'rightUpperArm', -0.2 + 0.06 * Math.sin(t * 1.2), 0.1 * Math.sin(t * 0.6), 1.52 + 0.05 * Math.sin(t * 1.2));
    setB(p, 'rightLowerArm', 0, 0.08, 0.06);
    setB(p, 'rightHand', 0, 0, 0);
    setB(p, 'leftUpperArm', 0.66, -0.1, 1.06);
    setB(p, 'leftLowerArm', 0, -1.72, -0.25);
    setB(p, 'leftHand', 0.1, 0, 0);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Kneeling crouch, welding with an arc torch. */
  weld(p, t) {
    const jitter = Math.sin(t * 16.5) * 0.5 + Math.sin(t * 23.1) * 0.5;
    setB(p, 'hipsPos', 0, -0.4, 0.02);
    setB(p, 'hips', -0.1, 0, 0);
    setB(p, 'spine', -0.3, 0, 0);
    setB(p, 'chest', -0.2, 0, 0);
    setB(p, 'neck', -0.06, 0, 0);
    setB(p, 'head', -0.06 + Math.sin(t * 0.9) * 0.02, 0.08 * Math.sin(t * 0.45), 0);
    setB(p, 'leftUpperLeg', 1.28, 0, -0.06);
    setB(p, 'leftLowerLeg', -1.95, 0, 0);
    setB(p, 'leftFoot', 0.62, 0, 0);
    setB(p, 'rightUpperLeg', 1.12, 0, 0.08);
    setB(p, 'rightLowerLeg', -1.82, 0, 0);
    setB(p, 'rightFoot', 0.66, 0, 0);
    setB(p, 'rightUpperArm', 1.02 + jitter * 0.02, -0.14, -1.1);
    setB(p, 'rightLowerArm', 0, 0.52 + jitter * 0.05, 0);
    setB(p, 'rightHand', 0.18 + jitter * 0.05, 0, 0);
    setB(p, 'leftUpperArm', 0.98, 0.1, 1.16);
    setB(p, 'leftLowerArm', 0, -0.62 + jitter * 0.02, 0);
    setB(p, 'leftHand', 0.12, 0, 0);
  },

  /** Bends, grabs a cell / crate and lifts it (progress-driven). */
  lift(p, t, u, a) {
    const k = smoothstep(0.35, 0.95, a.taskU / Math.max(0.4, a.taskDur * 0.85));
    const bend = 1 - k;
    setB(p, 'hipsPos', 0, lerp(-0.2, -0.015, k), 0);
    setB(p, 'hips', -0.08 * bend, 0, 0);
    setB(p, 'spine', lerp(-0.5, -0.04, k), 0, 0);
    setB(p, 'chest', lerp(-0.3, -0.02, k), 0, 0);
    setB(p, 'neck', lerp(-0.06, 0.02, k), 0, 0);
    setB(p, 'head', lerp(-0.18, 0.04, k), 0, 0);
    setB(p, 'leftUpperLeg', lerp(0.62, 0.05, k), 0, -0.04);
    setB(p, 'leftLowerLeg', lerp(-1.02, -0.05, k), 0, 0);
    setB(p, 'leftFoot', lerp(0.42, 0.02, k), 0, 0);
    setB(p, 'rightUpperLeg', lerp(0.62, -0.05, k), 0, 0.04);
    setB(p, 'rightLowerLeg', lerp(-1.02, -0.05, k), 0, 0);
    setB(p, 'rightFoot', lerp(0.42, 0.02, k), 0, 0);
    setB(p, 'leftUpperArm', lerp(0.95, 0.62, k), 0.12 * (1 - k), lerp(1.16, 1.06, k));
    setB(p, 'leftLowerArm', 0, lerp(-0.36, -1.42, k), 0);
    setB(p, 'rightUpperArm', lerp(0.95, 0.62, k), -0.12 * (1 - k), lerp(-1.16, -1.06, k));
    setB(p, 'rightLowerArm', 0, lerp(0.36, 1.42, k), 0);
  },

  /** Lowers a carried cell into a cradle / charge bay, then straightens (progress-driven). */
  install(p, t, u, a) {
    const k = smoothstep(0.15, 0.6, a.taskU / Math.max(0.4, a.taskDur * 0.8));
    const k2 = smoothstep(0.62, 1.0, a.taskU / Math.max(0.4, a.taskDur * 0.95));
    const lift = k2;
    setB(p, 'hipsPos', 0, lerp(-0.3, -0.015, k) - 0.02 * lift, 0);
    setB(p, 'spine', lerp(-0.42, -0.06, k), 0, 0);
    setB(p, 'chest', lerp(-0.26, -0.03, k), 0, 0);
    setB(p, 'neck', lerp(-0.04, 0.02, k), 0, 0);
    setB(p, 'head', lerp(-0.16, 0.02, k), 0, 0);
    setB(p, 'leftUpperLeg', lerp(0.5, 0.05, k), 0, -0.04);
    setB(p, 'leftLowerLeg', lerp(-0.84, -0.05, k), 0, 0);
    setB(p, 'leftFoot', lerp(0.34, 0.02, k), 0, 0);
    setB(p, 'rightUpperLeg', lerp(0.5, -0.05, k), 0, 0.04);
    setB(p, 'rightLowerLeg', lerp(-0.84, -0.05, k), 0, 0);
    setB(p, 'rightFoot', lerp(0.34, 0.02, k), 0, 0);
    setB(p, 'leftUpperArm', lerp(0.98, 0.62, k) + 0.2 * lift, 0, lerp(1.14, 1.06, k) - 0.14 * lift);
    setB(p, 'leftLowerArm', 0, lerp(-0.4, -1.42, k) + 0.9 * lift, 0);
    setB(p, 'rightUpperArm', lerp(0.98, 0.62, k) + 0.2 * lift, 0, lerp(-1.14, -1.06, k) + 0.14 * lift);
    setB(p, 'rightLowerArm', 0, lerp(0.4, 1.42, k) - 0.9 * lift, 0);
  },

  /** Quick parcel / clamp pickup off a pad or cradle (progress-driven). */
  pickup(p, t, u, a) {
    const k = smoothstep(0.1, 0.45, a.taskU / Math.max(0.4, a.taskDur * 0.6));
    const k2 = smoothstep(0.55, 0.95, a.taskU / Math.max(0.4, a.taskDur));
    setB(p, 'spine', lerp(-0.26, -0.03, k) - 0.02 * k2, 0.12 * k2, 0);
    setB(p, 'chest', lerp(-0.16, -0.02, k), 0, 0);
    setB(p, 'head', lerp(-0.14, 0.04, k), 0.14 * k2, 0);
    setB(p, 'hipsPos', 0, lerp(-0.1, -0.01, k), 0);
    setB(p, 'leftUpperArm', lerp(1.1, 0.6, k), 0, lerp(1.08, 1.04, k));
    setB(p, 'leftLowerArm', 0, lerp(-0.3, -1.4, k), 0);
    setB(p, 'rightUpperArm', lerp(1.1, 0.6, k), 0, lerp(-1.08, -1.04, k));
    setB(p, 'rightLowerArm', 0, lerp(0.3, 1.4, k), 0);
    setB(p, 'leftUpperLeg', lerp(0.36, 0.05, k), 0, 0);
    setB(p, 'leftLowerLeg', lerp(-0.62, -0.04, k), 0, 0);
    setB(p, 'leftFoot', lerp(0.26, 0.0, k), 0, 0);
    setB(p, 'rightUpperLeg', lerp(0.3, -0.05, k), 0, 0);
    setB(p, 'rightLowerLeg', lerp(-0.54, -0.04, k), 0, 0);
    setB(p, 'rightFoot', lerp(0.24, 0.0, k), 0, 0);
  },

  /** Hands a parcel over and gets a receipt (progress-driven). */
  drop(p, t, u, a) {
    const k = smoothstep(0.15, 0.6, a.taskU / Math.max(0.4, a.taskDur * 0.7));
    const k2 = smoothstep(0.62, 0.95, a.taskU / Math.max(0.4, a.taskDur));
    setB(p, 'spine', lerp(-0.05, -0.2, k) * (1 - 0.5 * k2), 0.1 * k2, 0);
    setB(p, 'chest', -0.06 * k, 0, 0);
    setB(p, 'head', lerp(0.02, -0.06, k), 0.16 * k2, 0);
    setB(p, 'hipsPos', 0, -0.07 * k * (1 - k2), 0);
    setB(p, 'leftUpperArm', lerp(0.6, 1.15, k) - 0.55 * k2, 0, 1.06);
    setB(p, 'leftLowerArm', 0, lerp(-1.4, -0.35, k) + 1.0 * k2, 0);
    setB(p, 'rightUpperArm', lerp(0.6, 1.15, k) - 0.55 * k2, 0, -1.06);
    setB(p, 'rightLowerArm', 0, lerp(1.4, 0.35, k) - 1.0 * k2, 0);
    setB(p, 'leftUpperLeg', 0.22 * k * (1 - k2), 0, 0);
    setB(p, 'leftLowerLeg', -0.36 * k * (1 - k2), 0, 0);
    setB(p, 'rightUpperLeg', -0.06, 0, 0);
  },

  /** Scans a load and signals clear (progress-driven). */
  handoff(p, t, u, a) {
    const k = smoothstep(0.1, 0.5, a.taskU / Math.max(0.4, a.taskDur * 0.6));
    const wave = Math.sin(t * 6.8);
    setB(p, 'spine', 0.02, 0.08 * k, 0);
    setB(p, 'chest', 0, 0.05 * k, 0);
    setB(p, 'head', 0.04, 0.14 * k, 0);
    setB(p, 'leftUpperArm', 0.6, 0, 1.04);
    setB(p, 'leftLowerArm', 0, -1.4, 0);
    setB(p, 'rightUpperArm', lerp(0.6, -0.05, k), 0, lerp(-1.04, 0.5, k));
    setB(p, 'rightLowerArm', 0, 0.2 * (1 - k), lerp(1.4, 1.2, k) + 0.22 * wave * k);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Restocks: two lift cycles from floor crate to shelf (progress-driven). */
  stock(p, t, u, a) {
    const cyc = (a.taskU / Math.max(0.8, a.taskDur)) * 2;
    const ph = (cyc % 1);
    const down = 1 - smoothstep(0.1, 0.45, ph);
    const reach = smoothstep(0.55, 0.95, ph);
    setB(p, 'hipsPos', 0, -0.2 * down, 0);
    setB(p, 'spine', -0.42 * down - 0.06, 0.1 * reach - 0.1 * down, 0);
    setB(p, 'chest', -0.24 * down - 0.04, 0, 0);
    setB(p, 'neck', -0.04 + 0.08 * reach, 0, 0);
    setB(p, 'head', -0.16 * down + 0.12 * reach, 0.12 * reach - 0.1 * down, 0);
    setB(p, 'leftUpperLeg', 0.58 * down + 0.04, 0, -0.05);
    setB(p, 'leftLowerLeg', -0.96 * down - 0.04, 0, 0);
    setB(p, 'leftFoot', 0.38 * down, 0, 0);
    setB(p, 'rightUpperLeg', 0.52 * down - 0.04, 0, 0.05);
    setB(p, 'rightLowerLeg', -0.88 * down - 0.04, 0, 0);
    setB(p, 'rightFoot', 0.36 * down, 0, 0);
    const reachY = lerp(1.05, 0.62, down) + 0.45 * reach;
    setB(p, 'leftUpperArm', reachY, 0, 1.08);
    setB(p, 'leftLowerArm', 0, lerp(-1.35, -0.3, down) + 0.35 * reach, 0);
    setB(p, 'rightUpperArm', reachY * 0.9, 0, -1.1);
    setB(p, 'rightLowerArm', 0, lerp(1.2, 0.3, down) - 0.3 * reach, 0);
  },

  /** Hands a kit over and logs it (progress-driven). */
  issue(p, t, u, a) {
    const k = smoothstep(0.1, 0.5, a.taskU / Math.max(0.4, a.taskDur * 0.6));
    const back = smoothstep(0.62, 0.95, a.taskU / Math.max(0.4, a.taskDur));
    setB(p, 'spine', -0.1 * k * (1 - 0.4 * back), 0.05 * Math.sin(t * 0.7), 0);
    setB(p, 'chest', -0.06 * k, 0, 0);
    setB(p, 'head', -0.06 * k + 0.08 * back, 0.12 * Math.sin(t * 0.5), 0);
    setB(p, 'leftUpperArm', lerp(0.6, 1.18, k) - 0.3 * back, 0, 1.06);
    setB(p, 'leftLowerArm', 0, lerp(-1.4, -0.4, k) + 0.5 * back, 0);
    setB(p, 'rightUpperArm', lerp(0.6, 1.0, k) - 0.2 * back, -0.1, -1.02);
    setB(p, 'rightLowerArm', 0, lerp(1.4, 1.1, k) - 0.3 * back + 0.08 * Math.sin(t * 3.1), 0);
    setB(p, 'leftUpperLeg', 0.05, 0, 0);
    setB(p, 'rightUpperLeg', -0.05, 0, 0);
  },

  /** Bends in to inspect a cell / assembly, one hand raised to the visor. */
  inspect(p, t) {
    setB(p, 'hipsPos', 0, -0.16, 0);
    setB(p, 'hips', -0.06, 0, 0);
    setB(p, 'spine', -0.3, 0.07 * Math.sin(t * 0.7), 0);
    setB(p, 'chest', -0.18, 0.05 * Math.sin(t * 0.7), 0);
    setB(p, 'neck', -0.12, 0.1 * Math.sin(t * 0.55), 0);
    setB(p, 'head', -0.2 + 0.05 * Math.sin(t * 1.2), 0.14 * Math.sin(t * 0.55), 0);
    setB(p, 'leftUpperLeg', 0.34, 0, -0.04);
    setB(p, 'leftLowerLeg', -0.58, 0, 0);
    setB(p, 'leftFoot', 0.24, 0, 0);
    setB(p, 'rightUpperLeg', 0.28, 0, 0.04);
    setB(p, 'rightLowerLeg', -0.5, 0, 0);
    setB(p, 'rightFoot', 0.22, 0, 0);
    // left palm braced on the knee, right hand raised near the visor
    setB(p, 'leftUpperArm', 0.72, 0.05, 1.1);
    setB(p, 'leftLowerArm', 0, -0.78, 0);
    setB(p, 'rightUpperArm', 0.42, -0.08, 0.52);
    setB(p, 'rightLowerArm', 0, 0.35, 2.02);
    setB(p, 'rightHand', 0, 0, 0.18);
  },

  /** Both hands press a ram / control down in step with the model task progress. */
  press(p, t, u, a) {
    const ph = (a.taskU * 3) % 1;
    const k = 0.5 - 0.5 * Math.cos(ph * TAU);
    setB(p, 'hipsPos', 0, -0.12 * k, 0);
    setB(p, 'spine', -0.08 - 0.2 * k, 0, 0);
    setB(p, 'chest', -0.05 - 0.1 * k, 0, 0);
    setB(p, 'neck', 0.02, 0, 0);
    setB(p, 'head', 0.04 + 0.1 * k, 0.08 * Math.sin(t * 0.6), 0);
    setB(p, 'leftUpperLeg', 0.1 * k + 0.04, 0, -0.04);
    setB(p, 'leftLowerLeg', -0.18 * k - 0.04, 0, 0);
    setB(p, 'leftFoot', 0.08 * k, 0, 0);
    setB(p, 'rightUpperLeg', 0.1 * k - 0.04, 0, 0.04);
    setB(p, 'rightLowerLeg', -0.18 * k - 0.04, 0, 0);
    setB(p, 'rightFoot', 0.08 * k, 0, 0);
    setB(p, 'leftUpperArm', 1.05 + 0.32 * k, 0.06, 1.02);
    setB(p, 'leftLowerArm', 0, -0.62 + 0.42 * k, 0);
    setB(p, 'leftHand', 0.12, 0, 0);
    setB(p, 'rightUpperArm', 1.05 + 0.32 * k, -0.06, -1.02);
    setB(p, 'rightLowerArm', 0, 0.62 - 0.42 * k, 0);
    setB(p, 'rightHand', 0.12, 0, 0);
  },

  /** Pulls a lever / barrier control down in step with the model task progress. */
  lever(p, t, u, a) {
    const ph = (a.taskU * 2) % 1;
    const pull = 0.5 - 0.5 * Math.cos(ph * TAU);
    setB(p, 'hipsPos', 0, -0.06 * pull, 0);
    setB(p, 'spine', -0.05 - 0.12 * pull, 0.05, 0);
    setB(p, 'chest', -0.04 - 0.06 * pull, 0, 0);
    setB(p, 'neck', 0.04, 0, 0);
    setB(p, 'head', 0.08 - 0.1 * pull, 0.1 * Math.sin(t * 0.5), 0);
    setB(p, 'leftUpperLeg', 0.08 + 0.06 * pull, 0, -0.05);
    setB(p, 'leftLowerLeg', -0.12 - 0.1 * pull, 0, 0);
    setB(p, 'rightUpperLeg', -0.04, 0, 0.05);
    setB(p, 'leftUpperArm', 0.56, 0, 1.12);
    setB(p, 'leftLowerArm', 0, -1.05 - 0.15 * pull, 0);
    setB(p, 'rightUpperArm', 1.62 - 0.72 * pull, 0.08, -0.95);
    setB(p, 'rightLowerArm', 0, 0.22 + 0.58 * pull, 0);
    setB(p, 'rightHand', 0.1 + 0.12 * pull, 0, 0);
  },

  /** Turns a hand wheel / turntable with both arms in circles. */
  crank(p, t) {
    const ph = t * 2.3;
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    setB(p, 'spine', -0.08, 0.04 * s, 0);
    setB(p, 'chest', -0.05, 0.03 * s, 0);
    setB(p, 'neck', -0.04, 0, 0);
    setB(p, 'head', -0.08, 0.07 * s, 0);
    setB(p, 'leftUpperArm', 1.08 + 0.12 * s, 0, 1.02);
    setB(p, 'leftLowerArm', 0, -0.92 + 0.26 * c, 0);
    setB(p, 'leftHand', 0.1, 0, 0);
    setB(p, 'rightUpperArm', 1.08 - 0.12 * s, 0, -1.02);
    setB(p, 'rightLowerArm', 0, 0.92 + 0.26 * c, 0);
    setB(p, 'rightHand', 0.1, 0, 0);
    setB(p, 'leftUpperLeg', 0.08, 0, -0.04);
    setB(p, 'rightUpperLeg', -0.04, 0, 0.04);
    setB(p, 'leftLowerLeg', -0.12, 0, 0);
  },

  /** Turns a valve wheel at chest height, both hands on the rim. */
  valve(p, t) {
    const ph = t * 1.9;
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    setB(p, 'spine', -0.07 - 0.03 * c, 0.05 * s, 0);
    setB(p, 'chest', -0.05, 0.04 * s, 0);
    setB(p, 'neck', 0.02, 0, 0);
    setB(p, 'head', 0.02 - 0.04 * c, 0.08 * s, 0);
    setB(p, 'leftUpperArm', 0.9 + 0.16 * c, 0, 1.04);
    setB(p, 'leftLowerArm', 0, -1.18 - 0.2 * c, 0);
    setB(p, 'leftHand', 0.14, 0, 0);
    setB(p, 'rightUpperArm', 0.9 - 0.16 * c, 0, -1.04);
    setB(p, 'rightLowerArm', 0, 1.18 - 0.2 * c, 0);
    setB(p, 'rightHand', 0.14, 0, 0);
    setB(p, 'leftUpperLeg', 0.07, 0, -0.04);
    setB(p, 'rightUpperLeg', -0.05, 0, 0.04);
  },
};

// Default gesture per block when the task label has no keyword.
const DEFAULT_GESTURE = {
  core: 'type', power: 'lever', comms: 'headset', fab: 'press', depot: 'crank', gate: 'seal',
};

/** Pick a gesture for an agent task label + block. */
function pickGesture(taskLabel, blockId) {
  const s = String(taskLabel || '').toLowerCase();
  const blk = blockId || 'gate';
  if (/weld|arc/.test(s)) return 'weld';
  if (/press/.test(s)) return 'press';
  if (/lever|barrier|turbine sync/.test(s)) return 'lever';
  if (/valve|pump|purge/.test(s)) return 'valve';
  if (/turntable|transfer arm|crank/.test(s)) return 'crank';
  if (/audit/.test(s)) return blk === 'fab' ? 'stock' : 'inspect';
  if (/inspect/.test(s)) return 'inspect';
  if (/rack|crate|stock|restock|conveyor|feed/.test(s)) return 'stock';
  if (/pallet|load|lift/.test(s)) return 'lift';
  if (/charge|install|seat/.test(s)) return 'install';
  if (/clamp|pickup|grab/.test(s)) return 'pickup';
  if (/console|keypad|terminal/.test(s)) return 'type';
  if (/relay check|relay/.test(s)) return 'scan';
  if (/seal|shutter/.test(s)) return 'seal';
  if (/watch|patrol|sweep/.test(s)) return 'watch';
  if (/beacon|dish|sky|align/.test(s)) return 'headset';
  if (/uplink|comms|headset|sync|link/.test(s)) return 'headset';
  if (/scan|interlock|hatch|ring|containment/.test(s)) return 'scan';
  if (/tablet|log|readout|substation|check/.test(s)) return 'tablet';
  if (/hail|signal/.test(s)) return 'hail';
  if (/drop|handoff|deliver/.test(s)) return 'drop';
  return DEFAULT_GESTURE[blk] || 'idle';
}

// ------------------------------------------------------------------ block frames + spots
function makeFrames(centers) {
  const frames = {};
  for (const id of BLOCK_IDS) {
    const raw = centers && centers[id] !== undefined ? centers[id] : CITY_BLOCK_CENTERS[id];
    const c = normCenter(raw) || [CITY_BLOCK_CENTERS[id][0], CITY_BLOCK_CENTERS[id][2]];
    const [cx, cz] = c;
    const bearing = Math.atan2(cx, cz); // outward direction = (sin bearing, cos bearing)
    frames[id] = { id, cx, cz, bearing, s: Math.sin(bearing), c: Math.cos(bearing) };
  }
  return frames;
}

/** Local (tan, rad) offset → world [x, z] on the terrace. */
function localToWorld(f, tan, rad) {
  return [f.cx + f.c * tan + f.s * rad, f.cz - f.s * tan + f.c * rad];
}

/** World yaw (wrapper rotation.y) that faces the block centre from a local spot. */
function faceCenterYaw(f, spot) {
  return f.bearing + Math.atan2(-spot.tan, -spot.rad);
}

function blockWorld(f, blockId, service) {
  const spot = (service ? CITY_SAFE_SPOTS[blockId] : CITY_WORK_SPOTS[blockId]) || CITY_WORK_SPOTS.gate;
  const [x, z] = localToWorld(f, spot.tan, spot.rad);
  return { x, z, yaw: faceCenterYaw(f, spot), spot };
}

/** Build the walking polyline for a dispatch from `fromId` → `toId` (ends at the target spot). */
function buildDispatchPath(startX, startZ, fromId, toId, frames, targetSpot) {
  const pts = [[startX, startZ]];
  const F = frames[fromId];
  const Tf = frames[toId];
  const target = targetSpot || CITY_WORK_SPOTS.gate;
  if (F && Tf) {
    if (fromId === toId) {
      const tw = localToWorld(Tf, target.tan, target.rad);
      pts.push([tw[0], tw[1]]);
    } else {
      pts.push(localToWorld(F, 0, BRIDGE_EDGE_RAD));
      pts.push(localToWorld(F, 0, BRIDGE_MID_RAD));
      pts.push(localToWorld(F, 0, HUB_NODE_RAD));
      const d = wrapPi(Tf.bearing - F.bearing); // shortest arc around the hub
      const steps = Math.max(1, Math.ceil(Math.abs(d) / 0.45));
      for (let i = 1; i < steps; i++) {
        const ang = F.bearing + d * (i / steps);
        pts.push([Math.sin(ang) * RING_R, Math.cos(ang) * RING_R]);
      }
      pts.push([Math.sin(Tf.bearing) * RING_R, Math.cos(Tf.bearing) * RING_R]);
      pts.push(localToWorld(Tf, 0, HUB_NODE_RAD));
      pts.push(localToWorld(Tf, 0, BRIDGE_MID_RAD));
      pts.push(localToWorld(Tf, 0, BRIDGE_EDGE_RAD));
      const tw = localToWorld(Tf, target.tan, target.rad);
      pts.push([tw[0], tw[1]]);
    }
  } else if (Tf) {
    const tw = localToWorld(Tf, target.tan, target.rad);
    pts.push([tw[0], tw[1]]);
  }
  // drop consecutive duplicates and precompute cumulative arc length
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.12) out.push([p[0], p[1]]);
  }
  if (out.length === 1) out.push([out[0][0] + 0.01, out[0][1]]);
  const cum = [0];
  for (let i = 1; i < out.length; i++) cum[i] = cum[i - 1] + Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]);
  return { pts: out, cum, len: cum[cum.length - 1] };
}

/** Sample a dispatch path at arc length s → { x, z, dx, dz }. */
function samplePath(path, s) {
  const { pts, cum, len } = path;
  const n = pts.length;
  if (n === 0) return { x: 0, z: 0, dx: 0, dz: 1 };
  if (n === 1) return { x: pts[0][0], z: pts[0][1], dx: 0, dz: 1 };
  const target = clamp(s, 0, len);
  let i = 1;
  while (i < n - 1 && cum[i] < target) i++;
  const a = pts[i - 1];
  const b = pts[i];
  const seg = cum[i] - cum[i - 1];
  const k = seg > 1e-6 ? clamp((target - cum[i - 1]) / seg, 0, 1) : 0;
  const sx = b[0] - a[0];
  const sz = b[1] - a[1];
  const sl = Math.hypot(sx, sz) || 1;
  return { x: a[0] + sx * k, z: a[1] + sz * k, dx: sx / sl, dz: sz / sl };
}

// ------------------------------------------------------------------ pose copy / lerp
function copyPose(dst, src) {
  for (const name of POSE_BONES) {
    const s = src[name], d = dst[name] || (dst[name] = [0, 0, 0]);
    if (s) { d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; } else { d[0] = d[1] = d[2] = 0; }
  }
  const hs = src.hipsPos || [0, 0, 0], hd = dst.hipsPos || (dst.hipsPos = [0, 0, 0]);
  hd[0] = hs[0]; hd[1] = hs[1]; hd[2] = hs[2];
}
function lerpPose(dst, src, k) {
  for (const name of POSE_BONES) {
    const s = src[name], d = dst[name] || (dst[name] = [0, 0, 0]);
    if (s) { d[0] += (s[0] - d[0]) * k; d[1] += (s[1] - d[1]) * k; d[2] += (s[2] - d[2]) * k; }
    else { d[0] -= d[0] * k; d[1] -= d[1] * k; d[2] -= d[2] * k; }
  }
  const hs = src.hipsPos || [0, 0, 0], hd = dst.hipsPos || (dst.hipsPos = [0, 0, 0]);
  hd[0] += (hs[0] - hd[0]) * k; hd[1] += (hs[1] - hd[1]) * k; hd[2] += (hs[2] - hd[2]) * k;
}

/** Procedural walk cycle (legs, counter-rotating torso, arm swing, head) into `p`. */
function buildWalkPose(p, a, t, mv) {
  const ph = a.walkPhase;
  const spd = clamp(a.speedVis / 0.95, 0.35, 1.25);
  const A = 0.46 * spd * mv;
  const K = 0.82 * spd * mv;
  const bob = 0.016 * mv * spd;
  const sw = Math.sin(ph);
  const cw = Math.cos(ph);

  const thighL = A * sw;
  const thighR = -A * sw;
  const kneeL = -(0.06 * mv + K * Math.pow(Math.max(0, cw), 1.6));
  const kneeR = -(0.06 * mv + K * Math.pow(Math.max(0, -cw), 1.6));
  setB(p, 'leftUpperLeg', thighL, 0, -0.03 * mv);
  setB(p, 'rightUpperLeg', thighR, 0, 0.03 * mv);
  setB(p, 'leftLowerLeg', kneeL, 0, 0);
  setB(p, 'rightLowerLeg', kneeR, 0, 0);
  setB(p, 'leftFoot', clamp(-(thighL + kneeL) * 0.55, -0.55, 0.5), 0, 0);
  setB(p, 'rightFoot', clamp(-(thighR + kneeR) * 0.55, -0.55, 0.5), 0, 0);

  p.hipsPos[1] = -0.012 * mv + bob * Math.cos(2 * ph);
  p.hipsPos[0] = 0.014 * mv * sw;
  setB(p, 'hips', 0, 0.1 * mv * sw, 0.03 * mv * sw);
  setB(p, 'spine', -0.045 * mv + 0.015 * Math.cos(2 * ph), -0.09 * mv * sw, -0.02 * mv * sw);
  setB(p, 'chest', -0.02 * mv, -0.07 * mv * sw, 0);
  setB(p, 'upperChest', 0, -0.04 * mv * sw, 0);

  const look = Math.sin(t * 0.37 + a.phase0) * 0.16 + Math.sin(t * 0.23 + a.phase0 * 2.1) * 0.08;
  setB(p, 'neck', 0.02 + 0.012 * Math.cos(2 * ph), look * 0.35, 0);
  setB(p, 'head', 0.01 * Math.cos(2 * ph), look * 0.65 + 0.04 * mv * sw, 0.02 * Math.sin(t * 0.5 + a.phase0));

  const armA = 0.44 * mv * spd;
  setB(p, 'leftUpperArm', 0.05 - armA * sw, 0, 1.27 - 0.03 * mv);
  setB(p, 'rightUpperArm', 0.05 + armA * sw, 0, -1.27 + 0.03 * mv);
  setB(p, 'leftLowerArm', 0, -(0.3 + 0.28 * Math.max(0, -sw) * mv), 0);
  setB(p, 'rightLowerArm', 0, 0.3 + 0.28 * Math.max(0, sw) * mv, 0);
  setB(p, 'leftShoulder', 0, 0.05 * mv * sw, 0);
  setB(p, 'rightShoulder', 0, -0.05 * mv * sw, 0);
}

// ------------------------------------------------------------------ factory
/**
 * @param {object} opts
 * @param {Array}  opts.crewRecords  records from registerCrew: { crewDef:{id,name,role,...}, obj, crew }
 * @param {object} [opts.scene]      unused (no props are spawned) — accepted for signature compat
 * @param {object} [opts.THREE]      three.js module (falls back to the bundled import)
 * @param {object} [opts.model]      city model from createCityModel(); reads model.state every frame
 * @param {object} [opts.blockCenters]  optional { blockId: [x,y,z] | Vector3 } override
 * @param {boolean} [opts.reducedMotion=false]  no walking; idle poses at work/safe/target spots
 */
export function createCityActivity({ crewRecords = [], scene, THREE, model, blockCenters, reducedMotion = false } = {}) {
  const T = THREE || THREE_MOD;
  const frames = makeFrames(blockCenters);
  let paused = false;
  let disposed = false;
  let elapsed = 0;
  let freezeT = 0;
  let motionReduced = !!reducedMotion;

  const validBlock = (id) => typeof id === 'string' && !!frames[id];

  const stateAgents = () => (model && model.state && model.state.agents) || null;
  const stateBlocks = () => (model && model.state && model.state.blocks) || null;

  function homeBlockFor(id, def) {
    const sa = stateAgents();
    const hb = sa && sa[id] && sa[id].homeBlock;
    if (validBlock(hb)) return hb;
    if (HOME_BLOCK[id]) return HOME_BLOCK[id];
    const key = `${id} ${def?.name || ''} ${def?.role || ''}`.toLowerCase();
    if (/victoria|quartermaster|fab/.test(key)) return 'fab';
    if (/vita|power/.test(key)) return 'power';
    if (/fumiriya|comms/.test(key)) return 'comms';
    if (/darkness|relay|depot/.test(key)) return 'depot';
    if (/shibu|warden|gate/.test(key)) return 'gate';
    if (/shino|core/.test(key)) return 'core';
    return 'gate';
  }

  const records = (crewRecords || []).filter((r) => r && r.obj && r.crew);

  const agents = records.map((record, index) => {
    const def = record.crewDef || record.def || record;
    const id = def.id || record.id || `crew-${index}`;
    const seed = hashStr(id);
    const rnd = mulberry32(seed);
    const homeBlock = homeBlockFor(id, def);
    const startPos = [num(def.position?.[0]), num(def.position?.[2])];
    return {
      id,
      name: def.name || id,
      role: def.role || 'Operator',
      record, def, crew: record.crew, obj: record.obj,
      index, seed,
      phase0: (seed % 6283) / 1000,
      homeBlock, curBlock: homeBlock, lastBlock: homeBlock,
      pos: new T.Vector3(startPos[0], 0, startPos[1]),
      yaw: num(def.rotation_y),
      walkPhase: rnd() * TAU,
      stride: 1.1 + rnd() * 0.12,
      speedVis: 0,
      pose: basePose(), target: basePose(), poseReady: false, rate: 11,
      gestureKey: '',
      dispatching: false, dispatchKey: '', dpath: null, dprevS: 0, travelFallback: 0,
      slotTan: 0, slotRad: 0,
      lastStatus: 'idle', lastTask: 'Standing by', lastProgress: 0, lastHeld: false,
      status: { task: 'Standing by', detail: '', phase: 'IDLE', mode: 'idle' },
    };
  });

  // ---- model readers -------------------------------------------------------------------------
  function agentState(a) {
    const sa = stateAgents();
    const s = sa ? sa[a.id] : null;
    if (s) return s;
    // No model yet (e.g. Phase B bootstrap): behave as an idle operator at the home block.
    return {
      id: a.id, name: a.name, role: a.role, homeBlock: a.homeBlock, block: a.curBlock || a.homeBlock,
      status: 'idle', task: 'Standing by', progress: 0, held: false,
      dispatchedTo: null, fromBlock: null, travel: 0,
    };
  }

  function filledSpot(blockId, service, tanShift = 0, radShift = 0) {
    const f = frames[blockId] || frames.gate;
    const base = (service ? CITY_SAFE_SPOTS[blockId] : CITY_WORK_SPOTS[blockId]) || CITY_WORK_SPOTS.gate;
    const spot = {
      tan: clamp(base.tan + (tanShift || 0), -3.2, 3.2),
      rad: clamp(base.rad + (radShift || 0), -2.9, 2.9),
    };
    const [x, z] = localToWorld(f, spot.tan, spot.rad);
    return { blockId: frames[blockId] ? blockId : 'gate', x, z, yaw: faceCenterYaw(f, spot), spot };
  }

  /**
   * When several operators share a block (dispatch / temporary presence), keep the home owner on
   * the base spot and stagger the others sideways along the terrace so VRMs never stack.
   */
  function assignSlots() {
    const groups = new Map();
    for (const a of agents) {
      const st = agentState(a);
      const status = String(st.status || 'idle').toLowerCase();
      const rawBlock = status === 'dispatching'
        ? (validBlock(st.dispatchedTo) ? st.dispatchedTo : st.block)
        : st.block;
      const blkId = validBlock(rawBlock) ? rawBlock : a.homeBlock;
      if (!groups.has(blkId)) groups.set(blkId, []);
      groups.get(blkId).push(a);
    }
    for (const [blkId, list] of groups) {
      if (list.length === 1) { list[0].slotTan = 0; list[0].slotRad = 0; continue; }
      list.sort((x, y) => (x.homeBlock === blkId ? 0 : 1) - (y.homeBlock === blkId ? 0 : 1) || x.index - y.index);
      list.forEach((a, i) => {
        if (i === 0) { a.slotTan = 0; a.slotRad = 0; return; }
        const k = Math.ceil(i / 2);
        const sign = i % 2 === 1 ? 1 : -1;
        a.slotTan = sign * 1.05 * k;
        a.slotRad = (k % 2 ? 0.3 : -0.3);
      });
    }
  }

  function spotFor(a, blockId, service) {
    return filledSpot(blockId, service, a ? a.slotTan : 0, a ? a.slotRad : 0);
  }

  // ---- pose application ----------------------------------------------------------------------
  function applyPose(a, dt, tForCrew, fill) {
    const tg = a.target;
    Object.assign(tg, basePose());
    fill(tg);
    if (!a.poseReady) {
      copyPose(a.pose, tg);
      a.poseReady = true;
    } else {
      const k = 1 - Math.exp(-Math.max(0, dt) * (a.rate || 10));
      lerpPose(a.pose, tg, k);
    }
    a.obj.position.set(a.pos.x, 0, a.pos.z);
    a.obj.rotation.y = a.yaw;
    if (a.crew && typeof a.crew.update === 'function') a.crew.update(dt, tForCrew, a.pose);
  }

  function turnToward(a, want, dt, rate) {
    const d = wrapPi(want - a.yaw);
    a.yaw += d * Math.min(1, dt * rate);
  }

  // ---- per-agent frame update ----------------------------------------------------------------
  function updateAgent(a, dt, tNow) {
    const st = agentState(a);
    const blocksState = stateBlocks();
    const status = String(st.status || 'idle').toLowerCase();
    const held = !!st.held || status === 'held';
    a.lastStatus = status;
    a.lastTask = typeof st.task === 'string' ? st.task : (st.task && st.task.label) || 'Standing by';
    a.lastProgress = clamp(num(st.progress, 0), 0, 1);
    a.lastHeld = held;

    // -- reduced motion: no walking, snap to the resolved spot with a static idle pose ----------
    if (motionReduced) {
      const dest = status === 'dispatching'
        ? (validBlock(st.dispatchedTo) ? st.dispatchedTo : validBlock(st.block) ? st.block : a.homeBlock)
        : (validBlock(st.block) ? st.block : a.homeBlock);
      a.curBlock = dest;
      a.lastBlock = dest;
      const blk = blocksState ? blocksState[dest] : null;
      const svc = !!(blk && blk.service && blk.service.active);
      const sp = spotFor(a, dest, svc);
      a.pos.set(sp.x, 0, sp.z);
      a.yaw = sp.yaw;
      a.speedVis = 0;
      a.dispatching = false; a.dispatchKey = ''; a.dpath = null;
      applyPose(a, 0, elapsed, (tg) => { idlePose(tg, 0, a.phase0, 0.3); });
      return;
    }

    // -- paused: freeze position + pose clock, hold a static idle pose --------------------------
    if (paused) {
      a.speedVis = 0;
      applyPose(a, 0, freezeT, (tg) => { idlePose(tg, freezeT, a.phase0, 0.35); });
      return;
    }

    // -- dispatching: walk the polyline with agent.travel as arc-length fraction ------------------
    const isDispatching = status === 'dispatching' && validBlock(st.dispatchedTo || st.block);
    if (isDispatching) {
      a.gestureKey = '';
      const fromId = validBlock(st.fromBlock) ? st.fromBlock : (validBlock(a.lastBlock) ? a.lastBlock : a.homeBlock);
      const toId = st.dispatchedTo || st.block;
      const targetBlk = blocksState ? blocksState[toId] : null;
      const toSvc = !!(targetBlk && targetBlk.service && targetBlk.service.active);
      const targetSpot = spotFor(a, toId, toSvc);
      const key = `${fromId}>${toId}>${toSvc ? 1 : 0}`;
      if (!a.dpath || a.dispatchKey !== key) {
        a.dpath = buildDispatchPath(a.pos.x, a.pos.z, fromId, toId, frames, targetSpot.spot);
        a.dispatchKey = key;
        a.dprevS = 0;
        a.travelFallback = 0;
      }
      let travel = Number(st.travel);
      if (!Number.isFinite(travel)) travel = Number(st.progress);
      if (!Number.isFinite(travel)) {
        a.travelFallback = clamp(a.travelFallback + (dt * 1.15) / Math.max(0.8, a.dpath.len), 0, 1);
        travel = a.travelFallback;
      }
      travel = clamp(travel, 0, 1);
      const s = travel * a.dpath.len;
      const p = samplePath(a.dpath, s);
      a.pos.x = p.x;
      a.pos.z = p.z;
      const ds = Math.abs(s - a.dprevS);
      a.dprevS = s;
      a.walkPhase += (ds / a.stride) * TAU;
      a.curBlock = toId;
      a.speedVis = dt > 1e-5 ? clamp(ds / dt, 0, 1.7) : 0;
      const moving = travel < 0.995;
      const wantYaw = moving && (Math.abs(p.dx) + Math.abs(p.dz) > 1e-4)
        ? Math.atan2(p.dx, p.dz)
        : targetSpot.yaw;
      turnToward(a, wantYaw, dt, 9);
      const mv = clamp(Math.max(a.speedVis, 0.45) / 0.55, 0.25, 1);
      applyPose(a, dt, tNow, (tg) => { buildWalkPose(tg, a, tNow, mv); });
      return;
    }

    // -- at a block: walk to the work spot (or safe-line spot during service), then pose ---------
    a.dispatching = false; a.dispatchKey = ''; a.dpath = null;
    const blkId = validBlock(st.block) ? st.block : a.homeBlock;
    a.curBlock = blkId;
    a.lastBlock = blkId;
    const blk = blocksState ? blocksState[blkId] : null;
    const serviceHere = !!(blk && blk.service && blk.service.active);
    const sp = spotFor(a, blkId, serviceHere);
    const dx = sp.x - a.pos.x;
    const dz = sp.z - a.pos.z;
    const d = Math.hypot(dx, dz);

    if (d > 0.035) {
      // short local walk across the terrace (safe line ↔ work spot, arrival settle)
      const stepLen = Math.min(1.15 * dt, d);
      a.pos.x += (dx / d) * stepLen;
      a.pos.z += (dz / d) * stepLen;
      a.walkPhase += (stepLen / a.stride) * TAU;
      a.speedVis = dt > 1e-5 ? stepLen / dt : 0;
      turnToward(a, Math.atan2(dx, dz), dt, 8.5);
      const mv = clamp(Math.max(a.speedVis, 0.4) / 0.55, 0.25, 1);
      applyPose(a, dt, tNow, (tg) => { buildWalkPose(tg, a, tNow, mv); });
      return;
    }
    a.pos.x = sp.x;
    a.pos.z = sp.z;
    a.speedVis = 0;
    turnToward(a, sp.yaw, dt, 6.5);

    const working = status === 'working' && !serviceHere && !held;
    if (working) {
      const g = pickGesture(a.lastTask, blkId);
      a.gestureKey = g;
      const progress = a.lastProgress;
      applyPose(a, dt, tNow, (tg) => {
        const fn = GESTURES[g] || idlePose;
        if (fn === idlePose) {
          idlePose(tg, tNow, a.phase0, 0.8);
        } else {
          fn(tg, tNow, tNow, { taskU: progress, taskDur: 1, progress, blockId: blkId, phase0: a.phase0 });
        }
        breathe(tg, tNow, a.phase0, 0.7);
      });
    } else {
      // held / idle / service safe line
      a.gestureKey = '';
      const amp = serviceHere ? 0.5 : held ? 0.55 : 0.8;
      applyPose(a, dt, tNow, (tg) => { idlePose(tg, tNow, a.phase0, amp); });
    }
  }

  // ---- status --------------------------------------------------------------------------------
  function computeStatus(a) {
    const st = agentState(a);
    const status = String(st.status || 'idle').toLowerCase();
    const held = !!st.held || status === 'held';
    const blocksState = stateBlocks();
    const blkId = validBlock(st.block) ? st.block : (a.curBlock || a.homeBlock);
    const blk = blocksState ? blocksState[blkId] : null;
    const label = (blk && blk.label) || blkId;
    const phaseText = blk ? String(blk.status || blk.mode || 'idle').toUpperCase() : (motionReduced ? 'REDUCED' : 'IDLE');
    const progress = clamp(num(st.progress, 0), 0, 1);
    const task = typeof st.task === 'string' ? st.task : (st.task && st.task.label) || 'Standing by';
    let detail;
    if (status === 'dispatching') {
      const dest = (blk && blk.label) || st.dispatchedTo || blkId;
      detail = `${dest} · EN ROUTE · ${Math.round(progress * 100)}%`;
    } else {
      detail = `${label} · ${phaseText}${status === 'working' ? ` · ${Math.round(progress * 100)}%` : ''}${motionReduced ? ' · REDUCED' : ''}`;
      if (paused) detail += ' · PAUSED';
    }
    return { task, detail, phase: status.toUpperCase(), mode: held ? 'held' : status };
  }

  function findAgent(idOrRecord) {
    if (idOrRecord == null) return null;
    if (typeof idOrRecord === 'string') {
      return agents.find((a) => a.id === idOrRecord || a.name === idOrRecord || a.def?.name === idOrRecord) || null;
    }
    if (typeof idOrRecord === 'number') return agents[idOrRecord] || null;
    if (typeof idOrRecord === 'object') {
      const id = idOrRecord.id || idOrRecord.crewDef?.id || idOrRecord.def?.id || idOrRecord.crew?.def?.id;
      return agents.find((a) => a.record === idOrRecord || a.obj === idOrRecord || a.crew === idOrRecord || a.def === idOrRecord || (id && a.id === id)) || null;
    }
    return null;
  }

  // ---- public API ----------------------------------------------------------------------------
  function update(dt, t) {
    if (disposed) return;
    const step = clamp(num(dt, 0), 0, 0.1);
    elapsed = Number.isFinite(t) ? t : elapsed + step;
    assignSlots();
    for (const a of agents) updateAgent(a, step, elapsed);
    for (const a of agents) a.status = computeStatus(a);
  }

  function getStatus(idOrRecord) {
    const a = findAgent(idOrRecord);
    if (!a) return { task: 'Unknown operator', detail: '', phase: 'IDLE', mode: 'idle' };
    const s = computeStatus(a);
    return { task: s.task, detail: s.detail, phase: s.phase, mode: s.mode };
  }

  function getAllStatus() {
    return agents.map((a) => {
      const s = computeStatus(a);
      return { id: a.id, name: a.name, role: a.role, task: s.task, detail: s.detail, phase: s.phase, mode: s.mode };
    });
  }

  function setPaused(v) {
    const next = !!v;
    if (next && !paused) freezeT = elapsed;
    if (!next && paused) freezeT = elapsed;
    paused = next;
    for (const a of agents) a.status = computeStatus(a);
  }
  function isPaused() { return paused; }

  function dispose() {
    if (disposed) return;
    disposed = true;
    agents.length = 0;
  }

  // ---- initial placement: home work spots (or safe line when a block starts in service) ------
  for (const a of agents) {
    const st = agentState(a);
    const blkId = validBlock(st.block) ? st.block : a.homeBlock;
    const blocksState = stateBlocks();
    const blk = blocksState ? blocksState[blkId] : null;
    const svc = !!(blk && blk.service && blk.service.active);
    const sp = spotFor(a, blkId, svc);
    a.curBlock = blkId;
    a.lastBlock = blkId;
    a.pos.set(sp.x, 0, sp.z);
    a.yaw = sp.yaw;
    const tg = a.target;
    Object.assign(tg, basePose());
    idlePose(tg, 0, a.phase0, 0.35);
    copyPose(a.pose, tg);
    a.poseReady = true;
    a.obj.position.set(a.pos.x, 0, a.pos.z);
    a.obj.rotation.y = a.yaw;
    if (a.crew && typeof a.crew.update === 'function') a.crew.update(0, 0, a.pose);
    a.status = computeStatus(a);
  }

  return { update, getStatus, getAllStatus, setPaused, isPaused, dispose, _agents: agents };
}

// Older callers (V2 main.js bootstrap) import createCrewActivity; same factory, model optional.
export const createCrewActivity = createCityActivity;

export const _internals = {
  GESTURES, pickGesture, basePose, idlePose, buildWalkPose, breathe,
  BLOCK_IDS, CITY_BLOCK_CENTERS, CITY_WORK_SPOTS, CITY_SAFE_SPOTS, HOME_BLOCK,
  RING_R, makeFrames, localToWorld, blockWorld, faceCenterYaw, buildDispatchPath, samplePath,
  copyPose, lerpPose, wrapPi, clamp, smoothstep, hashStr,
};

export default createCityActivity;
