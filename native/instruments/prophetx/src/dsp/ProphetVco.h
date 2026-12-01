#pragma once

#include "DspUtils.h"
#include <cmath>

namespace prophetx::dsp
{

// Prophet-5 Dual Analog VCO Pair (SSM2030 / CEM3340 inspired)
//
// Authentic architecture:
//   - OSC B: Sawtooth + Triangle + Pulse (simultaneously selectable),
//            LO FREQ mode, KBD tracking toggle, and master phase source for Hard Sync.
//   - OSC A: Sawtooth + Pulse (simultaneously selectable),
//            Hard Synced by OSC B (when SYNC is enabled, Osc A's phase resets at the exact
//            fractional subsample instant Osc B wraps from 1.0 -> 0.0).
//
// Anti-aliasing:
//   Uses exact 2-sample PolyBLEP residual injection (1-sample pipeline delay) for every step
//   discontinuity: normal phase wraps, pulse width transitions, AND arbitrary-height Hard Sync
//   resets at fractional subsample offsets. Triangle uses PolyBLAMP slope-discontinuity correction
//   for silky clean high-register harmonics.
class ProphetVcoPair
{
public:
    struct Outputs
    {
        float oscA = 0.0f;      // Selected Osc A mix (for Mixer)
        float oscB = 0.0f;      // Selected Osc B mix (for Mixer)
        float oscBMod = 0.0f;   // Osc B output for POLY-MOD (always active even if mixer=0)
    };

    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        invSr = 1.0 / sr;
        reset(0.0, 0.0);
    }

    void reset(double initPhaseA = 0.0, double initPhaseB = 0.0) noexcept
    {
        phaseA = initPhaseA - std::floor(initPhaseA);
        phaseB = initPhaseB - std::floor(initPhaseB);

        prevSawA = 2.0 * phaseA - 1.0;
        prevPulseA = (phaseA < 0.5) ? 1.0 : -1.0;
        blepSawA = 0.0;
        blepPulseA = 0.0;

        prevSawB = 2.0 * phaseB - 1.0;
        prevPulseB = (phaseB < 0.5) ? 1.0 : -1.0;
        prevTriB = rawTri(phaseB);
        blepSawB = 0.0;
        blepPulseB = 0.0;
        blampTriB = 0.0;
    }

    Outputs process(double freqAHz,
                    double freqBHz,
                    bool aSaw,
                    bool aPulse,
                    double pwA,
                    bool syncAFromB,
                    bool bSaw,
                    bool bTri,
                    bool bPulse,
                    double pwB) noexcept
    {
        pwA = clampd(pwA, 0.04, 0.96);
        pwB = clampd(pwB, 0.04, 0.96);

        const double dtA = clampd(freqAHz * invSr, 0.0, 0.48);
        const double dtB = clampd(freqBHz * invSr, 0.0, 0.48);

        // =====================================================================
        // 1. Advance OSC B first (Master for Hard Sync + source for Poly-Mod)
        // =====================================================================
        const double oldPhaseB = phaseB;
        const double newPhaseB = oldPhaseB + dtB;

        bool bWrapped = false;
        double syncFrac = 0.0; // Fractional instant f in [0, 1] within [n-1, n] where Osc B wrapped

        double curBlepSawB = 0.0;
        double curBlepPulseB = 0.0;
        double curBlampTriB = 0.0;

        // Check Pulse falling edge (phase crossing pwB) before wrap
        if (oldPhaseB < pwB && newPhaseB >= pwB && dtB > 1.0e-12)
        {
            const double f = clampd((pwB - oldPhaseB) / dtB, 0.0, 1.0);
            // Step from +1 to -1 => H = -2
            addBlep(f, -2.0, blepPulseB, curBlepPulseB);
        }

        // Check Triangle slope reversal at 0.5 (from +4/dt? slope +4 to -4 => deltaSlope = -8*dtB)
        if (oldPhaseB < 0.5 && newPhaseB >= 0.5 && dtB > 1.0e-12)
        {
            const double f = clampd((0.5 - oldPhaseB) / dtB, 0.0, 1.0);
            addBlamp(f, -8.0 * dtB, blampTriB, curBlampTriB);
        }

        if (newPhaseB >= 1.0)
        {
            bWrapped = true;
            syncFrac = (dtB > 1.0e-12) ? clampd((1.0 - oldPhaseB) / dtB, 0.0, 1.0) : 0.0;
            phaseB = newPhaseB - std::floor(newPhaseB);

            // Sawtooth downward step H = -2 at syncFrac
            addBlep(syncFrac, -2.0, blepSawB, curBlepSawB);
            // Pulse upward step H = +2 at syncFrac
            addBlep(syncFrac, +2.0, blepPulseB, curBlepPulseB);
            // Triangle slope reversal at 0.0/1.0 (from -4 to +4 => deltaSlope = +8*dtB)
            addBlamp(syncFrac, +8.0 * dtB, blampTriB, curBlampTriB);

            // Handle pulse crossing pwB after wrap if dtB is large and pwB very small
            if (phaseB >= pwB && dtB > 1.0e-12)
            {
                const double f2 = clampd((1.0 + pwB - oldPhaseB) / dtB, 0.0, 1.0);
                addBlep(f2, -2.0, blepPulseB, curBlepPulseB);
            }
        }
        else
        {
            phaseB = newPhaseB;
        }

        const double outSawB = prevSawB + blepSawB;
        const double outPulseB = prevPulseB + blepPulseB;
        const double outTriB = prevTriB + blampTriB;

        // Compute new naive values for next sample's output (1-sample BLEP pipeline)
        prevSawB = 2.0 * phaseB - 1.0;
        prevPulseB = (phaseB < pwB) ? 1.0 : -1.0;
        prevTriB = rawTri(phaseB);
        blepSawB = curBlepSawB;
        blepPulseB = curBlepPulseB;
        blampTriB = curBlampTriB;

        // =====================================================================
        // 2. Advance OSC A (with exact fractional-sample Hard Sync from OSC B)
        // =====================================================================
        const double oldPhaseA = phaseA;
        double curBlepSawA = 0.0;
        double curBlepPulseA = 0.0;

        if (syncAFromB && bWrapped)
        {
            // Sub-interval 1: advance from oldPhaseA for duration syncFrac * dtA
            const double pAtSyncUnwrapped = oldPhaseA + syncFrac * dtA;
            if (dtA > 1.0e-12)
            {
                if (oldPhaseA < pwA && pAtSyncUnwrapped >= pwA)
                {
                    const double f = clampd((pwA - oldPhaseA) / dtA, 0.0, syncFrac);
                    addBlep(f, -2.0, blepPulseA, curBlepPulseA);
                }
                if (pAtSyncUnwrapped >= 1.0)
                {
                    const double fWrap = clampd((1.0 - oldPhaseA) / dtA, 0.0, syncFrac);
                    addBlep(fWrap, -2.0, blepSawA, curBlepSawA);
                    addBlep(fWrap, +2.0, blepPulseA, curBlepPulseA);
                }
            }

            const double pBeforeReset = pAtSyncUnwrapped - std::floor(pAtSyncUnwrapped);

            // Hard Sync Reset discontinuity at exact fractional instant syncFrac:
            //   Saw jumps from (2 * pBeforeReset - 1) to -1 => H = -2 * pBeforeReset
            const double sawBefore = 2.0 * pBeforeReset - 1.0;
            const double sawStep = -1.0 - sawBefore;
            addBlep(syncFrac, sawStep, blepSawA, curBlepSawA);

            //   Pulse jumps from (pBeforeReset < pwA ? +1 : -1) to +1
            const double pulseBefore = (pBeforeReset < pwA) ? 1.0 : -1.0;
            const double pulseStep = 1.0 - pulseBefore;
            if (std::abs(pulseStep) > 0.01)
                addBlep(syncFrac, pulseStep, blepPulseA, curBlepPulseA);

            // Sub-interval 2: Osc A resets to 0.0 at syncFrac and advances for (1 - syncFrac) * dtA
            const double pAfter = (1.0 - syncFrac) * dtA;
            if (pAfter >= pwA && dtA > 1.0e-12)
            {
                const double f2 = clampd(syncFrac + pwA / dtA, syncFrac, 1.0);
                addBlep(f2, -2.0, blepPulseA, curBlepPulseA);
            }
            phaseA = pAfter - std::floor(pAfter);
        }
        else
        {
            const double newPhaseA = oldPhaseA + dtA;

            if (oldPhaseA < pwA && newPhaseA >= pwA && dtA > 1.0e-12)
            {
                const double f = clampd((pwA - oldPhaseA) / dtA, 0.0, 1.0);
                addBlep(f, -2.0, blepPulseA, curBlepPulseA);
            }

            if (newPhaseA >= 1.0)
            {
                const double fWrap = (dtA > 1.0e-12) ? clampd((1.0 - oldPhaseA) / dtA, 0.0, 1.0) : 0.0;
                phaseA = newPhaseA - std::floor(newPhaseA);

                addBlep(fWrap, -2.0, blepSawA, curBlepSawA);
                addBlep(fWrap, +2.0, blepPulseA, curBlepPulseA);

                if (phaseA >= pwA && dtA > 1.0e-12)
                {
                    const double f2 = clampd((1.0 + pwA - oldPhaseA) / dtA, 0.0, 1.0);
                    addBlep(f2, -2.0, blepPulseA, curBlepPulseA);
                }
            }
            else
            {
                phaseA = newPhaseA;
            }
        }

        const double outSawA = prevSawA + blepSawA;
        const double outPulseA = prevPulseA + blepPulseA;

        prevSawA = 2.0 * phaseA - 1.0;
        prevPulseA = (phaseA < pwA) ? 1.0 : -1.0;
        blepSawA = curBlepSawA;
        blepPulseA = curBlepPulseA;

        // =====================================================================
        // 3. Mix selected waveforms (authentic Prophet-5 simultaneous switches)
        // =====================================================================
        // DC-compensate pulse width shift slightly: mean of pulse is (2*pw - 1)
        const double dcPulseA = outPulseA - (2.0 * pwA - 1.0) * 0.65;
        const double dcPulseB = outPulseB - (2.0 * pwB - 1.0) * 0.65;

        double mixA = 0.0;
        int countA = 0;
        if (aSaw)   { mixA += outSawA;   ++countA; }
        if (aPulse) { mixA += dcPulseA;  ++countA; }
        if (countA == 2) mixA *= 0.72; // Prophet-5 analog waveform summing gain

        double mixB = 0.0;
        int countB = 0;
        if (bSaw)   { mixB += outSawB;   ++countB; }
        if (bTri)   { mixB += outTriB;   ++countB; }
        if (bPulse) { mixB += dcPulseB;  ++countB; }
        if (countB == 2) mixB *= 0.72;
        else if (countB == 3) mixB *= 0.58;

        // For Poly-Mod, if user turned off all Osc B waveform switches, fall back to Triangle
        const double modB = (countB > 0) ? mixB : outTriB;

        Outputs out;
        out.oscA = static_cast<float>(mixA);
        out.oscB = static_cast<float>(mixB);
        out.oscBMod = static_cast<float>(modB);
        return out;
    }

private:
    static double rawTri(double p) noexcept
    {
        return (p < 0.5) ? (4.0 * p - 1.0) : (3.0 - 4.0 * p);
    }

    // Exact 2-sample PolyBLEP residual for a step of height H at fractional time f in [0, 1]
    // between previous sample (n-1) and current sample (n):
    //   sample n-1 gets +0.5 * H * (1 - f)^2
    //   sample n   gets -0.5 * H * f^2
    static void addBlep(double f, double stepH, double& prevSampleAcc, double& curSampleAcc) noexcept
    {
        const double omf = 1.0 - f;
        prevSampleAcc += 0.5 * stepH * omf * omf;
        curSampleAcc  -= 0.5 * stepH * f * f;
    }

    // 2-sample PolyBLAMP residual for a slope discontinuity deltaSlope at fractional time f in [0, 1]
    static void addBlamp(double f, double deltaSlope, double& prevSampleAcc, double& curSampleAcc) noexcept
    {
        const double omf = 1.0 - f;
        prevSampleAcc += (1.0 / 6.0) * deltaSlope * omf * omf * omf;
        curSampleAcc  += (1.0 / 6.0) * deltaSlope * f * f * f;
    }

    double sr = 48000.0;
    double invSr = 1.0 / 48000.0;

    double phaseA = 0.0;
    double phaseB = 0.0;

    double prevSawA = 0.0;
    double prevPulseA = 0.0;
    double blepSawA = 0.0;
    double blepPulseA = 0.0;

    double prevSawB = 0.0;
    double prevPulseB = 0.0;
    double prevTriB = 0.0;
    double blepSawB = 0.0;
    double blepPulseB = 0.0;
    double blampTriB = 0.0;
};

} // namespace prophetx::dsp
