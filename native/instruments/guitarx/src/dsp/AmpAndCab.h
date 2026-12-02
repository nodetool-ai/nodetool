#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Polyphase 2x Halfband IIR Allpass Upsampler/Downsampler (HIIR-style steep anti-aliasing)
// Cascaded twice to form a rock-solid, zero-ripple, low-latency 4x oversampler for tube stages.
class Halfband2x
{
public:
    void reset() noexcept
    {
        a0_z1 = a0_z2 = a1_z1 = a1_z2 = 0.0;
        b0_z1 = b0_z2 = b1_z1 = b1_z2 = 0.0;
        upPrev = 0.0;
        dnPrev = 0.0;
    }

    // Upsample 1 sample -> 2 samples
    void upsample(double in, double& out0, double& out1) noexcept
    {
        // Branch A (cA0 = 0.161758, cA1 = 0.733029)
        const double a0 = cA0 * (in - a0_z2) + a0_z1;
        a0_z1 = in; a0_z2 = a0;
        const double a1 = cA1 * (a0 - a1_z2) + a1_z1;
        a1_z1 = a0; a1_z2 = a1;

        // Branch B (cB0 = 0.412620, cB1 = 0.903766)
        const double b0 = cB0 * (in - b0_z2) + b0_z1;
        b0_z1 = in; b0_z2 = b0;
        const double b1 = cB1 * (b0 - b1_z2) + b1_z1;
        b1_z1 = b0; b1_z2 = b1;

        out0 = flushDenormal(a1);
        out1 = flushDenormal(b1);
    }

    // Downsample 2 samples -> 1 sample
    double downsample(double in0, double in1) noexcept
    {
        // Branch A processes in0
        const double a0 = cA0 * (in0 - a0_z2) + a0_z1;
        a0_z1 = in0; a0_z2 = a0;
        const double a1 = cA1 * (a0 - a1_z2) + a1_z1;
        a1_z1 = a0; a1_z2 = a1;

        // Branch B processes in1 (delayed by 1 sample relative to A in polyphase sum)
        const double b0 = cB0 * (in1 - b0_z2) + b0_z1;
        b0_z1 = in1; b0_z2 = b0;
        const double b1 = cB1 * (b0 - b1_z2) + b1_z1;
        b1_z1 = b0; b1_z2 = b1;

        // Branch A (cA < cB -> shorter phase delay) receives the 1-sample polyphase delay dnPrev
        // so both branches align in-phase across the passband and cancel cleanly above Nyquist/2!
        const double out = 0.5 * (dnPrev + b1);
        dnPrev = flushDenormal(a1);
        return flushDenormal(out);
    }

private:
    static constexpr double cA0 = 0.16175849836770106;
    static constexpr double cA1 = 0.7330289323414905;
    static constexpr double cB0 = 0.4126205212269967;
    static constexpr double cB1 = 0.9037660015014176;

    double a0_z1 = 0.0, a0_z2 = 0.0, a1_z1 = 0.0, a1_z2 = 0.0;
    double b0_z1 = 0.0, b0_z2 = 0.0, b1_z1 = 0.0, b1_z2 = 0.0;
    double upPrev = 0.0;
    double dnPrev = 0.0;
};

// 4x Oversampled Tube Amp + Interactive Tone Stack + Parametric Speaker Cabinet (Zero Static IRs)
class AmpAndCab
{
public:
    void prepare(double sr)
    {
        sampleRate = sr;
        osRate = sr * 4.0;
        reset();
        updateFilters(GuitarParameters{}, true);
    }

    void reset() noexcept
    {
        upStage1.reset();
        upStage2a.reset();
        upStage2b.reset();
        dnStage2a.reset();
        dnStage2b.reset();
        dnStage1.reset();

        inputHp.reset();
        interStageHp1.reset();
        interStageHp2.reset();
        interStageLp1.reset();
        interStageLp2.reset();
        cathodeDc.reset();
        cathodeDc.setRadius(0.9996);
        powerDc.reset();
        powerDc.setRadius(0.9996);

        tsLow.reset();
        tsMid.reset();
        tsHigh.reset();
        tsPresence.reset();

        cabHp.reset();
        cabResBump.reset();
        cabMidVoice.reset();
        cabNotch.reset();
        cabLp1.reset();
        cabLp2.reset();

        sagEnv = 0.0;
        lastAmp = -1;
        lastCab = -1;
        lastBass = lastMid = lastTreble = lastPresence = -1.0f;
    }

    float process(float input, const GuitarParameters& params) noexcept
    {
        updateFilters(params, false);

        // 1. Upsample 1x -> 2x -> 4x
        double s2a = 0.0, s2b = 0.0;
        upStage1.upsample(static_cast<double>(input), s2a, s2b);

        double s4[4];
        upStage2a.upsample(s2a, s4[0], s4[1]);
        upStage2b.upsample(s2b, s4[2], s4[3]);

        // 2. Process 4x oversampled multi-stage tube preamp + power amp with B+ sag
        for (int i = 0; i < 4; ++i)
            s4[i] = processTube4x(s4[i], params);

        // 3. Downsample 4x -> 2x -> 1x
        const double d2a = dnStage2a.downsample(s4[0], s4[1]);
        const double d2b = dnStage2b.downsample(s4[2], s4[3]);
        double sig = dnStage1.downsample(d2a, d2b);

        // 4. Passive Interactive 3-Band Tone Stack + Power Amp Presence (at 1x rate)
        sig = tsLow.process(sig);
        sig = tsMid.process(sig);
        sig = tsHigh.process(sig);
        sig = tsPresence.process(sig);

        // 5. Parametric Speaker Cabinet Model (cascaded resonant IIRs, zero static IRs!)
        sig = cabHp.process(sig);
        sig = cabResBump.process(sig);
        sig = cabMidVoice.process(sig);
        sig = cabNotch.process(sig);
        sig = cabLp1.process(sig);
        sig = cabLp2.process(sig);

        // Output makeup gain matching across amp & cab models
        sig *= outputCompensation;

        return static_cast<float>(flushDenormal(sig));
    }

private:
    // Asymmetric 12AX7 triode waveshaper: warm even harmonics + smooth grid conduction clipping
    static double triodeStage(double x, double bias, double hardness) noexcept
    {
        const double shifted = x + bias;
        const double pos = (shifted > 0.0)
            ? std::tanh(shifted * hardness) / hardness
            : std::tanh(shifted * hardness * 0.78) / (hardness * 0.78);
        return pos - std::tanh(bias * hardness) / hardness;
    }

    double processTube4x(double x, const GuitarParameters& params) noexcept
    {
        const double gain = clampd(static_cast<double>(params.ampGain), 0.0, 1.0);
        const auto model = static_cast<AmpModelType>(params.ampModel);

        // Remove sub-sonic rumble before tube stages to prevent intermodulation mud
        double s = inputHp.process(x);

        switch (model)
        {
            case AmpModelType::TwinClean:
            {
                // High-headroom Fender Twin 6L6 blackface: glassy, warm, zero brittle clipping
                const double drive = 1.05 + 3.2 * gain * gain;
                s = triodeStage(s * drive, 0.05, 0.85);
                s = interStageLp1.process(s);
                // Clean push-pull 6L6 output stage with generous headroom
                s = std::tanh(s * (0.75 + 0.45 * gain)) * 0.96;
                break;
            }
            case AmpModelType::AcChime:
            {
                // Class-A Vox AC30 EL84: chimey, harmonic bloom at edge of breakup
                const double drive = 1.45 + 6.5 * gain * gain;
                s = triodeStage(s * drive, 0.12, 1.00);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);
                const double sag = 1.0 / (1.0 + 0.35 * sagEnv);
                s = triodeStage(s * (1.15 + 0.95 * gain) * sag, -0.08, 0.98);
                break;
            }
            case AmpModelType::PlexiCrunch:
            {
                // British Marshall Plexi EL34: warm woody crunch without harsh fizz
                const double g1 = 1.85 + 8.5 * gain;
                s = triodeStage(s * g1, 0.12, 1.10);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);

                const double g2 = 1.25 + 3.2 * gain;
                s = triodeStage(s * g2, -0.14, 1.12);
                s = cathodeDc.process(s);

                const double sag = 1.0 / (1.0 + 0.50 * sagEnv);
                s = std::tanh(s * (1.15 + 0.85 * gain) * sag) * 0.90;
                break;
            }
            case AmpModelType::HighGainLead:
            {
                // Smooth singing cascaded 12AX7 lead with tight lows and zero fizzy buzz
                const double g1 = 2.4 + 10.5 * gain;
                s = triodeStage(s * g1, 0.10, 1.18);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);

                const double g2 = 1.8 + 4.8 * gain;
                s = triodeStage(s * g2, -0.16, 1.22);
                s = interStageHp2.process(s);
                s = interStageLp2.process(s);

                const double g3 = 1.35 + 2.8 * gain;
                s = triodeStage(s * g3, 0.12, 1.18);
                s = cathodeDc.process(s);

                const double sag = 1.0 / (1.0 + 0.65 * sagEnv);
                s = std::tanh(s * (1.25 + 0.90 * gain) * sag) * 0.88;
                break;
            }
        }

        s = powerDc.process(s);

        // Update B+ power supply sag envelope (~12 ms attack, ~140 ms recovery at 4x rate)
        const double absS = std::abs(s);
        const double sagCoeff = (absS > sagEnv) ? (1.0 / (0.012 * osRate)) : (1.0 / (0.14 * osRate));
        sagEnv = flushDenormal(sagEnv + (absS - sagEnv) * sagCoeff);

        return s;
    }

    void updateFilters(const GuitarParameters& params, bool force) noexcept
    {
        const bool ampChanged = (params.ampModel != lastAmp);
        const bool cabChanged = (params.cabModel != lastCab);
        const bool toneChanged = std::abs(params.ampBass - lastBass) > 0.002f
                              || std::abs(params.ampMid - lastMid) > 0.002f
                              || std::abs(params.ampTreble - lastTreble) > 0.002f
                              || std::abs(params.ampPresence - lastPresence) > 0.002f;

        if (!force && !ampChanged && !cabChanged && !toneChanged)
            return;

        lastAmp = params.ampModel;
        lastCab = params.cabModel;
        lastBass = params.ampBass;
        lastMid = params.ampMid;
        lastTreble = params.ampTreble;
        lastPresence = params.ampPresence;

        const auto amp = static_cast<AmpModelType>(params.ampModel);
        const auto cab = static_cast<CabModelType>(params.cabModel);

        // Inter-stage coupling filters at 4x oversampled rate
        if (force || ampChanged)
        {
            switch (amp)
            {
                case AmpModelType::TwinClean:
                    inputHp.setHighpass(52.0, 0.707, osRate);
                    interStageHp1.setHighpass(45.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(9500.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::AcChime:
                    inputHp.setHighpass(72.0, 0.707, osRate);
                    interStageHp1.setHighpass(95.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(7800.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::PlexiCrunch:
                    inputHp.setHighpass(88.0, 0.707, osRate);
                    interStageHp1.setHighpass(140.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(6200.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::HighGainLead:
                    inputHp.setHighpass(115.0, 0.707, osRate);
                    interStageHp1.setHighpass(210.0, 0.707, osRate);
                    interStageHp2.setHighpass(180.0, 0.707, osRate);
                    interStageLp1.setLowpass(5400.0, 0.707, osRate);
                    interStageLp2.setLowpass(4800.0, 0.707, osRate);
                    break;
            }
        }

        // Interactive passive 3-band tone stack (voiced differently per amp topology!)
        const double bassDb   = (static_cast<double>(params.ampBass)   - 0.5) * 14.0;
        const double midDb    = (static_cast<double>(params.ampMid)    - 0.5) * 14.0;
        const double trebleDb = (static_cast<double>(params.ampTreble) - 0.5) * 14.0;
        const double presDb   = (static_cast<double>(params.ampPresence) - 0.5) * 10.0;

        // Characteristic amp voicing offset + interactive tone stack coupling
        double baseMidScoop = 0.0;
        double midCenterHz = 620.0;
        double trebleFreq = 2400.0;
        switch (amp)
        {
            case AmpModelType::TwinClean:    baseMidScoop = -4.2; midCenterHz = 520.0; trebleFreq = 2800.0; break;
            case AmpModelType::AcChime:      baseMidScoop = -1.5; midCenterHz = 780.0; trebleFreq = 3100.0; break;
            case AmpModelType::PlexiCrunch:  baseMidScoop = +2.4; midCenterHz = 680.0; trebleFreq = 2300.0; break;
            case AmpModelType::HighGainLead: baseMidScoop = +1.2; midCenterHz = 750.0; trebleFreq = 2500.0; break;
        }
        // Passive tone-stack interaction: boosting bass & treble slightly scoops mids
        const double passiveMidInteraction = -0.18 * (bassDb + trebleDb);

        tsLow.setLowShelf(135.0, 0.75, bassDb, sampleRate);
        tsMid.setPeak(midCenterHz, 0.85, baseMidScoop + midDb + passiveMidInteraction, sampleRate);
        tsHigh.setHighShelf(trebleFreq, 0.70, trebleDb, sampleRate);
        tsPresence.setHighShelf(3600.0, 0.80, presDb, sampleRate);

        // Parametric Speaker Cabinet Models (zero static IRs!)
        if (force || cabChanged)
        {
            switch (cab)
            {
                case CabModelType::Open2x12:
                    // Open-back 2x12 Jensen/Alnico: full warm cabinet low-mids, sweet singing top
                    cabHp.setHighpass(65.0, 0.72, sampleRate);
                    cabResBump.setPeak(125.0, 1.15, 3.4, sampleRate);
                    cabMidVoice.setPeak(1750.0, 0.95, 1.4, sampleRate);
                    cabNotch.setPeak(3450.0, 2.4, -4.2, sampleRate);
                    cabLp1.setLowpass(4800.0, 0.80, sampleRate);
                    cabLp2.setLowpass(5600.0, 0.707, sampleRate);
                    break;

                case CabModelType::Tweed1x12:
                    // Vintage 1x12 Tweed Combo: warm woody midrange punch, smooth top rolloff
                    cabHp.setHighpass(78.0, 0.80, sampleRate);
                    cabResBump.setPeak(145.0, 1.3, 3.6, sampleRate);
                    cabMidVoice.setPeak(680.0, 0.95, 2.8, sampleRate);
                    cabNotch.setPeak(2900.0, 2.2, -3.5, sampleRate);
                    cabLp1.setLowpass(4100.0, 0.85, sampleRate);
                    cabLp2.setLowpass(4800.0, 0.707, sampleRate);
                    break;

                case CabModelType::Closed4x12:
                    // Closed-back 4x12 Celestion V30: tight cabinet thump, focused rock mids, smooth cone rolloff
                    cabHp.setHighpass(75.0, 0.95, sampleRate);
                    cabResBump.setPeak(105.0, 1.5, 4.2, sampleRate);
                    cabMidVoice.setPeak(2100.0, 1.15, 2.4, sampleRate);
                    cabNotch.setPeak(3650.0, 2.8, -6.5, sampleRate);
                    cabLp1.setLowpass(4400.0, 0.95, sampleRate);
                    cabLp2.setLowpass(4800.0, 0.80, sampleRate);
                    break;

                case CabModelType::DirectDI:
                    // Studio HI-Z Console Direct DI: full-range clarity with gentle warm polish
                    cabHp.setHighpass(34.0, 0.707, sampleRate);
                    cabResBump.setPeak(120.0, 0.9, 1.5, sampleRate);
                    cabMidVoice.setPeak(2800.0, 0.8, 0.6, sampleRate);
                    cabNotch.setBypass();
                    cabLp1.setLowpass(9800.0, 0.707, sampleRate);
                    cabLp2.setBypass();
                    break;
            }
        }

        // Level-match amp models cleanly across clean -> high-gain presets
        switch (amp)
        {
            case AmpModelType::TwinClean:    outputCompensation = 0.85; break;
            case AmpModelType::AcChime:      outputCompensation = 0.56; break;
            case AmpModelType::PlexiCrunch:  outputCompensation = 0.42; break;
            case AmpModelType::HighGainLead: outputCompensation = 0.36; break;
        }
    }

    double sampleRate = 48000.0;
    double osRate = 192000.0;

    Halfband2x upStage1, upStage2a, upStage2b;
    Halfband2x dnStage2a, dnStage2b, dnStage1;

    Biquad inputHp;
    Biquad interStageHp1, interStageHp2;
    Biquad interStageLp1, interStageLp2;
    DcBlocker cathodeDc, powerDc;

    Biquad tsLow, tsMid, tsHigh, tsPresence;
    Biquad cabHp, cabResBump, cabMidVoice, cabNotch, cabLp1, cabLp2;

    double sagEnv = 0.0;
    double outputCompensation = 0.75;

    int lastAmp = -1;
    int lastCab = -1;
    float lastBass = -1.0f, lastMid = -1.0f, lastTreble = -1.0f, lastPresence = -1.0f;
};

} // namespace guitarx
