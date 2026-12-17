# Native C++ CLI and Worker Offload Evaluation

This document evaluates which low-level dependencies and compute workloads in the Node.js backend (`packages/`) belong in native C++ binaries or managed workers, and which belong in TypeScript. It builds on [architecture-learnings.md](architecture-learnings.md) and [sidecar.md](sidecar.md).

## 1. Framing

[architecture-learnings.md](architecture-learnings.md#2-learnings) (L6) established that the footprint and packaging cost of the Node backend come from native addons and heavy WASM packages (`_modules/` accounts for 347 MB of the 555 MB full bundle), not from JavaScript.

Today the repository carries duplicate engines across languages. `native/` already implements C++20 engines for timeline rendering and export, game runtime and physics, realtime audio DSP, `wgpu-native` image/compute kernels, local storage, and secrets. Meanwhile, `packages/` ships parallel N-API addons, WASM modules, and TypeScript renderers for the same work.

Two rules govern what moves out of Node:

1. **Single implementation (L3).** Do not keep two copies of rendering, media, or business logic. If C++ owns an engine for native apps, Node invokes that binary instead of maintaining a second addon/TS copy. If Node must own a feature for cloud or providers, do not duplicate it in C++.
2. **Process-boundary fit.** One-shot CLI binaries fit coarse-grained batch or streaming work where startup overhead is small compared to runtime. High-frequency per-node ops or multi-second model loads require a resident stdio/socket worker instead of one-shot process spawns.

## 2. Current Heavy Dependencies in Node

Observed sizes in a macOS arm64 workspace `node_modules/` (excluding dev/web-only packages):

| Domain | Node Dependencies & Observed Footprint | Primary TS Consumers |
|---|---|---|
| Timeline, video & 2D/3D render | `webgpu` / Dawn (68 MB), `@seydx/node-av` (59 MB), `three` + `three-stdlib` (54 MB), `fabric` (28 MB), `@napi-rs/canvas` (25 MB), `mediabunny` + `@mediabunny` (20 MB), `@dimforge/rapier3d-compat` (7.3 MB), `playwright` (5 MB), `manifold-3d` (3 MB) | [`packages/timeline/src/render/`](../../../packages/timeline/src/render/), [`packages/video-nodes/src/nodes/`](../../../packages/video-nodes/src/nodes/), [`packages/game-renderer/src/`](../../../packages/game-renderer/src/), [`packages/agents/src/timeline-preview/`](../../../packages/agents/src/timeline-preview/) |
| Audio DSP | `node-web-audio-api` (41 MB), `@k13engineering/rubberband` (WASM) | [`packages/audio-nodes/src/`](../../../packages/audio-nodes/src/) |
| Local AI inference | `onnxruntime-node` (208 MB), `onnxruntime-web` (91 MB), `node-llama-cpp` (43 MB), `tesseract.js-core` (43 MB), `kokoro-js` (29 MB) | [`packages/runtime/src/providers/`](../../../packages/runtime/src/providers/), [`packages/transformers-js-provider/src/`](../../../packages/transformers-js-provider/src/), [`packages/whisper-cpp/src/`](../../../packages/whisper-cpp/src/) |
| Documents & PDF | `pdf-parse` (44 MB), `@llamaindex/liteparse` (39 MB), `pdfjs-dist` (36 MB), `@hyzyla/pdfium` (11 MB), `tesseract.js-core` (43 MB) | [`packages/document-nodes/src/`](../../../packages/document-nodes/src/), [`packages/document-processing/src/`](../../../packages/document-processing/src/) |
| Local state & OS | `better-sqlite3` (27 MB), `sqlite-vec`, `keytar`, `sharp` | [`packages/database-sqlite/`](../../../packages/database-sqlite/), [`packages/vectorstore/src/`](../../../packages/vectorstore/src/), [`packages/security/src/`](../../../packages/security/src/), [`packages/image-nodes/src/`](../../../packages/image-nodes/src/) |

## 3. Multi-Axis Evaluation Matrix

| Oppt | Footprint Removed (Node) | Speed & Memory Gain | Code & Parity Payoff | Effort | Linux / Cloud Fit | IPC Fit | Priority |
|---|---|---|---|---|---|---|---|
| **O1: Timeline Render CLI** | High (`@napi-rs/canvas`, `mediabunny`, Playwright render, part of `webgpu`) | Very high (GPU compositing, native decode, RAM reclaimed on exit) | Very high (retires ~15.3k LOC in `packages/timeline/src/render/`, removes preview drift) | **M** (Qt headless CLI) / **XL** (Qt-free) | Medium (needs Qt6 offscreen + EGL/Vulkan or software fallback) | High (one-shot batch or `FrameServerCli`) | **1 (High)** |
| **O2: Media Ops (`node-av` to FFmpeg/C++)** | High (59 MB `node-av` + ~20 MB `mediabunny`) | Medium (same FFmpeg core, removes N-API copies and duplicate FFmpeg build) | High (simplifies ~3.9k LOC in `packages/runtime/src/media/`, one LGPL build) | **S to M** | High (already self-compiled FFmpeg) | High (CLI + stdio pipes for frames/PCM) | **1 (High)** |
| **O5: Local AI Binaries** | Very high (`node-llama-cpp` 43 MB, `onnxruntime-node` 208 MB, `tesseract` 43 MB) | High (VRAM reclaimed on exit, crash isolation from Node) | Medium (replaces bindings, keeps TS orchestration) | **S** (llama/whisper) / **M** (ONNX/OCR) | High (standard Linux binaries, CUDA/CPU) | Good (resident local HTTP/stdio server for warm weights) | **1 (High)** |
| **O8: Local DB, Vectors & Keychain** | Medium (`better-sqlite3` 27 MB, `sqlite-vec`, `keytar`) | Low to medium (unmeasured per M1, removes ABI rebuilds) | High (single local data owner, Electron and native apps share folders) | **M** (planned as T11 + `sqlite-vec`) | N/A (cloud keeps Drizzle + Postgres) | Good (existing daemon wire protocol) | **2 (In Flight)** |
| **O3: Headless Game CLI** | High (`three` + `three-stdlib` 54 MB, `rapier3d` 7.3 MB, `@napi-rs/canvas`) | Very high (deterministic C++/Jolt vs JS/WASM) | Very high (retires ~18.9k LOC in `packages/game-renderer/`) | **M** (gated on retiring legacy web games) | Good (C++ headless target already exists) | High (one-shot capture/bench CLI) | **2 (Medium-High)** |
| **O6: Image & GPU Kernels Worker** | High (`webgpu` Dawn 68 MB, `fabric` 28 MB, `sharp` platform libs) | High (native `wgpu-native` + `native/kernels`, no V8 pixel churn) | High (unifies ~22.9k LOC across `packages/gpu` and `packages/image-nodes`) | **L** (worker protocol + node migration) | Medium (`wgpu` headless Vulkan/llvmpipe on Linux) | Mixed (too chatty for one-shot CLI, needs resident worker) | **3 (Medium)** |
| **O4: Audio DSP & Bounce CLI** | Medium (`node-web-audio-api` 41 MB, `rubberband` WASM) | High (native SIMD DSP, lower GC/latency) | Medium (unifies ~8.2k LOC in `packages/audio-nodes/` with `native/realtime`) | **M to L** (node-by-node parity + synthesis) | High (Qt-free C++20) | Good (batch bounce CLI or stdio worker) | **3 (Medium)** |
| **O7: PDF & Document CLI** | High (`pdf-parse` 44 MB, `liteparse` 39 MB, `pdfjs-dist` 36 MB, `pdfium` 11 MB, `tesseract` 43 MB) | High (bounds peak RAM, isolates PDF parser crashes) | Low (~580 LOC in `packages/document-nodes/` and `packages/document-processing/`) | **M** (new C++ tool + PDFium/MuPDF build) | High (headless CPU-only) | High (one-shot CLI per file) | **4 (Opportunistic)** |

## 4. Detailed Evaluation per Opportunity

### O1: Headless Timeline Render CLI

- **Current state:** [`native/timeline/src/export/ExportCli.cpp`](../../../native/timeline/src/export/ExportCli.cpp), `FrameExportCli.cpp`, and `FrameServerCli.cpp` already exist inside `nodetool-timeline`, backed by golden PSNR tests and a Linux offscreen capture test in [`native/timeline/src/export/module.cmake`](../../../native/timeline/src/export/module.cmake). They link `Qt6::Gui`, `Qt6::GuiPrivate` (`QRhi`), and `Qt6::Quick` (`QQuickRenderControl`). [`native/timeline-player/CMakeLists.txt`](../../../native/timeline-player/CMakeLists.txt) already isolates `nodetool_timeline_scene` (no GUI) from decode and QML layers.
- **Pros:**
  - Retires ~15.3k LOC in [`packages/timeline/src/render/`](../../../packages/timeline/src/render/) plus timeline browser/canvas rendering paths in [`packages/video-nodes/src/nodes/timeline/`](../../../packages/video-nodes/src/nodes/timeline/) and [`packages/agents/src/timeline-preview/`](../../../packages/agents/src/timeline-preview/).
  - One renderer covers native preview, native export, server export, CLI render, and agent preview/contact-sheet frames (`FrameServerCli` fits multi-frame agent inspection).
  - GPU compositing and full memory reclamation on exit.
- **Cons:**
  - A Qt-free rewrite is XL effort and would duplicate `QRhi`, text shaping, and shader compilation.
  - A trimmed Qt headless binary (without QML UI panels, JUCE, chat, or storyboard) is M effort, but still ships Qt6 Core/Gui/Quick + FFmpeg (~30 to 50 MB) and must pass Linux Docker offscreen golden tests before deleting the TS renderer on cloud servers.
- **Verdict:** Split out a trimmed Qt headless CLI target rather than rewriting without Qt. Gate deletion of the TS renderer on Linux Docker golden-test parity.

### O2: Media Probe, Decode, and Filter Ops (`node-av` to FFmpeg/C++)

- **Current state:** [`packages/runtime/src/media/`](../../../packages/runtime/src/media/) (~3.9k LOC) wraps `node-av` (59 MB N-API FFmpeg) for probe, decode, mux, concat, filter graphs, and frame extraction. Native packaging already builds and ships a self-compiled LGPL FFmpeg binary for encoding.
- **Pros:**
  - Removes 59 to 79 MB (`node-av` + `mediabunny`) and eliminates N-API ABI rebuilds.
  - One LGPL FFmpeg build across desktop, sidecar, and server keeps codecs and licensing consistent.
  - Minimal new C++ code if ops invoke `ffmpeg` / `ffprobe` directly and stream rawvideo/PCM over stdio pipes.
- **Cons:**
  - In-memory packet/frame loops require careful stdio backpressure, error parsing, and abort handling.
  - Spawning `ffprobe` in a tight loop over hundreds of assets is slower than in-process calls unless batched or cached in asset metadata.
- **Verdict:** Highest ROI-to-effort ratio. Low risk, identical behavior on macOS, Windows, and Linux Docker.

### O3: Headless Game Renderer and Playtest CLI

- **Current state:** [`packages/game-renderer/src/`](../../../packages/game-renderer/src/) (~18.9k LOC) pulls `three`, `three-stdlib`, `@dimforge/rapier3d-compat`, `@napi-rs/canvas`, and `webgpu`. [`native/game/`](../../../native/game/) already provides the deterministic 60 Hz C++20/Luau/Jolt engine with headless capture and benchmarking.
- **Pros:**
  - Removes a large duplicate 3D rendering and physics stack from Node.
  - Deterministic headless capture, autoplay, and benchmarking run natively.
- **Cons:**
  - Deleting `packages/game-renderer/` requires migrating or retiring legacy JS/web-engine game documents.
  - Browser game export continues to rely on the WASM build of `native/game`.
- **Verdict:** High medium-term payoff, gated mainly by product deprecation of legacy JS-engine games.

### O4: Audio DSP and Offline Bounce CLI

- **Current state:** [`packages/audio-nodes/src/`](../../../packages/audio-nodes/src/) (~8.2k LOC) depends on `node-web-audio-api` (41 MB Rust N-API addon) and `@k13engineering/rubberband` (WASM). [`native/realtime/`](../../../native/realtime/), [`native/kernels/`](../../../native/kernels/), and [`native/instruments/`](../../../native/instruments/) hold Qt-free C++20 audio DSP.
- **Pros:**
  - Drops the 41 MB `node-web-audio-api` addon.
  - Qt-free C++20 target compiles cleanly on Linux, macOS, and Windows.
  - Shares DSP kernels with timeline audio and the realtime engine.
- **Cons:**
  - `audio-nodes` exposes Web Audio graph primitives (oscillators, filters, convolution, synthesis, time-stretch) that do not map 1:1 to a single existing C++ CLI today, making full parity M to L effort.
- **Verdict:** Phase 2 candidate after O2 establishes the media/DSP CLI pattern.

### O5: Local AI Inference as Managed Binaries

- **Current state:** [`packages/whisper-cpp/src/whisper-server-provider.ts`](../../../packages/whisper-cpp/src/whisper-server-provider.ts) already delegates to an external server binary. By contrast, [`packages/runtime/src/providers/node-llama-cpp-provider.ts`](../../../packages/runtime/src/providers/node-llama-cpp-provider.ts) and [`packages/transformers-js-provider/src/`](../../../packages/transformers-js-provider/src/) load N-API/WASM runtimes (`node-llama-cpp` 43 MB, `onnxruntime-node` 208 MB, `onnxruntime-web` 91 MB, `tesseract.js-core` 43 MB) inside Node.
- **Pros:**
  - Cuts the largest runtime binaries from Node without writing custom C++ inference code. Upstream maintains `llama-server` and `whisper-server`.
  - GPU driver and VRAM out-of-memory faults crash only the child process, never the server or sidecar.
  - Stopping the child immediately returns VRAM and RAM to the OS.
- **Cons:**
  - Requires process lifecycle management (port/socket allocation, health checks, idle timeout, binary download and checksum verification).
  - `@huggingface/transformers` wraps JS tokenizers and pre/post-processing across many model families. Isolating it as an optional runtime install is better than rewriting its model zoo in C++.
- **Verdict:** High priority for `node-llama-cpp` to `llama-server` (matching `whisper-server`). Keep `transformers.js` / ONNX optional rather than rewriting it in C++.

### O6: Image Processing and GPU Kernels Worker

- **Current state:** [`native/graph-runner/cmake/host-image-gpu.cmake`](../../../native/graph-runner/cmake/host-image-gpu.cmake) already provides Qt-free `gr_host_image`, `gr_host_gpu` (`wgpu-native`), and `nodetool_kernels` in C++20. Node still carries `webgpu` / Dawn (68 MB), `fabric` (28 MB), and `sharp` across [`packages/gpu/src/`](../../../packages/gpu/src/) (~12k LOC) and [`packages/image-nodes/src/`](../../../packages/image-nodes/src/) (~10.9k LOC).
- **Pros:**
  - Removes Dawn (68 MB) and `sharp` / `fabric` from Node.
  - Runs the same WGSL shaders and C++ kernels in Node workflows as in `native/node-editor` and `native/graph-runner`.
  - Completely Qt-free, yielding a small native binary.
- **Cons:**
  - Image workflows execute many short nodes in sequence. One-shot CLI startup would pay GPU device initialization on every node, so this requires a resident stdio/shared-memory worker (or delegating image subgraphs to `nodetool-graph-runner`).
  - Migrating all image, sketch, and canvas nodes is L effort.
- **Verdict:** Implement as a resident worker (or via `nodetool-graph-runner`), not a one-shot CLI. Schedule after O1 and O2.

### O7: PDF and Document Extraction CLI

- **Current state:** [`packages/document-nodes/src/`](../../../packages/document-nodes/src/) (~540 LOC) and [`packages/document-processing/src/`](../../../packages/document-processing/src/) (~34 LOC) pull ~173 MB of overlapping dependencies (`pdf-parse` 44 MB, `@llamaindex/liteparse` 39 MB, `pdfjs-dist` 36 MB, `@hyzyla/pdfium` 11 MB, `tesseract.js-core` 43 MB).
- **Pros:**
  - Clean one-shot CLI contract: file path in, extracted text/layout JSON or page PNGs out.
  - Bounds peak RAM and isolates malformed-PDF crashes from V8.
  - Pure CPU headless binary builds cleanly on all platforms.
- **Cons:**
  - No C++ PDF code exists in `native/` today, so this introduces a new third-party C++ build dependency (PDFium or MuPDF).
  - Consolidating the four overlapping Node PDF libraries down to one removes most of the bloat without adding C++ build overhead.
- **Verdict:** Consolidate the duplicate JS PDF dependencies first. Build a native PDF/OCR CLI only if memory spikes or OCR speed remain a real bottleneck.

### O8: Local SQLite, Vector Search, and Keychain

- **Current state:** Already on the roadmap as step T11 in [architecture-learnings.md](architecture-learnings.md#6-order-of-the-remaining-work). [`native/daemon/`](../../../native/daemon/) and [`native/secrets/`](../../../native/secrets/) cover SQLite and keychain, while `sqlite-vec` remains in [`packages/vectorstore/src/sqlite-vec-store.ts`](../../../packages/vectorstore/src/sqlite-vec-store.ts).
- **Pros:**
  - Drops `better-sqlite3`, `sqlite-vec`, and deprecated `keytar` from desktop Node.
  - Lets native apps, Electron, and CLI open the same local project folder safely.
- **Cons:**
  - Cloud servers still keep Drizzle and Postgres/Supabase.
  - Adding `sqlite-vec` to the daemon must stay a generic index operation (rule P2) with no product search heuristics in C++.
- **Verdict:** Continue T11 and include a generic `sqlite-vec` surface so desktop Node drops SQLite addons completely.

## 5. Execution Pattern Selection

| Pattern | Fit | Candidates | Trade-offs |
|---|---|---|---|
| **One-shot CLI** | Batch jobs, file/pipe I/O, infrequent calls | **O1** (full export), **O2** (transcode/filter/extract), **O3** (game capture/bake), **O4** (offline bounce), **O7** (PDF/OCR) | OS reclaims 100% of RAM/VRAM on exit. Same binary usable by Node, C++ apps, agents, and shell users. Too slow for tight per-frame or per-node loops. |
| **Resident stdio / socket worker** | Heavy startup (GPU device or model weights) or high-frequency small ops | **O1** (`FrameServerCli` for multi-frame preview), **O5** (`llama-server`, `whisper-server`), **O6** (`wgpu-native` + `kernels` worker) | Amortizes GPU/model init. Needs lifecycle management, idle timeout, and crash restart. Follow the JSONL + shared-memory pattern in [`native/vst-host/`](../../../native/vst-host/). |
| **Local storage daemon** | Atomic local writes, locks, change feed, secrets | **O8** ([`native/daemon/`](../../../native/daemon/)) | Single local data owner. Keep free of rendering and compute (see S2 in [architecture-learnings.md](architecture-learnings.md#4-deferred-simplification-of-the-daemon)). |

## 6. What Stays in Node / TypeScript

- **Provider adapters, auth, webhooks, generation lifecycle/recovery, and agent orchestration:** Fast-moving HTTP/JSON APIs with no native speed benefit and high parity cost (rules P3 and P6 in [architecture-learnings.md](architecture-learnings.md#3-rules)).
- **Control-plane servers:** Fastify HTTP, tRPC, WebSocket, and MCP endpoints are I/O-bound glue.
- **Small pure-JS parsers and utilities:** `zod`, `marked`, `papaparse`, `cheerio`, `js-yaml`, `fflate`, `diff`. Small footprint and zero ABI cost.
- **QuickJS WASM (`@jitl/quickjs-ng-wasmfile-release-sync`):** Only ~772 KB. Cheap to keep if Node-side CodeAct runs in-process, while `native/graph-runner` links QuickJS-ng natively for workflow execution.

## 7. Architectural Risks

- **R1: Cloud / Linux headless parity.** If **O1** or **O6** depends on macOS frameworks or a GUI session without a verified Linux Docker headless path (EGL/Vulkan/llvmpipe), the cloud server must retain the TS implementation and the codebase pays permanent dual-maintenance cost (L3).
- **R2: Binary sprawl and duplicated static libraries.** Shipping ten separate C++ executables that each statically link FFmpeg, `wgpu`, SQLite, or image codecs gives back the disk savings. Prefer either a multi-call binary (subcommands sharing one executable) or a shared `bin/` + `lib/` layout.
- **R3: IPC overhead on raw media buffers.** Passing uncompressed 4K frames or long PCM buffers through JSON/base64 negates native speed. Use staged file paths for batch CLIs and raw stdio binary streams or shared memory for frame/audio workers.
- **R4: Cross-platform build and signing matrix.** Replacing npm prebuilt addons moves macOS (arm64/x64), Windows (x64), and Linux (x64/arm64) compilation and signing onto internal CI. Consolidating into fewer multi-call targets limits CI and release overhead.

## 8. Recommended Rollout Sequence

1. **Wave 1 (Fastest footprint cut, lowest C++ risk):**
   - **O2:** Replace `node-av` and `mediabunny` calls in `packages/runtime/src/media/` with the self-compiled FFmpeg binary + stdio pipe helpers.
   - **O5:** Replace `node-llama-cpp` with managed `llama-server` (matching `whisper-server`), and keep `transformers.js` / `onnxruntime-node` out of the default core install.
2. **Wave 2 (Largest duplication removal):**
   - **O1:** Extract a trimmed headless `nodetool-timeline-render` / `frame-server` target from `native/timeline/src/export/` and verify golden parity in Linux Docker before retiring `packages/timeline/src/render/`.
   - **O8:** Finish step T11 daemon migration for local Node and add generic `sqlite-vec` queries so desktop Node drops SQLite addons.
3. **Wave 3 (Remaining compute unification):**
   - **O3:** Retire Node `game-renderer` onto `native/game` headless CLI once legacy JS-engine games are deprecated.
   - **O6:** Expose `native/graph-runner`'s Qt-free `wgpu-native` + `native/kernels` as a resident worker to drop `webgpu` Dawn and `sharp`.
   - **O4 / O7:** Tackle audio DSP CLI and native PDF/OCR CLI as needed after consolidating duplicate JS PDF packages.

## 9. Open Decisions

- **Q1:** Is the primary target an addon-free desktop/sidecar install, or full parity on Linux Docker cloud servers as well? That sets whether headless Linux rendering is a launch gate for **O1** and **O6**.
- **Q2:** For **O1**, is a trimmed Qt6 headless binary (`QtCore` + `QtGui` + `QRhi` + `QtQuick`) acceptable to ship in server/CLI packages, given the XL cost of a Qt-free rewrite?
- **Q3:** Should native helpers ship as separate single-purpose binaries or as a shared multi-call binary (or shared `lib/` directory) to avoid duplicating FFmpeg, `wgpu-native`, and image libraries on disk?
