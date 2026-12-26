// FOUNDRY CITY — V4.1 ANVIL WORKS stage (Gate B).
//
// One load-bearing object: an asteroid-anchored ring truss carrying the six existing GLB
// district blocks around a gimballed bottom-pour crucible. Nothing here invents sim data:
// melt/pour runs from model.state.pipeline.running; station gates/gauge follow block.service;
// the single hot runner follows the selected station (Fab Works by default, as in FIG 01).
//
// Visual rules carried from the OPS PLATE figure: matte machined solids in a four-tone
// warm-grey scale, one oxide-orange accent on molten metal only, no wireframes, no neon
// holograms, no floating labels. LIGHT_TOKENS is the source; DARK_TOKENS is derived in
// stage-tokens.js and applied to the same material slots (no independent dark palette).
//
// Materials are few and shared; truss, cradle feet, clamps, bolts, catwalk, chain links and
// counterweights are InstancedMesh batches. Rigid rig matrices are frozen after build.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LIGHT_TOKENS, DARK_TOKENS } from './stage-tokens.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

function hexToRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function srgbMix(hexA, hexB, t) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  const c = (i) => Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, '0');
  return `#${c(0)}${c(1)}${c(2)}`;
}

export const STAGE_THEMES = Object.freeze({ light: LIGHT_TOKENS, dark: DARK_TOKENS });

export function createAnvilStage({ scene, model, parts = [], theme = 'dark', reducedMotion = false } = {}) {
  const group = new THREE.Group();
  group.name = 'anvil-works-stage';
  group.matrixAutoUpdate = false;
  if (scene) scene.add(group);

  let themeName = theme === 'light' ? 'light' : 'dark';
  let tokens = STAGE_THEMES[themeName];
  let selectedBlock = null;
  let isolate = false;
  let hotBlock = 'fab';
  let disposed = false;
  let simTime = 0;
  let gateScale = 1;
  let tallyGroup = null, tallyCtx = null, tallyTex = null;
  let tallyData = { label: 'ACQUIRING', cells: [['WORKING', '—'], ['SESSIONS', '—'], ['TOKENS', '—'], ['GATES', '—']] };

  const sectors = Array.isArray(model?.state?.blocks)
    ? Object.keys(model.state.blocks)
    : Object.keys(model?.state?.blocks || {});
  const blockOrder = sectors.length ? sectors : ['core', 'power', 'comms', 'fab', 'depot', 'gate'];
  const centres = new Map();
  const partIndex = Array.isArray(parts) ? parts : [];
  for (const id of blockOrder) {
    const b = model?.state?.blocks?.[id];
    const c = b?.center;
    if (Array.isArray(c) && c.length >= 3) centres.set(id, V3(c[0], c[1] ?? 0, c[2]));
    else {
      const p = partIndex.find((x) => x.sector === id);
      centres.set(id, p ? V3(p.original?.x || 0, 0, p.original?.z || 0) : V3(0, 0, 11));
    }
  }
  const angleOf = (id) => { const c = centres.get(id) || V3(0, 0, 11); return Math.atan2(c.x, c.z); };
  const radiusOf = (id) => { const c = centres.get(id) || V3(0, 0, 11); return Math.hypot(c.x, c.z) || 11; };
  const polar = (r, a, y = 0) => V3(r * Math.sin(a), y, r * Math.cos(a));

  // ---- material registry (theme + isolate act on the same slots) ---------------------------------
  const mats = [];
  const stationMats = new Map();
  function makeMat(baseKey, opts = {}) {
    const m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(tokens[baseKey] || tokens.mid),
      roughness: opts.rough ?? 0.86,
      metalness: opts.metal ?? 0.12,
      flatShading: !!opts.flat,
      transparent: !!opts.opacity && opts.opacity < 1,
      opacity: opts.opacity ?? 1,
      emissive: new THREE.Color(opts.emissiveKey ? tokens[opts.emissiveKey] : 0x000000),
      emissiveIntensity: opts.emissiveIntensity ?? (opts.emissiveKey ? 0.55 : 0),
    });
    if (opts.depthWrite === false) m.depthWrite = false;
    const rec = { m, baseKey, emissiveKey: opts.emissiveKey || null, emissiveIntensity: m.emissiveIntensity, station: opts.station || null, dimmable: opts.dimmable !== false, noDim: !!opts.noDim, role: opts.role || null };
    m.userData.stageMat = rec;
    mats.push(rec);
    if (rec.station) {
      if (!stationMats.has(rec.station)) stationMats.set(rec.station, []);
      stationMats.get(rec.station).push(rec);
    }
    return m;
  }
  const commonM = {
    steel: makeMat('steel', { metal: 0.24, rough: 0.76 }),
    steelLo: makeMat('steelLo', { metal: 0.2, rough: 0.82 }),
    steelHi: makeMat('steelHi', { metal: 0.34, rough: 0.62 }),
    basin: makeMat('steelLo', { metal: 0.16, rough: 0.88 }),
    accentHi: makeMat('accentHi', { metal: 0.12, rough: 0.4, emissiveKey: 'accentHi', emissiveIntensity: 0.7, noDim: true }),
    mid: makeMat('mid', { metal: 0.22, rough: 0.78 }),
    lo: makeMat('lo', { metal: 0.1, rough: 0.92 }),
    lo2: makeMat('lo2', { metal: 0.08, rough: 0.94 }),
    hi: makeMat('hi', { metal: 0.2, rough: 0.8 }),
    ink: makeMat('ink', { metal: 0.08, rough: 0.9 }),
    coldLo: makeMat('coldLo', { metal: 0.25, rough: 0.75 }),
    hazard: makeMat('hazard', { metal: 0.1, rough: 0.8 }),
    accent: makeMat('accent', { metal: 0.18, rough: 0.46, emissiveKey: 'accentHi', emissiveIntensity: 0.62, noDim: true }),
    accentDeep: makeMat('accentLo', { metal: 0.2, rough: 0.55, emissiveKey: 'accent', emissiveIntensity: 0.38, noDim: true }),
    melt: makeMat('accentHi', { metal: 0.08, rough: 0.32, emissiveKey: 'accentHi', emissiveIntensity: 1.15, noDim: true }),
    select: makeMat('select', { metal: 0.55, rough: 0.36, emissiveKey: 'select', emissiveIntensity: 0.18, noDim: true }),
    shadow: makeMat('ink', { rough: 1, metal: 0, opacity: 0.16, noDim: true, depthWrite: false }),
    chain: makeMat('steelLo', { metal: 0.3, rough: 0.8 }),
    plateFace: makeMat('face', { metal: 0.32, rough: 0.58 }),
    plateEdge: makeMat('steelLo', { metal: 0.4, rough: 0.5 }),
  };

  // ---- geometry helpers ---------------------------------------------------------------------------
  function mesh(geo, mat, parent = group, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  const boxG = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const cylG = (rt, rb, h, s = 16, open = false) => new THREE.CylinderGeometry(rt, rb, h, s, 1, open);
  const addBox = (w, h, d, mat, x, y, z, parent = group, rx = 0, ry = 0, rz = 0) => {
    const m = mesh(boxG(w, h, d), mat, parent, x, y, z); m.rotation.set(rx, ry, rz); return m;
  };
  const addCyl = (rt, rb, h, mat, x, y, z, parent = group, rx = 0, ry = 0, rz = 0, seg = 18, open = false) => {
    const m = mesh(cylG(rt, rb, h, seg, open), mat, parent, x, y, z); m.rotation.set(rx, ry, rz); return m;
  };
  function instance(geo, mat, items, parent = group, cast = true) {
    const im = new THREE.InstancedMesh(geo, mat, items.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    items.forEach((it, i) => {
      e.set(it.rx || 0, it.ry || 0, it.rz || 0); q.setFromEuler(e);
      p.set(it.x || 0, it.y || 0, it.z || 0); s.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      m4.compose(p, q, s); im.setMatrixAt(i, m4);
    });
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = cast; im.receiveShadow = true;
    parent.add(im);
    return im;
  }
  function lathe(points, segments, mat, parent) {
    const geo = new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), segments);
    const m = mesh(geo, mat, parent); return m;
  }
  function freeze(root) {
    root.updateMatrixWorld(true);
    root.traverse((o) => { if (o.isMesh || o.isInstancedMesh) { o.matrixAutoUpdate = false; o.updateMatrix(); } });
  }

  // ---- backdrop: paper/dark plate, off-axis crescent, quiet star dust, contact shadow -------
  const backdrop = new THREE.Group(); backdrop.name = 'aw-backdrop'; group.add(backdrop);
  const crescentMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(tokens.steelHi), transparent: true, opacity: 0.22, depthWrite: false });
  const crescent = new THREE.Mesh(new THREE.TorusGeometry(36, 0.42, 6, 96, Math.PI * 0.64), crescentMat);
  crescent.position.set(-28, 12, -55); crescent.rotation.set(0.28, -0.2, 0.78); crescent.renderOrder = -2; backdrop.add(crescent);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false });
  const shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(20.5, 72), shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2; shadowDisc.position.set(0.8, -5.9, -0.6); shadowDisc.scale.set(1.12, 0.82, 1); shadowDisc.renderOrder = -1; backdrop.add(shadowDisc);
  const dustGeo = new THREE.BufferGeometry(); const dustPos = new Float32Array(150 * 3);
  for (let i = 0; i < 150; i++) {
    const a = (i * 2.399963) % TAU, r = 42 + ((i * 37) % 60), h = 8 + ((i * 53) % 70);
    dustPos[i * 3] = Math.sin(a) * r; dustPos[i * 3 + 1] = h - 12; dustPos[i * 3 + 2] = Math.cos(a) * r - 30;
  }
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({ color: new THREE.Color(tokens.mute), size: 0.22, transparent: true, opacity: 0.6, depthWrite: false, sizeAttenuation: true });
  const dust = new THREE.Points(dustGeo, dustMat); dust.name = 'aw-dust'; backdrop.add(dust);

  // ---- asteroid-anchored keel + central pedestal -------------------------------------------------
  const keelMat = makeMat('steelLo', { rough: 0.97, metal: 0.03, flat: true });
  const keel = mesh(new THREE.DodecahedronGeometry(4.1, 0), keelMat, group, 0.2, -4.55, -0.2);
  keel.scale.set(1.16, 0.62, 1.02); keel.rotation.set(0.2, 0.6, 0.1);
  const keelRock2 = mesh(new THREE.DodecahedronGeometry(2.5, 0), keelMat, group, -3.4, -4.1, -2.3);
  keelRock2.scale.set(1.2, 0.72, 0.9); keelRock2.rotation.set(0.6, 1.4, 0.2);
  const keelRock3 = mesh(new THREE.DodecahedronGeometry(2.2, 0), keelMat, group, 3.7, -4.3, 1.6);
  keelRock3.scale.set(1.05, 0.62, 1.22); keelRock3.rotation.set(0.3, 2.1, 0.5);
  addCyl(1.45, 1.95, 0.7, commonM.steelLo, 0, -2.2, 0);
  addCyl(1.08, 1.3, 1.8, commonM.mid, 0, -1.1, 0);
  addCyl(1.52, 1.42, 0.34, commonM.steel, 0, -0.15, 0);
  // three anchor struts from keel to the load ring + six central braces
  const anchorItems = [];
  for (let i = 0; i < 3; i++) {
    const a = i * TAU / 3 + Math.PI / 3; const p = polar(15.7, a, -0.9); const inner = polar(1.7, a, -1.6);
    const len = p.distanceTo(inner); const mid = p.clone().add(inner).multiplyScalar(0.5);
    anchorItems.push({ x: mid.x, y: mid.y, z: mid.z, sx: len, sy: 0.32, sz: 0.34, ry: a, rz: Math.atan2(p.y - inner.y, Math.hypot(p.x - inner.x, p.z - inner.z)) });
  }
  instance(boxG(1, 1, 1), commonM.steelLo, anchorItems);
  // ring truss top chord (12 cast segments) + lower chord + outer cradle feet + inner ring
  const beamG = boxG(1, 0.52, 0.6);
  const ringSegs = [];
  for (let i = 0; i < 12; i++) {
    const a = i * TAU / 12 + TAU / 24;
    ringSegs.push({ x: 16.15 * Math.sin(a), y: -0.82, z: 16.15 * Math.cos(a), sx: 7.62, sy: 1, sz: 1, ry: a });
    ringSegs.push({ x: 15.05 * Math.sin(a), y: -1.62, z: 15.05 * Math.cos(a), sx: 6.25, sy: 0.72, sz: 0.75, ry: a });
  }
  instance(beamG, commonM.steel, ringSegs);
  const webItems = [];
  for (let i = 0; i < 24; i++) {
    const a0 = i * TAU / 24, a1 = (i + 1) * TAU / 24;
    const p0 = polar(15.08, a0, -1.58), p1 = polar(16.1, a1, -0.86);
    const mid = p0.clone().add(p1).multiplyScalar(0.5); const len = p0.distanceTo(p1);
    webItems.push({ x: mid.x, y: mid.y, z: mid.z, sx: 0.16, sy: 0.16, sz: 1, ry: (a0 + a1) / 2 }); // visual lace (thin)
    webItems[webItems.length - 1].sx = 0.18; webItems[webItems.length - 1].sy = 0.18; webItems[webItems.length - 1].sz = 1;
    // use scaled unit box along local x with slight slope
    const last = webItems[webItems.length - 1];
    last.x = mid.x; last.y = mid.y; last.z = mid.z; last.sx = 0.18; last.ry = (a0 + a1) / 2;
    last.rz = Math.atan2(p1.y - p0.y, Math.hypot(p1.x - p0.x, p1.z - p0.z));
    last.sx = 0.18; last.sz = 1;
    // rebuild as a long thin box: unit geometry has x=1; orient radial-ish using ry and rz
    last.sx = len; last.sy = 0.14; last.sz = 0.14;
  }
  // (keep the truss lace restrained: instanced rods across the ring band)
  instance(boxG(1, 1, 1), commonM.steelLo, webItems);
  const cradleFeet = []; const footBolts = [];
  for (const id of blockOrder) {
    const a = angleOf(id), r = radiusOf(id);
    for (const side of [-1, 0, 1]) {
      const aa = a + side * 0.195;
      cradleFeet.push({ x: 16.08 * Math.sin(aa), y: -0.44, z: 16.08 * Math.cos(aa), sx: 1, sy: 0.55, sz: 0.92, ry: aa });
      footBolts.push({ x: 16.15 * Math.sin(aa), y: -0.12, z: 16.15 * Math.cos(aa), ry: aa });
    }
    // two radial beams from the hub ring to the outer ring under each station
    for (const side of [-1, 1]) {
      const aa = a + side * 0.11;
      const p0 = polar(2.6, aa, -1.15), p1 = polar(15.7, aa, -1.28);
      const mid = p0.clone().add(p1).multiplyScalar(0.5);
      cradleFeet.push({ x: mid.x, y: mid.y, z: mid.z, sx: 0.34, sy: 0.42, sz: 13.1, ry: aa });
    }
    // tie-down clamps at the outer cradle
    for (const side of [-1, 1]) {
      const aa = a + side * 0.23;
      addBox(0.5, 0.36, 0.72, commonM.hazard, 16.55 * Math.sin(aa), -0.06, 16.55 * Math.cos(aa), group, 0, aa, 0);
    }
  }
  instance(boxG(1, 1, 1), commonM.steelLo, cradleFeet);
  instance(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 6), commonM.steelHi, footBolts);
  // inner hub ring 6 arc segments
  const innerSegs = [];
  for (let i = 0; i < 6; i++) {
    const a = i * TAU / 6;
    innerSegs.push({ x: 6.25 * Math.sin(a), y: -1.0, z: 6.25 * Math.cos(a), sx: 5.55, sy: 1, sz: 0.85, ry: a });
  }
  instance(boxG(1, 0.5, 0.58), commonM.steel, innerSegs);

  // ---- central basin, bottom-pour crucible, gimballed trunnion yoke --------------------------------
  const basin = new THREE.Group(); basin.position.set(0, 0.62, 0); group.add(basin);
  lathe([[1.55, 0.0], [2.2, 0.08], [2.42, 0.34], [2.42, 0.58], [2.28, 0.68], [2.06, 0.58], [1.86, 0.34], [1.55, 0.28]], 48, commonM.basin, basin);
  const rim = mesh(new THREE.TorusGeometry(2.34, 0.1, 10, 64), commonM.steelHi, basin, 0, 0.62, 0); rim.rotation.x = Math.PI / 2;
  // molten pool sits visibly below the rim; not a flat decal in the plate
  const pool = mesh(new THREE.CircleGeometry(1.9, 48), commonM.accent, basin, 0, 0.56, 0); pool.rotation.x = -Math.PI / 2; pool.receiveShadow = false; pool.castShadow = false; pool.name = 'anvil-pool';
  const poolRing = mesh(new THREE.TorusGeometry(1.79, 0.075, 8, 48), commonM.accentDeep, basin, 0, 0.57, 0); poolRing.rotation.x = Math.PI / 2;
  // crucible shell: wide lip, tapered belly, bottom nozzle — a real bottom-pour vessel
  const cruc = new THREE.Group(); cruc.position.set(0, 3.02, 0); group.add(cruc);
  const shellProfile = [[0.24, 0.0], [0.34, 0.28], [0.52, 0.52], [0.82, 0.74], [1.14, 1.18], [1.24, 2.25], [1.3, 3.15], [1.54, 3.44], [2.06, 3.56], [2.18, 3.82], [2.12, 3.98], [1.96, 3.92], [1.9, 3.64], [1.62, 3.48]];
  lathe(shellProfile, 48, commonM.steelLo, cruc);
  const crucRim = mesh(new THREE.TorusGeometry(2.02, 0.11, 10, 56), commonM.steelHi, cruc, 0, 3.94, 0); crucRim.rotation.x = Math.PI / 2;
  const crucShield = mesh(new THREE.TorusGeometry(1.62, 0.13, 8, 48), commonM.mid, cruc, 0, 2.15, 0); crucShield.rotation.x = Math.PI / 2;
  // top melt surface + hot lip ring
  const meltTop = mesh(new THREE.CircleGeometry(1.66, 40), commonM.melt, cruc, 0, 3.55, 0); meltTop.rotation.x = -Math.PI / 2; meltTop.name = 'anvil-crucible-melt'; meltTop.castShadow = false;
  const meltLip = mesh(new THREE.TorusGeometry(1.59, 0.055, 8, 48), commonM.accent, cruc, 0, 3.55, 0); meltLip.rotation.x = Math.PI / 2; meltLip.castShadow = false;
  // inner dark wall ring so the melt sits inside a lip
  const innerWall = mesh(new THREE.CylinderGeometry(1.94, 1.65, 0.34, 40, 1, true), commonM.steelLo, cruc, 0, 3.7, 0);
  innerWall.material.side = THREE.BackSide;
  // bottom nozzle + refractory collar
  addCyl(0.34, 0.27, 0.32, commonM.steelHi, 0, -0.2, 0, cruc, 0, 0, 0, 18);
  addCyl(0.46, 0.46, 0.14, commonM.hazard, 0, -0.03, 0, cruc, 0, 0, 0, 18);
  // pour stream: bottom spout to central pool (geometry between crucible bottom and basin)
  const streamTopY = 3.02 - 0.36; const streamBottomY = 0.62 + 0.62;
  const streamLen = streamTopY - streamBottomY;
  const stream = addCyl(0.15, 0.22, streamLen, commonM.melt, 0, (streamTopY + streamBottomY) / 2, 0, group, 0, 0, 0, 14);
  stream.name = 'anvil-pour-stream'; stream.castShadow = false; stream.receiveShadow = false;
  // small splash ring at impact
  const splash = mesh(new THREE.TorusGeometry(0.34, 0.06, 6, 24), commonM.accentHi, group, 0, streamBottomY + 0.01, 0); splash.rotation.x = Math.PI / 2; splash.castShadow = false;
  // warm practical: the pour physically lights the surrounding station faces (no bloom faked)
  const pourLight = new THREE.PointLight(new THREE.Color(tokens.accentHi), 55, 30, 2);
  pourLight.position.set(0, 4.3, 0); group.add(pourLight);
  // gimbal ring around the belly + trunnion pins
  const gimbal = mesh(new THREE.TorusGeometry(2.25, 0.1, 10, 64), commonM.steelHi, cruc, 0, 2.1, 0); gimbal.rotation.x = Math.PI / 2;
  addCyl(0.3, 0.3, 1.02, commonM.steelHi, -2.45, 5.12, 0, group, 0, 0, Math.PI / 2, 18);
  addCyl(0.3, 0.3, 1.02, commonM.steelHi, 2.45, 5.12, 0, group, 0, 0, Math.PI / 2, 18);
  // gimbal yoke A-frames left and right
  for (const sx of [-1, 1]) {
    addBox(0.5, 4.35, 0.58, commonM.steel, sx * 3.12, 2.95, 0, group, 0, 0, sx * 0.055);
    addBox(0.34, 0.42, 3.0, commonM.steelLo, sx * 3.0, 1.16, 0, group, 0, 0, 0);
    const brace = addBox(0.28, 3.4, 0.3, commonM.steelLo, sx * 3.55, 1.95, 0, group, 0, 0, sx * -0.32);
    addCyl(0.52, 0.52, 0.3, commonM.steelHi, sx * 2.78, 5.12, 0, group, 0, 0, Math.PI / 2, 20);
    addBox(0.84, 0.34, 1.15, commonM.steelLo, sx * 3.15, 0.62, 0, group);
  }
  // heat shield ribs around crucible belly
  for (let i = 0; i < 6; i++) {
    const a = i * TAU / 6;
    const rib = addBox(0.16, 1.0, 0.24, commonM.mid, 1.27 * Math.sin(a), 3.02 + 1.05, 1.27 * Math.cos(a), group, 0, a, 0);
  }

  // ---- overhead gantry, hoist chain, counterweight, two cable runs --------------------------------
  const gantry = new THREE.Group(); gantry.name = 'aw-gantry'; group.add(gantry);
  for (const sx of [-1, 1]) {
    addBox(0.36, 8.1, 0.42, commonM.steel, sx * 4.2, 3.2, -3.0, gantry);
    addBox(0.28, 4.1, 0.32, commonM.steelLo, sx * 4.9, 1.6, -3.0, gantry, 0, 0, sx * 0.34);
    addBox(0.7, 0.22, 0.9, commonM.steelLo, sx * 4.2, -0.68, -3.0, gantry);
    addBox(0.14, 0.14, 6.4, commonM.chain, sx * 4.2, 7.35, -0.1, gantry, 0.08, 0, 0); // twin cable-chain runs over the pour
  }
  addBox(9.2, 0.46, 0.52, commonM.steel, 0, 7.22, -3.0, gantry);
  addBox(0.34, 0.32, 3.6, commonM.steelHi, 0, 7.2, -1.25, gantry);
  addBox(1.25, 0.66, 0.62, commonM.steelLo, -3.4, 7.22, -3.0, gantry); // counterweight
  addCyl(0.24, 0.24, 0.54, commonM.steelHi, -3.4, 7.18, -2.64, gantry, Math.PI / 2, 0, 0, 16);
  // hoist block + chain down to gimbal
  addCyl(0.16, 0.16, 0.34, commonM.steelHi, 0, 6.9, 0.0, gantry, 0, 0, 0, 12);
  addCyl(0.055, 0.055, 1.25, commonM.chain, 0, 6.27, 0.88, gantry, 0.12, 0, 0, 8);
  addBox(0.28, 0.28, 0.34, commonM.hazard, 0, 5.46, 0.96, gantry);
  // chain links: instanced along the bracket from gantry top to ring at rear-left/right
  const linkItems = [];
  for (const sx of [-1, 1]) {
    for (let k = 0; k < 14; k++) {
      const u = k / 13;
      const x = sx * (4.2 + u * 5.2); const z = -3.0 + u * 2.9; const y = 7.1 - u * 7.75 - Math.sin(u * Math.PI) * 0.55;
      linkItems.push({ x, y, z, sx: 0.26, sy: 0.15, sz: 0.1, ry: (sx > 0 ? -0.5 : 0.5), rz: 0.3 });
    }
  }
  instance(boxG(1, 1, 1), commonM.chain, linkItems, gantry);
  // hoist chain links beside the crucible (alternating links; instanced, clearly a chain in crops)
  const hoistLinkItems = [];
  for (let k = 0; k < 11; k++) {
    const u = k / 10;
    hoistLinkItems.push({
      x: 2.35 + 0.18 * Math.sin(u * Math.PI), y: 7.0 - 1.78 * u, z: 0.72 + 0.22 * u,
      rx: k % 2 ? Math.PI / 2 : 0, ry: k % 2 ? 0 : Math.PI / 2, rz: 0.08,
    });
  }
  instance(new THREE.TorusGeometry(0.115, 0.034, 6, 10), commonM.steelHi, hoistLinkItems, gantry);
  addBox(0.26, 0.24, 0.26, commonM.hazard, 2.43, 5.12, 0.95, gantry);

  // Gate D: mechanical tally board bolted to the gantry beam — compact real ledger only;
  // the full Real Ops ledger lives in the read-only console. Split-flap cells are drawn on a
  // CanvasTexture from sanitized counts (no raw names/text).
  tallyGroup = new THREE.Group(); tallyGroup.name = 'aw-tally-board'; gantry.add(tallyGroup);
  tallyGroup.position.set(0, 8.6, -2.68); tallyGroup.rotation.x = -0.12;
  addBox(10.0, 2.58, 0.16, commonM.steelLo, 0, 0, -0.06, tallyGroup);
  addBox(10.24, 0.15, 0.3, commonM.steelHi, 0, 1.35, 0, tallyGroup);
  addBox(10.24, 0.15, 0.3, commonM.steelHi, 0, -1.35, 0, tallyGroup);
  for (const sx of [-4.92, 4.92]) {
    addBox(0.2, 2.78, 0.24, commonM.steel, sx, 0, -0.03, tallyGroup);
    addCyl(0.14, 0.14, 0.18, commonM.hazard, sx, 0.99, 0.12, tallyGroup, Math.PI / 2, 0, 0, 10);
    addCyl(0.14, 0.14, 0.18, commonM.hazard, sx, -0.99, 0.12, tallyGroup, Math.PI / 2, 0, 0, 10);
    addBox(0.22, 1.72, 0.22, commonM.steelLo, sx, -2.14, 0, tallyGroup); // bolted bracket to gantry beam
    addBox(0.56, 0.2, 0.58, commonM.hazard, sx, -2.9, 0, tallyGroup);
  }
  const tallyCanvas = document.createElement('canvas'); tallyCanvas.width = 1024; tallyCanvas.height = 264;
  tallyCtx = tallyCanvas.getContext('2d');
  tallyTex = new THREE.CanvasTexture(tallyCanvas); tallyTex.colorSpace = THREE.SRGBColorSpace; tallyTex.anisotropy = 4;
  const tallyMat = new THREE.MeshStandardMaterial({ map: tallyTex, roughness: 0.55, metalness: 0.25 });
  const tallyFace = mesh(new THREE.PlaneGeometry(9.61, 2.48), tallyMat, tallyGroup, 0, 0, 0.035);
  tallyFace.name = 'aw-tally-face';
  function setTally(data) {
    if (!data || !Array.isArray(data.cells)) return;
    const next = { label: String(data.label || 'REAL LEDGER'), cells: data.cells.slice(0, 4).map((c) => [String(c[0] ?? ''), String(c[1] ?? '—')]) };
    if (JSON.stringify(next) === JSON.stringify(tallyData)) return;
    tallyData = next;
    drawTally();
  }
  function drawTally() {
    if (!tallyCtx) return;
    const t = tokens; const c = tallyCtx;
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const fit = (text, maxW, startPx, minPx, weight) => {
      let px = startPx;
      while (px > minPx) { c.font = `${weight} ${px}px ${MONO}`; if (c.measureText(text).width <= maxW) break; px -= 2; }
      return px;
    };
    c.fillStyle = t.panelDeep; c.fillRect(0, 0, 1024, 264);
    c.strokeStyle = t.steelLo; c.lineWidth = 6; c.strokeRect(5, 5, 1014, 254);
    c.fillStyle = t.hi; c.fillRect(22, 18, 980, 46);
    c.fillStyle = t.ink; c.textBaseline = 'middle';
    fit(`TALLY  ·  ${tallyData.label}`, 740, 40, 24, '700');
    c.fillText(`TALLY  ·  ${tallyData.label}`, 34, 42);
    c.fillStyle = t.steelLo; for (let i = 0; i < 8; i++) c.fillRect(820 + i * 21, 32, 11, 18);
    const cells = tallyData.cells.length ? tallyData.cells : [['WORKING', '—'], ['SESSIONS', '—'], ['TOKENS', '—'], ['GATES', '—']];
    const cellW = 236, gap = 10, startX = 24, y = 78, cellH = 166;
    for (let i = 0; i < 4; i++) {
      const x = startX + i * (cellW + gap); const [k, v] = cells[i] || ['', '—'];
      c.fillStyle = t.lo; c.fillRect(x, y, cellW, cellH);
      c.strokeStyle = t.steelLo; c.lineWidth = 3; c.strokeRect(x + 1.5, y + 1.5, cellW - 3, cellH - 3);
      const key = String(k).slice(0, 12);
      c.fillStyle = t.mute; fit(key, cellW - 28, 34, 20, '600'); c.fillText(key, x + 14, y + 27);
      // split-flap value strip
      c.fillStyle = t.panelDeep; c.fillRect(x + 10, y + 46, cellW - 20, 106);
      const txt = String(v).slice(0, 12);
      c.fillStyle = t.ink; fit(txt, cellW - 26, 82, 28, '700');
      c.fillText(txt, x + 18, y + 100);
      c.fillStyle = 'rgba(0,0,0,.36)'; c.fillRect(x + 10, y + 94, cellW - 20, 4);
    }
    tallyTex.needsUpdate = true;
  }

  // catwalk apron across the front of the ring, planks + posts + rail (instanced)
  const planks = [], rails = [], posts = [];
  for (let k = 0; k < 14; k++) {
    const a = -0.78 + (k / 13) * 1.56;
    planks.push({ x: 17.0 * Math.sin(a), y: -1.78, z: 17.0 * Math.cos(a), sx: 0.52, sy: 0.1, sz: 1.02, ry: a });
    if (k % 2 === 0) posts.push({ x: 17.24 * Math.sin(a), y: -1.15, z: 17.24 * Math.cos(a), sx: 0.08, sy: 1.15, sz: 0.08, ry: a });
  }
  for (const yy of [-0.62, -1.05]) rails.push({ x: 17.24 * Math.sin(0), y: yy, z: 17.24 * Math.cos(0) - 0.0, sx: 0.07, sy: 0.07, sz: 1, ry: 0 }); // placeholder replaced below
  instance(boxG(1, 1, 1), commonM.mid, planks);
  instance(boxG(1, 1, 1), commonM.steelLo, posts);
  // two curved rail runs built from short instanced rods
  const railItems = [];
  for (let rI = 0; rI < 2; rI++) {
    const yy = -0.62 - rI * 0.42;
    for (let k = 0; k < 16; k++) {
      const a0 = -0.78 + (k / 16) * 1.56, a1 = -0.78 + ((k + 1) / 16) * 1.56;
      const p0 = polar(17.24, a0, yy), p1 = polar(17.24, a1, yy); const mid = p0.clone().add(p1).multiplyScalar(0.5); const len = p0.distanceTo(p1);
      railItems.push({ x: mid.x, y: mid.y, z: mid.z, sx: len, sy: 0.065, sz: 0.065, ry: (a0 + a1) / 2, rz: 0 });
    }
  }
  instance(boxG(1, 1, 1), commonM.steel, railItems);

  // ---- six stations: station-local +Z is radial outward ------------------------------------------
  const stations = new Map();
  const hotLines = new Map();
  const gateLeaves = new Map();
  const gaugeBlocks = new Map();
  for (const id of blockOrder) {
    const a = angleOf(id), r = radiusOf(id);
    const st = new THREE.Group(); st.name = `anvil-station-${id}`; st.position.copy(centres.get(id)); st.rotation.y = a; group.add(st);
    const sM = (key, opts = {}) => makeMat(key, { ...opts, station: id });
    const gateM = sM('mid', { metal: 0.4, rough: 0.55, dimmable: true });
    const gateEdgeM = sM('steelHi', { metal: 0.5, rough: 0.42, dimmable: true });
    const gateDarkM = sM('steelLo', { metal: 0.35, rough: 0.65, dimmable: true });
    const runnerM = sM('steelLo', { metal: 0.36, rough: 0.58, dimmable: true });
    const runnerHotM = makeMat('accent', { metal: 0.2, rough: 0.38, emissiveKey: 'accentHi', emissiveIntensity: 0.72, noDim: true, station: null });
    const gaugeOffM = sM('lo2', { metal: 0.1, rough: 0.9, dimmable: true });
    const gaugeOnM = sM('hazard', { metal: 0.18, rough: 0.5, emissiveKey: 'hazard', emissiveIntensity: 0.45, dimmable: true });
    // radial runner channel from bowl rim to the station gate (local z=6.2)
    // Station-local -Z faces the central crucible. Runners run from the basin rim (world r≈2.55,
    // local z≈-8.45) to the station gate on the inner face (local z≈-4.9), never through the block.
    const runLen = 3.7, runZ = -6.6;
    const channel = addBox(0.56, 0.24, runLen, runnerM, 0, 0.94, runZ, st);
    addBox(0.86, 0.1, 0.42, gateDarkM, 0, 0.78, -8.28, st, 0, 0, 0); // basin-side foot
    addBox(0.8, 0.1, 0.46, gateDarkM, 0, 0.78, -4.72, st, 0, 0, 0); // gate-side foot
    addCyl(0.13, 0.13, 0.56, gateDarkM, 0, 0.76, -8.28, st, 0, 0, Math.PI / 2, 10);
    addCyl(0.13, 0.13, 0.56, gateDarkM, 0, 0.76, -4.72, st, 0, 0, Math.PI / 2, 10);
    const hotMat = makeMat('accent', { metal: 0.15, rough: 0.36, emissiveKey: 'accentHi', emissiveIntensity: 0.82, noDim: true });
    const hotLine = addBox(0.14, 0.045, runLen - 0.5, hotMat, 0, 1.08, runZ, st);
    hotLine.visible = false; hotLine.castShadow = false;
    hotLines.set(id, hotLine);
    // gate frame: two cast pillars, top lintel, two leaves that swing open for active/service
    const gateZ = -4.95;
    for (const sx of [-1, 1]) {
      addBox(0.34, 1.48, 0.48, gateM, sx * 1.08, 0.82, gateZ, st);
      addBox(0.56, 0.22, 0.66, gateDarkM, sx * 1.08, 0.13, gateZ, st);
      addBox(0.2, 1.12, 0.2, gateEdgeM, sx * 1.22, 1.46, gateZ, st, 0, 0, 0);
      // hydraulic actuator beside each jaw
      addCyl(0.07, 0.07, 0.9, gateEdgeM, sx * 1.35, 0.94, gateZ - 0.32, st, -0.24, 0, 0, 8);
    }
    addBox(2.5, 0.24, 0.38, gateEdgeM, 0, 1.63, gateZ, st);
    addBox(1.0, 0.24, 0.3, gateDarkM, 0, 1.9, gateZ, st);
    const leaves = [];
    for (const sx of [-1, 1]) {
      const pivot = new THREE.Group(); pivot.position.set(sx * 0.85, 0.94, gateZ - 0.02); st.add(pivot);
      addBox(0.86, 1.02, 0.22, gateM, -sx * 0.43, 0, 0, pivot);
      addBox(0.22, 0.68, 0.26, gateEdgeM, -sx * 0.18, 0.02, 0.02, pivot);
      addBox(0.56, 0.16, 0.24, gateDarkM, -sx * 0.48, 0.38, 0.02, pivot);
      leaves.push({ pivot, sx });
    }
    gateLeaves.set(id, leaves);
    // three-segment physical service gauge mounted on the gate frame (no floating readouts)
    const gauges = [];
    for (let k = 0; k < 3; k++) {
      const gm = k === 0 ? gaugeOnM : gaugeOffM;
      const b = addBox(0.16, 0.3, 0.14, gm, 0.42 + k * 0.24, 2.02, gateZ, st);
      gauges.push({ mesh: b, on: gaugeOnM, off: gaugeOffM, idx: k });
    }
    gaugeBlocks.set(id, gauges);
    addBox(0.94, 0.14, 0.32, gateDarkM, 0.68, 1.88, gateZ, st);
    // station cradle latch post at inner edge
    addBox(0.3, 0.5, 0.3, gateDarkM, -1.45, 0.32, gateZ, st);
    stations.set(id, { id, angle: a, radius: r, center: centres.get(id), runnerHotM, hotLine });
  }

  // ---- selection collar: machined rim ring + 4 corner clamps + soft halo (never red) --------------
  const collar = new THREE.Group(); collar.name = 'anvil-selection-collar'; collar.visible = false; group.add(collar);
  const collarRing = mesh(new THREE.TorusGeometry(5.35, 0.085, 10, 96), commonM.select, collar, 0, -0.05, 0); collarRing.rotation.x = Math.PI / 2;
  const collarInner = mesh(new THREE.TorusGeometry(5.08, 0.035, 8, 96), commonM.steelHi, collar, 0, -0.03, 0); collarInner.rotation.x = Math.PI / 2;
  for (let i = 0; i < 4; i++) {
    const a = i * TAU / 4 + Math.PI / 4;
    addBox(0.82, 0.3, 0.62, commonM.select, 5.22 * Math.sin(a), 0.06, 5.22 * Math.cos(a), collar, 0, a, 0);
    addBox(0.28, 0.34, 0.34, commonM.steelHi, 5.22 * Math.sin(a), 0.13, 5.22 * Math.cos(a), collar, 0, a, 0);
    addCyl(0.08, 0.08, 0.18, commonM.steelHi, 5.55 * Math.sin(a), 0.17, 5.55 * Math.cos(a), collar, 0, 0, 0, 8);
  }
  const haloMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(tokens.select), transparent: true, opacity: 0.1, depthWrite: false });
  const halo = mesh(new THREE.RingGeometry(5.38, 5.95, 96), haloMat, collar, 0, -0.1, 0); halo.rotation.x = -Math.PI / 2; halo.castShadow = false; halo.receiveShadow = false;

  // ---- Gate C: live truth layer — switchboards, 18 seat lamps, source lever, 6 instanced drones --
  // Cyan is reserved for the live layer: lit seat lamps and active inspection drones only.
  // The pour still reads from city-model; this group never mutates model state.
  const liveGroup = new THREE.Group(); liveGroup.name = 'aw-live-layer'; group.add(liveGroup);
  const lampSlotsWorld = [];
  const lampHousingItems = [];
  const boardRecords = [];
  const boardLevers = new Map();
  const boardDefs = [
    { room: 'discovery', label: 'DISCOVERY', angle: 2.62, radius: 8.05, y: -0.25 },
    { room: 'build', label: 'BUILD', angle: -1.57, radius: 8.05, y: -0.25 },
    { room: 'launch', label: 'LAUNCH', angle: 1.57, radius: 6.6, y: 1.5, rotY: 0.65 },
  ];
  const boardRadius = 8.05;
  function boardWorldLocal(bg, lx, ly, lz) {
    const ca = Math.cos(bg.rotation.y), sa = Math.sin(bg.rotation.y);
    return new THREE.Vector3(bg.position.x + lx * ca + lz * sa, bg.position.y + ly, bg.position.z - lx * sa + lz * ca);
  }
  for (let bi = 0; bi < boardDefs.length; bi++) {
    const bd = boardDefs[bi];
    const bg = new THREE.Group(); bg.name = `aw-switchboard-${bd.room}`;
    bg.position.copy(polar(bd.radius ?? boardRadius, bd.angle, bd.y ?? -0.25)); bg.rotation.y = bd.rotY ?? (bd.angle + Math.PI); liveGroup.add(bg);
    addBox(3.7, 1.55, 1.05, commonM.steelLo, 0, -1.05, 0, bg); // support column down to the inner ring
    addBox(4.25, 0.72, 1.22, commonM.steel, 0, 0.24, 0, bg); // plinth
    addBox(3.98, 0.15, 1.28, commonM.steelHi, 0, 0.66, 0.04, bg); // desk top
    addBox(3.86, 0.17, 0.82, commonM.mid, 0, 0.86, 0.34, bg, -0.24, 0, 0); // sloped console
    addBox(4.06, 1.38, 0.18, commonM.hi, 0, 1.34, -0.42, bg); // backboard face
    addBox(4.2, 0.1, 0.32, commonM.steelHi, 0, 2.06, -0.42, bg); // top cap
    addBox(0.84, 0.22, 0.5, commonM.hazard, -1.56, 0.98, 0.56, bg); // ticket slot block
    addBox(0.46, 0.13, 0.36, commonM.steelHi, 1.5, 0.96, 0.54, bg);
    // engraved board plate (texture redrawn with the theme)
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96;
    const cx2 = cv.getContext('2d'); const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const plateMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.62, metalness: 0.2, side: THREE.DoubleSide });
    const plate = mesh(new THREE.PlaneGeometry(3.2, 0.38), plateMat, bg, 0, 1.86, -0.32);
    boardRecords.push({ room: bd.room, label: bd.label, canvas: cv, ctx: cx2, tex, plateMat, plateMesh: plate });
    // six seat lamp sleeves + lens positions
    for (let i = 0; i < 6; i++) {
      const lx = -1.5 + i * 0.6;
      lampHousingItems.push({ wx: boardWorldLocal(bg, lx, 1.28, -0.29).toArray(), ry: bg.rotation.y });
      lampSlotsWorld[bi * 6 + i] = boardWorldLocal(bg, lx, 1.28, -0.21);
      addBox(0.13, 0.12, 0.16, commonM.steelHi, lx, 0.82, -0.24, bg); // socket collar
    }
    // room toggle lever (drops when that room has a working seat)
    const lever = new THREE.Group(); lever.position.set(-1.68, 0.86, 0.26); bg.add(lever);
    addBox(0.1, 0.52, 0.1, commonM.steelHi, 0, 0.26, 0, lever);
    addBox(0.24, 0.18, 0.24, commonM.hazard, 0, 0.54, 0, lever);
    lever.rotation.x = -0.42;
    boardLevers.set(bd.room, lever);
  }
  function drawBoardTextures() {
    for (const rec of boardRecords) {
      const c = rec.ctx; if (!c) continue;
      const t = tokens;
      c.fillStyle = t.hi; c.fillRect(0, 0, 512, 96);
      c.strokeStyle = t.steelLo; c.lineWidth = 4; c.strokeRect(4, 4, 504, 88);
      c.fillStyle = t.ink; c.font = '700 42px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'; c.textBaseline = 'middle';
      c.fillText(rec.label, 20, 47);
      c.fillStyle = t.inkSoft; c.font = '600 22px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      c.fillText('6 SEAT LAMPS · LIVE', 294, 49);
      rec.tex.needsUpdate = true;
    }
  }
  // lamp sleeves: one instanced batch for all 18 sockets
  const lampHousingMesh = new THREE.InstancedMesh(boxG(0.4, 0.88, 0.14), commonM.steelLo, 18);
  lampHousingMesh.name = 'aw-seat-lamp-housings'; lampHousingMesh.castShadow = true; lampHousingMesh.receiveShadow = true;
  {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1);
    lampHousingItems.forEach((it, i) => { p.fromArray(it.wx); q.setFromEuler(e.set(0, it.ry, 0)); m4.compose(p, q, sc); lampHousingMesh.setMatrixAt(i, m4); });
    lampHousingMesh.instanceMatrix.needsUpdate = true;
  }
  liveGroup.add(lampHousingMesh);
  // 18 lamp lenses: one instanced batch, colour switches with per-seat truth
  const seatLampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const seatLampMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.115, 0.115, 0.8, 10), seatLampMat, 18);
  seatLampMesh.name = 'aw-seat-lamps'; seatLampMesh.frustumCulled = false;
  {
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    lampSlotsWorld.forEach((v, i) => { m4.makeTranslation(v.x, v.y, v.z); seatLampMesh.setMatrixAt(i, m4); col.set(tokens.steel); seatLampMesh.setColorAt(i, col); });
    seatLampMesh.instanceMatrix.needsUpdate = true; if (seatLampMesh.instanceColor) seatLampMesh.instanceColor.needsUpdate = true;
  }
  liveGroup.add(seatLampMesh);

  // physical source selector lever on the control plinth (SIM / LIVE / REPLAY)
  const sourceLeverGroup = new THREE.Group(); sourceLeverGroup.name = 'aw-source-lever';
  sourceLeverGroup.position.copy(polar(14.15, -0.68, -0.78)); sourceLeverGroup.rotation.y = -0.68 + Math.PI; liveGroup.add(sourceLeverGroup);
  addBox(1.72, 0.46, 0.68, commonM.steelLo, 0, 0.14, 0, sourceLeverGroup);
  addBox(1.46, 0.07, 0.52, commonM.mid, 0, 0.42, 0, sourceLeverGroup);
  for (const nx of [-0.48, 0, 0.48]) addBox(0.16, 0.08, 0.26, commonM.steelHi, nx, 0.46, -0.02, sourceLeverGroup);
  addBox(0.3, 0.08, 0.3, commonM.hazard, -0.48, 0.5, 0.16, sourceLeverGroup); // SIM notch (lit when SIM)
  const srcStem = new THREE.Group(); srcStem.name = 'aw-source-stem'; srcStem.position.set(0, 0.45, 0); sourceLeverGroup.add(srcStem);
  addBox(0.1, 0.62, 0.1, commonM.steelHi, 0, 0.3, 0, srcStem);
  addCyl(0.13, 0.13, 0.18, commonM.accent, 0, 0.63, 0, srcStem, 0, 0, 0, 12);
  srcStem.rotation.z = -0.62;
  let sourceMode = 'sim';

  // six small solid inspection drones — one instanced batch per part, 3 active max
  const droneDocks = [1.28, -1.45, 3.02, -3.02, 1.9, -1.95].map((ang) => ({ ang, pos: polar(16.95, ang, -0.35) }));
  const droneBodyMesh = new THREE.InstancedMesh(boxG(0.78, 0.3, 1.12), commonM.steelHi, 6);
  const droneWingMesh = new THREE.InstancedMesh(boxG(1.48, 0.08, 0.72), commonM.steel, 6);
  const droneLampMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.1, 0.16, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 6);
  droneBodyMesh.name = 'aw-drones-body'; droneWingMesh.name = 'aw-drones-wings'; droneLampMesh.name = 'aw-drones-lamps';
  for (const dm of [droneBodyMesh, droneWingMesh, droneLampMesh]) { dm.frustumCulled = false; dm.castShadow = true; dm.receiveShadow = false; liveGroup.add(dm); }
  const drones = droneDocks.map((dk, i) => ({
    id: i, dock: dk.pos.clone(), dockAng: dk.ang, pos: dk.pos.clone(), yaw: dk.ang,
    state: 'docked', t: 0, mission: null, from: new THREE.Vector3(), target: new THREE.Vector3(),
    lampOn: false, orbit: i * 1.1,
  }));
  const droneMatrices = { m4: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(), p: new THREE.Vector3(), sc: new THREE.Vector3(1, 1, 1), col: new THREE.Color() };
  function writeDroneMatrices() {
    const dm = droneMatrices;
    for (let i = 0; i < drones.length; i++) {
      const d = drones[i];
      const ca = Math.cos(d.yaw), sa = Math.sin(d.yaw);
      dm.q.setFromEuler(dm.e.set(0, d.yaw, 0));
      // body
      dm.p.set(d.pos.x, d.pos.y + 0.3, d.pos.z); dm.m4.compose(dm.p, dm.q, dm.sc); droneBodyMesh.setMatrixAt(i, dm.m4);
      // wing (cross arm)
      dm.p.set(d.pos.x, d.pos.y + 0.11, d.pos.z); dm.m4.compose(dm.p, dm.q, dm.sc); droneWingMesh.setMatrixAt(i, dm.m4);
      // work lamp at local (0, 0.25, 0.62)
      dm.p.set(d.pos.x + 0.62 * sa, d.pos.y + 0.25, d.pos.z + 0.62 * ca);
      dm.m4.compose(dm.p, dm.q, dm.sc); droneLampMesh.setMatrixAt(i, dm.m4);
      dm.col.set(d.lampOn ? tokens.live : tokens.steelLo); droneLampMesh.setColorAt(i, dm.col);
    }
    droneBodyMesh.instanceMatrix.needsUpdate = true; droneWingMesh.instanceMatrix.needsUpdate = true; droneLampMesh.instanceMatrix.needsUpdate = true;
    if (droneLampMesh.instanceColor) droneLampMesh.instanceColor.needsUpdate = true;
  }
  let lampStates = Array(18).fill(false);
  let boardLoad = { discovery: 0, build: 0, launch: 0 };
  function refreshLampColors() {
    const litCol = new THREE.Color(tokens.live || tokens.cold || '#2e7f88');
    const offCol = new THREE.Color(tokens.steel || tokens.steelLo || tokens.lo2);
    for (let i = 0; i < 18; i++) seatLampMesh.setColorAt(i, lampStates[i] ? litCol : offCol);
    if (seatLampMesh.instanceColor) seatLampMesh.instanceColor.needsUpdate = true;
  }
  function setSeatLamps(states) {
    const arr = Array.isArray(states) ? states : [];
    let lit = 0; const load = { discovery: 0, build: 0, launch: 0 };
    for (let i = 0; i < 18; i++) {
      const on = !!arr[i]; lampStates[i] = on; if (on) lit++;
      if (on && i < 18) load[LIVE_ROOM_ORDER_FOR_STAGE[Math.floor(i / 6)]]++;
    }
    boardLoad = load;
    refreshLampColors();
    return { lit, total: 18, boardLoad: { ...boardLoad } };
  }
  const LIVE_ROOM_ORDER_FOR_STAGE = ['discovery', 'build', 'launch'];
  function setLiveSource(src) {
    sourceMode = src === 'live' || src === 'replay' ? src : 'sim';
    srcStem.rotation.z = sourceMode === 'sim' ? -0.62 : sourceMode === 'live' ? 0 : 0.62;
    return sourceMode;
  }
  function updateBoardLevers(dt) {
    const k = reducedMotion ? 1 : Math.min(1, dt * 5.5);
    for (const [room, lever] of boardLevers) {
      const target = (boardLoad[room] || 0) > 0 ? 0.18 : -0.42;
      lever.rotation.x += (target - lever.rotation.x) * k;
    }
  }
  function dispatchDrone(mission) {
    const active = drones.filter((d) => d.state !== 'docked').length;
    if (active >= 3) return false;
    const d = drones.find((x) => x.state === 'docked');
    if (!d || !mission || !STATION_IDS_FOR_DRONE.has(mission.station)) return false;
    const c = centres.get(mission.station);
    if (!c) return false;
    const a = angleOf(mission.station);
    d.state = 'out'; d.t = 0; d.lampOn = true;
    d.mission = Object.freeze({
      station: mission.station, room: mission.room, seatName: mission.seatName || 'seat', tool: mission.tool || 'tool',
      kind: mission.kind || 'tool', clock: mission.clock || '--:--:--', count: Number(mission.count) || 1, source: mission.source || 'live',
    });
    d.from.copy(d.dock);
    d.target.set(c.x + Math.sin(a) * 2.55, c.y + 2.55, c.z + Math.cos(a) * 2.55);
    d.orbit = (d.id * 1.7) % 6.28;
    return true;
  }
  const STATION_IDS_FOR_DRONE = new Set(['core', 'power', 'comms', 'fab', 'depot', 'gate']);
  function clearDrones() {
    for (const d of drones) {
      d.state = 'docked'; d.t = 0; d.mission = null; d.lampOn = false; d.pos.copy(d.dock); d.yaw = d.dockAng;
    }
    writeDroneMatrices();
  }
  function activeDroneCount() { let n = 0; for (const d of drones) if (d.state !== 'docked') n++; return n; }
  function updateDrones(dt) {
    const step = clamp(num(dt, 0), 0, 0.1);
    for (const d of drones) {
      if (d.state === 'docked') {
        d.pos.copy(d.dock); d.pos.y += Math.sin(fakeTime * 1.15 + d.id * 0.9) * 0.025;
        d.yaw = d.dockAng; d.lampOn = false;
        continue;
      }
      d.t += step;
      if (d.state === 'out') {
        const u = clamp(d.t / 1.15, 0, 1); const e = u * u * (3 - 2 * u);
        d.pos.lerpVectors(d.from, d.target, e); d.pos.y += Math.sin(u * Math.PI) * 1.35;
        const a = Math.atan2(d.target.x - d.from.x, d.target.z - d.from.z); d.yaw += (a - d.yaw) * Math.min(1, step * 7);
        if (u >= 1) { d.state = 'work'; d.t = 0; }
      } else if (d.state === 'work') {
        const u = clamp(d.t / 1.7, 0, 1);
        const orb = d.orbit + d.t * 2.6;
        d.pos.set(d.target.x + Math.cos(orb) * 0.32, d.target.y + Math.sin(orb * 1.4) * 0.12, d.target.z + Math.sin(orb) * 0.32);
        d.yaw += step * 1.8;
        if (u >= 1) { d.state = 'back'; d.t = 0; d.from.copy(d.pos); }
      } else { // back
        const u = clamp(d.t / 1.15, 0, 1); const e = u * u * (3 - 2 * u);
        d.pos.lerpVectors(d.from, d.dock, e); d.pos.y += Math.sin(u * Math.PI) * 0.9;
        const a = Math.atan2(d.dock.x - d.from.x, d.dock.z - d.from.z); d.yaw += (a - d.yaw) * Math.min(1, step * 6);
        if (u >= 1) { d.state = 'docked'; d.t = 0; d.mission = null; d.lampOn = false; d.pos.copy(d.dock); d.yaw = d.dockAng; }
      }
    }
    writeDroneMatrices();
  }
  for (const dm of [lampHousingMesh, seatLampMesh, droneBodyMesh, droneWingMesh, droneLampMesh]) dm.matrixAutoUpdate = true;
  setLiveSource('sim');

  // ---- engraved title plate at the apron front (physical plate, no callout) -----------------------
  const plateCanvas = document.createElement('canvas'); plateCanvas.width = 1024; plateCanvas.height = 176;
  const plateCtx = plateCanvas.getContext('2d');
  const plateTex = new THREE.CanvasTexture(plateCanvas); plateTex.colorSpace = THREE.SRGBColorSpace; plateTex.anisotropy = 4;
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.58, metalness: 0.35 });
  drawPlate();
  const plate = addBox(3.8, 0.66, 0.1, commonM.plateEdge, 0, -1.28, 17.78, group);
  plate.material = [commonM.plateEdge, commonM.plateEdge, commonM.plateEdge, commonM.plateEdge, plateMat, commonM.plateEdge];
  plate.rotation.x = -0.12;

  function drawPlate() {
    if (!plateCtx) return;
    const t = tokens;
    plateCtx.fillStyle = t.panelDeep; plateCtx.fillRect(0, 0, 1024, 176);
    plateCtx.strokeStyle = t.steel; plateCtx.lineWidth = 4; plateCtx.strokeRect(8, 8, 1008, 160);
    plateCtx.fillStyle = t.ink; plateCtx.font = '600 52px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    plateCtx.textBaseline = 'middle'; plateCtx.fillText('FIG 01  —  ANVIL WORKS', 32, 68);
    plateCtx.fillStyle = t.mute; plateCtx.font = '500 28px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    plateCtx.fillText('SIX-STATION BOTTOM-POUR RIG  ·  SIM / LIVE / REPLAY', 34, 123);
    for (let i = 0; i < 6; i++) { plateCtx.fillStyle = i === 0 ? t.accent : t.steel; plateCtx.fillRect(900, 36 + i * 17, 72, 6); }
    plateTex.needsUpdate = true;
  }

  // ---- theme / isolate material application --------------------------------------------------------
  function applyMats() {
    const t = tokens;
    for (const rec of mats) {
      const m = rec.m;
      let base = t[rec.baseKey] || t.mid;
      let dimmed = rec.dimmable && !rec.noDim && rec.station && isolate && selectedBlock && rec.station !== selectedBlock;
      if (dimmed) {
        base = srgbMix(base, t.lo2, themeName === 'light' ? 0.54 : 0.5);
        m.color.set(base);
        if (m.emissive && rec.emissiveKey) m.emissive.set(srgbMix(t[rec.emissiveKey], t.lo2, 0.55));
        m.emissiveIntensity = rec.emissiveIntensity * 0.35;
      } else {
        m.color.set(base);
        if (m.emissive) m.emissive.set(rec.emissiveKey ? (t[rec.emissiveKey] || '#000000') : '#000000');
        m.emissiveIntensity = rec.emissiveKey ? rec.emissiveIntensity : 0;
      }
      m.needsUpdate = false;
    }
    crescentMat.color.set(t.steelHi); crescentMat.opacity = themeName === 'light' ? 0.24 : 0.16;
    shadowMat.color.set(themeName === 'light' ? t.ink : '#000000'); shadowMat.opacity = themeName === 'light' ? 0.14 : 0.3;
    dustMat.color.set(t.mute); dust.visible = themeName === 'dark';
    haloMat.color.set(t.select); haloMat.opacity = themeName === 'light' ? 0.13 : 0.11;
    dustMat.opacity = themeName === 'light' ? 0 : 0.5;
    pourLight.color.set(t.accentHi); pourLight.intensity = themeName === 'light' ? 16 : 55;
    drawPlate();
    drawBoardTextures(); drawTally(); refreshLampColors(); writeDroneMatrices();
  }

  function refreshHot() {
    const activeService = selectedBlock && model?.state?.blocks?.[selectedBlock]?.service?.active;
    // Rail-hot follows the selected station; a station in Service Mode has its gate open and
    // its tap stream cut, so the hot line yields to the amber gauge instead.
    for (const [id, line] of hotLines) line.visible = id === hotBlock && !(activeService && id === selectedBlock);
  }

  function updateGates(dt) {
    // station gate opening follows service state; selected/fab gate is already open (hot tap)
    gateScale = 1;
    for (const [id, leaves] of gateLeaves) {
      const svc = model?.state?.blocks?.[id]?.service;
      const serviceOpen = !!svc?.active;
      const tapOpen = id === hotBlock;
      const target = serviceOpen ? 1.0 : tapOpen ? 0.42 : 0.0;
      const cur = leaves[0].pivot.userData.open ?? 0;
      const next = reducedMotion ? target : cur + (target - cur) * Math.min(1, dt * 6.5);
      for (const lf of leaves) {
        lf.pivot.userData.open = next;
        lf.pivot.rotation.y = lf.sx < 0 ? -next * 1.02 : next * 1.02;
      }
      const gs = gaugeBlocks.get(id) || [];
      const count = serviceOpen ? clamp((svc.stage ?? 0) + 1, 1, 3) : 0;
      for (const g of gs) {
        const on = g.idx < count;
        g.mesh.material = on ? g.on : g.off;
      }
    }
  }

  // Gate D performance: merge every static stage mesh into one batch per material (and shadow
  // flags). Dynamic subtrees (gates, gauges, hot runners, pour/pool/splash, boards/levers,
  // source lever, collar, title plate, backdrop, instanced drones/lamps) stay individual.
  function mergeStaticStageMeshes() {
    const skip = new Set();
    const addSkip = (o) => { if (o && o.traverse) o.traverse((x) => skip.add(x)); else if (o) skip.add(o); };
    addSkip(backdrop); addSkip(collar); addSkip(sourceLeverGroup); addSkip(plate); if (tallyGroup) addSkip(tallyGroup);
    for (const g of boardLevers.values()) addSkip(g);
    for (const leaves of gateLeaves.values()) for (const lf of leaves) addSkip(lf.pivot);
    for (const line of hotLines.values()) addSkip(line);
    for (const gs of gaugeBlocks.values()) for (const g of gs) addSkip(g.mesh);
    for (const rec of boardRecords) addSkip(rec.plateMesh);
    addSkip(stream); addSkip(pool); addSkip(splash);
    const buckets = new Map();
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || skip.has(o)) return;
      if (Array.isArray(o.material) || !o.material || o.material.transparent || o.material.map) return;
      if (o.renderOrder !== 0 || o.morphTargetInfluences) return;
      const key = `${o.material.uuid}|${o.castShadow ? 1 : 0}|${o.receiveShadow ? 1 : 0}`;
      if (!buckets.has(key)) buckets.set(key, { material: o.material, cast: o.castShadow, receive: o.receiveShadow, meshes: [] });
      buckets.get(key).meshes.push(o);
    });
    let batchNo = 0, removed = 0, mergedCount = 0;
    for (const b of buckets.values()) {
      if (b.meshes.length < 2) continue;
      const geos = [];
      let compatible = true;
      const refAttrs = b.meshes[0].geometry.attributes;
      const refKeys = Object.keys(refAttrs).sort().join(',');
      for (const o of b.meshes) {
        const g = o.geometry.clone();
        if (Object.keys(g.attributes).sort().join(',') !== refKeys || !!g.index !== !!b.meshes[0].geometry.index) { g.dispose(); compatible = false; break; }
        g.applyMatrix4(o.matrixWorld);
        geos.push(g);
      }
      if (!compatible) { for (const g of geos) g.dispose(); continue; }
      let mergedGeo = null;
      try { mergedGeo = mergeGeometries(geos, false); } catch { mergedGeo = null; }
      for (const g of geos) g.dispose();
      if (!mergedGeo) continue;
      const merged = new THREE.Mesh(mergedGeo, b.material);
      merged.name = `aw-merged-static-${batchNo++}`;
      merged.castShadow = b.cast; merged.receiveShadow = b.receive;
      merged.matrixAutoUpdate = false; merged.updateMatrix();
      group.add(merged);
      for (const o of b.meshes) { o.parent?.remove(o); try { o.geometry.dispose(); } catch { /* noop */ } removed++; }
      mergedCount++;
    }
    return { batches: mergedCount, removed, meshesLeft: 0 };
  }

  let fakeTime = 0;
  function update(dt, t) {
    if (disposed) return;
    simTime += clamp(num(dt, 0), 0, 0.1);
    fakeTime = Number.isFinite(t) ? t : fakeTime + 0.016;
    const running = model?.state?.pipeline?.running !== false;
    // Pour state from the model only. Stream shrinks to zero length if pipeline paused.
    const y0 = streamBottomY;
    const y1 = streamTopY;
    const len = running ? Math.max(0.02, y1 - y0) : 0.001;
    stream.visible = running; splash.visible = running;
    stream.scale.y = len / streamLen;
    stream.position.y = y0 + len * 0.5;
    const breathe = 0.72 + 0.1 * Math.sin(fakeTime * 1.25);
    commonM.melt.emissiveIntensity = running ? 1.08 + 0.12 * Math.sin(fakeTime * 1.25) : 0.18;
    pourLight.intensity = (themeName === 'light' ? 16 : 55) * (running ? 0.92 + 0.08 * Math.sin(fakeTime * 1.1) : 0.16);
    commonM.accent.emissiveIntensity = running ? 0.5 + 0.08 * Math.sin(fakeTime * 1.1) : 0.14;
    // two pool rings
    const pulse = 1 + (running ? 0.035 * Math.sin(fakeTime * 1.9) : 0);
    pool.scale.setScalar(pulse); splash.scale.setScalar(1 + 0.15 * Math.sin(fakeTime * 2.6));
    refreshHot();
    updateGates(num(dt, 0.016));
    updateDrones(num(dt, 0.016));
    updateBoardLevers(num(dt, 0.016));
  }

  function setTheme(name) {
    themeName = name === 'light' ? 'light' : 'dark';
    tokens = STAGE_THEMES[themeName];
    applyMats();
    return tokens;
  }
  function setSelection(blockId) {
    selectedBlock = blockId && stations.has(blockId) ? blockId : null;
    hotBlock = selectedBlock || 'fab';
    if (selectedBlock) {
      const c = centres.get(selectedBlock);
      collar.position.set(c.x, 0.05, c.z);
      collar.visible = true;
    } else {
      collar.visible = false;
    }
    refreshHot();
    applyMats();
    return { selectedBlock, hotBlock };
  }
  function setIsolate(on) {
    isolate = !!on;
    if (!isolate) { /* selection collar stays as selection cue */ }
    applyMats();
    return isolate;
  }
  function dimColor(color) {
    const base = color.getHexString ? `#${color.getHexString()}` : String(color);
    return new THREE.Color(srgbMix(base, tokens.lo2, themeName === 'light' ? 0.54 : 0.5));
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    group.traverse((o) => {
      if (o.isMesh || o.isInstancedMesh || o.isPoints) {
        try { o.geometry?.dispose?.(); } catch { /* noop */ }
      }
    });
    for (const rec of mats) { try { rec.m.dispose?.(); } catch { /* noop */ } }
    try { plateTex.dispose(); } catch { /* noop */ }
    try { crescent.geometry.dispose(); crescentMat.dispose(); shadowDisc.geometry.dispose(); shadowMat.dispose(); dustGeo.dispose(); dustMat.dispose(); halo.geometry.dispose(); haloMat.dispose(); } catch { /* noop */ }
    if (scene) scene.remove(group);
  }

  group.updateMatrixWorld(true);
  freeze(group);
  const mergedInfo = mergeStaticStageMeshes();
  group.updateMatrixWorld(true);
  for (const node of [lampHousingMesh, seatLampMesh, droneBodyMesh, droneWingMesh, droneLampMesh, ...boardLevers.values()]) { node.matrixAutoUpdate = true; node.updateMatrix?.(); }
  group.traverse((o) => { if (o.name === 'aw-source-lever') o.matrixAutoUpdate = true; });
  group.traverse((o) => { if (o.name === 'aw-source-stem') o.matrixAutoUpdate = true; });
  stream.matrixAutoUpdate = true; pool.matrixAutoUpdate = true; splash.matrixAutoUpdate = true;
  applyMats();
  setSelection(null);
  update(0, 0);

  return {
    group,
    tokens: () => tokens,
    theme: () => themeName,
    setTheme,
    setSelection,
    setIsolate,
    setSeatLamps,
    dispatchDrone,
    activeDroneCount,
    clearDrones,
    setLiveSource,
    setTally,
    setIsolateBlock: (blockId) => { selectedBlock = blockId && stations.has(blockId) ? blockId : null; hotBlock = selectedBlock || 'fab'; if (selectedBlock) { const c = centres.get(selectedBlock); collar.position.set(c.x, 0.05, c.z); collar.visible = true; } else collar.visible = false; refreshHot(); applyMats(); },
    dimColor,
    update,
    dispose,
    stats: () => {
      let meshes = 0, instanced = 0, tris = 0;
      group.traverse((o) => { if (o.isInstancedMesh) { instanced += 1; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3 * o.count; } else if (o.isMesh) { meshes += 1; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; } });
      return { meshes, instanced, triangles: Math.round(tris), mergedBatches: mergedInfo.batches, mergedFrom: mergedInfo.removed, stationCount: stations.size, hotStation: hotBlock, theme: themeName, isolate, switchboards: boardDefs.length, seatLamps: 18, drones: drones.length, activeDrones: activeDroneCount(), litSeatLamps: lampStates.filter(Boolean).length, tally: { label: tallyData.label, cells: tallyData.cells.map((c) => [c[0], c[1]]) } };
    },
    _parts: { stations, hotLines, gateLeaves, collar, plate, pool, stream, commonM, stationMats, seatLampMesh, lampSlotsWorld, boardRecords, drones, sourceLeverGroup, tallyGroup, boardLoad: () => ({ ...boardLoad }) },
    liveState: () => ({ source: sourceMode, lampStates: lampStates.slice(), boardLoad: { ...boardLoad }, activeDrones: activeDroneCount(), drones: drones.map((d) => ({ id: d.id, state: d.state, station: d.mission?.station || null, lampOn: d.lampOn })) }),
  };
}

export default createAnvilStage;
