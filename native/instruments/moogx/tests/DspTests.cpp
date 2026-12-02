#include "synth/MoogPresets.h"
#include "synth/MoogSynth.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <cmath>
#include <iostream>
#include <string>
#include <vector>

namespace {

constexpr double kSampleRate = 48000.0;

// Estimate exact fundamental frequency via sub-sample rising zero-crossings over integer cycles
double estimateFrequencyHz(const std::vector<float>& x, double fs, double /*minHz*/, double /*maxHz*/)
{
    double firstCross = -1.0;
    double lastCross = -1.0;
    int crossings = 0;

    for (size_t i = 1; i < x.size(); ++i)
    {
        const double a = static_cast<double>(x[i - 1]);
        const double b = static_cast<double>(x[i]);
        if (a <= 0.0 && b > 0.0)
        {
            const double frac = (b - a > 1.0e-12) ? (-a / (b - a)) : 0.0;
            const double pos = static_cast<double>(i - 1) + frac;
            if (crossings == 0)
                firstCross = pos;
            lastCross = pos;
            ++crossings;
        }
    }

    if (crossings < 2 || lastCross <= firstCross)
        return 0.0;

    const double avgPeriodSamples = (lastCross - firstCross) / static_cast<double>(crossings - 1);
    return fs / avgPeriodSamples;
}

// Compute DFT magnitude at a specific target frequency (Goertzel-like exact probe)
double dftMagnitudeAt(const std::vector<float>& x, double fs, double freqHz)
{
    const size_t n = x.size();
    double re = 0.0, im = 0.0;
    const double w = moogx::dsp::kTwoPi * freqHz / fs;
    for (size_t i = 0; i < n; ++i)
    {
        // Hann window to minimize spectral leakage
        const double win = 0.5 * (1.0 - std::cos(moogx::dsp::kTwoPi * static_cast<double>(i) / static_cast<double>(n - 1)));
        const double v = static_cast<double>(x[i]) * win;
        re += v * std::cos(w * static_cast<double>(i));
        im -= v * std::sin(w * static_cast<double>(i));
    }
    return 2.0 * std::hypot(re, im) / static_cast<double>(n);
}

double computeRms(const std::vector<float>& x)
{
    if (x.empty()) return 0.0;
    double sumSq = 0.0;
    for (float s : x)
        sumSq += static_cast<double>(s) * static_cast<double>(s);
    return std::sqrt(sumSq / static_cast<double>(x.size()));
}

bool checkTest(bool cond, const std::string& name, const std::string& detail = "")
{
    if (cond)
    {
        std::cout << "[PASS] " << name;
        if (!detail.empty()) std::cout << " (" << detail << ")";
        std::cout << "\n";
    }
    else
    {
        std::cerr << "[FAIL] " << name;
        if (!detail.empty()) std::cerr << " (" << detail << ")";
        std::cerr << "\n";
    }
    return cond;
}

} // namespace

int main(int argc, char** argv)
{
    bool allPassed = true;
    const auto& presets = moogx::getFactoryPresets();

    // =========================================================================
    // 1. Finite Output / No NaNs / Non-Silent Audit Across All Factory Presets
    // =========================================================================
    {
        bool finiteOk = true;
        bool audibleOk = true;
        double worstPeak = 0.0;

        for (size_t i = 0; i < presets.size(); ++i)
        {
            moogx::MoogSynth synth;
            synth.prepare(kSampleRate);
            synth.setParams(presets[i].params);

            synth.noteOn(48, 0.85f);
            if (presets[i].params.voiceMode == 1)
            {
                synth.noteOn(55, 0.82f);
                synth.noteOn(60, 0.80f);
            }

            double sumSq = 0.0;
            const int totalSamples = static_cast<int>(kSampleRate * 0.75);
            const int releaseSample = static_cast<int>(kSampleRate * 0.45);
            for (int n = 0; n < totalSamples; ++n)
            {
                if (n == releaseSample)
                    synth.allNotesOff();
                float l = 0.0f, r = 0.0f;
                synth.processSample(l, r);
                if (!std::isfinite(l) || !std::isfinite(r))
                    finiteOk = false;
                worstPeak = std::max(worstPeak, static_cast<double>(std::max(std::fabs(l), std::fabs(r))));
                sumSq += 0.5 * (static_cast<double>(l) * l + static_cast<double>(r) * r);
            }
            const double rms = std::sqrt(sumSq / static_cast<double>(totalSamples));
            if (rms < 0.005)
            {
                audibleOk = false;
                std::cerr << "  Preset silent: " << presets[i].name << " rms=" << rms << "\n";
            }
        }

        allPassed &= checkTest(finiteOk && audibleOk && worstPeak <= 1.05,
                               "All " + std::to_string(presets.size()) + " Factory Presets Finite & Audible",
                               "maxPeak=" + std::to_string(worstPeak));
    }

    // =========================================================================
    // 2. Exact Pitch Tuning Across Octaves (A2=110Hz, A3=220Hz, A4=440Hz)
    // =========================================================================
    {
        moogx::SynthParams p;
        p.osc1Range = 3; // 8'
        p.osc1Wave = 0;  // Clean Triangle
        p.mixOsc1Vol = 0.75f; p.mixOsc1On = true;
        p.mixOsc2On = false;  p.mixOsc3On = false;
        p.mixNoiseOn = false; p.mixOverloadOn = false;
        p.filterCutoff = 16000.0f; p.filterEmphasis = 0.0f; p.filterContour = 0.0f;
        p.aEnvAttack = 0.002f; p.aEnvDecay = 0.1f; p.aEnvSustain = 1.0f;
        p.analogDrift = 0.0f;  p.delayMix = 0.0f; p.reverbMix = 0.0f;

        struct PitchCase { int midi; double expectedHz; const char* name; };
        const PitchCase cases[3] = {
            { 45, 110.0, "A2" },
            { 57, 220.0, "A3" },
            { 69, 440.0, "A4" }
        };

        for (const auto& c : cases)
        {
            moogx::MoogSynth synth;
            synth.prepare(kSampleRate);
            synth.setParams(p);
            synth.noteOn(c.midi, 0.9f);

            // Skip initial 100 ms settling, capture 300 ms steady tone
            const int skip = static_cast<int>(kSampleRate * 0.10);
            const int cap  = static_cast<int>(kSampleRate * 0.30);
            for (int i = 0; i < skip; ++i) { float l, r; synth.processSample(l, r); }

            std::vector<float> buf(static_cast<size_t>(cap));
            for (int i = 0; i < cap; ++i) { float l, r; synth.processSample(l, r); buf[static_cast<size_t>(i)] = l; }

            const double estHz = estimateFrequencyHz(buf, kSampleRate, c.expectedHz * 0.8, c.expectedHz * 1.25);
            const double centsErr = 1200.0 * std::log2(estHz / c.expectedHz);
            allPassed &= checkTest(std::fabs(centsErr) < 1.5,
                                   std::string("Pitch Tuning ") + c.name,
                                   "measured=" + std::to_string(estHz) + " Hz, err=" + std::to_string(centsErr) + " cents");
        }
    }

    // =========================================================================
    // 3. Ladder Filter Cutoff Rolloff & Pure-Sine Self-Oscillation Test
    // =========================================================================
    {
        moogx::SynthParams p;
        p.osc1Range = 3; p.osc1Wave = 2; // 8' Sawtooth (rich harmonics)
        p.mixOsc1Vol = 0.70f; p.mixOsc1On = true;
        p.mixOsc2On = false; p.mixOsc3On = false;
        p.filterEmphasis = 0.0f; p.filterContour = 0.0f;
        p.filterKbd1 = false; p.filterKbd2 = false;
        p.aEnvAttack = 0.002f; p.aEnvSustain = 1.0f;
        p.delayMix = 0.0f; p.reverbMix = 0.0f;

        auto renderSaw = [&](float cutoffHz) {
            moogx::MoogSynth synth;
            synth.prepare(kSampleRate);
            auto lp = p;
            lp.filterCutoff = cutoffHz;
            synth.setParams(lp);
            synth.noteOn(57, 0.9f); // A3 = 220 Hz
            std::vector<float> buf(static_cast<size_t>(kSampleRate * 0.25));
            for (int i = 0; i < static_cast<int>(kSampleRate * 0.05); ++i) { float l, r; synth.processSample(l, r); }
            for (auto& s : buf) { float l, r; synth.processSample(l, r); s = l; }
            return buf;
        };

        const auto bright = renderSaw(12000.0f);
        const auto dark   = renderSaw(160.0f);
        // Probe 5th harmonic (1100 Hz) attenuation through 24 dB/oct ladder!
        const double h5Bright = dftMagnitudeAt(bright, kSampleRate, 1100.0);
        const double h5Dark   = dftMagnitudeAt(dark,   kSampleRate, 1100.0);
        const double attenDb  = 20.0 * std::log10((h5Dark + 1.0e-12) / (h5Bright + 1.0e-12));

        allPassed &= checkTest(attenDb < -36.0,
                               "24 dB/oct Ladder Filter Rolloff (1100 Hz at fc=160 Hz)",
                               "attenuation=" + std::to_string(attenDb) + " dB");

        // Self-oscillation test: ALL mixer channels OFF, high emphasis = 0.96, cutoff = 440 Hz
        moogx::SynthParams selfP;
        selfP.mixOsc1On = false; selfP.mixOsc2On = false; selfP.mixOsc3On = false;
        selfP.mixNoiseOn = false; selfP.mixOverloadOn = false;
        selfP.filterCutoff = 440.0f;
        selfP.filterEmphasis = 0.965f;
        selfP.filterContour = 0.0f;
        selfP.filterKbd1 = true; selfP.filterKbd2 = true; // 1:1 tracking (A4=69 => 440 Hz)
        selfP.aEnvAttack = 0.002f; selfP.aEnvSustain = 1.0f;
        selfP.delayMix = 0.0f; selfP.reverbMix = 0.0f;

        moogx::MoogSynth selfSynth;
        selfSynth.prepare(kSampleRate);
        selfSynth.setParams(selfP);
        selfSynth.noteOn(69, 1.0f); // Open VCA at A4

        // Allow 0.25 s for thermal seed to bloom into clean steady-state oscillation
        for (int i = 0; i < static_cast<int>(kSampleRate * 0.25); ++i) { float l, r; selfSynth.processSample(l, r); }
        std::vector<float> oscBuf(static_cast<size_t>(kSampleRate * 0.30));
        for (auto& s : oscBuf) { float l, r; selfSynth.processSample(l, r); s = l; }

        const double selfRms = computeRms(oscBuf);
        const double selfHz  = estimateFrequencyHz(oscBuf, kSampleRate, 320.0, 560.0);
        const double selfCents = 1200.0 * std::log2(selfHz / 440.0);
        const double fundMag = dftMagnitudeAt(oscBuf, kSampleRate, selfHz);
        const double h3Mag   = dftMagnitudeAt(oscBuf, kSampleRate, selfHz * 3.0);
        const double purityDb = 20.0 * std::log10((h3Mag + 1.0e-12) / (fundMag + 1.0e-12));

        allPassed &= checkTest(selfRms > 0.08 && std::fabs(selfCents) < 15.0 && purityDb < -18.0,
                               "Ladder Filter Pure-Sine Self-Oscillation (Mixer Muted)",
                               "rms=" + std::to_string(selfRms)
                                   + ", freq=" + std::to_string(selfHz) + " Hz"
                                   + ", H3/H1=" + std::to_string(purityDb) + " dB");
    }

    // =========================================================================
    // 4. CP3 Mixer + Headphone Overload Feedback Harmonic Enrichment Test
    // =========================================================================
    {
        moogx::SynthParams base;
        base.osc1Range = 3; base.osc1Wave = 0; // Pure Triangle (minimal even harmonics)
        base.mixOsc1Vol = 0.60f; base.mixOsc1On = true;
        base.mixOsc2On = false; base.mixOsc3On = false;
        base.filterCutoff = 12000.0f; base.filterEmphasis = 0.0f; base.filterContour = 0.0f;
        base.aEnvAttack = 0.002f; base.aEnvSustain = 1.0f;
        base.analogDrift = 0.0f; base.delayMix = 0.0f; base.reverbMix = 0.0f;

        auto renderOverload = [&](bool ovldOn, float ovldVol) {
            moogx::MoogSynth synth;
            synth.prepare(kSampleRate);
            auto lp = base;
            lp.mixOverloadOn = ovldOn;
            lp.mixOverloadVol = ovldVol;
            synth.setParams(lp);
            synth.noteOn(57, 0.9f); // A3 = 220 Hz
            for (int i = 0; i < static_cast<int>(kSampleRate * 0.08); ++i) { float l, r; synth.processSample(l, r); }
            std::vector<float> buf(static_cast<size_t>(kSampleRate * 0.25));
            for (auto& s : buf) { float l, r; synth.processSample(l, r); s = l; }
            return buf;
        };

        const auto cleanBuf = renderOverload(false, 0.0f);
        const auto hotBuf   = renderOverload(true,  0.90f);

        // Measure 2nd + 3rd harmonic ratio (440 Hz & 660 Hz relative to 220 Hz)
        const double cleanH1 = dftMagnitudeAt(cleanBuf, kSampleRate, 220.0);
        const double cleanHarm = dftMagnitudeAt(cleanBuf, kSampleRate, 440.0) + dftMagnitudeAt(cleanBuf, kSampleRate, 660.0);
        const double hotH1   = dftMagnitudeAt(hotBuf, kSampleRate, 220.0);
        const double hotHarm = dftMagnitudeAt(hotBuf, kSampleRate, 440.0) + dftMagnitudeAt(hotBuf, kSampleRate, 660.0);

        const double cleanRatio = cleanHarm / (cleanH1 + 1.0e-9);
        const double hotRatio   = hotHarm   / (hotH1 + 1.0e-9);

        allPassed &= checkTest(hotRatio > cleanRatio * 2.5,
                               "CP3 Mixer + Overload Feedback Harmonic Enrichment",
                               "cleanHarmRatio=" + std::to_string(cleanRatio)
                                   + ", overloadHarmRatio=" + std::to_string(hotRatio));
    }

    // =========================================================================
    // 5. Osc 3 Audio-Rate Filter FM Sideband Generation Test
    // =========================================================================
    {
        moogx::SynthParams fm;
        fm.osc1Range = 3; fm.osc1Wave = 0; // 8' Triangle carrier (220 Hz at A3)
        fm.osc3Range = 4; fm.osc3Wave = 0; fm.osc3Freq = 5.0f; fm.osc3KbdCtrl = true; // 4' +5st (~587.33 Hz modulator)
        fm.mixOsc1Vol = 0.78f; fm.mixOsc1On = true;
        fm.mixOsc2On = false;  fm.mixOsc3On = false; // Osc 3 muted in mixer; modulates Filter ONLY!
        fm.modMix = 0.0f;      fm.modWheel = 0.78f;
        fm.oscModOn = false;
        fm.filterCutoff = 760.0f; fm.filterEmphasis = 0.78f; fm.filterContour = 0.0f;
        fm.filterKbd1 = false; fm.filterKbd2 = false;
        fm.aEnvAttack = 0.002f; fm.aEnvSustain = 1.0f;
        fm.analogDrift = 0.0f; fm.delayMix = 0.0f; fm.reverbMix = 0.0f;

        auto renderFm = [&](bool filterModOn) {
            moogx::MoogSynth synth;
            synth.prepare(kSampleRate);
            auto lp = fm;
            lp.filterModOn = filterModOn;
            synth.setParams(lp);
            synth.noteOn(57, 0.9f); // Carrier 220 Hz, Mod 587.33 Hz -> non-harmonic FM sidebands at 367.3 Hz, 807.3 Hz, 1394.7 Hz!
            for (int i = 0; i < static_cast<int>(kSampleRate * 0.08); ++i) { float l, r; synth.processSample(l, r); }
            std::vector<float> buf(static_cast<size_t>(kSampleRate * 0.25));
            for (auto& s : buf) { float l, r; synth.processSample(l, r); s = l; }
            return buf;
        };

        const auto dryFm = renderFm(false);
        const auto wetFm = renderFm(true);

        const double modHz = 440.0 * std::pow(2.0, 5.0 / 12.0); // ~587.33 Hz
        const double drySide = dftMagnitudeAt(dryFm, kSampleRate, modHz - 220.0)
                             + dftMagnitudeAt(dryFm, kSampleRate, modHz + 220.0)
                             + dftMagnitudeAt(dryFm, kSampleRate, 2.0 * modHz + 220.0);
        const double wetSide = dftMagnitudeAt(wetFm, kSampleRate, modHz - 220.0)
                             + dftMagnitudeAt(wetFm, kSampleRate, modHz + 220.0)
                             + dftMagnitudeAt(wetFm, kSampleRate, 2.0 * modHz + 220.0);

        allPassed &= checkTest(wetSide > drySide * 10.0 && wetSide > 0.015,
                               "Osc 3 Audio-Rate Filter FM Sidebands",
                               "drySide=" + std::to_string(drySide) + ", fmSide=" + std::to_string(wetSide));
    }

    // =========================================================================
    // 6. Render Musical Multi-Preset Demo WAV (48 kHz, 24-bit Stereo)
    // =========================================================================
    const juce::File outWav = (argc > 1)
                                  ? juce::File(argv[1])
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("moogx_demo.wav");

    struct NoteEv { double startBeat; double durBeat; int note; float vel; };
    struct Section { int presetIdx; double bpm; double totalBeats; std::vector<NoteEv> notes; bool sweepFilter; };

    const std::vector<Section> demoSong = {
        // Section 1: 04 Flashlight Rubber Bass — iconic bouncing P-Funk synth bass
        { 3, 112.0, 8.0, {
            { 0.0,  0.45, 36, 0.92f }, { 0.75, 0.35, 36, 0.85f }, { 1.5,  0.40, 43, 0.90f }, { 2.0,  0.45, 46, 0.92f },
            { 2.75, 0.45, 48, 0.95f }, { 3.5,  0.35, 46, 0.82f },
            { 4.0,  0.45, 36, 0.95f }, { 4.75, 0.35, 39, 0.85f }, { 5.25, 0.35, 41, 0.88f }, { 5.75, 0.45, 43, 0.92f },
            { 6.5,  0.40, 46, 0.90f }, { 7.0,  0.75, 48, 0.95f }
        }, false },

        // Section 2: 01 Lucky Man Lead — soaring gliding progressive rock solo
        { 0, 108.0, 8.0, {
            { 0.0, 1.50, 62, 0.88f }, { 1.45, 0.75, 67, 0.90f }, { 2.15, 1.60, 69, 0.92f },
            { 3.70, 0.60, 74, 0.95f }, { 4.25, 1.40, 71, 0.90f }, { 5.60, 0.80, 69, 0.86f },
            { 6.35, 1.45, 67, 0.90f }
        }, false },

        // Section 3: 05 CP3 Overload Growl — gnarly overdriven bassline with live ladder sweep!
        { 4, 118.0, 8.0, {
            { 0.0, 0.90, 33, 0.95f }, { 1.0, 0.90, 33, 0.90f }, { 2.0, 0.45, 36, 0.92f }, { 2.5, 0.45, 38, 0.92f },
            { 3.0, 0.90, 40, 0.95f }, { 4.0, 0.90, 33, 0.95f }, { 5.0, 0.45, 45, 0.95f }, { 5.5, 0.45, 43, 0.90f },
            { 6.0, 0.90, 40, 0.92f }, { 7.0, 0.85, 38, 0.90f }
        }, true },

        // Section 4: 09 Filter FM Bell — sparkling audio-rate Osc3 Filter FM chimes
        { 8, 120.0, 6.0, {
            { 0.0, 0.90, 60, 0.88f }, { 0.75, 0.90, 64, 0.85f }, { 1.5, 0.90, 67, 0.90f },
            { 2.25, 0.90, 72, 0.92f }, { 3.0, 1.20, 71, 0.88f }, { 4.25, 1.40, 67, 0.86f }
        }, false },

        // Section 5: 16 Velvet Poly Pad — lush 4-voice polyphonic Minimoog chord progression
        { 15, 96.0, 8.0, {
            { 0.0, 3.6, 48, 0.82f }, { 0.0, 3.6, 55, 0.80f }, { 0.0, 3.6, 60, 0.84f }, { 0.0, 3.6, 64, 0.82f },
            { 4.0, 3.6, 45, 0.82f }, { 4.0, 3.6, 52, 0.80f }, { 4.0, 3.6, 57, 0.84f }, { 4.0, 3.6, 60, 0.82f }
        }, true }
    };

    std::vector<float> demoL;
    std::vector<float> demoR;
    demoL.reserve(static_cast<size_t>(kSampleRate * 25.0));
    demoR.reserve(static_cast<size_t>(kSampleRate * 25.0));

    for (const auto& sec : demoSong)
    {
        moogx::MoogSynth synth;
        synth.prepare(kSampleRate);
        auto secParams = presets[static_cast<size_t>(sec.presetIdx)].params;
        const float baseCut = secParams.filterCutoff;
        synth.setParams(secParams);

        const double secPerBeat = 60.0 / sec.bpm;
        const int totalSecSamples = static_cast<int>((sec.totalBeats * secPerBeat + 0.65) * kSampleRate);

        struct TimedEvt { int sample; bool on; int note; float vel; };
        std::vector<TimedEvt> evts;
        for (const auto& n : sec.notes)
        {
            evts.push_back({ static_cast<int>(n.startBeat * secPerBeat * kSampleRate), true, n.note, n.vel });
            evts.push_back({ static_cast<int>((n.startBeat + n.durBeat) * secPerBeat * kSampleRate), false, n.note, 0.0f });
        }
        std::sort(evts.begin(), evts.end(), [](const TimedEvt& a, const TimedEvt& b) {
            if (a.sample != b.sample) return a.sample < b.sample;
            return !a.on && b.on; // Note-offs before note-ons at exact boundary
        });

        size_t evtIdx = 0;
        for (int i = 0; i < totalSecSamples; ++i)
        {
            while (evtIdx < evts.size() && evts[evtIdx].sample <= i)
            {
                if (evts[evtIdx].on) synth.noteOn(evts[evtIdx].note, evts[evtIdx].vel);
                else                 synth.noteOff(evts[evtIdx].note);
                ++evtIdx;
            }

            if (sec.sweepFilter && (i % 64 == 0))
            {
                const double prog = static_cast<double>(i) / static_cast<double>(totalSecSamples);
                const double sweep = 0.5 - 0.5 * std::cos(moogx::dsp::kTwoPi * prog);
                secParams.filterCutoff = static_cast<float>(baseCut * std::pow(2.0, sweep * 2.4));
                synth.setParams(secParams);
            }

            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            demoL.push_back(l);
            demoR.push_back(r);
        }
    }

    // Write 48 kHz 24-bit stereo WAV
    juce::AudioBuffer<float> wavBuf(2, static_cast<int>(demoL.size()));
    std::copy(demoL.begin(), demoL.end(), wavBuf.getWritePointer(0));
    std::copy(demoR.begin(), demoR.end(), wavBuf.getWritePointer(1));

    outWav.deleteFile();
    juce::WavAudioFormat wavFormat;
    bool wavOk = false;
    if (auto stream = outWav.createOutputStream())
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wavFormat.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
        {
            stream.release();
            wavOk = writer->writeFromAudioSampleBuffer(wavBuf, 0, wavBuf.getNumSamples());
        }
    }

    const double demoSec = static_cast<double>(demoL.size()) / kSampleRate;
    allPassed &= checkTest(wavOk && demoSec > 15.0,
                           "Multi-Preset Demo WAV Render",
                           outWav.getFullPathName().toStdString() + " (" + std::to_string(demoSec) + "s)");

    return allPassed ? 0 : 1;
}
