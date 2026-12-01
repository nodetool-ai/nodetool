#include "../brass/src/dsp/BrassSynth.h"

#include <algorithm>
#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace physix_brass;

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
    const int start  = static_cast<int>(0.28 * fs);
    const int win    = std::min(static_cast<int>(x.size()) - start - maxLag - 1, static_cast<int>(0.18 * fs));
    if (win < 64 || maxLag <= minLag) return 0.0;

    int bestLag = minLag;
    double best = -1.0e30;
    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double c = 0.0;
        for (int i = 0; i < win; ++i)
            c += x[static_cast<size_t>(start + i)] * x[static_cast<size_t>(start + i + lag)];
        if (c > best)
        {
            best    = c;
            bestLag = lag;
        }
    }
    return fs / static_cast<double>(bestLag);
}

} // namespace

int main()
{
    bool ok = true;
    constexpr double fs = 48000.0;
    constexpr int numSamples = static_cast<int>(0.85 * fs);

    struct InstCase
    {
        WindInstrument inst;
        const char*    name;
        int            midi;
        double         pressure;
    };

    const InstCase cases[] = {
        { WindInstrument::BrassEnsemble, "BrassEnsemble (F4)", 65, 0.78 },
        { WindInstrument::FrenchHorn,    "FrenchHorn (C4)",    60, 0.74 },
        { WindInstrument::Trumpet,       "Trumpet (A4)",       69, 0.84 },
        { WindInstrument::Trombone,      "Trombone (F3)",      53, 0.80 },
        { WindInstrument::Clarinet,      "Clarinet (G4)",      67, 0.68 },
        { WindInstrument::Flute,         "Flute (C5)",         72, 0.72 }
    };

    for (const auto& c : cases)
    {
        BrassSynth synth;
        synth.prepare(fs);

        BrassParams p;
        p.instrument     = c.inst;
        p.breathPressure = c.pressure;
        p.lipTension     = 0.50;
        p.flareBright    = 0.66;
        p.ensembleSpread = (c.inst == WindInstrument::BrassEnsemble) ? 0.78 : 0.15;
        p.vibratoDepth   = 0.0;  // disable vibrato for precise pitch check
        p.slideGlideSec  = 0.0;
        p.roomMix        = 0.25; // keep hall light so autocorrelation tracks direct wave cleanly
        synth.setParameters(p);

        synth.noteOn(c.midi, 0.85);

        std::vector<double> mono(static_cast<size_t>(numSamples), 0.0);
        bool finite = true;
        double sumSq = 0.0;
        double peak  = 0.0;

        for (int i = 0; i < numSamples; ++i)
        {
            if (i == static_cast<int>(0.68 * fs))
                synth.noteOff(c.midi);

            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                finite = false;

            const double m = 0.5 * (static_cast<double>(l) + static_cast<double>(r));
            mono[static_cast<size_t>(i)] = m;
            sumSq += m * m;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
        }

        const double rms      = std::sqrt(sumSq / static_cast<double>(numSamples));
        const double targetF0 = 440.0 * std::pow(2.0, (static_cast<double>(c.midi) - 69.0) / 12.0);
        const double estF0    = estimatePitch(mono, fs, targetF0);
        const double ratio    = estF0 / targetF0;

        ok &= check(finite && rms > 0.004 && peak <= 1.01,
                    std::string(c.name) + " self-sustained & finite (RMS=" + std::to_string(rms)
                        + ", peak=" + std::to_string(peak) + ")");
        ok &= check(ratio > 0.94 && ratio < 1.06,
                    std::string(c.name) + " pitch accuracy (est=" + std::to_string(estF0)
                        + " Hz vs target=" + std::to_string(targetF0) + " Hz, ratio=" + std::to_string(ratio) + ")");
    }

    // Test 4-note fortissimo brass chord Lyapunov stability (peak <= 1.01)
    {
        BrassSynth synth;
        synth.prepare(fs);

        BrassParams p;
        p.instrument     = WindInstrument::BrassEnsemble;
        p.breathPressure = 1.30; // Fortissimo cuivré blow
        p.flareBright    = 0.92;
        p.cuivreDrive    = 0.95;
        p.ensembleSpread = 0.88;
        p.roomMix        = 0.55;
        p.masterGain     = 1.10;
        synth.setParameters(p);

        for (int n : { 46, 53, 58, 62 }) // Heroic fortissimo Bb major chord
            synth.noteOn(n, 1.0);

        bool stable = true;
        double peak = 0.0;
        double sumSq = 0.0;
        constexpr int chordSamples = static_cast<int>(0.90 * fs);
        for (int i = 0; i < chordSamples; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                stable = false;
            const double m = 0.5 * (static_cast<double>(l) + static_cast<double>(r));
            sumSq += m * m;
            peak = std::max({ peak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
        }

        const double rms = std::sqrt(sumSq / static_cast<double>(chordSamples));
        ok &= check(stable && rms > 0.01 && peak <= 1.01,
                    "4-note fortissimo brass chord Lyapunov stability (RMS=" + std::to_string(rms)
                        + ", peak=" + std::to_string(peak) + ")");
    }

    std::cout << (ok ? "\nALL PHYSIX BRASS TESTS PASSED.\n" : "\nSOME BRASS TESTS FAILED.\n");
    return ok ? 0 : 1;
}
