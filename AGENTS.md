# AGENTS.md — foundry-city (V3 Phase D · Sky Ops Board + Real Ops)

Standalone dark/red **Foundry City** live-ops diorama — six-block ring city on planet VELA-9 with
6 CC0 VRoid operators, one deterministic city model, laser pipeline network, per-block Service Mode,
in-world sky ops board and a separate read-only Real Ops layer (V3 Phase D). Read `README.md` first;
design + sources live in the knowledge domain [`workspace/research/knowledge/domains/foundry-city/`](../../research/knowledge/domains/foundry-city/SPEC.md) (`SPEC.md`, `SOURCES.md`, `LESSONS.md`).

## Hard boundaries
- Never modify `workspace/team/live/foundry/`, the Orbital Foundry dashboard at `127.0.0.1:8791`,
  `projects/foundry-exploded/`, workspace law files, vault/brain or Hermes home.
- Port **3027** only for this app (foundry-exploded keeps 3025/3026). No long-lived dev server
  during parallel builds; kill any preview/static test server you start (dev on 3027 is the
  owner's preview). Never delete projects/builds without owner confirmation.
- Read-only data only: `/api/rooms`, `/api/state?room=...`, `/api/monitor`, or the baked
  `public/data/foundry-snapshot.json`. Never invent counts, dollars, working states or gates.
  Crew routes/tasks/VFX are diorama ambience — never claim they are live agent telemetry.
- No secrets, prompts or reasoning dumps in files; names/roles/statuses/counts only.
- No deploy, push, publish, spend, external send or commit without owner approval.

## Commands
- `npm run dev` — Vite on `127.0.0.1:3027` (dev `/api` proxy to 8791; falls back to snapshot).
- `npm run build` — `dist/` static site (copies public/models + draco + data).
- `npm run verify` — 95 checks (Phase D): manifest ↔ GLB ↔ crew ↔ snapshot ↔ static shell ↔
  city model/activity/devices/flow ↔ sky board/realops/console/palette hooks ↔ dist; must print
  `ALL CHECKS PASSED` after `npm run build`. `node scripts/audit-city.mjs` (128) and
  `node scripts/audit-realops.mjs` (44) are separate audit proofs.
- `npm run snapshot` — refresh `public/data/foundry-snapshot.json` from the read-only API.
- `npm run compress` — re-run Draco compression (`model-src/foundry-city.raw.glb` →
  `public/models/foundry-city.glb`).
- `"C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b -P scripts/build_city.py
  -- --preview <png>` — rebuild 30-part raw GLB + manifest from Blender (applies
  `EXPLODE_SPREAD = 1.45`; then run `npm run compress`).
- `python scripts/optimize_vrm.py <src_dir> <out_dir> <slug>:<file.vrm> [...] --max 512` — resize
  VRoid embedded textures (GLB buffer rewrite; rigs/accessors/VRM meta untouched).

## Rules and lessons (V2)
- **Manifest is the contract.** `src/main.js` reads `public/models/foundry-city-parts-manifest.json`
  generically: **30 nodes** named `parts[].name` at the GLB scene root, pivots within 0.02 m of
  `original`, `exploded = original + explodeOffset`, `specs`, optional `hotspot {anchor,label,metric}`.
  Do not hard-code part names/counts/hotspot lists in the app; only view definitions and
  `motionFor` role/name heuristics reference names (with generic role/category fallbacks).
  Categories: structure 5 · system 16 · village 9; hotspots stay on exactly 5 parts:
  `Bunker_RoofHatch`, `Bunker_Core`, `Bunker_PowerCell`, `Bunker_CommsArray`, `Village_GateArch`.
- **Glossary / semantics:** 30 parts + 6 crew = **36 inspectable items** (static HTML mirrors:
  All 36 / Structure 5 / Systems 16 / Village 9 / Crew 6). Top pill wording is `CREW · 6 ACTIVE`
  (not LIVE) to avoid confusing diorama activity with ops `0 WORKING`. Actions are
  `EXPLODE`/`ASSEMBLE`; `[disabled]` dock actions are hidden (`display:none`) so only the valid
  inverse action shows at 0% / 100%.
- **Explode choreography:** `ACTS` = Release 0–22 / Unseal 22–46 / Extract 46–76 / Deploy 76–100.
  `motionFor(p,index)` returns `{start, dur, arc, spin, act, motionLabel}`; each `start+dur ≤ 1`.
  `buildExplodeTimeline()` scrubs a paused GSAP timeline on `choreoProxy.t`; `renderExplodeFromState()`
  is deterministic (`position = lerp(original, exploded) + arc·sin(πe)`, `rotation =
  originalRotation + spin·e`, power2.inOut local easing). **At 100% every part must equal
  `manifest.exploded`** (worst delta 0.0000 m). Act buttons animate to `end − 0.6%` (last act 100%)
  so the active act label stays correct. `EXPLODE_SPREAD = 1.45` in `build_city.py` and the
  manifest match; if you rescale offsets, rescale both and re-run verify + camera framing checks.
- **Activity system (`src/activity.js`):** exact API is `createCrewActivity({crewRecords, scene,
  THREE, reducedMotion})` → `{update(dt,t,{explode}), getStatus(idOrRecord), getAllStatus(),
  setPaused, isPaused, dispose}`. Main loop calls `state.activity.update(simDt, simT, {explode})`
  instead of per-crew idle; `initActivity()` runs after all 6 VRMs load. Hysteresis: enter observe
  arc above 0.35, resume routes below 0.2; observes z ≈ 4.23 in slots x −2.95…+2.95, with 1.35×
  speed while clearing. Paused freezes positions (do not run path timers); reduced motion keeps
  crew static. Bone pose deltas are authored in the normalized humanoid frame documented in
  `characters.js`; do not change `ARM_DOWN` (±1.34) signs without a render check. Props/sparks are
  owned and disposed by the module (`dispose()`).
- **Background tabs freeze rAF/GSAP.** Browser checks must call `Page.bringToFront` and assert
  `document.visibilityState === 'visible'`; otherwise crew look "standing by", explode button
  tweens never finish, and screenshots look static. Set `Emulation.setDeviceMetricsOverride`
  *after* `new_tab` (new tabs open at 764×429 default).
- **Hotspots / callouts:** 5 manifest hotspots + dynamic SVG `#hotspot-lines` leader lines and
  anchor dots (labels fan horizontally/vertically to avoid collisions, tested 0 overlaps at 100%).
  Hotspots are hidden at stowed (`explode < 0.035 && !selected`), while an operator is selected,
  under isolate, and on ≤900 px (CSS hides `.hotspot`, `.track-flags, .track-label`). Callout clamped inside
  the stage channel and `dockTop() - 14` (dock is now ~171 px high; side panels bottom = 204 px
  desktop / 238 px mobile). Never let pills slide under the Inspector or dock.
- **Viewport / CSS LESSONS 15–17 (kept + extended):** keep `.index-list > * { flex: 0 0 auto; }`,
  `#inspector-body > * { flex: 0 0 auto; }`, `scrollbar-gutter: stable`, mobile drawer scrim,
  reduced-motion rules. The choreo deck is ~171 px high at 1440×900 and ~178 px at 390×844; panels and hotspots
  use dynamic `dockTop()` so dock height changes never overlap. `.btn[disabled]` hidden in dock.
  Keep Index/Inspector drawers + tap-to-inspect working on mobile; no horizontal overflow.
- **Crew rig (characters.js):** `GLTFLoader` + `VRMLoaderPlugin`, `rotateVRM0(vrm)` (VRM 0.x faces
  −Z), `frustumCulled=false` on skinned meshes, 20 humanoid bones incl. legs/feet, pose override
  third arg of `crew.update(dt,t,pose)` applies deltas + `hipsPos` and resets unused bones; idle
  with `pose=null` breathes/looks/blinks; all on one shared `dt`/`t`. Final cast: `shino` (Core
  Technician), `shibu` (Hatch Warden), `fumiriya` (Comms Operator), `vita` (Power Cell Tech),
  `darkness-shibu` (Relay Runner), `victoria-rubin` (Quartermaster) — VRoid Studio CC0 samples,
  textures ≤512 px, 37,240,976 B total. Broadside 2037 set was evaluated and rejected.
- **Static snapshot load** emits one expected `/api/rooms → HTTP 404` warning; it is not an error.
  Any other console error/warning is a defect. (Don't double-inject console wrappers in tests —
  it causes a bogus `Identifier already declared` error.)
- Run `npm run verify` and `npm run build` after any model/data/UI change; verify in a real
  browser at **1440×900 and 390×844** (crew active/paused, 0→50→100, hotspot lines, operator
  select, mobile drawers, overflow, observation arc). Record evidence in
  `team/runs/2026-12-24-foundry-city/` (`final-check-v2/`, `v2-evidence/`, logs) and new
  pitfalls in `LESSONS.md`.

---

## V3 PHASE A RULES (CITY FORM — 2026-12-24)
- **Current counts:** 86 parts (structure 14 · system 52 · village 20; sector counts city 1 / core 20
  / power 15 / comms 12 / fab 20 / gate 18) + 6 crew = **92 inspectable items**; **10 hotspots**
  (5 V2 hotspots unchanged + power_chiller, comms_main_dish, fab_conveyor_belt, fab_press_frame,
  gate_drone_pad); manifest `part_count 86`, `sectors` 5 + 10 ports (in/out). `npm run verify` =
  72 checks, ALL PASSED. Never regress these counts without updating HTML, verify and docs together.
- **Model build:** `scripts/build_city.py` now 192 KB — V2's 30 parts are preserved (names,
  pivots, offsets, hotspots; 29 mesh buffers byte-identical); `Village_Base` is the 26 × 17 m city
  deck. Four districts: Power/Coolant (west/NW), Comms Spire (NE), Fab & Depot (SW), Gate & Plaza
  (SE/new equipment). Keep the front crew apron x −3.2..3.2, z 3.6..5.0 free. Rebuild pipeline:
  Blender → `npm run compress` → `validate_village_glb.py` → `npm run build` → `npm run verify`.
- **Manifest v3 additive fields:** per-part `sector` ∈ city|core|power|comms|fab|gate required;
  top-level `sectors[]` `{id,label,description,center,radius,ports[{id,label,pos,dir,flow:'in'|'out'}]}`;
  hotspot anchors remain **local offsets** (not world positions). Keep old part fields intact.
- **Verify is manifest-driven:** category counts and static index tab counts derive from the
  manifest; sector checks require 5 districts, each ≥8 parts and ≥1 in + ≥1 out port; hotspot check
  requires 8–10 total and exact V2 five; static header must equal `${parts.length+6} ITEMS`.
- **Camera/lighting (V3 city):** base pos (3.0, 12.4, 49.8) target (0.55, 3.0, 0); open pos
  (3.9, 16.4, 57.4) target (0.55, 4.4, 0); 88 m grid + ring 16.7/16.92; shadow ±18/far 78; west
  fill 0.82 + hemi .74 + ambient .31 + key 2.32; rim 1.38. Tuned so city clears panels/deck with
  margins at 1440×900 and west districts are not crushed. Re-check via screenshots after any camera
  or district layout change. V2 camera values no longer valid.
- **Phase status:** Phase A (city form) complete and gated in `PHASE-A-GATE.md`. **Do not start Phase
  B (crew distribution/device animation), C (pipeline/laser/sky board) or D (sector teardown/UI)
  without owner go.** Existing V2 crew routes still run at the front apron (they will be distributed
  in Phase B); the 10 hotspots are generated from manifest; crew/activity/verify V2 features intact.
- Backups for Phase A: `team/runs/2026-12-24-foundry-city/backups/v3-phase-a/` (pre-V3 code,
  manifests, GLBs, docs) + knowledge `.bak-2026-12-24-v3-a`. Evidence: `v3a-evidence/`, model renders
  `v3a-city-assembled.png`, `v3a-city-exploded.png`, logs `build-v3a.log`, `verify-v3a.log`.

---

## V3 PHASE B RULES (RING WORLD / LIVE OPS)
- **Current contract:** schema `foundry-city-parts/2`; **90 parts** = city 8 · core 21 · power 15 ·
  comms 12 · fab 15 · gate 9 · depot 10; 6 block sectors at ring radius 11 around hub (Gate front,
  Depot, Comms, Core back, Power, Fab); each sector entry has `owner_agent` + 2 chain ports
  (fab→power→core→comms→depot→gate→fab) = 12 ports; parts have only `name,label,category,sector,
  role,original,explodeOffset,exploded,serviceStage` — **no** hotspot/description/specs/zone fields.
  Categories structure 26 · system 55 · village 9; serviceStage 0/1/2 every block. Verify = 61 checks.
- **No city-wide take-apart anywhere.** All master EXPLODE / 4-act choreography / tour / show VFX /
  hotspot callouts / SVG leaders / callout box / 92-item catalogue & filters / part dossier / old
  Phase A plate are removed from DOM, JS and CSS (verify asserts absence). `explodeOffset/exploded/
  serviceStage` are reserved for future per-block Service Mode only — do not reintroduce a global
  explode UI. Phase C adds Service Mode per block; Phase B crew is idle on the hub road (`activity
  paused`).
- **Space (`src/space.js`):** procedural VELA-9 planet **R = 22, centre y = −22.6**, clouds R×1.008/
  1.018, atmosphere ×1.045, sky/galaxy dome r 600, world clock 160 s, galaxy 640 s, cloud drift
  1.0×/1.32×, relay sat orbit 26 / 48 s / 18°. `createSpace` does not touch DOM/renderer DPR; update
  `space.update(dt,t)` once per frame; read `getClock()` for HUD/solar; `setPhase()`/`reset()`,
  `setReducedMotion()` freeze at hero phase 0.32 (reduced). No external textures/URLs. The planet is
  procedural only; city crown skirt (`city-crown-skirt` cylinder r16.04→16.18, h2.8, y −6.65) added
  in main.js to join crown to R22 surface.
- **Camera home:** desktop `RIG_HOME_POS (7,22,78) → target (0,1.5,−1)`, fov 35; planet limb visible
  both sides in 1440 (strict vision gate). If changing planet R / crown / HUD widths, re-run the
  curvature framing check with vision — do not accept a flat blue haze or hidden limb.
- **Functional shell:** Systems panel 6 blocks + 6 operators (no part rows), Ops Inspector (monitor
  overview = real ops snapshot/rooms + environment + city grid; block/agent states = honest
  STANDBY/IDLE + ports/parts/rig/position), Ops Dock world clock/solar/loop/pipeline standby +
  reset view. Real ops snapshot remains separate from city sim; no fake task/health numbers. Old
  `window.__village` API replaced: exposes `blocks(), agents(), selectBlock, selectAgent, clearSelection,
  focusBlock, focusAgent, setView, goHome, space, getClock, crewReady, ...` (no applyExplode/selectPart/
  hotspots). Keep mobile drawers (`data-view` 7 buttons, 12 rows), reduced-motion, FX toggle.
- **Phase status (at Phase B, history):** Phase B gate complete (PHASE-B-GATE.md, evidence `v3b-evidence/` +
  lane reports); Phase C/D were still pending at that point. Backups `backups/v3-phase-b/` (16 files);
  knowledge `.bak-2026-12-24-v3-b`. Current status: see Phase D plan status below.

---

## V3 PHASE C RULES (LIVING OPS / MANAGEMENT LOOP)
- **One true model:** `src/city-model.js` is the only source for city numbers/motion/flow/service. It is pure
  (no three/DOM/window) and seeded/deterministic; `tick(dt,{solarFactor,dayPhase})` receives the space clock.
  Every UI readout, device pose, agent task, pipeline pulse, alert and Service stage must come from
  `model.state`; never invent values. `node scripts/audit-city.mjs` (128 checks) is part of `npm run verify`
  (74 PASS total). Run both after any model/UI change.
- **Solar → Power is real:** `powerGen = 150×(0.25+0.75×solarFactor)`, Power throughput factor
  `0.35+0.65×solarFactor`; other blocks not directly solar-scaled. Keep it wired each frame from
  `space.getClock()`; low solar adds SOLAR_LOW. Stronger than displaying a percentage.
- **Management actions must change state (and stay audited):** HOLD → 0.35× + OPERATOR_HOLD; DISPATCH →
  home block 0 agents/0.35× + UNATTENDED immediately, operator walks via `travel` (3 s), arrival gives target
  extra presence (>1 workers → 1.15×), home stays unattended until RECALL; BOOST 1.35×, heat +0.30/s,
  THERMAL at ≥0.82, auto cools 0.09/s; STANDBY 0.15×; SERVICE 0 throughput, queue buffers (QueUE_BACKLOG ≥4),
  start→stage 0, advance 0→1→2 (clamped), close restores prev mode and `openedParts=0`; pipeline pause stops
  new order injection, in-flight pulses still land. Do not add a control that does not mutate the model.
- **Service Mode is the only take-apart:** all six blocks must open at stage 0, step 1/2 through manifest
  `serviceStage` parts, and close (audit + browser loop must keep passing). `src/devices.js` owns part
  transforms from `serviceStage`; never reintroduce city-wide explode/4-act/choreo/tour/hotspots/catalogue.
- **UI contracts:** Systems rows `data-block`/`data-agent`; inspector actions `data-action`
  (`hold,resume,dispatch,recall,mode-auto,mode-boost,mode-standby,service-open,service-step,service-close,clear,
  focus`), agent dispatch `<select id="dispatch-target">`; dock ids `btn-pipeline`, `btn-flow`, `dock-alert`,
  `dock-pipeline`; edge select via `window.__village.selectEdge(id)`. Real ops snapshot stays read-only and
  visually separated (`REAL OPS · SNAPSHOT / API · READ-ONLY` vs `CITY OPS · LIVE SIMULATION`); never feed it
  into the model.
- **Mobile 390 vision gate is mandatory:** all 6 blocks + 6 operators in Systems; Local task + MODE buttons +
  SERVICE OPEN visible without scroll; Service Open shows stage 0/2, STEP/CLOSE and wrapped dock alert; no
  clipped/partial buttons. Mobile CSS hides secondary Reframe/Overview, ports, per-block alert list and the
  disabled MODE row in service (keep dock alert ticker + Systems badge); fits verified 479/479. Re-run a real
  vision read after any mobile CSS/inspector markup change (Phase B deferred it; Phase C gate requires it).
- **Plan status:** V3 A–D + E-1 + E-2 + E-3 confirmed PASS. **Phase E-4a COMPLETE — awaiting E-4a gate confirmation; E-4b MCP deferred pending use case; public-repo flip/deletion not started.** Project moved to `projects/foundry-city`; gate report `team/runs/2026-12-25-foundry-city-pro/E3-GATE.md`;
  evidence `e3-evidence/`; backups `backups/e3/` + docs/knowledge `.bak-2026-12-25-e3`; old builds untouched; nothing
  deleted; no git init/commit/push/deploy; vault untouched; deletion stays parked for separate owner GO. See
  `PHASE E-3 RULES` below.

---

## V3 PHASE D RULES (SKY OPS BOARD + REAL OPS)
- **Sky board is first-class UI:** `createSkyBoard({THREE,scene,camera,model,realops,reducedMotion,onOpenConsole})`
  in `src/skyboard.js`; 32 region ids across CITY OPS and REAL OPS pages. Pointer picking must raycast the
  sky board **first** (occlusion-aware `pick`), then flow/blocks; every `handleSkyRegion` branch mutates real
  state (`tab-*`, `block-*`, `agent-*`, `btn-sky-pipeline`, `btn-sky-flow`, console buttons, real tabs/replay/
  refresh). `getRegionScreenPoint` is the QA contract; `skyboardRegionScreen(id)` cross-checks projection.
- **Real Ops stays separate + read-only:** `src/realops.js` reads `/api/rooms`, `/api/monitor`, `/api/state`,
  `/api/replay` (or baked snapshot); never feed its values into `city-model.js`. All Real Ops surfaces carry
  READ-ONLY / SEPARATE FROM CITY SIM; gate approvals happen only in Hermes Desktop — never add approve/reject.
  Static snapshot mode must show 2 certs + GATE-002 pending and fail archive gracefully (no fake events).
- **Console + palette:** `src/opsconsole.js` + `opsconsole.css` (CITY OPS / REAL OPS ledger tabs, replay deck,
  read-only gate ledger); `src/palette.js` (Ctrl/Cmd+K, 94 live commands; labels must not claim real actions for
  model simulation — dispatch commands are labelled REAL model simulation). Mobile Sky Ops button opens the
  console; palette is desktop-only.
- **Mobile 390 vision gate (Phase D):** in-world board is hidden below 900 px (`syncSkyResponsive`), mobile uses
  the floating console sheet. Keep: 8 ledger tabs 4×2 readable, replay toolbar above ledger (archive fills sheet
  with scrolling events), City 2×3 block cards + all 6 JUMP TO labels wrapped inside buttons, 6 px bottom gap
  + 14 px radius, READ-ONLY badge, KPI tiles filling overview. Phones intentionally hide secondary cards only:
  City Alerts / Recent City Events; Real Ops Rooms table / System Health / Doctor / Freshness (full data on
  desktop + other tabs). Re-run real vision read after any mobile console CSS/markup change.
- **Real Ops robustness:** fetch timeouts 6 s (replay 8 s); live refresh failure schedules 2.5 s retry; SSE may
  read offline transiently while polling continues. `refresh()` success must keep city model untouched.
- **QA helpers:** `window.__village` exposes `realops`, `skyboard`, `skyConsole`, `palette`, `skyboardRegionScreen`,
  `skyboardPickAt`, `clickSkyRegion`, `handleSkyRegion`, `paletteCommands`; use CDP `Input.dispatchMouseEvent` at
  region screen points for real raycast proof. Re-run `npm run build` before `npm run verify`; static 3032 test
  servers must be killed after checks; dev 3027 stays the owner preview.

---

## PHASE E-1 RULES (FLEET TRUTH LAYER — OWNER-APPROVED 2026-12-25)
- **One real fleet selector:** `realops.getFleet()` (from `/api/state` rooms/members + `/api/monitor`) is the
  only source for real fleet values; `normalizeLiveRoom` preserves `working/elapsed/tools/description/usage.sessions`
  etc. Never re-derive real counts from the city model or old snapshot. `scripts/audit-fleet.mjs` (36 checks)
  guards fields, counts, offline mode, labels, crew binding, snapshot privacy and licences.
- **Crew rigs runtime binding:** `data-f="ov-crew-rigs"` is written in `liveOverviewInspector()` from
  `state.crew.length` / `state.crewTotal` (runtime VRM loader/manifest), NOT from the ops snapshot. Test
  temporarily pops/restores `state.crew` and expects 5/6 → 6/6.
- **Handwritten placeholders forbidden:** `index.html` ships `FLEET —`, `SEATS —`, `CITY OPS · SIM`, `TOKENS —`,
  `GATE —`; JS fills real values only after live/snapshot/offline resolution. Offline mode shows `FLEET OFFLINE` /
  `NO LIVE FLEET DATA` / `TOKENS —` and no fake room/seat/session numbers; City Sim still runs.
- **SIM labels:** city side is always `CITY OPS · SIM` / `CITY OPS · SIM CREW` / `SIM WORKING` / `Diorama operator`
  / `Sim task`; real side stays `REAL OPS · LIVE API/SNAPSHOT · READ-ONLY` and gates remain read-only.
- **Snapshot privacy (D2):** `scripts/snapshot.mjs` must stay sanitized (`privacy:'sanitized-local'`), fail closed
  if any path/owner/prompt leaks; snapshot members store operational fields + tool names only (no note/chat/args).
  No real snapshot in public repo (E-3). Never publish `public/data/foundry-snapshot.json`.
- **Licence (D3):** project MIT (`LICENSE`); no GSAP dependency/import (local camera tween only); Draco Apache-2.0
  text at `public/draco/LICENSE`; update `THIRD_PARTY_NOTICES.md` on dependency/asset changes.
- **Out of scope until their gates:** E-2 layout/visual pass, E-3 rename/README/public hygiene, E-4 MCP/links,
  deletion of old builds. `team/live/foundry/` is live upstream — never edit/delete.

---

## PHASE E-2 RULES (PROFESSIONAL OPERATIONS SURFACE — OWNER-APPROVED 2026-12-25)
- **Fleet-first UI:** left rail defaults to `FLEET REAL` (real rooms/seats from `realops.getFleet()`); `CITY OPS SIM`
  tab holds the 12-row sim list. Selecting city block/agent switches rail to `CITY OPS SIM`; `goHome`/Back clears
  fleet selection and returns to Fleet overview. Fleet room/seat Inspector views must stay read-only and use the
  shared plain-text excerpt (no raw Markdown, no args/prompt text, no snapshot note/chat).
- **Sky board geometry is coupled to the wide home camera.** `SKYBOARD_POSE` is solved for the wide
  `RIG_HOME_POS/TARGET` (`aspect >= 1.35`) and 1440×900: board rect x[392..976] y[98..426.5] (584×328.5), above
  the ring silhouette and below the view strip. If the camera or panel widths change, re-solve `SKYBOARD_POSE`,
  update `SKYBOARD_HOME_CAMERA`, and re-run strict vision at 1440 + 390. Portrait/mobile home poses stay unchanged;
  board stays hidden <900 px.
- **Compact board renderer is active** (`drawCompactHeader/CityPage/RealPage/Footer`); dense legacy pages remain
  unused. Keep all raycast region ids functional: city page 17 (2 tabs + 3 actions + 6 blocks + 6 agents), real page
  16 (2 tabs + 3 actions + 8 ledger tabs + 3 replay). Do not overlap KPI strip with SIM CREW header; City board
  footer left/right must stay separated (`LOCAL SIM · NOT TELEMETRY`). Real board uses ledger values
  (`GATES` from `ledger.gates.gates`, `PENDING` from `ledger.gates.pending`, not missing `counts.gates`).
- **Layout/type floor:** no hardcoded HTML metrics, no unreviewed truncation; `#inspector-body` overview/room must
  fit without scroll at 1440 (646/646); sim task lines wrap (2-line clamp), never ellipsis; static/offline modes
  must render with no errors and only the expected 404 warnings. Contrast/colour roles: teal live/available, blue
  sim layer, amber warning/reserve, red brand/action/alerts.
- **Test counts are frozen:** verify **104**, audit-city **128**, audit-realops **44**, audit-fleet **36** — do not
  delete/weaken checks to pass; E-2 must not edit city-model/activity/devices/flow/space or snapshot content.
- **Out of scope until E-3/E-4:** README rewrite, rename to `foundry-city`, snapshot removal from public repo,
  `.gitignore`/backup cleanup, root links/MCP; old-build deletion parked until separate owner GO.

---

## PHASE E-3 RULES (PUBLIC-REPO READINESS — OWNER-APPROVED 2026-12-25)
- **Identity is `foundry-city` everywhere.** Project path `projects/foundry-city`; package/lock `foundry-city`;
  GLB `public/models/foundry-city.glb` (816,288 B) + `model-src/foundry-city.raw.glb`; manifests
  `foundry-city-parts-manifest.json` / `foundry-city-characters-manifest.json`; script `scripts/build_city.py`;
  schemas `foundry-city-parts/2`, `foundry-city-characters/2`, `foundry-city-live/2`, `foundry-city-snapshot/2`,
  `foundry-city-offline/2`. Do not reintroduce the previous village-suffixed project/package names in tracked
  files (ignored `*.bak-*` backups are local only). Never import the previous project folder or old build folders.
- **Tests use only the synthetic fixture.** `tests/fixtures/foundry-snapshot.fixture.json` must keep
  `"_synthetic": true`, `"_comment": "Synthetic test fixture, not real data"`, `privacy: "synthetic-fixture"`, synthetic
  room/seat/token/gate values (token total 125000; FIXTURE-GATE-1/2). `verify.mjs`, `audit-realops.mjs` and
  `audit-fleet.mjs` must never read `public/data/foundry-snapshot.json`. Frozen counts: **verify 104 / audit-city 128 /
  audit-realops 44 / audit-fleet 36**; never delete/weaken a check to pass.
- **`preverify` is intentional:** `package.json` `preverify` runs `npm run build` so a clean clone can `npm ci` then
  `npm run verify` → **104 PASS / 0 FAIL** (verify checks `dist/`). Do not remove it or fake dist checks.
- **Snapshot is local-only:** `public/data/foundry-snapshot.json` stays **gitignored**; `npm run snapshot` writes
  sanitized local data (schema `foundry-city-snapshot/2`) for local static preview; never commit it, ship it, or copy
  it into docs/tests. A clean clone has no snapshot and boots offline (`FLEET OFFLINE`, 0 rooms/seats/sessions, 2
  expected 404 warnings). Local `dist/` may contain it only while developing locally (`dist/` is ignored).
- **Public README/history:** README must stay 6–8 KB, newcomer-focused; screenshots from offline/City-Ops only with
  **no real fleet names, tokens, or seat names**; `docs/HISTORY.md` is redacted history (no local absolute paths,
  live token totals, or gate identifiers). No personal paths/usernames or secrets in any tracked doc.
- **Env/config:** `FOUNDRY_API` is read by `vite.config.js` via `loadEnv` (default `http://127.0.0.1:8791`) and by
  `scripts/snapshot.mjs`; `.env.example` is documentation only (no credentials); `.env*` is ignored except
  `.env.example`; `engines.node >=20.19`. Complete `.gitignore`: node_modules, dist, raw GLB, logs, snapshot, env,
  backups/`*.bak*`, `__pycache__`, `.vite`.
- **Out of scope until E-4/owner GO:** git init/commit/push/repo creation (owner), vault writes, root
  `llms.txt`/README/MCP, old-build deletion (separate explicit Go), and changing E-2 UI behavior.

---

## PHASE E-4a RULES (MACHINE CONNECTIONS — OWNER-APPROVED 2026-12-25)
- **Reciprocal links:** project contract (this file) ↔ knowledge domain `research/knowledge/domains/foundry-city/`
  (relative link above). Root `llms.txt` Active projects lists `projects/foundry-city/`. Root workspace `README.md`
  has no active-projects list (verified E-4a) and stays unchanged.
- **E-4b MCP is deferred pending a real use case.** Do not build or enable `foundry-city-mcp` now; the browser
  dashboard on 3027 covers human watch. Proposed read-only tools when a use case appears: `fleet_overview`,
  `fleet_room`, `fleet_gates`, `fleet_replay` (recorded in the knowledge domain SPEC). Revisit only on owner go.
- **Vault:** pointer draft only at `brain/00-inbox/agent/foundry-city-pointer-2026-12-25.md`; owner reviews/promotes.
  Vault sync is owner-controlled (`vault-git-sync` hourly, enabled) — never toggle it from this project.
- **Boundaries unchanged:** no deploy/publish/git init/commit/push/repo, no deletion, no secrets in notes; snapshot
  stays gitignored local-only; frozen counts 104/128/44/36.
