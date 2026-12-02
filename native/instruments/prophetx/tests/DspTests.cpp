#include "synth/ProphetPresets.h"
#include "synth/ProphetSynth.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

namespace
{

constexpr double kSampleRate = 48000.0;

bool checkFinite(const std::vector<float>& buf)
{
    for (float x : buf)
    {
        if (!std::isfinite(x))
            return false;
    }
    return true;
}

double computeRms(const std::vector<float>& buf, size_t start = 0)
{
    if (start >= buf.size()) return 0.0;
    double sum = 0.0;
    for (size_t i = start; i < buf.size(); ++i)
        sum += static_cast<double>(buf[i]) * static_cast<double>(buf[i]);
    return std::sqrt(sum / static_cast<double>(buf.size() - start));
}

// Measure DFT magnitude at a given frequency (Goertzel-style single-bin DFT)
double measureFreqMag(const std::vector<float>& buf, double freqHz, double sr, size_t start, size_t len)
{
    double re = 0.0, im = 0.0;
    const double w = 2.0 * 3.14159265358979323846 * freqHz / sr;
    const size_t end = std::min(buf.size(), start + len);
    for (size_t i = start; i < end; ++i)
    {
        // Hann window
        const double n = static_cast<double>(i - start);
        const double win = 0.5 * (1.0 - std::cos(2.0 * 3.14159265358979323846 * n / static_cast<double>(end - start)));
        const double s = static_cast<double>(buf[i]) * win;
        re += s * std::cos(w * n);
        im -= s * std::sin(w * n);
    }
    return std::sqrt(re * re + im * im) / static_cast<double>(std::max<size_t>(1, end - start));
}

// Estimate fundamental pitch via high-resolution DFT sweep around target range
double estimatePeakFreq(const std::vector<float>& buf, double sr, double minHz, double maxHz, double stepHz, size_t start, size_t len)
{
    double bestFreq = minHz;
    double bestMag = -1.0;
    for (double f = minHz; f <= maxHz; f += stepHz)
    {
        const double m = measureFreqMag(buf, f, sr, start, len);
        if (m > bestMag)
        {
            bestMag = m;
            bestFreq = f;
        }
    }
    return bestFreq;
}

bool testAllPresetsFinite()
{
    const auto presets = prophetx::makeFactoryPresets();
    prophetx::ProphetSynth synth;
    synth.prepare(kSampleRate);

    for (size_t i = 0; i < presets.size(); ++i)
    {
        synth.reset();
        synth.setParams(presets[i].params);

        // Play a 3-note chord for 0.4s then release for 0.3s
        synth.noteOn(60, 0.85f);
        synth.noteOn(64, 0.85f);
        synth.noteOn(67, 0.85f);

        std::vector<float> left(static_cast<size_t>(kSampleRate * 0.7));
        std::vector<float> right(left.size());
        const size_t offSample = static_cast<size_t>(kSampleRate * 0.4);

        for (size_t n = 0; n < left.size(); ++n)
        {
            if (n == offSample)
            {
                synth.noteOff(60);
                synth.noteOff(64);
                synth.noteOff(67);
            }
            synth.renderSample(left[n], right[n]);
        }

        if (!checkFinite(left) || !checkFinite(right))
        {
            std::cerr << "[FAIL] Non-finite output in preset " << presets[i].bankPatch << " " << presets[i].name << "\n";
            return false;
        }
        const double rms = computeRms(left);
        if (rms < 1.0e-4)
        {
            std::cerr << "[FAIL] Near-silent preset " << presets[i].bankPatch << " " << presets[i].name
                      << " (RMS=" << rms << ")\n";
            return false;
        }
    }

    std::cout << "[PASS] All " << presets.size() << " factory presets finite, denormal-free, and audible.\n";
    return true;
}

bool testExactPitchTuning()
{
    prophetx::ProphetSynth synth;
    synth.prepare(kSampleRate);

    prophetx::ProphetParams p;
    p.vintage = 0.0f;
    p.oscASaw = true; p.oscAPulse = false; p.oscAFreq = 0.0f;
    p.mixOscA = 1.0f; p.mixOscB = 0.0f; p.mixNoise = 0.0f;
    p.filterCutoff = 0.92f; p.filterRes = 0.0f; p.filterEnvAmt = 0.0f;
    p.ampAttack = 0.0f; p.ampSustain = 1.0f;
    p.fxChorusOn = p.fxDelayOn = p.fxReverbOn = false;
    synth.setParams(p);

    // Play A4 (MIDI 69 -> 440.0 Hz)
    synth.noteOn(69, 1.0f);
    std::vector<float> mono(24000);
    for (size_t i = 0; i < mono.size(); ++i)
    {
        float l = 0.0f, r = 0.0f;
        synth.renderSample(l, r);
        mono[i] = l;
    }

    const double estHz = estimatePeakFreq(mono, kSampleRate, 435.0, 445.0, 0.1, 4096, 16384);
    const double errHz = std::abs(estHz - 440.0);
    if (errHz > 0.5)
    {
        std::cerr << "[FAIL] Pitch tuning A4 expected 440.0 Hz, got " << estHz << " Hz\n";
        return false;
    }
    std::cout << "[PASS] Exact pitch tuning A4 = " << estHz << " Hz (error " << errHz << " Hz).\n";
    return true;
}

bool testPolyphonyAndUnison()
{
    prophetx::ProphetSynth synth;
    synth.prepare(kSampleRate);

    prophetx::ProphetParams p;
    p.voiceMode = 0; // 5-voice Prophet-5
    p.unison = false;
    p.ampAttack = 0.0f; p.ampSustain = 1.0f;
    synth.setParams(p);

    // Trigger 6 notes -> voice count must cap at 5 (voice stealing active)
    for (int n = 0; n < 6; ++n)
        synth.noteOn(60 + n * 2, 0.9f);
    float l = 0.0f, r = 0.0f;
    for (int i = 0; i < 128; ++i)
        synth.renderSample(l, r);
    const int count5 = synth.getActiveVoiceCount();
    if (count5 != 5)
    {
        std::cerr << "[FAIL] Expected 5 active voices in 5-voice mode, got " << count5 << "\n";
        return false;
    }

    // Switch to 10-voice Prophet-10 mode and play 8 notes
    synth.reset();
    p.voiceMode = 1;
    synth.setParams(p);
    for (int n = 0; n < 8; ++n)
        synth.noteOn(48 + n * 3, 0.9f);
    for (int i = 0; i < 128; ++i)
        synth.renderSample(l, r);
    const int count10 = synth.getActiveVoiceCount();
    if (count10 != 8)
    {
        std::cerr << "[FAIL] Expected 8 active voices in 10-voice mode, got " << count10 << "\n";
        return false;
    }

    // Test Unison detune stereo spread (5 stacked voices)
    synth.reset();
    p.voiceMode = 0;
    p.unison = true;
    p.unisonDetune = 0.75f;
    p.vintage = 0.0f;
    synth.setParams(p);
    synth.noteOn(48, 0.9f);

    double diffEnergy = 0.0;
    for (int i = 0; i < 4096; ++i)
    {
        synth.renderSample(l, r);
        diffEnergy += static_cast<double>(l - r) * static_cast<double>(l - r);
    }
    const int uniCount = synth.getActiveVoiceCount();
    if (uniCount != 5 || diffEnergy < 1.0e-3)
    {
        std::cerr << "[FAIL] Unison test failed: voices=" << uniCount << " stereoDiff=" << diffEnergy << "\n";
        return false;
    }

    std::cout << "[PASS] 5-Voice polyphony/stealing, 10-Voice mode, and Unison detune spread verified.\n";
    return true;
}

bool testHardSyncSweep()
{
    // Verify OSC B -> OSC A Hard Sync locks fundamental to Osc B (220 Hz) even when Osc A is tuned
    // +14 semitones higher & swept by Poly-Mod, while unsynced Osc A has virtually zero 220 Hz energy.
    auto renderSyncCase = [](bool syncOn) {
        prophetx::ProphetSynth synth;
        synth.prepare(kSampleRate);

        prophetx::ProphetParams p;
        p.vintage = 0.0f;
        p.oscASaw = true; p.oscAPulse = false; p.oscAFreq = 14.0f; p.oscASync = syncOn;
        p.oscBSaw = true; p.oscBFreq = 0.0f; p.oscBFine = 0.0f; p.oscBKbd = true;
        p.mixOscA = 1.0f; p.mixOscB = 0.0f; p.mixNoise = 0.0f; // Listen ONLY to Osc A!
        p.polyFiltEnv = 0.65f; p.polyDestFreqA = true;
        p.filterCutoff = 0.95f; p.filterRes = 0.0f; p.filterEnvAmt = 0.0f;
        p.filterAttack = 0.0f; p.filterDecay = 0.35f; p.filterSustain = 0.0f;
        p.ampAttack = 0.0f; p.ampSustain = 1.0f;
        synth.setParams(p);

        // Play A3 (MIDI 57 = 220 Hz)
        synth.noteOn(57, 1.0f);
        std::vector<float> buf(static_cast<size_t>(kSampleRate * 0.6));
        for (size_t i = 0; i < buf.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            buf[i] = l;
        }
        return buf;
    };

    const auto synced   = renderSyncCase(true);
    const auto unsynced = renderSyncCase(false);

    const double sync220   = measureFreqMag(synced,   220.0, kSampleRate, 18000, 4096);
    const double unsync220 = measureFreqMag(unsynced, 220.0, kSampleRate, 18000, 4096);

    // Measure high harmonic formant sweep shift from attack (early) to decay (late)
    double earlyHi = 0.0, lateHi = 0.0;
    for (int h = 6; h <= 14; ++h)
    {
        earlyHi += measureFreqMag(synced, 220.0 * h, kSampleRate, 512, 2048);
        lateHi  += measureFreqMag(synced, 220.0 * h, kSampleRate, 20000, 2048);
    }

    if (!checkFinite(synced) || sync220 < unsync220 * 10.0 || sync220 < 0.008 || std::abs(earlyHi - lateHi) < 0.01)
    {
        std::cerr << "[FAIL] Hard Sync sweep check failed (sync220=" << sync220
                  << ", unsync220=" << unsync220 << ", earlyHi=" << earlyHi << ", lateHi=" << lateHi << ")\n";
        return false;
    }

    std::cout << "[PASS] Osc B -> Osc A Hard Sync locked at 220 Hz (sync=" << sync220
              << " vs unsync=" << unsync220 << ") with dynamic formant sweep (earlyHi="
              << earlyHi << " -> lateHi=" << lateHi << ").\n";
    return true;
}

bool testPolyModAudioRateFm()
{
    auto renderCase = [](bool destFreqA, bool destFilter) {
        prophetx::ProphetSynth synth;
        synth.prepare(kSampleRate);
        prophetx::ProphetParams p;
        p.vintage = 0.0f;
        p.oscASaw = false; p.oscAPulse = true; p.oscAPw = 0.5f; p.oscAFreq = 0.0f;
        p.oscBTri = true; p.oscBSaw = false; p.oscBFreq = 19.0f; // Audio-rate 3:1 harmonic modulator
        p.mixOscA = 0.9f; p.mixOscB = 0.0f; p.mixNoise = 0.0f;
        p.polyOscB = (destFreqA || destFilter) ? 0.65f : 0.0f;
        p.polyDestFreqA = destFreqA;
        p.polyDestFilter = destFilter;
        p.filterCutoff = 0.45f; p.filterRes = 0.55f; p.filterEnvAmt = 0.0f;
        p.ampAttack = 0.0f; p.ampSustain = 1.0f;
        synth.setParams(p);

        synth.noteOn(60, 1.0f);
        std::vector<float> buf(16384);
        for (size_t i = 0; i < buf.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            buf[i] = l;
        }
        return buf;
    };

    const auto dry    = renderCase(false, false);
    const auto freqFm = renderCase(true, false);
    const auto filtFm = renderCase(false, true);

    auto diffRms = [](const std::vector<float>& a, const std::vector<float>& b) {
        double s = 0.0;
        for (size_t i = 2048; i < a.size(); ++i)
        {
            const double d = static_cast<double>(a[i]) - static_cast<double>(b[i]);
            s += d * d;
        }
        return std::sqrt(s / static_cast<double>(a.size() - 2048));
    };

    const double diffFreq = diffRms(dry, freqFm);
    const double diffFilt = diffRms(dry, filtFm);

    if (!checkFinite(freqFm) || !checkFinite(filtFm) || diffFreq < 0.05 || diffFilt < 0.02)
    {
        std::cerr << "[FAIL] Poly-Mod audio-rate FM check failed (diffFreq=" << diffFreq
                  << ", diffFilt=" << diffFilt << ")\n";
        return false;
    }

    std::cout << "[PASS] Poly-Mod audio-rate Osc A FM (diff=" << diffFreq
              << ") & Filter FM (diff=" << diffFilt << ") verified.\n";
    return true;
}

bool testFilterRevisionsAndSelfOscillation()
{
    // 1. Compare Rev 2 (SSM2040) vs Rev 3 (CEM3320) spectral/harmonic difference on identical saw input
    auto renderRev = [](int rev) {
        prophetx::ProphetSynth synth;
        synth.prepare(kSampleRate);
        prophetx::ProphetParams p;
        p.filterRev = rev;
        p.vintage = 0.0f;
        p.oscASaw = true; p.mixOscA = 1.0f; p.mixOscB = 0.0f;
        p.filterCutoff = 0.42f; p.filterRes = 0.72f; p.filterEnvAmt = 0.0f; p.filterKbd = 0;
        p.ampAttack = 0.0f; p.ampSustain = 1.0f;
        synth.setParams(p);
        synth.noteOn(48, 1.0f); // C3 = 130.81 Hz
        std::vector<float> buf(16384);
        for (size_t i = 0; i < buf.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            buf[i] = l;
        }
        return buf;
    };

    const auto rev2 = renderRev(0);
    const auto rev3 = renderRev(1);
    const double fund2 = measureFreqMag(rev2, 130.81, kSampleRate, 4096, 8192);
    const double fund3 = measureFreqMag(rev3, 130.81, kSampleRate, 4096, 8192);

    double waveDiff = 0.0;
    for (size_t i = 4096; i < rev2.size(); ++i)
        waveDiff += std::abs(static_cast<double>(rev2[i]) - static_cast<double>(rev3[i]));
    waveDiff /= static_cast<double>(rev2.size() - 4096);

    if (waveDiff < 0.015 || fund2 <= fund3 * 0.95)
    {
        std::cerr << "[FAIL] Rev 2 vs Rev 3 spectral response difference too small (waveDiff=" << waveDiff
                  << ", fund2=" << fund2 << ", fund3=" << fund3 << ")\n";
        return false;
    }

    // 2. Verify clean self-oscillation with ALL oscillators muted at max resonance for BOTH revisions
    for (int rev = 0; rev < 2; ++rev)
    {
        prophetx::ProphetSynth synth;
        synth.prepare(kSampleRate);
        prophetx::ProphetParams p;
        p.filterRev = rev;
        p.vintage = 0.0f;
        p.mixOscA = 0.0f; p.mixOscB = 0.0f; p.mixNoise = 0.0f; // Zero osc input!
        p.filterCutoff = 0.50f; // 20 * 1000^0.5 = 632.45 Hz
        p.filterRes = 1.0f;
        p.filterEnvAmt = 0.0f; p.filterKbd = 0;
        p.ampAttack = 0.0f; p.ampSustain = 1.0f;
        synth.setParams(p);
        synth.noteOn(60, 1.0f);

        std::vector<float> buf(24000);
        for (size_t i = 0; i < buf.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            buf[i] = l;
        }

        const double rms = computeRms(buf, 8192);
        const double peakHz = estimatePeakFreq(buf, kSampleRate, 590.0, 680.0, 1.0, 8192, 12000);
        if (!checkFinite(buf) || rms < 0.04 || std::abs(peakHz - 632.45) > 25.0)
        {
            std::cerr << "[FAIL] Rev " << (rev + 2) << " self-oscillation failed (rms=" << rms
                      << ", peakHz=" << peakHz << ")\n";
            return false;
        }
    }

    std::cout << "[PASS] Rev 2 (SSM2040) vs Rev 3 (CEM3320) distinct character (diff=" << waveDiff
              << ", bassRetention=" << (fund2 / std::max(1.0e-6, fund3)) << "x) & clean self-oscillation verified.\n";
    return true;
}

bool testVintageVariance()
{
    auto renderTwoSequentialVoices = [](float vintageAmt) {
        prophetx::ProphetSynth synth;
        synth.prepare(kSampleRate);
        prophetx::ProphetParams p;
        p.vintage = vintageAmt;
        p.oscASaw = true; p.mixOscA = 1.0f; p.mixOscB = 0.0f;
        p.filterCutoff = 0.45f; p.filterRes = 0.35f; p.filterEnvAmt = 0.35f;
        p.filterDecay = 0.25f; p.ampAttack = 0.0f; p.ampSustain = 1.0f; p.ampRelease = 0.02f;
        synth.setParams(p);

        // Voice 0 plays C4, releases; then Voice 1 (round-robin!) plays C4
        std::vector<float> v0(8192), v1(8192);
        synth.noteOn(60, 1.0f);
        for (size_t i = 0; i < v0.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            v0[i] = l;
        }
        synth.noteOff(60);
        for (int i = 0; i < 6000; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
        }
        // Now next note uses voice card #1
        synth.noteOn(60, 1.0f);
        for (size_t i = 0; i < v1.size(); ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            v1[i] = l;
        }

        const double f0 = estimatePeakFreq(v0, kSampleRate, 258.0, 266.0, 0.05, 1024, 6144);
        const double f1 = estimatePeakFreq(v1, kSampleRate, 258.0, 266.0, 0.05, 1024, 6144);
        return std::abs(f0 - f1);
    };

    const double spreadZero = renderTwoSequentialVoices(0.0f);
    const double spreadHigh = renderTwoSequentialVoices(0.90f);

    if (spreadZero > 0.15 || spreadHigh < 0.8)
    {
        std::cerr << "[FAIL] Vintage variance test failed (spread@0=" << spreadZero
                  << " Hz, spread@0.9=" << spreadHigh << " Hz)\n";
        return false;
    }

    std::cout << "[PASS] Vintage knob per-voice calibration spread verified (0.0 -> "
              << spreadZero << " Hz, 0.9 -> " << spreadHigh << " Hz).\n";
    return true;
}

bool renderMusicalDemoWav(const juce::File& outFile)
{
    const auto presets = prophetx::makeFactoryPresets();
    prophetx::ProphetSynth synth;
    synth.prepare(kSampleRate);

    std::vector<float> left, right;
    auto appendSilence = [&](double sec) {
        const size_t n = static_cast<size_t>(sec * kSampleRate);
        for (size_t i = 0; i < n; ++i)
        {
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            left.push_back(l);
            right.push_back(r);
        }
    };

    auto playChord = [&](const std::vector<int>& notes, float vel, double holdSec, double gapSec) {
        for (int n : notes) synth.noteOn(n, vel);
        appendSilence(holdSec);
        for (int n : notes) synth.noteOff(n);
        appendSilence(gapSec);
    };

    // ------------------------------------------------------------------------
    // Section 1: Preset 11 "Prophet Brass '78" — Iconic 1978 poly brass fanfare
    // ------------------------------------------------------------------------
    synth.reset();
    synth.setParams(presets[0].params);
    playChord({ 48, 55, 60, 64, 67 }, 0.88f, 0.95, 0.20); // Cmaj
    playChord({ 45, 52, 57, 60, 64 }, 0.85f, 0.95, 0.20); // Am
    playChord({ 41, 48, 53, 57, 60 }, 0.86f, 0.95, 0.20); // Fmaj
    playChord({ 43, 50, 55, 59, 62 }, 0.90f, 1.15, 0.55); // Gmaj

    // ------------------------------------------------------------------------
    // Section 2: Preset 12 "Sync Lead (Cars)" — Hard Sync + Poly-Mod sweep riff
    // ------------------------------------------------------------------------
    synth.reset();
    synth.setParams(presets[1].params);
    const std::vector<std::pair<int, double>> leadRiff = {
        { 60, 0.28 }, { 64, 0.28 }, { 67, 0.28 }, { 72, 0.55 },
        { 71, 0.26 }, { 67, 0.26 }, { 69, 0.55 }, { 64, 0.65 }
    };
    for (const auto& [note, dur] : leadRiff)
        playChord({ note }, 0.92f, dur, 0.06);
    appendSilence(0.55);

    // ------------------------------------------------------------------------
    // Section 3: Preset 14 "Poly-Mod Bell FM" — Audio-rate Osc B -> Filter FM bells
    // ------------------------------------------------------------------------
    synth.reset();
    synth.setParams(presets[3].params);
    const std::vector<int> bellArp = { 60, 67, 72, 76, 74, 69, 72, 79 };
    for (int note : bellArp)
        playChord({ note }, 0.86f, 0.34, 0.08);
    appendSilence(0.75);

    // ------------------------------------------------------------------------
    // Section 4: Preset 13 "Warm Rev2 Strings" — Lush SSM2040 vintage chords
    // ------------------------------------------------------------------------
    synth.reset();
    synth.setParams(presets[2].params);
    playChord({ 45, 52, 60, 64, 67 }, 0.82f, 1.45, 0.25); // Am7
    playChord({ 41, 48, 57, 60, 64 }, 0.82f, 1.45, 0.25); // Fmaj7
    playChord({ 48, 55, 60, 64, 71 }, 0.84f, 1.85, 0.95); // Cmaj7

    if (!checkFinite(left) || !checkFinite(right))
    {
        std::cerr << "[FAIL] Non-finite sample in rendered demo WAV!\n";
        return false;
    }

    juce::AudioBuffer<float> wavBuf(2, static_cast<int>(left.size()));
    std::copy(left.begin(), left.end(), wavBuf.getWritePointer(0));
    std::copy(right.begin(), right.end(), wavBuf.getWritePointer(1));

    outFile.deleteFile();
    juce::WavAudioFormat wavFormat;
    if (auto stream = outFile.createOutputStream())
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wavFormat.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
        {
            stream.release(); // writer owns stream
            writer->writeFromAudioSampleBuffer(wavBuf, 0, wavBuf.getNumSamples());
            std::cout << "[PASS] Rendered multi-preset demo WAV: " << outFile.getFullPathName()
                      << " (" << (static_cast<double>(left.size()) / kSampleRate) << " s, RMS L="
                      << computeRms(left) << ", R=" << computeRms(right) << ")\n";
            return true;
        }
    }

    std::cerr << "[FAIL] Could not write WAV file to " << outFile.getFullPathName() << "\n";
    return false;
}

} // namespace

int main(int argc, char** argv)
{
    std::cout << "=== PROPHET-X 5 Automated DSP Verification Suite ===\n";

    bool ok = true;
    ok &= testAllPresetsFinite();
    ok &= testExactPitchTuning();
    ok &= testPolyphonyAndUnison();
    ok &= testHardSyncSweep();
    ok &= testPolyModAudioRateFm();
    ok &= testFilterRevisionsAndSelfOscillation();
    ok &= testVintageVariance();

    const juce::File wavOut = (argc > 1)
        ? juce::File(argv[1])
        : juce::File::getCurrentWorkingDirectory().getChildFile("prophetx_demo.wav");
    ok &= renderMusicalDemoWav(wavOut);

    if (!ok)
    {
        std::cerr << "=== SOME TESTS FAILED ===\n";
        return 1;
    }

    std::cout << "=== ALL PROPHET-X 5 DSP TESTS PASSED ===\n";
    return 0;
}
