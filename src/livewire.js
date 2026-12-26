// FOUNDRY CITY V4.1 — Gate C: live truth layer (switchboards, seat lamps, inspection drones,
// Live Wire ticker, replay DVR).
//
// Hard rules encoded here:
//   * REAL is read-only truth: one source at a time — SIM / LIVE / REPLAY. Switching the source
//     never mutates city-model state. SIM keeps running underneath LIVE/REPLAY; real events are
//     observations (inspection only) and never produce, move or halt sim tokens/pour.
//   * Every real event passes sanitizeEvent() before it can reach state or a visible surface.
//     Only whitelisted fields survive: clock, seat, tool, kind, station (plus ids). Raw arg,
//     note, message, text, summary and paths are never copied into an event.
//   * Seat lamps come from members[].working; workingCount is the API count, never derived fake.
//   * Drones spawn only from sanitized tool events; they inspect, never produce. Bursts coalesce,
//     active flights are capped at 3 and the pending queue at 64. Idle = zero active flights.
//   * Offline = no lamps, no drones, FLEET OFFLINE. Snapshot = not live, live layer inactive,
//     replay disabled. Replay uses the same sanitizer and the same inspection queue from the log.

export const LIVE_ROOMS = Object.freeze([
  Object.freeze({ key: 'discovery', label: 'Discovery', name: 'Research & Discovery Team', stations: ['core', 'comms'], primary: 'core' }),
  Object.freeze({ key: 'build', label: 'Build', name: 'Product Build Team', stations: ['power', 'fab'], primary: 'fab' }),
  Object.freeze({ key: 'launch', label: 'Launch', name: 'Launch & Growth Team', stations: ['gate', 'depot'], primary: 'gate' }),
]);
export const ROOM_MAP = Object.freeze(Object.fromEntries(LIVE_ROOMS.map((r) => [r.key, r])));
export const ROOM_ORDER = Object.freeze(LIVE_ROOMS.map((r) => r.key));
export const SEATS_PER_ROOM = 6;
export const TOTAL_LAMPS = 18;
export const MAX_ACTIVE_DRONES = 3;
export const MAX_QUEUE = 64;
export const COALESCE_WINDOW_S = 1.6;
export const SEEN_MAX = 1024;

export const LIVE_WINDOW_S = 180;
export const TICKER_ROWS_PER_LANE = 8;
export const STALE_AFTER_MS = 30000;
export const REPLAY_RANGES = Object.freeze({ 900: '15m', 3600: '1h' });
export const STATION_LABEL = Object.freeze({ core: 'Core Citadel', power: 'Power & Coolant', comms: 'Comms Spire', fab: 'Fab Works', depot: 'Depot & Relay', gate: 'Gate & Watch' });

const TOOL_RE = /^[a-z][a-z0-9_.-]{0,31}$/i;
const KIND_RE = /^[a-z][a-z0-9_.-]{0,23}$/i;
const ID_RE = /^[a-z0-9_-]{1,32}$/i;
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,31}$/;
const CLOCK_RE = /^\d{2}:\d{2}:\d{2}$/;

export function sanitizeToolName(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || /[\/\\:]/.test(s)) return 'tool';
  return TOOL_RE.test(s) ? s.slice(0, 32) : 'tool';
}
export function sanitizeKind(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return 'tool';
  return KIND_RE.test(s) ? s.slice(0, 24) : 'tool';
}
export function sanitizeId(v) {
  const s = String(v ?? '').trim();
  return ID_RE.test(s) ? s : '';
}
export function sanitizeLabel(v, fallback = 'seat') {
  const s = String(v ?? '').trim();
  if (!s || /[\/\\:@<>]/.test(s)) return fallback;
  return LABEL_RE.test(s) ? s : fallback;
}

export function clockOf(ts, supplied) {
  if (CLOCK_RE.test(String(supplied || ''))) return String(supplied);
  const n = Number(ts);
  if (!Number.isFinite(n)) return '--:--:--';
  try { return new Date(n * 1000).toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  catch { return '--:--:--'; }
}

// V4.1 mapping (projection only): a tool routes the inspection drone to a station
// WITHIN that room's pair (Discovery core/comms, Build power/fab, Launch gate/depot).
// A cross-pair tool falls back to the room's primary station, never another room's station.
export function stationForTool(tool, roomKey = '') {
  const t = String(tool || '').toLowerCase();
  let route = null;
  if (/web|browser|extract|http|fetch|url/.test(t)) route = 'comms';
  else if (/read|search|skill|grep|list|view/.test(t)) route = 'core';
  else if (/power|solar|service|energy|coolant/.test(t)) route = 'power';
  else if (/terminal|exec|bash|shell|code|python|run/.test(t)) route = 'fab';
  else if (/verify|test|gate|cert|settle|audit/.test(t)) route = 'gate';
  else if (/write|patch|edit|file|depot/.test(t)) route = 'depot';
  const room = ROOM_MAP[roomKey];
  if (room) return route && room.stations.includes(route) ? route : room.primary;
  return route || 'gate';
}

// Whitelist sanitizer. Unknown fields (arg/note/message/text/summary/path/...) are dropped
// by construction: they are never read into the returned frozen object.
export function sanitizeEvent(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const ts = Number(raw.ts);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const room = ROOM_MAP[raw.room] ? raw.room : (ROOM_MAP[opts.room] ? opts.room : null);
  if (!room) return null;
  const tool = sanitizeToolName(raw.tool ?? raw.name);
  const kind = sanitizeKind(raw.kind ?? raw.eventKind ?? 'tool');
  const seatId = sanitizeId(raw.seatId ?? raw.member ?? opts.seatId ?? '') || null;
  const seatName = sanitizeLabel(raw.seatName ?? raw.member_name ?? opts.seatName, seatId || 'seat');
  const station = STATION_LABEL[opts.station] ? opts.station : stationForTool(tool, room);
  const source = opts.source === 'replay' ? 'replay' : 'live';
  const seq = Number.isFinite(Number(raw.seq)) ? Number(raw.seq) : null;
  const id = String(opts.id || `${source}:${room}:${seatId || seatName}:${tool}:${kind}:${Math.round(ts * 1000)}:${seq ?? ''}`);
  return Object.freeze({
    id, ts, clock: clockOf(ts, raw.clock ?? raw.eventClock), room, roomLabel: ROOM_MAP[room].label,
    seatId, seatName, tool, kind, station, source,
  });
}

function memberBySeat(fleet, roomKey, seat) {
  try {
    const room = (fleet?.rooms || []).find((r) => r.key === roomKey);
    return (room?.members || []).find((m) => (m.id || m.name) === seat) || null;
  } catch { return null; }
}

export function seatRoster(fleet) {
  const slots = [];
  for (const r of LIVE_ROOMS) {
    const members = (((fleet?.rooms || []).find((x) => x.key === r.key) || {}).members) || [];
    for (let i = 0; i < SEATS_PER_ROOM; i++) {
      const m = members[i] || null;
      slots.push({
        index: slots.length, room: r.key, roomLabel: r.label, roomName: r.name,
        seatId: m ? sanitizeId(m.id || m.name) || null : null,
        seatName: m ? sanitizeLabel(m.name || m.id, 'seat') : null,
        working: !!(m && m.working),
      });
    }
  }
  return slots;
}

export function extractLiveEvents(fleet, nowSec, windowSec = LIVE_WINDOW_S) {
  if (!fleet || !Array.isArray(fleet.members)) return [];
  const out = [];
  const seen = new Set();
  for (const m of fleet.members) {
    if (!m || !m.working) continue;
    const room = ROOM_MAP[m.roomKey] ? m.roomKey : null;
    if (!room) continue;
    const items = [...(Array.isArray(m.tools) ? m.tools : []), ...(Array.isArray(m.recent) ? m.recent : [])];
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      if (it.kind && it.kind !== 'tool') continue;
      const ts = Number(it.ts);
      if (!Number.isFinite(ts)) continue;
      if (Number.isFinite(nowSec) && ts < nowSec - windowSec) continue;
      const ev = sanitizeEvent({ ts, room, tool: it.name ?? it.tool, kind: 'tool', seatId: m.id, seatName: m.name }, { source: 'live' });
      if (!ev || seen.has(ev.id)) continue;
      seen.add(ev.id); out.push(ev);
    }
  }
  out.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return out.slice(-256);
}

// Parse ONLY tool names out of a replay `turn.tools` summary; the summary string itself is
// never returned or stored. Unknown summaries yield no events (no raw text fallback).
export function replayToolsFromSummary(summary) {
  try {
    const s = String(summary ?? '');
    if (!s || s.length > 4000) return [];
    const out = [];
    const seen = new Set();
    for (const line of s.split(/\r?\n/)) {
      const m = /(?:^|\s)tools?:\s*(.+?)\s*$/i.exec(line);
      if (!m) continue;
      for (const part of m[1].split(',')) {
        const t = /^\s*([A-Za-z][A-Za-z0-9_.-]{1,31})(?:\s+[\d.]+\s*s)?\s*$/.exec(part);
        if (!t) continue;
        const name = sanitizeToolName(t[1]);
        if (name === 'tool' || seen.has(name)) continue;
        seen.add(name); out.push(name);
        if (out.length >= 12) return out;
      }
    }
    return out;
  } catch { return []; }
}

export function extractReplayEvents(replay) {
  if (!replay || !Array.isArray(replay.events)) return [];
  const out = [];
  const seen = new Set();
  for (const e of replay.events) {
    if (!e || typeof e !== 'object') continue;
    const room = ROOM_MAP[e.room] ? e.room : null;
    if (!room) continue;
    const ts = Number(e.ts);
    if (!Number.isFinite(ts)) continue;
    const kind = sanitizeKind(e.kind || 'tool');
    const base = { ts, seq: e.seq, room, member: e.member, member_name: e.member_name };
    if (/^turn\.tools$/.test(kind)) {
      const tools = replayToolsFromSummary(e.summary);
      tools.forEach((tool, idx) => {
        const ev = sanitizeEvent({ ...base, tool, kind: 'turn.tools' }, { source: 'replay', id: `replay:${e.room}:${e.seq ?? ''}:${idx}:${tool}` });
        if (ev && !seen.has(ev.id)) { seen.add(ev.id); out.push(ev); }
      });
    } else if (/^(tool|tool_call|tool\.)/.test(kind) || (e.tool || e.name)) {
      const ev = sanitizeEvent({ ...base, tool: e.tool ?? e.name, kind }, { source: 'replay' });
      if (ev && !seen.has(ev.id)) { seen.add(ev.id); out.push(ev); }
    }
  }
  out.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  return out.slice(-512);
}

export function replaySeatActive(replay, seatId, playhead) {
  if (!seatId || !replay) return false;
  const t = Number(playhead);
  if (!Number.isFinite(t)) return false;
  const tasks = Array.isArray(replay.tasks) ? replay.tasks : [];
  if (tasks.some((task) => task && task.member === seatId && Number(task.started_at) <= t && t <= Number(task.terminal_at))) return true;
  const events = Array.isArray(replay.events) ? replay.events : [];
  return events.some((e) => e && e.member === seatId && Number(e.ts) <= t && Number(e.ts) >= t - 12 && String(e.kind || '').includes('tool'));
}

export function buildLampState({ source = 'sim', fleet = null, replay = null, playhead = null } = {}) {
  const slots = seatRoster(fleet);
  if (source !== 'live' && source !== 'replay') {
    return { active: false, slots: slots.map((s) => ({ ...s, lit: false })), litCount: 0, workingCount: null };
  }
  if (source === 'replay') {
    const litSlots = slots.map((s) => ({ ...s, working: replaySeatActive(replay, s.seatId, playhead), lit: replaySeatActive(replay, s.seatId, playhead) }));
    const lit = litSlots.filter((s) => s.lit).length;
    return { active: true, slots: litSlots, litCount: lit, workingCount: lit };
  }
  const mode = fleet?.mode || 'offline';
  if (mode !== 'live' && mode !== 'snapshot') {
    return { active: false, slots: slots.map((s) => ({ ...s, working: false, lit: false })), litCount: 0, workingCount: null, offline: true };
  }
  if (mode === 'snapshot') {
    return { active: false, slots: slots.map((s) => ({ ...s, working: false, lit: false })), litCount: 0, workingCount: null, snapshot: true };
  }
  const liveSlots = slots.map((s) => ({ ...s, working: !!s.working, lit: !!s.working }));
  const lit = liveSlots.filter((s) => s.lit).length;
  const apiWorking = Number.isFinite(Number(fleet?.counts?.working)) ? Number(fleet.counts.working) : null;
  const lampDrift = apiWorking != null && apiWorking !== lit;
  return { active: true, slots: liveSlots, litCount: lit, workingCount: apiWorking == null ? lit : apiWorking, lampDrift };
}

export function tickerLanes(events, limit = TICKER_ROWS_PER_LANE) {
  const list = Array.isArray(events) ? events : [];
  return LIVE_ROOMS.map((room) => {
    const rows = list.filter((e) => e && e.room === room.key).sort((a, b) => b.ts - a.ts || String(a.id).localeCompare(String(b.id))).slice(0, limit)
      .map((e, i) => ({
        id: e.id, clock: e.clock, room: e.room, roomLabel: e.roomLabel, seatId: e.seatId, seatName: e.seatName,
        tool: e.tool, kind: e.kind, station: e.station, ts: e.ts,
        pulse: Number(Math.max(0.16, 1 - (i / Math.max(1, limit)) * 0.82).toFixed(2)),
      }));
    return { key: room.key, label: room.label, name: room.name, rows };
  });
}

export function replayAvailable(ctx) { return !!ctx && ctx.mode === 'live'; }

export function replayStatusText(ctx) {
  const mode = ctx?.mode || 'offline';
  if (mode === 'live') return 'REPLAY READY';
  if (mode === 'snapshot') return 'REPLAY DISABLED · SNAPSHOT';
  return 'REPLAY DISABLED · OFFLINE';
}

export function createLiveController({ getContext, stage, onChange = () => {}, now = () => Date.now() } = {}) {
  const state = {
    source: 'sim', status: 'sim', label: 'SIM · CITY MODEL', stale: false, mode: 'offline',
    lamps: [], lampsActive: false, litCount: 0, workingCount: null, lampDrift: false, slots: [],
    events: [], lanes: tickerLanes([], TICKER_ROWS_PER_LANE), idleText: '', message: '',
    replay: { available: false, enabled: false, statusText: 'REPLAY DISABLED · OFFLINE', loaded: false, range: 900, rangeLabel: '15m', from: null, to: null, playhead: null, playing: false, loading: false },
    seen: new Set(), queue: [], queueLength: 0, seenCount: 0, lastUpdate: null,
    stats: { dispatched: 0, coalesced: 0, dropped: 0, enqueued: 0 },
  };
  let replayMark = null;
  let lastPumpMs = 0;
  let lastSyncMs = 0;

  function emit() { try { onChange(state); } catch { /* listener errors never break layer */ } }
  function ctxNow() { try { return getContext?.() || {}; } catch { return {}; } }
  function rememberSeen(id) {
    state.seen.add(id);
    while (state.seen.size > SEEN_MAX) state.seen.delete(state.seen.values().next().value);
  }

  function clearQueue() { state.queue.length = 0; state.queueLength = 0; }
  function setStageLamps(slotsLit) {
    try { stage?.setSeatLamps?.(slotsLit); } catch { /* stage optional in unit audits */ }
  }
  function clearDrones() {
    clearQueue();
    try { stage?.clearDrones?.(); } catch { /* stage optional */ }
  }

  function enqueue(ev) {
    if (!ev) return;
    const q = state.queue;
    const tail = q.length ? q[q.length - 1] : null;
    if (tail && tail.room === ev.room && tail.station === ev.station && tail.tool === ev.tool && tail.seatId === ev.seatId && Math.abs(tail.lastTs - ev.ts) <= COALESCE_WINDOW_S) {
      tail.count += 1; tail.lastTs = Math.max(tail.lastTs, ev.ts); if (tail.eventIds.length < 32) tail.eventIds.push(ev.id);
      state.stats.coalesced += 1;
      return;
    }
    q.push({
      id: `mission:${ev.source}:${ev.room}:${ev.station}:${ev.tool}:${ev.seatId || ''}:${Math.round(ev.ts * 1000)}:${q.length}`,
      room: ev.room, roomLabel: ev.roomLabel, seatId: ev.seatId, seatName: ev.seatName,
      tool: ev.tool, kind: ev.kind, station: ev.station, ts: ev.ts, clock: ev.clock,
      source: ev.source, count: 1, firstTs: ev.ts, lastTs: ev.ts, eventIds: [ev.id],
    });
    state.stats.enqueued += 1;
    while (q.length > MAX_QUEUE) { q.shift(); state.stats.dropped += 1; }
    state.queueLength = q.length;
  }

  function pump() {
    let guard = 0;
    while (state.queue.length && guard < 8) {
      guard += 1;
      const active = Number(stage?.activeDroneCount?.() || 0);
      if (active >= MAX_ACTIVE_DRONES) break;
      const mission = state.queue[0];
      const ok = stage?.dispatchDrone?.(mission);
      if (!ok) break;
      state.queue.shift();
      state.stats.dispatched += 1;
    }
    state.queueLength = state.queue.length;
  }

  function sync(force = false) {
    const ctx = ctxNow();
    const tMs = Number(now()) || Date.now();
    const nowSec = tMs / 1000;
    const mode = ctx.mode || 'offline';
    const fleet = ctx.fleet || null;
    const src = state.source;
    state.mode = mode;
    state.stale = false;
    state.lampDrift = false;
    state.events = [];
    state.idleText = '';
    state.message = '';

    const replay = ctx.replay || {};
    const range = Number(replay.range) || 900;
    const rpAvailable = replayAvailable({ mode }) && ctx.replayTransport !== false;
    const rp = {
      available: rpAvailable, enabled: false,
      statusText: replayStatusText({ mode }),
      loaded: rpAvailable && !replay.loading && !replay.error && Array.isArray(replay.events) && replay.loadedRange === range,
      range, rangeLabel: REPLAY_RANGES[range] || '15m',
      from: Number.isFinite(Number(replay.from)) ? Number(replay.from) : null,
      to: Number.isFinite(Number(replay.to)) ? Number(replay.to) : null,
      playhead: Number.isFinite(Number(replay.playhead)) ? Number(replay.playhead) : (Number.isFinite(Number(replay.to)) ? Number(replay.to) : null),
      playing: !!replay.playing, loading: !!replay.loading, error: !!replay.error, speed: Number(replay.speed) || 60,
    };
    state.replay = rp;

    if (src === 'sim') {
      state.status = 'sim'; state.label = 'SIM · CITY MODEL';
      state.lampsActive = false; state.litCount = 0; state.workingCount = null;
      state.slots = buildLampState({ source: 'sim', fleet }).slots;
      state.lamps = state.slots.map(() => false);
      state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
      state.message = 'SIM source · city model only · real layer hidden';
      clearDrones(); setStageLamps(state.lamps); try { stage?.setLiveSource?.('sim'); } catch { /* noop */ }
      replayMark = null;
    } else if (src === 'live') {
      try { stage?.setLiveSource?.('live'); } catch { /* noop */ }
      if (mode === 'offline') {
        state.status = 'offline'; state.label = 'FLEET OFFLINE';
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = 'FLEET OFFLINE — no live layer, no seat beacons';
        state.idleText = 'FLEET OFFLINE';
        clearDrones(); setStageLamps(state.lamps);
        replayMark = null;
      } else if (mode === 'snapshot') {
        state.status = 'snapshot'; state.label = 'SNAPSHOT · NOT LIVE';
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = 'SNAPSHOT — replay disabled, live layer inactive';
        state.idleText = 'SNAPSHOT · NOT LIVE';
        clearDrones(); setStageLamps(state.lamps);
        replayMark = null;
      } else {
        const sse = ctx.sse || 'off';
        const lastMs = ctx.lastSuccessAt ? Date.parse(ctx.lastSuccessAt) : NaN;
        const ageMs = Number.isFinite(lastMs) ? tMs - lastMs : null;
        const lost = sse === 'offline' || sse === 'off' || !!ctx.lastError;
        const stale = lost || (ageMs != null && ageMs > STALE_AFTER_MS);
        state.stale = stale;
        if (stale) { state.status = 'stale'; state.label = sse === 'polling' ? 'STALE · POLL' : 'STALE · SSE LOST'; }
        else if (sse === 'polling') { state.status = 'poll'; state.label = 'LIVE · POLL'; }
        else { state.status = 'live'; state.label = sse === 'connecting' ? 'LIVE · SSE CONNECTING' : 'LIVE · SSE LIVE'; }
        const lampState = buildLampState({ source: 'live', fleet });
        state.lampsActive = lampState.active; state.slots = lampState.slots;
        state.litCount = lampState.litCount; state.workingCount = lampState.workingCount;
        state.lampDrift = !!lampState.lampDrift;
        state.lamps = lampState.slots.map((s) => !!s.lit);
        const events = extractLiveEvents(fleet, nowSec, LIVE_WINDOW_S);
        state.events = events;
        // Bound seen to the current live window; ids that fall out can never re-enter it.
        const activeIds = new Set(events.map((e) => e.id));
        for (const id of state.seen) if (!activeIds.has(id)) state.seen.delete(id);
        for (const ev of events) { if (!state.seen.has(ev.id)) { rememberSeen(ev.id); enqueue(ev); } }
        state.seenCount = state.seen.size;
        state.lanes = tickerLanes(events, TICKER_ROWS_PER_LANE);
        const anyRows = state.lanes.some((l) => l.rows.length);
        if (state.workingCount === 0 && !anyRows) state.idleText = 'No seat is executing right now';
        else if (state.workingCount > 0 && !anyRows) state.idleText = 'Seat working — no recent tool call reported';
        if (stale) state.message = `STALE — ${sse === 'polling' ? 'SSE dropped, polling' : 'SSE lost'}; showing last read only`;
        setStageLamps(state.lamps);
        replayMark = null;
      }
    } else { // replay
      try { stage?.setLiveSource?.('replay'); } catch { /* noop */ }
      if (!rp.available) {
        state.status = 'disabled'; state.label = rp.statusText;
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = rp.statusText; state.idleText = rp.statusText;
        clearDrones(); setStageLamps(state.lamps); replayMark = null;
        rp.enabled = false;
      } else if (rp.loading) {
        state.status = 'loading'; state.label = 'REPLAY · LOADING';
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = 'REPLAY · loading log';
        clearDrones(); setStageLamps(state.lamps); replayMark = null;
        rp.enabled = false;
      } else if (rp.error) {
        state.status = 'error'; state.label = 'REPLAY UNAVAILABLE';
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = 'REPLAY UNAVAILABLE — request failed';
        state.idleText = 'REPLAY UNAVAILABLE';
        clearDrones(); setStageLamps(state.lamps); replayMark = null;
        rp.enabled = false;
      } else if (!rp.loaded) {
        state.status = 'ready'; state.label = `REPLAY · ${rp.rangeLabel} · NOT LOADED`;
        state.lampsActive = false; state.litCount = 0; state.workingCount = null;
        state.slots = buildLampState({ source: 'sim', fleet }).slots;
        state.lamps = state.slots.map(() => false);
        state.lanes = tickerLanes([], TICKER_ROWS_PER_LANE);
        state.message = `REPLAY · ${rp.rangeLabel} archive not loaded`;
        clearDrones(); setStageLamps(state.lamps); replayMark = null;
        rp.enabled = rcRangeReady(rp);
      } else {
        rp.enabled = true;
        state.status = rp.playing ? 'replay-playing' : 'replay-paused';
        state.label = `REPLAY · ${rp.rangeLabel}`;
        const all = extractReplayEvents(replay);
        const playhead = rp.playhead ?? rp.to ?? nowSec;
        const before = all.filter((e) => e.ts <= playhead + 0.001);
        state.events = before;
        const lampState = buildLampState({ source: 'replay', fleet, replay, playhead });
        state.lampsActive = lampState.active; state.slots = lampState.slots;
        state.litCount = lampState.litCount; state.workingCount = lampState.workingCount;
        state.lamps = lampState.slots.map((s) => !!s.lit);
        state.lanes = tickerLanes(before, TICKER_ROWS_PER_LANE);
        if (!before.length) state.idleText = 'No recorded tool event before this point';
        // Same inspection path from the log: enqueue events crossed by the playhead. On first load
        // or a backwards seek, inspect the short pre-roll window ending at the playhead.
        if (replayMark == null) {
          replayMark = playhead;
          for (const ev of all) if (ev.ts > playhead - 8 && ev.ts <= playhead) { rememberSeen(ev.id); enqueue(ev); }
        } else if (playhead > replayMark + 0.01) {
          for (const ev of all) if (ev.ts > replayMark && ev.ts <= playhead) { if (!state.seen.has(ev.id)) { rememberSeen(ev.id); enqueue(ev); } }
          replayMark = playhead;
        } else if (playhead < replayMark - 0.5) {
          clearDrones();
          for (const ev of all) if (ev.ts > playhead - 8 && ev.ts <= playhead) { rememberSeen(ev.id); enqueue(ev); }
          replayMark = playhead;
        }
        setStageLamps(state.lamps);
      }
    }

    state.lastUpdate = tMs;
    pump();
    emit();
    return state;
  }

  function rcRangeReady(rp) { return !!rp && rp.available && !rp.loading && !rp.error; }

  function setSource(source) {
    const src = source === 'live' || source === 'replay' ? source : 'sim';
    if (src === 'replay') {
      const ctx = ctxNow();
      if (!replayAvailable({ mode: ctx.mode || 'offline' })) {
        // Honest disabled state: keep current source; UI shows REPLAY DISABLED.
        state.replay = { ...state.replay, statusText: replayStatusText({ mode: ctx.mode || 'offline' }) };
        emit();
        return false;
      }
    }
    if (state.source !== src) {
      state.source = src;
      state.seen.clear(); state.seenCount = 0;
      replayMark = null;
      clearDrones();
    }
    sync(true);
    return true;
  }

  function refresh() { return sync(true); }
  function tick(dt = 0) {
    const t = Number(now()) || Date.now();
    // 6-8 Hz context sync in the main loop keeps polled/SSE updates prompt without DOM spam.
    if (t - lastSyncMs >= 140) { lastSyncMs = t; sync(false); }
    else if (state.source !== 'sim') { pump(); }
    return state;
  }

  function snapshot() {
    return {
      source: state.source, status: state.status, label: state.label, stale: state.stale, mode: state.mode,
      lamps: state.lamps.slice(), lampsActive: state.lampsActive, litCount: state.litCount, workingCount: state.workingCount, lampDrift: state.lampDrift,
      slots: state.slots.map((s) => ({ ...s })), events: state.events.map((e) => ({ id: e.id, ts: e.ts, clock: e.clock, room: e.room, roomLabel: e.roomLabel, seatId: e.seatId, seatName: e.seatName, tool: e.tool, kind: e.kind, station: e.station, source: e.source })),
      lanes: state.lanes.map((l) => ({ key: l.key, label: l.label, name: l.name, rows: l.rows.map((r) => ({ ...r })) })),
      idleText: state.idleText, message: state.message,
      replay: { ...state.replay },
      queueLength: state.queue.length, seenCount: state.seen.size,
      stats: { ...state.stats },
    };
  }

  // Internal helpers for unit audits / callers that need deterministic time.
  function _setNow(fn) { now = fn; }
  function _queueForAudit() { return state.queue.map((m) => ({ ...m })); }

  return { setSource, refresh, tick, snapshot, _setNow, _queueForAudit, _state: state };
}

export default createLiveController;
