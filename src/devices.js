// FOUNDRY CITY — Phase C functional devices + per-block local Service Mode teardown.
//
// createCityDevices({ THREE, model, parts, reducedMotion }) -> { update(dt,t), dispose(), getServiceInfo(blockId), stats }
//
// * Every visual transform is derived from the pure city model (model.state.blocks[id].devices) and
//   the part's manifest `serviceStage`. Nothing is hand-animated outside the model's numbers.
// * `parts` is the array built by main.js (`state.villageParts`): { name, label, role, sector,
//   serviceStage, obj, original, explodeOffset, exploded, baseRotation? }.
// * At creation each part's stowed transform is captured (restPos/baseRot/baseScale). Dynamic
//   device motion is applied ON TOP of that base rotation/scale, and only while the part is stowed
//   (openAmt == 0) so service lifting is never fought by a running device animation.
// * Service Mode: parts with `serviceStage <= block.service.stage` lift to their manifest
//   `exploded` position (original + explodeOffset) while block.service.active; the rest stay put.
//   Opening eases with a ~0.35 s time constant (instant when reducedMotion). Closing is blocking-aware:
//   the device closes the highest open service stage first, then the next, exactly reversing the
//   staged opening order instead of dropping every stage at once through its neighbours.
// * No geometry is added; no materials are touched (main.js owns emissive pulse). dispose() restores
//   the captured base transforms and clears internal state.

import * as THREE_MOD from 'three';

const TAU = Math.PI * 2;
const DEFAULT_BLOCKS = ['core', 'power', 'comms', 'fab', 'depot', 'gate'];
const ZERO_DEV = Object.freeze({ conveyor: 0, press: 0, rotor: 0, dish: 0, crane: 0, weld: 0, gate: 0, pad: 0, beacon: 0 });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const dv = (e, key) => clamp(num(e.dev[key], 0), 0, 1.4);

function hashStr(s) {
  const str = String(s || '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function createCityDevices({ THREE, model, parts = [], reducedMotion = false } = {}) {
  const T = THREE || THREE_MOD;
  const list = [];
  const byBlock = new Map();
  const byName = new Map();
  let disposed = false;
  let lastT = 0;
  let animatedCount = 0;

  const vec3 = (v) => {
    if (!v) return null;
    if (Array.isArray(v)) return new T.Vector3(num(v[0]), num(v[1]), num(v[2]));
    if (Number.isFinite(v.x)) return new T.Vector3(num(v.x), num(v.y), num(v.z));
    return null;
  };
  const euler = (v) => {
    if (!v) return null;
    if (Array.isArray(v)) return new T.Euler(num(v[0]), num(v[1]), num(v[2]));
    if (Number.isFinite(v.x)) return new T.Euler(num(v.x), num(v.y), num(v.z));
    return null;
  };

  // ---- block ids (model blocks when available, else the six ring blocks) -------------------
  const blockSet = new Set(DEFAULT_BLOCKS);
  const mBlocks = model && model.state && model.state.blocks;
  if (mBlocks) for (const k of Object.keys(mBlocks)) if (k !== 'city') blockSet.add(k);
  const blockIds = [...blockSet];

  // ---- bindings: raw deltas in local (identity-rotation) part axes ---------------------------
  // A binding mutates tgt (ax,ay,az rotations / ox,oy,oz offsets / sx,sy,sz scale multipliers).
  // The caller gates everything by `amt` so service-open parts are never fought by device motion.
  function beaconPulse(p, e, tgt, key, amp, sway) {
    const b = dv(e, key);
    const speed = 3.2 + 2.4 * b;
    const pulse = 0.5 + 0.5 * Math.sin(e.t * speed + p.phase);
    const s = 1 + amp * b * pulse;
    tgt.sx *= s; tgt.sy *= s; tgt.sz *= s;
    if (sway) tgt.ay += Math.sin(e.t * 0.8 + p.phase) * sway * b;
  }

  const bindings = {
    coreSpin(p, e, tgt) {
      const r = dv(e, 'rotor');
      p.spin += e.dt * (0.45 + 1.25 * r);
      tgt.ay += p.spin;
      tgt.ax += Math.sin(e.t * 0.7 + p.phase) * 0.02 * r;
      tgt.az += Math.cos(e.t * 0.53 + p.phase) * 0.02 * r;
    },
    coreRings(p, e, tgt) {
      const r = dv(e, 'rotor');
      p.spin += e.dt * (0.5 + 1.3 * r);
      tgt.ay += p.spin * 1.4;
      tgt.ax += Math.sin(e.t * 0.9 + 0.5) * 0.05 * r;
      tgt.az += Math.cos(e.t * 0.62) * 0.04 * r;
    },
    turbine(p, e, tgt) {
      const r = dv(e, 'rotor');
      p.spin += e.dt * (1.0 + 5.2 * r);
      tgt.ax += p.spin; // casing cylinder runs along local X
      tgt.ay += Math.sin(e.t * 0.8 + p.phase) * 0.018 * r;
      tgt.az += Math.sin(e.t * 0.63 + p.phase) * 0.012 * r;
    },
    pump(p, e, tgt) {
      const r = dv(e, 'rotor');
      tgt.oy += Math.sin(e.t * 7.5) * 0.022 * r;
      tgt.ax += Math.sin(e.t * 3.1 + p.phase) * 0.03 * r;
      tgt.az += Math.cos(e.t * 2.6 + p.phase) * 0.02 * r;
    },
    valves(p, e, tgt) {
      const r = dv(e, 'rotor');
      tgt.ay += Math.sin(e.t * 1.4 + p.phase) * 0.14 * r;
      tgt.ax += Math.sin(e.t * 2.1 + 1) * 0.04 * r;
    },
    mainDish(p, e, tgt) {
      const s = dv(e, 'dish');
      tgt.ay += Math.sin(e.t * 0.4) * 0.45 * s;
      tgt.ax += Math.sin(e.t * 0.31 + 0.8) * 0.10 * s;
      tgt.az += Math.sin(e.t * 0.23 + 0.3) * 0.05 * s;
    },
    secondaryDish(p, e, tgt) {
      const s = dv(e, 'dish');
      tgt.ay += Math.sin(e.t * 0.55 + 1.4) * 0.40 * s;
      tgt.ax += Math.sin(e.t * 0.47 + 0.3) * 0.12 * s;
    },
    commsBeacon(p, e, tgt) {
      beaconPulse(p, e, tgt, 'beacon', 0.16, 0.2);
    },
    holoLens(p, e, tgt) {
      const s = dv(e, 'dish');
      const pulse = 0.5 + 0.5 * Math.sin(e.t * 2.2 + p.phase);
      const k = 1 + 0.07 * s * pulse;
      tgt.sx *= k; tgt.sy *= k; tgt.sz *= k;
      tgt.ay += Math.sin(e.t * 1.1) * 0.2 * s;
    },
    pressRam(p, e, tgt) {
      const pr = dv(e, 'press');
      const cyc = 0.5 - 0.5 * Math.cos(e.t * 2.3);
      tgt.oy += -0.34 * pr * cyc;
    },
    craneJib(p, e, tgt) {
      const c = dv(e, 'crane');
      tgt.ay += Math.sin(e.t * 0.6) * 0.6 * c;
      tgt.az += Math.sin(e.t * 0.6 + 0.9) * 0.03 * c;
    },
    weldArm(p, e, tgt) {
      const w = dv(e, 'weld');
      tgt.az += Math.sin(e.t * 2.0) * 0.24 * w;
      tgt.ax += Math.sin(e.t * 2.7 + 0.6) * 0.08 * w;
      tgt.ay += Math.sin(e.t * 0.9 + 0.4) * 0.06 * w;
    },
    conveyorBelt(p, e, tgt) {
      const c = dv(e, 'conveyor');
      tgt.oy += Math.sin(e.t * 11.0) * 0.006 * c;
      tgt.ox += Math.sin(e.t * 5.3) * 0.004 * c;
    },
    barrierArm(p, e, tgt) {
      // The arm extends along -X from a pivot at its base, so it hinges around local Z
      // (contract sketch said rotate.x; Z is the visible lift axis on this mesh).
      const g = dv(e, 'gate');
      tgt.az += -g * 1.08;
      tgt.ax += Math.sin(e.t * 1.2 + p.phase) * 0.02 * g;
    },
    gateLeaves(p, e, tgt) {
      const g = dv(e, 'gate');
      tgt.ay += g * 0.42 + Math.sin(e.t * 0.9 + p.phase) * 0.02 * g;
    },
    gateLamp(p, e, tgt) {
      const b = dv(e, 'beacon');
      tgt.ay += Math.sin(e.t * 1.3 + p.phase) * 0.32 * b;
      const pulse = 0.5 + 0.5 * Math.sin(e.t * (2.6 + 2.0 * b) + p.phase);
      const s = 1 + 0.05 * b * pulse;
      tgt.sx *= s; tgt.sy *= s; tgt.sz *= s;
    },
    dockClamps(p, e, tgt) {
      const pd = dv(e, 'pad');
      tgt.ay += Math.sin(e.t * 1.6 + p.phase) * 0.38 * pd;
      tgt.ax += Math.sin(e.t * 1.6 + p.phase + 1.2) * 0.05 * pd;
    },
    turntable(p, e, tgt) {
      const pd = dv(e, 'pad');
      p.spin += e.dt * (0.25 + 1.3 * pd);
      tgt.ay += p.spin;
    },
    transferArm(p, e, tgt) {
      const pd = dv(e, 'pad');
      tgt.ay += Math.sin(e.t * 0.9 + p.phase) * 0.5 * pd;
      tgt.az += Math.sin(e.t * 0.9 + 0.7 + p.phase) * 0.1 * pd;
    },
    depotBeacon(p, e, tgt) {
      beaconPulse(p, e, tgt, 'beacon', 0.16, 0.2);
    },
  };

  /** Match a part to a functional device binding by role/name (lowercased substrings). */
  function pickBinding(part) {
    const s = `${part.role || ''} ${part.name || ''}`.toLowerCase();
    if (/core_?rings/.test(s)) return bindings.coreRings;
    if (/bunker_core|(^|\s)core(\s|$)/.test(s) && !/rings|console|control/.test(s)) return bindings.coreSpin;
    if (/turbine/.test(s)) return bindings.turbine;
    if (/power_pump|(^|\s)pump/.test(s)) return bindings.pump;
    if (/valves/.test(s)) return bindings.valves;
    if (/main_dish/.test(s)) return bindings.mainDish;
    if (/secondary_dish/.test(s)) return bindings.secondaryDish;
    if (/comms_beacon/.test(s)) return bindings.commsBeacon;
    if (/holo_lens/.test(s)) return bindings.holoLens;
    if (/press_ram/.test(s)) return bindings.pressRam;
    if (/crane_jib/.test(s)) return bindings.craneJib;
    if (/weld_arm/.test(s)) return bindings.weldArm;
    if (/conveyor_belt/.test(s)) return bindings.conveyorBelt;
    if (/gate_lamp|(^|\s)lamp_[ab]/.test(s)) return bindings.gateLamp;
    if (/barrier_arm/.test(s)) return bindings.barrierArm;
    if (/gate_leaves/.test(s)) return bindings.gateLeaves;
    if (/dock_clamps/.test(s)) return bindings.dockClamps;
    if (/turntable/.test(s)) return bindings.turntable;
    if (/transfer_arm/.test(s)) return bindings.transferArm;
    if (/depot_beacon/.test(s)) return bindings.depotBeacon;
    return null;
  }

  // ---- capture parts -----------------------------------------------------------------------
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || !part.obj) continue;
    const sector = String(part.sector || part.sectorId || '').toLowerCase();
    if (!sector || sector === 'city' || !blockSet.has(sector)) continue;
    const obj = part.obj;

    const rest = obj.position.clone(); // stowed original at creation (service closed)
    let openPos = vec3(part.exploded);
    if (!openPos) {
      const off = vec3(part.explodeOffset);
      openPos = off ? rest.clone().add(off) : rest.clone();
    }
    const baseRot = euler(part.baseRotation) || obj.rotation.clone();
    const baseScale = obj.scale.clone();
    const stageRaw = part.serviceStage ?? part.meta?.serviceStage ?? part.stage ?? 0;
    const stage = clamp(Math.round(num(stageRaw, 0)), 0, 2);
    const binding = pickBinding(part);

    const rec = {
      name: part.name || obj.name || '',
      sector,
      stage,
      obj,
      rest,
      openPos,
      baseRot: { x: baseRot.x, y: baseRot.y, z: baseRot.z },
      baseScale,
      binding,
      phase: (hashStr(part.name || part.role || '') % 628) / 100,
      open: 0,
      spin: 0,
      baseKey: stage,
    };
    list.push(rec);
    if (!byBlock.has(sector)) byBlock.set(sector, []);
    byBlock.get(sector).push(rec);
    byName.set(rec.name, rec);
    if (binding) animatedCount += 1;
  }

  // Blocking-aware close order: when Service Mode stops, close one service stage at a time,
  // highest stage first, so each closing path mirrors its collision-audited opening path.
  const closingStage = new Map();

  const stats = {
    parts: list.length,
    animated: animatedCount,
    blocks: blockIds.slice(),
    serviceBlocks: {},
  };

  // ---- service info -------------------------------------------------------------------------
  function serviceInfo(blockId, blocksState) {
    const bs = (blocksState || (model && model.state && model.state.blocks) || {})[blockId] || {};
    const svc = bs.service || {};
    const active = !!svc.active;
    const stage = clamp(Math.round(num(svc.stage, 0)), 0, 9);
    const maxStage = Math.round(num(svc.maxStage, 2));
    const arr = byBlock.get(blockId) || [];
    let targetParts = 0;
    let targetOpen = 0;
    let openedParts = 0;
    for (const p of arr) {
      if (p.open >= 0.5) openedParts += 1;
      if (active && p.stage <= stage) {
        targetParts += 1;
        if (p.open >= 0.98) targetOpen += 1;
      }
    }
    const ready = active
      ? (targetParts > 0 && targetOpen === targetParts)
      : arr.every((p) => p.open <= 0.02);
    return { active, stage, maxStage, openedParts, targetParts, totalParts: arr.length, ready };
  }

  function refreshStats(blocksState) {
    stats.parts = list.length;
    stats.animated = animatedCount;
    for (const id of blockIds) stats.serviceBlocks[id] = serviceInfo(id, blocksState);
    return stats;
  }
  refreshStats(null);

  // ---- per-frame update ---------------------------------------------------------------------
  const env = { dt: 0, t: 0, dev: ZERO_DEV, block: null };
  const tgt = { ax: 0, ay: 0, az: 0, ox: 0, oy: 0, oz: 0, sx: 1, sy: 1, sz: 1 };

  function update(dt, t) {
    if (disposed) return stats;
    const step = clamp(num(dt, 0), 0, 0.1);
    lastT = Number.isFinite(t) ? t : lastT + step;
    const blocksState = (model && model.state && model.state.blocks) || {};

    // Resolve per-part target open state for this frame. Active Service Mode follows the model's
    // stage exactly; an inactive block closes its open stages in reverse order (stage 2 → 1 → 0).
    const targets = new Map();
    for (const id of blockIds) {
      const bs = blocksState[id] || {};
      const svc = bs.service || {};
      const active = !!svc.active;
      const arr = byBlock.get(id) || [];
      if (active) {
        closingStage.delete(id);
        const stage = Math.round(num(svc.stage, 0));
        for (const p of arr) targets.set(p, p.stage <= stage ? 1 : 0);
        continue;
      }
      let st = closingStage.has(id) ? closingStage.get(id) : null;
      if (st == null) {
        const open = arr.filter((p) => p.open > 0.0005);
        if (!open.length) {
          for (const p of arr) targets.set(p, 0);
          continue;
        }
        st = open.reduce((m, p) => Math.max(m, p.stage), 0);
        closingStage.set(id, st);
      }
      for (const p of arr) targets.set(p, p.stage < st ? 1 : 0);
    }

    for (const p of list) {
      const blk = blocksState[p.sector] || null;
      const targetOpen = targets.get(p) ?? 0;

      // exponential ease toward the service target (~0.35 s time constant)
      if (reducedMotion) {
        p.open = targetOpen;
      } else if (p.open !== targetOpen) {
        const k = 1 - Math.exp(-step / 0.35);
        p.open += (targetOpen - p.open) * k;
        if (Math.abs(targetOpen - p.open) < 0.0015) p.open = targetOpen;
        p.open = clamp(p.open, 0, 1);
      }
      const o = p.open;

      tgt.ax = 0; tgt.ay = 0; tgt.az = 0;
      tgt.ox = 0; tgt.oy = 0; tgt.oz = 0;
      tgt.sx = 1; tgt.sy = 1; tgt.sz = 1;

      const amt = reducedMotion ? 0 : 1 - o; // device motion only while stowed
      if (p.binding && amt > 0.0001 && step > 0) {
        env.dt = step;
        env.t = lastT;
        env.dev = (blk && blk.devices) || ZERO_DEV;
        env.block = blk;
        p.binding(p, env, tgt);
      }

      // service position: stowed original → manifest exploded position
      const x = p.rest.x + (p.openPos.x - p.rest.x) * o;
      const y = p.rest.y + (p.openPos.y - p.rest.y) * o;
      const z = p.rest.z + (p.openPos.z - p.rest.z) * o;

      // device deltas on top of the base transform, gated by amt
      p.obj.position.set(
        x + tgt.ox * amt,
        y + tgt.oy * amt,
        z + tgt.oz * amt,
      );
      p.obj.rotation.set(
        p.baseRot.x + tgt.ax * amt,
        p.baseRot.y + tgt.ay * amt,
        p.baseRot.z + tgt.az * amt,
      );
      p.obj.scale.set(
        p.baseScale.x * (1 + (tgt.sx - 1) * amt),
        p.baseScale.y * (1 + (tgt.sy - 1) * amt),
        p.baseScale.z * (1 + (tgt.sz - 1) * amt),
      );
    }

    // Once every part of the current closing stage has settled, release the next lower stage.
    for (const [id, st] of closingStage) {
      const group = (byBlock.get(id) || []).filter((p) => p.stage === st);
      if (group.length && group.every((p) => p.open <= 0.012)) {
        for (const p of group) p.open = 0;
        if (st <= 0) closingStage.delete(id);
        else closingStage.set(id, st - 1);
      }
    }

    refreshStats(blocksState);
    return stats;
  }

  function getServiceInfo(blockId) {
    const blocksState = (model && model.state && model.state.blocks) || null;
    return serviceInfo(blockId, blocksState);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const p of list) {
      p.obj.position.copy(p.rest);
      p.obj.rotation.set(p.baseRot.x, p.baseRot.y, p.baseRot.z);
      p.obj.scale.copy(p.baseScale);
      p.open = 0;
    }
    list.length = 0;
    byBlock.clear();
    byName.clear();
    stats.parts = 0;
    stats.animated = 0;
    stats.serviceBlocks = {};
  }

  return {
    update,
    dispose,
    getServiceInfo,
    stats,
    // read-only inspection helpers (not part of the required contract, handy for probes/tests)
    _parts: list,
    _byName: byName,
  };
}

export const DEVICE_BLOCKS = DEFAULT_BLOCKS;
export default createCityDevices;
