// src/skyboard.js — Foundry City Phase D · in-world sky ops board (three.js only at runtime)
//
// A floating billboard deep in the sky (behind the six-block ring, so the ring/masts always render
// IN FRONT of it) textured from a 1280x720 canvas. Two pages:
//   CITY OPS  — live summary of the deterministic city model (pipeline, 6 blocks, 6 operators,
//               alerts ticker, world clock/solar). Nothing is hard-coded: every number, mode, stage,
//               queue, heat, alert and highlight is read from model.state on each redraw.
//   REAL OPS  — read-only summary of the separate real Orbital Foundry controller (realops.js):
//               overview / guardrails / gates / tokens / schedule / evals / missions / trace tabs,
//               live/archive replay mode + replay play/pause + refresh. Never mixed with city numbers.
//
// The module is a pure VIEW + hit-region map: it draws, exposes stable region ids and hit-tests
// rays. The host app (main.js) maps region ids to real actions (handleSkyRegion). Canvas-space
// regions are reported with `rect:[x,y,w,h]` in 1280x720 canvas pixels.
//
// Public API — createSkyBoard({ THREE, scene, camera, model, realops, reducedMotion, onOpenConsole,
//   pose, getFlowVisible, flow }) ->
//   { group, mesh, canvas, texture,
//     update(dt,t), redraw(),
//     pick(raycaster), getRegions(), getRegion(id), getRegionScreenPoint(id, camera, canvasRect?),
//     setMode(mode), getMode(), setVisible(v), isVisible(), setSelection(sel), setOpsTab(tab),
//     activate(regionOrId), setModel(m), setRealOps(r), setReducedMotion(v), setPose(pose), getPose(),
//     getStats(), dispose(), pose, size }
//
// Region ids (stable):
//   tabs        'tab-city' | 'tab-real'
//   city        'block-<fab|power|core|comms|depot|gate>' · 'agent-<agentId>'
//   buttons     'btn-sky-pipeline' · 'btn-sky-flow' · 'btn-sky-console'
//   real tabs   'real-tab-<overview|guardrails|gates|tokens|schedule|evals|missions|trace>'
//   real modes  'real-mode-live' · 'real-mode-archive' · 'real-replay-toggle' · 'real-refresh'
//   consoles    'btn-open-real-console' · 'btn-open-city-console'
//
// pick(raycaster) -> { regionId, region, point, uv, mesh, canvasPoint, distance } | null.
//   * only the board mesh is ray-tested (no hidden helper plane can block scene picking);
//   * a region whose canvas CENTER is hidden behind the ring (occlusion test against the scene,
//     billboard home pose only) is reported as null so the app's normal block picking wins;
//   * transient redraws are throttled to <= 5 Hz and skipped entirely while the state signature is
//     unchanged; with reducedMotion the draw is static (ticker frozen, no pulsing) and only redraws
//     when the underlying state actually changes.
//
// Never throws when model / realops / camera / scene are missing: it draws NO DATA placeholders.

import * as THREE_NS from 'three';

export const SKYBOARD_CANVAS = Object.freeze({ width: 1280, height: 720 });
export const SKYBOARD_HOME_CAMERA = Object.freeze({ position: [7.448, 28.433, 83.056], target: [0, 6.621, -1], fov: 35 });
// Phase E-2 pose solved from the wide E-2 home camera for a 584x328.5 px on-screen rect at x[392..976] y[98..426.5]
// (1440x900): centred between the rails, clear of compact topbar/view strip, and fully ABOVE the
// lowered ring/city silhouette (top ~y432). Compact canvas type lands at ~11–19 px on-screen.
export const SKYBOARD_POSE = Object.freeze({
  position: Object.freeze([-5.447, 14.469, -30.0]),
  width: 46.495,
  height: 26.154,
  billboard: true,
});
export const CITY_BLOCK_ORDER = Object.freeze(['gate', 'depot', 'comms', 'core', 'power', 'fab']);
export const PIPELINE_CHAIN = Object.freeze(['fab', 'power', 'core', 'comms', 'depot', 'gate']);
export const REAL_OPS_TABS = Object.freeze(['overview', 'guardrails', 'gates', 'tokens', 'schedule', 'evals', 'missions', 'trace']);
export const SKYBOARD_REGION_IDS = Object.freeze([
  'tab-city', 'tab-real',
  'btn-sky-pipeline', 'btn-sky-flow', 'btn-sky-console',
  'real-tab-overview', 'real-tab-guardrails', 'real-tab-gates', 'real-tab-tokens',
  'real-tab-schedule', 'real-tab-evals', 'real-tab-missions', 'real-tab-trace',
  'real-mode-live', 'real-mode-archive', 'real-replay-toggle', 'real-refresh',
  'btn-open-real-console', 'btn-open-city-console',
]);

const CW = SKYBOARD_CANVAS.width;
const CH = SKYBOARD_CANVAS.height;
const REDRAW_INTERVAL = 0.2; // 5 Hz cap
const TICKER_PERIOD = 2.8; // seconds per alert in the city ticker
const POSE_DEFAULT = { position: SKYBOARD_POSE.position.slice(), width: SKYBOARD_POSE.width, height: SKYBOARD_POSE.height, billboard: true };

// -------------------------------------------------------------------------------------------------
// palette + fonts (matches the app: near-black, red accent, amber / teal minor)
// -------------------------------------------------------------------------------------------------
const COL = {
  red: '#ff3146', redBright: '#ff8a94', redDeep: '#c21f31',
  amber: '#ffb15c', teal: '#5fb7ae', violet: '#c07bd4', green: '#7fe3a0',
  standby: '#8b97a3',
  text: '#f1f5f9', body: '#d3dee8', dim: '#a9b7c5', faint: '#7e8c9b', task: '#b9c6d3',
  white: '#ffffff', ink: '#0a0d12',
  line: 'rgba(140, 160, 180, 0.22)', lineSoft: 'rgba(140, 160, 180, 0.14)',
  cell: 'rgba(255, 255, 255, 0.035)', cellLine: 'rgba(140, 160, 180, 0.20)',
  card: 'rgba(13, 18, 26, 0.92)', cardSel: 'rgba(58, 20, 27, 0.94)',
};
const FONT_UI = '"Bahnschrift", "Segoe UI", "Roboto Condensed", "Arial Narrow", system-ui, sans-serif';
const FONT_MONO = '"Cascadia Mono", "Consolas", "SFMono-Regular", "Menlo", monospace';

// -------------------------------------------------------------------------------------------------
// tiny format helpers (no locale dependence)
// -------------------------------------------------------------------------------------------------
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtInt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function fmtTok(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}
function fmtClock(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${pad2(d.getDate())} ${months[d.getMonth()]}`;
}
function fmtT(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(r)}` : `${pad2(m)}:${pad2(r)}`;
}
function fmtEpoch(sec) {
  if (sec == null) return '—';
  const d = new Date(Number(sec) * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function rangeLabel(s) {
  const v = Number(s) || 0;
  if (v >= 86400) return `${Math.round(v / 86400)}D`;
  if (v >= 3600) return `${Math.round(v / 3600)}H`;
  return `${Math.round(v / 60)}M`;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function hexA(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return `rgba(255,255,255,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
function hashStr(s) {
  let h = 2166136261;
  const str = String(s ?? '');
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
function round3(v) { return Math.round(v * 1000) / 1000; }

// -------------------------------------------------------------------------------------------------
// factory
// -------------------------------------------------------------------------------------------------
export function createSkyBoard({
  THREE: THREE_IN = null,
  scene = null,
  camera = null,
  model = null,
  realops = null,
  reducedMotion = false,
  onOpenConsole = null,
  pose = null,
  flow = null,
  getFlowVisible = null,
  occlusion = true,
  canvasWidth = CW,
  canvasHeight = CH,
} = {}) {
  const T = THREE_IN || THREE_NS;
  const startedAt = Date.now();

  let modelRef = model;
  let realopsRef = realops;
  let cameraRef = camera;
  let sceneRef = scene;
  let reduced = !!reducedMotion;
  let occlusionOn = occlusion !== false;

  let mode = 'city'; // 'city' | 'real'
  let visible = true;
  let disposed = false;
  let localOpsTab = 'overview';
  let selection = { blockId: null, agentId: null, edgeId: null, serviceBlockId: null };
  let tickerIdx = 0;
  let dirty = true;
  let redraws = 0;
  let lastRedrawAt = 0;
  let lastSignature = '';
  let lastT = 0;
  let accum = 0;
  let skipped = 0;

  const cfg = {
    position: (pose && Array.isArray(pose.position) ? pose.position.slice() : POSE_DEFAULT.position.slice()),
    width: Number(pose && pose.width) > 0 ? Number(pose.width) : POSE_DEFAULT.width,
    height: Number(pose && pose.height) > 0 ? Number(pose.height) : POSE_DEFAULT.height,
    billboard: pose && typeof pose.billboard === 'boolean' ? pose.billboard : POSE_DEFAULT.billboard,
  };

  // ---- canvas + texture -------------------------------------------------------------------------
  if (typeof document === 'undefined') throw new Error('[skyboard] browser canvas is required');
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[skyboard] 2D canvas context unavailable');

  const texture = new T.CanvasTexture(canvas);
  if (T.SRGBColorSpace && 'colorSpace' in texture) texture.colorSpace = T.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = T.LinearMipmapLinearFilter || T.LinearFilter;
  texture.magFilter = T.LinearFilter;
  texture.anisotropy = 8;
  // E-2: crisp small board — bypass mipmap softening at the rendered glance size.
  texture.generateMipmaps = false;
  texture.minFilter = T.LinearFilter;
  texture.magFilter = T.LinearFilter;
  texture.wrapS = T.ClampToEdgeWrapping;
  texture.wrapT = T.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  const material = new T.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: T.DoubleSide,
    fog: false,
  });

  const geometry = new T.PlaneGeometry(1, 1);
  const mesh = new T.Mesh(geometry, material);
  mesh.name = 'skyboard-mesh';
  mesh.userData.skyboard = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 0;
  mesh.scale.set(cfg.width, cfg.height, 1);

  const group = new T.Group();
  group.name = 'skyboard';
  group.userData.skyboard = true;
  group.position.set(cfg.position[0], cfg.position[1], cfg.position[2]);
  group.add(mesh);
  // static pose faces the home camera until the first update() billboards it
  try { group.lookAt(SKYBOARD_HOME_CAMERA.position[0], SKYBOARD_HOME_CAMERA.position[1], SKYBOARD_HOME_CAMERA.position[2]); } catch { /* noop */ }

  // ---- region registry --------------------------------------------------------------------------
  let regions = [];
  let regionMap = new Map();

  function addRegion(def) {
    const rect = def.rect.map((n) => Math.round(n * 100) / 100);
    const r = {
      id: def.id,
      kind: def.kind || 'button',
      action: def.action || 'none',
      label: def.label || def.id,
      rect,
      enabled: def.enabled !== false,
    };
    if (def.blockId != null) r.blockId = def.blockId;
    if (def.agentId != null) r.agentId = def.agentId;
    if (def.tab != null) r.tab = def.tab;
    if (def.mode != null) r.mode = def.mode;
    regions.push(r);
    regionMap.set(r.id, r);
    return r;
  }
  function regionAt(px, py) {
    // later regions win (buttons drawn above panels)
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i];
      const [x, y, w, h] = r.rect;
      if (px >= x && px <= x + w && py >= y && py <= y + h) return r;
    }
    return null;
  }

  // ---- data accessors ---------------------------------------------------------------------------
  function modelState() {
    const m = modelRef;
    if (!m) return null;
    return m.state || (m.blocks ? m : null);
  }
  function realState() {
    const r = realopsRef;
    return r && r.state ? r.state : (r && (r.monitor || r.rooms) ? r : null);
  }
  function realLedger() {
    try {
      const l = realopsRef && typeof realopsRef.getLedger === 'function' ? realopsRef.getLedger() : null;
      if (l && l.overview) return l;
    } catch { /* fall through */ }
    return buildLedgerFallback();
  }
  function validOpsTab(t) { return typeof t === 'string' && REAL_OPS_TABS.includes(t) ? t : null; }
  function effectiveOpsTab() {
    const rs = realState();
    return validOpsTab(rs && rs.opsTab) || localOpsTab || 'overview';
  }
  function isFlowOn() {
    try {
      if (typeof getFlowVisible === 'function') { const v = getFlowVisible(); if (typeof v === 'boolean') return v; }
      if (flow && typeof flow.isVisible === 'function') return !!flow.isVisible();
      const g = sceneRef && sceneRef.getObjectByName ? sceneRef.getObjectByName('pipeline-flow') : null;
      if (g) return g.visible !== false;
    } catch { /* noop */ }
    return true;
  }

  // Minimal ledger when the controller has no getLedger() (or a stub is passed).
  function buildLedgerFallback() {
    const rs = realState();
    if (!rs) return null;
    const rooms = Array.isArray(rs.rooms) ? rs.rooms : [];
    const order = Array.isArray(rs.roomOrder) && rs.roomOrder.length ? rs.roomOrder : rooms.map((r) => r.key);
    const mon = rs.monitor || {};
    const gates = Array.isArray(mon.gates) ? mon.gates : (Array.isArray(mon.gates && mon.gates.gates) ? mon.gates.gates : []);
    const pending = gates.filter((g) => g && g.status === 'pending');
    const approved = gates.filter((g) => g && g.status === 'approved');
    const rejected = gates.filter((g) => g && g.status === 'rejected');
    const tok = mon.tokens || {};
    const g = tok.global || tok || {};
    const totalTok = (Number(g.input_tokens) || 0) + (Number(g.output_tokens) || 0) + (Number(g.reasoning_tokens) || 0);
    let seats = 0, available = 0, working = 0, events = 0;
    for (const r of rooms) {
      seats += r.members ? r.members.length : 0;
      available += (r.members || []).filter((m) => m.available).length;
      working += (r.members || []).filter((m) => m.working).length;
      events += Number(r.events_total) || 0;
    }
    const perRoom = order.map((k) => {
      const room = rooms.find((r) => r.key === k) || { key: k, name: k, members: [], alerts: [] };
      const rst = (rs.roomStates && rs.roomStates[k]) || {};
      return {
        key: k, name: room.name || k, phase: room.phase, availability: room.availability,
        guardrails: rst.guardrails || null,
        gantt: Array.isArray(rst.gantt) ? rst.gantt : (Array.isArray(rst.tasks) ? rst.tasks : null),
        tasks: Array.isArray(rst.tasks) ? rst.tasks : [],
        alerts: Array.isArray(rst.alerts) ? rst.alerts : (room.alerts || []),
        partial: rst.partial !== false,
      };
    });
    return {
      overview: {
        rooms: rooms.map((r) => ({ key: r.key, name: r.name, phase: r.phase, availability: r.availability, members: (r.members || []).length, available: (r.members || []).filter((m) => m.available).length, working: (r.members || []).filter((m) => m.working).length, events_total: r.events_total || 0 })),
        counts: { rooms: rooms.length, seats, available, working, events, alerts: (mon.alerts || []).length, pending: pending.length, approved: approved.length, rejected: rejected.length, tokens: totalTok, certificates: (mon.certificates || []).length, missions: (mon.missions || []).length },
        health: mon.health, doctor: mon.doctor, generatedAt: rs.generatedAt, fetchedAt: rs.fetchedAt, live: rs.live, mode: rs.mode, transport: rs.transport, sse: rs.sse,
      },
      guardrails: { rooms: perRoom.map((r) => ({ key: r.key, name: r.name, phase: r.phase, guardrails: r.guardrails, partial: r.partial })), alerts: mon.alerts || [], doctor: mon.doctor, health: mon.health },
      gates: { gates, pending, approved, rejected },
      tokens: { tokens: tok, global: g, total: totalTok, budgets: tok.budgets || null, rooms: rooms.map((r) => ({ key: r.key, name: r.name, usage: (rs.roomStates && rs.roomStates[r.key] && rs.roomStates[r.key].usage) || null })) },
      schedule: { rooms: perRoom.map((r) => ({ key: r.key, name: r.name, rows: r.gantt, partial: r.partial || r.gantt == null })) },
      evals: { certificates: mon.certificates || [] },
      missions: { missions: mon.missions || [] },
      trace: mon.trace || null,
    };
  }

  // ---- canvas primitives ------------------------------------------------------------------------
  function rr(x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
  function setFont(size, weight = 600, mono = false) {
    ctx.font = `${weight} ${Math.max(8, size)}px ${mono ? FONT_MONO : FONT_UI}`;
  }
  function layout(str, maxW, size, weight, mono, minSize = 13) {
    // shrink-to-fit, then ellipsis at minSize
    setFont(size, weight, mono);
    if (!maxW || ctx.measureText(str).width <= maxW) return { s: str, size };
    let lo = minSize, hi = size;
    while (hi - lo > 0.4) {
      const mid = (lo + hi) / 2;
      setFont(mid, weight, mono);
      if (ctx.measureText(str).width <= maxW) lo = mid; else hi = mid;
    }
    setFont(lo, weight, mono);
    if (ctx.measureText(str).width <= maxW) return { s: str, size: lo };
    let t = str;
    while (t.length > 2 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
    return { s: `${t}…`, size: lo };
  }
  function text(str, x, y, { size = 24, weight = 600, color = COL.text, align = 'left', mono = false, maxW = 0, spacing = 0, baseline = 'alphabetic', minSize = 13 } = {}) {
    const raw = String(str ?? '');
    const laid = maxW > 0 ? layout(raw, maxW, size, weight, mono, minSize) : { s: raw, size };
    setFont(laid.size, weight, mono);
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    if (spacing) { try { ctx.letterSpacing = `${spacing}px`; } catch { /* optional */ } }
    ctx.fillText(laid.s, x, y);
    if (spacing) { try { ctx.letterSpacing = '0px'; } catch { /* optional */ } }
    return laid.s;
  }
  function measure(str, size = 24, weight = 600, mono = false, spacing = 0) {
    setFont(size, weight, mono);
    return ctx.measureText(String(str ?? '')).width + spacing * String(str ?? '').length;
  }
  function drawBar(x, y, w, h, frac, color, bg = 'rgba(255,255,255,0.08)') {
    rr(x, y, w, h, h / 2); ctx.fillStyle = bg; ctx.fill();
    const f = clamp(Number(frac) || 0, 0, 1);
    if (f > 0) { rr(x, y, Math.max(h, w * f), h, h / 2); ctx.fillStyle = color; ctx.fill(); }
  }
  function drawChip(str, x, cy, { align = 'left', size = 19, h = 28, padX = 11, fg = COL.body, bg = COL.cell, border = null, weight = 700, mono = false, spacing = 0 } = {}) {
    const s = String(str ?? '');
    setFont(size, weight, mono);
    let tw = ctx.measureText(s).width;
    if (spacing) { try { ctx.letterSpacing = `${spacing}px`; } catch { /* optional */ } tw = ctx.measureText(s).width; try { ctx.letterSpacing = '0px'; } catch { /* optional */ } }
    const w = tw + padX * 2;
    const x0 = align === 'right' ? x - w : x;
    const y0 = cy - h / 2;
    rr(x0, y0, w, h, Math.min(9, h * 0.34));
    ctx.fillStyle = bg; ctx.fill();
    if (border) { ctx.lineWidth = 1.5; ctx.strokeStyle = border; ctx.stroke(); }
    text(s, x0 + padX, cy + size * 0.36, { size, weight, color: fg, mono, spacing });
    return w;
  }
  function drawButton(rect, label, { active = false, accent = COL.red, disabled = false, size = 21 } = {}) {
    const [x, y, w, h] = rect;
    rr(x, y, w, h, 9);
    if (disabled) {
      ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(140,160,180,0.22)'; ctx.stroke();
    } else if (active) {
      ctx.fillStyle = accent; ctx.fill();
    } else {
      ctx.fillStyle = hexA(accent, 0.12); ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = hexA(accent, 0.66); ctx.stroke();
    }
    text(label, x + w / 2, y + h / 2 + size * 0.35, {
      size, weight: 700, align: 'center', spacing: 1, maxW: w - 14, minSize: 14,
      color: disabled ? COL.faint : active ? COL.ink : COL.text,
    });
  }
  function drawTabButton(rect, label, active, size = 24) {
    const [x, y, w, h] = rect;
    rr(x, y, w, h, 10);
    if (active) {
      ctx.fillStyle = COL.red; ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.045)'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(140,160,180,0.42)'; ctx.stroke();
    }
    text(label, x + w / 2, y + h / 2 + size * 0.35, {
      size, weight: 700, align: 'center', spacing: 1, maxW: w - 14, minSize: 14,
      color: active ? COL.ink : COL.body,
    });
  }
  function panelBox(x, y, w, h, { fill = COL.card, stroke = COL.line, lw = 1.5, r = 12 } = {}) {
    rr(x, y, w, h, r); ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.stroke();
  }
  function hline(x, y, w, color = COL.line, lw = 1.5) {
    ctx.beginPath(); ctx.moveTo(x, y + 0.5); ctx.lineTo(x + w, y + 0.5); ctx.lineWidth = lw; ctx.strokeStyle = color; ctx.stroke();
  }

  // -------------------------------------------------------------------------------------------------
  // BACKDROP + FRAME
  // -------------------------------------------------------------------------------------------------
  function drawBackdrop() {
    ctx.clearRect(0, 0, CW, CH);
    const g = ctx.createLinearGradient(0, 0, 0, CH);
    g.addColorStop(0, 'rgba(10, 14, 21, 0.95)');
    g.addColorStop(0.5, 'rgba(6, 9, 14, 0.945)');
    g.addColorStop(1, 'rgba(4, 7, 11, 0.955)');
    rr(2, 2, CW - 4, CH - 4, 30); ctx.fillStyle = g; ctx.fill();

    // red glow, top-left
    const rg = ctx.createRadialGradient(110, 30, 10, 110, 30, 620);
    rg.addColorStop(0, 'rgba(255, 49, 70, 0.17)');
    rg.addColorStop(0.45, 'rgba(255, 49, 70, 0.045)');
    rg.addColorStop(1, 'rgba(255, 49, 70, 0)');
    rr(2, 2, CW - 4, CH - 4, 30); ctx.fillStyle = rg; ctx.fill();

    // faint engineering grid
    ctx.save();
    rr(2, 2, CW - 4, CH - 4, 30); ctx.clip();
    ctx.strokeStyle = 'rgba(120, 145, 170, 0.055)'; ctx.lineWidth = 1;
    for (let x = 64; x < CW; x += 64) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, CH); ctx.stroke(); }
    for (let y = 64; y < CH; y += 64) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(CW, y + 0.5); ctx.stroke(); }
    ctx.restore();

    // borders
    rr(2.5, 2.5, CW - 5, CH - 5, 30); ctx.lineWidth = 4; ctx.strokeStyle = '#3f4b58'; ctx.stroke();
    rr(9, 9, CW - 18, CH - 18, 24); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(150, 170, 190, 0.15)'; ctx.stroke();

    // corner brackets (hug the outer border so content never collides with them)
    ctx.strokeStyle = COL.red; ctx.lineWidth = 6; ctx.lineCap = 'square';
    const arm = 28, a = 10;
    ctx.beginPath();
    ctx.moveTo(a, a + arm); ctx.lineTo(a, a); ctx.lineTo(a + arm, a);
    ctx.moveTo(CW - a - arm, a); ctx.lineTo(CW - a, a); ctx.lineTo(CW - a, a + arm);
    ctx.moveTo(a, CH - a - arm); ctx.lineTo(a, CH - a); ctx.lineTo(a + arm, CH - a);
    ctx.moveTo(CW - a - arm, CH - a); ctx.lineTo(CW - a, CH - a); ctx.lineTo(CW - a, CH - a - arm);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  // -------------------------------------------------------------------------------------------------
  // HEADER (shared by both pages)
  // -------------------------------------------------------------------------------------------------
  function drawHeader(page) {
    const isReal = page === 'real';
    const rs = realState();
    const ms = modelState();

    ctx.fillStyle = COL.red; ctx.fillRect(30, 24, 8, 64);
    text('HERMES // FOUNDRY CITY', 54, 46, { size: 20, weight: 700, color: COL.dim, spacing: 2 });
    text(isReal ? 'REAL OPS' : 'CITY OPS', 52, 92, { size: 46, weight: 700, color: COL.text, spacing: 1 });

    // tabs
    const tabDefs = [
      { id: 'tab-city', label: 'CITY OPS', mode: 'city', active: !isReal },
      { id: 'tab-real', label: 'REAL OPS', mode: 'real', active: isReal },
    ];
    let tx = 392;
    for (const t of tabDefs) {
      const r = [tx, 34, 168, 50];
      drawTabButton(r, t.label, t.active, 24);
      addRegion({ id: t.id, kind: 'tab', action: 'set-mode', mode: t.mode, label: `Show ${t.label}`, rect: r, enabled: true });
      tx += 168 + 12;
    }

    // status chip (right, top row)
    let chipStr = '', chipFg = COL.dim, chipBg = 'rgba(255,255,255,0.05)', chipBorder = 'rgba(140,160,180,0.30)';
    if (!isReal) {
      const running = ms ? (ms.pipeline ? ms.pipeline.running !== false : false) : false;
      if (ms) {
        chipStr = running ? '● CITY SIM · LIVE' : '● CITY SIM · PAUSED';
        chipFg = running ? COL.teal : COL.amber;
        chipBg = hexA(running ? COL.teal : COL.amber, 0.12);
        chipBorder = hexA(running ? COL.teal : COL.amber, 0.5);
      } else {
        chipStr = '● CITY SIM · NO MODEL';
        chipFg = COL.faint;
      }
    } else if (!rs) {
      chipStr = '● REAL OPS · NO DATA'; chipFg = COL.faint;
    } else if (rs.mode === 'live') {
      const sse = rs.sse === 'live' ? 'SSE LIVE' : rs.sse === 'polling' ? 'POLLING' : rs.sse === 'connecting' ? 'CONNECTING' : 'API LIVE';
      chipStr = `● LIVE API · ${sse}`;
      chipFg = COL.green; chipBg = hexA(COL.green, 0.12); chipBorder = hexA(COL.green, 0.45);
    } else if (rs.mode === 'snapshot') {
      chipStr = '● SNAPSHOT · READ-ONLY';
      chipFg = COL.amber; chipBg = hexA(COL.amber, 0.12); chipBorder = hexA(COL.amber, 0.45);
    } else {
      chipStr = '● REAL OPS · BOOTING';
      chipFg = COL.amber; chipBg = hexA(COL.amber, 0.10); chipBorder = hexA(COL.amber, 0.4);
    }
    drawChip(chipStr, 1250, 32, { align: 'right', size: 19, h: 30, padX: 12, fg: chipFg, bg: chipBg, border: chipBorder, spacing: 0.5 });

    // action buttons (right, bottom row)
    const by = 56, bh = 40, bw = 118, gap = 8;
    const bx = 1250 - (bw * 3 + gap * 2);
    if (!isReal) {
      const running = ms ? (ms.pipeline ? ms.pipeline.running !== false : false) : true;
      // pipeline run/pause
      drawButton([bx, by, bw, bh], running ? 'PAUSE' : 'RUN', { accent: running ? COL.amber : COL.teal, size: 21 });
      addRegion({ id: 'btn-sky-pipeline', kind: 'button', action: 'toggle-pipeline', label: running ? 'Pause pipeline' : 'Run pipeline', rect: [bx, by, bw, bh], enabled: true });
      // flow toggle
      const flowOn = isFlowOn();
      drawButton([bx + bw + gap, by, bw, bh], flowOn ? 'FLOW ON' : 'FLOW OFF', { accent: flowOn ? COL.teal : COL.standby, size: 21 });
      addRegion({ id: 'btn-sky-flow', kind: 'button', action: 'toggle-flow', label: flowOn ? 'Hide flow lasers' : 'Show flow lasers', rect: [bx + bw + gap, by, bw, bh], enabled: true });
      // console
      drawButton([bx + (bw + gap) * 2, by, bw, bh], 'CONSOLE', { accent: COL.red, size: 21 });
      addRegion({ id: 'btn-sky-console', kind: 'button', action: 'open-console', tab: 'city', label: 'Open city ops console', rect: [bx + (bw + gap) * 2, by, bw, bh], enabled: true });
    } else {
      const refreshing = !!(rs && rs.refreshing);
      drawButton([bx, by, bw, bh], refreshing ? 'SYNC…' : 'REFRESH', { accent: COL.teal, disabled: refreshing, size: 21 });
      addRegion({ id: 'real-refresh', kind: 'button', action: 'refresh-real', label: 'Refresh real ops data', rect: [bx, by, bw, bh], enabled: true });
      drawButton([bx + bw + gap, by, bw, bh], 'CONSOLE', { accent: COL.red, size: 21 });
      addRegion({ id: 'btn-open-real-console', kind: 'button', action: 'open-console', tab: 'real', label: 'Open real ops console', rect: [bx + bw + gap, by, bw, bh], enabled: true });
      drawButton([bx + (bw + gap) * 2, by, bw, bh], 'CITY SIM', { accent: COL.teal, size: 21 });
      addRegion({ id: 'btn-open-city-console', kind: 'button', action: 'open-console', tab: 'city', label: 'Open city ops console', rect: [bx + (bw + gap) * 2, by, bw, bh], enabled: true });
    }

    hline(30, 104, 1220, 'rgba(140, 160, 180, 0.26)', 2);
    ctx.beginPath(); ctx.moveTo(52, 104); ctx.lineTo(342, 104); ctx.lineWidth = 4; ctx.strokeStyle = COL.red; ctx.stroke();
  }

  // -------------------------------------------------------------------------------------------------
  // CITY OPS PAGE
  // -------------------------------------------------------------------------------------------------
  function cityTicker(ms) {
    const alerts = Array.isArray(ms && ms.alerts) ? ms.alerts : [];
    if (alerts.length) {
      const a = alerts[tickerIdx % alerts.length] || {};
      const msg = a.message || `${a.block ? `${String(a.block).toUpperCase()}: ` : ''}${a.code || 'ALERT'}`;
      return { text: msg, color: a.severity === 'crit' ? '#ff8a94' : a.severity === 'warn' ? COL.amber : COL.body };
    }
    const ev = ms && Array.isArray(ms.events) ? ms.events[0] : null;
    return { text: ev ? `NO ACTIVE ALERTS · LAST: ${ev.text}` : 'NO ACTIVE ALERTS · ALL BLOCKS NOMINAL', color: COL.teal };
  }
  function tickerCount() {
    if (mode !== 'city') return 1;
    const ms = modelState();
    return Math.max(1, ms && Array.isArray(ms.alerts) ? ms.alerts.length : 0);
  }

  function drawCityPage() {
    const ms = modelState();
    const pipeline = (ms && ms.pipeline) || null;
    const running = pipeline ? pipeline.running !== false : true;
    const blocks = (ms && ms.blocks) || {};
    const agents = (ms && ms.agents) || {};
    const alerts = Array.isArray(ms && ms.alerts) ? ms.alerts : [];

    // ---- alert ticker strip ------------------------------------------------------------------
    {
      const x = 30, y = 104, w = 1220, h = 44;
      const has = alerts.length > 0;
      rr(x, y, w, h, 10);
      ctx.fillStyle = has ? 'rgba(255, 49, 70, 0.11)' : 'rgba(255, 255, 255, 0.032)'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = has ? 'rgba(255, 49, 70, 0.55)' : 'rgba(140, 160, 180, 0.20)'; ctx.stroke();
      const chipW = drawChip(`ALERTS ${alerts.length}`, x + 14, y + h / 2, {
        size: 19, h: 28, padX: 12, spacing: 1, weight: 700,
        fg: has ? '#ffe1e5' : COL.dim,
        bg: has ? 'rgba(255, 49, 70, 0.88)' : 'rgba(255, 255, 255, 0.06)',
      });
      const tk = ms ? cityTicker(ms) : { text: 'NO CITY MODEL CONNECTED', color: COL.faint };
      text(tk.text, x + 14 + chipW + 16, y + 30, { size: 23, weight: 600, color: tk.color, maxW: w - (chipW + 30 + 24), minSize: 16 });
    }

    // ---- KPI strip -------------------------------------------------------------------------
    {
      const ky = 156, kh = 62, gap = 8;
      const cellW = (1220 - gap * 5) / 6;
      const solar = ms ? Number(ms.world && ms.world.solarFactor) || 0 : 0;
      const cycle = ms ? Number(ms.world && ms.world.dayPhase) || 0 : 0;
      const cells = ms ? [
        { label: 'PIPELINE', value: running ? 'RUN' : 'PAUSED', color: running ? COL.teal : COL.amber },
        { label: 'IN SYSTEM', value: String(pipeline && pipeline.inSystem != null ? pipeline.inSystem : 0), color: COL.text },
        { label: 'SHIPPED', value: String(pipeline && pipeline.shipped != null ? pipeline.shipped : 0), color: COL.text },
        { label: 'ALERTS', value: String(alerts.length), color: alerts.length ? COL.red : COL.teal },
        { label: 'CYCLE', value: `${Math.round(cycle * 100)}%`, color: COL.teal },
        { label: 'SOLAR', value: `${Math.round(solar * 100)}%`, color: solar < 0.3 ? COL.amber : COL.text },
      ] : [
        { label: 'PIPELINE', value: '—', color: COL.faint },
        { label: 'IN SYSTEM', value: '—', color: COL.faint },
        { label: 'SHIPPED', value: '—', color: COL.faint },
        { label: 'ALERTS', value: '—', color: COL.faint },
        { label: 'CYCLE', value: '—', color: COL.faint },
        { label: 'SOLAR', value: '—', color: COL.faint },
      ];
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const x = 30 + i * (cellW + gap);
        panelBox(x, ky, cellW, kh, { fill: COL.cell, stroke: COL.cellLine, r: 10 });
        text(c.label, x + 14, ky + 22, { size: 17, weight: 700, color: COL.dim, spacing: 1.5 });
        text(c.value, x + 14, ky + 51, { size: 28, weight: 700, color: c.color, mono: true, maxW: cellW - 24 });
      }
    }

    // ---- pipeline chain strip (sits above the ring skyline, fully visible) -----------------------
    drawChainStrip(ms, 30, 226, 816, 78);

    // ---- block tiles ---------------------------------------------------------------------------
    {
      const areaX = 30, areaY = 312, areaW = 816;
      const cols = 3, gapX = 10, gapY = 8;
      const tw = (areaW - gapX * (cols - 1)) / cols;
      const th = 124;
      for (let i = 0; i < CITY_BLOCK_ORDER.length; i++) {
        const id = CITY_BLOCK_ORDER[i];
        const col = i % cols, row = Math.floor(i / cols);
        const x = areaX + col * (tw + gapX), y = areaY + row * (th + gapY);
        drawBlockTile(id, x, y, tw, th, blocks[id]);
      }
    }

    // ---- operators column ----------------------------------------------------------------------
    {
      const x = 866, w = 384;
      text('SIM CREW', x + 4, 259, { size: 19, weight: 700, color: COL.dim, spacing: 1.5 });
      const list = Object.values(agents);
      text(String(list.length), x + w - 4, 259, { size: 19, weight: 700, color: COL.dim, align: 'right', mono: true });
      const rowH = 60, gap = 6;
      for (let i = 0; i < list.length && i < 6; i++) {
        drawAgentRow(list[i], x, 268 + i * (rowH + gap), w, rowH);
      }
      if (!list.length) {
        panelBox(x, 268, w, 100, { fill: COL.cell, stroke: COL.cellLine, r: 10 });
        text('NO SIM CREW', x + 20, 322, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
      }
    }
  }

  function drawBlockTile(id, x, y, w, h, b) {
    const sel = selection.blockId === id;
    const svc = !!(b && b.service && b.service.active);
    const mode = (b && b.mode) || 'auto';
    const modeColor = svc || mode === 'service' ? COL.red : mode === 'boost' ? COL.amber : mode === 'standby' ? COL.standby : COL.teal;
    const bAlerts = Array.isArray(b && b.alerts) ? b.alerts : [];

    rr(x, y, w, h, 12);
    ctx.fillStyle = sel ? COL.cardSel : COL.card; ctx.fill();
    ctx.save(); rr(x, y, w, h, 12); ctx.clip();
    ctx.fillStyle = modeColor; ctx.fillRect(x, y, 7, h);
    if (sel) { ctx.fillStyle = hexA(COL.red, 0.08); ctx.fillRect(x, y, w, h); }
    ctx.restore();
    ctx.lineWidth = sel ? 3.5 : 1.6;
    ctx.strokeStyle = sel ? COL.red : svc ? 'rgba(255, 49, 70, 0.66)' : bAlerts.length ? 'rgba(255, 177, 92, 0.62)' : 'rgba(140, 160, 180, 0.22)';
    rr(x + 0.8, y + 0.8, w - 1.6, h - 1.6, 12); ctx.stroke();

    const name = String(id).toUpperCase();
    text(name, x + 22, y + 36, { size: 28, weight: 700, color: COL.text, maxW: w - 44 - 108 });
    let chip = mode === 'boost' ? 'BOOST' : mode === 'standby' ? 'STANDBY' : mode === 'auto' ? 'AUTO' : 'SERVICE';
    if (svc) chip = `SVC ${Number(b.service.stage) || 0}/${Number(b.service.maxStage) || 2}`;
    drawChip(chip, x + w - 16, y + 26, { align: 'right', size: 18, h: 28, padX: 10, fg: modeColor, bg: hexA(modeColor, 0.16), border: hexA(modeColor, 0.52), spacing: 0.5 });

    if (!b) {
      text('NO DATA', x + 22, y + 76, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
      addRegion({ id: `block-${id}`, kind: 'block', action: 'select-block', blockId: id, label: `Select ${name}`, rect: [x, y, w, h], enabled: true });
      return;
    }
    const heat = Math.round((Number(b.heat) || 0) * 100);
    const queue = Math.max(0, Number(b.queue) || 0);
    const cap = Math.max(1, Number(b.queueCapacity) || 8);
    const rate = Number(b.throughput) || 0;

    text(`Q ${queue}/${cap}`, x + 22, y + 70, { size: 23, weight: 600, color: queue >= Math.ceil(cap / 2) ? COL.amber : COL.body, mono: true });
    text(`HEAT ${heat}%`, x + 120, y + 70, { size: 23, weight: 600, color: heat >= 82 ? COL.redBright : heat >= 66 ? COL.amber : COL.body, mono: true });

    // queue pips (left) + heat bar (right)
    const pips = Math.min(cap, 8);
    for (let i = 0; i < pips; i++) {
      const px = x + 22 + i * 11;
      rr(px, y + 80, 8, 10, 2);
      ctx.fillStyle = i < queue ? (queue >= Math.ceil(cap / 2) ? COL.amber : COL.teal) : 'rgba(255,255,255,0.11)';
      ctx.fill();
    }
    drawBar(x + 120, y + 81, w - 120 - 16, 8, Math.min(1, heat / 100), heat >= 82 ? COL.red : heat >= 66 ? COL.amber : COL.teal);

    // bottom line: service stage segments + parts, or alert code + throughput
    if (svc) {
      const maxS = Number(b.service.maxStage) || 2;
      const st = Number(b.service.stage) || 0;
      let sx = x + 22; const sw = 32;
      for (let s = 0; s <= maxS && s < 4; s++) {
        rr(sx, y + 99, sw, 11, 3);
        ctx.fillStyle = s <= st ? COL.red : 'rgba(255,255,255,0.11)'; ctx.fill();
        sx += sw + 5;
      }
      text(`PARTS ${Number(b.service.openedParts) || 0}/${Number(b.service.partTotal) || 0}`, x + w - 16, y + 110, { size: 19, weight: 700, color: '#ffd2d7', mono: true, align: 'right' });
    } else {
      if (bAlerts.length) {
        const code = `${bAlerts[0]}${bAlerts.length > 1 ? ` +${bAlerts.length - 1}` : ''}`;
        text(code, x + 22, y + 110, { size: 20, weight: 700, color: bAlerts.includes('THERMAL') ? COL.redBright : COL.amber, maxW: w - 44 - 96, spacing: 0.5, minSize: 15 });
      } else {
        text('NOMINAL', x + 22, y + 109, { size: 19, weight: 600, color: COL.dim, spacing: 1.5 });
      }
      text(`${rate.toFixed(2)}/s`, x + w - 16, y + 109, { size: 21, weight: 700, color: rate > 0 ? '#78d8cd' : COL.faint, mono: true, align: 'right' });
    }

    addRegion({ id: `block-${id}`, kind: 'block', action: 'select-block', blockId: id, label: `Select ${b.label || name}`, rect: [x, y, w, h], enabled: true });
  }

  function drawAgentRow(a, x, y, w, h) {
    if (!a) return;
    const sel = selection.agentId === a.id;
    const st = String(a.status || 'idle');
    const stColor = st === 'working' ? COL.teal : st === 'held' ? COL.amber : st === 'dispatching' ? COL.violet : st === 'service' ? COL.red : COL.standby;
    rr(x, y, w, h, 10);
    ctx.fillStyle = sel ? COL.cardSel : COL.card; ctx.fill();
    ctx.lineWidth = sel ? 3.5 : 1.6;
    ctx.strokeStyle = sel ? COL.red : 'rgba(140, 160, 180, 0.22)';
    rr(x + 0.8, y + 0.8, w - 1.6, h - 1.6, 10); ctx.stroke();

    ctx.beginPath(); ctx.arc(x + 24, y + 24, 7, 0, Math.PI * 2); ctx.fillStyle = stColor; ctx.fill();
    text(a.name || a.id, x + 40, y + 29, { size: 25, weight: 700, color: COL.text, maxW: w - 40 - (st === 'working' ? 20 : 118) });
    if (st !== 'working') {
      text(st === 'dispatching' ? 'DISPATCH' : st.toUpperCase(), x + w - 16, y + 28, { size: 18, weight: 700, color: stColor, align: 'right', spacing: 1 });
    }
    const task = String(a.task || '—');
    text(task, x + 40, y + 50, { size: 22, weight: 500, color: COL.task, maxW: w - 56, minSize: 15 });
    if (st === 'working' || st === 'dispatching') {
      drawBar(x + 40, y + 54, w - 56, 4, clamp(Number(a.progress) || 0, 0, 1), stColor, 'rgba(255,255,255,0.07)');
    }
    addRegion({ id: `agent-${a.id}`, kind: 'agent', action: 'select-agent', agentId: a.id, label: `Select operator ${a.name || a.id}`, rect: [x, y, w, h], enabled: true });
  }

  function drawChainStrip(ms, x, y, w, h) {
    panelBox(x, y, w, h, { fill: 'rgba(255,255,255,0.028)', stroke: COL.cellLine, r: 10 });
    const pipeline = (ms && ms.pipeline) || null;
    const running = pipeline ? pipeline.running !== false : false;
    text('PIPELINE CHAIN', x + 18, y + 21, { size: 18, weight: 700, color: COL.dim, spacing: 1.5 });
    text(ms ? (running ? 'RUN' : 'PAUSED') : '—', x + 196, y + 21, { size: 18, weight: 700, color: running ? COL.teal : COL.amber, spacing: 1 });

    const order = PIPELINE_CHAIN;
    const nodeW = 108, nodeH = 40, gap = 20;
    const totalW = order.length * nodeW + (order.length - 1) * gap;
    let nx = x + (w - totalW) / 2;
    const ny = y + 29;
    for (let i = 0; i < order.length; i++) {
      const id = order[i];
      const b = ms && ms.blocks ? ms.blocks[id] : null;
      const q = Math.max(0, Number(b && b.queue) || 0);
      rr(nx, ny, nodeW, nodeH, 8);
      ctx.fillStyle = 'rgba(8, 12, 18, 0.92)'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = q >= 4 ? hexA(COL.amber, 0.7) : 'rgba(150, 170, 190, 0.36)'; ctx.stroke();
      text(id.toUpperCase(), nx + 10, ny + 26, { size: 19, weight: 700, color: COL.text, maxW: nodeW - 42, minSize: 15 });
      text(String(q), nx + nodeW - 10, ny + 26, { size: 19, weight: 700, color: q >= 4 ? COL.amber : COL.body, mono: true, align: 'right' });

      if (i < order.length - 1) {
        const nextId = order[i + 1];
        const edge = pipeline && pipeline.edges ? pipeline.edges[`${id}_${nextId}`] : null;
        const pulses = edge && Array.isArray(edge.pulses) ? edge.pulses.length : 0;
        const eCol = edge && edge.blocked ? COL.red : edge && (edge.queue > 0 || pulses > 0) ? COL.amber : edge && edge.transferred > 0 ? COL.teal : COL.dim;
        const ax = nx + nodeW, ay = ny + nodeH / 2;
        ctx.beginPath(); ctx.moveTo(ax + 3, ay); ctx.lineTo(ax + gap - 8, ay); ctx.lineWidth = 3; ctx.strokeStyle = hexA(eCol, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ax + gap - 3, ay); ctx.lineTo(ax + gap - 11, ay - 6); ctx.lineTo(ax + gap - 11, ay + 6); ctx.closePath(); ctx.fillStyle = eCol; ctx.fill();
      }
      nx += nodeW + gap;
    }
  }

  // -------------------------------------------------------------------------------------------------
  // REAL OPS PAGE
  // -------------------------------------------------------------------------------------------------
  function drawRealPage() {
    const rs = realState();
    const ledger = realLedger();
    drawReplayStrip(rs);

    // real ledger tabs
    const tabs = REAL_OPS_TABS;
    const gap = 6;
    const tw = (1220 - gap * (tabs.length - 1)) / tabs.length;
    const activeTab = effectiveOpsTab();
    for (let i = 0; i < tabs.length; i++) {
      const t = tabs[i];
      const x = 30 + i * (tw + gap);
      const r = [x, 164, tw, 46];
      drawTabButton(r, t.toUpperCase(), t === activeTab, 21);
      addRegion({ id: `real-tab-${t}`, kind: 'tab', action: 'set-ops-tab', tab: t, label: `Show ${t} ledger in real console`, rect: r, enabled: true });
    }

    drawRealMain(activeTab, ledger, rs);
    drawRealSide(ledger, rs);
  }

  function drawReplayStrip(rs) {
    const x = 30, y = 106, w = 1220, h = 50;
    panelBox(x, y, w, h, { fill: 'rgba(255,255,255,0.032)', stroke: COL.cellLine, r: 10 });
    const replayMode = rs && rs.replayMode === 'archive' ? 'archive' : 'live';
    const rp = (rs && rs.replay) || {};
    let bx = x + 12;

    // LIVE
    let r = [bx, y + 8, 104, 34];
    drawButton(r, 'LIVE', { active: replayMode === 'live', accent: COL.teal, size: 19 });
    addRegion({ id: 'real-mode-live', kind: 'button', action: 'set-replay-mode', mode: 'live', label: 'Real ops: live mode', rect: r, enabled: true });
    bx += 104 + 8;

    // ARCHIVE
    r = [bx, y + 8, 112, 34];
    drawButton(r, 'ARCHIVE', { active: replayMode === 'archive', accent: COL.red, size: 19 });
    addRegion({ id: 'real-mode-archive', kind: 'button', action: 'set-replay-mode', mode: 'archive', label: 'Real ops: archive replay mode', rect: r, enabled: true });
    bx += 112 + 8;

    // play / pause
    const canPlay = replayMode === 'archive';
    r = [bx, y + 8, 108, 34];
    drawButton(r, rp.playing ? 'PAUSE' : 'PLAY', { active: !!rp.playing && canPlay, accent: COL.red, disabled: !canPlay, size: 19 });
    addRegion({ id: 'real-replay-toggle', kind: 'button', action: 'toggle-replay', label: rp.playing ? 'Pause replay' : 'Play replay', rect: r, enabled: canPlay });
    bx += 108 + 16;

    // status line
    let line = '', lineColor = COL.body;
    let frac = null;
    if (!rs) {
      line = 'NO REAL OPS CONTROLLER'; lineColor = COL.faint;
    } else if (replayMode === 'live') {
      if (rs.mode === 'live') {
        const sse = rs.sse === 'live' ? 'SSE STREAM' : rs.sse === 'polling' ? 'POLLING' : rs.sse === 'connecting' ? 'CONNECTING' : 'API';
        line = `LIVE · ${sse} · ${rangeLabel(rp.range)} WINDOW READY FOR ARCHIVE`;
        lineColor = COL.text;
      } else {
        line = `SNAPSHOT FALLBACK · ${rs.lastError ? 'LIVE API UNAVAILABLE' : 'LIVE API NOT CONNECTED'}`;
        lineColor = COL.amber;
      }
    } else if (rp.loading) {
      line = `LOADING ARCHIVE REPLAY · ${rangeLabel(rp.range)}…`;
      lineColor = COL.amber;
    } else if (rp.error) {
      line = `REPLAY ERROR · ${String(rp.error).slice(0, 48)}`;
      lineColor = COL.redBright;
    } else {
      const total = rp.to != null && rp.from != null ? Number(rp.to) - Number(rp.from) : 0;
      frac = total > 0 && rp.playhead != null ? clamp((Number(rp.playhead) - Number(rp.from)) / total, 0, 1) : 0;
      line = `ARCHIVE ${rangeLabel(rp.range)} · ${rp.events ? rp.events.length : 0} EVENTS · ${rp.tasks ? rp.tasks.length : 0} TASKS · ${rp.playing ? 'PLAYING' : 'PAUSED'} ${Number(rp.speed) || 60}× · ${Math.round(frac * 100)}%`;
      lineColor = COL.text;
    }
    text(line, bx, y + 31, { size: 21, weight: 700, color: lineColor, maxW: (x + w - 178) - bx, minSize: 15 });

    // replay timeline (archive only)
    if (replayMode === 'archive' && frac != null) {
      const tx0 = x + w - 164, tw = 146;
      drawBar(tx0, y + 19, tw, 6, frac, COL.red, 'rgba(255,255,255,0.10)');
      const px = tx0 + Math.max(4, tw * frac);
      ctx.beginPath(); ctx.arc(Math.min(px, tx0 + tw), y + 22, 6, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = COL.red; ctx.stroke();
      text(`${Math.round(frac * 100)}%`, tx0 + tw, y + 44, { size: 15, weight: 600, color: COL.dim, mono: true, align: 'right' });
    }
  }

  function drawRealMain(tab, ledger, rs) {
    const x = 30, y = 222, w = 816, h = 398;
    panelBox(x, y, w, h, { fill: 'rgba(11, 16, 23, 0.90)', stroke: COL.line, r: 12 });
    const titles = {
      overview: 'FACILITY OVERVIEW', guardrails: 'ALERTS & GUARDRAILS', gates: 'OWNER GATE LEDGER', tokens: 'TOKEN LEDGER',
      schedule: 'TASK SCHEDULE', evals: 'EVALUATION CERTIFICATES', missions: 'MISSION PACKS', trace: 'TRACE VAULT',
    };
    text(titles[tab] || 'OPERATIONS LEDGER', x + 20, y + 37, { size: 26, weight: 700, color: COL.text, spacing: 1, maxW: w - 220 });
    drawChip('READ-ONLY', x + w - 18, y + 27, { align: 'right', size: 17, h: 28, padX: 11, fg: COL.amber, bg: hexA(COL.amber, 0.12), border: hexA(COL.amber, 0.45), spacing: 1 });
    hline(x + 20, y + 54, w - 40, 'rgba(140, 160, 180, 0.18)', 1.5);
    const cx = x + 20, cy = y + 66, cw = w - 40, ch = h - 80;
    if (!rs || !ledger) {
      text('REAL OPS DATA UNAVAILABLE', cx + 4, cy + 44, { size: 24, weight: 600, color: COL.faint, spacing: 1 });
      text('NO SNAPSHOT OR API RESPONSE YET', cx + 4, cy + 78, { size: 19, weight: 500, color: COL.faint, spacing: 1 });
      return;
    }
    switch (tab) {
      case 'guardrails': realGuardrails(ledger, cx, cy, cw, ch); break;
      case 'gates': realGates(ledger, cx, cy, cw, ch); break;
      case 'tokens': realTokens(ledger, cx, cy, cw, ch); break;
      case 'schedule': realSchedule(ledger, cx, cy, cw, ch); break;
      case 'evals': realEvals(ledger, cx, cy, cw, ch); break;
      case 'missions': realMissions(ledger, cx, cy, cw, ch); break;
      case 'trace': realTrace(ledger, cx, cy, cw, ch); break;
      case 'overview':
      default: realOverview(ledger, rs, cx, cy, cw, ch); break;
    }
  }

  function statCell(x, y, w, h, label, value, sub, color = COL.text) {
    panelBox(x, y, w, h, { fill: COL.cell, stroke: COL.cellLine, r: 9 });
    text(label, x + 12, y + 24, { size: 17, weight: 700, color: COL.dim, spacing: 1.2, maxW: w - 24, minSize: 13 });
    text(value, x + 12, y + (sub ? h - 30 : h - 16), { size: 30, weight: 700, color, mono: true, maxW: w - 24, minSize: 18 });
    if (sub) text(sub, x + 12, y + h - 11, { size: 16, weight: 500, color: COL.dim, maxW: w - 24, minSize: 12 });
  }

  function realOverview(ledger, rs, cx, cy, cw, ch) {
    const c = (ledger.overview && ledger.overview.counts) || {};
    const doctor = ledger.overview && ledger.overview.doctor;
    const health = ledger.overview && ledger.overview.health;
    const gap = 10, cols = 4;
    const cellW = (cw - gap * (cols - 1)) / cols, cellH = 88;
    const cells = [
      { l: 'SEATS', v: `${c.available ?? 0}/${c.seats ?? 0}`, s: `${c.working ?? 0} working · ${c.rooms ?? 0} rooms`, col: COL.text },
      { l: 'RECORDED EVENTS', v: fmtInt(c.events ?? 0), s: 'sum of room sequences', col: COL.text },
      { l: 'ALERTS', v: String(c.alerts ?? 0), s: 'guardrails + budgets', col: (c.alerts || 0) > 0 ? COL.amber : COL.teal },
      { l: 'OWNER GATES', v: `${c.pending ?? 0} PEND`, s: `${c.approved ?? 0} approved · ${c.rejected ?? 0} rejected`, col: (c.pending || 0) > 0 ? COL.amber : COL.teal },
      { l: 'TOKENS', v: fmtTok(c.tokens ?? 0), s: 'in+out+reasoning', col: COL.text },
      { l: 'CERTIFICATES', v: String(c.certificates ?? 0), s: 'evaluation certs', col: COL.text },
      { l: 'MISSION PACKS', v: String(c.missions ?? 0), s: 'recorded missions', col: COL.text },
      { l: 'TEAM DOCTOR', v: doctor && doctor.ok ? 'PASS' : 'REVIEW', s: `db ${health && health.db && health.db.ok ? 'OK' : '—'} · gw ${health && health.gateway && health.gateway.port_8642 ? 'UP' : '—'}`, col: doctor && doctor.ok ? COL.teal : COL.amber },
    ];
    for (let i = 0; i < cells.length; i++) {
      const col = i % cols, row = Math.floor(i / cols);
      statCell(cx + col * (cellW + gap), cy + row * (cellH + gap), cellW, cellH, cells[i].l, cells[i].v, cells[i].s, cells[i].col);
    }
    const fy = cy + 2 * cellH + gap + 34;
    const rp = (rs && rs.replay) || {};
    const replayLine = rp.loadedRange && rp.loadedRange === rp.range
      ? `REPLAY ${rangeLabel(rp.range)} LOADED · ${rp.events ? rp.events.length : 0} EVENTS · ${rp.tasks ? rp.tasks.length : 0} TASKS`
      : `REPLAY NOT LOADED · ${rangeLabel(rp.range)} WINDOW · ${rs && rs.replayMode === 'archive' ? 'LOADING OR EMPTY' : 'SWITCH TO ARCHIVE'}`;
    text(replayLine, cx + 2, fy, { size: 20, weight: 700, color: COL.body, spacing: 0.5, maxW: cw - 4 });
    const src = `SOURCE ${String(rs && rs.sourceLabel ? rs.sourceLabel : 'unknown').toUpperCase()} · FETCHED ${fmtClock(rs && rs.fetchedAt)}`;
    text(src, cx + 2, fy + 30, { size: 17, weight: 500, color: COL.dim, maxW: cw - 4, minSize: 13 });
    text('SEPARATE FROM CITY SIM · READ-ONLY LEDGER · GATE APPROVALS ONLY IN HERMES DESKTOP', cx + 2, fy + 60, { size: 16, weight: 600, color: COL.faint, spacing: 0.8, maxW: cw - 4, minSize: 12 });
  }

  function realGuardrails(ledger, cx, cy, cw, ch) {
    const rooms = (ledger.guardrails && ledger.guardrails.rooms) || [];
    const gap = 12, cols = 3;
    const colW = (cw - gap * (cols - 1)) / cols;
    for (let i = 0; i < rooms.length && i < 3; i++) {
      const r = rooms[i];
      const x = cx + i * (colW + gap), y = cy;
      panelBox(x, y, colW, 214, { fill: COL.cell, stroke: COL.cellLine, r: 9 });
      text(r.name || r.key, x + 12, y + 28, { size: 21, weight: 700, color: COL.text, maxW: colW - 24, minSize: 15 });
      text(`${String(r.phase || '—').toUpperCase()}${r.partial ? ' · PARTIAL' : ' · LIVE'}`, x + 12, y + 50, { size: 15, weight: 600, color: COL.dim, spacing: 1, maxW: colW - 24 });
      const g = r.guardrails;
      if (!g) {
        text('NO GUARDRAIL DATA', x + 12, y + 86, { size: 17, weight: 600, color: COL.faint, spacing: 1, maxW: colW - 24 });
        text('SNAPSHOT MODE', x + 12, y + 110, { size: 15, weight: 500, color: COL.faint, spacing: 1, maxW: colW - 24 });
        continue;
      }
      const lines = [
        ['Round', `${g.round_depth ?? 0}/${g.round_limit ?? '—'}`, g.round_ok !== false],
        ['Speakers', `${g.speaker_count ?? 0}/${g.speaker_limit ?? '—'}`, g.speaker_ok !== false],
        ['Answered', `${Array.isArray(g.answered) ? g.answered.length : (Number(g.answered) || 0)}/${Array.isArray(g.expected) ? g.expected.length : (g.seats_total ?? g.expected ?? '—')}`, true],
        ['Lead', g.lead_present == null ? '—' : g.lead_present ? 'PRESENT' : 'ABSENT', g.lead_present !== false],
        ['Settings', g.settings_ok == null ? '—' : g.settings_ok ? 'OK' : 'CHECK', g.settings_ok !== false],
        ['Repeat assign', String(Array.isArray(g.repeated_assignments) ? g.repeated_assignments.length : (Number(g.repeated_assignments) || 0)), (Array.isArray(g.repeated_assignments) ? g.repeated_assignments.length : (Number(g.repeated_assignments) || 0)) === 0],
      ];
      for (let k = 0; k < lines.length; k++) {
        const ly = y + 82 + k * 26;
        text(lines[k][0], x + 12, ly, { size: 18, weight: 500, color: COL.dim, maxW: colW - 100, minSize: 13 });
        text(lines[k][1], x + colW - 12, ly, { size: 18, weight: 700, color: lines[k][2] ? COL.body : COL.redBright, mono: true, align: 'right', maxW: 92, minSize: 13 });
      }
    }
    const alerts = (ledger.guardrails && ledger.guardrails.alerts) || [];
    const doctor = (ledger.guardrails && ledger.guardrails.doctor) || {};
    const health = (ledger.guardrails && ledger.guardrails.health) || {};
    let fy = cy + 232;
    text(`ALERTS ${alerts.length}`, cx + 2, fy, { size: 20, weight: 700, color: alerts.length ? COL.amber : COL.teal, spacing: 1 });
    if (alerts.length) {
      const a = alerts[0] || {};
      text(a.title || a.message || a.code || 'alert', cx + 132, fy, { size: 19, weight: 500, color: COL.body, maxW: cw - 136, minSize: 14 });
    } else {
      text('NO OPEN ROOM / BUDGET ALERTS', cx + 132, fy, { size: 19, weight: 500, color: COL.dim, maxW: cw - 136, minSize: 14 });
    }
    text(`TEAM DOCTOR ${doctor.ok ? 'PASS' : 'REVIEW'}${doctor.ok ? '' : ` · ${(doctor.issues || []).length} ISSUES`}`, cx + 2, fy + 32, { size: 20, weight: 700, color: doctor.ok ? COL.teal : COL.amber, spacing: 1 });
    const db = health.db || {}; const gw = health.gateway || {}; const disk = health.disk || {};
    text(`DB ${db.ok ? 'OK' : '—'}${db.latency_ms != null ? ` ${Number(db.latency_ms).toFixed(1)}ms` : ''} · GATEWAY ${gw.port_8642 ? 'UP' : 'DOWN'} · DISK ${disk.free_gb != null ? Math.round(disk.free_gb) + ' GB' : '—'}`, cx + 2, fy + 64, { size: 18, weight: 500, color: COL.body, mono: false, maxW: cw - 4, minSize: 13 });
  }

  function realGates(ledger, cx, cy, cw, ch) {
    const gates = (ledger.gates && ledger.gates.gates) || [];
    if (!gates.length) {
      text('NO GATES IN THE LEDGER', cx + 4, cy + 40, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
    }
    const statusStyle = (s) => s === 'approved' ? { fg: COL.teal, bg: hexA(COL.teal, 0.14), border: hexA(COL.teal, 0.5) } : s === 'pending' ? { fg: COL.amber, bg: hexA(COL.amber, 0.14), border: hexA(COL.amber, 0.5) } : s === 'rejected' ? { fg: COL.redBright, bg: hexA(COL.red, 0.14), border: hexA(COL.red, 0.5) } : { fg: COL.dim, bg: COL.cell, border: COL.cellLine };
    for (let i = 0; i < gates.length && i < 3; i++) {
      const g = gates[i] || {};
      const y = cy + i * 84;
      panelBox(cx, y, cw, 76, { fill: COL.cell, stroke: COL.cellLine, r: 9 });
      drawChip(String(g.id || `GATE`), cx + 14, y + 26, { size: 18, h: 28, padX: 10, mono: true, fg: COL.body, bg: 'rgba(255,255,255,0.05)', border: COL.cellLine });
      text(g.title || 'Untitled gate', cx + 152, y + 33, { size: 23, weight: 700, color: COL.text, maxW: cw - 152 - 150, minSize: 16 });
      const st = statusStyle(g.status);
      drawChip(String(g.status || 'unknown').toUpperCase(), cx + cw - 14, y + 26, { align: 'right', size: 17, h: 27, padX: 10, fg: st.fg, bg: st.bg, border: st.border, spacing: 0.8 });
      text(`${g.owner || '—'} · created ${fmtDate(g.created_at)} · decided ${fmtDate(g.decided_at)}`, cx + 14, y + 58, { size: 17, weight: 500, color: COL.dim, maxW: cw - 28, minSize: 13 });
      if (i === 2 && gates.length > 3) text(`+${gates.length - 3} MORE`, cx + cw - 14, y + 58, { size: 16, weight: 700, color: COL.faint, align: 'right' });
    }
    text('GATE APPROVALS ONLY IN HERMES DESKTOP · THIS LEDGER IS READ-ONLY', cx + 2, cy + ch - 6, { size: 16, weight: 600, color: COL.faint, spacing: 0.8, maxW: cw - 4, minSize: 12 });
  }

  function realTokens(ledger, cx, cy, cw, ch) {
    const tok = (ledger.tokens && ledger.tokens.tokens) || {};
    const g = (ledger.tokens && ledger.tokens.global) || tok.global || tok || {};
    const total = ledger.tokens && ledger.tokens.total != null ? ledger.tokens.total : (Number(g.input_tokens) || 0) + (Number(g.output_tokens) || 0) + (Number(g.reasoning_tokens) || 0);
    const gap = 10, cols = 3;
    const cellW = (cw - gap * (cols - 1)) / cols, cellH = 76;
    const cells = [
      ['INPUT', fmtTok(g.input_tokens), fmtInt(g.input_tokens) + ' exact'],
      ['OUTPUT', fmtTok(g.output_tokens), fmtInt(g.output_tokens) + ' exact'],
      ['REASONING', fmtTok(g.reasoning_tokens), fmtInt(g.reasoning_tokens) + ' exact'],
      ['CACHE READ', fmtTok(g.cache_read_tokens), fmtInt(g.cache_read_tokens) + ' exact'],
      ['TOTAL', fmtTok(total), 'input + output + reasoning'],
      ['SESSIONS', String(g.sessions ?? '—'), `${fmtInt(g.api_calls ?? 0)} api calls`],
    ];
    for (let i = 0; i < cells.length; i++) {
      const col = i % cols, row = Math.floor(i / cols);
      statCell(cx + col * (cellW + gap), cy + row * (cellH + gap), cellW, cellH, cells[i][0], cells[i][1], cells[i][2], i === 4 ? COL.teal : COL.text);
    }
    const ry = cy + 2 * cellH + gap + 26;
    const rooms = (ledger.tokens && ledger.tokens.rooms) || [];
    for (let i = 0; i < rooms.length && i < 3; i++) {
      const r = rooms[i] || {};
      const u = r.usage || {};
      const rt = (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) + (Number(u.reasoning_tokens) || 0);
      const yy = ry + i * 28;
      text(String(r.name || r.key || 'room').toUpperCase(), cx + 2, yy, { size: 18, weight: 600, color: COL.body, spacing: 0.8, maxW: cw - 160, minSize: 13 });
      text(`${fmtTok(rt)} TOK · ${Number(u.sessions) || 0} SESS`, cx + cw - 2, yy, { size: 18, weight: 600, color: COL.dim, mono: true, align: 'right' });
    }
    const b = (ledger.tokens && ledger.tokens.budgets) || {};
    const budgetLine = b.daily_tokens_per_room != null
      ? `BUDGETS ${fmtInt(b.daily_tokens_per_room)} / ROOM · ${fmtInt(b.daily_tokens_total)} / DAY · NO $ ESTIMATE`
      : 'BUDGETS NOT REPORTED · NO $ ESTIMATE';
    text(budgetLine, cx + 2, cy + ch - 6, { size: 16, weight: 600, color: COL.faint, spacing: 0.6, maxW: cw - 4, minSize: 12 });
  }

  function realSchedule(ledger, cx, cy, cw, ch) {
    const rooms = (ledger.schedule && ledger.schedule.rooms) || [];
    const nowSec = Date.now() / 1000;
    let any = false;
    for (let i = 0; i < rooms.length && i < 3; i++) {
      const room = rooms[i] || {};
      const rowsAll = Array.isArray(room.rows) ? room.rows : [];
      const y = cy + i * 100;
      text(`${String(room.name || room.key || 'room').toUpperCase()} · ${rowsAll.length} TASKS`, cx + 2, y + 20, { size: 19, weight: 700, color: COL.text, spacing: 0.8, maxW: cw - 4, minSize: 14 });
      if (!rowsAll.length) {
        text(room.partial ? 'NO GANTT DATA IN SNAPSHOT' : 'NO TASKS IN WINDOW', cx + 2, y + 48, { size: 17, weight: 500, color: COL.faint, spacing: 0.8 });
        continue;
      }
      any = true;
      const rows = rowsAll
        .map((t) => {
          const start = Number(t.started ?? t.created ?? 0);
          const end = t.terminal_at != null ? Number(t.terminal_at) : Math.max(start + 1, nowSec);
          return { name: t.member_name || t.member || '—', start, end };
        })
        .sort((a, b) => (b.end - b.start) - (a.end - a.start))
        .slice(0, 3);
      let min = Infinity, max = -Infinity;
      for (const r of rows) { if (r.start < min) min = r.start; if (r.end > max) max = r.end; }
      const span = Math.max(1, max - min);
      for (let k = 0; k < rows.length; k++) {
        const r = rows[k];
        const yy = y + 46 + k * 22;
        text(r.name, cx + 2, yy, { size: 17, weight: 500, color: COL.body, maxW: 104, minSize: 13 });
        const tx0 = cx + 112, tw = cw - 112 - 70;
        rr(tx0, yy - 12, tw, 12, 4); ctx.fillStyle = 'rgba(255,255,255,0.055)'; ctx.fill();
        const left = clamp((r.start - min) / span, 0, 1);
        const wdt = clamp((r.end - r.start) / span, 0.008, 1 - left);
        rr(tx0 + left * tw, yy - 12, Math.max(4, wdt * tw), 12, 4);
        ctx.fillStyle = k === 0 ? COL.red : k === 1 ? COL.teal : COL.amber; ctx.fill();
        text(`${Math.max(1, Math.round(r.end - r.start))}s`, cx + cw - 2, yy, { size: 16, weight: 600, color: COL.dim, mono: true, align: 'right' });
      }
    }
    if (!rooms.length) text('NO SCHEDULE DATA', cx + 2, cy + 40, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
    else if (any) text('EACH ROOM ON ITS OWN TIME SCALE · RECORDED TASKS · READ-ONLY', cx + 2, cy + ch - 6, { size: 15, weight: 600, color: COL.faint, spacing: 0.6, maxW: cw - 4, minSize: 12 });
  }

  function realEvals(ledger, cx, cy, cw, ch) {
    const certs = (ledger.evals && ledger.evals.certificates) || [];
    if (!certs.length) {
      text('NO EVALUATION CERTIFICATES RECORDED', cx + 2, cy + 40, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
      return;
    }
    for (let i = 0; i < certs.length && i < 2; i++) {
      const c = certs[i] || {};
      const y = cy + i * 140;
      panelBox(cx, y, cw, 128, { fill: COL.cell, stroke: COL.cellLine, r: 9 });
      text(`${String(c.team || '').toUpperCase()} · ${fmtDate(c.generated_at)}`, cx + 14, y + 26, { size: 17, weight: 700, color: COL.dim, spacing: 1.2 });
      text(c.team_name || c.team || 'Evaluation', cx + 14, y + 56, { size: 23, weight: 700, color: COL.text, maxW: cw - 250, minSize: 16 });
      const pass = String(c.status || '').toUpperCase() === 'PASS' || (c.passed_seats != null && c.seats_total != null && c.passed_seats >= c.seats_total);
      drawChip(`${c.status || (pass ? 'PASS' : 'REVIEW')} · ${c.passed_seats ?? c.answered ?? '—'}/${c.seats_total ?? '—'}`, cx + cw - 14, y + 34, {
        align: 'right', size: 18, h: 30, padX: 11, fg: pass ? COL.teal : COL.amber, bg: hexA(pass ? COL.teal : COL.amber, 0.14), border: hexA(pass ? COL.teal : COL.amber, 0.5), spacing: 0.6,
      });
      text(`${c.rounds_used ?? '—'} rounds used · ${c.answered ?? '—'} seats answered · ${(c.seats || []).length} seats scored`, cx + 14, y + 84, { size: 17, weight: 500, color: COL.dim, maxW: cw - 28, minSize: 13 });
      const seats = (c.seats || []).slice(0, 6);
      let sx = cx + 14;
      for (const s of seats) {
        const label = `${String(s.name || s.id || '—').split(' ')[0].toUpperCase()} ${s.score != null ? Math.round(s.score) : '—'}`;
        sx += drawChip(label, sx, y + 108, { size: 15, h: 24, padX: 8, fg: s.pass === false ? COL.redBright : COL.body, bg: 'rgba(255,255,255,0.05)', border: COL.cellLine, mono: true }) + 6;
        if (sx > cx + cw - 40) break;
      }
    }
  }

  function realMissions(ledger, cx, cy, cw, ch) {
    const missions = (ledger.missions && ledger.missions.missions) || [];
    if (!missions.length) {
      text('0', cx + 2, cy + 64, { size: 54, weight: 700, color: COL.faint, mono: true });
      text('MISSION PACKS RECORDED', cx + 86, cy + 42, { size: 22, weight: 700, color: COL.body, spacing: 1 });
      text('THE LEDGER SHOWS A MISSION AS SOON AS THE OWNER STARTS ONE — NONE ARE INVENTED', cx + 86, cy + 70, { size: 16, weight: 500, color: COL.dim, maxW: cw - 90, minSize: 12, spacing: 0.4 });
      return;
    }
    for (let i = 0; i < missions.length && i < 3; i++) {
      const m = missions[i] || {};
      const y = cy + i * 82;
      panelBox(cx, y, cw, 74, { fill: COL.cell, stroke: COL.cellLine, r: 9 });
      text(m.title || m.name || m.id || 'Mission pack', cx + 14, y + 32, { size: 22, weight: 700, color: COL.text, maxW: cw - 180, minSize: 15 });
      drawChip(String(m.status || 'open').toUpperCase(), cx + cw - 14, y + 26, { align: 'right', size: 17, h: 27, padX: 10, fg: COL.amber, bg: hexA(COL.amber, 0.13), border: hexA(COL.amber, 0.45), spacing: 0.8 });
      text(`${m.gate || m.gate_id || '—'} · ${fmtDate(m.created_at)}`, cx + 14, y + 58, { size: 17, weight: 500, color: COL.dim, maxW: cw - 28, minSize: 13 });
    }
  }

  function realTrace(ledger, cx, cy, cw, ch) {
    const tr = ledger.trace;
    if (!tr) {
      text('NO TRACE VAULT DATA', cx + 2, cy + 40, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
      return;
    }
    const totals = tr.totals || {};
    const keys = Object.keys(totals);
    if (!keys.length) {
      text('NO TRACE TOTALS RECORDED YET', cx + 2, cy + 40, { size: 22, weight: 600, color: COL.faint, spacing: 1 });
      return;
    }
    const gap = 10, cols = Math.min(4, keys.length);
    const cellW = (cw - gap * (cols - 1)) / cols, cellH = 88;
    for (let i = 0; i < keys.length && i < 4; i++) {
      const k = keys[i];
      statCell(cx + i * (cellW + gap), cy, cellW, cellH, String(k).replace(/_/g, ' ').toUpperCase(), fmtInt(totals[k]), 'MONITOR.DB TOTALS', COL.text);
    }
    let fy = cy + 112;
    const vault = String(tr.vault_path || 'monitor.db').split(/[\\/]/).pop();
    text(`WINDOW ${tr.hours ?? 24}H · VAULT ${vault}`, cx + 2, fy, { size: 19, weight: 600, color: COL.body, mono: true, maxW: cw - 4, minSize: 14 });
    const snaps = Array.isArray(tr.room_snapshots) ? tr.room_snapshots : [];
    if (snaps.length) {
      const s = snaps[snaps.length - 1] || {};
      text(`LATEST SNAPSHOT ${fmtEpoch(s.ts)} · ${s.live_rooms ?? '—'} ROOMS · ${fmtInt(s.events_total ?? 0)} EVENTS · ${fmtInt(s.tasks_settled ?? 0)} TASKS SETTLED`, cx + 2, fy + 30, { size: 18, weight: 500, color: COL.dim, maxW: cw - 4, minSize: 13 });
    }
    const tracked = tr.tracked_today && typeof tr.tracked_today === 'object' ? Object.keys(tr.tracked_today) : [];
    text(`TRACKED TODAY ${tracked.length ? tracked.length + ' ROOMS' : '0 ROOMS'} · READ-ONLY · NO MODEL CALLS FROM HERE`, cx + 2, fy + 60, { size: 16, weight: 600, color: COL.faint, spacing: 0.6, maxW: cw - 4, minSize: 12 });
  }

  function drawRealSide(ledger, rs) {
    const x = 866, w = 384;

    // ---- rooms panel -------------------------------------------------------------------------
    {
      const y = 222, h = 208;
      panelBox(x, y, w, h, { fill: 'rgba(11, 16, 23, 0.90)', stroke: COL.line, r: 12 });
      text('ROOMS', x + 16, y + 30, { size: 19, weight: 700, color: COL.dim, spacing: 1.5 });
      const rooms = (ledger && ledger.overview && ledger.overview.rooms) || [];
      const order = (rs && rs.roomOrder && rs.roomOrder.length ? rs.roomOrder : rooms.map((r) => r.key));
      const list = order.map((k) => rooms.find((r) => r.key === k) || null).filter(Boolean).slice(0, 3);
      for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const ry = y + 42 + i * 53;
        rr(x + 12, ry, w - 24, 48, 8); ctx.fillStyle = 'rgba(255,255,255,0.032)'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = COL.cellLine; ctx.stroke();
        const active = String(r.availability || '').toLowerCase() === 'active';
        text(r.name || r.key, x + 24, ry + 22, { size: 21, weight: 700, color: COL.text, maxW: w - 24 - 108, minSize: 15 });
        text(`${r.available ?? 0}/${r.members ?? 0} seats · ${fmtInt(r.events_total ?? 0)} events`, x + 24, ry + 41, { size: 16, weight: 500, color: COL.dim, maxW: w - 24 - 96, minSize: 12 });
        drawChip(active ? 'ACTIVE' : 'RESERVE', x + w - 22, ry + 24, { align: 'right', size: 14, h: 24, padX: 8, fg: active ? COL.teal : COL.dim, bg: hexA(active ? COL.teal : COL.standby, 0.13), border: hexA(active ? COL.teal : COL.standby, 0.42), spacing: 0.5 });
      }
      if (!list.length) text('NO ROOMS REPORTED', x + 16, y + 80, { size: 19, weight: 600, color: COL.faint, spacing: 1 });
    }

    // ---- link / health panel -----------------------------------------------------------------
    {
      const y = 440, h = 180;
      panelBox(x, y, w, h, { fill: 'rgba(11, 16, 23, 0.90)', stroke: COL.line, r: 12 });
      text('LINK / HEALTH', x + 16, y + 30, { size: 19, weight: 700, color: COL.dim, spacing: 1.5 });
      const health = (ledger && ((ledger.overview && ledger.overview.health) || (ledger.guardrails && ledger.guardrails.health))) || {};
      const doctor = (ledger && ((ledger.overview && ledger.overview.doctor) || (ledger.guardrails && ledger.guardrails.doctor))) || {};
      const db = health.db || {}; const gw = health.gateway || {}; const disk = health.disk || {};
      const transport = rs ? `${String(rs.mode || '—').toUpperCase()}${rs.live ? ' · ' + String(rs.sse || '').toUpperCase() : ''}` : '—';
      const rows = [
        ['TRANSPORT', transport],
        ['FETCHED', rs ? fmtClock(rs.fetchedAt) : '—'],
        ['DB', db.ok ? `OK · ${db.latency_ms != null ? Number(db.latency_ms).toFixed(1) + ' MS' : 'READ-ONLY'}` : '—'],
        ['GATEWAY', gw.port_8642 ? 'UP · PORT 8642' : 'DOWN'],
        ['DISK FREE', disk.free_gb != null ? `${Math.round(disk.free_gb)} GB` : '—'],
        ['DOCTOR', doctor.ok ? 'PASS' : 'REVIEW'],
      ];
      for (let i = 0; i < rows.length; i++) {
        const ry = y + 58 + i * 20.5;
        text(rows[i][0], x + 16, ry, { size: 15, weight: 600, color: COL.dim, spacing: 1 });
        text(rows[i][1], x + w - 16, ry, { size: 16, weight: 600, color: COL.body, mono: true, align: 'right', maxW: w - 140, minSize: 12 });
      }
    }
  }

  // -------------------------------------------------------------------------------------------------
  // FOOTER
  // -------------------------------------------------------------------------------------------------
  function drawFooter(page) {
    const y = 678, right = 1250;
    if (page === 'real') {
      const rs = realState();
      const s = rs
        ? `REAL OPS · READ-ONLY · ${String(rs.transport || rs.mode || '—').toUpperCase()} · FETCHED ${fmtClock(rs.fetchedAt)}`
        : 'REAL OPS · READ-ONLY · NO DATA';
      text(s, right, y, { size: 18, weight: 600, color: COL.faint, align: 'right', mono: true, spacing: 0.8, maxW: 380, minSize: 12 });
    } else {
      const ms = modelState();
      const s = ms
        ? `CITY SIM · SEED ${ms.seed ?? 5} · T+${fmtT(ms.time || 0)} · 6 BLOCKS`
        : 'CITY SIM · NO MODEL';
      text(s, right, y, { size: 18, weight: 600, color: COL.faint, align: 'right', mono: true, spacing: 0.8, maxW: 380, minSize: 12 });
    }
  }


  // -------------------------------------------------------------------------------------------------
  // PHASE E-2 COMPACT BOARD — large-type glance layout for the 420px in-world board.
  // Keeps the canvas texture, raycast pick, tab/action/block/agent/ledger region ids and the
  // read-only data feeds; drops decorative density so text stays legible at rendered size.
  // -------------------------------------------------------------------------------------------------
  function compactShortN(n) {
    const v = Number(n || 0);
    if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
  }

  function drawCompactHeader(page) {
    const isReal = page === 'real';
    const rs = realState();
    const ms = modelState();
    ctx.fillStyle = COL.red; ctx.fillRect(30, 22, 8, 80);
    text('HERMES // FOUNDRY CITY', 56, 44, { size: 24, weight: 700, color: '#b4bfc8', spacing: 1.5 });
    text(isReal ? 'REAL OPS' : 'CITY OPS', 52, 99, { size: 54, weight: 700, color: COL.text, spacing: 1 });

    const tabDefs = [
      { id: 'tab-city', label: 'CITY OPS', mode: 'city', active: !isReal },
      { id: 'tab-real', label: 'REAL OPS', mode: 'real', active: isReal },
    ];
    let tx = 388;
    for (const t of tabDefs) {
      const r = [tx, 22, 174, 66];
      drawTabButton(r, t.label, t.active, 31);
      addRegion({ id: t.id, kind: 'tab', action: 'set-mode', mode: t.mode, label: `Show ${t.label}`, rect: r, enabled: true });
      tx += 182;
    }

    let chipStr = '● CITY SIM · NO MODEL', chipFg = COL.faint, chipBg = 'rgba(255,255,255,0.05)', chipBorder = 'rgba(140,160,180,0.30)';
    if (!isReal) {
      const running = ms ? (ms.pipeline ? ms.pipeline.running !== false : false) : false;
      if (ms) {
        chipStr = running ? '● CITY SIM · LIVE' : '● CITY SIM · PAUSED';
        chipFg = running ? COL.teal : COL.amber;
        chipBg = hexA(running ? COL.teal : COL.amber, 0.12);
        chipBorder = hexA(running ? COL.teal : COL.amber, 0.5);
      }
    } else if (!rs) {
      chipStr = '● REAL OPS · NO DATA';
    } else if (rs.mode === 'live') {
      const sse = rs.sse === 'live' ? 'SSE LIVE' : rs.sse === 'polling' ? 'POLLING' : rs.sse === 'connecting' ? 'CONNECTING' : 'API LIVE';
      chipStr = `● LIVE API · ${sse}`;
      chipFg = COL.green; chipBg = hexA(COL.green, 0.12); chipBorder = hexA(COL.green, 0.45);
    } else if (rs.mode === 'snapshot') {
      chipStr = '● SNAPSHOT · READ-ONLY';
      chipFg = COL.amber; chipBg = hexA(COL.amber, 0.12); chipBorder = hexA(COL.amber, 0.45);
    } else {
      chipStr = '● REAL OPS · OFFLINE';
      chipFg = COL.amber; chipBg = hexA(COL.amber, 0.10); chipBorder = hexA(COL.amber, 0.4);
    }
    drawChip(chipStr, 1250, 42, { align: 'right', size: 24, h: 44, padX: 12, fg: chipFg, bg: chipBg, border: chipBorder, spacing: 0.4 });

    const by = 76, bh = 44, bw = 141, gap = 6;
    const bx = 1250 - (bw * 3 + gap * 2);
    if (!isReal) {
      const running = ms ? (ms.pipeline ? ms.pipeline.running !== false : false) : false;
      let r = [bx, by, bw, bh];
      drawButton(r, running ? 'PAUSE' : 'RUN', { accent: running ? COL.amber : COL.teal, size: 28 });
      addRegion({ id: 'btn-sky-pipeline', kind: 'button', action: 'toggle-pipeline', label: running ? 'Pause pipeline' : 'Run pipeline', rect: r, enabled: true });
      r = [bx + bw + gap, by, bw, bh];
      const flowOn = isFlowOn();
      drawButton(r, flowOn ? 'FLOW ON' : 'FLOW OFF', { accent: flowOn ? COL.teal : COL.standby, size: 28 });
      addRegion({ id: 'btn-sky-flow', kind: 'button', action: 'toggle-flow', label: flowOn ? 'Hide flow lasers' : 'Show flow lasers', rect: r, enabled: true });
      r = [bx + (bw + gap) * 2, by, bw, bh];
      drawButton(r, 'CONSOLE', { accent: COL.red, size: 28 });
      addRegion({ id: 'btn-sky-console', kind: 'button', action: 'open-console', tab: 'city', label: 'Open city ops console', rect: r, enabled: true });
    } else {
      const refreshing = !!(rs && rs.refreshing);
      let r = [bx, by, bw, bh];
      drawButton(r, refreshing ? 'SYNC…' : 'REFRESH', { accent: COL.teal, disabled: refreshing, size: 28 });
      addRegion({ id: 'real-refresh', kind: 'button', action: 'refresh-real', label: 'Refresh real ops data', rect: r, enabled: true });
      r = [bx + bw + gap, by, bw, bh];
      drawButton(r, 'CONSOLE', { accent: COL.red, size: 26 });
      addRegion({ id: 'btn-open-real-console', kind: 'button', action: 'open-console', tab: 'real', label: 'Open real ops console', rect: r, enabled: true });
      r = [bx + (bw + gap) * 2, by, bw, bh];
      drawButton(r, 'CITY SIM', { accent: COL.teal, size: 28 });
      addRegion({ id: 'btn-open-city-console', kind: 'button', action: 'open-console', tab: 'city', label: 'Open city ops console', rect: r, enabled: true });
    }
    hline(30, 130, 1220, 'rgba(140, 160, 180, 0.26)', 2);
    ctx.beginPath(); ctx.moveTo(52, 130); ctx.lineTo(342, 130); ctx.lineWidth = 4; ctx.strokeStyle = COL.red; ctx.stroke();
  }

  function drawCompactBlockTile(id, x, y, w, h, b) {
    const sel = selection.blockId === id;
    panelBox(x, y, w, h, { fill: COL.cell, stroke: sel ? COL.red : COL.cellLine, lw: sel ? 3 : 1.5, r: 12 });
    const mode = b ? String(b.mode || 'auto').toLowerCase() : 'auto';
    const modeLabel = b ? (mode === 'service' ? 'SERVICE' : mode === 'boost' ? 'BOOST' : mode === 'standby' ? 'STANDBY' : 'AUTO') : '—';
    const modeColor = mode === 'service' ? COL.red : mode === 'boost' ? COL.amber : mode === 'standby' ? COL.dim : COL.teal;
    text(id.toUpperCase(), x + 16, y + 45, { size: 41, weight: 700, color: COL.text, maxW: w - 118, spacing: 0.4 });
    text(modeLabel, x + w - 14, y + 34, { size: 27, weight: 700, color: modeColor, align: 'right', spacing: 0.5 });
    const q = b ? `${b.queue ?? 0}/${b.queueCapacity ?? 8}` : '—';
    const heat = b ? `${Math.round((Number(b.heat) || 0) * 100)}%` : '—';
    const rate = b ? `${Number(b.throughput || 0).toFixed(2)}/s` : '—';
    text(`QUEUE ${q}`, x + 16, y + 88, { size: 34, weight: 600, color: '#e4e9ee', mono: true, spacing: 0.2 });
    text(`HEAT ${heat}`, x + 16, y + 124, { size: 34, weight: 600, color: '#e4e9ee', mono: true, spacing: 0.2 });
    text(rate, x + w - 14, y + 157, { size: 32, weight: 700, color: mode === 'service' ? COL.red : COL.teal, align: 'right', mono: true });
    if (b && b.service && b.service.active) {
      text(`SVC ${b.service.stage || 0}/${b.service.maxStage || 0}`, x + 16, y + 157, { size: 28, weight: 700, color: COL.red, spacing: 0.4 });
    } else if (b && Array.isArray(b.alerts) && b.alerts.length) {
      text(b.alerts.join(' · '), x + 16, y + 157, { size: 27, weight: 700, color: COL.amber, maxW: w - 120, minSize: 20 });
    } else {
      text('NOMINAL', x + 16, y + 157, { size: 25, weight: 600, color: '#bac4cd', spacing: 0.6 });
    }
    addRegion({ id: `block-${id}`, kind: 'block', action: 'select-block', blockId: id, label: `Select ${b && b.label ? b.label : id}`, rect: [x, y, w, h], enabled: true });
  }

  function drawCompactAgentRow(a, x, y, w, h) {
    panelBox(x, y, w, h, { fill: COL.cell, stroke: (selection.agentId === a.id || (selection.serviceBlockId && a.block === selection.serviceBlockId)) ? COL.red : COL.cellLine, lw: selection.agentId === a.id ? 3 : 1.5, r: 10 });
    const status = String(a.status || 'idle').toLowerCase();
    const col = status === 'working' ? COL.teal : status === 'held' ? COL.amber : status === 'dispatching' ? '#9fc7ff' : status === 'service' ? COL.red : COL.dim;
    ctx.beginPath(); ctx.arc(x + 20, y + 27, 8, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
    text(a.name || a.id, x + 38, y + 27, { size: 34, weight: 700, color: COL.text, maxW: w - 184, minSize: 25 });
    text(String(status).toUpperCase(), x + w - 12, y + 27, { size: 27, weight: 700, color: col, align: 'right', spacing: 0.4 });
    text(a.task || a.role || '—', x + 14, y + 51, { size: 30, weight: 600, color: '#e2e8ed', maxW: w - 28, minSize: 22 });
    addRegion({ id: `agent-${a.id}`, kind: 'agent', action: 'select-agent', agentId: a.id, label: `Select operator ${a.name || a.id}`, rect: [x, y, w, h], enabled: true });
  }

  function drawCompactCityPage() {
    const ms = modelState();
    const pipeline = (ms && ms.pipeline) || null;
    const running = pipeline ? pipeline.running !== false : true;
    const blocks = (ms && ms.blocks) || {};
    const agents = (ms && ms.agents) || {};
    const alerts = Array.isArray(ms && ms.alerts) ? ms.alerts : [];

    // alert ticker
    {
      const x = 30, y = 142, w = 1220, h = 54;
      const has = alerts.length > 0;
      rr(x, y, w, h, 10);
      ctx.fillStyle = has ? 'rgba(255, 49, 70, 0.11)' : 'rgba(255, 255, 255, 0.032)'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = has ? 'rgba(255, 49, 70, 0.55)' : 'rgba(140, 160, 180, 0.20)'; ctx.stroke();
      const chipW = drawChip(`ALERTS ${alerts.length}`, x + 14, y + h / 2, { size: 29, h: 42, padX: 14, spacing: 1, weight: 700, fg: has ? '#ffe1e5' : COL.dim, bg: has ? 'rgba(255, 49, 70, 0.88)' : 'rgba(255, 255, 255, 0.06)' });
      const tk = ms ? cityTicker(ms) : { text: 'NO CITY MODEL CONNECTED', color: COL.faint };
      text(tk.text, x + 14 + chipW + 16, y + 39, { size: 34, weight: 600, color: tk.color, maxW: w - (chipW + 30 + 24), minSize: 22 });
    }

    // KPI strip
    {
      const ky = 200, kh = 78, gap = 8;
      const cellW = (1220 - gap * 5) / 6;
      const solar = ms ? Number(ms.world && ms.world.solarFactor) || 0 : 0;
      const cycle = ms ? Number(ms.world && ms.world.dayPhase) || 0 : 0;
      const cells = ms ? [
        { label: 'PIPELINE', value: running ? 'RUN' : 'PAUSED', color: running ? COL.teal : COL.amber },
        { label: 'IN SYSTEM', value: String(pipeline && pipeline.inSystem != null ? pipeline.inSystem : 0), color: COL.text },
        { label: 'SHIPPED', value: String(pipeline && pipeline.shipped != null ? pipeline.shipped : 0), color: COL.text },
        { label: 'ALERTS', value: String(alerts.length), color: alerts.length ? COL.red : COL.teal },
        { label: 'CYCLE', value: `${Math.round(cycle * 100)}%`, color: COL.teal },
        { label: 'SOLAR', value: `${Math.round(solar * 100)}%`, color: solar < 0.3 ? COL.amber : COL.text },
      ] : Array.from({ length: 6 }, (_, i) => ({ label: ['PIPELINE', 'IN SYSTEM', 'SHIPPED', 'ALERTS', 'CYCLE', 'SOLAR'][i], value: '—', color: COL.faint }));
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const x = 30 + i * (cellW + gap);
        panelBox(x, ky, cellW, kh, { fill: COL.cell, stroke: COL.cellLine, r: 10 });
        text(c.label, x + 14, ky + 29, { size: 29, weight: 700, color: '#b4bfc8', spacing: 1.0, maxW: cellW - 24, minSize: 18 });
        text(c.value, x + 14, ky + 70, { size: 48, weight: 700, color: c.color, mono: true, maxW: cellW - 24, minSize: 28 });
      }
    }

    // 6 block tiles (3 × 2)
    {
      const areaX = 30, areaY = 300, areaW = 790;
      const cols = 3, gapX = 10, gapY = 10;
      const tw = (areaW - gapX * (cols - 1)) / cols;
      const th = 170;
      for (let i = 0; i < CITY_BLOCK_ORDER.length; i++) {
        const id = CITY_BLOCK_ORDER[i];
        const x = areaX + (i % cols) * (tw + gapX);
        const y = areaY + Math.floor(i / cols) * (th + gapY);
        drawCompactBlockTile(id, x, y, tw, th, blocks[id]);
      }
    }

    // SIM CREW column
    {
      const x = 834, w = 416;
      text('SIM CREW', x + 2, 301, { size: 26, weight: 700, color: '#b4bfc8', spacing: 1.2 });
      const list = Object.values(agents);
      if (list.length) {
        for (let i = 0; i < list.length && i < 6; i++) drawCompactAgentRow(list[i], x, 309 + i * 60, w, 57);
      } else {
        panelBox(x, 309, w, 140, { fill: COL.cell, stroke: COL.cellLine, r: 10 });
        text('NO SIM CREW', x + 18, 389, { size: 30, weight: 700, color: COL.faint, spacing: 1 });
      }
    }
  }

  function compactRealSpec(tab, ledger, rs) {
    const c = (ledger && ledger.overview && ledger.overview.counts) || {};
    const totalTok = Number(ledger && ledger.tokens && ledger.tokens.total || 0);
    const sumUsage = (key) => ((ledger && ledger.tokens && ledger.tokens.rooms) || []).reduce((n, r) => n + Number((r.usage && r.usage[key]) || 0), 0);
    const sessions = sumUsage('sessions');
    const roomsLabel = (ledger && ledger.overview && ledger.overview.rooms) || [];
    const cells = [];
    const lines = [];
    if (tab === 'guardrails') {
      const rooms = (ledger && ledger.guardrails && ledger.guardrails.rooms) || [];
      const reported = rooms.filter((r) => r.guardrails).length;
      const doc = ledger && ledger.guardrails && ledger.guardrails.doctor;
      const alerts = (ledger && ledger.guardrails && ledger.guardrails.alerts) || [];
      cells.push({ l: 'GUARDRAILS', v: `${reported}/${rooms.length}`, color: reported === rooms.length && rooms.length ? COL.teal : COL.amber, sub: 'rooms reporting' });
      cells.push({ l: 'DOCTOR', v: doc && doc.ok ? 'PASS' : 'REVIEW', color: doc && doc.ok ? COL.teal : COL.amber, sub: 'team doctor' });
      cells.push({ l: 'ALERTS', v: String(alerts.length), color: alerts.length ? COL.red : COL.teal, sub: 'guardrail alerts' });
      for (const r of rooms.slice(0, 3)) lines.push(`${String(r.name || r.key).toUpperCase()} · ${String(r.phase || '—').toUpperCase()} · GUARDRAILS ${r.guardrails ? 'REPORTED' : '—'}`);
    } else if (tab === 'gates') {
      const g = (ledger && ledger.gates) || {};
      const list = g.gates || [];
      cells.push({ l: 'GATES', v: String(list.length), color: COL.text, sub: 'total' });
      cells.push({ l: 'PENDING', v: String((g.pending || []).length), color: (g.pending || []).length ? COL.amber : COL.teal, sub: 'owner approval' });
      cells.push({ l: 'APPROVED', v: String((g.approved || []).length), color: COL.teal, sub: 'cleared' });
      for (const x of list.slice(0, 3)) lines.push(`${String(x.id || 'GATE').toUpperCase()} · ${String(x.status || '—').toUpperCase()}`);
    } else if (tab === 'tokens') {
      const calls = sumUsage('api_calls');
      cells.push({ l: 'TOKENS', v: compactShortN(totalTok), color: COL.text, sub: `${Number(totalTok).toLocaleString('en-US')} total` });
      cells.push({ l: 'SESSIONS', v: String(sessions), color: COL.teal, sub: 'real usage' });
      cells.push({ l: 'API CALLS', v: compactShortN(calls), color: COL.text, sub: 'reported' });
      for (const r of roomsLabel.slice(0, 3)) {
        const ru = ((ledger.tokens && ledger.tokens.rooms) || []).find((x) => x.key === r.key);
        const s = ru && ru.usage && Number.isFinite(Number(ru.usage.sessions)) ? Number(ru.usage.sessions) : 0;
        lines.push(`${String(r.name || r.key).toUpperCase()} · ${s} SESSIONS`);
      }
    } else if (tab === 'schedule') {
      const rooms = (ledger && ledger.schedule && ledger.schedule.rooms) || [];
      const rows = rooms.reduce((n, r) => n + (Array.isArray(r.rows) ? r.rows.length : 0), 0);
      const partial = rooms.filter((r) => r.partial).length;
      cells.push({ l: 'ROOMS', v: String(rooms.length), color: COL.text, sub: 'schedule' });
      cells.push({ l: 'GANTT ROWS', v: String(rows), color: COL.text, sub: 'captured' });
      cells.push({ l: 'PARTIAL', v: String(partial), color: partial ? COL.amber : COL.teal, sub: 'rooms' });
      for (const r of rooms.slice(0, 3)) lines.push(`${String(r.name || r.key).toUpperCase()} · ${Array.isArray(r.rows) ? r.rows.length : '—'} ROWS${r.partial ? ' · PARTIAL' : ''}`);
    } else if (tab === 'evals') {
      const certs = (ledger && ledger.evals && ledger.evals.certificates) || [];
      const pass = certs.filter((x) => String(x.status || '').toUpperCase() === 'PASS').length;
      cells.push({ l: 'CERTIFICATES', v: String(certs.length), color: COL.text, sub: 'evaluations' });
      cells.push({ l: 'PASS', v: String(pass), color: pass === certs.length && certs.length ? COL.teal : COL.amber, sub: 'teams passing' });
      cells.push({ l: 'SEATS', v: String(certs.reduce((n, x) => n + Number(x.seats_total || 0), 0)), color: COL.text, sub: 'evaluated' });
      for (const x of certs.slice(0, 3)) lines.push(`${String(x.team_name || x.team || 'TEAM').toUpperCase()} · ${String(x.status || '—').toUpperCase()} · ${x.passed_seats ?? 0}/${x.seats_total ?? 0} SEATS`);
    } else if (tab === 'missions') {
      const ms = (ledger && ledger.missions && ledger.missions.missions) || [];
      cells.push({ l: 'MISSIONS', v: String(ms.length), color: COL.text, sub: 'reported' });
      cells.push({ l: 'ACTIVE', v: String(ms.filter((x) => /active|running|open/i.test(String(x.status || ''))).length), color: COL.teal, sub: 'status active' });
      cells.push({ l: 'COMPLETED', v: String(ms.filter((x) => /done|complete|closed/i.test(String(x.status || ''))).length), color: COL.text, sub: 'status complete' });
      for (const x of ms.slice(0, 3)) lines.push(`${String(x.title || x.name || x.id || 'MISSION').toUpperCase()} · ${String(x.status || '—').toUpperCase()}`);
    } else if (tab === 'trace') {
      const tr = (ledger && ledger.trace) || null;
      const buckets = tr && Array.isArray(tr.event_buckets) ? tr.event_buckets : [];
      const totalEvents = buckets.reduce((n, b) => n + Number(b.total || 0), 0);
      cells.push({ l: 'TRACE EVENTS', v: String(totalEvents), color: totalEvents ? COL.text : COL.dim, sub: `${tr && tr.hours ? tr.hours : '—'} h window` });
      cells.push({ l: 'HOUR BUCKETS', v: String(buckets.length), color: COL.text, sub: 'captured' });
      cells.push({ l: 'SOURCE', v: tr ? 'READY' : '—', color: tr ? COL.teal : COL.dim, sub: 'read-only trace' });
      lines.push('TRACE LEDGER · READ-ONLY · SANITIZED PATHS');
      lines.push('OPEN REAL OPS CONSOLE FOR PER-HOUR BREAKDOWN');
    } else {
      cells.push({ l: 'ROOMS', v: String(c.rooms ?? 0), color: COL.text, sub: `${c.seats ?? 0} seats` });
      cells.push({ l: 'AVAILABLE', v: String(c.available ?? 0), color: COL.teal, sub: `${c.working ?? 0} working` });
      cells.push({ l: 'SESSIONS', v: String(sessions), color: COL.text, sub: 'real usage' });
      const gateAll = ((ledger.gates && ledger.gates.gates) || []).length;
      const gatePend = ((ledger.gates && ledger.gates.pending) || []).length;
      lines.push(`${String((rs && rs.mode) || 'snapshot').toUpperCase()} · ${c.rooms ?? 0} ROOMS · ${c.seats ?? 0} SEATS · ${c.available ?? 0} AVAILABLE · ${c.working ?? 0} WORKING`);
      lines.push(`TOKENS ${compactShortN(totalTok)} · GATES ${gateAll} · PENDING ${gatePend} · CERTS ${c.certificates ?? 0}`);
    }
    return { cells, lines: lines.filter(Boolean) };
  }

  function drawCompactRealPage() {
    const rs = realState();
    const ledger = realLedger();
    const activeTab = effectiveOpsTab();
    const tabs = REAL_OPS_TABS;
    const gap = 8, tw = (1220 - gap * 3) / 4, th = 54;
    for (let i = 0; i < tabs.length; i++) {
      const t = tabs[i];
      const x = 30 + (i % 4) * (tw + gap);
      const y = 142 + Math.floor(i / 4) * (th + 6);
      const r = [x, y, tw, th];
      drawButton(r, t.toUpperCase(), { active: t === activeTab, accent: t === activeTab ? COL.red : COL.steel, size: 30 });
      addRegion({ id: `real-tab-${t}`, kind: 'tab', action: 'set-ops-tab', tab: t, label: `Show ${t} ledger in real console`, rect: r, enabled: true });
    }

    // replay strip
    const replayMode = rs && rs.replayMode === 'archive' ? 'archive' : 'live';
    const rp = (rs && rs.replay) || {};
    panelBox(30, 262, 1220, 54, { fill: 'rgba(255,255,255,0.032)', stroke: COL.cellLine, r: 10 });
    let r = [42, 268, 128, 42];
    drawButton(r, 'LIVE', { active: replayMode === 'live', accent: COL.teal, size: 27 });
    addRegion({ id: 'real-mode-live', kind: 'button', action: 'set-replay-mode', mode: 'live', label: 'Real ops: live mode', rect: r, enabled: true });
    r = [180, 268, 154, 42];
    drawButton(r, 'ARCHIVE', { active: replayMode === 'archive', accent: COL.red, size: 27 });
    addRegion({ id: 'real-mode-archive', kind: 'button', action: 'set-replay-mode', mode: 'archive', label: 'Real ops: archive replay mode', rect: r, enabled: true });
    const canPlay = replayMode === 'archive';
    r = [344, 268, 150, 42];
    drawButton(r, rp.playing ? 'PAUSE' : 'PLAY', { active: !!rp.playing && canPlay, accent: COL.red, disabled: !canPlay, size: 27 });
    addRegion({ id: 'real-replay-toggle', kind: 'button', action: 'toggle-replay', label: rp.playing ? 'Pause replay' : 'Play replay', rect: r, enabled: canPlay });
    let status = 'NO REAL OPS CONTROLLER';
    let scol = COL.faint;
    if (rs) {
      if (replayMode === 'live') {
        if (rs.mode === 'live') {
          const sse = rs.sse === 'live' ? 'SSE LIVE' : rs.sse === 'polling' ? 'POLLING' : rs.sse === 'connecting' ? 'CONNECTING' : 'API';
          status = `LIVE · ${sse} · READ-ONLY`;
          scol = COL.text;
        } else if (rs.mode === 'snapshot') {
          status = 'SNAPSHOT · READ-ONLY';
          scol = COL.amber;
        } else {
          status = 'OFFLINE · NO REAL DATA';
          scol = COL.amber;
        }
      } else if (rp.loading) {
        status = 'LOADING ARCHIVE REPLAY…';
        scol = COL.amber;
      } else if (rp.error) {
        status = `REPLAY ERROR · ${String(rp.error).slice(0, 32)}`;
        scol = COL.redBright;
      } else {
        const total = rp.to != null && rp.from != null ? Number(rp.to) - Number(rp.from) : 0;
        const frac = total > 0 && rp.playhead != null ? clamp((Number(rp.playhead) - Number(rp.from)) / total, 0, 1) : 0;
        status = `ARCHIVE · ${rp.events ? rp.events.length : 0} EVENTS · ${rp.tasks ? rp.tasks.length : 0} TASKS · ${rp.playing ? 'PLAYING' : 'PAUSED'} ${Number(rp.speed) || 60}× · ${Math.round(frac * 100)}%`;
        scol = COL.text;
      }
    }
    text(status, 514, 298, { size: 30, weight: 700, color: scol, maxW: 720, minSize: 22 });

    if (!ledger) {
      panelBox(30, 334, 1220, 158, { fill: COL.cell, stroke: COL.cellLine, r: 12 });
      text('REAL OPS DATA UNAVAILABLE', 640, 416, { size: 46, weight: 700, color: COL.faint, align: 'center', spacing: 1 });
      return;
    }
    const spec = compactRealSpec(activeTab, ledger, rs);
    const cw = (1220 - 16) / 3;
    for (let i = 0; i < 3; i++) {
      const c = spec.cells[i] || { l: '', v: '—', color: COL.dim, sub: '' };
      const x = 30 + i * (cw + 8), y = 334, h = 158;
      panelBox(x, y, cw, h, { fill: COL.cell, stroke: COL.cellLine, r: 12 });
      text(c.l, x + 18, y + 38, { size: 29, weight: 700, color: '#b4bfc8', spacing: 1.0, maxW: cw - 36, minSize: 21 });
      text(String(c.v), x + 18, y + 110, { size: 64, weight: 700, color: c.color || COL.text, maxW: cw - 40, minSize: 36 });
      text(String(c.sub || ''), x + 18, y + 142, { size: 28, weight: 600, color: '#cbd4db', maxW: cw - 36, minSize: 20 });
    }
    panelBox(30, 508, 1220, 144, { fill: 'rgba(255,255,255,0.028)', stroke: COL.cellLine, r: 12 });
    const lines = spec.lines.slice(0, 3);
    for (let i = 0; i < lines.length; i++) {
      text(lines[i], 50, 552 + i * 42, { size: 31, weight: 600, color: i === 0 ? '#dfe5ea' : '#b3bec7', spacing: 0.3, maxW: 1180, minSize: 23 });
    }
  }

  function drawCompactFooter(page) {
    const right = page === 'real'
      ? 'READ-ONLY · SANITIZED SNAPSHOT'
      : 'LOCAL SIM · NOT TELEMETRY';
    text(right, 1250, 693, { size: 28, weight: 600, color: '#bdc8d1', align: 'right', mono: true, spacing: 0.4, maxW: 500, minSize: 21 });
    if (page === 'real') {
      const rs = realState();
      const s = rs ? `REAL OPS · ${String(rs.mode || '—').toUpperCase()} · FETCHED ${fmtClock(rs.fetchedAt)}` : 'REAL OPS · NO DATA';
      text(s, 30, 693, { size: 29, weight: 600, color: '#bdc8d1', mono: true, spacing: 0.4, maxW: 700, minSize: 21 });
    } else {
      const ms = modelState();
      const s = ms ? `CITY OPS · SIM · SEED ${ms.seed ?? 5} · T+${fmtT(ms.time || 0)}` : 'CITY OPS · SIM · NO MODEL';
      text(s, 30, 693, { size: 29, weight: 600, color: '#bdc8d1', mono: true, spacing: 0.4, maxW: 700, minSize: 21 });
    }
  }

  // -------------------------------------------------------------------------------------------------
  // REDRAW
  // -------------------------------------------------------------------------------------------------
  function currentSignature() {
    const out = [mode, localOpsTab, effectiveOpsTab(), tickerIdx, reduced ? 'r' : 'n', isFlowOn() ? 'f1' : 'f0',
      selection.blockId || '', selection.agentId || '', selection.edgeId || '', selection.serviceBlockId || ''];
    const ms = modelState();
    if (ms) {
      const p = ms.pipeline || {};
      out.push('M', p.running !== false ? 1 : 0, p.inSystem | 0, p.shipped | 0, p.created | 0,
        Math.round((Number(ms.world && ms.world.solarFactor) || 0) * 100),
        Math.round((Number(ms.world && ms.world.dayPhase) || 0) * 100), ms.time | 0);
      for (const id of CITY_BLOCK_ORDER) {
        const b = ms.blocks && ms.blocks[id];
        if (!b) { out.push('-'); continue; }
        out.push(id, b.mode, b.queue | 0, Math.round((Number(b.heat) || 0) * 50), Math.round((Number(b.throughput) || 0) * 100),
          b.service && b.service.active ? 1 : 0, (b.service && b.service.stage) | 0, (b.service && b.service.openedParts) | 0,
          (b.alerts || []).join(','), b.status || '');
      }
      for (const a of Object.values(ms.agents || {})) {
        out.push(a.id, a.status, a.block, Math.round((Number(a.progress) || 0) * 20), hashStr(a.task || ''));
      }
      for (const al of ms.alerts || []) out.push(al.code, al.block || '', al.severity || '');
      out.push(hashStr(ms.events && ms.events[0] ? ms.events[0].text : ''));
    } else out.push('M-');

    const rs = realState();
    if (rs) {
      out.push('R', rs.mode, rs.transport, rs.sse, rs.live ? 1 : 0, rs.refreshing ? 1 : 0, rs.opsTab || '', rs.replayMode || '',
        hashStr(rs.fetchedAt || ''), hashStr(rs.lastError || ''), hashStr(rs.sourceLabel || ''));
      const rp = rs.replay || {};
      out.push(rp.loading ? 1 : 0, rp.playing ? 1 : 0, rp.speed | 0, rp.events ? rp.events.length : 0, rp.tasks ? rp.tasks.length : 0,
        hashStr(rp.error || ''), rp.range | 0, rp.loadedRange | 0,
        rp.from != null ? Math.round(Number(rp.from)) : '', rp.to != null ? Math.round(Number(rp.to)) : '',
        rp.playhead != null ? Math.round(Number(rp.playhead) / 3) : '');
      out.push(rs.rooms ? rs.rooms.length : 0, (rs.roomOrder || []).join(','));
      const mon = rs.monitor || {};
      out.push(mon.gates ? mon.gates.length : 0, mon.certificates ? mon.certificates.length : 0, mon.alerts ? mon.alerts.length : 0,
        mon.missions ? mon.missions.length : 0, mon.doctor && mon.doctor.ok ? 1 : 0,
        hashStr(mon.protocol ? JSON.stringify(mon.protocol) : ''),
        hashStr(mon.tokens && mon.tokens.global ? JSON.stringify(mon.tokens.global) : ''),
        hashStr(mon.health && mon.health.db ? String(mon.health.db.latency_ms ?? '') + '|' + (mon.health.gateway && mon.health.gateway.port_8642 ? 1 : 0) + '|' + (mon.health.disk ? mon.health.disk.free_gb : '') : ''));
      for (const k of rs.roomOrder || []) {
        const stt = rs.roomStates && rs.roomStates[k];
        if (!stt) { out.push(k, '-'); continue; }
        out.push(k, hashStr(stt.guardrails ? JSON.stringify(stt.guardrails) : ''), stt.gantt ? stt.gantt.length : 0,
          stt.tasks ? stt.tasks.length : 0, (stt.alerts || []).length, hashStr(stt.usage ? JSON.stringify(stt.usage) : ''));
      }
    } else out.push('R-');
    return out.join('|');
  }

  function redraw() {
    if (disposed) return false;
    const page = mode === 'real' ? 'real' : 'city';
    regions = [];
    regionMap = new Map();
    try {
      drawBackdrop();
      drawCompactHeader(page);
      if (page === 'real') drawCompactRealPage(); else drawCompactCityPage();
      drawCompactFooter(page);
    } catch (err) {
      // never let a drawing error spam the host: paint a minimal error plate once and report.
      try {
        console.warn('[skyboard] draw failed', err);
        ctx.clearRect(0, 0, CW, CH);
        rr(2, 2, CW - 4, CH - 4, 30); ctx.fillStyle = 'rgba(6, 9, 14, 0.95)'; ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#3f4b58'; ctx.stroke();
        text('SKY BOARD DRAW ERROR', 64, 120, { size: 44, weight: 700, color: COL.red });
        text(String(err && err.message ? err.message : err), 64, 170, { size: 24, weight: 500, color: COL.body, maxW: CW - 128 });
        addRegion({ id: 'tab-city', kind: 'tab', action: 'set-mode', mode: 'city', label: 'Show CITY OPS', rect: [452, 30, 172, 52], enabled: true });
        addRegion({ id: 'tab-real', kind: 'tab', action: 'set-mode', mode: 'real', label: 'Show REAL OPS', rect: [636, 30, 172, 52], enabled: true });
      } catch { /* ignore */ }
    }
    texture.needsUpdate = true;
    redraws += 1;
    lastRedrawAt = Date.now();
    lastSignature = currentSignature();
    dirty = false;
    return true;
  }

  // -------------------------------------------------------------------------------------------------
  // PICK / REGION GEOMETRY
  // -------------------------------------------------------------------------------------------------
  const _v1 = new T.Vector3(), _v2 = new T.Vector3(), _v3 = new T.Vector3();
  let occRay = null;
  let occCache = [];
  let occAt = 0, occCount = -1;

  function getOccluders() {
    if (!sceneRef || !Array.isArray(sceneRef.children)) return [];
    const n = sceneRef.children.length;
    const nowMs = Date.now();
    if (occCache.length && nowMs - occAt < 1500 && occCount === n) return occCache;
    occAt = nowMs; occCount = n;
    const list = [];
    for (const child of sceneRef.children) {
      if (!child || child === group) continue;
      if (child.userData && (child.userData.skyboard || child.userData.skyboardIgnore)) continue;
      if (child.name === 'skyboard' || child.name === 'space-v3') continue;
      if (child.isPoints || child.isLine || child.isSprite) continue;
      list.push(child);
    }
    occCache = list;
    return list;
  }

  function regionCenterWorld(r, out) {
    const cx = r.rect[0] + r.rect[2] / 2;
    const cy = r.rect[1] + r.rect[3] / 2;
    // the plane geometry is 1x1; mesh.matrixWorld carries the cfg.width/height scale
    out.set(cx / CW - 0.5, 0.5 - cy / CH, 0);
    out.applyMatrix4(mesh.matrixWorld);
    return out;
  }

  function isRegionOccluded(r) {
    if (!occlusionOn || !cameraRef || !sceneRef) return false;
    try {
      if (!occRay) occRay = new T.Raycaster();
      const camPos = _v3.setFromMatrixPosition(cameraRef.matrixWorld);
      const target = regionCenterWorld(r, _v1);
      const dir = _v2.copy(target).sub(camPos);
      const dist = dir.length();
      if (!(dist > 1)) return false;
      dir.multiplyScalar(1 / dist);
      occRay.set(camPos, dir);
      occRay.near = 0.1;
      occRay.far = Math.max(0.1, dist - 0.8);
      const occ = getOccluders();
      if (!occ.length) return false;
      const hits = occRay.intersectObjects(occ, true);
      for (const h of hits) {
        const o = h.object;
        if (!o) continue;
        if (o.isSkinnedMesh) continue;
        const m = o.material;
        if (m && (Array.isArray(m) ? m.some((x) => x && x.transparent) : m.transparent)) continue;
        let vis = true, p = o;
        while (p) { if (p.visible === false) { vis = false; break; } p = p.parent; }
        if (!vis) continue;
        return true;
      }
    } catch { /* occlusion is best-effort */ }
    return false;
  }

  function pick(raycaster) {
    if (disposed || !visible || !group.visible) return null;
    if (!raycaster || !raycaster.ray) return null;
    try {
      group.updateMatrixWorld(true);
      const hits = raycaster.intersectObject(mesh, false);
      if (!hits.length) return null;
      const hit = hits[0];
      const uv = hit.uv ? { x: hit.uv.x, y: hit.uv.y } : { x: 0, y: 0 };
      const px = uv.x * CW;
      const py = (1 - uv.y) * CH;
      const region = regionAt(px, py);
      if (region && isRegionOccluded(region)) return null; // hidden behind the ring -> let the app hit the block instead
      return {
        regionId: region ? region.id : null,
        region: region ? { ...region, rect: region.rect.slice() } : null,
        point: hit.point ? hit.point.clone() : new T.Vector3(),
        uv,
        mesh,
        canvasPoint: [Math.round(px * 100) / 100, Math.round(py * 100) / 100],
        distance: hit.distance,
      };
    } catch (err) {
      console.warn('[skyboard] pick failed', err);
      return null;
    }
  }

  function getRegions() {
    return regions.map((r) => {
      const c = { ...r, rect: r.rect.slice() };
      return c;
    });
  }
  function getRegion(id) {
    const r = regionMap.get(String(id));
    return r ? { ...r, rect: r.rect.slice() } : null;
  }

  function projectCanvasPoint(px, py, cam, rect, out) {
    // local plane point in the plane's own 1x1 space (mesh scale lives in matrixWorld)
    const local = _v1.set(px / CW - 0.5, 0.5 - py / CH, 0);
    local.applyMatrix4(mesh.matrixWorld);
    local.project(cam);
    const r = rect || { left: 0, top: 0, width: (typeof window !== 'undefined' ? window.innerWidth : 1440), height: (typeof window !== 'undefined' ? window.innerHeight : 900) };
    const x = r.left + (local.x * 0.5 + 0.5) * r.width;
    const y = r.top + (-local.y * 0.5 + 0.5) * r.height;
    out.x = x; out.y = y; out.ndcX = local.x; out.ndcY = local.y; out.ndcZ = local.z;
    return out;
  }

  function getRegionScreenPoint(id, cam, canvasRect) {
    const r = regionMap.get(String(id));
    if (!r) return null;
    const camObj = cam || cameraRef;
    if (!camObj || !camObj.isCamera) return null;
    try {
      group.updateMatrixWorld(true);
      camObj.updateMatrixWorld?.();
      const w = canvasRect || { left: 0, top: 0, width: (typeof window !== 'undefined' ? window.innerWidth : 1440), height: (typeof window !== 'undefined' ? window.innerHeight : 900) };
      const [rx, ry, rw, rh] = r.rect;
      const c = projectCanvasPoint(rx + rw / 2, ry + rh / 2, camObj, w, {});
      const tl = projectCanvasPoint(rx, ry, camObj, w, {});
      const br = projectCanvasPoint(rx + rw, ry + rh, camObj, w, {});
      const visibleOnScreen = c.ndcZ < 1 && c.ndcZ > -1 && Math.abs(c.ndcX) <= 1.05 && Math.abs(c.ndcY) <= 1.05;
      return {
        id: r.id,
        regionId: r.id,
        x: c.x,
        y: c.y,
        nx: (c.x - w.left) / (w.width || 1),
        ny: (c.y - w.top) / (w.height || 1),
        ndcX: c.ndcX,
        ndcY: c.ndcY,
        ndcZ: c.ndcZ,
        width: Math.abs(br.x - tl.x),
        height: Math.abs(br.y - tl.y),
        visible: visibleOnScreen,
        rect: r.rect.slice(),
      };
    } catch (err) {
      if (typeof console !== 'undefined') console.warn('[skyboard] getRegionScreenPoint failed', err);
      return null;
    }
  }

  // -------------------------------------------------------------------------------------------------
  // UPDATE (throttled, signature-gated)
  // -------------------------------------------------------------------------------------------------
  function faceCamera() {
    if (!cfg.billboard) return;
    const camObj = cameraRef;
    if (!camObj) return;
    if (camObj.quaternion) group.quaternion.copy(camObj.quaternion);
  }

  function update(dt, t) {
    if (disposed || !visible || !group.visible) return;
    faceCamera();
    const d = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.5)) : 0.016;
    lastT = Number.isFinite(t) ? t : lastT + d;
    const items = tickerCount();
    const idx = reduced ? 0 : Math.floor(lastT / TICKER_PERIOD) % Math.max(1, items);
    if (idx !== tickerIdx) { tickerIdx = idx; dirty = true; }
    accum += d;
    if (accum < REDRAW_INTERVAL) return;
    accum = 0;
    const sig = currentSignature();
    if (dirty || sig !== lastSignature) {
      redraw();
    } else {
      skipped += 1;
    }
  }

  // -------------------------------------------------------------------------------------------------
  // STATE / API
  // -------------------------------------------------------------------------------------------------
  function setMode(next) {
    const m = next === 'real' ? 'real' : 'city';
    if (m === mode) { redraw(); return mode; }
    mode = m;
    tickerIdx = 0;
    accum = REDRAW_INTERVAL;
    redraw();
    return mode;
  }
  function getMode() { return mode; }

  function setVisible(v) {
    visible = v !== false;
    group.visible = visible;
    if (visible) {
      faceCamera();
      redraw();
    }
    return visible;
  }
  function isVisible() { return !!(visible && group && group.visible); }

  function setSelection(sel) {
    const s = sel && typeof sel === 'object' ? sel : {};
    const next = {
      blockId: s.blockId != null ? String(s.blockId) : null,
      agentId: s.agentId != null ? String(s.agentId) : null,
      edgeId: s.edgeId != null ? String(s.edgeId) : null,
      serviceBlockId: s.serviceBlockId != null ? String(s.serviceBlockId) : null,
    };
    const changed = next.blockId !== selection.blockId || next.agentId !== selection.agentId
      || next.edgeId !== selection.edgeId || next.serviceBlockId !== selection.serviceBlockId;
    selection = next;
    if (changed) redraw();
    return { ...selection };
  }
  function getSelection() { return { ...selection }; }

  function setOpsTab(tab) {
    const t = validOpsTab(tab);
    if (!t) return localOpsTab;
    if (t !== localOpsTab) { localOpsTab = t; dirty = true; }
    redraw();
    return localOpsTab;
  }

  function setModel(m) { modelRef = m || null; dirty = true; redraw(); return modelRef; }
  function setRealOps(r) { realopsRef = r || null; dirty = true; redraw(); return realopsRef; }
  function setReducedMotion(v) { reduced = !!v; if (reduced) tickerIdx = 0; dirty = true; redraw(); return reduced; }

  function setPose(next) {
    if (!next) return getPose();
    if (Array.isArray(next.position) && next.position.length >= 3) {
      cfg.position = [Number(next.position[0]) || 0, Number(next.position[1]) || 0, Number(next.position[2]) || 0];
      group.position.set(cfg.position[0], cfg.position[1], cfg.position[2]);
    }
    if (Number(next.width) > 0) cfg.width = Number(next.width);
    if (Number(next.height) > 0) cfg.height = Number(next.height);
    if (typeof next.billboard === 'boolean') cfg.billboard = next.billboard;
    if (next.width != null || next.height != null) {
      // keep 16:9 when only one side is given
      if (next.width != null && next.height == null) cfg.height = cfg.width * (9 / 16);
      if (next.height != null && next.width == null) cfg.width = cfg.height * (16 / 9);
    }
    mesh.scale.set(cfg.width, cfg.height, 1);
    faceCamera();
    group.updateMatrixWorld(true);
    return getPose();
  }
  function getPose() {
    return { position: cfg.position.slice(), width: cfg.width, height: cfg.height, billboard: cfg.billboard };
  }

  // Optional convenience so the module can drive itself (probe / standalone). The host app maps
  // region ids itself in handleSkyRegion(); activate() is not used by main.js.
  function activate(input) {
    const region = typeof input === 'string' ? getRegion(input) : (input && input.rect ? input : null);
    if (!region) return false;
    switch (region.action) {
      case 'set-mode': setMode(region.mode); return true;
      case 'set-ops-tab': {
        setOpsTab(region.tab);
        try { realopsRef?.setOpsTab?.(region.tab); } catch { /* noop */ }
        return true;
      }
      case 'toggle-pipeline': {
        const ms = modelState();
        if (ms && model && typeof model.setPipelineRunning === 'function') {
          try { model.setPipelineRunning(!(ms.pipeline && ms.pipeline.running !== false)); redraw(); return true; } catch { return false; }
        }
        return false;
      }
      case 'set-replay-mode': { try { realopsRef?.setReplayMode?.(region.mode); redraw(); return true; } catch { return false; } }
      case 'toggle-replay': { try { realopsRef?.toggleReplayPlaying?.(); redraw(); return true; } catch { return false; } }
      case 'refresh-real': { try { realopsRef?.refresh?.(); redraw(); return true; } catch { return false; } }
      case 'open-console': {
        if (typeof onOpenConsole === 'function') {
          try { onOpenConsole(region.tab === 'real' ? 'real' : 'city'); return true; } catch { return false; }
        }
        return false;
      }
      default: return false; // select-block / select-agent / toggle-flow are host concerns
    }
  }

  function getStats() {
    return {
      visible: isVisible(), mode, opsTab: effectiveOpsTab(), selection: { ...selection }, reducedMotion: reduced,
      canvasWidth: canvas.width, canvasHeight: canvas.height, regions: regions.length, redraws,
      skippedRedraws: skipped, lastRedrawAt, lastTickerIndex: tickerIdx,
      pose: getPose(), hasModel: !!modelState(), hasRealops: !!realState(), hasOpenConsole: typeof onOpenConsole === 'function',
      occlusion: occlusionOn, billboard: cfg.billboard, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { if (group.parent) group.parent.remove(group); } catch { /* noop */ }
    try { group.remove(mesh); } catch { /* noop */ }
    try { geometry.dispose(); } catch { /* noop */ }
    try { material.dispose(); } catch { /* noop */ }
    try { texture.dispose(); } catch { /* noop */ }
    regions = [];
    regionMap = new Map();
    occCache = [];
  }

  // initial paint
  redraw();

  return {
    group, mesh, canvas, texture, material, geometry,
    position: group.position,
    size: { width: cfg.width, height: cfg.height },
    update, redraw, pick, getRegions, getRegion, getRegionScreenPoint,
    setMode, getMode, setVisible, isVisible, setSelection, getSelection, setOpsTab,
    activate, setModel, setRealOps, setReducedMotion, setPose, getPose, getStats, dispose,
    // read-only helpers for hosts/tests
    faceCamera,
    get opsTab() { return effectiveOpsTab(); },
    get modeValue() { return mode; },
  };
}

export default createSkyBoard;
