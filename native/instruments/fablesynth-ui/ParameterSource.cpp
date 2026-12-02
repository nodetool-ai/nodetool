// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/ParameterSource.cpp.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#include "ParameterSource.h"

namespace fui {

ParameterSource::ParameterSource(ParameterLookup lookup) : lookup_(std::move(lookup)) {}

Parameter* ParameterSource::parameter(const juce::String& id) const {
    return lookup_ ? lookup_(id) : nullptr;
}

const ParamInfo* ParameterSource::info(const juce::String& id) const {
    const auto* p = parameter(id);
    return p ? &p->info() : nullptr;
}

} // namespace fui
