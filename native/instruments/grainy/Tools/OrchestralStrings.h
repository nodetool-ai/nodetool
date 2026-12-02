#pragma once
#include <juce_audio_basics/juce_audio_basics.h>
#include "../Source/DSP/CinematicEffects.h"
#include <array>
#include <vector>
#include <cmath>
#include <algorithm>

namespace strata::demo
{
    enum class StringSection : int
    {
        Contrabass = 0,
        Celli      = 1,
        Violas     = 2,
        Violins    = 3
    };

    struct StringNoteEvent
    {
        double startSec;
        double durationSec;
        StringSection section;
        int midiNote;
        float velocity;      // 0..1
        bool spiccato = false;
        bool legato = false; // Smooth portamento glide for violin melodies
    };

    /**
     * Cinematic 4-Section Orchestral String Ensemble Synthesizer
     * (Contrabass, Celli, Violas, First Violins) with acoustic wooden body formants,
     * delayed human vibrato bloom, bow rosin air, legato portamento, spiccato articulation,
     * authentic concert-hall stereo seating, and warm FDN hall reverb.
     */
    class CinematicStringOrchestra
    {
    public:
        void prepare(double sr, int maxBlockSize)
        {
            sampleRate = std::max(8000.0, sr);
            hallReverb.prepare(sampleRate, maxBlockSize);
            hallReverb.reset();
            voices.clear();
            voices.resize(28);
            for (auto& v : voices) v.prepare(sampleRate);
            legatoViolin.prepare(sampleRate);
            legatoViolin.initSection(StringSection::Violins);
        }

        void addNote(const StringNoteEvent& ev)
        {
            score.push_back(ev);
        }

        void finalizeScore()
        {
            std::sort(score.begin(), score.end(), [](const StringNoteEvent& a, const StringNoteEvent& b)
            {
                return a.startSec < b.startSec;
            });
            cursor = 0;
        }

        void renderBlock(juce::AudioBuffer<float>& out, double blockStartSec)
        {
            const int numSamples = out.getNumSamples();
            const double blockEndSec = blockStartSec + static_cast<double>(numSamples) / sampleRate;

            out.clear();

            // Trigger any notes starting within this frame
            while (cursor < score.size() && score[cursor].startSec < blockEndSec)
            {
                const auto& ev = score[cursor++];
                if (ev.legato && ev.section == StringSection::Violins)
                {
                    legatoViolin.triggerLegato(ev.midiNote, ev.velocity, ev.durationSec);
                }
                else
                {
                    triggerPolyVoice(ev);
                }
            }

            auto* L = out.getWritePointer(0);
            auto* R = out.getWritePointer(1);

            for (int n = 0; n < numSamples; ++n)
            {
                float sumL = 0.0f, sumR = 0.0f;

                for (auto& v : voices)
                {
                    if (!v.active) continue;
                    float vl = 0.0f, vr = 0.0f;
                    v.processSample(vl, vr);
                    sumL += vl;
                    sumR += vr;
                }

                if (legatoViolin.active)
                {
                    float vl = 0.0f, vr = 0.0f;
                    legatoViolin.processSample(vl, vr);
                    sumL += vl;
                    sumR += vr;
                }

                L[n] = sumL * 0.48f;
                R[n] = sumR * 0.48f;
            }

            // Lush organic Scoring Stage Hall Reverb (zero shimmer — pure warm acoustic space)
            strata::dsp::EffectsParams hall;
            hall.tapeWarmth    = 0.24f;
            hall.delayMix      = 0.0f;
            hall.delayFeedback = 0.0f;
            hall.reverbMix     = 0.44f;
            hall.reverbDecay   = 0.85f;
            hall.reverbDamp    = 0.52f;
            hall.shimmerAmount = 0.0f;
            hall.reverbFreeze  = false;
            hall.stereoWidth   = 1.18f;
            hall.masterGainDb  = 0.0f;
            hallReverb.process(out, hall);
        }

    private:
        struct Biquad
        {
            float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
            float z1 = 0, z2 = 0;

            void reset() noexcept { z1 = z2 = 0.0f; }

            void setBandpass(double sr, double freq, double q) noexcept
            {
                const double w0 = 6.28318530717958647692 * std::clamp(freq, 30.0, sr * 0.42) / sr;
                const double alpha = std::sin(w0) / (2.0 * q);
                const double a0 = 1.0 + alpha;
                b0 = static_cast<float>(alpha / a0);
                b1 = 0.0f;
                b2 = static_cast<float>(-alpha / a0);
                a1 = static_cast<float>((-2.0 * std::cos(w0)) / a0);
                a2 = static_cast<float>((1.0 - alpha) / a0);
            }

            void setLowpass(double sr, double freq, double q) noexcept
            {
                const double w0 = 6.28318530717958647692 * std::clamp(freq, 40.0, sr * 0.42) / sr;
                const double cosw = std::cos(w0);
                const double alpha = std::sin(w0) / (2.0 * q);
                const double a0 = 1.0 + alpha;
                b0 = static_cast<float>(((1.0 - cosw) * 0.5) / a0);
                b1 = static_cast<float>((1.0 - cosw) / a0);
                b2 = b0;
                a1 = static_cast<float>((-2.0 * cosw) / a0);
                a2 = static_cast<float>((1.0 - alpha) / a0);
            }

            inline float process(float x) noexcept
            {
                const float y = b0 * x + z1;
                z1 = b1 * x - a1 * y + z2;
                z2 = b2 * x - a2 * y;
                return y;
            }
        };

        struct EnsembleVoice
        {
            static constexpr int kPlayers = 6;
            bool active = false;
            StringSection section = StringSection::Celli;
            double sampleRate = 48000.0;

            double currentFreq = 220.0;
            double targetFreq = 220.0;
            double glideCoeff = 0.0005;

            float velocity = 0.8f;
            float env = 0.0f;
            float envTarget = 0.0f;
            double ageSec = 0.0;
            double holdDurSec = 2.0;
            bool spiccato = false;
            bool releasing = false;

            std::array<double, kPlayers> phases {};
            std::array<double, kPlayers> vibPhases {};
            uint32_t rng = 0x12345678u;

            Biquad body1, body2, body3, lpFilter, rosinFilter;
            float sectionPan = 0.5f;
            float sectionGain = 1.0f;
            int maxHarmonics = 12;

            void prepare(double sr)
            {
                sampleRate = sr;
                active = false;
                rng = 0x51A7A001u;
                for (int i = 0; i < kPlayers; ++i)
                {
                    phases[static_cast<size_t>(i)] = static_cast<double>(i) * 1.13;
                    vibPhases[static_cast<size_t>(i)] = static_cast<double>(i) * 1.57;
                }
            }

            void initSection(StringSection sec)
            {
                section = sec;
                body1.reset(); body2.reset(); body3.reset(); lpFilter.reset(); rosinFilter.reset();

                switch (sec)
                {
                    case StringSection::Contrabass:
                        body1.setBandpass(sampleRate, 92.0,  1.8);
                        body2.setBandpass(sampleRate, 215.0, 2.2);
                        body3.setBandpass(sampleRate, 460.0, 2.5);
                        lpFilter.setLowpass(sampleRate, 720.0, 0.72);
                        rosinFilter.setBandpass(sampleRate, 1450.0, 1.5);
                        sectionPan = 0.62f;
                        sectionGain = 1.15f;
                        maxHarmonics = 9;
                        break;

                    case StringSection::Celli:
                        body1.setBandpass(sampleRate, 185.0, 2.1);
                        body2.setBandpass(sampleRate, 440.0, 2.5);
                        body3.setBandpass(sampleRate, 1080.0, 2.8);
                        lpFilter.setLowpass(sampleRate, 2400.0, 0.75);
                        rosinFilter.setBandpass(sampleRate, 2200.0, 1.6);
                        sectionPan = 0.68f;
                        sectionGain = 0.88f;
                        maxHarmonics = 12;
                        break;

                    case StringSection::Violas:
                        body1.setBandpass(sampleRate, 285.0, 2.2);
                        body2.setBandpass(sampleRate, 690.0, 2.6);
                        body3.setBandpass(sampleRate, 1620.0, 3.0);
                        lpFilter.setLowpass(sampleRate, 3200.0, 0.75);
                        rosinFilter.setBandpass(sampleRate, 2800.0, 1.6);
                        sectionPan = 0.42f;
                        sectionGain = 0.72f;
                        maxHarmonics = 12;
                        break;

                    case StringSection::Violins:
                        body1.setBandpass(sampleRate, 295.0, 2.2);
                        body2.setBandpass(sampleRate, 550.0, 2.5);
                        body3.setBandpass(sampleRate, 2380.0, 3.2);
                        lpFilter.setLowpass(sampleRate, 5200.0, 0.78);
                        rosinFilter.setBandpass(sampleRate, 3600.0, 1.5);
                        sectionPan = 0.28f;
                        sectionGain = 0.85f;
                        maxHarmonics = 14;
                        break;
                }
            }

            void trigger(const StringNoteEvent& ev, uint32_t seedOffset)
            {
                initSection(ev.section);
                active = true;
                spiccato = ev.spiccato;
                releasing = false;
                ageSec = 0.0;
                holdDurSec = std::max(0.08, ev.durationSec);
                velocity = std::clamp(ev.velocity, 0.1f, 1.0f);
                env = 0.0f;
                envTarget = 1.0f;
                currentFreq = targetFreq = 440.0 * std::pow(2.0, (static_cast<double>(ev.midiNote) - 69.0) / 12.0);
                glideCoeff = 1.0;
                rng = 0x9E3779B9u ^ seedOffset;
            }

            void triggerLegato(int midiNote, float vel, double durSec)
            {
                const double nextFreq = 440.0 * std::pow(2.0, (static_cast<double>(midiNote) - 69.0) / 12.0);
                if (!active || env < 0.05f)
                {
                    initSection(StringSection::Violins);
                    currentFreq = nextFreq;
                    env = 0.0f;
                }
                else
                {
                    // Gentle bow-change dip for realistic expressive legato phrasing
                    env *= 0.82f;
                }
                active = true;
                spiccato = false;
                releasing = false;
                ageSec = 0.0;
                holdDurSec = std::max(0.15, durSec);
                velocity = std::clamp(vel, 0.1f, 1.0f);
                targetFreq = nextFreq;
                // ~55ms soulful portamento slide between melody notes
                glideCoeff = 1.0 - std::exp(-1.0 / (sampleRate * 0.055));
                envTarget = 1.0f;
            }

            inline float nextNoise() noexcept
            {
                rng = rng * 1664525u + 1013904223u;
                return (static_cast<float>((rng >> 8) & 0x00FFFFFFu) / 8388608.0f) - 1.0f;
            }

            inline void processSample(float& outL, float& outR) noexcept
            {
                static constexpr double kDetuneCents[kPlayers] = { -11.5, -5.8, -1.6, +2.1, +6.2, +11.2 };
                static constexpr double kVibRates[kPlayers]    = { 4.7, 5.1, 4.9, 5.4, 4.6, 5.3 };
                static constexpr float  kSpreadOff[kPlayers]   = { -0.18f, -0.11f, -0.04f, +0.04f, +0.11f, +0.18f };
                constexpr double kTwoPi = 6.28318530717958647692;

                const double dt = 1.0 / sampleRate;
                ageSec += dt;

                if (ageSec >= holdDurSec)
                    releasing = true;

                // Envelope shaping: silky slow bow attack for legato/pads, crisp bite for spiccato
                if (spiccato)
                {
                    const float atkRate = 1.0f / static_cast<float>(sampleRate * 0.022);
                    const float decCoeff = std::exp(-1.0f / static_cast<float>(sampleRate * (releasing ? 0.14 : 0.24)));
                    if (!releasing && ageSec < 0.028)
                        env = std::min(1.0f, env + atkRate);
                    else
                        env *= decCoeff;
                    if (releasing && env < 0.0005f) { active = false; return; }
                }
                else
                {
                    const double atkTime = (section == StringSection::Violins) ? 0.28 : 0.65;
                    const double relTime = (section == StringSection::Contrabass) ? 1.45 : 1.15;
                    if (!releasing)
                    {
                        const float coeff = static_cast<float>(1.0 - std::exp(-1.0 / (sampleRate * atkTime)));
                        // Subtle musical bow swell contour across sustained hold
                        const float swell = 0.84f + 0.16f * static_cast<float>(std::sin(std::min(1.0, ageSec / std::max(0.5, holdDurSec)) * 3.14159265));
                        env += coeff * (swell - env);
                    }
                    else
                    {
                        const float coeff = static_cast<float>(std::exp(-1.0 / (sampleRate * relTime)));
                        env *= coeff;
                        if (env < 0.0004f) { active = false; return; }
                    }
                }

                // Smooth portamento pitch glide
                currentFreq += (targetFreq - currentFreq) * glideCoeff;

                // Human delayed vibrato ramp (enters organically after bow settles)
                const double vibBloom = spiccato ? 0.15 : std::clamp((ageSec - 0.18) / 0.65, 0.0, 1.0);
                const double vibDepth = (section == StringSection::Violins ? 0.0095 :
                                        (section == StringSection::Contrabass ? 0.0032 : 0.0062)) * vibBloom;

                double sumL = 0.0, sumR = 0.0;
                const double bright = 0.55 + 0.45 * static_cast<double>(velocity * env);

                for (int p = 0; p < kPlayers; ++p)
                {
                    const size_t idx = static_cast<size_t>(p);
                    vibPhases[idx] += kTwoPi * kVibRates[p] * dt;
                    if (vibPhases[idx] > kTwoPi) vibPhases[idx] -= kTwoPi;

                    const double det = std::pow(2.0, kDetuneCents[p] / 1200.0);
                    const double vib = 1.0 + vibDepth * std::sin(vibPhases[idx]);
                    const double f = currentFreq * det * vib;

                    phases[idx] += kTwoPi * f * dt;
                    if (phases[idx] > kTwoPi) phases[idx] -= kTwoPi;

                    // Additive band-limited bowed string harmonic stack
                    double sig = 0.0;
                    const double nyqLimit = sampleRate * 0.42;
                    for (int h = 1; h <= maxHarmonics; ++h)
                    {
                        if (f * h > nyqLimit) break;
                        const double hAmp = (1.0 / std::pow(static_cast<double>(h), 1.18))
                                          * std::exp(-0.085 * static_cast<double>(h) / bright);
                        sig += std::sin(phases[idx] * static_cast<double>(h)) * hAmp;
                    }

                    const float pan = std::clamp(sectionPan + kSpreadOff[p], 0.06f, 0.94f);
                    sumL += sig * (1.0 - static_cast<double>(pan));
                    sumR += sig * static_cast<double>(pan);
                }

                // Mix dry + acoustic wooden body formants + subtle bow rosin air
                const float rawM = static_cast<float>((sumL + sumR) * 0.14);
                const float rosin = rosinFilter.process(nextNoise()) * (spiccato ? 0.16f : 0.045f) * env;
                const float shaped = lpFilter.process(rawM + rosin);
                const float bodyRes = body1.process(shaped) * 0.55f
                                    + body2.process(shaped) * 0.42f
                                    + body3.process(shaped) * 0.25f;

                const float monoColor = (shaped * 0.60f + bodyRes * 0.55f) * env * velocity * sectionGain;
                // Preserve natural stereo ensemble spread around section pan
                const float side = static_cast<float>((sumL - sumR) * 0.12) * env * velocity * sectionGain;

                const float angle = sectionPan * 1.57079632679f;
                outL = monoColor * std::cos(angle) + side * 0.65f;
                outR = monoColor * std::sin(angle) - side * 0.65f;
            }
        };

        void triggerPolyVoice(const StringNoteEvent& ev)
        {
            size_t slot = 0;
            float lowestEnv = 1e9f;
            for (size_t i = 0; i < voices.size(); ++i)
            {
                if (!voices[i].active)
                {
                    slot = i;
                    break;
                }
                if (voices[i].env < lowestEnv)
                {
                    lowestEnv = voices[i].env;
                    slot = i;
                }
            }
            voices[slot].trigger(ev, static_cast<uint32_t>(cursor * 7919u + slot * 31u));
        }

        double sampleRate = 48000.0;
        std::vector<StringNoteEvent> score;
        size_t cursor = 0;
        std::vector<EnsembleVoice> voices;
        EnsembleVoice legatoViolin;
        strata::dsp::CinematicEffects hallReverb;
    };
}
