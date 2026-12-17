#include <juce_audio_utils/juce_audio_utils.h>
#include <cmath>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string_view>
#include <vector>

#include "../Factories.h"

namespace {
void require(bool condition, const char* message)
{
    if (!condition) { throw std::runtime_error(message); }
}
// Main thread only. The test owns processor, editor and buffers until return.
void check(juce::AudioProcessor& processor, int note)
{
    processor.setPlayConfigDetails(0, 2, 48000.0, 512);
    processor.prepareToPlay(48000.0, 512);
    juce::AudioBuffer<float> buffer(2, 512);
    double energy = 0.0;
    for (int offset = 0; offset < 48000; offset += 512) {
        const int count = std::min(512, 48000 - offset);
        buffer.setSize(2, count, false, false, true);
        buffer.clear();
        juce::MidiBuffer midi;
        if (offset == 0) {
            midi.addEvent(juce::MidiMessage::noteOn(1, note, 0.8f), 0);
        }
        processor.processBlock(buffer, midi);
        for (int channel = 0; channel < buffer.getNumChannels(); ++channel) {
            for (int sample = 0; sample < count; ++sample) {
                const auto value = buffer.getSample(channel, sample);
                require(std::isfinite(value), "non-finite audio");
                energy += static_cast<double>(value) * value;
            }
        }
    }
    require(energy > 1.0e-10, "silent audio");
    const auto& parameters = processor.getParameters();
    // Exercise non-default state so an empty state implementation cannot pass.
    for (int i = 0; i < parameters.size(); ++i) {
        const float candidate = (i % 7 + 1) / 8.0f;
        auto* ranged = dynamic_cast<juce::RangedAudioParameter*>(parameters[i]);
        const float legal = ranged != nullptr
            ? ranged->convertTo0to1(ranged->convertFrom0to1(candidate)) : candidate;
        parameters[i]->setValueNotifyingHost(legal);
    }
    std::vector<float> expected;
    for (auto* parameter : parameters) { expected.push_back(parameter->getValue()); }
    juce::MemoryBlock state;
    processor.getStateInformation(state);
    require(state.getSize() > 0, "empty state");
    for (auto* parameter : parameters) { parameter->setValueNotifyingHost(0.0f); }
    processor.setStateInformation(state.getData(), static_cast<int>(state.getSize()));
    for (int i = 0; i < parameters.size(); ++i) {
        if (std::abs(parameters[i]->getValue() - expected[static_cast<size_t>(i)]) >= 1.0e-5f) {
            std::cerr << parameters[i]->getName(100) << ": expected "
                      << expected[static_cast<size_t>(i)] << " got " << parameters[i]->getValue() << '\n';
        }
        require(std::abs(parameters[i]->getValue() - expected[static_cast<size_t>(i)]) < 1.0e-5f,
                "parameter state round trip");
    }
    processor.releaseResources();
    std::cout << "audio PASS, state PASS (" << parameters.size() << " parameters)\n";
}
// All Sound Off (CC120) must silence voices and tails. The timeline bridge sends it on every seek.
void checkSilence(juce::AudioProcessor& processor, const std::vector<int>& chord)
{
    constexpr int block = 512, rate = 48000;
    processor.setPlayConfigDetails(0, 2, rate, block);
    processor.prepareToPlay(rate, block);
    // A drone plays without notes and restarts after a reset, so it is not a tail. Turn it off.
    for (auto* parameter : processor.getParameters()) {
        if (const auto* withId = dynamic_cast<juce::AudioProcessorParameterWithID*>(parameter);
            withId != nullptr
            && (withId->paramID == "droneLevel" || withId->paramID == "layerTexture"
                || withId->paramID == "abyssFreeze")) {
            parameter->setValueNotifyingHost(0.0f);
        }
    }
    juce::AudioBuffer<float> buffer(2, block);
    const auto render = [&](int frames, const juce::MidiBuffer& first, float& peak, int skipFrames) {
        for (int offset = 0; offset < frames; offset += block) {
            buffer.clear();
            juce::MidiBuffer midi;
            if (offset == 0) { midi = first; }
            processor.processBlock(buffer, midi);
            for (int channel = 0; channel < 2; ++channel) {
                for (int i = 0; i < block; ++i) {
                    const float value = buffer.getSample(channel, i);
                    require(std::isfinite(value), "non-finite audio");
                    if (offset + i >= skipFrames) { peak = std::max(peak, std::abs(value)); }
                }
            }
        }
    };
    juce::MidiBuffer chordOn;
    for (const int note : chord) { chordOn.addEvent(juce::MidiMessage::noteOn(1, note, 0.8f), 0); }
    float playedPeak = 0.0f;
    render(rate / 2, chordOn, playedPeak, 0);
    require(playedPeak > 1.0e-3f, "silent audio before All Sound Off");
    juce::MidiBuffer panic;
    for (int channel = 1; channel <= 16; ++channel) { panic.addEvent(juce::MidiMessage::allSoundOff(channel), 0); }
    float peak = 0.0f;
    render(rate / 20 + rate / 2, panic, peak, rate / 20);
    const float limit = std::pow(10.0f, -60.0f / 20.0f);
    std::cout << "silence peak after All Sound Off = " << peak << " (limit " << limit << ")\n";
    require(peak < limit, "output not silent after All Sound Off");
    processor.releaseResources();
}

constexpr int kBlock = 512, kRate = 48000;
const float kSilenceLimit = std::pow(10.0f, -60.0f / 20.0f);
void dronesOff(juce::AudioProcessor& processor)
{
    for (auto* parameter : processor.getParameters()) {
        if (const auto* withId = dynamic_cast<juce::AudioProcessorParameterWithID*>(parameter);
            withId != nullptr
            && (withId->paramID == "droneLevel" || withId->paramID == "layerTexture"
                || withId->paramID == "abyssFreeze")) {
            parameter->setValueNotifyingHost(0.0f);
        }
    }
}
// Renders `frames` frames. Returns the end time in seconds of the last block whose peak is above -60 dBFS.
double renderTail(juce::AudioProcessor& processor, int frames, const juce::MidiBuffer& first, std::vector<float>* out = nullptr)
{
    juce::AudioBuffer<float> buffer(2, kBlock);
    double lastLoud = 0.0;
    for (int offset = 0; offset < frames; offset += kBlock) {
        buffer.clear();
        juce::MidiBuffer midi;
        if (offset == 0) { midi = first; }
        processor.processBlock(buffer, midi);
        float peak = 0.0f;
        for (int channel = 0; channel < 2; ++channel) {
            for (int i = 0; i < kBlock; ++i) {
                const float value = buffer.getSample(channel, i);
                require(std::isfinite(value), "non-finite audio");
                peak = std::max(peak, std::abs(value));
                if (out != nullptr) { out->push_back(value); }
            }
        }
        if (peak >= kSilenceLimit) { lastLoud = static_cast<double>(offset + kBlock) / kRate; }
    }
    return lastLoud;
}
juce::MidiBuffer notesOn(const std::vector<int>& chord)
{
    juce::MidiBuffer midi;
    for (const int note : chord) { midi.addEvent(juce::MidiMessage::noteOn(1, note, 0.8f), 0); }
    return midi;
}
// Release time to -60 dBFS per instrument, about 1.5x the measured tail (0.3 s note, 48 kHz).
double zeroBlockLimit(std::string_view name)
{
    if (name == "worldx") { return 6.5; }
    if (name == "dreadx") { return 30.0; } // voice release 0.25 + 3.6 * metallicDecay s, then the FDN tail
    if (name == "impactx") { return 11.0; } // bowed metal release 0.45 + 1.4 * decay s
    if (name == "grainy" || name == "guitarx" || name == "choirx" || name == "bassx"
        || name == "physix") { return 4.5; }
    return 2.0; // synths, drums, rhodex-class keys that decay quickly
}
// A 0-sample processBlock that carries the note-off must still release the note.
void checkZeroBlock(juce::AudioProcessor& processor, const std::vector<int>& chord, double limitSeconds)
{
    processor.setPlayConfigDetails(0, 2, kRate, kBlock);
    processor.prepareToPlay(kRate, kBlock);
    dronesOff(processor);
    require(renderTail(processor, kRate / 2, notesOn(chord)) > 0.0, "silent audio before note-off");
    juce::MidiBuffer off;
    for (const int note : chord) { off.addEvent(juce::MidiMessage::noteOff(1, note), 0); }
    juce::AudioBuffer<float> empty(2, 0);
    processor.processBlock(empty, off);
    const double tail = renderTail(processor, static_cast<int>((limitSeconds + 2.0) * kRate), {});
    std::cout << "zeroblock tail = " << tail << " s (limit " << limitSeconds << ")\n";
    require(tail <= limitSeconds, "output did not decay after a 0-sample note-off");
    processor.releaseResources();
}
// CC123 (All Notes Off) must release held notes. It need not silence at once.
void checkNotesOff(juce::AudioProcessor& processor, const std::vector<int>& chord, double limitSeconds)
{
    processor.setPlayConfigDetails(0, 2, kRate, kBlock);
    processor.prepareToPlay(kRate, kBlock);
    dronesOff(processor);
    require(renderTail(processor, kRate / 2, notesOn(chord)) > 0.0, "silent audio before All Notes Off");
    juce::MidiBuffer panic;
    for (int channel = 1; channel <= 16; ++channel) { panic.addEvent(juce::MidiMessage::allNotesOff(channel), 0); }
    const double tail = renderTail(processor, static_cast<int>((limitSeconds + 2.0) * kRate), panic);
    std::cout << "notesoff tail = " << tail << " s\n";
    require(tail <= limitSeconds, "held notes not released by All Notes Off");
    processor.releaseResources();
}
std::vector<float> renderNote(juce::AudioProcessor& processor, int note)
{
    std::vector<float> samples;
    renderTail(processor, kRate * 3 / 10 / kBlock * kBlock + kBlock, notesOn({note}), &samples);
    return samples;
}
void checkFresh(const std::function<juce::AudioProcessor*()>& create, int note)
{
    // Non-default state from a donor instance.
    juce::MemoryBlock state;
    {
        std::unique_ptr<juce::AudioProcessor> donor(create());
        const auto& parameters = donor->getParameters();
        for (int i = 0; i < parameters.size(); ++i) { parameters[i]->setValueNotifyingHost((i % 7 + 1) / 8.0f); }
        donor->getStateInformation(state);
    }
    const auto prepare = [](juce::AudioProcessor& p) {
        p.setPlayConfigDetails(0, 2, kRate, kBlock);
        p.prepareToPlay(kRate, kBlock);
    };
    std::unique_ptr<juce::AudioProcessor> a(create()), b(create());
    a->setStateInformation(state.getData(), static_cast<int>(state.getSize()));
    b->setStateInformation(state.getData(), static_cast<int>(state.getSize()));
    prepare(*a);
    const auto first = renderNote(*a, note);
    prepare(*b);
    renderNote(*b, note);
    juce::MidiBuffer panic;
    for (int channel = 1; channel <= 16; ++channel) { panic.addEvent(juce::MidiMessage::allSoundOff(channel), 0); }
    renderTail(*b, kBlock, panic);
    b->releaseResources();
    prepare(*b);
    const auto again = renderNote(*b, note);
    require(first.size() == again.size() && !first.empty(), "render size mismatch");
    float diff = 0.0f, peak = 0.0f;
    for (size_t i = 0; i < first.size(); ++i) {
        diff = std::max(diff, std::abs(first[i] - again[i]));
        peak = std::max(peak, std::abs(first[i]));
    }
    std::cout << "fresh max diff = " << diff << " (peak " << peak << ")\n";
    require(peak > 1.0e-3f, "silent audio");
    require(diff < 0.02f * peak, "fresh instance differs from a re-prepared instance");
}
juce::AudioProcessor* nt_create_by_name(const std::string& name)
{
    if (name == "prophetx") { return nt_create_prophetx(); }
    if (name == "rhodex") { return nt_create_rhodex(); }
    if (name == "hammondx") { return nt_create_hammondx(); }
    if (name == "grainy") { return nt_create_grainy(); }
    if (name == "dxxx") { return nt_create_dxxx(); }
    if (name == "dreadx") { return nt_create_dreadx(); }
    if (name == "junox") { return nt_create_junox(); }
    if (name == "guitarx") { return nt_create_guitarx(); }
    if (name == "choirx") { return nt_create_choirx(); }
    if (name == "moogx") { return nt_create_moogx(); }
    if (name == "bassx") { return nt_create_bassx(); }
    if (name == "drumx") { return nt_create_drumx(); }
    if (name == "impactx") { return nt_create_impactx(); }
    if (name == "physix") { return nt_create_physix(); }
    if (name == "worldx") { return nt_create_worldx(); }
    return nullptr;
}
}
int main(int argc, char** argv)
{
    try {
        require(argc == 2 || argc == 3, "expected synth name [--editor|--silence|--zeroblock|--notesoff|--fresh]");
        const bool editorOnly = argc == 3 && std::string_view(argv[2]) == "--editor";
        const bool silence = argc == 3 && std::string_view(argv[2]) == "--silence";
        const bool zeroBlock = argc == 3 && std::string_view(argv[2]) == "--zeroblock";
        const bool notesOff = argc == 3 && std::string_view(argv[2]) == "--notesoff";
        const bool fresh = argc == 3 && std::string_view(argv[2]) == "--fresh";
#if JUCE_LINUX || JUCE_BSD
        if (editorOnly && std::getenv("DISPLAY") == nullptr) {
            std::cout << "editor SKIP (no display server)\n";
            return 77;
        }
#endif
        std::unique_ptr<juce::ScopedJuceInitialiser_GUI> gui;
        if (editorOnly) { gui = std::make_unique<juce::ScopedJuceInitialiser_GUI>(); }
        const std::string_view name(argv[1]);
        std::unique_ptr<juce::AudioProcessor> processor;
        if (name == "prophetx") { processor.reset(nt_create_prophetx()); }
        if (name == "rhodex") { processor.reset(nt_create_rhodex()); }
        if (name == "hammondx") { processor.reset(nt_create_hammondx()); }
        if (name == "grainy") { processor.reset(nt_create_grainy()); }
        if (name == "dxxx") { processor.reset(nt_create_dxxx()); }
        if (name == "dreadx") { processor.reset(nt_create_dreadx()); }
        if (name == "junox") { processor.reset(nt_create_junox()); }
        if (name == "guitarx") { processor.reset(nt_create_guitarx()); }
        if (name == "choirx") { processor.reset(nt_create_choirx()); }
        if (name == "moogx") { processor.reset(nt_create_moogx()); }
        if (name == "bassx") { processor.reset(nt_create_bassx()); }
        if (name == "drumx") { processor.reset(nt_create_drumx()); }
        if (name == "impactx") { processor.reset(nt_create_impactx()); }
        if (name == "physix") { processor.reset(nt_create_physix()); }
        if (name == "worldx") { processor.reset(nt_create_worldx()); }

        require(processor != nullptr, "unknown synth or null factory");
        if (editorOnly) {
            std::unique_ptr<juce::AudioProcessorEditor> editor(processor->createEditorAndMakeActive());
            require(editor != nullptr, "null editor");
            require(editor->getPeer() == nullptr, "editor created a native window");
            std::cout << "editor PASS (no native peer)\n";
        } else if (silence) {
            const bool drums = name == "drumx" || name == "impactx";
            checkSilence(*processor, drums ? std::vector<int>{36, 38, 42, 46} : std::vector<int>{60, 64, 67});
            std::cout << "silence PASS\n";
        } else if (zeroBlock || notesOff || fresh) {
            const bool drums = name == "drumx" || name == "impactx";
            // Impactx releases only its sustained pads on note-off: Bowed Metal (43) and Hybrid Braaam (45).
            const std::vector<int> chord = name == "impactx" ? std::vector<int>{43, 45}
                : drums ? std::vector<int>{36, 38, 42, 46} : std::vector<int>{60, 64, 67};
            if (zeroBlock) {
                checkZeroBlock(*processor, chord, zeroBlockLimit(name));
            } else if (notesOff) {
                checkNotesOff(*processor, chord, std::max(8.0, zeroBlockLimit(name)));
            } else {
                const std::string n(name);
                checkFresh([&] { return nt_create_by_name(n); }, name == "drumx" ? 36 : 60);
            }
            std::cout << "PASS\n";
        } else {
            check(*processor, name == "drumx" ? 36 : 60);
        }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
}
