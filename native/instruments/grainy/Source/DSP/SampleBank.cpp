#include "SampleBank.h"
#include <cmath>
#include <random>

namespace strata::dsp
{
    namespace
    {
        constexpr double kSr = 48000.0;
        constexpr double kTwoPi = 6.28318530717958647692;
        constexpr double kPi = 3.14159265358979323846;

        // Deterministic PRNG so factory sources are bit-reproducible
        struct FastRng
        {
            uint32_t state;
            explicit FastRng(uint32_t seed) : state(seed) {}
            float nextFloat() noexcept
            {
                state = state * 1664525u + 1013904223u;
                return static_cast<float>((state >> 8) & 0x00FFFFFFu) / 16777216.0f;
            }
            float nextBipolar() noexcept { return nextFloat() * 2.0f - 1.0f; }
        };

        // Simple 2-pole resonant bandpass biquad for formant & acoustic body shaping
        struct Biquad
        {
            float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
            float z1 = 0, z2 = 0;

            void setBandpass(double freq, double q)
            {
                const double w0 = kTwoPi * freq / kSr;
                const double alpha = std::sin(w0) / (2.0 * q);
                const double a0 = 1.0 + alpha;
                b0 = static_cast<float>(alpha / a0);
                b1 = 0.0f;
                b2 = static_cast<float>(-alpha / a0);
                a1 = static_cast<float>((-2.0 * std::cos(w0)) / a0);
                a2 = static_cast<float>((1.0 - alpha) / a0);
            }

            void setLowpass(double freq, double q)
            {
                const double w0 = kTwoPi * freq / kSr;
                const double cosw = std::cos(w0);
                const double alpha = std::sin(w0) / (2.0 * q);
                const double a0 = 1.0 + alpha;
                b0 = static_cast<float>(((1.0 - cosw) * 0.5) / a0);
                b1 = static_cast<float>((1.0 - cosw) / a0);
                b2 = b0;
                a1 = static_cast<float>((-2.0 * cosw) / a0);
                a2 = static_cast<float>((1.0 - alpha) / a0);
            }

            float process(float x) noexcept
            {
                const float y = b0 * x + z1;
                z1 = b1 * x - a1 * y + z2;
                z2 = b2 * x - a2 * y;
                return y;
            }
        };

        // Subtle built-in stereo early-reflections diffuse sheen for acoustic depth
        void addSubtleRoomBody(juce::AudioBuffer<float>& buf, float mix)
        {
            const int n = buf.getNumSamples();
            auto* L = buf.getWritePointer(0);
            auto* R = buf.getWritePointer(1);
            const int d1 = 823, d2 = 1361, d3 = 2113, d4 = 3089;
            std::vector<float> tmpL(L, L + n);
            std::vector<float> tmpR(R, R + n);
            for (int i = 0; i < n; ++i)
            {
                float tapL = 0.0f, tapR = 0.0f;
                if (i >= d1) { const auto j = static_cast<size_t>(i - d1); tapL += tmpR[j] * 0.34f; tapR += tmpL[j] * 0.32f; }
                if (i >= d2) { const auto j = static_cast<size_t>(i - d2); tapL += tmpL[j] * 0.25f; tapR -= tmpR[j] * 0.26f; }
                if (i >= d3) { const auto j = static_cast<size_t>(i - d3); tapL -= tmpR[j] * 0.19f; tapR += tmpL[j] * 0.20f; }
                if (i >= d4) { const auto j = static_cast<size_t>(i - d4); tapL += tmpL[j] * 0.14f; tapR += tmpR[j] * 0.15f; }
                L[i] = L[i] * (1.0f - mix * 0.35f) + tapL * mix;
                R[i] = R[i] * (1.0f - mix * 0.35f) + tapR * mix;
            }
        }
    }

    SampleBank::SampleBank()
    {
        formatManager.registerBasicFormats();

        factorySamples[0] = synthBowedGlass();
        factorySamples[1] = synthNordicStrings();
        factorySamples[2] = synthCathedralChoir();
        factorySamples[3] = synthFeltPiano();
        factorySamples[4] = synthSubmergedBrass();
        factorySamples[5] = synthMetallophone();
        factorySamples[6] = synthAnalogTapeDrift();
        factorySamples[7] = synthEolianHarp();
        factorySamples[8] = synthChamberViolins();
        factorySamples[9] = synthSoloCelloElegy();
        factorySamples[10] = synthAltoFlutesWinds();
        factorySamples[11] = synthContrabassTimpani();
    }

    const SampleData* SampleBank::getSampleRaw(int index) const noexcept
    {
        if (index == kUserSourceIndex)
        {
            // Publish-and-revalidate (hazard pointer), seq_cst so the message thread sees it
            // before it frees a retired sample. The loop only repeats if a load swapped meanwhile.
            const SampleData* raw = userSampleRaw.load();
            while (raw != nullptr)
            {
                audioHazard.store(raw);
                const SampleData* again = userSampleRaw.load();
                if (again == raw)
                    return raw;
                raw = again;
            }
            return factorySamples[0].get();
        }
        const int clamped = std::clamp(index, 0, kNumFactorySources - 1);
        return factorySamples[static_cast<size_t>(clamped)].get();
    }

    std::shared_ptr<const SampleData> SampleBank::getSample(int index) const
    {
        if (index == kUserSourceIndex)
        {
#if !NT_JUCE_IN_PROCESS
            const juce::SpinLock::ScopedLockType lock(userLock);
#endif
            if (userSample != nullptr)
                return userSample;
            return factorySamples[0];
        }
        const int clamped = std::clamp(index, 0, kNumFactorySources - 1);
        return factorySamples[static_cast<size_t>(clamped)];
    }

    juce::String SampleBank::getUserSampleName() const
    {
        const juce::SpinLock::ScopedLockType lock(userLock);
        return userSample ? userSample->name : juce::String("Drop Audio...");
    }

    bool SampleBank::loadUserSample(const juce::File& file, juce::String& errorOut)
    {
        if (!file.existsAsFile())
        {
            errorOut = "File does not exist.";
            return false;
        }

        std::unique_ptr<juce::AudioFormatReader> reader(formatManager.createReaderFor(file));
        if (reader == nullptr)
        {
            errorOut = "Unsupported audio format.";
            return false;
        }

        if (reader->numChannels == 0 || !std::isfinite(reader->sampleRate) || reader->sampleRate <= 0.0)
        {
            errorOut = "Audio file has no playable channels.";
            return false;
        }

        // Cap at 30 seconds for safe memory footprint in granular buffer
        const int64_t maxSamples = static_cast<int64_t>(reader->sampleRate * 30.0);
        const int numSamples = static_cast<int>(std::min<int64_t>(reader->lengthInSamples, maxSamples));
        if (numSamples < 64)
        {
            errorOut = "Audio file is too short.";
            return false;
        }

        auto data = std::make_shared<SampleData>();
        data->name = file.getFileNameWithoutExtension();
        data->category = "User";
        data->sampleRate = reader->sampleRate > 0 ? reader->sampleRate : 48000.0;
        data->rootMidiNote = 60;
        data->buffer.setSize(2, numSamples);

        juce::AudioBuffer<float> raw(static_cast<int>(reader->numChannels), numSamples);
        if (!reader->read(&raw, 0, numSamples, 0, true, true) || raw.getNumChannels() <= 0)
        {
            errorOut = "Failed to read audio file.";
            return false;
        }

        if (raw.getNumChannels() == 1)
        {
            data->buffer.copyFrom(0, 0, raw, 0, 0, numSamples);
            data->buffer.copyFrom(1, 0, raw, 0, 0, numSamples);
        }
        else
        {
            data->buffer.copyFrom(0, 0, raw, 0, 0, numSamples);
            data->buffer.copyFrom(1, 0, raw, 1, 0, numSamples);
        }

        normalizeAndFadeEdges(data->buffer, 0.90f);
        computePeaks(*data);

        std::vector<std::shared_ptr<const SampleData>> toFree;
        {
            const juce::SpinLock::ScopedLockType lock(userLock);
            if (userSample != nullptr)
                retiredUserSamples.push_back(userSample); // Retain off-thread so audio thread never frees
            userSample = std::move(data);
            userSampleRaw.store(userSample.get());

            // Release retired samples the audio thread no longer holds. The audio thread
            // publishes the sample it uses in audioHazard before it dereferences it.
            const SampleData* inUse = audioHazard.load();
            for (auto it = retiredUserSamples.begin(); it != retiredUserSamples.end();)
            {
                if (it->get() != inUse) { toFree.push_back(std::move(*it)); it = retiredUserSamples.erase(it); }
                else ++it;
            }
        }
        toFree.clear(); // free the buffers on the message thread, outside the lock
        userSampleLoaded.store(true, std::memory_order_release);
        return true;
    }

    void SampleBank::computePeaks(SampleData& data)
    {
        const int total = data.buffer.getNumSamples();
        data.waveformPeaks.assign(kPeakBins, 0.0f);
        if (total <= 0) return;

        const auto* L = data.buffer.getReadPointer(0);
        const auto* R = data.buffer.getReadPointer(1);

        for (int b = 0; b < kPeakBins; ++b)
        {
            const int start = (b * total) / kPeakBins;
            const int end = std::max(start + 1, ((b + 1) * total) / kPeakBins);
            float peak = 0.0f;
            for (int i = start; i < end && i < total; ++i)
            {
                const float v = 0.5f * (std::abs(L[i]) + std::abs(R[i]));
                if (v > peak) peak = v;
            }
            data.waveformPeaks[static_cast<size_t>(b)] = peak;
        }
    }

    void SampleBank::normalizeAndFadeEdges(juce::AudioBuffer<float>& buf, float targetPeak)
    {
        const int n = buf.getNumSamples();
        float maxVal = 1e-6f;
        for (int ch = 0; ch < buf.getNumChannels(); ++ch)
        {
            const float mag = buf.getMagnitude(ch, 0, n);
            if (mag > maxVal) maxVal = mag;
        }
        const float gain = targetPeak / maxVal;
        buf.applyGain(gain);

        const int fadeLen = std::min(n / 16, 480);
        for (int ch = 0; ch < buf.getNumChannels(); ++ch)
        {
            auto* ptr = buf.getWritePointer(ch);
            for (int i = 0; i < fadeLen; ++i)
            {
                const float f = 0.5f * (1.0f - std::cos(static_cast<float>(kPi) * static_cast<float>(i) / static_cast<float>(fadeLen)));
                ptr[i] *= f;
                ptr[n - 1 - i] *= f;
            }
        }
    }

    // -------------------------------------------------------------------------
    // 0: Bowed Glass — Crystalline glass harmonica + gentle rosin shimmer
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthBowedGlass()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Bowed Glass";
        s->category = "Organic";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4 (261.63 Hz)

        const int len = static_cast<int>(kSr * 4.5);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        // Glass bowl partials (near-harmonic with delicate glassy 2.75x / 4.02x shimmer)
        struct Partial { double ratio; double amp; double swellFreq; double swellPhase; double pan; };
        const Partial partials[] = {
            { 1.0000, 1.00, 0.23, 0.0,  0.48 },
            { 1.0018, 0.55, 0.19, 1.2,  0.52 },
            { 2.0005, 0.42, 0.31, 0.6,  0.35 },
            { 2.7560, 0.16, 0.41, 2.1,  0.68 },
            { 3.0012, 0.22, 0.27, 1.7,  0.30 },
            { 4.0040, 0.14, 0.53, 0.9,  0.72 },
            { 5.4040, 0.07, 0.37, 2.8,  0.22 },
            { 6.0080, 0.06, 0.49, 0.3,  0.78 }
        };

        FastRng rng(1001u);
        Biquad airL, airR;
        airL.setBandpass(f0 * 4.0, 5.5);
        airR.setBandpass(f0 * 4.02, 5.5);

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            const double macroEnv = std::sin(kPi * std::clamp(t / 4.5, 0.0, 1.0));
            const double swell = 0.35 + 0.65 * std::pow(macroEnv, 0.55);

            double sumL = 0.0, sumR = 0.0;
            for (const auto& p : partials)
            {
                const double vib = 0.0022 * std::sin(kTwoPi * (3.6 + p.swellPhase) * t);
                const double phase = kTwoPi * f0 * p.ratio * (t + vib / (kTwoPi * 3.6));
                const double pEnv = 0.55 + 0.45 * std::sin(kTwoPi * p.swellFreq * t + p.swellPhase);
                const double val = std::sin(phase) * p.amp * pEnv;
                sumL += val * (1.0 - p.pan);
                sumR += val * p.pan;
            }

            // Delicate crystalline finger-on-rim air friction
            const float nL = airL.process(rng.nextBipolar()) * 0.18f;
            const float nR = airR.process(rng.nextBipolar()) * 0.18f;

            L[i] = static_cast<float>(sumL * swell) + nL * static_cast<float>(swell);
            R[i] = static_cast<float>(sumR * swell) + nR * static_cast<float>(swell);
        }

        addSubtleRoomBody(s->buffer, 0.35f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 1: Nordic Strings — Multi-voice bowed cello & viola ensemble (Landforms)
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthNordicStrings()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Nordic Strings";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 48; // C3 (130.81 Hz)

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 130.8128;
        // 6 ensemble string players (root, octave, fifth halo, slight detuning)
        struct Voice { double ratio; double detuneCents; double vibHz; double vibDepth; double pan; double amp; };
        const Voice voices[] = {
            { 1.0,  -9.0, 4.7, 0.0055, 0.22, 0.90 },
            { 1.0,  +7.5, 5.1, 0.0050, 0.78, 0.90 },
            { 1.0,  -2.5, 4.3, 0.0042, 0.45, 0.85 },
            { 2.0,  +5.5, 5.4, 0.0060, 0.30, 0.55 },
            { 2.0,  -6.0, 4.9, 0.0058, 0.70, 0.55 },
            { 1.498, +3.0, 5.2, 0.0045, 0.58, 0.26 } // Subtle fifth harmonic resonance
        };

        FastRng rng(2002u);
        Biquad body1L, body2L, body1R, body2R, bowNoiseL, bowNoiseR;
        body1L.setBandpass(290.0, 2.2);
        body2L.setBandpass(1150.0, 2.8);
        body1R.setBandpass(305.0, 2.2);
        body2R.setBandpass(1210.0, 2.8);
        bowNoiseL.setBandpass(2400.0, 1.8);
        bowNoiseR.setBandpass(2600.0, 1.8);

        double phases[6] = { 0.1, 1.4, 2.8, 0.7, 3.9, 2.1 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            // Expressive bow swell across the 5s sample
            const double bowPressure = 0.45 + 0.55 * std::sin(kPi * t / 5.0)
                                     + 0.15 * std::sin(kTwoPi * 0.42 * t);

            double outL = 0.0, outR = 0.0;
            for (int v = 0; v < 6; ++v)
            {
                const double detune = std::pow(2.0, voices[v].detuneCents / 1200.0);
                const double vib = 1.0 + voices[v].vibDepth * std::sin(kTwoPi * voices[v].vibHz * t + v);
                const double freq = f0 * voices[v].ratio * detune * vib;
                phases[v] += kTwoPi * freq / kSr;
                if (phases[v] > kTwoPi) phases[v] -= kTwoPi;

                // Additive band-limited bowed sawtooth (12 harmonics, rolling off warmly)
                double sig = 0.0;
                const double brightness = 0.65 + 0.35 * std::clamp(bowPressure, 0.0, 1.2);
                for (int h = 1; h <= 12; ++h)
                {
                    const double hAmp = std::pow(1.0 / static_cast<double>(h), 1.25)
                                      * std::exp(-0.11 * h / brightness);
                    sig += std::sin(phases[v] * h) * hAmp;
                }
                sig *= voices[v].amp;
                outL += sig * (1.0 - voices[v].pan);
                outR += sig * voices[v].pan;
            }

            const float rosinL = bowNoiseL.process(rng.nextBipolar()) * 0.065f;
            const float rosinR = bowNoiseR.process(rng.nextBipolar()) * 0.065f;

            const float rawL = static_cast<float>(outL * bowPressure) + rosinL;
            const float rawR = static_cast<float>(outR * bowPressure) + rosinR;

            L[i] = rawL * 0.62f + body1L.process(rawL) * 0.55f + body2L.process(rawL) * 0.38f;
            R[i] = rawR * 0.62f + body1R.process(rawR) * 0.55f + body2R.process(rawR) * 0.38f;
        }

        addSubtleRoomBody(s->buffer, 0.42f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 2: Cathedral Choir — Morphing vocal formants (Ooh -> Aah -> Ooh) (Pharlight)
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthCathedralChoir()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Cathedral Choir";
        s->category = "Vocal";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        FastRng rng(3003u);

        // 3 formant filters per stereo channel, smoothly morphing vowel spectrum over time
        Biquad f1L, f2L, f3L, f1R, f2R, f3R, breathL, breathR;
        breathL.setBandpass(3200.0, 1.5);
        breathR.setBandpass(3400.0, 1.5);

        double voicePhases[5] = { 0.0, 1.2, 2.5, 3.7, 5.1 };
        const double voiceDetune[5] = { -11.0, -4.5, 0.0, +5.0, +10.5 };
        const double voicePan[5]    = { 0.18, 0.36, 0.50, 0.64, 0.82 };
        const double voiceOct[5]    = { 0.5,  1.0,  1.0,  1.0,  1.0 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            const double morph = 0.5 - 0.5 * std::cos(kTwoPi * t / 5.0); // Ooh -> Aah -> Ooh

            // Update formant frequencies every 64 samples
            if ((i & 63) == 0)
            {
                const double F1 = 340.0 + morph * (720.0 - 340.0);
                const double F2 = 820.0 + morph * (1240.0 - 820.0);
                const double F3 = 2350.0 + morph * (2750.0 - 2350.0);
                f1L.setBandpass(F1, 5.2);
                f2L.setBandpass(F2, 6.0);
                f3L.setBandpass(F3, 7.5);
                f1R.setBandpass(F1 * 1.015, 5.2);
                f2R.setBandpass(F2 * 0.988, 6.0);
                f3R.setBandpass(F3 * 1.012, 7.5);
            }

            double glottalL = 0.0, glottalR = 0.0;
            for (int v = 0; v < 5; ++v)
            {
                const double vib = 1.0 + 0.0065 * std::sin(kTwoPi * (4.8 + 0.35 * v) * t + v);
                const double freq = f0 * voiceOct[v] * std::pow(2.0, voiceDetune[v] / 1200.0) * vib;
                voicePhases[v] += kTwoPi * freq / kSr;
                if (voicePhases[v] > kTwoPi) voicePhases[v] -= kTwoPi;

                // Soft glottal pulse train (rich low/mid harmonics)
                double pulse = 0.0;
                for (int h = 1; h <= 14; ++h)
                    pulse += std::sin(voicePhases[v] * h) / std::pow(static_cast<double>(h), 1.05);

                glottalL += pulse * (1.0 - voicePan[v]);
                glottalR += pulse * voicePan[v];
            }

            const float bL = breathL.process(rng.nextBipolar()) * 0.09f;
            const float bR = breathR.process(rng.nextBipolar()) * 0.09f;
            const float inL = static_cast<float>(glottalL) + bL;
            const float inR = static_cast<float>(glottalR) + bR;

            const float vocalL = f1L.process(inL) * 1.15f + f2L.process(inL) * 0.85f + f3L.process(inL) * 0.35f;
            const float vocalR = f1R.process(inR) * 1.15f + f2R.process(inR) * 0.85f + f3R.process(inR) * 0.35f;

            L[i] = vocalL + bL * 0.35f;
            R[i] = vocalR + bR * 0.35f;
        }

        addSubtleRoomBody(s->buffer, 0.50f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 3: Felt Piano — Intimate damped hammer strike + warm wood sympathetic bloom
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthFeltPiano()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Felt Piano";
        s->category = "Acoustic";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4

        const int len = static_cast<int>(kSr * 4.5);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        // Piano string stiffness inharmonicity B
        constexpr double B = 0.00028;
        FastRng rng(4004u);
        Biquad feltThumpL, feltThumpR;
        feltThumpL.setLowpass(420.0, 0.9);
        feltThumpR.setLowpass(460.0, 0.9);

        // Two intimate strikes (root C4 + sympathetic upper fifth/octave resonance at 1.8s)
        const double strikeTimes[2] = { 0.02, 1.95 };
        const double strikeMult[2]  = { 1.0,  1.0 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            double sumL = 0.0, sumR = 0.0;

            for (int st = 0; st < 2; ++st)
            {
                const double dt = t - strikeTimes[st];
                if (dt < 0.0) continue;

                const double attack = 1.0 - std::exp(-dt * 110.0);
                // 3 slightly detuned unison piano strings
                const double unisons[3] = { 0.9994, 1.0, 1.0007 };
                const double pans[3]    = { 0.34, 0.50, 0.66 };
                const double gain = (st == 0) ? 1.0 : 0.72;

                for (int h = 1; h <= 10; ++h)
                {
                    const double inharm = std::sqrt(1.0 + B * h * h);
                    const double decayRate = 0.55 + 0.42 * h * std::sqrt(static_cast<double>(h));
                    const double env = attack * std::exp(-dt * decayRate) * gain;
                    // Felt hammer strongly attenuates upper partials
                    const double amp = 1.0 / std::pow(static_cast<double>(h), 1.85);

                    for (int u = 0; u < 3; ++u)
                    {
                        const double f = f0 * strikeMult[st] * h * inharm * unisons[u];
                        const double val = std::sin(kTwoPi * f * dt) * amp * env;
                        sumL += val * (1.0 - pans[u]);
                        sumR += val * pans[u];
                    }
                }

                // Soft wooden felt hammer mechanical thump
                if (dt < 0.08)
                {
                    const float thumpEnv = static_cast<float>(std::exp(-dt * 55.0)) * 0.22f;
                    sumL += feltThumpL.process(rng.nextBipolar()) * thumpEnv;
                    sumR += feltThumpR.process(rng.nextBipolar()) * thumpEnv;
                }
            }

            // Warm subtle lower octave sympathetic pedal resonance
            const double sympEnv = (1.0 - std::exp(-t * 1.4)) * std::exp(-t * 0.35) * 0.24;
            const double symp = std::sin(kTwoPi * (f0 * 0.5) * t) * sympEnv;
            L[i] = static_cast<float>(sumL + symp * 0.55);
            R[i] = static_cast<float>(sumR + symp * 0.45);
        }

        addSubtleRoomBody(s->buffer, 0.30f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 4: Submerged Brass — Warm cinematic French horn & low brass swell
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthSubmergedBrass()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Submerged Brass";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 48; // C3

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 130.8128;
        Biquad lpL, lpR;
        double ph[4] = { 0.0, 1.1, 2.3, 4.0 };
        const double det[4] = { -6.0, +4.0, -2.0, +7.0 };
        const double mult[4] = { 0.5, 1.0, 1.0, 1.0 }; // Deep contrabass + 3 horns
        const double pan[4] = { 0.50, 0.28, 0.72, 0.46 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            // Dramatic cinematic brass bloom cresting near 60% of sample
            const double swell = std::pow(std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0)), 1.35);

            if ((i & 31) == 0)
            {
                const double cutoff = 260.0 + swell * 1350.0;
                lpL.setLowpass(cutoff, 1.15);
                lpR.setLowpass(cutoff * 1.04, 1.15);
            }

            double sumL = 0.0, sumR = 0.0;
            for (int v = 0; v < 4; ++v)
            {
                const double drift = 1.0 + 0.0028 * std::sin(kTwoPi * (0.35 + 0.12 * v) * t + v);
                const double freq = f0 * mult[v] * std::pow(2.0, det[v] / 1200.0) * drift;
                ph[v] += kTwoPi * freq / kSr;
                if (ph[v] > kTwoPi) ph[v] -= kTwoPi;

                // Warm brassy harmonic stack
                double sig = 0.0;
                for (int h = 1; h <= 14; ++h)
                {
                    const double hGain = (1.0 / std::pow(static_cast<double>(h), 0.92))
                                       * std::pow(swell + 0.15, 0.22 * h);
                    sig += std::sin(ph[v] * h) * hGain;
                }
                const double w = (v == 0) ? 0.65 : 0.85;
                sumL += sig * w * (1.0 - pan[v]);
                sumR += sig * w * pan[v];
            }

            // Gentle brass saturation warmth
            const float fL = lpL.process(std::tanh(static_cast<float>(sumL * 0.38)));
            const float fR = lpR.process(std::tanh(static_cast<float>(sumR * 0.38)));
            L[i] = fL;
            R[i] = fR;
        }

        addSubtleRoomBody(s->buffer, 0.48f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 5: Metallophone — Struck bronze celesta / gamelan partials (Cycles)
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthMetallophone()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Metallophone";
        s->category = "Percussion";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4

        const int len = static_cast<int>(kSr * 4.5);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        // Metallic resonant bar modes + harmonic octave/fifth shimmering chimes
        struct Mode { double ratio; double amp; double decay; double pan; };
        const Mode modes[] = {
            { 1.000, 1.00, 0.68, 0.48 },
            { 1.002, 0.60, 0.72, 0.54 }, // Beat pair (gamelan ombak shimmer)
            { 2.000, 0.45, 0.95, 0.32 },
            { 2.756, 0.32, 1.65, 0.70 },
            { 3.000, 0.25, 1.25, 0.25 },
            { 4.000, 0.22, 1.90, 0.76 },
            { 5.404, 0.15, 2.80, 0.38 },
            { 6.810, 0.09, 3.60, 0.64 },
            { 8.933, 0.06, 4.80, 0.50 }
        };

        // 3 rhythmic metallic mallet strikes across the timeline (C4, G4, C5)
        // Makes Cycles-style PULSE mode & scrubbing come alive!
        const double strikes[3] = { 0.01, 1.50, 3.00 };
        const double pitches[3] = { 1.0,  1.4983, 2.0 };
        const double gains[3]   = { 1.0,  0.65,   0.52 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            double sumL = 0.0, sumR = 0.0;

            for (int k = 0; k < 3; ++k)
            {
                const double dt = t - strikes[k];
                if (dt < 0.0) continue;
                const double atk = 1.0 - std::exp(-dt * 420.0);

                for (const auto& m : modes)
                {
                    const double env = atk * std::exp(-dt * m.decay) * gains[k];
                    const double v = std::sin(kTwoPi * f0 * pitches[k] * m.ratio * dt) * m.amp * env;
                    sumL += v * (1.0 - m.pan);
                    sumR += v * m.pan;
                }
            }

            L[i] = static_cast<float>(sumL);
            R[i] = static_cast<float>(sumR);
        }

        addSubtleRoomBody(s->buffer, 0.36f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 6: Analog Tape Drift — Lush Juno/CS-80 polysynth pad with tape wow/flutter
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthAnalogTapeDrift()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Analog Tape Drift";
        s->category = "Synth";
        s->sampleRate = kSr;
        s->rootMidiNote = 48; // C3

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 130.8128;
        // Rich fifth + octave + 9th ambient chordal pad oscillators
        const double ratios[6]  = { 0.5, 1.0, 1.0, 1.4983, 2.0, 2.2449 };
        const double detunes[6] = { 0.0, -8.5, +8.5, -4.0, +6.0, -5.5 };
        const double pans[6]    = { 0.5, 0.15, 0.85, 0.32, 0.68, 0.44 };
        const double amps[6]    = { 0.55, 0.85, 0.85, 0.42, 0.52, 0.24 };
        double ph[6] = { 0.0, 0.9, 2.1, 3.3, 4.4, 1.6 };

        Biquad lpL, lpR;
        FastRng rng(6006u);

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            // Tape wow (0.45 Hz) + gentle flutter (6.3 Hz)
            const double tapePitch = 1.0 + 0.0038 * std::sin(kTwoPi * 0.45 * t)
                                         + 0.0009 * std::sin(kTwoPi * 6.3 * t);

            if ((i & 31) == 0)
            {
                const double sweep = 750.0 + 1450.0 * (0.5 - 0.5 * std::cos(kTwoPi * 0.22 * t));
                lpL.setLowpass(sweep, 1.35);
                lpR.setLowpass(sweep * 1.06, 1.35);
            }

            double sumL = 0.0, sumR = 0.0;
            for (int v = 0; v < 6; ++v)
            {
                const double freq = f0 * ratios[v] * std::pow(2.0, detunes[v] / 1200.0) * tapePitch;
                ph[v] += kTwoPi * freq / kSr;
                if (ph[v] > kTwoPi) ph[v] -= kTwoPi;

                // Warm analog PWM / soft saw harmonic blend
                double sig = 0.0;
                for (int h = 1; h <= 9; ++h)
                    sig += std::sin(ph[v] * h) * (1.0 / static_cast<double>(h));
                sig *= amps[v];
                sumL += sig * (1.0 - pans[v]);
                sumR += sig * pans[v];
            }

            // Gentle tape hiss & warm saturation
            const float hiss = rng.nextBipolar() * 0.008f;
            L[i] = std::tanh(lpL.process(static_cast<float>(sumL * 0.42)) + hiss);
            R[i] = std::tanh(lpR.process(static_cast<float>(sumR * 0.42)) + hiss);
        }

        addSubtleRoomBody(s->buffer, 0.35f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 7: Eolian Harp — Shimmering plucked harp/koto harmonics in C Lydian/Pentatonic
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthEolianHarp()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Eolian Harp";
        s->category = "Plucked";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4

        const int len = static_cast<int>(kSr * 4.5);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        // Arpeggiated harp plucks (C4, G4, D5, E5, G5, C5)
        struct Pluck { double time; double ratio; double pan; double amp; };
        const Pluck plucks[] = {
            { 0.02, 1.0000, 0.35, 1.00 },
            { 0.65, 1.4983, 0.68, 0.85 },
            { 1.30, 2.2449, 0.26, 0.78 },
            { 1.95, 2.5198, 0.74, 0.75 },
            { 2.65, 2.9966, 0.40, 0.70 },
            { 3.30, 2.0000, 0.60, 0.82 }
        };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            double sumL = 0.0, sumR = 0.0;

            for (const auto& pl : plucks)
            {
                const double dt = t - pl.time;
                if (dt < 0.0) continue;

                const double atk = 1.0 - std::exp(-dt * 320.0);
                double sig = 0.0;
                for (int h = 1; h <= 8; ++h)
                {
                    const double decay = 0.85 + 0.55 * h;
                    const double amp = 1.0 / std::pow(static_cast<double>(h), 1.45);
                    sig += std::sin(kTwoPi * f0 * pl.ratio * h * dt) * amp * std::exp(-dt * decay);
                }
                sig *= atk * pl.amp;
                sumL += sig * (1.0 - pl.pan);
                sumR += sig * pl.pan;
            }

            L[i] = static_cast<float>(sumL);
            R[i] = static_cast<float>(sumR);
        }

        addSubtleRoomBody(s->buffer, 0.44f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 8: Chamber Violins — Lush 8-player divisi orchestral violin section
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthChamberViolins()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Chamber Violins";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4 (261.63 Hz)

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        struct Player { double ratio; double detuneCents; double vibHz; double pan; double amp; };
        const Player players[] = {
            { 1.0, -11.0, 4.9, 0.16, 0.85 },
            { 1.0,  -6.2, 5.2, 0.28, 0.90 },
            { 1.0,  -1.8, 4.7, 0.40, 0.92 },
            { 1.0,  +2.4, 5.4, 0.56, 0.90 },
            { 1.0,  +6.8, 5.0, 0.70, 0.88 },
            { 1.0, +11.4, 4.8, 0.84, 0.82 },
            { 2.0,  -4.5, 5.5, 0.34, 0.42 }, // High divisi octave shimmer
            { 2.0,  +5.0, 5.1, 0.66, 0.42 }
        };

        FastRng rng(8008u);
        Biquad b1L, b2L, b3L, b1R, b2R, b3R, rosinL, rosinR;
        b1L.setBandpass(295.0, 2.2);  b2L.setBandpass(550.0, 2.5);  b3L.setBandpass(2380.0, 3.0);
        b1R.setBandpass(308.0, 2.2);  b2R.setBandpass(575.0, 2.5);  b3R.setBandpass(2460.0, 3.0);
        rosinL.setBandpass(3600.0, 1.6);
        rosinR.setBandpass(3850.0, 1.6);

        double ph[8] = { 0.2, 1.1, 2.4, 3.5, 4.7, 5.6, 0.8, 2.9 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            const double swell = 0.38 + 0.62 * std::pow(std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0)), 0.75);
            const double vibBloom = std::clamp((t - 0.25) / 0.9, 0.0, 1.0);

            double sumL = 0.0, sumR = 0.0;
            for (int p = 0; p < 8; ++p)
            {
                const double det = std::pow(2.0, players[p].detuneCents / 1200.0);
                const double vib = 1.0 + (0.0085 * vibBloom) * std::sin(kTwoPi * players[p].vibHz * t + p * 0.9);
                const double freq = f0 * players[p].ratio * det * vib;
                ph[p] += kTwoPi * freq / kSr;
                if (ph[p] > kTwoPi) ph[p] -= kTwoPi;

                double sig = 0.0;
                for (int h = 1; h <= 13; ++h)
                {
                    const double amp = std::pow(1.0 / static_cast<double>(h), 1.18)
                                     * std::exp(-0.095 * h / (0.65 + 0.35 * swell));
                    sig += std::sin(ph[p] * h) * amp;
                }
                sig *= players[p].amp;
                sumL += sig * (1.0 - players[p].pan);
                sumR += sig * players[p].pan;
            }

            const float rL = rosinL.process(rng.nextBipolar()) * 0.06f * static_cast<float>(swell);
            const float rR = rosinR.process(rng.nextBipolar()) * 0.06f * static_cast<float>(swell);
            const float inL = static_cast<float>(sumL * swell) + rL;
            const float inR = static_cast<float>(sumR * swell) + rR;

            L[i] = inL * 0.56f + b1L.process(inL) * 0.45f + b2L.process(inL) * 0.38f + b3L.process(inL) * 0.28f;
            R[i] = inR * 0.56f + b1R.process(inR) * 0.45f + b2R.process(inR) * 0.38f + b3R.process(inR) * 0.28f;
        }

        addSubtleRoomBody(s->buffer, 0.46f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 9: Solo Cello Elegy — Intimate expressive solo concert cello with woody chest
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthSoloCelloElegy()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Solo Cello Elegy";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 48; // C3 (130.81 Hz)

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 130.8128;
        FastRng rng(9009u);
        Biquad wood1L, wood2L, wood3L, wood1R, wood2R, wood3R, bowAir;
        wood1L.setBandpass(185.0, 2.4);  wood2L.setBandpass(440.0, 2.8);  wood3L.setBandpass(1080.0, 3.0);
        wood1R.setBandpass(192.0, 2.4);  wood2R.setBandpass(455.0, 2.8);  wood3R.setBandpass(1120.0, 3.0);
        bowAir.setBandpass(2100.0, 1.8);

        double phase = 0.0;
        double sympPhase = 0.4; // Open-string G2 sympathetic resonance

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            // Two expressive lyrical bow arcs across 5 seconds
            const double arc = 0.42 + 0.58 * std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0))
                             + 0.18 * std::sin(kTwoPi * 0.38 * t);
            const double vibBloom = std::clamp((t - 0.35) / 0.85, 0.0, 1.0);
            const double vib = 1.0 + (0.0105 * vibBloom) * std::sin(kTwoPi * 5.25 * t);

            phase += kTwoPi * (f0 * vib) / kSr;
            if (phase > kTwoPi) phase -= kTwoPi;
            sympPhase += kTwoPi * (f0 * 1.4983) / kSr;
            if (sympPhase > kTwoPi) sympPhase -= kTwoPi;

            double sig = 0.0;
            const double bright = 0.55 + 0.45 * std::clamp(arc, 0.0, 1.15);
            for (int h = 1; h <= 16; ++h)
            {
                const double amp = std::pow(1.0 / static_cast<double>(h), 1.12)
                                 * std::exp(-0.085 * h / bright);
                sig += std::sin(phase * h) * amp;
            }
            sig += std::sin(sympPhase) * 0.09; // Warm sympathetic overtone

            const float rosin = bowAir.process(rng.nextBipolar()) * 0.055f * static_cast<float>(arc);
            const float raw = static_cast<float>(sig * arc) + rosin;

            // Subtle stereo close-mic + room-mic wooden cello perspective
            L[i] = raw * 0.52f + wood1L.process(raw) * 0.58f + wood2L.process(raw) * 0.44f + wood3L.process(raw) * 0.28f;
            R[i] = raw * 0.48f + wood1R.process(raw) * 0.55f + wood2R.process(raw) * 0.46f + wood3R.process(raw) * 0.30f;
        }

        addSubtleRoomBody(s->buffer, 0.38f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 10: Alto Flutes & Winds — Breathy Nordic woodwind ensemble (Landforms)
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthAltoFlutesWinds()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Alto Flutes & Winds";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 60; // C4

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 261.6256;
        FastRng rng(1010u);

        Biquad breath1L, breath1R, breathHighL, breathHighR;
        breath1L.setBandpass(f0 * 2.0, 4.5);
        breath1R.setBandpass(f0 * 2.02, 4.5);
        breathHighL.setBandpass(2800.0, 1.4);
        breathHighR.setBandpass(3100.0, 1.4);

        // 2 Alto Flutes (C4) + 1 Bass Clarinet (C3, odd-harmonic velvet) + 1 Flute fifth halo
        const double ratios[4]  = { 0.5,   1.0,   1.0,    1.4983 };
        const double detunes[4] = { -3.5, -5.0,  +5.5,   +2.5 };
        const double pans[4]    = { 0.54,  0.26,  0.74,   0.42 };
        const double amps[4]    = { 0.65,  0.90,  0.88,   0.30 };
        double ph[4] = { 0.0, 1.3, 2.7, 4.1 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            const double breathEnv = 0.32 + 0.68 * std::pow(std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0)), 0.72);
            const double chiff = std::exp(-t * 5.5) * 0.45 + 0.18;

            double sumL = 0.0, sumR = 0.0;
            for (int v = 0; v < 4; ++v)
            {
                const double vib = 1.0 + 0.0055 * std::sin(kTwoPi * (4.4 + 0.3 * v) * t + v);
                const double freq = f0 * ratios[v] * std::pow(2.0, detunes[v] / 1200.0) * vib;
                ph[v] += kTwoPi * freq / kSr;
                if (ph[v] > kTwoPi) ph[v] -= kTwoPi;

                double sig = 0.0;
                if (v == 0)
                {
                    // Bass clarinet: warm hollow odd harmonics (1, 3, 5, 7)
                    sig = std::sin(ph[v]) * 1.0
                        + std::sin(ph[v] * 3.0) * 0.34
                        + std::sin(ph[v] * 5.0) * 0.14
                        + std::sin(ph[v] * 7.0) * 0.05;
                }
                else
                {
                    // Alto flute: pure velvety fundamental + soft 2nd & 3rd overtones
                    sig = std::sin(ph[v]) * 1.0
                        + std::sin(ph[v] * 2.0) * 0.28 * breathEnv
                        + std::sin(ph[v] * 3.0) * 0.09 * breathEnv
                        + std::sin(ph[v] * 4.0) * 0.03;
                }
                sig *= amps[v];
                sumL += sig * (1.0 - pans[v]);
                sumR += sig * pans[v];
            }

            // Airy flute embouchure breath noise
            const float n1 = rng.nextBipolar();
            const float n2 = rng.nextBipolar();
            const float airL = (breath1L.process(n1) * 0.28f + breathHighL.process(n1) * 0.14f) * static_cast<float>(chiff * breathEnv);
            const float airR = (breath1R.process(n2) * 0.28f + breathHighR.process(n2) * 0.14f) * static_cast<float>(chiff * breathEnv);

            L[i] = static_cast<float>(sumL * breathEnv) + airL;
            R[i] = static_cast<float>(sumR * breathEnv) + airR;
        }

        addSubtleRoomBody(s->buffer, 0.50f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }

    // -------------------------------------------------------------------------
    // 11: Contrabass & Timpani — Monumental low orchestral section + warm timpani roll
    // -------------------------------------------------------------------------
    std::shared_ptr<SampleData> SampleBank::synthContrabassTimpani()
    {
        auto s = std::make_shared<SampleData>();
        s->name = "Contrabass & Timpani";
        s->category = "Orchestral";
        s->sampleRate = kSr;
        s->rootMidiNote = 36; // C2 (65.41 Hz)

        const int len = static_cast<int>(kSr * 5.0);
        s->buffer.setSize(2, len);
        s->buffer.clear();

        auto* L = s->buffer.getWritePointer(0);
        auto* R = s->buffer.getWritePointer(1);

        const double f0 = 65.4064; // C2
        FastRng rng(1111u);
        Biquad bodyL, bodyR, timpLp;
        bodyL.setLowpass(640.0, 0.95);
        bodyR.setLowpass(680.0, 0.95);
        timpLp.setLowpass(320.0, 1.2);

        const double detunes[5] = { -8.0, -3.5, 0.0, +4.0, +8.5 };
        const double pans[5]    = { 0.24, 0.38, 0.50, 0.62, 0.76 };
        const double mults[5]   = { 1.0,  1.0,  1.0,  2.0,  2.0 }; // Contrabass + Cello octave
        double ph[5] = { 0.0, 1.5, 3.1, 0.7, 2.2 };

        for (int i = 0; i < len; ++i)
        {
            const double t = static_cast<double>(i) / kSr;
            const double swell = 0.45 + 0.55 * std::pow(std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0)), 0.85);

            double sumL = 0.0, sumR = 0.0;
            for (int v = 0; v < 5; ++v)
            {
                const double vib = 1.0 + 0.0032 * std::sin(kTwoPi * (3.6 + 0.25 * v) * t + v);
                const double freq = f0 * mults[v] * std::pow(2.0, detunes[v] / 1200.0) * vib;
                ph[v] += kTwoPi * freq / kSr;
                if (ph[v] > kTwoPi) ph[v] -= kTwoPi;

                double sig = 0.0;
                for (int h = 1; h <= 10; ++h)
                    sig += std::sin(ph[v] * h) * (1.0 / std::pow(static_cast<double>(h), 1.15));

                const double w = (v < 3) ? 1.0 : 0.52;
                sumL += sig * w * (1.0 - pans[v]);
                sumR += sig * w * pans[v];
            }

            // Warm concert timpani roll swell (C2 membrane modes: 1.0, 1.50, 1.98)
            const double rollPulse = 0.65 + 0.35 * std::sin(kTwoPi * 11.5 * t);
            const double timpEnv = std::pow(std::sin(kPi * std::clamp(t / 5.0, 0.0, 1.0)), 1.6) * rollPulse * 0.42;
            const double timpSig = (std::sin(kTwoPi * f0 * t) * 1.0
                                  + std::sin(kTwoPi * f0 * 1.50 * t) * 0.38
                                  + std::sin(kTwoPi * f0 * 1.98 * t) * 0.16) * timpEnv;
            const float timpFelt = timpLp.process(rng.nextBipolar()) * static_cast<float>(timpEnv) * 0.25f;

            L[i] = std::tanh(bodyL.process(static_cast<float>(sumL * swell * 0.45)) + static_cast<float>(timpSig) + timpFelt);
            R[i] = std::tanh(bodyR.process(static_cast<float>(sumR * swell * 0.45)) + static_cast<float>(timpSig) + timpFelt);
        }

        addSubtleRoomBody(s->buffer, 0.48f);
        normalizeAndFadeEdges(s->buffer);
        computePeaks(*s);
        return s;
    }
}
