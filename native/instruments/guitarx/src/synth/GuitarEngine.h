#pragma once

#include "../dsp/DspUtils.h"
#include "../dsp/GuitarString.h"
#include "../dsp/PickupModel.h"
#include "../dsp/AmpAndCab.h"
#include "../dsp/GuitarPedals.h"
#include "GuitarParams.h"

#include <array>
#include <vector>

namespace guitarx
{

// Complete 6-String Electric Guitar & Amp/Pedalboard Engine
// - Standard 6-string tuning: E2 (40), A2 (45), D3 (50), G3 (55), B3 (59), E4 (64)
// - Ergonomic fretboard voice allocation with mono-per-string re-articulation,
//   chord strum micro-delay, legato hammer-on/slide, pitch bend (+-2 st), mod vibrato,
//   sustain pedal (CC64), sympathetic open-string bridge coupling, and speaker-to-string feedback.
class GuitarEngine
{
public:
    static constexpr int kNumStrings = 6;
    static constexpr std::array<int, kNumStrings> kOpenMidi = { 40, 45, 50, 55, 59, 64 };
    static constexpr int kMaxFret = 24;

    void prepare(double sr)
    {
        sampleRate = sr;
        for (int i = 0; i < kNumStrings; ++i)
            strings[i].prepare(sr, i, kOpenMidi[i]);

        pickup.prepare(sr);
        ampCab.prepare(sr);
        pedals.prepare(sr);

        // Acoustic speaker-to-string feedback propagation delay (~5 ms room distance)
        feedbackDelay.prepare(static_cast<size_t>(sr * 0.020) + 32);
        feedbackBandpass.setBandpass(720.0, 0.75, sr);
        sympatheticLp.setLowpass(1800.0, sr);
        masterLimiterDcL.setCutoff(4.5, sr);
        masterLimiterDcR.setCutoff(4.5, sr);
        masterSmoother.prepare(sr, 12.0);

        reset();
    }

    int getLatencySamples() const noexcept { return ampCab.getLatencySamples(); }

    void reset() noexcept
    {
        for (auto& s : strings)
            s.reset();
        pickup.reset();
        ampCab.reset();
        pedals.reset();
        feedbackDelay.clear();
        feedbackBandpass.reset();
        sympatheticLp.reset();
        masterLimiterDcL.reset();
        masterLimiterDcR.reset();

        pendingCount = 0;
        heldNotes.fill(false);
        stringAssignedMidi.fill(-1);
        sustainPedal = false;
        pitchBendSemis = 0.0;
        modWheel = 0.0;
        vibratoPhase = 0.0;
        lastNoteOnSample = 0;
        hasPlayedNote = false;
        lastDispatchString = -1;
        chordBurstCount = 0;
        sampleClock = 0;
        handPositionFret = 3.0;
        scopeDecim = 0;
        masterSmoother.reset(0.15 + 1.45 * clampd(static_cast<double>(params.master), 0.0, 1.0));
        masterSeeded = false;
    }

    void setParameters(const GuitarParameters& p) noexcept
    {
        params = p;
    }

    const GuitarParameters& getParameters() const noexcept
    {
        return params;
    }

    GuitarTelemetry& getTelemetry() noexcept { return telemetry; }
    const GuitarTelemetry& getTelemetry() const noexcept { return telemetry; }

    void noteOn(int midiNote, float velocity)
    {
        if (midiNote < 28 || midiNote > 100)
            return;

        heldNotes[static_cast<size_t>(midiNote)] = true;

        // Notes that start within 30 ms of the previous one belong to a chord: never legato
        const bool partOfChord = hasPlayedNote
            && (sampleClock - lastNoteOnSample) <= static_cast<uint64_t>(sampleRate * 0.030);
        hasPlayedNote = true;

        // Detect simultaneous chord notes within an 18 ms window -> apply natural strum micro-delay!
        const uint64_t chordWindowSamples = static_cast<uint64_t>(sampleRate * 0.018);
        if (sampleClock - lastNoteOnSample <= chordWindowSamples && params.strumMs > 0.5f)
        {
            ++chordBurstCount;
        }
        else
        {
            chordBurstCount = 0;
        }
        lastNoteOnSample = sampleClock;

        const double delayMs = static_cast<double>(params.strumMs) * static_cast<double>(std::min(chordBurstCount, 5));
        const int delaySamples = (params.playMode == static_cast<int>(PlayMode::Swell))
            ? static_cast<int>(delayMs * 0.35 * 0.001 * sampleRate)
            : static_cast<int>(delayMs * 0.001 * sampleRate);

        if (delaySamples <= 1)
        {
            dispatchNoteOn(midiNote, velocity, !partOfChord);
        }
        else if (pendingCount < kMaxPendingNotes)
        {
            PendingNote pn;
            pn.midiNote = midiNote;
            pn.velocity = velocity;
            pn.samplesRemaining = delaySamples;
            pn.allowLegato = !partOfChord;
            pendingNotes[pendingCount++] = pn;
        }
        else
        {
            dispatchNoteOn(midiNote, velocity, !partOfChord);
        }
    }

    void noteOff(int midiNote)
    {
        if (midiNote < 0 || midiNote >= 128)
            return;

        heldNotes[static_cast<size_t>(midiNote)] = false;

        // Cancel any pending strummed note-on that was released before firing (zero-alloc)
        size_t writeIdx = 0;
        for (size_t i = 0; i < pendingCount; ++i)
        {
            if (pendingNotes[i].midiNote != midiNote)
                pendingNotes[writeIdx++] = pendingNotes[i];
        }
        pendingCount = writeIdx;

        if (sustainPedal)
            return;

        for (int i = 0; i < kNumStrings; ++i)
        {
            if (stringAssignedMidi[i] == midiNote && strings[i].isGateOpen())
            {
                strings[i].noteOff();
            }
        }
    }

    void setPitchBend(float normalizedMinus1To1) noexcept
    {
        pitchBendSemis = clampd(static_cast<double>(normalizedMinus1To1) * 2.0, -2.0, 2.0);
    }

    void setModWheel(float normalized0To1) noexcept
    {
        modWheel = clampd(static_cast<double>(normalized0To1), 0.0, 1.0);
    }

    void setSustainPedal(bool down) noexcept
    {
        sustainPedal = down;
        if (!down)
        {
            for (int i = 0; i < kNumStrings; ++i)
            {
                const int m = stringAssignedMidi[i];
                if (m >= 0 && m < 128 && !heldNotes[static_cast<size_t>(m)] && strings[i].isGateOpen())
                    strings[i].noteOff();
            }
        }
    }

    void allNotesOff() noexcept
    {
        pendingCount = 0;
        heldNotes.fill(false);
        sustainPedal = false;
        for (int i = 0; i < kNumStrings; ++i)
            strings[i].killFast();
    }

    void processBlock(float* outL, float* outR, int numSamples) noexcept
    {
        float blockPeakL = 0.0f;
        float blockPeakR = 0.0f;
        double sumSqL = 0.0;
        double sumSqR = 0.0;

        for (int n = 0; n < numSamples; ++n)
        {
            ++sampleClock;

            // Fire any strum-delayed chord notes whose countdown reached 0 (zero-alloc)
            if (pendingCount > 0)
            {
                for (size_t i = 0; i < pendingCount; )
                {
                    if (--pendingNotes[i].samplesRemaining <= 0)
                    {
                        const auto pn = pendingNotes[i];
                        pendingNotes[i] = pendingNotes[--pendingCount];
                        dispatchNoteOn(pn.midiNote, pn.velocity, pn.allowLegato);
                    }
                    else
                    {
                        ++i;
                    }
                }
            }

            // Mod-wheel finger vibrato LFO (~5.4 Hz, up to +/- 0.45 semitones)
            vibratoPhase += kTwoPi * 5.4 / sampleRate;
            if (vibratoPhase >= kTwoPi) vibratoPhase -= kTwoPi;
            const double vibratoSemis = modWheel * 0.45 * std::sin(vibratoPhase);

            // Compute sympathetic bridge coupling from previous sample's 6-string bridge forces
            double bridgeSum = 0.0;
            for (int s = 0; s < kNumStrings; ++s)
                bridgeSum += strings[s].getBridgeForce();
            const double symp = sympatheticLp.processLP(bridgeSum * 0.1667);

            // Delayed acoustic speaker-to-string feedback signal
            const double speakerFb = feedbackBandpass.process(
                feedbackDelay.readLinear(std::max(8.0, 0.0055 * sampleRate)));

            // Process all 6 physically-modeled dual-polarization strings
            double neckMix = 0.0;
            double midMix = 0.0;
            double bridgeMix = 0.0;
            double acousticMix = 0.0;

            for (int s = 0; s < kNumStrings; ++s)
            {
                const auto po = strings[s].process(pitchBendSemis, vibratoSemis, params, symp, speakerFb);
                neckMix     += po.neck;
                midMix      += po.middle;
                bridgeMix   += po.bridge;
                acousticMix += po.acousticBody;
            }

            // Electric Guitar Pickup & Body Voicing Model
            const float guitarMono = pickup.process(neckMix, midMix, bridgeMix, acousticMix, params);

            // 4x Oversampled Tube Amp & Parametric Speaker Cabinet
            const float ampMono = ampCab.process(guitarMono, params);

            // Push amp output into speaker-to-string acoustic feedback loop
            feedbackDelay.push(flushDenormal(static_cast<double>(ampMono)));

            // Cinematic Stereo Pedalboard (Tremolo -> Chorus -> Tape Delay -> Spring/Shimmer Reverb)
            float L = 0.0f, R = 0.0f;
            pedals.processStereo(ampMono, L, R, params);

            // Master Volume (smoothed) + soft studio output limiter (guarantees finite, pleasant ceiling!)
            const double targetMaster = 0.15 + 1.45 * clampd(static_cast<double>(params.master), 0.0, 1.0);
            if (!masterSeeded)
            {
                masterSmoother.reset(targetMaster);
                masterSeeded = true;
            }
            else
            {
                masterSmoother.setTarget(targetMaster);
            }
            const double masterGain = masterSmoother.next();
            L = static_cast<float>(masterLimiterDcL.process(static_cast<double>(L) * masterGain));
            R = static_cast<float>(masterLimiterDcR.process(static_cast<double>(R) * masterGain));
            L = fastTanh(L * 0.88f) * 0.96f;
            R = fastTanh(R * 0.88f) * 0.96f;

            outL[n] = flushDenormal(L);
            outR[n] = flushDenormal(R);

            // Telemetry accumulation
            const float aL = std::abs(outL[n]);
            const float aR = std::abs(outR[n]);
            if (aL > blockPeakL) blockPeakL = aL;
            if (aR > blockPeakR) blockPeakR = aR;
            sumSqL += static_cast<double>(L) * static_cast<double>(L);
            sumSqR += static_cast<double>(R) * static_cast<double>(R);

            // Downsample waveform slightly for clean 5ms-window oscilloscope display
            if ((++scopeDecim & 3) == 0)
            {
                const int wp = telemetry.scopeWritePos.load(std::memory_order_relaxed);
                telemetry.scopeSamples[static_cast<size_t>(wp)].store(0.5f * (outL[n] + outR[n]), std::memory_order_relaxed);
                telemetry.scopeWritePos.store((wp + 1) % GuitarTelemetry::kScopeSize, std::memory_order_relaxed);
            }
        }

        // Update lock-free UI telemetry once per block
        for (int s = 0; s < kNumStrings; ++s)
        {
            const bool active = strings[s].isActive();
            telemetry.activeFret[s].store(active ? strings[s].getCurrentFret() : -1, std::memory_order_relaxed);
            telemetry.activeMidi[s].store(active ? strings[s].getCurrentMidi() : -1, std::memory_order_relaxed);
            telemetry.stringEnergy[s].store(strings[s].getEnergy(), std::memory_order_relaxed);
            telemetry.stringPhase[s].store(strings[s].getVisualPhase(), std::memory_order_relaxed);
            telemetry.stringGate[s].store(strings[s].isGateOpen(), std::memory_order_relaxed);
        }

        const float rmsL = static_cast<float>(std::sqrt(sumSqL / static_cast<double>(std::max(1, numSamples))));
        const float rmsR = static_cast<float>(std::sqrt(sumSqR / static_cast<double>(std::max(1, numSamples))));

        // SR/block-size-invariant meter decay (~42 ms time constant)
        const float peakDecay = static_cast<float>(std::exp(-static_cast<double>(std::max(1, numSamples)) / (sampleRate * 0.042)));
        const float prevPeakL = telemetry.peakL.load(std::memory_order_relaxed);
        const float prevPeakR = telemetry.peakR.load(std::memory_order_relaxed);
        telemetry.peakL.store(std::max(blockPeakL, prevPeakL * peakDecay), std::memory_order_relaxed);
        telemetry.peakR.store(std::max(blockPeakR, prevPeakR * peakDecay), std::memory_order_relaxed);
        telemetry.rmsL.store(rmsL, std::memory_order_relaxed);
        telemetry.rmsR.store(rmsR, std::memory_order_relaxed);
    }

private:
    struct PendingNote
    {
        int midiNote = 60;
        float velocity = 0.8f;
        int samplesRemaining = 0;
        bool allowLegato = true;
    };

    enum class Legato { None, HammerOn, Slide };

    // Ergonomic 6-string fretboard allocator
    int allocateString(int midiNote, bool allowLegato, Legato& outLegato) noexcept
    {
        outLegato = Legato::None;

        // If note is below standard E2 (e.g. Drop-D or Baritone low B1..Eb2), use string 0 (Low E)!
        if (midiNote < kOpenMidi[0])
            return 0;

        // Overlapping monophonic line: stay on the string that holds the previous note.
        // 1-2 semitones -> hammer-on / pull-off, 3-7 semitones -> slide on the same string.
        if (allowLegato && lastDispatchString >= 0)
        {
            const int ls = lastDispatchString;
            const int prev = stringAssignedMidi[static_cast<size_t>(ls)];
            const int fret = midiNote - kOpenMidi[static_cast<size_t>(ls)];
            int heldStrings = 0;
            for (int s = 0; s < kNumStrings; ++s)
            {
                const int m = stringAssignedMidi[static_cast<size_t>(s)];
                if (strings[static_cast<size_t>(s)].isGateOpen() && m >= 0 && m < 128 && heldNotes[static_cast<size_t>(m)])
                    ++heldStrings;
            }
            if (prev >= 0 && prev < 128 && prev != midiNote && heldNotes[static_cast<size_t>(prev)]
                && strings[static_cast<size_t>(ls)].isGateOpen() && fret >= 0 && fret <= kMaxFret && heldStrings <= 2)
            {
                const int delta = std::abs(midiNote - prev);
                if (delta <= 2)
                {
                    outLegato = Legato::HammerOn;
                    return ls;
                }
                if (delta <= 7)
                {
                    outLegato = Legato::Slide;
                    return ls;
                }
            }
        }

        // 1. If a string already matches this exact open string note and is free, prefer open string!
        for (int s = 0; s < kNumStrings; ++s)
        {
            if (midiNote == kOpenMidi[s] && !strings[s].isGateOpen())
                return s;
        }

        // 2. Score all playable strings (fret in [0..kMaxFret])
        int bestString = -1;
        double bestScore = 1.0e9;

        for (int s = 0; s < kNumStrings; ++s)
        {
            const int fret = midiNote - kOpenMidi[s];
            if (fret < 0 || fret > kMaxFret)
                continue;

            double score = 0.0;

            // Strongly prefer strings whose gate is NOT currently held (so chords ring polyphonically!)
            if (strings[s].isGateOpen())
            {
                score += 120.0;
                // Slight preference to steal oldest held string if all valid strings are busy
                score -= std::min(30.0, static_cast<double>(strings[s].getAgeSamples()) / sampleRate * 15.0);
            }
            else if (strings[s].isActive())
            {
                score += 12.0; // ringing tail, easy to re-pluck
            }

            // Open strings are super natural in guitar chords
            if (fret == 0)
            {
                score -= 6.0;
            }
            else
            {
                // Distance from current fretting hand position
                score += std::abs(static_cast<double>(fret) - handPositionFret) * 2.2;
                // Slight preference for mid-neck over extreme high frets (> 15)
                if (fret > 15)
                    score += (fret - 15) * 3.0;
            }

            if (score < bestScore)
            {
                bestScore = score;
                bestString = s;
            }
        }

        if (bestString < 0)
            bestString = kNumStrings - 1; // Highest note falls on High E

        // Check for natural hammer-on / pull-off legato:
        // If the chosen string is currently held and new note is within +-2 semitones, slide/hammer smoothly!
        if (strings[bestString].isGateOpen())
        {
            const int delta = std::abs(midiNote - stringAssignedMidi[bestString]);
            if (delta >= 1 && delta <= 2)
                outLegato = Legato::HammerOn;
        }

        return bestString;
    }

    void dispatchNoteOn(int midiNote, float velocity, bool allowLegato) noexcept
    {
        Legato legato = Legato::None;
        const int s = allocateString(midiNote, allowLegato, legato);
        const auto si = static_cast<size_t>(s);
        const int prevMidi = stringAssignedMidi[si];
        stringAssignedMidi[si] = midiNote;
        lastDispatchString = s;

        const int fret = std::max(0, midiNote - kOpenMidi[si]);
        if (fret > 0)
            handPositionFret = handPositionFret * 0.65 + static_cast<double>(fret) * 0.35;

        const auto mode = static_cast<PlayMode>(params.playMode);
        if (legato == Legato::Slide)
        {
            // Quantized glissando through every fret: ~40 ms for 3 frets .. ~110 ms for 7,
            // a little faster when played harder
            const int steps = std::abs(midiNote - prevMidi);
            const double v = clampd(static_cast<double>(velocity), 0.0, 1.0);
            const double seconds = clampd((0.0275 + 0.0118 * steps) * (1.15 - 0.30 * v), 0.040, 0.120);
            strings[si].slideTo(midiNote, velocity, mode, params.swellMs, seconds);
        }
        else
        {
            strings[si].noteOn(midiNote, velocity, mode, params.swellMs, legato == Legato::HammerOn);
        }
    }

    double sampleRate = 48000.0;
    GuitarParameters params;
    std::array<GuitarString, kNumStrings> strings;
    PickupModel pickup;
    AmpAndCab ampCab;
    GuitarPedals pedals;

    FracDelayLine<double> feedbackDelay;
    Biquad feedbackBandpass;
    OnePole sympatheticLp;
    DcBlocker masterLimiterDcL, masterLimiterDcR;

    static constexpr size_t kMaxPendingNotes = 64;
    std::array<PendingNote, kMaxPendingNotes> pendingNotes{};
    size_t pendingCount = 0;
    std::array<bool, 128> heldNotes{};
    std::array<int, kNumStrings> stringAssignedMidi{};

    bool sustainPedal = false;
    double pitchBendSemis = 0.0;
    double modWheel = 0.0;
    double vibratoPhase = 0.0;
    uint64_t sampleClock = 0;
    uint64_t lastNoteOnSample = 0;
    bool hasPlayedNote = false;
    int lastDispatchString = -1;
    int chordBurstCount = 0;
    double handPositionFret = 3.0;
    uint32_t scopeDecim = 0;
    ParamSmoother masterSmoother;
    bool masterSeeded = false;

    GuitarTelemetry telemetry;
};

} // namespace guitarx
