# Native C++ and Qt Packages (`native/`)

C++20 and Qt 6 libraries, QML presentation modules, runtimes, desktop applications, and build helpers for NodeTool's native stack. All code under `native/` follows the ownership, threading, lifetime, and sanitizer rules in [AGENTS.md](AGENTS.md).

## Architecture Layers

```
Apps & Runtimes      timeline  node-editor  graph-runner  game  account-helper  vst-host
                         │          │            │          │
Preview & Audio      timeline-player  gpu-preview  realtime  juce-bridge  instruments  audio-io  kernels
                         │          │
Qt / QML UI Modules  ui_primitives  qt-bridge  dock  chat  code-editor  document-editor  files
                     media  media-player  model-picker  entities  script  storyboard  account
                         │
Host Foundations     core  net  protocol  datastore  server-session  media-store
(Qt-free C++20)      documents  rows  secrets  settings  providers  jobs  legacy-server-client*
```

\* `legacy-server-client` is a quarantined Qt 6 Network compatibility layer undergoing migration onto `net`, `server-session`, and `media-store`.

## Package Index

### Host Foundations (Qt-free C++20)

| Package | Primary Target(s) | Purpose |
|---|---|---|
| [`core`](core/README.md) | `nodetool_core` | Async `Op<T>`, `Result<T>`, `Errc`, `Bytes`, `Lane`, `Receiver`, `Subscription`, and `ThreadRole` guards |
| [`net`](net/README.md) | `nodetool_net` | HTTP/1.1, HTTP/2, and RFC 6455 WebSocket client with egress and SSRF checks |
| [`protocol`](protocol/README.md) | `nodetool_protocol` | Generated C++20 structs, `nlohmann::json` codecs, strict Zod v4 validators, and single-pass `refsOf` scanner |
| [`datastore`](datastore/README.md) | `nodetool_datastore` | Local SQLite datastore, cross-process `writer.lock`, QuickJS read/write lanes, and in-process `ChangeBus` |
| [`server-session`](server-session/README.md) | `nodetool_server_session` | Shared remote `Session`, pinned instance `Identity`, buffered HTTP `Transport`, and WebSocket `ChangeFeed` |
| [`media-store`](media-store/README.md) | `nodetool_media_store` | `MediaStore`, RAII `MediaLease`, positioned `ByteReader`, disk `Cache`, ranged `Partial` streaming, and local/fake/remote stores |
| [`documents`](documents/README.md) | `nodetool_documents`, `_local`, `_server`, `_fake` | Document persistence, optimistic-concurrency saves, and change subscriptions |
| [`rows`](rows/README.md) | `nodetool_rows`, `_local`, `_server`, `_fake` | Read-only row queries (`assets`, `jobs`, `threads`, `messages`, `projects`), document reads, and change watches |
| [`secrets`](secrets/README.md) | `nodetool_secrets` | OS keychain and server-backed provider API key storage, listing, deletion, and validation |
| [`settings`](settings/README.md) | `nodetool_settings` | Local SQLite, server, and in-memory async settings storage |
| [`providers`](providers/README.md) | `nodetool_providers` | In-process LLM provider host executing TypeScript provider adapters inside QuickJS with key isolation |
| [`jobs`](jobs/README.md) | `nodetool_jobs` | Off-worker native host jobs, `AdmissionLedger` budgets, `ResourceControl` serial queues, and `SessionStopBridge` |
| [`legacy-server-client`](legacy-server-client/README.md) | `nodetool_legacy_server_client` | Quarantined Qt 6 Network compatibility library (`ServerClient`, `ServerIdentity`, `AssetCache`) |

### Media, Audio & GPU

| Package | Primary Target(s) | Purpose |
|---|---|---|
| [`audio-io`](audio-io/README.md) | `nodetool_audio_io` | Shared miniaudio playback device, seqlock `AudioClockFeed`, SPSC `PcmRing`, CoreAudio latency, and CPU metering |
| [`kernels`](kernels/README.md) | `nodetool_kernels` | Pure C++20 per-sample and per-pixel DSP/image kernels with a C ABI (also compiled to WebAssembly) |
| [`instruments`](instruments/README.md) | `nt_instrument_*`, `nt_fablesynth_ui` | Static JUCE 8 instrument libraries (BassX, ProphetX, Physix, and others) and FableSynth device editors |
| [`juce-bridge`](juce-bridge/README.md) | `nt_juce_bridge` | Adapts `native/instruments` into the timeline's `audio::BlockProcessor` and native JUCE editor windows |
| [`vst-host`](vst-host/README.md) | `NodeToolVstHost` | Out-of-process JUCE helper hosting VST3 (and macOS AudioUnit) instruments and effects over JSONL + shared memory |
| [`gpu-preview`](gpu-preview/README.md) | `nodetool_gpu_preview` | Qt Quick `QQuickRhiItem` displaying textures from the graph runner's wgpu-native engine via Vulkan/Metal interop |
| [`realtime`](realtime/README.md) | `nodetool_realtime_*` | Qt-free C++20 realtime audio, control, and render engine with bounded-stall live session guarantees |
| [`timeline-player`](timeline-player/README.md) | `nodetool_timeline_player` (`NodeTool.TimelinePlayer`) | Shared timeline scene evaluator, hardware-accelerated video decode, audio mixer, compositor, and `TimelinePlayer` QML item |

### Qt / QML Shared Modules & Bridges

| Package | Primary Target(s) / QML URI | Purpose |
|---|---|---|
| [`qt-bridge`](qt-bridge/README.md) | `nodetool_qt_bridge` | Bridges `nodetool_core` async `Op<T>` onto Qt event loops (`Receiver`) and minimal `QAbstractListModel` diffs |
| [`ui_primitives`](ui_primitives/README.md) | `nodetool_ui_primitives` (`NodeTool.UiPrimitives`) | Shared Qt Quick design system: theme tokens, typography, icons, controls, overlays, and visual regression gallery |
| [`account`](account/README.md) | `nodetool_account`, `nodetool_account_qt` | Shared cloud sign-in, keychain credential storage, cross-app coordination, and Qt account UI |
| [`chat`](chat/README.md) | `nodetool_chat` (`NodeTool.Chat`) | Shared AI assistant chat panel and `nodetool_net`-backed streaming client |
| [`code-editor`](code-editor/README.md) | `nodetool_code_editor` (`NodeTool.CodeEditor`) | Syntax-highlighted, line-numbered Qt Quick code editor (`CodeDocumentHelper`) |
| [`document-editor`](document-editor/README.md) | `nodetool_document_editor` (`NodeTool.DocumentEditor`) | Block-based Markdown document editor, rich-text bridge, proposals/snapshots, and native host adapter |
| [`dock`](dock/README.md) | `nodetool_dock` (`NodeTool.Dock`) | Four-region panel docking layout engine and Qt Quick workspace container |
| [`entities`](entities/README.md) | `nodetool_entities` (`NodeTool.Entities`) | Presentation cards and image picker dialog for project entities (characters, locations, styles, props) |
| [`files`](files/README.md) | `nodetool_files` (`NodeTool.Files`) | Shared project folder tree view and flat-row tree model (`ProjectFiles`) |
| [`media`](media/README.md) | `nodetool_media` (`NodeTool.Media`) | Virtualized asset grid, gallery viewer, swipe pager, and `AssetListModel` |
| [`media-player`](media-player/README.md) | `nodetool_media_player` (`NodeTool.MediaPlayer`) | Shared audio/video playback item backed by Qt Multimedia and `VideoFrameItem` |
| [`model-picker`](model-picker/README.md) | `nodetool_model_picker` (`NodeTool.ModelPicker`) | Reusable model selection popover, button, and transport-agnostic catalog filter |
| [`script`](script/README.md) | `nodetool_script` (`NodeTool.Script`) | Script document authoring mutations, panel row projections, and Qt Quick script editor |
| [`storyboard`](storyboard/README.md) | `nodetool_storyboard` (`NodeTool.Storyboard`) | Shot cards, storyboard editor UI, draft workspace state, and bidirectional Markdown codec |

### Applications & Runtimes

| Package | Primary Target(s) | Purpose |
|---|---|---|
| [`timeline`](timeline/README.md) | `nodetool-timeline`, `timeline-ops` | Native C++20/Qt 6 video and audio timeline editor with local datastore and remote server modes |
| [`node-editor`](node-editor/README.md) | `nodetool-node-editor` | Native C++20/Qt 6 workflow node graph editor with embedded graph runner and live preview |
| [`graph-runner`](graph-runner/README.md) | `nodetool_graph_runner`, `nodetool-graph-runner` | Headless C++20/QuickJS-ng workflow and service-module execution kernel |
| [`game`](game/README.md) | `nodetool-game-*` | Deterministic 60 Hz 3D and 2D game runtime (`engine: native-cpp-1`) with native and browser/WASM targets |
| [`account-helper`](account-helper/README.md) | `nodetool-account-helper` | Child-process JSONL helper sharing native cloud sign-in credentials with the Electron desktop app |

### Build & Verification Tooling

| Package | Contents | Purpose |
|---|---|---|
| [`cmake`](cmake/README.md) | `Immer.cmake`, `Juce.cmake`, `CompilerCache.cmake`, `ApplyPatchOnce.cmake` | Shared CMake dependency fetchers, patch helpers, and ccache/sccache configuration |
| [`parity`](parity/README.md) | `census.mjs`, `host/`, `fixtures/` | Visual and behavioral parity runner comparing `native/node-editor` against the web node editor |

## Verification & Quality Gates

Run from the repository root:

```bash
# Build and run only the CTest targets affected by local changes
npm run test:affected:native

# Preview affected test selection without building
npm run test:affected:native -- --dry-run

# Run clang-tidy and clazy lifetime checks on changed C++ translation units
npm run lint:native -- --build <package-build-dir>

# Check Qt Quick / C++ performance baseline debt across native/*/qml and native/*/src
npm run check:native-performance

# Audit shared QML module dependency boundaries
python3 native/ui_primitives/tools/check_dependencies.py
```

## Related

- [AGENTS.md](AGENTS.md) — non-negotiable ownership, media buffer, threading, lifetime, and sanitizer rules
- [SHARED_PANELS_PLAN.md](SHARED_PANELS_PLAN.md) — design plan for shared native UI panels
- [.clang-tidy](.clang-tidy) — clang-tidy configuration enforced by `npm run lint:native`
- [Native Apps Plans](../docs/plans/native-apps/host-interface-native.md) — native host interface specification
