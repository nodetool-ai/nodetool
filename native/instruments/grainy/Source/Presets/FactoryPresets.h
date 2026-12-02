#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <vector>
#include <unordered_map>

namespace strata
{
    struct FactoryPreset
    {
        juce::String name;
        juce::String category;
        std::unordered_map<std::string, float> values; // Raw (unnormalized) parameter values
    };

    const std::vector<FactoryPreset>& getFactoryPresets();
    void applyPresetToAPVTS(const FactoryPreset& preset, juce::AudioProcessorValueTreeState& apvts);
}
