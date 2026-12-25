// Foundry City Phase D — Real Ops read-only controller.
// Talks ONLY to the local Orbital Foundry API (read-only) or the baked real snapshot.
// It never imports or mutates the city model; city simulation and real ops stay separate.

export const OPS_TABS = ['overview', 'guardrails', 'gates', 'tokens', 'schedule', 'evals', 'missions', 'trace'];
export const REPLAY_RANGES = [900, 3600, 21600, 86400];
export const REPLAY_SPEEDS = [1, 10, 60, 600];

const nowIso = () => new Date().toISOString();
const toNum = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function defaultFetch(url, opts = {}) { return fetch(url, opts); }

function abortTimeout(ms) {
  if (typeof AbortController === 'undefined') return { signal: undefined, clear() {} };
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  return { signal: ac.signal, clear() { clearTimeout(t); } };
}

async function fetchJson(fetchImpl, url, timeout = 6000) {
  const ab = abortTimeout(timeout);
  try {
    const res = await fetchImpl(url, { signal: ab.signal, cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res || !res.ok) throw new Error(`${url} → HTTP ${res ? res.status : 'no response'}`);
    const ct = (res.headers?.get?.('content-type') || '') + '';
    if (ct && !ct.includes('json')) throw new Error(`${url} → not JSON`);
    return await res.json();
  } finally {
    ab.clear();
  }
}

export function normalizeMonitor(mon = {}) {
  const m = mon || {};
  const gateList = Array.isArray(m.gates) ? m.gates : (Array.isArray(m.gates?.gates) ? m.gates.gates : []);
  return {
    tokens: m.tokens || null,
    gates: gateList,
    pending_gates: Array.isArray(m.pending_gates) ? m.pending_gates : gateList.filter((g) => g && g.status === 'pending'),
    certificates: Array.isArray(m.certificates) ? m.certificates : (Array.isArray(m.certs) ? m.certs : []),
    missions: Array.isArray(m.missions) ? m.missions : [],
    doctor: { ok: m.doctor?.ok ?? null, issues: Array.isArray(m.doctor?.issues) ? m.doctor.issues : [] },
    health: m.health || null,
    alerts: Array.isArray(m.alerts) ? m.alerts : [],
    protocol: m.protocol || null,
    trace: m.trace || null,
  };
}

// ------------------------------------------------------------------ room / member normalization (Phase E-1 truth layer)
// Preserves the real fleet fields: working/elapsed, recent tools, note/room_last, description,
// messages, full usage (sessions/api_calls/cache). Never invents missing values.
function normalizeUsage(u) {
  const x = u && typeof u === 'object' ? u : {};
  return {
    input_tokens: toNum(x.input_tokens),
    output_tokens: toNum(x.output_tokens),
    reasoning_tokens: toNum(x.reasoning_tokens),
    cache_read_tokens: toNum(x.cache_read_tokens),
    cache_write_tokens: toNum(x.cache_write_tokens),
    api_calls: toNum(x.api_calls),
    sessions: toNum(x.sessions),
    cost_known: !!x.cost_known,
    cost_usd: x.cost_usd ?? null,
    last_at: x.last_at ?? null,
  };
}

function normalizeMember(m) {
  const x = m && typeof m === 'object' ? m : {};
  const elapsed = x.elapsed != null && Number.isFinite(Number(x.elapsed)) ? Number(x.elapsed) : null;
  return {
    id: x.id ?? null,
    name: x.name || x.id || 'Operator',
    role: x.role || 'Operator',
    color: x.color || '#9aa4ab',
    initials: x.initials ?? null,
    available: !!x.available,
    working: !!x.working,
    elapsed,
    tools: Array.isArray(x.tools) ? clone(x.tools) : [],
    recent: Array.isArray(x.recent) ? clone(x.recent) : [],
    note: typeof x.note === 'string' ? x.note : '',
    note_clock: x.note_clock || null,
    last_clock: x.last_clock || null,
    description: typeof x.description === 'string' ? x.description : '',
    messages: Number.isFinite(Number(x.messages)) ? Number(x.messages) : null,
    room_last: x.room_last && typeof x.room_last === 'object' ? clone(x.room_last) : null,
    usage: normalizeUsage(x.usage),
    model: x.model || null,
    provider: x.provider || null,
    reasoning_effort: x.reasoning_effort || null,
    skill_count: x.skill_count ?? null,
  };
}

function normalizeRoom(x, key) {
  const r = x && typeof x === 'object' ? x : {};
  const members = (Array.isArray(r.members) ? r.members : []).map(normalizeMember);
  const avail = members.filter((m) => m.available).length;
  return {
    key,
    name: r.name || r.team || key,
    team: r.team || r.name || key,
    lead: r.lead || null,
    color: r.color || '#ff3146',
    phase: r.phase || 'Unknown',
    availability: r.availability || (avail > 0 ? 'active' : 'reserve'),
    operators_available: r.operators_available ?? avail,
    operators_total: r.operators_total ?? members.length,
    events_total: toNum(r.events_total),
    task_stats: r.task_stats && typeof r.task_stats === 'object' ? clone(r.task_stats) : {},
    alerts: Array.isArray(r.alerts) ? clone(r.alerts) : [],
    usage: r.usage && typeof r.usage === 'object' ? normalizeUsage(r.usage) : null,
    members,
  };
}

// Live /api/state?room= payload -> normalized room (keeps all real member fields).
export function normalizeLiveRoom(st, key) {
  const s = st && typeof st === 'object' ? st : {};
  const r = s.room && typeof s.room === 'object' ? s.room : {};
  const members = Array.isArray(s.members) ? s.members : [];
  const avail = members.filter((m) => m.available).length;
  return normalizeRoom({
    ...r,
    name: r.name || s.name || key,
    team: r.team || s.team || r.name || key,
    phase: s.phase || r.phase || 'Unknown',
    availability: r.availability || ((r.operators_available ?? avail) > 0 ? 'active' : 'reserve'),
    operators_available: r.operators_available ?? avail,
    operators_total: r.operators_total ?? members.length,
    events_total: r.events_total ?? (Array.isArray(s.events) ? s.events.length : 0),
    task_stats: s.task_stats || {},
    alerts: Array.isArray(s.alerts) ? s.alerts : [],
    usage: s.usage || null,
    members,
  }, key);
}

function snapshotRoomSummary(r, key) {
  return normalizeRoom(r, key);
}

function emptyReplay(range = 900) {
  return {
    range, loading: false, error: null, loadedRange: null,
    from: null, to: null, anchor: null, generatedAt: null,
    counts: null, events: [], tasks: [], snapshots: [], tokens: null,
    playhead: null, playing: false, speed: 60,
  };
}

export function createRealOps({
  initial = null,
  fetchImpl = defaultFetch,
  EventSourceImpl = (typeof EventSource !== 'undefined' ? EventSource : null),
  pollMs = 15000,
  apiBase = '',
  allowPolling = (typeof window !== 'undefined'),
  now = () => Date.now(),
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  setTimeoutImpl = setTimeout,
} = {}) {
  const listeners = new Set();
  let started = false;
  let es = null;
  let pollTimer = null;
  let streamTimer = null;
  let lastStreamRefresh = 0;
  let disposed = false;
  let lastReplayTickEmit = 0;
  let retryTimer = null;

  const state = {
    mode: 'boot',
    transport: 'boot',
    sse: 'off',
    live: false,
    sourceLabel: 'not loaded',
    fetchedAt: null,
    generatedAt: null,
    rooms: [],
    roomOrder: [],
    roomStates: {},
    monitor: normalizeMonitor(null),
    opsTab: 'overview',
    replayMode: 'live',
    replay: emptyReplay(900),
    lastError: null,
    lastSuccessAt: null,
    refreshing: false,
  };

  function emit() {
    if (disposed) return;
    for (const fn of [...listeners]) { try { fn(state); } catch { /* listener errors must not break controller */ } }
  }
  function subscribe(fn) { if (typeof fn !== 'function') return () => {}; listeners.add(fn); return () => listeners.delete(fn); }

  function applyInitial(data) {
    if (!data) return;
    const mode = data.mode === 'live' ? 'live' : (data.mode === 'offline' ? 'offline' : 'snapshot');
    const roomsObj = data.rooms && !Array.isArray(data.rooms) ? data.rooms : {};
    let order = Array.isArray(data.room_order) ? data.room_order.slice() : Object.keys(roomsObj);
    if (mode === 'offline') order = [];
    else if (!order.length) order = ['discovery', 'build', 'launch'];
    state.roomOrder = order;
    state.rooms = order.map((k) => snapshotRoomSummary(roomsObj[k], k));
    state.roomStates = {};
    for (const k of order) {
      const r = roomsObj[k] || {};
      const hasGuard = !!r.guardrails;
      const hasGantt = Array.isArray(r.gantt) && r.gantt.length > 0;
      state.roomStates[k] = {
        partial: !(hasGuard || hasGantt),
        key: k,
        name: r.name || k,
        phase: r.phase || 'Unknown',
        usage: r.usage ? normalizeUsage(r.usage) : null,
        members: clone(r.members || []),
        alerts: clone(r.alerts || []),
        task_stats: clone(r.task_stats || {}),
        events_total: r.events_total ?? 0,
        guardrails: r.guardrails || null,
        gantt: Array.isArray(r.gantt) ? r.gantt : null,
        events: [],
        tasks: [],
      };
    }
    state.monitor = normalizeMonitor(data.monitor);
    state.mode = mode;
    state.transport = mode;
    state.live = mode === 'live';
    state.sourceLabel = data.source || (mode === 'live' ? 'local Orbital Foundry API via dev proxy' : (mode === 'offline' ? 'no live API · no baked snapshot' : 'baked real ops snapshot'));
    state.generatedAt = data.generated_at || null;
    state.fetchedAt = data.fetched_at || data.generated_at || null;
    state.lastSuccessAt = mode === 'live' ? nowIso() : null;
    state.lastError = null;
  }

  function applyLive(roomsRes, mon, stateMap, keys) {
    if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
    const roomsList = Array.isArray(roomsRes?.rooms) ? roomsRes.rooms : [];
    const order = keys && keys.length ? keys : (roomsList.length ? roomsList.map((r) => r.key) : (Array.isArray(mon?.room_order) ? mon.room_order : []));
    const fallbackOrder = state.roomOrder.length ? state.roomOrder : ['discovery', 'build', 'launch'];
    const finalOrder = order.length ? order : fallbackOrder;
    state.roomOrder = finalOrder;
    state.rooms = finalOrder.map((k) => normalizeLiveRoom(stateMap[k] || {}, k));
    state.roomStates = {};
    for (const k of finalOrder) {
      state.roomStates[k] = { ...(stateMap[k] || {}), partial: false };
    }
    state.monitor = normalizeMonitor(mon);
    state.mode = 'live';
    state.transport = 'live';
    state.live = true;
    state.sourceLabel = 'local Orbital Foundry API via dev proxy';
    state.generatedAt = mon?.generated_at || new Date(now()).toISOString();
    state.fetchedAt = new Date(now()).toISOString();
    state.lastSuccessAt = nowIso();
    state.lastError = null;
  }

  async function fetchLiveSnapshot() {
    const roomsRes = await fetchJson(fetchImpl, `${apiBase}/api/rooms`, 6000);
    const mon = await fetchJson(fetchImpl, `${apiBase}/api/monitor`, 6000);
    const list = Array.isArray(roomsRes?.rooms) ? roomsRes.rooms : [];
    let keys = [];
    if (Array.isArray(mon?.room_order) && mon.room_order.length) keys = mon.room_order.slice();
    if (!keys.length) keys = list.map((r) => r.key).filter(Boolean);
    if (!keys.length) keys = state.roomOrder.length ? state.roomOrder.slice() : ['discovery', 'build', 'launch'];
    const stateMap = {};
    await Promise.all(keys.map(async (k) => {
      stateMap[k] = await fetchJson(fetchImpl, `${apiBase}/api/state?room=${encodeURIComponent(k)}`, 6000);
    }));
    return { roomsRes, mon, stateMap, keys };
  }

  async function refresh() {
    if (state.refreshing) return state;
    state.refreshing = true;
    emit();
    try {
      const { roomsRes, mon, stateMap, keys } = await fetchLiveSnapshot();
      applyLive(roomsRes, mon, stateMap, keys);
      if (started && !disposed) ensureStream();
    } catch (err) {
      state.lastError = String(err?.message || err);
      if (state.mode !== 'live') {
        state.transport = state.mode === 'snapshot' ? 'snapshot' : (state.mode === 'offline' ? 'offline' : 'boot');
        state.live = false;
        state.sse = 'off';
      } else {
        // keep last successful real data; mark connection degraded, retry shortly + polling fallback
        state.live = false;
        state.sse = 'offline';
        if (started && !disposed && retryTimer == null) {
          retryTimer = setTimeoutImpl(() => {
            retryTimer = null;
            if (!disposed && !state.refreshing) refresh();
          }, 2500);
        }
      }
    } finally {
      state.refreshing = false;
      emit();
    }
    return state;
  }

  function stopPolling() {
    if (pollTimer != null) { try { clearIntervalImpl(pollTimer); } catch { /* noop */ } pollTimer = null; }
  }
  function startPolling() {
    if (!allowPolling || disposed || pollTimer != null) return;
    state.sse = 'polling';
    pollTimer = setIntervalImpl(() => { if (!disposed && !state.refreshing) refresh(); }, Math.max(3000, Number(pollMs) || 15000));
  }
  function closeStream() {
    if (es) { try { es.onopen = null; es.onmessage = null; es.onerror = null; es.close?.(); } catch { /* noop */ } es = null; }
    if (streamTimer != null) { clearTimeout(streamTimer); streamTimer = null; }
  }
  function ensureStream() {
    if (disposed || state.mode !== 'live') return;
    if (es) { if (state.sse === 'off') state.sse = 'live'; return; }
    if (!EventSourceImpl) { startPolling(); emit(); return; }
    try {
      state.sse = 'connecting';
      es = new EventSourceImpl(`${apiBase}/api/stream`);
      es.onopen = () => { if (disposed) return; state.sse = 'live'; stopPolling(); emit(); };
      es.onmessage = () => {
        const t = now();
        if (t - lastStreamRefresh < 2500) return;
        lastStreamRefresh = t;
        if (streamTimer != null) return;
        streamTimer = setTimeoutImpl(() => {
          streamTimer = null;
          if (!disposed && !state.refreshing && state.mode === 'live') refresh();
        }, 250);
      };
      es.onerror = () => {
        closeStream();
        state.sse = 'offline';
        startPolling();
        emit();
      };
    } catch {
      es = null;
      state.sse = 'offline';
      startPolling();
      emit();
    }
  }

  function start() {
    if (started) return state;
    started = true;
    if (state.mode === 'live') ensureStream();
    return state;
  }
  function stop() {
    started = false;
    if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
    closeStream();
    stopPolling();
    state.sse = 'off';
    emit();
  }

  function setOpsTab(tab) {
    if (!OPS_TABS.includes(tab)) return state.opsTab;
    state.opsTab = tab;
    emit();
    return state.opsTab;
  }

  async function loadReplay(range = state.replay.range) {
    const r = REPLAY_RANGES.includes(Number(range)) ? Number(range) : 900;
    state.replay.range = r;
    state.replay.loading = true;
    state.replay.error = null;
    emit();
    try {
      const d = await fetchJson(fetchImpl, `${apiBase}/api/replay?range=${r}`, 8000);
      if (!d || d.ok === false) throw new Error('/api/replay returned not-ok');
      const from = toNum(d.from, null);
      const to = toNum(d.to, null);
      state.replay = {
        ...state.replay,
        range: r, loadedRange: r, loading: false, error: null,
        from, to, anchor: d.anchor ?? null, generatedAt: d.generated_at || null,
        counts: d.counts || null,
        events: Array.isArray(d.events) ? d.events : [],
        tasks: Array.isArray(d.tasks) ? d.tasks : [],
        snapshots: Array.isArray(d.snapshots) ? d.snapshots : [],
        tokens: d.tokens || null,
        playhead: to ?? state.replay.playhead ?? now() / 1000,
        playing: false,
      };
    } catch (err) {
      state.replay.loading = false;
      state.replay.error = String(err?.message || err);
    }
    emit();
    return state.replay;
  }

  function setReplayMode(mode) {
    if (mode !== 'live' && mode !== 'archive') return state.replayMode;
    state.replayMode = mode;
    if (mode === 'archive') {
      if (state.replay.loadedRange !== state.replay.range && !state.replay.loading) { loadReplay(state.replay.range); return state.replayMode; }
      state.replay.playing = false;
    } else {
      state.replay.playing = false;
    }
    emit();
    return state.replayMode;
  }

  function setReplayRange(range) {
    const r = REPLAY_RANGES.includes(Number(range)) ? Number(range) : 900;
    state.replay.range = r;
    state.replayMode = 'archive';
    state.replay.playing = false;
    loadReplay(r);
    return state.replayMode;
  }

  function toggleReplayPlaying() {
    if (state.replayMode !== 'archive') return false;
    if (!state.replay.events.length && !state.replay.loading && state.replay.loadedRange !== state.replay.range) {
      loadReplay(state.replay.range);
      return false;
    }
    state.replay.playing = !state.replay.playing;
    if (state.replay.playing && state.replay.from != null && state.replay.to != null && state.replay.to > state.replay.from) {
      const t = Number(state.replay.playhead);
      if (!Number.isFinite(t) || t < state.replay.from || t >= state.replay.to - 0.0001) state.replay.playhead = state.replay.from;
    }
    emit();
    return state.replay.playing;
  }

  function setReplaySpeed(n) {
    const s = Number(n);
    if (!REPLAY_SPEEDS.includes(s)) return state.replay.speed;
    state.replay.speed = s;
    emit();
    return s;
  }

  function setReplayPlayhead(t) {
    const v = Number(t);
    if (!Number.isFinite(v)) return state.replay.playhead;
    if (state.replay.from != null) state.replay.playhead = Math.max(state.replay.from, Math.min(state.replay.to ?? v, v));
    else state.replay.playhead = v;
    emit();
    return state.replay.playhead;
  }

  function tick(dt) {
    const rp = state.replay;
    if (state.replayMode !== 'archive' || !rp.playing || rp.from == null || rp.to == null || rp.to <= rp.from) return;
    const step = Math.max(0, Number(dt) || 0) * (Number(rp.speed) || 1);
    if (!step) return;
    let t = Number(rp.playhead ?? rp.to) + step;
    const span = rp.to - rp.from;
    if (t >= rp.to) t = rp.from + ((t - rp.from) % span);
    rp.playhead = t;
    const wall = now();
    if (wall - lastReplayTickEmit > 220) { lastReplayTickEmit = wall; emit(); }
  }

  function getView() {
    const monitor = {
      ...clone(state.monitor),
      // convenience aliases identical to old monitor shape for any older consumer
    };
    const rooms = {};
    for (const k of state.roomOrder) {
      const r = state.rooms.find((x) => x.key === k);
      if (r) rooms[k] = clone(r);
    }
    return {
      schema: state.mode === 'live' ? 'foundry-city-live/2' : (state.mode === 'offline' ? 'foundry-city-offline/2' : 'foundry-city-snapshot/2'),
      mode: state.mode,
      source: state.sourceLabel,
      generated_at: state.generatedAt || state.fetchedAt,
      fetched_at: state.fetchedAt,
      room_order: state.roomOrder.slice(),
      rooms,
      monitor,
    };
  }

  // Phase E-1 — single real-fleet selector for the dashboard (read-only; never city sim).
  function getFleet() {
    const rooms = state.roomOrder.map((k) => state.rooms.find((r) => r.key === k)).filter(Boolean);
    const members = [];
    for (const r of rooms) {
      for (const m of (r.members || [])) members.push({ ...clone(m), roomKey: r.key, roomName: r.name });
    }
    const working = members.filter((m) => m.working);
    const sessionsKnown = rooms.some((r) => r.usage && Number.isFinite(Number(r.usage.sessions)));
    const sessions = sessionsKnown
      ? rooms.reduce((n, r) => n + toNum(r.usage?.sessions), 0)
      : (Number.isFinite(Number(state.monitor.tokens?.global?.sessions)) ? Number(state.monitor.tokens.global.sessions) : null);
    const g = state.monitor.tokens?.global || {};
    const tokens = toNum(g.input_tokens) + toNum(g.output_tokens) + toNum(g.reasoning_tokens);
    const gates = state.monitor.gates || [];
    const gatePending = gates.filter((x) => x && x.status === 'pending');
    return {
      mode: state.mode,
      live: state.live,
      transport: state.transport,
      sse: state.sse,
      source: state.sourceLabel,
      fetchedAt: state.fetchedAt,
      generatedAt: state.generatedAt,
      counts: {
        rooms: rooms.length,
        seats: members.length,
        available: members.filter((m) => m.available).length,
        working: working.length,
        sessions,
        sessionsKnown,
        tokens,
        events: rooms.reduce((n, r) => n + toNum(r.events_total), 0),
        gates: gates.length,
        pendingGates: gatePending.length,
      },
      rooms: rooms.map((r) => ({
        ...clone(r),
        working: (r.members || []).filter((m) => m.working).length,
        sessions: sessionsKnown ? toNum(r.usage?.sessions) : null,
      })),
      members,
      working,
      lastError: state.lastError,
    };
  }

  function getLedger() {
    const mon = state.monitor;
    const rooms = state.rooms;
    const totalSeats = rooms.reduce((n, r) => n + (r.members?.length || 0), 0);
    const available = rooms.reduce((n, r) => n + (r.members || []).filter((m) => m.available).length, 0);
    const working = rooms.reduce((n, r) => n + (r.members || []).filter((m) => m.working).length, 0);
    const g = mon.tokens?.global || {};
    const totalTokens = toNum(g.input_tokens) + toNum(g.output_tokens) + toNum(g.reasoning_tokens);
    const gates = mon.gates || [];
    const pending = gates.filter((x) => x.status === 'pending');
    const approved = gates.filter((x) => x.status === 'approved');
    const rejected = gates.filter((x) => x.status === 'rejected');
    const perRoom = state.roomOrder.map((k) => {
      const room = rooms.find((r) => r.key === k) || { key: k, name: k, members: [], alerts: [] };
      const rs = state.roomStates[k] || {};
      return {
        key: k, name: room.name, phase: room.phase, availability: room.availability,
        guardrails: rs.guardrails || null,
        gantt: Array.isArray(rs.gantt) ? rs.gantt : (Array.isArray(rs.tasks) ? rs.tasks : null),
        tasks: Array.isArray(rs.tasks) ? rs.tasks : [],
        events: Array.isArray(rs.events) ? rs.events : [],
        alerts: Array.isArray(rs.alerts) ? rs.alerts : (room.alerts || []),
        partial: rs.partial !== false,
        events_total: room.events_total ?? 0,
        task_stats: room.task_stats || {},
        members: room.members || [],
      };
    });
    return {
      overview: {
        rooms: rooms.map((r) => ({ key: r.key, name: r.name, phase: r.phase, availability: r.availability, members: r.members?.length || 0, available: (r.members || []).filter((m) => m.available).length, working: (r.members || []).filter((m) => m.working).length, events_total: r.events_total || 0, task_stats: r.task_stats || {} })),
        counts: { rooms: rooms.length, seats: totalSeats, available, working, events: rooms.reduce((n, r) => n + (r.events_total || 0), 0), alerts: (mon.alerts || []).length, pending: pending.length, approved: approved.length, rejected: rejected.length, tokens: totalTokens, certificates: (mon.certificates || []).length, missions: (mon.missions || []).length },
        health: mon.health, doctor: mon.doctor, generatedAt: state.generatedAt, fetchedAt: state.fetchedAt, live: state.live, mode: state.mode, transport: state.transport, sse: state.sse,
      },
      guardrails: { rooms: perRoom.map((r) => ({ key: r.key, name: r.name, phase: r.phase, guardrails: r.guardrails, partial: r.partial })), alerts: mon.alerts || [], doctor: mon.doctor, health: mon.health },
      gates: { gates, pending, approved, rejected },
      tokens: { tokens: mon.tokens, global: g, total: totalTokens, budgets: mon.tokens?.budgets || null, rooms: rooms.map((r) => ({ key: r.key, name: r.name, usage: state.roomStates[r.key]?.usage || mon.tokens?.rooms?.[r.key] || null })) },
      schedule: { rooms: perRoom.map((r) => ({ key: r.key, name: r.name, rows: r.gantt, partial: r.partial || r.gantt == null })) },
      evals: { certificates: mon.certificates || [] },
      missions: { missions: mon.missions || [] },
      trace: mon.trace || null,
    };
  }

  function getStats() {
    return {
      mode: state.mode, transport: state.transport, sse: state.sse, live: state.live, started,
      rooms: state.rooms.length, seats: state.rooms.reduce((n, r) => n + (r.members?.length || 0), 0),
      gates: state.monitor.gates.length, certificates: state.monitor.certificates.length,
      replayMode: state.replayMode, replayLoadedRange: state.replay.loadedRange,
      replayEvents: state.replay.events.length, replayTasks: state.replay.tasks.length,
      lastError: state.lastError,
    };
  }

  function dispose() {
    disposed = true;
    stop();
    listeners.clear();
  }

  if (initial) applyInitial(initial);

  return {
    state, subscribe, start, stop, refresh, dispose,
    setOpsTab, loadReplay, setReplayMode, setReplayRange, toggleReplayPlaying,
    setReplaySpeed, setReplayPlayhead, tick, getView, getFleet, getLedger, getStats,
    // for tests / advanced callers
    _internal: { fetchLiveSnapshot, applyInitial, normalizeMonitor },
  };
}

export default createRealOps;
