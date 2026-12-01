#include <juce_audio_utils/juce_audio_utils.h>
#include <cmath>
#include <cstdlib>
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
}
int main(int argc, char** argv)
{
    try {
        require(argc == 2 || argc == 3, "expected synth name [--editor]");
        const bool editorOnly = argc == 3 && std::string_view(argv[2]) == "--editor";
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
        } else {
            check(*processor, name == "drumx" ? 36 : 60);
        }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
}
