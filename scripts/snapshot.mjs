// Pulls a real, read-only snapshot of the local Orbital Foundry APIs into public/data/foundry-snapshot.json.
// Source: http://127.0.0.1:8791 (existing read-only dashboard). No writes.
// Phase E-1 privacy: sanitized locally — no prompt text, note/chat text, owner name, local paths,
// DB/log lines or certificate file paths. Never publish this snapshot in a public repo (D2).
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.FOUNDRY_API || 'http://127.0.0.1:8791';
const ORDER = ['discovery', 'build', 'launch'];

async function getJson(path) {
  const res = await fetch(BASE + path, {signal: AbortSignal.timeout(15000)});
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const toNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function scrubString(s) {
  return String(s)
    .replace(/[A-Za-z]:\\Users\\[^\s"'<>|]+/gi, '<local-path>')
    .replace(/[A-Za-z]:\/Users\/[^\s"'<>|]+/gi, '<local-path>')
    .replace(/\/c\/Users\/[^\s"'<>|]+/gi, '<local-path>')
    .replace(/Teo Alsudaal/gi, 'Owner')
    .replace(/teoal/gi, '<user>');
}

// Recursively strip sensitive keys and scrub remaining strings.
function scrub(v, key = '') {
  if (key === 'path' || key === 'vault_path' || key === 'certificate_md') return undefined;
  if (key === 'request' && v && typeof v === 'object' && !Array.isArray(v)) {
    const {text, ...rest} = v;
    return scrub(rest, '');
  }
  if (Array.isArray(v)) return v.map((x) => scrub(x)).filter((x) => x !== undefined);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const nv = scrub(val, k);
      if (nv !== undefined) out[k] = nv;
    }
    return out;
  }
  if (typeof v === 'string') return scrubString(v);
  return v;
}

function sanitizeUsage(u) {
  const x = u && typeof u === 'object' ? u : {};
  return {
    input_tokens: toNum(x.input_tokens), output_tokens: toNum(x.output_tokens),
    reasoning_tokens: toNum(x.reasoning_tokens),
    cache_read_tokens: toNum(x.cache_read_tokens), cache_write_tokens: toNum(x.cache_write_tokens),
    api_calls: toNum(x.api_calls), sessions: toNum(x.sessions),
    cost_known: !!x.cost_known, cost_usd: x.cost_usd ?? null, last_at: x.last_at ?? null,
  };
}

// Snapshot members keep real operational state and recent tool *names* — never notes, chat text,
// tool arguments or room_last text. Live API remains the full local source for those.
function sanitizeMember(m) {
  const x = m && typeof m === 'object' ? m : {};
  const tools = Array.isArray(x.tools) ? x.tools.slice(0, 5).map((t) => ({
    name: (t && (t.name || t.tool)) || null, ts: (t && t.ts) ?? null,
  })) : [];
  return {
    id: x.id ?? null, name: x.name || x.id || 'Operator', role: x.role || 'Operator',
    color: x.color || '#9aa4ab', initials: x.initials ?? null,
    available: !!x.available, working: !!x.working,
    elapsed: x.elapsed != null && Number.isFinite(Number(x.elapsed)) ? Number(x.elapsed) : null,
    tools, last_clock: x.last_clock || null, note_clock: x.note_clock || null,
    messages: Number.isFinite(Number(x.messages)) ? Number(x.messages) : null,
    usage: sanitizeUsage(x.usage), model: x.model || null, provider: x.provider || null,
    reasoning_effort: x.reasoning_effort || null, skill_count: x.skill_count ?? null,
  };
}

function sanitizeHealth(h) {
  if (!h || typeof h !== 'object') return h || null;
  const out = clone(h);
  if (out.db && typeof out.db === 'object') delete out.db.path;
  if (out.log && typeof out.log === 'object') delete out.log.lines;
  if (out.gateway && typeof out.gateway === 'object') delete out.gateway.pid;
  return out;
}

function collectProblems(v, path = '', problems = []) {
  if (Array.isArray(v)) { v.forEach((x, i) => collectProblems(x, `${path}[${i}]`, problems)); return problems; }
  if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (['path', 'vault_path', 'certificate_md'].includes(k)) problems.push(`${path}/${k} key`);
      if (k === 'text' && /\/request$/.test(path)) problems.push(`${path}/text prompt key`);
      collectProblems(val, `${path}/${k}`, problems);
    }
    return problems;
  }
  if (typeof v === 'string' && /teoal|Teo Alsudaal|\/Users\/|[A-Za-z]:\\Users/i.test(v)) problems.push(`${path}: ${v.slice(0, 80)}`);
  return problems;
}

const rooms = await getJson('/api/rooms');
const monitor = await getJson('/api/monitor');
const keys = (rooms.rooms || []).map((r) => r.key);
for (const key of ORDER) if (!keys.includes(key)) keys.push(key);

const states = {};
for (const key of keys) {
  const s = await getJson(`/api/state?room=${encodeURIComponent(key)}`);
  const room = s.room || {};
  states[key] = {
    key,
    name: room.name || key,
    team: room.team || room.name || key,
    lead: room.lead || null,
    color: room.color || '#66f0b0',
    phase: s.phase || 'Unknown',
    availability: room.availability || (room.operators_available ? 'active' : 'reserve'),
    operators_available: room.operators_available ?? 0,
    operators_total: room.operators_total ?? (s.members || []).length,
    events_total: room.events_total ?? (s.events || []).length,
    task_stats: s.task_stats || {},
    alerts: s.alerts || [],
    guardrails: s.guardrails || null,
    gantt: Array.isArray(s.gantt) ? s.gantt : [],
    usage: sanitizeUsage(s.usage),
    members: (s.members || []).map(sanitizeMember),
  };
}

const gateList = Array.isArray(monitor.gates) ? monitor.gates : (Array.isArray(monitor.gates?.gates) ? monitor.gates.gates : []);
const snapshot = scrub({
  schema: 'foundry-city-snapshot/2',
  source: BASE,
  generated_at: monitor.generated_at || new Date().toISOString(),
  fetched_at: new Date().toISOString(),
  read_only: true,
  privacy: 'sanitized-local',
  room_order: ORDER,
  rooms: states,
  monitor: {
    tokens: monitor.tokens,
    gates: gateList,
    pending_gates: monitor.pending_gates || [],
    doctor: {ok: monitor.doctor?.ok ?? null, issues: monitor.doctor?.issues || []},
    health: sanitizeHealth(monitor.health),
    alerts: monitor.alerts || [],
    protocol: monitor.protocol || null,
    trace: monitor.trace || null,
    certificates: monitor.certificates || [],
    missions: monitor.missions || [],
  },
});

const problems = collectProblems(snapshot);
if (problems.length) throw new Error(`snapshot privacy check failed: ${problems.slice(0, 6).join(' | ')}`);

const out = resolve(ROOT, 'public/data/foundry-snapshot.json');
await mkdir(dirname(out), {recursive: true});
await writeFile(out, JSON.stringify(snapshot, null, 2) + '\n');
const total = snapshot.monitor.tokens?.global
  ? snapshot.monitor.tokens.global.input_tokens + snapshot.monitor.tokens.global.output_tokens + snapshot.monitor.tokens.global.reasoning_tokens
  : 0;
console.log(`snapshot ${out} · sanitized local · rooms ${Object.keys(states).length} · seats ${Object.values(states).reduce((n, r) => n + r.members.length, 0)} · tokens ${total} · gates ${snapshot.monitor.gates.map((g) => g.id + ':' + g.status).join(',')} · privacy problems 0`);
