# Native C++ and Qt — Agent Rules

These rules apply to every project under `native/`: the C++/Qt editors, the
media pipeline, the graph runner and the VST host. Area overlays such as
[Native UI primitives](ui_primitives/AGENTS.md) and
[Native chat](chat/AGENTS.md) add to them.
[Native local chat](chat-local/AGENTS.md) covers the stored chat of apps with
no server, which the timeline links. For C++ idioms, use the
[modern-cpp skill](../.claude/skills/modern-cpp/SKILL.md). For Qt Quick views
that load or scroll, follow
[Qt Quick performance](ui_primitives/PERFORMANCE.md).

[Realtime engine rules](realtime/AGENTS.md) cover the headless realtime core
and its provisional milestone gates. [Audio I/O rules](audio-io/AGENTS.md) cover the
device layer that the realtime engine and the timeline player share. [Timeline player rules](timeline-player/AGENTS.md)
cover the preview module that the timeline app and the node editor share.

`native/document-editor/` holds the `NodeTool.DocumentEditor` Markdown editor
QML module, the QtCore-only `nodetool_markdown_blocks` library (verified
against `@nodetool-ai/protocol` by the Node/C++ oracle), and the
`nodetool_document_editor_host` adapter connecting `DocumentController` and
`DocumentSyncController` to `Documents`, `Rows`, `MediaStore`, and
`ChatSession` without blocking the UI thread.

[`native/activity/`](activity/README.md) holds the `NodeTool.Activity` background
activity panel. Hosts feed it `ActivitySource` objects, so it depends on no host
app. The timeline's server and local render sources stay in
`timeline/src/activity/`.

[`native/provider-settings/`](provider-settings/README.md) holds the
`NodeTool.ProviderSettings` provider and API key dialog. Hosts feed it a
`ProviderSettingsSource`, so it depends only on the UI primitives and the
`settings` and `secrets` facades. The timeline's source stays in
`timeline/src/providersettings/`.

[`native/entities/`](entities/README.md) holds the `NodeTool.Entities` entity
panel, its editor and the entity cards. Hosts feed the panel an `EntitySource`,
and pass their AI picture dialog and writing assistant as components. The
timeline's `EntityLibrary` and `EntityAssist` stay in `timeline/src/entities/`.

[Core rules](core/AGENTS.md) cover the standalone async operation and lane primitives (`nodetool_core`).

[Media store rules](media-store/AGENTS.md) cover media leases, byte readers, cache, partial range scheduling, and local, fake, and remote stores (`nodetool_media_store`).

The shared Qt-free host foundations under `native/` are `protocol/`
(`nodetool_protocol`: generated C++20 protocol DTOs, `nlohmann::json` codecs,
strict Zod-compatible validators, and single-pass `refsOf` asset scanner from
`packages/protocol/src/api-schemas/`, verified with
`npx tsx packages/protocol/scripts/generate-protocol-cpp.ts --check`, documented
in [protocol/README.md](protocol/README.md)), `net/`
(`nodetool_net`: HTTP client, WebSocket client, and egress checks),
`datastore/` (`nodetool_datastore`: local SQLite `Datastore`, `WriterLock`, and
in-process `ChangeBus`, Qt-free and network-free), and `server-session/`
(`nodetool_server_session`: server `Session`, pinned instance `Identity`,
buffered HTTP `Transport`, and WebSocket `ChangeFeed` over `nodetool_net`).

`native/daemon/` holds the document daemon of the
[daemon plan](../docs/plans/native-apps/daemon.md): the Qt-free
`nodetool_daemon_client` library, the `nodetool-daemon` executable that owns
`writer.lock` and serves every method from a C++ store, and the
`tst_daemon_*` suites. The daemon links no QuickJS, no `nodetool_datastore`
and no `nodetool_graph_runner`, and loads no service module: do not add one of
them to `nodetool_daemon_server`. From the graph runner it takes
`gr_sqlite` and the libvips adapter `gr_host_image` alone, through
`graph-runner/cmake/base-libs.cmake`, so a build of `native/daemon`
configures no kernel, GPU, media, ICU or Wasmtime dependency.
`AppHost::openLocal` and the document editor host use it when
`LocalOwner` resolves to `Daemon`, which is the default (`NODETOOL_DAEMON=0`
selects the in-process store). A host
app ships the daemon beside its executable with
`nodetool_app_host_ship_daemon(<target>)`, and a macOS bundle carries it in
`Contents/Helpers/`. The Windows package carries `nodetool-daemon.exe` beside
the app. The `modules` folder of a package (`Contents/Resources/modules` on
macOS) holds `migrate.bin`, and `documents.bin` and `reads.bin` for the
in-process store, which an app uses when `NODETOOL_DAEMON=0` is set. It
also holds `provider-sidecar.mjs`, the provider sidecar of local chat, which
`nodetool_chat_local_ship_sidecar(<target>)` copies there. The app runs it with
the Node binary of `backend/runtime`.
Database migrations stay TypeScript and never run in the daemon process: the
daemon keeps `writer.lock` and starts `nodetool-migrate`
(`native/datastore/migrate/`) as its child with
`--parent-locked <instanceId>`, waits for its exit, and checks the schema
again. A failed, hung or killed helper is `migration_failed`, with no other
path. The helper ships beside the daemon, and `migrate.bin` ships in the
modules folder. `nodetool_writer_lock` is `WriterLock` alone, for a program
that must not link the graph runner, such as the daemon.
`nodetool::FolderRoots` (`core/include/nodetool/core/folder_roots.h`) is the
replaceable folder set of the daemon's file writes. The graph runner names it
`gr::FolderRoots`.
The transport and the detached start have one interface with a file for each
platform (`transport_posix.cpp` and `transport_win.cpp`, `launch_*.cpp`,
`server/start_*.cpp`). Shared code calls `transport::pollStreams`, `sendSome`
and `recvSome`, never a socket or pipe call. `tst_daemon_pipe_win` is the
Windows-only suite.
`tst_daemon_two_editors` runs the built `nodetool-timeline` and
`nodetool-document-editor-preview` executables. It is registered only when
`NODETOOL_DAEMON_TIMELINE_BIN` and `NODETOOL_DAEMON_DOCUMENT_EDITOR_BIN` name
them, so build both editors before the daemon project is configured.

[Instrument library rules](instruments/AGENTS.md) cover the imported JUCE synths
and their shared dependency and console tests.

The memory and thread ownership rules below are non-negotiable. Code that
breaks any of them has a bug, even when it compiles and its tests pass. If a
requirement cannot be met cleanly, stop and explain the conflict instead of
working around these rules.

Code that predates these rules carries a marker at each known violation:
`// native-rules #N: <why it breaks rule N>`. When you change marked code,
bring it into line with the rule and delete the marker. Never add new code
that needs a marker.

## Ownership

1. Every heap object has exactly one owner, expressed in the type.
   - Unique ownership uses `std::unique_ptr`. This is the default.
   - Shared ownership uses `std::shared_ptr` only with a comment that
     explains why unique ownership is impossible.
   - Raw pointers and references are non-owning and must never outlive the
     owner. Never call `delete` on a raw pointer.
2. Never write a naked `new` or `delete`. Use `std::make_unique` or
   `std::make_shared`. The exception is a Qt object parented to a QObject
   tree, whose parent must be documented.
3. Never mix Qt parent ownership and smart pointers on the same object.
4. Function signatures state ownership.
   - A function that takes ownership receives `std::unique_ptr<T>` by value.
   - A function that borrows receives `T&` or `const T&`, or `T*` when the
     argument is nullable.
   - Never return a raw pointer that the caller is expected to free.

## Media buffers and frames

5. Frames, audio buffers and GPU resources are owned by a single RAII handle
   type, such as `FrameHandle` or `GpuTexture`. Never pass a raw `AVFrame*`,
   buffer pointer or native GPU handle across a module boundary.
6. Wrap every C API resource (FFmpeg, Vulkan, Metal, audio APIs) in an RAII
   type with a custom deleter, immediately at the call site.
7. Moving a frame between pipeline stages is a move, never a copy of the
   pointer. After `std::move`, the source is not touched again.
8. A pooled buffer returns to its pool through its RAII destructor, never
   through a manual `release()` call.

## Threads

9. Every class declares its thread affinity in a comment at its top: UI
   thread only, decoder thread only, render thread only, or thread-safe with
   the synchronization mechanism named.
10. Data crosses threads only through an explicit handoff: a queue, a
    channel or a Qt queued signal. Shared mutable state needs a mutex,
    documented next to the data it guards.
11. A QObject is touched only on its owning thread. Make cross-thread calls
    with `QMetaObject::invokeMethod` and `Qt::QueuedConnection`.
12. Never capture a raw `this` or a raw pointer in a lambda that runs on
    another thread or later in time. Capture a `std::weak_ptr` or a
    `QPointer` and check it before use.

## Lifetime

13. Callbacks, signals and async tasks must not outlive the objects they
    reference. Disconnect or cancel them in the destructor.
14. Do not add global or static mutable state. One exception exists: the
    graph runner's process lane registry in
    `graph-runner/src/kernel/host_lanes.cpp` is never destroyed, because lane
    threads can still run when static destructors do. It may hold the host
    lanes, the job disposer and the asset destination queue, and nothing
    else. Its markers stay. Adding anything else to it needs a new decision.

## Verification

15. All code must pass AddressSanitizer, UndefinedBehaviorSanitizer and
    ThreadSanitizer builds. Fix sanitizer findings instead of suppressing
    them.
16. For every change that touches buffers or threads, the summary states who
    owns each new object, which thread touches it, and how it is destroyed.
17. After a C++ change, run `npm run test:affected:native`. It builds and runs
    only the ctest tests that depend on the changed files. Pass
    `--build <project>=<dir>` to reuse a build directory, and `--dry-run` to
    see the selection first. A project with changes and no configured build
    fails the run and prints the command that configures it. Pull request
    runs of the native timeline and graph-runner workflows, and main push
    runs of the graph-runner workflow, apply the same selection to their own
    build through `scripts/native-ci-test-selection.mjs`. The graph runner's
    nightly run tests everything. A file under a project that maps
    to no test input runs every test, so new runtime inputs need no CI change.
18. Changed C++ must pass `npm run lint:native -- --build <dir>`, which runs
    clang-tidy with [native/.clang-tidy](.clang-tidy) and clazy's Qt
    lifetime checks on the translation units of changed files. The build
    directory needs a Clang `compile_commands.json`
    (`-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`). A finding fails only on a line the
    change added or edited, so existing code is not a blocker, but fix
    findings you pass. Pull requests run it in the timeline ASan job and the
    graph runner's ASan and Release jobs. Suppress a false positive only with
    `// NOLINT(<check>): <reason>` (clang-tidy) or
    `// clazy:exclude=<check> <reason>` (clazy) on that line. A Qt object parented to a
    QObject tree (rule 2) takes
    `// NOLINT(cppcoreguidelines-owning-memory): parented to <owner>`.
    Flags and the header selection are in
    [scripts/native-lint.mjs](../scripts/native-lint.mjs).
