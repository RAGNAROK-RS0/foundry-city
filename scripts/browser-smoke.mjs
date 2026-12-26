#!/usr/bin/env node
// Reproducible browser smoke for Gate B–D UI paths (Gate 2 Batch 4, #11).
// Deterministic: blocks /api/* and snapshot to run offline. Requires a running server:
//   npm run dev   (then)   npm run smoke
import { connectCdp } from './lib-cdp.mjs';

const URL = process.env.FOUNDRY_URL || 'http://127.0.0.1:3027/';
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`); } else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let cdp;
try {
  const probe = await fetch(URL, { signal: AbortSignal.timeout(4000) }).catch(() => null);
  if (!probe) throw new Error(`No server at ${URL}; run \`npm run dev\` first`);
  cdp = await connectCdp({ width: 1440, height: 900 });
  await cdp.blockUrls(['*/api/*', '*foundry-snapshot.json*']);
  await cdp.send('Page.navigate', { url: `${URL}?theme=dark` });
  await cdp.waitFor('!!window.__village && !!window.__village.stage && !!window.__village.state.realops', 30000, 'app boot');
  await sleep(1800);

  let d = await cdp.evaluate(`(() => { const V = window.__village; return {
    mode: V.state.realops?.state?.mode, src: V.liveSource,
    source: document.querySelector('#pill-source')?.textContent,
    kpiPills: document.querySelectorAll('#pill-bays,#pill-running,#pill-tokens,#pill-gate').length,
    hint: document.querySelector('#hint')?.innerText.replace(/\\s+/g, ' ').trim(),
    palette: V.paletteCommands().length,
    tally: V.stage.stats().tally,
    replayDisabled: !!document.querySelector('#live-layer [data-source="replay"]')?.disabled,
    sourceTabs: [...document.querySelectorAll('.source-switch [role="tab"]')].map((b) => ({ s: b.dataset.source, tab: b.getAttribute('tabindex'), sel: b.getAttribute('aria-selected'), ctrl: b.getAttribute('aria-controls') })),
  }; })()`);
  ok('boots offline with SIM active', d.mode === 'offline' && d.src === 'sim', `mode=${d.mode} src=${d.src}`);
  ok('topbar has source + SIM only (no duplicated KPI pills)', d.kpiPills === 0 && /FLEET OFFLINE/.test(d.source || ''), String(d.source));
  ok('hint names current ANVIL controls', /Click a station, switchboard, block or operator/.test(d.hint || '') && /I isolate/.test(d.hint || '') && /B console/.test(d.hint || ''), (d.hint || '').slice(0, 80));
  ok('palette remains 94 commands', d.palette === 94, String(d.palette));
  ok('SIM tally shows status cells (no real numbers)', d.tally?.label === 'CITY OPS · SIM' && d.tally.cells[0][1] === 'SIM' && d.tally.cells[2][1] === 'ISOLATED', JSON.stringify(d.tally));
  ok('source tabs carry aria-controls + roving tabindex', d.sourceTabs.every((t) => t.ctrl === 'live-panel') && d.sourceTabs.filter((t) => t.tab === '0').length === 1, JSON.stringify(d.sourceTabs));
  ok('replay disabled offline', d.replayDisabled === true);

  // Gate B: isolate via keyboard (select Core so the solid-dim expectation is deterministic)
  await cdp.evaluate(`window.__village.selectBlock('core', { focus: false })`);
  await sleep(250);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73, nativeVirtualKeyCode: 73 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73, nativeVirtualKeyCode: 73 });
  await sleep(400);
  const iso = await cdp.evaluate(`(() => { const V = window.__village; const arm = V.villageParts().find((p) => p.name === 'fab_weld_arm'); return { iso: V.state.isolate, colors: arm ? arm.materials.slice(0, 2).map((m) => m.color.getHexString()) : [] }; })()`);
  ok('I toggles solid-dim isolate', iso.iso === true && iso.colors.join(',') === '20262a,282f34', JSON.stringify(iso));
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73, nativeVirtualKeyCode: 73 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73, nativeVirtualKeyCode: 73 });
  await sleep(250);
  ok('I toggles isolate off', (await cdp.evaluate('window.__village.state.isolate')) === false);

  // Gate B: Service Mode staged open/close
  await cdp.evaluate(`(() => { const V = window.__village; V.actions.startService('fab'); V.actions.advanceService('fab'); V.actions.advanceService('fab'); return true; })()`);
  await sleep(4300);
  const so = await cdp.evaluate(`(() => { const V = window.__village; const r = V.devices._parts.filter((p) => p.sector === 'fab'); return { active: !!V.state.model.state.blocks.fab.service.active, opened: r.filter((p) => p.open > 0.6).length, total: r.length }; })()`);
  ok('Service Mode opens all 15 Fab vectors', so.active === true && so.opened === 15 && so.total === 15, JSON.stringify(so));
  await cdp.evaluate(`window.__village.actions.closeService('fab')`);
  await sleep(4300);
  const sc = await cdp.evaluate(`(() => { const V = window.__village; const r = V.devices._parts.filter((p) => p.sector === 'fab'); return { active: !!V.state.model.state.blocks.fab.service.active, opened: r.filter((p) => p.open > 0.5).length }; })()`);
  ok('Service Mode closes all 15 Fab vectors', sc.active === false && sc.opened === 0, JSON.stringify(sc));

  // Source URL persistence + tally label switch (offline)
  await cdp.evaluate(`document.querySelector('.source-switch [data-source="live"]').click()`);
  await sleep(500);
  const live = await cdp.evaluate(`(() => { const V = window.__village; return { src: V.liveSource, label: V.live?.label, tally: V.stage.stats().tally.label, search: location.search }; })()`);
  ok('LIVE switch persists in URL and shows FLEET OFFLINE offline', live.src === 'live' && live.label === 'FLEET OFFLINE' && /source=live/.test(live.search) && live.tally === 'FLEET OFFLINE', JSON.stringify(live));
  await cdp.evaluate(`document.querySelector('.source-switch [data-source="sim"]').click()`);
  await sleep(400);
  const simBack = await cdp.evaluate(`({ src: window.__village.liveSource, search: location.search, tally: window.__village.stage.stats().tally.label })`);
  ok('SIM switch clears URL source and restores SIM tally', simBack.src === 'sim' && !/source=/.test(simBack.search) && simBack.tally === 'CITY OPS · SIM', JSON.stringify(simBack));

  // Source tablist keyboard ArrowRight moves focus + activation, ArrowLeft returns SIM
  await cdp.evaluate(`document.querySelector('.source-switch [data-source="sim"]').focus()`);
  await cdp.evaluate(`(() => { const el = document.activeElement; el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); return document.activeElement?.dataset?.source; })()`);
  await sleep(450);
  const kbLive = await cdp.evaluate(`({ focus: document.activeElement?.dataset?.source, src: window.__village.liveSource, sel: [...document.querySelectorAll('.source-switch [role="tab"]')].filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.dataset.source) })`);
  ok('source tablist ArrowRight activates next tab', kbLive.focus === 'live' && kbLive.src === 'live' && kbLive.sel.join() === 'live', JSON.stringify(kbLive));
  await cdp.evaluate(`(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); return true; })()`);
  await sleep(400);
  ok('source tablist ArrowLeft returns to SIM', (await cdp.evaluate('window.__village.liveSource')) === 'sim');

  // Physical source lever: click its projected screen point (raycast cycles source)
  const lever = await cdp.evaluate(`window.__village.sourceLeverScreen ? window.__village.sourceLeverScreen() : null`);
  let leverClicked = false;
  if (lever && lever.x > 0 && lever.x < 1440 && lever.y > 0 && lever.y < 900) {
    await cdp.evaluate(`(() => { const el = document.querySelector('#stage'); const o = { clientX: ${lever.x}, clientY: ${lever.y}, bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }; el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 })); return true; })()`);
    await sleep(600);
    leverClicked = (await cdp.evaluate('window.__village.liveSource')) === 'live';
    await cdp.evaluate(`window.__village.actions.setSource('sim')`);
    await sleep(250);
  }
  ok('physical source lever click cycles SIM → LIVE', leverClicked, JSON.stringify(lever));

  // 390 pocket tabs, ARIA, tally mirror, no overflow, touch sizing
  await cdp.viewport(390, 844, { mobile: true });
  await sleep(900);
  const m = await cdp.evaluate(`(() => { const V = window.__village; const tabs = [...document.querySelectorAll('.pocket-tab')]; const tab = tabs[0]; const cs = getComputedStyle(tab); const note = document.querySelector('#pocket-note'); return {
    w: innerWidth, sw: document.documentElement.scrollWidth,
    tabs: tabs.map((b) => ({ k: b.dataset.pocket, sel: b.getAttribute('aria-selected'), ctrl: b.getAttribute('aria-controls'), tab: b.getAttribute('tabindex') })),
    tabH: Math.round(tab.getBoundingClientRect().height), font: cs.fontSize,
    note: { hidden: !!note.hidden, text: note.textContent },
    panelHidden: getComputedStyle(document.querySelector('#live-panel')).display === 'none',
  }; })()`);
  ok('390 fits without horizontal overflow', m.w === 390 && m.sw <= 390, `w=${m.w} scrollW=${m.sw}`);
  ok('pocket tabs expose ARIA + roving tabindex and 44px target', m.tabs.length === 3 && m.tabs.every((t) => !!t.ctrl) && m.tabs.filter((t) => t.tab === '0').length === 1 && m.tabH >= 44 && parseFloat(m.font) >= 10, JSON.stringify({ tabs: m.tabs, h: m.tabH, font: m.font }));
  ok('390 City pocket mirrors source-aware tally as readable text', m.note.hidden === false && /^TALLY · CITY OPS · SIM/.test(m.note.text), m.note.text.slice(0, 100));
  await cdp.evaluate(`document.querySelector('#pocket-tabs .pocket-tab[data-pocket="city"]').focus()`);
  await cdp.evaluate(`(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); return true; })()`);
  await sleep(350);
  const kp = await cdp.evaluate(`({ activePocket: document.querySelector('.pocket-tab.is-active')?.dataset.pocket, focus: document.activeElement?.dataset?.pocket, sel: [...document.querySelectorAll('.pocket-tab')].filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.dataset.pocket) })`);
  ok('pocket tablist ArrowRight activates Fleet', kp.activePocket === 'fleet' && kp.focus === 'fleet' && kp.sel.join() === 'fleet', JSON.stringify(kp));
  await cdp.evaluate(`document.querySelector('#pocket-tabs .pocket-tab[data-pocket="city"]').click()`);
  await sleep(250);

  // Optional physical source lever: click cycles via actions API (interactive pick is covered by handler)
  const cyc = await cdp.evaluate(`(() => { const V = window.__village; const a = V.liveSource; const b = V.actions.cycleSource(); return { a, b, src: V.liveSource }; })()`);
  ok('source lever cycle action changes truth source', cyc.b !== cyc.a && cyc.src === cyc.b, JSON.stringify(cyc));
  await cdp.evaluate(`window.__village.actions.setSource('sim')`);

  console.log(`\nBROWSER SMOKE ${fail ? 'FAILED' : 'PASSED'}: ${pass} PASS / ${fail} FAIL`);
  await cdp.close();
  process.exit(fail ? 1 : 0);
} catch (err) {
  console.error('BROWSER SMOKE ERROR:', err?.message || err);
  try { await cdp?.close(); } catch { /* noop */ }
  process.exit(1);
}
