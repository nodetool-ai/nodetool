// Regression tests for instrument review fixes. Run as: tst_instrument_fixes <case>.
// Main thread only. Each case owns its processors and buffers until it returns.
#include <juce_audio_utils/juce_audio_utils.h>

#include <atomic>
#include <cmath>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <thread>
#include <vector>

#include "../bassx/Source/DSP/BassVoiceEngine.h"
#include "../choirx/src/dsp/GlottalSource.h"
#include "../dreadx/src/dsp/DreadDroneEngine.h"
#include "../dreadx/src/dsp/DreadEffects.h"
#include "../drumx/Source/DSP/ClapVoice.h"
#include "../rhodex/Source/DSP/PreampAndCab.h"

#define JucePlugin_Name "BASSX"
#include "../bassx/Source/PluginProcessor.h"
#undef JucePlugin_Name
#define JucePlugin_Name "DRUMX"
#include "../drumx/Source/PluginProcessor.h"
#undef JucePlugin_Name
#define JucePlugin_Name "IMPACTX"
#include "../impactx/src/PluginProcessor.h"
#undef JucePlugin_Name
#define JucePlugin_Name "PHYSIX"
#include "../physix/src/PluginProcessor.h"
#undef JucePlugin_Name
#define JucePlugin_Name "WORLDX"
#include "../worldx/src/PluginProcessor.h"
#undef JucePlugin_Name

// Private member access for the key listener check. Explicit instantiation skips access checks.
namespace fixes_access {
using GetKeyListeners = const juce::Array<juce::KeyListener*>* (juce::Component::*)() const;
template <GetKeyListeners Member>
struct Rob { friend GetKeyListeners robKeyListeners() { return Member; } };
GetKeyListeners robKeyListeners();
}
template struct fixes_access::Rob<&juce::Component::getKeyListeners>;

namespace {
void require(bool condition, const char* message)
{
    if (!condition) { throw std::runtime_error(message); }
}

// 1. DreadEffects: FX Mix must be continuous at 0 while DREAD is high.
double dreadTailEnergy(float fxMix, float dread)
{
    constexpr int rate = 48000;
    dreadx::dsp::DreadEffects fx;
    fx.prepare(rate);
    double energy = 0.0;
    for (int n = 0; n < rate * 2; ++n) {
        // 0.3 s sine burst, then silence. Only the wet tail is audible in the last second.
        float l = n < rate * 3 / 10 ? 0.5f * std::sin(6.2831853f * 220.0f * static_cast<float>(n) / rate) : 0.0f;
        float r = l;
        fx.process(l, r, 0.0f, 0.5f, 0.3f, fxMix, false, dread);
        require(std::isfinite(l) && std::isfinite(r), "non-finite dread output");
        if (n >= rate) { energy += static_cast<double>(l) * l + static_cast<double>(r) * r; }
    }
    return energy;
}
void dreadMixContinuous()
{
    const double atZero = dreadTailEnergy(0.0f, 1.0f);
    const double atSmall = dreadTailEnergy(0.01f, 1.0f);
    const double dry = dreadTailEnergy(0.0f, 0.0f);
    std::cout << "tail energy: mix0=" << atZero << " mix0.01=" << atSmall << " dry=" << dry << '\n';
    require(atZero > 1.0e-6, "FX Mix 0 with DREAD 1 is not wet");
    require(dry < atZero * 1.0e-3, "DREAD 0 with FX Mix 0 is not dry");
    const double ratio = atSmall / atZero;
    require(ratio > 0.8 && ratio < 1.25, "wet level steps when FX Mix leaves 0 under high DREAD");
}

// 2. ImpactX telemetry: a read consumes only new data.
bool sameSnapshot(const impactx::TelemetrySnapshot& a, const impactx::TelemetrySnapshot& b)
{
    return a.waveL == b.waveL && a.waveR == b.waveR && a.spectrum == b.spectrum && a.padFlash == b.padFlash
        && a.peakL == b.peakL && a.peakR == b.peakR && a.rmsL == b.rmsL && a.rmsR == b.rmsR
        && a.limiterGrDb == b.limiterGrDb && a.activeStep == b.activeStep;
}
void impactTelemetry()
{
    impactx::ImpactXAudioProcessor p;
    p.setPlayConfigDetails(0, 2, 48000.0, 512);
    p.prepareToPlay(48000.0, 512);
    p.setEditorOpen(true);
    juce::AudioBuffer<float> buffer(2, 512);
    const auto block = [&](bool noteOn) {
        buffer.clear();
        juce::MidiBuffer midi;
        if (noteOn) { midi.addEvent(juce::MidiMessage::noteOn(1, 36, 1.0f), 0); }
        p.processBlock(buffer, midi);
    };
    block(true);
    const auto first = p.getTelemetrySnapshot();
    require(first.peakL > 0.0f || first.peakR > 0.0f, "telemetry carries no audio after a note");
    for (int i = 0; i < 4; ++i) {
        require(sameSnapshot(first, p.getTelemetrySnapshot()), "repeated read without processBlock changed the snapshot");
    }
    block(false);
    const auto second = p.getTelemetrySnapshot();
    require(!sameSnapshot(first, second), "read after processBlock returned stale data");
    require(sameSnapshot(second, p.getTelemetrySnapshot()), "second read after processBlock changed the snapshot");
    for (int i = 0; i < 3; ++i) { block(false); }
    const auto fourth = p.getTelemetrySnapshot();
    require(!sameSnapshot(second, fourth), "telemetry stopped following processBlock");
    p.setEditorOpen(false);
    p.releaseResources();
}

// 3. DrumX: the kit's hi-hat pedal reaches the engine on the next processBlock.
void drumPedalFor(DrumXAudioProcessor& p, int kit, bool viaState)
{
    constexpr float pedalDefault = 0.74f;
    const float expected = p.engine.getKitPreset(kit).hihatPedal;
    require(std::abs(expected - pedalDefault) > 0.05f, "kit pedal equals engine default, test is vacuous");
    juce::AudioBuffer<float> buffer(2, 256);
    juce::MidiBuffer midi;
    if (viaState) {
        DrumXAudioProcessor source;
        source.applyKitPreset(kit);
        juce::MemoryBlock state;
        source.getStateInformation(state);
        p.setStateInformation(state.getData(), static_cast<int>(state.getSize()));
    } else {
        p.applyKitPreset(kit);
    }
    require(std::abs(p.engine.getHiHatPedalPressure() - pedalDefault) < 1.0e-6f, "pedal applied before processBlock");
    buffer.clear();
    p.processBlock(buffer, midi);
    const float got = p.engine.getHiHatPedalPressure();
    std::cout << "kit " << kit << (viaState ? " (state)" : " (preset)") << " pedal " << got << " expected " << expected << '\n';
    require(std::abs(got - expected) < 1.0e-6f, "kit hi-hat pedal not applied on next processBlock");
}
void drumPedal()
{
    for (const bool viaState : {false, true}) {
        for (const int kit : {1, 2, 4}) {
            DrumXAudioProcessor p;
            p.setPlayConfigDetails(0, 2, 48000.0, 256);
            p.prepareToPlay(48000.0, 256);
            drumPedalFor(p, kit, viaState);
            p.releaseResources();
        }
    }
}

// 4. Rhodex cabinet: switching cabs under a steady signal does not click.
double maxJump(const std::vector<float>& y, size_t from, size_t to)
{
    double m = 0.0;
    for (size_t i = std::max<size_t>(from, 1); i < to; ++i) { m = std::max(m, static_cast<double>(std::abs(y[i] - y[i - 1]))); }
    return m;
}
void rhodexCabSwitch()
{
    using rhodex::dsp::CabinetSimulator;
    constexpr double rate = 48000.0;
    constexpr size_t warm = 6000, total = 16000;
    // Switch off a partition boundary (64) so the tail handoff matters.
    constexpr size_t switchAt = warm + 77;
    const auto run = [&](rhodex::CabType first, rhodex::CabType second, size_t at) {
        CabinetSimulator cab;
        cab.prepare(rate);
        std::vector<float> y(total);
        for (size_t n = 0; n < total; ++n) {
            float l = 0.5f * std::sin(6.2831853f * 220.0f * static_cast<float>(n) / static_cast<float>(rate));
            float r = l;
            cab.processSample(n < at ? first : second, l, r);
            require(std::isfinite(l) && std::isfinite(r), "non-finite cabinet output");
            y[n] = l;
        }
        return y;
    };
    const auto steadyA = run(rhodex::CabType::Suitcase4x12, rhodex::CabType::Suitcase4x12, switchAt);
    const auto steadyB = run(rhodex::CabType::Twin2x12, rhodex::CabType::Twin2x12, switchAt);
    const double normal = std::max(maxJump(steadyA, warm, total), maxJump(steadyB, warm, total));
    const auto switched = run(rhodex::CabType::Suitcase4x12, rhodex::CabType::Twin2x12, switchAt);
    const auto switchedBack = run(rhodex::CabType::WarmStudio, rhodex::CabType::Suitcase4x12, switchAt);
    const double worst = std::max(maxJump(switched, warm, total), maxJump(switchedBack, warm, total));
    std::cout << "normal max step " << normal << ", switch max step " << worst << '\n';
    require(normal > 1.0e-3, "steady signal has no slope, test is vacuous");
    require(worst < normal * 1.5, "cabinet switch clicks");
}

// 5. Worldx: QWERTY focus and key listener exist only in the standalone wrapper.
bool hasKeyListener(juce::Component& c)
{
    const auto* list = (c.*fixes_access::robKeyListeners())();
    return list != nullptr && list->size() > 0;
}
void worldQwertyGating()
{
    {
        worldx::WorldXAudioProcessor p;
        require(p.wrapperType != juce::AudioProcessor::wrapperType_Standalone, "default wrapper is standalone");
        std::unique_ptr<juce::AudioProcessorEditor> editor(p.createEditorIfNeeded());
        require(editor != nullptr, "null editor");
        require(editor->getPeer() == nullptr, "editor created a native window");
        require(!editor->getWantsKeyboardFocus(), "plug-in editor wants keyboard focus");
        require(!hasKeyListener(*editor), "plug-in editor has a key listener");
    }
    {
        // Positive control: the standalone wrapper turns both on, so the checks above can fail.
        juce::AudioProcessor::setTypeOfNextNewPlugin(juce::AudioProcessor::wrapperType_Standalone);
        worldx::WorldXAudioProcessor p;
        juce::AudioProcessor::setTypeOfNextNewPlugin(juce::AudioProcessor::wrapperType_Undefined);
        require(p.wrapperType == juce::AudioProcessor::wrapperType_Standalone, "cannot create standalone processor");
        std::unique_ptr<juce::AudioProcessorEditor> editor(p.createEditorIfNeeded());
        require(editor != nullptr, "null standalone editor");
        require(editor->getWantsKeyboardFocus(), "standalone editor does not want keyboard focus");
        require(hasKeyListener(*editor), "standalone editor has no key listener");
    }
}

// 6. BassX F38: upper-register mutes (release & choke) must stay strictly passive (no DC runaway/rail latch).
void bassxUpperMute()
{
    constexpr double sr = 48000.0;
    for (const auto bassType : {bassx::dsp::BassType::PBass, bassx::dsp::BassType::Upright}) {
        for (const double midi : {62.0, 67.0, 72.0}) {
            for (const bool choke : {false, true}) {
                bassx::dsp::PhysicalString str;
                str.prepare(sr, 4, 43.0);
                bassx::dsp::BassParameters params;
                params.bassType = bassType;
                params.fretBuzz = 0.6f;
                str.pluck(midi, 0.95, params, false);
                for (int n = 0; n < 2400; ++n) {
                    const auto o = str.process(params, 130.0, 48.0, 18.0, 0.0);
                    require(std::isfinite(o.neckVelocity) && std::isfinite(o.bridgeVelocity), "non-finite bassx pluck");
                }
                if (choke) { str.muteChoke(); }
                else { str.release(false); }
                double latePeak = 0.0;
                for (int n = 0; n < 24000; ++n) {
                    const auto o = str.process(params, 130.0, 48.0, 18.0, 0.0);
                    require(std::isfinite(o.neckVelocity) && std::isfinite(o.bridgeVelocity), "non-finite bassx mute");
                    if (n >= 16000) {
                        latePeak = std::max(latePeak, std::max(std::abs(o.neckVelocity), std::abs(o.bridgeVelocity)));
                    }
                }
                require(latePeak < 1.0e-3, "bassx upper-register mute did not decay (possible DC runaway)");
                require(!str.isActive(), "bassx upper-register muted string stayed active");
            }
        }
    }
}

// 7. BassX F64a + F64b: clear channels >= 2, and route MIDI 68..72 within 0..24 frets (never B0 fret 45).
void bassxChannelsAndFrets()
{
    // Extra channel clearing.
    BassXAudioProcessor proc;
    proc.setPlayConfigDetails(0, 4, 48000.0, 256);
    proc.prepareToPlay(48000.0, 256);
    juce::AudioBuffer<float> buf(4, 256);
    for (int ch = 0; ch < 4; ++ch) {
        for (int i = 0; i < 256; ++i) { buf.setSample(ch, i, 0.75f); }
    }
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 40, 0.8f), 0);
    proc.processBlock(buf, midi);
    for (int ch = 2; ch < 4; ++ch) {
        for (int i = 0; i < 256; ++i) {
            require(buf.getSample(ch, i) == 0.0f, "bassx left extra output channel uncleared");
        }
    }
    proc.releaseResources();

    // Fret routing for MIDI 68..72.
    bassx::dsp::BassVoiceEngine engine;
    engine.prepare(48000.0);
    for (const auto bassType : {bassx::dsp::BassType::PBass, bassx::dsp::BassType::Modern5}) {
        bassx::dsp::BassParameters params;
        params.bassType = bassType;
        for (int note = 68; note <= 72; ++note) {
            engine.reset();
            engine.noteOn(note, 0.85f, params);
            const auto vis = engine.getVisualState();
            int heldStrings = 0;
            for (int s = 0; s < bassx::dsp::BassVoiceEngine::kNumStrings; ++s) {
                if (vis[static_cast<size_t>(s)].held) {
                    ++heldStrings;
                    require(vis[static_cast<size_t>(s)].fret >= 0 && vis[static_cast<size_t>(s)].fret <= 24,
                            "bassx routed upper note to impossible fret > 24");
                    require(s > 0, "bassx routed MIDI 68..72 to low B0 string");
                }
            }
            require(heldStrings == 1, "bassx did not hold exactly one string");
        }
    }
}

// 8. ChoirX F64c: GlottalSource level stays consistent at 192 kHz vs 48 kHz for low vocal notes.
void choirxHighSr()
{
    const auto measureRms = [](double sr, double freqHz) {
        choirx::GlottalSource src;
        src.prepare(sr, 12345u);
        const int total = static_cast<int>(sr * 0.25);
        const int skip = static_cast<int>(sr * 0.05);
        double sumSq = 0.0;
        int count = 0;
        for (int n = 0; n < total; ++n) {
            const float y = src.process(freqHz, 0.2f, 0.5f, 0.0f, 0.0f);
            require(std::isfinite(y), "non-finite glottal sample");
            if (n >= skip) { sumSq += static_cast<double>(y) * y; ++count; }
        }
        return std::sqrt(sumSq / static_cast<double>(count));
    };
    for (const double freq : {65.41, 110.0}) {
        const double rms48 = measureRms(48000.0, freq);
        const double rms192 = measureRms(192000.0, freq);
        const double ratio = rms192 / std::max(1.0e-9, rms48);
        std::cout << "choirx " << freq << " Hz: rms48=" << rms48 << " rms192=" << rms192 << " ratio=" << ratio << '\n';
        require(rms48 > 1.0e-3, "glottal source silent at 48 kHz");
        require(ratio > 0.8 && ratio < 1.25, "glottal source level dropped at 192 kHz");
    }
}

// 9. DrumX ClapVoice & DreadX DreadDroneEngine F64e: both stereo channels receive identical LP filtering.
void stereoLpBalance()
{
    // DreadDroneEngine: compare high-frequency (first-difference) energy on L vs R with dark bow LP.
    {
        dreadx::dsp::DreadDroneEngine drone;
        drone.prepare(48000.0, 0x12345678u);
        drone.trigger(65.41f, 0.9f);
        double hfL = 0.0, hfR = 0.0;
        float prevL = 0.0f, prevR = 0.0f;
        for (int n = 0; n < 24000; ++n) {
            float l = 0.0f, r = 0.0f;
            drone.process(false, 0.05f, 0.1f, 0.0f, 0.0f, l, r);
            require(std::isfinite(l) && std::isfinite(r), "non-finite dread drone output");
            if (n > 2000) {
                const double dL = l - prevL;
                const double dR = r - prevR;
                hfL += dL * dL;
                hfR += dR * dR;
            }
            prevL = l;
            prevR = r;
        }
        const double ratio = hfR / std::max(1.0e-12, hfL);
        std::cout << "dread drone HF ratio R/L = " << ratio << '\n';
        require(hfL > 1.0e-6 && ratio > 0.5 && ratio < 1.5, "dread drone right channel missed bow low-pass");
    }

    // DrumX ClapVoice: compare high-frequency energy in the room air tail with dark tone=0.
    {
        drumx::ClapVoice clap;
        clap.prepare(48000.0f);
        drumx::VoiceParams p;
        p.tone = 0.0f;
        p.decay = 0.9f;
        p.snap = 0.2f;
        p.pitchEnv = 1.0f;
        p.pan = 0.0f;
        double hfL = 0.0, hfR = 0.0;
        for (int hit = 0; hit < 6; ++hit) {
            clap.trigger(0.95f, p);
            float prevL = 0.0f, prevR = 0.0f;
            for (int n = 0; n < 12000; ++n) {
                float l = 0.0f, r = 0.0f;
                clap.processSample(p, l, r);
                require(std::isfinite(l) && std::isfinite(r), "non-finite clap output");
                // Tail region after hand transients finish (~2000 samples in).
                if (n > 2500 && n < 10000) {
                    const double dL = l - prevL;
                    const double dR = r - prevR;
                    hfL += dL * dL;
                    hfR += dR * dR;
                }
                prevL = l;
                prevR = r;
            }
        }
        const double ratio = hfR / std::max(1.0e-12, hfL);
        std::cout << "clap tail HF ratio R/L = " << ratio << '\n';
        require(hfL > 1.0e-6 && ratio > 0.6 && ratio < 1.6, "clap voice right channel missed room low-pass");
    }
}

// 10. Physix Piano F40 + F39: safe custom IR reload (invalid files don't throw; valid IR swaps live & thread-safely).
void physixCustomIr()
{
    PhysixPianoAudioProcessor proc;
    proc.setPlayConfigDetails(0, 2, 48000.0, 256);
    proc.prepareToPlay(48000.0, 256);

    const auto origName = proc.getLoadedIRName();
    const auto tmpDir = juce::File::getSpecialLocation(juce::File::tempDirectory)
                            .getChildFile("nt_physix_ir_" + juce::Uuid().toString());
    tmpDir.createDirectory();
    struct DirCleanup {
        juce::File dir;
        ~DirCleanup() { dir.deleteRecursively(); }
    } cleanup{tmpDir};

    // Invalid files must return false without throwing and keep previous IR name.
    require(!proc.loadCustomIR(tmpDir.getChildFile("missing.wav")), "missing file loaded");
    auto corrupt = tmpDir.getChildFile("corrupt.wav");
    corrupt.replaceWithText("not a wav file");
    require(!proc.loadCustomIR(corrupt), "corrupt file loaded");

    auto zeroCh = tmpDir.getChildFile("zeroch.wav");
    {
        uint8_t hdr[44] = {
            'R','I','F','F', 36,0,0,0, 'W','A','V','E',
            'f','m','t',' ', 16,0,0,0, 1,0, 0,0,
            0x80,0xBB,0,0, 0,0,0,0, 0,0, 16,0,
            'd','a','t','a', 0,0,0,0
        };
        zeroCh.replaceWithData(hdr, sizeof(hdr));
    }
    require(!proc.loadCustomIR(zeroCh), "0-channel WAV loaded");
    require(proc.getLoadedIRName() == origName, "IR name changed after failed load");

    // Write two distinct valid WAV IRs (distinct after Trim::yes, exercising both head and FFT tail).
    const auto writeIr = [&](const char* name, float polarity, int echoIndex) {
        auto f = tmpDir.getChildFile(name);
        juce::WavAudioFormat wav;
        std::unique_ptr<juce::OutputStream> out(f.createOutputStream());
        require(out != nullptr, "cannot open IR wav");
        auto writer = wav.createWriterFor(
            out, juce::AudioFormatWriterOptions().withSampleRate(48000.0).withNumChannels(2).withBitsPerSample(16));
        require(writer != nullptr, "cannot create IR writer");
        juce::AudioBuffer<float> ir(2, 1024);
        ir.clear();
        ir.setSample(0, 0, 0.9f * polarity);
        ir.setSample(1, 0, 0.9f * polarity);
        if (echoIndex > 0) {
            ir.setSample(0, echoIndex, -0.7f * polarity);
            ir.setSample(1, echoIndex, -0.7f * polarity);
        }
        writer->writeFromAudioSampleBuffer(ir, 0, 1024);
        return f;
    };
    const auto irA = writeIr("custom_ir_a.wav", 1.0f, 0);
    const auto irB = writeIr("custom_ir_b.wav", -1.0f, 300);

    // Render note with irA vs irB without calling prepareToPlay again.
    const auto renderBurst = [&]() {
        proc.releaseResources();
        proc.prepareToPlay(48000.0, 256);
        // Set full wet soundboard mix and waveguide paradigm so soundboardConv_ is active.
        if (auto* p = proc.getAPVTS().getParameter("paradigm")) { p->setValueNotifyingHost(0.0f); }
        if (auto* p = proc.getAPVTS().getParameter("boardMix")) { p->setValueNotifyingHost(1.0f); }
        if (auto* p = proc.getAPVTS().getParameter("irEnabled")) { p->setValueNotifyingHost(1.0f); }
        std::vector<float> out;
        juce::AudioBuffer<float> buf(2, 256);
        for (int b = 0; b < 8; ++b) {
            buf.clear();
            juce::MidiBuffer midi;
            if (b == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.9f), 0); }
            proc.processBlock(buf, midi);
            for (int i = 0; i < 256; ++i) {
                const float s = buf.getSample(0, i);
                require(std::isfinite(s), "non-finite piano output");
                out.push_back(s);
            }
        }
        return out;
    };

    const auto beforeCustom = renderBurst();
    require(proc.loadCustomIR(irA), "valid custom IR A failed to load");
    require(proc.getLoadedIRName() == "custom_ir_a", "IR name not updated");

    // Now render WITHOUT re-calling prepareToPlay: swap to irB while prepared and verify output changes.
    juce::AudioBuffer<float> buf(2, 256);
    std::vector<float> withA, withB;
    {
        juce::MidiBuffer panic;
        panic.addEvent(juce::MidiMessage::allSoundOff(1), 0);
        proc.processBlock(buf, panic);
        for (int b = 0; b < 6; ++b) {
            buf.clear();
            juce::MidiBuffer midi;
            if (b == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.9f), 0); }
            proc.processBlock(buf, midi);
            for (int i = 0; i < 256; ++i) { withA.push_back(buf.getSample(0, i)); }
        }
    }
    require(proc.loadCustomIR(irB), "valid custom IR B failed to load");
    {
        juce::MidiBuffer panic;
        panic.addEvent(juce::MidiMessage::allSoundOff(1), 0);
        proc.processBlock(buf, panic);
        for (int b = 0; b < 6; ++b) {
            buf.clear();
            juce::MidiBuffer midi;
            if (b == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.9f), 0); }
            proc.processBlock(buf, midi);
            for (int i = 0; i < 256; ++i) { withB.push_back(buf.getSample(0, i)); }
        }
    }
    double diffAB = 0.0;
    for (size_t i = 0; i < withA.size(); ++i) {
        require(std::isfinite(withA[i]) && std::isfinite(withB[i]), "non-finite custom IR output");
        diffAB = std::max(diffAB, static_cast<double>(std::abs(withA[i] - withB[i])));
    }
    require(diffAB > 1.0e-4, "loadCustomIR after prepareToPlay did not change convolution output");
    (void)beforeCustom;

    // Concurrent audio thread + UI custom IR reloads (stress test for lock-free FrozenConvolution swap).
    std::atomic<bool> stop{false};
    std::atomic<int> nonFinite{0};
    std::thread audioThread([&] {
        juce::AudioBuffer<float> abuf(2, 256);
        int tick = 0;
        while (!stop.load(std::memory_order_acquire)) {
            abuf.clear();
            juce::MidiBuffer midi;
            if ((tick++ & 15) == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.8f), 0); }
            proc.processBlock(abuf, midi);
            for (int c = 0; c < 2; ++c) {
                for (int i = 0; i < 256; ++i) {
                    if (!std::isfinite(abuf.getSample(c, i))) { ++nonFinite; }
                }
            }
        }
    });
    for (int i = 0; i < 30; ++i) {
        require(proc.loadCustomIR((i & 1) ? irA : irB), "concurrent custom IR reload failed");
    }
    stop.store(true, std::memory_order_release);
    audioThread.join();
    require(nonFinite.load() == 0, "non-finite output during concurrent IR reload");
    proc.releaseResources();
}
}

int main(int argc, char** argv)
{
    try {
        require(argc == 2, "expected case name");
        const std::string_view name = argv[1];
        std::unique_ptr<juce::ScopedJuceInitialiser_GUI> gui;
        if (name == "world_qwerty") { gui = std::make_unique<juce::ScopedJuceInitialiser_GUI>(); }
        if (name == "dread_mix") { dreadMixContinuous(); }
        else if (name == "impact_telemetry") { impactTelemetry(); }
        else if (name == "drum_pedal") { drumPedal(); }
        else if (name == "rhodex_cab_switch") { rhodexCabSwitch(); }
        else if (name == "world_qwerty") { worldQwertyGating(); }
        else if (name == "bassx_upper_mute") { bassxUpperMute(); }
        else if (name == "bassx_channels_and_frets") { bassxChannelsAndFrets(); }
        else if (name == "choirx_high_sr") { choirxHighSr(); }
        else if (name == "stereo_lp_balance") { stereoLpBalance(); }
        else if (name == "physix_custom_ir") { physixCustomIr(); }
        else { throw std::runtime_error("unknown case"); }
        std::cout << name << " PASS\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << '\n';
        return 1;
    }
}
