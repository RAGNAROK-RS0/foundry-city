#!/usr/bin/env node
// FOUNDRY CITY — Gate C audit-live.mjs
// Proves the live truth layer's hard contracts without a browser:
//   * 18 seat lamps (3 rooms x 6) come from members[].working; idle = 0 lit, 0 drones
//   * offline = no lamps, no drones, FLEET OFFLINE; snapshot = not live, replay disabled
//   * sanitize() strips raw arg/note/message/text/summary/paths from every displayable field
//   * a synthetic tool event lights one seat lamp column and dispatches one inspection drone
//   * bursts coalesce and the queue is capped at 64; active drones are capped at 3
//   * replay log events go through the same sanitizer and inspection queue
//   * frozen counts remain 104 / 128 / 44 / 36 (runs verify without a build; CI builds first)
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  LIVE_ROOMS, ROOM_ORDER, TOTAL_LAMPS, MAX_ACTIVE_DRONES, MAX_QUEUE, COALESCE_WINDOW_S,
  sanitizeEvent, sanitizeToolName, stationForTool, seatRoster, buildLampState, extractLiveEvents,
  extractReplayEvents, replayToolsFromSummary, tickerLanes, replayStatusText, createLiveController,
} from '../src/livewire.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
function fakeStage() {
  return {
    lamps: Array(18).fill(false), drones: [], src: null,
    setSeatLamps(a) { this.lamps = (a || []).slice(0, 18); },
    dispatchDrone(m) { if (this.drones.length >= MAX_ACTIVE_DRONES) return false; this.drones.push(m); return true; },
    activeDroneCount() { return this.drones.length; },
    clearDrones() { this.drones.length = 0; },
    setLiveSource(s) { this.src = s; },
  };
}
const BASE_MS = 1798300000000;
const BASE_S = BASE_MS / 1000;
function fleetFrom(roomSpecs, mode = 'live') {
  // roomSpecs: { roomKey: [{ id, name, working, tools, recent }] }
  const rooms = LIVE_ROOMS.map((r) => ({
    key: r.key, name: r.name,
    members: (roomSpecs[r.key] || []).map((m) => ({
      id: m.id, name: m.name || m.id, working: !!m.working, available: true,
      tools: m.tools || [], recent: m.recent || [],
    })),
  }));
  const working = rooms.reduce((n, r) => n + r.members.filter((m) => m.working).length, 0);
  const members = rooms.flatMap((r) => r.members.map((m) => ({ ...m, roomKey: r.key, roomName: r.name })));
  return { mode, counts: { rooms: rooms.length, seats: members.length, working }, rooms, members };
}
function fullIdleFleet(mode = 'live') {
  return fleetFrom(Object.fromEntries(LIVE_ROOMS.map((r) => [r.key, Array.from({ length: 6 }, (_, i) => ({ id: `${r.key}-seat-${i}`, name: 'Seat ' + i, working: false }))])), mode);
}
function ctxFor({ mode = 'live', fleet = fullIdleFleet(), sse = 'live', nowMs = BASE_MS, replay = {}, lastError = null } = {}) {
  return { mode, fleet, sse, transport: 'live', live: true, lastSuccessAt: new Date(nowMs - 1000).toISOString(), lastError, replay };
}
function controllerWith(ctx, stage = fakeStage()) {
  let t = BASE_MS;
  const ctl = createLiveController({ getContext: () => ctx, stage, now: () => t });
  return { ctl, stage, advance: (ms) => { t += ms; }, setT: (v) => { t = v; } };
}

// ------------------------------------------------------------------ 1. shape + names + mapping
check('rooms are Discovery / Build / Launch', ROOM_ORDER.join(',') === 'discovery,build,launch', ROOM_ORDER.join(','));
check('18 lamp slots = 3 rooms x 6 seats', seatRoster(fullIdleFleet()).length === TOTAL_LAMPS, `slots ${seatRoster(fullIdleFleet()).length}`);
const lampIndex = (room, seat) => ROOM_ORDER.indexOf(room) * 6 + seat;
check('mapping read/search→core in Discovery; Build read falls back to Fab', stationForTool('read_file', 'discovery') === 'core' && stationForTool('search_files', 'discovery') === 'core' && stationForTool('read_file', 'build') === 'fab');
check('mapping web→comms in Discovery; Launch web falls back to Gate', stationForTool('web_search', 'discovery') === 'comms' && stationForTool('web_search', 'launch') === 'gate');
check('mapping terminal/exec→fab in Build; Discovery terminal falls back to Core', stationForTool('terminal', 'build') === 'fab' && stationForTool('execute_code', 'build') === 'fab' && stationForTool('terminal', 'discovery') === 'core');
check('mapping write/patch→depot in Launch; Build write/patch falls back to Fab', stationForTool('write_file', 'launch') === 'depot' && stationForTool('patch', 'launch') === 'depot' && stationForTool('write_file', 'build') === 'fab' && stationForTool('patch', 'build') === 'fab');
check('mapping verify→gate in Launch; Build verify falls back to Fab', stationForTool('verify', 'launch') === 'gate' && stationForTool('verify', 'build') === 'fab');

// ------------------------------------------------------------------ 2. idle = 0 lamps / 0 drones
{
  const stage = fakeStage();
  const { ctl } = controllerWith(ctxFor({ sse: 'live' }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  check('idle fleet: 0 lit seat lamps', s.litCount === 0 && s.lamps.every((x) => !x), `lit ${s.litCount}`);
  check('idle fleet: working count matches API (0)', s.workingCount === 0, `working ${s.workingCount}`);
  check('idle fleet: 0 active drones', stage.drones.length === 0 && stage.activeDroneCount() === 0);
  check('idle fleet: stage lamps all off', stage.lamps.every((x) => !x));
  check('idle fleet: honest idle text', s.idleText === 'No seat is executing right now', s.idleText);
  check('idle fleet: no ticker rows', s.lanes.every((l) => l.rows.length === 0));
}
// member tools that are old must not spawn drones / rows even if idle
{
  const stage = fakeStage();
  const fleet = fleetFrom({ build: [{ id: 'atlas', name: 'Atlas', working: false, tools: [{ kind: 'tool', name: 'terminal', arg: '/x', ts: BASE_S }] }] });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  check('idle member with stale tools: still 0 drones / 0 rows', ctl.snapshot().lanes.every((l) => !l.rows.length) && stage.drones.length === 0);
}

// ------------------------------------------------------------------ 3. working count from API; lamps lit
{
  const stage = fakeStage();
  const fleet = fleetFrom({ build: [
    { id: 'atlas', name: 'Atlas', working: true, tools: [{ kind: 'tool', name: 'read_file', arg: 'SECRET_READ', ts: BASE_S }] },
    { id: 'iris', name: 'Iris', working: false },
  ] });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  check('working seat lights exactly its lamp', s.litCount === 1 && s.lamps[6] === true && s.lamps.filter(Boolean).length === 1, JSON.stringify(s.lamps.map((b, i) => b ? i : null).filter((x) => x !== null)));
  const driftFleet = fleetFrom({ build: Array.from({ length: 7 }, (_, i) => ({ id: `d${i}`, name: `Drift ${i}`, working: true })) });
  const driftCtl = controllerWith(ctxFor({ fleet: driftFleet })).ctl; driftCtl.setSource('live');
  const ds = driftCtl.snapshot();
  check('working count equals API members[].working (drift flagged when API 7 vs 6 lamps)', s.workingCount === 1 && s.workingCount === fleet.counts.working && s.lampDrift === false && ds.workingCount === 7 && ds.litCount === 6 && ds.lampDrift === true, `api working ${ds.workingCount}, lamps ${ds.litCount}, drift ${ds.lampDrift}`);
  check('stage lamp array matches controller lamps', stage.lamps[6] === true && stage.lamps.filter(Boolean).length === 1);
  check('ticker lane Build has the sanitized tool row', s.lanes.find((l) => l.key === 'build').rows.length === 1 && s.lanes.find((l) => l.key === 'build').rows[0].tool === 'read_file');
  check('read_file routed to Build primary Fab (room-pair guarded)', s.lanes.find((l) => l.key === 'build').rows[0]?.station === 'fab');
}

// ------------------------------------------------------------------ 4. synthetic event drives lamp + drone
{
  const stage = fakeStage();
  const secret = 'SECRET_ARG_9182 /c/Users/sample-user/private/notes.txt';
  const fleet = fleetFrom({ build: [
    { id: 'atlas', name: 'Atlas', working: true, tools: [{ kind: 'tool', name: 'terminal', arg: secret, ts: BASE_S }] },
  ] });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  check('synthetic: one working seat = one lit lamp', s.litCount === 1 && s.lamps[6] === true);
  check('synthetic: one drone dispatched to Fab (terminal)', stage.drones.length === 1 && stage.drones[0].station === 'fab');
  check('synthetic: drone lamp is for inspection only, no production fields', !('queue' in stage.drones[0]) && !('tokens' in stage.drones[0]) && stage.drones[0].room === 'build');
  check('synthetic: ticker row has clock/seat/tool/kind only', (() => { const r = s.lanes.find((l) => l.key === 'build').rows[0]; return r && Object.keys(r).every((k) => ['id', 'clock', 'room', 'roomLabel', 'seatId', 'seatName', 'tool', 'kind', 'station', 'ts', 'pulse'].includes(k)) && r.seatName === 'Atlas' && r.tool === 'terminal' && r.kind === 'tool'; })());
  check('synthetic: raw arg/secret absent from snapshot', !JSON.stringify(s).includes('SECRET_ARG') && !JSON.stringify(s).includes('/c/Users'));
  check('synthetic: SIM model is never touched by the live layer', !('model' in s) && !('pipeline' in s) && !('blocks' in s));
}

// ------------------------------------------------------------------ 5. offline / snapshot = honest empty
{
  const stage = fakeStage();
  const { ctl } = controllerWith(ctxFor({ mode: 'offline', fleet: { mode: 'offline', counts: { working: 0 }, rooms: [] }, sse: 'off' }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  check('offline: FLEET OFFLINE label', s.status === 'offline' && s.label === 'FLEET OFFLINE' && s.idleText === 'FLEET OFFLINE');
  check('offline: no lamps / no beacons, working null', s.litCount === 0 && s.lamps.every((x) => !x) && s.workingCount === null && stage.lamps.every((x) => !x));
  check('offline: no drones / no ticker rows', stage.drones.length === 0 && s.lanes.every((l) => !l.rows.length));
  check('offline: replay disabled with honest label', s.replay.available === false && s.replay.statusText === 'REPLAY DISABLED · OFFLINE' && ctl.setSource('replay') === false && ctl.snapshot().source === 'live');
}
{
  const stage = fakeStage();
  const snapFleet = fullIdleFleet('snapshot');
  const { ctl } = controllerWith(ctxFor({ mode: 'snapshot', fleet: snapFleet, sse: 'off' }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  check('snapshot: SNAPSHOT · NOT LIVE, no lamps/drones', s.status === 'snapshot' && s.label === 'SNAPSHOT · NOT LIVE' && s.litCount === 0 && stage.drones.length === 0);
  check('snapshot: replay disabled and labelled', s.replay.available === false && replayStatusText({ mode: 'snapshot' }) === 'REPLAY DISABLED · SNAPSHOT' && ctl.setSource('replay') === false);
}

// ------------------------------------------------------------------ 6. sanitizer proof
{
  const raw = {
    ts: BASE_S, room: 'build', member: 'atlas', member_name: 'Atlas', seq: 22,
    tool: 'terminal', kind: 'tool',
    arg: 'SECRET_ARG /c/Users/sample-user/secret.txt', note: 'SECRET_NOTE', message: 'SECRET_MESSAGE',
    text: 'SECRET_TEXT', summary: 'SECRET_SUMMARY', path: 'C:\\SECRET\\file', url: 'https://secret.example/x',
    command: 'cat /etc/SECRET', raw: { secret: 'SECRET_RAW' },
  };
  const ev = sanitizeEvent(raw);
  const blob = JSON.stringify(ev);
  check('sanitize: whitelisted keys only', ev && Object.keys(ev).sort().join(',') === 'clock,id,kind,room,roomLabel,seatId,seatName,source,station,tool,ts', Object.keys(ev || {}).join(','));
  for (const bad of ['arg', 'note', 'message', 'text', 'summary', 'path', 'url', 'command', 'raw']) {
    check(`sanitize: no "${bad}" present`, !(bad in ev) && !blob.includes(`"${bad}"`));
  }
  check('sanitize: no secret marker anywhere in event', !blob.includes('SECRET') && !blob.includes('/c/Users') && !blob.includes('C:\\\\'));
  check('sanitize: path-like tool name rejected', sanitizeToolName('terminal /c/Users/x') === 'tool' && sanitizeToolName('C:\\evil\\tool') === 'tool');
  const evPathSeat = sanitizeEvent({ ...raw, member: 'atlas', member_name: 'Atlas /etc/passwd' });
  check('sanitize: path-like seat label rejected', evPathSeat.seatName === 'atlas', evPathSeat.seatName);
  const evBadRoom = sanitizeEvent({ ...raw, room: '../secret' });
  check('sanitize: unknown room dropped', evBadRoom === null);
}

// ------------------------------------------------------------------ 7. queue: coalesce + cap 64 + max 3 active
{
  const stage = fakeStage();
  stage.activeDroneCount = () => 3; // hold the queue so we can inspect it
  stage.dispatchDrone = () => false;
  const tools = Array.from({ length: 30 }, (_, i) => ({ kind: 'tool', name: 'terminal', arg: 'SECRET_' + i, ts: BASE_S + i * 0.04 }));
  const fleet = fleetFrom({ build: [{ id: 'atlas', name: 'Atlas', working: true, tools }] });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  const q = ctl._queueForAudit();
  check('burst coalesces one mission', q.length === 1 && q[0].count === 30, `queue ${q.length}, count ${q[0] && q[0].count}`);
  check('coalesced mission keeps no raw args', !JSON.stringify(q).includes('SECRET_'));
  check('coalesce window is documented', COALESCE_WINDOW_S > 0 && MAX_ACTIVE_DRONES === 3 && MAX_QUEUE === 64);
}
{
  const stage = fakeStage();
  stage.activeDroneCount = () => 3;
  stage.dispatchDrone = () => false;
  const tools = Array.from({ length: 90 }, (_, i) => ({ kind: 'tool', name: `tool_${i % 7}`, arg: 'SECRET_' + i, ts: BASE_S - i * 2 }));
  const fleet = fleetFrom({ discovery: [{ id: 'minerva', name: 'Minerva', working: true, tools }] });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  const s = ctl.snapshot();
  const manyTools = Array.from({ length: 300 }, (_, i) => ({ kind: 'tool', name: 'terminal', ts: BASE_S - i * 0.1 }));
  const manyFleet = fleetFrom({ build: [{ id: 'atlas', name: 'Atlas', working: true, tools: manyTools }] });
  const many = controllerWith(ctxFor({ fleet: manyFleet }));
  many.ctl.setSource('live');
  const seenLive = many.ctl.snapshot().seenCount;
  many.setT(BASE_MS + 200000); many.ctl.refresh();
  const seenExpired = many.ctl.snapshot().seenCount;
  check('queue capped at 64', ctl._queueForAudit().length <= MAX_QUEUE && s.queueLength <= MAX_QUEUE && seenLive > 0 && seenLive <= 256 && seenExpired === 0, `queue ${ctl._queueForAudit().length}; seen ${seenLive}->${seenExpired}`);
  check('queue cap reports dropped events', s.stats.dropped > 0, `dropped ${s.stats.dropped}`);
}
{
  const stage = fakeStage();
  const fleet = fleetFrom({
    discovery: [{ id: 'minerva', name: 'Minerva', working: true, tools: [{ kind: 'tool', name: 'read_file', ts: BASE_S }] }],
    build: [{ id: 'atlas', name: 'Atlas', working: true, tools: [{ kind: 'tool', name: 'terminal', ts: BASE_S }] }],
    launch: [{ id: 'janus', name: 'Janus', working: true, tools: [{ kind: 'tool', name: 'verify', ts: BASE_S }] }],
  });
  const { ctl } = controllerWith(ctxFor({ fleet }), stage);
  ctl.setSource('live');
  check('active drones capped at 3', stage.drones.length === 3 && MAX_ACTIVE_DRONES === 3, `active ${stage.drones.length}`);
  check('three working seats = three lit lamps', ctl.snapshot().litCount === 3 && ctl.snapshot().workingCount === 3);
}

// ------------------------------------------------------------------ 8. replay: same sanitizer + inspection queue
{
  const ts = BASE_S - 10;
  const replay = {
    range: 900, loadedRange: 900, rangeLabel: '15m', loading: false, error: null, playing: false,
    from: BASE_S - 900, to: BASE_S, playhead: ts + 4,
    events: [
      { ts, room: 'launch', seq: 1, kind: 'turn.tools', member: 'oracle', member_name: 'Oracle', summary: 'Oracle tools: terminal 1.6s, read_file 0.8s, terminal 2.0s SECRET_SUMMARY /c/Users/sample-user/x' },
      { ts: ts + 1, room: 'discovery', seq: 2, kind: 'message.user', member: 'minerva', member_name: 'Minerva', summary: 'SECRET_MESSAGE_TEXT' },
    ],
    tasks: [{ member: 'oracle', started_at: ts, terminal_at: ts + 20 }],
  };
  const fleet = fleetFrom({ launch: [
    { id: 'janus', name: 'Janus', working: false }, { id: 'oracle', name: 'Oracle', working: false },
    { id: 'echo', name: 'Echo', working: false }, { id: 'mercury', name: 'Mercury', working: false },
    { id: 'daedalus', name: 'Daedalus', working: false }, { id: 'vesta', name: 'Vesta', working: false },
  ] });
  const stage = fakeStage();
  const { ctl } = controllerWith(ctxFor({ mode: 'live', fleet, replay, sse: 'live' }), stage);
  const ok = ctl.setSource('replay');
  const s = ctl.snapshot();
  const rows = s.lanes.flatMap((l) => l.rows);
  check('replay: enabled only with API replay data', ok === true && s.replay.enabled === true && s.status === 'replay-paused' && s.replay.rangeLabel === '15m');
  const pLine = replayToolsFromSummary('tools: read_file\nSECRET_NOTE_2');
  const pDup = replayToolsFromSummary('tools: read_file, read_file, 9bad, a, patch');
  const pCap = replayToolsFromSummary('tools: ' + Array.from({ length: 20 }, (_, i) => `t${i}`).join(', '));
  const pLong = replayToolsFromSummary('tools: read_file ' + 'x'.repeat(4001));
  const pNone = replayToolsFromSummary('message.user: SECRET_MESSAGE');
  check('replay: turn.tools parsed to unique tool rows (terminal, read_file)', rows.length === 2 && rows.map((r) => r.tool).sort().join(',') === 'read_file,terminal' && pLine.join(',') === 'read_file' && pDup.join(',') === 'read_file,patch' && pCap.length === 12 && pLong.length === 0 && pNone.length === 0, rows.map((r) => r.tool).join(','));
  check('replay: raw summary/message never surfaces', !JSON.stringify(s).includes('SECRET') && !JSON.stringify(s).includes('/c/Users'), 'no raw markers');
  check('replay: lanes never exceed 8 rows', s.lanes.every((l) => l.rows.length <= 8));
  check('replay: active task lights the seat lamp in replay', s.lamps[lampIndex('launch', 1)] === true && s.litCount === 1, `lit ${s.litCount}, index ${lampIndex('launch', 1)}`);
  check('replay: same inspection queue drives a drone to Launch primary Gate', stage.drones.length >= 1 && stage.drones.every((d) => d.station === 'gate'), stage.drones.map((d) => d.station).join(','));
  const tick = tickerLanes(ctl.snapshot().events, 8);
  check('replay: ticker lanes max 8 per lane', tick.every((l) => l.rows.length <= 8));
}

// ------------------------------------------------------------------ 9. source exclusivity + SIM unaffected
{
  const stage = fakeStage();
  const { ctl } = controllerWith(ctxFor({}), stage);
  ctl.setSource('live');
  check('live source drives stage live socket', stage.src === 'live');
  ctl.setSource('sim');
  check('sim source clears lamps and shows no live rows', ctl.snapshot().source === 'sim' && stage.lamps.every((x) => !x) && ctl.snapshot().lanes.every((l) => !l.rows.length));
  check('sim status label is explicit', ctl.snapshot().status === 'sim' && ctl.snapshot().label === 'SIM · CITY MODEL');
  check('live layer module never imports city-model (no production mutation)', !extractLiveEvents.toString().includes('city-model') && !createLiveController.toString().includes('model.tick'));
  const offline = controllerWith(ctxFor({ mode: 'offline', fleet: { mode: 'offline', counts: { working: 0 }, rooms: [], members: [] }, sse: 'off' }));
  offline.ctl.setSource('live');
  check('replay cannot activate without live API', offline.ctl.setSource('replay') === false && offline.ctl.snapshot().source === 'live');
}

// ------------------------------------------------------------------ 10. frozen counts 104 / 128 / 44 / 36
let verifyOut = '';
try {
  verifyOut = execSync('node scripts/verify.mjs', { cwd: ROOT, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (err) {
  verifyOut = String(err.stdout || '') + String(err.stderr || '');
  check('verify exits 0', false, err.message);
}
const lines = verifyOut.split(/\r?\n/);
const topPass = lines.filter((l) => l.startsWith('PASS ')).length;
const topFail = lines.filter((l) => l.startsWith('FAIL ')).length;
const count = (name) => { const m = verifyOut.match(new RegExp(`PASS ${name}: (\\d+) PASS / 0 FAIL`)); return m ? Number(m[1]) : null; };
const cCity = count('audit-city\\.mjs'), cReal = count('audit-realops\\.mjs'), cFleet = count('audit-fleet\\.mjs');
check('verify top-level PASS count frozen at 104', topPass === 104 && topFail === 0, `PASS ${topPass} / FAIL ${topFail}`);
check('audit-city frozen at 128', cCity === 128, String(cCity));
check('audit-realops frozen at 44', cReal === 44, String(cReal));
check('audit-fleet frozen at 36', cFleet === 36, String(cFleet));

console.log(`\nLIVE AUDIT ${fail ? 'FAILED' : 'PASSED'}: ${pass} PASS / ${fail} FAIL`);
console.log(`COUNT CHECK: verify ${topPass} · audit-city ${cCity} · audit-realops ${cReal} · audit-fleet ${cFleet}`);
process.exit(fail ? 1 : 0);
