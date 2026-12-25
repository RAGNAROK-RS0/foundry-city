#!/usr/bin/env node
// FOUNDRY CITY — blocking-aware Service Mode staging audit.
//
// Samples every opening stage t = 0..1 (part path = original + explodeOffset * t, with earlier
// service stages already exploded and later stages still stowed) and fails on any new
// part-through-part or part-through-static triangle penetration. Rest-state contacts are
// the assembly's designed seats and are baselined; only NEW intersections along a service
// path count. Closing is audited explicitly too: devices.js closes the highest open service stage
// first (reverse order), and each close sweep is sampled independently at t=0..1.
//
// Usage: node scripts/audit-stage.mjs [--manifest path] [--glb path] [--samples N]
// Exit 0 = clean, 1 = collision(s) found.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argValue = (flag, fallback) => { const i = argv.indexOf(flag); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const manifestPath = resolve(ROOT, argValue('--manifest', 'public/models/foundry-city-parts-manifest.json'));
const glbPath = resolve(ROOT, argValue('--glb', 'public/models/foundry-city.glb'));
const SAMPLES = Math.max(5, Math.min(201, Number(argValue('--samples', '41')) | 0 || 41));
const EPS = 0.004; // metres of penetration needed to count as an intersection (not a surface touch)
const require = createRequire(resolve(ROOT, 'package.json'));
const draco3d = require('draco3d');
const mod = await draco3d.createDecoderModule({});
const glb = readFileSync(glbPath);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const jsonLen = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
const binStart = 20 + jsonLen + 8;
const decoder = new mod.Decoder();

function decodePrim(pr) {
  const ext = pr.extensions?.KHR_draco_mesh_compression;
  if (!ext) throw new Error('primitive has no KHR_draco_mesh_compression');
  const bv = gltf.bufferViews[ext.bufferView];
  const data = new Int8Array(glb.buffer, glb.byteOffset + binStart + bv.byteOffset, bv.byteLength);
  const buf = new mod.DecoderBuffer(); buf.Init(data, data.byteLength);
  const geo = new mod.Mesh(); const st = decoder.DecodeBufferToMesh(buf, geo);
  if (!st.ok()) throw new Error(st.error_msg());
  const nf = geo.num_faces(), np = geo.num_points();
  const attr = decoder.GetAttribute(geo, decoder.GetAttributeId(geo, mod.POSITION));
  const arr = new mod.DracoFloat32Array(); decoder.GetAttributeFloatForAllPoints(geo, attr, arr);
  const pos = new Float32Array(np * 3); for (let i = 0; i < np * 3; i++) pos[i] = arr.GetValue(i);
  const ia = new mod.DracoInt32Array(); const idx = new Uint32Array(nf * 3);
  for (let i = 0; i < nf; i++) { decoder.GetFaceFromMesh(geo, i, ia); idx[i * 3] = ia.GetValue(0); idx[i * 3 + 1] = ia.GetValue(1); idx[i * 3 + 2] = ia.GetValue(2); }
  mod.destroy(arr); mod.destroy(ia); mod.destroy(geo); mod.destroy(buf);
  return { pos, idx };
}

// ---- per-part triangle sets + BVH (built once at rest positions) ---------------------------------
function buildBvh(tris, count) {
  const order = new Uint32Array(count); for (let i = 0; i < count; i++) order[i] = i;
  const cmin = new Float64Array(count * 3), cmax = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 9; let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = 0; k < 9; k += 3) { const x = tris[o + k], y = tris[o + k + 1], z = tris[o + k + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    cmin[i * 3] = x0; cmin[i * 3 + 1] = y0; cmin[i * 3 + 2] = z0; cmax[i * 3] = x1; cmax[i * 3 + 1] = y1; cmax[i * 3 + 2] = z1;
  }
  function build(start, end) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = start; i < end; i++) { const j = order[i]; x0 = Math.min(x0, cmin[j * 3]); y0 = Math.min(y0, cmin[j * 3 + 1]); z0 = Math.min(z0, cmin[j * 3 + 2]); x1 = Math.max(x1, cmax[j * 3]); y1 = Math.max(y1, cmax[j * 3 + 1]); z1 = Math.max(z1, cmax[j * 3 + 2]); }
    const node = { bb: [x0, y0, z0, x1, y1, z1], leaf: null, left: null, right: null };
    if (end - start <= 8) { node.leaf = Array.from(order.subarray(start, end)); return node; }
    const ex = x1 - x0, ey = y1 - y0, ez = z1 - z0; const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const arr = Array.from(order.subarray(start, end));
    arr.sort((a, b) => {
      const ca = tris[a * 9 + axis] + tris[a * 9 + 3 + axis] + tris[a * 9 + 6 + axis];
      const cb = tris[b * 9 + axis] + tris[b * 9 + 3 + axis] + tris[b * 9 + 6 + axis];
      return ca - cb;
    });
    for (let i = 0; i < arr.length; i++) order[start + i] = arr[i];
    const mid = (start + end) >> 1;
    node.left = build(start, mid); node.right = build(mid, end);
    return node;
  }
  return build(0, count);
}

const byName = new Map(manifest.parts.map((p) => [p.name, p]));
const parts = [];
for (const n of gltf.nodes) {
  const p = byName.get(n.name); if (!p) continue;
  const coords = []; let ntri = 0;
  for (const pr of gltf.meshes[n.mesh].primitives) {
    const d = decodePrim(pr);
    for (let i = 0; i < d.idx.length; i++) {
      const vi = d.idx[i] * 3;
      coords.push(d.pos[vi] + p.original[0], d.pos[vi + 1] + p.original[1], d.pos[vi + 2] + p.original[2]);
    }
    ntri += d.idx.length / 3;
  }
  const tris = new Float64Array(coords);
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < coords.length; i += 3) { x0 = Math.min(x0, coords[i]); x1 = Math.max(x1, coords[i]); y0 = Math.min(y0, coords[i + 1]); y1 = Math.max(y1, coords[i + 1]); z0 = Math.min(z0, coords[i + 2]); z1 = Math.max(z1, coords[i + 2]); }
  parts.push({ name: n.name, p, tris, root: buildBvh(tris, ntri), bb: [x0, y0, z0, x1, y1, z1], ntri });
}
if (parts.length !== manifest.parts.length) throw new Error(`GLB/manifest part count mismatch: ${parts.length} vs ${manifest.parts.length}`);
parts.forEach((p, i) => { p.index = i; });
const partCount = parts.length;

const CROSS = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function triSat(trisA, ia, oa, trisB, ib, ob, eps) {
  const A = [trisA[ia] + oa[0], trisA[ia + 1] + oa[1], trisA[ia + 2] + oa[2], trisA[ia + 3] + oa[0], trisA[ia + 4] + oa[1], trisA[ia + 5] + oa[2], trisA[ia + 6] + oa[0], trisA[ia + 7] + oa[1], trisA[ia + 8] + oa[2]];
  const B = [trisB[ib] + ob[0], trisB[ib + 1] + ob[1], trisB[ib + 2] + ob[2], trisB[ib + 3] + ob[0], trisB[ib + 4] + ob[1], trisB[ib + 5] + ob[2], trisB[ib + 6] + ob[0], trisB[ib + 7] + ob[1], trisB[ib + 8] + ob[2]];
  const edge = (P, i, j) => [P[j * 3] - P[i * 3], P[j * 3 + 1] - P[i * 3 + 1], P[j * 3 + 2] - P[i * 3 + 2]];
  const ea = [edge(A, 0, 1), edge(A, 1, 2), edge(A, 2, 0)], eb = [edge(B, 0, 1), edge(B, 1, 2), edge(B, 2, 0)];
  const axes = [];
  const pushAxis = (v) => { const l = Math.hypot(v[0], v[1], v[2]); if (l > 1e-9) axes.push([v[0] / l, v[1] / l, v[2] / l]); };
  pushAxis(CROSS(ea[0], ea[1])); pushAxis(CROSS(eb[0], eb[1]));
  for (const a of ea) for (const b of eb) pushAxis(CROSS(a, b));
  for (const ax of axes) {
    let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
    for (let k = 0; k < 3; k++) {
      const pa = A[k * 3] * ax[0] + A[k * 3 + 1] * ax[1] + A[k * 3 + 2] * ax[2];
      const pb = B[k * 3] * ax[0] + B[k * 3 + 1] * ax[1] + B[k * 3 + 2] * ax[2];
      if (pa < amin) amin = pa; if (pa > amax) amax = pa; if (pb < bmin) bmin = pb; if (pb > bmax) bmax = pb;
    }
    if (amax < bmin + eps || bmax < amin + eps) return false;
  }
  return true;
}
function bvhOverlap(a, oa, b, ob, eps) {
  const stack = [[a.root, b.root]];
  while (stack.length) {
    const [na, nb] = stack.pop();
    const A = na.bb, B = nb.bb;
    if (A[3] + oa[0] < B[0] + ob[0] + eps || B[3] + ob[0] < A[0] + oa[0] + eps ||
        A[4] + oa[1] < B[1] + ob[1] + eps || B[4] + ob[1] < A[1] + oa[1] + eps ||
        A[5] + oa[2] < B[2] + ob[2] + eps || B[5] + ob[2] < A[2] + oa[2] + eps) continue;
    if (na.leaf && nb.leaf) {
      for (const ia of na.leaf) for (const ib of nb.leaf) if (triSat(a.tris, ia * 9, oa, b.tris, ib * 9, ob, eps)) return true;
    } else if (!na.leaf && !nb.leaf) { stack.push([na.left, nb.left], [na.left, nb.right], [na.right, nb.left], [na.right, nb.right]); }
    else if (!na.leaf) { stack.push([na.left, nb], [na.right, nb]); }
    else { stack.push([na, nb.left], [na, nb.right]); }
  }
  return false;
}
const aabbOverlap = (a, oa, b, ob, eps) => {
  const A = a.bb, B = b.bb;
  return !(A[3] + oa[0] < B[0] + ob[0] + eps || B[3] + ob[0] < A[0] + oa[0] + eps || A[4] + oa[1] < B[1] + ob[1] + eps || B[4] + ob[1] < A[1] + oa[1] + eps || A[5] + oa[2] < B[2] + ob[2] + eps || B[5] + ob[2] < A[2] + oa[2] + eps);
};
const zero = [0, 0, 0];

// Rest-state contacts are designed assembly seats; ignore those pairs along a path.
const baseline = new Set();
for (let i = 0; i < partCount; i++) for (let j = i + 1; j < partCount; j++) {
  if (!aabbOverlap(parts[i], zero, parts[j], zero, EPS)) continue;
  if (bvhOverlap(parts[i], zero, parts[j], zero, EPS)) baseline.add(`${i},${j}`);
}

const blocks = (manifest.sectors || []).map((s) => s.id);
const maxStage = Math.max(0, ...parts.map((p) => Number(p.p.serviceStage) || 0));
const stageOffset = (block, stage, t) => parts.map((p, i) => {
  if (p.p.sector !== block) return zero;
  const o = p.p.explodeOffset || zero; const st = Number(p.p.serviceStage) || 0;
  if (st < stage) return o;
  if (st === stage) return [o[0] * t, o[1] * t, o[2] * t];
  return zero;
});

const failures = [];
const failedVectors = new Set();
function auditSweep(label, block, stage, moving, offsetAt) {
  const recorded = new Set();
  for (let k = 0; k < SAMPLES; k++) {
    const t = k / (SAMPLES - 1);
    const off = offsetAt(t);
    for (const i of moving) {
      if (recorded.has(i)) continue;
      for (let j = 0; j < partCount; j++) {
        if (j === i) continue;
        const key = i < j ? `${i},${j}` : `${j},${i}`;
        if (baseline.has(key)) continue;
        if (!aabbOverlap(parts[i], off[i], parts[j], off[j], EPS)) continue;
        if (!bvhOverlap(parts[i], off[i], parts[j], off[j], EPS)) continue;
        recorded.add(i);
        const mover = parts[i], other = parts[j];
        const otherMoving = other.p.sector === block && (Number(other.p.serviceStage) || 0) === stage;
        failures.push({
          block, stage, scenario: label, t: Number(t.toFixed(3)),
          a: mover.name, b: other.name, kind: otherMoving ? 'part-through-part' : 'part-through-static',
        });
        failedVectors.add(mover.name);
        if (otherMoving) failedVectors.add(other.name);
        break;
      }
    }
  }
}
for (const block of blocks) {
  for (let stage = 0; stage <= maxStage; stage++) {
    const moving = [];
    for (let i = 0; i < partCount; i++) if (parts[i].p.sector === block && (Number(parts[i].p.serviceStage) || 0) === stage) moving.push(i);
    if (!moving.length) continue;
    // Opening: earlier stages already exploded, this stage eased rest -> exploded, later stages stowed.
    auditSweep(`open-${stage}`, block, stage, moving, (t) => stageOffset(block, stage, t));
    // Blocking-aware closing (devices.js): the highest open stage closes first, exactly reversing
    // its opening sweep; earlier stages stay open, higher stages are already stowed.
    const closeOffset = (t) => parts.map((p, i) => {
      if (p.p.sector !== block) return zero;
      const st = Number(p.p.serviceStage) || 0; const o = p.p.explodeOffset || zero;
      if (st < stage) return o;
      if (st === stage) return [o[0] * (1 - t), o[1] * (1 - t), o[2] * (1 - t)];
      return zero;
    });
    auditSweep(`close-${stage}`, block, stage, moving, closeOffset);
  }
}

console.log(`stage audit · ${partCount} parts · rest contact pairs ${baseline.size} · t=0..1 × ${SAMPLES} samples · opening + reverse-staged closing · blocks ${blocks.join(',')}`);
if (failures.length) {
  for (const f of failures) console.log(`FAIL ${f.scenario} block=${f.block} t=${f.t.toFixed(3)} ${f.a} × ${f.b} (${f.kind})`);
  console.log(`STAGE AUDIT FAILED: ${failures.length} collision${failures.length === 1 ? '' : 's'} · ${failedVectors.size} failing vector${failedVectors.size === 1 ? '' : 's'}`);
  console.log(`failing vectors: ${[...failedVectors].sort().join(', ')}`);
  process.exit(1);
}
console.log('STAGE AUDIT PASSED: 0 part-through-part / 0 part-through-static across all staged opening and reverse-order closing paths');
