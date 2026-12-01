#include "../plucked/src/dsp/PluckedSynth.h"

#include <algorithm>
#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace physix_plucked;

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

double estimatePitchWindow(const std::vector<double>& x, double fs, double targetF0, double startSec, double winSec)
{
    const int minLag = std::max(4, static_cast<int>(std::floor(fs / (targetF0 * 1.45))));
    const int maxLag = std::min(static_cast<int>(x.size()) / 2 - 1,
                                static_cast<int>(std::ceil(fs / (targetF0 * 0.65))));
    const int start  = static_cast<int>(startSec * fs);
    const int win    = std::min(static_cast<int>(x.size()) - start - maxLag - 1, static_cast<int>(winSec * fs));
    if (win < 64 || maxLag <= minLag)
        return 0.0;

    int bestLag = minLag;
    double best = -1.0e30;
    std::vector<double> corr(static_cast<size_t>(maxLag - minLag + 1), 0.0);

    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double c = 0.0;
        for (int i = 0; i < win; ++i)
            c += x[static_cast<size_t>(start + i)] * x[static_cast<size_t>(start + i + lag)];
        corr[static_cast<size_t>(lag - minLag)] = c;
        if (c > best)
        {
            best = c;
            bestLag = lag;
        }
    }

    // Parabolic interpolation around bestLag for sub-sample pitch resolution
    double refinedLag = static_cast<double>(bestLag);
    if (bestLag > minLag && bestLag < maxLag)
    {
        const double ym = corr[static_cast<size_t>(bestLag - minLag - 1)];
        const double y0 = corr[static_cast<size_t>(bestLag - minLag)];
        const double yp = corr[static_cast<size_t>(bestLag - minLag + 1)];
        const double denom = ym - 2.0 * y0 + yp;
        if (std::abs(denom) > 1.0e-12)
            refinedLag += 0.5 * (ym - yp) / denom;
    }

    return fs / refinedLag;
}

} // namespace

int main()
{
    bool ok = true;
    constexpr double fs = 48000.0;

    // 1. All 5 instruments produce finite, audible audio
    {
        struct InstCase { PluckedInstrument inst; const char* name; int midi; };
        const InstCase cases[] = {
            { PluckedInstrument::SteelGuitar,    "Steel Guitar (E3)",    52 },
            { PluckedInstrument::NylonClassical, "Nylon Classical (A3)", 57 },
            { PluckedInstrument::ConcertHarp,    "Concert Harp (C4)",    60 },
            { PluckedInstrument::Harpsichord,    "Harpsichord (G4)",     67 },
            { PluckedInstrument::SlapBass,       "Slap Bass (E1)",       28 }
        };

        constexpr int numSamples = static_cast<int>(0.8 * fs);
        for (const auto& c : cases)
        {
            PluckedSynth synth;
            synth.prepare(fs);
            PluckedParams p;
            p.instrument = c.inst;
            p.bodyMix    = 0.80;
            p.roomMix    = 0.30;
            synth.setParameters(p);

            synth.noteOn(c.midi, 0.85);

            bool finite = true;
            double sumSq = 0.0;
            double peak  = 0.0;
            for (int i = 0; i < numSamples; ++i)
            {
                float l = 0.0f, r = 0.0f;
                synth.renderSample(l, r);
                if (!std::isfinite(l) || !std::isfinite(r))
                    finite = false;
                const double m = 0.5 * (l + r);
                sumSq += m * m;
                peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
            }

            const double rms = std::sqrt(sumSq / static_cast<double>(numSamples));
            ok &= check(finite && rms > 0.005 && peak <= 1.01,
                        std::string(c.name) + " finite & audible (RMS=" + std::to_string(rms)
                            + ", peak=" + std::to_string(peak) + ")");
        }
    }

    // 2. Pitch accuracy on A4 (440 Hz) and E3 (164.81 Hz)
    {
        struct PitchCase { int midi; const char* name; PluckedInstrument inst; };
        const PitchCase cases[] = {
            { 69, "A4 (440.0 Hz)",    PluckedInstrument::SteelGuitar },
            { 52, "E3 (164.81 Hz)",   PluckedInstrument::NylonClassical }
        };

        constexpr int numSamples = static_cast<int>(0.7 * fs);
        for (const auto& c : cases)
        {
            PluckedSynth synth;
            synth.prepare(fs);
            PluckedParams p;
            p.instrument = c.inst;
            p.tensionMod = 0.0; // Isolate static waveguide tuning accuracy
            p.fretBuzz   = 0.0;
            p.roomMix    = 0.0;
            p.bodyMix    = 0.35;
            synth.setParameters(p);

            synth.noteOn(c.midi, 0.75);
            std::vector<double> mono(static_cast<size_t>(numSamples), 0.0);
            for (int i = 0; i < numSamples; ++i)
            {
                float l = 0.0f, r = 0.0f;
                synth.renderSample(l, r);
                mono[static_cast<size_t>(i)] = 0.5 * (l + r);
            }

            const double targetF0 = 440.0 * std::pow(2.0, (static_cast<double>(c.midi) - 69.0) / 12.0);
            const double estF0    = estimatePitchWindow(mono, fs, targetF0, 0.12, 0.18);
            const double ratio    = estF0 / targetF0;
            ok &= check(ratio > 0.98 && ratio < 1.02,
                        std::string("Pitch accuracy ") + c.name + " (est=" + std::to_string(estF0)
                            + " Hz vs target=" + std::to_string(targetF0) + " Hz)");
        }
    }

    // 3. Kirchhoff-Carrier tension-modulation pitch-glide on hard plucks
    {
        constexpr int numSamples = static_cast<int>(0.85 * fs);
        PluckedSynth synth;
        synth.prepare(fs);
        PluckedParams p;
        p.instrument       = PluckedInstrument::SlapBass;
        p.tensionMod       = 0.95;
        p.fretBuzz         = 0.0; // Isolate pure tension-modulation pitch glide
        p.plectrumHardness = 0.85;
        p.bodyMix          = 0.25;
        p.roomMix          = 0.0;
        p.decayScale       = 0.55;
        synth.setParameters(p);

        const int midi = 40; // E2 (82.41 Hz)
        const double targetF0 = 440.0 * std::pow(2.0, (static_cast<double>(midi) - 69.0) / 12.0);
        synth.noteOn(midi, 1.0);

        std::vector<double> mono(static_cast<size_t>(numSamples), 0.0);
        float maxGlideCents = 0.0f;
        for (int i = 0; i < numSamples; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            mono[static_cast<size_t>(i)] = 0.5 * (l + r);
            if ((i & 63) == 0)
                maxGlideCents = std::max(maxGlideCents, synth.captureTelemetry().tensionGlideCents);
        }

        const double earlyF0    = estimatePitchWindow(mono, fs, targetF0, 0.015, 0.085);
        const double lateF0     = estimatePitchWindow(mono, fs, targetF0, 0.45,  0.18);
        const double glideCents = 1200.0 * std::log2(std::max(1.0, earlyF0) / std::max(1.0, lateF0));

        ok &= check(maxGlideCents > 8.0f && earlyF0 > lateF0 && glideCents > 4.0,
                    "Kirchhoff-Carrier tension pitch-glide (early=" + std::to_string(earlyF0)
                        + " Hz -> late=" + std::to_string(lateF0)
                        + " Hz, measured=" + std::to_string(glideCents)
                        + " ct, peakTelemetry=" + std::to_string(maxGlideCents) + " ct)");
    }

    // 4. Unilateral fretboard collision stability under extreme fortissimo slap bass
    {
        PluckedSynth synth;
        synth.prepare(fs);
        PluckedParams p;
        p.instrument       = PluckedInstrument::SlapBass;
        p.fretBuzz         = 1.0;
        p.tensionMod       = 1.0;
        p.plectrumHardness = 1.0;
        p.stringBright     = 1.0;
        p.decayScale       = 0.90;
        p.masterGain       = 1.15;
        synth.setParameters(p);

        const int slapNotes[] = { 28, 33, 40, 28, 31, 35 };
        bool finite = true;
        double peak = 0.0;
        float maxFretImpact = 0.0f;
        constexpr int totalSamples = static_cast<int>(1.5 * fs);

        for (int i = 0; i < totalSamples; ++i)
        {
            if (i % static_cast<int>(0.22 * fs) == 0)
            {
                const int idx = (i / static_cast<int>(0.22 * fs)) % 6;
                synth.noteOn(slapNotes[idx], 1.0);
            }
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                finite = false;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
            if ((i & 31) == 0)
                maxFretImpact = std::max(maxFretImpact, synth.captureTelemetry().fretImpactLevel);
        }

        ok &= check(finite && peak <= 1.01 && maxFretImpact > 0.02f,
                    "Extreme fortissimo slap-bass fret-buzz stability (peak=" + std::to_string(peak)
                        + ", maxFretImpact=" + std::to_string(maxFretImpact) + ")");
    }

    // 5. Palm-mute damping ratio
    {
        auto measureTailRms = [&](bool palmMute) -> double
        {
            PluckedSynth synth;
            synth.prepare(fs);
            PluckedParams p;
            p.instrument = PluckedInstrument::SteelGuitar;
            p.palmMute   = palmMute;
            p.roomMix    = 0.0;
            p.decayScale = 0.80;
            synth.setParameters(p);
            synth.noteOn(45, 0.90); // A2

            const int total = static_cast<int>(0.70 * fs);
            const int tailStart = static_cast<int>(0.25 * fs);
            double sumSq = 0.0;
            int count = 0;
            for (int i = 0; i < total; ++i)
            {
                float l = 0.0f, r = 0.0f;
                synth.renderSample(l, r);
                if (i >= tailStart)
                {
                    const double m = 0.5 * (l + r);
                    sumSq += m * m;
                    ++count;
                }
            }
            return std::sqrt(sumSq / static_cast<double>(std::max(1, count)));
        };

        const double openRms  = measureTailRms(false);
        const double mutedRms = measureTailRms(true);
        const double ratio    = openRms / std::max(1.0e-9, mutedRms);
        ok &= check(openRms > 0.01 && ratio > 3.5,
                    "Palm-mute damping ratio (openTailRMS=" + std::to_string(openRms)
                        + ", mutedTailRMS=" + std::to_string(mutedRms)
                        + ", ratio=" + std::to_string(ratio) + "x)");
    }

    // 6. 6-string strummed chord headroom & stability (peak <= 1.01)
    {
        PluckedSynth synth;
        synth.prepare(fs);
        PluckedParams p;
        p.instrument     = PluckedInstrument::SteelGuitar;
        p.sympatheticMix = 0.85;
        p.tensionMod     = 0.65;
        p.fretBuzz       = 0.35;
        p.bodyMix        = 0.85;
        p.roomMix        = 0.45;
        p.masterGain     = 1.05;
        synth.setParameters(p);

        const int chord[6] = { 40, 45, 50, 55, 59, 64 }; // Standard 6-string E-A-D-G-B-E
        constexpr int strumDelay = static_cast<int>(0.018 * fs);
        constexpr int totalSamples = static_cast<int>(1.2 * fs);

        bool finite = true;
        double peak = 0.0;
        double sumSq = 0.0;

        for (int i = 0; i < totalSamples; ++i)
        {
            for (int s = 0; s < 6; ++s)
                if (i == s * strumDelay)
                    synth.noteOn(chord[s], 0.96);

            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                finite = false;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
            sumSq += 0.25 * (l + r) * (l + r);
        }

        const double rms = std::sqrt(sumSq / static_cast<double>(totalSamples));
        ok &= check(finite && rms > 0.02 && peak <= 1.01,
                    "6-string fortissimo strummed chord headroom & stability (RMS=" + std::to_string(rms)
                        + ", peak=" + std::to_string(peak) + ")");
    }

    std::cout << (ok ? "\nALL PHYSIX PLUCKED TESTS PASSED.\n" : "\nSOME PLUCKED TESTS FAILED.\n");
    return ok ? 0 : 1;
}
