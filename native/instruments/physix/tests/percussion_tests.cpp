#include "../percussion/src/dsp/PercussionSynth.h"

#include <algorithm>
#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace physix_perc;

namespace
{

bool check(bool cond, const std::string& msg)
{
    if (!cond)
    {
        std::cerr << "[FAIL] " << msg << "\n";
        return false;
    }
    std::cout << "[PASS] " << msg << "\n";
    return true;
}

struct RenderMetrics
{
    bool   finite   = true;
    double rms      = 0.0;
    double peak     = 0.0;
    double hfRatio  = 0.0; // First-difference RMS / signal RMS (spectral brightness proxy)
    double peakGlideCents = 0.0;
    double upperModeEnergy = 0.0;
    double mode1PeakEnergy = 0.0;
};

RenderMetrics renderNote(const PercParams& p, int midiNote, double velocity, double fs, double durSec)
{
    PercussionSynth synth;
    synth.prepare(fs);
    synth.setParameters(p);
    synth.noteOn(midiNote, velocity);

    const int numSamples = static_cast<int>(durSec * fs);
    RenderMetrics m;
    double sumSq = 0.0;
    double diffSq = 0.0;
    double prev = 0.0;

    for (int i = 0; i < numSamples; ++i)
    {
        float l = 0.0f, r = 0.0f;
        synth.renderSample(l, r);
        if (!std::isfinite(l) || !std::isfinite(r))
            m.finite = false;

        const double mono = 0.5 * (static_cast<double>(l) + static_cast<double>(r));
        sumSq += mono * mono;
        if (i > 0)
        {
            const double d = mono - prev;
            diffSq += d * d;
        }
        prev = mono;
        m.peak = std::max({ m.peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });

        if ((i & 63) == 0)
        {
            const auto tel = synth.captureTelemetry();
            m.peakGlideCents  = std::max(m.peakGlideCents, static_cast<double>(tel.pitchGlideCents));
            m.mode1PeakEnergy = std::max(m.mode1PeakEnergy, static_cast<double>(tel.modeEnergies[1]));
            if (i >= static_cast<int>(0.03 * fs))
            {
                double upperSum = 0.0;
                for (size_t k = 8; k < 24; ++k)
                    upperSum += static_cast<double>(tel.modeEnergies[k]);
                m.upperModeEnergy = std::max(m.upperModeEnergy, upperSum / 16.0);
            }
        }
    }

    m.rms = std::sqrt(sumSq / static_cast<double>(std::max(1, numSamples)));
    const double diffRms = std::sqrt(diffSq / static_cast<double>(std::max(1, numSamples - 1)));
    m.hfRatio = (m.rms > 1.0e-12) ? (diffRms / m.rms) : 0.0;
    return m;
}

} // namespace

int main()
{
    bool ok = true;

    ok &= check(std::abs(snarePenetration(0.5, 0.2, 0.1) - 0.2) < 1.0e-12
                && snarePenetration(-0.5, 0.2, 0.1) == 0.0
                && snarePenetration(0.25, 0.2, 0.1) == 0.0,
                "Snare contact requires motion toward the wires beyond clearance");

    constexpr double fs = 48000.0;

    // 1. Verify all 6 factory geometries produce finite, audible, bounded audio
    struct GeoCase { size_t presetIdx; int midi; };
    const GeoCase geoCases[] = {
        { 0, 60 }, // Concert Rosewood Marimba (C4)
        { 1, 50 }, // Orchestral Timpani (D3)
        { 2, 48 }, // Sympathetic Tam-Tam Gong (C3)
        { 3, 64 }, // Jazz Vibraphone (E4)
        { 4, 52 }, // Concert Snare Drum (E3)
        { 5, 67 }  // Cathedral Tubular Bells (G4)
    };

    for (const auto& gc : geoCases)
    {
        const auto& pr = kPercPresets[gc.presetIdx];
        const auto p   = PercussionSynth::paramsFromPreset(pr);
        const auto m   = renderNote(p, gc.midi, 0.85, fs, 0.85);
        ok &= check(m.finite && m.rms > 0.002 && m.peak <= 1.01,
                    std::string(pr.name) + " finite & audible (RMS=" + std::to_string(m.rms)
                        + ", peak=" + std::to_string(m.peak) + ")");
    }

    // 2. Verify velocity-dependent Hertzian mallet brightness (pp vs ff)
    {
        PercParams p = PercussionSynth::paramsFromPreset(kPercPresets[0]); // Marimba
        p.malletHardness = 0.55;
        p.malletNonlin   = 2.60;
        p.roomMix        = 0.0;
        const auto soft = renderNote(p, 57, 0.18, fs, 0.35);
        const auto loud = renderNote(p, 57, 0.96, fs, 0.35);
        ok &= check(soft.finite && loud.finite && loud.hfRatio > soft.hfRatio * 1.15,
                    "Velocity-dependent Hertzian mallet brightness (hfRatio pp="
                        + std::to_string(soft.hfRatio) + " vs ff=" + std::to_string(loud.hfRatio) + ")");
    }

    // 3. Verify Foppl-von Karman high-velocity shimmer energy cascade & pitch glide
    {
        PercParams p = PercussionSynth::paramsFromPreset(kPercPresets[2]); // Tam-Tam Gong
        p.nonlinTension = 0.95;
        p.roomMix       = 0.0;
        const auto soft = renderNote(p, 48, 0.18, fs, 0.65);
        const auto loud = renderNote(p, 48, 0.98, fs, 0.65);
        ok &= check(soft.finite && loud.finite
                        && loud.upperModeEnergy > soft.upperModeEnergy * 2.5
                        && loud.peakGlideCents > soft.peakGlideCents + 8.0,
                    "von Karman high-velocity shimmer & pitch glide (upperE pp="
                        + std::to_string(soft.upperModeEnergy) + " vs ff=" + std::to_string(loud.upperModeEnergy)
                        + ", glide pp=" + std::to_string(soft.peakGlideCents)
                        + " ct vs ff=" + std::to_string(loud.peakGlideCents) + " ct)");
    }

    // 4. Verify strike-position spatial nodal projection (center vs edge)
    {
        // 4a. Timpani dead-center annihilates nodal-diameter (1,1) mode J_1(0) = 0, while edge excites it!
        PercParams pTimpC = PercussionSynth::paramsFromPreset(kPercPresets[1]);
        pTimpC.strikePosition = 0.00;
        pTimpC.nonlinTension  = 0.0;
        pTimpC.roomMix        = 0.0;
        PercParams pTimpE = pTimpC;
        pTimpE.strikePosition = 0.65;

        const auto tCenter = renderNote(pTimpC, 50, 0.80, fs, 0.35);
        const auto tEdge   = renderNote(pTimpE, 50, 0.80, fs, 0.35);
        ok &= check(tCenter.finite && tEdge.finite
                        && tCenter.mode1PeakEnergy < 1.0e-4 && tEdge.mode1PeakEnergy > 0.05,
                    "Timpani nodal-diameter annihilation at center (J1(0) mode1 center="
                        + std::to_string(tCenter.mode1PeakEnergy) + " vs edge="
                        + std::to_string(tEdge.mode1PeakEnergy) + ")");

        // 4b. Open drumhead spectral shift: center strike (fundamental) vs rim/edge strike (brighter)
        PercParams pDrumC = PercussionSynth::paramsFromPreset(kPercPresets[4]); // Snare membrane
        pDrumC.snareWireMix   = 0.0;
        pDrumC.strikePosition = 0.00;
        pDrumC.nonlinTension  = 0.0;
        pDrumC.roomMix        = 0.0;
        PercParams pDrumE = pDrumC;
        pDrumE.strikePosition = 0.82;

        const auto dCenter = renderNote(pDrumC, 50, 0.80, fs, 0.35);
        const auto dEdge   = renderNote(pDrumE, 50, 0.80, fs, 0.35);
        ok &= check(dCenter.finite && dEdge.finite && dEdge.hfRatio > dCenter.hfRatio * 1.25,
                    "Strike-position spectral shift center vs edge (center hf="
                        + std::to_string(dCenter.hfRatio) + " vs edge hf=" + std::to_string(dEdge.hfRatio) + ")");
    }

    // 5. Verify unilateral snare-wire collision adds crisp HF rattle energy
    {
        PercParams pOff = PercussionSynth::paramsFromPreset(kPercPresets[4]); // Snare
        pOff.snareWireMix = 0.0;
        pOff.roomMix      = 0.0;
        PercParams pOn = pOff;
        pOn.snareWireMix = 0.90;

        const auto off = renderNote(pOff, 52, 0.88, fs, 0.35);
        const auto on  = renderNote(pOn,  52, 0.88, fs, 0.35);
        ok &= check(off.finite && on.finite && on.hfRatio > off.hfRatio * 1.25,
                    "Unilateral snare-wire collision rattle engagement (off hf="
                        + std::to_string(off.hfRatio) + " vs on hf=" + std::to_string(on.hfRatio) + ")");
    }

    // 6. Verify 8-note fortissimo chord Lyapunov stability under extreme nonlinear excitation
    {
        PercussionSynth synth;
        synth.prepare(fs);
        PercParams p = PercussionSynth::paramsFromPreset(kPercPresets[2]); // Tam-Tam
        p.nonlinTension = 1.0;
        p.snareWireMix  = 0.75;
        p.roomMix       = 0.75;
        p.masterGain    = 1.25;
        synth.setParameters(p);

        for (int n : { 36, 43, 48, 52, 55, 60, 64, 67 })
            synth.noteOn(n, 1.0);

        bool stable = true;
        double peak = 0.0;
        for (int i = 0; i < static_cast<int>(1.0 * fs); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                stable = false;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
        }
        ok &= check(stable && peak <= 1.01,
                    "8-note fortissimo chord Lyapunov stability (peak=" + std::to_string(peak) + ")");
    }

    std::cout << (ok ? "\nALL PHYSIX PERCUSSION TESTS PASSED.\n" : "\nSOME PERCUSSION TESTS FAILED.\n");
    return ok ? 0 : 1;
}
