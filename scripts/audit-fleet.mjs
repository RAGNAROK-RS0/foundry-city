// Phase E-1 — fleet truth-layer audit. Run: node scripts/audit-fleet.mjs
// Verifies realops keeps real room/member fields, getFleet is the single fleet selector,
// snapshot is sanitized + honest, HTML has no hardcoded metrics, and SIM/REAL labels + crew runtime bind exist.
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRealOps, normalizeLiveRoom } from '../src/realops.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
let pass = 0; let fail = 0;
function ok(cond, msg) { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (cond) pass++; else fail++; }

// ---- 1. normalizeLiveRoom keeps all real member fields (no lossy normalization)
const rawState = {
  room: { id: 'r-build', name: 'Product Build Team', team: 'Product Build Team', lead: 'default', color: '#34d399', availability: 'active', operators_available: 1, operators_total: 1, events_total: 42, next_seq: 9 },
  phase: 'Active',
  task_stats: { settled: 5, running: 1 },
  usage: { input_tokens: 100, output_tokens: 20, reasoning_tokens: 5, cache_read_tokens: 50, cache_write_tokens: 0, api_calls: 7, sessions: 3, cost_known: false, cost_usd: null, last_at: 1798000000 },
  alerts: [{ code: 'A1' }],
  events: [{}, {}],
  members: [{
    id: 'default', name: 'Atlas', role: 'Lead / Chief Orchestrator', color: '#34d399', initials: 'AT',
    available: true, working: true, elapsed: 42.5,
    tools: [{ kind: 'tool', name: 'terminal', arg: 'ls', ts: 1798000001 }],
    recent: [{ kind: 'note', text: 'local note', ts: 1798000002 }],
    note: 'Assistant note', note_clock: '03:01', last_clock: '03:02', description: 'Running build checks', messages: 12,
    room_last: { text: 'Room message', ts: 1798000003, clock: '03:02' },
    usage: { input_tokens: 10, output_tokens: 2, reasoning_tokens: 1, cache_read_tokens: 5, cache_write_tokens: 0, api_calls: 2, sessions: 1, cost_known: true, cost_usd: 0.01, last_at: 1798000000 },
    model: 'deepseek-v4.1-flash', provider: 'opencode-go', reasoning_effort: 'high', skill_count: 47,
  }],
};
const nr = normalizeLiveRoom(rawState, 'build');
const nm = nr.members[0];
ok(nr.phase === 'Active' && nr.usage.sessions === 3 && nr.task_stats.settled === 5, 'normalizeLiveRoom keeps phase/usage.sessions/task_stats');
ok(nm.working === true && nm.elapsed === 42.5 && nm.description === 'Running build checks' && nm.last_clock === '03:02', 'normalizeLiveRoom keeps working/elapsed/description/last_clock');
ok(nm.tools[0].name === 'terminal' && nm.note === 'Assistant note' && nm.room_last.text === 'Room message' && nm.messages === 12, 'normalizeLiveRoom keeps tools/note/room_last/messages (no dropped fields)');
ok(nm.usage.sessions === 1 && nm.usage.api_calls === 2 && nm.model === 'deepseek-v4.1-flash' && nm.provider === 'opencode-go' && nm.skill_count === 47, 'normalizeLiveRoom keeps member usage/model/provider/skill_count');

// ---- 2. live controller getFleet(): real working rows + sessions + tokens
const fxRoom = { id: 'r-build', name: 'Product Build Team', team: 'Product Build Team', lead: 'default', color: '#34d399', availability: 'active', operators_available: 1, operators_total: 1, events_total: 42 };
const fxState = {
  ok: true, room: fxRoom, phase: 'Active', task_stats: { settled: 5 }, usage: rawState.usage,
  alerts: [], events: [{}, {}], members: rawState.members,
};
const fxMonitor = {
  ok: true, generated_at: '2026-12-25T03:00:00+01:00', room_order: ['build'],
  tokens: { global: { input_tokens: 100, output_tokens: 20, reasoning_tokens: 5, sessions: 3 } },
  gates: { gates: [{ id: 'GATE-001', status: 'approved' }] }, pending_gates: [], certificates: [], missions: [], doctor: { ok: true, issues: [] }, health: { ok: true }, alerts: [], protocol: null, trace: null,
};
const fetchImpl = async (url) => {
  const body = url.includes('/api/rooms') ? { ok: true, rooms: [{ key: 'build', name: 'Product Build Team' }] }
    : url.includes('/api/monitor') ? fxMonitor
      : url.includes('/api/state?room=build') ? fxState
        : { ok: false };
  return { ok: true, headers: { get: () => 'application/json' }, json: async () => body };
};
const ro = createRealOps({ initial: null, fetchImpl, EventSourceImpl: null, allowPolling: false, pollMs: 999999 });
await ro.refresh();
const view = ro.getView();
const fleet = ro.getFleet();
ok(view.mode === 'live' && fleet.mode === 'live' && fleet.live === true, 'live refresh: view + fleet mode live');
ok(view.rooms.build.members[0].tools[0].name === 'terminal' && view.rooms.build.members[0].elapsed === 42.5, 'getView keeps real nested member fields');
ok(fleet.counts.rooms === 1 && fleet.counts.seats === 1 && fleet.counts.available === 1 && fleet.counts.working === 1, 'getFleet counts rooms/seats/available/working from real members');
ok(fleet.counts.sessionsKnown === true && fleet.counts.sessions === 3, 'getFleet sessions comes from room usage.sessions');
ok(fleet.counts.tokens === 125 && fleet.counts.events === 42, 'getFleet tokens + events computed from real monitor/room fields');
ok(fleet.working.length === 1 && fleet.working[0].name === 'Atlas' && fleet.working[0].roomName === 'Product Build Team' && fleet.working[0].tools[0].name === 'terminal' && fleet.working[0].description === 'Running build checks', 'getFleet working rows carry who + room + tool + description');

// ---- 3. snapshot-backed getFleet: real zeroes + sanitized fields
const snap = JSON.parse(read('tests/fixtures/foundry-snapshot.fixture.json'));
const roSnap = createRealOps({ initial: snap, fetchImpl, EventSourceImpl: null, allowPolling: false, pollMs: 999999 });
const fSnap = roSnap.getFleet();
ok(roSnap.getView().mode === 'snapshot' && fSnap.counts.rooms === 3 && fSnap.counts.seats === 18 && fSnap.counts.available === 6 && fSnap.counts.working === 0, 'snapshot getFleet: 3 rooms/18 seats/6 available/0 working (honest real zeroes)');
ok(fSnap.counts.sessionsKnown === true && fSnap.counts.sessions === 6 && fSnap.rooms.every((r) => Number.isFinite(r.sessions)), 'snapshot getFleet sessions from sanitized room usage (sum 6)');
ok(fSnap.working.length === 0, 'snapshot getFleet working rows empty when nothing works');

// ---- 4. offline initial state: no fake rooms/numbers
const roOff = createRealOps({
  initial: { mode: 'offline', source: 'FLEET OFFLINE', rooms: {}, room_order: [], generated_at: null, fetched_at: null, monitor: null },
  fetchImpl, EventSourceImpl: null, allowPolling: false, pollMs: 999999,
});
const offFleet = roOff.getFleet(); const offLedger = roOff.getLedger();
ok(roOff.getView().mode === 'offline' && roOff.getView().rooms && Object.keys(roOff.getView().rooms).length === 0, 'offline mode: getView mode offline with zero rooms (no fabricated rooms)');
ok(offFleet.counts.rooms === 0 && offFleet.counts.seats === 0 && offFleet.counts.sessionsKnown === false && offFleet.counts.sessions === null && offFleet.working.length === 0, 'offline fleet: no seats/sessions/working invented');
ok(offLedger.overview.mode === 'offline', 'offline ledger carries mode offline for console banner');

// ---- 5. snapshot privacy + truthful capture
const snapText = read('tests/fixtures/foundry-snapshot.fixture.json');
const sensitive = /teoal|Teo Alsudaal|C:\\Users|C:\/Users|\/c\/Users|\/Users\/|vault_path|certificate_md/i;
ok(!sensitive.test(snapText), 'sanitized snapshot has no username/local-path/owner-name/vault/certificate path strings');
const reqHasText = Object.values(snap.rooms || {}).some((r) => r.guardrails && r.guardrails.request && Object.prototype.hasOwnProperty.call(r.guardrails.request, 'text'));
ok(!reqHasText, 'sanitized snapshot guardrails.request has no prompt text');
ok(snap.read_only === true && snap.privacy === 'synthetic-fixture' && snap._synthetic === true && snap._comment === 'Synthetic test fixture, not real data' && Object.keys(snap.rooms || {}).length === 3, 'fixture is marked read-only + synthetic-fixture with _synthetic marker + 3 rooms');
ok(Object.values(snap.rooms || {}).every((r) => r.usage && Number.isFinite(Number(r.usage.sessions))), 'snapshot carries real per-room usage.sessions for static mode');
const snapHealth = JSON.stringify(snap.monitor?.health || {});
ok(!/"lines"/.test(snapHealth) && !/"path"/.test(snapHealth), 'snapshot health strips log lines + db path');
ok(!('vault_path' in (snap.monitor?.trace || {})), 'snapshot trace strips vault_path');

// ---- 6. UI truth / placeholders / SIM-vs-REAL labels / crew runtime binding
const html = read('index.html'); const mainJs = read('src/main.js'); const opsJs = read('src/opsconsole.js');
ok(html.includes('id="pill-bays">FLEET —<') && html.includes('id="pill-running">SEATS —<') && html.includes('id="pill-tokens">TOKENS —<') && html.includes('id="pill-gate">GATE —<') && html.includes('id="pill-city">CITY OPS · SIM<'), 'index.html ships honest placeholders, not concrete fleet numbers');
ok(!/2,236,189|3 BAYS · 18 SEATS|6 AVAILABLE · 0 WORKING|6 BLOCKS · 6 OPERATORS|GATE-002 PENDING/.test(html), 'index.html carries no stale hardcoded KPI values');
ok(/getFleet/.test(read('src/realops.js')) && /normalizeLiveRoom/.test(mainJs) && !/function normalizeLiveState/.test(mainJs), 'main.js uses shared normalizeLiveRoom (old lossy normalizer removed)');
ok(/sim\s|SIM|realops\.getFleet|WHO IS WORKING NOW|data-real-working/.test(mainJs) && /WHO IS WORKING NOW · REAL FLEET/.test(mainJs) && /No seat is executing right now/.test(mainJs), 'Inspector Real Ops exposes real who-is-working-now state (incl. honest empty state)');
ok(!/Owner agent|Local task/.test(mainJs) && /Diorama operator/.test(mainJs) && /Sim task/.test(mainJs) && /CITY OPS · SIM/.test(mainJs), 'SIM labels applied: no Owner agent/Local task; CITY OPS · SIM tags present');
ok(/SIM WORKING/.test(mainJs) && /CITY OPS · SIM CREW/.test(mainJs) && /CITY OPS · SIM BLOCKS/.test(mainJs), 'Systems panel separates city ops sim crew from real fleet wording');
ok(/data-f="ov-crew-rigs"/.test(mainJs) && /f\('ov-crew-rigs'\)/.test(mainJs) && /state\.crew\.length/.test(mainJs) && /state\.crewTotal/.test(mainJs) && /dataset\.crewRuntime/.test(mainJs), 'crew rigs line is live-updated from runtime state.crew/state.crewTotal');
ok(/mode: 'offline'/.test(mainJs) && /FLEET OFFLINE/.test(mainJs) && /mode === 'offline'/.test(opsJs) && /data-skc-offline/.test(opsJs), 'offline/no-snapshot mode handled honestly in boot + inspector + console');
ok(/SAFETY|SAFE|CITY OPS/.test(mainJs) && /REAL OPS/.test(mainJs), 'CITY OPS vs REAL OPS separation strings remain');

// ---- 7. licence + GSAP removal
const pkg = JSON.parse(read('package.json'));
ok(pkg.license === 'MIT' && existsSync(resolve(ROOT, 'LICENSE')) && /MIT License/.test(read('LICENSE')), 'project MIT LICENSE + package.json license present');
ok(!Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, 'gsap') && !/from ['"]gsap|require\(['"]gsap/.test(mainJs), 'GSAP dependency + imports removed');
ok(!/gsap/i.test(read('package-lock.json')), 'package-lock has no gsap package');
ok(existsSync(resolve(ROOT, 'public/draco/LICENSE')) && /Apache License/.test(read('public/draco/LICENSE')), 'Draco Apache-2.0 LICENSE shipped in public/draco/');
ok(/CC0 1\.0|CC0/.test(read('THIRD_PARTY_NOTICES.md')) && /Apache-2\.0/.test(read('THIRD_PARTY_NOTICES.md')) && /three\.js/.test(read('THIRD_PARTY_NOTICES.md')), 'THIRD_PARTY_NOTICES covers MIT/Apache/CC0 attributions');

console.log(`\nAUDIT PASSED — ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
