// Foundry City Phase D — Real Ops controller audit (offline/fixtures + baked snapshot).
// Verifies the Real Ops layer stays read-only, separate from the city model, and really loads
// snapshot/live/ledger/replay data. Run: node scripts/audit-realops.mjs
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRealOps, OPS_TABS, REPLAY_RANGES } from '../src/realops.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const snap = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/foundry-snapshot.fixture.json'), 'utf8'));
const manifestJson = JSON.parse(readFileSync(resolve(ROOT, 'public/models/foundry-city-parts-manifest.json'), 'utf8'));
let pass = 0, fail = 0; const errs = [];
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m); } else { fail++; errs.push(m); console.log('FAIL ' + m); } };

// --- 1. baked snapshot -> ledger, no network
{
  const ro = createRealOps({ initial: snap, fetchImpl: async () => { throw new Error('network should not be used'); }, EventSourceImpl: null, allowPolling: false });
  const st = ro.state, ledger = ro.getLedger();
  ok(st.mode === 'snapshot' && st.live === false && st.transport === 'snapshot', 'snapshot initial: mode=snapshot, transport=snapshot, live=false');
  ok(st.roomOrder.length === 3 && st.rooms.length === 3 && st.rooms.every((r) => r.members.length === 6), 'snapshot loads 3 rooms × 6 members');
  ok(ledger.overview.counts.seats === 18 && ledger.gates.gates.length === 2 && ledger.gates.pending.some((g) => g.id === 'FIXTURE-GATE-2'), 'ledger: 18 seats, 2 gates, FIXTURE-GATE-2 pending (synthetic fixture)');
  ok(ledger.evals.certificates.length === 2, 'ledger: 2 evaluation certificates from synthetic fixture');
  ok(ledger.guardrails.rooms.every((r) => r.guardrails && Object.keys(r.guardrails).length >= 6), 'ledger: per-room guardrails captured in snapshot');
  ok(ledger.schedule.rooms.every((r) => Array.isArray(r.rows) && r.rows.length > 0), 'ledger: per-room schedule rows captured in snapshot (gantt)');
  ok(ledger.tokens.total === 125000, 'ledger: synthetic token total 125,000 matches fixture');
  ok(ledger.trace.totals || ledger.trace.tracked_today || ledger.trace.hours, 'ledger: Trace Vault data present');
  const view = ro.getView();
  ok(view.mode === 'snapshot' && view.room_order.join(',') === 'discovery,build,launch' && view.rooms.build && view.monitor.gates.length === 2, 'getView shape: mode/room_order/rooms/monitor');
  ok(OPS_TABS.length === 8 && ledger.guardrails && ledger.evals && ledger.missions, 'ops tabs 8 sections incl. evals/missions');
  ro.dispose();
}

// --- 2. live refresh via fake API (same shapes as 8791) + ledger
const liveState = (key) => {
  const room = snap.rooms[key];
  return {
    ok: true, key, phase: 'active', room: { name: room.name, team: room.team, lead: room.lead, availability: 'active', operators_available: 6, operators_total: 6, events_total: 10 },
    members: room.members.map((m, i) => ({ name: m.name, role: m.role, color: m.color, available: true, working: i < 2 })),
    alerts: [], task_stats: { settled: 3 }, events: [], guardrails: { round_limit: 3, speaker_limit: 6, settings_ok: true, lead_present: true }, gantt: [{ member: 'x', started: 1, terminal_at: 2 }],
  };
};
const calls = [];
let mode = 'ok';
const fakeFetch = async (url) => {
  calls.push(url);
  if (mode === 'fail') throw new Error('offline');
  const path = String(url).replace('http://x', '');
  if (path === '/api/rooms') return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ ok: true, rooms: [{ key: 'discovery' }, { key: 'build' }, { key: 'launch' }] }) };
  if (path === '/api/monitor') return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ ok: true, generated_at: '2026-12-24T23:00:00+00:00', room_order: ['discovery', 'build', 'launch'], tokens: snap.monitor.tokens, gates: { gates: snap.monitor.gates }, pending_gates: snap.monitor.pending_gates, certificates: [{ team: 'build', status: 'passed', team_name: 'Product Build Team' }, { team: 'launch', status: 'passed', team_name: 'Launch & Growth Team' }], missions: [], doctor: snap.monitor.doctor, health: snap.monitor.health, alerts: [], protocol: snap.monitor.protocol, trace: snap.monitor.trace }) };
  if (path.startsWith('/api/state?room=')) { const k = decodeURIComponent(path.split('=')[1]); return { ok: true, headers: { get: () => 'application/json' }, json: async () => liveState(k) }; }
  if (path.startsWith('/api/replay?range=')) { const r = Number(path.split('=')[1]); return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ ok: true, range_s: r, from: 1000, to: 1900, anchor: 1800, generated_at: '2026-12-24T23:00:00+00:00', counts: { events: 2, tasks: 1 }, events: [{ id: 1, ts: 1500, kind: 'message.user', room: 'build', summary: 'real event one' }, { id: 2, ts: 1700, kind: 'turn.settled', room: 'build', summary: 'real event two' }], tasks: [{ member: 'x', started: 1200, terminal_at: 1800 }], snapshots: [], tokens: null }) }; }
  throw new Error('unexpected ' + path);
};
{
  const ro = createRealOps({ initial: snap, fetchImpl: fakeFetch, apiBase: 'http://x', EventSourceImpl: null, allowPolling: false });
  let emits = 0; const unsub = ro.subscribe(() => emits++);
  await ro.refresh();
  const st = ro.state, ledger = ro.getLedger();
  ok(st.mode === 'live' && st.live && st.transport === 'live' && st.lastError === null, 'refresh -> live mode via real API shapes');
  ok(st.sourceLabel.includes('Orbital Foundry API') && st.generatedAt === '2026-12-24T23:00:00+00:00', 'live source/generated_at populated from API');
  ok(st.monitor.certificates.length === 2 && ledger.evals.certificates.length === 2, 'live ledger gets certificates 2');
  ok(st.rooms.every((r) => r.members.filter((m) => m.working).length === 2) && ledger.overview.counts.working === 6, 'live rooms/working counts from /api/state');
  ok(st.roomStates.build.partial === false && ledger.guardrails.rooms.find((r) => r.key === 'build').guardrails.round_limit === 3, 'live room states incl. guardrails (partial=false)');
  ok(calls.some((u) => u.includes('/api/rooms')) && calls.some((u) => u.includes('/api/monitor')) && calls.filter((u) => u.includes('/api/state?room=')).length === 3, 'refresh called /api/rooms, /api/monitor, /api/state ×3');
  ok(emits >= 2, 'subscribers notified on refresh (' + emits + ' emits)');
  // live error keeps data
  mode = 'fail'; const before = st.rooms.length; await ro.refresh();
  ok(st.lastError === 'offline' && st.rooms.length === before && st.refreshing === false, 'failed refresh keeps last real data + sets lastError');
  mode = 'ok';
  // view matches old consumer shape
  const view = ro.getView();
  ok(view.mode === 'live' && view.rooms.build && view.room_order.join(',') === 'discovery,build,launch' && view.monitor.gates.length === 2, 'getView live shape: requested room_order + rooms + monitor');
  // ops tab emit
  const e0 = emits; ro.setOpsTab('gates');
  ok(ro.state.opsTab === 'gates' && emits > e0, 'setOpsTab updates state + emits');
  ok(ro.setOpsTab('nope') === 'gates', 'unknown ops tab rejected');
  unsub();
  ro.dispose();
}

// --- 3. replay archive: load, range, play/pause, speed, seek, wrap
{
  const ro = createRealOps({ initial: snap, fetchImpl: fakeFetch, apiBase: 'http://x', EventSourceImpl: null, allowPolling: false });
  ro.setReplayMode('archive');
  await new Promise((r) => setTimeout(r, 30));
  const rp = ro.state.replay;
  ok(ro.state.replayMode === 'archive' && rp.loadedRange === 900 && rp.events.length === 2 && rp.tasks.length === 1, 'archive mode loads replay: 2 events, 1 task');
  ok(rp.from === 1000 && rp.to === 1900 && rp.playhead === 1900 && rp.playing === false, 'replay window from/to/playhead initialized');
  ok(rp.counts && rp.counts.events === 2, 'replay counts from API');
  ro.setReplayPlayhead(1500);
  ok(ro.state.replay.playhead === 1500, 'seek playhead');
  ok(ro.toggleReplayPlaying() === true && ro.state.replay.playing === true, 'play starts at archive');
  ro.setReplaySpeed(10); const p0 = ro.state.replay.playhead; ro.tick(1.0);
  ok(Math.abs(ro.state.replay.playhead - (p0 + 10)) < 0.01, 'tick advances playhead by dt × speed (10 s)');
  ro.setReplaySpeed(60); ro.setReplayPlayhead(1890); ro.tick(1.0);
  ok(ro.state.replay.playhead >= 1000 && ro.state.replay.playhead < 1900, 'playhead wraps inside replay window');
  ok(ro.setReplaySpeed(30) === 60, 'invalid replay speed rejected');
  ok(ro.setReplaySpeed(600) === 600, 'replay speed 600 accepted');
  ro.setReplayPlayhead(99999); ok(ro.state.replay.playhead === 1900, 'seek clamps to replay to');
  ro.toggleReplayPlaying(); const p1 = ro.state.replay.playhead; ro.tick(1.0);
  ok(ro.state.replay.playing === false && ro.state.replay.playhead === p1, 'pause holds playhead');
  await ro.setReplayRange(3600); await new Promise((r) => setTimeout(r, 10));
  ok(ro.state.replay.range === 3600 && ro.state.replay.loadedRange === 3600 && ro.state.replayMode === 'archive', 'range 1h reloads archive');
  ro.setReplayMode('live'); ok(ro.state.replayMode === 'live' && ro.state.replay.playing === false, 'return to live mode pauses archive');
  ok(REPLAY_RANGES.join(',') === '900,3600,21600,86400', 'replay ranges 15m/1h/6h/24h');
  ro.dispose();
}

// --- 4. EventSource wiring (read-only live transport)
{
  const instances = [];
  class FakeES {
    constructor(url) { this.url = url; instances.push(this); }
    close() { this.closed = true; }
  }
  const ro = createRealOps({ initial: { ...snap, mode: 'live' }, fetchImpl: fakeFetch, apiBase: 'http://x', EventSourceImpl: FakeES, allowPolling: false });
  ro.start();
  ok(instances.length === 1 && instances[0].url === 'http://x/api/stream', 'start() connects EventSource to /api/stream');
  ok(ro.state.sse === 'connecting', 'SSE state connecting before open');
  instances[0].onopen?.();
  ok(ro.state.sse === 'live', 'SSE onopen -> sse=live');
  instances[0].onerror?.();
  ok(instances[0].closed === true && ro.state.sse === 'offline', 'SSE onerror closes and marks offline');
  ro.dispose();
}

// --- 5. separation from city model + snapshot field completeness
{
  const src = readFileSync(resolve(ROOT, 'src/realops.js'), 'utf8');
  ok(!/from ['"]\.\/city-model|from ['"]three|document\.|window\.__village/.test(src), 'realops.js has no city-model/three/DOM imports');
  ok(/read-only/i.test(src) && /api\/replay\?range=/.test(src) && /api\/stream/.test(src), 'realops uses read-only API endpoints incl. replay + stream');
  ok(snap._synthetic === true && snap._comment === 'Synthetic test fixture, not real data' && Array.isArray(snap.monitor.certificates) && snap.monitor.certificates.length === 2 && Array.isArray(snap.monitor.missions), 'synthetic fixture carries marker + certificates + missions');
  ok(snap.rooms.build && snap.rooms.build.guardrails && Array.isArray(snap.rooms.build.gantt), 'snapshot carries per-room guardrails + gantt');
  ok(manifestJson.parts.every((p) => !('description' in p) && !('hotspot' in p)), 'manifest still has no descriptive fields');
}

console.log(`\n${fail ? 'FAILED' : 'AUDIT PASSED'} — ${pass} PASS / ${fail} FAIL`);
if (fail) { console.error(errs.join('\n')); process.exit(1); }
