// Foundry City — one true city model (Phase C).
// Pure deterministic simulation: blocks, operators, pipeline work orders, solar->Power coupling,
// modes, Service Mode stages, alerts and events. No Three.js / DOM dependency.
// Every HUD / sky-board / inspection number and every visual device/agent state reads this state.

export const BLOCK_ORDER = ['fab', 'power', 'core', 'comms', 'depot', 'gate'];
export const RING_ORDER = ['gate', 'depot', 'comms', 'core', 'power', 'fab'];
export const EDGE_DEFS = [
  { id: 'fab_power', from: 'fab', to: 'power' },
  { id: 'power_core', from: 'power', to: 'core' },
  { id: 'core_comms', from: 'core', to: 'comms' },
  { id: 'comms_depot', from: 'comms', to: 'depot' },
  { id: 'depot_gate', from: 'depot', to: 'gate' },
  { id: 'gate_fab', from: 'gate', to: 'fab' },
];
export const TASK_LABELS = {
  fab: ['Conveyor feed', 'Press cycle', 'Weld arm pass', 'Crate audit'],
  power: ['Coolant pump purge', 'Turbine sync', 'Cell charge', 'Substation check'],
  core: ['Core console check', 'Containment ring scan', 'Hatch interlock', 'Power cell inspection'],
  comms: ['Uplink sync', 'Dish slew', 'Relay check', 'Beacon align'],
  depot: ['Drone pad load', 'Cargo clamp', 'Transfer arm move', 'Pallet audit'],
  gate: ['Gate seal check', 'Barrier cycle', 'Watch sweep', 'Hatch link'],
};
const BASE_RATE = { fab: 1.05, power: 0.9, core: 0.82, comms: 0.95, depot: 1.0, gate: 0.92 };
const BASE_POWER_DRAW = { fab: 34, power: 12, core: 46, comms: 22, depot: 18, gate: 14 };
const SERVICE_ORDER = ['core', 'power', 'comms', 'fab', 'depot', 'gate'];
const QUEUE_CAP = 8;
const TRAVEL_TIME = 3.0;       // operator crossing ring/bridges (~s)
const EDGE_TRAVEL = 1.2;       // work-order laser transfer (~s)
const INJECT_RATE = 0.5;       // new work orders entering Fab per second when running
const HEAT_BOOST = 0.30;       // +/s in boost
const HEAT_COOL = 0.09;        // -/s outside boost
const HEAT_WARN = 0.82;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round = (v, n = 3) => Math.round(v * 10 ** n) / 10 ** n;

function fmtTask(sector, index) {
  const arr = TASK_LABELS[sector] || ['Task'];
  return arr[index % arr.length];
}

export function createCityModel({ manifest = {}, crew = [], seed = 5 } = {}) {
  const sectors = Array.isArray(manifest.sectors) ? manifest.sectors : [];
  const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
  const crews = Array.isArray(crew) ? crew : [];
  const sectorsById = Object.fromEntries(sectors.map((s) => [s.id, s]));
  const partsBySector = {};
  for (const p of parts) (partsBySector[p.sector] ||= []).push(p);

  let simTime = 0;
  let eventSeq = 0;
  let alertSeq = 0;
  let orderSeq = 1;
  let edgeSeq = 0;
  let injectAcc = 0;
  const alertFirstSeen = new Map();
  const alertState = new Map();

  const state = {
    seed,
    time: 0,
    blocks: {},
    agents: {},
    pipeline: {
      running: true,
      edges: {},
      queues: {},
      created: 0,
      shipped: 0,
      inSystem: 0,
      orderSeq: 0,
    },
    alerts: [],
    events: [],
    world: { solarFactor: 0.8, dayPhase: 0.25, time: 0 },
  };

  // ---- blocks / agents initial state ---------------------------------------------------------
  const ownerBySector = {};
  for (const b of BLOCK_ORDER) {
    const s = sectorsById[b] || {};
    const ownerAgent = s.owner_agent || null;
    const secParts = partsBySector[b] || [];
    const maxServiceStage = secParts.reduce((m, p) => Math.max(m, Number(p.serviceStage) || 0), 0) || 2;
    const stageCounts = [0, 1, 2].map((st) => secParts.filter((p) => (Number(p.serviceStage) || 0) === st).length);
    state.blocks[b] = {
      id: b,
      label: s.label || b,
      ownerAgent,
      center: Array.isArray(s.center) ? s.center.slice() : [0, 0, 0],
      radius: s.radius || 4,
      mode: 'auto',
      prevMode: 'auto',
      service: {
        active: false, stage: 0, maxStage: maxServiceStage,
        stages: [0, 1, 2].slice(0, maxServiceStage + 1),
        partCounts: stageCounts, partTotal: secParts.length, openedParts: 0,
      },
      agents: [],
      agentPresent: false,
      workingAgents: 0,
      queue: 2, queueCapacity: QUEUE_CAP, work: 0,
      baseRate: BASE_RATE[b] || 0.9,
      throughput: 0, modeFactor: 1, presenceFactor: 1, thermalFactor: 1,
      solarFactor: 0, powerGen: 0, powerDraw: BASE_POWER_DRAW[b] || 20,
      heat: 0.24, health: 100,
      status: 'STANDBY',
      devices: { conveyor: 0, press: 0, rotor: 0, dish: 0, crane: 0, weld: 0, gate: 0, pad: 0, beacon: 0 },
      task: { index: 0, label: fmtTask(b, 0), progress: 0 },
      completed: 0,
      alerts: [],
    };
    state.pipeline.queues[b] = 2;
  }
  for (const c of crews) {
    const id = c.id || c.crewDef?.id;
    const name = c.name || c.crewDef?.name || id;
    const role = c.role || c.crewDef?.role || 'Operator';
    const homeBlock = BLOCK_ORDER.find((b) => state.blocks[b].ownerAgent === id) || null;
    if (!id || !homeBlock) continue;
    state.agents[id] = {
      id, name, role, homeBlock, block: homeBlock,
      status: 'working', task: fmtTask(homeBlock, 0), progress: 0,
      held: false, dispatchedTo: null, fromBlock: null, travel: 0,
    };
    ownerBySector[homeBlock] = id;
  }
  // every block must have its owner even if crew list is unusual
  for (const b of BLOCK_ORDER) {
    if (!state.blocks[b].ownerAgent || !state.agents[state.blocks[b].ownerAgent]) {
      const id = state.blocks[b].ownerAgent || b;
      if (!state.agents[id]) {
        state.agents[id] = {
          id, name: id, role: 'Operator', homeBlock: b, block: b, status: 'working',
          task: fmtTask(b, 0), progress: 0, held: false, dispatchedTo: null, fromBlock: null, travel: 0,
        };
      }
      ownerBySector[b] = id;
    }
  }
  // seed pipeline: 2 orders waiting in every block + returned carriers edge
  for (const e of EDGE_DEFS) {
    state.pipeline.edges[e.id] = {
      id: e.id, from: e.from, to: e.to, pulses: [], rate: 0, queue: 0, blocked: false, transferred: 0,
    };
  }
  state.pipeline.created = BLOCK_ORDER.length * 2;
  state.pipeline.orderSeq = state.pipeline.created;
  for (const b of BLOCK_ORDER) state.pipeline.queues[b] = 2;
  for (const [b, blk] of Object.entries(state.blocks)) blk.queue = state.pipeline.queues[b];

  function logEvent(type, text, { block = null, agent = null, edge = null, severity = 'info' } = {}) {
    eventSeq += 1;
    state.events.unshift({ seq: eventSeq, t: round(simTime, 2), type, text, block, agent, edge, severity });
    if (state.events.length > 48) state.events.length = 48;
  }

  function outEdge(block) {
    const def = EDGE_DEFS.find((e) => e.from === block);
    return def ? state.pipeline.edges[def.id] : null;
  }
  function inEdge(block) {
    const def = EDGE_DEFS.find((e) => e.to === block);
    return def ? state.pipeline.edges[def.id] : null;
  }
  function currentAgents(block) {
    return Object.values(state.agents).filter((a) => a.block === block && a.status !== 'dispatching');
  }
  function ownerPresent(block) {
    const owner = state.blocks[block].ownerAgent;
    return !!state.agents[owner] && state.agents[owner].block === block && state.agents[owner].status !== 'dispatching';
  }

  function refreshPresence() {
    for (const b of BLOCK_ORDER) {
      const blk = state.blocks[b];
      const here = currentAgents(b);
      blk.agents = here.map((a) => a.id);
      const workers = here.filter((a) => !a.held && !blk.service.active);
      blk.workingAgents = workers.length;
      blk.agentPresent = here.some((a) => !a.held);
      blk.presenceFactor = workers.length === 0 ? 0.35 : workers.length === 1 ? 1.0 : 1.15;
      if (!blk.service.active) blk.status = blk.mode === 'boost' ? 'BOOST' : blk.mode === 'standby' ? 'STANDBY' : (workers.length ? 'ACTIVE' : 'UNATTENDED');
      else blk.status = `SERVICE ${blk.service.stage}/${blk.service.maxStage}`;
    }
  }

  function updateAlerts() {
    const wanted = new Map();
    const add = (block, code, severity, message) => wanted.set(`${block || 'city'}:${code}`, { block, code, severity, message });
    const pl = state.pipeline;
    for (const b of BLOCK_ORDER) {
      const blk = state.blocks[b];
      const here = currentAgents(b);
      const heldHere = here.some((a) => a.held);
      if (blk.service.active) add(b, 'SERVICE', 'warn', `${blk.label}: Service Mode stage ${blk.service.stage}/${blk.service.maxStage} — throughput stopped, queue buffering`);
      if (blk.workingAgents === 0) {
        if (heldHere && !blk.service.active) add(b, 'OPERATOR_HOLD', 'warn', `${blk.label}: operator on HOLD — block running at 35%`);
        if (!heldHere) add(b, 'UNATTENDED', 'warn', `${blk.label}: no operator on station — block running at 35%`);
      }
      if (blk.heat >= HEAT_WARN) add(b, 'THERMAL', 'crit', `${blk.label}: thermal load ${Math.round(blk.heat * 100)}% — reduce boost / cool down`);
      if (blk.queue >= 4) add(b, 'QUEUE_BACKLOG', 'warn', `${blk.label}: queue ${blk.queue}/${blk.queueCapacity} — downstream bottleneck`);
      if (blk.mode === 'standby') add(b, 'STANDBY', 'info', `${blk.label}: standby mode — throughput 15%`);
      if (b === 'power' && state.world.solarFactor < 0.3) add(b, 'SOLAR_LOW', 'info', `Power block: solar input ${Math.round(state.world.solarFactor * 100)}% — generation reduced`);
    }
    if (!pl.running) add(null, 'PIPELINE_PAUSED', 'info', 'Pipeline paused — work orders hold at current stage');
    const prevKeys = new Set(alertState.keys());
    const now = [];
    for (const [key, a] of wanted) {
      if (!prevKeys.has(key)) {
        alertSeq += 1;
        a.id = `al_${alertSeq}`;
        a.since = round(simTime, 2);
        logEvent('alert', a.message, { block: a.block, severity: a.severity });
      } else a.id = alertState.get(key).id, a.since = alertState.get(key).since;
      now.push(a);
    }
    for (const key of prevKeys) if (!wanted.has(key)) {
      const old = alertState.get(key);
      logEvent('clear', `${old.block ? state.blocks[old.block].label + ': ' : ''}${old.code} cleared`, { block: old.block });
    }
    alertState.clear();
    for (const a of now) alertState.set(`${a.block || 'city'}:${a.code}`, a);
    state.alerts = now;
    for (const b of BLOCK_ORDER) state.blocks[b].alerts = now.filter((a) => a.block === b).map((a) => a.code);
  }

  function refreshDerived(dt = 0) {
    refreshPresence();
    const solar = clamp(Number(state.world.solarFactor) || 0, 0.18, 1);
    state.blocks.power.solarFactor = solar;
    for (const b of BLOCK_ORDER) {
      const blk = state.blocks[b];
      blk.service.active = !!blk.service.active;
      blk.service.openedParts = blk.service.active ? (blk.service.partCounts || [0, 0, 0]).slice(0, blk.service.stage + 1).reduce((a, n) => a + n, 0) : 0;
      blk.modeFactor = blk.service.active ? 0 : blk.mode === 'boost' ? 1.35 : blk.mode === 'standby' ? 0.15 : 1;
      const solarEff = b === 'power' ? 0.35 + 0.65 * solar : 1;
      blk.solarFactor = b === 'power' ? solar : blk.solarFactor || 0;
      blk.powerGen = b === 'power' ? round(150 * (0.25 + 0.75 * solar), 1) : 0;
      blk.powerDraw = round((BASE_POWER_DRAW[b] || 20) * (blk.mode === 'boost' ? 1.4 : blk.mode === 'standby' ? 0.6 : 1) * (blk.service.active ? 0.25 : 1), 1);
      // heat: boost heats, other modes cool; service stops heating too
      if (blk.mode === 'boost' && !blk.service.active) blk.heat += HEAT_BOOST * dt;
      else blk.heat -= HEAT_COOL * dt * (blk.service.active ? 0.5 : 1);
      blk.heat = clamp(blk.heat, 0.12, 1.25);
      const thermal = clamp(1.12 - Math.max(0, blk.heat - 0.62) * 0.75, 0.55, 1);
      blk.thermalFactor = thermal;
      blk.throughput = blk.service.active ? 0 : blk.baseRate * blk.modeFactor * blk.presenceFactor * solarEff * thermal;
      blk.health = clamp(100 - Math.max(0, blk.heat - 0.5) * 60 - (blk.workingAgents === 0 ? 15 : 0), 0, 100);
      const norm = clamp(blk.throughput / blk.baseRate, 0, 1.6);
      const d = blk.devices;
      d.rotor = clamp(norm, 0, 1.3);
      d.conveyor = b === 'fab' ? clamp(norm, 0, 1.3) : d.conveyor;
      d.press = clamp(blk.work % 1, 0, 1);
      d.crane = clamp(norm, 0, 1.2);
      d.weld = clamp((blk.task.index % 4 === 2 ? 1 : 0.35) * norm, 0, 1.2);
      d.dish = clamp(0.15 + norm * 0.95, 0, 1.2);
      d.gate = clamp(blk.service.active ? 0 : 0.2 + norm * 0.7, 0, 1.1);
      d.pad = clamp(blk.service.active ? 0.12 : 0.25 + norm * 0.75, 0, 1.1);
      d.beacon = blk.alerts?.includes('THERMAL') || blk.heat >= HEAT_WARN ? 1 : (blk.workingAgents === 0 ? 0.85 : 0.35);
      // tasks advance when the block is actually working
      if (dt > 0 && blk.throughput > 0 && blk.workingAgents > 0) {
        blk.task.progress += dt * (0.22 + blk.throughput * 0.32);
        while (blk.task.progress >= 1) {
          blk.task.progress -= 1;
          blk.task.index = (blk.task.index + 1) % (TASK_LABELS[b] || ['Task']).length;
        }
      }
      blk.task.label = fmtTask(b, blk.task.index);
    }
    // agent-facing status/task copy (read-only views read these)
    for (const agent of Object.values(state.agents)) {
      const blk = state.blocks[agent.block];
      if (!blk) continue;
      if (agent.status === 'dispatching') {
        agent.task = `Dispatching → ${state.blocks[agent.dispatchedTo]?.label || agent.dispatchedTo}`;
        agent.progress = clamp(agent.travel, 0, 1);
      } else if (agent.held) {
        agent.task = 'HOLD';
        agent.progress = 0;
      } else if (blk.service.active) {
        agent.status = 'service';
        agent.task = `Service safe line · stage ${blk.service.stage}/${blk.service.maxStage}`;
        agent.progress = 0;
      } else {
        agent.status = 'working';
        agent.task = blk.task.label;
        agent.progress = round(blk.task.progress, 3);
      }
    }
    updateAlerts();
  }

  function transferPulse(edge, pulse) {
    const target = state.blocks[edge.to];
    if (pulse.type === 'carrier') {
      logEvent('transfer', `Empty carrier Gate → Fab returned`, { edge: edge.id, block: 'fab' });
      return true;
    }
    if (target.queue >= target.queueCapacity) return false;
    target.queue += 1;
    state.pipeline.queues[edge.to] = target.queue;
    logEvent('transfer', `Work order #${pulse.orderId} arrived ${target.label}`, { edge: edge.id, block: edge.to });
    return true;
  }

  function tickPipeline(dt) {
    const pl = state.pipeline;
    if (pl.running) {
      // new orders enter Fab while running
      const fab = state.blocks.fab;
      injectAcc += dt * INJECT_RATE;
      while (injectAcc >= 1 && fab.queue < fab.queueCapacity) {
        injectAcc -= 1;
        orderSeq += 1;
        fab.queue += 1; pl.created += 1;
        logEvent('order', `Work order #${orderSeq} entered Fab Works`, { block: 'fab' });
      }
      if (fab.queue >= fab.queueCapacity) injectAcc = Math.min(injectAcc, 0.99);
    }
    // advance in-flight pulses (transfers continue to land even if paused)
    for (const def of EDGE_DEFS) {
      const edge = pl.edges[def.id];
      let rate = 0;
      for (let i = edge.pulses.length - 1; i >= 0; i--) {
        const p = edge.pulses[i];
        p.progress += dt / (EDGE_TRAVEL * (edge.from === 'gate' ? 1.25 : 1));
        if (p.progress >= 1) {
          if (transferPulse(edge, p)) {
            edge.transferred += 1;
            edge.pulses.splice(i, 1);
          } else p.progress = 0.995;
        }
      }
      edge.rate = round(edge.pulses.length / EDGE_TRAVEL, 2);
      edge.queue = state.blocks[edge.to].queue;
      edge.blocked = state.blocks[edge.to].queue >= state.blocks[edge.to].queueCapacity;
      if (edge.rate > 1.2) rate = 1.2;
    }
    // process one stage per block
    for (const b of BLOCK_ORDER) {
      const blk = state.blocks[b];
      if (blk.throughput <= 0) continue;
      if (blk.work <= 0) {
        if (blk.queue > 0) { blk.queue -= 1; blk.work = 0.0001; }
        else continue;
      }
      blk.work += dt * blk.throughput;
      if (blk.work >= 1) {
        const doneWork = blk.work;
        blk.work = 0;
        blk.completed += 1;
        if (b === 'gate') {
          pl.shipped += 1;
          logEvent('shipped', `Work order shipped through Gate & Watch`, { block: 'gate', severity: 'info' });
          // empty carrier returns to Fab (not an order)
          const back = pl.edges.gate_fab;
          if (back.pulses.length < 12) { edgeSeq += 1; back.pulses.push({ id: edgeSeq, type: 'carrier', progress: 0 }); }
        } else {
          const edge = outEdge(b);
          if (edge && edge.pulses.length < 16) {
            edgeSeq += 1;
            edge.pulses.push({ id: edgeSeq, orderId: orderSeq, type: 'order', progress: 0 });
            logEvent('transfer', `${blk.label}: work order → ${state.blocks[edge.to].label}`, { edge: edge.id, block: b });
          } else {
            // edge congested: hold the item in the block (backpressure)
            blk.queue = Math.min(blk.queueCapacity, blk.queue + 1);
          }
        }
        void doneWork;
      }
    }
    state.pipeline.queues = Object.fromEntries(BLOCK_ORDER.map((b) => [b, state.blocks[b].queue]));
    state.pipeline.inSystem = BLOCK_ORDER.reduce((n, b) => n + state.blocks[b].queue + (state.blocks[b].work > 0 ? 1 : 0), 0)
      + EDGE_DEFS.reduce((n, e) => n + pl.edges[e.id].pulses.filter((p) => p.type !== 'carrier').length, 0);
    state.pipeline.orderSeq = orderSeq;
  }

  function tick(dt, env = {}) {
    dt = clamp(Number(dt) || 0, 0, 0.25);
    if (dt <= 0) { refreshDerived(0); return state; }
    simTime += dt;
    state.time = round(simTime, 2);
    state.world.time = state.time;
    if (Number.isFinite(env.solarFactor)) state.world.solarFactor = clamp(env.solarFactor, 0.18, 1);
    if (Number.isFinite(env.dayPhase)) state.world.dayPhase = env.dayPhase;
    // dispatching travel
    for (const agent of Object.values(state.agents)) {
      if (agent.status !== 'dispatching') continue;
      agent.travel = clamp(agent.travel + dt / TRAVEL_TIME, 0, 1);
      if (agent.travel >= 1) {
        agent.status = 'working';
        agent.travel = 1;
        agent.dispatchedTo = null;
        logEvent('dispatch-arrived', `${agent.name} arrived at ${state.blocks[agent.block].label}`, { block: agent.block, agent: agent.id });
      }
    }
    refreshDerived(dt);
    tickPipeline(dt);
    refreshPresence();
    for (const b of BLOCK_ORDER) state.blocks[b].queue = state.pipeline.queues[b] ?? state.blocks[b].queue;
    updateAlerts();
    return state;
  }

  // ---- management actions -------------------------------------------------------------------
  function holdAgent(id) {
    const a = state.agents[id]; if (!a || a.status === 'dispatching' || a.held) return false;
    a.held = true; a.status = 'held';
    logEvent('hold', `${a.name} placed on HOLD`, { block: a.block, agent: id, severity: 'warn' });
    refreshDerived(0); return true;
  }
  function resumeAgent(id) {
    const a = state.agents[id]; if (!a || !a.held) return false;
    a.held = false; a.status = 'working';
    logEvent('resume', `${a.name} resumed`, { block: a.block, agent: id });
    refreshDerived(0); return true;
  }
  function dispatchAgent(id, targetBlock) {
    const a = state.agents[id]; if (!a || !state.blocks[targetBlock]) return false;
    if (a.held) return false;
    if (a.block === targetBlock && a.status !== 'dispatching') return false;
    const from = a.block;
    a.fromBlock = from; a.block = targetBlock; a.dispatchedTo = targetBlock;
    a.status = 'dispatching'; a.travel = 0; a.held = false;
    logEvent('dispatch', `${a.name} dispatched ${state.blocks[from].label} → ${state.blocks[targetBlock].label}`, { block: from, agent: id });
    refreshDerived(0); return true;
  }
  function recallAgent(id) {
    const a = state.agents[id]; if (!a) return false;
    if (a.block === a.homeBlock && a.status !== 'dispatching') return false;
    return dispatchAgent(id, a.homeBlock);
  }
  function setBlockMode(id, mode) {
    const blk = state.blocks[id]; if (!blk) return false;
    if (!['auto', 'boost', 'standby'].includes(mode)) return false;
    if (blk.service.active) return false;
    if (blk.mode === mode) return true;
    blk.mode = mode; blk.prevMode = mode;
    logEvent('mode', `${blk.label}: mode ${mode.toUpperCase()}`, { block: id });
    refreshDerived(0); return true;
  }
  function startService(id) {
    const blk = state.blocks[id]; if (!blk || blk.service.active) return false;
    blk.prevMode = blk.mode === 'service' ? 'auto' : blk.mode;
    blk.mode = 'service';
    blk.service.active = true; blk.service.stage = 0;
    logEvent('service', `${blk.label}: Service Mode opened (stage 0/${blk.service.maxStage})`, { block: id, severity: 'warn' });
    refreshDerived(0); return true;
  }
  function advanceService(id) {
    const blk = state.blocks[id]; if (!blk || !blk.service.active) return false;
    if (blk.service.stage >= blk.service.maxStage) return false;
    blk.service.stage += 1;
    logEvent('service', `${blk.label}: Service Mode stage ${blk.service.stage}/${blk.service.maxStage}`, { block: id });
    refreshDerived(0); return true;
  }
  function closeService(id) {
    const blk = state.blocks[id]; if (!blk || !blk.service.active) return false;
    blk.service.active = false; blk.service.stage = 0;
    blk.mode = blk.prevMode && blk.prevMode !== 'service' ? blk.prevMode : 'auto';
    logEvent('service', `${blk.label}: Service Mode closed — back to ${blk.mode.toUpperCase()}`, { block: id });
    refreshDerived(0); return true;
  }
  function setPipelineRunning(run) {
    const r = !!run; if (state.pipeline.running === r) return true;
    state.pipeline.running = r;
    logEvent('pipeline', r ? 'Pipeline running' : 'Pipeline paused', { severity: r ? 'info' : 'warn' });
    updateAlerts(); return true;
  }
  function reset() {
    // not used by UI; audit-only convenience
    return createCityModel({ manifest, crew: crews, seed });
  }
  function getBlock(id) { return state.blocks[id] || null; }
  function getAgent(id) { return state.agents[id] || null; }
  function getAlerts(block = null) { return block ? state.alerts.filter((a) => a.block === block) : state.alerts.slice(); }
  function getEvents(limit = 24) { return state.events.slice(0, limit); }
  function getSnapshot() {
    return JSON.parse(JSON.stringify({
      time: state.time, world: state.world, blocks: state.blocks, agents: state.agents,
      pipeline: state.pipeline, alerts: state.alerts, events: state.events.slice(0, 12),
    }));
  }

  // initial derived values (no dt)
  refreshDerived(0);
  logEvent('boot', 'City model started · six blocks online · pipeline steady state');
  refreshDerived(0);

  return {
    state, seed,
    tick, getSnapshot, getBlock, getAgent, getAlerts, getEvents,
    holdAgent, resumeAgent, dispatchAgent, recallAgent, setBlockMode,
    startService, advanceService, closeService, setPipelineRunning, reset,
    constants: { BLOCK_ORDER, RING_ORDER, EDGE_DEFS, TASK_LABELS, QUEUE_CAP, TRAVEL_TIME, EDGE_TRAVEL, INJECT_RATE, HEAT_WARN },
  };
}

export default createCityModel;
