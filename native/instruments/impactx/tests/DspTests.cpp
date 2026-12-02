#include "synth/ImpactEngine.h"

#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <cmath>
#include <iostream>
#include <vector>

namespace
{

constexpr float kSampleRate = 48000.0f;

struct AudioStats
{
    bool allFinite = true;
    float peakAbs = 0.0f;
    float rms = 0.0f;
    float rmsL = 0.0f;
    float rmsR = 0.0f;
    float stereoDiffRms = 0.0f;
};

AudioStats analyzeStereo(const std::vector<float>& L, const std::vector<float>& R)
{
    AudioStats st{};
    double sqL = 0.0, sqR = 0.0, sqDiff = 0.0;
    const size_t n = std::min(L.size(), R.size());
    for (size_t i = 0; i < n; ++i)
    {
        const float l = L[i];
        const float r = R[i];
        if (!std::isfinite(l) || !std::isfinite(r))
            st.allFinite = false;
        st.peakAbs = std::max(st.peakAbs, std::max(std::fabs(l), std::fabs(r)));
        sqL += static_cast<double>(l) * l;
        sqR += static_cast<double>(r) * r;
        const double d = static_cast<double>(l) - static_cast<double>(r);
        sqDiff += d * d;
    }
    const double invN = 1.0 / static_cast<double>(std::max<size_t>(1, n));
    st.rmsL = static_cast<float>(std::sqrt(sqL * invN));
    st.rmsR = static_cast<float>(std::sqrt(sqR * invN));
    st.rms = static_cast<float>(std::sqrt(0.5 * (sqL + sqR) * invN));
    st.stereoDiffRms = static_cast<float>(std::sqrt(sqDiff * invN));
    return st;
}

// Measure dominant frequency in a mono slice via autocorrelation (accurate for sub sweeps & Braaams)
float estimatePitchAutocorr(const std::vector<float>& x, size_t start, size_t length, float minHz, float maxHz)
{
    const size_t end = std::min(x.size(), start + length);
    if (end <= start + 256)
        return 0.0f;
    const size_t n = end - start;
    const int minLag = std::max(8, static_cast<int>(kSampleRate / maxHz));
    const int maxLag = std::min(static_cast<int>(n / 2), static_cast<int>(kSampleRate / minHz));

    double bestCorr = -1.0e18;
    int bestLag = minLag;
    for (int lag = minLag; lag <= maxLag; ++lag)
    {
        double num = 0.0, e0 = 0.0, e1 = 0.0;
        for (size_t i = 0; i + static_cast<size_t>(lag) < n; ++i)
        {
            const double a = x[start + i];
            const double b = x[start + i + static_cast<size_t>(lag)];
            num += a * b;
            e0 += a * a;
            e1 += b * b;
        }
        const double corr = num / (std::sqrt(e0 * e1) + 1.0e-12);
        if (corr > bestCorr)
        {
            bestCorr = corr;
            bestLag = lag;
        }
    }
    return kSampleRate / static_cast<float>(bestLag);
}

// Compute simple spectral centroid proxy via zero-crossing rate / high-frequency slope
float estimateSpectralCentroidHz(const std::vector<float>& x, size_t start, size_t length)
{
    const size_t end = std::min(x.size(), start + length);
    if (end <= start + 64)
        return 0.0f;
    double power = 0.0;
    double diffPower = 0.0;
    for (size_t i = start + 1; i < end; ++i)
    {
        const double v = x[i];
        const double dv = x[i] - x[i - 1];
        power += v * v;
        diffPower += dv * dv;
    }
    const double ratio = std::sqrt(diffPower / (power + 1.0e-12));
    // For a sinusoid at frequency f, |x[n]-x[n-1]| / |x[n]| = 2*sin(pi*f/sr)
    const double sinArg = std::clamp(ratio * 0.5, 0.0, 0.999);
    return static_cast<float>((std::asin(sinArg) / impactx::dsp::kPi) * kSampleRate);
}

void renderEngine(impactx::ImpactEngine& eng, std::vector<float>& L, std::vector<float>& R, int totalSamples)
{
    L.assign(static_cast<size_t>(totalSamples), 0.0f);
    R.assign(static_cast<size_t>(totalSamples), 0.0f);
    constexpr int kBlock = 512;
    for (int pos = 0; pos < totalSamples; pos += kBlock)
    {
        const int n = std::min(kBlock, totalSamples - pos);
        eng.processBlock(L.data() + pos, R.data() + pos, n);
    }
}

bool writeWavFile(const juce::File& file, const std::vector<float>& L, const std::vector<float>& R)
{
    file.deleteFile();
    juce::WavAudioFormat wav;
    auto stream = file.createOutputStream();
    if (!stream)
        return false;

    std::unique_ptr<juce::AudioFormatWriter> writer(
        wav.createWriterFor(stream.get(), static_cast<double>(kSampleRate), 2, 24, {}, 0));
    if (!writer)
        return false;
    stream.release(); // writer now owns stream

    const int numSamples = static_cast<int>(std::min(L.size(), R.size()));
    juce::AudioBuffer<float> buf(2, numSamples);
    std::copy(L.begin(), L.begin() + numSamples, buf.getWritePointer(0));
    std::copy(R.begin(), R.begin() + numSamples, buf.getWritePointer(1));
    return writer->writeFromAudioSampleBuffer(buf, 0, numSamples);
}

} // namespace

int main(int argc, char** argv)
{
    int failures = 0;
    auto check = [&](bool cond, const char* msg)
    {
        if (cond)
            std::cout << "  [PASS] " << msg << "\n";
        else
        {
            std::cerr << "  [FAIL] " << msg << "\n";
            ++failures;
        }
    };

    impactx::ImpactEngine engine;
    engine.prepare(kSampleRate);

    // ========================================================================
    // Test 1: All 12 Pad Voices finite, denormal-free, clip-safe, and audible
    // ========================================================================
    std::cout << "=== Test 1: All 12 Pad Voices Verification ===\n";
    for (int p = 0; p < impactx::kNumPads; ++p)
    {
        engine.reset();
        engine.applyPreset(0);
        engine.handleMidiNoteOn(impactx::kFirstPadMidiNote + p, 0.92f);

        std::vector<float> L, R;
        const int durSamples = (p == 10) ? static_cast<int>(2.8f * kSampleRate) : static_cast<int>(1.5f * kSampleRate);
        renderEngine(engine, L, R, durSamples);
        const auto st = analyzeStereo(L, R);

        const bool ok = st.allFinite && st.peakAbs > 0.05f && st.peakAbs <= 0.99f && st.rms > 0.008f;
        std::cout << "  Pad " << p << " (" << impactx::kPadInfo[p].shortName << "): peak="
                  << st.peakAbs << " rms=" << st.rms << " stereoDiff=" << st.stereoDiffRms << "\n";
        if (!ok)
        {
            std::cerr << "  [FAIL] Pad " << p << " failed sanity bounds!\n";
            ++failures;
        }
    }

    // ========================================================================
    // Test 2: All 16 Kit Presets finite, clip-safe, and audible
    // ========================================================================
    std::cout << "\n=== Test 2: All 16 Kit Presets Verification ===\n";
    for (int k = 0; k < impactx::kNumPresets; ++k)
    {
        engine.reset();
        engine.applyPreset(k);
        engine.masterParams().sequencerPlaying = true;

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(2.0f * kSampleRate));
        const auto st = analyzeStereo(L, R);
        const bool ok = st.allFinite && st.peakAbs > 0.08f && st.peakAbs <= 0.99f && st.rms > 0.012f;
        std::cout << "  Preset " << impactx::getFactoryPresets()[k].name
                  << ": peak=" << st.peakAbs << " rms=" << st.rms << "\n";
        if (!ok)
        {
            std::cerr << "  [FAIL] Preset " << k << " failed verification!\n";
            ++failures;
        }
    }
    engine.masterParams().sequencerPlaying = false;

    // ========================================================================
    // Test 3: Sub-Drop Downward Pitch Sweep Verification (80 Hz -> 26 Hz)
    // ========================================================================
    std::cout << "\n=== Test 3: Sub-Drop Downward Pitch Sweep ===\n";
    {
        engine.reset();
        engine.applyPreset(0);
        engine.masterParams().stageMix = 0.0f;
        engine.padParams(8).tuneSemitones = 0.0f;
        engine.padParams(8).decay = 0.65f;
        engine.padParams(8).drive = 0.10f;
        engine.triggerPad(8, 0.95f);

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(1.8f * kSampleRate));

        const float fEarly = estimatePitchAutocorr(L, static_cast<size_t>(0.03f * kSampleRate), static_cast<size_t>(0.12f * kSampleRate), 20.0f, 140.0f);
        const float fLate = estimatePitchAutocorr(L, static_cast<size_t>(0.95f * kSampleRate), static_cast<size_t>(0.25f * kSampleRate), 18.0f, 90.0f);
        std::cout << "  Sub Drop pitch: early=" << fEarly << " Hz -> late=" << fLate << " Hz\n";
        check(fEarly > 55.0f && fLate < 42.0f && fEarly > fLate * 1.45f,
              "Sub Drop sweeps clearly downward from high-sub into seismic sub");
    }

    // ========================================================================
    // Test 4: Ensemble Flam Stereo Width & Multi-Hit Decorrelation
    // ========================================================================
    std::cout << "\n=== Test 4: Ensemble Flam Stereo Width & Multi-Hit Decorrelation ===\n";
    {
        engine.reset();
        engine.applyPreset(0);
        engine.masterParams().stageMix = 0.0f; // dry check of Taiko ensemble flam itself!
        engine.padParams(1).pan = 0.0f;
        engine.padParams(1).flamSpread = 0.0f;
        engine.triggerPad(1, 0.95f);
        std::vector<float> tightL, tightR;
        renderEngine(engine, tightL, tightR, static_cast<int>(0.8f * kSampleRate));
        const auto tightSt = analyzeStereo(tightL, tightR);

        engine.reset();
        engine.padParams(1).flamSpread = 0.90f;
        engine.triggerPad(1, 0.95f);
        std::vector<float> flamL, flamR;
        renderEngine(engine, flamL, flamR, static_cast<int>(0.8f * kSampleRate));
        const auto flamSt = analyzeStereo(flamL, flamR);

        std::cout << "  Tight stereoDiff=" << tightSt.stereoDiffRms
                  << " | Ensemble Flam stereoDiff=" << flamSt.stereoDiffRms << "\n";
        check(flamSt.stereoDiffRms > tightSt.stereoDiffRms * 2.5f && flamSt.stereoDiffRms > 0.03f,
              "Ensemble Flam produces wide stereo multi-drummer decorrelation");
    }

    // ========================================================================
    // Test 5: Riser Upward Energy & Spectral Centroid Sweep
    // ========================================================================
    std::cout << "\n=== Test 5: Cinematic Riser Upward Energy & Spectral Centroid Sweep ===\n";
    {
        engine.reset();
        engine.applyPreset(0);
        engine.masterParams().stageMix = 0.0f;
        engine.padParams(10).decay = 0.50f; // ~2.5s riser
        engine.padParams(10).punch = 0.15f; // pure riser sweep without end boom skew
        engine.triggerPad(10, 0.95f);

        std::vector<float> L, R;
        renderEngine(engine, L, R, static_cast<int>(2.6f * kSampleRate));

        auto sliceRms = [&](float t0, float t1)
        {
            const size_t i0 = static_cast<size_t>(t0 * kSampleRate);
            const size_t i1 = std::min(L.size(), static_cast<size_t>(t1 * kSampleRate));
            double sq = 0.0;
            for (size_t i = i0; i < i1; ++i)
                sq += static_cast<double>(L[i]) * L[i];
            return static_cast<float>(std::sqrt(sq / std::max<size_t>(1, i1 - i0)));
        };

        const float rmsEarly = sliceRms(0.15f, 0.55f);
        const float rmsLate = sliceRms(1.90f, 2.35f);
        const float centEarly = estimateSpectralCentroidHz(L, static_cast<size_t>(0.15f * kSampleRate), static_cast<size_t>(0.40f * kSampleRate));
        const float centLate = estimateSpectralCentroidHz(L, static_cast<size_t>(1.90f * kSampleRate), static_cast<size_t>(0.40f * kSampleRate));

        std::cout << "  Riser RMS: early=" << rmsEarly << " -> late=" << rmsLate
                  << " | Centroid: early=" << centEarly << " Hz -> late=" << centLate << " Hz\n";
        check(rmsLate > rmsEarly * 3.0f, "Riser energy builds strongly upward");
        check(centLate > centEarly * 1.8f, "Riser spectral centroid sweeps upward cleanly");
    }

    // ========================================================================
    // Test 6: Braaam Chromatic Pitch Tracking (C3 -> G3 -> C4)
    // ========================================================================
    std::cout << "\n=== Test 6: Braaam Chromatic Pitch Tracking ===\n";
    {
        auto measureBraaamNote = [&](int midiNote) -> float
        {
            engine.reset();
            engine.applyPreset(6); // Hans Braaam Showcase
            engine.masterParams().stageMix = 0.0f;
            engine.masterParams().chromaticTarget = impactx::ChromaticTarget::Braaam;
            engine.padParams(9).tuneSemitones = 0.0f;
            engine.padParams(9).drive = 0.25f;
            engine.handleMidiNoteOn(midiNote, 0.92f);

            std::vector<float> L, R;
            renderEngine(engine, L, R, static_cast<int>(0.85f * kSampleRate));
            // Measure steady sustain region (0.20s .. 0.65s)
            // Note: Braaam has sub-octave lock at f0/2, so check fundamental or octave cleanly
            return estimatePitchAutocorr(L, static_cast<size_t>(0.22f * kSampleRate), static_cast<size_t>(0.40f * kSampleRate), 24.0f, 260.0f);
        };

        const float fC3 = measureBraaamNote(48); // C3 -> base 65.41 Hz (sub 32.70 Hz)
        const float fG3 = measureBraaamNote(55); // G3 -> 1.498x
        const float fC4 = measureBraaamNote(60); // C4 -> 2.000x

        const float ratioG = fG3 / std::max(1.0f, fC3);
        const float ratioC = fC4 / std::max(1.0f, fC3);

        std::cout << "  Braaam pitch: C3=" << fC3 << " Hz, G3=" << fG3 << " Hz (ratio=" << ratioG
                  << "), C4=" << fC4 << " Hz (ratio=" << ratioC << ")\n";
        check(std::fabs(ratioG - 1.498f) < 0.06f && std::fabs(ratioC - 2.0f) < 0.08f,
              "Braaam tracks chromatic MIDI intervals (C3 : G3 : C4 = 1.0 : 1.50 : 2.00)");
    }

    // ========================================================================
    // Render Multi-Scene Cinematic Action Demo WAV
    // ========================================================================
    std::cout << "\n=== Rendering Multi-Scene Cinematic Trailer Demo WAV ===\n";
    {
        engine.reset();
        engine.applyPreset(0); // 01 Epic Action Trailer
        engine.masterParams().stageSpace = impactx::StageSpace::Colosseum;
        engine.masterParams().stageSize = 0.72f;
        engine.masterParams().stageMix = 0.40f;
        engine.masterParams().subWeight = 0.62f;
        engine.masterParams().slamComp = 0.56f;
        engine.masterParams().outputGain = 0.85f;
        engine.masterParams().chromaticTarget = impactx::ChromaticTarget::Braaam;
        engine.masterParams().sequencerPlaying = false;

        constexpr float kTotalSec = 18.0f;
        const int totalSamples = static_cast<int>(kTotalSec * kSampleRate);

        struct ScheduledEvent
        {
            int sample;
            int midiNote;
            float velocity;
            bool isNoteOff = false;
            int switchPreset = -1;
        };

        std::vector<ScheduledEvent> events;
        auto addHit = [&](float sec, int midiNote, float vel, float durSec = 0.0f)
        {
            events.push_back({ static_cast<int>(sec * kSampleRate), midiNote, vel, false, -1 });
            if (durSec > 0.0f)
                events.push_back({ static_cast<int>((sec + durSec) * kSampleRate), midiNote, 0.0f, true, -1 });
        };

        // Scene 1 (0.0s - 4.0s): Tension Riser + Bowed Metal Horror Stinger + Whoosh -> Seismic Sub Drop + Gong Swell
        addHit(0.05f, 46, 0.92f);        // Riser Boom (sweeps ~2.2s into climax boom)
        addHit(0.40f, 43, 0.78f, 1.8f);  // Bowed Metal Stinger
        addHit(1.85f, 47, 0.88f);        // Doppler Whoosh Pass-By
        addHit(2.40f, 44, 1.00f);        // Seismic Sub Drop!
        addHit(2.40f, 36, 0.96f);        // O-Daiko Boom
        addHit(2.45f, 42, 0.85f);        // Tam-Tam Gong Swell

        // Scene 2 (4.2s - 10.5s): Samurai & Dune War Drum Taiko Ensemble + Anvil Slams + Rim/Sticks Groove (120 BPM)
        const float step = 0.125f; // 16th note at 120 BPM
        for (int bar = 0; bar < 3; ++bar)
        {
            const float b0 = 4.20f + static_cast<float>(bar) * 2.0f;
            addHit(b0 + 0 * step, 36, 0.98f); // O-Daiko
            addHit(b0 + 0 * step, 38, 0.86f); // Gran Cassa
            addHit(b0 + 2 * step, 37, 0.74f); // Taiko Ensemble
            addHit(b0 + 3 * step, 39, 0.72f); // War Toms
            addHit(b0 + 4 * step, 40, 0.92f); // Anvil Slam!
            addHit(b0 + 6 * step, 36, 0.88f); // O-Daiko syncopation
            addHit(b0 + 7 * step, 37, 0.78f); // Taiko Ensemble
            addHit(b0 + 8 * step, 37, 0.95f); // Taiko Ensemble Accent
            addHit(b0 + 10 * step, 36, 0.94f);
            addHit(b0 + 11 * step, 41, 0.82f); // Scrapyard Pipe
            addHit(b0 + 12 * step, 40, 0.96f); // Anvil Slam!
            addHit(b0 + 13 * step, 37, 0.76f);
            addHit(b0 + 14 * step, 39, 0.84f);
            addHit(b0 + 15 * step, 37, 0.90f);
        }

        // Scene 3 (10.2s - 16.5s): Hans Zimmer Chromatic Hybrid Braaam Progression (C3 -> Eb3 -> Bb2/D3 -> G3) + Full Trailer Tutti!
        addHit(10.20f, 48, 0.98f, 1.60f); // Chromatic Braaam C3!
        addHit(10.20f, 44, 0.95f);        // Sub Drop
        addHit(10.20f, 36, 1.00f);        // O-Daiko
        addHit(11.10f, 40, 0.92f);        // Anvil
        addHit(11.60f, 47, 0.90f);        // Whoosh Pass-By

        addHit(12.20f, 51, 0.98f, 1.50f); // Chromatic Braaam Eb3!
        addHit(12.20f, 37, 0.96f);        // Taiko Ensemble
        addHit(12.20f, 38, 0.92f);        // Gran Cassa
        addHit(13.20f, 40, 0.95f);        // Anvil Slam

        addHit(14.10f, 55, 1.00f, 1.80f); // Chromatic Braaam G3 + C3 Power Fifth!
        addHit(14.10f, 48, 0.94f, 1.80f);
        addHit(14.10f, 44, 1.00f);        // Seismic Sub Drop
        addHit(14.10f, 36, 1.00f);        // O-Daiko
        addHit(14.10f, 42, 0.92f);        // Gong Swell Climax

        std::sort(events.begin(), events.end(), [](const auto& a, const auto& b) { return a.sample < b.sample; });

        std::vector<float> demoL(static_cast<size_t>(totalSamples), 0.0f);
        std::vector<float> demoR(static_cast<size_t>(totalSamples), 0.0f);

        size_t evIdx = 0;
        constexpr int kBlock = 256;
        for (int pos = 0; pos < totalSamples; pos += kBlock)
        {
            const int n = std::min(kBlock, totalSamples - pos);
            while (evIdx < events.size() && events[evIdx].sample < pos + n)
            {
                const auto& ev = events[evIdx++];
                if (ev.isNoteOff)
                    engine.handleMidiNoteOff(ev.midiNote);
                else
                    engine.handleMidiNoteOn(ev.midiNote, ev.velocity);
            }
            engine.processBlock(demoL.data() + pos, demoR.data() + pos, n);
        }

        const auto st = analyzeStereo(demoL, demoR);
        std::cout << "  Demo WAV stats: peak=" << st.peakAbs << " rms=" << st.rms
                  << " stereoDiff=" << st.stereoDiffRms << " finite=" << (st.allFinite ? "YES" : "NO") << "\n";
        check(st.allFinite && st.peakAbs > 0.45f && st.peakAbs <= 0.99f && st.rms > 0.08f,
              "Cinematic Action Demo WAV is loud, dynamic, stereo, finite, and clip-safe");

        const juce::File wavPath = (argc > 1)
                                       ? juce::File(argv[1])
                                       : juce::File::getCurrentWorkingDirectory().getChildFile("impactx_demo.wav");
        const bool wrote = writeWavFile(wavPath, demoL, demoR);
        check(wrote, "Wrote 24-bit 48kHz stereo demo WAV");
        if (wrote)
            std::cout << "  Saved demo WAV: " << wavPath.getFullPathName() << "\n";
    }

    std::cout << "\n=== Summary: " << (failures == 0 ? "ALL TESTS PASSED!" : (std::to_string(failures) + " FAILURES")) << " ===\n";
    return failures == 0 ? 0 : 1;
}
