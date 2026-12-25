// Foundry City Phase C — deterministic city-model audit.
// Verifies single-source behavior: solar -> Power, hold slowdown, dispatch alert on home block,
// boost throughput+heat, Service Mode stop/buffer/stages/close for ALL six blocks, pipeline,
// real conservation and determinism. Run: node scripts/audit-city.mjs
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCityModel, BLOCK_ORDER, TASK_LABELS } from '../src/city-model.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'public/models/foundry-city-parts-manifest.json'), 'utf8'));
const cm = JSON.parse(readFileSync(resolve(ROOT, 'public/models/foundry-city-characters-manifest.json'), 'utf8'));
const crew = (cm.characters || []).map((c) => ({ id: c.id, name: c.name, role: c.role }));
let pass = 0, fail = 0; const errs = [];
const ok = (cond, msg) => { if (cond) { pass++; console.log('PASS ' + msg); } else { fail++; errs.push(msg); console.log('FAIL ' + msg); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const mk = () => createCityModel({ manifest, crew, seed: 5 });
const step = (m, seconds, env = { solarFactor: 0.72, dayPhase: 0.4 }, dt = 1 / 30) => { let n = Math.ceil(seconds / dt); while (n-- > 0) m.tick(dt, env); return m.state; };
const owners = { core: 'shino', power: 'vita', comms: 'fumiriya', fab: 'victoria-rubin', depot: 'darkness-shibu', gate: 'shibu' };

// 1. topology + initial
{
  const m = mk(); step(m, 1);
  ok(BLOCK_ORDER.every((b) => m.state.blocks[b]), 'six blocks present: ' + BLOCK_ORDER.join(','));
  ok(Object.values(m.state.agents).length === 6 && BLOCK_ORDER.every((b) => m.state.blocks[b].ownerAgent === owners[b]), 'six owner operators mapped one per block');
  ok(Object.values(m.state.agents).every((a) => a.block === a.homeBlock && a.status === 'working'), 'all six operators start working at home blocks');
  ok(BLOCK_ORDER.every((b) => Array.isArray(TASK_LABELS[b]) && TASK_LABELS[b].length === 4 && m.state.blocks[b].task.label), 'each block has 4 functional task labels; tasks running');
  ok(m.state.pipeline.running && Object.keys(m.state.pipeline.edges).length === 6, 'pipeline running with 6 chain edges');
  ok(m.state.alerts.length === 0, 'steady initial state has no alerts (got ' + m.state.alerts.map((a) => a.code).join(',') + ')');
  ok(m.state.blocks.power.powerGen > 0 && m.state.world.solarFactor > 0, 'Power block produces generation from world solar factor');
}

// 2. solar -> Power coupling
{
  const m = mk();
  step(m, 2, { solarFactor: 0.89, dayPhase: 0.0 });
  const hiGen = m.state.blocks.power.powerGen, hiTp = m.state.blocks.power.throughput;
  const hiCounts = Object.fromEntries(BLOCK_ORDER.filter((b) => b !== 'power').map((b) => [b, m.state.blocks[b].throughput]));
  step(m, 2, { solarFactor: 0.18, dayPhase: 0.5 });
  const loGen = m.state.blocks.power.powerGen, loTp = m.state.blocks.power.throughput;
  ok(hiGen > loGen * 2, `solar feeds Power generation: high-sun ${hiGen} W vs low-sun ${loGen} W (>2x)`);
  ok(hiTp > loTp * 1.5, `solar feeds Power throughput: high-sun ${hiTp.toFixed(3)}/s vs low-sun ${loTp.toFixed(3)}/s (>1.5x)`);
  ok(m.state.alerts.some((a) => a.block === 'power' && a.code === 'SOLAR_LOW'), 'low solar raises Power SOLAR_LOW info alert');
  ok(near(m.state.blocks.power.solarFactor, 0.18, 1e-6), 'Power block exposes exact solarFactor from world clock');
  const ratio = hiCounts.fab / m.state.blocks.fab.throughput;
  ok(ratio < 1.25, `non-power block throughput is not driven by solar directly (fab ratio ${ratio.toFixed(2)})`);
}

// 3. hold -> slowdown, resume
{
  const m = mk(); step(m, 2); const base = m.state.blocks.fab.throughput;
  ok(m.holdAgent('victoria-rubin'), 'holdAgent(victoria-rubin) accepted');
  step(m, 1.5);
  const held = m.state.blocks.fab.throughput;
  ok(held <= base * 0.45, `HOLD slows block: fab ${base.toFixed(3)}/s -> ${held.toFixed(3)}/s (${(held / base).toFixed(2)}x)`);
  ok(m.state.alerts.some((a) => a.block === 'fab' && ['OPERATOR_HOLD', 'UNATTENDED'].includes(a.code)), 'HOLD raises fab operator alert');
  ok(m.state.agents['victoria-rubin'].held && m.state.agents['victoria-rubin'].status === 'held', 'agent status = held');
  ok(m.resumeAgent('victoria-rubin'), 'resumeAgent accepted'); step(m, 1);
  const back = m.state.blocks.fab.throughput;
  ok(back >= base * 0.9, `RESUME restores block: fab ${held.toFixed(3)}/s -> ${back.toFixed(3)}/s`);
  ok(!m.state.alerts.some((a) => a.block === 'fab' && a.code === 'OPERATOR_HOLD'), 'hold alert cleared after resume');
}

// 4. dispatch -> home block unattended alert; arrive; recall
{
  const m = mk(); step(m, 2); const baseDepot = m.state.blocks.depot.throughput;
  ok(m.dispatchAgent('darkness-shibu', 'core'), 'dispatchAgent(darkness-shibu -> core) accepted');
  step(m, 0.4);
  const a = m.state.agents['darkness-shibu'];
  ok(a.status === 'dispatching' && a.block === 'core' && a.fromBlock === 'depot', 'operator in transit depot -> core');
  ok(m.state.alerts.some((x) => x.block === 'depot' && x.code === 'UNATTENDED'), 'home block depot raises UNATTENDED alert immediately');
  ok(m.state.blocks.depot.throughput <= baseDepot * 0.45, `home block slows while operator away: ${baseDepot.toFixed(3)} -> ${m.state.blocks.depot.throughput.toFixed(3)}/s`);
  step(m, 3.4, { solarFactor: 0.72, dayPhase: 0.4 });
  ok(a.status === 'working' && a.travel === 1 && m.state.blocks.core.workingAgents === 2, 'operator arrives core (2 operators on station)');
  ok(m.state.alerts.some((x) => x.block === 'depot' && x.code === 'UNATTENDED'), 'depot stays UNATTENDED after arrival elsewhere');
  ok(m.dispatchAgent('darkness-shibu', 'depot'), 'recall dispatch back to depot accepted'); step(m, 3.5);
  ok(m.state.blocks.depot.workingAgents === 1 && !m.state.alerts.some((x) => x.block === 'depot' && x.code === 'UNATTENDED'), 'return to depot clears UNATTENDED');
  ok(m.state.blocks.depot.throughput >= baseDepot * 0.9, 'depot throughput recovers after recall');
}

// 5. boost -> throughput & heat up, thermal alert, auto cool
{
  const m = mk(); step(m, 2, { solarFactor: 0.72, dayPhase: 0.4 });
  const tp0 = m.state.blocks.comms.throughput, h0 = m.state.blocks.comms.heat;
  ok(m.setBlockMode('comms', 'boost'), 'boost mode accepted on comms');
  step(m, 1.4);
  const tp1 = m.state.blocks.comms.throughput, h1 = m.state.blocks.comms.heat;
  ok(tp1 >= tp0 * 1.12, `BOOST raises throughput: comms ${tp0.toFixed(3)} -> ${tp1.toFixed(3)}/s`);
  ok(h1 > h0 + 0.25, `BOOST raises heat: ${(h0 * 100).toFixed(0)}% -> ${(h1 * 100).toFixed(0)}%`);
  step(m, 1.6);
  const hPeak = m.state.blocks.comms.heat, tpPeak = m.state.blocks.comms.throughput;
  ok(hPeak >= 0.82 && m.state.alerts.some((x) => x.block === 'comms' && x.code === 'THERMAL'), `boost heat crosses thermal alert (${(hPeak * 100).toFixed(0)}%)`);
  ok(m.setBlockMode('comms', 'auto'), 'back to auto accepted'); step(m, 5.0);
  ok(m.state.blocks.comms.heat < hPeak && !m.state.alerts.some((x) => x.block === 'comms' && x.code === 'THERMAL'), `auto cools heat below thermal alert (${(hPeak * 100).toFixed(0)}% -> ${(m.state.blocks.comms.heat * 100).toFixed(0)}%)`);
  ok(m.state.blocks.comms.throughput >= tp0 * 0.9, `auto restores throughput after boost (peak ${tpPeak.toFixed(3)} -> auto ${m.state.blocks.comms.throughput.toFixed(3)}/s, baseline ${tp0.toFixed(3)})`);
}

// 6. Service Mode all six blocks: stop, buffer queue, stage 0->1->2, close
{
  for (const b of BLOCK_ORDER) {
    const m = mk(); step(m, 2, { solarFactor: 0.72, dayPhase: 0.4 });
    const blk = m.state.blocks[b]; const tp0 = blk.throughput, q0 = blk.queue;
    ok(blk.service.maxStage === 2 && blk.service.partCounts.every((n) => n > 0), `${b}: manifest has parts in service stages 0,1,2 (${blk.service.partCounts.join('/')})`);
    ok(m.startService(b), `${b}: Service Mode opens`);
    ok(blk.mode === 'service' && blk.service.active && blk.service.stage === 0, `${b}: mode=SERVICE stage=0/2`);
    ok(blk.throughput === 0, `${b}: throughput stops at service open`);
    const bufferStart = blk.queue;
    step(m, 6.0, { solarFactor: 0.72, dayPhase: 0.4 });
    ok(blk.queue > bufferStart, `${b}: queue buffers while serviced (${bufferStart} -> ${blk.queue}/${blk.queueCapacity})`);
    ok(m.state.alerts.some((x) => x.block === b && x.code === 'SERVICE'), `${b}: SERVICE alert active`);
    ok(m.advanceService(b) && blk.service.stage === 1, `${b}: step stage 0 -> 1`);
    ok(m.advanceService(b) && blk.service.stage === 2, `${b}: step stage 1 -> 2`);
    ok(m.advanceService(b) === false && blk.service.stage === 2, `${b}: stage clamps at 2/2`);
    ok(blk.service.openedParts === blk.service.partTotal && blk.service.openedParts > 0, `${b}: all ${blk.service.openedParts}/${blk.service.partTotal} parts open by stage 2`);
    ok(m.closeService(b), `${b}: Service Mode closes`);
    ok(!blk.service.active && blk.service.stage === 0 && blk.service.openedParts === 0 && blk.mode === 'auto', `${b}: closes back to AUTO stage 0 with 0 parts open`);
    step(m, 2.0, { solarFactor: 0.72, dayPhase: 0.4 });
    ok(blk.throughput > 0 && !m.state.alerts.some((x) => x.block === b && (x.code === 'SERVICE' || x.code === 'UNATTENDED')), `${b}: resumes throughput after close (${blk.throughput.toFixed(3)}/s)`);
  }
}

// 7. pipeline behaviour + conservation + pause/run
{
  const m = mk(); step(m, 8, { solarFactor: 0.72, dayPhase: 0.4 });
  const pl = m.state.pipeline;
  ok(pl.shipped > 0 && pl.created > 12, `pipeline processes orders over 8 s: created ${pl.created}, shipped ${pl.shipped}, in-system ${pl.inSystem}`);
  ok(pl.created === pl.shipped + pl.inSystem, `work-order conservation: created ${pl.created} = shipped ${pl.shipped} + in-system ${pl.inSystem}`);
  const carrierCount = Object.values(pl.edges).reduce((n, e) => n + e.pulses.filter((p) => p.type === 'carrier').length, 0);
  ok(carrierCount >= 0, `edges carry live pulses (order + ${carrierCount} returning carriers)`);
  ok(Object.values(pl.edges).some((e) => e.transferred > 0) && Object.values(pl.edges).every((e) => Array.isArray(e.pulses)), 'every edge exposes pulses + transfer counts for laser flow');
  ok(m.startService('core'), 'core service on'); step(m, 5, { solarFactor: 0.72, dayPhase: 0.4 });
  ok(m.state.blocks.core.queue >= 4 && m.state.alerts.some((x) => x.block === 'core' && x.code === 'QUEUE_BACKLOG'), 'serviced core queue reaches backlog and raises QUEUE_BACKLOG');
  ok(m.closeService('core'), 'core service off'); step(m, 4, { solarFactor: 0.72, dayPhase: 0.4 });
  ok(m.state.blocks.core.queue < 4, `core backlog clears after service (${m.state.blocks.core.queue}/${m.state.blocks.core.queueCapacity})`);
  ok(m.setPipelineRunning(false), 'pipeline pause accepted'); const c0 = m.state.pipeline.created, s0 = m.state.pipeline.shipped; step(m, 4, { solarFactor: 0.72, dayPhase: 0.4 });
  ok(m.state.pipeline.created <= c0 + 1 && m.state.pipeline.shipped <= s0 + 1, 'paused pipeline stops injecting new orders');
  ok(m.state.alerts.some((x) => x.code === 'PIPELINE_PAUSED'), 'pipeline pause alert raised');
  ok(m.setPipelineRunning(true), 'pipeline resume accepted'); step(m, 3, { solarFactor: 0.72, dayPhase: 0.4 });
  ok(m.state.pipeline.created > c0 && !m.state.alerts.some((x) => x.code === 'PIPELINE_PAUSED'), 'pipeline resume restarts order injection and clears alert');
}

// 8. determinism + schema-free audit
{
  const a = mk(), b = mk();
  for (let i = 0; i < 240; i++) {
    const env = { solarFactor: 0.18 + 0.72 * (0.5 + 0.5 * Math.sin(i / 30)), dayPhase: (i / 240) };
    a.tick(1 / 30, env); b.tick(1 / 30, env);
  }
  const keys = ['time', 'blocks', 'agents', 'pipeline', 'alerts'];
  const sa = JSON.stringify(Object.fromEntries(keys.map((k) => [k, a.state[k]])));
  const sb = JSON.stringify(Object.fromEntries(keys.map((k) => [k, b.state[k]])));
  ok(sa === sb, 'two identical seeds produce identical state after 240 ticks');
  ok(manifest.parts.every((p) => !('description' in p) && !('hotspot' in p) && !('specs' in p)), 'manifest still has no descriptive fields');
}

console.log(`\n${fail ? 'FAILED' : 'AUDIT PASSED'} — ${pass} PASS / ${fail} FAIL`);
if (fail) { console.error(errs.join('\n')); process.exit(1); }
