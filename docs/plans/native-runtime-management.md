# Native Runtime and Binary Management Architecture

Status: converged after dual read-only architecture reviews (Codex Astra 6.3 `CA-ARCH-1` to `CA-ARCH-20` and Claude Opus 5.6 `OP-ARCH-1` to `OP-ARCH-29`).
Related architecture: [Standalone Timeline Renderer Binary Architecture](../research/timeline-renderer-binary-architecture.md), [Native Service Distribution Architecture](../research/native-service-distribution-architecture.md), and [Daemon Architecture](native-apps/daemon.md).

This plan defines how NodeTool catalogs, locates, launches, verifies, and diagnoses its native service binaries and Node sidecar across desktop, CLI, server, and container environments.

## 1. Context and Verified Current State

### Native service inventory and platform package families

[`scripts/release/native-services.mjs`](../../scripts/release/native-services.mjs) already serves as the release catalog for two npm platform package families:

1. **`@nodetool-ai/daemon-<target>`** (hosted by `@nodetool-ai/daemon-client`): ships `nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`, `nodetool-realtime`, and `nodetool-mcp-relay` across five targets listed in [`packages/daemon-client/platforms.json`](../../packages/daemon-client/platforms.json) (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64`). Linux packages require glibc and enforce symbol ceilings of `GLIBC 2.28` and `GLIBCXX 3.4.25` in [`scripts/release/stage-native-service.mjs`](../../scripts/release/stage-native-service.mjs).
2. **`@nodetool-ai/native-runtime-<target>`** (hosted by `@nodetool-ai/native-runtime`): ships `nodetool-graph-runner` and `timeline-document-service` sharing one `bin/lib/` directory across four targets listed in [`packages/native-runtime/platforms.json`](../../packages/native-runtime/platforms.json) (`darwin-arm64`, `darwin-x64`, `linux-x64`, `win32-x64`, excluding `linux-arm64`). Platform manifests declare `protocolVersion: 2`. Linux packages enforce ceilings of `GLIBC 2.34` and `GLIBCXX 3.4.29`.

Companion assets ship alongside these two families:

- **Daemon assets**: `modules/descriptors.json` (table descriptors), `modules/migrate.bin` (compiled migration bytecode loaded by [`native/datastore/migrate/main.cpp`](../../native/datastore/migrate/main.cpp)), and `THIRD-PARTY-NOTICES.txt`. On macOS app bundles, helpers under `Contents/Helpers/` can load both module files from `Contents/Resources/modules/`.
- **Graph runner assets**: platform-independent `modules/guest.js` (or compiled `guest.bin` when present) and `modules/guest.assets/` (bundled fonts, tessdata, and runtime resources) ship once inside `@nodetool-ai/native-runtime` ([`packages/native-runtime/package.json`](../../packages/native-runtime/package.json)), while shared libraries and `THIRD-PARTY-NOTICES.txt` ship inside `@nodetool-ai/native-runtime-<target>`.
- **Node sidecar (`NODETOOL_NODE` and `sidecar.mjs`)**: `nodetool-graph-runner` ([`native/graph-runner/src/sidecar_supervisor.cpp`](../../native/graph-runner/src/sidecar_supervisor.cpp)), `nodetool-mcp-relay` ([`native/mcp/src/sidecar.cpp`](../../native/mcp/src/sidecar.cpp)), and native app hosts ([`native/app-host/src/sidecar.cpp`](../../native/app-host/src/sidecar.cpp)) launch `sidecar.mjs` configured by [`packages/sidecar/src/config.ts`](../../packages/sidecar/src/config.ts) with `--exit-on-stdin-close`. Today `graph-runner` and `mcp-relay` fall back to `node` on ambient `PATH` when `NODETOOL_NODE` is unset, violating the strict discovery rule.

### Duplication and failure modes (`F1` to `F6`)

- **F1 (Duplicated locators with conflicting validation and override rules)**: Five TypeScript locators re-implement platform package lookup and path checks with inconsistent error behavior. `daemonBinary()` in [`packages/daemon-client/src/launch.ts`](../../packages/daemon-client/src/launch.ts) returns `NODETOOL_DAEMON_PATH` without checking existence, prefers npm packages before `/Applications/Nodetool.app`, and performs ad-hoc cross-family lookup in `discoverOptionalNativeRuntime()`. `graphRunnerBinary()`, `graphRunnerGuestBundle()`, and `documentServiceBinary()` in [`packages/native-runtime/src/index.ts`](../../packages/native-runtime/src/index.ts) derive `PACKAGE_ROOT` from `import.meta.url`, resolve guest bundles separately from runner provenance, and throw only on `documentServiceBinary()` version or protocol mismatch. `realtimeBinary()` in [`packages/realtime-compiler/src/native.ts`](../../packages/realtime-compiler/src/native.ts) duplicates `createRequire` package discovery. `relayCandidates()` in [`packages/cli-mcp/src/commands/timeline-relay.ts`](../../packages/cli-mcp/src/commands/timeline-relay.ts) prefers installed apps over npm and skips ephemeral package caches (`_npx`, `pnpm dlx`, `bunx`, `yarn dlx`). `findBundledDaemonBinary()` in [`electron/src/daemon.ts`](../../electron/src/daemon.ts) checks packaged `resources/daemon/` and macOS `Contents/Helpers/` alongside `descriptors.json` and `migrate.bin`. Six C++ files also perform independent executable-relative and env discovery (`discovery.cpp`, `scheduler_supervisor.cpp`, `scheduler_service.cpp`, and the three sidecar files).
- **F2 (Binary discovery acts as a backend switch)**: [`packages/websocket/src/server.ts`](../../packages/websocket/src/server.ts) passes `daemonBinary() !== null` into `selectServerDatabaseBackend()` ([`packages/websocket/src/lib/local-daemon-mode.ts`](../../packages/websocket/src/lib/local-daemon-mode.ts)). `shouldUseDaemonForLocalDb()` ([`packages/cli-local/src/local-db.ts`](../../packages/cli-local/src/local-db.ts)) and `usesDaemonLocalSecretStore()` ([`packages/cli/src/lean/localSecrets.ts`](../../packages/cli/src/lean/localSecrets.ts)) branch on the same check. `SchedulerSupervisor` in [`native/daemon/server/scheduler_supervisor.cpp`](../../native/daemon/server/scheduler_supervisor.cpp) advertises `triggers.v1` only when both runner and guest bundle resolve. Expanding discovery without separating backend selection silently switches a host from SQLite to the daemon or moves trigger ownership.
- **F3 (Process runner defects and cross-platform shutdown gaps)**: [`packages/native-runtime/src/graph-runner.ts`](../../packages/native-runtime/src/graph-runner.ts) leaves `timeoutMs` unclamped (Node timers overflow above `2^31 - 1` ms and fire after `1 ms`), buffers unbounded output in `runSimpleCommand()`, and deletes temp directories in `cleanupTempDir()` without retries. Both `graph-runner.ts` and `execRealtime()` in [`packages/realtime-compiler/src/native.ts`](../../packages/realtime-compiler/src/native.ts) settle on `'close'`, which can hang if an inherited grandchild (such as `graph-runner`'s Node sidecar) keeps a stdio pipe open after the child exits. In [`packages/service-runtime/index.js`](../../packages/service-runtime/index.js), `terminateChild()` originally called `child.stdin.end()` and `child.kill()` on consecutive lines (starving `StdinEofWatcher` on Windows, where `kill()` calls `TerminateProcess`), and startup failures throw without awaiting child exit. `launchDaemonWindows()` in [`packages/daemon-client/src/launch.ts`](../../packages/daemon-client/src/launch.ts) lacks the `CREATE_BREAKAWAY_FROM_JOB` and 12-variable WMI fallback in [`native/daemon/client/src/launch_win.cpp`](../../native/daemon/client/src/launch_win.cpp). Parent environment filtering is inconsistent: `execRealtime()` and `service-runtime` inherit `process.env`, while [`native/graph-runner/src/main.cpp`](../../native/graph-runner/src/main.cpp) removes only two sidecar variables after startup.
- **F4 (Bundled backend, distinct desktop layouts, and install coupling)**: [`scripts/bundle-backend.mjs`](../../scripts/bundle-backend.mjs) bundles `server.mjs` without externalizing native platform packages, so `import.meta.url` points into the bundled backend folder where package-relative guest lookup fails silently. Desktop targets ship incompatible signed layouts: Electron macOS (`Contents/Resources/daemon/`), Electron Windows and Linux (`resources/daemon/`), Native macOS (`Contents/Helpers/` and `Contents/Resources/modules/`), Linux Flatpak (`/app`), and Linux AppImage (ephemeral mount path). On Windows, `stopBundledInstallProcessesForUpdate()` in [`electron/src/updater.ts`](../../electron/src/updater.ts) terminates every process running under `resources/`. Meanwhile, [`packages/websocket/package.json`](../../packages/websocket/package.json) declares a direct dependency on `@nodetool-ai/service-runtime`, pulling `@nodetool-ai/native-runtime` into every server install.
- **F5 (Staging metadata and diagnostic gaps)**: [`electron/scripts/stage-daemon.mjs`](../../electron/scripts/stage-daemon.mjs) and [`scripts/release/stage-native-service.mjs`](../../scripts/release/stage-native-service.mjs) already implement portable Mach-O `otool -l` minOS verification (`verifyMacMinOs`), ELF symbol ceiling checks (`verifyLinuxSymbolCeilings`), portable PE import parsing (`parsePeImports`), Linux RUNPATH rewriting, LGPL verification, clean-environment smoke tests, and `.nodetool-staged` directory guards (`writeStageMarker`). However, `.nodetool-staged` currently records minimal metadata and is stripped from npm packages, while runtime version verification runs only in `documentServiceBinary()`. Neither lean `nodetool info --json` ([`packages/cli/src/lean/program.ts`](../../packages/cli/src/lean/program.ts)) nor `nodetool runtime` ([`packages/cli-admin/src/commands/runtime.ts`](../../packages/cli-admin/src/commands/runtime.ts)) reports resolved native binaries, active backend selection, or running daemon skew.
- **F6 (Pre-merge flag naming and clean-checkout selfcheck defects)**: `timeline-document-service` ([`native/timeline/src/documentservice/main.cpp`](../../native/timeline/src/documentservice/main.cpp)) introduced `--exit-on-stdin-eof`, diverging from `--exit-on-stdin-close` in [`packages/sidecar/src/config.ts`](../../packages/sidecar/src/config.ts). The `native-runtime` harness selfcheck in [`packages/cli-harness/src/harness/registry.ts`](../../packages/cli-harness/src/harness/registry.ts) runs [`packages/service-runtime/runtime.test.mjs`](../../packages/service-runtime/runtime.test.mjs), which required a prebuilt local `timeline-document-service` binary and failed on clean checkouts. Both defects plus the `service-runtime` stdin-close grace window are resolved in `PR0`.

## 2. Architectural Decisions and Explicit Cuts

### D1. Zero-dependency leaf package `@nodetool-ai/native-services`

Create one dependency-free workspace package, `@nodetool-ai/native-services`, holding `catalog.json` extracted from the declarative metadata in [`scripts/release/native-services.mjs`](../../scripts/release/native-services.mjs).

```text
cli, cli-mcp, sidecar ──► @nodetool-ai/daemon-client ───────┐
realtime-compiler/native ───────────────────────────────────┼──► @nodetool-ai/native-services
service-runtime ────────► @nodetool-ai/native-runtime ──────┘    (zero dependencies, catalog.json)
scripts/release/* ─────────── reads catalog.json directly ──┘
```

| Export | Environment | Responsibility |
|---|---|---|
| `./catalog` | Browser-safe (zero `node:` imports) | Static `catalog.json` import, service IDs, family definitions, override names, and types |
| `./locator` | Node-only | Candidate resolution, companion-asset compatibility checks, host-anchored npm package lookup, and `ResolvedService` |
| `./process` | Node-only | Shared one-shot process primitives (clamped deadlines, cancellation, bounded diagnostic tails, pipe-close cap, cleanup retries, env allowlists) |

Ownership and boundary rules:

- **Host package owners stay split**: `@nodetool-ai/daemon-client` and `@nodetool-ai/native-runtime` remain the two platform-package host owners with `optionalDependencies` pinned to exact release versions by [`scripts/prepare-publish.mjs`](../../scripts/prepare-publish.mjs). Each host passes its own resolution anchor (`createRequire(import.meta.url)`) and expected version into `./locator` so non-hoisted and nested installs resolve reliably.
- **No workspace cycles and lean CLI safe**: `@nodetool-ai/native-services` has zero runtime dependencies, zero optional dependencies, and zero imports from either host family. Its name passes [`scripts/minimal-dependency-guard.mjs`](../../scripts/minimal-dependency-guard.mjs), which continues forbidding `@nodetool-ai/native-runtime`, `@nodetool-ai/native-runtime-*`, and `@nodetool-ai/service-runtime` in minimal graphs.
- **Browser and bundle boundaries**: Only `@nodetool-ai/realtime-compiler/native` may import `./locator` or `./process`. The `.` and `./browser-audio` exports of [`packages/realtime-compiler/package.json`](../../packages/realtime-compiler/package.json) must remain free of `node:` imports. TypeScript imports `catalog.json` statically so `server.mjs` never reads the static catalog from disk relative to `import.meta.url`, while release CI jobs (`plan` in [`native-service-packages.yml`](../../.github/workflows/native-service-packages.yml)) read `catalog.json` directly before `npm ci`.
- **Optional server dependency**: Evaluate moving `@nodetool-ai/service-runtime` from `dependencies` to an optional `peerDependency` of [`packages/websocket/package.json`](../../packages/websocket/package.json) so minimal server installs do not pull heavy native runtime packages unconditionally. Defer decoupling native release versions from JS releases until publishing cadence justifies it.

### D2. Reject mandatory global `NODETOOL_RUNTIME_ROOT` and decouple backend selection

Do not introduce a mandatory global `NODETOOL_RUNTIME_ROOT` directory convention.

- **Separate backend selection from discovery**: Decide whether local daemon mode is enabled before locating binaries. Explicit `NODETOOL_DAEMON=0` or a configured `DATABASE_URL` disables local daemon mode and clears inherited `NODETOOL_DAEMON_PATH` (matching `applyElectronDaemonEnv()` in [`electron/src/daemon.ts`](../../electron/src/daemon.ts)). Lock every host's current backend-selection matrix (`selectServerDatabaseBackend`, `shouldUseDaemonForLocalDb`, `usesDaemonLocalSecretStore`, and trigger advertisement) in tests before modifying any locator.
- **Preserve per-service overrides**: Keep `NODETOOL_DAEMON_PATH`, `NODETOOL_SCHEDULER_PATH`, `NODETOOL_GRAPH_RUNNER_PATH` (plus legacy `NODETOOL_GRAPH_RUNNER`), `NODETOOL_GUEST_BUNDLE`, `NODETOOL_DOCUMENT_SERVICE_PATH`, `NODETOOL_REALTIME_PATH`, `NODETOOL_MCP_RELAY_PATH`, `NODETOOL_NODE`, and `NT_SIDECAR_SCRIPT`. Require absolute paths for environment overrides, resolve explicit relative CLI flags once against the documented invocation directory, and forbid ambient `PATH` or `cwd` lookup outside explicit development fallbacks.
- **Keep signed host layouts as host-owned policies**: Electron macOS (`Contents/Resources/daemon/`), Electron Windows and Linux (`resources/daemon/`), Native Qt macOS (`Contents/Helpers/` and `Contents/Resources/modules/`), Linux Flatpak (`/app`), and Linux AppImage (ephemeral mount) keep their physical layouts. Never relocate signed helpers at startup, never persist an AppImage mount path to user configuration, and never point npm CLI one-shot runs at Electron's `resources/` directory because `stopBundledInstallProcessesForUpdate()` in [`electron/src/updater.ts`](../../electron/src/updater.ts) kills active processes under `resources/` during updates.
- **Scoped deployment anchors only when needed**: Bundled backends (`server.mjs`) and any future Docker image that explicitly stages a native family receive host-supplied explicit paths (or a host-scoped deployment anchor paired with a declared layout ID and explicit `NODETOOL_DAEMON=1`) rather than inheriting an ambient global root that overrides version-locked npm packages.

### D3. Per-service candidate order, typed `ResolvedService`, and compatibility units

Store candidate order per service in `catalog.json` rather than imposing one global order:

- **Daemon (`nodetool-daemon`)**: explicit path -> `NODETOOL_DAEMON_PATH` -> beside current executable -> macOS `../Helpers` -> host-anchored `@nodetool-ai/daemon-<target>` -> installed macOS `Nodetool.app`.
- **MCP relay (`nodetool-mcp-relay`)**: explicit `--relay` -> `NODETOOL_MCP_RELAY_PATH` -> installed desktop app (macOS `/Applications` and `~/Applications`, Windows install folders) -> non-ephemeral `@nodetool-ai/daemon-<target>` (skipping `_npx`, `pnpm dlx`, `bunx`, `yarn dlx` caches) -> verified contributor checkout build.
- **Graph runner (`nodetool-graph-runner`), document service (`timeline-document-service`), and realtime (`nodetool-realtime`)**: keep their existing host-specific orders while applying uniform existence, executability, version, and asset validation.

Every `./locator` call returns a typed `ResolvedService` result instead of a bare string, `null`, or ad-hoc exception:

```typescript
export type ResolutionSource =
  | "explicit"
  | "env"
  | "managed-host"
  | "adjacent"
  | "npm-package"
  | "installed-app"
  | "dev-build";

export type ResolutionFailureReason =
  | "invalid_override"
  | "not_executable"
  | "missing_asset"
  | "version_mismatch"
  | "protocol_mismatch"
  | "ephemeral_cache_excluded"
  | "unsupported_target"
  | "not_installed"
  | "incompatible_platform";

export type ResolvedService =
  | {
      status: "found";
      service: ServiceId;
      source: ResolutionSource;
      executable: string;
      installationRoot: string;
      version?: string;
      protocolVersion?: number;
      assets: Readonly<Record<string, string>>;
    }
  | {
      status: "invalid";
      service: ServiceId;
      source: ResolutionSource;
      executable?: string;
      assets: Readonly<Record<string, string>>;
      reason: Extract<
        ResolutionFailureReason,
        "invalid_override" | "not_executable" | "missing_asset" | "version_mismatch" | "protocol_mismatch"
      >;
      detail: string;
    }
  | {
      status: "unavailable";
      service: ServiceId;
      reason: Extract<
        ResolutionFailureReason,
        "unsupported_target" | "not_installed" | "incompatible_platform" | "ephemeral_cache_excluded"
      >;
      detail: string;
    };
```

Compatibility and provenance rules:

- **No silent fallthrough on `invalid`**: A missing or non-executable override, an incomplete managed bundle, or a version or protocol mismatch returns `status: "invalid"`. Callers never silently fall through from a broken override or managed deployment to an unrelated npm package.
- **Resolve binary plus companion assets as one unit**: Daemon resolution verifies `modules/descriptors.json`, `modules/migrate.bin`, and `nodetool-migrate` in the same installation unit. Graph runner resolution pairs `nodetool-graph-runner` with matching `guest.bin` or `guest.js` and `guest.assets/` so a custom runner never pairs silently with a guest bundle from another installed release. Document service resolution validates `protocolVersion === 2` and expected package version.
- **Track Node and `sidecar.mjs` explicitly**: TypeScript parents pass `NODETOOL_NODE` (`process.execPath` when running under Node, never Electron without `runAsNode`) to `nodetool-graph-runner` and `nodetool-mcp-relay`. Confine `node` on ambient `PATH` to development runs, matching [`native/app-host/src/sidecar.cpp`](../../native/app-host/src/sidecar.cpp).
- **Per-service capability on unsupported targets**: On `linux-arm64`, daemon services resolve as `found` while `native-runtime` services resolve as `unavailable` with `reason: "unsupported_target"`. Each consumer decides whether to fail explicitly or use its fallback (for example, host-managed documents in [`packages/websocket/src/lib/native-document-sessions.ts`](../../packages/websocket/src/lib/native-document-sessions.ts) or Node trigger execution). Explicit validated overrides remain allowed on unpublished targets.

### D4. Shared one-shot `./process` primitives with preserved lifecycle owners

`@nodetool-ai/native-services/process` provides shared mechanics for one-shot invocations (`nodetool-graph-runner` run, compile, and bench, `nodetool-realtime` offline and bench, and future one-shot services). It does not replace specialized process supervisors or standardize wire protocols across existing binaries.

Shared `./process` guarantees:

1. **Clamped 32-bit timeouts**: Validate finite positive `timeoutMs` values and clamp them to `2^31 - 1` ms (`2,147,483,647` ms), preserving explicit disabled-timeout semantics.
2. **Bounded diagnostic tails without breaking streaming**: Capture byte-capped UTF-8 stdout and stderr tails (dropping orphaned leading continuation bytes) for simple commands and error diagnostics, while exposing streaming line pumps so `graph-runner`'s NDJSON stdout stream remains intact.
3. **Post-`'exit'` pipe-close cap**: After `'exit'`, wait at most ~2 s for `'close'` to flush stdio pipes, then destroy lingering streams and settle so an inherited grandchild cannot hang the caller forever.
4. **Cooperative shutdown before forced kill**: On cancellation or timeout, record the first termination reason. When the child supports cooperative shutdown, close stdin (or send the service's control request) and wait ~1 s before escalating (`SIGTERM` -> grace -> `SIGKILL` on POSIX, `TerminateProcess` on Windows). Standardize the parent-link flag as `--exit-on-stdin-close` across `sidecar` and private `timeline-document-service`, rejecting it alongside `--shared`.
5. **Parent-applied per-service environment allowlists**: Construct child environments in the parent instead of scrubbing inside C++ after entry. Use separate contracts for daemon cold starts (required OS variables, user directories, locale, `SECRETS_MASTER_KEY`, validated durable runtime paths, zero sidecar credentials), one-shot execution (narrow job settings and credentials only), and child-to-daemon launches.
6. **Cleanup only after confirmed exit**: Await owned child termination (including startup-failure paths) before deleting temporary directories, and retry transient Windows `EPERM`, `EBUSY`, and `EACCES` errors with bounded backoff.

Preserved owners and wire contracts:

- **Daemon**: Keep the strictly-newer-only `retire` protocol ([`daemon.md §6.5`](native-apps/daemon.md#65-upgrade)), writer-lock arbitration, `draining` state, and 2-attempt cap in [`packages/daemon-client/src/discovery.ts`](../../packages/daemon-client/src/discovery.ts) and [`native/daemon/client/src/discovery.cpp`](../../native/daemon/client/src/discovery.cpp). Never auto-restart a running daemon on a non-newer version mismatch (that causes ping-pong 75 s drains between competing app and CLI installs). Align TypeScript Windows launch in [`packages/daemon-client/src/launch.ts`](../../packages/daemon-client/src/launch.ts) with C++ `CREATE_BREAKAWAY_FROM_JOB` and the 12-variable WMI fallback in [`native/daemon/client/src/launch_win.cpp`](../../native/daemon/client/src/launch_win.cpp). In [`electron/src/updater.ts`](../../electron/src/updater.ts), request a graceful daemon stop before forced termination.
- **Scheduler**: [`native/daemon/server/scheduler_supervisor.cpp`](../../native/daemon/server/scheduler_supervisor.cpp) and [`native/daemon/scheduler/scheduler_service.cpp`](../../native/daemon/scheduler/scheduler_service.cpp) own the scheduler through a POSIX process group and a Windows Job Object. Clients never start or supervise it directly.
- **MCP relay**: The external MCP client owns this stdio process ([`native/mcp/src/relay_main.cpp`](../../native/mcp/src/relay_main.cpp)). NodeTool never restarts it.
- **Document service (`timeline-document-service`)**: Keep all four ownership modes separate in [`packages/service-runtime/index.js`](../../packages/service-runtime/index.js): owned private child (`shared: false` with `--exit-on-stdin-close` and stdin-close grace window, never logging the first-line endpoint `token`), detached `--shared` service (first-process-wins with idle exit), attached endpoint (close local sockets only), and pooled ref-counted handles. Keep application session teardown order (block new ops, drain saves, close subscribers, release draft and handle, await owned child exit, delete temp directory with retries) inside [`packages/websocket/src/lib/native-document-sessions.ts`](../../packages/websocket/src/lib/native-document-sessions.ts).
- **Timeline frame server**: [`native/timeline/src/export/FrameCapture.cpp`](../../native/timeline/src/export/FrameCapture.cpp) owns the `--frame-server` child process.
- **Exit codes and stream formats**: Preserve every existing service contract:
  - `nodetool-graph-runner`: `0` completed, `1` other result or compile failure, `2` usage, with NDJSON processing messages on stdout.
  - `nodetool-realtime live bench`: `0` budget pass, `1` budget miss with a valid JSON report, `2` CLI or runtime error.
  - `timeline-document-service`: `2` general or argument error, `3` listen failure, with first-line JSON endpoint holding a secret `token`.
  - `nodetool-timeline --export`: `0`/`1`/`2`/`3`, `export-progress` lines on stderr, and `--cancel-file`.
  - Reserve `0..5` strictly for the new `nodetool-timeline-render` executable.
- **Out-of-scope runners**: [`packages/runtime/src/host-binaries.ts`](../../packages/runtime/src/host-binaries.ts), [`packages/game-runtime/src/native.ts`](../../packages/game-runtime/src/native.ts), and the VST host retain their existing runners.

### D5. Read-only diagnostics in `nodetool info` and `nodetool runtime doctor`

Expose one shared, versioned diagnostic report built on `@nodetool-ai/native-services/locator` through two surfaces:

1. **Lean CLI (`nodetool info --json`)**: Add a `native` section in [`packages/cli/src/lean/program.ts`](../../packages/cli/src/lean/program.ts) so every minimal CLI install can diagnose binary resolution and backend selection without installing `cli-admin`.
2. **Admin CLI (`nodetool runtime doctor --json`)**: Add `doctor` (plus an opt-in bounded `--probe` flag for executing version or health checks) to the existing `runtime` command in [`packages/cli-admin/src/commands/runtime.ts`](../../packages/cli-admin/src/commands/runtime.ts) (routed via [`packages/cli/src/lean/commandFeatures.ts`](../../packages/cli/src/lean/commandFeatures.ts)).

Diagnostic invariants:

- **Report contents**: The report includes schema version, host and distribution type, target (`os-arch` and Linux libc), active backend selection and reason (database, secrets, triggers), per-service `ResolvedService` (`status`, `source`, `executable`, `version`, `protocolVersion`, `assets`, `reason`), running daemon identity and mismatch indicator (selected local binary vs. live daemon protocol and capabilities), set override variable names (never values), and host-specific remediation from [`packages/protocol/src/missing-runtime-package.ts`](../../packages/protocol/src/missing-runtime-package.ts).
- **Strict read-only and secret-redacted**: Default diagnostics never start or retire a daemon, never open a document session, never install packages, never modify configuration, and never print secrets, API keys, `SECRETS_MASTER_KEY`, or document-service endpoint tokens.

### D6. Explicit cuts

| Cut proposal | Decision and reason |
|---|---|
| Generated C++ resolver header across 6 CMake targets | **Cut.** Generating a header couples six CMake targets (`discovery.cpp`, `scheduler_supervisor.cpp`, `scheduler_service.cpp`, and three sidecar files) to an npm JSON file and triggers daemon relinks (and macOS Keychain prompts) on catalog edits. Share cross-language JSON contract fixtures instead (following [`packages/daemon-client/tests/wire-fixtures.test.ts`](../../packages/daemon-client/tests/wire-fixtures.test.ts)). |
| In-bundle SHA-256 binary hashes | **Cut.** Post-staging macOS notarization and Windows code signing mutate binary bytes, causing runtime hash checks to reject valid signed binaries. Rely on npm tarball integrity, SLSA provenance, and OS code signing. Extend `.nodetool-staged` metadata via `writeStageMarker()` in [`electron/scripts/stage-daemon.mjs`](../../electron/scripts/stage-daemon.mjs) with family, version, target, protocol versions, and notice filename, keeping existing portable validators (`verifyMacMinOs`, `verifyLinuxSymbolCeilings`, `parsePeImports`). |
| `dumpbin` toolchain requirement | **Cut.** [`electron/scripts/stage-daemon.mjs`](../../electron/scripts/stage-daemon.mjs) already ships a portable JavaScript PE import parser (`parsePeImports`) with zero MSVC toolchain dependency. |
| Second `nodetool runtime install` command or `~/.nodetool/runtimes` cache | **Cut.** [`packages/cli-admin/src/commands/runtime.ts`](../../packages/cli-admin/src/commands/runtime.ts) and [`packages/runtime-install/src/packages/definitions.ts`](../../packages/runtime-install/src/packages/definitions.ts) already manage optional runtimes (`list`, `add`, `remove`, `path`) with single-flight locking and registry tracking. Extend that registry only if future bundle sizes require out-of-band downloads. |
| Universal supervisor, uniform legacy exit codes, mandatory `NODETOOL_RUNTIME_ROOT`, default Docker native payload, and standalone timeline renderer inside this project | **Cut or deferred.** Preserve existing process owners and wire protocols, keep Docker native staging opt-in only when an image requires it, and keep `nodetool-timeline-render` on its own independent track. |

## 3. Environment and Ownership Matrices

### Environment matrix

| Environment | Binary and asset layout | Override and anchor policy | Backend selection and lifecycle | Constraints |
|---|---|---|---|---|
| **Desktop Electron** (macOS, Windows, Linux non-sandboxed) | macOS `Contents/Resources/daemon/`, Windows and Linux `resources/daemon/` ([`electron/electron-builder.json`](../../electron/electron-builder.json)), plus `modules/{descriptors.json,migrate.bin}` | Host (`electron/src/daemon.ts`) sets `NODETOOL_DAEMON_PATH` for its child backend. Clears it when `DATABASE_URL` or `NODETOOL_DAEMON=0` is set. | Daemon enabled for local SQLite unless disabled. Windows updater (`electron/src/updater.ts`) must ask daemon to stop before killing processes under `resources/`. | Signed and notarized bundle. Never relocate helpers at runtime. Do not share `resources/` executables with npm CLI one-shots. |
| **Native Qt macOS** (`Nodetool Timeline.app`, `Nodetool Node Editor.app`) | Executables under `Contents/Helpers/`, module assets under `Contents/Resources/modules/`, sidecar under `backend/` ([`native/timeline/scripts/package-macos.sh`](../../native/timeline/scripts/package-macos.sh)) | Executable-relative C++ discovery (`../Helpers`, `../Resources/modules`). Per-service env overrides honored when absolute. | Daemon shared via writer lock and `retire`. Native apps launch their own `nodetool-timeline` `--export` and `--frame-server` children. | Hardened runtime and notarization verify `Contents/Helpers/`. Installed app is the preferred target for persisted `mcp-relay` configs. |
| **Linux Flatpak** (`electron-builder.json`) | Packaged app resources under `/app` inside Freedesktop runtime `24.08` (`org.electronjs.Electron2.BaseApp`) | Same host-owned resource path injection via `process.resourcesPath` (`/app/...`). No host `/usr` or external npm probing. | Runs inside Flatpak sandbox with `--filesystem=home`. Local daemon and temp dirs live in user-writable XDG data paths. | Read-only `/app`. Shared libraries must satisfy Freedesktop runtime glibc ceilings (`2.28` daemon, `2.34` native-runtime). |
| **Linux AppImage** (`electron-builder.json`) | Mounted at an ephemeral FUSE path (`$APPDIR`, `/tmp/.mount_*`) that vanishes on exit | Host passes `$APPDIR` resource path only to its own child tree. | Live session uses mounted binaries normally. Daemon started from an AppImage keeps open fds only while mounted. | **Never persist** an AppImage mount path into MCP configs, user settings, or environment files. |
| **Global / `npx` npm CLI** (`npm i -g`, `npx`, `pnpm dlx`, `bunx`, `yarn dlx`) | Host-anchored `node_modules/@nodetool-ai/{daemon,native-runtime}-<target>/bin/` plus `@nodetool-ai/native-runtime/modules/` | Per-service env overrides first, then host-anchored npm packages. `mcp-relay` skips ephemeral caches (`_npx`, `pnpm dlx`, `bunx`, `yarn dlx`) when persisting config. | Daemon connects to existing compatible daemon or starts version-locked npm daemon. One-shots run with parent-applied env allowlist and pass `NODETOOL_NODE`. | Must work under `--ignore-scripts`. Lean CLI passes `minimal-dependency-guard.mjs` and the `200 MiB` packed install budget (`smoke-packed-cli.mjs`). |
| **Bundled Backend** (`server.mjs` from `scripts/bundle-backend.mjs`) | Extracted multi-file bundle (`server.mjs` plus staged workers and external packages), outside checkout `node_modules` | Host passes explicit binary and asset paths (or a host-scoped deployment anchor). Zero `import.meta.url` lookup for static catalog or guest bundles. | `selectServerDatabaseBackend()` chooses Postgres, SQLite, or daemon. Document sessions run private (`shared: false`) by default. | Verify every change with `npm run backend:smoke` on an extracted bundle outside the checkout. |
| **Docker / Container** ([`Dockerfile`](../../Dockerfile)) | Debian Bookworm Node runtime at `/app` (`NODETOOL_HOST=docker`), shipping no native service families by default | No implicit `/opt/nodetool` root. If a specialized image stages a native family, set explicit per-service env vars and explicit `NODETOOL_DAEMON`. | Preserves Postgres or SQLite and JS/host-managed document fallbacks when native binaries are absent. | Adding native binaries to an image requires explicit staging, glibc verification, notices, and non-root user smoke tests. |
| **Unsupported Target** (`linux-arm64` for `native-runtime`, Linux musl) | `daemon` family available on `linux-arm64` (glibc), while `native-runtime` is unavailable on `linux-arm64` and all musl hosts | Returns `status: "unavailable"` with `reason: "unsupported_target"` per service. Validated explicit overrides still work for custom builds. | Daemon and `realtime` work on `linux-arm64` glibc. Triggers stay on Node, and document sessions fall back to host-managed mode. | Never collapse platform support into one boolean across both families. |
| **Contributor Checkout** (local monorepo dev) | `native/<component>/build-release/` and `build/`, `electron/daemon/`, and workspace `packages/native-runtime/modules/` | Explicit override -> verified checkout dev build (anchored to module path, never arbitrary `cwd`). `node` on `PATH` permitted for dev sidecar runs only. | Clean checkout without built C++ binaries still passes `native-runtime` harness selfcheck (`PR0`). | Never let dev-build heuristics trigger in packaged or npm installs. |

### Service ownership and companion-asset matrix

| Service | Family and targets | Companion assets | Override env vars | Process owner and stop method | Wire and exit contract |
|---|---|---|---|---|---|
| `nodetool-daemon` | `daemon` (5 targets, glibc `<= 2.28`) | `modules/descriptors.json`, `modules/migrate.bin`, `nodetool-migrate`, `THIRD-PARTY-NOTICES.txt` | `NODETOOL_DAEMON_PATH` (`NODETOOL_DAEMON=0` disables) | Shared local owner via writer lock. Stopped by strictly-newer `retire` frame or idle exit. | Wire v1 over Unix socket or Windows named pipe (`status` pipe on fd 3 / named pipe). Never ping-pong downgrade. |
| `nodetool-scheduler` | `daemon` (5 targets) | Uses daemon's discovered `nodetool-graph-runner` and guest bundle for `triggers.v1` | `NODETOOL_SCHEDULER_PATH` | Owned by `nodetool-daemon` (`scheduler_supervisor.cpp`). Stopped by control frame then process-group or Job Object kill. | Internal daemon child protocol. Clients never spawn it directly. |
| `nodetool-migrate` | `daemon` (5 targets) | `modules/migrate.bin` (beside helper, `modules/`, or macOS `../Resources/modules/`) | None (resolved adjacent to `nodetool-daemon`) | Short-lived child spawned by `nodetool-daemon` while holding `writer.lock` (`--parent-locked`). | Exits after applying migrations. Validates `migrate.bin` header and hash. |
| `nodetool-realtime` | `daemon` (5 targets) | `THIRD-PARTY-NOTICES.txt` (zero extra data files) | `NODETOOL_REALTIME_PATH` | One-shot child owned by `@nodetool-ai/realtime-compiler/native`. Stopped via signal then kill (`./process`). | Offline render writes `manifest.json` + WAV. `live bench`: `0` pass, `1` budget miss with valid JSON report, `2` error. Stderr `<node>/<reason>: <detail>`. |
| `nodetool-mcp-relay` | `daemon` (5 targets) | Locates `sidecar.mjs` and Node (`NODETOOL_NODE`) when needed | `NODETOOL_MCP_RELAY_PATH` | Owned by external MCP client over stdio. Stopped on stdin EOF. | Stdio MCP server (`native/mcp/src/relay_main.cpp`). Never restarted by NodeTool. |
| `nodetool-graph-runner` | `native-runtime` (4 targets, glibc `<= 2.34`) | `modules/guest.js` (or `guest.bin`), `modules/guest.assets/`, `bin/lib/`, `THIRD-PARTY-NOTICES.txt`, plus Node sidecar | `NODETOOL_GRAPH_RUNNER_PATH` (legacy `NODETOOL_GRAPH_RUNNER`), `NODETOOL_GUEST_BUNDLE` | One-shot child owned by `@nodetool-ai/native-runtime` or C++ `scheduler_service` (plus module-server mode). Stopped via signal then kill (`./process`). | `run`: NDJSON processing messages on stdout, `0` completed, `1` other result, `2` usage. `compile`: diagnostics on stderr, `1` failure. |
| `timeline-document-service` (private) | `native-runtime` (4 targets, `protocolVersion: 2`) | `bin/lib/`, `THIRD-PARTY-NOTICES.txt` | `NODETOOL_DOCUMENT_SERVICE_PATH` | Owned by `@nodetool-ai/service-runtime` (`shared: false`, pooled ref-count). Launched with `--exit-on-stdin-close`. Stopped by closing stdin, waiting ~1 s grace, then kill. | First stdout line prints loopback JSON endpoint with secret `token` (never log). Exit `2` error, `3` listen failure. |
| `timeline-document-service` (`--shared`) | `native-runtime` (4 targets, `protocolVersion: 2`) | `bin/lib/`, `THIRD-PARTY-NOTICES.txt`, private per-user endpoint file | `NODETOOL_DOCUMENT_SERVICE_PATH` | Detached, first-process-wins across hosts (`--state` required, `--exit-on-stdin-close` rejected). Exits when idle after subscribers disconnect. | Same JSON endpoint and TCP line protocol (`protocolVersion: 2`). Launcher unrefs after handshake. |
| `nodetool-timeline` (`--export`, `--frame-server`) | Desktop app binary (not in npm) | App bundle Qt frameworks, shaders, plugins, fonts | Desktop app executable path | Spawned out-of-process by `ExportController.cpp` and `FrameCapture.cpp`. Stopped via `--cancel-file` / stdio close then terminate. | `--export`: `export-progress` stderr, `0`/`1`/`2`/`3`. `--frame-server`: JSONL stdio + raw `.rgba` output. |
| Node + `sidecar.mjs` | Host Node runtime + bundled `packages/sidecar/dist/sidecar.mjs` | Daemon connection for target `--data-dir` | `NODETOOL_NODE`, `NT_SIDECAR_SCRIPT` | Owned by `graph-runner`, `mcp-relay`, or native app host with `--exit-on-stdin-close`. Stopped via stdin close then kill. | Loopback HTTP server with bearer `NODETOOL_SIDECAR_TOKEN` (>= 32 chars). Exit `2` on invalid config. Never pass token to daemon. |

Planned addition on an independent track: `nodetool-timeline-render` (**O1**) is designed to plug into the `native-runtime` family in `catalog.json` once its cross-platform **A1** gates pass (see Section 4).

## 4. Phased Implementation Roadmap (`PR0` to `PR5`)

Execution order: `PR0` merges first. `PR1` depends only on `PR0`. `PR2` depends on `PR1`. `PR3`, `PR4`, and `PR5` depend on `PR2` and can run in parallel. All `native/daemon/` changes stay grouped inside `PR4` so local developers avoid repeated daemon relinks and macOS Keychain prompts.

### PR0: Baseline merge and pre-merge polish

- **Scope**: Merge the current two-family native packaging branch after closing three pre-merge items:
  1. Rename `--exit-on-stdin-eof` to `--exit-on-stdin-close` everywhere (`OP-ARCH-23`) so `timeline-document-service` matches [`packages/sidecar/src/config.ts`](../../packages/sidecar/src/config.ts) before public release.
  2. Add a bounded ~1 s grace window after `child.stdin.end()` before `child.kill()` in `terminateChild()` (`OP-ARCH-13`) so `StdinEofWatcher` can exit cleanly on Windows.
  3. Make `packages/service-runtime/runtime.test.mjs` and the `native-runtime` harness selfcheck pass on clean checkouts with no prebuilt `timeline-document-service`, while still executing real-binary tests when the binary is present (`OP-ARCH-25`).
- **Touched files**: `native/timeline/src/documentservice/main.cpp`, `packages/service-runtime/index.js`, `packages/service-runtime/runtime.test.mjs`, `packages/cli-harness/src/harness/registry.ts` (if needed), plus the active native-packaging branch diff.
- **Invariants and verification gates**: Rebuild `timeline-document-service` and pass `ctest`, pass `service-runtime` tests both with the local binary and with no local binary, pass `native-runtime`, `websocket`, and `scripts/__tests__/` suites, pass `npm run lint:anti-slop:enforced` and `npm run lint:anti-slop:check`, and pass full CI including [`daemon-packages.yml`](../../.github/workflows/daemon-packages.yml) and [`native-service-packages.yml`](../../.github/workflows/native-service-packages.yml).

### PR1: Defect fixes in place and resolution contract fixtures

- **Scope**: Fix concrete process defects directly in current callers and freeze existing resolution and backend-selection contracts in characterization tests before creating any new package:
  1. Clamp `timeoutMs` to `<= 2^31 - 1` ms, bound stdout and stderr in `runSimpleCommand()`, and add bounded retry logic to `cleanupTempDir()` in [`packages/native-runtime/src/graph-runner.ts`](../../packages/native-runtime/src/graph-runner.ts) (`OP-ARCH-16`).
  2. Add a ~2 s post-`'exit'` pipe-close cap before destroying stdio streams in `graph-runner.ts` and `execRealtime()` (`OP-ARCH-12`).
  3. Await owned child termination on startup failure in [`packages/service-runtime/index.js`](../../packages/service-runtime/index.js) (`CA-ARCH-14`).
  4. Add table-driven contract fixtures covering every existing locator, `selectServerDatabaseBackend()`, `shouldUseDaemonForLocalDb()`, `usesDaemonLocalSecretStore()`, ephemeral cache exclusion for `mcp-relay`, missing companion assets, and `linux-arm64` per-family availability (`OP-ARCH-1`, `OP-ARCH-27`, `CA-ARCH-3`).
- **Touched packages/files**: `packages/native-runtime/src/graph-runner.ts`, `packages/service-runtime/index.js`, `packages/realtime-compiler/src/native.ts`, plus unit test fixtures in `daemon-client`, `native-runtime`, `service-runtime`, `realtime-compiler`, `cli-mcp`, `websocket`, and `electron`.
- **Invariants and verification gates**: Add failing red-first tests for each defect (oversized timeout, grandchild holding stdout open after exit, unbounded simple-command output, locked temp dir retry, startup-failure termination), pass golden backend-selection matrix tests, and pass 3-OS test runs (`darwin`, `linux`, `win32`).

### PR2: `@nodetool-ai/native-services` leaf package (`catalog.json` and `./locator`)

- **Scope**: Introduce `@nodetool-ai/native-services` with zero runtime dependencies and static `catalog.json`. Extract declarative service definitions from [`scripts/release/native-services.mjs`](../../scripts/release/native-services.mjs) into `packages/native-services/catalog.json` (read directly by release scripts before `npm ci` and imported statically by TypeScript). Implement `./catalog` (browser-safe) and `./locator` (Node-only per-service candidate policies, companion-asset compatibility validation, host-anchored npm lookup, typed `ResolvedService`, and explicit `NODETOOL_NODE` propagation). Migrate `daemon-client/src/launch.ts`, `native-runtime/src/index.ts`, `service-runtime/index.js`, `realtime-compiler/src/native.ts`, and `cli-mcp/src/commands/timeline-relay.ts` to delegate to `./locator` while retaining public locator functions as compatibility adapters. Keep Electron (`electron/src/daemon.ts`) and bundled backend (`scripts/bundle-backend.mjs`) host-owned paths explicit with zero `import.meta.url` asset assumptions inside `server.mjs`.
- **Touched packages/files**: `packages/native-services/`, `scripts/release/native-services.mjs`, `packages/daemon-client/src/launch.ts`, `packages/native-runtime/src/index.ts`, `packages/service-runtime/index.js`, `packages/realtime-compiler/src/native.ts`, `packages/cli-mcp/src/commands/timeline-relay.ts`, `electron/src/daemon.ts`, `scripts/bundle-backend.mjs`, and workspace manifests/configs (`scripts/prepare-publish.mjs` verification).
- **Invariants and verification gates**: Old-vs-new table tests match PR1 fixtures, backend-selection tests remain unchanged, `scripts/minimal-dependency-guard.mjs` passes, packed-consumer checks ([`scripts/smoke-packed-cli.mjs`](../../scripts/smoke-packed-cli.mjs), [`scripts/minimal-packed-consumer.mjs`](../../scripts/minimal-packed-consumer.mjs)) pass with non-hoisted nested dependencies, `realtime-compiler` `.` and `./browser-audio` bundles stay free of `node:` imports, `npm run backend:smoke` succeeds on extracted `server.mjs` outside the checkout, and `scripts/__tests__/native-services.test.mjs` produces identical platform manifests.

### PR3: `@nodetool-ai/native-services/process` and parent-applied environment allowlists

- **Scope**: Extract shared one-shot process primitives into `@nodetool-ai/native-services/process` (timeout clamping, cancellation state machine, bounded UTF-8 diagnostic tails, streaming line pumps, ~2 s post-`'exit'` pipe-close cap, cooperative-then-forced escalation, cleanup retries) and per-service parent-applied environment allowlists (`OP-ARCH-15`, `CA-ARCH-16`). Migrate the two `graph-runner` spawn paths and `execRealtime()` onto `./process` while keeping `graph-runner` NDJSON parsing and `realtime` diagnostic and exit-code `0/1/2` parsing in their own adapters. Convert `@nodetool-ai/service-runtime` to an optional peer of `@nodetool-ai/websocket` (`OP-ARCH-22`) if validated clean against server packaging.
- **Touched packages/files**: `packages/native-services/src/process.ts`, `packages/native-runtime/src/graph-runner.ts`, `packages/realtime-compiler/src/native.ts`, and (if included) `packages/websocket/package.json`.
- **Invariants and verification gates**: Run a fake-child test matrix covering ignored `SIGTERM`, inherited pipe held open after exit, oversized timeout, large stdout and stderr streams, pre-launch and mid-run abort, and Windows cleanup retry. Environment allowlist tests confirm provider keys and sidecar credentials never reach unintended children while required runtime variables pass. Full `native-runtime` and `realtime-compiler` test suites pass on all three OSes.

### PR4: C++ and TypeScript daemon client parity and Windows job breakaway

- **Scope**: Consolidate all `native/daemon/` changes into one PR. Give `launchDaemonWindows()` in [`packages/daemon-client/src/launch.ts`](../../packages/daemon-client/src/launch.ts) job-breakaway parity (`CREATE_BREAKAWAY_FROM_JOB` plus WMI fallback) with [`native/daemon/client/src/launch_win.cpp`](../../native/daemon/client/src/launch_win.cpp), and test the 12-variable WMI list on both direct and fallback paths (`OP-ARCH-14`). Align cold-start daemon environment filtering across TypeScript, POSIX (`launch_posix.cpp`), and Windows (`launch_win.cpp`), ensuring `SECRETS_MASTER_KEY` is preserved while sidecar credentials never enter the daemon (`OP-ARCH-15`, `CA-ARCH-16`). Add cross-language JSON fixtures covering strictly-newer-only `retire` handoff (C++ retiring on the open connection vs. TypeScript opening a new connection), drain races, and incompatible protocol reporting (`OP-ARCH-3`). Update [`electron/src/updater.ts`](../../electron/src/updater.ts) to request a graceful daemon stop before forced termination (`OP-ARCH-17`).
- **Touched packages/files**: `packages/daemon-client/src/launch.ts`, `packages/daemon-client/src/discovery.ts`, `packages/daemon-client/tests/wire-fixtures.test.ts`, `native/daemon/client/src/discovery.cpp`, `native/daemon/client/src/launch_posix.cpp`, `native/daemon/client/src/launch_win.cpp`, and `electron/src/updater.ts`.
- **Invariants and verification gates**: Shared JSON wire and retirement fixtures pass in both Vitest and CTest, `tst_daemon_pipe_win` passes on Windows CI, daemon cold-start and concurrent-upgrade tests pass, and sidecar credentials remain absent from daemon and scheduler environments across POSIX and Windows paths.

### PR5: Extended `.nodetool-staged` metadata and read-only diagnostics

- **Scope**: Extend `writeStageMarker()` in [`electron/scripts/stage-daemon.mjs`](../../electron/scripts/stage-daemon.mjs) and [`scripts/release/stage-native-service.mjs`](../../scripts/release/stage-native-service.mjs) to record bundle family, release version, target, protocol versions, and notice filename without in-bundle SHA-256 binary hashes (`OP-ARCH-19`, `CA-ARCH-18`). Keep all portable platform verification gates (`verifyMacMinOs`, `verifyLinuxSymbolCeilings`, `parsePeImports`) and family-specific Linux ceilings intact. Add the read-only `native` section to lean `nodetool info --json` ([`packages/cli/src/lean/program.ts`](../../packages/cli/src/lean/program.ts)) and add `nodetool runtime doctor --json` (plus opt-in bounded `--probe`) to [`packages/cli-admin/src/commands/runtime.ts`](../../packages/cli-admin/src/commands/runtime.ts) (`OP-ARCH-21`, `CA-ARCH-20`).
- **Touched packages/files**: `electron/scripts/stage-daemon.mjs`, `scripts/release/stage-native-service.mjs`, `packages/native-services/`, `packages/cli/src/lean/program.ts`, `packages/cli-admin/src/commands/runtime.ts`, and `packages/protocol/src/missing-runtime-package.ts`.
- **Invariants and verification gates**: Snapshot tests confirm stable JSON schema, zero secret or endpoint-token values (env var names only), accurate `linux-arm64` and missing-package remediation, and zero daemon starts, retirements, or config writes during default runs. Packed lean CLI stays within the `200 MiB` budget and passes `minimal-dependency-guard.mjs`.

### Independent track: `nodetool-timeline-render` (`O1`)

Standalone timeline rendering ([`../research/timeline-renderer-binary-architecture.md`](../research/timeline-renderer-binary-architecture.md)) stays decoupled from `PR1` to `PR5` and executes on its own phased sequence (`A1` -> `A2` -> `A4` -> `A3` -> `A5` -> `A6`) after `PR0`. Once `A1` clears cross-platform packaging budgets (`<= 20 MiB` compressed delta, `<= 45 MiB` unpacked delta, `<= 100 MiB` total platform tarball) and clean-host render/encode probes, `nodetool-timeline-render` plugs into `@nodetool-ai/native-services/catalog.json` inside the `native-runtime` family, reuses `modules/guest.assets/fonts/` via `NODETOOL_TIMELINE_FONTS_DIR`, adopts `./process` for one-shot subcommands with its dedicated `0..5` exit codes, and adds plugin-seeded dependency staging plus Linux host graphics library exclusions (`libvulkan`, `libEGL`, `libGL`, `libGLX`, `libdrm`, `libgbm`) to `stage-daemon.mjs`.
