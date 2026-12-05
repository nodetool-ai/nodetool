// Regression tests for instrument review fixes. Run as: tst_instrument_fixes <case>.
// Main thread only. Each case owns its processors and buffers until it returns.
#include <juce_audio_utils/juce_audio_utils.h>

#include <cmath>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <vector>

#include "../dreadx/src/dsp/DreadEffects.h"
#include "../rhodex/Source/DSP/PreampAndCab.h"

#define JucePlugin_Name "DRUMX"
#include "../drumx/Source/PluginProcessor.h"
#undef JucePlugin_Name
#define JucePlugin_Name "IMPACTX"
#include "../impactx/src/PluginProcessor.h"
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
        else { throw std::runtime_error("unknown case"); }
        std::cout << name << " PASS\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << '\n';
        return 1;
    }
}
