# Instrument persistence contract

Native instruments enter the document through
[`InstrumentEdits.cpp`](../src/midi/InstrumentEdits.cpp), the preset serializers,
and the sampler and VST edits. Playback registrars select processors by `type`.
[`TimelineJson.cpp`](../../timeline-player/src/model/TimelineJson.cpp) completes
legacy cores in both track raw objects and the document raw object.
The server contract is [`midiInstrument`](../../../packages/protocol/src/api-schemas/timeline.ts).

Every object has `type`. `preset` identifies a native factory preset where present.
`Env` below means `attackMs`, `decayMs`, `sustain`, `releaseMs`.

| Type | Serialized fields and server alignment |
|---|---|
| `subtractive` | `waveform`, `attackMs`, `decayMs`, `sustain`, `releaseMs`, `cutoffHz`, `resonance`, `gainDb`. The native factory previously emitted only `type`. |
| `wavetable` | `preset`, `oscA`, `oscB`, `subOn`, `subShape`, `subLevel`, `subOctave`, `noiseOn`, `noiseType`, `noiseLevel`, `filterOn`, `filterType`, `cutoffHz`, `resonance`, `drive`, `filterEnvAmount`, `keyTrack`, `ampEnv`, `modEnv`, `lfo`, `velToAmp`, `velToCutoff`, `mono`, `legato`, `glideMs`, `pitchBendRange`, `modWheel`, `masterVolume`, `gainDb`. Each oscillator has `on`, `table`, `position`, `octave`, `semitones`, `fine`, `level`, `unison`, `detune`, `spread`, `blend`, `pan`. Each envelope is an `Env`. `lfo` has `shape`, `rateHz`, `tempoSync`, `syncDiv`, `riseSec`, `phase`, `retrig`, `toPitch`, `toPos`, `toCutoff`. The server retains these native controls, permits oscillator level through 1.2 and sub octave 0, and accepts `hp24`, `bp24`, `none`. |
| `bass` | `preset`, `waveform`, `pulseWidth`, `semitones`, `fine`, `oscLevel`, `hardSync`, `syncSemitones`, `analogDrift`, `subShape`, `subOctave`, `subLevel`, `cutoffHz`, `resonance`, `drive`, `filterEnvAmount`, `keyTrack`, `filterAttackMs`, `filterDecayMs`, `filterSustain`, `filterReleaseMs`, `ampEnv` (`Env`), `accentAmount`, `accentVelocity`, `slideMs`, `retrigger`, `saturation`, `gainDb`. Native previously omitted server-required `table`, `position`, `filterType`. Serialization supplies the shared core and the server retains the native controls. |
| `drum` | The kit factory emits `kit` (`808` or `uzu`). Normalization supplies `baseNote`, `pads`, `gainDb`. The processor also reads `preset`, `voiceLimit`, `noteMap`. Native pad overrides are `level`, `pan`, `tune`, `attackMs`, `holdMs`, `decayMs`, `curve`, `velocityToLevel`, `chokeGroup` (legacy `choke`). The shared pad core adds `name`, `table`, `position`, `semitones`, `pitchEnvAmount`, `pitchEnvDecayMs`, `noiseLevel`, `noiseColor`, `ringHz`, `ringMix`, `filter`. A non-null filter has `type`, `cutoffHz`, `resonance`. Empty `pads` preserves the native kit defaults. |
| `sampler` | `zones`, `oneShot`, `attackMs`, `decayMs`, `sustain`, `releaseMs`, `velocityCurve`, `glideMs`, `voiceLimit`, `pitchBendRange`, `gainDb`. Each zone has `id`, `name`, `assetId`, optional `mediaPath`, `rootNote`, `lowNote`, `highNote`, `lowVelocity`, `highVelocity`, `gainDb`, optional `pan`, `tuneCents`, `loopMode`, `loopStart`, `loopEnd`, `loopCrossfadeMs`, `releaseAssetId`, `releaseMediaPath`, `releaseGainDb`. `MultisampleSampler` is the implementation name, not another serialized discriminator. |
| `modal` | `preset`, `malletMix`, `malletRes`, `malletStiff`, `velMalletMix`, `velMalletRes`, `velMalletStiff`, `noiseOsc`, `noiseMix`, `noiseRes`, `noiseFilterMode`, `noiseFilterFreq`, `noiseFilterQ`, `noiseAttackMs`, `noiseDecayMs`, `noiseSustain`, `noiseReleaseMs`, `noiseAttackTension`, `noiseDecayTension`, `noiseReleaseTension`, `velNoiseMix`, `velNoiseRes`, `velNoiseFreq`, `velNoiseQ`, `velNoiseAttack`, `velNoiseDecay`, `velNoiseSustain`, `velNoiseRelease`. For each prefix `a` and `b`: `On`, `Model`, `Partials`, `Decay`, `Damp`, `Tone`, `Hit`, `Release`, `Inharm`, `Ratio`, `Cut`, `Radius`, `Coarse`, `Fine`. For each prefix `velA` and `velB`: `Decay`, `Hit`, `Inharm`, `Damp`, `Tone`. Also `coupling`, `abMix`, `abSplit`, `gainDb`, `pitchBendRange`, `stereoizer`, `polyphony`, `reuseVoices`, `fadeoutRepeats`. The existing modal schema was missing from the instrument union. Serialization clamps float values at decimal minima. |
| `vst` | `plugin`, `state`, `gainDb`. `plugin` is null or contains `uid`, `name`, `vendor`, `path`, optional `format`. `state` is null or the saved plug-in state string. Normalization preserves populated plug-in references and state. |

The shared `fableParams` numeric map remains supported for wavetable, bass and
drum. Numeric wavetable indices map to `prime`, `bloom`, `pulse`, `vox`, `chime`,
`glitch`. Filter labels such as `LP 24` map to `lp24`; `off` maps to `none`.
Native-only filter modes remain distinct. The web instrument inspector renders
an editor only for supported types, preserving other instruments in the store.

The C++ `instrumentSchemaRoundTrip` test validates native factory output and
normalized partial documents against the actual TypeScript schema, checks that
schema parsing preserves fields, and checks an idempotent second native load.
The server fixture independently covers every serialized type.

The timeline package reuses the protocol's modal type. Web audio renders modal
and unknown instruments as silence. The shared filter supports native `none`,
`hp24`, and `bp24` modes. A full instrument with both `type` and `preset` stays
an instrument; only an object without `type` selects a web preset by name.
