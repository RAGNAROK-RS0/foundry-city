// FOUNDRY VILLAGE — crew loading + procedural idle + activity pose override.
// Loads VRM 0.x operators with @pixiv/three-vrm 3.7 (VRMLoaderPlugin on a GLTFLoader)
// and animates them procedurally from the VRM humanoid bones (no animation clips exist
// in the CC0 VRoid sample files). One shared delta/time is passed in from the main loop.
//
// V2: the crew handle also exposes the full humanoid rig needed by src/activity.js
// (hips/spine/chest/upperChest/neck/head, shoulders, upper+lower arms, hands,
// upper+lower legs, feet). An activity pose can be passed to crew.update(dt, t, pose)
// to override the idle pose for that frame; crew.update(dt, t) still plays the idle.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const BONE_NAMES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
];

// Arms rest in a T-pose on the normalized humanoid rig; drop them to a relaxed stance.
// (Normalized rig is VRM 1.0 convention: model faces +Z, left arm along +X — positive Z rotation
// lowers the left arm, negative lowers the right. Verified against rendered VRM 0.x operators.)
const ARM_DOWN_L = 1.34;
const ARM_DOWN_R = -1.34;

// Rotation deltas are authored in the normalized-rig local frame (the frame the bone nodes live
// in, before the rotateVRM0() half-turn on vrm.scene): -Z = operator forward, -X = operator left,
// +Y = up. All normalized bone nodes start with identity rotation, so every delta composes
// directly on the shared root axes. src/activity.js authors walk/task poses in this frame.
const ZERO = [0, 0, 0];


// Gate D performance: one VRM carries 60-100 skinned mesh nodes, most of them same-material hair
// strands sharing one skeleton. Merge SkinnedMeshes that share skeleton + material + bindMatrix
// + parent + attribute layout into one drawable. Face/Body meshes with distinct materials or
// material arrays are left untouched; no visual change, no expression/morph loss.
function condenseSkinnedDrawables(root) {
  if (!root) return { merged: 0, removed: 0 };
  root.updateMatrixWorld(true);
  const buckets = new Map();
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton || !o.geometry || !o.parent) return;
    if (Array.isArray(o.material) || !o.material) return;
    if ((o.morphTargetInfluences && o.morphTargetInfluences.length) || Object.keys(o.geometry.morphAttributes || {}).length) return;
    const g = o.geometry;
    if (!g.index || !g.attributes.skinIndex || !g.attributes.skinWeight) return;
    const attrKeys = Object.keys(g.attributes).sort().join(',');
    const bm = o.bindMatrix.elements.map((v) => v.toFixed(4)).join(',');
    const key = [o.skeleton.uuid, o.material.uuid, attrKeys, bm, o.parent.uuid, o.castShadow ? 1 : 0, o.receiveShadow ? 1 : 0].join('|');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(o);
  });
  let merged = 0, removed = 0;
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const first = list[0];
    const geos = [];
    let ok = true;
    for (const m of list) {
      try { geos.push(m.geometry.clone()); } catch { ok = false; break; }
    }
    if (!ok) { for (const g of geos) g.dispose(); continue; }
    let geo = null;
    try { geo = mergeGeometries(geos, false); } catch { geo = null; }
    for (const g of geos) g.dispose();
    if (!geo) continue;
    const mesh = new THREE.SkinnedMesh(geo, first.material);
    mesh.name = `${first.name || 'skinned'}-condensed`;
    mesh.position.copy(first.position); mesh.quaternion.copy(first.quaternion); mesh.scale.copy(first.scale);
    mesh.castShadow = first.castShadow; mesh.receiveShadow = first.receiveShadow;
    mesh.frustumCulled = false; mesh.renderOrder = first.renderOrder;
    mesh.bindMode = first.bindMode; mesh.bindMatrix.copy(first.bindMatrix); mesh.bindMatrixInverse.copy(first.bindMatrixInverse);
    first.parent.add(mesh);
    mesh.bind(first.skeleton, first.bindMatrix);
    for (const m of list) { m.parent?.remove(m); try { m.geometry.dispose(); } catch { /* noop */ } removed++; }
    merged += 1;
  }
  return { merged, removed };
}

function hashId(str) {
  let h = 2166136261;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** GLTFLoader with the three-vrm plugin registered (also parses VRM 0.x files). */
export function createVrmLoader() {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  return loader;
}

/**
 * Load one operator VRM and return a crew handle.
 * @param {object} def  foundry-city-characters-manifest.json entry (id, file, position, rotation_y, scale, height_m…)
 * @param {GLTFLoader} loader  shared loader from createVrmLoader()
 * @param {string} base  URL prefix for def.file (default '/')
 */
export async function loadOperator(def, loader, base = '/') {
  const url = base + String(def.file || '').replace(/^\/+/, '');
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData?.vrm;
  if (!vrm) throw new Error(`not a VRM file: ${url}`);

  // VRM 0.x faces -Z; rotate the scene so the operator faces +Z like VRM 1.0, which makes
  // the manifest rotation_y values (and the front-facing plaza placement) consistent.
  VRMUtils.rotateVRM0(vrm);
  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  const condensed = condenseSkinnedDrawables(vrm.scene);

  vrm.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    // skinned bounds drift with the idle pose; never let three cull a posed operator
    o.frustumCulled = false;
  });

  // optional per-operator material tint (keeps pale outfits from clipping under the red stage lights)
  const tint = Number.isFinite(def.tint) ? def.tint : 1;
  if (tint !== 1) {
    vrm.scene.traverse((o) => {
      if (!o.isMesh) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of list) { if (m && m.color) m.color.multiplyScalar(tint); }
    });
  }

  const humanoid = vrm.humanoid || null;
  const bones = {};
  if (humanoid) {
    for (const name of BONE_NAMES) {
      const node = humanoid.getNormalizedBoneNode?.(name) || null;
      if (node) bones[name] = { node, rest: node.rotation.clone(), restPos: node.position.clone() };
    }
  }
  const expr = vrm.expressionManager || null;
  const blinkExpr = expr ? expr.getExpression('blink') : null;
  const seed = hashId(def.id || def.name || url);

  const crew = {
    def,
    vrm,
    url,
    bones,
    expr,
    hasBlink: !!blinkExpr,
    hasIdle: Object.keys(bones).length > 0,
    seed,
    condensed,
    phase: (seed % 6283) / 1000, // 0..6.28 rad
    blinkPeriod: 3.1 + ((seed >>> 3) % 17) / 10, // 3.1 .. 4.7 s
    blinkOffset: ((seed >>> 5) % 31) / 10, // 0 .. 3.0 s
    idleT: 0,
    /** last pose object applied through update(dt, t, pose) — null while idling */
    poseOverride: null,
  };

  /**
   * Apply an activity pose (or reset to the humanoid rest pose when pose is null).
   * Pose shape: { [boneName]: [dx, dy, dz], hipsPos?: [dx, dy, dz] } — rotation deltas in
   * radians on the normalized-rig local frame, hipsPos an offset added to the hips rest position
   * (crouch / walk bob). Missing bones fall back to their rest rotation so poses never leak.
   */
  crew.applyPose = (pose) => {
    for (const name of BONE_NAMES) {
      const b = bones[name];
      if (!b) continue;
      const r = pose ? pose[name] : null;
      if (r) b.node.rotation.set(b.rest.x + (r[0] || 0), b.rest.y + (r[1] || 0), b.rest.z + (r[2] || 0));
      else b.node.rotation.copy(b.rest);
    }
    const hips = bones.hips;
    if (hips) {
      const hp = (pose && pose.hipsPos) || ZERO;
      hips.node.position.set(hips.restPos.x + (hp[0] || 0), hips.restPos.y + (hp[1] || 0), hips.restPos.z + (hp[2] || 0));
    }
  };

  /**
   * Procedural idle pose. t is shared elapsed seconds; dt is the shared frame delta.
   * Reduced motion: the caller freezes this (we just don't advance t), pose stays in the relaxed stance.
   * Activity override: pass `pose` (see applyPose) as the third argument to replace the idle pose
   * for this frame while keeping blink + vrm.update(dt) on the shared clock.
   */
  crew.update = (dt, t = crew.idleT, pose = null) => {
    crew.idleT = t;
    crew.poseOverride = pose || null;
    const b = bones;
    const p = crew.phase;

    if (pose) {
      crew.applyPose(pose);
      vrm.scene.position.y = 0;
    } else {
      // reset every bone (legs included) to rest so a previous activity pose never leaks into idle
      crew.applyPose(null);
      const breathe = Math.sin(t * 1.35 + p);
      const sway = Math.sin(t * 0.8 + p * 0.5);
      const look = Math.sin(t * 0.42 + p * 0.7);
      const look2 = Math.sin(t * 0.61 + p * 1.3);

      // relaxed arm-down base pose + breathing
      if (b.spine) b.spine.node.rotation.x = b.spine.rest.x + breathe * 0.02;
      if (b.chest) b.chest.node.rotation.x = b.chest.rest.x + Math.sin(t * 1.35 + p + 0.6) * 0.024;
      if (b.upperChest) b.upperChest.node.rotation.x = b.upperChest.rest.x + Math.sin(t * 1.35 + p + 1.1) * 0.015;

      // head look: slow yaw sweep + tiny nod/tilt
      if (b.neck) {
        b.neck.node.rotation.y = b.neck.rest.y + look * 0.1;
        b.neck.node.rotation.x = b.neck.rest.x + look2 * 0.03;
      }
      if (b.head) {
        b.head.node.rotation.y = b.head.rest.y + look * 0.17;
        b.head.node.rotation.x = b.head.rest.x + look2 * 0.05;
        b.head.node.rotation.z = b.head.rest.z + Math.sin(t * 0.33 + p) * 0.03;
      }

      // arm sway around the relaxed stance
      if (b.leftUpperArm) {
        b.leftUpperArm.node.rotation.z = b.leftUpperArm.rest.z + ARM_DOWN_L + sway * 0.035;
        b.leftUpperArm.node.rotation.x = b.leftUpperArm.rest.x + Math.sin(t * 0.7 + p) * 0.035;
      }
      if (b.rightUpperArm) {
        b.rightUpperArm.node.rotation.z = b.rightUpperArm.rest.z + ARM_DOWN_R - sway * 0.035;
        b.rightUpperArm.node.rotation.x = b.rightUpperArm.rest.x - Math.sin(t * 0.7 + p) * 0.035;
      }
      if (b.leftLowerArm) b.leftLowerArm.node.rotation.x = b.leftLowerArm.rest.x - 0.08 + Math.sin(t * 0.9 + p + 0.4) * 0.03;
      if (b.rightLowerArm) b.rightLowerArm.node.rotation.x = b.rightLowerArm.rest.x - 0.08 - Math.sin(t * 0.9 + p + 0.4) * 0.03;

      // tiny bob on the model root (the wrapper keeps the station / explode transform)
      vrm.scene.position.y = Math.sin(t * 1.7 + p) * 0.008;
    }

    // periodic blink via expressionManager when the VRM ships a blink group
    if (expr && blinkExpr) {
      const cyc = (((t + crew.blinkOffset) % crew.blinkPeriod) + crew.blinkPeriod) % crew.blinkPeriod;
      const w = cyc > crew.blinkPeriod - 0.14 ? Math.sin(((cyc - (crew.blinkPeriod - 0.14)) / 0.14) * Math.PI) : 0;
      expr.setValue('blink', Math.max(0, w));
    }

    vrm.update(dt);
  };

  // settle into the relaxed stance immediately (also the reduced-motion freeze pose)
  crew.update(0, 0);
  return crew;
}

export const CREW_BONE_NAMES = BONE_NAMES;
export const CREW_ARM_DOWN = { left: ARM_DOWN_L, right: ARM_DOWN_R };
export const _internals = { hashId, THREE };
