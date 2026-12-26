# Foundry City — Live Ops

A local-first 3D operations diorama and read-only control room for a Hermes agent fleet. A deterministic **City Ops** simulation runs beside a strictly separate, read-only **Real Ops** layer. Approvals, messages, and dispatches stay in Hermes Desktop.

![FIG 01 — ANVIL WORKS, dark stage, local City Ops simulation, Real Ops read-only fleet](docs/screenshots/fig01-anvil-works-dark.png)

*FIG 01 — ANVIL WORKS dark stage at the quiet-margin home view, captured **offline**. Real Ops honestly reports `FLEET OFFLINE` (no real fleet values); City Ops still runs locally. The gantry tally is source-aware — in SIM it shows SIM status cells, not real numbers; the full ledger stays in the Inspector.*

![FIG 01 light plate — ANVIL WORKS light-theme control room](docs/screenshots/fig01-anvil-works-light.png)

*FIG 01 light plate — the light palette is the design master; dark tokens are derived from it. Stage geometry, crew, switches, and tally board are unchanged across themes. The standalone offline plate is tracked at [docs/fig01-anvil-works-plate.html](docs/fig01-anvil-works-plate.html) (Gate A artifact, byte-identical to the reviewed plate). All README figures are offline captures — no real tokens, gate IDs, or seat names.*

![Pocket ops — 390 offline SIM](docs/screenshots/pocket-ops-390-dark.png)

*Pocket ops at 390 px (offline SIM): City / Fleet / Wire tabs with 44 px targets, the source-aware tally mirrored as readable text on the City pocket, and Live Wire stacking its lanes vertically when Wire is active. Ambiguous `LIVE OPS` is the static brand badge; the state strip reads SIM / FLEET OFFLINE.*

## Two layers, never mixed

| Layer | Labels | Source | Changes anything? |
| --- | --- | --- | --- |
| **City Ops · SIM** | `CITY OPS · SIM` | Deterministic local six-block city, flows, service modes, six CC0 VRM operators | Local simulation only |
| **Real Ops** | `REAL OPS`, `FLEET REAL`, `READ-ONLY` | Read-only local API (`/api/rooms`, `/api/state`, `/api/monitor`, replay) or a sanitized local snapshot | **Never** |

Without an API or snapshot the app boots **offline**: `FLEET OFFLINE`; the tally shows SIM status cells, and Inspector/ledger unknown fields show `—`. It never invents rooms, seats, sessions, tokens, or gates; City Ops still runs locally.

## Truth source — SIM / LIVE / REPLAY

The **TRUTH SOURCE** selector above the stage shows exactly one source at a time; boot accepts `?source=live|replay` and switching updates `source=` in the URL:

| Source | What it shows | What it drives |
| --- | --- | --- |
| **SIM** (default) | Deterministic City Ops diorama, six blocks, six VRM operators, SIM pour | City model only — the pour keeps running in LIVE too |
| **LIVE** | Read-only real fleet: 18 seat lamps (Discovery/Build/Launch x 6) from `members[].working`; inspection drones from sanitized tool events routed within the room pair (Discovery Core/Comms; Build Power/Fab; Launch Gate/Depot; fallback room primary); `lampDrift` warning when API working ≠ mapped lamps; Live Wire three-lane ticker; counts = API values | Observation only: never mutates City Ops, never produces or moves sim tokens |
| **REPLAY** | `/api/replay` DVR — 15m / 1h, scrub, play/pause, speed 1×/10×/60×/600×, **Jump to LIVE**; same sanitizer and inspection layer; watermark REPLAY | Read-only log replay |

- The sanitizer in `src/livewire.js` whitelists clock / seat / tool / kind / station only. Raw arg, note, message, text, summary or paths never render or enter the event object.
- Inspection drones: six instanced craft, max 3 active, spawn only from sanitized tool events, 1.6 s burst coalescing, pending queue capped at 64; idle = 0 drones. They inspect, never produce.
- Live Wire: three lanes (Discovery / Build / Launch), max 8 rows per lane, row = clock, seat, tool, kind with pulse bars; click a row to select that seat and frame its station. States: `LIVE · SSE LIVE`, `LIVE · POLL`, `STALE · SSE LOST` (visible stale banner if SSE drops), `FLEET OFFLINE`, `SNAPSHOT · NOT LIVE`.
- Idle shows **No seat is executing right now** with 0/18 lamps and no fabricated counts. Offline/snapshot show **FLEET OFFLINE** / **SNAPSHOT · NOT LIVE** with no live layer and replay disabled.
- Gate D performance: 36.3 FPS at 1440x900, 37.8 FPS at 390x844 (889 draw calls/frame, 922 meshes) with the composer Bokeh depth pass removed, static stage merged (198 meshes into 26 batches) and VRM skinned meshes condensed per material (462 → 128). Not 60 FPS yet: 595 GLB meshes + 42 flow drawables remain.

## Requirements

- **Node.js ≥ 20.19** and npm (Vite 7)
- Modern WebGL2 browser
- Optional: read-only local Hermes API at `http://127.0.0.1:8791`
- No API keys, accounts, or runtime CDN calls

## Quick start

```bash
npm ci
npm run dev          # http://127.0.0.1:3027
```

Without the local API this starts in offline mode; with it, Vite proxies `/api`.

```bash
npm run build        # writes dist/
npm run preview      # serves dist/ at http://127.0.0.1:3027
npm run verify       # builds first, then 104 PASS / 0 FAIL
```

`npm run verify` runs the build first (`preverify`) because it checks `dist/` too; a fresh `npm ci` clone passes all 104 checks directly.

## Modes

| Mode | Trigger | Behaviour |
| --- | --- | --- |
| **Live** | Local API reachable through `/api` | Rooms/seats, sessions, token ledger, gates, certificates, schedule, replay; SSE + polling fallback |
| **Snapshot** | `public/data/foundry-snapshot.json` present, API absent | Static fallback; header says `SNAPSHOT`; live-only fields show `—`; no SSE/replay |
| **Offline** | Neither API nor snapshot | Empty fleet, honestly labelled (`FLEET OFFLINE`); City Ops stays usable |

Boot order: API → local snapshot → offline. Wide screens use the fixed side rail + Inspector; below 900 px the stage keeps roughly the upper 34vh and a **pocket ops** bar provides **City / Fleet / Wire** tabs (drawers remain reachable from Ops Rail / Ops Inspector / Sky Ops).

## Optional API and snapshot privacy

Change the local API URL:

```bash
cp .env.example .env.local    # gitignored; then set FOUNDRY_API=http://127.0.0.1:8791
```

With the API running, capture a local static fallback:

```bash
npm run snapshot    # writes public/data/foundry-snapshot.json (sanitized, new city schema)
```

- `public/data/foundry-snapshot.json` is **gitignored** and must never be committed or published. The generator strips usernames, local paths, request text, logs, DB/cert paths and fails closed on leaks.
- `dist/` is gitignored too. If you build after generating a snapshot, `dist/data/foundry-snapshot.json` exists locally — delete the local snapshot and rebuild before sharing a build.
- A clean clone has no snapshot and boots **offline** by design.
- Tests never read the real snapshot. They use `tests/fixtures/foundry-snapshot.fixture.json`, marked `"_synthetic": true` and `"_comment": "Synthetic test fixture, not real data"`; all names, tokens, gates, and rooms there are fixture values.

## Controls

- **Truth source / Live Wire:** use the fixed **SIM / LIVE / REPLAY** selector (or the in-world source lever); in LIVE or REPLAY the Live Wire sheet shows three lanes (max 8 rows each) and replay DVR (15m / 1h, play/pause, scrub, speed 1×/10×/60×/600×, Jump to LIVE); click a row to focus the seat and mapped station. Switching source updates `source=` in the URL.
- **Tally board:** bolted above the gantry, enlarged for 1× legibility and **source-aware** (`src/tally.js`). SIM shows `CITY OPS · SIM` status cells (`TRUTH SIM / FORGE RUN|PAUSE / REAL ISOLATED / STAGE ANVIL`), LIVE shows the compact read-only ledger (`WORKING / SESSIONS / TOKENS / GATES`), REPLAY shows `ROWS / RANGE / STATE / MODE`; unknown tokens read `—`, and boot waits at `ACQUIRING`. On ≤900 px the City pocket mirrors the same tally as readable text. The full ledger stays in the Inspector; the topbar carries only the source pill + `LOCAL SIMULATION / CITY OPS · SIM` (no duplicate KPI pills).
- **Pointer:** orbit/zoom the city; click blocks, crew, switchboards, stations, or the tally board; click the control-plinth **source lever** to cycle SIM / LIVE / REPLAY; open the Inspector; drag mobile drawers. The legacy sky board is hidden and not the primary control surface.
- **Keyboard:** `B` console, `I` Isolate (solid-dim non-selected stations), `R` home, `F` FX, `L` flow, `Space` pause/resume SIM pipeline, `1`–`6` blocks, `Esc` close/clear, `Ctrl/Cmd+K` 94-command palette.
- **Service Mode:** staged, blocking-aware gate/leaf opening with an audit sweep. The tighter Service Mode framing is the **intended inspection pose** for gate/gauge detail; default `focusBlock` is overview framing, so weak detail there is expected.
- **Mobile Live Wire:** below 900 px Live Wire stacks its three lanes vertically inside a scrollable panel (readable rows, not three squeezed columns); City / Fleet / Wire tabs are 44 px targets with arrow-key tablist navigation and `aria-controls`.
- **Fleet rail:** `FLEET REAL` (default) shows real rooms, seat availability, sessions, provenance; `CITY OPS SIM` shows six simulated blocks and six sim crew rows (wrapped, no ellipsis). Selecting city content switches to the sim tab; `R`/Home returns to Fleet overview.
- **Inspector:** fleet overview, room view (seat grid + room record), seat view (activity, tools, note, last message; plain-text excerpts). Static snapshots label uncaptured fields instead of guessing.
- **Real Ops console/board tabs:** overview, guardrails, gates, tokens, schedule, evals, missions, trace, replay archive; no gate actions here.

## Project map

| Path | Purpose |
| --- | --- |
| `src/main.js` | Shell, API/snapshot/offline boot, rail/inspector rendering, selection and controls |
| `src/realops.js` | Read-only fleet state, normalizers, `getFleet`/`getLedger`/`getView` |
| `src/skyboard.js` | Legacy CanvasTexture sky board + console hit regions (hidden by default; not the primary control surface) |
| `src/livewire.js` | Gate C/D live truth: sanitizer, seat lamps, replay extractor, ticker lanes, inspection drone queue, source controller |
| `src/stage.js` | ANVIL WORKS stage, 3 switchboards, 18 seat lamps, 6 inspection drones, mechanical tally board; static merge for performance |
| `src/opsconsole.js`, `src/palette.js`, `src/space.js`, `src/city-model.js`, `src/activity.js`, `src/devices.js`, `src/flow.js`, `src/characters.js` | Real Ops console, palette, space, local city sim/crew |
| `public/models/foundry-city.glb` + `foundry-city-{parts,characters}-manifest.json` | 90-part Draco GLB, geometry/service-stage contract, CC0 VRM crew manifest |
| `scripts/`, `tests/fixtures/` | Verify/audits, docs-drift guard, snapshot sanitizer, model build source; synthetic fixture |

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` / `build` / `preview` | Vite dev (`127.0.0.1:3027`), production build into gitignored `dist/`, local preview |
| `npm run snapshot` | Fetch the local API → sanitized, gitignored snapshot |
| `npm run verify` | 104 checks: manifest/GLB/crew, shell, city, Real Ops wiring, fixture snapshot, dist |
| `node scripts/audit-live.mjs` | 68 checks (Gate C): 18 lamps, sanitizer, synthetic lamp+drone, queue caps, replay, source separation; runs `verify` count freeze 104/128/44/36 |
| `node scripts/audit-stage.mjs` | Open + reverse-order close sweep through all staged service vectors; synthetic failure injection proven |
| `node scripts/audit-city.mjs` | 128 checks: blocks, queues, services, devices, flows |
| `node scripts/audit-realops.mjs` | 44 checks: ledger, live fake transport, replay, archive, SSE, using the fixture |
| `npm run audit:fleet` | 36 checks: field retention, `getFleet`, offline honesty, labels, crew runtime, privacy, licence |
| `npm run audit:docs` | Documentation drift guard: AGENTS/README/llms/_INDEX stale terms, README local refs, numeric claims, internal paths |
| `npm run audit:tally` | Pure source-aware tally helper tests (`src/tally.js`): SIM/LIVE/REPLAY/offline/snapshot, `—` unknown, compact tokens |
| `npm run audit:all` | Build + `verify` (builds first) then `audit:stage`, `audit:live`, `audit:tally`, `audit:docs`; the CI workflow runs this on push/PR |
| `npm run smoke` | Headless Chrome smoke (`scripts/browser-smoke.mjs`, zero dependencies): offline boot, topbar dedupe, ARIA tablists/keyboard, isolate, Service Mode, tally, source URL/lever; requires `npm run dev` |
| `npm run perf` | Headless Chrome perf probe (`scripts/perf-probe.mjs`): 1440 + 390 FPS/frame/draw-call/mesh report, 30 FPS floor (env `CHROME_PATH` or `FOUNDRY_CDP_URL`; local GPU results differ from headless) |
| `npm run compress` | Optional: compress `model-src/foundry-city.raw.glb` (raw file absent from clean clones) |

## Architecture notes

- Static front end only: Vite 7, Three.js 0.180, `@pixiv/three-vrm` 3.7; no backend, database, cookies, telemetry, or external asset URLs.
- One truth path for Real Ops: `normalizeLiveRoom` normalizes rooms; `realops.getFleet()` feeds the rail, source-aware tally, and Inspector. City Ops values never mix into Real Ops. The topbar carries no KPI pills.
- The **ANVIL WORKS** stage is procedural in `src/stage.js`: gantry, six-station forge, three switchboards, 18 seat lamps, six inspection drones, source lever, service vectors, and mechanical tally board; tokens/styles live in `src/stage-tokens.js` and `src/v41.css`. The legacy sky board module remains only for console hit regions and is hidden/not primary.
- **Live truth layer** (`src/livewire.js`): whitelist sanitizer, 18 seat lamps from real `working=true`, sanitized tool events → capped inspection drones with room-pair routing (Discovery Core/Comms, Build Power/Fab, Launch Gate/Depot; fallback room primary), bounded replay dedupe, `lampDrift` guard when API working ≠ mapped lamps. The SIM forge keeps running beside LIVE; live never mutates the city model.
- Tally data is a pure helper (`src/tally.js` → `tallyBoardData`) feeding the canvas face and the ≤900 px pocket mirror; `stage.stats().tally` exposes it for smoke tests. The source lever on the control plinth is interactive (raycast hit cycles SIM/LIVE/REPLAY) and the selector mirrors it in the DOM.
- Crew: six CC0 VRM 0.x models via `@pixiv/three-vrm`; the rig line reads `state.crew.length / state.crewTotal`. Skinned meshes sharing skeleton/material are condensed after load (462 → 128 meshes) with no visual change.
- Performance: composer runs RenderPass + Bloom + Output (Bokeh depth pass removed — it re-rendered the whole scene); static stage geometry is merged per material into 26 batches; the sun shadow map is frozen on demand (moving-actor shadows do not refresh). Measured in-browser with per-frame `renderer.info` accumulated across all passes.
- Schema versions: parts `foundry-city-parts/2`, characters `foundry-city-characters/2`, live `foundry-city-live/2`, snapshot `foundry-city-snapshot/2`, offline `foundry-city-offline/2`.

## Limits and non-goals

- Real Ops is **read-only**: no gate decisions, sends, dispatches, or fleet changes. Approvals happen in Hermes Desktop, never here.
- The local API is a localhost development dependency; no auth, hosting, or multi-user control.
- A snapshot is a sanitized point-in-time subset; live-only fields may show `—`; replay/SSE need the live API. Offline shows no fleet numbers.
- Below 900 px the stage, pocket ops tabs (City / Fleet / Wire), and slide-in drawers replace the wide-screen console; the legacy sky board stays hidden.
- Browser smoke/perf need a local dev server + Chrome/Edge; CI runs the deterministic suite only (no browser job).
- 60 FPS is not yet reached: remaining draw calls are dominated by the 595-mesh GLB model scene and 42 flow meshes; next clear win would be merging static GLB submeshes per part (not done in Gate D).
- Moving-actor shadows stay frozen with the shadow map (perf tradeoff).
- **Typography deviation (approved):** V4.1 §3.2 proposed Barlow Condensed + IBM Plex; the shipped build intentionally uses OS stacks (`Bahnschrift`/`DIN Alternate`/`Aptos Display`/`Segoe UI`, `Cascadia Mono`/`Consolas`, `Segoe UI`/`Aptos`) with no webfont files, keeping the app offline/no-CDN and fast. Cross-OS letterform metrics can drift; document any OS-specific layout tweak rather than adding remote fonts.
- No deployment, analytics, cookies, or third-party runtime requests; `dist/` is ignored.

## Credits and licence

Project code is **MIT** (`LICENSE`). See `THIRD_PARTY_NOTICES.md` and `public/draco/LICENSE`. Crew models are CC0 1.0 VRM samples (attribution in manifest); Three.js, `@pixiv/three-vrm`, and Vite are MIT; `gltf-pipeline` and Draco are Apache-2.0.

Earlier build logs moved to [docs/HISTORY.md](docs/HISTORY.md), redacted for public history (local paths, live token totals, gate identifiers); the historical offline crop is preserved there too. The standalone Gate A offline plate is at [docs/fig01-anvil-works-plate.html](docs/fig01-anvil-works-plate.html).
