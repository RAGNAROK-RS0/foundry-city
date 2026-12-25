# Third-Party Notices — Foundry City

Foundry City's own source code and procedural assets (Blender scripts, GLB city model, planet/space
shaders, city simulation, UI) are released under the MIT License (see `LICENSE`).

This file lists third-party software and assets used by or bundled with the project. No third-party
fonts, images or CDN requests are bundled; the runtime shell makes no external network request.

## Runtime dependencies (installed via npm)

| Component | Version | License | Project |
|---|---|---|---|
| three.js | 0.180.0 | MIT | https://github.com/mrdoob/three.js |
| @pixiv/three-vrm | 3.7.0 | MIT | https://github.com/pixiv/three-vrm |
| Vite (build/dev only) | 7.3.8 | MIT | https://github.com/vitejs/vite |

GSAP is no longer a dependency (Phase E-1 replaced the two camera tweens with a local easing
implementation); no GSAP code is used or bundled.

## Bundled decoder

`public/draco/` contains the Google Draco mesh-compression WebAssembly decoder (`draco_decoder.js`,
`draco_decoder.wasm`, `draco_wasm_wrapper.js`) copied from the three.js examples distribution for
loading the Draco-compressed city GLB locally.

- **Google Draco** — Apache License 2.0 · https://github.com/google/draco
- Full license text: `public/draco/LICENSE`

## Development-only tooling

| Component | Version | License | Notes |
|---|---|---|---|
| gltf-pipeline | 4.3.1 | Apache-2.0 | Used by `npm run compress` to re-compress the raw GLB; not shipped in `dist/` |
| Blender (optional) | 5.2.x | GPL (external tool) | Only needed to regenerate the raw GLB from `scripts/build_city.py`; not distributed with the project |

## Virtual operator models (VRoid Studio samples)

Six VRM 0.x operator avatars are bundled under `public/models/operators/`:

| File | Character | Embedded license (`extensions.VRM.meta`) | Source |
|---|---|---|---|
| `shino.vrm` | Shino (Sendagaya Shino) | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |
| `shibu.vrm` | Shibu (Sendagaya Shibu) | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |
| `fumiriya.vrm` | Fumiriya (Sakurada Fumiriya) | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |
| `vita.vrm` | Vita | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |
| `darkness-shibu.vrm` | Darkness Shibu | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |
| `victoria-rubin.vrm` | Victoria Rubin | CC0 (`allowedUserName=Everyone`, commercial allowed) | VRoid sample models |

- License: **CC0 1.0 Universal** (public domain dedication) — https://creativecommons.org/publicdomain/zero/1.0/
- Manifest with per-character sources: `public/models/foundry-city-characters-manifest.json`
- Mirror used: https://github.com/madjin/vrm-samples
- VRoid sample-model license article: https://vroid.pixiv.help/hc/en-us/articles/4402614652569-Do-VRoid-Studio-s-sample-models-come-with-conditions-of-use-
- The VRM files are repackaged here (textures resized to ≤512 px by `scripts/optimize_vrm.py`); no
  attribution is required by CC0 and no endorsement by pixiv/VRoid is implied.

## Not included

- **BodyParts3D / Human Atlas** and the external `anatomy` repositories belong to a separate
  project; no BodyParts3D data, anatomy code or anatomy assets are used in Foundry City.
- The old `foundry-exploded` cinematic GLB/explode assets and the live Orbital Foundry dashboard
  assets are not part of this project.

## Verification note

License claims above were checked on 2026-12-25 against installed `node_modules/*/package.json` +
license files, the embedded `extensions.VRM.meta` JSON of all six `.vrm` files, the Google Draco
repository `LICENSE` (Apache-2.0) and the CC0 deed. Re-verify after dependency or asset changes.
