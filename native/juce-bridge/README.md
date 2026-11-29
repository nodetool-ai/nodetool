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
and restores state before publishing the processor. There is no JUCE event loop
and no editor. Destruction follows render retirement on the control thread.
One render thread calls `processBlock` directly with preallocated planar audio
and MIDI buffers. The in-process Piano library uses a fixed impulse-response
convolver with a direct head and FFT tail. It avoids the per-block engine-swap
lock in JUCE convolution and uses the original soundboard and sympathetic IRs. The GUI producer sends normalized parameter values through
`enqueueParameter`, a bounded SPSC queue. A full queue returns false for retry.
The audio consumer updates the processor's raw atomic parameter values. State
snapshots require stopped rendering and reconcile those values on the control
thread before serializing JUCE state.

Build only `tst_juceinstruments` with the session's required lock wrapper and
`-j4`. Run `ctest --test-dir native/timeline/build -R '^juce_instrument_'
-LE 'window|render' --output-on-failure` with `QT_QPA_PLATFORM=offscreen`.
