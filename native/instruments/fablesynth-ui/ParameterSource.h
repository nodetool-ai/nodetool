// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/ParameterSource.h. The live modulation and automation feeds
// are dropped: the native instruments have no mod matrix.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once

#include "Parameter.h"

#include <functional>

namespace fui {

// Lightweight, copyable parameter lookup used by the device controls.
// Message thread only. The backing bank must outlive every component that
// holds this source.
class ParameterSource {
public:
    using ParameterLookup = std::function<Parameter*(const juce::String&)>;

    ParameterSource() = default;
    explicit ParameterSource(ParameterLookup lookup);

    [[nodiscard]] Parameter* parameter(const juce::String& id) const;
    [[nodiscard]] const ParamInfo* info(const juce::String& id) const;
    explicit operator bool() const { return static_cast<bool>(lookup_); }

private:
    ParameterLookup lookup_;
};

} // namespace fui
