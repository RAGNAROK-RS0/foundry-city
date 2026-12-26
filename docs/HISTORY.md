> **Archived engineering history (moved from the project README at E-3, 2026-12-25).**
> This is a build log, not the current quickstart — see [../README.md](../README.md).
> Public-history hygiene redactions: local absolute path → `<project-root>`; live token totals and
> local gate identifiers → redacted/renamed. Tests use the synthetic fixture in
> `tests/fixtures/foundry-snapshot.fixture.json`, never real fleet data.

# FOUNDRY CITY — FLEET OPS + CITY SIM (V3 A–D · E-1 · E-2)

![E-3 offline diorama crop — historical](screenshots/city-ops-offline.png)

*Earlier offline-only diorama crop (E-3, 2026-12-25): no HUD text, names, tokens, or paths.*

> **PHASE E-2 — PROFESSIONAL OPERATIONS SURFACE (2026-12-25) — awaiting owner gate.** Fleet-first rail tabs
> (`FLEET REAL` default / `CITY OPS SIM`) + context Inspector (Fleet overview / room / seat), reworked
> hierarchy/type/colour roles; wide home camera lifts the ring and a centred **584×328.5** compact
> **raycast sky board** clears the city (City 17 / Real 16 regions, all clickable; palette **94** commands);
> ellipsized sim tasks now wrap 2 lines; Inspector overview + room view fit with zero scroll (646/646);
> static and offline modes render cleanly. **verify 104 PASS / audit-city 128 / audit-realops 44 /
> audit-fleet 36 (counts unchanged)**; strict vision **PASS at 1440 and 390**; build 0 (CSS 86.21 kB/15.58 gz,
> JS 1,255.29 kB/338.95 gz); zero errors live/static/offline (expected warnings only), snapshot leaks 0,
> GSAP 0, hardcoded HTML metrics 0. Gate `E2-GATE.md`; evidence `e2-evidence/`; E-3 not started; no
> commit/push/repo; old builds untouched; vault untouched. See **PHASE E-2 RULES** in `AGENTS.md`.

> **PHASE E-1 — FLEET TRUTH LAYER (2026-12-25; history, gate owner-confirmed).** Real fleet data now surfaced:

> **PHASE E-1 — FLEET TRUTH LAYER (2026-12-25) — awaiting owner gate.** Real fleet data now surfaced:
> `realops.getFleet()` preserves member `working/elapsed/tools/description/usage.sessions`; topbar shows
> `3 ROOMS · 18 SEATS`, `6 AVAILABLE · 0 WORKING`, `CITY OPS · SIM`; Inspector REAL OPS adds Rooms/Seats/
> Available/Working/**Sessions 6**/Tokens + **WHO IS WORKING NOW · REAL FLEET**; sim labels separated
> (`SIM WORKING`, `CITY OPS · SIM CREW`, `Diorama operator`, `Sim task`); HTML placeholders only (no hardcoded
> numbers); `CREW RIGS 0/6` fixed to live runtime `state.crew.length / state.crewTotal` (proved 6/6 → 5/6
> → 6/6); honest `FLEET OFFLINE` mode when no API/no snapshot; snapshot sanitized (0 leaks; prompt/owner/
> paths/vault stripped, `sanitized-local`); MIT LICENSE, GSAP removed (local tween), Draco Apache-2.0 license
> + THIRD_PARTY_NOTICES. **verify 104 PASS / 0 FAIL; audit-city 128; audit-realops 44; audit-fleet 36; build
> PASS (JS 1,252.64 kB/339.05 gz); mobile 390 vision PASS; desktop layout pass is E-2.** Gate `E1-GATE.md`.
> E-2/E-3/E-4 not started; old builds untouched; no commit/push/repo.


> **V3 PHASE D — SKY OPS BOARD + REAL OPS (2026-12-25; history, gate owner-confirmed).**

> **V3 PHASE D — SKY OPS BOARD + REAL OPS (2026-12-25 early morning).** In-world interactive **sky
> ops board** (canvas-texture billboard, 32 region ids, occlusion-aware raycast picking) drawing live
> CITY OPS and a separate **REAL OPS** layer from `src/realops.js` (SSE/polling, archive replay
> 15m/1h/6h/24h, gates/tokens/guardrails/evals/trace; read-only, never feeds the city model). New
> `src/skyboard.js`, `src/realops.js`, `src/opsconsole.js` + `opsconsole.css` (Sky Ops console),
> `src/palette.js` (94-command palette, Ctrl/Cmd+K). Real mouse raycast hits change state (pipeline,
> flow, block/agent tiles, console/replay tabs); palette HOLD Victoria fab 1.050→0.367 s⁻¹; live
> refresh keeps model untouched; archive 61 events/22 tasks; static snapshot mode works (2 certs,
> GATE-B pending, archive error graceful). **verify 95 PASS / 0 FAIL; audit-city 128 PASS;
> audit-realops 44 PASS; build 2.77 s (CSS 62.65 kB/11.53 gz, JS 1,318.44 kB/365.09 gz, >1200 kB
> warning non-fatal); desktop live FPS 44.8 avg; 0 console errors/warnings; desktop + mobile 390
> real vision PASS.** Gate `PHASE-D-GATE.md`; V3 A–D complete — owner-confirmed 2026-12-25; no more changes; deletion parked; no commit/push.

> **V3 PHASE C — LIVING OPS / MANAGEMENT LOOP (2026-12-24 late night; history, superseded by Phase D).**
> One pure deterministic model (`src/city-model.js`) drives every city number, operator, device,
> pipeline pulse and Service Mode — **128-assertion audit PASS**; `npm run verify` **74 PASS / 0 FAIL**
> at Phase C; management HOLD/DISPATCH/BOOST/SERVICE proofs; solar→Power GEN 137.1→57.8 W /
> throughput 0.833→0.420 s⁻¹; all six Service Mode blocks open/step/close; mobile 390 real vision PASS.
> Gate `PHASE-C-GATE.md` (Phase D supersedes the docs below).

A standalone, read-only companion to **HERMES // ORBITAL FOUNDRY** (`http://127.0.0.1:8791/factory` —
never modified). It forks the `foundry-exploded` stack (Vite + three 0.180 + GSAP + Draco + real
ops snapshot) into a dark/red **Foundry Village**:

- a ~13.5 × 8.2 m cyberpunk bunker-and-plaza diorama in **30 named Draco GLB parts** (structure 5 ·
  systems 16 · village 9), read generically from `public/models/foundry-city-parts-manifest.json`
  (`foundry-city-parts/2`);
- **6 CC0 VRoid Studio sample VRM anime operators** (VRM 0.x, `@pixiv/three-vrm` 3.7) lazy-loaded
  after the scene (~37.2 MB total; embedded textures resized to 512 px) that **walk routes and work
  at stations** through a procedural activity system (`src/activity.js` + 20 humanoid bones);
- a **4-act teardown choreography** (Release → Unseal → Extract → Deploy) with per-part start
  windows, arc flights, spin vectors, cyan guide lines, holo rings, energy beam/arcs, spark bursts
  and an interactive **TEARDOWN // CHOREO DECK** (act buttons, motion-density canvas, play/pause,
  speed, loop, crew pause, live readouts) plus isolate, Box3 focus, picking, 5 SVG leader-line
  hotspots, callout, Index (36 inspectable items) and Inspector with live crew task cards;
- real local ops data only (local aggregates, token total and gate IDs redacted for public history) (`LIVE · LOCAL API` via dev `/api` proxy, else the baked
  snapshot with `SNAPSHOT · HH:MM`).

## Run

```bash
cd <project-root>
npm install          # three 0.180, gsap 3.15, @pixiv/three-vrm 3.7, vite 7, gltf-pipeline 4 (dev)
npm run dev          # http://127.0.0.1:3027 — proxies /api to 127.0.0.1:8791 (LIVE if it runs)
npm run build        # dist/ (~38 MB static site: 37.2 MB VRM crew + 325 KB GLB + decoder/data)
npm run preview      # serves dist/ on 3027 (Vite preview honours the /api proxy)
npm run verify       # manifest ↔ GLB ↔ crew ↔ snapshot ↔ shell ↔ choreography/activity ↔ dist
```

For a purely static host (no proxy), serve `dist/` with any plain HTTP server: the app falls back
to `public/data/foundry-snapshot.json` and shows `SNAPSHOT · HH:MM`; the only warning is
`[foundry-city] live API unavailable — loading real snapshot: /api/rooms → HTTP 404`.

## Controls

- **Choreo deck**: play/pause (`Space` or `P`), `1×` speed cycle (0.5 / 1 / 1.5), `LOOP`,
  `CREW ACTIVE/HOLD`, act buttons (01 Release / 02 Unseal / 03 Extract / 04 Deploy; click jumps to
  the end of that act), scrub the motion-density rail, or use **Explode** / **Assemble** (`E`).
  `T` / **Auto tour** runs a camera-choreographed pass through all four acts. In overview the
  camera rig dollies out with the teardown until you orbit or focus an item.
- **Click** a part, operator or hotspot pill (or an Index row) → Inspector + callout + Box3 focus.
  Operator Inspector shows a **live village activity card** (current task, detail, phase) that
  updates as the operator walks/works; Index crew rows carry the same live task text.
- **Isolate** (`I`) hides every other item; `Show all items` restores. `F` toggles post FX
  (EffectComposer: red UnrealBloomPass + BokehPass DOF + OutputPass). `R` resets, `Esc` clears +
  closes drawers.
- View strip: **Overview / Bunker / Core / Comms / Village / Crew**. On ≤900 px the floating
  hotspots, motion-density flags/labels and dock microcopy collapse; use **Index / Inspector**
  drawers (dark scrim) or tap the model. No horizontal overflow at 390×844.

## V2 activity system (`src/activity.js`)

- Contract: `createCrewActivity({ crewRecords, scene, THREE, reducedMotion })` →
  `{ update(dt, t, { explode }), getStatus(idOrRecord), getAllStatus(), setPaused(bool),
  isPaused(), dispose() }`. `main.js` calls `activity.update(dt, t, { explode: state.explode })`
  each frame instead of updating crew idle directly.
- Six distinct procedural loops (routes + task stops + gestures + props):
  - **Shino** — core console check, hatch interlock scan, apron readout log.
  - **Shibu** — gate hail, shutter seal check, gate watch patrol.
  - **Fumiriya** — comms tower uplink, watchtower relay sync, skyward point.
  - **Vita** — power cell weld (sparks), spare rack cell swap, cell install.
  - **Darkness Shibu** — kiosk pickup, east-bay drop, gate handoff (glowing parcel prop).
  - **Victoria Rubin** — kiosk restock (kit crate), counter issue.
- Hysteresis: teardown > 0.35 sends every operator to a safe front-apron observation arc
  (z ≈ 4.23, six slots from −2.95 to +2.95) with role-specific pointing/observing poses; below
  0.2 they resume routes. Paused crew freeze in an idle pose; reduced motion keeps them static
  with gentle idle/task poses.
- Humanoid bone conventions (measured on the VRoid normalized rig): `upperArm.rotation.x +` swings
  the lowered arm forward; `upperArm.rotation.z +` lowers the LEFT arm (1.34 relaxed) / raises the
  RIGHT arm sideways; `lowerArm.rotation.y −` flexes the LEFT elbow / `+` the RIGHT; `upperLeg.x +`
  swings the leg forward; `lowerLeg.x −` bends the knee; `hipsPos` offsets the hips for crouch/bob.

## Model + crew pipeline

| Step | Command / source | Output |
|---|---|---|
| Village GLB | `scripts/build_city.py` (Blender 5.2.1 headless) | `model-src/foundry-city.raw.glb` → `npm run compress` → `public/models/foundry-city.glb` |
| Parts manifest | written by `build_city.py` (`EXPLODE_SPREAD = 1.45`) | `public/models/foundry-city-parts-manifest.json` |
| Crew VRMs | VRoid Studio sample models CC0 (pixiv) via `madjin/vrm-samples` mirror + `scripts/optimize_vrm.py --max 512` | `public/models/operators/*.vrm` (6 files, 37.2 MB) + `foundry-city-characters-manifest.json` |
| Ops snapshot | `npm run snapshot` (read-only `/api/*`) | `public/data/foundry-snapshot.json` |
| Checks | `npm run verify` | 64 PASS / 0 FAIL log |

`public/draco/` holds the self-hosted decoder — no CDN. The app reads the manifest **generically**:
any 30-part GLB whose node names match `manifest.parts[].name` and whose pivots match `original`
loads without code changes.

### Parts manifest (`foundry-city-parts/2`)

`part_count` = 30 (`structure` 5 · `system` 16 · `village` 9), `parts[]` fields: `name` (= GLB
node name), `label`, `category`, `zone` (`bunker|plaza|west|east`), `role`, `description`
(functional, ≤200 chars), `specs` (`[[LABEL, VALUE], …]`), `operator: null`, `original`,
`explodeOffset`, `exploded` (`= original + explodeOffset`, Three Y-up metres), `pivot_blender`,
`objectBlender`, optional `hotspot: { anchor, label, metric }` on exactly 5 parts:
`Bunker_RoofHatch`, `Bunker_Core`, `Bunker_PowerCell`, `Bunker_CommsArray`, `Village_GateArch`.

V2 splits compound assemblies into separately movable pieces: `Bunker_CoreRings`,
`Bunker_PowerCellA/B`, `Bunker_CommsDish`, `Bunker_CommsBlade`, `Bunker_Shutter`,
`Bunker_CanopyFrame/Wings`, `Bunker_VentCap`, `Bunker_CableTray`, `Village_KioskAwning`,
`Village_ArcadeSign`, `Village_GateLintel`, `Village_GateLeaves`. `build_city.py` multiplies
its authored explode offsets by `EXPLODE_SPREAD = 1.45`; the checked-in manifest was scaled the
same way (backup: `backups/v2/foundry-city-parts-manifest.pre-spread.json`). Result: raw 2,283,204 B →
**324,912 B Draco (14.2%)**, 38,452 tris, 17 used materials, 0 cameras/lights.

### Choreography (4 acts, deterministic)

- `ACTS` in `src/main.js`: **01 Release** 0–22% (clamps/vents/seam locks), **02 Unseal** 22–46%
  (hatch hinge tilt, canopy wings roll out, gate leaves/lintel, shutter), **03 Extract** 46–76%
  (core axial spin + lift, core rings orbital spin, power cells cant + slide, comms dish/blade,
  tower cap twist, vent pop, cable trays), **04 Deploy** 76–100% (kiosk/awning, arcade/sign,
  watchtower, gate arch, props scatter).
- `motionFor(p, index)` gives every part `{ start, dur, arc, spin, act, motionLabel }`; the paused
  GSAP timeline scrubs `choreoProxy.t ∈ [0..1]`; `renderExplodeFromState()` maps it through a
  power2.inOut curve and sets `position = lerp(original, exploded) + arc·sin(πe)` and
  `rotation = originalRotation + spin·e`. At 100% every part is exactly on `manifest.exploded`
  (verified worst delta 0.0000 m).
- Act buttons land just inside the act end (end − 0.6%) so the act label stays active.
- VFX layer (`initAtmosphere` + `initChoreoVfx` + `updateVfx`): sky dome shader + stars + grid +
  stage ring; per-core holo rings, vertical beam, `coreLight`, draw-on **cyan guide lines** from
  each original pivot to its part, energy arcs between core and comms/power/gate/watchtower,
  shockwave ring, pooled spark bursts at act thresholds and vent embers. All VFX respect the FX
  toggle (attenuated when off) and freeze under reduced motion; no external textures.
- Hotspots are generated from `manifest.parts[].hotspot` (anchor local offset; follows transforms).
  At stowed (explode < 3.5%) they are hidden to keep the overview clean; while a character is
  selected or isolated they hide. **Dynamic SVG leaders** (`#hotspot-lines`) connect each label to
  its projected anchor dot and allow labels to fan sideways/vertically to avoid collisions.

### Crew manifest (`foundry-city-characters/2`) + procedural activity

`characters[]`: `id`, `name`, `role`, `station`, `description`, `file`
(`models/operators/<id>.vrm`), `license` (`CC0 1.0`), `license_url`, `source_url`, `accent`,
`position`, `rotation_y`, `scale`, `tris`, `height_m`, `bytes`, `sha256`, optional `tint`.
Top-level `source`: VRoid Studio sample models (pixiv), CC0 1.0; mirror `madjin/vrm-samples`;
textures resized to 512 px.

`src/characters.js` loads each VRM with `GLTFLoader` + `VRMLoaderPlugin`, calls
`VRMUtils.rotateVRM0(vrm)` (VRM 0.x faces −Z), marks meshes to cast/receive shadow with
`frustumCulled=false`, exposes 20 normalized humanoid bones (hips/spine/chest/upperChest/neck/
head, shoulders, upper+lower arms, hands, upper+lower legs, feet) and supports
`crew.update(dt, t, pose)` with pose deltas + `hipsPos`; idle still works with `pose=null` and
blinks via `expressionManager`.

**Current cast** (Broadside 2037 CC0 VRM set was downloaded and evaluated first, then rejected
after owner visual review as noisy/low-poly): `Shino` (Core Technician · 31,211 tris), `Shibu`
(Hatch Warden · 34,395), `Fumiriya` (Comms Operator · 39,548), `Vita` (Power Cell Tech · 26,130),
`Darkness Shibu` (Relay Runner · 33,758), `Victoria Rubin` (Quartermaster · 28,928) — 6 files /
37,240,976 B / 193,970 tris. Raw VRoid textures were 15–20 MB per model; `scripts/optimize_vrm.py`
rewrites only embedded image buffers to ≤512 px → 5.65–6.61 MB per VRM while leaving rigs,
accessors, materials and the VRM extension untouched.

## Source layout

```
index.html                  app shell (topbar, view strip, index, inspector, choreo deck, SVG hotspot layer, loading)
src/main.js                 scene, GLB/DRACO load, 4-act choreography, VFX, rig, UI, activity glue
src/activity.js             crew routes, station tasks, props, observation arc, status API
src/characters.js           VRM loading (three-vrm) + 20-bone rig + idle/pose override
src/style.css               dark/red palette, choreo deck, live crew cards + responsive drawers
public/models/              foundry-city.glb, foundry-city-parts-manifest.json, foundry-city-characters-manifest.json, operators/*.vrm
public/data/                foundry-snapshot.json (real read-only ops snapshot)
public/draco/               self-hosted Draco decoder
scripts/build_city.py    Blender builder for 30 named parts + manifest (EXPLODE_SPREAD 1.45)
scripts/snapshot.mjs        read-only snapshot from 127.0.0.1:8791 /api/*
scripts/verify.mjs          95 checks (Phase D): manifest ↔ GLB ↔ crew ↔ snapshot ↔ shell ↔ city model/devices/flow ↔ sky board/realops/console/palette hooks ↔ dist
scripts/optimize_vrm.py     resize embedded VRoid textures to ≤512 px (GLB buffer rewrite)
model-src/                  raw GLB (gitignored)
```

Debug hook: `window.__village` exposes `parts()`, `villageParts()`, `characters`, `state`,
`camera`, `controls`, `scene`, `applyExplode`, `selectPart`, `setView`, `toggleIsolate`,
`focusPart`, `goHome`, `hotspots()`, `timeline`, `choreo`, `acts`, `vfx`, `togglePlayChoreo`,
`stopPlayback`, `toggleCrewPause`, `cycleSpeed`, `toggleLoop`, `getActivity()`, `loadCrew`,
`crewReady()`, plus data accessors (`room`, `operator`, `totalTokens`, `gates`, `pendingGate`).

## Data & safety

- Source: local Orbital Foundry read-only APIs (`/api/rooms`, `/api/state?room=…`, `/api/monitor`)
  or the baked snapshot. Only names, roles, statuses, counts and token totals — no prompts,
  secrets or reasoning content; no invented dollars/gates/working states (`cost_known:false`).
- Red emissive pulsing, crew routes/tasks and VFX are stage ambience only — **not** live agent
  telemetry. The top-bar `CREW · 6 ACTIVE` pill and `CREW ACTIVE` button describe the diorama loop.
- Operators are village staff loaded from CC0 VRMs; they are not claimed to be Hermes agents.
- No deploy, no commit/push, no external send, no accounts; existing dashboard and
  `projects/foundry-exploded/` stay untouched; local port **3027**.

## Credits

- **Operators:** VRoid Studio sample models (pixiv) — Sendagaya Shino, Sendagaya Shibu, Sakurada
  Fumiriya, Vita, Darkness Shibu, Victoria Rubin — **CC0 1.0** (pixiv FAQ; every file carries
  `licenseName: CC0`, `allowedUserName: Everyone`, `commercialUssageName: Allow`). VRM files via
  `https://github.com/madjin/vrm-samples`; textures resized to 512 px for local web use.
- **Evaluated, not shipped:** Broadside 2037 CC0 VRM set (8 avatars), rejected after visual review.
- **Village environment:** original procedural low-poly model (`scripts/build_city.py`).
  Footprint/massing inspired by *DAE Villages | Ancient Greek Bakery* by Bram Verheyen (CC BY 4.0);
  no assets derived or redistributed.
- **Stack:** three.js 0.180 (MIT), GSAP 3.15 (standard licence), @pixiv/three-vrm 3.7.0 (MIT),
  Vite 7, gltf-pipeline 4.

## Verification (2026-12-24, V2 final)

- `npm run verify` exit 0 → **64 PASS / 0 FAIL — ALL CHECKS PASSED**
  (`team/runs/2026-12-24-foundry-city/verify-final-v2.log`): manifest 30 parts / categories
  5·16·9 / 5 hotspots; 30-node, 30-mesh Draco GLB 324,912 B = 14.2% of 2,283,204 B raw; 6 VRM
  files with embedded CC0 meta, 193,970 tris, SHA/bytes; real snapshot; static shell counts
  **36 = 30 + 6** (All 36 / Structure 5 / Systems 16 / Village 9 / Crew 6); activity/choreography
  hooks; dist.
- `npm run build` exit 0 → `build-v2.log`: `dist/index.html` 11.45 kB (gzip 3.36), CSS 30.13 kB
  (gzip 6.75), JS 1,130.74 kB (gzip 306.30); `dist/` 38 MB (37.2 MB VRM crew + 325 KB GLB).
- Real-browser (1440×900, visible tab): live API UI, crew 6/6 active with distinct tasks/statuses
  updating, pause freezes positions and resume restores; 50% scrub moves 20 parts in motion;
  100% exact (`worst 0.0000 m`), 6/6 crew clear to the observation arc (all z ≈ 4.23), 5 hotspots
  visible with 5 SVG leaders, 0 hotspot overlaps; dock 171 px high at y 712, panels bottom 696,
  no viewport clipping; zero console errors.
- Static snapshot build (plain HTTP server, no proxy): `SNAPSHOT · 10:51`, 36 items, 30 parts,
  6 crew, exploded worst 0.0000 m, observation arc complete, 5 leader lines, only the expected
  `/api/rooms → HTTP 404` warning, zero errors. 390×844: `overflowX:false`, dock 374×178 fits,
  panels close above dock, hotspots hidden, Index drawer opens with scrim.
- Vision PASS: `final-check-v2/final-overview-1440.png` (crew distributed working at kiosk, core,
  comms and power bay; framing clean), `final-crew-1440.png` (crew view + live Inspector card),
  `final-exploded-1440.png` (separated teardown, cyan guides, 5 labelled hotspots with leaders,
  crew observation arc), `final-mobile-390.png`.
- Evidence: `team/runs/2026-12-24-foundry-city/{VERIFICATION.md,REPORT.md,final-check-v2/}`;
  backups in `backups/v2/`.

---

## V3 Phase A — City Form (2026-12-24)
- **Model:** `scripts/build_city.py` (192,163 B) builds **86 named parts** in one Draco GLB: V2's 30
  parts preserved (29 meshes byte-identical; `Village_Base` expanded 3,236 → 7,444 tris to a
  26 × 17 m deck with avenues/crosswalks/pads) + **56 new** parts across four districts:
  - **Power & Coolant Yard** (west/NW, 15): chiller, tanks A/B/C, pump, turbine, valves, substation,
    transformer, vent, pipes A/B/C, control, ladder.
  - **Comms Spire** (NE, 12): tower base, mast, main/secondary dish, relays A/B, blades A/B, beacon,
    holo emitter/lens, ladder.
  - **Fab & Depot** (SW, 20, incl. existing kiosk + awning): hall, roof, loading bay, steps, conveyor
    frame/belt, press frame/ram, weld arm, hopper, racks A/B, pallet, crates, crane mast/jib,
    control console, hall sign.
  - **Gate & Plaza** (SE/front, 18, incl. existing gate/watchtower/arcade/props): drone pad, dock
    clamps, cargo pods A/B, signal pylon, barrier arm, lockers, lamps A/B, district sign, bollards.
- **Manifest** (`public/models/foundry-city-parts-manifest.json`, 98,335 B): same schema, per-part
  `sector` (`city|core|power|comms|fab|gate`), top-level `sectors` with centers + **10 ports**
  (in/out, world coords + dir, ready for the Phase C laser network). **10 hotspots** total: V2's
  five unchanged + `power_chiller`, `comms_main_dish`, `fab_conveyor_belt`, `fab_press_frame`,
  `gate_drone_pad`.
- **App Phase A updates:** loader/index/static copy 86 parts + 6 crew = 92 items (All 92 / Structure
  14 / Systems 52 / Village 20 / Crew 6); camera rig reframed (base pos ≈ 3.0, 12.4, 49.8; open pos
  ≈ 3.9, 16.4, 57.4); larger shadow frustum (±18 m, far 78), 88 m floor grid + 16.7 m ring, a cool
  west-fill light for Fab/Power (GLB uses 18 materials vs 17); hotspot kickers show district names
  for new districts; `motionFor` fallbacks drive the 86-part explode. No Phase B–D features yet.
- **Verification (Phase A gate):** backups `backups/v3-phase-a/` (14 files) + knowledge
  `.bak-2026-12-24-v3-a`; Blender build + `npm run compress` + `validate_village_glb.py` exit 0
  (86 nodes / 86 roots / 86 meshes, pivots max delta 0.00000 m, exploded = original + offset);
  `npm run build` exit 0 (index 11.45 kB / gzip 3.37, CSS 30.13 kB / 6.75, JS 1,130.92 kB / 306.37;
  `dist/` 39 MB because VRM crew 37.2 MB + GLB 780 KB); **`npm run verify` 72 PASS / 0 FAIL**.
  Real browser (1440×900, visible tab): 86 parts, 92 items, tabs correct, crew 6/6 active; at 0%
  hotspots hidden; at 100% worst delta 0.0000 m, 10 hotspot labels inside stage channel, 0 overlaps,
  10 SVG leaders; selecting `power_chiller` opens “Coolant Chiller Tower”; dev console errors 0.
  Static build (plain server): `SNAPSHOT · 10:51`, 92 items, only expected `/api/rooms → 404`
  warning, zero errors. 390×844: no horizontal overflow, dock 374×178 fits, panels closed above
  dock, hotspots hidden. Vision PASS: `team/runs/2026-12-24-foundry-city/v3a-evidence/`
  (`v3a-browser-overview-1440.png`, `v3a-browser-exploded-100-1440.png`,
  `v3a-browser-mobile-390.png`, `v3a-browser-power-chiller.png`, static shot) + model renders
  `v3a-city-assembled.png` / `v3a-city-exploded.png` / `env-preview.png`. Gate report:
  `PHASE-A-GATE.md`; logs `build-v3a.log`, `verify-v3a.log`. **Stopped at Phase A gate — waiting
  owner go for Phase B.**

---

## V3 Phase B — Ring World / Live Ops (2026-12-24 night)
- **Model/manifest:** `scripts/build_city.py` (Phase B build) → 90 named parts, schema
  `foundry-city-parts/2`: city 8 (crown, hub, 6 bridges) · core 21 · power 15 · comms 12 · fab 15 ·
  gate 9 · depot 10; categories structure 26 · system 55 · village 9; 68,198 tris; raw 4,063,120 B
  → 816,288 B Draco (20.1%); 18 materials. Six blocks at ring radius 11.0 m around hub (Gate front,
  Depot front-right, Comms back-right, Core back, Power back-left, Fab front-left), sector entries
  with `owner_agent`, 2 chain ports each (12 total, Fab→Power→Core→Comms→Depot→Gate→Fab in), service
  stages 0/1/2 in every block. **No** `hotspot`, `description`, `specs`, `operator`, `zone` fields.
  Dropped decorative parts (old base plate, props, arcade/sign, kiosk/awning, ladders, steps, lockers,
  bollards, signs); added 6 terraces, 3 depot parts, city crown/hub/6 bridges.
- **Space / VELA-9:** new `src/space.js` (procedural only, no external assets/textures): procedural
  ocean-world shader + 2 cloud shells + atmosphere rim + Milky Way sky-dome band + two star layers
  (5,200 + 6,500 points) + relay satellite orbit; `createSpace({scene,camera,renderer,reducedMotion,
  seed,quality})` exposes update/getClock/setPhase/reset/setReducedMotion/dispose/stats. World clock
  160 s loop, galaxy precession 640 s, clouds 1.0×/1.32×, sat 48 s. Parent framing adjustment (gate):
  **R = 22 m, centre y = −22.6**, sat orbit 26; added circular `city-crown-skirt` (CylinderGeometry
  r 16.04→16.18, h 2.8) under crown for planet join; camera home **(7, 22, 78) → (0, 1.5, −1)**,
  fov 35 desktop. Why: at R=32 the globe limb was outside/behind the HUD (vision failed curvature);
  R=22 + wider home framing gives a visible curved blue limb on both sides while keeping all six
  blocks/devices readable (strict vision PASS at 1440).
- **Functional shell:** `index.html` rewritten (`HERMES // FOUNDRY CITY`, `FOUNDRY CITY LIVE OPS`,
  pills real snapshot + `6 BLOCKS · 6 OPERATORS`, FX, clock); view strip Overview + 6 blocks; Systems
  panel 6 block rows (owner · role, STANDBY) + 6 operator rows (IDLE); Ops Inspector monitor overview
  (real ops snapshot/rooms + environment + city grid) and block/agent states (ports, owner, parts,
  counts/positions); compact Ops Dock (world clock day %, solar %, loop 160s, pipeline standby,
  RESET VIEW); mobile drawers; reduced motion freezes space at hero phase; crew VRM loaded 6/6 and
  idle (activity paused — Phase C brings routes/tasks). All museum UI/code removed (hotspots, SVG
  leaders, callouts, 92-item catalogue/filters, dossier, 4-act master explode, choreo deck, tour,
  show VFX, phase-specific copy).
- **Verification (Phase B gate):** backup `backups/v3-phase-b/` (16 files) + knowledge
  `.bak-2026-12-24-v3-b`; model report + space report + app report in run folder; `npm run build`
  exit 0 (index 6.88 kB/2.23 gz, CSS 17.40 kB/4.38 gz, JS 1,124.72 kB/302.85 gz; dist 39 MB);
  **`npm run verify` 61 PASS / 0 FAIL** (`build-v3b.log`, `verify-v3b.log`); dev browser 1440: 90
  parts/6 blocks/6 agents/6 crew idle paused, 12 system rows, 7 views, real pills, clock updates
  (day/solar changed over 3 s), block/agent selection + inspector verified, zero console errors,
  old hotspot/callout/explode DOM count 0; static 3032: `SNAPSHOT · 10:51`, 90 parts/6 blocks, one
  expected `/api/rooms → 404` warning, zero errors; 390×844: overflowX false, dock [8,723–382,836],
  panel closed, 12 rows; space phases p0/p25/p50/p75 + reduced captured; vision strict PASS at
  1440 after R22 framing (six-block ring PASS, devices PASS, planet curvature/limb PASS, Milky
  Way/stars PASS; no seam/clipping), plus block/agent/mobile shots from app lane. Evidence:
  `v3b-evidence/`, `v3b-parent-r22-home.png`, `v3b-parent-space-*.png`, app lane screenshots
  `v3b-app-*.png`, space lane `v3b-space-*.png`, model `v3b-model-*.png`.
- **Gate stop:** Phase C/E not started. Next per revised plan: `city-model.js` (true model), 6
  operators routed/tasked per block, animated devices, pipeline + laser conduits/pulses, hold/
  dispatch/block-mode/service management actions, per-block local Service teardown, Inspector/Systems
  wiring. Then Phase D sky ops board. Full gate: `PHASE-B-GATE.md`.

---

## V3 Phase C — Living Ops (2026-12-24 late night)
- **City model (`src/city-model.js`):** pure, no Three/DOM. `createCityModel({manifest, crew, seed})` -> `tick(dt,{solarFactor,dayPhase})`, `state` (`blocks`, `agents`, `pipeline` edges with real `pulses` + conservation, `alerts`, `events`, `world`), actions `holdAgent/resumeAgent/dispatchAgent/recallAgent/setBlockMode/startService/advanceService/closeService/setPipelineRunning`, `getSnapshot`. Solar→Power: `powerGen = 150×(0.25+0.75×solarFactor)` W and Power throughput factor `0.35+0.65×solarFactor`; hold→0.35×; dispatch leaves home with 0 agents → 0.35× + UNATTENDED; boost 1.35× + heat +0.30/s → THERMAL at 82%; service 0 throughput, queue buffers, stage 0→1→2 opens manifest `serviceStage` parts, close restores previous mode; `openedParts=0` when closed; deterministic; alerts hysteresis; 48-event ring.
- **Activity/devices:** `createCityActivity({crewRecords,scene,THREE,model,blockCenters,reducedMotion})` places 6 VRM operators at block work spots, task gestures from model, walks ring/bridges with `agent.travel` on dispatch, held/idle/service safe-line; `createCityDevices({THREE,model,parts,reducedMotion})` animates devices from `block.devices` (fab press/crane/weld/conveyor, power turbine/pump, comms dish/beacon, core rings, gate barrier/leaves, depot pad/arms) and local Service Mode teardown via `part.serviceStage` level (stage s opens levels ≤s; close reverses); `getServiceInfo` returns accurate counts. Gate barrier arm hinges rotation.z (arm along −X).
- **Laser flow:** `createFlowNetwork({scene,THREE,manifest,model,reducedMotion,onSelectEdge})` 6 CatmullRom conduits port-to-port arcing outward/up, TubeGeometry + additive pulses per `pipeline.edges[key].pulses[].progress`, running/queued/blocked/idle colors, 12 port anchors, zero-opacity pick tubes with `pick(raycaster)`/`setSelectedEdge`, toggle via FLOW/L; disabled edges stay inert; no external assets.
- **UI:** Systems live 5 Hz (6 blocks mode/queue/heat/alerts + 6 operators status/task); Ops Inspector overview (real snapshot read-only separate + CITY OPS sim summary), block inspector (live throughput/queue/heat/solar/gen/health/task/service stage/opened parts/devices; MODE AUTO/BOOST/STANDBY; SERVICE OPEN/STEP/CLOSE; operators; alerts; ports), agent inspector (status/task, HOLD/RESUME, DISPATCH select, RECALL), edge inspector (selected conduit); Ops Dock world clock/solar→power/pipeline run+pause/alert ticker/FLOW/reset; keyboard F/R/L/Space/Esc/1–6; `window.__village` exposes model/actions/flow/devices/activity/space/select*; snapshot remains read-only input to nothing.
- **Mobile 390 fixes:** panel 142/132; Systems rows 30 px (all 12 fit 479/479); compact inspector (task + MODE + SERVICE controls visible, fits 479/479; service hides disabled MODE row, STEP/CLOSE visible); mobile hides Reframe/Overview, ports and per-block alert list (alerts still in dock + Systems badge); dock hides pipeline subline + city footer, alert wraps without ellipsis (196=196 px); real vision gate PASS (overview/systems/block/service).
- **Verification:** backup `backups/v3-phase-c/` (pre-lane activity/main/style/index + pre-mobile CSS/main, probe-flow, flow-node-test); lane reports `activity-v3-phase-c-report.md`, `flow-v3-phase-c-report.md`, `app-v3-phase-c-report.md`; build PASS (index 7.85 kB/2.45 gz, CSS 25.96/5.84, JS 1,171.73/319.20); **verify 74 PASS / 0 FAIL**; audit **128 PASS / 0 FAIL**; static 3032 ready (`SNAPSHOT · 10:51`, one expected 404 fallback warning, errors []); real-browser management proofs + all-six service steps + solar phases in `PHASE-C-GATE.md`; desktop home vision PASS; mobile vision PASS; evidence `v3c-evidence/` (24 files) + lane shots `v3c-activity-*`, `v3c-devices-*`, `v3c-flow-*`, `v3c-app-*`. Gate stop — Phase D not started.

---

## V3 Phase D — Sky Ops Board + Real Ops (2026-12-25 early morning)
- **Sky board (`src/skyboard.js`, 89,789 B):** 1280×720 canvas texture billboard at pose (5.03, 7.17, −30), 42.8×24.075, ~560×315 px at x540–1100/y126–441 on 1440; draws CITY OPS + REAL OPS pages; 32 region ids (17 city page, 15 real/replay); occlusion-aware `pick(raycaster)`; `setMode/setSelection/getRegionScreenPoint/redraw/getStats/dispose`; lower matte footer. `createSkyBoard({THREE,scene,camera,model,realops,reducedMotion,onOpenConsole})`.
- **Real Ops layer (`src/realops.js`, 22,156 B):** separate live data plane — SSE (`/api/state?room=...&stream=1` via proxy) + polling fallback; live/snapshot mode; read-only gates (GATE-A approved, GATE-B pending), tokens token total redacted, guardrails 18 keys, gantt 69, certs 2, 266 vault events; archive replay 15m/1h/6h/24h anchored `latest_recorded_event` (15m: 61 events / 22 tasks, window 24 Dec 03:46→04:01; playhead speed 60×); `refresh` timeout 6 s + 2.5 s retry after cold-boot abort; never writes or feeds the city model.
- **Sky Ops console (`src/opsconsole.js` 81,073 B + `src/opsconsole.css` 44,119 B):** CITY OPS read-only summary (pipeline, 6 blocks, alerts, recent events; jump focuses block) and REAL OPS ledger tabs OVERVIEW/GUARDRAILS/GATES/TOKENS/SCHEDULE/EVALUATIONS/MISSIONS/TRACE VAULT; replay controls; read-only gate ledger (no approve/reject); mobile floating sheet (390: 14 px radius, 6 px bottom gap, replay toolbar first, archive hides ledger with scrollable event list, 8 ledger tabs 4×2, city 2×3 blocks with wrapped jump buttons, READ-ONLY badge, KPI tiles fill panel; secondary cards hidden on phones only).
- **Palette (`src/palette.js`, 9,980 B):** Ctrl/Cmd+K or `#btn-palette`; 94 live commands (blocks/agents/modes/service/hold/resume/recall/30 dispatches labelled REAL model simulation/pipeline/flow/console/real tabs/replay ranges/sky visibility/reset); real HOLD Victoria proves fab 1.050→0.367 s⁻¹.
- **App wiring (`src/main.js` 121,012 B, `index.html` 8,209 B, `src/style.css` 35,494 B):** `createRealOps` boot + subscribe → `state.data = getView()`; per-frame `realops.tick` + `skyboard.update`; pointerup raycast sky board first → `handleSkyRegion` → real state changes; selection/service highlight sync 5 Hz; `#btn-sky` desktop, `#btn-sky-mobile` + `B` console; `#btn-palette` + Ctrl/Cmd+K; `window.__village` QA API incl. `skyboardRegionScreen`. Mobile (<900 px) hides in-world board by design; Sky Ops button opens console.
- **Parent fixes after lanes:** realops cold-boot timeout/retry; mobile hide board (`syncSkyResponsive`); mobile console sheet layout + tab grid + jump wrap + secondary-card hiding; all backed up `backups/v3-phase-d/` (`main.pre-mobile-skyhide.js`, `main.post-mobile-fix.js`, `realops.post-mobile-fix.js`, `opsconsole.css.pre-mobile-v2`, `opsconsole.post-mobile-fix.css`; lane pre-D backups too).
- **Verification:** `npm run build` exit 0 2.77 s (CSS 62.65 kB/11.53 gz, JS 1,318.44 kB/365.09 gz, chunk warning non-fatal); **`npm run verify` 95 PASS / 0 FAIL**; `audit-city` 128 PASS; `audit-realops` 44 PASS; desktop live: SSE live, 0 errs/warns, 11 parent CDP region hits + lane 17/17 centres, refresh 310 ms, FPS 44.8 avg/worst 34 ms; mobile 390 real vision PASS both montages; static dist: snapshot mode, 2 certs/GATE-B pending, archive graceful 404 message, 1 expected `/api/rooms` warning, 0 errors; desktop vision PASS both montages. Gate `PHASE-D-GATE.md`; evidence `v3d-evidence/` (29 files) + lane screenshots/reports; static 3032 started for gate and stopped; dev 3027 remains owner preview. **V3 A–D complete — owner-confirmed 2026-12-25; no more changes; old builds untouched, nothing deleted; deletion parked; no commit/push/deploy.**

