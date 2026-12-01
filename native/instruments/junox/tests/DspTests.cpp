#include "dsp/JunoChorus.h"
#include "dsp/JunoDco.h"
#include "dsp/JunoEnv.h"
#include "dsp/JunoHpf.h"
#include "dsp/JunoLfo.h"
#include "dsp/JunoVcf.h"
#include "synth/JunoPresets.h"
#include "synth/JunoSynth.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <cmath>
#include <iostream>
#include <vector>

using namespace junox;
using namespace junox::dsp;

namespace
{

int gFailures = 0;

void check(bool cond, const std::string& msg)
{
    if (cond)
    {
        std::cout << "  [PASS] " << msg << "\n";
    }
    else
    {
        std::cerr << "  [FAIL] " << msg << "\n";
        ++gFailures;
    }
}

// Goertzel DFT magnitude at exact target frequency
double measureToneMagnitude(const std::vector<float>& buf, double sampleRate, double targetHz)
{
    const size_t N = buf.size();
    double re = 0.0, im = 0.0;
    const double w = kTwoPi * targetHz / sampleRate;
    for (size_t n = 0; n < N; ++n)
    {
        // Hann window for clean spectral estimation
        const double win = 0.5 * (1.0 - std::cos(kTwoPi * static_cast<double>(n) / static_cast<double>(N - 1)));
        const double s = static_cast<double>(buf[n]) * win;
        re += s * std::cos(w * static_cast<double>(n));
        im -= s * std::sin(w * static_cast<double>(n));
    }
    return 2.0 * std::sqrt(re * re + im * im) / (static_cast<double>(N) * 0.5);
}

// Find dominant frequency via zero-crossing / autocorrelation-free dense DFT peak around expected band
double findDominantFreqHz(const std::vector<float>& buf, double sampleRate, double minHz, double maxHz, double stepHz = 0.5)
{
    double bestHz = minHz;
    double bestMag = -1.0;
    for (double f = minHz; f <= maxHz; f += stepHz)
    {
        const double m = measureToneMagnitude(buf, sampleRate, f);
        if (m > bestMag)
        {
            bestMag = m;
            bestHz = f;
        }
    }
    return bestHz;
}

double computeRms(const std::vector<float>& buf)
{
    double sum = 0.0;
    for (float x : buf)
        sum += static_cast<double>(x) * static_cast<double>(x);
    return std::sqrt(sum / std::max<size_t>(1, buf.size()));
}

void testDco()
{
    std::cout << "\n=== Test 1: DCO Pitch Accuracy, PWM, and Phase-Locked Sub ===\n";
    constexpr double fs = 48000.0;
    JunoDco dco;
    dco.prepare(fs, 0x12345ULL);

    // Sawtooth @ 440 Hz
    std::vector<float> buf(4800);
    JunoDco::Params p;
    p.frequencyHz = 440.0;
    p.sawEnabled = true;
    p.pulseEnabled = false;
    p.subLevel = 0.0;
    for (auto& s : buf)
        s = dco.process(p);

    const double detectedHz = findDominantFreqHz(buf, fs, 430.0, 450.0, 0.25);
    const double fundamentalMag = measureToneMagnitude(buf, fs, 440.0);
    const double secondHarmMag = measureToneMagnitude(buf, fs, 880.0);
    check(std::abs(detectedHz - 440.0) <= 0.5,
          "DCO sawtooth fundamental tracks 440.0 Hz (measured " + std::to_string(detectedHz) + " Hz)");
    check(fundamentalMag > 0.25 && secondHarmMag > 0.10,
          "DCO sawtooth has rich fundamental & 2nd harmonic");

    // Sub-oscillator strictly at f0 / 2 = 220 Hz
    p.sawEnabled = false;
    p.subLevel = 1.0;
    for (auto& s : buf)
        s = dco.process(p);

    const double subHz = findDominantFreqHz(buf, fs, 210.0, 230.0, 0.25);
    check(std::abs(subHz - 220.0) <= 0.5,
          "DCO phase-locked sub-oscillator tracks exact f0/2 = 220.0 Hz (measured " + std::to_string(subHz) + " Hz)");

    // Narrow PWM still produces audible signal (authentic Juno-60 ~4.5% minimum duty cycle)
    p.subLevel = 0.0;
    p.pulseEnabled = true;
    p.pulseWidth = 0.045;
    for (auto& s : buf)
        s = dco.process(p);
    check(computeRms(buf) > 0.15, "DCO narrow PWM (4.5%) remains audible and crisp");
}

void testHpf()
{
    std::cout << "\n=== Test 2: HPF 4-Position Response (including Juno-60 Position 0 Bass Boost!) ===\n";
    constexpr double fs = 48000.0;

    auto measureGainDb = [&](int mode, double freqHz) {
        JunoHpf hpf;
        hpf.prepare(fs);
        hpf.setMode(mode, true);

        const int warmup = 4000;
        const int measure = 8000;
        double sumSq = 0.0;
        for (int i = 0; i < warmup + measure; ++i)
        {
            const float x = static_cast<float>(std::sin(kTwoPi * freqHz * i / fs));
            const float y = hpf.process(x);
            if (i >= warmup)
                sumSq += static_cast<double>(y) * static_cast<double>(y);
        }
        const double rmsOut = std::sqrt(sumSq / measure);
        const double rmsIn = std::sqrt(0.5);
        return 20.0 * std::log10(std::max(1e-9, rmsOut / rmsIn));
    };

    const double m0_95 = measureGainDb(0, 95.0);
    const double m0_1k = measureGainDb(0, 1000.0);
    const double m1_95 = measureGainDb(1, 95.0);
    const double m2_95 = measureGainDb(2, 95.0);
    const double m3_95 = measureGainDb(3, 95.0);

    check((m0_95 - m0_1k) > 3.8,
          "HPF Pos 0 delivers authentic Juno-60 Bass Boost at 95 Hz (+" + std::to_string(m0_95 - m0_1k) + " dB vs 1kHz)");
    check(std::abs(m1_95) < 0.4,
          "HPF Pos 1 is flat at 95 Hz (" + std::to_string(m1_95) + " dB)");
    check(m2_95 < -5.0 && m2_95 > -12.0,
          "HPF Pos 2 (~225 Hz) attenuates 95 Hz (" + std::to_string(m2_95) + " dB)");
    check(m3_95 < -14.0,
          "HPF Pos 3 (~720 Hz) strongly attenuates 95 Hz (" + std::to_string(m3_95) + " dB)");
}

void testVcf()
{
    std::cout << "\n=== Test 3: IR3109 4-Pole ZDF VCF Slope, Stability & 1V/oct Self-Oscillation ===\n";
    constexpr double fs = 48000.0;
    JunoVcf vcf;
    vcf.prepare(fs);

    auto measureFilterGainDb = [&](double cutoffHz, double res, double testHz) {
        vcf.reset();
        const int warmup = 4000;
        const int measure = 6000;
        double sumSq = 0.0;
        for (int i = 0; i < warmup + measure; ++i)
        {
            const float x = 0.15f * static_cast<float>(std::sin(kTwoPi * testHz * i / fs));
            const float y = vcf.process(x, cutoffHz, res);
            if (i >= warmup)
                sumSq += static_cast<double>(y) * static_cast<double>(y);
        }
        const double rmsOut = std::sqrt(sumSq / measure);
        const double rmsIn = 0.15 * std::sqrt(0.5);
        return 20.0 * std::log10(std::max(1e-9, rmsOut / rmsIn));
    };

    const double passDb = measureFilterGainDb(1000.0, 0.0, 200.0);
    const double stop1Oct = measureFilterGainDb(1000.0, 0.0, 2000.0);
    const double stop2Oct = measureFilterGainDb(1000.0, 0.0, 4000.0);
    const double slopePerOct = stop1Oct - stop2Oct;
    check(slopePerOct > 20.0 && slopePerOct < 26.5,
          "IR3109 exhibits true 4-pole ~24 dB/oct rolloff (measured " + std::to_string(slopePerOct) + " dB/oct)");
    check(std::abs(passDb) < 1.0,
          "IR3109 passband unity gain accurate (" + std::to_string(passDb) + " dB)");

    // Pure Self-Oscillation with ZERO input signal at 440 Hz and 880 Hz
    auto measureSelfOsc = [&](double targetHz) {
        vcf.reset();
        // Let self-oscillation bloom from internal thermal noise
        for (int i = 0; i < 16000; ++i)
            (void) vcf.process(0.0f, targetHz, 0.96);

        std::vector<float> buf(8192);
        for (auto& s : buf)
            s = vcf.process(0.0f, targetHz, 0.96);

        return std::pair<double, double>{
            computeRms(buf),
            findDominantFreqHz(buf, fs, targetHz * 0.90, targetHz * 1.10, 0.5)
        };
    };

    const auto [rms440, osc440] = measureSelfOsc(440.0);
    const auto [rms880, osc880] = measureSelfOsc(880.0);
    check(rms440 > 0.08 && std::abs(osc440 - 440.0) < 8.0,
          "IR3109 self-oscillates cleanly at 440 Hz with zero DCO input (RMS=" + std::to_string(rms440) +
              ", freq=" + std::to_string(osc440) + " Hz)");
    check(rms880 > 0.08 && std::abs(osc880 - 880.0) < 16.0,
          "IR3109 self-oscillation tracks 1V/oct up to 880 Hz (freq=" + std::to_string(osc880) + " Hz)");

    // Extreme Modulation Stress Test (NaN/Inf/Blowup guard)
    vcf.reset();
    bool allFinite = true;
    float maxAbs = 0.0f;
    for (int i = 0; i < 24000; ++i)
    {
        const double fc = 10.0 + 21000.0 * 0.5 * (1.0 + std::sin(i * 0.02));
        const float y = vcf.process((i % 2 == 0) ? 1.5f : -1.5f, fc, 1.0);
        if (!std::isfinite(y))
            allFinite = false;
        maxAbs = std::max(maxAbs, std::abs(y));
    }
    check(allFinite && maxAbs < 10.0f,
          "IR3109 remains unconditionally finite & bounded under extreme sweep stress (peak=" + std::to_string(maxAbs) + ")");
}

void testEnv()
{
    std::cout << "\n=== Test 4: IR3R01 Exponential RC ADSR Envelope ===\n";
    constexpr double fs = 48000.0;
    JunoEnv env;
    env.prepare(fs);

    env.noteOn();
    int samplesToPeak = 0;
    while (env.getStage() == JunoEnv::Stage::Attack && samplesToPeak < 48000)
    {
        env.process(0.0, 0.3, 0.5, 0.3);
        ++samplesToPeak;
    }
    const double fastAttackMs = 1000.0 * samplesToPeak / fs;
    check(fastAttackMs < 3.0, "Fastest IR3R01 attack is snappy (< 3 ms, measured " + std::to_string(fastAttackMs) + " ms)");

    // Let decay settle toward sustain = 0.5
    double val = 0.0;
    for (int i = 0; i < 24000; ++i)
        val = env.process(0.0, 0.3, 0.5, 0.3);
    check(std::abs(val - 0.5) < 0.01, "Decay settles cleanly onto sustain level 0.50 (measured " + std::to_string(val) + ")");

    // Release back to idle
    env.noteOff();
    for (int i = 0; i < 48000; ++i)
        val = env.process(0.0, 0.3, 0.5, 0.3);
    check(!env.isActive() && val < 1e-4, "Release returns smoothly to idle");
}

void testChorus()
{
    std::cout << "\n=== Test 5: MN3009 Dual-BBD Stereo Chorus ===\n";
    constexpr double fs = 48000.0;
    JunoChorus ch;
    ch.prepare(fs);

    auto measureStereoDiff = [&](JunoChorus::Mode m) {
        ch.reset();
        ch.setMode(m, true);
        double diffSq = 0.0;
        double sumSq = 0.0;
        const int N = 48000; // 1 second
        for (int i = 0; i < N; ++i)
        {
            // Rich harmonic input (saw-like sum)
            const float in = 0.4f * static_cast<float>(std::sin(kTwoPi * 220.0 * i / fs)
                                                     + 0.5 * std::sin(kTwoPi * 440.0 * i / fs)
                                                     + 0.33 * std::sin(kTwoPi * 660.0 * i / fs));
            float l = 0.0f, r = 0.0f;
            ch.processSample(in, l, r, 0.0f);
            if (i > 4000)
            {
                diffSq += static_cast<double>(l - r) * static_cast<double>(l - r);
                sumSq += static_cast<double>(l + r) * static_cast<double>(l + r);
            }
        }
        return std::sqrt(diffSq / std::max(1e-9, sumSq));
    };

    const double widthOff = measureStereoDiff(JunoChorus::Mode::Off);
    const double width1 = measureStereoDiff(JunoChorus::Mode::Chorus1);
    const double width2 = measureStereoDiff(JunoChorus::Mode::Chorus2);
    const double width12 = measureStereoDiff(JunoChorus::Mode::Chorus12);

    check(widthOff < 1e-5, "Chorus OFF outputs pure centered mono (L == R)");
    check(width1 > 0.12, "Chorus I produces authentic wide anti-phase stereo spread (side/mid=" + std::to_string(width1) + ")");
    check(width2 > 0.12, "Chorus II produces authentic wide stereo spread (side/mid=" + std::to_string(width2) + ")");
    check(width12 > 0.10, "Chorus I+II hidden rotary mode produces rich stereo modulation (side/mid=" + std::to_string(width12) + ")");
}

void testFullSynthAndPresets()
{
    std::cout << "\n=== Test 6: Full 6-Voice Synth, Arpeggiator & All 16 Factory Presets ===\n";
    constexpr double fs = 48000.0;
    JunoSynth synth;
    synth.prepare(fs);

    const auto& presets = getFactoryPresets();
    bool allPresetsHealthy = true;
    for (const auto& preset : presets)
    {
        synth.reset();
        synth.setParameters(preset.params);
        synth.handleNoteOn(48, 0.85f);
        synth.handleNoteOn(55, 0.85f);
        synth.handleNoteOn(60, 0.85f);
        synth.handleNoteOn(64, 0.85f);

        float maxAbs = 0.0f;
        double sumSq = 0.0;
        bool finite = true;
        const int N = 16000;
        for (int i = 0; i < N; ++i)
        {
            if (i == 10000)
            {
                synth.handleNoteOff(48);
                synth.handleNoteOff(55);
                synth.handleNoteOff(60);
                synth.handleNoteOff(64);
            }
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                finite = false;
            maxAbs = std::max({ maxAbs, std::abs(l), std::abs(r) });
            sumSq += 0.5 * (l * l + r * r);
        }
        const double rms = std::sqrt(sumSq / N);
        if (!finite || rms < 0.015 || maxAbs > 1.5f)
        {
            std::cerr << "    Preset issue: " << preset.bankCode << " " << preset.name
                      << " finite=" << finite << " rms=" << rms << " peak=" << maxAbs << "\n";
            allPresetsHealthy = false;
        }
    }
    check(allPresetsHealthy, "All 16 factory presets render cleanly with musical RMS, zero NaN/Inf, and safe headroom");

    // Verify Arpeggiator UP & HOLD
    synth.reset();
    auto arpParams = presets[4].params; // Synthwave Pluck
    arpParams.arpOn = true;
    arpParams.arpHold = true;
    arpParams.arpMode = 0;
    arpParams.arpRange = 1;
    arpParams.arpRate = 0.55f;
    synth.setParameters(arpParams);
    synth.handleNoteOn(48, 0.9f);
    synth.handleNoteOn(55, 0.9f);
    synth.handleNoteOn(60, 0.9f);
    // Release keys immediately — HOLD must keep arpeggio playing!
    synth.handleNoteOff(48);
    synth.handleNoteOff(55);
    synth.handleNoteOff(60);

    double lateRms = 0.0;
    for (int i = 0; i < 48000; ++i)
    {
        float l = 0.0f, r = 0.0f;
        synth.processSample(l, r);
        if (i >= 24000)
            lateRms += 0.5 * (l * l + r * r);
    }
    lateRms = std::sqrt(lateRms / 24000.0);
    check(lateRms > 0.012, "Arpeggiator with HOLD latch continues cycling cleanly after key release (RMS=" + std::to_string(lateRms) + ")");
}

void testDistortionAndClipping()
{
    std::cout << "\n=== Test 7: Distortion, THD, DC Offset & Zero-Clipping Audit ===\n";
    constexpr double fs = 48000.0;
    JunoSynth synth;
    synth.prepare(fs);

    const auto& presets = getFactoryPresets();

    // 1. Default 6-note chord on Warm Juno Strings must sit cleanly in linear headroom (no limiting!)
    {
        synth.reset();
        synth.setParameters(presets[0].params);
        for (int n : { 45, 52, 57, 60, 64, 71 })
            synth.handleNoteOn(n, 1.0f);

        float peak = 0.0f;
        double dcSum = 0.0;
        const int N = 48000;
        for (int i = 0; i < N; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            peak = std::max({ peak, std::abs(l), std::abs(r) });
            dcSum += 0.5 * (l + r);
        }
        const double dcOffset = std::abs(dcSum / N);
        check(peak > 0.25f && peak < 0.85f,
              "6-note Warm Juno Strings chord sits cleanly in linear headroom (peak=" + std::to_string(peak) + ")");
        check(dcOffset < 0.002,
              "6-note chord has negligible DC offset (" + std::to_string(dcOffset) + ")");
    }

    // 2. All 16 presets at MAX Master Volume (1.0) with 6-note chord: ZERO samples >= 0.99
    {
        float worstPeak = 0.0f;
        int clippedSamples = 0;
        for (const auto& preset : presets)
        {
            synth.reset();
            auto p = preset.params;
            p.masterVol = 1.0f;
            synth.setParameters(p);
            for (int n : { 36, 43, 48, 52, 55, 60 })
                synth.handleNoteOn(n, 1.0f);

            for (int i = 0; i < 24000; ++i)
            {
                float l = 0.0f, r = 0.0f;
                synth.processSample(l, r);
                worstPeak = std::max({ worstPeak, std::abs(l), std::abs(r) });
                if (std::abs(l) >= 0.99f || std::abs(r) >= 0.99f)
                    ++clippedSamples;
            }
        }
        check(clippedSamples == 0 && worstPeak <= 0.985f,
              "All 16 presets at MAX volume + 6-note chords have ZERO digital clipping (worstPeak=" +
                  std::to_string(worstPeak) + ", clipped=" + std::to_string(clippedSamples) + ")");
    }

    // 3. Extreme torture test: All DCOs ON + Sub 100% + Noise 100% + HPF 0 Boost + VCA +10dB + Vol 100% + 6-note chord
    {
        synth.reset();
        JunoParamValues torture;
        torture.dcoSawOn = true;
        torture.dcoPulseOn = true;
        torture.dcoSubLevel = 1.0f;
        torture.dcoNoiseLevel = 1.0f;
        torture.hpfFreq = 0;
        torture.vcfFreq = 0.72f;
        torture.vcfRes = 0.85f;
        torture.vcaLevel = 1.0f;
        torture.chorusMode = 2;
        torture.masterVol = 1.0f;
        synth.setParameters(torture);
        for (int n : { 36, 40, 43, 48, 52, 55 })
            synth.handleNoteOn(n, 1.0f);

        float peak = 0.0f;
        int clipped = 0;
        bool finite = true;
        for (int i = 0; i < 32000; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            if (!std::isfinite(l) || !std::isfinite(r))
                finite = false;
            peak = std::max({ peak, std::abs(l), std::abs(r) });
            if (std::abs(l) >= 0.99f || std::abs(r) >= 0.99f)
                ++clipped;
        }
        check(finite && clipped == 0 && peak <= 0.985f,
              "Extreme worst-case overdrive torture test stays strictly < 0.985 with ZERO clipping (peak=" +
                  std::to_string(peak) + ")");
    }

    // 4. Cleanliness / Low-THD Verification on self-oscillating IR3109 sine flute (Chorus OFF)
    {
        synth.reset();
        auto p = presets[11].params; // 24 IR3109 Sine Flute
        p.dcoNoiseLevel = 0.0f;
        p.vcfLfo = 0.0f;
        p.chorusMode = 0;
        p.analogAge = 0.0f;
        synth.setParameters(p);
        synth.handleNoteOn(60, 1.0f); // C4 ~261.6 Hz

        // Let attack settle
        for (int i = 0; i < 24000; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
        }

        std::vector<float> buf(8192);
        for (auto& s : buf)
        {
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            s = l;
        }

        const double f0 = findDominantFreqHz(buf, fs, 245.0, 275.0, 0.25);
        const double h1 = measureToneMagnitude(buf, fs, f0);
        const double h2 = measureToneMagnitude(buf, fs, 2.0 * f0);
        const double h3 = measureToneMagnitude(buf, fs, 3.0 * f0);
        const double h4 = measureToneMagnitude(buf, fs, 4.0 * f0);
        const double h5 = measureToneMagnitude(buf, fs, 5.0 * f0);
        const double thdPct = 100.0 * std::sqrt(h2 * h2 + h3 * h3 + h4 * h4 + h5 * h5) / std::max(1e-9, h1);
        check(thdPct < 2.5,
              "IR3109 clean sine flute THD is velvety low (" + std::to_string(thdPct) + "% @ " + std::to_string(f0) + " Hz)");
    }
}

void renderShowcaseWav(const juce::File& outputFile)
{
    std::cout << "\n=== Rendering Musical Juno-60 Showcase WAV ===\n";
    constexpr double fs = 48000.0;
    constexpr double totalSec = 10.0;
    const int totalSamples = static_cast<int>(fs * totalSec);

    juce::AudioBuffer<float> audio(2, totalSamples);
    audio.clear();

    JunoSynth synth;
    synth.prepare(fs);
    const auto& presets = getFactoryPresets();

    // Segment 1 (0.0s - 4.0s): Preset 11 "Warm Juno Strings" lush Am9 -> Fmaj7 pad progression
    // Segment 2 (4.0s - 7.5s): Preset 15 "Synthwave Pluck" with Arpeggiator UP 2-oct
    // Segment 3 (7.5s - 10.0s): Preset 12 "1982 Poly Brass" triumphant Cmaj9 chord
    auto playSegment = [&](int startSample, int endSample, int presetIdx, bool enableArp,
                           const std::vector<int>& notes, int releaseOffset) {
        synth.reset();
        auto p = presets[static_cast<size_t>(presetIdx)].params;
        if (enableArp)
        {
            p.arpOn = true;
            p.arpHold = false;
            p.arpMode = 1; // UP&DOWN
            p.arpRange = 1; // 2 OCT
            p.arpRate = 0.52f;
        }
        synth.setParameters(p);

        for (int n : notes)
            synth.handleNoteOn(n, 0.88f);

        for (int i = startSample; i < endSample; ++i)
        {
            if (i == startSample + releaseOffset)
            {
                for (int n : notes)
                    synth.handleNoteOff(n);
            }
            float l = 0.0f, r = 0.0f;
            synth.processSample(l, r);
            audio.setSample(0, i, l);
            audio.setSample(1, i, r);
        }
    };

    playSegment(0, static_cast<int>(4.0 * fs), 0, false, { 45, 52, 57, 60, 64, 71 }, static_cast<int>(2.8 * fs));
    playSegment(static_cast<int>(4.0 * fs), static_cast<int>(7.5 * fs), 4, true, { 45, 52, 60, 64 }, static_cast<int>(3.1 * fs));
    playSegment(static_cast<int>(7.5 * fs), totalSamples, 1, false, { 48, 55, 60, 64, 67, 74 }, static_cast<int>(1.6 * fs));

    outputFile.deleteFile();
    juce::WavAudioFormat wavFormat;
    if (auto stream = outputFile.createOutputStream())
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wavFormat.createWriterFor(stream.release(), fs, 2, 24, {}, 0)))
        {
            writer->writeFromAudioSampleBuffer(audio, 0, totalSamples);
            std::cout << "  Rendered 24-bit stereo WAV: " << outputFile.getFullPathName() << "\n";
        }
    }
}

} // namespace

int main(int argc, char** argv)
{
    testDco();
    testHpf();
    testVcf();
    testEnv();
    testChorus();
    testFullSynthAndPresets();
    testDistortionAndClipping();

    juce::File wavOut = (argc > 1)
                            ? juce::File(argv[1])
                            : juce::File::getCurrentWorkingDirectory().getChildFile("juno60_demo.wav");
    renderShowcaseWav(wavOut);

    std::cout << "\n========================================\n";
    if (gFailures == 0)
        std::cout << "ALL JUNO-X 60 DSP VERIFICATION TESTS PASSED!\n";
    else
        std::cerr << gFailures << " TEST(S) FAILED!\n";
    std::cout << "========================================\n";

    return gFailures == 0 ? 0 : 1;
}
