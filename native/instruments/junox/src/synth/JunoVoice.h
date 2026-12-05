#pragma once

#include "../dsp/AnalogMath.h"
#include "../dsp/JunoDco.h"
#include "../dsp/JunoEnv.h"
#include "../dsp/JunoHpf.h"
#include "../dsp/JunoVcf.h"
#include "JunoParams.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace junox
{

/**
 * Single Roland Juno-60 Analog Voice Card (one of 6 polyphonic voice channels).
 *
 * Signal path:
 *   DCO (Saw + Pulse/PWM + Sub + Noise)
 *     -> 4-mode HPF (with authentic Position 0 Bass Boost)
 *     -> IR3109 24dB/oct ZDF Nonlinear OTA VCF (2x oversampled)
 *     -> BA662 OTA VCA (ENV or GATE mode + subtle warm saturation)
 */
class JunoVoice
{
public:
    void prepare(double newSampleRate, int voiceIdx) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        voiceIndex = voiceIdx;
        cal = dsp::getVoiceCalibration(voiceIdx);
        stealFadeCoeff = std::exp(-4.60517 / (0.003 * sampleRate)); // ~3 ms anti-click fadeout

        dco.prepare(sampleRate, 0x19820000ULL + static_cast<uint64_t>(voiceIdx * 7919));
        dco.randomizePhase();
        hpf.prepare(sampleRate);
        vcf.prepare(sampleRate, 0x31090000ULL + static_cast<uint64_t>(voiceIdx * 3571));
        env.prepare(sampleRate);
        gateEnv.prepare(sampleRate);

        reset();
    }

    void reset() noexcept
    {
        active = false;
        keyHeld = false;
        sustained = false;
        midiNote = 60;
        currentPitchNote = 60.0;
        targetPitchNote = 60.0;
        velocity = 1.0f;
        ageCounter = 0;
        unisonDetuneCents = 0.0;
        lastOutput = 0.0f;
        stealFadeResidual = 0.0;

        dco.reset();
        hpf.reset();
        vcf.reset();
        env.reset();
        gateEnv.reset();
    }

    void startNote(int note,
                   float vel,
                   uint64_t timestamp,
                   double detuneCents,
                   bool hadPreviousPitch,
                   double prevPitchNote) noexcept
    {
        const bool wasIdle = !isActive();
        const bool isSteal = (!wasIdle && midiNote != note);

        if (isSteal)
        {
            // Capture current voice output into a ~3 ms anti-click exponential fadeout residual
            // and restart envelopes cleanly for the newly stolen note (zero step discontinuity).
            stealFadeResidual = std::clamp(stealFadeResidual + static_cast<double>(lastOutput), -1.5, 1.5);
            env.reset();
            gateEnv.reset();
            vcf.reset();
            hpf.reset();
        }

        active = true;
        keyHeld = true;
        sustained = false;
        midiNote = note;
        targetPitchNote = static_cast<double>(note);

        if ((wasIdle || isSteal) && !hadPreviousPitch)
            currentPitchNote = targetPitchNote;
        else if ((wasIdle || isSteal) && hadPreviousPitch)
            currentPitchNote = prevPitchNote;

        velocity = std::clamp(vel, 0.05f, 1.0f);
        ageCounter = timestamp;
        unisonDetuneCents = detuneCents;

        env.noteOn();
        gateEnv.noteOn();
    }

    void stopNote(bool sustainPedalDown) noexcept
    {
        keyHeld = false;
        if (sustainPedalDown)
        {
            sustained = true;
        }
        else
        {
            sustained = false;
            env.noteOff();
            gateEnv.noteOff();
        }
    }

    void releaseSustain() noexcept
    {
        if (sustained)
        {
            sustained = false;
            if (!keyHeld)
            {
                env.noteOff();
                gateEnv.noteOff();
            }
        }
    }

    void forceRelease() noexcept
    {
        keyHeld = false;
        sustained = false;
        env.noteOff();
        gateEnv.noteOff();
    }

    void setHpfMode(int mode, bool immediate = false) noexcept
    {
        hpf.setMode(mode, immediate);
    }

    inline float processSample(const JunoParamValues& p,
                               double lfoValue,
                               double pitchBendNormalized, // [-1, +1]
                               double modWheelAmount) noexcept // [0, 1]
    {
        if (!active)
            return 0.0f;

        const double age = static_cast<double>(std::clamp(p.analogAge, 0.0f, 1.0f));

        // 1. Portamento glide
        if (p.portamento > 0.002f)
        {
            const double glideSec = 0.004 * std::pow(220.0, static_cast<double>(p.portamento));
            const double glideCoeff = 1.0 - std::exp(-1.0 / (glideSec * sampleRate));
            currentPitchNote += glideCoeff * (targetPitchNote - currentPitchNote);
        }
        else
        {
            currentPitchNote = targetPitchNote;
        }

        // 2. Process IR3R01 ADSR & Gate envelopes (with per-voice analog RC spread)
        const double envTimeScale = 1.0 + age * (cal.envTimeScale - 1.0);
        const double envVal = env.process(p.envA, p.envD, p.envS, p.envR, envTimeScale);
        const double gateVal = gateEnv.process();

        // Check voice completion (in GATE mode wait for gate; in ENV mode wait for ADSR)
        const bool vcaIsGate = (p.vcaMode == 1);
        const double vcaEnv = vcaIsGate ? gateVal : envVal;

        if (!keyHeld && !sustained && vcaEnv <= 1.0e-5 && !env.isActive() && !gateEnv.isActive() && std::abs(stealFadeResidual) < 1.0e-6)
        {
            active = false;
            lastOutput = 0.0f;
            stealFadeResidual = 0.0;
            return 0.0f;
        }

        // 3. Compute exact DCO pitch
        // Transpose switch: 0 = -12, 1 = 0, 2 = +12
        const double transposeSemi = static_cast<double>(p.transpose - 1) * 12.0;
        // DCO Range: 0 = 16' (-12), 1 = 8' (0), 2 = 4' (+12)
        const double rangeSemi = static_cast<double>(p.dcoRange - 1) * 12.0;

        // DCO LFO vibrato depth (exponential slider taper like Juno-60 hardware: fine vibrato to ±6 semi)
        const double dcoLfoSlider = static_cast<double>(p.dcoLfo);
        const double modBoost = modWheelAmount * static_cast<double>(p.bendLfo) * 0.45;
        const double totalLfoPitchDepth = 6.5 * (dcoLfoSlider * dcoLfoSlider) + 2.5 * modBoost;
        const double lfoPitchSemi = lfoValue * totalLfoPitchDepth;

        // Pitch Bend -> DCO (up to ±12 semitones; bendDco=0.30 gives ~±2.0 semitones)
        const double bendRangeSemi = 12.0 * std::pow(static_cast<double>(p.bendDco), 1.55);
        const double bendSemi = pitchBendNormalized * bendRangeSemi;

        const double microCents = static_cast<double>(p.masterTune)
                                + unisonDetuneCents
                                + age * cal.pitchCentsOffset;

        const double effectiveNote = currentPitchNote + transposeSemi + rangeSemi
                                   + lfoPitchSemi + bendSemi + (microCents / 100.0);
        const double dcoFreqHz = dsp::midiNoteToHz(effectiveNote);

        // 4. Compute Comparator PWM Duty Cycle (Juno-60 range: 50% down to ~4.5%)
        // PWM slider = 0 -> 50% square; PWM slider = 1 -> deepest narrowing (~4.5%)
        const double pwmSlider = static_cast<double>(p.dcoPwm);
        double pwmMod = 0.0;
        if (p.dcoPwmMode == 1) // MAN
        {
            pwmMod = pwmSlider;
        }
        else if (p.dcoPwmMode == 0) // LFO
        {
            // Bipolar LFO sweeps pulse width smoothly around 50% -> narrow
            pwmMod = 0.5 * (lfoValue + 1.0) * pwmSlider;
        }
        else // ENV
        {
            pwmMod = envVal * pwmSlider;
        }
        const double pulseWidth = 0.50 - 0.452 * std::clamp(pwmMod, 0.0, 1.0) + age * cal.pwOffset;

        // 5. Generate DCO signal
        dsp::JunoDco::Params dcoParams;
        dcoParams.frequencyHz = dcoFreqHz;
        dcoParams.pulseWidth = pulseWidth;
        dcoParams.sawEnabled = p.dcoSawOn;
        dcoParams.pulseEnabled = p.dcoPulseOn;
        dcoParams.subLevel = static_cast<double>(p.dcoSubLevel);
        dcoParams.noiseLevel = static_cast<double>(p.dcoNoiseLevel);

        const float dcoOut = dco.process(dcoParams);

        // 6. Process 4-Position HPF (with Position 0 Bass Boost!)
        hpf.setMode(p.hpfFreq);
        const float hpfOut = hpf.process(dcoOut);

        // 7. Compute IR3109 VCF Cutoff Frequency (true 1V/oct exponential scaling)
        // Base frequency slider [0, 1] maps exponentially from ~16 Hz to ~18,000 Hz (~10.1 octaves)
        // At 100% KYBD tracking, cutoff tracks exact 1:1 with played pitch relative to C4 (MIDI 60).
        const double baseOctaves = static_cast<double>(p.vcfFreq) * 10.15;
        const double kybdSemitones = (currentPitchNote + transposeSemi - 60.0) * static_cast<double>(p.vcfKybd);

        // ENV -> VCF depth: up to ±8.5 octaves; Normal (+) or Inverted (-) polarity!
        const double envSign = (p.vcfEnvPol == 0) ? 1.0 : -1.0;
        // Optional velocity modulation of filter envelope (0 by default for pure 1982 Juno-60)
        const double velScale = 1.0 - static_cast<double>(p.velocitySens) * (1.0 - static_cast<double>(velocity));
        const double envOctaves = envSign * envVal * static_cast<double>(p.vcfEnv) * 8.5 * velScale;

        // LFO -> VCF depth: up to ±4.0 octaves (plus mod wheel boost if bendLfo > 0)
        const double lfoVcfOctaves = lfoValue * (static_cast<double>(p.vcfLfo) * 4.0);

        // Bender -> VCF sweep: up to ±3.5 octaves
        const double bendVcfOctaves = pitchBendNormalized * static_cast<double>(p.bendVcf) * 3.5;

        // Per-voice IR3109 analog cutoff trimmer spread
        const double calSemi = age * cal.cutoffSemitoneOffset;

        const double totalOctaves = baseOctaves
                                  + (kybdSemitones + calSemi) / 12.0
                                  + envOctaves
                                  + lfoVcfOctaves
                                  + bendVcfOctaves;

        const double cutoffHz = 16.3516 * std::pow(2.0, std::clamp(totalOctaves, -1.2, 10.6));

        const double resEff = std::clamp(static_cast<double>(p.vcfRes) + age * cal.resonanceOffset, 0.0, 1.0);
        const float vcfOut = vcf.process(hpfOut, cutoffHz, resEff);

        // 8. BA662 OTA VCA Stage
        // VCA level slider: 0.5 = unity (0 dB), 0.0 = -10 dB, 1.0 = +10 dB (authentic Juno-60 range)
        const double vcaDb = (static_cast<double>(p.vcaLevel) - 0.5) * 20.0;
        const double vcaLevelGain = std::pow(10.0, vcaDb / 20.0);
        const double vcaVelGain = 1.0 - 0.65 * static_cast<double>(p.velocitySens) * (1.0 - static_cast<double>(velocity));
        const double voiceCalGain = 1.0 + age * (cal.vcaGainScale - 1.0);

        const float rawVca = static_cast<float>(vcfOut * vcaEnv * vcaLevelGain * vcaVelGain * voiceCalGain);

        // Generous BA662 ±15V linear headroom (clean on chords, soft-knee only when pushed very hot)
        float voiceOut = dsp::warmAnalogClip(rawVca * 0.78f);
        if (stealFadeResidual != 0.0)
        {
            voiceOut += static_cast<float>(stealFadeResidual);
            stealFadeResidual = dsp::flushDenormal(stealFadeResidual * stealFadeCoeff);
        }
        lastOutput = voiceOut;
        return voiceOut;
    }

    bool isActive() const noexcept { return active; }
    bool isKeyHeld() const noexcept { return keyHeld; }
    bool isSustained() const noexcept { return sustained; }
    int getMidiNote() const noexcept { return midiNote; }
    double getCurrentPitchNote() const noexcept { return currentPitchNote; }
    uint64_t getAge() const noexcept { return ageCounter; }
    double getEnvValue() const noexcept { return env.getValue(); }

private:
    double sampleRate = 44100.0;
    int voiceIndex = 0;
    dsp::VoiceCalibration cal;

    dsp::JunoDco dco;
    dsp::JunoHpf hpf;
    dsp::JunoVcf vcf;
    dsp::JunoEnv env;
    dsp::JunoGateEnv gateEnv;

    bool active = false;
    bool keyHeld = false;
    bool sustained = false;
    int midiNote = 60;
    double currentPitchNote = 60.0;
    double targetPitchNote = 60.0;
    float velocity = 1.0f;
    uint64_t ageCounter = 0;
    double unisonDetuneCents = 0.0;
    float lastOutput = 0.0f;
    double stealFadeResidual = 0.0;
    double stealFadeCoeff = 0.96;
};

} // namespace junox
