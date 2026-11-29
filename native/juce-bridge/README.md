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

The timeline's `JuceInstrumentEditor` item embeds the editor on macOS with the
Cocoa platform through `Component::addToDesktop` and the window's NSView. It
follows the item's scene rectangle each frame. Elsewhere,
`JuceInstrumentPanel.qml` shows the generic parameter list.

Build only `tst_juceinstruments` and `tst_juceeditor` with the session's required lock wrapper and
`-j4`. Run `ctest --test-dir native/timeline/build -R '^juce_'
-LE 'window|render' --output-on-failure` with `QT_QPA_PLATFORM=offscreen`.
