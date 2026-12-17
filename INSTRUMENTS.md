# NodeTool Instruments

**15 open-source JUCE 8 instrument plugins** — built in C++20, shipped both in-process inside NodeTool and as standalone **VST3 · AU · Standalone** downloads for macOS, Windows, and Linux.

---

## Showcase — *Signal Relay* (All 15 Instruments)

Every sound in this 60-second track is rendered live from the 15 plugins in [`native/instruments/`](native/instruments/README.md) — no external samples or third-party synths.

https://github.com/user-attachments/assets/2f072169-0dca-4a02-a417-c8c281b1b65e

*120 BPM · D minor · 15 instruments.*

---

## Download & Install

Pre-built binaries are published on the [Releases](../../releases) page under `instruments-v*` tags.

| Platform | VST3 | AU | Standalone |
| --- | --- | --- | --- |
| **macOS** *(universal arm64 + x86_64, signed & notarized)* | `~/Library/Audio/Plug-Ins/VST3/` | `~/Library/Audio/Plug-Ins/Components/` | Drag `.app` to `Applications` |
| **Windows** | `C:\Program Files\Common Files\VST3\` | — | Run the `.exe` |
| **Linux** | `~/.vst3/` | — | Run the binary |

---

## The 15 Instruments

### Analog & FM Synthesizers

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>JUNO-X 60</h4>
      <img src="docs/assets/instruments/junox.png" alt="JUNO-X 60" width="100%" />
      <p>Analog-modeled Roland Juno-60 polysynth with DCO, sub-oscillator, resonant HPF/LPF, and BBD chorus.</p>
    </td>
    <td width="50%" valign="top">
      <h4>MOOGX D</h4>
      <img src="docs/assets/instruments/moogx.png" alt="MOOGX D" width="100%" />
      <p>Circuit-modeled Minimoog Model D 3-oscillator monosynth with 24 dB/oct ladder filter and feedback drive.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>PROPHET-X 5</h4>
      <img src="docs/assets/instruments/prophetx.png" alt="PROPHET-X 5" width="100%" />
      <p>Circuit-modeled Prophet-5 analog polysynth with Poly-Mod matrix, oscillator sync, and vintage voice drift.</p>
    </td>
    <td width="50%" valign="top">
      <h4>DXXX</h4>
      <img src="docs/assets/instruments/dxxx.png" alt="DXXX" width="100%" />
      <p>6-operator DX7-style FM synthesizer with all 32 algorithms, per-operator envelopes, and SysEx patch import.</p>
    </td>
  </tr>
</table>

### Keyboards, Strings & Physical Modeling

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Physix (5-Instrument Suite)</h4>
      <img src="docs/assets/instruments/physix.png" alt="Physix Piano" width="100%" />
      <p>Physical-modeling suite: <b>Piano</b> (FDTD soundboard + sympathetic harp IRs), <b>Strings</b>, <b>Brass</b>, <b>Percussion</b>, and <b>Plucked</b>.</p>
    </td>
    <td width="50%" valign="top">
      <h4>RHODEX</h4>
      <img src="docs/assets/instruments/rhodex.png" alt="RHODEX" width="100%" />
      <p>Physical-modeling Rhodes tine electric piano with pickup bell/bark shaping, stereo vibrato, and amp stage.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>HammondX B-3</h4>
      <img src="docs/assets/instruments/hammondx.png" alt="HammondX B-3" width="100%" />
      <p>91-tonewheel organ with 9 drawbars, key click, percussion, AO-28 tube preamp, Leslie 122 rotary, and spring reverb.</p>
    </td>
    <td width="50%" valign="top">
      <h4>BassX</h4>
      <img src="docs/assets/instruments/bassx.png" alt="BassX" width="100%" />
      <p>Physical-modeling electric bass with pickup positioning, slap/finger articulation, tube amp, and cabinet modeling.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>GUITARX</h4>
      <img src="docs/assets/instruments/guitarx.png" alt="GUITARX" width="100%" />
      <p>Physical-modeling electric guitar with string/body resonance, amp/cabinet stack, and ambient swell rig.</p>
    </td>
    <td width="50%" valign="top">
      <h4>WORLDX</h4>
      <img src="docs/assets/instruments/worldx.png" alt="WORLDX" width="100%" />
      <p>Physical-modeling world instruments: oud, erhu, duduk, shakuhachi, and cimbalom.</p>
    </td>
  </tr>
</table>

### Cinematic, Granular & Vocal

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>STRATA</h4>
      <img src="docs/assets/instruments/grainy.png" alt="STRATA" width="100%" />
      <p>Granular texture & cinematic synthesizer with factory sample bank, grain cloud modulation, and shimmer space.</p>
    </td>
    <td width="50%" valign="top">
      <h4>DREADX</h4>
      <img src="docs/assets/instruments/dreadx.png" alt="DREADX" width="100%" />
      <p>Physical-modeling horror & tension sound-design synth featuring bowed metal, sub drones, and dark textures.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>CHOIRX</h4>
      <img src="docs/assets/instruments/choirx.png" alt="CHOIRX" width="100%" />
      <p>Formant and acoustic-modeled choir & solo vocal synthesizer with vowel morphing and cathedral reverb.</p>
    </td>
    <td width="50%" valign="top"></td>
  </tr>
</table>

### Drums & Percussion

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>DRUMX</h4>
      <img src="docs/assets/instruments/drumx.png" alt="DRUMX" width="100%" />
      <p>Multi-kit synthesized drum machine with per-voice analog/FM percussion engines and mixer bus shaping.</p>
    </td>
    <td width="50%" valign="top">
      <h4>IMPACTX</h4>
      <img src="docs/assets/instruments/impactx.png" alt="IMPACTX" width="100%" />
      <p>Physical-modeling cinematic percussion and trailer impact designer (taiko, sub drops, metallic hits, risers).</p>
    </td>
  </tr>
</table>

---

## Building Standalone Plugins from Source

Requires CMake 3.22+ and a C++20 compiler. Enable `NT_INSTRUMENTS_PLUGIN_FORMATS=ON` to build the VST3, AU (macOS), and Standalone targets:

```bash
cmake -S native/instruments -B native/instruments/build-plugins \
  -DCMAKE_BUILD_TYPE=Release \
  -DNT_INSTRUMENTS_PLUGIN_FORMATS=ON

# Build all 19 plugin targets (15 suites, including all 5 Physix instruments)
cmake --build native/instruments/build-plugins --config Release --parallel

# Or build a single instrument
cmake --build native/instruments/build-plugins --config Release --target JunoX_All --parallel
```

For in-process NodeTool integration details, architecture, and headless tests, see [`native/instruments/README.md`](native/instruments/README.md).

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE.txt) (AGPL-3.0).
