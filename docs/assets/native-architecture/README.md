# Native Codebase Architecture Diagrams

Visual reference for the C++20 and Qt 6 stack under [`native/`](../../../native/README.md). Open [`index.html`](index.html) in a browser for interactive zoom, pan, and keyboard switching, or inspect each SVG below.

## 1. System Layers & Package Boundaries

Unidirectional stack from desktop applications and standalone runtimes down through shared Qt Quick modules, media and GPU engines, host service facades, and Qt-free C++20 foundations, alongside the TypeScript codegen and CI verification rails.

![Native Stack Overview & Layer Boundaries](01-system-layers.svg)

## 2. AppHost, Persistence Modes & Process Topology

How native applications connect through `AppHost` and `qt-bridge` across in-process local SQLite (`nodetool_datastore`), the multi-app C++ store daemon (`nodetool-daemon` with child `nodetool-migrate`), remote `ServerSession`, and the isolated Node 22 provider sidecar (`nodetool_providers`).

![AppHost, Persistence Modes & Process Topology](02-host-and-persistence.svg)

## 3. Graph Runner & Hybrid C++ / QuickJS / GPU Execution

How `native/graph-runner` compiles TypeScript nodes into integrity-checked QuickJS-ng bytecode (`guest.bin`), executes graphs inside the C++20 actor kernel (`gr_kernel`), gates native I/O through explicit `__host.*` grants, and shares `wgpu-native` textures into `nodetool_gpu_preview`.

![Graph Runner & Hybrid C++ / QuickJS / GPU Execution](03-execution-and-sandbox.svg)

## 4. Media Decode, Timeline Compositor & Realtime Audio Pipeline

Hardware video decoding and QRhi compositing in `timeline-player`, shared lock-free audio routing across `audio-io`, `juce-bridge`, `instruments`, and out-of-process `vst-host`, and the bounded-stall `realtime` engine with offline and `wasm32` parity.

![Media Decode, Timeline Compositor & Realtime Audio Pipeline](04-media-audio-realtime.svg)

## 5. Thread Affinity, Ownership Rules & Native Game Engine

Sanitizer-enforced thread lanes and RAII ownership boundaries from [`native/AGENTS.md`](../../../native/AGENTS.md) paired with the deterministic 60 Hz [`native/game`](../../../native/game/docs/ARCHITECTURE.md) engine DAG across desktop, headless `game-worker`, and browser WASM targets.

![Thread Affinity, Ownership Rules & Native Game Engine](05-threading-ownership-and-game.svg)
