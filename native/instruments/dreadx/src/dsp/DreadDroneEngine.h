#pragma once

#include "DreadMath.h"
#include <array>
#include <cmath>

namespace dreadx::dsp {

// Layer B: Hurdy-Gurdy / Sub-Harmonic Dread Drone + Infinite Shepard-Risset Tension Riser
class DreadDroneEngine {
public:
    static constexpr int kShepardVoices = 8;

    void prepare(double sr, uint32_t rngSeed = 0x9E3779B9u) {
        sampleRate = static_cast<float>(sr);
        initialSeed = rngSeed;
        chaos.prepare(sampleRate, static_cast<float>(rngSeed & 0xFFu) * 0.21f);
        dcL.prepare(sampleRate);
        dcR.prepare(sampleRate);
        reset();
    }

    void reset() noexcept {
        rng.seed(initialSeed);
        chaos.reset();
        pMain = 0.0f;
        pDetune = 0.17f;
        pFifth = 0.31f;
        pSub1 = 0.0f;
        pSub2 = 0.43f;
        pTritone = 0.11f;
        pMinor2 = 0.67f;
        wheelPhase = 0.0f;
        shepardBase = 0.0f;
        for (int i = 0; i < kShepardVoices; ++i) {
            shepardOscPhase[static_cast<size_t>(i)] = 0.0f;
            shepardTwinPhase[static_cast<size_t>(i)] = 0.25f;
        }
        for (auto& s : sawSat) s.reset();
        bodyAir.reset();
        bodyWood.reset();
        bodyBridge.reset();
        bowLpL.reset();
        bowLpR.reset();
        subLp.reset();
        dcL.reset();
        dcR.reset();
        filterUpdateCounter = 0;
    }

    void trigger(float freqHz, float velocity) noexcept {
        baseFreq = clampf(freqHz, 24.0f, 1800.0f);
        noteVelocity = clampf(velocity, 0.15f, 1.0f);
        filterUpdateCounter = 0;
    }

    void setPitch(float freqHz) noexcept {
        baseFreq = clampf(freqHz, 24.0f, 1800.0f);
    }

    // Processes one stereo sample of Layer B.
    // When shepardMode == true, runs the 8-octave Infinite Shepard-Risset Tension Riser.
    void process(bool shepardMode,
                 float bowPressure,
                 float sloshWarp,
                 float dissonance,
                 float dread,
                 float& outL,
                 float& outR) noexcept {
        const float effPressure = clampf(bowPressure + dread * 0.40f, 0.05f, 1.0f);
        const float effDiss = clampf(dissonance + dread * 0.45f, 0.0f, 1.0f);

        chaos.step(0.35f + sloshWarp * 1.4f + dread * 0.8f, sampleRate);

        if (shepardMode) {
            processShepard(effPressure, sloshWarp, effDiss, dread, outL, outR);
            return;
        }

        // --- Hurdy-Gurdy & Detuned Low Cello Drone ---
        // Wooden crank wheel slight periodic speed variation + rosined friction jitter
        wheelPhase += kTwoPi * (2.1f + sloshWarp * 2.8f + dread * 1.1f) / sampleRate;
        if (wheelPhase >= kTwoPi) wheelPhase -= kTwoPi;

        const float wheelMod = 1.0f + (0.0025f + sloshWarp * 0.011f) * std::sin(wheelPhase)
                               + chaos.getX() * (0.002f + dread * 0.008f);

        // Keep drone cello strings in the rich dark cello register (folded down if user plays high notes)
        float droneFreq = baseFreq * wheelMod;
        while (droneFreq > 260.0f) droneFreq *= 0.5f;
        while (droneFreq < 36.0f) droneFreq *= 2.0f;

        // Slight detuning of companion cello/hurdy-gurdy drone strings
        const float detuneRatio = std::pow(2.0f, (0.07f + effDiss * 0.36f) / 12.0f);
        const float fifthRatio = 1.4983f; // dark fifth drone string

        // Beating tritone (+6 st) and minor-second (+1 st) horror partials
        const float tritoneRatio = 1.41421356f * (1.0f + chaos.getY() * 0.004f);
        const float minor2Ratio = 1.05946309f * (1.0f - chaos.getX() * 0.003f);

        // Advance bowed-string oscillators with real PolyBLEP band-limited sawtooth + ADAA1 saturation
        auto advancePhase = [this](float& p, float hz, float& outInc) noexcept -> float {
            const float inc = clampf(hz / sampleRate, 0.00005f, 0.42f);
            outInc = inc;
            p += inc;
            if (p >= 1.0f) p -= 1.0f;
            return p;
        };

        float inc1 = 0.0f, inc2 = 0.0f, inc3 = 0.0f, incTri = 0.0f, incM2 = 0.0f;
        const float ph1 = advancePhase(pMain, droneFreq, inc1);
        const float ph2 = advancePhase(pDetune, droneFreq * detuneRatio, inc2);
        const float ph3 = advancePhase(pFifth, droneFreq * fifthRatio, inc3);
        const float phTri = advancePhase(pTritone, droneFreq * tritoneRatio, incTri);
        const float phM2 = advancePhase(pMinor2, droneFreq * minor2Ratio, incM2);

        // Bowed string Helmholtz waveform: PolyBLEP sawtooth + ADAA1 tanh + fundamental sine blend
        const float grit = rng.nextBipolar() * (0.04f + effPressure * 0.14f + dread * 0.09f);
        const float bowShape = 1.6f + effPressure * 3.8f;

        auto bowedWave = [this, bowShape](size_t oscIdx, float ph, float inc) noexcept -> float {
            const float saw = polyBlepSaw(ph, inc);
            const float helm = sawSat[oscIdx].process(saw * bowShape) - 0.32f * std::sin(kTwoPi * ph);
            return helm;
        };

        // Trompette (hurdy-gurdy buzzing bridge): nonlinear chatter at high bow pressure / wheel pulse
        const float wheelPulse = 0.5f + 0.5f * std::sin(wheelPhase);
        const float buzzAmt = std::max(0.0f, effPressure - 0.35f) * (0.35f + 0.65f * wheelPulse);

        const float str1 = bowedWave(0, ph1, inc1);
        const float str2 = bowedWave(1, ph2, inc2);
        const float str5 = bowedWave(2, ph3, inc3) * (0.32f + 0.25f * (1.0f - effDiss));

        // Dissonant psychological tension partials (tritone & minor-2nd)
        const float dissGain = effDiss * (0.58f + dread * 0.35f);
        const float strTri = bowedWave(3, phTri, incTri) * dissGain * 0.72f;
        const float strM2 = bowedWave(4, phM2, incM2) * dissGain * 0.58f;

        float rawL = (str1 * 0.68f + str2 * 0.32f + str5 * 0.45f + strTri * 0.85f + strM2 * 0.35f + grit);
        float rawR = (str2 * 0.68f + str1 * 0.32f + str5 * 0.45f + strM2 * 0.85f + strTri * 0.35f - grit * 0.8f);

        // Hurdy-gurdy trompette buzz nonlinearity
        if (buzzAmt > 0.01f) {
            const float buzzL = fastTanh(rawL * (2.5f + buzzAmt * 4.5f)) - rawL;
            const float buzzR = fastTanh(rawR * (2.5f + buzzAmt * 4.5f)) - rawR;
            rawL += buzzL * buzzAmt * 0.55f;
            rawR += buzzR * buzzAmt * 0.55f;
        }

        // Cello / Hurdy-Gurdy wooden body formant resonances
        if ((filterUpdateCounter & 15) == 0) {
            bodyAir.setParams(112.0f, 3.2f, sampleRate);
            bodyWood.setParams(248.0f + effPressure * 35.0f, 2.8f, sampleRate);
            bodyBridge.setParams(680.0f + effPressure * 520.0f + dread * 420.0f, 1.8f, sampleRate);
            const float bowCutoff = 900.0f + effPressure * 3200.0f + dread * 2100.0f;
            bowLpL.setCutoff(bowCutoff, sampleRate);
            bowLpR.setCutoff(bowCutoff, sampleRate);
            subLp.setCutoff(95.0f + dread * 45.0f, sampleRate);
        }
        ++filterUpdateCounter;

        const float monoStr = 0.5f * (rawL + rawR);
        const float bodyRes = bodyAir.processBP(monoStr) * 0.55f
                            + bodyWood.processBP(monoStr) * 0.48f
                            + bodyBridge.processBP(monoStr) * (0.28f + effPressure * 0.36f);

        const float bodyL = bowLpL.process(rawL * 0.48f + bodyRes * 0.62f);
        const float bodyR = bowLpR.process(rawR * 0.42f + bodyRes * 0.62f);

        // --- Sub-Harmonic Infrasonic Rumble (24-65 Hz pulsing beats) ---
        float subFreq = baseFreq;
        while (subFreq > 65.0f) subFreq *= 0.5f;
        while (subFreq < 24.0f) subFreq *= 2.0f;

        // Beating offset creates ominous slow 0.4-2.4 Hz physical pulse
        const float beatHz = 0.38f + sloshWarp * 1.45f + dread * 0.95f;
        float incS1 = 0.0f, incS2 = 0.0f;
        const float sPh1 = advancePhase(pSub1, subFreq, incS1);
        const float sPh2 = advancePhase(pSub2, clampf(subFreq + beatHz, 24.0f, 68.0f), incS2);

        // Pure seismic fundamental + dark 2nd harmonic warmth
        const float subRaw = (std::sin(kTwoPi * sPh1) + 0.85f * std::sin(kTwoPi * sPh2)) * 0.52f
                           + 0.16f * std::sin(kTwoPi * 2.0f * sPh1) * (0.4f + dread * 0.6f);
        const float subFiltered = subLp.process(fastTanh(subRaw * (1.15f + dread * 0.95f)));
        const float subLevel = 0.44f + dread * 0.38f;

        outL = dcL.process(fastTanh((bodyL * 0.72f + subFiltered * subLevel) * noteVelocity));
        outR = dcR.process(fastTanh((bodyR * 0.72f + subFiltered * subLevel) * noteVelocity));
    }

private:
    void processShepard(float effPressure,
                        float sloshWarp,
                        float effDiss,
                        float dread,
                        float& outL,
                        float& outR) noexcept {
        // 8-octave Infinite Shepard-Risset Tension Riser
        // Smooth continuous upward glide (0.045 to 0.36 octaves/sec)
        const float octavesPerSec = 0.045f + sloshWarp * 0.22f + dread * 0.14f;
        // Normalized across the 8-octave cycle (so 1.0 = 8 octaves)
        shepardBase += (octavesPerSec / static_cast<float>(kShepardVoices)) / sampleRate;
        if (shepardBase >= 1.0f) shepardBase -= 1.0f;

        // Anchor the lowest octave chroma to the played MIDI pitch class (26-52 Hz range)
        float anchorLow = baseFreq;
        while (anchorLow > 52.0f) anchorLow *= 0.5f;
        while (anchorLow < 26.0f) anchorLow *= 2.0f;

        float sumL = 0.0f;
        float sumR = 0.0f;

        // Dissonant companion interval (slight microtonal shimmer -> minor-2nd/tritone horror riser)
        const float twinRatio = std::pow(2.0f, (0.08f + effDiss * 5.92f) / 12.0f);

        for (int k = 0; k < kShepardVoices; ++k) {
            float u = shepardBase + static_cast<float>(k) / static_cast<float>(kShepardVoices);
            if (u >= 1.0f) u -= 1.0f;

            // Smooth bell window with strictly zero value AND zero derivative at u=0 and u=1
            // Guarantees completely click-free infinite pitch wrap!
            const float sinPiU = std::sin(kPi * u);
            const float gauss = std::exp(-0.5f * ((u - 0.5f) / 0.19f) * ((u - 0.5f) / 0.19f));
            const float amp = sinPiU * sinPiU * gauss;

            const float freq = anchorLow * std::pow(2.0f, u * static_cast<float>(kShepardVoices));
            const float safeFreq = clampf(freq, 22.0f, sampleRate * 0.42f);

            // Advance main Shepard voice phase continuously (never reset on wrap since amp == 0 there)
            float& ph = shepardOscPhase[static_cast<size_t>(k)];
            ph += safeFreq / sampleRate;
            if (ph >= 1.0f) ph -= 1.0f;

            // Rich eerie cello-like sine + soft odd harmonic sheen controlled by bowPressure/dread
            const float sheen = effPressure * 0.28f + dread * 0.22f;
            const float tone = std::sin(kTwoPi * ph)
                             + sheen * 0.42f * std::sin(kTwoPi * 2.0f * ph)
                             + sheen * 0.22f * std::sin(kTwoPi * 3.0f * ph);

            // Dissonant twin Shepard voice
            float& phTwin = shepardTwinPhase[static_cast<size_t>(k)];
            const float twinFreq = clampf(safeFreq * twinRatio, 22.0f, sampleRate * 0.42f);
            phTwin += twinFreq / sampleRate;
            if (phTwin >= 1.0f) phTwin -= 1.0f;
            const float twinTone = std::sin(kTwoPi * phTwin) * (0.20f + effDiss * 0.55f);

            // Alternating subtle stereo spread across the rising octaves
            const float pan = 0.5f + 0.34f * std::sin(kTwoPi * (u + static_cast<float>(k) * 0.17f));
            sumL += amp * (tone * (1.0f - pan) + twinTone * pan);
            sumR += amp * (tone * pan + twinTone * (1.0f - pan));
        }

        // Normalize and apply subtle ominous sub-harmonic foundation
        const float norm = 0.52f * noteVelocity;
        outL = dcL.process(fastTanh(sumL * norm * (1.15f + dread * 0.55f)));
        outR = dcR.process(fastTanh(sumR * norm * (1.15f + dread * 0.55f)));
    }

    float sampleRate = 48000.0f;
    uint32_t initialSeed = 0x9E3779B9u;
    float baseFreq = 65.41f;
    float noteVelocity = 0.8f;

    float pMain = 0.0f;
    float pDetune = 0.17f;
    float pFifth = 0.31f;
    float pSub1 = 0.0f;
    float pSub2 = 0.43f;
    float pTritone = 0.11f;
    float pMinor2 = 0.67f;
    float wheelPhase = 0.0f;
    std::array<AdaaTanh, 5> sawSat{};

    float shepardBase = 0.0f;
    std::array<float, kShepardVoices> shepardOscPhase{};
    std::array<float, kShepardVoices> shepardTwinPhase{};

    TptSvf bodyAir, bodyWood, bodyBridge;
    OnePoleLP bowLpL, bowLpR, subLp;
    DCBlocker dcL, dcR;
    ChaosLFO chaos;
    FastRng rng;
    int filterUpdateCounter = 0;
};

} // namespace dreadx::dsp
