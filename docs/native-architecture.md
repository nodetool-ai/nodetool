# Native architecture

The native apps are C++20 and Qt Quick. They reach data only through one interface, the Host. The Host answers from a server or from the local machine. Where it needs NodeTool's TypeScript rules, it runs them in QuickJS guests.

For ownership, threading, and sanitizer rules, see [native/AGENTS.md](../native/AGENTS.md). Build and test commands are in each library's README under `native/`.

## Layers

### 1 · Apps and UI components

Qt Quick apps and the components they put together. They own UI and editing state, never I/O.

- Apps: `timeline`, `node-editor`, `chat`, `game`
- Shared UI components: `timeline-player`, `storyboard`, `script`, `files`, `model-picker`, `media-player`, `entities`, `code-editor`, `dock`, `ui_primitives`, `gpu-preview`

↓ Qt bridge (`native/qt-bridge`, `nodetool_qt_bridge`) and `Op<T>`: cancellable, with a priority, ends within 20 ms after a stop

### 2 · Foundation (`native/core`, `native/app-host`)

Qt-free C++20 primitives: the `Lane` worker lane (`lane.h`), `Result` (`result.h`), stop links (`stop_link.h`) and folder roots (`folder_roots.h`). `AppHost` in `native/app-host` opens the foundation services for an app, and `TimelineHost` and `EditorHost` wrap it. Backends use lanes to keep slow work off the UI thread.

Planned extensions: see the milestones in [host-interface-native.md](plans/native-apps/host-interface-native.md).

↓ implemented by these libraries

### 3 · Host libraries

Each part is its own CMake library:

| Library | Role |
| --- | --- |
| `server-session` | Shared HTTP transport, pinned instance identity proof, WebSocket `resource_change` feed, single-flight authorization and tRPC call helpers. Domain clients share one `ServerSession`. |
| `media-store` | Disk media cache: whole files and partial entries, with a `RangeScheduler`. |
| `providers` | `ProviderHost`: model calls and the agent turn with tools and approvals, run in the provider sidecar, a Node child process. A Work lane reads each key and sends it with its call. |

↓ `gr::ModuleRuntime` loads a bundle, checks its SHA-256 hash, and grants its needs

### 4 · QuickJS guests

| Guest | Runs | Runtime |
| --- | --- | --- |
| `reads` module | Read procedures from `document-services`, SQLite `query_only` | `gr::ModuleRuntime` |
| `documents` module | `documents.save` and `load`, write instance, folder grants | `gr::ModuleRuntime` |
| job guest | Workflow nodes in `graph-runner` | `graph-runner` |

`reads`, `documents`, and the job guest build through `native/graph-runner/guest/module-build.mjs`, with slices that cut unused code. The provider SDKs and the agent loop run in Node in the provider sidecar (`native/providers/sidecar/`), not in a guest. Guest code never sees a secret, and reaches the outside only through the capabilities it has been granted.

↑ bundled from the same TypeScript the server imports

### 5 · Shared TypeScript packages

`service-module`, `document-services`, `protocol`, `models`, `project-services`, `runtime` (slices).

`defineModule` declares procedures and needs. On the server, `documents` runs in process through `createNodeClient` (other modules follow in S7–S12). On the Host, `reads` and `documents` run through generated C++ JSON dispatch headers (`reads_module.h`, `documents_module.h`) maintained by `npm run generate:service-modules`. See [service-modules.md](plans/native-apps/service-modules.md).

## Other native libraries

| Library | What it does |
| --- | --- |
| `graph-runner` | C++ workflow runner: graph kernel, QuickJS job guest, `ModuleRuntime`, SQLite access. |
| `jobs` | Native side of host jobs that the graph runner calls. |
| `kernels` | Per-sample and per-pixel loops of batch and streaming nodes. |
| `media` | Media decoding shared with `timeline-player`. |
| `audio-io`, `vst-host`, `juce-bridge`, `instruments` | Audio devices, VST3 and AU hosting, instrument libraries. |
| `account`, `account-helper` | Credentials and the cloud account. These run on the server backend only. |
| `parity`, `realtime` | Comparison with the web editor, and realtime spikes. |

## What each app needs

| App | Host APIs | Modules | Planned milestones |
| --- | --- | --- | --- |
| `chat` | Providers, Secrets, Settings, Rows, Media | `chat`, `settings`, `providers` | M11, M12, M13 |
| `timeline` | Media, Documents, Rows, Secrets, Settings, Generations, Runs, Files | `documents`, `library`, `providers`, `settings` | M7 (remaining readers), M10, M12, M14, M15 |
| `timeline-player` | Media, Documents | `documents` | M7, M8 |
| `node-editor` | Runs, Files (catalog), Rows, Documents, Secrets, Settings, Media. All network I/O goes through `EditorHost` and `nodetool_net`. Local mode opens `AppHost` on the data folder | `documents`, `reads`, `library`, `settings` | M11, M12, M15, M16 (migration A0 to A8 done) |
| `model-picker` | Providers, Files (catalog), Secrets | `providers` | M12, M16 |
| `files` | Files, Rows, Media | `library` | M11, M16 |
| `game` | Media, Documents, Secrets | `documents` (`nativeGames`) | S10 server-side items |
| `script`, `storyboard` | Documents, Rows | `documents` | Documents via timeline Host, Rows in M11 |

## Rules

- An app talks only to `Host`. It never calls `ServerClient` or `AssetCache` directly. A ctest check (`native/timeline/tests/check_host_readers.py`) enforces this for the timeline readers that have moved.
- Each part is a CMake library with its own `tst_*` tests and a fake. Run `npm run test:affected:native` locally. On PRs, CI builds and tests only the changed components and the ones that depend on them, in Release, ASan+UBSan, and TSan (D34). Pushes and nightlies cover all components.
- The Host picks the lane and the priority. Guests run one call at a time (serial) unless the module is concurrent.
- Keys stay in the Host. A guest gets a placeholder, and the Host replaces it only in the provider's declared auth header.

## Plans and references

- [host-interface-native.md](plans/native-apps/host-interface-native.md) — `D*` decisions, `M*` milestones, target budgets, and per-app needs (sections 3, 8.6, 9, 12, 12.1)
- [service-modules.md](plans/native-apps/service-modules.md) — module contract, loader protocol, router inventory, and `S*` migration steps (section 9)
- [node-editor-migration.md](plans/native-apps/node-editor-migration.md): steps A0 to A8 that move the node editor onto the foundation libraries
- [game-editor-migration.md](plans/native-apps/game-editor-migration.md): steps A0 to A7 that add a host mode to the game editor
