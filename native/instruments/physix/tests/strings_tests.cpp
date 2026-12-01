#include "../strings/src/dsp/BowedStringSynth.h"

#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace physix_strings;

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

double estimatePitch(const std::vector<double>& x, double fs, double targetF0)
{
    const int minLag = std::max(4, static_cast<int>(std::floor(fs / (targetF0 * 1.4))));
    const int maxLag = std::min(static_cast<int>(x.size()) / 2 - 1,
                                static_cast<int>(std::ceil(fs / (targetF0 * 0.65))));
    const int start  = static_cast<int>(0.25 * fs);
    const int win    = std::min(static_cast<int>(x.size()) - start - maxLag - 1, static_cast<int>(0.15 * fs));
    if (win < 64 || maxLag <= minLag) return 0.0;

    int bestLag = minLag;
    double best = -1.0e30;
    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double c = 0.0;
        for (int i = 0; i < win; ++i)
            c += x[static_cast<size_t>(start + i)] * x[static_cast<size_t>(start + i + lag)];
        if (c > best) { best = c; bestLag = lag; }
    }
    return fs / static_cast<double>(bestLag);
}

} // namespace

int main()
{
    bool ok = true;

    // A unit bow force projects into torsion once in each direction.
    const double trResponse = 1.0 / (2.0 * 0.34);
    const double torResponse = kBowTorsionProjection / (2.0 * 0.90);
    ok &= check(std::abs(bowContactVelocity(trResponse, torResponse)
                         - (trResponse + 0.45 * 0.45 / (2.0 * 0.90))) < 1.0e-12,
                "Violin bow contact admittance includes both torsional projections");

    constexpr double fs = 48000.0;
    constexpr int numSamples = static_cast<int>(0.8 * fs);

    struct InstCase { StringInstrument inst; const char* name; int midi; };
    const InstCase cases[] = {
        { StringInstrument::FullOrchestra, "Full Orchestra (C4)", 60 },
        { StringInstrument::Cello,         "Cello Section (G2)",  43 },
        { StringInstrument::Violin,        "Violin Section (A4)", 69 },
        { StringInstrument::Viola,         "Viola Section (D4)",  62 },
        { StringInstrument::Contrabass,    "Contrabass Sec (E1)", 28 }
    };

    for (const auto& c : cases)
    {
        BowedStringSynth synth;
        synth.prepare(fs);
        BowedParams p;
        p.instrument   = c.inst;
        p.playMode     = PlayMode::Arco;
        p.vibratoDepth = 0.0; // disable vibrato for exact pitch check
        p.bodyMix      = 0.78;
        synth.setParameters(p);

        synth.noteOn(c.midi, 0.8);
        std::vector<double> mono(static_cast<size_t>(numSamples), 0.0);
        bool finite = true;
        double sumSq = 0.0, peak = 0.0;

        for (int i = 0; i < numSamples; ++i)
        {
            if (i == static_cast<int>(0.65 * fs))
                synth.noteOff(c.midi);
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r)) finite = false;
            const double m = 0.5 * (l + r);
            mono[static_cast<size_t>(i)] = m;
            sumSq += m * m;
            peak = std::max(peak, std::abs(m));
        }
        const double rms = std::sqrt(sumSq / static_cast<double>(numSamples));
        const double targetF0 = 440.0 * std::pow(2.0, (c.midi - 69.0) / 12.0);
        const double estF0 = estimatePitch(mono, fs, targetF0);
        const double ratio = estF0 / targetF0;

        ok &= check(finite && rms > 0.004 && peak <= 1.01,
                    std::string(c.name) + " Arco self-sustained & finite (RMS=" + std::to_string(rms)
                        + ", peak=" + std::to_string(peak) + ")");
        ok &= check(ratio > 0.95 && ratio < 1.05,
                    std::string(c.name) + " pitch accuracy (est=" + std::to_string(estF0)
                        + " Hz vs target=" + std::to_string(targetF0) + " Hz)");
    }

    // Test Pizzicato mode
    {
        BowedStringSynth synth;
        synth.prepare(fs);
        BowedParams p;
        p.instrument = StringInstrument::Cello;
        p.playMode   = PlayMode::Pizzicato;
        synth.setParameters(p);
        synth.noteOn(48, 0.85);

        bool finite = true;
        double sumSq = 0.0;
        for (int i = 0; i < static_cast<int>(0.5 * fs); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r)) finite = false;
            sumSq += 0.25 * (l + r) * (l + r);
        }
        const double rms = std::sqrt(sumSq / (0.5 * fs));
        ok &= check(finite && rms > 0.002, "Cello Pizzicato finite & audible (RMS=" + std::to_string(rms) + ")");
    }

    // Test polyphonic 4-note cello chord stability
    {
        BowedStringSynth synth;
        synth.prepare(fs);
        BowedParams p;
        p.instrument = StringInstrument::Cello;
        p.bowForce   = 1.2;
        p.bowVelocity = 0.7;
        synth.setParameters(p);
        for (int n : { 36, 43, 48, 52 })
            synth.noteOn(n, 0.9);

        bool stable = true;
        double peak = 0.0;
        for (int i = 0; i < static_cast<int>(0.8 * fs); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r)) stable = false;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
        }
        ok &= check(stable && peak <= 1.01, "4-note forte bowed cello chord Lyapunov stability (peak=" + std::to_string(peak) + ")");
    }

    std::cout << (ok ? "\nALL PHYSIX STRINGS TESTS PASSED.\n" : "\nSOME STRINGS TESTS FAILED.\n");
    return ok ? 0 : 1;
}
