# JUCE timeline instruments

`nt_juce_bridge` adapts the imported [instrument libraries](../instruments/AGENTS.md)
to the timeline's `audio::BlockProcessor`. MIDI tracks select a device with:

```json
{"type":"juce","device":"prophetx","state":"","gainDb":0}
```

`TimelineJson` fills defaults, canonicalizes base64 state and clamps gain to
−120 through +24 dB. `devices()` enumerates the accepted device names.
`physix` and `physix-piano` both select Piano. The other Physix devices use
`physix-strings`, `physix-brass`, `physix-percussion` and `physix-plucked`.
Unknown devices fail construction.

The control thread owns each bridge and its processor until render retirement.
It initializes JUCE with `ScopedJuceInitialiser_GUI`, prepares audio storage,
and restores state before publishing the processor. `prepare` publishes the
instrument to the track's `InstrumentParameterLink`, and destruction retracts it. Destruction follows render retirement on the control thread.
One render thread calls `processBlock` directly with preallocated planar audio
and MIDI buffers. The in-process Piano library uses a fixed impulse-response
convolver with a direct head and FFT tail. It avoids the per-block engine-swap
lock in JUCE convolution and uses the original soundboard and sympathetic IRs. The GUI producer sends normalized parameter values through
`enqueueParameter`, a bounded SPSC queue. A full queue returns false for retry.
The audio consumer updates the processor's raw atomic parameter values. State
snapshots require stopped rendering and reconcile those values on the control
thread before serializing JUCE state.

## Editor

`JuceEditorSession` is the GUI copy of a track instrument. It owns a second
processor that the audio thread never touches, the optional JUCE editor and a
generic parameter list model. The UI thread is the JUCE message thread. Qt's
Cocoa event loop serves JUCE messages. Other Qt platforms, such as offscreen,
run a 15 ms pump timer. Each parameter change emits `parameterChanged`, which
`TimelineModel::sendInstrumentParameter` sends through the link into the audio
instrument's SPSC queue. A finished gesture emits `stateCommitted` once, and
the panel applies one undoable `setTrackInstrument` edit. A change outside a
gesture commits after 250 ms. The session tells the processor before it
deletes the editor, and deletes the editor before the processor.

`JuceEditorWindows` shows the synth's own editor in a top-level JUCE
`DocumentWindow`, one window per track, on every platform. Each window has
its own session. The window has the native title bar and a close button, is
resizable only when the editor is, and stays on top while the application is
active. Opening an open track's window raises it. The close button closes the
window and its editor, never the instrument. A close deletes the window, then
tells the processor and deletes the editor, then deletes the processor. The
timeline owns one `JuceEditorWindows` as a Qt child of `TimelineModel`. It
closes a window when its track is deleted or its device changes, closes all
windows when the timeline ID changes or the model is destroyed, and closes all
windows on application quit. `openContent` shows a component that the window
owns instead of a session editor. The native fable instruments (bass,
wavetable, drum) use it through a second `JuceEditorWindows`, named
`fableEditorWindows`, for the FableSynth editors in
`timeline/src/audio/juce/FableDeviceWindow.*`. `JuceInstrumentPanel.qml` shows the generic
parameter list and an "Open editor" or "Close editor" button. Tests construct
`JuceEditorWindows(false)`, so no window gets a native peer.

Build only `tst_juceinstruments` and `tst_juceeditor` with the session's required lock wrapper and
`-j4`. Run `ctest --test-dir native/timeline/build -R '^juce_'
-LE 'window|render' --output-on-failure` with `QT_QPA_PLATFORM=offscreen`.
