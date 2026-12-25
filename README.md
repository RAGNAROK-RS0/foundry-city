# Foundry City — Live Ops

A local-first 3D operations diorama and read-only control room for a Hermes agent fleet. A deterministic **City Ops** simulation runs beside a strictly separate, read-only **Real Ops** layer. Approvals, messages, and dispatches stay in Hermes Desktop.

![Foundry City offline-mode diorama — local City Ops simulation, no fleet data shown](docs/screenshots/city-ops-offline.png)

*Offline mode: the local City Ops diorama runs while Real Ops honestly reports FLEET OFFLINE. Diorama crop; no fleet data shown.*

## Two layers, never mixed

| Layer | Labels | Source | Changes anything? |
| --- | --- | --- | --- |
| **City Ops · SIM** | `CITY OPS · SIM` | Deterministic local six-block city, flows, service modes, six CC0 VRM operators | Local simulation only |
| **Real Ops** | `REAL OPS`, `FLEET REAL`, `READ-ONLY` | Read-only local API (`/api/rooms`, `/api/state`, `/api/monitor`, replay) or a sanitized local snapshot | **Never** |

Without an API or snapshot the app boots **offline**: `FLEET OFFLINE` / `NO LIVE FLEET DATA` / `TOKENS —` / `GATE —`. It never invents rooms, seats, sessions, or values; City Ops still runs.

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

Boot order: API → local snapshot → offline. On wide screens the raycast **sky board** is the control surface; below 900 px a bottom-sheet console replaces it.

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

- **Pointer:** orbit/zoom the city; click the sky board, blocks, or crew; open the Inspector; drag mobile drawers.
- **Keyboard:** `B` sky console, `R` home, `F` FX, `L` flow, `Space` pause/resume pipeline, `1`–`6` blocks, `Esc` close/clear, `Ctrl/Cmd+K` 94-command palette.
- **Fleet rail:** `FLEET REAL` (default) shows real rooms, seat availability, sessions, provenance; `CITY OPS SIM` shows six simulated blocks and six sim crew rows (wrapped, no ellipsis). Selecting city content switches to the sim tab; `R`/Home returns to Fleet overview.
- **Inspector:** fleet overview, room view (seat grid + room record), seat view (activity, tools, note, last message; plain-text excerpts). Static snapshots label uncaptured fields instead of guessing.
- **Real Ops console/board tabs:** overview, guardrails, gates, tokens, schedule, evals, missions, trace, replay archive; no gate actions here.

## Project map

| Path | Purpose |
| --- | --- |
| `src/main.js` | Shell, API/snapshot/offline boot, rail/inspector rendering, selection and controls |
| `src/realops.js` | Read-only fleet state, normalizers, `getFleet`/`getLedger`/`getView` |
| `src/skyboard.js` | CanvasTexture board, raycast regions, compact City/Real pages |
| `src/opsconsole.js`, `src/palette.js`, `src/space.js`, `src/city-model.js`, `src/activity.js`, `src/devices.js`, `src/flow.js`, `src/characters.js` | Real Ops console, palette, space, local city sim/crew |
| `public/models/foundry-city.glb` + `foundry-city-{parts,characters}-manifest.json` | 90-part Draco GLB, geometry/service-stage contract, CC0 VRM crew manifest |
| `scripts/`, `tests/fixtures/` | Verify/audits, snapshot sanitizer, model build source; synthetic fixture |

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` / `build` / `preview` | Vite dev (`127.0.0.1:3027`), production build into gitignored `dist/`, local preview |
| `npm run snapshot` | Fetch the local API → sanitized, gitignored snapshot |
| `npm run verify` | 104 checks: manifest/GLB/crew, shell, city, Real Ops wiring, fixture snapshot, dist |
| `node scripts/audit-city.mjs` | 128 checks: blocks, queues, services, devices, flows |
| `node scripts/audit-realops.mjs` | 44 checks: ledger, live fake transport, replay, archive, SSE, using the fixture |
| `npm run audit:fleet` | 36 checks: field retention, `getFleet`, offline honesty, labels, crew runtime, privacy, licence |
| `npm run compress` | Optional: compress `model-src/foundry-city.raw.glb` (raw file absent from clean clones) |

## Architecture notes

- Static front end only: Vite 7, Three.js 0.180, `@pixiv/three-vrm` 3.7; no backend, database, telemetry, or external asset URLs.
- One truth path for Real Ops: `normalizeLiveRoom` normalizes rooms; `realops.getFleet()` feeds the rail, KPI, sky board, and inspector. City Ops values never mix into Real Ops.
- The sky board is a canvas texture on a mesh; pointer hits raycast into fixed region IDs. Its pose is solved with the wide home camera to clear the ring city and panels.
- Crew: six CC0 VRM 0.x models via `@pixiv/three-vrm`; the rig line reads `state.crew.length / state.crewTotal`.
- Schema versions: parts `foundry-city-parts/2`, characters `foundry-city-characters/2`, live `foundry-city-live/2`, snapshot `foundry-city-snapshot/2`, offline `foundry-city-offline/2`.

## Limits and non-goals

- Real Ops is **read-only**: no gate decisions, sends, dispatches, or fleet changes. Approvals happen in Hermes Desktop, never here.
- The local API is a localhost development dependency; no auth, hosting, or multi-user control.
- A snapshot is a sanitized point-in-time subset; live-only fields may show `—`; replay/SSE need the live API. Offline shows no fleet numbers.
- Sky board is hidden below 900 px by design (bottom-sheet console replaces it); mobile panels are drawers.
- No deployment, analytics, cookies, or third-party runtime requests; `dist/` is ignored.

## Credits and licence

Project code is **MIT** (`LICENSE`). See `THIRD_PARTY_NOTICES.md` and `public/draco/LICENSE`. Crew models are CC0 1.0 VRM samples (attribution in manifest); Three.js, `@pixiv/three-vrm`, and Vite are MIT; `gltf-pipeline` and Draco are Apache-2.0.

Earlier build logs moved to [docs/HISTORY.md](docs/HISTORY.md), redacted for public history (local paths, live token totals, gate identifiers).
