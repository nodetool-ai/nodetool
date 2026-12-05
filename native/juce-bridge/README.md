# JUCE timeline instruments

`native/juce-bridge` adapts the imported [instrument libraries](../instruments/README.md) into the native timeline's audio engine and Qt UI. `nt_juce_bridge` wraps JUCE `AudioProcessor` synths as `audio::BlockProcessor` instruments with lock-free live parameter delivery; `nt_juce_editor` runs the GUI-side processor copy, generic parameter list model, and per-track JUCE editor windows.

[`native/timeline/CMakeLists.txt`](../timeline/CMakeLists.txt) includes this directory directly, linking `nt_juce_bridge` into `timeline_audio` and `nt_juce_editor` into `timeline_qml`.

## Targets & Dependencies

| Target | Kind | Sources | Key Dependencies | Purpose |
|---|---|---|---|---|
| `nt_juce_bridge` | `STATIC` | [`JuceInstrument.h`](JuceInstrument.h), [`JuceInstrument.cpp`](JuceInstrument.cpp) | `PUBLIC`: `nodetool_timeline_scene`, `nodetool_timeline_audio`, `nt_instruments_juce`; `PRIVATE`: all 19 `nt_instrument_*` static libraries | Runtime JUCE lease, device registry, and `JuceInstrument` audio processor bridge. |
| `nt_juce_editor` | `STATIC` (`AUTOMOC`) | [`JuceEditorSession.h`](JuceEditorSession.h), [`JuceEditorSession.cpp`](JuceEditorSession.cpp), [`JuceEditorWindows.h`](JuceEditorWindows.h), [`JuceEditorWindows.cpp`](JuceEditorWindows.cpp) | `PUBLIC`: `nt_juce_bridge`, `Qt6::Gui`; `PRIVATE`: `CoreFoundation` on Apple | UI-thread processor session, `QAbstractListModel` parameter list, and top-level JUCE `DocumentWindow` manager. |
| `tst_juceinstruments` | Executable | [`tst_juceinstruments.cpp`](tst_juceinstruments.cpp) | `nt_juce_bridge`, `nodetool_timeline_audio` (+ `../audio-io/tests/support` for `TestAllocationCounter`) | Per-device headless render, convolution, allocation, CPU budget, state round-trip, and SPSC concurrency tests. |
| `tst_juceeditor` | Executable (`AUTOMOC`) | [`tst_juceeditor.cpp`](tst_juceeditor.cpp) | `nt_juce_editor`, `Qt6::Test` | Headless Qt tests for `JuceEditorSession`, `JuceParameterModel`, live `InstrumentParameterLink` routing, and `JuceEditorWindows(false)`. |

If `nt_instruments_juce` is not already defined in the parent CMake tree, [`CMakeLists.txt`](CMakeLists.txt) adds `../instruments` with `EXCLUDE_FROM_ALL`.

## Instrument Schema & Device Registry

MIDI tracks select an in-process JUCE instrument with:

```json
{"type":"juce","device":"prophetx","state":"","gainDb":0}
```

`normalizeMidiInstrument` in [`TimelineJson.cpp`](../timeline-player/src/model/TimelineJson.cpp) fills defaults (`"device": "prophetx"` when missing or non-string, `"gainDb": 0` when non-finite), canonicalizes base64 `state` (clearing invalid base64), and clamps `gainDb` to `−120` through `+24` dB.

`nt::jucebridge::devices()` returns all 20 accepted device names mapped to the 19 factory pairs declared in [`../instruments/Factories.h`](../instruments/Factories.h):

| Device name(s) | Library target | Factory / APVTS accessor |
|---|---|---|
| `prophetx`, `rhodex`, `hammondx`, `grainy`, `dxxx`, `dreadx`, `junox`, `guitarx`, `choirx`, `moogx`, `bassx`, `drumx`, `impactx`, `worldx` | `nt_instrument_<name>` | `nt_create_<name>` / `nt_parameters_<name>` |
| `physix`, `physix-piano` | `nt_instrument_physix` | `nt_create_physix` / `nt_parameters_physix` (both names select Piano) |
| `physix-strings` | `nt_instrument_physix_strings` | `nt_create_physix_strings` / `nt_parameters_physix_strings` |
| `physix-brass` | `nt_instrument_physix_brass` | `nt_create_physix_brass` / `nt_parameters_physix_brass` |
| `physix-percussion` | `nt_instrument_physix_percussion` | `nt_create_physix_percussion` / `nt_parameters_physix_percussion` |
| `physix-plucked` | `nt_instrument_physix_plucked` | `nt_create_physix_plucked` / `nt_parameters_physix_plucked` |

Unknown device names return `nullptr` from `createProcessor()` and throw `std::invalid_argument` from `JuceInstrument` and `JuceEditorSession` constructors.

## Public API

All public types and free functions live in `namespace nt::jucebridge`.

| Header | Symbols | Responsibility |
|---|---|---|
| [`JuceInstrument.h`](JuceInstrument.h) | `Note`, `devices()`, `JuceRuntimeLease`, `createProcessor()`, `JuceInstrument` | Device enumeration, thread-safe JUCE runtime initialization lease, processor factory lookup, and the `audio::BlockProcessor` + `nt::ParameterSink` implementation. |
| [`JuceEditorSession.h`](JuceEditorSession.h) | `JuceParameterModel`, `JuceEditorSession` | GUI-side processor instance, `QAbstractListModel` exposing parameters to QML, gesture-batched state commits, peerless editor ownership, and JUCE message pumping. |
| [`JuceEditorWindows.h`](JuceEditorWindows.h) | `JuceTrackInstrument`, `JuceEditorWindows` | Per-track top-level JUCE `DocumentWindow` registry supporting both `JuceEditorSession` editors and caller-owned `juce::Component` content windows. |

### `JuceParameterModel` QML Roles

| Enum | Role name | Value |
|---|---|---|
| `NameRole` | `name` | Parameter display name (up to 64 chars). |
| `ValueRole` | `value` | Normalized parameter value in `[0, 1]`. |
| `TextRole` | `text` | Formatted value string with unit label appended if not already present. |
| `StepsRole` | `steps` | Discrete step count when `< getDefaultNumParameterSteps()`, else `0`. |
| `IndexRole` | `parameterIndex` | Zero-based index into `AudioProcessor::getParameters()`. |

## Audio Engine, Ownership & Threading

### Runtime lease (`JuceRuntimeLease`)

`JuceRuntimeLease` synchronizes `juce::ScopedJuceInitialiser_GUI` with a mutex-guarded reference count so worker threads never race on JUCE's non-atomic init counter. When constructed on the Qt main thread while a `QCoreApplication` exists, it pins JUCE to `QCoreApplication` via a child `AppJucePin` `QObject`. That pin keeps JUCE alive until `~QCoreApplication()` runs on the main thread, preventing worker-thread plan retirement from running `shutdownJuce_GUI()` off the main thread. Both `JuceInstrument` and `JuceEditorSession` hold `JuceRuntimeLease` as an earlier member than `processor_` so the lease outlives the processor.

### `JuceInstrument` ownership and lifecycle

- **Control thread**: Constructs `JuceInstrument`, validates notes (`startMs`/`offMs` finite, `offMs > startMs`, `pitch` in `0..127`, `velocity` in `1..127`, sorted by timestamp with note-offs before note-ons at equal timestamps), verifies every processor parameter is a `juce::RangedAudioParameter` with a matching APVTS raw `std::atomic<float>*`, restores base64 state, and preallocates planar stereo `juce::AudioBuffer<float>` (`audio::kMixBlockFrames` frames) and `juce::MidiBuffer` (`(events + notes + 16) * 16` bytes).
- **Prepare and publish**: `prepare(rate)` validates `rate > 0`, calls `releaseResources()` if re-prepared, configures `(0, 2, rate, blockFrames)` via `setPlayConfigDetails` and `prepareToPlay`, updates tail length, calls `reset()`, and publishes the instrument to the track's shared [`InstrumentParameterLink`](../timeline-player/src/model/InstrumentParameterLink.h).
- **Retirement and destruction**: Destruction follows render retirement on the control thread. `~JuceInstrument()` retracts the sink from `InstrumentParameterLink` first, then calls `releaseResources()` before destroying `processor_` and releasing `JuceRuntimeLease`.
- **Render thread**: One render thread calls `process()` and `reset()`. `process()` creates a stack-owned non-owning `juce::AudioBuffer<float>` view over the preallocated channel pointers to avoid `setSize` reallocations, invokes `processor_->processBlock(block, midi_)`, and accumulates `gain_`-scaled stereo samples into the interleaved output span. Discontinuities (`> 0.001` ms gap or post-`reset()`) emit `allSoundOff` on channels 1–16 and chase sustaining notes at sample offset `0`. Blocks before the first event or after `endMs_ + 1000 * tailSeconds_` skip DSP work. `hasPendingOutput()` reports whether audio or tail remains; `latencySamples()` forwards `processor_->getLatencySamples()`.
- **In-process Piano convolution**: The in-process Piano library (`nt_instrument_physix`) replaces `juce::dsp::Convolution` with [`nt::FrozenConvolution`](../instruments/include/nt/FrozenConvolution.h), a fixed-IR convolver with a 256-sample direct FIR head and 512-point overlap-add FFT tail. It avoids the per-block engine-swap lock in JUCE convolution and uses the original soundboard and sympathetic IRs.
- **Control-thread parameter helpers**: `parameters()` and `setParameter(id, value)` run only on the control thread against an isolated processor that has never been prepared (`setParameter` rejects calls once `prepared_` is true or when `value` is non-finite or out of range).

### Live SPSC parameter queue and state snapshots

- **GUI producer**: `enqueueParameter(index, normalized)` writes into a 256-slot (255 in-flight) lock-free SPSC ring buffer (`std::atomic<std::size_t>` indices and `std::atomic<float>` raw values, both checked with `static_assert(is_always_lock_free)`). Invalid indices, non-finite values, values outside `[0, 1]`, or a full queue return `false` for caller retry.
- **Audio consumer**: At the start of each `process()` call, the render thread drains pending changes, converts normalized values with `convertFrom0to1`, stores them into APVTS raw `std::atomic<float>*`, and marks each touched parameter `dirty`.
- **State snapshots**: `document()` requires stopped rendering on the control thread. Before calling `processor_->getStateInformation()`, it reconciles every dirty parameter by resetting the raw value to the cached parameter value and calling `setValueNotifyingHost(convertTo0to1(desired))` so APVTS marks state dirty and serializes the live values.

## Editor Sessions & Windows

### `JuceEditorSession`

`JuceEditorSession` is the UI-thread-only GUI copy of a track instrument. It owns a second processor that the audio thread never touches, the optional `juce::AudioProcessorEditor`, and a `JuceParameterModel` Qt child.

- **Message thread and pump**: Construction designates the Qt UI thread as the JUCE message thread (`setCurrentThreadAsMessageThread()`). On macOS, Qt's `cocoa` platform plugin runs the main `CFRunLoop`, which serves JUCE's message source directly. Other platforms and offscreen Qt (`QGuiApplication::platformName() != "cocoa"`) run a 15 ms `QTimer` calling `JuceEditorSession::pumpMessages()` (`CFRunLoopRunInMode` on Apple; up to 64 calls to `juce::detail::dispatchNextMessageOnSystemQueue(true)` elsewhere).
- **Live edits and undo commits**: Every editor or generic-panel parameter change updates `JuceParameterModel` and emits `parameterChanged(index, normalized)`, which `TimelineModel::sendInstrumentParameter` routes through `InstrumentParameterLink::send` into the audio instrument's SPSC queue. A finished gesture emits `stateCommitted(state)` once, and the panel or timeline applies one undoable `setTrackInstrument` edit. Changes outside a gesture (such as preset selection) start a 250 ms single-shot settle timer; `flush()` commits any pending settled change immediately.
- **Document reload**: `setState(state)` loads serialized state (for example after undo or redo) with signal emission suppressed, stops the settle timer, clears gesture count, and refreshes `JuceParameterModel`.
- **Destruction order**: `destroyEditor()` calls `processor_->editorBeingDeleted(editor)` before deleting `editor_`. `~JuceEditorSession()` stops timers, calls `destroyEditor()`, removes the processor listener, deletes `processor_`, and releases `JuceRuntimeLease`.

### `JuceEditorWindows` and timeline integration

`JuceEditorWindows` hosts each synth's own editor in a top-level JUCE `DocumentWindow`, one window per track, on every platform.

- **Window behavior**: Each session window owns a `JuceEditorSession` and shows the session's editor without owning it (`setContentNonOwned`). Windows use the native title bar and a close button, are resizable only when the editor is, and stay on top while `QGuiApplication::applicationState() == Qt::ApplicationActive`. Opening an already-open track's window with the same device raises it; opening with a different device closes the old window first.
- **Close order**: Clicking the close button hides the window and queues `close(trackId)` via `Qt::QueuedConnection` on a `QPointer` guard, closing only the window and its editor, never the track instrument. Every close flushes pending session commits, then destroys the entry in strict order: `window->clearContentComponent()`, delete `window`, delete `content`, `session->destroyEditor()` (notifying the processor before deleting the editor), then delete `session` (deleting the processor). `~JuceEditorWindows()` clears windows without emitting signals.
- **Content windows and FableSynth reuse**: `openContent(trackId, kind, content, title)` displays a caller-supplied `std::unique_ptr<juce::Component>` owned by the window entry instead of a `JuceEditorSession`. The native fable instruments (`bass`, `wavetable`, `drum`) use this through a second `JuceEditorWindows` named `fableEditorWindows` for the FableSynth editors in [`FableDeviceWindow.h`](../timeline/src/audio/juce/FableDeviceWindow.h) and [`FableInstrumentEditor.h`](../timeline/src/audio/juce/FableInstrumentEditor.h).
- **Timeline and QML wiring**: [`JuceInstrumentEditor`](../timeline/src/audio/juce/JuceInstrumentEditor.h) lazily parents one `JuceEditorWindows` (`"juceEditorWindows"`) to `TimelineModel`. `sync()` closes windows when a track is deleted or its device changes and pushes document state into open session windows; `TimelineModel::timelineIdChanged`, model destruction, and `QCoreApplication::aboutToQuit` call `closeAll()`. [`JuceInstrumentPanel.qml`](../timeline/qml/instruments/JuceInstrumentPanel.qml) renders the generic parameter list (`JuceParameterModel`) and an "Open editor" / "Close editor" button.
- **Headless mode**: Construct `JuceEditorWindows(false)` in tests so windows never attach a native peer.

## Usage

Connecting a GUI `JuceEditorSession` to a live `JuceInstrument` through a shared `InstrumentParameterLink`:

```cpp
auto link = std::make_shared<nt::InstrumentParameterLink>();

// Control thread: build and prepare the audio-side instrument.
QJsonObject doc{{"type", "juce"}, {"device", "prophetx"}, {"state", ""}, {"gainDb", 0}};
nt::jucebridge::JuceInstrument instrument(doc, {{0, 500, 60, 100}}, link);
instrument.prepare(48000.0);

// UI thread: route live parameter changes from the editor session to the audio SPSC queue.
nt::jucebridge::JuceEditorSession session(QStringLiteral("prophetx"), {});
QObject::connect(&session, &nt::jucebridge::JuceEditorSession::parameterChanged,
                 &session, [link](int index, double normalized) {
                     (void)link->send(index, static_cast<float>(normalized));
                 });
```

## Build & Test

Targets build inside `native/timeline/build`. Build only `tst_juceinstruments` and `tst_juceeditor` with the session's required lock wrapper and `-j4`:

```sh
cmake --build native/timeline/build --target tst_juceinstruments tst_juceeditor -j4
QT_QPA_PLATFORM=offscreen ctest --test-dir native/timeline/build -R '^juce_' -LE 'window|render' --output-on-failure
```

| CTest pattern | Executable | Checks |
|---|---|---|
| `juce_instrument_<device>` (20 tests, one per name in `devices()`) | `tst_juceinstruments <device>` | `nt::FrozenConvolution` zero-allocation and FIR accuracy, `TimelineJson` round-trip, SPSC queue validation and 255-slot bound, deterministic 2 s offline stereo render (`difference == 0`), finite non-silent audio, zero heap allocations in `processBlock`, CPU `< 25%` real time (unsanitized Release builds), state reconciliation after queued writes, and concurrent producer/render-thread queue stress. |
| `juce_editor_session` | `tst_juceeditor` | Unknown-device exception, `JuceParameterModel` rows/roles, one `stateCommitted` per gesture, 250 ms settle commit outside gestures, silent `setState`, live `InstrumentParameterLink` delivery to `JuceInstrument`, peerless editor lifecycle, and `JuceEditorWindows(false)` open/raise/sync/close-button/signal-forwarding/app-quit lifecycle. |

## Related

- [`../instruments/README.md`](../instruments/README.md) — imported JUCE synth libraries, `Factories.h`, `FrozenConvolution`, and `fablesynth-ui`
- [`../instruments/AGENTS.md`](../instruments/AGENTS.md) — agent build and test rules for `native/instruments`
- [`../timeline/README.md`](../timeline/README.md) — timeline host application and QML instrument panels
- [`../timeline-player/README.md`](../timeline-player/README.md) — `audio::BlockProcessor`, `TimelineJson`, and `InstrumentParameterLink`
- [`../AGENTS.md`](../AGENTS.md) — native C++/Qt ownership, threading, and verification rules
