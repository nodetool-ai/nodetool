#pragma once

#include "../dsp/DspUtils.h"
#include "../synth/GuitarParams.h"
#include "GuitarLookAndFeel.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <array>

namespace guitarx
{

// Live Animated 6-String Rosewood Fretboard + Sunburst Pickup Cutaway Visualizer
// Shows:
// - 22 silver fret wires, ivory nut, mother-of-pearl inlays, string tuning markers (E A D G B e)
// - Active fretted note badges with glowing amber halos & pitch names (e.g. "E2", "B3")
// - Live vibrating string displacement curves proportional to real-time string waveguide energy
// - Right-side sunburst guitar body with Neck / Mid / Bridge pickup coils lighting up to match the 5-way switch!
class FretboardView : public juce::Component
{
public:
    explicit FretboardView(const GuitarTelemetry& telemetryRef);

    void refresh(int pickupPosIdx, int guitarBodyIdx);
    void paint(juce::Graphics& g) override;

private:
    static juce::String midiNoteName(int midiNote);

    const GuitarTelemetry& telemetry;
    int pickupPos = 4;
    int guitarBody = 0;

    std::array<int, 6> frets{};
    std::array<int, 6> midis{};
    std::array<float, 6> energies{};
    std::array<float, 6> phases{};
    std::array<bool, 6> gates{};
    bool wasIdle = false;
};

} // namespace guitarx
