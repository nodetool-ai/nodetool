#pragma once

#include "DspUtils.h"
#include "RhodesParameters.h"

#include <cmath>

namespace rhodex::dsp {

// ==============================================================================
// Rhodes Preamp EQ + 4x Oversampled 12AX7/6L6 Tube Amp (with Dynamic Sag)
// ==============================================================================
class PreampAndTubeStage {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        sagEnv.setTimeMs(38.0f, static_cast<float>(sr));
        sagEnv.reset(0.0f);
        dcL.prepare(sr, 10.0);
        dcR.prepare(sr, 10.0);
        osL.reset();
        osR.reset();
        forceCoeffUpdate = true;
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
        forceCoeffUpdate = true;
    }

    void updateCoeffs(const RhodesParams& params) noexcept {
        if (!forceCoeffUpdate
            && params.bass == lastBass
            && params.mid == lastMid
            && params.treble == lastTreble
            && params.model == lastModel) {
            return;
        }
        forceCoeffUpdate = false;
        lastBass = params.bass;
        lastMid = params.mid;
        lastTreble = params.treble;
        lastModel = params.model;

        // Suitcase Baxandall Bass Shelf (~135 Hz, warm & tight without muddying chords)
        const double bassDb = (static_cast<double>(params.bass) - 0.5) * 13.0 + 0.6;
        lowShelfL.setLowShelf(sr, 132.0, 0.72, bassDb);
        lowShelfR.setLowShelf(sr, 132.0, 0.72, bassDb);

        // Mid Control: <0.5 = Dyno-My-Piano mid-scoop (~500 Hz), >0.5 = warm woody bark presence (~680 Hz)
        const double midNorm = static_cast<double>(params.mid) - 0.5;
        const double midFreq = (midNorm < 0.0) ? 490.0 : 680.0;
        const double midQ    = (midNorm < 0.0) ? 0.95  : 1.15;
        const double midDb   = midNorm * 11.0;
        midEqL.setPeak(sr, midFreq, midQ, midDb);
        midEqR.setPeak(sr, midFreq, midQ, midDb);

        // Treble Shelf (~2.9 kHz, or ~3.9 kHz for Dyno sparkle)
        const double trebleFreq = (params.model == RhodesModel::DynoMyPiano) ? 3900.0 : 2850.0;
        const double trebleDb = (static_cast<double>(params.treble) - 0.5) * 13.0;
        highShelfL.setHighShelf(sr, trebleFreq, 0.70, trebleDb);
        highShelfR.setHighShelf(sr, trebleFreq, 0.70, trebleDb);

        // Model-specific preamp sweet-spot presence contour
        double presFreq = 1900.0, presQ = 0.85, presDb = 0.0;
        switch (params.model) {
            case RhodesModel::MkI73:       presFreq = 1450.0; presQ = 0.9; presDb = +1.0; break;
            case RhodesModel::Suitcase75:  presFreq = 1850.0; presQ = 0.8; presDb = +0.8; break;
            case RhodesModel::MkII80:      presFreq = 2600.0; presQ = 0.9; presDb = +1.5; break;
            case RhodesModel::DynoMyPiano: presFreq = 3400.0; presQ = 0.8; presDb = +2.8; break;
            case RhodesModel::StudioFat:   presFreq =  210.0; presQ = 0.7; presDb = +1.4; break;
        }
        presL.setPeak(sr, presFreq, presQ, presDb);
        presR.setPeak(sr, presFreq, presQ, presDb);
    }

    void processSample(const RhodesParams& params, float& L, float& R) noexcept {
        // 1. Preamp Baxandall / Dyno EQ
        L = presL.process(highShelfL.process(midEqL.process(lowShelfL.process(L))));
        R = presR.process(highShelfR.process(midEqR.process(lowShelfR.process(R))));

        // 2. High-Headroom 4x Oversampled 12AX7/6L6 Tube Stage
        // Real Twin Reverb / Suitcase amps have huge clean headroom:
        //   - driveAmt 0.00..0.35: crystal-clean, silky, open chords with only subtle warm bloom
        //   - driveAmt 0.40..0.75: gentle vintage tube saturation & sag on fortissimo peaks
        //   - driveAmt 0.80..1.00: authentic cranked Twin Reverb breakup
        const float driveAmt = clampf(params.tubeDrive, 0.0f, 1.0f);
        if (driveAmt < 0.01f) {
            L = dcL.process(L);
            R = dcR.process(R);
            return;
        }

        // High headroom divider (2.2) keeps normal 6-note chords completely linear when drive is low!
        const double driveCurve = static_cast<double>(driveAmt * driveAmt);
        const double preGain = (1.0 + 3.4 * driveCurve) / 2.2;

        // Gentle B+ supply sag (only engages softly on loud peaks at higher drive)
        const float peakAbs = std::max(std::abs(L), std::abs(R));
        const float sag = sagEnv.process(peakAbs);
        const double sagFactor = 1.0 / (1.0 + static_cast<double>(sag) * (0.14 * driveCurve));
        const double biasShift = 0.035 * driveCurve;

        auto tubeTransfer = [preGain, sagFactor, biasShift](double x) noexcept -> double {
            double g = x * preGain * sagFactor;
            double shifted = g + biasShift;
            return std::tanh(shifted) - std::tanh(biasShift);
        };

        // Exact small-signal unity gain compensation so turning drive never boosts into clipping
        const double smallSigGain = preGain * (1.0 - std::tanh(biasShift) * std::tanh(biasShift));
        const float makeup = static_cast<float>(1.0 / std::max(0.1, smallSigGain * std::pow(1.0 + 1.6 * driveCurve, 0.35)));

        L = dcL.process(osL.process(L, tubeTransfer) * makeup);
        R = dcR.process(osR.process(R, tubeTransfer) * makeup);
    }

private:
    double sr = 44100.0;
    bool forceCoeffUpdate = true;
    float lastBass = -1.0f, lastMid = -1.0f, lastTreble = -1.0f;
    RhodesModel lastModel = RhodesModel::Suitcase75;

    Biquad lowShelfL, lowShelfR;
    Biquad midEqL, midEqR;
    Biquad highShelfL, highShelfR;
    Biquad presL, presR;

    Oversampler4x osL, osR;
    OnePole sagEnv;
    DcBlocker dcL, dcR;
};

// ==============================================================================
// Vintage Speaker Cabinet Voicing (Stereo, Zero-Latency Multi-Band Modal Voicing)
// Models:
//   - Suitcase 4x12: Huge warm low-end cabinet resonance (~95 Hz), smooth woody mids, silky 5.5 kHz rolloff
//   - Twin Reverb 2x12: Open-back Jensen punch (~115 Hz), sparkling 2.4 kHz presence, crisp 6.8 kHz top
//   - Warm Studio Jazz Amp: Pillowy low-mid cushion (~165 Hz), velvety 4.5 kHz top
//   - Direct DI: Transparent full-range studio path (gentle subsonic cleanup only)
// ==============================================================================
class CabinetSimulator {
public:
    void prepare(double sampleRate) noexcept {
        sr = std::max(8000.0, sampleRate);
        forceUpdate = true;
        reset();
    }

    void reset() noexcept {
        hpL.reset(); hpR.reset();
        resL.reset(); resR.reset();
        dipL.reset(); dipR.reset();
        airL.reset(); airR.reset();
        lp1L.reset(); lp1R.reset();
        lp2L.reset(); lp2R.reset();
        forceUpdate = true;
    }

    void updateCoeffs(CabType type) noexcept {
        if (!forceUpdate && type == lastCab) return;
        forceUpdate = false;
        lastCab = type;

        switch (type) {
            case CabType::Suitcase4x12:
                hpL.setHighpass(sr, 42.0, 0.72);
                resL.setPeak(sr, 102.0, 1.35, +3.4);    // Big closed/ported Suitcase cab thump
                dipL.setPeak(sr, 410.0, 1.10, -1.6);    // Clean up boxiness
                airL.setPeak(sr, 2100.0, 1.05, +1.8);   // Cone breakup sweetness
                lp1L.setLowpass(sr, 5800.0, 0.76);
                lp2L.setLowpass(sr, 7800.0, 0.65);
                break;

            case CabType::Twin2x12:
                hpL.setHighpass(sr, 52.0, 0.78);
                resL.setPeak(sr, 122.0, 1.50, +2.6);    // Open-back 2x12 punch
                dipL.setPeak(sr, 560.0, 1.25, -2.2);    // Fender blackface mid scoop
                airL.setPeak(sr, 2650.0, 1.35, +3.2);   // Jensen C12N sparkle & bark bite
                lp1L.setLowpass(sr, 6400.0, 0.85);
                lp2L.setLowpass(sr, 8500.0, 0.70);
                break;

            case CabType::WarmStudio:
                hpL.setHighpass(sr, 38.0, 0.70);
                resL.setPeak(sr, 155.0, 0.95, +3.0);    // Thick neo-soul / jazz low-mid cushion
                dipL.setPeak(sr, 820.0, 1.10, -1.2);
                airL.setPeak(sr, 1900.0, 0.85, +0.8);
                lp1L.setLowpass(sr, 4600.0, 0.72);
                lp2L.setLowpass(sr, 6500.0, 0.62);
                break;

            case CabType::DirectDI:
                hpL.setHighpass(sr, 24.0, 0.707);
                resL.setPeak(sr, 120.0, 0.80, 0.0);
                dipL.setPeak(sr, 500.0, 1.00, 0.0);
                airL.setPeak(sr, 3000.0, 0.80, 0.0);
                lp1L.setLowpass(sr, 18500.0, 0.707);
                lp2L.setLowpass(sr, 19500.0, 0.707);
                break;
        }
        hpR = hpL; resR = resL; dipR = dipL; airR = airL; lp1R = lp1L; lp2R = lp2L;
        hpR.reset(); resR.reset(); dipR.reset(); airR.reset(); lp1R.reset(); lp2R.reset();
    }

    void processSample(CabType type, float& L, float& R) noexcept {
        if (type == CabType::DirectDI) {
            L = hpL.process(L);
            R = hpR.process(R);
            return;
        }
        L = lp2L.process(lp1L.process(airL.process(dipL.process(resL.process(hpL.process(L))))));
        R = lp2R.process(lp1R.process(airR.process(dipR.process(resR.process(hpR.process(R))))));
    }

private:
    double sr = 44100.0;
    bool forceUpdate = true;
    CabType lastCab = CabType::Suitcase4x12;

    Biquad hpL, hpR, resL, resR, dipL, dipR, airL, airR, lp1L, lp1R, lp2L, lp2R;
};

} // namespace rhodex::dsp
