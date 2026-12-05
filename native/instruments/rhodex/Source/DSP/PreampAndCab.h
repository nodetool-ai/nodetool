#pragma once

#include "DspUtils.h"
#include "RhodesParameters.h"

#include <array>
#include <cmath>
#include <complex>
#include <vector>

namespace rhodex::dsp {

// ==============================================================================
// Rhodes Preamp EQ + 4x Oversampled Model-Dependent Drive Stage
//   - Stage models (MkI73, MkII80, StudioFat): 12AX7/6L6 tube curve + dynamic sag
//   - Suitcase75 (Peterson) & DynoMyPiano: cleaner solid-state curve, harder knee,
//     minimal sag. Smooth 15 ms crossfade on model switch, constant 4-sample latency.
// ==============================================================================
class PreampAndTubeStage {
public:
    static constexpr int getLatencySamples() noexcept { return Oversampler4x::getLatencySamples(); }

    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        sagEnv.setTimeMs(38.0f, static_cast<float>(sr));
        bassSm.setTimeMs(12.0f, static_cast<float>(sr));
        midSm.setTimeMs(12.0f, static_cast<float>(sr));
        trebleSm.setTimeMs(12.0f, static_cast<float>(sr));
        driveSm.setTimeMs(12.0f, static_cast<float>(sr));
        solidStateSm.setTimeMs(15.0f, static_cast<float>(sr));
        dcL.prepare(sr, 10.0);
        dcR.prepare(sr, 10.0);
        reset();
    }

    void reset() noexcept {
        lowShelfL.reset(); lowShelfR.reset();
        midEqL.reset();    midEqR.reset();
        highShelfL.reset(); highShelfR.reset();
        presL.reset();     presR.reset();
        osL.reset();       osR.reset();
        dcL.reset();       dcR.reset();
        sagEnv.reset(0.0f);
        smoothersInit = false;
        forceCoeffUpdate = true;
    }

    void updateCoeffs(const RhodesParams& /*params*/) noexcept {
        // Maintained for API compatibility; actual updates run per-sample in processSample()
        // for exact prime block-size invariance under parameter automation.
    }

    static float solidStateMixForModel(RhodesModel m) noexcept {
        switch (m) {
            case RhodesModel::Suitcase75:  return 1.0f;  // Solid-state Peterson preamp & power amp
            case RhodesModel::DynoMyPiano: return 0.85f; // Active solid-state Dyno preamp
            // Tube amps: Stage into Fender Twin (12AX7/6L6), Stage tube amp, hot-rodded studio tube amp
            case RhodesModel::MkI73:
            case RhodesModel::MkII80:
            case RhodesModel::StudioFat:   return 0.0f;
        }
        return 0.0f;
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        const float targetSs = solidStateMixForModel(params.model);
        if (!smoothersInit) {
            bassSm.reset(clampf(params.bass, 0.0f, 1.0f));
            midSm.reset(clampf(params.mid, 0.0f, 1.0f));
            trebleSm.reset(clampf(params.treble, 0.0f, 1.0f));
            driveSm.reset(clampf(params.tubeDrive, 0.0f, 1.0f));
            solidStateSm.reset(targetSs);
            smoothersInit = true;
            forceCoeffUpdate = true;
        }

        const float smBass   = bassSm.process(clampf(params.bass, 0.0f, 1.0f));
        const float smMid    = midSm.process(clampf(params.mid, 0.0f, 1.0f));
        const float smTreble = trebleSm.process(clampf(params.treble, 0.0f, 1.0f));
        const float smDrive  = driveSm.process(clampf(params.tubeDrive, 0.0f, 1.0f));
        const float smSs     = solidStateSm.process(targetSs);

        if (forceCoeffUpdate
            || std::abs(smBass - lastBass) > 1.0e-4f
            || std::abs(smMid - lastMid) > 1.0e-4f
            || std::abs(smTreble - lastTreble) > 1.0e-4f
            || params.model != lastModel) {
            forceCoeffUpdate = false;
            lastBass = smBass;
            lastMid = smMid;
            lastTreble = smTreble;
            lastModel = params.model;

            const double bassDb = (static_cast<double>(smBass) - 0.5) * 13.0 + 0.6;
            lowShelfL.setLowShelf(sr, 132.0, 0.72, bassDb);
            lowShelfR.copyCoeffsFrom(lowShelfL);

            // Smooth continuous mid frequency/Q sweep across 0..1 (no discontinuity at mid == 0.5!)
            const double midNorm = static_cast<double>(smMid) - 0.5;
            const double midFreq = 490.0 + 190.0 * static_cast<double>(smMid);
            const double midQ    = 0.95 + 0.20 * static_cast<double>(smMid);
            const double midDb   = midNorm * 11.0;
            midEqL.setPeak(sr, midFreq, midQ, midDb);
            midEqR.copyCoeffsFrom(midEqL);

            const double trebleFreq = (params.model == RhodesModel::DynoMyPiano) ? 3900.0 : 2850.0;
            const double trebleDb = (static_cast<double>(smTreble) - 0.5) * 13.0;
            highShelfL.setHighShelf(sr, trebleFreq, 0.70, trebleDb);
            highShelfR.copyCoeffsFrom(highShelfL);

            double presFreq = 1900.0, presQ = 0.85, presDb = 0.0;
            switch (params.model) {
                case RhodesModel::MkI73:       presFreq = 1450.0; presQ = 0.9; presDb = +1.0; break;
                case RhodesModel::Suitcase75:  presFreq = 1850.0; presQ = 0.8; presDb = +0.8; break;
                case RhodesModel::MkII80:      presFreq = 2600.0; presQ = 0.9; presDb = +1.5; break;
                case RhodesModel::DynoMyPiano: presFreq = 3400.0; presQ = 0.8; presDb = +2.8; break;
                case RhodesModel::StudioFat:   presFreq =  210.0; presQ = 0.7; presDb = +1.4; break;
            }
            presL.setPeak(sr, presFreq, presQ, presDb);
            presR.copyCoeffsFrom(presL);
        }

        // 1. Preamp Baxandall / Dyno EQ
        L = presL.process(highShelfL.process(midEqL.process(lowShelfL.process(L))));
        R = presR.process(highShelfR.process(midEqR.process(lowShelfR.process(R))));

        // 2. Always-aligned 4x Oversampled Model-Dependent Drive Stage (constant 4-sample PDC latency, click-free!)
        if (smDrive < 1.0e-4f) {
            auto unity = [](double x) noexcept -> double { return x; };
            L = dcL.process(osL.process(L, unity));
            R = dcR.process(osR.process(R, unity));
            return;
        }

        const double driveCurve = static_cast<double>(smDrive * smDrive);
        const float peakAbs = std::max(std::abs(L), std::abs(R));
        const float sag = sagEnv.process(peakAbs);

        // Tube stage parameters (Stage models: MkI73 into Twin, MkII80, StudioFat)
        const double tubePreGain = (1.0 + 3.4 * driveCurve) / 2.2;
        const double tubeSag     = 1.0 / (1.0 + static_cast<double>(sag) * (0.16 * driveCurve));
        const double tubeBias    = 0.065 * driveCurve;
        const double tanhBias    = std::tanh(tubeBias);
        const double tubeSsg     = tubePreGain * (1.0 - tanhBias * tanhBias);
        const double tubeMakeup  = 1.0 / std::max(0.1, tubeSsg * std::pow(1.0 + 1.6 * driveCurve, 0.35));

        // Solid-state Peterson stage parameters (Suitcase75, DynoMyPiano):
        // cleaner linear headroom (g / (1 + g^4)^(1/4)), harder rail knee, minimal sag
        const double ssPreGain   = (1.0 + 2.6 * driveCurve) / 2.2;
        const double ssSag       = 1.0 / (1.0 + static_cast<double>(sag) * (0.025 * driveCurve));
        const double ssBias      = 0.008 * driveCurve;
        const double ssBias2     = ssBias * ssBias;
        const double ssBiasOut   = ssBias / std::sqrt(std::sqrt(1.0 + ssBias2 * ssBias2));
        const double ssMakeup    = 1.0 / std::max(0.1, ssPreGain * std::pow(1.0 + 1.55 * driveCurve, 0.35));

        const double ssMix = static_cast<double>(smSs);

        if (ssMix <= 1.0e-4) {
            auto tubeTransfer = [tubePreGain, tubeSag, tubeBias, tanhBias, tubeMakeup](double x) noexcept -> double {
                const double g = x * tubePreGain * tubeSag;
                return (std::tanh(g + tubeBias) - tanhBias) * tubeMakeup;
            };
            L = dcL.process(osL.process(L, tubeTransfer));
            R = dcR.process(osR.process(R, tubeTransfer));
        } else if (ssMix >= 1.0 - 1.0e-4) {
            auto ssTransfer = [ssPreGain, ssSag, ssBias, ssBiasOut, ssMakeup](double x) noexcept -> double {
                const double g = x * ssPreGain * ssSag + ssBias;
                const double g2 = g * g;
                const double y = g / std::sqrt(std::sqrt(1.0 + g2 * g2)) - ssBiasOut;
                return y * ssMakeup;
            };
            L = dcL.process(osL.process(L, ssTransfer));
            R = dcR.process(osR.process(R, ssTransfer));
        } else {
            // Click-free smooth blend during live model switches (constant 4x OS latency)
            auto blendTransfer = [=](double x) noexcept -> double {
                const double gt = x * tubePreGain * tubeSag;
                const double yt = (std::tanh(gt + tubeBias) - tanhBias) * tubeMakeup;
                const double gs = x * ssPreGain * ssSag + ssBias;
                const double gs2 = gs * gs;
                const double ys = (gs / std::sqrt(std::sqrt(1.0 + gs2 * gs2)) - ssBiasOut) * ssMakeup;
                return yt + ssMix * (ys - yt);
            };
            L = dcL.process(osL.process(L, blendTransfer));
            R = dcR.process(osR.process(R, blendTransfer));
        }
    }

private:
    double sr = 44100.0;
    bool smoothersInit = false;
    bool forceCoeffUpdate = true;
    float lastBass = -1.0f, lastMid = -1.0f, lastTreble = -1.0f;
    RhodesModel lastModel = RhodesModel::Suitcase75;

    OnePole bassSm, midSm, trebleSm, driveSm, solidStateSm;

    Biquad lowShelfL, lowShelfR;
    Biquad midEqL, midEqR;
    Biquad highShelfL, highShelfR;
    Biquad presL, presR;

    Oversampler4x osL, osR;
    OnePole sagEnv;
    DcBlocker dcL, dcR;
};

// ==============================================================================
// Vintage Speaker Cabinet Simulator (Procedural Minimum-Phase FIR + Short Room IR)
// Zero-latency uniformly partitioned overlap-save stereo convolution.
// All IRs are synthesized once in prepare() — never on the audio thread.
// Each speaker cab combines: cabinet/speaker resonance, dense cone breakup modes,
// open-back ripple or closed-box panel modes, off-axis HF roll-off, and a short
// early room reflection tail. DirectDI stays flat with zero-click 15 ms crossfade.
// ==============================================================================
class CabinetSimulator {
public:
    static constexpr int kNumSpeakerCabs = 3; // Suitcase4x12, Twin2x12, WarmStudio

    void prepare(double sampleRate) {
        sr = std::max(8000.0, sampleRate);
        cabMixSm.setTimeMs(15.0f, static_cast<float>(sr));
        hpL.setHighpass(sr, 24.0, 0.707);
        hpR.copyCoeffsFrom(hpL);

        // Choose power-of-two partition size B and count P so IR duration is ~21.3 ms
        // across 44.1..192 kHz while keeping CPU sane even at 192 kHz:
        //   44.1/48 kHz -> B=64,  P=16 (N=1024, 21.3 ms @ 48k)
        //   88.2/96 kHz -> B=128, P=16 (N=2048, 21.3 ms @ 96k)
        //   192 kHz     -> B=256, P=16 (N=4096, 21.3 ms @ 192k)
        if (sr <= 52000.0) {
            partSize = 64;
        } else if (sr <= 104000.0) {
            partSize = 128;
        } else {
            partSize = 256;
        }
        numParts = 16;
        irLength = partSize * numParts;
        fftSize = partSize * 2;
        numBins = partSize + 1;
        numTailParts = numParts - 1;

        fadeLen = std::max(64, static_cast<int>(std::lround(0.020 * sr)));

        // Precompute FFT twiddle tables for real-time audio-thread partitioned convolution
        initFftTables(fftSize);

        // Synthesize procedural IRs and precompute partitioned spectra for all 3 speaker cabs
        for (int c = 0; c < kNumSpeakerCabs; ++c) {
            designCabIr(static_cast<CabType>(c), irs[static_cast<size_t>(c)]);
            buildPartitionedSpectra(c);
        }

        // Allocate audio-thread working buffers once in prepare() (zero RT allocations)
        histL.assign(2 * static_cast<size_t>(partSize), 0.0f);
        histR.assign(2 * static_cast<size_t>(partSize), 0.0f);
        prevBlockL.assign(static_cast<size_t>(partSize), 0.0f);
        prevBlockR.assign(static_cast<size_t>(partSize), 0.0f);
        curBlockL.assign(static_cast<size_t>(partSize), 0.0f);
        curBlockR.assign(static_cast<size_t>(partSize), 0.0f);

        fdlL.assign(static_cast<size_t>(numTailParts) * static_cast<size_t>(numBins), CpxF(0.0f, 0.0f));
        fdlR.assign(static_cast<size_t>(numTailParts) * static_cast<size_t>(numBins), CpxF(0.0f, 0.0f));

        tailCurL.assign(static_cast<size_t>(partSize), 0.0f);
        tailCurR.assign(static_cast<size_t>(partSize), 0.0f);
        tailPrevL.assign(static_cast<size_t>(partSize), 0.0f);
        tailPrevR.assign(static_cast<size_t>(partSize), 0.0f);

        fftBuf.assign(static_cast<size_t>(fftSize), CpxF(0.0f, 0.0f));
        accSpec.assign(static_cast<size_t>(numBins), CpxF(0.0f, 0.0f));

        reset();
    }

    void reset() noexcept {
        hpL.reset();
        hpR.reset();
        std::fill(histL.begin(), histL.end(), 0.0f);
        std::fill(histR.begin(), histR.end(), 0.0f);
        std::fill(prevBlockL.begin(), prevBlockL.end(), 0.0f);
        std::fill(prevBlockR.begin(), prevBlockR.end(), 0.0f);
        std::fill(curBlockL.begin(), curBlockL.end(), 0.0f);
        std::fill(curBlockR.begin(), curBlockR.end(), 0.0f);
        std::fill(fdlL.begin(), fdlL.end(), CpxF(0.0f, 0.0f));
        std::fill(fdlR.begin(), fdlR.end(), CpxF(0.0f, 0.0f));
        std::fill(tailCurL.begin(), tailCurL.end(), 0.0f);
        std::fill(tailCurR.begin(), tailCurR.end(), 0.0f);
        std::fill(tailPrevL.begin(), tailPrevL.end(), 0.0f);
        std::fill(tailPrevR.begin(), tailPrevR.end(), 0.0f);

        histPos = 0;
        blockPos = 0;
        fdlHead = 0;
        smoothersInit = false;
        cabSelected = false;
        curSpeakerCab = 0;
        prevSpeakerCab = 0;
        fadePos = fadeLen;
        lastCab = CabType::Suitcase4x12;
    }

    void updateCoeffs(CabType type) noexcept {
        lastCab = type;
        if (type == CabType::DirectDI) return;

        const int idx = std::clamp(static_cast<int>(type), 0, kNumSpeakerCabs - 1);
        if (!cabSelected) {
            curSpeakerCab = idx;
            prevSpeakerCab = idx;
            fadePos = fadeLen;
            cabSelected = true;
            return;
        }
        if (idx != curSpeakerCab) {
            prevSpeakerCab = curSpeakerCab;
            curSpeakerCab = idx;
            fadePos = 0;
            // Immediately populate tailCur for the remaining samples in the current block
            // so mid-block cabinet switches are 100% click-free and L/R symmetric.
            if (!fdlL.empty()) {
                // Hand the outgoing cab's remaining tail to the "prev" path before
                // tailCur is overwritten, so the crossfade starts from the right tail.
                tailPrevL = tailCurL;
                tailPrevR = tailCurR;
                computeTailForCab(curSpeakerCab, tailCurL, tailCurR);
            }
        }
    }

    void processSample(CabType type, float& L, float& R) noexcept {
        updateCoeffs(type);

        const float targetCabMix = (type == CabType::DirectDI) ? 0.0f : 1.0f;
        if (!smoothersInit) {
            cabMixSm.reset(targetCabMix);
            smoothersInit = true;
        }
        const float cabMix = cabMixSm.process(targetCabMix);

        // Flat subsonic highpass shared by DirectDI and speaker cabinets (zero-click crossfade!)
        const float diL = hpL.process(L);
        const float diR = hpR.process(R);

        if (histL.empty()) {
            L = diL;
            R = diR;
            return;
        }

        // Always keep direct history & FDL fed when cab is audible or crossfading;
        // when fully in DirectDI (cabMix < 1e-4), skip convolution CPU cleanly while keeping history fresh.
        histPos = (histPos == 0 ? partSize : histPos) - 1;
        histL[static_cast<size_t>(histPos)] = diL;
        histL[static_cast<size_t>(histPos) + static_cast<size_t>(partSize)] = diL;
        histR[static_cast<size_t>(histPos)] = diR;
        histR[static_cast<size_t>(histPos) + static_cast<size_t>(partSize)] = diR;

        curBlockL[static_cast<size_t>(blockPos)] = diL;
        curBlockR[static_cast<size_t>(blockPos)] = diR;

        float cabL = diL;
        float cabR = diR;

        if (cabMix >= 1.0e-4f) {
            const float* h0Cur = irs[static_cast<size_t>(curSpeakerCab)].data();
            const float* xL = histL.data() + histPos;
            const float* xR = histR.data() + histPos;

            float yL = dot(h0Cur, xL, partSize) + tailCurL[static_cast<size_t>(blockPos)];
            float yR = dot(h0Cur, xR, partSize) + tailCurR[static_cast<size_t>(blockPos)];

            if (fadePos < fadeLen) {
                const float* h0Prev = irs[static_cast<size_t>(prevSpeakerCab)].data();
                const float pL = dot(h0Prev, xL, partSize) + tailPrevL[static_cast<size_t>(blockPos)];
                const float pR = dot(h0Prev, xR, partSize) + tailPrevR[static_cast<size_t>(blockPos)];
                const float a = 0.5f - 0.5f * std::cos(static_cast<float>(kPi)
                                  * static_cast<float>(fadePos + 1) / static_cast<float>(fadeLen));
                yL = pL + a * (yL - pL);
                yR = pR + a * (yR - pR);
                ++fadePos;
                if (fadePos >= fadeLen) {
                    prevSpeakerCab = curSpeakerCab;
                }
            }

            cabL = flushDenormal(yL);
            cabR = flushDenormal(yR);
        } else if (fadePos < fadeLen) {
            fadePos = fadeLen;
            prevSpeakerCab = curSpeakerCab;
        }

        // Advance block counter; every `partSize` samples push the completed block into FDL
        // and compute the next block's overlap-save tail for active cab(s).
        ++blockPos;
        if (blockPos >= partSize) {
            blockPos = 0;
            if (cabMix >= 1.0e-4f || targetCabMix > 0.5f) {
                pushBlockToFdl(prevBlockL, curBlockL, fdlL);
                pushBlockToFdl(prevBlockR, curBlockR, fdlR);
                fdlHead = (fdlHead == 0 ? numTailParts : fdlHead) - 1;

                computeTailForCab(curSpeakerCab, tailCurL, tailCurR);
                if (fadePos < fadeLen) {
                    computeTailForCab(prevSpeakerCab, tailPrevL, tailPrevR);
                }
            } else {
                std::fill(tailCurL.begin(), tailCurL.end(), 0.0f);
                std::fill(tailCurR.begin(), tailCurR.end(), 0.0f);
            }
            prevBlockL.swap(curBlockL);
            prevBlockR.swap(curBlockR);
        }

        if (cabMix < 1.0e-4f) {
            L = diL;
            R = diR;
            return;
        }

        L = diL + cabMix * (cabL - diL);
        R = diR + cabMix * (cabR - diR);
    }

    int getIrLength() const noexcept { return irLength; }
    const std::vector<float>& getImpulseResponse(CabType type) const noexcept {
        const int idx = std::clamp(static_cast<int>(type), 0, kNumSpeakerCabs - 1);
        return irs[static_cast<size_t>(idx)];
    }

private:
    using CpxD = std::complex<double>;
    using CpxF = std::complex<float>;

    static float dot(const float* h, const float* x, int n) noexcept {
        float acc[8] = {};
        for (int k = 0; k < n; k += 8) {
            for (int j = 0; j < 8; ++j) {
                acc[j] += h[k + j] * x[k + j];
            }
        }
        return ((acc[0] + acc[4]) + (acc[1] + acc[5])) + ((acc[2] + acc[6]) + (acc[3] + acc[7]));
    }

    // Offline double-precision radix-2 FFT used only in prepare() for cepstral IR synthesis
    static void fftDouble(std::vector<CpxD>& a, bool inverse) {
        const size_t n = a.size();
        for (size_t i = 1, j = 0; i < n; ++i) {
            size_t bit = n >> 1u;
            for (; j & bit; bit >>= 1u) j ^= bit;
            j ^= bit;
            if (i < j) std::swap(a[i], a[j]);
        }
        for (size_t len = 2; len <= n; len <<= 1u) {
            const double ang = kTwoPi / static_cast<double>(len) * (inverse ? 1.0 : -1.0);
            const CpxD wl(std::cos(ang), std::sin(ang));
            for (size_t i = 0; i < n; i += len) {
                CpxD w(1.0, 0.0);
                for (size_t j = 0; j < len / 2; ++j) {
                    const CpxD u = a[i + j];
                    const CpxD v = a[i + j + len / 2] * w;
                    a[i + j] = u + v;
                    a[i + j + len / 2] = u - v;
                    w *= wl;
                }
            }
        }
        if (inverse) {
            const double invN = 1.0 / static_cast<double>(n);
            for (auto& v : a) v *= invN;
        }
    }

    void initFftTables(int n) {
        bitRev.assign(static_cast<size_t>(n), 0);
        unsigned logN = 0;
        while ((1u << logN) < static_cast<unsigned>(n)) ++logN;
        for (int i = 0; i < n; ++i) {
            unsigned rev = 0;
            for (unsigned b = 0; b < logN; ++b) {
                if (((static_cast<unsigned>(i) >> b) & 1u) != 0u) rev |= 1u << (logN - 1u - b);
            }
            bitRev[static_cast<size_t>(i)] = static_cast<int>(rev);
        }
        twiddleFwd.assign(static_cast<size_t>(n / 2), CpxF(1.0f, 0.0f));
        twiddleInv.assign(static_cast<size_t>(n / 2), CpxF(1.0f, 0.0f));
        for (int k = 0; k < n / 2; ++k) {
            const double ang = kTwoPi * static_cast<double>(k) / static_cast<double>(n);
            const float c = static_cast<float>(std::cos(ang));
            const float s = static_cast<float>(std::sin(ang));
            twiddleFwd[static_cast<size_t>(k)] = CpxF(c, -s);
            twiddleInv[static_cast<size_t>(k)] = CpxF(c, +s);
        }
    }

    void fftFloat(std::vector<CpxF>& a, bool inverse) const noexcept {
        const int n = fftSize;
        for (int i = 0; i < n; ++i) {
            const int j = bitRev[static_cast<size_t>(i)];
            if (i < j) std::swap(a[static_cast<size_t>(i)], a[static_cast<size_t>(j)]);
        }
        const auto& tw = inverse ? twiddleInv : twiddleFwd;
        for (int len = 2; len <= n; len *= 2) {
            const int half = len / 2;
            const int step = n / len;
            for (int i = 0; i < n; i += len) {
                for (int j = 0; j < half; ++j) {
                    const CpxF w = tw[static_cast<size_t>(j) * static_cast<size_t>(step)];
                    const CpxF u = a[static_cast<size_t>(i) + static_cast<size_t>(j)];
                    const CpxF v = a[static_cast<size_t>(i) + static_cast<size_t>(j) + static_cast<size_t>(half)] * w;
                    a[static_cast<size_t>(i) + static_cast<size_t>(j)]        = u + v;
                    a[static_cast<size_t>(i) + static_cast<size_t>(j) + static_cast<size_t>(half)] = u - v;
                }
            }
        }
        if (inverse) {
            const float invN = 1.0f / static_cast<float>(n);
            for (int i = 0; i < n; ++i) {
                a[static_cast<size_t>(i)] *= invN;
            }
        }
    }

    void buildPartitionedSpectra(int cabIdx) {
        const auto& ir = irs[static_cast<size_t>(cabIdx)];
        auto& specs = irPartSpecs[static_cast<size_t>(cabIdx)];
        specs.assign(static_cast<size_t>(numTailParts) * static_cast<size_t>(numBins), CpxF(0.0f, 0.0f));
        std::vector<CpxF> buf(static_cast<size_t>(fftSize), CpxF(0.0f, 0.0f));

        for (int p = 1; p < numParts; ++p) {
            std::fill(buf.begin(), buf.end(), CpxF(0.0f, 0.0f));
            const int offset = p * partSize;
            for (int n = 0; n < partSize; ++n) {
                buf[static_cast<size_t>(n)] = CpxF(ir[static_cast<size_t>(offset) + static_cast<size_t>(n)], 0.0f);
            }
            fftFloat(buf, false);
            CpxF* dst = specs.data() + static_cast<size_t>((p - 1) * numBins);
            for (int b = 0; b < numBins; ++b) {
                dst[b] = buf[static_cast<size_t>(b)];
            }
        }
    }

    void pushBlockToFdl(const std::vector<float>& prevBlk,
                        const std::vector<float>& curBlk,
                        std::vector<CpxF>& fdl) noexcept {
        for (int i = 0; i < partSize; ++i) {
            fftBuf[static_cast<size_t>(i)]            = CpxF(prevBlk[static_cast<size_t>(i)], 0.0f);
            fftBuf[static_cast<size_t>(i) + static_cast<size_t>(partSize)] = CpxF(curBlk[static_cast<size_t>(i)], 0.0f);
        }
        fftFloat(fftBuf, false);
        const int slot = (fdlHead == 0 ? numTailParts : fdlHead) - 1;
        CpxF* dst = fdl.data() + static_cast<size_t>(slot * numBins);
        for (int b = 0; b < numBins; ++b) {
            dst[b] = fftBuf[static_cast<size_t>(b)];
        }
    }

    void computeTailForCab(int cabIdx, std::vector<float>& outL, std::vector<float>& outR) noexcept {
        const auto& specs = irPartSpecs[static_cast<size_t>(cabIdx)];
        auto runChannel = [&](const std::vector<CpxF>& fdl, std::vector<float>& out) noexcept {
            std::fill(accSpec.begin(), accSpec.end(), CpxF(0.0f, 0.0f));
            for (int p = 0; p < numTailParts; ++p) {
                int slot = fdlHead + p;
                if (slot >= numTailParts) slot -= numTailParts;
                const CpxF* xSpec = fdl.data() + static_cast<size_t>(slot * numBins);
                const CpxF* hSpec = specs.data() + static_cast<size_t>(p * numBins);
                for (int b = 0; b < numBins; ++b) {
                    accSpec[static_cast<size_t>(b)] += xSpec[b] * hSpec[b];
                }
            }
            // Reconstruct Hermitian conjugate spectrum for real IFFT
            fftBuf[0] = CpxF(accSpec[0].real(), 0.0f);
            fftBuf[static_cast<size_t>(partSize)] = CpxF(accSpec[static_cast<size_t>(partSize)].real(), 0.0f);
            for (int b = 1; b < partSize; ++b) {
                const CpxF v = accSpec[static_cast<size_t>(b)];
                fftBuf[static_cast<size_t>(b)] = v;
                fftBuf[static_cast<size_t>(fftSize - b)] = std::conj(v);
            }
            fftFloat(fftBuf, true);
            for (int i = 0; i < partSize; ++i) {
                out[static_cast<size_t>(i)] = fftBuf[static_cast<size_t>(partSize) + static_cast<size_t>(i)].real();
            }
        };
        runChannel(fdlL, outL);
        runChannel(fdlR, outR);
    }

    struct CabModelSpec {
        double hpHz, hpQ;
        double resHz, resQ, resDb;
        double dipHz, dipQ, dipDb;
        double airHz, airQ, airDb;
        double lp1Hz, lp1Q;
        double lp2Hz, lp2Q;
        double breakStartHz, breakEndHz, breakDepthDb;
        int numConeModes;
        double offAxisHz, offAxisDbPerOct;
        double openRippleDb, openRippleHz;
        bool closedPanelModes;
        double roomMix; // short early room reflection energy
        uint32_t seed;
    };

    static CabModelSpec specFor(CabType type) noexcept {
        switch (type) {
            case CabType::Suitcase4x12:
                // Classic Rhodes Suitcase enclosed 4x12: warm huge 102 Hz bass resonance,
                // closed-box panel modes, rich 12" cone breakup, smooth off-axis roll-off
                return { 42.0, 0.72, 102.0, 1.35, +3.4, 410.0, 1.10, -1.6, 2100.0, 1.05, +1.8,
                         5800.0, 0.76, 7800.0, 0.65,
                         1400.0, 7200.0, 4.2, 26, 6200.0, 10.0, 0.0, 350.0, true, 0.075, 0x75412C0Du };
            case CabType::Twin2x12:
                // Fender Twin Reverb open-back 2x12 Jensen: punchy 122 Hz resonance,
                // open-back front/rear cancellation ripple, crisp alnico cone sparkle, airy short room
                return { 52.0, 0.78, 122.0, 1.50, +2.6, 560.0, 1.25, -2.2, 2650.0, 1.35, +3.2,
                         6400.0, 0.85, 8500.0, 0.70,
                         1500.0, 7800.0, 4.8, 28, 7000.0, 9.5, 1.5, 320.0, false, 0.095, 0x73212AEFu };
            case CabType::WarmStudio:
            default:
                // Intimate jazz combo: woody 155 Hz cabinet warmth, gentle cone breakup, silky off-axis top
                return { 38.0, 0.70, 155.0, 0.95, +3.0, 820.0, 1.10, -1.2, 1900.0, 0.85, +0.8,
                         4600.0, 0.72, 6500.0, 0.62,
                         1250.0, 6200.0, 3.6, 22, 5200.0, 11.0, 1.1, 410.0, false, 0.065, 0x570D10AAu };
        }
    }

    void designCabIr(CabType type, std::vector<float>& out) const {
        const CabModelSpec sp = specFor(type);

        // Build reference parametric biquads for the overall cabinet tilt + speaker resonance
        Biquad bHp, bRes, bDip, bAir, bLp1, bLp2;
        bHp.setHighpass(sr, sp.hpHz, sp.hpQ);
        bRes.setPeak(sr, sp.resHz, sp.resQ, sp.resDb);
        bDip.setPeak(sr, sp.dipHz, sp.dipQ, sp.dipDb);
        bAir.setPeak(sr, sp.airHz, sp.airQ, sp.airDb);
        bLp1.setLowpass(sr, sp.lp1Hz, sp.lp1Q);
        bLp2.setLowpass(sr, sp.lp2Hz, sp.lp2Q);

        // Oversampled FFT grid for clean folded real-cepstrum minimum-phase reconstruction
        int M = 1;
        while (M < irLength * 8) M *= 2;
        M = std::max(M, 8192);
        const int half = M / 2;
        const double df = sr / static_cast<double>(M);

        struct ConeMode { double fc, sigma, gainDb; };
        std::vector<ConeMode> modes;
        modes.reserve(static_cast<size_t>(sp.numConeModes) + 20);

        FastNoise rng;
        rng.seed(sp.seed);
        auto rnd = [&rng]() noexcept -> double {
            return 0.5 * (static_cast<double>(rng.next()) + 1.0);
        };

        // 1. Dense narrow cone-breakup peaks and notches above ~1.3 kHz
        for (int i = 0; i < sp.numConeModes; ++i) {
            const double u = (static_cast<double>(i) + 0.5 + 0.80 * (rnd() - 0.5)) / static_cast<double>(sp.numConeModes);
            const double fc = sp.breakStartHz * std::pow(sp.breakEndHz / sp.breakStartHz, u);
            const double ramp = clampd(std::log2(fc / sp.breakStartHz), 0.0, 1.0);
            const bool notch = rnd() < 0.45;
            const double q = notch ? (9.0 + 16.0 * rnd()) : (4.5 + 8.5 * rnd());
            double g = notch ? -(0.55 + 0.75 * rnd()) * sp.breakDepthDb * 1.1
                             :  (0.38 + 0.58 * rnd()) * sp.breakDepthDb;
            g *= 0.35 + 0.65 * ramp;
            modes.push_back({ fc, 0.6126 / q, g });
        }
        // 2. Mild non-pistonic cone modes in upper mids (450 Hz .. breakup)
        for (int i = 0; i < 5; ++i) {
            const double fc = 450.0 * std::pow(sp.breakStartHz / 450.0, (static_cast<double>(i) + rnd()) / 5.0);
            const double q = 3.0 + 3.0 * rnd();
            const double g = (rnd() < 0.5 ? -1.0 : 1.0) * (0.5 + 0.8 * rnd());
            modes.push_back({ fc, 0.6126 / q, g });
        }
        // 3. Closed-box cabinet panel / 4-speaker interference modes (Suitcase 4x12)
        if (sp.closedPanelModes) {
            for (int i = 0; i < 5; ++i) {
                const double fc = 175.0 * std::pow(880.0 / 175.0, (static_cast<double>(i) + rnd()) / 5.0);
                const double sign = (i % 2 == 0) ? 1.0 : -1.0;
                modes.push_back({ fc, 0.6126 / (4.0 + 4.0 * rnd()), sign * (0.7 + 1.0 * rnd()) });
            }
            modes.push_back({ 1150.0, 0.6126 / 3.2, -2.0 });
            modes.push_back({ 1820.0, 0.6126 / 3.2, -1.6 });
        }

        // Evaluate target magnitude spectrum (relative to shared 24 Hz HP so DirectDI stays flat)
        Biquad sharedHp;
        sharedHp.setHighpass(sr, 24.0, 0.707);

        std::vector<double> baseDb(static_cast<size_t>(half + 1));
        std::vector<double> targetDb(static_cast<size_t>(half + 1));
        for (int k = 0; k <= half; ++k) {
            const double f = std::max(1.0, static_cast<double>(k) * df);
            const double hpRatio = bHp.magnitudeAt(f, sr) / std::max(1.0e-5, sharedHp.magnitudeAt(f, sr));
            const double baseMag = hpRatio
                                 * bRes.magnitudeAt(f, sr)
                                 * bDip.magnitudeAt(f, sr)
                                 * bAir.magnitudeAt(f, sr)
                                 * bLp1.magnitudeAt(f, sr)
                                 * bLp2.magnitudeAt(f, sr);
            const double base = 20.0 * std::log10(std::max(1.0e-6, baseMag));
            double d = base;

            const double lf = std::log2(f);
            for (const auto& m : modes) {
                const double z = (lf - std::log2(m.fc)) / m.sigma;
                if (std::abs(z) < 6.0) {
                    d += m.gainDb * std::exp(-0.5 * z * z);
                }
            }
            // Open-back cancellation ripple (Twin 2x12, WarmStudio combo)
            if (sp.openRippleDb > 0.0) {
                const double w = clampd((f - 100.0) / 120.0, 0.0, 1.0) * std::exp(-f / 1500.0);
                d += sp.openRippleDb * std::cos(kTwoPi * f / sp.openRippleHz) * w;
            }
            // Smooth off-axis HF cone beaming roll-off
            const double x = std::log2(f / sp.offAxisHz);
            d -= sp.offAxisDbPerOct * 0.25 * std::log2(1.0 + std::exp2(4.0 * x));

            baseDb[static_cast<size_t>(k)] = base;
            targetDb[static_cast<size_t>(k)] = std::max(-90.0, d);
        }

        // Level-match to original Rhodes cabinet curve using Rhodes-weighted energy (80 Hz .. 5 kHz)
        auto weightedGainDb = [&](const std::vector<double>& curveDb) {
            double acc = 0.0, norm = 0.0;
            for (int k = 1; k <= half; ++k) {
                const double f = static_cast<double>(k) * df;
                if (f < 80.0 || f > 5500.0) continue;
                const double fw = std::max(400.0, f);
                const double wgt = 1.0 / (fw * fw);
                acc += std::pow(10.0, curveDb[static_cast<size_t>(k)] / 10.0) * wgt;
                norm += wgt;
            }
            return 10.0 * std::log10(acc / std::max(1e-18, norm));
        };
        const double baseGain = weightedGainDb(baseDb);
        const double corr = baseGain - weightedGainDb(targetDb);
        for (auto& d : targetDb) d += corr;

        // Minimum-phase reconstruction via folded real cepstrum (zero added group-delay latency!)
        std::vector<CpxD> buf(static_cast<size_t>(M));
        constexpr double kLn10Over20 = 0.11512925464970229;
        for (int k = 0; k <= half; ++k) {
            buf[static_cast<size_t>(k)] = CpxD(targetDb[static_cast<size_t>(k)] * kLn10Over20, 0.0);
        }
        for (int k = half + 1; k < M; ++k) {
            buf[static_cast<size_t>(k)] = buf[static_cast<size_t>(M - k)];
        }
        fftDouble(buf, true);
        for (int n = 1; n < half; ++n) {
            buf[static_cast<size_t>(n)] = CpxD(2.0 * buf[static_cast<size_t>(n)].real(), 0.0);
        }
        buf[0] = CpxD(buf[0].real(), 0.0);
        buf[static_cast<size_t>(half)] = CpxD(buf[static_cast<size_t>(half)].real(), 0.0);
        for (int n = half + 1; n < M; ++n) {
            buf[static_cast<size_t>(n)] = CpxD(0.0, 0.0);
        }
        fftDouble(buf, false);
        for (auto& c : buf) c = std::exp(c);
        fftDouble(buf, true);

        std::vector<double> h(static_cast<size_t>(irLength), 0.0);
        for (int n = 0; n < irLength; ++n) {
            h[static_cast<size_t>(n)] = buf[static_cast<size_t>(n)].real();
        }

        // 4. Short early room reflection component (2.8..13.5 ms, softly low-passed & damped)
        //    Convolved cleanly with the minimum-phase speaker impulse so reflections carry speaker tone!
        if (sp.roomMix > 0.0) {
            static constexpr std::array<double, 7> kReflMs = { 2.8, 4.7, 6.9, 8.8, 10.7, 12.6, 14.4 };
            std::vector<double> roomIr(static_cast<size_t>(irLength), 0.0);
            Biquad roomLp;
            roomLp.setLowpass(sr, 3400.0, 0.707);
            for (size_t r = 0; r < kReflMs.size(); ++r) {
                const double jitter = (rnd() - 0.5) * 0.45;
                const int tap = static_cast<int>(std::lround((kReflMs[r] + jitter) * 0.001 * sr));
                if (tap > 4 && tap < irLength - 8) {
                    const double sign = ((r & 1u) == 0u) ? 1.0 : -1.0;
                    const double decay = std::exp(-static_cast<double>(r) * 0.34);
                    const double amp = sp.roomMix * 0.52 * sign * decay * (0.75 + 0.50 * rnd());
                    // Add a short low-pass-colored copy of the early speaker impulse (first 2.5 ms)
                    const int copyLen = std::min(irLength - tap, static_cast<int>(0.0025 * sr));
                    for (int k = 0; k < copyLen; ++k) {
                        roomIr[static_cast<size_t>(tap) + static_cast<size_t>(k)] += h[static_cast<size_t>(k)] * amp;
                    }
                }
            }
            for (int n = 0; n < irLength; ++n) {
                h[static_cast<size_t>(n)] += static_cast<double>(roomLp.process(static_cast<float>(roomIr[static_cast<size_t>(n)])));
            }
        }

        // Half-cosine window over the final 25% of the IR so truncation is completely smooth
        const int fadeStart = static_cast<int>(0.75 * irLength);
        for (int n = fadeStart; n < irLength; ++n) {
            const double w = 0.5 + 0.5 * std::cos(kPi * static_cast<double>(n - fadeStart)
                                                    / static_cast<double>(irLength - fadeStart));
            h[static_cast<size_t>(n)] *= w;
        }

        // Final loudness match to base parametric curve after room + windowing
        std::fill(buf.begin(), buf.end(), CpxD(0.0, 0.0));
        for (int n = 0; n < irLength; ++n) {
            buf[static_cast<size_t>(n)] = CpxD(h[static_cast<size_t>(n)], 0.0);
        }
        fftDouble(buf, false);
        for (int k = 0; k <= half; ++k) {
            targetDb[static_cast<size_t>(k)] = 20.0 * std::log10(std::max(1.0e-9, std::abs(buf[static_cast<size_t>(k)])));
        }
        const double finalCorr = std::pow(10.0, (baseGain - weightedGainDb(targetDb)) / 20.0);
        out.assign(static_cast<size_t>(irLength), 0.0f);
        for (int n = 0; n < irLength; ++n) {
            out[static_cast<size_t>(n)] = static_cast<float>(h[static_cast<size_t>(n)] * finalCorr);
        }
    }

    double sr = 48000.0;
    int partSize = 64;
    int numParts = 16;
    int numTailParts = 15;
    int irLength = 1024;
    int fftSize = 128;
    int numBins = 65;

    bool smoothersInit = false;
    bool cabSelected = false;
    CabType lastCab = CabType::Suitcase4x12;
    int curSpeakerCab = 0;
    int prevSpeakerCab = 0;
    int fadePos = 960;
    int fadeLen = 960;
    OnePole cabMixSm;
    Biquad hpL, hpR;

    std::array<std::vector<float>, kNumSpeakerCabs> irs;
    std::array<std::vector<CpxF>, kNumSpeakerCabs> irPartSpecs;

    std::vector<int> bitRev;
    std::vector<CpxF> twiddleFwd, twiddleInv;

    std::vector<float> histL, histR;
    int histPos = 0;

    std::vector<float> prevBlockL, prevBlockR;
    std::vector<float> curBlockL, curBlockR;
    int blockPos = 0;

    std::vector<CpxF> fdlL, fdlR;
    int fdlHead = 0;

    std::vector<float> tailCurL, tailCurR;
    std::vector<float> tailPrevL, tailPrevR;
    std::vector<CpxF> fftBuf;
    std::vector<CpxF> accSpec;
};

} // namespace rhodex::dsp
