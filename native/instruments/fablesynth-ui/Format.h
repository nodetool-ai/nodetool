// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth),
// juce/source/ui/Format.h. The per-pid dispatch becomes a per-unit dispatch,
// because the native instruments use their own parameter ids.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once
#include "Parameter.h"
#include <cmath>

namespace fui {

inline juce::String fmtHz(float v) {
    return v >= 1000 ? juce::String(v / 1000.0f, 2) + " kHz"
                     : juce::String(v, v < 100 ? 1 : 0) + " Hz";
}
inline juce::String fmtSec(float v) {
    return v < 1 ? juce::String(juce::roundToInt(v * 1000)) + " ms"
                 : juce::String(v, 2) + " s";
}
inline juce::String fmtPct(float v)    { return juce::String(juce::roundToInt(v * 100)) + "%"; }
inline juce::String fmtSigned(float v) { return (v > 0 ? "+" : "") + juce::String(juce::roundToInt(v)); }
inline juce::String fmtBi(float v)     { return (v > 0 ? "+" : "") + juce::String(juce::roundToInt(v * 100)); }
inline juce::String fmtPan(float v) {
    if (std::abs(v) < 0.01f) return "C";
    return v < 0 ? juce::String(juce::roundToInt(-v * 100)) + "L"
                 : juce::String(juce::roundToInt(v * 100)) + "R";
}

inline juce::String formatParam(const ParamInfo& info, float v) {
    switch (info.unit) {
        case Unit::Hz:    return fmtHz(v);
        case Unit::Ms:    return fmtSec(v / 1000.0f);
        case Unit::Sec:   return fmtSec(v);
        case Unit::Semi:  return fmtSigned(v) + " ST";
        case Unit::Cents: return fmtSigned(v) + " CT";
        case Unit::Db:    return juce::String(v, 1) + " dB";
        case Unit::Pan:   return fmtPan(v);
        case Unit::Bi:    return fmtBi(v);
        case Unit::Num:   return juce::String(juce::roundToInt(v));
        case Unit::Oct:   return (v > 0 ? "+" : "") + juce::String(v, 1) + " OCT";
        case Unit::Pct:   break;
    }
    return fmtPct(v);
}

} // namespace fui
