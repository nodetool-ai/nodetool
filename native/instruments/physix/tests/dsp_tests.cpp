#include "dsp/PianoSynth.h"

#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace physix;

namespace
{

struct RenderStats
{
    bool   allFinite = true;
    double rms       = 0.0;
    double tailRms   = 0.0;
    double peak      = 0.0;
    double centroid  = 0.0; // simple zero-crossing / high-freq energy proxy
    double estF0     = 0.0;
};

// Estimate fundamental pitch via autocorrelation over expected period range
double estimatePitchAutocorr(const std::vector<double>& x, double fs, double expectedF0)
{
    const int minLag = std::max(4, static_cast<int>(std::floor(fs / (expectedF0 * 1.45))));
    const int maxLag = std::min(static_cast<int>(x.size()) / 2 - 1,
                                static_cast<int>(std::ceil(fs / (expectedF0 * 0.65))));
    if (maxLag <= minLag)
        return 0.0;

    const int start = std::min(static_cast<int>(x.size()) / 4, static_cast<int>(0.05 * fs));
    const int win   = std::min(static_cast<int>(x.size()) - start - maxLag - 1, static_cast<int>(0.12 * fs));
    if (win < 64)
        return 0.0;

    int    bestLag  = minLag;
    double bestCorr = -1.0e30;

    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double corr = 0.0;
        for (int i = 0; i < win; ++i)
            corr += x[static_cast<size_t>(start + i)] * x[static_cast<size_t>(start + i + lag)];
        if (corr > bestCorr)
        {
            bestCorr = corr;
            bestLag  = lag;
        }
    }

    return fs / static_cast<double>(bestLag);
}

RenderStats renderNote(SynthesisParadigm paradigm,
                       int midiNote,
                       double velocity,
                       double sampleRate,
                       double durationSec,
                       double noteOffSec = 10.0,
                       bool sustainPedal = false,
                       WaveguideInterp interp = WaveguideInterp::Lagrange4)
{
    PianoSynth synth;
    synth.prepare(sampleRate);

    PianoParams params;
    params.paradigm      = paradigm;
    params.wgInterp      = interp;
    params.sustainPedal  = sustainPedal;
    params.soundboardMix = (paradigm == SynthesisParadigm::Hybrid) ? 0.55 : 0.0;
    synth.setParameters(params);

    const int totalSamples   = static_cast<int>(durationSec * sampleRate);
    const int noteOffSample  = static_cast<int>(noteOffSec * sampleRate);
    std::vector<double> mono(static_cast<size_t>(totalSamples), 0.0);

    synth.noteOn(midiNote, velocity);

    RenderStats stats;
    double sumSq = 0.0;
    double tailSq = 0.0;
    int    tailCount = 0;
    double diffSq = 0.0;
    double prev = 0.0;
    const int tailStart = static_cast<int>(0.25 * sampleRate);

    for (int i = 0; i < totalSamples; ++i)
    {
        if (i == noteOffSample)
            synth.noteOff(midiNote);

        float l = 0.0f, r = 0.0f;
        synth.renderSample(l, r);

        if (!std::isfinite(l) || !std::isfinite(r))
            stats.allFinite = false;

        const double m = 0.5 * (static_cast<double>(l) + static_cast<double>(r));
        mono[static_cast<size_t>(i)] = m;
        sumSq  += m * m;
        if (i >= tailStart)
        {
            tailSq += m * m;
            ++tailCount;
        }
        diffSq += (m - prev) * (m - prev);
        prev = m;
        stats.peak = std::max(stats.peak, std::abs(m));
    }

    stats.rms = std::sqrt(sumSq / static_cast<double>(totalSamples));
    stats.tailRms = (tailCount > 0) ? std::sqrt(tailSq / static_cast<double>(tailCount)) : 0.0;
    // High-frequency content proxy: sqrt(E[diff^2] / E[x^2]) scales monotonically with spectral centroid
    stats.centroid = (sumSq > 1.0e-12) ? std::sqrt(diffSq / sumSq) : 0.0;

    const auto spec = computePianoSpec(midiNote, params);
    stats.estF0 = estimatePitchAutocorr(mono, sampleRate, spec.f0);
    return stats;
}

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

} // namespace

int main()
{
    bool ok = true;

    for (double rate : { 8000.0, 44100.0, 96000.0 })
    {
        PianoParams params;
        params.paradigm = SynthesisParadigm::FDTD;
        params.fdtdOversample2x = false;
        PianoVoice voice;
        voice.prepare(rate);
        voice.noteOn(108, 0.9, params);
        bool bounded = voice.getFdtd().getCourantNumber() < 1.0;
        double peak = 0.0;
        for (int i = 0; i < static_cast<int>(rate * 0.1); ++i)
        {
            if (i == static_cast<int>(rate * 0.05))
                voice.noteOff(params);
            const double sample = voice.step(0.0, 0.0);
            bounded &= std::isfinite(sample) && std::abs(sample) < 10.0;
            peak = std::max(peak, std::abs(sample));
        }
        ok &= check(bounded && peak > 1.0e-6, "C8 FDTD strike and release at " + std::to_string(rate));
    }


    const std::array<std::pair<SynthesisParadigm, std::string>, 5> paradigms = {{
        { SynthesisParadigm::Waveguide, "Waveguide" },
        { SynthesisParadigm::Modal,     "Modal (TPT-SVF)" },
        { SynthesisParadigm::FDTD,      "FDTD (Stiff PDE)" },
        { SynthesisParadigm::Hybrid,    "Hybrid (Hammer+String+Board)" },
        { SynthesisParadigm::Commuted,  "Commuted (IR -> Waveguide)" }
    }};

    // 1. Test all 4 paradigms across Bass (A1=33), Mid (A4=69), Treble (C7=96) at 44.1kHz and 48kHz
    for (double fs : { 44100.0, 48000.0 })
    {
        for (const auto& [paradigm, name] : paradigms)
        {
            for (int note : { 33, 69, 96 })
            {
                const auto stats = renderNote(paradigm, note, 0.8, fs, 0.45);
                const auto spec  = computePianoSpec(note, PianoParams{});
                const double pitchRatio = (stats.estF0 > 0.0) ? (stats.estF0 / spec.f0) : 0.0;

                const double minRms = (note >= 96) ? 0.0005 : 0.001;
                ok &= check(stats.allFinite && stats.rms > minRms && stats.peak <= 1.01,
                            name + " MIDI " + std::to_string(note) + " @" + std::to_string(static_cast<int>(fs))
                                + "Hz finite & audible (RMS=" + std::to_string(stats.rms)
                                + ", peak=" + std::to_string(stats.peak) + ")");

                // Pitch check for mid/bass notes (dry string paradigms)
                if (note == 69 && paradigm != SynthesisParadigm::Hybrid)
                {
                    ok &= check(pitchRatio > 0.96 && pitchRatio < 1.04,
                                name + " A4 pitch accuracy (est=" + std::to_string(stats.estF0)
                                    + " Hz vs target=" + std::to_string(spec.f0) + " Hz)");
                }
            }
        }
    }

    // 2. Test Waveguide Thiran Allpass vs Lagrange4 interpolation
    {
        const auto thiranStats = renderNote(SynthesisParadigm::Waveguide, 60, 0.75, 48000.0, 0.4, 10.0, false, WaveguideInterp::ThiranAP);
        ok &= check(thiranStats.allFinite && thiranStats.rms > 0.001,
                    "Waveguide Thiran Allpass interpolation finite & audible");
    }

    // 3. Test Hunt-Crossley nonlinear hammer velocity-dependent brightness:
    //    Fortissimo (vel=0.95) must have higher spectral brightness than Pianissimo (vel=0.15)
    for (const auto& [paradigm, name] : paradigms)
    {
        const auto soft = renderNote(paradigm, 60, 0.15, 48000.0, 0.25);
        const auto loud = renderNote(paradigm, 60, 0.95, 48000.0, 0.25);
        ok &= check(loud.rms > soft.rms && loud.centroid > soft.centroid * 1.02,
                    name + " Hunt-Crossley hammer velocity brightness (soft="
                        + std::to_string(soft.centroid) + ", loud=" + std::to_string(loud.centroid) + ")");
    }

    // 4. Test Damper Note-Off vs Sustain Pedal AND Note Duration (short vs long)
    {
        const auto damped    = renderNote(SynthesisParadigm::Hybrid, 60, 0.8, 48000.0, 0.9, 0.15, false);
        const auto sustained = renderNote(SynthesisParadigm::Hybrid, 60, 0.8, 48000.0, 0.9, 0.15, true);
        ok &= check(sustained.tailRms > damped.tailRms * 3.0,
                    "Sustain pedal holds tail energy vs damped note-off (sustained tailRMS="
                        + std::to_string(sustained.tailRms) + " vs damped tailRMS=" + std::to_string(damped.tailRms) + ")");

        // Treble note (C6 = MIDI 84) held duration test (verifies bridge impedance doesn't kill treble sustain)
        const auto trebleShort = renderNote(SynthesisParadigm::Waveguide, 84, 0.8, 48000.0, 0.9, 0.12, false);
        const auto trebleLong  = renderNote(SynthesisParadigm::Waveguide, 84, 0.8, 48000.0, 0.9, 0.85, false);
        ok &= check(trebleLong.rms > trebleShort.rms && trebleLong.tailRms > trebleShort.tailRms * 5.0,
                    "Waveguide treble C6 respects note duration (long tailRMS="
                        + std::to_string(trebleLong.tailRms) + " vs short tailRMS=" + std::to_string(trebleShort.tailRms) + ")");
    }

    // 5. Polyphonic chord headroom test: 6-note Chopin Eb major chord with sustain stays in linear zone (< 0.85)
    {
        PianoSynth synth;
        synth.prepare(48000.0);
        PianoParams p;
        p.paradigm     = SynthesisParadigm::Hybrid;
        p.sustainPedal = true;
        synth.setParameters(p);

        for (int note : { 39, 51, 55, 58, 63, 75 })
            synth.noteOn(note, 0.85);

        double maxPeak = 0.0;
        for (int i = 0; i < 48000; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            maxPeak = std::max({ maxPeak, static_cast<double>(std::abs(l)), static_cast<double>(std::abs(r)) });
        }
        ok &= check(maxPeak > 0.08 && maxPeak < 0.85,
                    "6-note sustained forte chord stays clean & linear (peak=" + std::to_string(maxPeak) + ")");
    }

    // 6. De-click test: repeated note re-strikes & noteOff damper transitions produce no step clicks
    {
        PianoSynth synth;
        synth.prepare(48000.0);
        PianoParams p;
        p.paradigm = SynthesisParadigm::Hybrid;
        synth.setParameters(p);

        double maxDelta = 0.0;
        double prevL = 0.0, prevR = 0.0;
        for (int i = 0; i < 48000; ++i)
        {
            if (i == 0 || i == 6000 || i == 12000 || i == 18000)
                synth.noteOn(60, 0.8);
            if (i == 4500 || i == 10500 || i == 16500 || i == 24000)
                synth.noteOff(60);

            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            maxDelta = std::max({ maxDelta, std::abs(static_cast<double>(l) - prevL), std::abs(static_cast<double>(r) - prevR) });
            prevL = l;
            prevR = r;
        }
        ok &= check(maxDelta < 0.045,
                    "Repeated note re-strikes & noteOff damper transitions are click-free (maxDelta="
                        + std::to_string(maxDelta) + ")");
    }

    // 7. Extreme stress test: rapid fortissimo chord + extreme stiffness/damping on FDTD
    {
        PianoSynth synth;
        synth.prepare(48000.0);
        PianoParams extreme;
        extreme.paradigm           = SynthesisParadigm::FDTD;
        extreme.hammerStiffness    = 4.0;
        extreme.hammerNonlinearity = 3.8;
        extreme.hammerHysteresis   = 1.5;
        extreme.inharmonicityScale = 5.0;
        extreme.viscoelasticLoss   = 4.0;
        extreme.fdtdOversample2x   = false;
        synth.setParameters(extreme);

        for (int note : { 21, 36, 48, 60, 72, 84, 96, 108 })
            synth.noteOn(note, 1.0);

        bool stable = true;
        for (int i = 0; i < 48000; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r) || std::abs(l) > 1.01f || std::abs(r) > 1.01f)
            {
                stable = false;
                break;
            }
        }
        ok &= check(stable, "FDTD extreme parameter + 8-note fortissimo chord Lyapunov stability");
    }

    std::cout << (ok ? "\nALL PHYSIX DSP TESTS PASSED.\n" : "\nSOME TESTS FAILED.\n");
    return ok ? 0 : 1;
}
