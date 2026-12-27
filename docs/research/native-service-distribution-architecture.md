# Native Service Distribution Architecture

> Status note: This report records the pre-O2 8-service baseline and a publisher without rate-limit retry. The current branch consolidates native npm delivery into two platform families (`@nodetool-ai/daemon-<target>` and `@nodetool-ai/native-runtime-<target>`) in [`scripts/release/native-services.mjs`](../../scripts/release/native-services.mjs) and adds rate-limit retry in [`scripts/publish-packages.mjs`](../../scripts/publish-packages.mjs).

## Research question

Is publishing all 8 headless NodeTool C++ services as separate per-platform npm packages (`@nodetool-ai/<service>-<platform>-<arch>`) the right architecture?

## Verdict

No, not uniformly across all 8 services.

The npm `optionalDependencies` pattern (used by `esbuild` and `sharp` v0.33) matches NodeTool's `--ignore-scripts` and SLSA provenance rules for small, self-contained binaries that Node CLI users need immediately on install, starting with `nodetool-daemon`. Extending that same layout to all 8 services adds 39 platform packages to a monorepo that already publishes 119 public packages (158 total per release), pushes `graph-runner` to 217 MB unpacked (near npm's practical upload limit), pulls GPL Homebrew libraries into macOS builds, mislabels AGPLv3 JUCE binaries as MIT, duplicates 76 MB of ICU and OpenSSL plus 91 MB of JavaScript across tarballs, and blocks every TypeScript release on 34 C++ CI jobs.

A tiered architecture fits the actual requirements better: keep small, zero-dylib CLI services in 1 or 2 consolidated npm platform packages (decoupled from JS release cadence), drop services with no standalone npm consumer (`account-helper`, standalone `mcp-relay`), and distribute large multi-library runtimes (`graph-runner`, `document-service`, `vst-host`) either as attested out-of-band archives (`nodetool runtime install` with Sigstore verification into a shared local cache) or, if strict registry-only install is mandatory, only after stripping Homebrew bloat, fixing GPL/AGPL licensing, and decoupling their release cycle from JS packages.

## Method and evidence boundary

This report combines direct inspection of this repository (`codex/document-services-preview-3` merged with `origin/claude/project-thread-l1ts66`), measured `darwin-arm64` bundle sizes from local `npm pack` smoke runs, and primary external sources (npm documentation, `npm/cli` and `changesets` issue trackers, `sharp` v0.33 release notes, `esbuild`, `Playwright`, `Electron`, `Prisma`, `FFmpeg`, `JUCE`, and GitHub Artifact Attestations).

Observations from code and measurements are separated from architectural inferences. Evidence gaps are listed at the end.

## Measured baseline in this repository

All 8 native services were built, staged, relocated, packed, and smoke-tested locally on `darwin-arm64`.

| Service | Unpacked size (`darwin-arm64`) | Bundled shared libs | Key native dependencies | Current Node callers |
|---|---:|---:|---|---|
| `account-helper` | 0.80 MB | 0 | `libcurl` / Security.framework | None (`electron/src/cloudAccount.ts` forbids loading outside the signed app bundle) |
| `mcp-relay` | 1.27 MB | 0 | `nodetool_daemon_client_core`, `libcurl` | `@nodetool-ai/cli-mcp` (relays only to a running native desktop app, which already bundles it) |
| `realtime` | 1.42 MB | 0 | `miniaudio`, `nlohmann_json` | `@nodetool-ai/realtime-compiler/native` |
| `vst-host` | 9.61 MB | 0 | JUCE 8 (`LICENSE.md`: AGPLv3 / commercial) | `@nodetool-ai/agents` and Electron fallback |
| `game-worker` | 10.75 MB | 0 | Jolt Physics, Luau, EnTT, `miniaudio` | `@nodetool-ai/game-runtime` |
| `daemon` | 16.77 MB | 0 (macOS), ~20 MB (Linux) | SQLite, `sqlite-vec`, QuickJS-ng, `libcurl`, `migrate.bin` | `@nodetool-ai/daemon-client` (core CLI, server, sidecar, desktop) |
| `document-service` | 70.59 MB | 17 | Qt 6 (`QtCore`, `QtNetwork`), ICU (`libicudata` 33.2 MB), OpenSSL (`libcrypto` 4.9 MB), Immer, Yoga | `@nodetool-ai/service-runtime` (kept `private: true` as a preview on PR #8468) |
| `graph-runner` | 216.94 MB | 91 | Wasmtime (13.1 MB), `wgpu-native`, FFmpeg, `libvips`, Tesseract, ICU (`libicudata` 33.6 MB), QuickJS-ng, SQLite, `modules/guest.js` (30.5 MB) | `@nodetool-ai/graph-runner`, `nodetool-daemon` (`triggers.v1`) |

Repository constraints observed in source:

- `packages/pack-manager/src/npm-runner.ts` enforces `--ignore-scripts` on every pack and CLI feature install. Postinstall download scripts will not run under NodeTool's own installer.
- `scripts/release/verify-staging.mjs` and `scripts/release/recover-staging.mjs` require SLSA v1 provenance (`https://slsa.dev/provenance/v1`) matching `.github/workflows/publish.yaml` on every published npm package.
- The workspace already contains 119 public packages under `packages/` before generating platform packages. Adding 39 platform packages brings a release to 158 published packages.
- `scripts/publish-packages.mjs` runs `npm publish` with `PUBLISH_CONCURRENCY = 6` and no inter-publish delay or `E429` backoff.
- `docs/plans/native-apps/native-cli-offload.md` (R4) already flagged cross-platform build and signing matrix bloat and recommended consolidating into fewer multi-call targets.

## Why this requirement is unusual

Major JavaScript tools split along a sharp binary-size and package-count boundary. None of them ship 8 independent C++ service families as 39 npm packages inside a 119-package JS release.

| Project | Native payload size (typical) | Platform packages | Distribution mechanism | Release cadence vs JS | Why it chose that model |
|---|---:|---:|---|---|---|
| `esbuild` | ~9–12 MB | 1 binary family (~25 targets) | npm `optionalDependencies` (`os`/`cpu`) | Coupled | Small single static Go binary, zero postinstall scripts, lockfile determinism |
| `sharp` v0.33+ | ~10–25 MB | 2 families (`sharp-*` + `@img/sharp-libvips-*`) | npm `optionalDependencies` (`os`/`cpu`/`libc`) | **Decoupled** (`sharp-libvips` releases independently) | Replaced postinstall scripts to work under `--ignore-scripts`, corporate proxies, and offline installs while separating LGPL `libvips` |
| `Playwright` | 150–400+ MB per browser | 0 binary npm packages | Thin JS package + explicit `playwright install` to shared OS cache | Decoupled | Avoids per-project `node_modules` duplication and npm upload limits |
| `Electron` | 60–150+ MB compressed | 0 binary npm packages | Thin JS package + `@electron/get` from GitHub Releases into OS cache | Coupled per version | Avoids npm registry bloat, supports cross-platform target overrides and mirrors (`ELECTRON_MIRROR`) |
| `Prisma` (v1–v6) | 30–50+ MB across engines | 0 binary npm packages | `@prisma/engines` postinstall download from Cloudflare R2 | Decoupled (`@prisma/engines-version`) | Avoided target/OpenSSL package matrix explosion, later moved toward JS driver adapters in v6+/v7 |
| `onnxruntime-node` | 100–200+ MB | Single/split or NuGet/Azure fetch | External download or heavy native addon | Independent | Full multi-target payloads hit npm `E413 Payload Too Large` |
| **NodeTool (current branch)** | **0.8 MB to 217 MB across 8 services** | **39 platform packages + 8 host packages** | **npm `optionalDependencies` for all 8** | **Coupled to every JS release** | Extrapolated the `daemon` PR (#8465) pattern uniformly to every native target |

Inference: shipping `daemon` (16.8 MB) via npm `optionalDependencies` follows the `esbuild`/`sharp` precedent closely. Shipping 7 more services up to 217 MB as 34 additional npm packages in the same release pipeline has no mainstream precedent because it combines the worst operational limits of npm publishing with the packaging complexity of a full desktop media suite.

## Findings

### F1: Package explosion hits npm Trusted Publishing friction and `E429` rate limits

- **Observation (external primary source):** Official npm Trusted Publishing documentation states that OIDC publishing cannot be configured for a package before its first manual publish, each package requires its own immutable OIDC configuration on npmjs.com, and any new trusted publisher config expires after **48 hours** if not exercised by a successful publish.
- **Observation (external primary source):** `npm/cli` issue #8507 and `changesets/changesets` issue #1574 document Cloudflare/npm registry `E429 Too Many Requests` blocks occurring after roughly 25 to 30 rapid sequential or concurrent publishes from one CI workflow.
- **Observation (code):** NodeTool would publish 158 packages per release with `PUBLISH_CONCURRENCY = 6` and no retry delay or backoff in `scripts/publish-packages.mjs`.
- **Inference:** Bootstrapping 39 new packages (plus 5 new public host packages = 44 manual setups) and keeping 158 packages publishing reliably under OIDC is brittle. Any `E429` during staging publish forces manual recovery runs via `recover-staging.mjs`.

### F2: `graph-runner` approaches npm upload ceilings and bundles 91 bloated Homebrew libraries

- **Observation (measured):** `@nodetool-ai/graph-runner-darwin-arm64` unpacked to **216.9 MB** with **91 dylibs**.
- **Observation (external primary source):** The npm CLI serializes a tarball into a single Base64 string in V8 memory during `npm publish`. Community and `npm/cli` reports place the safe zone under 20 MB, friction starting around 100–120 MB, and frequent `E413 Payload Too Large` or V8 out-of-memory failures past ~250 MB.
- **Observation (code):** `.github/workflows/native-service-packages.yml` runs `brew install pkgconf ffmpeg harfbuzz freetype vips webp tesseract icu4c` on macOS. Homebrew's `vips` and `ffmpeg` bottles pull X11 (`libX11`, `libxcb`, `libXext`, `libXrender`), Cairo, Pango, `librsvg`, `hdf5`, `cfitsio`, `libmatio`, `libraw`, `openexr`, and `x264`/`x265`. On Linux, `.github/actions/graph-runner-deps/action.yml` builds minimal pinned `vips`, `webp`, and `tesseract` from source without those extras.
- **Inference:** Leaving `graph-runner` on Homebrew bottles risks hitting `E413` on publish and forces users to download ~100+ MB of unused desktop and scientific libraries.

### F3: Blanket `"license": "MIT"` packaging introduces GPL and AGPL compliance defects

- **Observation (code):** `native/timeline/scripts/build-ffmpeg-lgpl.sh` explicitly states: "Homebrew's FFmpeg is configured with `--enable-gpl` (libx264, libx265 and others), so it cannot ship in the app." `native/timeline/scripts/check-package-macos.sh` fails macOS desktop builds if `--enable-gpl` or `--enable-nonfree` appears in any bundled library.
- **Observation (measured):** The macOS `graph-runner` bundle linked Homebrew FFmpeg, pulling in `libx264.165.dylib` and `libx265.217.dylib` (GPL), while `native-service-notices.mjs` labeled `libavcodec` as `FFmpeg (LGPL)` and `native-services.mjs` wrote `"license": "MIT"`.
- **Observation (code):** `native/vst-host/build/_deps/juce-src/LICENSE.md` states that JUCE 8 modules are dual-licensed under **AGPLv3** and the commercial JUCE 8 EULA. Yet `packages/vst-host/package.json` and generated `@nodetool-ai/vst-host-*` manifests declare `"license": "MIT"`.
- **Observation (external primary source):** Under FFmpeg's licensing rules, linking `libx264` or `libx265` places the resulting FFmpeg build under GPL, requiring corresponding source code and build configuration disclosure and prohibiting MIT relabeling.
- **Inference:** Shipping macOS `graph-runner` from Homebrew or `vst-host` under `"license": "MIT"` creates immediate open-source license noncompliance.

### F4: Cross-package duplication wastes bandwidth and disk space

- **Observation (measured):**
  - `document-service` ships `libicudata.78.dylib` (33.2 MB) and `libcrypto.4.dylib` (4.9 MB). `graph-runner` ships `libicudata.79.dylib` (33.6 MB) and `libcrypto.4.dylib` (4.9 MB). Together that is 76.6 MB of duplicated ICU and OpenSSL data across two packages on the same machine.
  - `graph-runner` packs `bin/modules/guest.js` (**30.5 MB** of platform-independent JavaScript) inside all 4 OS/arch platform packages, duplicating 91.5 MB of identical JS across tarballs instead of shipping it once in `@nodetool-ai/graph-runner`.
  - `daemon` and `graph-runner` both statically compile QuickJS-ng, SQLite, `sqlite-vec`, and `nodetool_core`. `daemon`, `account-helper`, `mcp-relay`, and `graph-runner` each statically link `libcurl` and `nlohmann_json`.

### F5: Three services do not justify standalone npm distribution

- **`account-helper` (0.8 MB, 5 platform packages):** `electron/src/cloudAccount.ts` intentionally refuses to load `nodetool-account-helper` from outside the signed desktop app bundle because it handles cloud tokens and OS keychains. No package under `packages/` calls `@nodetool-ai/account-helper`.
- **`mcp-relay` (1.3 MB, 5 platform packages):** Bridges stdio MCP to a running native desktop app (Timeline or Node Editor). Those desktop apps already bundle `nodetool-mcp-relay` inside `Contents/Helpers/` (verified in `.github/workflows/native-timeline-release.yml`). Without an installed desktop app, the relay has no target.
- **`document-service` (70.6 MB, 5 platform packages):** Marked private preview in `packages/service-runtime/README.md` on PR #8468. Over half of its macOS footprint (33.2 MB ICU + 6.8 MB QtCore + 4.9 MB OpenSSL) comes from `Qt6::Core` and `Qt6::Network` rather than document logic.

### F6: Coupling 34 native C++ CI jobs to `publish.yaml` makes JS releases fragile

- **Observation (code):** `.github/workflows/publish.yaml` sets `needs: [daemon, native-services]`. `native-service-packages.yml` runs 34 platform build jobs across macOS 15, macOS Intel, Ubuntu 24.04 (x64 and arm64), manylinux containers, and Windows 2022 with a 90-minute timeout.
- **Inference:** Any transient failure in Homebrew, `aqtinstall` Qt mirrors, vcpkg, or Windows runners blocks publishing pure TypeScript bug fixes to `@nodetool-ai/cli` and every other package, even when zero C++ files changed. By contrast, `sharp` decoupled `@img/sharp-libvips-*` so JS releases never wait for C++ cross-compiles.

### F7: Unsigned binaries inside `node_modules` face OS security friction

- **Observation (code):** Unlike `.github/workflows/native-timeline-release.yml` (which runs `sign-macos.sh` and Apple notarization), `daemon-packages.yml` and `native-service-packages.yml` publish ad-hoc signed macOS binaries and unsigned Windows `.exe`/`.dll` binaries.
- **Observation (external primary source):** Unsigned `.exe` and `.dll` files unpacked into `node_modules` frequently trigger Windows Defender / SmartScreen false positives and corporate EDR blocks.

## Architectural options

| Option | Package count added to npm | Works with `--ignore-scripts` | Provenance & signing | Handles 200 MB runtimes | Release coupling to JS |
|---|---:|---|---|---|---|
| **O1: Current design** (8 separate npm service families) | +44 (39 platform + 5 host) | Yes | npm SLSA v1, unsigned OS bins | Poor (`graph-runner` near limit) | Tightly coupled (34+5 jobs block `publish.yaml`) |
| **O2: Tiered hybrid (Recommended)** (1–2 small npm packages + attested out-of-band heavy runtimes) | +5 to +10 platform packages | Yes (explicit `nodetool runtime install`, zero postinstall) | npm SLSA v1 for Tier A, Sigstore attestations + OS signing for Tier B | Strong (GitHub Releases / R2 + shared OS cache) | Decoupled |
| **O3: Consolidated npm suites** (`native-core` + `native-media` on npm, decoupled release cycle) | +10 to +12 platform packages | Yes | npm SLSA v1, unsigned unless signing added | Only after trimming `graph-runner` under ~100 MB | Decoupled (`sharp-libvips` model) |
| **O4: All out-of-band downloads** (Playwright / Electron model including `daemon`) | 0 platform packages | Only with manual post-install step | Sigstore + OS signing | Strong | Decoupled, but breaks single-step `npx @nodetool-ai/cli` |

### O1: Keep 8 separate npm service families

Keep the current branch structure, fixing only the immediate bugs (LGPL FFmpeg on macOS, `guest.js` deduplication, JUCE license, `E429` retry).

- **Strengths:** Uniform mental model across all 8 services. Already implemented on this branch.
- **Weaknesses:** Still requires bootstrapping and maintaining 44 new npm packages and OIDC configs, duplicates ICU/OpenSSL/QuickJS/SQLite across packages, ships packages with no npm caller (`account-helper`, `mcp-relay`), and keeps heavy C++ runtimes inside per-project `node_modules`.

### O2: Tiered hybrid (Recommended)

Match the delivery channel to each service's size, licensing, and caller contract:

1. **Tier A — npm `optionalDependencies`, decoupled native release version (5 to 10 platform packages total):**
   - **Consolidate small, zero-dylib CLI services into one multicall binary** (`nodetool-daemon` or `@nodetool-ai/native-<platform>-<arch>`, ~18–20 MB): `daemon` (plus `migrate` and `scheduler`), `realtime` (+1.4 MB, sharing `nlohmann_json`), and if a non-desktop caller is ever needed, `mcp-relay` as a subcommand (+0.2 MB instead of a 1.3 MB duplicate binary and 5 extra packages).
   - Keep `game-worker` (10.7 MB, 0 dylibs) as an opt-in platform package on `@nodetool-ai/game-runtime` (5 platform packages), since it is small, self-contained, permissively licensed, and directly driven by `nodetool game` CLI commands.
   - Publish Tier A native packages from an independent native-runtime tag/workflow (the `@img/sharp-libvips-*` pattern) and pin their exact version in host manifests, so JS releases never wait for C++ builds when `native/` has not changed.
2. **Tier B — Signed, Sigstore-attested archives outside npm, installed on demand (`nodetool runtime install <name>`):**
   - Applies to **`graph-runner`** (Wasmtime + wgpu + LGPL FFmpeg + minimal vips + Tesseract), **`document-service`** (Qt6 + ICU), and **`vst-host`** (AGPLv3/commercial JUCE, desktop audio plugins).
   - Host release archives on GitHub Releases or Cloudflare R2 alongside a version-pinned manifest in the signed npm catalog (`packages/node-catalog`).
   - Sign binaries with Apple Developer ID + notarization and Windows Authenticode (reusing the desktop signing workflow), and attach **GitHub Artifact Attestations** (Sigstore keyless OIDC) verified against the exact release workflow path.
   - Install into a shared per-user cache (`<data dir>/runtimes/<name>/<version>/`), matching how `packages/pack-manager` already installs packs into `<data dir>/packs/` without postinstall scripts and without duplicating 200 MB per project.
3. **Tier C — Do not distribute via npm:**
   - Remove `@nodetool-ai/account-helper` from npm distribution until a real non-Electron caller exists. Keep Electron loading only its signed app-bundle copy.
   - Do not ship standalone `@nodetool-ai/mcp-relay` packages unless decoupled from desktop apps (or fold it into Tier A as a subcommand).

### O3: Two consolidated npm packages with decoupled versioning

If strict npm-registry-only installation (for corporate networks that allow `registry.npmjs.org` and block GitHub Releases/R2) is a hard product requirement for `graph-runner` and `document-service`, consolidate instead of shipping 39 packages:

1. `@nodetool-ai/native-core-<platform>` (5 packages, ~20–28 MB): `daemon`, `game-worker`, `realtime`, `mcp-relay`.
2. `@nodetool-ai/native-media-<platform>` (4–5 packages, target <100 MB unpacked): `graph-runner` + `document-service` sharing **one** `libicudata`, **one** `libcrypto`, and **one** LGPL FFmpeg + minimal `libvips` lib directory, with `guest.js` moved out to a single pure-JS package.
3. Keep `vst-host` separate (or out-of-band) because of JUCE AGPLv3/commercial licensing, and drop `account-helper`.
4. Release both native suites on an independent cadence so JS releases only pin already-published native versions.

### O4: Move every native binary (including `daemon`) out of npm

Eliminate all native npm packages and download everything via `nodetool runtime install`.

- **Why rejected for `daemon`:** Breaks single-step `npm install -g @nodetool-ai/cli` / `npx @nodetool-ai/cli` under `--ignore-scripts`. Every user would hit an extra bootstrap step before basic local storage or secrets work. `daemon` (16.8 MB, 5 packages) fits squarely inside npm's sweet spot.

## Immediate actions required before shipping anything from this branch

Regardless of whether you adopt **O2** (recommended) or **O3**, four concrete defects on the current branch must be fixed before publishing:

- **A1 (License blocker — `graph-runner` macOS):** Stop using Homebrew `ffmpeg` and full Homebrew `vips` in `.github/workflows/native-service-packages.yml`. Reuse `native/timeline/scripts/build-ffmpeg-lgpl.sh` (which rejects `--enable-gpl` and `--enable-nonfree`), build minimal `vips`/`webp`/`tesseract` on macOS as Linux already does, and enforce the `--enable-gpl` binary scan from `native/timeline/scripts/check-package-macos.sh` in `stage-native-service.mjs`.
- **A2 (License blocker — `vst-host`):** Replace `"license": "MIT"` on `@nodetool-ai/vst-host` and its platform packages with the actual JUCE distribution terms (`AGPL-3.0-only` unless shipped under a commercial JUCE license that allows binary redistribution).
- **A3 (Size win — `guest.js`):** Move `modules/guest.js` (30.5 MB platform-independent JS) out of the 4 `@nodetool-ai/graph-runner-<target>` packages into `@nodetool-ai/graph-runner` (or `@nodetool-ai/graph-runner-guest`), immediately removing ~91.5 MB of duplicate uploads per release.
- **A4 (Release reliability):** Decouple native binary releases from `publish.yaml` (so JS releases reuse existing native builds when `native/` is unchanged), and add `E429` retry with `Retry-After` backoff and lower concurrency to `scripts/publish-packages.mjs`.

## Open evidence gaps and decisions needed

- **Q1 (Enterprise network constraint):** Must `graph-runner` and `document-service` install solely from `registry.npmjs.org` (favoring **O3**), or is downloading Sigstore-verified archives from GitHub Releases / Cloudflare R2 via `nodetool runtime install` acceptable (favoring **O2**)?
- **Q2 (Windows and Linux measured sizes):** Compressed `.tgz` and unpacked sizes for `graph-runner` and `document-service` on `linux-x64` and `win32-x64` have not been measured yet. Measuring them after minimal `vips` + LGPL FFmpeg + external `guest.js` will confirm whether `graph-runner` drops safely below 100 MB.
- **Q3 (JUCE license status):** Confirm whether NodeTool distributes `NodeToolVstHost` under AGPLv3 (matching the repository root `LICENSE.txt`) or a commercial JUCE 8 license.
- **Q4 (`document-service` Qt6 dependency):** Confirm whether `timeline-document-service` can eventually compile without `Qt6::Core` / 33 MB ICU, or whether sharing one native runtime directory with `graph-runner` is the intended long-term boundary.

## Primary sources

### Repository sources
- [`scripts/release/native-services.mjs`](../../scripts/release/native-services.mjs), [`scripts/release/native-service-notices.mjs`](../../scripts/release/native-service-notices.mjs), [`scripts/release/stage-native-service.mjs`](../../scripts/release/stage-native-service.mjs)
- [`.github/workflows/publish.yaml`](../../.github/workflows/publish.yaml), [`.github/workflows/daemon-packages.yml`](../../.github/workflows/daemon-packages.yml), [`.github/workflows/native-service-packages.yml`](../../.github/workflows/native-service-packages.yml), [`.github/workflows/native-timeline-release.yml`](../../.github/workflows/native-timeline-release.yml)
- [`scripts/publish-packages.mjs`](../../scripts/publish-packages.mjs), [`scripts/release/verify-staging.mjs`](../../scripts/release/verify-staging.mjs)
- [`packages/pack-manager/src/npm-runner.ts`](../../packages/pack-manager/src/npm-runner.ts), [`packages/service-runtime/README.md`](../../packages/service-runtime/README.md), [`electron/src/cloudAccount.ts`](../../electron/src/cloudAccount.ts)
- [`native/timeline/scripts/build-ffmpeg-lgpl.sh`](../../native/timeline/scripts/build-ffmpeg-lgpl.sh), [`native/timeline/scripts/check-package-macos.sh`](../../native/timeline/scripts/check-package-macos.sh)
- [`docs/plans/native-apps/native-cli-offload.md`](../plans/native-apps/native-cli-offload.md), [`docs/cli-pack-system-design.md`](../cli-pack-system-design.md), [`LICENSE.txt`](../../LICENSE.txt)

### External primary sources
- npm Trusted Publishing documentation (OIDC setup, bootstrap requirement, 48-hour unexercised expiry, per-package immutable configs): https://docs.npmjs.com/trusted-publishers/
- npm CLI publish rate-limit and bulk-publish reports: `npm/cli` #8507, `changesets/changesets` #1574
- `sharp` v0.33.0 release notes and issue #3750 (`@img/sharp-libvips-*` `optionalDependencies` + decoupled release cycle): https://sharp.pixelplumbing.com/ and `lovell/sharp` #3750
- `esbuild` platform package architecture (`optionalDependencies` with `os`/`cpu`): https://esbuild.github.io/
- `Playwright` browser binary cache architecture (`playwright install`): https://playwright.dev/docs/browsers
- `Electron` binary distribution (`@electron/get`, mirrors, cache): https://www.electronjs.org/docs/latest/tutorial/installation
- `Prisma` engines distribution and Cloudflare R2 migration: https://www.prisma.io/ and Cloudflare R2 case study
- `FFmpeg` license and legal FAQ (LGPL vs GPL with `libx264`/`libx265`): https://ffmpeg.org/legal.html
- `JUCE 8` dual license (`AGPLv3` / commercial EULA): `native/vst-host/build/_deps/juce-src/LICENSE.md` and https://juce.com/legal/juce-8-licence/
- GitHub Artifact Attestations and Sigstore offline verification (`gh attestation verify`, `cosign verify-blob-attestation`): https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations
