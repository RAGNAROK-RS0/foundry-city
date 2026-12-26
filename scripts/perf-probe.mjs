#!/usr/bin/env node
// Reproducible browser performance probe (Gate 2 Batch 4, #12).
// Requires a running server (npm run dev) and Node >=22 with Chrome/Edge.
// Usage: npm run perf [-- --floor 30]
import { connectCdp } from './lib-cdp.mjs';

const URL = process.env.FOUNDRY_URL || 'http://127.0.0.1:3027/';
const args = process.argv.slice(2);
const floorIdx = args.indexOf('--floor');
const FLOOR = floorIdx >= 0 ? Number(args[floorIdx + 1]) : Number(process.env.PERF_FLOOR || 30);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const probeUrl = await fetch(URL, { signal: AbortSignal.timeout(4000) }).catch(() => null);
if (!probeUrl) { console.error(`No server at ${URL}; run \`npm run dev\` first`); process.exit(2); }

let cdp;
try {
  cdp = await connectCdp({ width: 1440, height: 900 });
  await cdp.send('Page.navigate', { url: `${URL}?theme=dark` });
  await cdp.waitFor('!!window.__village && !!window.__village.perfStats', 30000, 'app boot');
  await cdp.waitFor('document.visibilityState === "visible"', 5000, 'visible page').catch(() => {});
  await sleep(5000);
  const sample = async () => {
    await sleep(1500);
    return cdp.evaluate(`(() => { const V = window.__village; const p = V.perfStats(); return { ...p, liveSource: V.liveSource, viewport: [innerWidth, innerHeight] }; })()`);
  };
  const d1440 = await sample();
  const d1440b = await sample();
  const pick = (a, b) => ({ ...b, fpsPrev: a.fps, framesPrev: a.lastWindowFrames || null });
  const r1440 = pick(d1440, d1440b);

  await cdp.viewport(390, 844, { mobile: true });
  await sleep(2400);
  const m1 = await sample();
  const m2 = await sample();
  const r390 = pick(m1, m2);

  const report = { url: URL, floorFps: FLOOR, desktop1440: r1440, mobile390: r390, at: new Date().toISOString() };
  console.log(JSON.stringify(report, null, 2));
  const pass = r1440.fps >= FLOOR && r390.fps >= FLOOR;
  console.log(`\nPERF PROBE ${pass ? 'PASS' : 'FAIL'} — 1440 ${Number(r1440.fps || 0).toFixed(1)} FPS / 390 ${Number(r390.fps || 0).toFixed(1)} FPS (floor ${FLOOR}; calls ${r1440.lastDrawCalls}, meshes ${r1440.visibleMeshes}; headless results can be lower than a GPU browser)`);
  await cdp.close();
  process.exit(pass ? 0 : 1);
} catch (err) {
  console.error('PERF PROBE ERROR:', err?.message || err);
  try { await cdp?.close(); } catch { /* noop */ }
  process.exit(1);
}
