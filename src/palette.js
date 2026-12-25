// Foundry City Phase D — command palette (Ctrl/Cmd+K).
// DOM overlay with search + ArrowUp/ArrowDown/Enter/Esc. Every item executes a real
// command supplied by main.js via getCommands(); the palette never invents actions or data.

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function normalizeCommands(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const c of list) {
    if (!c) continue;
    if (typeof c === 'string') {
      out.push({ id: c, label: c, group: '', hint: '', keywords: '', disabled: false, run: null });
      continue;
    }
    const id = String(c.id || c.label || '').trim();
    const label = String(c.label || id || '').trim();
    if (!id || !label) continue;
    out.push({
      id,
      label,
      group: String(c.group || ''),
      hint: String(c.hint || ''),
      keywords: Array.isArray(c.keywords) ? c.keywords.join(' ') : String(c.keywords || ''),
      disabled: !!c.disabled,
      run: typeof c.run === 'function' ? c.run : (typeof c.action === 'function' ? c.action : null),
      raw: c,
    });
  }
  return out;
}

function scoreCommand(cmd, query, tokens) {
  if (!tokens.length) return 1;
  const label = cmd.label.toLowerCase();
  const hay = `${label} ${cmd.group} ${cmd.keywords} ${cmd.id}`.toLowerCase();
  for (const t of tokens) { if (!hay.includes(t)) return 0; }
  if (label.startsWith(query)) return 4;
  if (tokens.every((t) => label.split(/[^a-z0-9]+/).some((w) => w.startsWith(t)))) return 3;
  if (label.includes(query)) return 2;
  return 1;
}

export function createPalette({ getCommands, onRun, root = document, maxItems = 100, placeholder = 'Search commands — focus block, hold operator, service mode, real ops…' } = {}) {
  const el = document.createElement('div');
  el.id = 'palette';
  el.className = 'palette';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Command palette');
  el.innerHTML = `
    <div class="palette-scrim" data-palette-close="1"></div>
    <div class="palette-box">
      <div class="palette-head">
        <p class="eyebrow">COMMAND PALETTE</p>
        <span class="palette-hint"><kbd>&uarr;</kbd><kbd>&darr;</kbd> move · <kbd>Enter</kbd> run · <kbd>Esc</kbd> close</span>
      </div>
      <input id="palette-input" class="palette-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
        placeholder="${escHtml(placeholder)}" role="combobox" aria-expanded="false" aria-controls="palette-list" aria-autocomplete="list" />
      <div class="palette-list" id="palette-list" role="listbox" aria-label="Commands"></div>
      <p class="palette-empty" hidden>No matching commands</p>
    </div>`;
  (root.body || root).appendChild(el);

  const box = el.querySelector('.palette-box');
  const input = el.querySelector('#palette-input');
  const list = el.querySelector('#palette-list');
  const emptyEl = el.querySelector('.palette-empty');

  let isOpen = false;
  let all = [];
  let items = [];
  let activeIndex = 0;
  let lastTrigger = null;

  function setActive(next, scroll = true) {
    if (!items.length) { activeIndex = 0; return; }
    activeIndex = ((next % items.length) + items.length) % items.length;
    const nodes = list.querySelectorAll('.palette-item');
    nodes.forEach((n, i) => {
      const on = i === activeIndex;
      n.classList.toggle('is-active', on);
      n.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && scroll && typeof n.scrollIntoView === 'function') {
        try { n.scrollIntoView({ block: 'nearest' }); } catch { /* noop */ }
      }
    });
    const activeCmd = items[activeIndex];
    if (activeCmd) input.setAttribute('aria-activedescendant', `palette-item-${activeCmd.id}`); else input.removeAttribute('aria-activedescendant');
  }

  function render() {
    const q = String(input.value || '').trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const ranked = [];
    for (const cmd of all) {
      const score = scoreCommand(cmd, q, tokens);
      if (score > 0) ranked.push({ cmd, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    items = ranked.slice(0, maxItems).map((r) => r.cmd);
    if (!items.length) {
      list.innerHTML = '';
      emptyEl.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      input.removeAttribute('aria-activedescendant');
      activeIndex = 0;
      return;
    }
    emptyEl.hidden = true;
    list.innerHTML = items.map((c, i) => `
      <button type="button" class="palette-item${c.disabled ? ' is-disabled' : ''}" role="option" id="palette-item-${escHtml(c.id)}"
        data-cmd-id="${escHtml(c.id)}" data-index="${i}" aria-selected="${i === 0 ? 'true' : 'false'}"${c.disabled ? ' disabled' : ''} tabindex="-1">
        <span class="palette-item-label">${escHtml(c.label)}</span>
        ${c.hint ? `<span class="palette-item-hint">${escHtml(c.hint)}</span>` : ''}
        ${c.group ? `<span class="palette-item-group">${escHtml(c.group)}</span>` : ''}
      </button>`).join('');
    input.setAttribute('aria-expanded', 'true');
    activeIndex = Math.min(activeIndex, items.length - 1);
    if (activeIndex < 0) activeIndex = 0;
    setActive(activeIndex, false);
  }

  function refresh() {
    let raw = [];
    try { raw = typeof getCommands === 'function' ? getCommands() : []; } catch (err) { console.warn('[foundry-city] palette getCommands failed', err); raw = []; }
    all = normalizeCommands(raw);
    render();
  }

  function open(trigger = null) {
    if (isOpen) { refresh(); input.focus(); return; }
    lastTrigger = trigger || document.activeElement || null;
    isOpen = true;
    el.hidden = false;
    document.body.classList.add('palette-open');
    input.value = '';
    activeIndex = 0;
    refresh();
    input.focus();
    try { input.select(); } catch { /* noop */ }
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    el.hidden = true;
    document.body.classList.remove('palette-open');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (restoreFocus && lastTrigger && typeof lastTrigger.focus === 'function') {
      try { lastTrigger.focus(); } catch { /* noop */ }
    }
  }

  function toggle(trigger = null) {
    if (isOpen) close({ restoreFocus: true }); else open(trigger);
  }

  function activate(cmd) {
    if (!cmd) return false;
    if (cmd.disabled) return false;
    close();
    let result;
    try {
      if (typeof onRun === 'function') result = onRun(cmd);
      else if (typeof cmd.run === 'function') result = cmd.run();
    } catch (err) {
      console.warn('[foundry-city] palette command failed:', cmd.id, err);
      return false;
    }
    if (result === false) return false;
    return true;
  }

  function runActive() {
    if (!items.length) return false;
    const start = Math.min(Math.max(activeIndex, 0), items.length - 1);
    for (let i = start; i < items.length; i += 1) {
      if (!items[i].disabled) { activeIndex = i; return activate(items[i]); }
    }
    return false;
  }

  function runCommand(id) {
    const cmd = items.find((c) => c.id === id) || all.find((c) => c.id === id);
    return cmd ? activate(cmd) : false;
  }

  input.addEventListener('input', () => { activeIndex = 0; render(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); setActive(activeIndex + 1); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setActive(activeIndex - 1); }
    else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); runActive(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close({ restoreFocus: true }); }
    else if (ev.key === 'Tab') { ev.preventDefault(); }
  });
  list.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('.palette-item');
    if (!btn || btn.disabled) return;
    activate(items[Number(btn.dataset.index)]);
  });
  list.addEventListener('pointermove', (ev) => {
    const btn = ev.target.closest?.('.palette-item');
    if (!btn || btn.disabled) return;
    const idx = Number(btn.dataset.index);
    if (Number.isFinite(idx) && idx !== activeIndex) setActive(idx, false);
  });
  el.addEventListener('click', (ev) => {
    if (ev.target?.dataset?.paletteClose) close({ restoreFocus: true });
  });

  function onDocKeydown(ev) {
    const key = String(ev.key || '').toLowerCase();
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && !ev.altKey && key === 'k' && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopPropagation();
      toggle();
      return;
    }
    if (!isOpen) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close({ restoreFocus: true });
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter') {
      // Input handles its own keys; only catch stray keydowns when focus escaped the input.
      if (ev.target === input) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'ArrowDown') setActive(activeIndex + 1);
      else if (ev.key === 'ArrowUp') setActive(activeIndex - 1);
      else runActive();
    }
  }
  document.addEventListener('keydown', onDocKeydown, true);

  function dispose() {
    document.removeEventListener('keydown', onDocKeydown, true);
    close();
    el.remove();
  }

  return {
    el, root: el, input, box,
    open, close, toggle, isOpen: () => isOpen, refresh, runActive, runCommand,
    setQuery(query) { input.value = String(query ?? ''); activeIndex = 0; render(); return items.length; },
    getItems: () => items.slice(),
    getActiveIndex: () => activeIndex,
    dispose,
  };
}

export default createPalette;
