# NodeToolVstHost

`NodeToolVstHost` is an out-of-process JUCE helper that hosts third-party VST3 instruments and audio effects, plus AudioUnits on macOS, for NodeTool's timeline. Both the Electron desktop app ([`electron/src/vstHost.ts`](../../electron/src/vstHost.ts)) and the native Qt timeline ([`native/timeline`](../timeline/README.md)) start it as a child process, so a plug-in crash terminates only the helper and never the editor. The client restarts the helper on the next request.

- **Offline rendering and effect processing.** Plays MIDI note events through an instrument (`render`) or processes stereo audio through an effect (`process`), writing planar stereo float32 little-endian PCM to caller-named files. Each call resets the plug-in, applies the track's saved state first, and compensates plug-in latency.
- **Real-time shared-memory streaming.** Streams live stereo audio and MIDI blocks over a file-backed `MAP_SHARED` buffer paired with a Unix domain wakeup socket (`openLive`, `prepareLive`, `closeLive`) on macOS and Linux.
- **Native plug-in editors.** Opens each plug-in's own UI in a native `DocumentWindow` (`openEditor`, `closeEditor`) and polls for state edits so the timeline can persist them.
- **Presets and parameters.** Inspects and edits loaded plug-ins via `listPresets`, `selectPreset`, `getParameters`, and `setParameters`. Parameter values are normalized to `0..1` or supplied as display text; mutating commands return updated base64 state.
- **Isolated scanning.** Enumerates VST3 bundles and macOS AudioUnits in a short-lived `--scan` child process so a faulty plug-in cannot stall or crash live instances.

## CMake targets and source layout

The project requires CMake 3.22+, a C++17 compiler, and fetches JUCE `8.0.17-security` through [native/cmake/Juce.cmake](../cmake/Juce.cmake). Compile definitions enable `JUCE_PLUGINHOST_VST3=1`, `JUCE_PLUGINHOST_AU=1` on Apple, `JUCE_WEB_BROWSER=0`, and `JUCE_USE_CURL=0`.

| Target | Type | Condition | Purpose |
| --- | --- | --- | --- |
| `NodeToolVstHost` | Console app | Always | Production out-of-process VST3/AU host binary |
| `ToneInstrument` (`ToneInstrument_VST3`) | VST3 plug-in | `VSTHOST_BUILD_TESTS` & `VSTHOST_BUILD_TEST_PLUGINS` | Bundled sine synth (`NodeTool Test Tone.vst3`) with `level`, `latency` (0..2048), and `Default`/`Bright` presets |
| `GainEffect` (`GainEffect_VST3`) | VST3 plug-in | `VSTHOST_BUILD_TESTS` & `VSTHOST_BUILD_TEST_PLUGINS` | Bundled stereo effect (`NodeTool Test Gain.vst3`) with `gain` (0..2x, default 0.5x), `latency` (0..2048), and `bypass` |
| `tst_vsthostprotocol` | Console app | `VSTHOST_BUILD_TESTS` | Host binary built for Node.js protocol and scanner tests |
| `vst_host_test` | Console app | `VSTHOST_BUILD_TESTS` | C++ core test executable covering scan, render, state, latency, live audio, and contention |

| CMake option / cache variable | Default | Purpose |
| --- | --- | --- |
| `VSTHOST_BUILD_TESTS` | `ON` | Build `vst_host_test`, `tst_vsthostprotocol`, and register CTest suites |
| `VSTHOST_BUILD_TEST_PLUGINS` | `ON` | Build bundled `ToneInstrument` and `GainEffect` VST3 fixtures |
| `VSTHOST_TEST_FIXTURE_DIR` | `${CMAKE_CURRENT_BINARY_DIR}` | Directory containing prebuilt test VST3 artefacts when `VSTHOST_BUILD_TEST_PLUGINS=OFF` |
| `FETCHCONTENT_SOURCE_DIR_JUCE` | *(unset)* | Local JUCE checkout at `8.0.17-security` for offline builds |

| Source file | Responsibility |
| --- | --- |
| [`source/VstHostMain.cpp`](source/VstHostMain.cpp) | JSON-line stdin/stdout loop, `Host` command dispatcher, `LiveSession` RT worker, `EditorWindow`, and `--scan` subprocess driver (`ScannerParentWatch`) |
| [`source/VstHost.h`](source/VstHost.h), [`source/VstHost.cpp`](source/VstHost.cpp) | `vsthost::Instance`, `vsthost::LiveRenderState`, plug-in scanning, offline `render`/`process`, live `processLiveBlock`, latency tracking, presets/parameters, and planar float32 I/O |
| [`source/VstShmProtocol.h`](source/VstShmProtocol.h) | Cross-process shared-memory audio/MIDI layout (`ShmHeader`, `ShmBuffer`, `ShmMidiEvent`) shared with `native/timeline` |
| [`source/DenormalGuard.h`](source/DenormalGuard.h) | Stack-only `ScopedDenormalGuard` enabling FTZ/DAZ (x86/x64) or FZ (ARM64/ARM VFP) on audio threads |
| [`source/MacApplication.h`](source/MacApplication.h), [`source/MacApplication.mm`](source/MacApplication.mm) | macOS-only `initialiseMacApplication()` calling `[NSApplication sharedApplication]` before JUCE GUI startup (links `AudioUnit` and `CoreAudioKit`) |

## JSON-line control protocol

Requests arrive on `stdin` and replies leave on `stdout`, one compact JSON object per line (`protocol: 1`). Every request includes an `"id"` echoed in its reply. Failures reply `{"id":n,"ok":false,"error":"..."}`. Instances are keyed by the caller-supplied `"instance"` string (typically one per timeline track); changing `"path"` or `"uid"` for an existing key tears down its live session and editor before loading the replacement plug-in.

### Commands

| Command | Request fields | Reply fields (`ok: true`) | Notes |
| --- | --- | --- | --- |
| `hello` | — | `protocol`, `version`, `platform` | Handshake (`protocol: 1`) |
| `scan` | `dirs?`, `includeEffects?` | `plugins: [{uid, name, vendor, version, path, isInstrument, format}]` | Runs asynchronously in a `--scan` child process (180 s timeout) |
| `render` | `instance`, `path`, `uid?`, `state?`, `sampleRate`, `frames`, `events`, `out` | `channels` (2), `frames` | Offline instrument render; `events`: `[{pitch, velocity, startFrame, gateOffFrame}]`; `out` must be an absolute path |
| `process` | `instance`, `path`, `uid?`, `state?`, `sampleRate`, `frames`, `in`, `out` | `channels` (2), `frames` | Offline stereo effect pass; `in` and `out` must be absolute paths |
| `openLive` | `instance`, `path`, `uid?`, `state?`, `sampleRate`, `maxBlockFrames`, `renderQuantumFrames?`, `shmPath`, `sockPath` | `latencySamples`, `latencyGeneration`, `renderQuantumFrames`, `rtPolicyApplied` | Starts `LiveSession` worker (macOS/Linux only; error on Windows) |
| `prepareLive` | `instance`, `sampleRate`, `maxBlockFrames`, `renderQuantumFrames?`, `schedulingOnly?` | `latencySamples`, `latencyGeneration`, `renderQuantumFrames`, `rtPolicyApplied` | Re-prepares live rate/block or updates RT scheduling only (`schedulingOnly: true`) |
| `closeLive` | `instance` | `{}` | Stops and destroys the `LiveSession` for `instance` |
| `getLatency` | `instance`, `sampleRate?`, `maxBlockFrames?` | `latencySamples`, `latencyGeneration` | Probes current effective latency (`0` when bypassed) without resetting if already prepared |
| `setState` | `instance`, `path`, `uid?`, `state`, `expectedState?`, `generation?` | `latencySamples`, `latencyGeneration` | Applies base64 state (empty/null restores load-time default) even with an open editor; rejects if `expectedState` mismatches current state |
| `joinLiveState` | `instance`, `path`, `uid?`, `state`, `expectedState?`, `generation?` | `latencySamples`, `latencyGeneration` | Verifies state against `state`, restores only on mismatch, and adopts `generation` without echoing a `state` event |
| `setLiveState` | `instance`, `state` | `latencySamples`, `latencyGeneration` | Updates live instance state when no editor window is open |
| `openEditor` | `instance`, `path`, `uid?`, `state?`, `title?`, `generation?` | `hasEditor: true` | Opens or raises the plug-in's native editor window |
| `closeEditor` | `instance` | `{}` | Closes the editor window without emitting `editorClosed` |
| `listPresets` | `instance`, `path`, `uid?`, `state?` | `presets: [{index, name}]`, `currentPresetIndex` | Enumerates plug-in programs |
| `selectPreset` | `instance`, `path`, `uid?`, `state?`, `presetIndex` or `presetName` | `presets`, `currentPresetIndex`, `preset`, `state` | Selects by integer index or unique case-insensitive name |
| `getParameters` | `instance`, `path`, `uid?`, `state?` | `parameters: [{id, index, name, label, value, displayValue, defaultValue, minValue, maxValue, numSteps, isDiscrete, isBoolean, isAutomatable}]` | Reads all parameters (`value` normalized to `0..1`) |
| `setParameters` | `instance`, `path`, `uid?`, `state?`, `changes` | `parameters`, `state` | `changes`: 1..128 items, each with `id` or `index` and exactly one of `value` (`0..1`) or `displayValue` |
| `getState` | `instance` | `state` | Returns base64 plug-in state (empty string if none) |
| `dispose` | `instance` | `{}` | Closes live session and editor, removes instance (in-flight renders hold a `shared_ptr` until done) |
| `quit` | — | *(process exits)* | Stops the JUCE dispatch loop; closing `stdin` also exits |

### Unsolicited events

| Event | Payload | Trigger |
| --- | --- | --- |
| `state` | `{"event":"state","instance":key,"state":b64,"generation":gen}` | 400 ms editor poll detects a state change, or `setState`/`joinLiveState` fails an `expectedState` guard |
| `editorClosed` | `{"event":"editorClosed","instance":key,"state":b64,"generation":gen}` | User closes the native editor window via its close button |
| `latencyChanged` | `{"event":"latencyChanged","instance":key,"latencySamples":n,"latencyGeneration":g}` | 10 ms message-thread poller observes a change in `packedLatency_` (e.g., VST3 `restartComponent(kLatencyChanged)` or bypass toggle) |

### State, editor, and PCM conventions

- **Open editor precedence.** While an instance's editor is open, the window is the source of truth: `render`, `process`, `openLive`, and `setLiveState` do not overwrite the plug-in state. Explicit `setState` and `joinLiveState` still apply document history (undo/redo) with an editor open.
- **Optimistic concurrency.** Supplying `expectedState` to `setState` or `joinLiveState` checks the live plug-in state on the message thread first. On mismatch, the command fails and emits a fresh `state` event so a user's knob edit is never overwritten.
- **Offline audio format.** `render` and `process` accept sample rates from `8000` to `384000` Hz and durations up to 30 minutes (`sampleRate * 60 * 30` frames), using an internal 512-frame block size. Input and output files are raw planar stereo float32 little-endian: `frames` left samples followed by `frames` right samples (`frames * 2 * 4` bytes).

### Example session

```json
{"id":1,"cmd":"hello"}
{"id":1,"ok":true,"platform":"Mac OSX 15.0","protocol":1,"version":"1.0.0"}
{"id":2,"cmd":"getParameters","instance":"t1","path":"/path/to/NodeTool Test Tone.vst3","state":""}
{"id":2,"ok":true,"parameters":[{"defaultValue":0.5,"displayValue":"0.5","id":"level","index":0,"isAutomatable":true,"isBoolean":false,"isDiscrete":false,"label":"","maxValue":1.0,"minValue":0.0,"name":"Level","numSteps":2147483647,"value":0.5},{"id":"latency","index":1,"name":"Latency",...}]}
{"id":3,"cmd":"setParameters","instance":"t1","path":"/path/to/NodeTool Test Tone.vst3","changes":[{"id":"level","value":0.8}]}
{"id":3,"ok":true,"parameters":[...],"state":"..."}
{"cmd":"quit"}
```

## Real-time shared-memory protocol

[`source/VstShmProtocol.h`](source/VstShmProtocol.h) defines the cross-process live audio/MIDI transport used by `native/timeline` (`VstLiveChannel`). Each live instance maps one 64-byte-aligned, file-backed `MAP_SHARED` `ShmBuffer` and connects one `AF_UNIX` `SOCK_STREAM` socket for 1-byte wakeups and immediate peer-crash detection (`POLLHUP` / EOF).

| Constant | Value | Meaning |
| --- | --- | --- |
| `kShmMagic` | `0x4E545653` (`"NTVS"`) | Header validation magic |
| `kShmVersion` | `3` | Wire format version (`MappedShm::open` rejects mismatches) |
| `kShmMaxFrames` | `512` | Maximum frames per live audio block (`maxBlockFrames` clamped to `64..512`) |
| `kShmMaxMidiEvents` | `256` | Maximum `ShmMidiEvent` entries per block |
| `kShmMaxLatencySamples` | `960000` | Latency clamp (10 s at 96 kHz / 20 s at 48 kHz) |
| `kShmFlagReset` / `kShmFlagClose` | `1 << 0` / `1 << 1` | Transport discontinuity reset / graceful session shutdown |

Per-block handshake:

1. Client writes `inLeft`/`inRight`, `midi[0..numMidiEvents-1]`, `sampleRate`, `numFrames`, and `flags`, stores `header.requestSeq` (`memory_order_release`), and writes 1 byte to the Unix socket.
2. `LiveSession::worker_` wakes from `read()`, loads `header.requestSeq` (`memory_order_acquire`), runs `Instance::processLiveBlock()` on preallocated scratch buffers, writes `outLeft`/`outRight`, `latencySamples`, `latencyGeneration`, and `status` (`0` ok, `1` error, `2` closed), stores `header.responseSeq` (`memory_order_release`), and sends 1 byte back.
3. Client wakes from `poll()`/`read()`, verifies `responseSeq == seq`, and copies `outLeft`/`outRight`.

`ShmMidiEvent` carries standard channel messages (`0x8n` note-off with release velocity, `0x9n` note-on, `0xAn` poly pressure, `0xBn` CC, `0xDn` channel pressure, `0xEn` 14-bit pitch bend) and `kShmStatusNoteExpression` (`0xF4`, with `kShmExprTuning`/`Volume`/`Pan`/`Brightness`). Because JUCE's `MidiBuffer` hosting path has no VST3 note expression carrier, `decodeNoteExpression()` validates those events and `Instance::droppedNoteExpression()` counts them without allocating.

## Threading, locking, and real-time invariants

- **Thread roles.** The JUCE message thread runs `Host`, all control commands, native `EditorWindow` instances, the 400 ms editor/scan timer, and the 10 ms `LatencyPoller` timer. A stdin reader thread parses JSON lines and dispatches via `MessageManager::callAsync`. Each `LiveSession` owns one dedicated real-time worker thread (`worker_`). Offline `render` and `process` calls run on detached worker threads and bounce final `shared_ptr<Instance>` destruction back to the message thread via `MessageManager::callAsync`.
- **Lock hierarchy.** `Instance::lock` (`std::recursive_mutex`) serializes exclusive plug-in access; `Instance::stateMutex_` (`std::mutex`) guards `appliedState_`, `defaultState_`, and `stateVersion_`. When both locks are held, always acquire `lock` before `stateMutex_`. Base64 encoding/decoding in `getState()`, `tryGetState()`, and `setState()` runs outside `lock`, and `stateVersion_` prevents a slow unlocked getter from publishing stale state over a newer `setState()`.
- **Non-blocking live audio and contention recovery.** `Instance::processLiveBlock()` acquires `Instance::lock` with `std::try_to_lock`, and `LiveSession::worker_` acquires `scratchMutex_` with `std::try_to_lock`. When contended (e.g., during state save/load or `reprepare()`), `LiveRenderState::writeContendedBlock()` linearly fades out over `kFadeFrames` (`64`) frames and queues up to `kMaxPendingMidi` (`1024`) MIDI events plus reset flags without allocating. If contention exceeds 1024 events, it folds held notes, released notes, sustain (`CC64`), `CC121`, and controller values into fixed arrays and reconciles them on resume before crossfading back in over 64 frames.
- **Zero-allocation live render path.** `LiveSession` preallocates `scratchBlock_` (`preparedChannels() x 512`) and `scratchMidi_` (`kWorstCaseReplayMidiBytes = 65536`) before starting `worker_` and resizes only off the audio thread in `reprepare()`. `processLiveBlock()` rejects undersized scratch buffers and rate/block mismatches instead of calling `prepareToPlay()` or reallocating. For `<32` channels it uses a stack-backed `AudioBuffer` view; for `>=32` channels it shrinks and restores `scratchBlock_` in place with `avoidReallocating = true`.
- **Lock-free latency propagation.** `Instance::packedLatency_` packs `(generation << 32) | latencySamples` in a lock-free 64-bit atomic (`0` when the plug-in bypass parameter is `>= 0.5`). `PluginListener` and `processLiveBlock()` update atomics only and never post OS messages (`AsyncUpdater` is not used); `LatencyPoller` delivers coalesced callbacks on the message thread every 10 ms.
- **Real-time scheduling and denormals.** `applyHostAudioTimeConstraint()` runs during quiescent `LiveSession` startup (before `openLive` replies) and control-plane `reprepare()`/`updateScheduling()` calls, applying `QOS_CLASS_USER_INTERACTIVE` plus Mach `THREAD_TIME_CONSTRAINT_POLICY` on macOS or `SCHED_FIFO` on Linux from `renderQuantumFrames`. `ScopedDenormalGuard` re-asserts FTZ/DAZ (x86/x64) or FZ (ARM64/ARM VFP) on every audio block.
- **Isolated scanner lifetime.** `scan` spawns `NodeToolVstHost --scan <reqJson> <parentPid>` and reads its stdout until EOF or the 180 s timeout. Inside the scanner child, `ScannerParentWatch` polls parent liveness every 20 ms and calls `std::_Exit(1)` if the parent dies.
- **Headless editor mode.** Setting `QT_QPA_PLATFORM=offscreen` lets `openEditor` create an editor session and run the 400 ms state poller without instantiating a native OS window.

## Plug-in folders

The helper scans the standard VST3 folders below, plus any directories passed in `dirs` (`extraDirs`). On macOS it also enumerates AudioUnits through the system component registry. Scan results include `format` (`vst3` or `au`).

| Platform | Folders |
| --- | --- |
| macOS | `~/Library/Audio/Plug-Ins/VST3`, `/Library/Audio/Plug-Ins/VST3` |
| Windows | `C:\Program Files\Common Files\VST3` |
| Linux | `~/.vst3`, `/usr/lib/vst3`, `/usr/local/lib/vst3` |

## Build and test

Platform toolchains and dependencies are documented in [Dev Environment § VST instrument host](../../docs/dev-environment.md#vst-instrument-host).

### Electron helper build

From `electron/`:

```bash
npm run build:vst-host            # build and stage electron/vst-host/NodeToolVstHost
npm run build:vst-host -- --test  # also build test fixtures and run ctest
```

`electron/scripts/build-vst-host.mjs` configures `native/vst-host/build` in `Release` mode (universal `arm64;x86_64`, macOS deployment target `11.0` on macOS), caps parallel jobs to roughly 2.5 GB RAM per job (override with `CMAKE_BUILD_PARALLEL_LEVEL`), and stages the executable into `electron/vst-host/`.

### Direct CMake and CTest

From the repository root:

```bash
cmake -S native/vst-host -B native/vst-host/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/vst-host/build --config Release --parallel 4 --target NodeToolVstHost vst_host_test
ctest --test-dir native/vst-host/build -C Release --output-on-failure
```

To build offline without cloning JUCE, pass `-DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE` pointing at a checkout of `8.0.17-security`. To build only the production helper without test targets, pass `-DVSTHOST_BUILD_TESTS=OFF`.

### Test suites

CTest registers four suites that run against the bundled `ToneInstrument` (`test/tone/`) and `GainEffect` (`test/gain/`) fixtures and require no third-party plug-ins (Node.js is required for the protocol tests):

| CTest name | Executable / script | Coverage |
| --- | --- | --- |
| `vst_host_test` | `vst_host_test` | Scan (VST3 + macOS AU), presets/parameters, offline render & effect processing, latency compensation, base64 state & `setGetStatePublishHookForTest` race barrier, live MIDI/reset forwarding, denormal flushing, `kLatencyChanged` & bypass latency polling, zero-allocation >=32-ch scratch and 1024+ MIDI overflow reconciliation (macOS `malloc_logger`), and sustain/`CC121` overflow chase |
| `vst_editor_state` | [`test/editor-state.test.mjs`](test/editor-state.test.mjs) | Verifies an open editor preserves its non-default state across `render` requests and accepts default state once closed (depends on `vst_nondefault_state` fixture from `vst_host_test`) |
| `vst_plugins` | [`test/plugins.test.mjs`](test/plugins.test.mjs) | Full JSON-line RPC contract: presets, parameters, `setLiveState`, `joinLiveState`, `expectedState` conflict rejection, undo/redo with open editor, generation-tagged `state` events, and non-blocking `scan` |
| `vst_scanner_lifetime` | [`test/scanner-lifetime.test.mjs`](test/scanner-lifetime.test.mjs) | Kills host mid-scan and verifies no stale IPC files remain and orphan `--scan` child exits on parent death |

Environment hooks used by tests: `NT_VST_TEST_TMPDIR` (temp directory for `vst_host_test`), `NT_TONE_MIDI_LOG` (append received MIDI messages from `ToneInstrument`), `NT_TONE_INJECT_DELAY_MS` / `NT_TONE_INJECT_DELAY_EVERY` / `NT_TONE_INJECT_DELAY_START` / `NT_TONE_INJECT_STATE_DELAY_MS`, and `NT_GAIN_INJECT_DELAY_MS` / `NT_GAIN_INJECT_DELAY_EVERY` / `NT_GAIN_INJECT_DELAY_START`.

### Packaging and discovery

- Desktop releases build `NodeToolVstHost` per platform and `electron-builder` packs it as `resources/vst-host/`.
- On macOS, the release binary is universal (`arm64;x86_64`), signed, and notarized with the app.
- On Windows, CMake links the MSVC runtime statically (`MultiThreaded`/`MultiThreadedDebug`), so the helper needs no VC++ redistributable.
- Set `NODETOOL_VST_HOST` to point either desktop client at a custom helper executable.

## Related

- [Dev Environment § VST instrument host](../../docs/dev-environment.md#vst-instrument-host) — per-platform prerequisites and local setup
- [native/cmake/Juce.cmake](../cmake/Juce.cmake) — shared JUCE `8.0.17-security` FetchContent pin
- [electron/src/vstHost.ts](../../electron/src/vstHost.ts) — Electron child-process client
- [electron/scripts/build-vst-host.mjs](../../electron/scripts/build-vst-host.mjs) — Electron build and staging script
- [native/timeline/README.md](../timeline/README.md) — native Qt timeline consumer (`VstHostClient`, `VstLiveChannel`)
- [native/juce-bridge/README.md](../juce-bridge/README.md) — in-process JUCE instruments
- [native/audio-io/README.md](../audio-io/README.md) — native audio I/O backend
