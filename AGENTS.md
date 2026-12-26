# AGENTS.md — Foundry City (V4.1 ANVIL WORKS)

Contract for anyone (human or agent) working on this repository. Read this before changing code, data, or public documents.

## Current state (2026-12-26)

- **Build:** V4.1 **ANVIL WORKS** — six-station centrifugal forge stage, six simulated city blocks, separate read-only Real Ops truth layer.
- **Gates:** Gate A (offline plate), Gate B (rebuild/service audit), Gate C (live truth layer), Gate D (performance trim + polish) are PASS.
- **Repository:** private at the owner's account, `main` at `f8f09ae` for the last committed build; Gate 2 documentation/truth work may be uncommitted in a working tree until the owner approves a commit.
- **Frozen verification:** `npm run verify` **104 PASS / 0 FAIL**; `audit-city` **128**; `audit-realops` **44**; `audit-fleet` **36**; `audit-live` **68**; `audit-stage` **PASS**; palette **94** commands; Gate A plate SHA-256 `26dc4a66b514832a48d7d12b4b8cca34dde8cfebd7b6e2a8dab8a80db556e309`.
- **Performance (measured in browser, Gate D):** 36.3 FPS at 1440×900 (27.54 ms avg, p95 40.9), 37.8 FPS at 390×844; 889 draw calls, 922 meshes, 346,194 triangles. Not 60 FPS yet.

## Hard boundaries

1. **Read-only Real Ops.** No gate actions, approvals, sends, dispatches, or fleet mutations. Approvals belong outside this app.
2. **No raw data ever displayed or stored.** Tool arguments, notes, messages, prompts, local paths, DB/cert paths, logs, usernames and secrets never enter the DOM, snapshots, fixtures, logs or docs. The live sanitizer uses a strict whitelist (clock, seat, tool, kind, station); preserve it.
3. **SIM never consumes real events.** City Ops is deterministic and self-contained. The live layer is observation-only and never mutates the city model or sim tokens. **Under LIVE the SIM pour keeps running** (`SIM FORGE · RUNNING`); the selector is `SIM / LIVE / REPLAY`.
4. **One source of truth at a time.** Never mix Real Ops numbers into SIM or SIM values into Real Ops. Offline/snapshot must label honestly: `FLEET OFFLINE`, `SNAPSHOT · NOT LIVE`, `—` for unknown values, never an invented zero.
5. **Never commit real fleet data.** `public/data/foundry-snapshot.json`, `dist/`, `.env*` (except `.env.example`) and backups are gitignored. Tests use `tests/fixtures/foundry-snapshot.fixture.json` (`_synthetic: true`) only.
6. **Public-facing material is stranger-safe.** README, tracked docs and README figures use offline, SIM or synthetic states only: no real tokens, real gate IDs, seat names, personal paths or internal workspace paths. AGENTS itself is tracked and public-facing.
7. **No external side effects by default.** No deploys, publishing, external sends, paid services, telemetry, analytics or third-party runtime requests. Commit/push/publish only with explicit owner approval.
8. **Licences:** project code MIT; Three.js / `@pixiv/three-vrm` / Vite MIT; `gltf-pipeline` and Draco Apache-2.0; crew VRMs CC0 with manifest attribution. Keep `THIRD_PARTY_NOTICES.md` and `public/draco/LICENSE` intact.

## Commands

```bash
npm ci
npm run dev        # Vite dev server, http://127.0.0.1:3027
npm run build      # production build to gitignored dist/
npm run preview    # serve dist/
npm run verify     # builds first, then 104 PASS / 0 FAIL
node scripts/audit-city.mjs
node scripts/audit-realops.mjs
npm run audit:fleet
node scripts/audit-live.mjs        # 68 PASS; hermetic (runs `node scripts/verify.mjs`, no build)
node scripts/audit-stage.mjs       # staged service vector open/close sweep
npm run audit:docs                 # documentation drift guard
npm run audit:tally                # pure tally helper tests
npm run audit:all                  # build+verify, stage, live, tally, docs (CI runs this)
npm run smoke                      # headless Chrome UI smoke (needs `npm run dev`)
npm run perf                       # headless Chrome perf probe, 30 FPS floor
npm run snapshot                   # local API -> gitignored sanitized snapshot
```

`npm run verify` must stay **104 PASS**; audits stay exactly **128 / 44 / 36**; `audit-live` stays **68 PASS**; do not delete or weaken checks. When adding assertions to `audit-live`, extend existing checks or coordinate a count change with the owner. `audit-docs` is standalone and must fail on stale contract/docs terms. `audit:all` runs build+verify, stage, live, tally and docs; the private CI workflow runs it on push/PR.

## Architecture

- **Static front end only:** Vite 7, Three.js 0.180, `@pixiv/three-vrm` 3.7. No backend, database, cookies, telemetry or external asset URLs. `dist/` is ignored.
- **`src/main.js`** — shell/boot, API → snapshot → offline boot, rail/inspector, selection, camera, controls, tally wiring and live UI. Large monolithic file (a later refactor candidate; do not mix unrelated rewrites).
- **`src/realops.js`** — read-only fleet state, normalizers, `getFleet`/`getLedger`/`getView`; `normalizeLiveRoom` is the single Real Ops truth path.
- **`src/livewire.js`** — live truth layer: whitelist sanitizer, event extraction, 18 seat lamps, inspection drone queue (cap 64, 3 active), bounded `seen`, replay extraction/transport, `lampDrift` guard. Room-pair routing: Discovery Core/Comms, Build Power/Fab, Launch Gate/Depot; cross-pair tools fall back to the room primary.
- **`src/stage.js`** — ANVIL WORKS stage: mechanical gantry, 3 switchboards, 18 lamps, 6 drones, source lever, service vectors, tally board; static geometry merge (26 batches from 198 meshes) for performance.
- **`src/skyboard.js`** — legacy CanvasTexture sky board and console hit regions. Hidden by default and **not the primary control surface**; console pages remain reachable.
- **`src/v41.css`, `src/stage-tokens.js`, `index.html`** — ANVIL tokens/layout, light/dark theme variables, pocket ops below 900 px.
- **Topbar / tally:** topbar carries source pill + `LOCAL SIMULATION / CITY OPS · SIM` only. KPI numbers have one home: the gantry tally (source-aware) and the Inspector full ledger. `WORKING / SESSIONS / TOKENS / GATES` are not repeated as topbar pills.
- **Tally source-aware:** pure `src/tally.js` → `tallyBoardData`; SIM shows status cells (`TRUTH SIM`, `FORGE RUN/PAUSE`, `REAL ISOLATED`, `STAGE ANVIL`); LIVE shows `REAL LEDGER · READ-ONLY`; REPLAY shows `ROWS / RANGE / STATE / MODE`; offline/snapshot show honest labels; unknown tokens show `—`. `stage.stats().tally` exposes it; ≤900 px mirrors it in the City pocket note. The source lever on the control plinth is interactive (raycast cycles SIM/LIVE/REPLAY) beside the ARIA source tabs.
- **Performance:** composer is RenderPass + Bloom + Output (Bokeh depth pass removed); static stage merged per material; VRM skinned meshes condensed 462 → 128; shadow map frozen; the remaining 60 FPS gap is dominated by 595 GLB meshes + 42 flow drawables; next win is merging static GLB submeshes per part (not done).
- **Service Mode:** blocking-aware staged open/close with audit. The tighter Service Mode framing is the intended inspection pose for gate/gauge detail; default `focusBlock` is overview framing. Isolate is solid-dim non-selected only; palette **94** commands; `I` isolate, `B` console, `R` home, `F` FX, `L` flow, `Space` pause SIM, `1–6` blocks, `Esc` clear.
- **Typography:** approved deviation from V4.1 §3.2: shipped build uses OS stacks (`Bahnschrift`/`DIN Alternate`/`Aptos Display`/`Segoe UI`, `Cascadia Mono`/`Consolas`, `Segoe UI`/`Aptos`) with no webfont files (offline/no CDN). Cross-OS metrics may drift; do not add remote fonts.
- **Schema versions:** `foundry-city-parts/2`, `foundry-city-characters/2`, `foundry-city-live/2`, `foundry-city-snapshot/2`, `foundry-city-offline/2`.

## Verification and change rules

- **Back up before editing.** Keep a dated backup for source/docs/knowledge changes and verify restorations by hash where a fault is injected for a negative test.
- **Prove negative tests.** Fixes to audits/tests must be shown to fail with the old/wrong behaviour injected, then pass after restore.
- **No count drift:** exact `104 / 128 / 44 / 36`, `audit-live 68`, `audit-stage PASS`, Gate A SHA-256, palette 94. Never silently remove or weaken a check.
- **Docs drift guard:** `npm run audit:docs` checks AGENTS/README/llms/_INDEX against stale terms (old ring-world labels, retired phase names, wrong check counts, stale paths), README local references exist/tracked, numeric claims match the frozen counts, and internal paths stay out of public-facing docs.
- **Knowledge/project logs:** if you touch the knowledge domain update its `_CHANGELOG.md`; if you change a skill, update its changelog/references; project change summaries live in the run report. Never write secrets into notes, reports or fixtures.
- **Public figures:** regenerate README screenshots only from offline/SIM/synthetic state; open and vision-check the actual PNGs before claiming safe (no real tokens, gate IDs, seat names, internal paths).
- **Vault:** only draft notes in the agent inbox; never write directly into curated vault folders or change the vault sync schedule without owner approval.

## Recent change log

- **2026-12-26 — Gate 2 Batch 1 (truth + audit integrity):** room-pair routing fix with 7-failure synthetic proof; exact `128/44/36` assertions; bounded `seen`; API-vs-lamp `lampDrift`; tally neutral boot/dash-unknown + source-aware tally; duplicate topbar KPI pills removed; lesson 58 corrected (SIM keeps running under LIVE). Uncommitted at that point.
- **2026-12-26 — Gate 2 Batch 2 (doc truth sweep):** this contract rewritten to V4.1 ANVIL WORKS and sanitized; knowledge SPEC/SOURCES/LESSONS refreshed through Gates A–D and V5 source corrections; llms/_INDEX/vault pointer refreshed; README architecture/hint/orphan/plate fixes; README figures regenerated offline/SIM; docs-drift guard added. Uncommitted until owner go.
- **2026-12-26 — Gate 2 Batch 3 (skills + docs):** skill maintenance in `isometric-figures`, `research-engineer` §9.8, `webgl-verify`, `parallel-agent-builds`, `git-workflow-and-versioning`; Service Mode framing documented; typography deviation documented (#27).
- **2026-12-26 — Gate 2 Batch 4 (testing/pre-flip):** audit-live made hermetic (no build inside); replay parser hardened + expanded checks; pure tally helper + audit-tally; reproducible headless Chrome smoke (`npm run smoke`) and perf probe (`npm run perf`; headless final 37.3/42.6 FPS); aggregate `audit:all`; private CI workflow; clean-clone verify at f8f09ae PASS (56 files, 104/128/44/36/68/stage).
- **2026-12-26 — Gate 2 Batch 5 (UX polish):** mobile Live Wire stacked/readable + 44px ARIA keyboard tabs; replay speed control (1×/10×/60×/600×) + Jump to LIVE; source persisted in URL; enlarged/shortened tally face with fit-to-width text + ≤900px tally mirror; interactive source lever. Still uncommitted until owner go.
- **2026-12-26 — Gate 2 final verification:** clean clone at f8f09ae (56 files) + clean 64-file working-tree copy (future commit scope) both pass `audit:all`; smoke 21/0; perf probe 37.3/42.6 FPS headless (floor 30); docs guard 17/0 with 7-fail stale injection proof. Still uncommitted; owner go required for commit/public flip.

## Known limits and deferred work

- 60 FPS not reached (595-mesh GLB + flow drawables); merging static GLB submeshes per part is the named next performance step.
- `src/main.js` monolith split, legacy skyboard lazy-loading, and first-load payload reduction (~37 MB VRM + GLB) are deferred.
- Quiet-margin denominator conflict remains open (stage measure vs frame spec).
- Moving-actor shadows do not refresh while the shadow map is frozen (cosmetic/perf tradeoff).
- MCP server remains deferred (no real agent-initiated lookup use case); old-build cleanup is parked; public flip is the owner's decision.
