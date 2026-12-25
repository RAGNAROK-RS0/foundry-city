// src/flow.js — Foundry City Phase C · laser pipeline flow network (three.js only)
//
// Functional VFX for the six-edge pipeline ring: fab→power→core→comms→depot→gate→fab.
// Conduits are smooth curves anchored at the manifest sector ports, arcing radially outward and
// above the ring so they clear the blocks and crown. Packets are NOT decorative loops: every
// visible packet is a live entry in model.state.pipeline.edges[edgeKey].pulses (progress 0..1).
//
// The module never touches the DOM, timers or randomness, and never throws when the model,
// manifest, pipeline state or individual edges are missing/incomplete.
//
// Public API (createFlowNetwork):
//   { group, edges, update(dt, t), setVisible(v), isVisible(), setSelectedEdge(idOrNull),
//     setHoverEdge(idOrNull), pick(raycaster), getEdgeIdForObject(obj), dispose(), getStats(),
//     setReducedMotion(v), setModel(m) }
//
// Edge state colours: running #5fb7ae · queued #ffb15c · blocked #ff3146 · idle dim.

import * as THREE from 'three';

/** The six chain edges in flow order. Keys match model.state.pipeline.edges keys. */
export const FLOW_CHAIN = Object.freeze([
  Object.freeze({ edgeKey: 'fab_power', from: 'fab', to: 'power', sourcePort: 'fab_out_power', targetPort: 'power_in_fab' }),
  Object.freeze({ edgeKey: 'power_core', from: 'power', to: 'core', sourcePort: 'power_out_core', targetPort: 'core_in_power' }),
  Object.freeze({ edgeKey: 'core_comms', from: 'core', to: 'comms', sourcePort: 'core_out_comms', targetPort: 'comms_in_core' }),
  Object.freeze({ edgeKey: 'comms_depot', from: 'comms', to: 'depot', sourcePort: 'comms_out_depot', targetPort: 'depot_in_comms' }),
  Object.freeze({ edgeKey: 'depot_gate', from: 'depot', to: 'gate', sourcePort: 'depot_out_gate', targetPort: 'gate_in_depot' }),
  Object.freeze({ edgeKey: 'gate_fab', from: 'gate', to: 'fab', sourcePort: 'gate_out_fab', targetPort: 'fab_in_gate' }),
]);

/** State colours (base sRGB hex). Running/queued/blocked follow the Phase C spec. */
export const FLOW_PALETTE = Object.freeze({
  running: 0x5fb7ae,
  queued: 0xffb15c,
  blocked: 0xff3146,
  idle: 0x244a47,
});

export const FLOW_STATES = Object.freeze(['running', 'queued', 'blocked', 'idle']);

// ---------------------------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------------------------
const RING_CENTER_X = 0;
const RING_CENTER_Z = 0;
const ARC_PUSH = 2.0; // extra radial metres at the arc apex (outward, away from blocks)
const ARC_RISE = 2.7; // extra height at the arc apex (ports sit at y ≈ 1.2–1.3 → apex ≈ y 4.0)
const ARC_ENTRY_OUT = 1.15; // how far the conduit runs straight out of a port before climbing
const ARC_ENTRY_RISE = 0.5;
const ARC_FRACTIONS = [0.26, 0.5, 0.74];

const TUBE_SEGMENTS = 64;
const TUBE_RADIAL = 6;
const BASE_RADIUS = 0.105;
const CORE_RADIUS = 0.04;
const SHEATH_RADIUS = 0.2;
const HALO_RADIUS = 0.235;
const HIT_SEGMENTS = 28;
const HIT_RADIAL = 5;
const HIT_RADIUS = 0.38;

const RING_RADIUS = 0.27;
const RING_TUBE = 0.034;
const RING_RADIAL = 6;
const RING_TUBULAR = 22;

const PULSE_SAMPLES = 96;
const MAX_PULSES = 96;

const STATE_STRENGTH = { running: 1.0, queued: 0.88, blocked: 1.0, idle: 0.12 };
const STATE_SMOOTHING = 6.5; // 1/s

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------
function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function toNumber(v, fallback = 0) {
  if (isNum(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function firstFinite(...values) {
  for (const v of values) {
    const n = toNumber(v, NaN);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function getBlock(blocks, id) {
  if (!blocks || !id) return null;
  if (Array.isArray(blocks)) {
    for (const b of blocks) if (b && b.id === id) return b;
    return null;
  }
  if (typeof blocks === 'object') return blocks[id] || null;
  return null;
}

/**
 * Resolve one edge's visual state from live model data.
 *  - blocked: edge.blocked, target block in service/fault, or target queue near capacity
 *  - queued : target/edge queue in backlog (at least half of capacity, or any queue when no cap)
 *  - idle   : pipeline not running, or no pipeline edge record (dim)
 *  - running: carrying flow normally (teal)
 * Real model fields covered: edge {queue, blocked}, block {queue, queueCapacity, mode, service.active}.
 */
function resolveEdgeState(edgeState, targetBlock, running, pipelineCap) {
  if (!edgeState || typeof edgeState !== 'object') return 'idle';
  if (!running) return 'idle';

  const edgeQueue = Math.max(0, toNumber(edgeState.queue, 0));
  const blockQueue = targetBlock ? Math.max(0, toNumber(targetBlock.queue, 0)) : 0;
  const mode = targetBlock && typeof targetBlock.mode === 'string' ? targetBlock.mode.toLowerCase() : '';
  const serviceActive = !!(targetBlock && targetBlock.service && targetBlock.service.active === true);
  const inService =
    mode === 'service' ||
    mode === 'maintenance' ||
    serviceActive ||
    (targetBlock && targetBlock.service === true) ||
    (!mode && targetBlock && toNumber(targetBlock.serviceStage, 0) > 0);
  const modeFault = /block|jam|fault|stall|halt|offline|down/.test(mode);

  const cap = targetBlock
    ? firstFinite(
        targetBlock.queueCapacity,
        targetBlock.capacity,
        targetBlock.queueCap,
        targetBlock.cap,
        targetBlock.maxQueue,
        pipelineCap,
      )
    : pipelineCap;

  const queueLevel = Math.max(edgeQueue, blockQueue);
  let nearCap = false;
  let backlog = false;
  if (cap !== null && cap > 0) {
    nearCap = blockQueue >= cap - 1 || blockQueue / cap >= 0.85;
    // Steady-state buffers (≈25% full) stay teal; a half-full queue is a visible backlog (amber).
    backlog = queueLevel >= Math.max(1, Math.ceil(cap * 0.5));
  } else {
    backlog = edgeQueue > 0 || blockQueue > 0;
  }

  if (edgeState.blocked === true || inService || modeFault || nearCap) return 'blocked';
  if (backlog) return 'queued';
  return 'running';
}

export function createFlowNetwork(options = {}) {
  const {
    scene,
    THREE: threeArg,
    manifest,
    model: initialModel,
    reducedMotion: initialReducedMotion = false,
    onSelectEdge = null,
    onHoverEdge = null,
  } = options || {};

  const T = threeArg || THREE;

  // ---- mutable closure state -----------------------------------------------------------------
  let model = initialModel || null;
  let reducedMotion = !!initialReducedMotion;
  let visible = true;
  let disposed = false;
  let selectedId = null;
  let hoverId = null;
  let activePulses = 0;
  let lastRunning = false;
  let accumTime = 0;

  // ---- group ---------------------------------------------------------------------------------
  const group = new T.Group();
  group.name = 'pipeline-flow';
  group.userData.flow = true;

  // ---- ownership tracking (dispose) ----------------------------------------------------------
  const ownedGeometries = new Set();
  const ownedMaterials = new Set();
  const ownGeo = (g) => {
    ownedGeometries.add(g);
    return g;
  };
  const ownMat = (m) => {
    ownedMaterials.add(m);
    return m;
  };

  // ---- colours / temps -------------------------------------------------------------------------
  const WHITE = new T.Color(1, 1, 1);
  const PALETTE = {
    running: new T.Color(FLOW_PALETTE.running),
    queued: new T.Color(FLOW_PALETTE.queued),
    blocked: new T.Color(FLOW_PALETTE.blocked),
    idle: new T.Color(FLOW_PALETTE.idle),
  };
  const BASE_CONDUIT_COLOR = new T.Color(0x16262a);
  const HALO_COLOR = new T.Color(0x8fc8ff);
  const tmpColor = new T.Color();
  const tmpPos = new T.Vector3();
  const tmpTan = new T.Vector3();
  const tmpQuat = new T.Quaternion();
  const zAxis = new T.Vector3(0, 0, 1);
  const dummy = new T.Object3D();

  // ---- manifest ports ---------------------------------------------------------------------------
  const sectorsById = new Map();
  if (manifest && Array.isArray(manifest.sectors)) {
    for (const s of manifest.sectors) if (s && typeof s.id === 'string') sectorsById.set(s.id, s);
  }

  function findPort(chainEdge, isSource) {
    const sectorId = isSource ? chainEdge.from : chainEdge.to;
    const wantId = isSource ? chainEdge.sourcePort : chainEdge.targetPort;
    const sector = sectorsById.get(sectorId);
    const ports = sector && Array.isArray(sector.ports) ? sector.ports : [];
    const port =
      ports.find((p) => p && p.id === wantId) ||
      ports.find((p) => p && p.flow === (isSource ? 'out' : 'in')) ||
      null;
    if (!port || !Array.isArray(port.pos) || port.pos.length < 3) return null;
    const px = Number(port.pos[0]);
    const py = Number(port.pos[1]);
    const pz = Number(port.pos[2]);
    if (![px, py, pz].every(Number.isFinite)) return null;

    const pos = new T.Vector3(px, py, pz);
    let dir = null;
    if (Array.isArray(port.dir) && port.dir.length >= 3) {
      const dx = Number(port.dir[0]) || 0;
      const dz = Number(port.dir[2]) || 0;
      if (dx * dx + dz * dz > 1e-6) dir = new T.Vector3(dx, 0, dz).normalize();
    }
    if (!dir) {
      const cx = sector && Array.isArray(sector.center) ? toNumber(sector.center[0], 0) : 0;
      const cz = sector && Array.isArray(sector.center) && sector.center.length >= 3 ? toNumber(sector.center[2], 0) : 0;
      dir = new T.Vector3(px - cx, 0, pz - cz);
      if (dir.lengthSq() < 1e-6) dir.set(px - RING_CENTER_X, 0, pz - RING_CENTER_Z);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      dir.normalize();
    }
    return { id: typeof port.id === 'string' ? port.id : wantId, label: port.label || '', pos, dir };
  }

  // ---- geometry builders ------------------------------------------------------------------------
  function buildConduitCurve(src, tgt) {
    const rS = Math.hypot(src.pos.x - RING_CENTER_X, src.pos.z - RING_CENTER_Z);
    const rT = Math.hypot(tgt.pos.x - RING_CENTER_X, tgt.pos.z - RING_CENTER_Z);
    const aS = Math.atan2(src.pos.z - RING_CENTER_Z, src.pos.x - RING_CENTER_X);
    const aT = Math.atan2(tgt.pos.z - RING_CENTER_Z, tgt.pos.x - RING_CENTER_X);
    let dA = aT - aS;
    while (dA > Math.PI) dA -= Math.PI * 2;
    while (dA < -Math.PI) dA += Math.PI * 2;
    const baseY = Math.max(src.pos.y, tgt.pos.y);

    const points = [];
    points.push(src.pos.clone());
    points.push(
      new T.Vector3(
        src.pos.x + src.dir.x * ARC_ENTRY_OUT,
        src.pos.y + ARC_ENTRY_RISE,
        src.pos.z + src.dir.z * ARC_ENTRY_OUT,
      ),
    );
    for (const f of ARC_FRACTIONS) {
      const a = aS + dA * f;
      const bell = Math.sin(Math.PI * f); // 0 at ends, 1 at apex
      const r = rS + (rT - rS) * f + ARC_PUSH * (0.3 + 0.7 * bell);
      const y = baseY + ARC_RISE * Math.pow(Math.max(0, bell), 0.9);
      points.push(new T.Vector3(RING_CENTER_X + Math.cos(a) * r, y, RING_CENTER_Z + Math.sin(a) * r));
    }
    points.push(
      new T.Vector3(
        tgt.pos.x + tgt.dir.x * ARC_ENTRY_OUT,
        tgt.pos.y + ARC_ENTRY_RISE,
        tgt.pos.z + tgt.dir.z * ARC_ENTRY_OUT,
      ),
    );
    points.push(tgt.pos.clone());
    return new T.CatmullRomCurve3(points, false, 'centripetal', 0.5);
  }

  function bakeSamples(curve) {
    const n = PULSE_SAMPLES;
    const pos = new Float32Array(n * 3);
    const tan = new Float32Array(n * 3);
    const p = new T.Vector3();
    const d = new T.Vector3();
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      curve.getPointAt(u, p);
      curve.getTangentAt(u, d);
      if (d.lengthSq() < 1e-8) d.set(1, 0, 0);
      d.normalize();
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = p.y;
      pos[i * 3 + 2] = p.z;
      tan[i * 3] = d.x;
      tan[i * 3 + 1] = d.y;
      tan[i * 3 + 2] = d.z;
    }
    return { pos, tan, length: curve.getLength() };
  }

  function sampleBaked(rec, u, outPos, outTan) {
    const s = rec.samples;
    const f = clamp01(u) * (PULSE_SAMPLES - 1);
    const i = Math.floor(f);
    const j = Math.min(PULSE_SAMPLES - 1, i + 1);
    const a = f - i;
    const i3 = i * 3;
    const j3 = j * 3;
    const P = s.pos;
    const D = s.tan;
    outPos.set(
      P[i3] + (P[j3] - P[i3]) * a,
      P[i3 + 1] + (P[j3 + 1] - P[i3 + 1]) * a,
      P[i3 + 2] + (P[j3 + 2] - P[i3 + 2]) * a,
    );
    outTan.set(
      D[i3] + (D[j3] - D[i3]) * a,
      D[i3 + 1] + (D[j3 + 1] - D[i3 + 1]) * a,
      D[i3 + 2] + (D[j3 + 2] - D[i3 + 2]) * a,
    );
    if (outTan.lengthSq() < 1e-8) outTan.set(1, 0, 0);
    else outTan.normalize();
  }

  // ---- shared resources -------------------------------------------------------------------------
  const ringGeometry = ownGeo(new T.TorusGeometry(RING_RADIUS, RING_TUBE, RING_RADIAL, RING_TUBULAR));
  const hitTargets = [];

  // ---- per-edge records -------------------------------------------------------------------------
  const recs = [];
  let baseDraws = 2; // the two instanced pulse layers (always present in the group)
  let baseTriangles = 0;

  for (let index = 0; index < FLOW_CHAIN.length; index++) {
    const chain = FLOW_CHAIN[index];
    const src = findPort(chain, true);
    const tgt = findPort(chain, false);
    const rec = {
      id: chain.edgeKey,
      edgeKey: chain.edgeKey,
      from: chain.from,
      to: chain.to,
      sourcePort: src ? src.id : chain.sourcePort,
      targetPort: tgt ? tgt.id : chain.targetPort,
      built: false,
      length: 0,
      samples: null,
      mats: null,
      baseMesh: null,
      sheathMesh: null,
      haloMesh: null,
      coreMesh: null,
      hitMesh: null,
      sourceRing: null,
      targetRing: null,
      ringMat: null,
      colCur: new T.Color(FLOW_PALETTE.idle),
      sCur: 0.05,
      sEff: 0.05,
      state: 'idle',
      pulseCount: 0,
      phase: index * 1.37,
    };
    recs.push(rec);
    if (!src || !tgt) continue;

    const curve = buildConduitCurve(src, tgt);
    rec.samples = bakeSamples(curve);
    rec.length = rec.samples.length;

    const baseGeo = ownGeo(new T.TubeGeometry(curve, TUBE_SEGMENTS, BASE_RADIUS, TUBE_RADIAL, false));
    const coreGeo = ownGeo(new T.TubeGeometry(curve, TUBE_SEGMENTS, CORE_RADIUS, TUBE_RADIAL, false));
    const sheathGeo = ownGeo(new T.TubeGeometry(curve, TUBE_SEGMENTS, SHEATH_RADIUS, TUBE_RADIAL, false));
    const haloGeo = ownGeo(new T.TubeGeometry(curve, TUBE_SEGMENTS, HALO_RADIUS, 5, false));
    const hitGeo = ownGeo(new T.TubeGeometry(curve, HIT_SEGMENTS, HIT_RADIUS, HIT_RADIAL, false));

    const baseMat = ownMat(
      new T.MeshBasicMaterial({
        color: BASE_CONDUIT_COLOR.clone(),
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        fog: false,
        toneMapped: true,
      }),
    );
    baseMat.name = `flow-base-${rec.id}`;

    const sheathMat = ownMat(
      new T.MeshBasicMaterial({
        color: PALETTE.running.clone(),
        transparent: true,
        opacity: 0.08,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    sheathMat.name = `flow-sheath-${rec.id}`;

    const coreMat = ownMat(
      new T.MeshBasicMaterial({
        color: PALETTE.running.clone(),
        transparent: true,
        opacity: 0.5,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    coreMat.name = `flow-core-${rec.id}`;

    const haloMat = ownMat(
      new T.MeshBasicMaterial({
        color: HALO_COLOR.clone(),
        transparent: true,
        opacity: 0,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    haloMat.name = `flow-halo-${rec.id}`;

    const ringMat = ownMat(
      new T.MeshBasicMaterial({
        color: PALETTE.running.clone(),
        transparent: true,
        opacity: 0.6,
        blending: T.AdditiveBlending,
        depthWrite: false,
        fog: false,
        toneMapped: false,
        side: T.DoubleSide,
      }),
    );
    ringMat.name = `flow-ring-${rec.id}`;

    const hitMat = ownMat(
      new T.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        colorWrite: false,
        fog: false,
        side: T.DoubleSide,
      }),
    );
    hitMat.name = `flow-hit-${rec.id}`;

    const baseMesh = new T.Mesh(baseGeo, baseMat);
    baseMesh.name = `flow-base-${rec.id}`;
    baseMesh.renderOrder = 1;
    baseMesh.userData.flowEdge = rec.id;

    const sheathMesh = new T.Mesh(sheathGeo, sheathMat);
    sheathMesh.name = `flow-sheath-${rec.id}`;
    sheathMesh.renderOrder = 2;
    sheathMesh.userData.flowEdge = rec.id;

    const haloMesh = new T.Mesh(haloGeo, haloMat);
    haloMesh.name = `flow-halo-${rec.id}`;
    haloMesh.renderOrder = 3;
    haloMesh.visible = false;
    haloMesh.userData.flowEdge = rec.id;

    const coreMesh = new T.Mesh(coreGeo, coreMat);
    coreMesh.name = `flow-core-${rec.id}`;
    coreMesh.renderOrder = 4;
    coreMesh.userData.flowEdge = rec.id;

    const hitMesh = new T.Mesh(hitGeo, hitMat);
    hitMesh.name = `flow-hit-${rec.id}`;
    hitMesh.renderOrder = 0;
    hitMesh.userData.flowEdge = rec.id;

    const sourceRing = new T.Mesh(ringGeometry, ringMat);
    sourceRing.name = `flow-ring-src-${rec.id}`;
    sourceRing.position.copy(src.pos);
    sourceRing.quaternion.setFromUnitVectors(zAxis, src.dir);
    sourceRing.renderOrder = 5;
    sourceRing.userData.flowEdge = rec.id;

    const targetRing = new T.Mesh(ringGeometry, ringMat);
    targetRing.name = `flow-ring-dst-${rec.id}`;
    targetRing.position.copy(tgt.pos);
    targetRing.quaternion.setFromUnitVectors(zAxis, tgt.dir);
    targetRing.renderOrder = 5;
    targetRing.userData.flowEdge = rec.id;

    group.add(baseMesh, sheathMesh, haloMesh, coreMesh, hitMesh, sourceRing, targetRing);
    hitTargets.push(hitMesh);

    rec.built = true;
    rec.mats = { baseMat, sheathMat, haloMat, coreMat, ringMat, hitMat };
    rec.baseMesh = baseMesh;
    rec.sheathMesh = sheathMesh;
    rec.haloMesh = haloMesh;
    rec.coreMesh = coreMesh;
    rec.hitMesh = hitMesh;
    rec.sourceRing = sourceRing;
    rec.targetRing = targetRing;
    rec.ringMat = ringMat;

    const tri = (g) => (g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0);
    baseDraws += 7; // base + sheath + halo + core + hit + 2 port rings
    baseTriangles +=
      tri(baseGeo) + tri(coreGeo) + tri(sheathGeo) + tri(haloGeo) + tri(hitGeo) + tri(ringGeometry) * 2;
  }

  // ---- instanced pulses ---------------------------------------------------------------------------
  const pulseCoreGeo = ownGeo(new T.SphereGeometry(0.15, 10, 8));
  const pulseGlowGeo = ownGeo(new T.SphereGeometry(0.32, 12, 8));
  const pulseCoreMat = ownMat(
    new T.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: T.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    }),
  );
  pulseCoreMat.name = 'flow-pulse-core';
  const pulseGlowMat = ownMat(
    new T.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.38,
      blending: T.AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    }),
  );
  pulseGlowMat.name = 'flow-pulse-glow';

  const pulseGlow = new T.InstancedMesh(pulseGlowGeo, pulseGlowMat, MAX_PULSES);
  pulseGlow.name = 'flow-pulse-glow';
  pulseGlow.count = 0;
  pulseGlow.frustumCulled = false;
  pulseGlow.renderOrder = 6;
  pulseGlow.instanceMatrix.setUsage(T.DynamicDrawUsage);

  const pulseCore = new T.InstancedMesh(pulseCoreGeo, pulseCoreMat, MAX_PULSES);
  pulseCore.name = 'flow-pulse-core';
  pulseCore.count = 0;
  pulseCore.frustumCulled = false;
  pulseCore.renderOrder = 7;
  pulseCore.instanceMatrix.setUsage(T.DynamicDrawUsage);
  // Allocate the instance-colour buffers once (white base; per-pulse colours written in update).
  pulseGlow.setColorAt(0, WHITE);
  pulseCore.setColorAt(0, WHITE);
  if (pulseGlow.instanceColor) pulseGlow.instanceColor.setUsage(T.DynamicDrawUsage);
  if (pulseCore.instanceColor) pulseCore.instanceColor.setUsage(T.DynamicDrawUsage);
  group.add(pulseGlow, pulseCore);

  const perPulseTris =
    (pulseCoreGeo.index ? pulseCoreGeo.index.count / 3 : pulseCoreGeo.attributes.position.count / 3) +
    (pulseGlowGeo.index ? pulseGlowGeo.index.count / 3 : pulseGlowGeo.attributes.position.count / 3);

  // ---- public edge descriptors ------------------------------------------------------------------
  const edges = recs.map((r) =>
    Object.freeze({
      id: r.id,
      from: r.from,
      to: r.to,
      edgeKey: r.edgeKey,
      sourcePort: r.sourcePort,
      targetPort: r.targetPort,
    }),
  );
  const edgeById = new Map(edges.map((e) => [e.id, e]));

  // ---- add to scene -----------------------------------------------------------------------------
  if (scene && typeof scene.add === 'function') scene.add(group);
  group.visible = visible;

  // ---- helpers ------------------------------------------------------------------------------------
  function normalizeEdgeId(value) {
    let raw = value;
    if (raw && typeof raw === 'object') raw = raw.edgeId !== undefined ? raw.edgeId : raw.id;
    if (typeof raw !== 'string') return null;
    return edgeById.has(raw) ? raw : null;
  }

  function safeCall(fn, arg) {
    if (typeof fn !== 'function') return;
    try {
      fn(arg);
    } catch (err) {
      // Never surface noise from consumer callbacks into the render loop / console.
    }
  }

  // ---- update -------------------------------------------------------------------------------------
  function update(dt, t) {
    if (disposed || !visible) return;

    const step = Math.min(0.1, Math.max(0, isNum(dt) ? dt : 0));
    let time;
    if (isNum(t)) {
      time = t;
      accumTime = t;
    } else {
      accumTime += step;
      time = accumTime;
    }
    const k = 1 - Math.exp(-step * STATE_SMOOTHING);

    const st = model && model.state ? model.state : null;
    const pipeline = st && st.pipeline ? st.pipeline : null;
    const edgeStates =
      pipeline && pipeline.edges && typeof pipeline.edges === 'object' ? pipeline.edges : null;
    const blocks = st && st.blocks ? st.blocks : null;
    const running = !!(pipeline && pipeline.running);
    const pipelineCap = pipeline
      ? firstFinite(pipeline.queueCap, pipeline.capacity, pipeline.maxQueue, pipeline.edgeCapacity)
      : null;

    lastRunning = running;

    let pulseSlot = 0;

    for (const rec of recs) {
      // ---- state resolution + colour smoothing ----
      const es = edgeStates ? edgeStates[rec.id] : null;
      const targetBlock = getBlock(blocks, rec.to);
      const state = resolveEdgeState(es, targetBlock, running, pipelineCap);
      rec.state = state;

      const strengthT = STATE_STRENGTH[state];
      rec.sCur += (strengthT - rec.sCur) * k;
      rec.colCur.lerp(PALETTE[state], k);

      // selection: the chosen edge is lifted and haloed, the rest drop to a faint trace
      let gain = 1;
      if (selectedId) gain *= rec.id === selectedId ? 1.15 : 0.11;
      if (hoverId === rec.id) gain *= selectedId && selectedId !== rec.id ? 2.6 : 1.22;
      const sEff = Math.max(0, Math.min(1.6, rec.sCur * gain));
      rec.sEff = sEff;
      const dimmed = !!selectedId && rec.id !== selectedId;

      const lim = Math.min(1, rec.sCur);

      if (rec.built) {
        const { baseMat, sheathMat, haloMat, coreMat, ringMat } = rec.mats;

        // dark base conduit: subtle state tint so idle edges still read as hardware
        baseMat.color.copy(BASE_CONDUIT_COLOR).lerp(rec.colCur, 0.06 + 0.22 * lim);
        baseMat.opacity = (0.5 + 0.32 * lim) * (dimmed ? 0.5 : 1);

        // soft additive halo around the conduit
        sheathMat.color.copy(rec.colCur).multiplyScalar(0.5 + 0.7 * sEff);
        sheathMat.opacity = Math.min(0.42, Math.max(0, 0.035 + 0.2 * sEff));

        // bright additive laser core (pushed above the bloom threshold when lit)
        coreMat.color.copy(rec.colCur).lerp(WHITE, 0.06 * Math.min(1, sEff));
        coreMat.color.multiplyScalar(0.3 + 2.6 * sEff);
        coreMat.opacity = Math.min(0.98, Math.max(0, 0.3 + 0.66 * Math.min(1, sEff)));

        ringMat.color.copy(rec.colCur).multiplyScalar(0.55 + 1.5 * sEff);
        ringMat.opacity = Math.min(0.95, Math.max(0, 0.3 + 0.55 * Math.min(1, sEff)));

        // cool selection halo: a thin rim that separates the picked edge without bleaching its state colour
        if (rec.id === selectedId) {
          const breathe = reducedMotion ? 0 : 0.02 * Math.sin(time * 3.4 + rec.phase);
          haloMat.color.copy(HALO_COLOR);
          haloMat.opacity = 0.08 + breathe + 0.03 * Math.min(1, sEff);
          rec.haloMesh.visible = true;
        } else if (rec.id === hoverId) {
          haloMat.color.copy(HALO_COLOR);
          haloMat.opacity = 0.14;
          rec.haloMesh.visible = true;
        } else {
          haloMat.opacity = 0;
          rec.haloMesh.visible = false;
        }
      }

      // ---- real pipeline pulses only (never when paused, hidden or no in-flight data) ----
      let srcAct = 0;
      let tgtAct = 0;
      let count = 0;

      if (running && rec.built) {
        let list = null;
        if (es) {
          if (Array.isArray(es.pulses)) list = es.pulses;
          else if (Array.isArray(es.inFlight)) list = es.inFlight;
        }
        if (list && list.length) {
          for (let i = 0; i < list.length && pulseSlot < MAX_PULSES; i++) {
            const raw = list[i] && typeof list[i] === 'object' ? list[i].progress : list[i];
            const pv = toNumber(raw, NaN);
            if (!Number.isFinite(pv)) continue;
            const u = clamp01(pv);

            sampleBaked(rec, u, tmpPos, tmpTan);
            tmpQuat.setFromUnitVectors(zAxis, tmpTan);

            // hot core: white-hot centre tinted by edge state, stretched along the tangent
            const coreFlick = reducedMotion ? 1 : 1 + 0.16 * Math.sin(time * 8.5 + pulseSlot * 1.9 + rec.phase);
            dummy.position.copy(tmpPos);
            dummy.quaternion.copy(tmpQuat);
            dummy.scale.set(1.05 * coreFlick, 1.05 * coreFlick, 1.9);
            dummy.updateMatrix();
            pulseCore.setMatrixAt(pulseSlot, dummy.matrix);
            tmpColor.copy(rec.colCur).lerp(WHITE, 0.45).multiplyScalar(1.0 + 2.1 * Math.min(1, sEff));
            pulseCore.setColorAt(pulseSlot, tmpColor);

            // trailing comet glow behind the core
            const glowFlick = reducedMotion ? 1 : 1 + 0.1 * Math.sin(time * 7.3 + pulseSlot * 1.3 + rec.phase);
            dummy.position.copy(tmpPos).addScaledVector(tmpTan, -0.28);
            dummy.quaternion.copy(tmpQuat);
            dummy.scale.set(glowFlick, glowFlick, 2.4);
            dummy.updateMatrix();
            pulseGlow.setMatrixAt(pulseSlot, dummy.matrix);
            tmpColor.copy(rec.colCur).multiplyScalar(1.0 + 1.0 * Math.min(1, sEff));
            pulseGlow.setColorAt(pulseSlot, tmpColor);

            srcAct = Math.max(srcAct, 1 - smoothstep(0, 0.24, u));
            tgtAct = Math.max(tgtAct, smoothstep(0.76, 1, u));
            pulseSlot++;
            count++;
          }
        }
      }
      rec.pulseCount = count;

      // ---- port anchors: scale flares when a transfer leaves / arrives ----
      if (rec.built) {
        const selScale = rec.id === selectedId ? 0.28 : 0;
        const hovScale = rec.id === hoverId ? 0.14 : 0;
        const wobSrc = reducedMotion ? 0 : 0.035 * Math.sin(time * 4.2 + rec.phase);
        const wobTgt = reducedMotion ? 0 : 0.035 * Math.sin(time * 4.2 + rec.phase + 1.1);
        const actScale = reducedMotion ? 0.18 : 0.32;
        rec.sourceRing.scale.setScalar(1 + selScale + hovScale + actScale * srcAct + wobSrc);
        rec.targetRing.scale.setScalar(1 + selScale + hovScale + actScale * tgtAct + wobTgt);
      }
    }

    activePulses = pulseSlot;
    pulseCore.count = pulseSlot;
    pulseGlow.count = pulseSlot;
    if (pulseSlot > 0) {
      pulseCore.instanceMatrix.needsUpdate = true;
      pulseGlow.instanceMatrix.needsUpdate = true;
      if (pulseCore.instanceColor) pulseCore.instanceColor.needsUpdate = true;
      if (pulseGlow.instanceColor) pulseGlow.instanceColor.needsUpdate = true;
    }
  }

  // ---- visibility / selection / hover --------------------------------------------------------------
  function setVisible(next) {
    if (disposed) return false;
    visible = !!next;
    group.visible = visible;
    return visible;
  }

  function isVisible() {
    return visible;
  }

  function setSelectedEdge(idOrNull) {
    const next = normalizeEdgeId(idOrNull);
    if (next === selectedId) return selectedId;
    selectedId = next;
    safeCall(onSelectEdge, selectedId);
    return selectedId;
  }

  function setHoverEdge(idOrNull) {
    const next = normalizeEdgeId(idOrNull);
    if (next === hoverId) return hoverId;
    hoverId = next;
    safeCall(onHoverEdge, hoverId);
    return hoverId;
  }

  // ---- picking ------------------------------------------------------------------------------------
  function getEdgeIdForObject(obj) {
    let o = obj;
    let guard = 0;
    while (o && guard++ < 32) {
      const id = o.userData && o.userData.flowEdge;
      if (typeof id === 'string' && edgeById.has(id)) return id;
      o = o.parent;
    }
    return null;
  }

  function pick(raycaster) {
    if (disposed || !visible || hitTargets.length === 0) return null;
    if (!raycaster || !raycaster.ray) return null;
    const hits = raycaster.intersectObjects(hitTargets, false);
    for (const hit of hits) {
      const edgeId = getEdgeIdForObject(hit.object);
      if (edgeId) return { edgeId, point: hit.point.clone ? hit.point.clone() : hit.point };
    }
    return null;
  }

  // ---- reduced motion / model rebinding (optional helpers) ------------------------------------------
  function setReducedMotion(value) {
    reducedMotion = !!value;
    return reducedMotion;
  }

  function setModel(next) {
    model = next || null;
    return model;
  }

  // ---- stats ----------------------------------------------------------------------------------------
  function getStats() {
    const states = {};
    const counts = { running: 0, queued: 0, blocked: 0, idle: 0 };
    for (const rec of recs) {
      states[rec.id] = rec.state;
      counts[rec.state] = (counts[rec.state] || 0) + 1;
    }
    const shown = visible && !disposed;
    return {
      edges: recs.length,
      visible: shown,
      selected: selectedId,
      hovered: hoverId,
      pulses: shown ? activePulses : 0,
      draws: shown ? baseDraws : 0,
      triangles: shown ? Math.round(baseTriangles + perPulseTris * activePulses) : 0,
      running: lastRunning,
      reducedMotion,
      states,
      counts,
    };
  }

  // ---- dispose --------------------------------------------------------------------------------------
  function dispose() {
    if (disposed) return;
    disposed = true;
    visible = false;
    group.visible = false;
    if (group.parent) group.parent.remove(group);
    for (const g of ownedGeometries) {
      try {
        g.dispose();
      } catch (err) {
        /* ignore */
      }
    }
    for (const m of ownedMaterials) {
      try {
        m.dispose();
      } catch (err) {
        /* ignore */
      }
    }
    ownedGeometries.clear();
    ownedMaterials.clear();
    hitTargets.length = 0;
    if (typeof group.clear === 'function') group.clear();
  }

  return {
    group,
    edges,
    update,
    setVisible,
    isVisible,
    setSelectedEdge,
    setHoverEdge,
    pick,
    getEdgeIdForObject,
    dispose,
    getStats,
    setReducedMotion,
    setModel,
  };
}

export default createFlowNetwork;
