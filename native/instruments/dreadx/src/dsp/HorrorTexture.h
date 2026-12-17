#pragma once

#include "DreadMath.h"
#include <array>
#include <cmath>

namespace dreadx::dsp {

enum class TextureType : int {
    CorridorWind = 0,
    GeigerCrackle = 1,
    ScrapedWire = 2,
    RadioStatic = 3
};

// Layer C: Microtonal Cluster & Tape-Warped Horror Atmospheric Noise
class HorrorTexture {
public:
    void prepare(double sr, uint32_t rngSeed = 0xD1B54A35u) {
        sampleRate = static_cast<float>(std::max(sr, 8000.0));
        initialSeed = rngSeed;
        pinkP0 = static_cast<float>(std::exp(-6.283185307179586 * 16.5 / static_cast<double>(sampleRate)));
        pinkP1 = static_cast<float>(std::exp(-6.283185307179586 * 265.0 / static_cast<double>(sampleRate)));
        pinkP2 = static_cast<float>(std::exp(-6.283185307179586 * 3945.0 / static_cast<double>(sampleRate)));
        pinkG0 = 0.0990460f * (1.0f - pinkP0) / (1.0f - 0.99765f);
        pinkG1 = 0.2965164f * (1.0f - pinkP1) / (1.0f - 0.96300f);
        pinkG2 = 1.0526913f * (1.0f - pinkP2) / (1.0f - 0.57000f);
        chaos.prepare(sampleRate, 1.73f);
        dcL.prepare(sampleRate);
        dcR.prepare(sampleRate);
        reset();
    }

    void reset() noexcept {
        rng.seed(initialSeed);
        chaos.reset();
        pinkB0 = pinkB1 = pinkB2 = 0.0f;
        pinkR0 = pinkR1 = pinkR2 = 0.0f;
        geigerEnv = 0.0f;
        geigerPan = 0.5f;
        humPhase = 0.0f;
        for (auto& f : formantL) f.reset();
        for (auto& f : formantR) f.reset();
        for (auto& m : wireModes) m.reset();
        for (auto& p : clusterPhase) p = 0.0f;
        geigerRes.reset();
        dcL.reset();
        dcR.reset();
        updateCounter = 0;
    }

    void process(TextureType type,
                 float anchorFreqHz,
                 float bowPressure,
                 float sloshWarp,
                 float dissonance,
                 float dread,
                 float& outL,
                 float& outR) noexcept {
        const float effPressure = clampf(bowPressure + dread * 0.35f, 0.0f, 1.0f);
        const float effDiss = clampf(dissonance + dread * 0.42f, 0.0f, 1.0f);

        chaos.step(0.28f + sloshWarp * 1.6f + dread * 0.9f, sampleRate);

        // Decorrelated stereo SR-invariant pink noise
        const float wL = rng.nextBipolar();
        const float wR = rng.nextBipolar();
        pinkB0 = flushDenormal(pinkP0 * pinkB0 + wL * pinkG0);
        pinkB1 = flushDenormal(pinkP1 * pinkB1 + wL * pinkG1);
        pinkB2 = flushDenormal(pinkP2 * pinkB2 + wL * pinkG2);
        const float pinkL = (pinkB0 + pinkB1 + pinkB2 + wL * 0.1848f) * 0.22f;

        pinkR0 = flushDenormal(pinkP0 * pinkR0 + wR * pinkG0);
        pinkR1 = flushDenormal(pinkP1 * pinkR1 + wR * pinkG1);
        pinkR2 = flushDenormal(pinkP2 * pinkR2 + wR * pinkG2);
        const float pinkR = (pinkR0 + pinkR1 + pinkR2 + wR * 0.1848f) * 0.22f;

        if ((updateCounter & 15) == 0) {
            const float f1 = clampf(210.0f + (chaos.getX() * 0.5f + 0.5f) * (360.0f + sloshWarp * 320.0f), 110.0f, 1600.0f);
            const float f2 = clampf(620.0f + (chaos.getY() * 0.5f + 0.5f) * (950.0f + effPressure * 900.0f), 280.0f, 4200.0f);
            const float f3 = clampf(1650.0f + (chaos.getZ() * 0.5f + 0.5f) * (1900.0f + dread * 1800.0f), 600.0f, 7500.0f);

            const float q = (type == TextureType::CorridorWind) ? (4.5f + sloshWarp * 7.5f)
                          : (type == TextureType::RadioStatic)  ? (2.2f + effPressure * 5.0f)
                                                                : (6.0f + effPressure * 6.0f);
            formantL[0].setParams(f1, q, sampleRate);
            formantL[1].setParams(f2, q * 1.15f, sampleRate);
            formantL[2].setParams(f3, q * 0.95f, sampleRate);

            formantR[0].setParams(f1 * (1.03f + effDiss * 0.09f), q, sampleRate);
            formantR[1].setParams(f2 * (0.96f - effDiss * 0.07f), q * 1.15f, sampleRate);
            formantR[2].setParams(f3 * (1.05f + effDiss * 0.11f), q * 0.95f, sampleRate);

            geigerRes.setParams(2600.0f + effPressure * 2400.0f, 4.5f, sampleRate);

            // Microtonal scraped-wire modes
            float baseWire = clampf(anchorFreqHz * 2.0f, 220.0f, 1600.0f);
            wireModes[0].setParams(baseWire * 1.00f, 0.35f + sloshWarp * 0.55f, sampleRate);
            wireModes[1].setParams(baseWire * (1.07f + effDiss * 0.08f), 0.30f + sloshWarp * 0.5f, sampleRate);
            wireModes[2].setParams(baseWire * (1.41f + effDiss * 0.14f), 0.25f + sloshWarp * 0.4f, sampleRate);
            wireModes[3].setParams(baseWire * (2.63f + effDiss * 0.21f), 0.22f + sloshWarp * 0.35f, sampleRate);
        }
        ++updateCounter;

        float texL = 0.0f;
        float texR = 0.0f;

        switch (type) {
            case TextureType::CorridorWind: {
                // Hollow subterranean wind whistling through drifting resonant corridors
                const float swell = 0.55f + 0.45f * chaos.getX();
                texL = (formantL[0].processBP(pinkL) * 0.9f
                      + formantL[1].processBP(pinkL) * 0.7f
                      + formantL[2].processBP(pinkL) * 0.45f) * swell;
                texR = (formantR[0].processBP(pinkR) * 0.9f
                      + formantR[1].processBP(pinkR) * 0.7f
                      + formantR[2].processBP(pinkR) * 0.45f) * (0.55f + 0.45f * chaos.getY());
                break;
            }
            case TextureType::GeigerCrackle: {
                // Chernobyl-style Poisson radioactive Geiger-counter clicks + dark 50/100Hz reactor hum
                const float clicksPerSec = 4.0f + effPressure * 34.0f + dread * 55.0f;
                const float prob = clicksPerSec / sampleRate;
                float impulse = 0.0f;
                if (rng.nextUnit() < prob) {
                    impulse = (0.55f + 0.45f * rng.nextUnit()) * (rng.nextUnit() > 0.5f ? 1.0f : -1.0f);
                    geigerPan = 0.22f + 0.56f * rng.nextUnit();
                }
                const float click = geigerRes.processBP(impulse * 4.5f) + impulse * 0.55f;

                humPhase += kTwoPi * 50.0f / sampleRate;
                if (humPhase >= kTwoPi) humPhase -= kTwoPi;
                const float reactorHum = (0.55f * std::sin(humPhase) + 0.28f * std::sin(2.0f * humPhase)) * (0.18f + dread * 0.28f);

                const float bedL = formantL[0].processBP(pinkL) * 0.35f;
                const float bedR = formantR[0].processBP(pinkR) * 0.35f;

                texL = click * (1.0f - geigerPan) * 1.45f + reactorHum + bedL;
                texR = click * geigerPan * 1.45f + reactorHum + bedR;
                break;
            }
            case TextureType::ScrapedWire: {
                // Eerie metallic wire scraping with intermittent rosin-grit bursts
                const float burstGate = (chaos.getZ() > -0.35f) ? (0.45f + 0.55f * (chaos.getZ() + 0.35f)) : 0.12f;
                const float scrapeIn = (wL * 0.65f + pinkL * 0.35f) * burstGate * (0.45f + effPressure * 0.85f);
                const float m0 = wireModes[0].process(scrapeIn);
                const float m1 = wireModes[1].process(scrapeIn * 0.92f);
                const float m2 = wireModes[2].process(scrapeIn * 0.78f);
                const float m3 = wireModes[3].process(scrapeIn * 0.65f);
                texL = (m0 * 0.65f + m2 * 0.55f + formantL[2].processBP(wL) * 0.22f);
                texR = (m1 * 0.65f + m3 * 0.55f + formantR[2].processBP(wR) * 0.22f);
                break;
            }
            case TextureType::RadioStatic: {
                // Breathy haunted shortwave radio static + ghostly AM flutter
                const float amFlutter = 0.45f + 0.55f * fastTanh((chaos.getX() + chaos.getY()) * 2.2f);
                const float hissL = formantL[1].processBP(wL) * 0.75f + formantL[2].processBP(pinkL) * 0.65f;
                const float hissR = formantR[1].processBP(wR) * 0.75f + formantR[2].processBP(pinkR) * 0.65f;
                // Occasional static crackle pops
                const float pop = (rng.nextUnit() < (2.0f + dread * 18.0f) / sampleRate) ? rng.nextBipolar() * 0.9f : 0.0f;
                texL = hissL * amFlutter + pop * 0.6f;
                texR = hissR * amFlutter - pop * 0.5f;
                break;
            }
        }

        // Subtle eerie microtonal spectral cluster ghosts (constexpr ratios -> zero per-sample pow()!)
        const float clusterAmt = (0.08f + effDiss * 0.26f) * (0.35f + dread * 0.65f);
        float clusterBase = clampf(anchorFreqHz * 2.0f, 180.0f, 1200.0f);
        // Exact precomputed 2^(semi/12) for { 0.32, 1.08, 5.88, 6.22 } semitones
        static constexpr std::array<float, 4> kClusterRatios = {
            1.0186552f, 1.0643702f, 1.4044449f, 1.4322977f
        };
        float clL = 0.0f, clR = 0.0f;
        for (int i = 0; i < 4; ++i) {
            const float f = clampf(clusterBase * kClusterRatios[static_cast<size_t>(i)]
                                   * (1.0f + chaos.getX() * 0.008f * ((i & 1) ? 1.0f : -1.0f)),
                                   60.0f, sampleRate * 0.40f);
            float& p = clusterPhase[static_cast<size_t>(i)];
            p += f / sampleRate;
            if (p >= 1.0f) p -= 1.0f;
            const float s = std::sin(kTwoPi * p);
            if (i & 1) clR += s; else clL += s;
        }

        outL = dcL.process(fastTanh((texL + clL * clusterAmt * 0.35f) * 0.95f));
        outR = dcR.process(fastTanh((texR + clR * clusterAmt * 0.35f) * 0.95f));
    }

private:
    float sampleRate = 48000.0f;
    uint32_t initialSeed = 0xD1B54A35u;
    float pinkP0 = 0.99765f, pinkP1 = 0.96300f, pinkP2 = 0.57000f;
    float pinkG0 = 0.0990460f, pinkG1 = 0.2965164f, pinkG2 = 1.0526913f;
    float pinkB0 = 0.0f, pinkB1 = 0.0f, pinkB2 = 0.0f;
    float pinkR0 = 0.0f, pinkR1 = 0.0f, pinkR2 = 0.0f;
    float geigerEnv = 0.0f;
    float geigerPan = 0.5f;
    float humPhase = 0.0f;
    int updateCounter = 0;

    std::array<TptSvf, 3> formantL;
    std::array<TptSvf, 3> formantR;
    std::array<ModalResonator, 4> wireModes;
    std::array<float, 4> clusterPhase{};
    TptSvf geigerRes;
    DCBlocker dcL, dcR;
    ChaosLFO chaos;
    FastRng rng;
};

} // namespace dreadx::dsp
