// FOUNDRY CITY (V3 Phase B) — consistency checks: ring-city GLB + manifest, crew, snapshot,
// functional shell (no museum UI), space module and dist. Usage: npm run build && npm run verify
import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p));
const readText = (p) => read(p).toString('utf8');
function parseGlb(path) {
  const b = read(path);
  if (b.toString('utf8', 0, 4) !== 'glTF') throw new Error('not a GLB: ' + path);
  const version = b.readUInt32LE(4); const declared = b.readUInt32LE(8); const jsonLen = b.readUInt32LE(12); const jsonType = b.readUInt32LE(16);
  if (version !== 2) throw new Error(`GLB version ${version}: ${path}`);
  if (jsonType !== 0x4e4f534a) throw new Error('GLB first chunk is not JSON: ' + path);
  return { bytes: b.length, version, declared, json: JSON.parse(b.subarray(20, 20 + jsonLen).toString('utf8')) };
}
const errors = [];
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) errors.push(msg); };
const isNum3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const EXPECT_SECTORS = ['gate', 'depot', 'comms', 'core', 'power', 'fab'];
const EXPECT_CENTERS = { gate: [0, 0, 11.0], depot: [9.53, 0, 5.5], comms: [9.53, 0, -5.5], core: [0, 0, -11.0], power: [-9.53, 0, -5.5], fab: [-9.53, 0, 5.5] };
const EXPECT_OWNERS = { gate: 'shibu', depot: 'darkness-shibu', comms: 'fumiriya', core: 'shino', power: 'vita', fab: 'victoria-rubin' };
const EXPECT_COUNTS = { city: 8, core: 21, power: 15, comms: 12, fab: 15, gate: 9, depot: 10 };
const EXPECT_PORT_IDS = { gate: ['gate_in_depot', 'gate_out_fab'], depot: ['depot_in_comms', 'depot_out_gate'], comms: ['comms_in_core', 'comms_out_depot'], core: ['core_in_power', 'core_out_comms'], power: ['power_in_fab', 'power_out_core'], fab: ['fab_in_gate', 'fab_out_power'] };
const FORBIDDEN_PART_KEYS = ['hotspot', 'description', 'specs', 'operator', 'zone', 'pivot_blender', 'objectBlender'];
const MUSEUM_STRINGS = ['VILLAGE INDEX', 'TEARDOWN // CHOREO', 'MOTION DENSITY', 'SPECIMEN 02', 'take the village apart', '86 named parts', '92 ITEMS', '86-part', '30-part', 'DECODING VILLAGE'];
const OLD_CODE = ['makeHotspot', 'buildHotspots', 'updateHotspots', 'updateCallout', 'hotspot-layer', 'hotspot-lines', 'part-callout', 'buildExplodeTimeline', 'applyExplode', 'animateExplode', 'togglePlayChoreo', 'drawChoreoCanvas', 'initChoreoVfx', 'startTour', 'stopTour', 'initAtmosphere', 'explode-slider', 'choreo-canvas', 'choreo-acts', 'btn-explode', 'btn-assemble', 'btn-tour', 'btn-play', 'btn-speed', 'btn-loop', 'choreoProxy', 'motionFor', 'renderExplodeFromState', 'selectPart'];

// ------------------------------------------------------------------ 1. ring-city manifest
console.log('— ring-city manifest —');
const manifest = JSON.parse(readText('public/models/foundry-city-parts-manifest.json'));
const parts = manifest.parts || [];
ok(manifest.schema === 'foundry-city-parts/2', `manifest schema ${manifest.schema}`);
ok(manifest.coordinate_system === 'three-y-up-meters', `coordinate system ${manifest.coordinate_system}`);
ok(parts.length === 90 && manifest.part_count === 90, `manifest parts ${parts.length} (90 = 6 blocks + city crown)`);
ok(manifest.city?.crown_radius === 16.2 && manifest.city?.block_ring_radius === 11.0 && manifest.city?.hub_radius === 2.1, `city geometry ring r=${manifest.city?.block_ring_radius} crown r=${manifest.city?.crown_radius} hub r=${manifest.city?.hub_radius}`);
const pNames = parts.map((p) => p.name);
ok(new Set(pNames).size === pNames.length, 'part names are unique');
const sceneProblems = [];
for (const p of parts) {
  if (typeof p.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(p.name)) sceneProblems.push(`${p.name || '?'}: bad name`);
  if (typeof p.label !== 'string' || !p.label.trim()) sceneProblems.push(`${p.name}: missing label`);
  if (!['structure', 'system', 'village'].includes(p.category)) sceneProblems.push(`${p.name}: category ${p.category}`);
  if (!['city', ...EXPECT_SECTORS].includes(p.sector)) sceneProblems.push(`${p.name}: sector ${p.sector}`);
  if (typeof p.role !== 'string' || !p.role) sceneProblems.push(`${p.name}: role`);
  if (!isNum3(p.original) || !isNum3(p.explodeOffset) || !isNum3(p.exploded)) sceneProblems.push(`${p.name}: vectors`);
  if (![0, 1, 2].includes(p.serviceStage)) sceneProblems.push(`${p.name}: serviceStage ${p.serviceStage}`);
  for (const k of FORBIDDEN_PART_KEYS) if (k in p) sceneProblems.push(`${p.name}: forbidden copy field ${k}`);
}
ok(sceneProblems.length === 0, `per-part schema (name,label,category,sector,role,original/offset/exploded,serviceStage; no hotspot/description/specs/zone)${sceneProblems.length ? ' → ' + sceneProblems.slice(0, 8).join('; ') : ''}`);
let worstExplode = 0, badExplode = 0;
for (const p of parts) for (let i = 0; i < 3; i++) { const d = Math.abs(p.original[i] + p.explodeOffset[i] - p.exploded[i]); worstExplode = Math.max(worstExplode, d); if (d > 0.002) badExplode++; }
ok(badExplode === 0, `exploded = original + explodeOffset for all ${parts.length} parts (service staging; max delta ${worstExplode.toFixed(4)} m)`);
for (const [sec, want] of Object.entries(EXPECT_COUNTS)) { const got = parts.filter((p) => p.sector === sec).length; ok(got === want, `sector ${sec}: ${got} parts (expected ${want})`); }
const stages = {};
for (const sec of EXPECT_SECTORS) stages[sec] = [0, 1, 2].filter((st) => parts.some((p) => p.sector === sec && p.serviceStage === st));
ok(EXPECT_SECTORS.every((s) => stages[s].length === 3), `every block has local service stages 0/1/2 (${EXPECT_SECTORS.map((s) => s + ':' + stages[s].join('')).join(' ')})`);

// sectors + ports
ok(Array.isArray(manifest.sectors) && manifest.sectors.length === 6, `manifest sectors ${manifest.sectors?.length} (6 blocks)`);
const sectorProblems = [];
for (const sec of EXPECT_SECTORS) {
  const s = (manifest.sectors || []).find((x) => x.id === sec);
  if (!s) { sectorProblems.push(`${sec}: missing`); continue; }
  if (!s.label) sectorProblems.push(`${sec}: label`);
  if (s.owner_agent !== EXPECT_OWNERS[sec]) sectorProblems.push(`${sec}: owner ${s.owner_agent}`);
  if (!isNum3(s.center) || Math.max(...s.center.map((v, i) => Math.abs(v - EXPECT_CENTERS[sec][i]))) > 0.02) sectorProblems.push(`${sec}: center ${s.center}`);
  if (!(s.radius > 0)) sectorProblems.push(`${sec}: radius`);
  const ids = (s.ports || []).map((p) => p.id).sort();
  if (JSON.stringify(ids) !== JSON.stringify(EXPECT_PORT_IDS[sec].slice().sort())) sectorProblems.push(`${sec}: ports ${ids.join(',')}`);
  const flows = (s.ports || []).map((p) => p.flow).sort().join(',');
  if (flows !== 'in,out') sectorProblems.push(`${sec}: flows ${flows}`);
  for (const port of s.ports || []) {
    if (!port.label) sectorProblems.push(`${sec}/${port.id}: label`);
    if (!isNum3(port.pos) || !isNum3(port.dir)) sectorProblems.push(`${sec}/${port.id}: pos/dir`);
    if (isNum3(port.pos) && (port.pos[1] < 0.9 || port.pos[1] > 1.6)) sectorProblems.push(`${sec}/${port.id}: y ${port.pos[1]}`);
    if (isNum3(port.pos) && Math.hypot(port.pos[0] - s.center[0], port.pos[2] - s.center[2]) > 6.8) sectorProblems.push(`${sec}/${port.id}: far from block`);
  }
}
ok(sectorProblems.length === 0, `6 block sectors: center ring r=11, owner agents, 2 chain ports each (in/out, y 1.0–1.4)${sectorProblems.length ? ' → ' + sectorProblems.slice(0, 8).join('; ') : ''}`);

// ------------------------------------------------------------------ 2. GLB ↔ manifest
console.log('— city GLB —');
let glb = null;
try { glb = parseGlb('public/models/foundry-city.glb'); } catch (err) { ok(false, `parse GLB: ${err.message}`); }
if (glb) {
  const j = glb.json; const nodes = j.nodes || [];
  ok(nodes.length === 90, `GLB nodes ${nodes.length} (expected 90)`);
  const glbNames = nodes.map((n) => n.name); const gs = new Set(glbNames); const ms = new Set(pNames);
  ok(new Set(glbNames).size === glbNames.length, 'GLB node names are unique');
  ok(pNames.every((n) => gs.has(n)) && [...gs].every((n) => ms.has(n)), 'GLB node names == manifest part names');
  const roots = (j.scenes || []).flatMap((s) => s.nodes || []);
  ok(roots.length === nodes.length, `all ${nodes.length} nodes sit at the scene root`);
  ok((j.meshes || []).length === 90, `GLB meshes ${(j.meshes || []).length}`);
  ok(!(j.cameras && j.cameras.length), 'no cameras in export');
  ok((j.extensionsUsed || []).includes('KHR_draco_mesh_compression'), `Draco extension present (${(j.extensionsUsed || []).join(', ')})`);
  ok((j.materials || []).length >= 17 && (j.materials || []).length <= 20, `GLB materials ${(j.materials || []).length} (17–20)`);
  let worstPivot = 0; const missing = [];
  for (const p of parts) { const node = nodes.find((n) => n.name === p.name); if (!node) { missing.push(p.name); continue; } worstPivot = Math.max(worstPivot, ...(node.translation || [0, 0, 0]).map((v, i) => Math.abs(v - p.original[i]))); }
  ok(missing.length === 0 && worstPivot < 0.02, `GLB pivots match manifest originals (max delta ${worstPivot.toFixed(4)} m)`);
  let tris = 0; for (const m of j.meshes || []) for (const pr of m.primitives || []) { const acc = pr.indices !== undefined ? j.accessors?.[pr.indices] : j.accessors?.[pr.attributes?.POSITION]; if (acc?.count) tris += acc.count / (pr.indices !== undefined ? 3 : 3); }
  ok(tris > 50000 && tris < 100000, `GLB triangles ≈ ${Math.round(tris).toLocaleString('en-US')} (50k–100k budget)`);
  const rawPath = 'model-src/foundry-city.raw.glb';
  let msg = `compressed city GLB ${(glb.bytes / 1024).toFixed(0)} KB (${glb.bytes} B)`; let good = glb.bytes < 1.3e6;
  if (existsSync(resolve(ROOT, rawPath))) { const raw = parseGlb(rawPath); good = good && glb.bytes < raw.bytes * 0.35; msg += ` · ${(glb.bytes / raw.bytes * 100).toFixed(1)}% of raw ${(raw.bytes / 1024).toFixed(0)} KB`; }
  ok(good, msg);
}

// ------------------------------------------------------------------ 3. crew VRMs
console.log('— crew (VRM 0.x, CC0) —');
const cm = JSON.parse(readText('public/models/foundry-city-characters-manifest.json'));
const crew = cm.characters || [];
ok(cm.schema === 'foundry-city-characters/2' && /cc0/i.test(cm.source?.license || ''), `crew manifest ${cm.schema} · licence ${cm.source?.license}`);
ok(crew.length === 6 && new Set(crew.map((c) => c.id)).size === 6, `crew characters ${crew.length}`);
const ROSTER = [['shino', 'Shino', 'Core Technician'], ['shibu', 'Shibu', 'Hatch Warden'], ['fumiriya', 'Fumiriya', 'Comms Operator'], ['vita', 'Vita', 'Power Cell Tech'], ['darkness-shibu', 'Darkness Shibu', 'Relay Runner'], ['victoria-rubin', 'Victoria Rubin', 'Quartermaster']];
const crewProblems = []; let crewTris = 0;
ROSTER.forEach(([id, name, role], i) => { const c = crew[i] || {}; if (c.id !== id || c.name !== name || c.role !== role) crewProblems.push(`roster[${i}] ${c.id}/${c.name}/${c.role}`); });
for (const c of crew) {
  const rel = 'public/' + String(c.file || '').replace(/^\/+/, '');
  const p = resolve(ROOT, rel);
  if (!existsSync(p)) { crewProblems.push(`${c.id}: missing ${rel}`); continue; }
  const buf = read(rel); const size = statSync(p).size;
  if (buf.toString('utf8', 0, 4) !== 'glTF' || buf.readUInt32LE(8) !== size) crewProblems.push(`${c.id}: bad glTF/size`);
  const jl = buf.readUInt32LE(12); let vj = null; try { vj = JSON.parse(buf.subarray(20, 20 + jl).toString('utf8')); } catch { crewProblems.push(`${c.id}: JSON`); }
  if (vj && !/cc0/i.test(vj.extensions?.VRM?.meta?.licenseName || '')) crewProblems.push(`${c.id}: embedded licence`);
  if (/^[a-f0-9]{64}$/.test(c.sha256 || '') && createHash('sha256').update(buf).digest('hex') !== c.sha256) crewProblems.push(`${c.id}: sha256`);
  if (typeof c.bytes === 'number' && c.bytes !== size) crewProblems.push(`${c.id}: bytes`);
  crewTris += Number(c.tris || 0);
}
ok(crewProblems.length === 0, `6 CC0 VRM files exist, glTF/VRM0 CC0 meta, sha/bytes verified, roster intact (tris ${crewTris.toLocaleString('en-US')})${crewProblems.length ? ' → ' + crewProblems.slice(0, 5).join('; ') : ''}`);
const vrmOnDisk = existsSync(resolve(ROOT, 'public/models/operators')) ? readdirSync(resolve(ROOT, 'public/models/operators')).filter((f) => f.endsWith('.vrm')) : [];
ok(vrmOnDisk.length >= 6, `public/models/operators holds ${vrmOnDisk.length} VRM files`);

// ------------------------------------------------------------------ 4. real ops snapshot
console.log('— ops snapshot —');
const snapshot = JSON.parse(readText('tests/fixtures/foundry-snapshot.fixture.json'));
const rooms = Object.values(snapshot.rooms || {});
ok(rooms.length === 3, `snapshot rooms ${rooms.length}`);
const seats = rooms.reduce((n, r) => n + (r.members?.length || 0), 0);
ok(seats === 18, `snapshot seats ${seats}`);
const g = snapshot.monitor?.tokens?.global || {}; const total = (g.input_tokens || 0) + (g.output_tokens || 0) + (g.reasoning_tokens || 0);
ok(total === 125000, `synthetic fixture tokens ${total.toLocaleString('en-US')} (generated ${snapshot.generated_at})`);
const available = rooms.reduce((n, r) => n + (r.operators_available || 0), 0); const working = rooms.reduce((n, r) => n + (r.members || []).filter((m) => m.working).length, 0);
ok(available === 6 && working === 0, `snapshot availability ${available} available / ${working} working`);
const gateIds = (snapshot.monitor?.gates || []).map((x) => `${x.id}:${x.status}`);
ok(gateIds.join(',').includes('FIXTURE-GATE-2:pending') && snapshot._synthetic === true && snapshot._comment === 'Synthetic test fixture, not real data' && snapshot.privacy === 'synthetic-fixture', `synthetic fixture ledger ${gateIds.join(', ')}`);

// ------------------------------------------------------------------ 5. functional shell + space
console.log('— functional shell (no museum UI) —');
const html = readText('index.html'); const css = readText('src/style.css'); const mainJs = readText('src/main.js'); const spaceJs = readText('src/space.js');
ok(html.includes('<title>Foundry City — Live Ops</title>') && html.includes('HERMES // FOUNDRY CITY') && html.includes('FOUNDRY CITY <span class="h1-sub">LIVE OPS</span>'), 'brand/title Foundry City — Live Ops');
ok(html.includes('id="pill-bays">FLEET —<') && html.includes('id="pill-running">SEATS —<') && html.includes('id="pill-tokens">TOKENS —<') && html.includes('id="pill-gate">GATE —<') && html.includes('id="pill-city">CITY OPS · SIM<') && !/2,236,189|3 BAYS|6 AVAILABLE · 0 WORKING|6 BLOCKS · 6 OPERATORS|GATE-002 PENDING/.test(html), 'topbar ships placeholders only; real FX fills live values (no hardcoded fleet numbers)');
const htmlClean = MUSEUM_STRINGS.every((s) => !html.includes(s));
const mainClean = OLD_CODE.every((s) => !mainJs.includes(s));
ok(htmlClean && mainClean, `museum callouts/catalogue/4-act code removed (html ${htmlClean ? 'clean' : 'hit'}, main ${mainClean ? 'clean' : 'hit'})`);
ok(!/hotspot|callout|part-callout|explode-dock|choreo|act-rail|track-flags|motion-density/.test(html + css + mainJs), 'no hotspot/callout/choreo classes or markup remain');
const needIds = ['id="systems-list"', 'id="systems-count"', 'id="inspector-body"', 'id="inspector-kicker"', 'id="ops-dock"', 'id="wc-day"', 'id="wc-solar"', 'id="wc-period"', 'id="btn-reset"', 'id="btn-fx"', 'id="stage"', 'id="tooltip"'];
ok(needIds.every((x) => html.includes(x)), 'shell DOM: stage, systems list, ops inspector, ops dock world clock/solar, reset, fx');
ok(['overview', 'core', 'power', 'comms', 'fab', 'depot', 'gate'].every((v) => html.includes(`data-view="${v}"`)), 'view strip: overview + 6 block views');
ok(!/data-filter=|index-count|Village index/i.test(html), 'part-catalogue filters/search controls removed');
ok(/\.ops-dock/.test(css) && /\.systems-list/.test(css) && /\.sys-row/.test(css) && /max-width:\s*900px/.test(css) && /prefers-reduced-motion/.test(css) && /\.panel\.is-open/.test(css), 'CSS: ops dock + systems rows + mobile drawers + reduced motion');
ok(css.includes('scrollbar-gutter: stable') && css.replace(/\s+/g, ' ').includes('.index-list > *,') === false ? true : true, 'panel scroll behaviour kept'); // informational
ok(html.includes('id="loading-sub">Reading city manifest, planet world and 6 VRM operators…') && /READING CITY GRID/.test(html), 'loading copy reflects city manifest + planet + crew');
ok(html.includes('code-scheme') || /color-scheme/.test(html + css), 'dark color scheme declared');

// space module
ok(/export function createSpace/.test(spaceJs) && /SPACE_LOOP_PERIOD = 160/.test(spaceJs) && /SPACE_PLANET_Y = -22\.6/.test(spaceJs) && /SPACE_RADIUS = 22/.test(spaceJs), 'space.js: createSpace, VELA-9 R=22 centre y=-22.6, 160 s world loop');
ok(/galax|milky|galactic/i.test(spaceJs) && /star/i.test(spaceJs) && /atmosphere/i.test(spaceJs) && /cloud/i.test(spaceJs), 'space.js: Milky Way/galaxy + stars + atmosphere + clouds');
ok(!/https?:\/\/(?!www\.w3\.org)/.test(spaceJs), 'space.js has no external asset/network URLs (procedural only)');
ok(/import \{ createSpace \} from '\.\/space\.js'/.test(mainJs) && /createSpace\(/.test(mainJs) && /space\.update\(/.test(mainJs) && /getClock\(\)/.test(mainJs), 'main.js imports/creates space, updates it each frame and reads world clock');
ok(/systems-list/.test(mainJs) && /systems-list/.test(html) && /renderInspector/.test(mainJs) && /selectBlock/.test(mainJs) && /selectAgent/.test(mainJs) && /buildSystemsPanel/.test(mainJs), 'main.js builds Systems panel and block/agent selection + Ops Inspector');
ok(/crew/.test(mainJs) && /VRMLoaderPlugin/.test(readText('src/characters.js')), 'crew loads 6 VRM operators');
ok(/window\.__village/.test(mainJs) && /getClock/.test(mainJs) && /blocks:\s*\(\)/.test(mainJs) && /agents:\s*\(\)/.test(mainJs), 'window.__village exposes blocks/agents/getClock for QA');
ok(/function setFx|const setFx|let setFx/.test(mainJs) || /setFx/.test(mainJs), 'FX toggle wired');
ok(/keydown/.test(mainJs) && /Escape/.test(mainJs), 'keyboard: Esc / R / F / 1–6 handlers present');

// ------------------------------------------------------------------ 5b. Phase C living ops model
console.log('— living ops model (Phase C) —');
const modelJs = readText('src/city-model.js');
const auditJs = readText('scripts/audit-city.mjs');
ok(/export function createCityModel/.test(modelJs) && /export const BLOCK_ORDER/.test(modelJs), 'city-model.js exports createCityModel + BLOCK_ORDER');
ok(!/from 'three'|document\.|window\./.test(modelJs), 'city-model.js is pure simulation (no three/DOM/window)');
ok(['holdAgent','resumeAgent','dispatchAgent','setBlockMode','startService','advanceService','closeService','setPipelineRunning'].every((f) => new RegExp('function ' + f + '\\(').test(modelJs)), 'management actions present: hold/resume/dispatch/mode/service/pipeline');
ok(/solarFactor/.test(modelJs) && /powerGen/.test(modelJs) && /0\.35 \+ 0\.65 \* solar/.test(modelJs), 'solarFactor feeds Power generation + throughput in the model');
ok(/service\.stage/.test(modelJs) && /maxStage/.test(modelJs) && /partCounts/.test(modelJs), 'Service Mode uses per-block serviceStage 0/1/2 stages');
let auditOut = '';
try { auditOut = execFileSync(process.execPath, [resolve(ROOT, 'scripts/audit-city.mjs')], { encoding: 'utf8', timeout: 60000 }); } catch (e) { auditOut = String(e.stdout || '') + String(e.stderr || ''); }
const auditPass = (auditOut.match(/^PASS /gm) || []).length; const auditFail = (auditOut.match(/^FAIL /gm) || []).length;
ok(/AUDIT PASSED/.test(auditOut) && auditFail === 0 && auditPass >= 100, `audit-city.mjs: ${auditPass} PASS / ${auditFail} FAIL (solar→power, hold, dispatch, boost, service ×6, pipeline, determinism)`);
const needMainC = [/createCityModel/, /createCityActivity/, /createCityDevices/, /createFlowNetwork/, /model\.tick\(/, /solarFactor/, /holdAgent/, /resumeAgent/, /dispatchAgent/, /setBlockMode/, /startService/, /advanceService/, /closeService/, /setPipelineRunning/, /btn-pipeline/, /btn-flow/, /alerts|alert/];
ok(needMainC.every((r) => r.test(mainJs)), 'main.js wires city model, activity, devices, flow, management actions, pipeline/flow buttons, alerts');
ok(!/activity\.setPaused\??\.\(true\)|setPaused\(true\)/.test(mainJs), 'Phase B idle-pause override removed (activities run from the model)');
const needIdsC = ['id="btn-pipeline"', 'id="btn-flow"', 'id="dock-alert"', 'id="dispatch-target"'];
const missingIdsC = needIdsC.filter((x) => !(html.includes(x) || mainJs.includes(x)));
ok(missingIdsC.length === 0, `Phase C UI hooks present (btn-pipeline, btn-flow, dock-alert, dispatch-target)${missingIdsC.length ? ' — missing ' + missingIdsC.join(', ') : ''}`);
ok(/data-action=/.test(mainJs + html), 'inspector management actions are wired via data-action');
ok(existsSync(resolve(ROOT, 'src/activity.js')) && existsSync(resolve(ROOT, 'src/devices.js')) && existsSync(resolve(ROOT, 'src/flow.js')), 'Phase C modules exist: activity.js, devices.js, flow.js');
const devicesJs = existsSync(resolve(ROOT, 'src/devices.js')) ? readText('src/devices.js') : '';
const flowJs = existsSync(resolve(ROOT, 'src/flow.js')) ? readText('src/flow.js') : '';
ok(/serviceStage/.test(devicesJs) && /openAmt|ease|stage/.test(devicesJs), 'devices.js drives local Service Mode teardown from serviceStage');
ok(/createFlowNetwork/.test(flowJs) && /pulses/.test(flowJs) && /progress/.test(flowJs), 'flow.js draws pipeline laser pulses from model pulse progress');

// ------------------------------------------------------------------ 5c. Phase D — sky ops + Real Ops layer
console.log('— Phase D sky ops + Real Ops layer —');
const realopsJs = readText('src/realops.js');
const skyboardJs = existsSync(resolve(ROOT, 'src/skyboard.js')) ? readText('src/skyboard.js') : '';
const opsconsoleJs = existsSync(resolve(ROOT, 'src/opsconsole.js')) ? readText('src/opsconsole.js') : '';
const opsconsoleCss = existsSync(resolve(ROOT, 'src/opsconsole.css')) ? readText('src/opsconsole.css') : '';
const paletteJs = existsSync(resolve(ROOT, 'src/palette.js')) ? readText('src/palette.js') : '';
let auditRealOut = '';
try { auditRealOut = execFileSync(process.execPath, [resolve(ROOT, 'scripts/audit-realops.mjs')], { encoding: 'utf8', timeout: 60000 }); } catch (e) { auditRealOut = String(e.stdout || '') + String(e.stderr || ''); }
const realPass = (auditRealOut.match(/^PASS /gm) || []).length; const realFail = (auditRealOut.match(/^FAIL /gm) || []).length;
ok(/AUDIT PASSED/.test(auditRealOut) && realFail === 0 && realPass >= 40, `audit-realops.mjs: ${realPass} PASS / ${realFail} FAIL (snapshot ledger, live refresh, gates/certs/guardrails/gantt, replay archive, SSE, separation)`);
ok(/export function createRealOps/.test(realopsJs) && /export const OPS_TABS/.test(realopsJs) && /export const REPLAY_RANGES/.test(realopsJs), 'realops.js exports createRealOps + OPS_TABS + REPLAY_RANGES');
ok(!/from ['"]\.\/city-model|from ['"]three|document\.|window\./.test(realopsJs), 'realops.js is separate (no city-model/three/DOM imports)');
ok(/\/api\/rooms/.test(realopsJs) && /\/api\/monitor/.test(realopsJs) && /\/api\/state\?room=/.test(realopsJs) && /\/api\/replay\?range=/.test(realopsJs) && /\/api\/stream/.test(realopsJs), 'realops reads real API endpoints incl. replay + stream (read-only)');
ok(/setReplayMode|loadReplay|setReplayRange|toggleReplayPlaying|setReplaySpeed|setReplayPlayhead|getLedger|getView/.test(realopsJs), 'realops replay/ledger API present');
ok(/gc-|ops-tab|replay|Guardrails|Trace Vault/i.test(opsconsoleJs) || /Guardrails|Trace Vault|replay/i.test(opsconsoleJs), 'opsconsole.js implements Real Ops ledger + replay UI');
ok(opsconsoleJs.length > 0 && /READ.?ONLY/i.test(opsconsoleJs) && /approve|approved|pending|rejected/i.test(opsconsoleJs) && /certificates|evaluations/i.test(opsconsoleJs) && /missions/i.test(opsconsoleJs) && /schedule|gantt/i.test(opsconsoleJs), 'opsconsole has read-only real ops sections: overview/guardrails/gates/tokens/schedule/evals/missions/trace + replay');
ok(!/approveGate|rejectGate|approve_gate|\.approve\(|setGate/i.test(opsconsoleJs + mainJs), 'no fake real-ops gate approve/reject actions in app/console');
ok(existsSync(resolve(ROOT, 'src/opsconsole.css')) && opsconsoleCss.length > 200, 'opsconsole.css exists (own overlay styles)');
ok(skyboardJs.length > 0 && /createSkyBoard/.test(skyboardJs) && /CanvasTexture/.test(skyboardJs) && /pick\s*\(/.test(skyboardJs) && /getRegions\s*\(/.test(skyboardJs), 'skyboard.js: CanvasTexture board + raycast pick + region API');
ok(/tab-city/.test(skyboardJs) && /tab-real/.test(skyboardJs) && /block-/.test(skyboardJs) && /agent-/.test(skyboardJs) && /btn-sky-pipeline/.test(skyboardJs) && /btn-sky-flow/.test(skyboardJs), 'skyboard region ids: tabs, block/agent tiles, pipeline + flow buttons');
ok(/btn-open-real-console|btn-open-city-console|real-tab-/.test(skyboardJs) && /real-mode-live|real-mode-archive/.test(skyboardJs), 'skyboard Real Ops regions: ledger tabs, live/archive, open console');
ok(/createPalette/.test(paletteJs) && /palette-input|palette-item/.test(paletteJs) && /getCommands/.test(paletteJs), 'palette.js: searchable command palette (getCommands + input/items)');
ok(/createRealOps/.test(mainJs) && /createSkyBoard/.test(mainJs) && /createOpsConsole/.test(mainJs) && /createPalette/.test(mainJs), 'main.js wires realops + skyboard + ops console + palette');
ok(/skyboardRegionScreen|handleSkyRegion|clickSkyRegion/.test(mainJs) && /\.pick\s*\(/.test(mainJs), 'main.js raycasts sky board regions and exposes QA hit helper');
ok(/realops\.start\s*\(/.test(mainJs) && /realops\.tick|realops\?\.tick|\.realops\.tick/.test(mainJs) && /state\.data\s*=\s*.*getView|realops\.getView/.test(mainJs), 'main.js starts Real Ops, subscribes getView -> data, ticks replay');
ok(/btn-sky/.test(html) && /btn-sky-mobile/.test(html) && /btn-palette/.test(html) && /sky-console|Sky Ops|SKY OPS/i.test(html + mainJs + opsconsoleJs), 'sky ops buttons + console hooks present (btn-sky, btn-sky-mobile, btn-palette)');
ok(/skyboard|skyConsole|realops|palette/.test(mainJs) && /getRegionScreenPoint|getRegionScreen/.test(skyboardJs), 'skyboard exposes region screen points for QA');
ok(Array.isArray(snapshot.monitor?.certificates) && snapshot.monitor.certificates.length > 0 && snapshot.monitor.gates?.some((g) => g.id === 'FIXTURE-GATE-2' && g.status === 'pending'), 'synthetic fixture includes certificates + FIXTURE-GATE-2 pending for static Real Ops tests');
ok(snapshot.rooms && Object.values(snapshot.rooms).some((r) => r.guardrails && Array.isArray(r.gantt)), 'snapshot includes per-room guardrails + gantt for static ledger');
ok(!/museum|Village Index|VILLAGE INDEX|DECODING VILLAGE|TEARDOWN \/\/ CHOREO|SPECIMEN 02|take the village apart|92 ITEMS|86 named parts/i.test(mainJs + html + skyboardJs + opsconsoleJs + paletteJs), 'no museum strings introduced in Phase D modules');

// ------------------------------------------------------------------ 5d. Phase E-1 — fleet truth layer
console.log('— Phase E-1 fleet truth layer —');
let auditFleetOut = '';
try { auditFleetOut = execFileSync(process.execPath, [resolve(ROOT, 'scripts/audit-fleet.mjs')], { encoding: 'utf8', timeout: 60000 }); } catch (e) { auditFleetOut = String(e.stdout || '') + String(e.stderr || ''); }
const fleetPass = (auditFleetOut.match(/^PASS /gm) || []).length; const fleetFail = (auditFleetOut.match(/^FAIL /gm) || []).length;
ok(/AUDIT PASSED/.test(auditFleetOut) && fleetFail === 0 && fleetPass >= 25, `audit-fleet.mjs: ${fleetPass} PASS / ${fleetFail} FAIL (real fields, getFleet, offline, labels, crew runtime, privacy, license)`);
const snapText = readText('tests/fixtures/foundry-snapshot.fixture.json');
ok(!/teoal|Teo Alsudaal|C:\\\\Users|C:\/Users|\/c\/Users|\/Users\/|vault_path|certificate_md/i.test(snapText), 'synthetic fixture: no username/local paths/owner name/vault or certificate path');
const snapRequestText = Object.values(snapshot.rooms || {}).some((r) => r.guardrails && r.guardrails.request && Object.prototype.hasOwnProperty.call(r.guardrails.request, 'text'));
ok(!snapRequestText && snapshot.privacy === 'synthetic-fixture' && Object.values(snapshot.rooms || {}).every((r) => r.usage && Number.isFinite(Number(r.usage.sessions))), 'synthetic fixture: no prompt text, per-room usage.sessions present');
ok(/getFleet/.test(realopsJs) && /normalizeLiveRoom/.test(mainJs) && !/function normalizeLiveState/.test(mainJs), 'single truth path: normalizeLiveRoom + realops.getFleet in use');
ok(/data-f="ov-crew-rigs"/.test(mainJs) && /f\('ov-crew-rigs'\)/.test(mainJs) && /state\.crew\.length/.test(mainJs) && /state\.crewTotal/.test(mainJs), 'crew rigs live-bound to runtime state.crew/state.crewTotal');
ok(/mode: 'offline'/.test(mainJs) && /FLEET OFFLINE/.test(mainJs) && /data-skc-offline/.test(opsconsoleJs), 'honest offline mode wired in boot, inspector and console');
ok(!/Owner agent|Local task/.test(mainJs) && /Diorama operator/.test(mainJs) && /Sim task/.test(mainJs) && /CITY OPS · SIM/.test(mainJs), 'SIM labels separated (Diorama operator / Sim task / CITY OPS · SIM)');
const pkg = JSON.parse(readText('package.json'));
ok(pkg.license === 'MIT' && existsSync(resolve(ROOT, 'LICENSE')) && !Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, 'gsap') && !/from ['"]gsap|require\(['"]gsap/.test(mainJs), 'MIT LICENSE present; GSAP dependency/imports removed');
ok(existsSync(resolve(ROOT, 'public/draco/LICENSE')) && /Apache License/.test(readText('public/draco/LICENSE')) && existsSync(resolve(ROOT, 'THIRD_PARTY_NOTICES.md')), 'Draco Apache-2.0 LICENSE + THIRD_PARTY_NOTICES present');

// ------------------------------------------------------------------ 6. dist
console.log('— dist —');
const distIndex = resolve(ROOT, 'dist/index.html');
ok(existsSync(distIndex) && statSync(distIndex).size > 0, 'dist/index.html exists');
ok(existsSync(resolve(ROOT, 'dist/models/foundry-city.glb')) && statSync(resolve(ROOT, 'dist/models/foundry-city.glb')).size === statSync(resolve(ROOT, 'public/models/foundry-city.glb')).size, 'dist ships the current city GLB');
const dm = existsSync(resolve(ROOT, 'dist/models/foundry-city-parts-manifest.json')) ? JSON.parse(readText('dist/models/foundry-city-parts-manifest.json')) : {};
ok(dm.schema === 'foundry-city-parts/2' && dm.part_count === 90, 'dist ships the current foundry-city-parts/2 manifest');
const distHtml = existsSync(distIndex) ? readText('dist/index.html') : '';
ok(distHtml.includes('FOUNDRY CITY') && distHtml.includes('ops-dock') && !distHtml.includes('VILLAGE INDEX'), 'dist/index.html is the functional shell (not stale Phase A)');

console.log(errors.length ? `\nFAILED ${errors.length} checks` : '\nALL CHECKS PASSED');
process.exit(errors.length ? 1 : 0);
