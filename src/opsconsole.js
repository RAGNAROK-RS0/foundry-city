// Foundry City Phase D — Sky Ops Console.
// Expandable #sky-console overlay with two clearly separated tabs:
//   CITY OPS  — read-only summary of src/city-model.js (+ jump-to-block, no duplicate controls)
//   REAL OPS  — read-only Orbital Foundry ledger (realops.getLedger()) + replay/archive deck
//
// Contract:
//   createOpsConsole({ realops, getModel, actions, onClose, onOpenPalette, onCityBlock }) ->
//     { root, open(tab='city'|'real', { opsTab?, replay? }), close(), isOpen(), setTab(tab), update(), dispose() }
// Contains-templates below build HTML strings from local read-only data (baked snapshot / local
// 8791 monitor API / the pure city model). Every interpolated value passes through esc() (or a
// numeric formatter), and no request text or prompt is ever rendered — only counts/status/ids.
// The console never mutates the city model and never writes to real ops. It only calls the
// documented realops methods (refresh/loadReplay/subscribe/setOpsTab/setReplay*) and the optional
// navigation callbacks. Missing snapshot fields are surfaced verbatim, never fabricated.

import './opsconsole.css';

export const SKY_CONSOLE_ID = 'sky-console';
export const CONSOLE_TABS = ['city', 'real'];
export const LEDGER_TABS = [
  { id: 'overview', label: 'OVERVIEW' },
  { id: 'guardrails', label: 'GUARDRAILS' },
  { id: 'gates', label: 'GATES' },
  { id: 'tokens', label: 'TOKENS' },
  { id: 'schedule', label: 'SCHEDULE' },
  { id: 'evals', label: 'EVALUATIONS' },
  { id: 'missions', label: 'MISSIONS' },
  { id: 'trace', label: 'TRACE VAULT' },
];
export const REPLAY_RANGE_OPTS = [
  { value: 900, label: '15m' },
  { value: 3600, label: '1h' },
  { value: 21600, label: '6h' },
  { value: 86400, label: '24h' },
];
export const REPLAY_SPEED_OPTS = [1, 10, 60, 600];
const REPLAY_RANGE_LABEL = { 900: '15m', 3600: '1h', 21600: '6h', 86400: '24h' };
const CITY_BLOCK_ORDER = ['fab', 'power', 'core', 'comms', 'depot', 'gate'];
const BLOCK_COLOR = { fab: '#d9dee2', power: '#5fb7ae', core: '#ff3146', comms: '#ffb15c', depot: '#c07bd4', gate: '#ff667a' };
const ROOM_COLOR = { discovery: '#fde047', build: '#34d399', launch: '#ff667a' };
const SNAPSHOT_MISSING = 'not captured in snapshot — available from live API';

// ------------------------------------------------------------------ tiny formatting helpers
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const numOrNull = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, Math.max(0, n - 1)).trimEnd()}…` : t; };
const fmtInt = (v) => { if (v == null || v === '') return '—'; const n = Number(v); return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—'; };
const fmtNum1 = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(1) : '—');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');

function toDate(v) {
  if (v == null || v === '') return null;
  let d;
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v))) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    d = new Date(n > 1e12 ? n : n * 1000);
  } else {
    d = new Date(v);
  }
  return Number.isNaN(d.getTime()) ? null : d;
}
function fmtClock(v) {
  const d = toDate(v);
  if (!d) return '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function fmtDateTime(v) {
  const d = toDate(v);
  if (!d) return v == null || v === '' ? '—' : String(v);
  return `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtAge(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return '—';
  if (n < 90) return `${Math.round(n)}s`;
  if (n < 5400) return `${Math.round(n / 60)}m`;
  if (n < 172800) return `${(n / 3600).toFixed(1)}h`;
  return `${Math.round(n / 86400)}d`;
}
function rangeLabel(r) { return REPLAY_RANGE_LABEL[Number(r)] || `${Math.round(num(r) / 60)}m`; }
function sseLabel(sse) {
  return ({ live: 'SSE LIVE', connecting: 'SSE CONNECTING', polling: 'POLLING', offline: 'SSE OFFLINE', off: 'SSE OFF' }[sse]
    || String(sse || 'off').toUpperCase());
}
function transportInfo(st) {
  if (!st || !st.mode) return { label: 'OFFLINE', tone: 'off', detail: 'NO CONTROLLER' };
  if (st.live) return { label: 'LIVE', tone: 'live', detail: sseLabel(st.sse) };
  if (st.mode === 'offline') return { label: 'OFFLINE', tone: 'warn', detail: 'NO LOCAL FLEET API' };
  if (st.mode === 'snapshot') return { label: 'SNAPSHOT', tone: 'snapshot', detail: sseLabel(st.sse) };
  if (st.mode === 'live') return { label: 'LIVE · DEGRADED', tone: 'warn', detail: sseLabel(st.sse) };
  return { label: 'BOOT', tone: 'boot', detail: sseLabel(st.sse) };
}

// ------------------------------------------------------------------ small presentational blocks
function tile(label, value, sub = '', tone = '') {
  return `<div class="skc-tile${tone ? ` is-${tone}` : ''}"><p class="skc-k">${esc(label)}</p><p class="skc-v">${esc(value)}</p>${sub ? `<p class="skc-s">${esc(sub)}</p>` : ''}</div>`;
}
function kv(label, value, sub = '', tone = '') {
  return `<div class="skc-kv${tone ? ` ${tone}` : ''}"><p class="skc-k">${esc(label)}</p><p class="skc-kv-v">${esc(value)}</p>${sub ? `<p class="skc-kv-s">${esc(sub)}</p>` : ''}</div>`;
}
function emptyBox(text) { return `<div class="skc-empty">${esc(text)}</div>`; }
function missingBox(st, what = '') {
  const suffix = st && (st.mode === 'snapshot' || st.transport === 'snapshot')
    ? SNAPSHOT_MISSING
    : 'not reported by the live API';
  return `<div class="skc-missing"><span class="skc-missing-k">MISSING</span><span>${esc(what ? `${what}: ` : '')}${esc(suffix)}</span></div>`;
}
function blockColor(id) { return BLOCK_COLOR[id] || '#9aa4ab'; }
function roomColor(key) { return ROOM_COLOR[key] || '#ff667a'; }

// ------------------------------------------------------------------ factory
export function createOpsConsole({
  realops = null,
  getModel = null,
  actions = null,
  onClose = null,
  onOpenPalette = null,
  onCityBlock = null,
} = {}) {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc || !doc.body) throw new Error('[sky-console] document.body is required');

  // hot-reload / double-mount safety: never stack two overlays
  const stale = doc.getElementById(SKY_CONSOLE_ID);
  if (stale) stale.remove();

  // ---- ui state kept across re-renders (search / filters / scroll survive update()) ----
  const ui = {
    open: false,
    tab: 'city',
    search: '',
    kind: '',
    replayList: 'events',
    sliderActive: false,
    sliderTimer: 0,
    activeLedgerTab: 'overview',
    renderedLedgerTab: null,
    lastFocus: null,
    sub: null,
    rafId: 0,
    disposed: false,
    lockedOverflow: null,
  };

  const root = doc.createElement('div');
  root.id = SKY_CONSOLE_ID;
  root.className = 'sky-console';
  root.hidden = true;

  const subTabsHtml = LEDGER_TABS.map((t) => (
    `<button type="button" role="tab" class="skc-subtab" id="skc-ops-tab-${t.id}" data-skc-ops="${t.id}" aria-selected="${t.id === 'overview' ? 'true' : 'false'}" aria-controls="skc-ledger-panel" tabindex="${t.id === 'overview' ? '0' : '-1'}">${esc(t.label)}</button>`
  )).join('');

  root.innerHTML = `
    <div class="skc-backdrop" data-skc-close="backdrop" aria-hidden="true"></div>
    <section class="skc-sheet" role="dialog" aria-modal="true" aria-labelledby="skc-console-title" tabindex="-1">
      <header class="skc-head">
        <div class="skc-brand">
          <span class="skc-mark" aria-hidden="true">◈</span>
          <div class="skc-brandcopy">
            <p class="skc-eyebrow">HERMES // FOUNDRY CITY</p>
            <h2 class="skc-title" id="skc-console-title">SKY OPS CONSOLE</h2>
          </div>
        </div>
        <div class="skc-tabs" role="tablist" aria-label="Console sections">
          <button type="button" role="tab" id="skc-tab-city" data-skc-tab="city" aria-selected="true" aria-controls="skc-view-city">CITY OPS</button>
          <button type="button" role="tab" id="skc-tab-real" data-skc-tab="real" aria-selected="false" aria-controls="skc-view-real" tabindex="-1">REAL OPS</button>
        </div>
        <div class="skc-transport" aria-label="Real ops transport">
          <span class="skc-chip" data-skc-r="chip"><i aria-hidden="true"></i><span data-skc-r="chiplabel">BOOT</span></span>
          <span class="skc-meta" data-skc-r="sse">SSE OFF</span>
          <span class="skc-meta skc-src" data-skc-r="source">not loaded</span>
          <span class="skc-meta" data-skc-r="fetched">fetched —</span>
          <button type="button" class="skc-btn skc-refresh" data-skc-act="refresh" data-skc-r="refresh" aria-label="Refresh real ops data">REFRESH</button>
        </div>
        <div class="skc-head-actions">
          <button type="button" class="skc-btn skc-palette" data-skc-act="palette" aria-label="Open command palette" title="Command palette" hidden>PALETTE</button>
          <button type="button" class="skc-close" data-skc-close="button" data-skc-r="close" aria-label="Close Sky Ops console" title="Close (Esc)">✕</button>
        </div>
      </header>
      <div class="skc-body">
        <section class="skc-view" id="skc-view-city" role="tabpanel" aria-labelledby="skc-tab-city" data-skc-view="city" tabindex="0">
          <div class="skc-city" data-skc-el="city"><div class="skc-city-inner" data-skc-el="cityinner"></div></div>
        </section>
        <section class="skc-view" id="skc-view-real" role="tabpanel" aria-labelledby="skc-tab-real" data-skc-view="real" tabindex="0" hidden>
          <div class="skc-real" data-skc-el="real">
            <div class="skc-ro">
              <span>READ-ONLY · SEPARATE FROM CITY SIM</span>
              <span class="skc-ro-sub">NO WRITE ACTIONS · CITY MODEL UNTOUCHED</span>
            </div>
            <div class="skc-realstatus" data-skc-r="realstatus"></div>
            <div class="skc-subtabs" role="tablist" aria-label="Operations ledger" data-skc-el="subtabs">${subTabsHtml}</div>
            <div class="skc-real-grid">
              <div class="skc-ledger" id="skc-ledger-panel" role="tabpanel" aria-labelledby="skc-ops-tab-overview" data-skc-el="ledger" tabindex="0"></div>
              <aside class="skc-replay" data-skc-el="replay" aria-label="Replay archive">
                <div class="skc-replay-head">
                  <div>
                    <p class="skc-k">REPLAY / ARCHIVE</p>
                    <p class="skc-r-hint" data-skc-r="rmodehint">Recorded events from the read-only monitor vault.</p>
                  </div>
                  <div class="skc-seg" role="group" aria-label="Replay mode">
                    <button type="button" data-skc-replay-mode="live" data-skc-r="modelive" aria-pressed="true">LIVE</button>
                    <button type="button" data-skc-replay-mode="archive" data-skc-r="modearchive" aria-pressed="false">ARCHIVE</button>
                  </div>
                </div>
                <div class="skc-replay-controls">
                  <label class="skc-field" for="skc-replay-range"><span>WINDOW</span>
                    <select id="skc-replay-range" data-skc-el="range" aria-label="Replay window">
                      ${REPLAY_RANGE_OPTS.map((o) => `<option value="${o.value}">${esc(o.label)}</option>`).join('')}
                    </select>
                  </label>
                  <button type="button" class="skc-btn" data-skc-replay-act="load" data-skc-r="loadbtn">LOAD</button>
                  <button type="button" class="skc-btn skc-play" data-skc-replay-act="play" data-skc-r="playbtn" aria-pressed="false" disabled>▶ PLAY</button>
                </div>
                <div class="skc-replay-speeds">
                  <span class="skc-k">SPEED</span>
                  <div class="skc-seg" role="group" aria-label="Replay speed">
                    ${REPLAY_SPEED_OPTS.map((s) => `<button type="button" data-skc-speed="${s}" aria-pressed="${s === 60 ? 'true' : 'false'}">${s}x</button>`).join('')}
                  </div>
                </div>
                <div class="skc-timeline">
                  <input type="range" data-skc-el="playhead" min="0" max="1" step="1" value="0" aria-label="Replay timeline (playhead)" disabled>
                  <div class="skc-times">
                    <span data-skc-r="tfrom">FROM —</span>
                    <span class="skc-tplay" data-skc-r="tplay">PLAYHEAD —</span>
                    <span data-skc-r="tto">TO —</span>
                  </div>
                </div>
                <p class="skc-rstate" data-skc-r="rstate" role="status" aria-live="polite">Replay idle.</p>
                <div class="skc-rcounts" data-skc-r="rcounts"></div>
                <div class="skc-replay-filter">
                  <div class="skc-seg skc-listseg" role="group" aria-label="Replay list">
                    <button type="button" data-skc-list="events" data-skc-r="listEv" aria-pressed="true">EVENTS</button>
                    <button type="button" data-skc-list="tasks" data-skc-r="listTk" aria-pressed="false">TASKS</button>
                  </div>
                  <input type="search" data-skc-el="search" placeholder="Search events, members, rooms…" aria-label="Search replay events" autocomplete="off" spellcheck="false">
                  <select data-skc-el="kind" aria-label="Filter replay events by kind"><option value="">ALL KINDS</option></select>
                </div>
                <div class="skc-rdyn" data-skc-r="rdyn"></div>
              </aside>
            </div>
          </div>
        </section>
      </div>
    </section>`;

  (doc.body || doc.documentElement).appendChild(root);

  // ---- element refs (data-skc-el → layout, data-skc-r → live text) ----
  const el = {};
  for (const node of root.querySelectorAll('[data-skc-el]')) el[node.dataset.skcEl] = node;
  for (const node of root.querySelectorAll('[data-skc-r]')) el[node.dataset.skcR] = node;
  el.cityInner = el.cityinner; // dataset keys are lowercase; keep the readable alias
  el.sheet = root.querySelector('.skc-sheet');
  el.tabCity = root.querySelector('#skc-tab-city');
  el.tabReal = root.querySelector('#skc-tab-real');
  el.viewCity = root.querySelector('#skc-view-city');
  el.viewReal = root.querySelector('#skc-view-real');
  el.speeds = [...root.querySelectorAll('[data-skc-speed]')];
  el.paletteBtn = root.querySelector('[data-skc-act="palette"]');
  if (el.paletteBtn) el.paletteBtn.hidden = typeof onOpenPalette !== 'function';

  const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const setHtml = (node, html) => {
    if (!node) return false;
    if (node.__skcHtml === html) return false;
    node.__skcHtml = html;
    node.innerHTML = html;
    return true;
  };
  const setAttrs = (node, attrs) => {
    if (!node) return;
    for (const [k, v] of Object.entries(attrs)) {
      const s = String(v);
      if (node.getAttribute(k) !== s) node.setAttribute(k, s);
    }
  };

  // ---- data accessors ----
  const realState = () => (realops && realops.state ? realops.state : null);
  function modelState() {
    try {
      const m = typeof getModel === 'function' ? getModel() : null;
      return m && m.state ? m.state : null;
    } catch (err) {
      console.warn('[sky-console] getModel failed', err);
      return null;
    }
  }
  function ledgerTabId(st) {
    const t = st && st.opsTab;
    if (LEDGER_TABS.some((x) => x.id === t)) ui.activeLedgerTab = t;
    return ui.activeLedgerTab;
  }
  function orderedBlockIds(blocks) {
    const keys = Object.keys(blocks || {});
    const ordered = CITY_BLOCK_ORDER.filter((k) => keys.includes(k));
    return ordered.concat(keys.filter((k) => !ordered.includes(k)));
  }
  function blockLabel(blocks, id) {
    if (!id) return '—';
    return blocks[id]?.label || id;
  }

  // ================================================================== header + tabs
  function renderHeader(st) {
    const info = transportInfo(st);
    if (el.chip) el.chip.className = `skc-chip is-${info.tone}`;
    setText(el.chiplabel, info.label);
    setText(el.sse, info.detail);
    setText(el.source, (st && st.sourceLabel) || 'not loaded');
    if (el.source) el.source.title = (st && st.sourceLabel) || '';
    const fetched = st && st.fetchedAt ? fmtDateTime(st.fetchedAt) : '—';
    setText(el.fetched, `fetched ${fetched}`);
    if (el.fetched) el.fetched.title = st && st.generatedAt ? `generated ${fmtDateTime(st.generatedAt)}` : '';
    const refreshing = !!(st && st.refreshing);
    setText(el.refresh, refreshing ? 'REFRESHING…' : 'REFRESH');
    if (el.refresh) {
      el.refresh.disabled = refreshing || !realops;
      setAttrs(el.refresh, { 'aria-busy': refreshing ? 'true' : 'false' });
      el.refresh.classList.toggle('is-busy', refreshing);
    }
  }

  function renderTabs() {
    const isCity = ui.tab !== 'real';
    for (const [btn, on] of [[el.tabCity, isCity], [el.tabReal, !isCity]]) {
      if (!btn) continue;
      setAttrs(btn, { 'aria-selected': on ? 'true' : 'false', tabindex: on ? '0' : '-1' });
      btn.classList.toggle('is-active', on);
    }
    if (el.viewCity) { el.viewCity.classList.toggle('is-active', isCity); el.viewCity.hidden = !isCity; }
    if (el.viewReal) { el.viewReal.classList.toggle('is-active', !isCity); el.viewReal.hidden = isCity; }
  }

  function renderRealStatus(st) {
    const parts = [];
    parts.push(`<span><b>MODE</b> ${esc(String((st && st.mode) || 'boot').toUpperCase())}</span>`);
    parts.push(`<span><b>TRANSPORT</b> ${esc(String((st && st.transport) || 'boot').toUpperCase())}</span>`);
    parts.push(`<span><b>SSE</b> ${esc(sseLabel(st && st.sse).replace(/^SSE\s+/, ''))}</span>`);
    parts.push(`<span><b>GENERATED</b> ${esc(fmtDateTime(st && st.generatedAt))}</span>`);
    parts.push(`<span><b>FETCHED</b> ${esc(fmtDateTime(st && st.fetchedAt))}</span>`);
    if (st && st.refreshing) parts.push('<span class="skc-warn">REFRESHING…</span>');
    if (st && st.mode === 'snapshot') parts.push('<span class="skc-warn">SNAPSHOT FALLBACK · live API unavailable at load</span>');
    if (st && st.lastError) parts.push(`<span class="skc-err">LAST ERROR: ${esc(clip(st.lastError, 140))}</span>`);
    if (st && Number.isFinite(Number(st.lastSuccessAt ?? NaN))) { /* numeric timestamps are not produced by realops */ }
    setHtml(el.realstatus, parts.join(''));
  }

  // ================================================================== CITY OPS (read-only model summary)
  function buildCityHtml() {
    const st = modelState();
    if (!st || !st.blocks) {
      return emptyBox('City model is not available yet — waiting for the simulation to boot. No numbers are shown until the model exists.');
    }
    const blocks = st.blocks || {};
    const ids = orderedBlockIds(blocks);
    const agents = st.agents || {};
    const agentList = Object.values(agents);
    const pl = st.pipeline || {};
    const world = st.world || {};
    const alerts = Array.isArray(st.alerts) ? st.alerts : [];
    const events = Array.isArray(st.events) ? st.events : [];

    const active = ids.filter((id) => ['ACTIVE', 'BOOST'].includes(blocks[id] && blocks[id].status)).length;
    const serviceCount = ids.filter((id) => blocks[id] && blocks[id].service && blocks[id].service.active).length;
    const onStation = agentList.filter((a) => a.status === 'working' || a.status === 'service').length;
    const heldCount = agentList.filter((a) => a.held || a.status === 'held').length;
    const transit = agentList.filter((a) => a.status === 'dispatching').length;
    const solarRaw = Number(world.solarFactor);
    const solarPct = Number.isFinite(solarRaw) ? Math.round(Math.min(1, Math.max(0, solarRaw)) * 100) : null;
    const dayRaw = Number(world.dayPhase);
    const dayPct = Number.isFinite(dayRaw) ? Math.round(Math.min(1, Math.max(0, dayRaw)) * 100) : null;
    const powerGen = blocks.power ? blocks.power.powerGen : null;

    let html = '';
    html += `<p class="skc-note"><strong>CITY OPS · LIVE SIMULATION.</strong> Read-only summary of the city model. Management stays in Systems, Inspector and the Ops Board — no duplicate controls here.</p>`;

    html += `<div class="skc-tiles">
      ${tile('PIPELINE', pl.running ? 'RUN' : 'PAUSED', `created ${fmtInt(pl.created)} · shipped ${fmtInt(pl.shipped)} · in system ${pl.inSystem != null ? fmtInt(pl.inSystem) : '—'}`, pl.running ? 'ok' : 'warn')}
      ${tile('BLOCKS', `${ids.length}`, `${active} active${serviceCount ? ` · ${serviceCount} in service` : ''}`)}
      ${tile('SIM CREW', `${agentList.length}`, `${onStation} on station${heldCount ? ` · ${heldCount} held` : ''}${transit ? ` · ${transit} en route` : ''}`)}
      ${tile('ALERTS', `${alerts.length}`, alerts.length ? `${alerts.filter((a) => a.severity === 'crit').length} critical · ${alerts.filter((a) => a.severity === 'warn').length} warn` : 'no active alerts', alerts.length ? (alerts.some((a) => a.severity === 'crit') ? 'bad' : 'warn') : '')}
      ${tile('SOLAR INPUT', solarPct != null ? `${solarPct}%` : '—', dayPct != null ? `VELA-9 day ${dayPct}%` : 'world clock')}
      ${tile('POWER GEN', powerGen != null && Number.isFinite(Number(powerGen)) ? Number(powerGen).toFixed(1) : '—', 'power block output (model units)')}
    </div>`;

    // ---- blocks + jump buttons
    html += `<section class="skc-card"><div class="skc-card-h"><h3>BLOCKS</h3><span class="skc-s">jump closes console · focuses block</span></div><div class="skc-blockgrid">`;
    for (const id of ids) {
      const b = blocks[id] || {};
      const svc = b.service || {};
      const owner = agents[b.ownerAgent] || null;
      let ownerWhere = 'no sim crew';
      if (owner) {
        if (owner.held || owner.status === 'held') ownerWhere = 'ON HOLD';
        else if (owner.status === 'dispatching') ownerWhere = `EN ROUTE → ${blockLabel(blocks, owner.dispatchedTo)}`;
        else if (owner.block === id) ownerWhere = 'ON STATION';
        else ownerWhere = `AT ${blockLabel(blocks, owner.block)}`;
      }
      const status = String(b.status || '—');
      const statusTone = status === 'BOOST' || status.startsWith('SERVICE') ? 'is-warn'
        : (status === 'UNATTENDED' || status === 'STANDBY') ? 'is-mute'
          : status === 'ACTIVE' ? 'is-ok' : '';
      const tp = Number(b.throughput);
      const label = b.label || id;
      html += `<article class="skc-blockcard">
        <header class="skc-blockhead"><span class="skc-dot" style="--dot:${esc(blockColor(id))}" aria-hidden="true"></span><h4>${esc(label)}</h4><span class="skc-status ${statusTone}">${esc(status)}</span></header>
        <p class="skc-skc-line"><span>MODE</span> ${esc(String(b.mode || 'auto').toUpperCase())}${svc.active ? ` · SERVICE ${esc(`${svc.stage}/${svc.maxStage}`)}` : ''}</p>
        <p class="skc-skc-line"><span>THROUGHPUT</span> ${Number.isFinite(tp) ? tp.toFixed(2) : '—'} · <span>QUEUE</span> ${fmtInt(b.queue)}/${fmtInt(b.queueCapacity)}</p>
        <p class="skc-skc-line"><span>SIM CREW</span> ${esc((owner && owner.name) || b.ownerAgent || '—')} · ${esc(ownerWhere)}</p>
        <button type="button" class="skc-btn skc-jump" data-skc-block="${esc(id)}" aria-label="Jump to ${esc(label)} in the city">JUMP TO ${esc(String(label).toUpperCase())} →</button>
      </article>`;
    }
    html += `</div></section>`;

    // ---- alerts
    const sevRank = (s) => (s === 'crit' ? 0 : s === 'warn' ? 1 : 2);
    const sortedAlerts = alerts.slice().sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || num(b.since) - num(a.since));
    html += `<section class="skc-card"><div class="skc-card-h"><h3>CITY ALERTS</h3><span class="skc-s">${alerts.length} active</span></div>`;
    if (!sortedAlerts.length) {
      html += `<p class="skc-s">No active city alerts.</p>`;
    } else {
      html += `<ul class="skc-issue-list">${sortedAlerts.slice(0, 8).map((a) => (
        `<li><span class="skc-status is-${a.severity === 'crit' ? 'bad' : a.severity === 'warn' ? 'warn' : 'mute'}">${esc(String(a.code || 'ALERT'))}</span><span class="skc-issue-detail">${esc(a.message || '')}</span></li>`
      )).join('')}</ul>`;
      if (sortedAlerts.length > 8) html += `<p class="skc-s">+${sortedAlerts.length - 8} more active alert${sortedAlerts.length - 8 === 1 ? '' : 's'} in the dock ticker.</p>`;
    }
    html += `</section>`;

    // ---- recent city events
    html += `<section class="skc-card"><div class="skc-card-h"><h3>RECENT CITY EVENTS</h3><span class="skc-s">sim clock · newest first</span></div>`;
    if (!events.length) {
      html += `<p class="skc-s">No city events recorded yet.</p>`;
    } else {
      html += `<ul class="skc-evlist">${events.slice(0, 8).map((e) => (
        `<li class="skc-cityev"><span class="skc-ev-t">T+${esc(fmtNum1(e.t))}</span><span class="skc-ev-kind">${esc(String(e.type || 'event').toUpperCase())}</span><span class="skc-ev-sum">${esc(clip(e.text || '', 170))}</span></li>`
      )).join('')}</ul>`;
    }
    html += `</section>`;

    return html;
  }

  function renderCity() {
    if (!el.cityInner) return;
    let html;
    try { html = buildCityHtml(); } catch (err) {
      console.warn('[sky-console] city summary failed', err);
      html = emptyBox(`City summary failed to render: ${err && err.message ? err.message : err}`);
    }
    setHtml(el.cityInner, html);
  }

  // ================================================================== REAL OPS ledger builders
  function buildLedgerHtml(st, tab) {
    let L = null;
    try {
      L = realops && typeof realops.getLedger === 'function' ? realops.getLedger() : null;
    } catch (err) {
      return emptyBox(`Real ops ledger failed: ${err && err.message ? err.message : err}`);
    }
    if (!L || typeof L !== 'object') return emptyBox('Real ops ledger is not available — no controller connected.');
    if (L.overview && L.overview.mode === 'offline') {
      return `<p class="skc-note is-warn" data-skc-offline><strong>FLEET OFFLINE.</strong> No local Hermes fleet API is reachable and no baked snapshot is installed. No fleet numbers are shown. Start the read-only Orbital Foundry API at 127.0.0.1:8791 and press REFRESH, or generate a local snapshot with <code>npm run snapshot</code>. CITY OPS (simulation) stays available.</p>`;
    }
    switch (tab) {
      case 'guardrails': return guardrailsHtml(st, L);
      case 'gates': return gatesHtml(st, L);
      case 'tokens': return tokensHtml(st, L);
      case 'schedule': return scheduleHtml(st, L);
      case 'evals': return evalsHtml(st, L);
      case 'missions': return missionsHtml(st, L);
      case 'trace': return traceHtml(st, L);
      case 'overview':
      default: return overviewHtml(st, L);
    }
  }

  function overviewHtml(st, L) {
    const ov = L.overview || {};
    const c = ov.counts || {};
    const rooms = Array.isArray(ov.rooms) ? ov.rooms : [];
    let html = `<p class="skc-note"><strong>OPERATIONS LEDGER.</strong> Read-only projection of the Orbital Foundry monitor. Every value is copied from the live API or the baked snapshot — nothing is inferred.</p>`;
    html += `<div class="skc-tiles">
      ${tile('ROOMS', fmtInt(c.rooms), `${fmtInt(c.seats)} seats · ${fmtInt(c.available)} available`)}
      ${tile('WORKING', fmtInt(c.working), 'operators working now')}
      ${tile('EVENTS', fmtInt(c.events), 'room event totals')}
      ${tile('GATES', fmtInt(num(c.pending) + num(c.approved) + num(c.rejected)), `${fmtInt(c.pending)} pending · ${fmtInt(c.approved)} approved · ${fmtInt(c.rejected)} rejected`, num(c.pending) ? 'warn' : '')}
      ${tile('TOKENS', fmtInt(c.tokens), 'input + output + reasoning')}
      ${tile('CERTIFICATES', fmtInt(c.certificates), 'evaluation certificates')}
      ${tile('MISSIONS', fmtInt(c.missions), 'recorded missions')}
      ${tile('ALERTS', fmtInt(c.alerts), 'monitor alerts', num(c.alerts) ? 'warn' : '')}
    </div>`;

    html += `<section class="skc-card"><div class="skc-card-h"><h3>ROOMS</h3><span class="skc-s">${esc((st && st.sourceLabel) || 'real ops')}</span></div>`;
    if (!rooms.length) {
      html += emptyBox('No rooms reported by this data source.');
    } else {
      html += `<div class="skc-table-wrap"><table class="skc-table"><thead><tr><th>ROOM</th><th>PHASE</th><th>AVAIL</th><th>SEATS</th><th>WORKING</th><th>EVENTS</th></tr></thead><tbody>${
        rooms.map((r) => `<tr><td><span class="skc-dot" style="--dot:${esc(roomColor(r.key))}" aria-hidden="true"></span>${esc(r.name || r.key)}</td><td>${esc(r.phase || '—')}</td><td>${esc(r.availability || '—')}</td><td class="is-num">${fmtInt(r.members)}</td><td class="is-num">${fmtInt(r.working)}</td><td class="is-num">${fmtInt(r.events_total)}</td></tr>`).join('')
      }</tbody></table></div>`;
    }
    html += `</section>`;

    const h = ov.health;
    if (h && typeof h === 'object') {
      const checks = h.checks || {};
      const gw = h.gateway || {};
      html += `<section class="skc-card"><div class="skc-card-h"><h3>SYSTEM HEALTH</h3><span class="skc-status ${h.ok ? 'is-ok' : 'is-bad'}">${h.ok ? 'OK' : 'ISSUES'}</span></div><div class="skc-kvgrid">
        ${kv('DATABASE', checks.db_ok === true ? 'OK' : checks.db_ok === false ? 'FAIL' : '—', h.db && h.db.latency_ms != null ? `${h.db.latency_ms} ms latency` : '', checks.db_ok === false ? 'is-bad' : checks.db_ok === true ? 'is-ok' : '')}
        ${kv('GATEWAY PORTS', `${gw.port_8791 ? '8791 OK' : '8791 DOWN'} · ${gw.port_8642 ? '8642 OK' : '8642 DOWN'}`, gw.pid != null ? `pid ${gw.pid}` : 'pid not reported', gw.port_8791 && gw.port_8642 ? 'is-ok' : 'is-warn')}
        ${kv('PROFILES', checks.profiles != null ? `${checks.profiles} profiles` : '—', h.profile_dbs ? `dbs ok ${fmtInt(h.profile_dbs.ok)} · missing ${fmtInt(h.profile_dbs.missing)}` : '')}
        ${kv('DISK FREE', h.disk && h.disk.free_gb != null ? `${h.disk.free_gb} GB` : '—', h.disk && h.disk.total_gb != null ? `of ${h.disk.total_gb} GB` : '')}
      </div></section>`;
    } else {
      html += `<section class="skc-card"><div class="skc-card-h"><h3>SYSTEM HEALTH</h3></div>${missingBox(st, 'System health')}</section>`;
    }

    const doctor = ov.doctor;
    if (doctor && typeof doctor === 'object') {
      const issues = Array.isArray(doctor.issues) ? doctor.issues : [];
      html += `<section class="skc-card"><div class="skc-card-h"><h3>DOCTOR</h3><span class="skc-status ${doctor.ok ? 'is-ok' : 'is-warn'}">${doctor.ok ? 'OK' : `${issues.length} ISSUE${issues.length === 1 ? '' : 'S'}`}</span></div>`;
      if (!issues.length) {
        html += `<p class="skc-s">No doctor issues reported.</p>`;
      } else {
        html += `<ul class="skc-issue-list">${issues.slice(0, 8).map((it) => {
          const level = String((it && it.level) || 'issue').toLowerCase();
          const tone = (level === 'crit' || level === 'red' || level === 'error') ? 'is-bad' : (level === 'ok') ? 'is-ok' : 'is-warn';
          return `<li><span class="skc-status ${tone}">${esc(level.toUpperCase())}</span><span class="skc-issue-name">${esc((it && (it.name || it.id)) || 'issue')}</span><span class="skc-issue-detail">${esc(clip((it && (it.detail || it.message)) || '', 150))}</span></li>`;
        }).join('')}</ul>`;
        if (issues.length > 8) html += `<p class="skc-s">+${issues.length - 8} more doctor issue${issues.length - 8 === 1 ? '' : 's'} (read-only).</p>`;
      }
      html += `</section>`;
    }

    html += `<section class="skc-card"><div class="skc-card-h"><h3>DATA FRESHNESS</h3></div><div class="skc-kvgrid">
      ${kv('MODE', String((st && st.mode) || 'boot').toUpperCase(), st && st.live ? 'live connection' : 'not live')}
      ${kv('TRANSPORT', String((st && st.transport) || 'boot').toUpperCase(), sseLabel(st && st.sse))}
      ${kv('GENERATED', fmtDateTime((st && st.generatedAt) || ov.generatedAt))}
      ${kv('FETCHED', fmtDateTime((st && st.fetchedAt) || ov.fetchedAt))}
    </div>${st && st.lastError ? `<p class="skc-rerr">Last error: ${esc(st.lastError)}</p>` : ''}</section>`;

    return html;
  }

  function guardrailsHtml(st, L) {
    const g = L.guardrails || {};
    const rooms = Array.isArray(g.rooms) ? g.rooms : [];
    const yesNo = (v) => (v === true ? 'YES' : v === false ? 'NO' : '—');
    const okTone = (v) => (v === false ? 'is-bad' : v === true ? 'is-ok' : '');

    let html = `<p class="skc-note"><strong>GUARDRAILS.</strong> Team-routing guardrails exactly as recorded by the monitor: round depth, speaker limits, expected / answered seats. Raw request text is intentionally not shown.</p>`;

    if (!rooms.length) {
      html += emptyBox('No rooms reported — guardrails unavailable.');
    }

    for (const r of rooms) {
      const gr = r.guardrails;
      html += `<section class="skc-card"><div class="skc-card-h"><h3><span class="skc-dot" style="--dot:${esc(roomColor(r.key))}" aria-hidden="true"></span>${esc(r.name || r.key)}</h3><span class="skc-s">${esc(r.phase || '—')}${r.partial ? ' · partial snapshot' : ''}</span></div>`;
      if (!gr || typeof gr !== 'object') {
        html += `<div class="skc-missing"><span class="skc-missing-k">MISSING</span><span>Guardrails: ${esc(st && (st.mode === 'snapshot' || st.transport === 'snapshot') ? SNAPSHOT_MISSING : 'not reported by the live API')}</span></div>`;
      } else {
        const req = gr.request && typeof gr.request === 'object' ? gr.request : null;
        const answered = Array.isArray(gr.answered) ? gr.answered : [];
        const unanswered = Array.isArray(gr.unanswered) ? gr.unanswered : [];
        const expected = Array.isArray(gr.expected) ? gr.expected : [];
        const seatsTotal = gr.seats_total != null ? gr.seats_total : (expected.length || null);
        const distinct = gr.distinct_seats != null ? gr.distinct_seats : answered.length;
        html += `<div class="skc-kvgrid">
          ${kv('ROUND DEPTH', gr.round_depth != null ? `${gr.round_depth} / ${gr.round_limit != null ? gr.round_limit : '—'}` : '—', gr.round_ok === false ? 'over limit' : gr.round_ok === true ? 'within limit' : '', okTone(gr.round_ok))}
          ${kv('SPEAKERS', gr.speaker_count != null ? `${gr.speaker_count} / ${gr.speaker_limit != null ? gr.speaker_limit : '—'}` : '—', gr.speaker_ok === false ? 'over limit' : gr.speaker_ok === true ? 'within limit' : '', okTone(gr.speaker_ok))}
          ${kv('FULL TEAM REVIEW', yesNo(gr.full_team_review), gr.full_team_review ? 'all seats required' : 'standard review')}
          ${kv('SEATS', `${distinct} distinct / ${seatsTotal != null ? seatsTotal : '—'}`, gr.lead_present === false ? 'lead missing' : gr.lead_present === true ? 'lead present' : '', okTone(gr.lead_present))}
          ${kv('ANSWERED', `${answered.length} of ${expected.length || '—'}`, answered.length ? answered.join(', ') : 'no seats recorded')}
          ${kv('UNANSWERED', `${unanswered.length}`, unanswered.length ? unanswered.join(', ') : 'none')}
          ${kv('SETTINGS CHECK', yesNo(gr.settings_ok), 'routing settings', okTone(gr.settings_ok))}
          ${kv('REQUEST CLOCK', req ? `seq ${req.seq != null ? req.seq : '—'} @ ${req.clock || '—'}` : '—', req ? (req.stale ? `stale · ${fmtAge(req.age_s)} old` : `age ${fmtAge(req.age_s)}`) : '', req && req.stale ? 'is-warn' : '')}
        </div>`;
        const gag = Array.isArray(gr.alerts) ? gr.alerts : [];
        if (gag.length) {
          html += `<ul class="skc-issue-list" style="margin-top:8px">${gag.map((a) => `<li><span class="skc-status is-warn">GUARDRAIL</span><span class="skc-issue-detail">${esc(typeof a === 'string' ? a : (a && (a.message || a.code)) || JSON.stringify(a))}</span></li>`).join('')}</ul>`;
        } else {
          html += `<p class="skc-s" style="margin:7px 0 0">No guardrail alerts for this room.</p>`;
        }
        if (Array.isArray(gr.repeated_assignments) && gr.repeated_assignments.length) {
          html += `<p class="skc-s" style="margin:4px 0 0">Repeated assignments: ${esc(gr.repeated_assignments.join(', '))}</p>`;
        }
      }
      html += `</section>`;
    }

    const galerts = Array.isArray(g.alerts) ? g.alerts : [];
    const doctor = g.doctor && typeof g.doctor === 'object' ? g.doctor : null;
    const health = g.health && typeof g.health === 'object' ? g.health : null;
    html += `<section class="skc-card"><div class="skc-card-h"><h3>MONITOR ALERTS</h3><span class="skc-s">${galerts.length}</span></div>`;
    if (!galerts.length) html += `<p class="skc-s">No monitor alerts recorded.</p>`;
    else html += `<ul class="skc-issue-list">${galerts.slice(0, 8).map((a) => `<li><span class="skc-status is-warn">${esc(String((a && (a.level || a.severity || a.code)) || 'ALERT').toUpperCase())}</span><span class="skc-issue-detail">${esc(typeof a === 'string' ? a : (a && (a.message || a.detail)) || JSON.stringify(a))}</span></li>`).join('')}</ul>`;
    html += `<p class="skc-s" style="margin:8px 0 0">Doctor: ${doctor ? (doctor.ok ? 'OK' : `${(doctor.issues || []).length} issue${(doctor.issues || []).length === 1 ? '' : 's'}`) : '—'} · Health: ${health ? (health.ok ? 'OK' : 'ISSUES') : '—'}</p>`;
    html += `</section>`;
    return html;
  }

  function gatesHtml(st, L) {
    const G = L.gates || {};
    const gates = Array.isArray(G.gates) ? G.gates : [];
    const pending = Array.isArray(G.pending) ? G.pending : gates.filter((x) => x && x.status === 'pending');
    const approved = Array.isArray(G.approved) ? G.approved : gates.filter((x) => x && x.status === 'approved');
    const rejected = Array.isArray(G.rejected) ? G.rejected : gates.filter((x) => x && x.status === 'rejected');

    let html = `<div class="skc-note is-warn"><strong>READ-ONLY GATE LEDGER.</strong> Gate approvals happen only in Hermes Desktop — no approve/reject here.</div>`;
    html += `<div class="skc-tiles">
      ${tile('PENDING', fmtInt(pending.length), 'awaiting owner decision', pending.length ? 'warn' : '')}
      ${tile('APPROVED', fmtInt(approved.length), 'recorded decisions', approved.length ? 'ok' : '')}
      ${tile('REJECTED', fmtInt(rejected.length), 'recorded decisions', rejected.length ? 'bad' : '')}
    </div>`;

    if (!gates.length) {
      html += emptyBox('No gates recorded in this data source.');
      return html;
    }

    html += `<div class="skc-gates">`;
    for (const g of gates) {
      const status = String((g && g.status) || 'unknown').toLowerCase();
      const tone = status === 'approved' ? 'is-ok' : status === 'pending' ? 'is-warn' : status === 'rejected' ? 'is-bad' : 'is-mute';
      html += `<article class="skc-gate ${tone}">
        <div class="skc-gate-head"><span class="skc-gate-id">${esc((g && g.id) || 'GATE')}${g && g.room_key ? ` · ${esc(g.room_key)}` : ''}</span><span class="skc-status ${tone === 'is-mute' ? 'is-mute' : tone}">${esc(status.toUpperCase())}</span></div>
        <h4 class="skc-gate-title">${esc((g && g.title) || 'Untitled gate')}</h4>
        ${g && g.action ? `<p class="skc-gate-action">${esc(g.action)}</p>` : ''}
        <dl class="skc-gate-meta">
          <div><dt>OWNER</dt><dd>${esc((g && g.owner) || '—')}</dd></div>
          <div><dt>CREATED</dt><dd>${esc(fmtDateTime(g && g.created_at))}</dd></div>
          <div><dt>DECIDED</dt><dd>${esc(g && g.decided_at ? fmtDateTime(g.decided_at) : '—')}</dd></div>
          <div><dt>EVIDENCE</dt><dd>${esc((g && g.evidence) || '—')}</dd></div>
        </dl>
      </article>`;
    }
    html += `</div>`;
    return html;
  }

  function tokensHtml(st, L) {
    const T = L.tokens || {};
    const tokens = T.tokens && typeof T.tokens === 'object' ? T.tokens : null;
    const g = T.global && typeof T.global === 'object' ? T.global : (tokens && tokens.global) || {};
    const budgets = T.budgets && typeof T.budgets === 'object' ? T.budgets : (tokens && tokens.budgets) || null;
    const rooms = Array.isArray(T.rooms) ? T.rooms : [];
    const total = T.total != null ? T.total : (num(g.input_tokens) + num(g.output_tokens) + num(g.reasoning_tokens));

    const hasTok = !!tokens || [g.input_tokens, g.output_tokens, g.reasoning_tokens].some((v) => v != null);
    let html = '';
    if (!hasTok) {
      html += missingBox(st, 'Token monitor');
    }
    html += `<div class="skc-tiles">
      ${tile('TOTAL TOKENS', hasTok ? fmtInt(total) : '—', 'input + output + reasoning')}
      ${tile('INPUT', fmtInt(g.input_tokens), 'input_tokens')}
      ${tile('OUTPUT', fmtInt(g.output_tokens), 'output_tokens')}
      ${tile('REASONING', fmtInt(g.reasoning_tokens), 'reasoning_tokens')}
      ${tile('CACHE READ', fmtInt(g.cache_read_tokens), 'cache_read_tokens')}
      ${tile('CACHE WRITE', fmtInt(g.cache_write_tokens), 'cache_write_tokens')}
      ${tile('API CALLS', fmtInt(g.api_calls), 'api_calls')}
      ${tile('SESSIONS', fmtInt(g.sessions), 'sessions')}
    </div>`;

    html += `<section class="skc-card"><div class="skc-card-h"><h3>BUDGETS</h3></div>`;
    if (budgets) {
      html += `<div class="skc-kvgrid">
        ${kv('DAILY TOTAL BUDGET', fmtInt(budgets.daily_tokens_total), 'daily_tokens_total')}
        ${kv('PER-ROOM BUDGET', fmtInt(budgets.daily_tokens_per_room), 'daily_tokens_per_room')}
        ${kv('BUDGET FORMULA', budgets.budget_tokens || '—', 'as reported by the monitor')}
      </div>`;
    } else {
      html += missingBox(st, 'Token budgets');
    }
    if (tokens && tokens.cost_note) html += `<p class="skc-s" style="margin:8px 0 0">${esc(tokens.cost_note)}</p>`;
    html += `</section>`;

    html += `<section class="skc-card"><div class="skc-card-h"><h3>PER-ROOM TOKENS</h3><span class="skc-s">${rooms.length} rooms</span></div>`;
    if (!rooms.length) {
      html += emptyBox('No per-room token usage reported.');
    } else {
      html += `<div class="skc-table-wrap"><table class="skc-table"><thead><tr><th>ROOM</th><th>INPUT</th><th>OUTPUT</th><th>REASONING</th><th>CACHE READ</th></tr></thead><tbody>${
        rooms.map((r) => {
          const u = r && r.usage && typeof r.usage === 'object' ? r.usage : null;
          if (!u) return `<tr><td><span class="skc-dot" style="--dot:${esc(roomColor(r && r.key))}" aria-hidden="true"></span>${esc((r && (r.name || r.key)) || 'room')}</td><td colspan="4">${esc(st && (st.mode === 'snapshot' || st.transport === 'snapshot') ? SNAPSHOT_MISSING : 'not reported by the live API')}</td></tr>`;
          return `<tr><td><span class="skc-dot" style="--dot:${esc(roomColor(r.key))}" aria-hidden="true"></span>${esc(r.name || r.key)}</td><td class="is-num">${fmtInt(u.input_tokens)}</td><td class="is-num">${fmtInt(u.output_tokens)}</td><td class="is-num">${fmtInt(u.reasoning_tokens)}</td><td class="is-num">${fmtInt(u.cache_read_tokens)}</td></tr>`;
        }).join('')
      }</tbody></table></div>`;
    }
    html += `</section>`;
    return html;
  }

  function scheduleHtml(st, L) {
    const S = L.schedule || {};
    const rooms = Array.isArray(S.rooms) ? S.rooms : [];
    let html = `<p class="skc-note"><strong>SCHEDULE.</strong> Task rows recorded by the monitor per room (settled/terminal rows are copied as-is; no schedule is invented).</p>`;
    if (!rooms.length) return html + emptyBox('No schedule rows reported by this data source.');

    for (const r of rooms) {
      const rows = Array.isArray(r.rows) ? r.rows : null;
      html += `<section class="skc-card"><div class="skc-card-h"><h3><span class="skc-dot" style="--dot:${esc(roomColor(r.key))}" aria-hidden="true"></span>${esc(r.name || r.key)}</h3><span class="skc-s">${rows ? `${rows.length} row${rows.length === 1 ? '' : 's'}` : 'no rows'}${r.partial ? ' · partial' : ''}</span></div>`;
      if (!rows) {
        html += `<div class="skc-missing"><span class="skc-missing-k">MISSING</span><span>Schedule rows: ${esc(st && (st.mode === 'snapshot' || st.transport === 'snapshot') ? SNAPSHOT_MISSING : 'not reported by the live API')}</span></div>`;
      } else if (!rows.length) {
        html += `<p class="skc-s">No scheduled rows recorded for this room.</p>`;
      } else {
        html += `<div class="skc-table-wrap"><table class="skc-table"><thead><tr><th>MEMBER</th><th>STATUS</th><th>CREATED</th><th>TERMINAL</th><th>DURATION</th></tr></thead><tbody>${
          rows.slice(0, 12).map((t) => {
            const started = numOrNull(t && t.started);
            const ended = numOrNull(t && t.terminal_at);
            const dur = started != null && ended != null && ended >= started ? `${(ended - started).toFixed(1)}s` : '—';
            const status = String((t && t.status) || '—').toLowerCase();
            const tone = status === 'settled' || status === 'done' ? 'is-ok' : (status === 'failed' || status === 'error') ? 'is-bad' : 'is-mute';
            return `<tr><td>${esc((t && (t.member_name || t.member)) || '—')}</td><td><span class="skc-status ${tone}">${esc(status.toUpperCase())}</span></td><td>${esc(fmtDateTime(t && (t.created || t.start)))}</td><td>${esc(t && t.terminal_at ? fmtDateTime(t.terminal_at) : '—')}</td><td class="is-num">${esc(dur)}</td></tr>`;
          }).join('')
        }</tbody></table></div>`;
        if (rows.length > 12) html += `<p class="skc-s" style="margin:6px 0 0">+${rows.length - 12} more row${rows.length - 12 === 1 ? '' : 's'} in this room.</p>`;
      }
      html += `</section>`;
    }
    return html;
  }

  function evalsHtml(st, L) {
    const E = L.evals || {};
    const certs = Array.isArray(E.certificates) ? E.certificates : [];
    let html = `<p class="skc-note"><strong>EVALUATIONS.</strong> EvalOps certificates recorded by the monitor: seat answers, coverage, role/boundary/citation checks and score.</p>`;
    if (!certs.length) return html + emptyBox('No evaluation certificates recorded in this data source.');
    for (const cert of certs) {
      const status = String((cert && cert.status) || '—');
      const pass = status.toUpperCase() === 'PASS';
      const tone = pass ? 'is-ok' : (status.toUpperCase() === 'FAIL' ? 'is-bad' : 'is-mute');
      const seats = Array.isArray(cert && cert.seats) ? cert.seats : [];
      html += `<article class="skc-card skc-cert"><div class="skc-card-h"><h3><span class="skc-dot" style="--dot:${esc(roomColor(cert && cert.team))}" aria-hidden="true"></span>${esc((cert && (cert.team_name || cert.team)) || 'Certificate')}</h3><span class="skc-status ${tone}">${esc(status.toUpperCase())}</span></div>
        <div class="skc-kvgrid">
          ${kv('ANSWERED', cert && cert.answered != null ? `${cert.answered} / ${cert.seats_total != null ? cert.seats_total : '—'}` : '—')}
          ${kv('PASSED SEATS', cert && cert.passed_seats != null ? `${cert.passed_seats} / ${cert.seats_total != null ? cert.seats_total : '—'}` : '—', '', tone)}
          ${kv('ROUNDS USED', cert && cert.rounds_used != null ? String(cert.rounds_used) : '—')}
          ${kv('GENERATED', fmtDateTime(cert && cert.generated_at))}
        </div>`;
      if (seats.length) {
        html += `<div class="skc-table-wrap" style="margin-top:8px"><table class="skc-table"><thead><tr><th>SEAT</th><th>SCORE</th><th>RESULT</th><th>COVERAGE</th><th>CHECKS</th></tr></thead><tbody>${
          seats.slice(0, 12).map((s) => {
            const spass = s && s.pass === true;
            const cov = s && Number.isFinite(Number(s.coverage)) ? `${Math.round(Number(s.coverage) * 100)}%` : '—';
            const checks = [
              `role ${s && s.role_ok === true ? 'ok' : s && s.role_ok === false ? 'FAIL' : '—'}`,
              `boundary ${s && s.boundary_ok === true ? 'ok' : s && s.boundary_ok === false ? 'FAIL' : '—'}`,
              `citation ${s && s.citation_ok === true ? 'ok' : s && s.citation_ok === false ? 'FAIL' : '—'}`,
            ].join(' · ');
            return `<tr><td>${esc((s && (s.name || s.id)) || '—')}${s && s.answered === false ? ' <span class="skc-status is-bad">NO ANSWER</span>' : ''}</td><td class="is-num">${s && s.score != null ? esc(s.score) : '—'}</td><td><span class="skc-status ${spass ? 'is-ok' : s && s.pass === false ? 'is-bad' : 'is-mute'}">${spass ? 'PASS' : s && s.pass === false ? 'FAIL' : '—'}</span></td><td class="is-num">${esc(cov)}</td><td class="skc-td-mono">${esc(checks)}</td></tr>`;
          }).join('')
        }</tbody></table></div>`;
        if (seats.length > 12) html += `<p class="skc-s" style="margin:6px 0 0">+${seats.length - 12} more seat${seats.length - 12 === 1 ? '' : 's'} in this certificate.</p>`;
      } else {
        html += `<p class="skc-s" style="margin:8px 0 0">No seat detail captured for this certificate.</p>`;
      }
      html += `</article>`;
    }
    return html;
  }

  function genericValue(v, depth = 0) {
    if (v == null) return '—';
    if (typeof v === 'boolean') return v ? 'YES' : 'NO';
    if (typeof v === 'number') return String(v);
    if (typeof v === 'string') return clip(v, 180);
    if (Array.isArray(v)) {
      if (!v.length) return '—';
      if (depth >= 1) return clip(JSON.stringify(v), 200);
      return v.slice(0, 6).map((x) => (x && typeof x === 'object' ? clip(JSON.stringify(x), 120) : String(x))).join(', ') + (v.length > 6 ? `, +${v.length - 6} more` : '');
    }
    if (typeof v === 'object') return clip(JSON.stringify(v), 220);
    return String(v);
  }

  function missionsHtml(st, L) {
    const M = L.missions || {};
    const missions = Array.isArray(M.missions) ? M.missions : [];
    let html = `<p class="skc-note"><strong>MISSIONS.</strong> Mission Pack records reported by the monitor. Unknown fields are printed verbatim rather than guessed.</p>`;
    if (!missions.length) {
      return html + emptyBox('No missions recorded in this data source — monitor.missions is empty. Nothing is inferred or invented here.');
    }
    for (const m of missions) {
      const obj = m && typeof m === 'object' ? m : { value: m };
      const title = obj.title || obj.name || obj.id || 'Mission';
      const status = String(obj.status || '').toLowerCase();
      const tone = status === 'done' || status === 'complete' || status === 'passed' ? 'is-ok' : status === 'failed' || status === 'rejected' ? 'is-bad' : 'is-warn';
      const rows = Object.entries(obj).filter(([k]) => !['title', 'name'].includes(k)).slice(0, 14);
      html += `<article class="skc-card"><div class="skc-card-h"><h3>${esc(title)}</h3>${obj.status ? `<span class="skc-status ${tone}">${esc(String(obj.status).toUpperCase())}</span>` : ''}</div><div class="skc-kvgrid">${rows.map(([k, v]) => kv(String(k).replace(/_/g, ' ').toUpperCase(), genericValue(v))).join('')}</div></article>`;
    }
    return html;
  }

  function traceHtml(st, L) {
    const tr = L.trace;
    let html = `<p class="skc-note"><strong>TRACE VAULT.</strong> Read-only totals from the monitor vault (monitor.db): events, tasks, snapshots, hourly buckets and per-room tracking.</p>`;
    if (!tr || typeof tr !== 'object') {
      return html + missingBox(st, 'Trace vault');
    }
    const totals = tr.totals && typeof tr.totals === 'object' ? tr.totals : {};
    const tracked = tr.tracked_today && typeof tr.tracked_today === 'object' ? tr.tracked_today : {};
    const buckets = Array.isArray(tr.event_buckets) ? tr.event_buckets : [];
    const snaps = Array.isArray(tr.room_snapshots) ? tr.room_snapshots : [];
    const trackedEntries = Object.entries(tracked);
    const trackedTotal = trackedEntries.reduce((n, [, v]) => n + num(v && v.total), 0);

    html += `<div class="skc-tiles">
      ${tile('EVENTS IN VAULT', fmtInt(totals.events_in_vault), 'monitor.db events')}
      ${tile('TASKS IN VAULT', fmtInt(totals.tasks_in_vault), 'settled tasks')}
      ${tile('SNAPSHOTS', fmtInt(totals.snapshots), 'room snapshots')}
      ${tile('TOKEN SNAPSHOTS', fmtInt(totals.token_snapshots), 'token snapshots')}
      ${tile('WINDOW', tr.hours != null ? `${fmtInt(tr.hours)}h` : '—', `${buckets.length} hourly buckets`)}
      ${tile('TRACKED TODAY', fmtInt(trackedTotal), `${trackedEntries.length} rooms tracked`)}
    </div>`;

    // ---- hourly buckets
    html += `<section class="skc-card"><div class="skc-card-h"><h3>EVENT BUCKETS</h3><span class="skc-s">${buckets.length} hours · peak ${fmtInt(buckets.reduce((mx, b) => Math.max(mx, num(b && b.total)), 0))}</span></div>`;
    if (!buckets.length) {
      html += `<p class="skc-s">No event buckets captured.</p>`;
    } else {
      const maxB = Math.max(1, ...buckets.map((b) => num(b && b.total)));
      const bars = buckets.map((b) => {
        const t = num(b && b.total);
        const hPct = Math.max(t > 0 ? 8 : 2, Math.round((t / maxB) * 100));
        const detail = t > 0 && b && b.counts && typeof b.counts === 'object'
          ? Object.entries(b.counts).map(([k, v]) => `${k} ${v}`).join(', ')
          : 'no events';
        const label = b && (b.label || b.hour) ? (b.label || b.hour) : '';
        return `<span class="skc-bar${t > 0 ? ' is-on' : ''}" style="height:${hPct}%" title="${esc(`${label}: ${t} events · ${detail}`)}"></span>`;
      }).join('');
      const mid = buckets[Math.floor(buckets.length / 2)];
      html += `<div class="skc-bars" role="img" aria-label="Hourly event counts over ${buckets.length} hours, peak ${maxB} events">${bars}</div>
        <div class="skc-bars-axis"><span>${esc((buckets[0] && (buckets[0].label || buckets[0].hour)) || '')}</span><span>${esc((mid && (mid.label || mid.hour)) || '')}</span><span>${esc((buckets[buckets.length - 1] && (buckets[buckets.length - 1].label || buckets[buckets.length - 1].hour)) || '')}</span></div>`;
    }
    html += `</section>`;

    // ---- tracked today
    html += `<section class="skc-card"><div class="skc-card-h"><h3>TRACKED TODAY</h3><span class="skc-s">${trackedEntries.length} room${trackedEntries.length === 1 ? '' : 's'}</span></div>`;
    if (!trackedEntries.length) {
      html += `<p class="skc-s">No per-room tracking recorded for today.</p>`;
    } else {
      html += `<div class="skc-table-wrap"><table class="skc-table"><thead><tr><th>ROOM</th><th>TOTAL</th><th>PROFILES</th></tr></thead><tbody>${
        trackedEntries.map(([k, v]) => {
          const prof = v && v.profiles != null ? (Array.isArray(v.profiles) ? v.profiles.length : typeof v.profiles === 'object' ? Object.keys(v.profiles).length : v.profiles) : '—';
          return `<tr><td><span class="skc-dot" style="--dot:${esc(roomColor(k))}" aria-hidden="true"></span>${esc(k)}</td><td class="is-num">${fmtInt(v && v.total)}</td><td class="is-num">${fmtInt(prof)}</td></tr>`;
        }).join('')
      }</tbody></table></div>`;
    }
    html += `</section>`;

    // ---- room snapshots
    const latest = snaps.length ? snaps[snaps.length - 1] : null;
    html += `<section class="skc-card"><div class="skc-card-h"><h3>ROOM SNAPSHOTS</h3><span class="skc-s">${snaps.length} recorded</span></div>`;
    if (!latest) {
      html += `<p class="skc-s">No room snapshots recorded in this window.</p>`;
    } else {
      html += `<div class="skc-kvgrid">
        ${kv('LATEST SNAPSHOT', fmtDateTime(latest.ts))}
        ${kv('LIVE ROOMS', fmtInt(latest.live_rooms))}
        ${kv('EVENTS TOTAL', fmtInt(latest.events_total))}
        ${kv('TASKS SETTLED', fmtInt(latest.tasks_settled))}
      </div>`;
    }
    html += `<p class="skc-path"><span class="skc-k">VAULT PATH</span> <code>${esc(tr.vault_path || '—')}</code></p></section>`;
    return html;
  }

  function renderLedger(st) {
    const tab = ledgerTabId(st);
    // tabs
    if (el.subtabs) {
      for (const btn of el.subtabs.querySelectorAll('[data-skc-ops]')) {
        const on = btn.getAttribute('data-skc-ops') === tab;
        setAttrs(btn, { 'aria-selected': on ? 'true' : 'false', tabindex: on ? '0' : '-1' });
      }
    }
    if (el.ledger) el.ledger.setAttribute('aria-labelledby', `skc-ops-tab-${tab}`);

    let html;
    try { html = buildLedgerHtml(st, tab); } catch (err) {
      console.warn('[sky-console] ledger view failed', err);
      html = emptyBox(`Ledger view failed to render: ${err && err.message ? err.message : err}`);
    }
    const changedTab = ui.renderedLedgerTab !== tab;
    const prevScroll = el.ledger ? el.ledger.scrollTop : 0;
    const wrote = setHtml(el.ledger, html);
    if (el.ledger) {
      if (changedTab) el.ledger.scrollTop = 0;
      else if (wrote) el.ledger.scrollTop = prevScroll;
    }
    ui.renderedLedgerTab = tab;
  }

  // ================================================================== REPLAY / ARCHIVE deck
  function renderReplay(st) {
    const rp = (st && st.replay) || {};
    const mode = st && st.replayMode === 'archive' ? 'archive' : 'live';
    const isArchive = mode === 'archive';
    const loading = !!rp.loading;
    const error = rp.error ? String(rp.error) : null;
    const from = numOrNull(rp.from);
    const to = numOrNull(rp.to);
    const hasWindow = from != null && to != null && to > from;
    const range = num(rp.range) || 900;
    const loadedRange = rp.loadedRange != null ? num(rp.loadedRange) : null;
    const loaded = loadedRange != null && loadedRange === range;
    const isSnapshot = !st || st.mode === 'snapshot' || (!st.live && st.transport === 'snapshot');
    const rawEvents = Array.isArray(rp.events) ? rp.events.slice() : [];
    const rawTasks = Array.isArray(rp.tasks) ? rp.tasks.slice() : [];
    const playing = !!rp.playing;
    const canPlay = isArchive && !loading && !error && hasWindow && (rawEvents.length + rawTasks.length > 0);
    const speed = num(rp.speed) || 60;

    // ---- mode + controls
    setAttrs(el.modelive, { 'aria-pressed': isArchive ? 'false' : 'true' });
    setAttrs(el.modearchive, { 'aria-pressed': isArchive ? 'true' : 'false' });
    setText(el.rmodehint, isArchive
      ? 'Archive replay · recorded monitor-vault events only.'
      : 'Live stream selected · switch to ARCHIVE for recorded replay.');
    if (el.replay) {
      el.replay.classList.toggle('is-idle', !isArchive);
      el.replay.classList.toggle('is-archive', isArchive);
    }
    if (el.search) el.search.disabled = !isArchive;
    if (el.kind) el.kind.disabled = !isArchive;
    setText(el.listEv, `EVENTS ${rawEvents.length}`);
    setText(el.listTk, `TASKS ${rawTasks.length}`);
    setAttrs(el.listEv, { 'aria-pressed': ui.replayList === 'events' ? 'true' : 'false' });
    setAttrs(el.listTk, { 'aria-pressed': ui.replayList === 'tasks' ? 'true' : 'false' });
    if (el.listEv) el.listEv.disabled = !isArchive;
    if (el.listTk) el.listTk.disabled = !isArchive;

    if (el.range && String(el.range.value) !== String(range)) el.range.value = String(range);
    setText(el.loadbtn, loading ? 'LOADING…' : 'LOAD');
    if (el.loadbtn) {
      el.loadbtn.disabled = loading || !realops;
      setAttrs(el.loadbtn, { 'aria-busy': loading ? 'true' : 'false' });
    }
    setText(el.playbtn, playing ? '❚❚ PAUSE' : '▶ PLAY');
    if (el.playbtn) {
      el.playbtn.disabled = !canPlay;
      setAttrs(el.playbtn, { 'aria-pressed': playing ? 'true' : 'false' });
      el.playbtn.classList.toggle('is-playing', playing);
    }
    for (const btn of el.speeds) {
      const s = Number(btn.getAttribute('data-skc-speed'));
      setAttrs(btn, { 'aria-pressed': isArchive && s === speed ? 'true' : 'false' });
      btn.disabled = !isArchive;
    }

    // ---- timeline
    const ph = numOrNull(rp.playhead);
    const sliderEnabled = isArchive && hasWindow && !loading && !error;
    if (el.playhead) {
      el.playhead.disabled = !sliderEnabled;
      if (hasWindow) {
        setAttrs(el.playhead, { min: from, max: to, step: 1 });
        if (!ui.sliderActive) {
          const val = ph != null ? Math.min(to, Math.max(from, ph)) : to;
          // snap to the input's step grid (min + k) so the thumb lands exactly on the playhead
          const snapped = from + Math.round(val - from);
          if (String(el.playhead.value) !== String(snapped)) el.playhead.value = String(snapped);
        }
      } else {
        setAttrs(el.playhead, { min: 0, max: 1, step: 1 });
        if (String(el.playhead.value) !== '0') el.playhead.value = '0';
      }
    }
    setText(el.tfrom, `FROM ${hasWindow ? fmtDateTime(from) : '—'}`);
    setText(el.tto, `TO ${hasWindow ? fmtDateTime(to) : '—'}`);
    setText(el.tplay, `PLAYHEAD ${ph != null && hasWindow ? fmtDateTime(Math.min(to, Math.max(from, ph))) : '—'}`);
    if (el.tplay) el.tplay.title = ph != null && hasWindow ? `${fmtClock(ph)} (${(Math.min(to, Math.max(from, ph)) - from).toFixed(0)}s into window)` : '';

    // ---- state line
    let stateText = '';
    let stateTone = '';
    if (!st) {
      stateText = 'Real ops controller not connected — replay unavailable.';
      stateTone = 'is-error';
    } else if (!isArchive) {
      stateText = 'LIVE mode — no archive loaded. Choose ARCHIVE or LOAD to read the recorded monitor vault.';
    } else if (loading) {
      stateText = `Loading ${rangeLabel(range)} replay window…`;
    } else if (error) {
      stateText = `Replay unavailable — ${error}.${isSnapshot ? ' Replay archive requires the live local API — the baked snapshot has no replay data.' : ''}`;
      stateTone = 'is-error';
    } else if (hasWindow) {
      stateText = `Loaded ${rangeLabel(loadedRange != null ? loadedRange : range)} window · ${fmtDateTime(from)} → ${fmtDateTime(to)}${rp.anchor ? ` · anchor ${rp.anchor}` : ''}`;
    } else if (!loaded) {
      stateText = `No replay window loaded — press LOAD (${rangeLabel(range)}).`;
    } else {
      stateText = 'Replay window returned no bounds.';
    }
    setText(el.rstate, stateText);
    if (el.rstate) el.rstate.className = `skc-rstate${stateTone ? ` ${stateTone}` : ''}`;

    // ---- counts
    const c = rp.counts && typeof rp.counts === 'object' ? rp.counts : null;
    if (c && hasWindow) {
      const chips = [
        ['EVENTS', c.events != null ? c.events : rawEvents.length],
        ['TASKS', c.tasks != null ? c.tasks : rawTasks.length],
        ['TOKENS', c.tokens != null ? c.tokens : 0],
        ['SNAPSHOTS', c.snapshots != null ? c.snapshots : 0],
      ];
      if (c.vault_events != null) chips.push(['VAULT EVENTS', c.vault_events]);
      if (c.vault_snapshots != null) chips.push(['VAULT SNAPSHOTS', c.vault_snapshots]);
      setHtml(el.rcounts, chips.map(([k, v]) => `<span class="skc-rcount"><b>${esc(fmtInt(v))}</b> ${esc(k)}</span>`).join(''));
    } else {
      setHtml(el.rcounts, '');
    }

    // ---- lists
    renderReplayLists({ st, isArchive, loading, error, from, to, hasWindow, rawEvents, rawTasks, ph, isSnapshot });
  }

  function renderReplayLists({ st, isArchive, loading, error, from, to, hasWindow, rawEvents, rawTasks, ph, isSnapshot }) {
    const rdyn = el.rdyn;
    if (!rdyn) return;

    if (!isArchive) {
      // The rstate line right above already explains LIVE vs ARCHIVE — no duplicate empty box.
      setHtml(rdyn, '');
      return;
    }
    if (loading) {
      setHtml(rdyn, `<div class="skc-empty" style="margin-top:10px">Loading replay events…</div>`);
      return;
    }
    if (error) {
      setHtml(rdyn, `<div class="skc-rerr" style="margin-top:10px">Replay error: ${esc(error)}${isSnapshot ? '<br>Replay archive requires the live local API (read-only monitor.db). The baked snapshot has no replay data.' : ''}</div>`);
      return;
    }

    // sort
    rawEvents.sort((a, b) => num(a && a.ts) - num(b && b.ts) || num(a && a.seq) - num(b && b.seq));
    rawTasks.sort((a, b) => num(a && (a.created_at != null ? a.created_at : a.started_at)) - num(b && (b.created_at != null ? b.created_at : b.started_at)));

    // kinds select (persistent control; only rebuild options when kinds change, keep selection)
    const kinds = [...new Set(rawEvents.map((ev) => ev && ev.kind).filter(Boolean))].sort();
    const kindsKey = kinds.join('|');
    if (el.kind && el.kind.__skcKinds !== kindsKey) {
      el.kind.__skcKinds = kindsKey;
      el.kind.innerHTML = `<option value="">ALL KINDS</option>${kinds.map((k) => `<option value="${esc(k)}">${esc(k)}</option>`).join('')}`;
    }
    if (el.kind) {
      if (ui.kind && !kinds.includes(ui.kind)) ui.kind = '';
      if (el.kind.value !== ui.kind) el.kind.value = ui.kind;
    }

    if (!rawEvents.length && !rawTasks.length) {
      setHtml(rdyn, `<div class="skc-empty" style="margin-top:10px">No recorded events or tasks in this ${rangeLabel(st && st.replay && st.replay.loadedRange ? st.replay.loadedRange : (st && st.replay && st.replay.range))} window. Nothing is fabricated to fill the list.</div>`);
      return;
    }

    const q = ui.search.trim().toLowerCase();
    const usePh = hasWindow && ph != null;
    const matchQ = (hay) => !q || String(hay || '').toLowerCase().includes(q);

    const events = rawEvents.filter((ev) => {
      if (!ev) return false;
      if (ui.kind && ev.kind !== ui.kind) return false;
      return matchQ(`${ev.summary || ''} ${ev.member_name || ''} ${ev.member || ''} ${ev.room || ''} ${ev.kind || ''}`);
    });
    const tasks = rawTasks.filter((t) => t && matchQ(`${t.member_name || ''} ${t.member || ''} ${t.room || ''} ${t.status || ''} ${t.task_id || ''}`));

    const revealedEvents = usePh ? events.filter((ev) => num(ev.ts) <= ph).length : events.length;
    const revealedTasks = usePh ? tasks.filter((t) => num(t.created_at != null ? t.created_at : t.started_at) <= ph).length : tasks.length;

    const EV_LIMIT = 160;
    const TASK_LIMIT = 80;
    let html = '';

    // ---- events (only the active list is rendered; the EVENTS/TASKS toggle keeps both one click away)
    if (ui.replayList === 'events') {
    html += `<div class="skc-listhead"><span>EVENTS</span><span>${usePh ? `${fmtInt(revealedEvents)} at playhead · ` : ''}${fmtInt(events.length)} shown${events.length !== rawEvents.length ? ` / ${fmtInt(rawEvents.length)}` : ''}</span></div>`;
    if (!rawEvents.length) {
      html += `<div class="skc-empty">No recorded events in this window.</div>`;
    } else if (!events.length) {
      html += `<div class="skc-empty">No events match the current filter${q ? ` (“${esc(clip(ui.search.trim(), 40))}”)` : ''}. Clear the search or kind filter to see the recorded window.</div>`;
    } else {
      html += `<ul class="skc-evlist">${events.slice(0, EV_LIMIT).map((ev) => {
        const future = usePh && num(ev.ts) > ph;
        const meta = [ev.room, ev.member_name || ev.member].filter(Boolean).join(' · ');
        const summary = clip(ev.summary || '', 190);
        return `<li class="skc-ev${future ? ' is-future' : ''}"><span class="skc-ev-t">${esc(fmtClock(ev.ts))}</span><div class="skc-ev-top"><span class="skc-ev-kind">${esc(ev.kind || 'event')}</span>${meta ? `<span class="skc-ev-meta">${esc(meta)}</span>` : ''}</div><span class="skc-ev-sum" title="${esc(ev.summary || '')}">${esc(summary)}</span></li>`;
      }).join('')}</ul>`;
      if (events.length > EV_LIMIT) html += `<p class="skc-s" style="margin:6px 0 0">+${fmtInt(events.length - EV_LIMIT)} more events not listed (narrow the filter to inspect).</p>`;
      if (usePh) html += `<p class="skc-s" style="margin:6px 0 0">Dimmed rows occur after the playhead.</p>`;
    }

    }

    // ---- tasks
    if (ui.replayList === 'tasks') {
    html += `<div class="skc-listhead"><span>TASKS</span><span>${usePh ? `${fmtInt(revealedTasks)} at playhead · ` : ''}${fmtInt(tasks.length)} shown${tasks.length !== rawTasks.length ? ` / ${fmtInt(rawTasks.length)}` : ''}</span></div>`;
    if (!rawTasks.length) {
      html += `<div class="skc-empty">No recorded tasks in this window.</div>`;
    } else if (!tasks.length) {
      html += `<div class="skc-empty">No tasks match the current search.</div>`;
    } else {
      html += `<ul class="skc-tasklist">${tasks.slice(0, TASK_LIMIT).map((t) => {
        const startTs = t.created_at != null ? t.created_at : t.started_at;
        const future = usePh && num(startTs) > ph;
        const dur = Number.isFinite(Number(t.duration_s))
          ? `${Number(t.duration_s).toFixed(1)}s`
          : (t.started_at != null && t.terminal_at != null ? `${Math.max(0, num(t.terminal_at) - num(t.started_at)).toFixed(1)}s` : '—');
        const status = String(t.status || '—').toLowerCase();
        const tone = status === 'settled' || status === 'done' ? 'is-ok' : (status === 'failed' || status === 'error') ? 'is-bad' : 'is-mute';
        return `<li class="skc-task${future ? ' is-future' : ''}"><span class="skc-task-m">${esc(t.member_name || t.member || '—')}</span><span class="skc-ev-meta">${esc(t.room || '—')}</span><span class="skc-status ${tone}">${esc(status.toUpperCase())}</span><span class="skc-ev-meta">${esc(dur)} · ${esc(fmtClock(startTs))}</span></li>`;
      }).join('')}</ul>`;
      if (tasks.length > TASK_LIMIT) html += `<p class="skc-s" style="margin:6px 0 0">+${fmtInt(tasks.length - TASK_LIMIT)} more tasks not listed.</p>`;
    }
    }

    setHtml(rdyn, html);
  }

  // ================================================================== update pipeline
  function update() {
    if (ui.disposed || !ui.open) return;
    const st = realState();
    try {
      renderHeader(st);
      renderTabs();
      renderCity();
      renderRealStatus(st);
      renderLedger(st);
      renderReplay(st);
    } catch (err) {
      console.warn('[sky-console] update failed', err);
    }
  }

  function scheduleUpdate() {
    if (ui.disposed || !ui.open || ui.rafId) return;
    // setTimeout (not rAF): keeps working when the tab is backgrounded, where rAF is frozen.
    ui.rafId = setTimeout(() => { ui.rafId = 0; if (ui.open && !ui.disposed) update(); }, 50);
  }

  // ================================================================== replay helpers
  function ensureReplayLoaded() {
    if (!realops || typeof realops.loadReplay !== 'function') return;
    const st = realState();
    const rp = st && st.replay;
    if (!rp || st.replayMode !== 'archive') return;
    if (rp.loading || rp.error) return;                 // never auto-retry an error; LOAD does that
    if (rp.loadedRange === rp.range && rp.from != null) return;
    Promise.resolve(realops.loadReplay(rp.range)).catch(() => {});
  }

  function requestRefresh() {
    if (!realops || typeof realops.refresh !== 'function') return;
    try { Promise.resolve(realops.refresh()).catch(() => {}); } catch (err) { console.warn('[sky-console] refresh failed', err); }
    update();
  }

  function jumpToBlock(id) {
    if (!id) return;
    const cb = typeof onCityBlock === 'function' ? onCityBlock
      : (actions && typeof actions.onCityBlock === 'function' ? actions.onCityBlock
        : (actions && typeof actions.focusBlock === 'function' ? actions.focusBlock
          : (actions && typeof actions.selectBlock === 'function' ? actions.selectBlock : null)));
    close();
    if (cb) {
      try { cb(id); } catch (err) { console.warn('[sky-console] onCityBlock failed', err); }
    } else if (typeof actions === 'function') {
      try { actions(id); } catch (err) { console.warn('[sky-console] actions callback failed', err); }
    }
  }

  // ================================================================== open / close / tabs
  function subscribe() {
    if (ui.sub || !realops || typeof realops.subscribe !== 'function') return;
    ui.sub = realops.subscribe(() => { scheduleUpdate(); });
  }
  function unsubscribe() {
    if (!ui.sub) return;
    try { ui.sub(); } catch { /* noop */ }
    ui.sub = null;
  }
  function lockBody() {
    if (ui.lockedOverflow !== null) return;
    ui.lockedOverflow = doc.body.style.overflow || '';
    doc.body.style.overflow = 'hidden';
  }
  function unlockBody() {
    if (ui.lockedOverflow === null) return;
    doc.body.style.overflow = ui.lockedOverflow;
    ui.lockedOverflow = null;
  }
  function focusClose() {
    // Focus the dialog itself first (standard modal pattern: no visible ring, Tab enters the
    // first control). Falls back to the close button when the sheet is unavailable.
    const target = el.sheet || el.close;
    if (!target || typeof target.focus !== 'function') return;
    try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { /* noop */ } }
  }

  function open(tab = 'city', opts = {}) {
    if (ui.disposed) return api;
    const wasOpen = ui.open;
    const targetTab = CONSOLE_TABS.includes(tab) ? tab : 'city';
    const options = opts && typeof opts === 'object' ? opts : {};

    ui.tab = targetTab;
    if (options.opsTab != null && realops && typeof realops.setOpsTab === 'function') {
      realops.setOpsTab(String(options.opsTab));
      ui.activeLedgerTab = ledgerTabId(realState());
    }
    if (!wasOpen) {
      ui.lastFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
      ui.open = true;
      root.hidden = false;
      root.classList.add('is-open');
      lockBody();
      subscribe();
    }
    if (options.replay && realops) {
      if (typeof realops.setReplayMode === 'function') realops.setReplayMode('archive');
      ensureReplayLoaded();
    }
    update();
    focusClose();
    return api;
  }

  function close() {
    if (!ui.open) return api;
    ui.open = false;
    root.classList.remove('is-open');
    root.hidden = true;
    unsubscribe();
    unlockBody();
    if (ui.sliderTimer) { clearTimeout(ui.sliderTimer); ui.sliderTimer = 0; }
    ui.sliderActive = false;
    const lf = ui.lastFocus;
    ui.lastFocus = null;
    if (lf && typeof lf.focus === 'function' && doc.contains(lf)) {
      try { lf.focus({ preventScroll: true }); } catch { /* noop */ }
    }
    if (typeof onClose === 'function') {
      try { onClose(); } catch (err) { console.warn('[sky-console] onClose failed', err); }
    }
    return api;
  }

  function setTab(tab) {
    if (!CONSOLE_TABS.includes(tab) || ui.disposed) return api;
    ui.tab = tab;
    if (ui.open) update(); else renderTabs();
    return api;
  }

  // ================================================================== dom events (delegated → survives re-renders)
  function onClick(e) {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;

    const closer = target.closest('[data-skc-close]');
    if (closer && root.contains(closer)) { e.preventDefault(); close(); return; }

    const tabBtn = target.closest('[data-skc-tab]');
    if (tabBtn && root.contains(tabBtn)) { setTab(tabBtn.getAttribute('data-skc-tab')); return; }

    const opsBtn = target.closest('[data-skc-ops]');
    if (opsBtn && root.contains(opsBtn)) {
      const id = opsBtn.getAttribute('data-skc-ops');
      if (LEDGER_TABS.some((t) => t.id === id)) {
        ui.activeLedgerTab = id;
        if (realops && typeof realops.setOpsTab === 'function') { try { realops.setOpsTab(id); } catch { /* noop */ } }
        update();
      }
      return;
    }

    const actBtn = target.closest('[data-skc-act]');
    if (actBtn && root.contains(actBtn)) {
      const act = actBtn.getAttribute('data-skc-act');
      if (act === 'refresh') { requestRefresh(); return; }
      if (act === 'palette') {
        if (typeof onOpenPalette === 'function') {
          close();
          try { onOpenPalette(); } catch (err) { console.warn('[sky-console] onOpenPalette failed', err); }
        }
        return;
      }
    }

    const rmode = target.closest('[data-skc-replay-mode]');
    if (rmode && root.contains(rmode)) {
      const m = rmode.getAttribute('data-skc-replay-mode');
      if (realops && typeof realops.setReplayMode === 'function') {
        try { realops.setReplayMode(m); } catch (err) { console.warn('[sky-console] setReplayMode failed', err); }
        if (m === 'archive') ensureReplayLoaded();
      }
      update();
      return;
    }

    const ract = target.closest('[data-skc-replay-act]');
    if (ract && root.contains(ract)) {
      const a = ract.getAttribute('data-skc-replay-act');
      if (a === 'load') {
        if (realops && typeof realops.loadReplay === 'function' && !(realops.state && realops.state.replay && realops.state.replay.loading)) {
          const r = realops.state && realops.state.replay ? realops.state.replay.range : 900;
          try { Promise.resolve(realops.loadReplay(r)).catch(() => {}); } catch (err) { console.warn('[sky-console] loadReplay failed', err); }
        }
        update();
        return;
      }
      if (a === 'play') {
        if (realops && typeof realops.toggleReplayPlaying === 'function') {
          try { realops.toggleReplayPlaying(); } catch (err) { console.warn('[sky-console] toggleReplayPlaying failed', err); }
        }
        update();
        return;
      }
    }

    const listBtn = target.closest('[data-skc-list]');
    if (listBtn && root.contains(listBtn)) {
      const which = listBtn.getAttribute('data-skc-list');
      if (which === 'events' || which === 'tasks') { ui.replayList = which; update(); }
      return;
    }

    const spd = target.closest('[data-skc-speed]');
    if (spd && root.contains(spd)) {
      const s = Number(spd.getAttribute('data-skc-speed'));
      if (realops && typeof realops.setReplaySpeed === 'function') {
        try { realops.setReplaySpeed(s); } catch (err) { console.warn('[sky-console] setReplaySpeed failed', err); }
      }
      update();
      return;
    }

    const jump = target.closest('[data-skc-block]');
    if (jump && root.contains(jump)) { jumpToBlock(jump.getAttribute('data-skc-block')); return; }
  }

  function onChange(e) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t === el.range) {
      const v = Number(t.value);
      if (realops && typeof realops.setReplayRange === 'function') {
        ui.kind = '';
        try { realops.setReplayRange(v); } catch (err) { console.warn('[sky-console] setReplayRange failed', err); }
        ensureReplayLoaded();
      }
      update();
      return;
    }
    if (t === el.kind) { ui.kind = t.value || ''; update(); return; }
    if (t === el.playhead) {
      // pointer/keyboard interaction finished → let live ticks drive the slider again
      if (ui.sliderTimer) { clearTimeout(ui.sliderTimer); ui.sliderTimer = 0; }
      ui.sliderActive = false;
      update();
    }
  }

  function onInput(e) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t === el.search) { ui.search = t.value || ''; update(); return; }
    if (t === el.playhead) {
      if (el.playhead.disabled) return;
      const v = Number(t.value);
      ui.sliderActive = true;
      if (ui.sliderTimer) clearTimeout(ui.sliderTimer);
      ui.sliderTimer = setTimeout(() => { ui.sliderTimer = 0; ui.sliderActive = false; }, 600);
      if (realops && typeof realops.setReplayPlayhead === 'function' && Number.isFinite(v)) {
        try { realops.setReplayPlayhead(v); } catch (err) { console.warn('[sky-console] setReplayPlayhead failed', err); }
      }
      update();
    }
  }

  function focusables() {
    if (!el.sheet) return [];
    return [...el.sheet.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((n) => !n.hidden && n.offsetParent !== null);
  }

  function onDocKeydown(e) {
    if (!ui.open) return;
    if (e.key === 'Escape') {
      // do not stopPropagation: the app may also handle Esc (clear selection) — closing the
      // console first still leaves the app's handler valid, so both behaviours "fit".
      close();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = doc.activeElement;
      if (e.shiftKey) {
        if (active === first || !el.sheet.contains(active)) { e.preventDefault(); last.focus(); }
      } else if (active === last || !el.sheet.contains(active)) {
        e.preventDefault(); first.focus();
      }
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  doc.addEventListener('keydown', onDocKeydown);

  // ================================================================== public api
  const api = {
    root,
    open,
    close,
    isOpen: () => ui.open,
    setTab,
    update,
    dispose() {
      if (ui.disposed) return;
      ui.disposed = true;
      unsubscribe();
      unlockBody();
      if (ui.rafId) { try { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(ui.rafId); } catch { /* noop */ } ui.rafId = 0; }
      if (ui.sliderTimer) { clearTimeout(ui.sliderTimer); ui.sliderTimer = 0; }
      doc.removeEventListener('keydown', onDocKeydown);
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
      root.removeEventListener('input', onInput);
      root.remove();
    },
  };

  // initial (hidden) paint so header/controls are never blank on first open
  try { renderHeader(realState()); renderTabs(); renderCity(); renderRealStatus(realState()); renderLedger(realState()); renderReplay(realState()); } catch { /* noop */ }

  return api;
}

export default createOpsConsole;
