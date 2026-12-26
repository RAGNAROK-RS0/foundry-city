import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createVrmLoader, loadOperator } from './characters.js';
import { createCityModel } from './city-model.js';
import { createCityActivity } from './activity.js';
import { createCityDevices } from './devices.js';
import { createAnvilStage } from './stage.js';
import { LIGHT_TOKENS, DARK_TOKENS } from './stage-tokens.js';
import { createFlowNetwork } from './flow.js';
import { createSpace } from './space.js';
import { createRealOps, normalizeLiveRoom } from './realops.js';
import { createSkyBoard } from './skyboard.js';
import { createOpsConsole } from './opsconsole.js';
import { createPalette } from './palette.js';
import { createLiveController, LIVE_ROOMS, ROOM_ORDER, TOTAL_LAMPS, STATION_LABEL } from './livewire.js';
import { tallyBoardData } from './tally.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// FOUNDRY CITY palette: near-black + red primary, amber / teal / steel minor.
const BLOCK_ORDER = ['core', 'power', 'comms', 'fab', 'depot', 'gate'];
const BLOCK_CENTERS = {
  gate: [0, 0, 11], depot: [9.53, 0, 5.5], comms: [9.53, 0, -5.5],
  core: [0, 0, -11], power: [-9.53, 0, -5.5], fab: [-9.53, 0, 5.5],
};
const SECTOR_DOT = { core: '#ff3146', power: '#5fb7ae', comms: '#ffb15c', fab: '#d9dee2', depot: '#c07bd4', gate: '#ff667a' };
const AGENT_DOT = { shino: '#ff3146', shibu: '#ffb15c', fumiriya: '#d78da8', vita: '#6fb8e8', 'darkness-shibu': '#c07bd4', 'victoria-rubin': '#e6d2ae' };
const CATEGORY_HEX = { structure: '#9aa4ab', system: '#ff3146', village: '#ffb15c', operator: '#5fb7ae' };
const AGENT_STATUS_LABEL = { working: 'SIM WORKING', held: 'SIM HELD', dispatching: 'SIM EN ROUTE', service: 'SIM SERVICE', idle: 'SIM IDLE' };

const dom = {
  canvas: $('#stage'), loading: $('#loading'), loadingFill: $('#loading-fill'), loadingStep: $('#loading-step'), loadingPct: $('#loading-pct'), loadingSub: $('#loading-sub'),
  tooltip: $('#tooltip'),
  systemsList: $('#systems-list'), systemsCount: $('#systems-count'),
  fleetList: $('#fleet-list'), railTabs: $$('.rail-tab'), railPanes: $$('.rail-pane'), railEyebrow: $('#rail-eyebrow'),
  inspector: $('#inspector'), inspectorKicker: $('#inspector-kicker'), inspectorBadge: $('#inspector-badge'), inspectorBody: $('#inspector-body'),
  indexPanel: $('#index-panel'),
  viewStrip: $('#view-strip'), btnFx: $('#btn-fx'), clockTime: $('#clock-time'), clockDate: $('#clock-date'),
  pillSource: $('#pill-source'), pillCity: $('#pill-city'),
  opsDock: $('#ops-dock'), wcDay: $('#wc-day'), wcSolar: $('#wc-solar'), wcCycle: $('#wc-cycle'), wcPeriod: $('#wc-period'),
  dockCity: $('#dock-city'), dockEnv: $('#dock-env'), btnReset: $('#btn-reset'),
  btnFlow: $('#btn-flow'), btnPipeline: $('#btn-pipeline'), dockPipeline: $('#dock-pipeline'), dockPipelineSub: $('#dock-pipeline-sub'),
  dockAlert: $('#dock-alert'), dockAlertCount: $('#dock-alert-count'),
  btnIndexOpen: $('#btn-index-open'), btnInspectorOpen: $('#btn-inspector-open'), btnIndexClose: $('#btn-index-close'), btnInspectorClose: $('#btn-inspector-close'),
  btnSky: $('#btn-sky'), btnPalette: $('#btn-palette'), btnSkyMobile: $('#btn-sky-mobile'),
  selectionPlate: $('#selection-plate'), selectionPlateName: $('#selection-plate-name'), selectionPlateSub: $('#selection-plate-sub'),
  pocketTabs: $('#pocket-tabs'), pocketNote: $('#pocket-note'),
  liveLayer: $('#live-layer'), livePanel: $('#live-panel'), sourceButtons: $$('#live-layer .source-switch [data-source]'),
  sourceCurrent: $('#source-current'), sourceState: $('#source-state'), sourceSim: $('#source-sim'), sourceLamps: $('#source-lamps'), sourceWorking: $('#source-working'), sourceReplayNote: $('#source-replay-note'), sourceWatermark: $('#source-watermark'),
  liveStateLabel: $('#live-state-label'), liveStale: $('#live-stale'), liveIdle: $('#live-idle'), liveMessage: $('#live-message'), wireLanes: $('#wire-lanes'),
  replayDvr: $('#replay-dvr'), dvrRangeBtns: $$('#replay-dvr [data-dvr-range]'), dvrPlay: $('#dvr-play'), dvrSpeed: $('#dvr-speed'), dvrJump: $('#dvr-jump'), dvrScrub: $('#dvr-scrub'), dvrTime: $('#dvr-time'), dvrDisabled: $('#dvr-disabled'),
};

const REAL_OPS_TABS = ['overview', 'guardrails', 'gates', 'tokens', 'schedule', 'evals', 'missions', 'trace'];
const REPLAY_RANGE_OPTIONS = [['15m', 900], ['1h', 3600], ['6h', 21600], ['24h', 86400]];

const state = {
  data: null,
  manifest: null,
  crewManifest: null,
  crewDefs: [],
  agents: [],
  blocks: [],
  parts: [],
  villageParts: [],
  partByName: new Map(),
  crew: [],
  crewTotal: 0,
  crewLoading: false,
  crewDone: false,
  crewPromise: null,
  pulse: [],
  selected: null,
  selectedBlockId: null,
  selectedAgentId: null,
  selectedEdge: null,
  selectionBounds: null,
  fx: true,
  view: 'overview',
  focusTween: null,
  reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  loaded: false,
  // Phase C — city model + actors
  model: null,
  activity: null,
  devices: null,
  flow: null,
  flowVisible: true,
  clock: null,
  simTime: 0,
  clockTick: 0,
  uiTick: 0,
  inspectorKey: '',
  sysRows: null,
  selectedFleet: null,
  railTab: 'fleet',
  fleetSig: '',
  dispatchDraft: {},
  warned: new Set(),
  lastAction: null,
  // Phase D — real ops live layer, in-world sky board, Sky Ops console, command palette
  realops: null,
  realopsUnsub: null,
  skyboard: null,
  skyConsole: null,
  palette: null,
  skyMode: 'city',
  skyVisible: true,
  lastSkyOpsTab: 'overview',
  consoleTick: 0,
  lastSkyRegion: null,
  // Gate C live truth layer (SIM / LIVE / REPLAY)
  perf: { lastDrawCalls: 0, lastTriangles: 0, lastFrameMs: 0, fps: 0, windowMs: 0, windowFrames: 0, samples: 0 },
  live: null,
  liveSource: 'sim',
  pocket: 'city',
  liveLaneSig: '',
  // V4.1 ANVIL WORKS stage (Gate B)
  stage: null,
  stageTheme: new URLSearchParams(window.location.search).get('theme') === 'light' ? 'light' : 'dark',
  stageLights: null,
  isolate: false,
  flowVisible: false,
  skyVisible: false,
};

// Camera rig framed for the six-block ring city on planet VELA-9 (R = 32, centre y = -32.6).
// Phase E-2: wide-screen home pose zooms out 6% and lifts the aim so the ring/city sits lower,
// opening clear upper-centre sky for a legible in-world sky board (mobile/portrait poses stay as framed).
const RIG_HOME_POS = new THREE.Vector3(31.05, 35.95, 39.8); // Gate D quiet margins: ~60% frame stage
const RIG_HOME_TARGET = new THREE.Vector3(0.0, 1.7, 0.0);
const threeClock = new THREE.Clock();
let renderer, scene, camera, controls, composer, bloomPass, bokehPass, selectionBox, model3d;

// ------------------------------------------------------------------ small utilities
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
const fmtCompact = (n) => {
  n = Number(n || 0);
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(Math.round(n));
};
const fmtArr = (a) => (Array.isArray(a) ? `[${a.map((n) => Number(n).toFixed(2)).join(', ')}]` : '—');
const fmtNum = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(2) : '—');
const hhmm = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--:--' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};
const hhmmss = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};
const titleCase = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1).toLowerCase();
const normKey = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const setText = (el, text) => { if (el && el.textContent !== String(text)) el.textContent = String(text); };
const warnOnce = (key, message, err) => {
  if (state.warned.has(key)) return;
  state.warned.add(key);
  console.warn(`[foundry-city] ${message}`, err || '');
};

// ------------------------------------------------------------------ model helpers (single source of simulation truth)
function modelCall(name, ...args) {
  const m = state.model;
  if (!m) return false;
  const fn = typeof m[name] === 'function' ? m[name] : (m.actions && typeof m.actions[name] === 'function' ? m.actions[name] : null);
  if (!fn) return false;
  try { return fn.apply(m, args); } catch (err) { console.warn(`[foundry-city] model.${name} failed`, err); return false; }
}
const modelState = () => state.model?.state || null;
const blockState = (id) => state.model?.state?.blocks?.[id] || null;
const agentState = (id) => state.model?.state?.agents?.[id] || null;
function blockLabel(id) {
  const st = modelState();
  if (st?.blocks?.[id]?.label) return st.blocks[id].label;
  return state.blocks.find((b) => b.id === id)?.label || id || '—';
}
function modeTag(mb) {
  if (!mb) return 'AUTO';
  return mb.mode === 'service' ? 'SERVICE' : String(mb.mode || 'auto').toUpperCase();
}
function statusLabel(a) {
  if (!a) return 'IDLE';
  const key = String(a.status || 'idle').toLowerCase();
  return AGENT_STATUS_LABEL[key] || key.toUpperCase();
}
function alertSig(alerts, limit) {
  return `${alerts.length}|${limit}|` + alerts.map((a) => `${a.id || ''}:${a.code}:${a.severity}:${a.since ?? ''}`).join(',');
}
function sortedAlerts(alerts, limit = 3) {
  const rank = { crit: 0, warn: 1, info: 2 };
  return [...(alerts || [])]
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || (b.since ?? 0) - (a.since ?? 0))
    .slice(0, limit);
}
function renderAlertList(el, alerts, limit = 3, emptyText = 'No active alerts for this scope.') {
  if (!el) return;
  const list = Array.isArray(alerts) ? alerts : [];
  const sig = alertSig(list, limit);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  const top = sortedAlerts(list, limit);
  if (!top.length) { el.innerHTML = `<p class="insp-note">${esc(emptyText)}</p>`; return; }
  el.innerHTML = top.map((a) => `<div class="alert-row is-${esc(a.severity || 'info')}"><span class="alert-code">${esc(a.code || 'ALERT')}</span><span class="alert-msg">${esc(a.message || '')}</span></div>`).join('')
    + (list.length > limit ? `<p class="insp-note">+${list.length - limit} more active alert${list.length - limit === 1 ? '' : 's'}.</p>` : '');
}

// ------------------------------------------------------------------ data accessors (real Orbital Foundry API / snapshot)
const order = () => state.data?.room_order || ['discovery', 'build', 'launch'];
const room = (bay) => state.data?.rooms?.[bay] || null;
const roomsList = () => order().map(room).filter(Boolean);
const totalTokens = () => {
  const g = state.data?.monitor?.tokens?.global || {};
  return (g.input_tokens || 0) + (g.output_tokens || 0) + (g.reasoning_tokens || 0);
};
const gates = () => state.data?.monitor?.gates || [];
const pendingGate = () => gates().find((g) => g.status === 'pending') || null;
const totalSeats = () => roomsList().reduce((n, r) => n + (r.members?.length || r.operators_total || 0), 0);
const totalAvailable = () => roomsList().reduce((n, r) => n + (r.operators_available || 0), 0);
const totalWorking = () => roomsList().reduce((n, r) => n + (r.members || []).filter((m) => m.working).length, 0);

// ------------------------------------------------------------------ data loading
async function fetchJson(url, timeout = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('json')) throw new Error(`${url} → not JSON`);
  return res.json();
}

async function loadData() {
  try {
    const roomsRes = await fetchJson('/api/rooms', 1600);
    const mon = await fetchJson('/api/monitor', 1600);
    const keys = ['discovery', 'build', 'launch'];
    const states = {};
    await Promise.all(keys.map(async (key) => {
      states[key] = normalizeLiveRoom(await fetchJson('/api/state?room=' + encodeURIComponent(key), 1600), key);
    }));
    void roomsRes;
    return {
      mode: 'live', schema: 'foundry-city-live/2', source: 'local Orbital Foundry API via dev proxy',
      generated_at: mon.generated_at || new Date().toISOString(), fetched_at: new Date().toISOString(),
      room_order: keys, rooms: states,
      monitor: {
        tokens: mon.tokens || null, gates: mon.gates?.gates || [], pending_gates: mon.pending_gates || [],
        doctor: { ok: mon.doctor?.ok ?? null, issues: mon.doctor?.issues || [] }, health: mon.health || null,
        alerts: mon.alerts || [], protocol: mon.protocol || null, trace: mon.trace || null,
      },
    };
  } catch (err) {
    console.warn('[foundry-city] live API unavailable — loading real snapshot:', err.message);
    try {
      const snap = await fetchJson('/data/foundry-snapshot.json', 6000);
      snap.mode = 'snapshot';
      return snap;
    } catch (snapErr) {
      console.warn('[foundry-city] snapshot unavailable — city ops sim only (fleet offline):', snapErr.message);
      return {
        schema: 'foundry-city-offline/2', mode: 'offline',
        source: 'FLEET OFFLINE · no local API · no baked snapshot',
        generated_at: null, fetched_at: null, room_order: [], rooms: {},
        monitor: { tokens: null, gates: [], pending_gates: [], certificates: [], missions: [], doctor: { ok: null, issues: [] }, health: null, alerts: [], protocol: null, trace: null },
      };
    }
  }
}

// ------------------------------------------------------------------ loading UI
function setLoading(pct, step, sub) {
  if (dom.loadingFill) dom.loadingFill.style.width = `${pct}%`;
  if (dom.loadingPct) dom.loadingPct.textContent = `${Math.round(pct)}%`;
  if (dom.loadingStep) dom.loadingStep.textContent = step;
  if (sub && dom.loadingSub) dom.loadingSub.textContent = sub;
}

// ------------------------------------------------------------------ crew definitions helpers
function findDef(key) {
  const list = state.crewDefs || [];
  const k = normKey(key);
  if (!k) return null;
  return list.find((d) => normKey(d.id) === k || normKey(d.name) === k)
    || list.find((d) => {
      const n = normKey(d.name);
      return n && (n.includes(k) || k.includes(n) || n.split(/(?=[A-Z])/).some((part) => normKey(part) === k));
    })
    || list.find((d) => normKey(d.id).split('').length > 0 && (k.includes(normKey(d.id)) || normKey(d.id).includes(k)))
    || null;
}

function crewRecordFor(defId) {
  return state.crew.find((c) => c.crewDef?.id === defId) || null;
}

function blockForAgent(defId) {
  return state.blocks.find((b) => b.ownerDef?.id === defId) || null;
}

function buildBlocks() {
  const sectors = Array.isArray(state.manifest?.sectors) ? state.manifest.sectors : [];
  const blocks = sectors.filter((s) => s && s.id && s.id !== 'city' && s.id !== 'hub');
  blocks.sort((a, b) => {
    const ia = BLOCK_ORDER.indexOf(a.id); const ib = BLOCK_ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const b of blocks) {
    b.parts = state.villageParts.filter((p) => p.sector === b.id);
    const ownerKey = typeof b.owner_agent === 'string' ? b.owner_agent : (b.owner_agent?.id || b.owner_agent?.name);
    b.ownerDef = findDef(ownerKey) || null;
    b.ownerName = b.ownerDef?.name || (typeof b.owner_agent === 'string' ? b.owner_agent : b.owner_agent?.name) || '—';
    b.ownerRole = b.ownerDef?.role || (b.owner_agent && typeof b.owner_agent === 'object' ? b.owner_agent.role : '') || '';
  }
  state.blocks = blocks;
  for (const a of state.agents) {
    a.homeBlock = blockForAgent(a.id)?.id || null;
  }
}

// ------------------------------------------------------------------ scene setup
function cameraFovFor(aspect) {
  return aspect < 0.85 ? 46 : 35;
}

function homePose() {
  const aspect = camera?.aspect || (window.innerWidth / window.innerHeight);
  if (aspect < 0.85) {
    return { pos: new THREE.Vector3(7.5, 23.5, 82.5), target: new THREE.Vector3(0.0, 1.2, 0.0) };
  }
  if (aspect < 1.35) {
    return { pos: new THREE.Vector3(10.5, 25.0, 68.0), target: new THREE.Vector3(0.0, 1.5, 0.0) };
  }
  return { pos: RIG_HOME_POS.clone(), target: RIG_HOME_TARGET.clone() };
}

function initScene() {
  renderer = new THREE.WebGLRenderer({ canvas: dom.canvas, antialias: true, powerPreference: 'high-performance', alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.info.autoReset = false; // Gate C: sum draw calls across composer passes per frame, reset once at frame start
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x03040a);

  camera = new THREE.PerspectiveCamera(cameraFovFor(window.innerWidth / window.innerHeight), window.innerWidth / window.innerHeight, 0.1, 1400);
  const pose = homePose();
  camera.position.copy(pose.pos);

  controls = new OrbitControls(camera, dom.canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.target.copy(pose.target);
  controls.minDistance = 4;
  controls.maxDistance = 130;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.zoomSpeed = 0.82;
  controls.rotateSpeed = 0.62;
  controls.panSpeed = 0.7;
  controls.update();
  controls.addEventListener('start', () => {
    if (state.focusTween) state.focusTween.kill();
  });

  // studio PBR reflections, kept restrained so space stays deep
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  const envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.3;
  pmrem.dispose();

  // V4.1 light rig — intensities/colours are themed by applyStageTheme (OPS PLATE / DARK FOUNDRY)
  const hemi = new THREE.HemisphereLight(0x9fb0bd, 0x0d1216, 0.62);
  const ambient = new THREE.AmbientLight(0x5d6975, 0.24);
  scene.add(hemi, ambient);

  const key = new THREE.DirectionalLight(0xffead2, 2.15);
  key.position.set(-14.0, 24.0, 16.0);
  key.target.position.set(0, 2.2, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 110;
  key.shadow.camera.left = -24;
  key.shadow.camera.right = 24;
  key.shadow.camera.top = 24;
  key.shadow.camera.bottom = -22;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 3;
  // Gate C perf: the sun and the rig are static; freeze the 2048 shadow map instead of
  // redrawing every caster through the shadow pass on every frame. Theme/stage changes
  // request one refresh via applyStageTheme.
  key.shadow.autoUpdate = false;
  key.shadow.needsUpdate = true;
  scene.add(key, key.target);

  const fill = new THREE.DirectionalLight(0xa8bccc, 0.58);
  fill.position.set(14.0, 8.0, 12.0);
  fill.target.position.set(0, 1.4, 0);
  scene.add(fill, fill.target);

  const rim = new THREE.DirectionalLight(0xc0d1dc, 0.72);
  rim.position.set(1.5, 10.0, -18.0);
  rim.target.position.set(0, 2.0, 0);
  scene.add(rim, rim.target);

  const cityWestFill = new THREE.DirectionalLight(0xcbd6de, 0.4);
  cityWestFill.position.set(-16.0, 8.0, 14.0);
  cityWestFill.target.position.set(-7.0, 1.2, 2.0);
  scene.add(cityWestFill, cityWestFill.target);

  const crewFill = new THREE.DirectionalLight(0xdce7f2, 0.45);
  crewFill.position.set(1.0, 5.0, 14.0);
  crewFill.target.position.set(0.0, 1.2, 2.5);
  scene.add(crewFill, crewFill.target);
  state.stageLights = { hemi, ambient, key, fill, rim, west: cityWestFill, crew: crewFill };

  // V4.1: selection is a machined deck collar on the stage, never a red Box3Helper cage.
  selectionBox = null;

  // post-processing: restrained bloom + light depth of field + output pass
  composer = new EffectComposer(renderer);
  composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  composer.setSize(window.innerWidth, window.innerHeight);
  const renderPass = new RenderPass(scene, camera);
  bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.24, 0.44, 0.88);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  window.addEventListener('resize', onResize);

  // planet VELA-9 + Milky Way + stars + world clock
  try {
    state.space = createSpace({
      scene, camera, renderer,
      reducedMotion: state.reduced,
      seed: 9,
      quality: window.innerWidth < 900 ? 'low' : 'high',
    });
    // V3 Phase B art fix: crown skirt bridging the ring-city terraces down to the R=20 VELA-9 planet surface.
    if (!scene.getObjectByName('city-crown-skirt')) {
      const skirtGeo = new THREE.CylinderGeometry(16.04, 16.18, 2.8, 96, 1, true);
      const skirtMat = new THREE.MeshStandardMaterial({ color: 0x141920, roughness: 0.96, metalness: 0.08, side: THREE.DoubleSide });
      const skirt = new THREE.Mesh(skirtGeo, skirtMat);
      skirt.name = 'city-crown-skirt';
      skirt.position.set(0, -6.65, 0);
      skirt.receiveShadow = true;
      scene.add(skirt);
    }
    if (state.space?.group && !state.space.group.parent) scene.add(state.space.group);
  } catch (err) {
    state.space = null;
    console.error('[foundry-city] space init failed', err);
  }
}

function onResize() {
  if (!renderer) return;
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.fov = cameraFovFor(camera.aspect);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  if (bloomPass) bloomPass.resolution.set(w, h);
  syncSkyResponsive();
}

// On phones the in-world sky board would be miniature/occluded; the Sky Ops mobile button opens
// the same console (DOM mirror) instead. Desktop keeps the in-world raycast board.
function syncSkyResponsive() {
  const mobile = window.innerWidth < 900;
  if (state.skyMobileHidden === mobile) return;
  state.skyMobileHidden = mobile;
  try { state.skyboard?.setVisible?.(mobile ? false : state.skyVisible !== false); } catch (err) { warnOnce('skyboard-visible', 'sky board responsive visibility failed', err); }
}

// ------------------------------------------------------------------ model load + parts
async function loadModel() {
  const draco = new DRACOLoader();
  draco.setDecoderPath('/draco/');
  draco.preload();
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);

  const metaParts = Array.isArray(state.manifest?.parts) ? state.manifest.parts : [];
  if (!metaParts.length) throw new Error('city manifest has no parts');
  const crewLabel = `${state.crewTotal || 6} crew`;
  const partsLabel = `${metaParts.length} city parts`;
  const gltf = await new Promise((resolve, reject) => {
    loader.load('/models/foundry-city.glb', resolve, (evt) => {
      if (evt.total) {
        const frac = Math.min(1, evt.loaded / evt.total);
        setLoading(28 + frac * 52, 'DECODING GLB / DRACO', `Streaming ${Math.round(evt.loaded / 1024)} KB of ${Math.round(evt.total / 1024)} KB · ${partsLabel} + ${crewLabel}`);
      } else {
        setLoading(58, 'DECODING GLB / DRACO', `Decoding mesh buffers · ${partsLabel} + ${crewLabel}`);
      }
    }, reject);
  });

  setLoading(84, 'SCENE ASSEMBLY', `Wiring ${partsLabel}, sector ports, devices and flow edges…`);
  model3d = gltf.scene;
  model3d.updateMatrixWorld(true);
  scene.add(model3d);

  // Each manifest part is one glTF node; multi-material nodes load as Groups. Bind the GROUP.
  const groupsByName = new Map();
  const meshByAnyName = new Map();
  model3d.traverse((o) => {
    if (o.isMesh) {
      meshByAnyName.set(o.name, o);
      meshByAnyName.set(o.name.replace(/_\d+$/, ''), o);
      if (o.parent && o.parent !== model3d && o.parent.name) meshByAnyName.set(o.parent.name, o);
    } else if (o.name) {
      groupsByName.set(o.name, o);
    }
  });

  const parts = metaParts.map((meta, index) => {
    const direct = groupsByName.get(meta.name);
    const loose = meshByAnyName.get(meta.name);
    const obj = direct || (loose?.parent?.name === meta.name ? loose.parent : loose);
    if (!obj) throw new Error(`GLB is missing manifest node: ${meta.name}`);
    const meshes = [];
    obj.traverse((child) => {
      if (!child.isMesh) return;
      meshes.push(child);
      child.castShadow = true;
      child.receiveShadow = true;
      child.userData.partName = meta.name;
      child.userData.partIndex = index;
      if (Array.isArray(child.material)) child.material = child.material.map((m) => m.clone());
      else if (child.material) child.material = child.material.clone();
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of list) {
        if (!m) continue;
        if ('envMapIntensity' in m) m.envMapIntensity = 0.6;
        if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      }
    });
    obj.userData.partName = meta.name;
    obj.userData.partIndex = index;
    const materials = [];
    const seen = new Set();
    for (const mesh of meshes) {
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) { if (m && !seen.has(m.uuid)) { seen.add(m.uuid); materials.push(m); } }
    }
    const original = obj.position.clone();
    const explodeOffset = new THREE.Vector3().fromArray(meta.explodeOffset || [0, 0, 0]);
    const exploded = new THREE.Vector3().fromArray(meta.exploded || meta.original || [0, 0, 0]);
    return { ...meta, index, obj, meshes, materials, original, explodeOffset, exploded };
  });
  state.villageParts = parts;
  state.partByName = new Map(parts.map((p) => [p.name, p]));
  state.parts = [...parts];
  setupEmissivePulse();
  setLoading(94, 'CALIBRATING CITY', 'Framing the six stations on ANVIL WORKS and wiring city ops…');
}

// Red emissive strips/beacons breathe on the shared clock. Stage ambience only — no fake telemetry.
function setupEmissivePulse() {
  state.pulse = [];
  for (const p of state.villageParts) {
    for (const m of p.materials) {
      if (!m || !m.emissive || typeof m.emissive.getHex !== 'function') continue;
      if (!m.emissive.getHex()) continue;
      const base = typeof m.emissiveIntensity === 'number' ? m.emissiveIntensity : 1;
      const tag = `${p.name} ${p.role || ''}`;
      const core = /core|reactor/i.test(tag);
      const gate = /gate|beacon|alert/i.test(tag);
      state.pulse.push({
        m, base,
        amp: core ? 0.16 : gate ? 0.14 : 0.08,
        speed: core ? 1.05 : gate ? 1.6 : 1.15,
        phase: state.pulse.length * 0.7,
      });
    }
  }
}

// ------------------------------------------------------------------ V4.1 ANVIL WORKS stage + themes + isolate
const GLB_MATERIAL_LOOK = {
  M_Basalt: ['lo', null, 0], M_DarkMetal: ['steelLo', null, 0], M_DishSteel: ['steelHi', null, 0],
  M_Glass: ['coldLo', null, 0], M_Graphite: ['mid', null, 0], M_Hazard: ['hazard', null, 0],
  M_Pad: ['lo2', null, 0], M_RedArmor: ['hi', null, 0], M_Rim: ['steel', null, 0],
  M_Rubber: ['steelLo', null, 0], M_Steel: ['steelHi', null, 0], M_SteelDark: ['steel', null, 0],
  M_Tile: ['lo2', null, 0],
  M_Emissive_Amber: ['hazard', 'hazard', 0.55], M_Emissive_Cool: ['cold', 'cold', 0.35],
  M_Emissive_Red: ['hazard', 'hazardLo', 0.34], M_Emissive_RedHot: ['hazard', 'hazard', 0.42],
  M_Emissive_Teal: ['cold', 'cold', 0.32],
};

function mixHexTo(hex, targetHex, t) {
  const a = parseInt(String(hex).replace('#', ''), 16), b = parseInt(String(targetHex).replace('#', ''), 16);
  const ch = (sh) => Math.round((((a >> sh) & 255) + ((((b >> sh) & 255) - ((a >> sh) & 255)) * t))).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

function initPartLookRecords() {
  for (const p of state.villageParts) {
    for (const m of p.materials) {
      if (!m || m.userData.v41Base) continue;
      const entry = GLB_MATERIAL_LOOK[m.name] || ['mid', null, 0];
      const baseIntensity = entry[2] || (m.emissive && m.emissive.getHex() ? (typeof m.emissiveIntensity === 'number' ? m.emissiveIntensity : 1) : 0);
      m.userData.v41Base = { colorKey: entry[0], emissiveKey: entry[1], baseIntensity, hasEmissive: !!entry[1] || !!(m.emissive && m.emissive.getHex()) };
      m.userData.v41PulseBase = baseIntensity;
    }
  }
}

function applyPartLook() {
  const stage = state.stage;
  if (!stage) return;
  const tk = stage.tokens();
  const sel = state.selectedBlockId;
  const dimMix = state.stageTheme === 'light' ? 0.54 : 0.5;
  for (const p of state.villageParts) {
    if (p.sector === 'city') { p.obj.visible = false; continue; }
    const dim = !!(state.isolate && sel && p.sector !== sel);
    for (const m of p.materials) {
      const rec = m?.userData?.v41Base; if (!rec) continue;
      const baseColor = tk[rec.colorKey] || tk.mid;
      m.color.set(dim ? mixHexTo(baseColor, tk.lo2, dimMix) : baseColor);
      if (m.emissive) {
        if (rec.hasEmissive) {
          const em = tk[rec.emissiveKey || 'accent'] || tk.accent;
          m.emissive.set(dim ? mixHexTo(em, tk.lo2, 0.52) : em);
        } else m.emissive.set('#000000');
      }
      m.userData.v41PulseBase = rec.hasEmissive ? rec.baseIntensity * (dim ? 0.5 : 1) : 0;
      if (!rec.hasEmissive) m.emissiveIntensity = 0;
    }
  }
}

function applyStageTheme(name) {
  const key = name === 'light' ? 'light' : 'dark';
  state.stageTheme = key;
  const stage = state.stage;
  const tk = stage ? stage.setTheme(key) : (key === 'light' ? LIGHT_TOKENS : DARK_TOKENS);
  if (scene) scene.background = new THREE.Color(tk.bg);
  if (scene) scene.environmentIntensity = key === 'light' ? 0.26 : 0.22;
  if (renderer) {
    renderer.toneMappingExposure = key === 'light' ? 0.9 : 1.16;
    renderer.shadowMap.needsUpdate = true;
  }
  const L = state.stageLights || {};
  const setL = (l, color, intensity) => { if (!l) return; l.color.set(color); l.intensity = intensity; };
  if (key === 'light') {
    setL(L.hemi, '#fff8ec', 0.72); if (L.hemi) { L.hemi.groundColor.set('#9f9585'); }
    setL(L.ambient, '#fff7eb', 0.24);
    setL(L.key, '#fff1dd', 1.32); setL(L.fill, '#eef3f6', 0.34); setL(L.rim, '#f3ede2', 0.3);
    setL(L.west, '#f4efe4', 0.22); setL(L.crew, '#fff8ea', 0.22);
  } else {
    setL(L.hemi, '#c0ced9', 1.0); if (L.hemi) { L.hemi.groundColor.set('#222b32'); }
    setL(L.ambient, '#82909b', 0.4);
    setL(L.key, '#ffead2', 1.8); setL(L.fill, '#b9cbd8', 0.86); setL(L.rim, '#c0d1dc', 0.68);
    setL(L.west, '#cbd6de', 0.5); setL(L.crew, '#dce7f2', 0.54);
  }
  if (state.stageLights?.key) state.stageLights.key.shadow.needsUpdate = true;
  if (bloomPass) {
    bloomPass.strength = key === 'light' ? 0.07 : 0.14;
    bloomPass.threshold = key === 'light' ? 0.95 : 0.9;
    bloomPass.radius = 0.36;
  }
  // CSS custom properties: the same semantic slots feed the shell in both themes.
  const root = document.documentElement;
  root.dataset.theme = key;
  const toRgb = (hex) => { const n = parseInt(hex.replace('#', ''), 16); return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`; };
  const css = root.style;
  css.setProperty('--ink', tk.bg); css.setProperty('--ink-2', tk.paper);
  css.setProperty('--panel', `rgba(${toRgb(tk.panel)}, ${key === 'light' ? 0.93 : 0.9})`);
  css.setProperty('--panel-2', `rgba(${toRgb(tk.panelDeep)}, ${key === 'light' ? 0.9 : 0.82})`);
  css.setProperty('--line', `rgba(${toRgb(tk.ink)}, ${key === 'light' ? 0.16 : 0.14})`);
  css.setProperty('--line-strong', `rgba(${toRgb(tk.ink)}, ${key === 'light' ? 0.3 : 0.26})`);
  css.setProperty('--text', tk.ink); css.setProperty('--muted', tk.mute); css.setProperty('--dim', tk.mute);
  css.setProperty('--red', tk.accent); css.setProperty('--red-2', tk.accentHi);
  css.setProperty('--amber', tk.hazard); css.setProperty('--teal', tk.cold); css.setProperty('--steel', tk.steelHi);
  css.setProperty('--v41-live', tk.live || tk.cold || '#6fd8d6');
  css.setProperty('--v41-bg', tk.bg); css.setProperty('--v41-face', tk.face); css.setProperty('--v41-lo', tk.lo); css.setProperty('--v41-mid', tk.mid); css.setProperty('--v41-select', tk.select); css.setProperty('--v41-accent', tk.accent); css.setProperty('--v41-accent-hi', tk.accentHi);
  css.setProperty('--v41-glow', key === 'light' ? '0.12' : '0.24');
  applyPartLook();
  syncIsolateButton();
}

function initAnvilStage() {
  if (state.stage || !state.model) return;
  try {
    if (state.space?.group) state.space.group.visible = false;
    const skirt = scene?.getObjectByName?.('city-crown-skirt'); if (skirt) skirt.visible = false;
    state.stage = createAnvilStage({
      scene, model: state.model, parts: state.villageParts,
      theme: state.stageTheme, reducedMotion: state.reduced,
    });
    initPartLookRecords();
    applyStageTheme(state.stageTheme);
    syncStageSelection();
  } catch (err) {
    console.error('[foundry-city] ANVIL WORKS stage init failed', err);
    state.stage = null;
  }
}

function syncStageSelection() {
  if (!state.stage) return;
  state.stage.setIsolate(state.isolate);
  state.stage.setSelection(state.selectedBlockId || null);
  applyPartLook();
  syncIsolateButton();
}

function syncIsolateButton() {
  const btn = dom.inspectorBody?.querySelector?.('[data-isolate-btn]');
  if (!btn) return;
  btn.classList.toggle('is-active', !!state.isolate);
  btn.setAttribute('aria-pressed', state.isolate ? 'true' : 'false');
  btn.textContent = state.isolate ? 'ISOLATE ON · I' : 'ISOLATE · SOLID DIM · I';
  const arm = $('#app'); if (arm) arm.classList.toggle('is-isolate', !!state.isolate);
  const plate = dom.selectionPlate;
  if (plate) {
    const id = state.selectedBlockId;
    const mb = id ? blockState(id) : null;
    if (!id || !mb || !state.stage) plate.hidden = true;
    else {
      plate.hidden = false;
      const b = state.blocks.find((x) => x.id === id);
      setText(dom.selectionPlateName, mb.label || b?.label || id);
      const svc = mb.service?.active ? ` · SERVICE ${mb.service.stage}/${mb.service.maxStage}` : '';
      setText(dom.selectionPlateSub, `${state.isolate ? 'ISOLATED · SOLID DIM' : 'SELECTED · COLLAR'}${svc}`);
    }
  }
}

function toggleIsolate(force) {
  const next = force === undefined ? !state.isolate : !!force;
  if (next && !state.selectedBlockId) {
    const blk = state.blocks.find((b) => b.id === 'fab') || state.blocks[0];
    if (blk) selectBlock(blk.id, { focus: false });
  }
  state.isolate = next;
  syncStageSelection();
  renderInspector();
  refreshLiveUi(true);
  return state.isolate;
}

// ------------------------------------------------------------------ city modules (devices + flow; model already exists)
function initCityModules() {
  if (!state.model) return;
  // Gate B default: the old in-world sky board and cyan flow overlay are not part of the
  // matte ANVIL WORKS plate (Gate C replaces the truth layer). Buttons/palette still toggle them.
  state.flowVisible = false;
  state.skyVisible = false;
  initAnvilStage();
  if (!state.devices) {
    try {
      state.devices = createCityDevices({ THREE, model: state.model, parts: state.villageParts, reducedMotion: state.reduced });
    } catch (err) {
      console.error('[foundry-city] devices init failed', err);
      state.devices = null;
    }
  }
  if (!state.flow) {
    try {
      state.flow = createFlowNetwork({
        scene, THREE, manifest: state.manifest, model: state.model, reducedMotion: state.reduced,
        onSelectEdge: handleFlowEdgeSelect,
      });
      if (state.flow?.group && !state.flow.group.parent) scene.add(state.flow.group);
      try { state.flow?.setVisible?.(false); } catch { /* noop */ }
      state.flowVisible = false;
    } catch (err) {
      console.error('[foundry-city] flow init failed', err);
      state.flow = null;
      state.flowVisible = false;
    }
  }
  if (!state.skyboard) {
    try {
      state.skyboard = createSkyBoard({
        THREE, scene, camera, model: state.model, realops: state.realops,
        reducedMotion: state.reduced,
        flow: state.flow, getFlowVisible: () => state.flowVisible,
        onOpenConsole: (tab = 'city', opts = {}) => openSkyConsole(tab, opts),
      });
      if (state.skyboard?.group && !state.skyboard.group.parent) scene.add(state.skyboard.group);
      try { state.skyboard?.setVisible?.(false); } catch { /* noop */ }
      state.skyMobileHidden = null;
      syncSkyResponsive();
      try { state.skyboard?.setMode?.(state.skyMode || 'city'); } catch { /* noop */ }
      try { state.skyboard?.setOpsTab?.(state.realops?.state?.opsTab || 'overview'); } catch { /* noop */ }
      syncSkyboardSelection();
    } catch (err) {
      console.error('[foundry-city] sky board init failed', err);
      state.skyboard = null;
    }
  }
  if (!state.skyConsole) {
    try {
      state.skyConsole = createOpsConsole({
        realops: state.realops,
        getModel: () => state.model,
        actions: skyConsoleActions(),
        onClose: () => syncConsoleButtons(),
        onOpenPalette: () => openPalette(),
        onCityBlock: (id) => { closeSkyConsole(); selectBlock(id); },
      });
    } catch (err) {
      console.warn('[foundry-city] ops console init failed', err);
      state.skyConsole = null;
    }
  }
}

// ------------------------------------------------------------------ Phase D: real ops live layer
function onRealOpsChange() {
  const ro = state.realops;
  if (!ro) return;
  try {
    const view = ro.getView();
    if (view) state.data = view;
  } catch (err) {
    warnOnce('realops-view', 'real ops view failed', err);
    return;
  }
  if (state.live) { try { state.live.refresh(); } catch (err) { warnOnce('live-refresh', 'live layer refresh failed', err); } }
  try { updateChrome(); } catch (err) { warnOnce('chrome-realops', 'chrome update failed', err); }
  try { updateFleetPanel(); } catch (err) { warnOnce('fleet-panel', 'fleet rail refresh failed', err); }
  if (state.inspectorKey === 'overview' || state.inspectorKey === '') {
    try { refreshOverviewRealSection(); } catch (err) { warnOnce('ov-real', 'overview real refresh failed', err); }
  } else if (String(state.inspectorKey).startsWith('fleet-')) {
    try { refreshFleetInspector(); } catch (err) { warnOnce('fleet-insp', 'fleet inspector refresh failed', err); }
  }
  const opsTab = ro.state?.opsTab || 'overview';
  if (opsTab !== state.lastSkyOpsTab) {
    state.lastSkyOpsTab = opsTab;
    try { state.skyboard?.setOpsTab?.(opsTab); } catch (err) { warnOnce('skyboard-opstab', 'sky board ops tab failed', err); }
  }
  try { state.skyboard?.redraw?.(); } catch (err) { warnOnce('skyboard-redraw', 'sky board redraw failed', err); }
  if (state.skyConsole?.isOpen?.()) {
    try { state.skyConsole.update(); } catch (err) { warnOnce('sky-console-update', 'sky console update failed', err); }
  }
}

function initRealOps(initial) {
  if (state.realops) return state.realops;
  try {
    state.realops = createRealOps({ initial });
    state.realopsUnsub = state.realops.subscribe(onRealOpsChange);
    state.realops.start();
    // Initial controller state already carries the boot data; one live refresh enriches
    // rooms/monitor (certificates, guardrails, gantt) right away when the API answers.
    if (state.realops.state?.mode === 'live') {
      Promise.resolve(state.realops.refresh()).catch(() => {});
    }
    try { state.data = state.realops.getView(); } catch { /* keep boot data */ }
  } catch (err) {
    console.warn('[foundry-city] real ops init failed', err);
    state.realops = null;
  }
  return state.realops;
}

// ------------------------------------------------------------------ Phase D: sky board + console helpers
function serviceBlockIdNow() {
  const st = modelState();
  if (!st?.blocks) return null;
  if (state.selectedBlockId && st.blocks[state.selectedBlockId]?.service?.active) return state.selectedBlockId;
  return BLOCK_ORDER.find((id) => st.blocks[id]?.service?.active) || null;
}

function syncSkyboardSelection() {
  const sb = state.skyboard;
  if (!sb || typeof sb.setSelection !== 'function') return;
  try {
    sb.setSelection({
      blockId: state.selectedBlockId,
      agentId: state.selectedAgentId,
      edgeId: state.selectedEdge,
      serviceBlockId: serviceBlockIdNow(),
    });
  } catch (err) {
    warnOnce('skyboard-selection', 'sky board selection failed', err);
  }
}

function syncConsoleButtons() {
  const open = !!state.skyConsole?.isOpen?.();
  for (const el of [dom.btnSky, dom.btnSkyMobile]) {
    if (!el) continue;
    el.classList.toggle('is-on', open);
    el.setAttribute('aria-pressed', open ? 'true' : 'false');
  }
}

function setSkyMode(mode) {
  const m = mode === 'real' ? 'real' : 'city';
  state.skyMode = m;
  try { state.skyboard?.setMode?.(m); } catch (err) { warnOnce('skyboard-mode', 'sky board mode failed', err); }
  if (m === 'real') {
    try { state.skyboard?.setOpsTab?.(state.realops?.state?.opsTab || 'overview'); } catch { /* noop */ }
  }
  return m;
}

function toggleSkyVisible(force) {
  const want = typeof force === 'boolean' ? force : !state.skyVisible;
  state.skyVisible = want;
  try { state.skyboard?.setVisible?.(want); } catch (err) { warnOnce('skyboard-visible', 'sky board visible failed', err); }
  return state.skyVisible;
}

function openSkyConsole(tab = 'city', opts = {}) {
  const c = state.skyConsole;
  if (!c || typeof c.open !== 'function') return false;
  const which = tab === 'real' ? 'real' : 'city';
  try {
    c.open(which, opts || {});
    c.update?.();
    syncConsoleButtons();
    return true;
  } catch (err) {
    warnOnce('sky-console-open', 'open sky console failed', err);
    return false;
  }
}

function closeSkyConsole() {
  try { state.skyConsole?.close?.(); } catch (err) { warnOnce('sky-console-close', 'close sky console failed', err); }
  syncConsoleButtons();
}

function skyConsoleActions() {
  const act = (name) => (...args) => {
    const r = modelCall(name, ...args);
    refreshAfterAction();
    return r;
  };
  return {
    holdAgent: act('holdAgent'), resumeAgent: act('resumeAgent'), dispatchAgent: act('dispatchAgent'), recallAgent: act('recallAgent'),
    setBlockMode: act('setBlockMode'), startService: act('startService'), advanceService: act('advanceService'), closeService: act('closeService'),
    setPipelineRunning: act('setPipelineRunning'),
    togglePipeline: () => { const r = togglePipeline(); refreshAfterAction(); return r; },
    toggleFlow: () => { const r = toggleFlow(); refreshAfterAction(); return r; },
    toggleSky: () => toggleSkyVisible(),
    setSkyMode,
    selectBlock: (id, opts) => { selectBlock(id, opts); return true; },
    selectAgent: (id, opts) => { selectAgent(id, opts); return true; },
    focusBlock: (id) => { focusBlock(id); return true; },
    focusAgent: (id) => { focusAgent(id); return true; },
    clearSelection: () => { clearSelection(); return true; },
    goHome: () => { goHome(); return true; },
    openPalette: () => openPalette(),
    openConsole: (tab = 'city', opts = {}) => openSkyConsole(tab, opts),
    closeConsole: () => { closeSkyConsole(); return true; },
    refreshRealOps: () => { try { state.realops?.refresh?.(); } catch { /* noop */ } return true; },
    setOpsTab: (tab) => { try { state.realops?.setOpsTab?.(tab); } catch { /* noop */ } return true; },
    setReplayMode: (mode) => { try { state.realops?.setReplayMode?.(mode); } catch { /* noop */ } return true; },
    setReplayRange: (range) => { try { state.realops?.setReplayRange?.(range); } catch { /* noop */ } return true; },
    loadReplay: (range) => { try { state.realops?.loadReplay?.(range); } catch { /* noop */ } return true; },
    toggleReplayPlaying: () => { try { return state.realops?.toggleReplayPlaying?.(); } catch { return false; } },
    setReplaySpeed: (n) => { try { state.realops?.setReplaySpeed?.(n); } catch { /* noop */ } return true; },
    setReplayPlayhead: (t) => { try { state.realops?.setReplayPlayhead?.(t); } catch { /* noop */ } return true; },
    refresh: () => { refreshAfterAction(); return true; },
  };
}

function refreshAfterAction() {
  try { refreshLiveUi(true); } catch (err) { warnOnce('refresh-ui', 'ui refresh failed', err); }
  syncSkyboardSelection();
  try { state.skyboard?.redraw?.(); } catch (err) { warnOnce('skyboard-redraw', 'sky board redraw failed', err); }
  try {
    if (state.skyConsole?.isOpen?.()) state.skyConsole.update();
  } catch (err) { warnOnce('sky-console-update', 'sky console update failed', err); }
}

// Single handler for every sky-board region (in-world raycast hit -> real app state change).
function handleSkyRegion(hit) {
  const id = typeof hit === 'string' ? hit : String(hit?.regionId || hit?.region?.id || '');
  if (!id) return false;
  state.lastSkyRegion = id;
  if (id === 'tab-city') { setSkyMode('city'); return true; }
  if (id === 'tab-real') { setSkyMode('real'); return true; }
  if (id.startsWith('block-')) {
    const bid = id.slice('block-'.length);
    if (!state.blocks.some((b) => b.id === bid)) return false;
    selectBlock(bid, { focus: true });
    return true;
  }
  if (id.startsWith('agent-')) {
    const aid = id.slice('agent-'.length);
    selectAgent(aid, { focus: true });
    return true;
  }
  if (id === 'btn-sky-pipeline') { togglePipeline(); return true; }
  if (id === 'btn-sky-flow') { toggleFlow(); return true; }
  if (id === 'btn-sky-console' || id === 'btn-open-city-console') { openSkyConsole('city'); return true; }
  if (id === 'btn-open-real-console') { openSkyConsole('real'); return true; }
  if (id.startsWith('real-tab-')) {
    const tab = id.slice('real-tab-'.length);
    try { state.realops?.setOpsTab?.(tab); } catch (err) { warnOnce('realops-tab', 'setOpsTab failed', err); }
    openSkyConsole('real', { opsTab: tab });
    return true;
  }
  if (id === 'real-mode-live' || id === 'real-mode-archive') {
    const mode = id === 'real-mode-archive' ? 'archive' : 'live';
    try { state.realops?.setReplayMode?.(mode); } catch (err) { warnOnce('realops-replay', 'setReplayMode failed', err); }
    try { state.realops?.state?.replayMode && state.skyboard?.redraw?.(); } catch { /* noop */ }
    return true;
  }
  if (id === 'real-replay-toggle') {
    try { state.realops?.toggleReplayPlaying?.(); } catch (err) { warnOnce('realops-replay', 'toggleReplayPlaying failed', err); }
    try { state.skyboard?.redraw?.(); } catch { /* noop */ }
    return true;
  }
  if (id === 'real-refresh') {
    try { state.realops?.refresh?.(); } catch (err) { warnOnce('realops-refresh', 'refresh failed', err); }
    return true;
  }
  return false;
}

function pickSkyAt(clientX, clientY) {
  const sb = state.skyboard;
  if (!sb || typeof sb.pick !== 'function') return null;
  try { if (typeof sb.isVisible === 'function' && !sb.isVisible()) return null; } catch { /* assume visible */ }
  setRay(clientX, clientY);
  try {
    const hit = sb.pick(raycaster);
    if (!hit) return null;
    const regionId = typeof hit === 'string' ? hit : (hit.regionId || hit.region?.id || null);
    if (!regionId) return null;
    return typeof hit === 'string' ? { regionId } : hit;
  } catch (err) {
    warnOnce('skyboard-pick', 'sky board pick failed', err);
    return null;
  }
}

function skyRegionLabel(hit) {
  const region = hit?.region || null;
  if (region) {
    if (region.label) return region.label;
    if (region.title) return region.title;
  }
  return String(hit?.regionId || 'sky board');
}

// ------------------------------------------------------------------ Phase D: command palette
function openPalette() {
  if (!state.palette) return false;
  try { state.palette.open(dom.btnPalette); return true; } catch (err) { warnOnce('palette-open', 'open palette failed', err); return false; }
}

function closePalette() {
  try { state.palette?.close?.(); } catch { /* noop */ }
}

function runPaletteCommand(cmd) {
  if (!cmd || typeof cmd.run !== 'function') return false;
  state.lastAction = `palette:${cmd.id}`;
  let ok = false;
  try { ok = cmd.run(); } catch (err) { console.warn('[foundry-city] palette command failed:', cmd.id, err); ok = false; }
  closePalette();
  refreshAfterAction();
  return ok !== false;
}

// Every command maps 1:1 to a real model / realops / view action. No fabricated actions.
function buildPaletteCommands() {
  const cmds = [];
  const st = modelState();
  if (!st) return cmds;

  for (const id of BLOCK_ORDER) {
    const mb = st.blocks?.[id];
    if (!mb) continue;
    cmds.push({
      id: `focus-block-${id}`, label: `Focus block · ${mb.label}`, group: 'CITY',
      keywords: `${id} block select view inspect`,
      run: () => { selectBlock(id, { focus: true }); return true; },
    });
  }
  for (const a of Object.values(st.agents || {})) {
    cmds.push({
      id: `focus-agent-${a.id}`, label: `Focus operator · ${a.name}`, group: 'CITY',
      keywords: `${a.id} agent crew operator ${a.role || ''} select inspect`,
      run: () => { selectAgent(a.id, { focus: true }); return true; },
    });
  }
  for (const id of BLOCK_ORDER) {
    const mb = st.blocks?.[id];
    if (!mb) continue;
    const svcOn = !!mb.service?.active;
    for (const mode of ['auto', 'boost', 'standby']) {
      cmds.push({
        id: `mode-${mode}-${id}`, label: `Block ${mb.label} · mode ${mode.toUpperCase()}`, group: 'CITY · MODE',
        hint: svcOn ? 'service active' : '', keywords: `${id} block set mode ${mode}`,
        disabled: svcOn,
        run: () => { modelCall('setBlockMode', id, mode); return true; },
      });
    }
  }
  for (const id of BLOCK_ORDER) {
    const mb = st.blocks?.[id];
    if (!mb) continue;
    const svc = mb.service || {};
    if (!svc.active) {
      cmds.push({
        id: `service-open-${id}`, label: `Service open · ${mb.label}`, group: 'CITY · SERVICE',
        keywords: `${id} block service mode teardown open start`,
        run: () => { modelCall('startService', id); return true; },
      });
    } else {
      if ((svc.stage ?? 0) < (svc.maxStage ?? 2)) {
        cmds.push({
          id: `service-step-${id}`, label: `Service step ${svc.stage}→${(svc.stage ?? 0) + 1} · ${mb.label}`, group: 'CITY · SERVICE',
          keywords: `${id} block service mode teardown step advance`,
          run: () => { modelCall('advanceService', id); return true; },
        });
      }
      cmds.push({
        id: `service-close-${id}`, label: `Service close · ${mb.label}`, group: 'CITY · SERVICE',
        keywords: `${id} block service mode teardown close end`,
        run: () => { modelCall('closeService', id); return true; },
      });
    }
  }
  for (const a of Object.values(st.agents || {})) {
    if (!a.held) {
      cmds.push({
        id: `hold-${a.id}`, label: `Hold ${a.name}`, group: 'CITY · OPERATOR',
        hint: a.status === 'dispatching' ? 'dispatching' : '', keywords: `${a.id} agent operator hold pause ${a.role || ''}`,
        disabled: a.status === 'dispatching',
        run: () => { modelCall('holdAgent', a.id); return true; },
      });
    } else {
      cmds.push({
        id: `resume-${a.id}`, label: `Resume ${a.name}`, group: 'CITY · OPERATOR',
        keywords: `${a.id} agent operator resume release unhold`,
        run: () => { modelCall('resumeAgent', a.id); return true; },
      });
    }
    if (a.block !== a.homeBlock) {
      cmds.push({
        id: `recall-${a.id}`, label: `Recall ${a.name} to home`, group: 'CITY · OPERATOR',
        keywords: `${a.id} agent operator recall return home ${a.homeBlock || ''}`,
        run: () => { if (a.homeBlock) modelCall('dispatchAgent', a.id, a.homeBlock); return !!a.homeBlock; },
      });
    }
  }
  for (const a of Object.values(st.agents || {})) {
    for (const id of BLOCK_ORDER) {
      if (id === a.block) continue;
      const target = st.blocks?.[id];
      if (!target) continue;
      cmds.push({
        id: `dispatch-${a.id}-${id}`, label: `Dispatch ${a.name} → ${target.label} · REAL model simulation`, group: 'CITY · DISPATCH',
        keywords: `${a.id} agent operator dispatch send move ${id} block`,
        disabled: !!a.held,
        run: () => { modelCall('dispatchAgent', a.id, id); return true; },
      });
    }
  }
  const running = !!st.pipeline?.running;
  cmds.push({
    id: 'pipeline-run', label: 'Run pipeline', group: 'CITY · PIPELINE',
    hint: running ? 'already running' : '', keywords: 'pipeline run resume start work orders',
    disabled: running,
    run: () => { modelCall('setPipelineRunning', true); return true; },
  });
  cmds.push({
    id: 'pipeline-pause', label: 'Pause pipeline', group: 'CITY · PIPELINE',
    hint: running ? '' : 'already paused', keywords: 'pipeline pause stop work orders',
    disabled: !running,
    run: () => { modelCall('setPipelineRunning', false); return true; },
  });
  cmds.push({
    id: 'flow-toggle', label: state.flowVisible ? 'Hide flow overlay' : 'Show flow overlay', group: 'CITY · FLOW',
    keywords: 'flow laser edges toggle show hide overlay',
    run: () => { toggleFlow(); return true; },
  });

  cmds.push({
    id: 'sky-console-city', label: 'Open Sky Ops console · City', group: 'SKY OPS',
    keywords: 'sky ops console city open board panel',
    run: () => openSkyConsole('city'),
  });
  cmds.push({
    id: 'sky-console-real', label: 'Open Sky Ops console · Real Ops', group: 'SKY OPS',
    keywords: 'sky ops console real ledger open board panel',
    run: () => openSkyConsole('real'),
  });
  if (state.skyConsole?.isOpen?.()) {
    cmds.push({
      id: 'sky-console-close', label: 'Close Sky Ops console', group: 'SKY OPS',
      keywords: 'sky ops console close hide',
      run: () => { closeSkyConsole(); return true; },
    });
  }
  for (const tab of REAL_OPS_TABS) {
    cmds.push({
      id: `real-tab-${tab}`, label: `Real Ops · ${titleCase(tab)} tab`, group: 'REAL OPS · READ-ONLY',
      keywords: `sky console real ops ${tab} tab open read only`,
      run: () => { try { state.realops?.setOpsTab?.(tab); } catch { /* noop */ } openSkyConsole('real', { opsTab: tab }); return true; },
    });
  }
  cmds.push({
    id: 'real-replay-live', label: 'Real Ops · Replay LIVE mode', group: 'REAL OPS · REPLAY',
    keywords: 'real ops replay live mode stream',
    run: () => { try { state.realops?.setReplayMode?.('live'); } catch { /* noop */ } return true; },
  });
  cmds.push({
    id: 'real-replay-archive', label: 'Real Ops · Replay ARCHIVE mode', group: 'REAL OPS · REPLAY',
    keywords: 'real ops replay archive mode history',
    run: () => { try { state.realops?.setReplayMode?.('archive'); } catch { /* noop */ } openSkyConsole('real'); return true; },
  });
  for (const [label, range] of REPLAY_RANGE_OPTIONS) {
    cmds.push({
      id: `real-replay-range-${label}`, label: `Real Ops · Replay range ${label}`, group: 'REAL OPS · REPLAY',
      keywords: `real ops replay archive load range ${label} ${range}`,
      run: () => {
        try { state.realops?.setReplayRange?.(range); } catch { /* noop */ }
        openSkyConsole('real');
        return true;
      },
    });
  }
  cmds.push({
    id: 'real-refresh', label: 'Refresh real ops now', group: 'REAL OPS · READ-ONLY',
    keywords: 'real ops refresh fetch reload api ledger',
    run: () => { try { state.realops?.refresh?.(); } catch { /* noop */ } return true; },
  });
  cmds.push({
    id: 'sky-toggle', label: state.skyVisible ? 'Hide sky board' : 'Show sky board', group: 'SKY OPS',
    keywords: 'sky board show hide toggle in-world',
    run: () => { toggleSkyVisible(); return true; },
  });
  cmds.push({
    id: 'reset-view', label: 'Reset view · home', group: 'VIEW',
    keywords: 'reset view camera home overview',
    run: () => { goHome(); return true; },
  });
  return cmds;
}

// ------------------------------------------------------------------ crew (lazy VRM operators)
async function loadCrew() {
  if (state.crewPromise) return state.crewPromise;
  const defs = state.crewDefs || [];
  state.crewTotal = defs.length;
  if (!defs.length) { state.crewDone = true; return Promise.resolve(); }
  state.crewLoading = true;
  const loader = createVrmLoader();
  state.crewPromise = (async () => {
    await Promise.all(defs.map(async (def) => {
      try {
        const crew = await loadOperator(def, loader, '/');
        registerCrew(def, crew);
      } catch (err) {
        console.warn(`[foundry-city] operator load failed: ${def?.id || '?'} —`, err?.message || err);
      }
    }));
    state.crewLoading = false;
    state.crewDone = true;
    initActivity();
    if (state.loaded) { renderInspector(); refreshLiveUi(true); }
    console.info(`[foundry-city] crew loaded ${state.crew.length}/${state.crewTotal}`);
  })();
  return state.crewPromise;
}

function registerCrew(def, crew) {
  const name = `Crew_${def.id}`;
  const wrapper = new THREE.Group();
  wrapper.name = name;
  wrapper.position.fromArray(def.position || [0, 0, 0]);
  wrapper.rotation.y = Number.isFinite(def.rotation_y) ? def.rotation_y : 0;
  const scale = Number.isFinite(def.scale) ? def.scale : 1;
  wrapper.scale.setScalar(scale);
  wrapper.add(crew.vrm.scene);
  scene.add(wrapper);
  wrapper.updateMatrixWorld(true);
  crew.vrm.scene.updateMatrixWorld(true);

  const index = state.villageParts.length + state.crew.length;
  const meshes = [];
  const materials = [];
  const seen = new Set();
  wrapper.traverse((child) => {
    if (!child.isMesh) return;
    meshes.push(child);
    child.userData.partName = name;
    child.userData.partIndex = index;
    const list = Array.isArray(child.material) ? child.material : [child.material];
    for (const m of list) { if (m && !seen.has(m.uuid)) { seen.add(m.uuid); materials.push(m); } }
  });
  wrapper.userData.partName = name;
  wrapper.userData.partIndex = index;

  // soft contact blob grounds each skinned operator
  const contact = new THREE.Mesh(
    new THREE.CircleGeometry(0.34, 20),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.64, depthWrite: false })
  );
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.012;
  contact.raycast = () => {};
  wrapper.add(contact);

  const record = {
    ...def,
    crewDef: def,
    name,
    label: `${def.name} · ${def.role}`,
    category: 'operator',
    role: 'operator',
    index,
    obj: wrapper,
    meshes,
    materials,
    original: wrapper.position.clone(),
    isCharacter: true,
    crew,
    heightM: Number.isFinite(def.height_m) ? def.height_m : 1.72,
    accent: def.accent || CATEGORY_HEX.operator,
  };
  state.crew.push(record);
  state.parts.push(record);
  state.partByName.set(record.name, record);

  if (state.selectedAgentId === def.id) {
    state.selected = record;
    if (state.loaded) {
      renderInspector();
      if (state.view !== 'overview') frameAgent(record, state.reduced ? 0 : 0.9);
    }
  }
  if (state.loaded && !state.selectedBlockId && !state.selectedAgentId) renderInspector();
}

// ------------------------------------------------------------------ city activity controller (Phase C: mirrors the model)
function initActivity() {
  if (state.activity) { try { state.activity.dispose?.(); } catch { /* noop */ } state.activity = null; }
  if (!state.model || !state.crew.length || typeof createCityActivity !== 'function') return;
  try {
    state.activity = createCityActivity({
      crewRecords: state.crew, scene, THREE, model: state.model,
      blockCenters: BLOCK_CENTERS, reducedMotion: state.reduced,
    });
  } catch (err) {
    console.error('[foundry-city] activity init failed', err);
    state.activity = null;
  }
}

// ------------------------------------------------------------------ camera rig
function tweenCamera(pos, target, duration = 1.05) {
  if (state.focusTween) { state.focusTween.kill(); state.focusTween = null; }
  if (state.reduced || duration <= 0.02) {
    camera.position.copy(pos); controls.target.copy(target); controls.update();
    return;
  }
  // Local cubic power3.inOut tween (Phase E-1: GSAP removed; no runtime license dependency).
  const fromPos = camera.position.clone();
  const fromTarget = controls.target.clone();
  const start = performance.now();
  const ms = Math.max(1, duration * 1000);
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const handle = { raf: 0, kill() { cancelAnimationFrame(handle.raf); if (state.focusTween === handle) state.focusTween = null; } };
  const step = (now) => {
    if (state.focusTween !== handle) return;
    const u = Math.min(1, Math.max(0, (now - start) / ms));
    const e = ease(u);
    camera.position.lerpVectors(fromPos, pos, e);
    controls.target.lerpVectors(fromTarget, target, e);
    controls.update();
    if (u < 1) handle.raf = requestAnimationFrame(step);
    else if (state.focusTween === handle) state.focusTween = null;
  };
  state.focusTween = handle;
  handle.raf = requestAnimationFrame(step);
}

function focusBox(box, { factor = 1.45, dir = new THREE.Vector3(0.4, 0.34, 1), pad = 0.6, duration = 1.05 } = {}) {
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.length() * 0.5, 0.42);
  const fovV = THREE.MathUtils.degToRad(camera.fov);
  const fovH = 2 * Math.atan(Math.tan(fovV / 2) * camera.aspect);
  const minFov = Math.min(fovV, fovH);
  const dist = (radius / Math.sin(minFov / 2)) * factor + pad;
  const dirN = dir.clone().normalize();
  const targetPos = center.clone().addScaledVector(dirN, dist);
  targetPos.y = Math.max(targetPos.y, center.y + 0.25);
  tweenCamera(targetPos, center, duration);
}

function operatorBox(rec) {
  const pos = rec.obj.position;
  const h = Number.isFinite(rec.heightM) ? rec.heightM : 1.72;
  const w = 0.48;
  return new THREE.Box3(
    new THREE.Vector3(pos.x - w, pos.y + 0.02, pos.z - w),
    new THREE.Vector3(pos.x + w, pos.y + h + 0.04, pos.z + w)
  );
}

function boxOfPart(p) {
  if (!p) return new THREE.Box3();
  if (p.isCharacter) return operatorBox(p);
  p.obj.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(p.obj);
}

function blockBox(block) {
  const box = new THREE.Box3();
  for (const p of block.parts || []) {
    if (!p.obj.visible) continue;
    const b = boxOfPart(p);
    if (!b.isEmpty()) box.union(b);
  }
  if (box.isEmpty() && Array.isArray(block.center)) {
    const c = new THREE.Vector3().fromArray(block.center);
    const r = Math.max(1, Number(block.radius) || 4);
    box.set(c.clone().subScalar(r), c.clone().addScalar(r));
  }
  return box;
}

function frameBlock(block, duration = 1.05) {
  if (!block) return;
  const box = blockBox(block);
  if (box.isEmpty()) return;
  const narrow = camera.aspect < 0.85;
  focusBox(box, {
    factor: narrow ? 1.06 : 1.3,
    dir: new THREE.Vector3(0.42, 0.34, 1),
    pad: narrow ? 0.8 : 1.2,
    duration,
  });
}

function frameAgent(rec, duration = 1.05) {
  if (!rec) return;
  focusBox(operatorBox(rec), {
    factor: 1.45,
    dir: new THREE.Vector3(0.3, 0.22, 1),
    pad: 0.4,
    duration,
  });
}

function goHome(duration = 1.1) {
  state.selectedBlockId = null;
  state.selectedAgentId = null;
  state.selectedEdge = null;
  state.selected = null;
  state.selectedFleet = null;
  state.selectionBounds = null;
  state.view = 'overview';
  state.isolate = false;
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  if (selectionBox) selectionBox.visible = false;
  setRailTab('fleet');
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  syncStageSelection();
  syncSkyboardSelection();
  const pose = homePose();
  tweenCamera(pose.pos, pose.target, state.reduced ? 0 : duration);
}

function updateViewStrip() {
  const active = state.view || '';
  $$('button', dom.viewStrip).forEach((b) => b.classList.toggle('is-active', b.dataset.view === active));
}

// ------------------------------------------------------------------ selection + views
function closeDrawers() {
  dom.indexPanel.classList.remove('is-open');
  dom.inspector.classList.remove('is-open');
}

function renderSystemsSelection() {
  if (dom.systemsList) {
    $$('.sys-row', dom.systemsList).forEach((row) => {
      const on = (row.dataset.block && row.dataset.block === state.selectedBlockId)
        || (row.dataset.agent && row.dataset.agent === state.selectedAgentId);
      row.classList.toggle('is-selected', !!on);
    });
  }
  renderFleetSelection();
}

function selectBlock(id, { focus = true, duration } = {}) {
  const block = state.blocks.find((b) => b.id === id);
  if (!block) return;
  state.selectedBlockId = block.id;
  state.selectedAgentId = null;
  state.selectedEdge = null;
  state.selectedFleet = null;
  state.selected = block;
  state.view = block.id;
  setRailTab('city');
  state.selectionBounds = blockBox(block);
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  refreshLiveUi(true);
  syncStageSelection();
  syncSkyboardSelection();
  if (focus) frameBlock(block, state.reduced ? 0 : (duration ?? 1.05));
}

function focusBlock(id, { duration = 1.05 } = {}) {
  selectBlock(id, { focus: false });
  const block = state.blocks.find((b) => b.id === id);
  if (block) frameBlock(block, state.reduced ? 0 : duration);
}

function selectAgent(id, { focus = true, duration } = {}) {
  const def = state.crewDefs.find((d) => d.id === id) || findDef(id);
  if (!def) return;
  const rec = crewRecordFor(def.id);
  state.selectedAgentId = def.id;
  state.selectedBlockId = null;
  state.selectedEdge = null;
  state.selectedFleet = null;
  state.selected = rec || null;
  setRailTab('city');
  state.selectionBounds = null;
  state.view = null;
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  refreshLiveUi(true);
  syncStageSelection();
  syncSkyboardSelection();
  if (!focus) return;
  const d = state.reduced ? 0 : (duration ?? 1.05);
  if (rec) { frameAgent(rec, d); return; }
  loadCrew().then(() => {
    if (state.selectedAgentId !== def.id) return;
    const r = crewRecordFor(def.id);
    if (r) { state.selected = r; renderInspector(); frameAgent(r, state.reduced ? 0 : 1.05); }
  });
}

function focusAgent(id, { duration = 1.05 } = {}) {
  const def = state.crewDefs.find((d) => d.id === id) || findDef(id);
  if (!def) return;
  selectAgent(def.id, { focus: false });
  const rec = crewRecordFor(def.id);
  if (rec) frameAgent(rec, state.reduced ? 0 : duration);
}

function applyEdgeSelection(id) {
  state.selectedEdge = id || null;
  if (id) {
    state.selectedBlockId = null;
    state.selectedAgentId = null;
    state.selectedFleet = null;
    state.selected = null;
    setRailTab('city');
    state.selectionBounds = null;
    state.view = 'overview';
    if (selectionBox) selectionBox.visible = false;
    updateViewStrip();
    renderSystemsSelection();
  }
  renderInspector();
  refreshLiveUi(true);
  syncSkyboardSelection();
}

function handleFlowEdgeSelect(rawId) {
  const id = typeof rawId === 'string' ? rawId : (rawId && (rawId.id || rawId.edge) ? (rawId.id || rawId.edge) : null);
  if (!id || !state.model?.state?.pipeline?.edges?.[id]) return;
  if (state.selectedEdge === id) { applyEdgeSelection(id); return; }
  state.selectedEdge = id;
  applyEdgeSelection(id);
}

function selectEdge(id) {
  if (!id || !state.model?.state?.pipeline?.edges?.[id]) return;
  if (state.selectedEdge !== id) {
    state.selectedEdge = id;
    try { state.flow?.setSelectedEdge?.(id); } catch { /* noop */ }
  }
  applyEdgeSelection(id);
}

function clearEdgeSelection() {
  if (!state.selectedEdge) return;
  state.selectedEdge = null;
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  renderInspector();
  refreshLiveUi(true);
  syncStageSelection();
  syncSkyboardSelection();
}

function clearSelection() {
  state.selectedBlockId = null;
  state.selectedAgentId = null;
  state.selectedEdge = null;
  state.selected = null;
  state.selectedFleet = null;
  state.selectionBounds = null;
  state.view = 'overview';
  state.isolate = false;
  setRailTab('fleet');
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  if (selectionBox) selectionBox.visible = false;
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  syncStageSelection();
  refreshLiveUi(true);
  syncSkyboardSelection();
}

function setView(view) {
  if (view === 'overview') { goHome(1.05); return; }
  if (!state.blocks.some((b) => b.id === view)) return;
  selectBlock(view, { focus: true });
}


// ------------------------------------------------------------------ Phase E-2: Fleet-first ops rail (real rooms + seats)
const ROOM_DOT = { discovery: '#8bb8d9', build: '#63c7bd', launch: '#ffb45e' };

function fleetSnapshot() {
  try {
    const f = state.realops?.getFleet?.();
    if (f) return f;
  } catch { /* fall through to view-based fallback */ }
  const d = state.data || {};
  const rooms = roomsList();
  const members = rooms.flatMap((r) => (r.members || []).map((m) => ({ ...m, roomKey: r.key, roomName: r.name || r.key })));
  const working = members.filter((m) => m && m.working);
  const sessionsKnown = rooms.some((r) => r.usage && Number.isFinite(Number(r.usage.sessions)));
  const sessions = sessionsKnown ? rooms.reduce((n, r) => n + Number(r.usage?.sessions || 0), 0) : null;
  return {
    mode: d.mode || 'offline', live: d.mode === 'live', transport: d.mode || null, sse: null,
    source: d.source || null, fetchedAt: d.fetched_at || null, generatedAt: d.generated_at || null,
    counts: {
      rooms: rooms.length, seats: members.length, available: members.filter((m) => m.available).length,
      working: working.length, sessions, sessionsKnown, tokens: totalTokens(),
      events: rooms.reduce((n, r) => n + Number(r.events_total || 0), 0), gates: gates().length, pendingGates: gates().filter((g) => g.status === 'pending').length,
    },
    rooms: rooms.map((r) => ({ ...r, working: (r.members || []).filter((m) => m.working).length, sessions: sessionsKnown ? Number(r.usage?.sessions || 0) : null })),
    members, working, lastError: null,
  };
}

function fleetModeBadge(fleet) {
  const m = fleet?.mode || 'offline';
  if (m === 'live') return { key: 'live', label: 'LIVE' };
  if (m === 'offline') return { key: 'offline', label: 'OFFLINE' };
  return { key: 'snapshot', label: 'SNAPSHOT' };
}

function fleetSeatStatus(m) {
  if (m && m.working) return { key: 'working', label: 'WORKING' };
  if (m && m.available) return { key: 'available', label: 'AVAILABLE' };
  return { key: 'reserve', label: 'RESERVE' };
}

function fleetSeatTool(m) {
  const t = Array.isArray(m?.tools) ? m.tools[0] : null;
  return t ? (t.name || t.tool || null) : null;
}

function buildFleetPanelHtml(fleet) {
  if (!fleet || fleet.mode === 'offline') {
    return `<div class="rail-empty" data-fleet-offline>
      <p class="rail-empty-title">FLEET OFFLINE</p>
      <p class="rail-empty-body">No local Hermes fleet API at 127.0.0.1:8791 and no snapshot installed. No rooms or seats are invented. CITY OPS · SIM still runs locally.</p>
    </div>`;
  }
  if (!Array.isArray(fleet.rooms) || !fleet.rooms.length) {
    return `<div class="rail-empty"><p class="rail-empty-title">NO FLEET ROOMS</p><p class="rail-empty-body">The API answered with zero rooms. Nothing is inferred.</p></div>`;
  }
  const sel = state.selectedFleet;
  const html = fleet.rooms.map((r) => {
    const seats = Array.isArray(r.members) ? r.members : [];
    const work = Number(r.working ?? seats.filter((m) => m.working).length);
    const avail = Number(r.operators_available ?? seats.filter((m) => m.available).length);
    const total = Number(r.operators_total ?? seats.length);
    const active = r.availability === 'active';
    const sess = r.sessions != null && Number.isFinite(Number(r.sessions)) ? `${Number(r.sessions)} sess` : 'sess —';
    const roomColor = ROOM_DOT[r.key] || '#8fa0ad';
    const seatHtml = seats.map((m) => {
      const st = fleetSeatStatus(m);
      const id = m.id || m.name;
      const selSeat = !!(sel && sel.roomKey === r.key && sel.seatId === id);
      const tool = fleetSeatTool(m);
      return `<button type="button" class="fleet-seat is-${st.key}${selSeat ? ' is-selected' : ''}" role="listitem" data-fleet-seat="${esc(r.key)}:${esc(id)}" style="--dot:${esc(m.color || roomColor)}" title="${esc(m.name || id)} · ${esc(m.role || 'seat')} · ${st.label}${tool ? ` · ${esc(tool)}` : ''}">
        <i></i><span class="fleet-seat-name">${esc(m.name || id)}</span><span class="fleet-seat-tag">${st.label}</span>
      </button>`;
    }).join('');
    return `<section class="fleet-room-card${active ? ' is-active' : ''}${sel && sel.roomKey === r.key ? ' is-open' : ''}" role="listitem" data-room-key="${esc(r.key)}" style="--room:${roomColor}">
      <button type="button" class="fleet-room-head" data-fleet-open="${esc(r.key)}" aria-label="Open real fleet room ${esc(r.name || r.key)}">
        <span class="fleet-room-name"><i></i><span>${esc(r.name || r.key)}</span></span>
        <span class="fleet-chip ${active ? 'is-active' : 'is-reserve'}">${active ? 'ACTIVE' : 'RESERVE'}</span>
      </button>
      <p class="fleet-room-meta">${esc(titleCase(r.phase || '—'))}<span>·</span>${avail}/${total} available<span>·</span>${work} working<span>·</span>${sess}</p>
      <div class="fleet-seats" role="list">${seatHtml || '<span class="fleet-room-empty">no seats reported</span>'}</div>
    </section>`;
  }).join('');
  const railFoot = `<p class="rail-foot"><span>FLEET ${esc(String(fleet.mode || 'offline').toUpperCase())} · READ-ONLY</span><span>${Number(fleet.counts?.rooms ?? 0)} ROOMS · ${Number(fleet.counts?.seats ?? 0)} SEATS</span></p>`;
  return `<div class="fleet-rooms">${html}</div>${railFoot}`;
}

function updateFleetPanel(force = false) {
  if (!dom.fleetList) return;
  const fleet = fleetSnapshot();
  const html = buildFleetPanelHtml(fleet);
  if (force || state.fleetSig !== html) {
    state.fleetSig = html;
    dom.fleetList.innerHTML = html;
  }
  renderFleetSelection();
}

function buildFleetPanel() {
  if (!dom.fleetList) return;
  if (!dom.fleetList.dataset.bound) {
    dom.fleetList.dataset.bound = '1';
    dom.fleetList.addEventListener('click', onFleetRailClick);
  }
  updateFleetPanel(true);
}

function onFleetRailClick(ev) {
  const t = ev.target;
  if (!t || typeof t.closest !== 'function') return;
  const seatEl = t.closest('[data-fleet-seat]');
  if (seatEl && dom.fleetList.contains(seatEl)) {
    const sep = seatEl.dataset.fleetSeat.indexOf(':');
    if (sep > 0) selectFleetSeat(seatEl.dataset.fleetSeat.slice(0, sep), seatEl.dataset.fleetSeat.slice(sep + 1));
    return;
  }
  const roomEl = t.closest('[data-fleet-open]');
  if (roomEl && dom.fleetList.contains(roomEl)) selectFleetRoom(roomEl.dataset.fleetOpen);
}

function renderFleetSelection() {
  if (!dom.fleetList) return;
  const sel = state.selectedFleet;
  $$('.fleet-room-card', dom.fleetList).forEach((card) => {
    card.classList.toggle('is-selected', !!(sel && card.dataset.roomKey === sel.roomKey));
    card.classList.toggle('is-open', !!(sel && card.dataset.roomKey === sel.roomKey));
  });
  $$('[data-fleet-seat]', dom.fleetList).forEach((btn) => {
    const on = !!(sel && btn.dataset.fleetSeat === `${sel.roomKey}:${sel.seatId}`);
    btn.classList.toggle('is-selected', on);
  });
  $$('[data-fleet-open]', dom.fleetList).forEach((btn) => {
    const on = !!(sel && btn.dataset.fleetOpen === sel.roomKey && !sel.seatId);
    btn.classList.toggle('is-selected', on);
  });
}

function setRailTab(tab) {
  const next = tab === 'city' ? 'city' : 'fleet';
  const changed = state.railTab !== next;
  state.railTab = next;
  for (const btn of dom.railTabs || []) {
    const on = btn.dataset.railTab === next;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  }
  for (const pane of dom.railPanes || []) {
    const on = pane.dataset.pane === next;
    if (on) pane.removeAttribute('hidden'); else pane.setAttribute('hidden', '');
  }
  if (dom.railEyebrow) dom.railEyebrow.textContent = next === 'city' ? 'CITY OPS RAIL' : 'FLEET RAIL';
  if (changed) updateChrome();
}

function clearFleetSelForCity() {
  state.selectedFleet = null;
}

function selectFleetRoom(key, { openDrawer = true } = {}) {
  const fleet = fleetSnapshot();
  const room = (fleet.rooms || []).find((r) => r.key === key);
  if (!room) return;
  state.selectedFleet = { roomKey: key, seatId: null };
  state.selectedBlockId = null;
  state.selectedAgentId = null;
  state.selectedEdge = null;
  state.selected = null;
  state.selectionBounds = null;
  state.view = 'overview';
  state.isolate = false;
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  if (selectionBox) selectionBox.visible = false;
  setRailTab('fleet');
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  refreshLiveUi(true);
  syncStageSelection();
  syncSkyboardSelection();
  if (openDrawer && window.innerWidth <= 900) {
    dom.indexPanel.classList.remove('is-open');
    dom.inspector.classList.add('is-open');
  }
}

function selectFleetSeat(roomKey, seatId, { openDrawer = true } = {}) {
  const fleet = fleetSnapshot();
  const room = (fleet.rooms || []).find((r) => r.key === roomKey);
  const seat = room && (room.members || []).find((m) => (m.id || m.name) === seatId);
  if (!room || !seat) return;
  state.selectedFleet = { roomKey, seatId };
  state.selectedBlockId = null;
  state.selectedAgentId = null;
  state.selectedEdge = null;
  state.selected = null;
  state.selectionBounds = null;
  state.view = 'overview';
  state.isolate = false;
  try { state.flow?.setSelectedEdge?.(null); } catch { /* noop */ }
  if (selectionBox) selectionBox.visible = false;
  setRailTab('fleet');
  updateViewStrip();
  renderSystemsSelection();
  renderInspector();
  refreshLiveUi(true);
  syncStageSelection();
  syncSkyboardSelection();
  if (openDrawer && window.innerWidth <= 900) {
    dom.indexPanel.classList.remove('is-open');
    dom.inspector.classList.add('is-open');
  }
}

// ------------------------------------------------------------------ systems panel (6 blocks + 6 operators, live ~5 Hz)
function buildSystemsPanel() {
  if (!dom.systemsList) return;
  const rows = [];
  rows.push('<p class="sys-group" role="presentation">CITY OPS · SIM BLOCKS</p>');
  for (const b of state.blocks) {
    rows.push(`<button type="button" class="sys-row" role="listitem" data-block="${esc(b.id)}" style="--dot:${SECTOR_DOT[b.id] || '#ff3146'}" title="${esc(b.label)}">
      <span class="row-dot"></span>
      <span class="sys-main"><span class="row-label">${esc(b.label)}</span><span class="sys-sub">Q — · HEAT —</span></span>
      <span class="row-side"><span class="row-tag">AUTO</span><span class="alert-badge" hidden>0</span></span>
    </button>`);
  }
  rows.push('<p class="sys-group" role="presentation">CITY OPS · SIM CREW</p>');
  for (const d of state.crewDefs) {
    const blk = blockForAgent(d.id);
    rows.push(`<button type="button" class="sys-row is-crew" role="listitem" data-agent="${esc(d.id)}" style="--dot:${esc(d.accent || '#5fb7ae')}" title="${esc(d.name)}">
      <span class="row-dot"></span>
      <span class="sys-main"><span class="row-label">${esc(d.name)}</span><span class="sys-sub">${esc(d.role || 'Sim operator')}${blk ? ` · ${esc(blk.label)}` : ''}</span></span>
      <span class="row-side"><span class="row-tag">SIM IDLE</span></span>
    </button>`);
  }
  dom.systemsList.innerHTML = rows.join('');
  state.sysRows = { blocks: new Map(), agents: new Map() };
  $$('.sys-row', dom.systemsList).forEach((btn) => {
    if (btn.dataset.block) state.sysRows.blocks.set(btn.dataset.block, btn);
    else if (btn.dataset.agent) state.sysRows.agents.set(btn.dataset.agent, btn);
    btn.addEventListener('click', () => {
      if (btn.dataset.block) selectBlock(btn.dataset.block);
      else if (btn.dataset.agent) selectAgent(btn.dataset.agent);
      if (window.innerWidth <= 900) closeDrawers();
    });
  });
  renderSystemsSelection();
  updateSystemsLive();
}

function updateSystemsLive() {
  const st = modelState();
  if (!st || !state.sysRows) return;
  for (const [id, row] of state.sysRows.blocks) {
    const mb = st.blocks[id];
    if (!mb) continue;
    const mode = mb.mode === 'service' ? 'service' : String(mb.mode || 'auto');
    const tag = row.querySelector('.row-tag');
    if (tag) {
      setText(tag, modeTag(mb));
      const cls = `row-tag is-${mode}`;
      if (tag.className !== cls) tag.className = cls;
    }
    const svc = mb.service?.active ? `SVC ${mb.service.stage}/${mb.service.maxStage} · ` : '';
    setText(row.querySelector('.sys-sub'), `${svc}Q ${mb.queue}/${mb.queueCapacity} · HEAT ${Math.round((mb.heat || 0) * 100)}%`);
    const n = Array.isArray(mb.alerts) ? mb.alerts.length : 0;
    const badge = row.querySelector('.alert-badge');
    if (badge) {
      badge.hidden = n === 0;
      if (n) {
        setText(badge, String(n));
        const crit = mb.alerts.includes('THERMAL') || mb.alerts.includes('SERVICE');
        badge.classList.toggle('is-crit', crit);
      }
    }
    row.classList.toggle('has-alert', n > 0);
    const title = `${mb.label} · ${modeTag(mb)} · owner ${mb.ownerAgent || '—'}${n ? ` · ${mb.alerts.join(', ')}` : ' · no alerts'}`;
    if (row.title !== title) row.title = title;
  }
  for (const [id, row] of state.sysRows.agents) {
    const a = st.agents[id];
    if (!a) continue;
    const key = String(a.status || 'idle').toLowerCase();
    const tag = row.querySelector('.row-tag');
    if (tag) {
      setText(tag, AGENT_STATUS_LABEL[key] || key.toUpperCase());
      const cls = `row-tag is-${key}`;
      if (tag.className !== cls) tag.className = cls;
    }
    setText(row.querySelector('.sys-sub'), `${a.role || 'Operator'} · ${a.task || '—'}`);
    row.classList.toggle('is-held', !!a.held);
    const title = `${a.name} · ${AGENT_STATUS_LABEL[key] || key.toUpperCase()} · ${blockLabel(a.block)}${a.task ? ` · ${a.task}` : ''}`;
    if (row.title !== title) row.title = title;
  }
}

// ------------------------------------------------------------------ inspector (delegated actions, live fields)
function inspectorKeyNow() {
  if (state.selectedFleet?.roomKey) {
    const roomKey = state.selectedFleet.roomKey;
    return state.selectedFleet.seatId ? `fleet-seat:${roomKey}:${state.selectedFleet.seatId}` : `fleet-room:${roomKey}`;
  }
  if (state.selectedEdge && state.model?.state?.pipeline?.edges?.[state.selectedEdge]) return `edge:${state.selectedEdge}`;
  if (state.selectedBlockId && blockState(state.selectedBlockId)) return `block:${state.selectedBlockId}`;
  if (state.selectedAgentId && agentState(state.selectedAgentId)) return `agent:${state.selectedAgentId}`;
  return 'overview';
}

function renderInspector() {
  if (!dom.inspectorBody) return;
  const key = inspectorKeyNow();
  if (key !== state.inspectorKey) {
    const [kind, id] = key.split(':');
    let built = true;
    if (kind === 'fleet-room') built = buildFleetRoomInspector(key.slice('fleet-room:'.length));
    else if (kind === 'fleet-seat') {
      const rest = key.slice('fleet-seat:'.length);
      const sep = rest.indexOf(':');
      built = buildFleetSeatInspector(rest.slice(0, sep), rest.slice(sep + 1));
    } else if (kind === 'block') built = buildBlockInspector(id);
    else if (kind === 'agent') built = buildAgentInspector(id);
    else if (kind === 'edge') built = buildEdgeInspector(id);
    else built = buildOverviewInspector();
    if (!built) {
      state.selectedFleet = null;
      built = buildOverviewInspector();
      state.inspectorKey = 'overview';
    } else {
      state.inspectorKey = key;
    }
  }
  refreshInspectorLive();
}

function buildOverviewInspector() {
  dom.inspectorKicker.textContent = 'OPS INSPECTOR';
  dom.inspectorBadge.textContent = 'FLEET';
  const d = state.data || {};
  const live = d.mode === 'live';
  const offline = d.mode === 'offline';
  dom.inspectorBody.dataset.fleetSig = '';
  dom.inspectorBody.innerHTML = `
    <div class="insp-hero">
      <div class="insp-hero-copy">
        <p class="insp-eyebrow">REAL OPS · READ-ONLY</p>
        <h2 class="insp-title">Fleet <span class="accent">Operations</span></h2>
      </div>
      <span class="mode-chip ${offline ? 'is-offline' : (live ? 'is-live' : 'is-snapshot')}"><i></i>${offline ? 'OFFLINE' : (live ? 'LIVE' : 'SNAPSHOT')}</span>
    </div>
    <div class="ov-real" id="ov-real">${overviewRealSectionHtml()}</div>
    <div class="sim-strip">
      <div class="sim-strip-copy">
        <p class="eyebrow">CITY OPS · SIM · SECOND LAYER</p>
        <p class="sim-strip-line">Diorama rigs <b data-f="ov-crew-rigs">—</b></p>
      </div>
      <button type="button" class="btn btn-ghost sim-jump" data-rail-jump="city">Open city sim →</button>
    </div>
  `;
  return true;
}

function fmtElapsedSec(sec) {
  if (sec == null || !Number.isFinite(Number(sec))) return null;
  const n = Math.max(0, Math.round(Number(sec)));
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${n % 60}s`;
  return `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m`;
}

function overviewRealSectionHtml() {
  const d = state.data || {};
  const live = d.mode === 'live';
  if (d.mode === 'offline') {
    return `
      <div class="fleet-offline" data-real-offline>
        <p class="section-label">FLEET OFFLINE · NO REAL DATA</p>
        <p class="fleet-offline-title">FLEET OFFLINE</p>
        <p class="insp-note">No local Hermes fleet API is reachable at 127.0.0.1:8791 and no baked snapshot is installed. No rooms, seats, sessions or tokens are shown. <strong>CITY OPS · SIM</strong> still runs in the browser on the ANVIL WORKS rig; start the read-only local API and refresh, or generate a local snapshot with <code>npm run snapshot</code>.</p>
      </div>
    `;
  }
  const fleet = fleetSnapshot();
  const counts = fleet.counts || {};
  const sessionsKnown = !!counts.sessionsKnown;
  const sessions = sessionsKnown ? counts.sessions : null;
  const workingMembers = Array.isArray(fleet.working) ? fleet.working : [];
  const pg = pendingGate();
  const ro = state.realops?.state || null;
  const roomCount = Number(counts.rooms ?? 0);
  const seatCount = Number(counts.seats ?? 0);
  const availCount = Number(counts.available ?? 0);
  const workCount = Number(counts.working ?? 0);
  const tokens = Number(counts.tokens ?? totalTokens());
  const transport = ro
    ? `${String(ro.transport || '').toUpperCase()}${ro.sse && ro.sse !== 'off' ? ` · SSE ${String(ro.sse).toUpperCase()}` : ''}`
    : '';
  const certs = Array.isArray(d.monitor?.certificates) ? d.monitor.certificates.length : null;
  const since = d.fetched_at || d.generated_at || '';
  const workHtml = workingMembers.length
    ? workingMembers.map((m) => {
      const tool = fleetSeatTool(m);
      const el = fmtElapsedSec(m.elapsed);
      const desc = m.description ? ` · ${String(m.description).slice(0, 96)}` : '';
      return `<div class="working-row" data-real-working="${esc(m.id || m.name || 'seat')}" style="--dot:#63c7bd">
        <span class="working-dot"></span>
        <span class="working-main"><span class="working-name">${esc(m.name || 'Seat')} <small>· ${esc(m.roomName || m.roomKey || '')}</small></span><span class="working-sub">${esc(m.role || 'seat')}${el ? ` · ${esc(el)}` : ''}${tool ? ` · tool ${esc(tool)}` : ''}${esc(desc)}</span></span>
        <span class="fleet-chip is-working">WORKING</span>
      </div>`;
    }).join('')
    : `<div class="working-empty" data-real-working="none"><span class="working-dot is-idle"></span><span>No seat is executing right now — real working ${workCount} of ${seatCount}.</span></div>`;
  const roomsHtml = (fleet.rooms || []).map((r) => {
    const seats = Array.isArray(r.members) ? r.members : [];
    const active = r.availability === 'active';
    const work = Number(r.working ?? seats.filter((m) => m.working).length);
    const avail = Number(r.operators_available ?? seats.filter((m) => m.available).length);
    const total = Number(r.operators_total ?? seats.length);
    const sess = r.sessions != null && Number.isFinite(Number(r.sessions)) ? `${Number(r.sessions)} sess` : 'sess —';
    const dots = seats.map((m) => {
      const st = fleetSeatStatus(m);
      const cls = st.key === 'working' ? 'working' : (st.key === 'available' ? 'available' : 'reserve');
      return `<i class="seat-dot is-${cls}" title="${esc(m.name || 'seat')} · ${st.label}"></i>`;
    }).join('');
    const color = ROOM_DOT[r.key] || '#8fa0ad';
    return `<button type="button" class="fleet-room-row${active ? ' is-active' : ''}" data-fleet-open="${esc(r.key)}" style="--room:${color}" aria-label="Open real room ${esc(r.name || r.key)}">
      <span class="frr-main">
        <span class="frr-top"><span class="frr-name"><i class="room-dot"></i>${esc(r.name || r.key)}</span><span class="fleet-chip ${active ? 'is-active' : 'is-reserve'}">${active ? 'ACTIVE' : 'RESERVE'}</span></span>
        <span class="frr-meta">${esc(titleCase(r.phase || '—'))} · ${avail}/${total} available · ${work} working · ${sess}</span>
      </span>
      <span class="frr-side"><span class="frr-dots" aria-hidden="true">${dots}</span><span class="frr-open">View →</span></span>
    </button>`;
  }).join('') || '<div class="working-empty"><span>No rooms reported. Nothing is inferred.</span></div>';
  return `
    <div class="section-head">
      <span class="section-label">FLEET NOW · REAL OPS · ${live ? 'LIVE API' : 'SNAPSHOT'} · READ-ONLY</span>
      <span class="section-meta">${esc(fleet.mode || 'offline').toUpperCase()}</span>
    </div>
    <div class="kpi-grid" role="group" aria-label="Real fleet metrics">
      <div class="kpi"><span class="kpi-label">Working</span><span class="kpi-value${workCount > 0 ? ' is-good' : ''}">${workCount}<small>/${seatCount}</small></span><span class="kpi-sub">active seats</span></div>
      <div class="kpi"><span class="kpi-label">Available</span><span class="kpi-value is-good">${availCount}</span><span class="kpi-sub">of ${seatCount} seats</span></div>
      <div class="kpi"><span class="kpi-label">Sessions</span><span class="kpi-value" data-real-sessions>${sessionsKnown ? sessions : '—'}</span><span class="kpi-sub">room usage</span></div>
      <div class="kpi"><span class="kpi-label">Rooms</span><span class="kpi-value">${roomCount}</span><span class="kpi-sub">${seatCount} seats</span></div>
    </div>
    <div class="section-head">
      <span class="section-label">WHO IS WORKING NOW · REAL FLEET</span>
      <span class="section-meta">${workCount ? `${workCount} active` : 'none active'}</span>
    </div>
    ${workHtml}
    <div class="section-head">
      <span class="section-label">ROOMS · LIVE SEATS</span>
      <span class="section-meta">${roomCount} rooms</span>
    </div>
    <div class="fleet-room-rows">${roomsHtml}</div>
    <div class="fleet-foot">
      <span class="ff-source"><em>SOURCE</em><b title="${esc(d.source || '')}">${esc(d.source || '—')}</b></span>
      <span><em>FETCHED</em><b title="${esc(since || '—')}">${esc(hhmmss(since))}</b></span>
      <span class="ff-transport"><em>TRANSPORT</em><b data-real-transport>${esc(transport || '—')}</b></span>
      <span><em>TOKENS</em><b title="${fmtInt(tokens)}">${fmtCompact(tokens)}</b></span>
      <span><em>OWNER GATE</em><b class="${pg ? 'warn' : 'good'}">${pg ? `${esc(pg.id)} pending` : (live || counts ? 'clear' : '—')}</b></span>
      <span><em>CERTIFICATES</em><b>${certs == null ? '—' : certs}</b></span>
    </div>
    <p class="fleet-scope"><b>READ-ONLY BOUNDARY</b> Approvals &amp; replies happen in Hermes Desktop, never here. CITY OPS · SIM is a local deterministic diorama, not telemetry.</p>
    ${live ? '' : '<p class="insp-note snapshot-note" data-real-missing="static"><strong>SNAPSHOT SOURCE</strong> — live SSE, refresh and archive replay need the local API. Live-only fields not captured in the sanitized snapshot are shown as “—” — no numbers are invented.</p>'}
  `;
}

function refreshOverviewRealSection() {
  const el = dom.inspectorBody?.querySelector('#ov-real');
  if (!el) return;
  const html = overviewRealSectionHtml();
  if (el.dataset.sig === html) return;
  el.dataset.sig = html;
  el.innerHTML = html;
}

function tsLabel(ts) {
  if (ts == null || ts === '') return '';
  let d;
  if (typeof ts === 'number' || /^\d+(\.\d+)?$/.test(String(ts))) {
    const n = Number(ts);
    d = new Date(n > 1e12 ? n : n * 1000);
  } else d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function clipText(text, max = 420) {
  // Plain-text excerpt for the read-only chat/note layers: strip markdown markers, keep wording honest.
  const str = String(text ?? '').replace(/\r/g, '').replace(/[#*_`>]+/g, '').replace(/\n{2,}/g, '\n').trim();
  const flat = str.replace(/\s+/g, ' ');
  return { text: flat.length > max ? `${flat.slice(0, max)}…` : flat, clipped: flat.length > max };
}

function fleetModeChip(fleet) {
  const badge = fleetModeBadge(fleet);
  const icon = `<i></i>${badge.label}`;
  return `<span class="mode-chip is-${badge.key}">${icon}</span>`;
}

function fleetInspectorView() {
  const sel = state.selectedFleet;
  if (!sel || !sel.roomKey) return null;
  const fleet = fleetSnapshot();
  const room = (fleet.rooms || []).find((r) => r.key === sel.roomKey);
  if (!room) return null;
  const rawRoom = state.realops?.state?.roomStates?.[sel.roomKey] || {};
  const live = fleet.mode === 'live';
  if (sel.seatId) {
    const seat = (room.members || []).find((m) => (m.id || m.name) === sel.seatId);
    if (!seat) return null;
    return { kind: 'seat', fleet, room, rawRoom, seat, live };
  }
  return { kind: 'room', fleet, room, rawRoom, live };
}

function fleetRoomInspectorHtml(view) {
  const { fleet, room, rawRoom, live } = view;
  const seats = Array.isArray(room.members) ? room.members : [];
  const avail = Number(room.operators_available ?? seats.filter((m) => m.available).length);
  const total = Number(room.operators_total ?? seats.length);
  const work = Number(room.working ?? seats.filter((m) => m.working).length);
  const sessKnown = room.sessions != null && Number.isFinite(Number(room.sessions));
  const u = room.usage || {};
  const tokens = ['input_tokens', 'output_tokens', 'reasoning_tokens'].reduce((n, k) => n + Number(u[k] || 0), 0);
  const alerts = Array.isArray(room.alerts) ? room.alerts : (Array.isArray(rawRoom.alerts) ? rawRoom.alerts : []);
  const alertHtml = alerts.length
    ? alerts.slice(0, 5).map((a) => `<div class="alert-row is-${esc(a.severity || 'info')}"><span class="alert-code">${esc(a.code || 'ALERT')}</span><span class="alert-msg">${esc(a.message || '')}</span></div>`).join('')
    : '<p class="insp-note">No active alerts for this room.</p>';
  const ganttN = Array.isArray(rawRoom.gantt) ? rawRoom.gantt.length : null;
  const tasksN = Array.isArray(rawRoom.tasks) ? rawRoom.tasks.length : null;
  const guard = rawRoom.guardrails ? 'reported' : (live ? '—' : 'not in snapshot');
  const active = room.availability === 'active';
  const seatRows = seats.map((m) => {
    const st = fleetSeatStatus(m);
    const id = m.id || m.name;
    const tool = fleetSeatTool(m);
    const clock = m.last_clock || m.note_clock || null;
    const title = [m.name || id, m.role || 'seat', st.label, tool ? `tool ${tool}` : null, clock ? `last ${clock}` : null].filter(Boolean).join(' · ');
    return `<button type="button" class="fleet-seat-row is-${st.key}" role="listitem" data-fleet-seat="${esc(room.key)}:${esc(id)}" style="--dot:${esc(m.color || ROOM_DOT[room.key] || '#8fa0ad')}" title="${esc(title)}">
      <span class="fsr-dot"></span>
      <span class="fsr-main"><span class="fsr-name">${esc(m.name || id)}</span><span class="fsr-sub">${esc(m.role || 'seat')}</span></span>
      <span class="fsr-tag">${st.label}</span>
    </button>`;
  }).join('') || '<p class="insp-note">No seats reported for this room.</p>';
  return `
    <div class="insp-topline">
      <button type="button" class="btn btn-ghost insp-back" data-fleet-back="overview">← Fleet</button>
      ${fleetModeChip(fleet)}
    </div>
    <div class="insp-hero">
      <div class="insp-hero-copy">
        <p class="insp-eyebrow">REAL FLEET · ROOM · READ-ONLY</p>
        <h2 class="insp-title">${esc(room.name || room.key)}</h2>
        <p class="insp-role">${esc(room.key)} · phase ${esc(titleCase(room.phase || '—'))}</p>
      </div>
    </div>
    <div class="tag-line">
      <span class="tag ${active ? 'is-good' : ''}">${active ? 'AVAILABLE' : 'RESERVE'}</span>
      <span class="tag">${avail}/${total} SEATS AVAILABLE</span>
      <span class="tag">${work} WORKING</span>
    </div>
    <p class="section-label">SEATS · REAL FLEET</p>
    <div class="fleet-table" role="list">${seatRows}</div>
    <p class="section-label">ROOM RECORD</p>
    <div class="spec-grid">
      <div class="spec-cell"><dt>Seats</dt><dd class="big">${total}</dd></div>
      <div class="spec-cell"><dt>Available</dt><dd class="big good">${avail}</dd></div>
      <div class="spec-cell"><dt>Working</dt><dd class="big">${work}</dd></div>
      <div class="spec-cell"><dt>Sessions</dt><dd class="big">${sessKnown ? Number(room.sessions) : '—'}</dd></div>
      <div class="spec-cell"><dt>Tokens</dt><dd title="${fmtInt(tokens)}">${fmtCompact(tokens)}</dd></div>
      <div class="spec-cell"><dt>Events</dt><dd>${fmtInt(room.events_total || 0)}</dd></div>
      <div class="spec-cell"><dt>Settled tasks</dt><dd>${Number(room.task_stats?.settled ?? 0)}</dd></div>
      <div class="spec-cell"><dt>Gantt / tasks</dt><dd>${ganttN == null ? '—' : ganttN} / ${tasksN == null ? '—' : tasksN}</dd></div>
    </div>
    <p class="section-label">ROOM ALERTS · GUARDRAILS ${esc(guard).toUpperCase()}</p>
    <div class="alert-list">${alertHtml}</div>
    <div class="insp-actions">
      <button type="button" class="btn btn-ghost" data-fleet-back="overview">← Back to fleet</button>
    </div>
    <p class="insp-note">Real room record${live ? ' from the local read-only API' : ' from the sanitized snapshot'}. Approvals happen in Hermes Desktop, never in this dashboard.</p>
  `;
}

function fleetSeatInspectorHtml(view) {
  const { fleet, room, seat, rawRoom, live } = view;
  const st = fleetSeatStatus(seat);
  const id = seat.id || seat.name;
  const u = seat.usage || {};
  const tokens = ['input_tokens', 'output_tokens', 'reasoning_tokens'].reduce((n, k) => n + Number(u[k] || 0), 0);
  const tools = Array.isArray(seat.tools) ? seat.tools.slice(0, 6) : [];
  const toolHtml = tools.length
    ? tools.map((t, idx) => `<div class="tool-row"><span class="tool-index">${String(idx + 1).padStart(2, '0')}</span><span class="tool-name">${esc(t.name || t.tool || 'tool')}</span><span class="tool-ts">${esc(tsLabel(t.ts) || '')}</span></div>`).join('')
    : `<p class="insp-note">${live ? 'No recent tool call reported for this seat.' : 'Recent tool names were not captured in the sanitized snapshot.'}</p>`;
  const snap = fleet.mode === 'snapshot';
  const desc = seat.description ? clipText(seat.description, 360) : null;
  const note = seat.note ? clipText(seat.note, 420) : null;
  const roomLast = seat.room_last && seat.room_last.text ? clipText(seat.room_last.text, 420) : null;
  const doingText = desc
    ? `${esc(desc.text)}${desc.clipped ? ' <em>(excerpt)</em>' : ''}`
    : (seat.working ? 'Working — no task description reported.' : `Not executing now${snap ? ' · task description not captured in the sanitized snapshot' : ' · no task description reported'}.`);
  const noteBlock = note
    ? `<p class="seat-text">${esc(note.text)}${note.clipped ? ' <em>(excerpt)</em>' : ''}</p>${seat.note_clock ? `<p class="seat-meta">clock ${esc(seat.note_clock)}</p>` : ''}`
    : `<p class="insp-note">${snap ? 'Note text is not captured in the sanitized snapshot.' : 'No assistant note reported for this seat.'}</p>`;
  const lastBlock = roomLast
    ? `<p class="seat-text">${esc(roomLast.text)}${roomLast.clipped ? ' <em>(excerpt)</em>' : ''}</p>${seat.room_last?.clock ? `<p class="seat-meta">clock ${esc(seat.room_last.clock)}</p>` : ''}`
    : `<p class="insp-note">${snap ? 'Room message text is not captured in the sanitized snapshot.' : 'No room message reported for this seat.'}</p>`;
  return `
    <div class="insp-topline">
      <button type="button" class="btn btn-ghost insp-back" data-fleet-back="room" data-fleet-room-key="${esc(room.key)}">← ${esc(room.name || room.key)}</button>
      ${fleetModeChip(fleet)}
    </div>
    <div class="insp-hero">
      <div class="insp-hero-copy">
        <p class="insp-eyebrow">REAL FLEET · SEAT · READ-ONLY</p>
        <h2 class="insp-title">${esc(seat.name || id)}</h2>
        <p class="insp-role">${esc(seat.role || 'Seat')} · ${esc(room.name || room.key)}</p>
      </div>
    </div>
    <div class="tag-line">
      <span class="tag ${st.key === 'working' ? 'is-good' : ''}">SEAT ${st.label === 'AVAILABLE' ? 'OPEN' : st.label}</span>
      ${seat.model ? `<span class="tag">${esc(seat.model)}</span>` : ''}
      <span class="tag">${esc(room.name || room.key)}</span>
    </div>
    <p class="section-label">WHAT THIS SEAT IS DOING</p>
    <div class="seat-activity ${st.key}">
      <div class="seat-activity-head"><span class="working-dot${st.key === 'working' ? '' : ' is-idle'}"></span><span>${st.label}</span>${seat.elapsed != null ? `<b>${esc(fmtElapsedSec(seat.elapsed) || '—')}</b>` : ''}</div>
      <p class="seat-text">${doingText}</p>
    </div>
    <p class="section-label">RECENT TOOLS</p>
    <div class="tool-list">${toolHtml}</div>
    <div class="seat-msg-grid">
      <div><p class="section-label">NOTE ${seat.note_clock ? `· ${esc(seat.note_clock)}` : ''}</p>${noteBlock}</div>
      <div><p class="section-label">LAST ROOM MESSAGE ${seat.room_last?.clock ? `· ${esc(seat.room_last.clock)}` : ''}</p>${lastBlock}</div>
    </div>
    <p class="section-label">SEAT RECORD</p>
    <div class="spec-grid">
      <div class="spec-cell"><dt>Status</dt><dd>${st.label}</dd></div>
      <div class="spec-cell"><dt>Room</dt><dd>${esc(room.name || room.key)}</dd></div>
      <div class="spec-cell"><dt>Sessions</dt><dd>${Number.isFinite(Number(u.sessions)) ? Number(u.sessions) : '—'}</dd></div>
      <div class="spec-cell"><dt>API calls</dt><dd>${Number.isFinite(Number(u.api_calls)) ? Number(u.api_calls) : '—'}</dd></div>
      <div class="spec-cell"><dt>Tokens</dt><dd title="${fmtInt(tokens)}">${fmtCompact(tokens)}</dd></div>
      <div class="spec-cell"><dt>Messages</dt><dd>${seat.messages == null ? '—' : seat.messages}</dd></div>
      <div class="spec-cell"><dt>Last activity</dt><dd>${esc(seat.last_clock || '—')}</dd></div>
      <div class="spec-cell"><dt>Elapsed</dt><dd>${esc(fmtElapsedSec(seat.elapsed) || '—')}</dd></div>
      <div class="spec-cell"><dt>Model</dt><dd>${esc(seat.model || '—')}</dd></div>
      <div class="spec-cell"><dt>Provider</dt><dd>${esc(seat.provider || '—')}</dd></div>
      <div class="spec-cell"><dt>Reasoning</dt><dd>${esc(seat.reasoning_effort || '—')}</dd></div>
      <div class="spec-cell"><dt>Skills</dt><dd>${seat.skill_count == null ? '—' : seat.skill_count}</dd></div>
    </div>
    <div class="insp-actions">
      <button type="button" class="btn btn-ghost" data-fleet-back="room" data-fleet-room-key="${esc(room.key)}">← Back to room</button>
      <button type="button" class="btn btn-ghost" data-fleet-back="overview">Fleet overview</button>
    </div>
    <p class="insp-note">Real Hermes fleet seat${live ? '' : ' (sanitized snapshot) '}. Chats are read-only; approvals and replies happen in Hermes Desktop, never in the dashboard.</p>
  `;
}

function fleetInspectorHtml() {
  const view = fleetInspectorView();
  if (!view) return null;
  return {
    kicker: 'OPS INSPECTOR',
    badge: view.kind === 'seat' ? 'FLEET SEAT' : 'FLEET ROOM',
    html: view.kind === 'seat' ? fleetSeatInspectorHtml(view) : fleetRoomInspectorHtml(view),
  };
}

function buildFleetRoomInspector(key) {
  const view = fleetInspectorHtml();
  if (!view || !state.selectedFleet || state.selectedFleet.roomKey !== key || state.selectedFleet.seatId) return false;
  dom.inspectorKicker.textContent = view.kicker;
  dom.inspectorBadge.textContent = view.badge;
  dom.inspectorBody.innerHTML = view.html;
  dom.inspectorBody.dataset.fleetSig = view.html;
  return true;
}

function buildFleetSeatInspector(roomKey, seatId) {
  const view = fleetInspectorHtml();
  if (!view || state.selectedFleet?.roomKey !== roomKey || state.selectedFleet?.seatId !== seatId) return false;
  dom.inspectorKicker.textContent = view.kicker;
  dom.inspectorBadge.textContent = view.badge;
  dom.inspectorBody.innerHTML = view.html;
  dom.inspectorBody.dataset.fleetSig = view.html;
  return true;
}

function refreshFleetInspector() {
  if (!String(state.inspectorKey || '').startsWith('fleet-')) return;
  const view = fleetInspectorHtml();
  if (!view) {
    state.selectedFleet = null;
    state.inspectorKey = '';
    renderInspector();
    return;
  }
  dom.inspectorKicker.textContent = view.kicker;
  dom.inspectorBadge.textContent = view.badge;
  if (dom.inspectorBody.dataset.fleetSig !== view.html) {
    dom.inspectorBody.innerHTML = view.html;
    dom.inspectorBody.dataset.fleetSig = view.html;
  }
}

function buildBlockInspector(id) {
  const mb = blockState(id);
  const block = state.blocks.find((b) => b.id === id);
  if (!mb || !block) return false;
  dom.inspectorKicker.textContent = 'OPS INSPECTOR';
  dom.inspectorBadge.textContent = 'BLOCK';
  const ports = Array.isArray(block.ports) ? block.ports : [];
  const portsHtml = ports.length
    ? ports.map((p) => `<div class="port-row">
        <span class="port-id">${esc(p.id || '—')}</span>
        <span class="port-flow">${esc(p.flow || '')}</span>
        <span class="port-label">${esc(p.label || '')}</span>
      </div>`).join('')
    : '<p class="insp-note">No ports listed for this sector.</p>';
  const isPower = id === 'power';
  dom.inspectorBody.innerHTML = `
    <h2 class="insp-title">${esc(mb.label)}</h2>
    <div class="tag-line">
      <span class="tag" data-f="blk-mode-tag">AUTO</span>
      <span class="tag">${esc(String(id).toUpperCase())}</span>
      <span class="tag" data-f="blk-svc-tag">STANDBY</span>
      <span class="tag">${block.parts?.length ?? 0} PARTS</span>
    </div>
    <p class="section-label">BLOCK · STATUS</p>
    <div class="spec-grid">
      <div class="spec-cell"><dt>Diorama operator</dt><dd data-f="blk-owner">—</dd></div>
      <div class="spec-cell"><dt>Mode</dt><dd data-f="blk-mode">—</dd></div>
      <div class="spec-cell full"><dt>Service mode</dt><dd data-f="blk-service">STANDBY</dd></div>
      <div class="spec-cell"><dt>Open stage parts</dt><dd data-f="blk-svc-parts">0 / 0</dd></div>
      <div class="spec-cell"><dt>Devices running</dt><dd data-f="blk-devices">—</dd></div>
    </div>
    <p class="section-label">${isPower ? 'THROUGHPUT · SOLAR → POWER' : 'THROUGHPUT · LOAD'}</p>
    <div class="spec-grid">
      <div class="spec-cell"><dt>Throughput</dt><dd class="big good" data-f="blk-rate">—</dd></div>
      <div class="spec-cell"><dt>Queue</dt><dd class="big" data-f="blk-queue">—</dd></div>
      <div class="spec-cell"><dt>Heat</dt><dd class="big" data-f="blk-heat">—</dd></div>
      <div class="spec-cell"><dt>Solar input</dt><dd class="big" data-f="blk-solar">—</dd></div>
      <div class="spec-cell"><dt>${isPower ? 'Power gen' : 'Power draw'}</dt><dd class="big${isPower ? ' good' : ''}" data-f="blk-power">—</dd></div>
      <div class="spec-cell"><dt>Health</dt><dd class="big" data-f="blk-health">—</dd></div>
      <div class="spec-cell full"><dt>Sim task</dt><dd data-f="blk-task">—</dd></div>
    </div>
    <p class="section-label" data-label="block-mode">BLOCK ACTIONS · MODE</p>
    <div class="action-grid" data-group="mode" role="group" aria-label="Block mode">
      <button type="button" class="btn act-btn" data-action="mode-auto" data-block="${esc(id)}" data-mode-btn="auto" aria-pressed="false">MODE AUTO</button>
      <button type="button" class="btn act-btn" data-action="mode-boost" data-block="${esc(id)}" data-mode-btn="boost" aria-pressed="false">MODE BOOST</button>
      <button type="button" class="btn act-btn" data-action="mode-standby" data-block="${esc(id)}" data-mode-btn="standby" aria-pressed="false">MODE STANDBY</button>
    </div>
    <p class="section-label">SERVICE MODE · LOCAL TEARDOWN</p>
    <div class="action-grid" role="group" aria-label="Service mode">
      <button type="button" class="btn act-btn" data-action="service-open" data-block="${esc(id)}" data-svc-btn="open">SERVICE OPEN</button>
      <button type="button" class="btn act-btn" data-action="service-step" data-block="${esc(id)}" data-svc-btn="step" hidden>STEP STAGE</button>
      <button type="button" class="btn act-btn" data-action="service-close" data-block="${esc(id)}" data-svc-btn="close" hidden>CLOSE SERVICE</button>
    </div>
    <p class="section-label">INSPECT · SOLID ISOLATE</p>
    <div class="action-grid" role="group" aria-label="Isolate station">
      <button type="button" class="btn act-btn" data-action="isolate-toggle" data-isolate-btn aria-pressed="${state.isolate ? 'true' : 'false'}">${state.isolate ? 'ISOLATE ON · I' : 'ISOLATE · SOLID DIM · I'}</button>
    </div>
    <p class="section-label">CITY OPS · SIM CREW HERE</p>
    <div class="chip-row" id="blk-agents"></div>
    <p class="section-label" data-label="block-alerts">ALERTS · THIS BLOCK</p>
    <div class="alert-list" id="blk-alerts" data-group="block-alerts"></div>
    <div class="insp-actions">
      <button type="button" class="btn btn-ghost" data-action="focus">Reframe</button>
      <button type="button" class="btn btn-ghost" data-action="clear">Overview</button>
    </div>
    <p class="section-label">PORTS · MONITOR</p>
    <div class="port-list">${portsHtml}</div>
  `;
  return true;
}

function buildAgentInspector(id) {
  const a = agentState(id);
  if (!a) return false;
  dom.inspectorKicker.textContent = 'OPS INSPECTOR';
  dom.inspectorBadge.textContent = 'AGENT';
  const st = modelState();
  const blocks = BLOCK_ORDER.filter((b) => st.blocks[b]);
  const draft = state.dispatchDraft[id] || (a.homeBlock === 'core' ? 'comms' : 'core');
  const options = blocks.map((b) => `<option value="${esc(b)}"${b === draft ? ' selected' : ''}>${esc(st.blocks[b].label)}</option>`).join('');
  dom.inspectorBody.innerHTML = `
    <h2 class="insp-title">${esc(a.name || id)}</h2>
    <div class="tag-line">
      <span class="tag" data-f="ag-status-tag">${esc(statusLabel(a))}</span>
      <span class="tag">${esc(a.role || 'Operator')}</span>
      <span class="tag">HOME ${esc(blockLabel(a.homeBlock).toUpperCase())}</span>
    </div>
    <p class="section-label">OPERATOR · CREW</p>
    <div class="spec-grid">
      <div class="spec-cell"><dt>Role</dt><dd>${esc(a.role || '—')}</dd></div>
      <div class="spec-cell"><dt>Status</dt><dd data-f="ag-status">—</dd></div>
      <div class="spec-cell"><dt>Home block</dt><dd data-f="ag-home">—</dd></div>
      <div class="spec-cell"><dt>Current block</dt><dd data-f="ag-block">—</dd></div>
      <div class="spec-cell"><dt>Held</dt><dd data-f="ag-held">—</dd></div>
      <div class="spec-cell"><dt>Dispatched</dt><dd data-f="ag-dispatched">—</dd></div>
      <div class="spec-cell full"><dt>Sim task</dt><dd data-f="ag-task">—</dd></div>
      <div class="spec-cell full"><dt>Progress</dt><dd data-f="ag-progress">0%</dd><div class="meter"><span data-f="ag-meter"></span></div></div>
    </div>
    <p class="section-label">OPERATOR ACTIONS · HOLD / DISPATCH</p>
    <div class="action-grid" role="group" aria-label="Hold or resume operator">
      <button type="button" class="btn act-btn" data-action="hold" data-agent="${esc(id)}" data-ag-btn="hold">HOLD AGENT</button>
      <button type="button" class="btn act-btn" data-action="resume" data-agent="${esc(id)}" data-ag-btn="resume">RESUME AGENT</button>
    </div>
    <div class="dispatch-row">
      <label class="eyebrow" for="dispatch-target">TO</label>
      <select id="dispatch-target" class="select" aria-label="Dispatch target block">${options}</select>
      <button type="button" class="btn act-btn" data-action="dispatch" data-agent="${esc(id)}">DISPATCH</button>
    </div>
    <div class="action-grid" role="group" aria-label="Recall operator">
      <button type="button" class="btn act-btn" data-action="recall" data-agent="${esc(id)}" data-ag-btn="recall" hidden>RECALL TO HOME</button>
    </div>
    <div class="insp-actions">
      <button type="button" class="btn btn-ghost" data-action="focus">Reframe</button>
      <button type="button" class="btn btn-ghost" data-action="clear">Overview</button>
    </div>
    <p class="insp-note">CC0 diorama operator (${esc(id)}); not a Hermes agent. Task, hold and dispatch live in the local city simulation.</p>
  `;
  return true;
}

function buildEdgeInspector(id) {
  const e = modelState()?.pipeline?.edges?.[id];
  if (!e) return false;
  dom.inspectorKicker.textContent = 'OPS INSPECTOR';
  dom.inspectorBadge.textContent = 'EDGE';
  dom.inspectorBody.innerHTML = `
    <h2 class="insp-title">FLOW <span class="accent">EDGE</span></h2>
    <div class="tag-line">
      <span class="tag" data-f="ed-pipe-tag">PIPELINE --</span>
      <span class="tag">${esc(String(id).toUpperCase())}</span>
    </div>
    <p class="section-label">PIPELINE EDGE · LASER FLOW</p>
    <div class="spec-grid">
      <div class="spec-cell full"><dt>Route</dt><dd data-f="ed-route">—</dd></div>
      <div class="spec-cell"><dt>Pipeline</dt><dd data-f="ed-pipe">—</dd></div>
      <div class="spec-cell"><dt>Rate</dt><dd class="big" data-f="ed-rate">—</dd></div>
      <div class="spec-cell"><dt>In flight</dt><dd class="big" data-f="ed-inflight">—</dd></div>
      <div class="spec-cell"><dt>Queue at target</dt><dd data-f="ed-queue">—</dd></div>
      <div class="spec-cell"><dt>Blocked</dt><dd data-f="ed-blocked">—</dd></div>
      <div class="spec-cell full"><dt>Transferred</dt><dd data-f="ed-xfer">—</dd></div>
    </div>
    <div class="insp-actions">
      <button type="button" class="btn btn-ghost" data-action="clear-edge">Clear edge</button>
      <button type="button" class="btn btn-ghost" data-action="clear">Overview</button>
    </div>
    <p class="insp-note">Pipeline laser edge from the live work-order simulation. Rate and in-flight counts are model values; an empty edge really carries no pulses.</p>
  `;
  return true;
}

function refreshInspectorLive() {
  const key = state.inspectorKey || 'overview';
  const [kind, id] = key.split(':');
  if (!modelState() || !dom.inspectorBody.firstElementChild) return;
  if (kind === 'fleet-room' || kind === 'fleet-seat') { refreshFleetInspector(); return; }
  if (kind === 'block') liveBlockInspector(id);
  else if (kind === 'agent') liveAgentInspector(id);
  else if (kind === 'edge') liveEdgeInspector(id);
  else { liveOverviewInspector(); refreshOverviewRealSection(); }
}

function liveOverviewInspector() {
  const st = modelState();
  if (!st) return;
  const root = dom.inspectorBody;
  const f = (n) => root.querySelector(`[data-f="${n}"]`);
  const pl = st.pipeline;
  const pipeEl = f('ov-pipe');
  if (pipeEl) {
    setText(pipeEl, pl.running ? 'RUN' : 'PAUSED');
    const cls = `big ${pl.running ? 'good' : 'warn'}`;
    if (pipeEl.className !== cls) pipeEl.className = cls;
  }
  const alEl = f('ov-alerts');
  if (alEl) {
    setText(alEl, String(st.alerts.length));
    const cls = `big ${st.alerts.length ? 'warn' : 'good'}`;
    if (alEl.className !== cls) alEl.className = cls;
  }
  setText(f('ov-created'), `${pl.created} / ${pl.shipped}`);
  setText(f('ov-insys'), String(pl.inSystem ?? '—'));
  const dayPct = Math.round((st.world.dayPhase || 0) * 100);
  const solarPct = Math.round((st.world.solarFactor || 0) * 100);
  setText(f('ov-solar'), `DAY ${dayPct}% · SOLAR ${solarPct}%`);
  setText(f('ov-power'), `${Number(st.blocks.power?.powerGen || 0).toFixed(1)} GEN @ ${solarPct}% SOLAR`);
  // Runtime read of the loaded VRM crew (never derived from the ops snapshot / manifest counts alone).
  const crewEl = f('ov-crew-rigs');
  if (crewEl) {
    const loaded = state.crew.length;
    const total = state.crewTotal || state.crewDefs.length || 0;
    setText(crewEl, `${loaded} / ${total} VRM operators loaded`);
    const cls = loaded === total && total > 0 ? 'good' : '';
    if (crewEl.className !== cls) crewEl.className = cls;
    crewEl.dataset.crewRuntime = `${loaded}/${total}`;
  }
  renderAlertList(root.querySelector('#ov-alerts-list'), st.alerts, 3, 'No active city alerts.');
  for (const bid of BLOCK_ORDER) {
    const mb = st.blocks[bid];
    if (!mb) continue;
    const mode = mb.mode === 'service' ? 'service' : String(mb.mode || 'auto');
    const modeEl = f(`ov-b-${bid}-mode`);
    if (modeEl) {
      setText(modeEl, modeTag(mb));
      const cls = `is-${mode}`;
      if (modeEl.className !== cls) modeEl.className = cls;
    }
    const svc = mb.service?.active ? `SVC ${mb.service.stage}/${mb.service.maxStage} · ` : '';
    setText(f(`ov-b-${bid}-sub`), `${svc}Q ${mb.queue}/${mb.queueCapacity} · HEAT ${Math.round((mb.heat || 0) * 100)}% · ${Number(mb.throughput || 0).toFixed(2)}/s`);
  }
  for (const e of Object.values(pl.edges || {})) {
    const rateEl = f(`ov-e-${e.id}-rate`);
    if (rateEl) {
      setText(rateEl, `${Number(e.rate || 0).toFixed(2)}/s`);
      const cls = e.blocked ? 'is-boost' : '';
      if (rateEl.className !== cls) rateEl.className = cls;
    }
    const subEl = f(`ov-e-${e.id}-sub`);
    if (subEl) {
      const tgt = st.blocks[e.to];
      setText(subEl, `${(e.pulses || []).length} in flight · Q ${tgt?.queue ?? e.queue ?? 0}/${tgt?.queueCapacity ?? 8}${e.blocked ? ' · BLOCKED' : ''}${e.transferred ? ` · ${e.transferred} sent` : ''}`);
    }
  }
}

function liveBlockInspector(id) {
  const st = modelState();
  const mb = st?.blocks?.[id];
  if (!mb) return;
  const root = dom.inspectorBody;
  const f = (n) => root.querySelector(`[data-f="${n}"]`);
  const svc = mb.service || { active: false, stage: 0, maxStage: 2, openedParts: 0, partTotal: 0 };
  const mode = mb.mode === 'service' ? 'service' : String(mb.mode || 'auto');
  const owner = st.agents[mb.ownerAgent];
  setText(f('blk-owner'), `${owner?.name || mb.ownerAgent || '—'}${owner?.role ? ` · ${owner.role}` : ''}`);
  setText(f('blk-mode'), mode.toUpperCase());
  const modeTagEl = f('blk-mode-tag');
  if (modeTagEl) {
    setText(modeTagEl, mode.toUpperCase());
    const cls = `tag ${mode === 'boost' ? 'is-warn' : mode === 'service' ? 'is-bad' : mode === 'auto' ? 'is-good' : ''}`;
    if (modeTagEl.className !== cls) modeTagEl.className = cls;
  }
  const svcTag = f('blk-svc-tag');
  if (svcTag) {
    setText(svcTag, svc.active ? `SERVICE ${svc.stage}/${svc.maxStage}` : 'STANDBY');
    const cls = `tag${svc.active ? ' is-bad' : ''}`;
    if (svcTag.className !== cls) svcTag.className = cls;
  }
  const svcEl = f('blk-service');
  if (svcEl) {
    setText(svcEl, svc.active ? `SERVICE STAGE ${svc.stage}/${svc.maxStage} · OPEN` : 'STANDBY');
    const cls = svc.active ? 'warn' : '';
    if (svcEl.className !== cls) svcEl.className = cls;
  }
  setText(f('blk-svc-parts'), `${svc.openedParts ?? 0} / ${svc.partTotal ?? 0}`);
  const devs = mb.devices || {};
  const activeDevs = Object.values(devs).filter((v) => Number(v) > 0.05).length;
  setText(f('blk-devices'), `${activeDevs}/9 ACTIVE`);
  const rate = Number(mb.throughput) || 0;
  const rateEl = f('blk-rate');
  if (rateEl) {
    setText(rateEl, `${rate.toFixed(2)}/s`);
    const cls = `big ${rate > 0.005 ? 'good' : 'warn'}`;
    if (rateEl.className !== cls) rateEl.className = cls;
  }
  const queueEl = f('blk-queue');
  if (queueEl) {
    setText(queueEl, `${mb.queue}/${mb.queueCapacity}`);
    const cls = `big${mb.queue >= mb.queueCapacity ? ' warn' : ''}`;
    if (queueEl.className !== cls) queueEl.className = cls;
  }
  const heatEl = f('blk-heat');
  if (heatEl) {
    setText(heatEl, `${Math.round((mb.heat || 0) * 100)}%`);
    const cls = `big${(mb.heat || 0) >= 0.82 ? ' warn' : ''}`;
    if (heatEl.className !== cls) heatEl.className = cls;
  }
  setText(f('blk-solar'), `${Math.round((mb.solarFactor ?? st.world.solarFactor ?? 0) * 100)}%`);
  setText(f('blk-power'), id === 'power' ? `${Number(mb.powerGen || 0).toFixed(1)}` : `${Number(mb.powerDraw || 0).toFixed(1)}`);
  setText(f('blk-health'), `${Math.round(mb.health ?? 0)}%`);
  setText(f('blk-task'), `${mb.task?.label || '—'} · ${Math.round((mb.task?.progress || 0) * 100)}%`);

  const chips = root.querySelector('#blk-agents');
  if (chips) {
    const list = (mb.agents || []).map((aid) => st.agents[aid]).filter(Boolean);
    const sig = list.map((a) => `${a.id}:${a.status}:${a.held ? 1 : 0}`).join('|') || 'none';
    if (chips.dataset.sig !== sig) {
      chips.dataset.sig = sig;
      chips.innerHTML = list.length
        ? list.map((a) => `<span class="chip ${a.held ? 'is-held' : a.status === 'service' ? 'is-service' : a.status === 'dispatching' ? 'is-dispatching' : ''}" style="--dot:${esc(AGENT_DOT[a.id] || '#5fb7ae')}"><i></i>${esc(a.name)} · ${esc(statusLabel(a))}</span>`).join('')
        : `<span class="insp-note">No operator on station — presence ${Math.round((mb.presenceFactor ?? 1) * 100)}%.</span>`;
    }
  }
  renderAlertList(root.querySelector('#blk-alerts'), st.alerts.filter((a) => a.block === id), 4, 'No active alerts for this block.');

  root.querySelectorAll('[data-mode-btn]').forEach((btn) => {
    const active = !svc.active && mode === btn.dataset.modeBtn;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.disabled = !!svc.active;
  });
  syncIsolateButton();
  const openBtn = root.querySelector('[data-svc-btn="open"]');
  const stepBtn = root.querySelector('[data-svc-btn="step"]');
  const closeBtn = root.querySelector('[data-svc-btn="close"]');
  if (openBtn) { openBtn.hidden = !!svc.active; openBtn.disabled = !!svc.active; }
  if (stepBtn) {
    stepBtn.hidden = !svc.active;
    const atMax = svc.stage >= svc.maxStage;
    stepBtn.disabled = !svc.active || atMax;
    setText(stepBtn, svc.active ? (atMax ? `STAGE ${svc.stage}/${svc.maxStage} · MAX` : `STEP STAGE ${svc.stage}→${svc.stage + 1}`) : 'STEP STAGE');
  }
  if (closeBtn) { closeBtn.hidden = !svc.active; closeBtn.disabled = !svc.active; }
}

function liveAgentInspector(id) {
  const st = modelState();
  const a = st?.agents?.[id];
  if (!a) return;
  const root = dom.inspectorBody;
  const f = (n) => root.querySelector(`[data-f="${n}"]`);
  const key = String(a.status || 'idle').toLowerCase();
  const status = statusLabel(a);
  setText(f('ag-status'), status);
  setText(f('ag-home'), blockLabel(a.homeBlock));
  setText(f('ag-block'), blockLabel(a.block));
  const heldEl = f('ag-held');
  if (heldEl) {
    setText(heldEl, a.held ? 'YES · ON HOLD' : 'NO');
    const cls = a.held ? 'warn' : 'good';
    if (heldEl.className !== cls) heldEl.className = cls;
  }
  setText(f('ag-task'), a.task || '—');
  const prog = Math.max(0, Math.min(100, Math.round(Number(a.progress || 0) * 100)));
  setText(f('ag-progress'), `${prog}%`);
  const meter = f('ag-meter');
  if (meter) meter.style.width = `${prog}%`;
  let disp = '—';
  if (a.status === 'dispatching') disp = `→ ${blockLabel(a.dispatchedTo || a.block)} · ${Math.round(Number(a.travel || 0) * 100)}%`;
  else if (a.block !== a.homeBlock) disp = `AWAY · at ${blockLabel(a.block)}`;
  setText(f('ag-dispatched'), disp);
  const tag = f('ag-status-tag');
  if (tag) {
    setText(tag, status);
    const cls = `tag${key === 'held' ? ' is-warn' : key === 'service' ? ' is-bad' : key === 'working' ? ' is-good' : ''}`;
    if (tag.className !== cls) tag.className = cls;
  }
  const holdBtn = root.querySelector('[data-ag-btn="hold"]');
  if (holdBtn) holdBtn.disabled = !!a.held || a.status === 'dispatching';
  const resumeBtn = root.querySelector('[data-ag-btn="resume"]');
  if (resumeBtn) resumeBtn.disabled = !a.held;
  const dispBtn = root.querySelector('[data-action="dispatch"]');
  if (dispBtn) dispBtn.disabled = !!a.held;
  const recallBtn = root.querySelector('[data-ag-btn="recall"]');
  if (recallBtn) recallBtn.hidden = !(a.block !== a.homeBlock);
}

function liveEdgeInspector(id) {
  const st = modelState();
  const e = st?.pipeline?.edges?.[id];
  if (!e) return;
  const root = dom.inspectorBody;
  const f = (n) => root.querySelector(`[data-f="${n}"]`);
  const running = !!st.pipeline.running;
  setText(f('ed-route'), `${blockLabel(e.from)} → ${blockLabel(e.to)}`);
  setText(f('ed-pipe'), running ? 'RUN' : 'PAUSED');
  const pipeTag = f('ed-pipe-tag');
  if (pipeTag) {
    setText(pipeTag, `PIPELINE ${running ? 'RUN' : 'PAUSED'}`);
    const cls = `tag${running ? '' : ' is-warn'}`;
    if (pipeTag.className !== cls) pipeTag.className = cls;
  }
  setText(f('ed-rate'), `${Number(e.rate || 0).toFixed(2)}/s`);
  setText(f('ed-inflight'), String((e.pulses || []).length));
  const tgt = st.blocks[e.to];
  setText(f('ed-queue'), `${tgt?.queue ?? e.queue ?? 0}/${tgt?.queueCapacity ?? 8}`);
  const blk = f('ed-blocked');
  if (blk) {
    setText(blk, e.blocked ? 'BLOCKED' : 'OPEN');
    const cls = e.blocked ? 'warn' : 'good';
    if (blk.className !== cls) blk.className = cls;
  }
  setText(f('ed-xfer'), String(e.transferred ?? 0));
}

// ------------------------------------------------------------------ systems / inspector actions (delegated, survive re-render)
function handleInspectorAction(action, el) {
  const blockId = el?.dataset?.block || state.selectedBlockId;
  const agentId = el?.dataset?.agent || state.selectedAgentId;
  state.lastAction = action;
  switch (action) {
    case 'mode-auto': if (blockId) modelCall('setBlockMode', blockId, 'auto'); break;
    case 'mode-boost': if (blockId) modelCall('setBlockMode', blockId, 'boost'); break;
    case 'mode-standby': if (blockId) modelCall('setBlockMode', blockId, 'standby'); break;
    case 'service-open': if (blockId) modelCall('startService', blockId); break;
    case 'service-step': if (blockId) modelCall('advanceService', blockId); break;
    case 'service-close': if (blockId) modelCall('closeService', blockId); break;
    case 'isolate-toggle': toggleIsolate(); return;
    case 'hold': if (agentId) modelCall('holdAgent', agentId); break;
    case 'resume': if (agentId) modelCall('resumeAgent', agentId); break;
    case 'dispatch': {
      const sel = $('#dispatch-target', dom.inspectorBody);
      const target = sel?.value;
      if (agentId && target) { state.dispatchDraft[agentId] = target; modelCall('dispatchAgent', agentId, target); }
      break;
    }
    case 'recall': {
      const ag = agentState(agentId);
      if (agentId && ag?.homeBlock) modelCall('dispatchAgent', agentId, ag.homeBlock);
      break;
    }
    case 'clear-edge': clearEdgeSelection(); return;
    case 'focus':
      if (state.selectedBlockId) focusBlock(state.selectedBlockId, { duration: 0.9 });
      else if (state.selectedAgentId) focusAgent(state.selectedAgentId, { duration: 0.9 });
      return;
    case 'clear': goHome(); return;
    default: return;
  }
  refreshAfterAction();
}

function onInspectorClick(ev) {
  const t = ev.target;
  if (!t || typeof t.closest !== 'function') return;
  const backEl = t.closest('[data-fleet-back]');
  if (backEl && dom.inspectorBody?.contains(backEl)) {
    const target = backEl.dataset.fleetBack;
    if (target === 'overview') {
      state.selectedFleet = null;
      setRailTab('fleet');
      renderInspector();
      refreshLiveUi(true);
    } else {
      selectFleetRoom(backEl.dataset.fleetRoomKey || state.selectedFleet?.roomKey);
    }
    return;
  }
  const fRoom = t.closest('[data-fleet-open]');
  if (fRoom && dom.inspectorBody?.contains(fRoom)) { selectFleetRoom(fRoom.dataset.fleetOpen); return; }
  const fSeat = t.closest('[data-fleet-seat]');
  if (fSeat && dom.inspectorBody?.contains(fSeat)) {
    const raw = fSeat.dataset.fleetSeat || '';
    const sep = raw.indexOf(':');
    if (sep > 0) selectFleetSeat(raw.slice(0, sep), raw.slice(sep + 1));
    return;
  }
  const jumpEl = t.closest('[data-rail-jump]');
  if (jumpEl && dom.inspectorBody?.contains(jumpEl)) {
    setRailTab('city');
    if (window.innerWidth <= 900) {
      dom.inspector.classList.remove('is-open');
      dom.indexPanel.classList.add('is-open');
    }
    return;
  }
  const actEl = t.closest('[data-action]');
  if (actEl && dom.inspectorBody.contains(actEl)) {
    if (actEl.disabled) return;
    handleInspectorAction(actEl.dataset.action, actEl);
    return;
  }
  const blkEl = t.closest('[data-select-block]');
  if (blkEl && dom.inspectorBody.contains(blkEl)) { selectBlock(blkEl.dataset.selectBlock); return; }
  const edgeEl = t.closest('[data-select-edge]');
  if (edgeEl && dom.inspectorBody.contains(edgeEl)) selectEdge(edgeEl.dataset.selectEdge);
}

function onInspectorChange(ev) {
  const t = ev.target;
  if (t && t.id === 'dispatch-target' && state.selectedAgentId) {
    state.dispatchDraft[state.selectedAgentId] = t.value;
  }
}

// ------------------------------------------------------------------ world clock + dock readouts
function getClock() {
  if (!state.space || typeof state.space.getClock !== 'function') return null;
  try { return state.space.getClock() || null; } catch { return null; }
}

function clockPct(v) {
  if (typeof v === 'string') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const frac = n > 1 ? n / 100 : n;
  return Math.round(Math.max(0, Math.min(1, frac)) * 100);
}

function refreshWorldClockDom() {
  const c = getClock() || state.clock;
  const dayVal = c?.dayPhase;
  const dayPct = clockPct(dayVal);
  const cyclePct = c ? clockPct(c.loopPhase) : null;
  const solarPct = c ? clockPct(c.solarFactor) : null;
  const periodNum = c && Number.isFinite(Number(c.period)) ? Math.round(Number(c.period)) : null;
  const periodLabel = periodNum != null ? `${periodNum}s` : '--';
  const gen = modelState()?.blocks?.power?.powerGen;

  if (dom.wcDay) dom.wcDay.textContent = dayPct != null ? String(dayPct) : (typeof dayVal === 'string' && dayVal.trim() ? dayVal.trim() : '--');
  if (dom.wcCycle) dom.wcCycle.textContent = `CYCLE ${cyclePct != null ? `${cyclePct}%` : '--'}`;
  if (dom.wcSolar) dom.wcSolar.textContent = solarPct != null ? String(solarPct) : '--';
  if (dom.wcPeriod) dom.wcPeriod.textContent = `GEN ${gen != null ? Number(gen).toFixed(1) : '--'} · LOOP ${periodLabel}`;
  if (dom.dockEnv) dom.dockEnv.textContent = `ANVIL WORKS · DAY ${dayPct != null ? `${dayPct}%` : '--'} · SOLAR ${solarPct != null ? `${solarPct}%` : '--'}`;

  const ec = document.getElementById('env-cycle');
  if (ec) ec.textContent = cyclePct != null ? `${cyclePct}%` : '--';
  const es = document.getElementById('env-solar');
  if (es) es.textContent = solarPct != null ? `${solarPct}%` : '--';
  const ep = document.getElementById('env-period');
  if (ep) ep.textContent = `cycle ${cyclePct != null ? `${cyclePct}%` : '--'} · loop ${periodLabel}`;
  const ed = document.getElementById('env-day');
  if (ed) ed.textContent = dayPct != null ? `${dayPct}%` : (typeof dayVal === 'string' && dayVal.trim() ? dayVal.trim() : '--');
}

function updateDockLive() {
  const st = modelState();
  if (!st) return;
  const pl = st.pipeline;
  const running = !!pl.running;
  if (dom.dockPipeline) {
    setText(dom.dockPipeline, running ? 'RUN' : 'PAUSED');
    dom.dockPipeline.classList.toggle('is-paused', !running);
  }
  setText(dom.dockPipelineSub, `CREATED ${pl.created} · SHIPPED ${pl.shipped} · IN SYSTEM ${pl.inSystem ?? '—'}`);
  const alerts = st.alerts || [];
  setText(dom.dockAlertCount, String(alerts.length));
  if (dom.dockAlertCount) dom.dockAlertCount.classList.toggle('is-warn', alerts.length > 0);
  const latest = [...alerts].sort((a, b) => (b.since ?? 0) - (a.since ?? 0))[0];
  if (dom.dockAlert) {
    setText(dom.dockAlert, latest ? `${latest.code} · ${latest.message}` : 'NO ALERTS');
    const title = latest?.message || 'No active city alerts';
    if (dom.dockAlert.title !== title) dom.dockAlert.title = title;
    dom.dockAlert.classList.toggle('is-warn', !!latest && latest.severity === 'warn');
    dom.dockAlert.classList.toggle('is-crit', !!latest && latest.severity === 'crit');
  }
  const active = BLOCK_ORDER.filter((id) => ['ACTIVE', 'BOOST'].includes(st.blocks[id]?.status)).length;
  const svc = BLOCK_ORDER.filter((id) => st.blocks[id]?.service?.active).length;
  setText(dom.dockCity, `${BLOCK_ORDER.length} BLOCKS · ${active} ACTIVE${svc ? ` · ${svc} SERVICE` : ''} · PIPELINE ${running ? 'RUN' : 'PAUSED'} · ${alerts.length} ALERT${alerts.length === 1 ? '' : 'S'}`);
  if (dom.btnPipeline) {
    const label = running ? 'PAUSE PIPELINE' : 'RUN PIPELINE';
    setText(dom.btnPipeline, label);
    dom.btnPipeline.classList.toggle('is-on', running);
    dom.btnPipeline.setAttribute('aria-pressed', running ? 'true' : 'false');
  }
  if (dom.btnFlow) {
    setText(dom.btnFlow, `FLOW ${state.flowVisible ? 'ON' : 'OFF'}`);
    dom.btnFlow.classList.toggle('is-on', state.flowVisible);
    dom.btnFlow.setAttribute('aria-pressed', state.flowVisible ? 'true' : 'false');
  }
}

function refreshLiveUi(force = false) {
  if (!modelState()) return;
  updateSystemsLive();
  updateFleetPanel();
  updateDockLive();
  if (force) renderInspector();
  else {
    if (inspectorKeyNow() !== state.inspectorKey) renderInspector();
    else refreshInspectorLive();
  }
  syncSkyboardSelection();
}

function refreshAgentReadout() {
  const el = document.getElementById('op-pos');
  if (!el || !state.selectedAgentId) return;
  const rec = crewRecordFor(state.selectedAgentId);
  if (!rec) return;
  const p = rec.obj.position;
  el.textContent = `[${p.x.toFixed(2)}, ${p.z.toFixed(2)}]`;
}

function toggleFlow() {
  const want = !state.flowVisible;
  try { state.flow?.setVisible?.(want); } catch (err) { warnOnce('flow-visible', 'flow setVisible failed', err); }
  state.flowVisible = state.flow?.isVisible ? !!state.flow.isVisible() : want;
  updateDockLive();
  return state.flowVisible;
}

function togglePipeline() {
  const running = !!modelState()?.pipeline?.running;
  modelCall('setPipelineRunning', !running);
  refreshLiveUi(true);
  return !running;
}

// ------------------------------------------------------------------ Gate C: live truth layer (SIM / LIVE / REPLAY)
function fmtReplayClock(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n)) return '--:--:--';
  try { return new Date(n * 1000).toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  catch { return '--:--:--'; }
}

function liveContextForController() {
  const ro = state.realops;
  const st = ro?.state || {};
  const mode = st.mode || state.data?.mode || 'offline';
  let sse = st.sse || 'off';
  if (mode === 'live' && sse === 'off') sse = st.transport === 'polling' ? 'polling' : (st.live ? 'live' : sse);
  return {
    mode, sse, transport: st.transport || null, live: !!st.live,
    lastSuccessAt: st.lastSuccessAt || null, lastError: st.lastError || null,
    fleet: fleetSnapshot(), replay: st.replay || {},
  };
}

function ensureReplayLoaded(range) {
  const ro = state.realops;
  if (!ro || ro.state?.mode !== 'live') return false;
  const rp = ro.state.replay || {};
  const r = Number(range) || Number(rp.range) || 900;
  if (rp.loading) return false;
  if (rp.loadedRange === r && Array.isArray(rp.events) && !rp.error) {
    try { ro.setReplayMode?.('archive'); } catch { /* noop */ }
    return true;
  }
  try { ro.setReplayRange?.(r); return true; } catch { return false; }
}

function setLiveReplayRange(range) {
  const ro = state.realops;
  if (!ro || ro.state?.mode !== 'live') return false;
  const r = Number(range) === 3600 ? 3600 : 900;
  try { ro.setReplayRange?.(r); } catch { return false; }
  state.live?.refresh?.();
  return true;
}

function toggleLiveReplayPlay() {
  const ro = state.realops;
  if (!ro || ro.state?.mode !== 'live') return false;
  const rp = ro.state.replay || {};
  if (rp.loadedRange !== rp.range || !Array.isArray(rp.events) || !rp.events.length) {
    ensureReplayLoaded(rp.range || 900);
    return false;
  }
  try { const playing = ro.toggleReplayPlaying?.(); state.live?.refresh?.(); return !!playing; } catch { return false; }
}

const REPLAY_SPEEDS_UI = [1, 10, 60, 600];
function setLiveReplaySpeed(n) {
  const ro = state.realops;
  if (!ro || ro.state?.mode !== 'live') return false;
  try { const out = ro.setReplaySpeed?.(Number(n)); state.live?.refresh?.(); return out; } catch { return false; }
}

function cycleLiveReplaySpeed() {
  const cur = Number(state.realops?.state?.replay?.speed) || 60;
  const idx = REPLAY_SPEEDS_UI.indexOf(cur);
  const next = REPLAY_SPEEDS_UI[(idx + 1 + REPLAY_SPEEDS_UI.length) % REPLAY_SPEEDS_UI.length];
  return setLiveReplaySpeed(next);
}

function jumpToLiveFromReplay() {
  return setLiveSource('live');
}

function scrubLiveReplay(value) {
  const ro = state.realops;
  if (!ro || ro.state?.mode !== 'live') return false;
  const rp = ro.state.replay || {};
  if (rp.loadedRange !== rp.range) return false;
  try { ro.setReplayPlayhead?.(Number(value)); state.live?.refresh?.(); return true; } catch { return false; }
}

function setLiveSource(src) {
  const want = src === 'live' || src === 'replay' ? src : 'sim';
  if (want === 'replay') {
    if (state.realops?.state?.mode !== 'live') return false;
    ensureReplayLoaded();
  } else {
    try { state.realops?.setReplayMode?.('live'); } catch { /* noop */ }
  }
  const ok = state.live ? state.live.setSource(want) : false;
  if (ok) {
    state.liveSource = want;
    try {
      const u = new URL(location.href);
      if (want === 'sim') u.searchParams.delete('source'); else u.searchParams.set('source', want);
      history.replaceState(null, '', u);
    } catch { /* noop: URL persistence is best-effort */ }
    renderLiveUi(state.live.snapshot());
    if (want === 'replay') ensureReplayLoaded();
    if (window.innerWidth <= 900) setPocket(want === 'sim' ? 'city' : 'wire');
  }
  return ok;
}

function focusLiveEvent({ room, seat, station } = {}) {
  const fleet = fleetSnapshot();
  const rm = (fleet.rooms || []).find((r) => r.key === room);
  const seatExists = !!(seat && rm && (rm.members || []).some((m) => (m.id || m.name) === seat));
  if (seatExists) selectFleetSeat(room, seat, { openDrawer: false });
  const blk = state.blocks.find((b) => b.id === station);
  if (blk) {
    if (!seatExists) selectBlock(station, { focus: false });
    frameBlock(blk, state.reduced ? 0 : 1.05);
  }
  return { room: room || null, seat: seat || null, station: station || null, seatSelected: seatExists };
}

function onLiveRowClick(ev) {
  const row = ev.target?.closest?.('[data-live-row]');
  if (!row) return;
  focusLiveEvent({ room: row.dataset.room, seat: row.dataset.seat, station: row.dataset.station });
}

function onDvrClick(ev) {
  const btn = ev.target?.closest?.('button');
  if (!btn) return;
  if (btn.dataset.dvrRange) { setLiveReplayRange(Number(btn.dataset.dvrRange)); return; }
  if (btn.id === 'dvr-play') toggleLiveReplayPlay();
  else if (btn.id === 'dvr-speed') cycleLiveReplaySpeed();
  else if (btn.id === 'dvr-jump') jumpToLiveFromReplay();
}

function onDvrScrub() {
  if (!dom.dvrScrub) return;
  scrubLiveReplay(Number(dom.dvrScrub.value));
}

function updateTallyBoard(snap) {
  const st = state.stage;
  if (!st?.setTally) return;
  const source = state.liveSource || 'sim';
  const mode = state.realops?.state?.mode || state.data?.mode || 'offline';
  const liveSnap = snap || (state.live ? state.live.snapshot() : null);
  const data = tallyBoardData({
    source, mode,
    counts: fleetSnapshot().counts || {},
    replay: liveSnap?.replay || {},
    replayStatus: liveSnap?.status || '',
    lanes: liveSnap?.lanes || [],
    simRunning: !!modelState()?.pipeline?.running,
    compact: fmtCompact,
  });
  state.tally = data;
  st.setTally(data);
  try { syncPocketNote(); } catch { /* noop */ }
}

function syncPocketNote() {
  if (!dom.pocketNote) return;
  if (window.innerWidth > 900) { dom.pocketNote.hidden = true; return; }
  let text = ''; let show = false;
  if (state.pocket === 'city' && state.tally) {
    const t = state.tally;
    text = `TALLY · ${t.label} — ${t.cells.map((c) => `${c[0]} ${c[1]}`).join(' · ')}`;
    show = true;
  } else if (state.pocket === 'wire' && state.liveSource === 'sim') {
    text = 'SIM source · no live layer — choose LIVE or REPLAY for Live Wire.';
    show = true;
  }
  dom.pocketNote.hidden = !show;
  if (show) setText(dom.pocketNote, text);
}

function renderLiveUi(snap) {
  if (!snap || !dom.liveLayer) return;
  try { updateTallyBoard(snap); } catch { /* tally is cosmetic ledger; never break live UI */ }
  const mode = state.realops?.state?.mode || state.data?.mode || 'offline';
  const replayAllowed = mode === 'live';
  dom.liveLayer.dataset.source = snap.source;
  dom.liveLayer.dataset.status = snap.status;
  const replayBtn = dom.sourceButtons?.find((b) => b.dataset.source === 'replay');
  for (const btn of dom.sourceButtons || []) {
    const src = btn.dataset.source;
    const active = src === snap.source;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.tabIndex = active ? 0 : -1;
    const disabled = src === 'replay' && !replayAllowed;
    btn.disabled = disabled;
    btn.title = disabled
      ? (mode === 'snapshot' ? 'REPLAY disabled · snapshot source' : 'REPLAY disabled · FLEET OFFLINE')
      : `Switch truth source to ${String(src).toUpperCase()}`;
  }
  setText(dom.sourceCurrent, String(snap.source || 'sim').toUpperCase());
  setText(dom.sourceState, String(snap.label || '').replace(/^(SIM|LIVE|REPLAY)\s*·\s*/, ''));
  const simRunning = !!modelState()?.pipeline?.running;
  setText(dom.sourceSim, `SIM FORGE · ${simRunning ? 'RUNNING' : 'PAUSED'}`);
  if (snap.source === 'live') {
    if (snap.status === 'offline') { setText(dom.sourceLamps, 'SEAT LAMPS 0 / 18'); setText(dom.sourceWorking, 'FLEET OFFLINE'); }
    else if (snap.status === 'snapshot') { setText(dom.sourceLamps, 'SEAT LAMPS 0 / 18'); setText(dom.sourceWorking, 'SNAPSHOT · NOT LIVE'); }
    else { setText(dom.sourceLamps, `SEAT LAMPS ${snap.litCount} / ${TOTAL_LAMPS}`); setText(dom.sourceWorking, `WORKING ${snap.workingCount == null ? '—' : snap.workingCount} / ${TOTAL_LAMPS}${snap.lampDrift ? ` · ${snap.litCount} LAMPS` : ''}`); }
  } else if (snap.source === 'replay') {
    setText(dom.sourceLamps, `SEAT LAMPS ${snap.litCount} / ${TOTAL_LAMPS}`);
    setText(dom.sourceWorking, snap.replay?.enabled ? `REPLAY ACTIVE ${snap.litCount} / ${TOTAL_LAMPS}` : 'REPLAY —');
  } else {
    setText(dom.sourceLamps, 'SEAT LAMPS OFF · SIM');
    setText(dom.sourceWorking, mode === 'offline' ? 'FLEET OFFLINE' : (mode === 'snapshot' ? 'SNAPSHOT · NOT LIVE' : 'SIM · LIVE LAYER OFF'));
  }
  if (dom.sourceReplayNote) {
    const note = replayAllowed ? '' : (mode === 'snapshot' ? 'REPLAY DISABLED · SNAPSHOT' : 'REPLAY DISABLED · OFFLINE');
    dom.sourceReplayNote.hidden = !note; setText(dom.sourceReplayNote, note);
  }
  if (dom.sourceWatermark) setText(dom.sourceWatermark, snap.source === 'sim' ? 'SIM' : (snap.source === 'live' ? 'LIVE' : 'REPLAY'));
  if (replayBtn) replayBtn.title = replayAllowed ? 'Switch truth source to REPLAY' : (mode === 'snapshot' ? 'REPLAY disabled · snapshot source' : 'REPLAY disabled · FLEET OFFLINE');
  dom.livePanel.hidden = snap.source === 'sim';
  if (snap.source === 'sim') return;
  const playing = snap.source === 'replay' && snap.replay?.playing;
  setText(dom.liveStateLabel, `${snap.label || ''}${playing ? ' · PLAYING' : ''}`);
  if (dom.liveStale) {
    dom.liveStale.hidden = !snap.stale;
    setText(dom.liveStale, snap.stale ? 'STALE · SSE dropped — showing last read only, polling for live data' : '');
  }
  const showLanes = (snap.source === 'live' && ['live', 'poll', 'stale'].includes(snap.status)) || (snap.source === 'replay' && !!snap.replay?.enabled);
  if (dom.wireLanes) dom.wireLanes.hidden = !showLanes;
  if (dom.liveIdle) { dom.liveIdle.hidden = !snap.idleText; setText(dom.liveIdle, snap.idleText || ''); }
  if (dom.liveMessage) { const msg = snap.message || (snap.lampDrift ? `LAMP DRIFT — API reports ${snap.workingCount} working, ${snap.litCount} seat lamps mapped` : ''); dom.liveMessage.hidden = !msg; setText(dom.liveMessage, msg || ''); }
  if (dom.replayDvr) {
    dom.replayDvr.hidden = snap.source !== 'replay';
    if (snap.source === 'replay') {
      const rp = snap.replay || {};
      for (const btn of dom.dvrRangeBtns || []) {
        const r = Number(btn.dataset.dvrRange);
        btn.classList.toggle('is-active', rp.range === r);
        btn.disabled = !rp.available || !!rp.loading;
      }
      if (dom.dvrPlay) { dom.dvrPlay.disabled = !rp.enabled; setText(dom.dvrPlay, rp.playing ? 'PAUSE' : 'PLAY'); }
      if (dom.dvrSpeed) { dom.dvrSpeed.disabled = !rp.available || !!rp.loading; const sp = Number(rp.speed) || 60; setText(dom.dvrSpeed, `${sp}×`); dom.dvrSpeed.title = `Replay speed ${sp}×`; }
      if (dom.dvrJump) { dom.dvrJump.disabled = !rp.available; }
      if (dom.dvrScrub) {
        dom.dvrScrub.disabled = !rp.enabled;
        if (rp.enabled && rp.from != null && rp.to != null && rp.to > rp.from) {
          const min = String(rp.from), max = String(rp.to), step = String(Math.max(0.01, (rp.to - rp.from) / 500));
          if (dom.dvrScrub.min !== min) dom.dvrScrub.min = min;
          if (dom.dvrScrub.max !== max) dom.dvrScrub.max = max;
          if (dom.dvrScrub.step !== step) dom.dvrScrub.step = step;
          dom.dvrScrub.value = String(rp.playhead ?? rp.to);
        } else { dom.dvrScrub.min = '0'; dom.dvrScrub.max = '1'; dom.dvrScrub.value = '0'; }
      }
      if (dom.dvrTime) {
        const txt = rp.available
          ? (rp.error ? 'REPLAY UNAVAILABLE' : rp.loading ? 'LOADING…' : (rp.enabled ? `${fmtReplayClock(rp.playhead)} / ${fmtReplayClock(rp.to)} · ${rp.rangeLabel}` : `NOT LOADED · ${rp.rangeLabel}`))
          : rp.statusText || 'REPLAY DISABLED';
        setText(dom.dvrTime, txt);
      }
      if (dom.dvrDisabled) {
        const dis = !rp.available || rp.error;
        dom.dvrDisabled.hidden = !dis;
        setText(dom.dvrDisabled, rp.error ? 'REPLAY UNAVAILABLE' : (rp.available ? '' : (rp.statusText || 'REPLAY DISABLED')));
      }
    }
  }
  if (showLanes && dom.wireLanes) {
    const sig = snap.source + '|' + snap.lanes.map((l) => l.key + ':' + l.rows.map((r) => `${r.id}:${r.pulse}`).join(',')).join(';');
    if (sig !== state.liveLaneSig) {
      state.liveLaneSig = sig;
      for (const lane of snap.lanes) {
        const col = dom.wireLanes.querySelector(`[data-lane="${lane.key}"]`);
        if (!col) continue;
        const count = col.querySelector('[data-lane-count]');
        if (count) setText(count, String(lane.rows.length));
        const rowsEl = col.querySelector('[data-lane-rows]');
        if (!rowsEl) continue;
        rowsEl.innerHTML = lane.rows.length ? lane.rows.map((r) => (
          `<button type="button" class="wire-row" role="listitem" data-live-row data-room="${esc(r.room)}" data-seat="${esc(r.seatId || '')}" data-station="${esc(r.station)}" title="${esc(`${r.clock} · ${r.seatName} · ${r.tool} · ${r.kind} → ${STATION_LABEL[r.station] || r.station}`)}" aria-label="Focus ${esc(r.seatName)} · ${esc(r.tool)} · ${esc(r.kind)} at ${esc(STATION_LABEL[r.station] || r.station)}" style="--pulse:${esc(String(r.pulse))}">` +
            `<i class="wire-pulse" aria-hidden="true"></i><span class="w-clock">${esc(r.clock)}</span><span class="w-seat">${esc(r.seatName)}</span><span class="w-tool">${esc(r.tool)}</span><span class="w-kind">${esc(r.kind)}</span></button>`
        )).join('') : '<p class="wire-empty">—</p>';
      }
    }
  }
}

function setPocket(mode) {
  const want = mode === 'fleet' || mode === 'wire' ? mode : 'city';
  state.pocket = want;
  for (const b of $$('.pocket-tab')) {
    const on = b.dataset.pocket === want;
    b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  }
  if (want === 'fleet') {
    dom.inspector?.classList.remove('is-open');
    dom.indexPanel?.classList.add('is-open');
  } else {
    dom.indexPanel?.classList.remove('is-open');
    if (want === 'city') dom.inspector?.classList.remove('is-open');
  }
  if (want === 'wire') dom.liveLayer?.classList.add('pocket-wire');
  else dom.liveLayer?.classList.remove('pocket-wire');
  try { syncPocketNote(); } catch { /* noop */ }
  return want;
}

function bindTablistKeyboard(container, selector, activate, isDisabled = () => false) {
  if (!container) return;
  container.addEventListener('keydown', (ev) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
    const tabs = [...container.querySelectorAll(selector)].filter((t) => !isDisabled(t));
    if (!tabs.length) return;
    const cur = tabs.indexOf(document.activeElement);
    let next = cur < 0 ? 0 : cur;
    if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = tabs.length - 1;
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (cur + 1 + tabs.length) % tabs.length;
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (cur - 1 + tabs.length) % tabs.length;
    ev.preventDefault();
    const tab = tabs[next];
    if (tab) { tab.focus(); try { activate(tab); } catch { /* noop */ } }
  });
}

function initLiveLayer() {
  if (!dom.liveLayer || state.live) return;
  try {
    state.live = createLiveController({
      getContext: liveContextForController,
      stage: state.stage,
      onChange: (snap) => { try { renderLiveUi(snap); } catch (err) { warnOnce('live-ui', 'live UI render failed', err); } },
    });
    for (const btn of dom.sourceButtons || []) btn.addEventListener('click', () => setLiveSource(btn.dataset.source));
    for (const btn of $$('.pocket-tab')) btn.addEventListener('click', () => setPocket(btn.dataset.pocket));
    bindTablistKeyboard(dom.liveLayer.querySelector('.source-switch'), '[role="tab"]', (b) => { if (!b.disabled) b.click(); }, (b) => !!b.disabled);
    bindTablistKeyboard(dom.pocketTabs, '.pocket-tab', (b) => b.click());
    window.addEventListener('resize', () => { try { syncPocketNote(); } catch { /* noop */ } });
    if (dom.wireLanes) dom.wireLanes.addEventListener('click', onLiveRowClick);
    if (dom.replayDvr) dom.replayDvr.addEventListener('click', onDvrClick);
    if (dom.dvrScrub) {
      dom.dvrScrub.addEventListener('input', onDvrScrub);
      dom.dvrScrub.addEventListener('change', onDvrScrub);
    }
    const q = new URLSearchParams(location.search).get('source');
    let initial = q === 'live' || q === 'replay' ? q : 'sim';
    if (initial === 'replay' && state.realops?.state?.mode !== 'live') initial = 'sim';
    if (initial === 'replay') ensureReplayLoaded();
    const ok = state.live.setSource(initial);
    state.liveSource = ok ? initial : state.live.snapshot().source;
    if (ok && initial === 'replay') ensureReplayLoaded();
    renderLiveUi(state.live.snapshot());
    setPocket(state.liveSource === 'sim' ? 'city' : 'wire');
  } catch (err) {
    console.error('[foundry-city] live layer init failed', err);
    state.live = null;
  }
}

// ------------------------------------------------------------------ UI rendering (chrome)
function updateChrome() {
  const d = state.data;
  if (!d) return;
  const live = d.mode === 'live';
  const offline = d.mode === 'offline';
  dom.pillSource.classList.toggle('is-snapshot', !live);
  dom.pillSource.querySelector('span').textContent = live
    ? 'LIVE · LOCAL API'
    : (offline ? 'FLEET OFFLINE' : `SNAPSHOT · ${hhmm(d.generated_at || d.fetched_at)}`);
  const ro = state.realops?.state || null;
  dom.pillSource.title = `Real ops data · ${d.source || ''}${ro ? ` · transport ${ro.transport || '—'}${ro.sse && ro.sse !== 'off' ? ` · sse ${ro.sse}` : ''}` : ''}${d.fetched_at ? ` · fetched ${d.fetched_at}` : ''}`;
  dom.pillSource.dataset.mode = d.mode || '';
  if (ro) {
    dom.pillSource.dataset.transport = ro.transport || '';
    dom.pillSource.dataset.sse = ro.sse || '';
  }
  if (dom.pillCity) dom.pillCity.textContent = 'CITY OPS · SIM';
  if (dom.systemsCount) dom.systemsCount.textContent = state.railTab === 'city'
    ? 'CITY OPS · SIM'
    : (offline ? 'FLEET OFFLINE' : (live ? 'REAL FLEET · LIVE' : 'REAL FLEET · SNAPSHOT'));
  if (dom.railEyebrow) dom.railEyebrow.textContent = state.railTab === 'city' ? 'CITY OPS RAIL' : 'FLEET RAIL';
}

function updateClock() {
  const now = new Date();
  if (dom.clockTime) dom.clockTime.textContent = now.toLocaleTimeString('en-GB', { hour12: false });
  if (dom.clockDate) dom.clockDate.textContent = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
}

// ------------------------------------------------------------------ pointer + keyboard
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = null;

function setRay(clientX, clientY) {
  const rect = dom.canvas.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
}

function pickAt(clientX, clientY) {
  setRay(clientX, clientY);
  if (!state.parts.length) return null;
  const visible = state.parts.filter((p) => p.obj.visible).map((p) => p.obj);
  const hits = raycaster.intersectObjects(visible, true);
  if (!hits.length) return null;
  let o = hits[0].object;
  while (o && !o.userData?.partName) o = o.parent;
  return o?.userData?.partName || null;
}

function pickEdgeAt(clientX, clientY) {
  if (!state.flow || !state.flowVisible) return null;
  setRay(clientX, clientY);
  try {
    const hit = state.flow.pick(raycaster);
    if (!hit) return null;
    if (typeof hit === 'string') return hit;
    return hit.edgeId || hit.id || hit.edge || null;
  } catch (err) {
    warnOnce('flow-pick', 'flow pick failed', err);
    return null;
  }
}

function pickSourceLever(clientX, clientY) {
  const g = state.stage?._parts?.sourceLeverGroup;
  if (!g) return false;
  setRay(clientX, clientY);
  try { return raycaster.intersectObject(g, true).length > 0; } catch { return false; }
}

function sourceLeverScreenPoint() {
  const g = state.stage?._parts?.sourceLeverGroup;
  if (!g || !camera) return null;
  try {
    const v = new THREE.Vector3(0, 0.55, 0);
    g.localToWorld(v); v.project(camera);
    return { x: Math.round((v.x * 0.5 + 0.5) * window.innerWidth), y: Math.round((-v.y * 0.5 + 0.5) * window.innerHeight), z: v.z };
  } catch { return null; }
}

function cycleLiveSource() {
  const order = ['sim', 'live', 'replay'];
  const cur = state.liveSource || 'sim';
  const start = Math.max(0, order.indexOf(cur));
  for (let i = 1; i <= order.length; i++) {
    const want = order[(start + i) % order.length];
    if (want === 'replay' && state.realops?.state?.mode !== 'live') continue;
    if (setLiveSource(want)) return want;
  }
  return cur;
}

function tooltipTextFor(p) {
  const st = modelState();
  if (p.isCharacter) {
    const a = st?.agents?.[p.crewDef?.id];
    return `${p.crewDef?.name || 'Operator'} · ${a ? statusLabel(a) : 'IDLE'}`;
  }
  const mb = st?.blocks?.[p.sector];
  const b = state.blocks.find((x) => x.id === p.sector);
  if (mb) return `${b?.label || mb.label} · ${statusLabel({ status: mb.mode === 'service' ? 'service' : mb.status })}${mb.mode === 'service' ? '' : ` · ${mb.mode.toUpperCase()}`}`;
  return b ? `${b.label} · AUTO` : 'RELAY HUB';
}

function handleCanvasPick(name) {
  if (!name) { clearSelection(); return; }
  const p = state.partByName.get(name);
  if (!p) { clearSelection(); return; }
  if (p.isCharacter) { selectAgent(p.crewDef?.id); return; }
  const block = state.blocks.find((b) => b.id === p.sector);
  if (block) selectBlock(block.id); else clearSelection();
}

function bindPointer() {
  dom.canvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    downPos = { x: ev.clientX, y: ev.clientY };
  });
  dom.canvas.addEventListener('pointerup', (ev) => {
    if (!downPos) return;
    const moved = Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y);
    downPos = null;
    if (moved > 5) return;
    const skyHit = pickSkyAt(ev.clientX, ev.clientY);
    if (skyHit && handleSkyRegion(skyHit)) return;
    if (pickSourceLever(ev.clientX, ev.clientY)) { cycleLiveSource(); return; }
    const edgeId = pickEdgeAt(ev.clientX, ev.clientY);
    if (edgeId) { selectEdge(edgeId); return; }
    handleCanvasPick(pickAt(ev.clientX, ev.clientY));
  });
  dom.canvas.addEventListener('pointermove', (ev) => {
    if (ev.buttons) { dom.tooltip.hidden = true; return; }
    const skyHit = pickSkyAt(ev.clientX, ev.clientY);
    if (skyHit) {
      dom.tooltip.hidden = false;
      dom.tooltip.textContent = skyRegionLabel(skyHit);
      dom.tooltip.style.left = `${Math.min(window.innerWidth - 260, ev.clientX + 14)}px`;
      dom.tooltip.style.top = `${Math.max(8, ev.clientY - 30)}px`;
      dom.canvas.style.cursor = 'pointer';
      return;
    }
    if (pickSourceLever(ev.clientX, ev.clientY)) {
      dom.tooltip.hidden = false;
      dom.tooltip.textContent = 'SOURCE LEVER · click to cycle SIM / LIVE / REPLAY';
      dom.tooltip.style.left = `${Math.min(window.innerWidth - 280, ev.clientX + 14)}px`;
      dom.tooltip.style.top = `${Math.max(8, ev.clientY - 30)}px`;
      dom.canvas.style.cursor = 'pointer';
      return;
    }
    const name = pickAt(ev.clientX, ev.clientY);
    if (!name) { dom.tooltip.hidden = true; dom.canvas.style.cursor = ''; return; }
    const p = state.partByName.get(name);
    if (!p) { dom.tooltip.hidden = true; return; }
    dom.tooltip.hidden = false;
    dom.tooltip.textContent = tooltipTextFor(p);
    dom.tooltip.style.left = `${Math.min(window.innerWidth - 260, ev.clientX + 14)}px`;
    dom.tooltip.style.top = `${Math.max(8, ev.clientY - 30)}px`;
    dom.canvas.style.cursor = 'pointer';
  });
  dom.canvas.addEventListener('pointerleave', () => { dom.tooltip.hidden = true; dom.canvas.style.cursor = ''; });
}

function bindUi() {
  dom.btnFx.addEventListener('click', () => setFx(!state.fx));
  dom.btnReset?.addEventListener('click', () => goHome());
  dom.btnFlow?.addEventListener('click', () => toggleFlow());
  dom.btnPipeline?.addEventListener('click', () => togglePipeline());
  dom.btnSky?.addEventListener('click', () => openSkyConsole('city'));
  dom.btnSkyMobile?.addEventListener('click', () => { closeDrawers(); openSkyConsole('city'); });
  dom.btnPalette?.addEventListener('click', () => { if (state.palette?.isOpen?.()) closePalette(); else openPalette(); });
  for (const tab of dom.railTabs) tab.addEventListener('click', () => setRailTab(tab.dataset.railTab));
  if (dom.fleetList && !dom.fleetList.dataset.bound) {
    dom.fleetList.dataset.bound = '1';
    dom.fleetList.addEventListener('click', onFleetRailClick);
  }
  dom.inspectorBody?.addEventListener('click', onInspectorClick);
  dom.inspectorBody?.addEventListener('change', onInspectorChange);
  if (!state.palette) {
    try {
      state.palette = createPalette({ getCommands: buildPaletteCommands, onRun: runPaletteCommand });
    } catch (err) {
      console.warn('[foundry-city] palette init failed', err);
      state.palette = null;
    }
  }
  dom.viewStrip.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-view]');
    if (btn) setView(btn.dataset.view);
  });
  dom.btnIndexOpen.addEventListener('click', () => { dom.inspector.classList.remove('is-open'); dom.indexPanel.classList.toggle('is-open'); });
  dom.btnInspectorOpen.addEventListener('click', () => { dom.indexPanel.classList.remove('is-open'); dom.inspector.classList.toggle('is-open'); });
  dom.btnIndexClose.addEventListener('click', () => dom.indexPanel.classList.remove('is-open'));
  dom.btnInspectorClose.addEventListener('click', () => dom.inspector.classList.remove('is-open'));

  window.addEventListener('keydown', (ev) => {
    const el = ev.target;
    const tag = el?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;
    const onButton = tag === 'button' || tag === 'a' || tag === 'summary';
    const inOverlay = !!(el?.closest && el.closest('#sky-console, #palette'));
    if (ev.key === 'Escape') {
      if (state.palette?.isOpen?.()) { closePalette(); return; }
      if (state.skyConsole?.isOpen?.()) { closeSkyConsole(); return; }
      closeDrawers();
      clearSelection();
    } else if ((ev.key === 'b' || ev.key === 'B') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (state.skyConsole?.isOpen?.()) closeSkyConsole(); else openSkyConsole('city');
    } else if (inOverlay) {
      return;
    } else if (ev.key === 'r' || ev.key === 'R') {
      goHome();
    } else if (ev.key === 'f' || ev.key === 'F') {
      setFx(!state.fx);
    } else if (ev.key === 'l' || ev.key === 'L') {
      toggleFlow();
    } else if ((ev.key === 'i' || ev.key === 'I') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      toggleIsolate();
    } else if ((ev.key === ' ' || ev.code === 'Space') && !onButton && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      ev.preventDefault();
      togglePipeline();
    } else if (/^[1-6]$/.test(ev.key)) {
      const id = BLOCK_ORDER[Number(ev.key) - 1];
      if (id) setView(id);
    }
  });

  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  mq.addEventListener?.('change', (e) => {
    state.reduced = e.matches;
    try { state.space?.setReducedMotion?.(state.reduced); } catch { /* noop */ }
    try { state.flow?.setReducedMotion?.(state.reduced); } catch { /* noop */ }
    try { state.skyboard?.setReducedMotion?.(state.reduced); } catch { /* noop */ }
    if (state.model && state.crew.length) initActivity();
    state.inspectorKey = '';
    renderInspector();
    refreshLiveUi(true);
  });
}

function setFx(on) {
  state.fx = !!on;
  dom.btnFx.classList.toggle('is-on', state.fx);
  const span = dom.btnFx.querySelector('span');
  if (span) span.textContent = state.fx ? 'FX ON' : 'FX OFF';
}

// ------------------------------------------------------------------ render loop
// V4.1: selection is drawn by the stage's machined deck collar; no red Box3Helper cage.
function updateSelectionBox() { /* collar is positioned by syncStageSelection() on selection change */ }

function animate() {
  requestAnimationFrame(animate);
  const frameStart = performance.now();
  if (renderer) renderer.info.reset();
  const dt = threeClock.getDelta();
  const t = threeClock.elapsedTime;

  if (state.space) {
    try { state.space.update(dt, t); } catch (err) { warnOnce('space-update', 'space update failed', err); }
  }
  controls.update();

  if (!state.reduced) {
    for (const pm of state.pulse) {
      const pbase = pm.m.userData?.v41PulseBase ?? pm.base;
      pm.m.emissiveIntensity = Math.max(0, pbase * (1 + pm.amp * Math.sin(t * pm.speed + pm.phase)));
    }
  }

  // Phase C simulation: model ticks at real (clamped) dt even under reduced motion so management keeps moving.
  const simDt = Math.min(Math.max(dt, 0), 0.1);
  state.simTime += simDt;
  const simT = state.simTime;
  const clock = getClock();
  state.clock = clock;
  if (state.model) {
    try { state.model.tick(simDt, { solarFactor: clock?.solarFactor, dayPhase: clock?.dayPhase }); } catch (err) { warnOnce('model-tick', 'city model tick failed', err); }
  }
  if (state.activity) {
    try { state.activity.update(simDt, simT); } catch (err) { warnOnce('activity-update', 'city activity update failed', err); }
  } else if (!state.reduced) {
    for (const c of state.crew) c.crew?.update(dt, t);
  }
  if (state.devices) {
    try { state.devices.update(simDt, simT); } catch (err) { warnOnce('devices-update', 'devices update failed', err); }
  }
  if (state.flow) {
    try { state.flow.update(simDt, simT); } catch (err) { warnOnce('flow-update', 'flow update failed', err); }
  }
  // Phase D: archive replay playback + in-world sky board (reads model + realops state).
  if (state.realops) {
    try { state.realops.tick(simDt); } catch (err) { warnOnce('realops-tick', 'real ops tick failed', err); }
  }
  if (state.live) {
    try { state.live.tick(dt); } catch (err) { warnOnce('live-tick', 'live layer tick failed', err); }
  }
  if (state.skyboard) {
    try { state.skyboard.update(dt, t); } catch (err) { warnOnce('skyboard-update', 'sky board update failed', err); }
  }
  if (state.stage) {
    try { state.stage.update(simDt, simT); } catch (err) { warnOnce('stage-update', 'stage update failed', err); }
  }

  updateSelectionBox();

  state.clockTick += dt;
  if (state.clockTick > 0.2) {
    state.clockTick = 0;
    refreshWorldClockDom();
    refreshAgentReadout();
    refreshLiveUi();
    if (state.skyConsole?.isOpen?.()) {
      try { state.skyConsole.update(); } catch (err) { warnOnce('sky-console-update', 'sky console update failed', err); }
    }
  }

  if (state.fx) composer.render();
  else renderer.render(scene, camera);

  // Gate C perf: total draw calls across every renderer pass in this frame (not just the last post pass)
  const frameEnd = performance.now();
  const P = state.perf;
  P.lastDrawCalls = renderer.info.render.calls;
  P.lastTriangles = renderer.info.render.triangles;
  P.lastFrameMs = frameEnd - frameStart;
  P.windowMs += dt * 1000; P.windowFrames += 1; P.samples += 1;
  if (P.windowMs >= 1000) { P.fps = P.windowFrames * 1000 / P.windowMs; P.lastWindowMs = P.windowMs; P.lastWindowFrames = P.windowFrames; P.windowMs = 0; P.windowFrames = 0; }
}

function skyboardRegionScreen(id) {
  const sb = state.skyboard;
  if (!sb) return null;
  try {
    const rect = dom.canvas?.getBoundingClientRect?.() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    // Own projection from the board mesh's world matrix + the region rect (canvas px).
    // Used as ground truth for the helper's contract (CSS client point of the region centre).
    let own = null;
    const region = typeof sb.getRegion === 'function' ? sb.getRegion(id) : null;
    const rr = region?.rect;
    const mesh = sb.mesh;
    if (rr && mesh && camera) {
      const cw = sb.canvas?.width || 1280;
      const ch = sb.canvas?.height || 720;
      try { sb.group?.updateMatrixWorld?.(true); } catch { /* noop */ }
      mesh.updateMatrixWorld?.(true);
      camera.updateMatrixWorld?.();
      const cx = rr[0] + rr[2] / 2;
      const cy = rr[1] + rr[3] / 2;
      const local = new THREE.Vector3(cx / cw - 0.5, 0.5 - cy / ch, 0).applyMatrix4(mesh.matrixWorld).project(camera);
      if (Number.isFinite(local.x) && Number.isFinite(local.y)) {
        own = {
          x: rect.left + (local.x * 0.5 + 0.5) * rect.width,
          y: rect.top + (-local.y * 0.5 + 0.5) * rect.height,
        };
      }
    }
    let p = null;
    if (typeof sb.getRegionScreenPoint === 'function') {
      try { p = sb.getRegionScreenPoint(id, camera, rect); } catch { p = null; }
    }
    let x = p ? Number(p.x ?? p[0]) : NaN;
    let y = p ? Number(p.y ?? p[1]) : NaN;
    if (p && (p.ndc === true || p.space === 'ndc')) {
      x = rect.left + (x * 0.5 + 0.5) * rect.width;
      y = rect.top + (-y * 0.5 + 0.5) * rect.height;
    } else if (p && p.space === 'normalized') {
      x = rect.left + x * rect.width;
      y = rect.top + y * rect.height;
    }
    const inCanvas = Number.isFinite(x) && Number.isFinite(y)
      && x >= rect.left - 2 && x <= rect.left + rect.width + 2
      && y >= rect.top - 2 && y <= rect.top + rect.height + 2;
    // Accept the module point only when it agrees with the mesh projection (<= 3 px).
    const moduleOk = inCanvas && (!own || (Math.abs(x - own.x) <= 3 && Math.abs(y - own.y) <= 3));
    if (!moduleOk) {
      if (!own) return null;
      x = own.x;
      y = own.y;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, nx: (x - rect.left) / (rect.width || 1), ny: (y - rect.top) / (rect.height || 1), regionId: id, source: moduleOk ? 'module' : 'app-projection' };
  } catch (err) {
    warnOnce('skyboard-screen', 'sky board region screen failed', err);
    return null;
  }
}

function skyboardPickAt(clientX, clientY) {
  const hit = pickSkyAt(clientX, clientY);
  if (!hit) return null;
  return { regionId: hit.regionId, label: skyRegionLabel(hit), canvasPoint: hit.canvasPoint || null };
}

function clickSkyRegion(id) {
  const pt = skyboardRegionScreen(id);
  if (!pt) return false;
  const el = dom.canvas;
  const opts = { clientX: pt.x, clientY: pt.y, bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
    return true;
  } catch (err) {
    warnOnce('sky-click-region', 'synthetic sky click failed', err);
    return false;
  }
}

// ------------------------------------------------------------------ window QA API
function buildPublicApi() {
  const actions = {
    holdAgent: (id) => { const r = modelCall('holdAgent', id); refreshLiveUi(true); return r; },
    resumeAgent: (id) => { const r = modelCall('resumeAgent', id); refreshLiveUi(true); return r; },
    dispatchAgent: (id, target) => { const r = modelCall('dispatchAgent', id, target); refreshLiveUi(true); return r; },
    setBlockMode: (id, mode) => { const r = modelCall('setBlockMode', id, mode); refreshLiveUi(true); return r; },
    startService: (id) => { const r = modelCall('startService', id); refreshLiveUi(true); return r; },
    advanceService: (id) => { const r = modelCall('advanceService', id); refreshLiveUi(true); return r; },
    closeService: (id) => { const r = modelCall('closeService', id); refreshLiveUi(true); return r; },
    setPipelineRunning: (on) => { const r = modelCall('setPipelineRunning', !!on); refreshLiveUi(true); return r; },
    setFlowVisible: (on) => {
      try { state.flow?.setVisible?.(!!on); } catch (err) { warnOnce('flow-visible', 'flow setVisible failed', err); }
      state.flowVisible = state.flow?.isVisible ? !!state.flow.isVisible() : !!on;
      updateDockLive();
      return state.flowVisible;
    },
    selectEdge: (id) => { selectEdge(id); return state.selectedEdge; },
    toggleFlow,
    togglePipeline,
    toggleIsolate,
    setIsolate: (on) => toggleIsolate(on),
    setTheme: (name) => applyStageTheme(name),
    setSource: (src) => setLiveSource(src),
    cycleSource: () => cycleLiveSource(),
    liveRefresh: () => { try { updateChrome(); updateFleetPanel(); state.live?.refresh?.(); } catch { /* noop */ } return state.live ? state.live.snapshot() : null; },
    setLiveReplayRange: (range) => setLiveReplayRange(range),
    setLiveReplaySpeed: (n) => setLiveReplaySpeed(n),
    jumpToLive: () => jumpToLiveFromReplay(),
    toggleLiveReplayPlay: () => toggleLiveReplayPlay(),
    scrubLiveReplay: (value) => scrubLiveReplay(value),
    focusLiveEvent: (spec) => focusLiveEvent(spec || {}),
  };
  return {
    state,
    get model() { return state.model; },
    get flow() { return state.flow; },
    get activity() { return state.activity; },
    get devices() { return state.devices; },
    get realops() { return state.realops; },
    get skyboard() { return state.skyboard; },
    get stage() { return state.stage; },
    get isolate() { return state.isolate; },
    get stageTheme() { return state.stageTheme; },
    get skyConsole() { return state.skyConsole; },
    get palette() { return state.palette; },
    get live() { return state.live ? state.live.snapshot() : null; },
    get liveSource() { return state.liveSource || 'sim'; },
    setLiveSource: (src) => setLiveSource(src),
    liveRefresh: () => { try { updateChrome(); updateFleetPanel(); state.live?.refresh?.(); } catch { /* noop */ } return state.live ? state.live.snapshot() : null; },
    focusLiveEvent: (spec) => focusLiveEvent(spec || {}),
    perfStats: () => {
      let meshes = 0, instanced = 0, visibleMeshes = 0;
      if (scene) scene.traverse((o) => { if (o.isInstancedMesh) { instanced += 1; if (o.visible) visibleMeshes += 1; } else if (o.isMesh) { meshes += 1; if (o.visible) visibleMeshes += 1; } });
      return { ...state.perf, meshes, instanced, visibleMeshes, geometries: renderer?.info?.memory?.geometries ?? null, textures: renderer?.info?.memory?.textures ?? null, pixelRatio: renderer?.getPixelRatio?.() ?? null, fx: !!state.fx, dpr: window.devicePixelRatio };
    },
    skyboardRegionScreen,
    skyboardPickAt,
    sourceLeverScreen: () => sourceLeverScreenPoint(),
    clickSkyRegion,
    handleSkyRegion,
    openSkyConsole,
    closeSkyConsole,
    openPalette,
    closePalette,
    paletteCommands: () => buildPaletteCommands(),
    setSkyMode,
    toggleSkyVisible,
    camera, controls, scene, renderer, composer, bloomPass, bokehPass,
    get space() { return state.space; },
    get fx() { return state.fx; }, setFx,
    parts: () => state.parts,
    villageParts: () => state.villageParts,
    blocks: () => state.blocks,
    agents: () => state.agents,
    crewReady: () => state.crewPromise || loadCrew(),
    getClock,
    selectBlock, selectAgent, selectEdge, clearSelection, focusBlock, focusAgent, setView, goHome,
    actions,
    getSnapshot: () => state.model?.getSnapshot?.(),
    refreshUi: () => { renderInspector(); refreshLiveUi(true); },
    selectFleetRoom: (key) => selectFleetRoom(key, { openDrawer: false }),
    selectFleetSeat: (roomKey, seatId) => selectFleetSeat(roomKey, seatId, { openDrawer: false }),
    setRailTab: (tab) => setRailTab(tab),
    getFleet: () => fleetSnapshot(),
    room, totalTokens, gates, pendingGate,
    manifest: state.manifest,
  };
}

// ------------------------------------------------------------------ boot
async function boot() {
  setLoading(4, 'INIT', 'Reading city manifest, planet world and 6 VRM operators…');
  updateClock();
  setInterval(updateClock, 1000);

  initScene();

  try {
    dom.btnFx.classList.add('is-on');
    const [manifest, data, crewManifest] = await Promise.all([
      fetchJson('/models/foundry-city-parts-manifest.json', 6000),
      loadData(),
      fetchJson('/models/foundry-city-characters-manifest.json', 6000).catch((err) => {
        console.warn('[foundry-city] crew manifest unavailable:', err.message);
        return null;
      }),
    ]);
    state.manifest = manifest;
    state.data = data;
    // Phase D — Real Ops live layer (read-only; separate from the city model).
    initRealOps(state.data);
    if (state.realops) {
      try { state.data = state.realops.getView(); } catch { /* keep boot data */ }
    }
    state.crewManifest = crewManifest;
    state.crewDefs = Array.isArray(crewManifest?.characters) ? crewManifest.characters : [];
    state.crewTotal = state.crewDefs.length;
    state.agents = state.crewDefs.map((d) => ({ id: d.id, name: d.name, role: d.role, homeBlock: null, crewDef: d }));

    // One deterministic city model drives blocks, operators, pipeline, alerts and solar->power coupling.
    state.model = createCityModel({ manifest, crew: state.crewDefs, crewDefs: state.crewDefs, seed: 5 });

    setLoading(16, 'CITY GRID', `${manifest.parts?.length || 0} parts · ${(manifest.sectors || []).filter((s) => s.id !== 'city').length} blocks · ${esc(manifest.schema || 'manifest')}`);

    await loadModel();
    buildBlocks();
    initCityModules();
    bindPointer();
    bindUi();
    buildSystemsPanel();
    buildFleetPanel();
    initLiveLayer();
    setRailTab('fleet');
    updateChrome();
    updateViewStrip();
    renderInspector();
    refreshWorldClockDom();
    refreshLiveUi(true);
    updateClock();
    animate();

    state.loaded = true;
    setLoading(100, 'CITY GRID READY', `${state.villageParts.length} parts · ${state.blocks.length} blocks · ${fmtInt(totalTokens())} tokens · streaming ${state.crewTotal} VRM operators`);
    setTimeout(() => dom.loading.classList.add('is-done'), 240);
    setTimeout(() => { dom.loading.hidden = true; }, 1200);

    window.__village = buildPublicApi();

    // lazy: the 6 VRM operators stream in after the city is already on screen
    setTimeout(() => { loadCrew(); }, 200);
  } catch (err) {
    console.error('[foundry-city] boot failed', err);
    if (dom.loadingSub) dom.loadingSub.textContent = `Boot error: ${err.message}`;
    if (dom.loadingStep) dom.loadingStep.textContent = 'ERROR';
    if (dom.loadingPct) dom.loadingPct.textContent = '—';
    if (dom.loadingFill) { dom.loadingFill.style.width = '100%'; dom.loadingFill.style.background = '#ff3146'; }
    throw err;
  }
}

boot().catch(() => {});
