#pragma once

#include "BassModelParams.h"
#include "BodyResonator.h"
#include "DspUtils.h"
#include "PhysicalString.h"
#include "PickupModel.h"

#include <array>
#include <atomic>

namespace bassx::dsp {

// Monophonic-style 5-String Physical Bass Engine (B0, E1, A1, D2, G2).
// Handles:
//  - Ergonomic fretboard string allocation; the other strings are muted physically (soft choke
//    over ~10 ms, gone ~30-40 ms later; a held open string rings on under a light mute)
//  - Clean Last-Note-Priority stack for expressive hammer-ons, pull-offs & legato fret slides
//  - Pitch bend (+-2 semitones), Mod Wheel finger vibrato, Sustain Pedal (CC64)
//  - Real-time fretboard telemetry for the animated UI
class BassVoiceEngine
{
public:
    static constexpr int kNumStrings = 5;
    static constexpr int kMaxHeldNotes = 16;
    // Standard 5-string bass open tunings: B0 (23), E1 (28), A1 (33), D2 (38), G2 (43)
    static constexpr std::array<int, kNumStrings> kOpenMidiNotes = { 23, 28, 33, 38, 43 };

    struct StringVisualState
    {
        float amplitude = 0.0f;
        int fret = -1; // -1 = silent/unfretted
        bool held = false;
    };

    void prepare(double sr)
    {
        sampleRate = sr;
        for (size_t i = 0; i < static_cast<size_t>(kNumStrings); ++i)
            strings[i].prepare(sr, static_cast<int>(i), static_cast<double>(kOpenMidiNotes[i]));

        pickup.prepare(sr);
        body.prepare(sr);
        pitchBendSmoother.prepare(sr, 8.0);
        modWheelSmoother.prepare(sr, 12.0);
        pitchBendSmoother.reset(0.0);
        modWheelSmoother.reset(0.0);
        vibratoPhase = 0.0;
        pitchBendSemitones = 0.0;
        modWheel = 0.0;
        lastAppliedPitchOffset = 0.0;
        sustainPedal = false;
        lastPlayedFret = 0;
        activeStringIndex = -1;
        heldCount = 0;
    }

    void reset() noexcept
    {
        for (auto& s : strings)
            s.reset();
        pickup.reset();
        body.reset();
        pitchBendSmoother.reset(0.0);
        modWheelSmoother.reset(0.0);
        vibratoPhase = 0.0;
        pitchBendSemitones = 0.0;
        modWheel = 0.0;
        lastAppliedPitchOffset = 0.0;
        sustainPedal = false;
        activeStringIndex = -1;
        lastPlayedFret = 0;
        heldCount = 0;
    }

    void noteOn(int midiNote, float velocity, const BassParameters& params) noexcept
    {
        const int note = foldToBassRange(midiNote);
        const int stringIdx = chooseStringForNote(note, params);

        // Like a real player's hands: the other strings are muted inside the string loop over
        // ~10 ms and are gone 30-40 ms later, so the previous note overlaps the new one briefly
        // and quietly. An open string that is still held keeps ringing under a light touch.
        muteOtherStrings(stringIdx);

        auto& str = strings[static_cast<size_t>(stringIdx)];

        // Legato slide/hammer-on when switching pitches on the same already-held string within +-7 semitones
        const bool isLegato = (activeStringIndex == stringIdx)
                              && str.isHeld()
                              && (std::abs(note - static_cast<int>(std::round(str.getCurrentMidi()))) <= 7)
                              && (note != static_cast<int>(std::round(str.getCurrentMidi())));

        pushHeldNote(midiNote, note, velocity);
        activeStringIndex = stringIdx;

        str.pluck(static_cast<double>(note), static_cast<double>(velocity), params, isLegato);
        lastPlayedFret = str.getFretNumber();
    }

    void noteOff(int midiNote, const BassParameters& params) noexcept
    {
        const bool wasTopNote = (heldCount > 0 && heldStack[static_cast<size_t>(heldCount - 1)].rawMidi == midiNote);
        removeHeldNote(midiNote);

        if (!wasTopNote)
        {
            // Older, already-overridden note released. If it is an open string still ringing
            // under a light touch, the player now mutes it fully.
            releaseLightlyMutedString(foldToBassRange(midiNote));
            return;
        }

        if (heldCount > 0)
        {
            // Last-note priority pull-off back to the still-held note
            const auto& prev = heldStack[static_cast<size_t>(heldCount - 1)];
            const int targetString = chooseStringForNote(prev.foldedMidi, params);
            if (activeStringIndex >= 0 && activeStringIndex < kNumStrings && activeStringIndex != targetString)
                strings[static_cast<size_t>(activeStringIndex)].release(false); // released top note
            for (int i = 0; i < kNumStrings; ++i)
            {
                if (i != targetString && i != activeStringIndex)
                    strings[static_cast<size_t>(i)].muteChoke();
            }
            const bool isLegato = (targetString == activeStringIndex);
            activeStringIndex = targetString;
            strings[static_cast<size_t>(targetString)].pluck(
                static_cast<double>(prev.foldedMidi),
                static_cast<double>(prev.velocity) * 0.72,
                params,
                isLegato);
            lastPlayedFret = strings[static_cast<size_t>(targetString)].getFretNumber();
        }
        else if (activeStringIndex >= 0 && activeStringIndex < kNumStrings)
        {
            strings[static_cast<size_t>(activeStringIndex)].release(sustainPedal);
        }
    }

    void allNotesOff() noexcept
    {
        sustainPedal = false;
        heldCount = 0;
        for (auto& s : strings)
            s.release(false);
    }

    void setPitchBend(double normalizedMinusOneToOne, const BassParameters& /*params*/) noexcept
    {
        pitchBendSemitones = clampd(normalizedMinusOneToOne, -1.0, 1.0) * 2.0; // +-2 semitones
        pitchBendSmoother.setTarget(pitchBendSemitones);
    }

    void setModWheel(double normalizedZeroToOne) noexcept
    {
        modWheel = clampd(normalizedZeroToOne, 0.0, 1.0);
        modWheelSmoother.setTarget(modWheel);
    }

    double getAppliedPitchOffset() const noexcept { return lastAppliedPitchOffset; }

    void setSustainPedal(bool down) noexcept
    {
        const bool wasDown = sustainPedal;
        sustainPedal = down;
        if (wasDown && !down && heldCount == 0)
        {
            for (auto& s : strings)
                s.release(false);
        }
    }

    inline double processSample(const BassParameters& params) noexcept
    {
        // Smoothed pitch bend + natural finger vibrato via Mod Wheel (5.2 Hz, up to +-38 cents).
        // When modWheel drops to <= 0.005, smoother decays vibrato depth cleanly to 0 and resets offset.
        const double pb = pitchBendSmoother.next();
        const double mw = modWheelSmoother.next();
        double vibSemitones = 0.0;
        if (mw > 1.0e-5)
        {
            vibratoPhase += 5.2 / sampleRate;
            if (vibratoPhase >= 1.0) vibratoPhase -= 1.0;
            vibSemitones = std::sin(kTwoPi * vibratoPhase) * mw * 0.38;
        }
        else
        {
            vibratoPhase = 0.0;
        }

        const double totalOffset = pb + vibSemitones;
        if (std::fabs(totalOffset - lastAppliedPitchOffset) > 1.0e-7 || (totalOffset == 0.0 && lastAppliedPitchOffset != 0.0))
        {
            lastAppliedPitchOffset = totalOffset;
            for (auto& s : strings)
                s.setTargetPitchOffset(totalOffset, params);
        }

        const auto geom = PickupModel::getGeometry(params.bassType);

        double sumNeckVel = 0.0;
        double sumNeckDisp = 0.0;
        double sumBridgeVel = 0.0;
        double sumBridgeDisp = 0.0;
        double sumBridgeForce = 0.0;
        double sumDirectTransient = 0.0;

        // Zero sympathetic bleed into muted strings so only the active string sounds
        for (size_t i = 0; i < static_cast<size_t>(kNumStrings); ++i)
        {
            auto sOut = strings[i].process(
                params,
                geom.neckDistFromBridgeMm,
                geom.bridgeDistFromBridgeMm,
                geom.apertureMm,
                0.0
            );

            sumNeckVel += sOut.neckVelocity;
            sumNeckDisp += sOut.neckDisplacement;
            sumBridgeVel += sOut.bridgeVelocity;
            sumBridgeDisp += sOut.bridgeDisplacement;
            sumBridgeForce += sOut.bridgeForce;
            sumDirectTransient += sOut.directTransient;
        }

        // Electromagnetic pickup signal
        const double pickupSig = pickup.process(sumNeckVel, sumNeckDisp, sumBridgeVel, sumBridgeDisp, params);

        // Acoustic/Wood body modal resonance
        const double bodySig = body.process(sumBridgeForce, sumDirectTransient, params);

        double out = 0.0;
        if (params.bassType == BassType::Upright)
            out = pickupSig * 0.85 + bodySig * 1.48 + sumDirectTransient * 0.58;
        else
            out = pickupSig * 0.96 + bodySig * 0.50 + sumDirectTransient * 0.36;

        return out;
    }

    // Lock-free telemetry snapshot for UI vibrating fretboard
    std::array<StringVisualState, kNumStrings> getVisualState() const noexcept
    {
        std::array<StringVisualState, kNumStrings> state;
        for (size_t i = 0; i < static_cast<size_t>(kNumStrings); ++i)
        {
            const auto& s = strings[i];
            state[i].amplitude = s.getVisualAmplitude();
            state[i].held = s.isHeld();
            state[i].fret = s.isActive() ? s.getFretNumber() : -1;
        }
        return state;
    }

private:
    void muteOtherStrings(int newStringIdx) noexcept
    {
        for (int i = 0; i < kNumStrings; ++i)
        {
            if (i == newStringIdx)
                continue;
            auto& s = strings[static_cast<size_t>(i)];
            if (!s.isActive())
                continue;
            // The previous note was an open string that was not released: let it ring on
            // under a light mute. Every other sounding string is choked softly.
            const bool openAndHeld = (i == activeStringIndex) && s.isHeld() && s.getFretNumber() == 0;
            if (openAndHeld)
                s.muteLight();
            else
                s.muteChoke();
        }
    }

    void releaseLightlyMutedString(int foldedMidi) noexcept
    {
        for (int i = 0; i < kNumStrings; ++i)
        {
            auto& s = strings[static_cast<size_t>(i)];
            if (i != activeStringIndex && s.isActive()
                && s.getMuteMode() == PhysicalString::MuteMode::Light
                && static_cast<int>(std::round(s.getCurrentMidi())) == foldedMidi)
                s.release(sustainPedal);
        }
    }

    struct HeldNote
    {
        int rawMidi = 0;
        int foldedMidi = 28;
        float velocity = 0.8f;
    };

    static int foldToBassRange(int midiNote) noexcept
    {
        constexpr int kMinMidi = kOpenMidiNotes.front();
        constexpr int kMaxMidi = kOpenMidiNotes.back() + 24;
        int note = midiNote;
        while (note < kMinMidi) note += 12;
        while (note > kMaxMidi) note -= 12;
        return note;
    }

    void pushHeldNote(int rawMidi, int foldedMidi, float velocity) noexcept
    {
        removeHeldNote(rawMidi);
        if (heldCount >= kMaxHeldNotes)
        {
            for (int i = 1; i < kMaxHeldNotes; ++i)
                heldStack[static_cast<size_t>(i - 1)] = heldStack[static_cast<size_t>(i)];
            heldCount = kMaxHeldNotes - 1;
        }
        heldStack[static_cast<size_t>(heldCount++)] = { rawMidi, foldedMidi, velocity };
    }

    void removeHeldNote(int rawMidi) noexcept
    {
        for (int i = 0; i < heldCount; ++i)
        {
            if (heldStack[static_cast<size_t>(i)].rawMidi == rawMidi)
            {
                for (int j = i + 1; j < heldCount; ++j)
                    heldStack[static_cast<size_t>(j - 1)] = heldStack[static_cast<size_t>(j)];
                --heldCount;
                return;
            }
        }
    }

    int chooseStringForNote(int midiNote, const BassParameters& params) const noexcept
    {
        // Prefer 4-string E-A-D-G ergonomics unless note is below E1 (MIDI 28) or Modern5 is selected!
        const int minString = (midiNote < 28 || params.bassType == BassType::Modern5) ? 0 : 1;

        int bestString = (midiNote > kOpenMidiNotes.back() + 24) ? (kNumStrings - 1) : minString;
        double bestCost = 1.0e9;

        for (int i = minString; i < kNumStrings; ++i)
        {
            const int fret = midiNote - kOpenMidiNotes[static_cast<size_t>(i)];
            if (fret < 0 || fret > 24)
                continue;

            // Cost function emulating a real monophonic bassist's left hand:
            // - Strongly prefer frets 0..5 (fattest tone on a real bass!)
            // - Prefer staying on the current string for close legato intervals (<= 4 semitones)
            double cost = 0.0;
            if (fret == 0)
                cost += 0.6;
            else if (fret <= 5)
                cost += static_cast<double>(fret) * 0.45;
            else
                cost += 2.25 + static_cast<double>(fret - 5) * 1.15;

            cost += std::abs(fret - lastPlayedFret) * 0.22;

            if (i == 0 && fret >= 5)
                cost += 4.0;

            if (i == activeStringIndex && strings[static_cast<size_t>(i)].isHeld())
            {
                const int interval = std::abs(midiNote - static_cast<int>(std::round(strings[static_cast<size_t>(i)].getCurrentMidi())));
                if (interval > 0 && interval <= 4 && fret <= 9)
                    cost -= 0.85; // Natural hammer-on / pull-off on same string
            }

            if (cost < bestCost)
            {
                bestCost = cost;
                bestString = i;
            }
        }
        return bestString;
    }

    double sampleRate = 48000.0;
    std::array<PhysicalString, kNumStrings> strings;
    PickupModel pickup;
    BodyResonator body;

    std::array<HeldNote, kMaxHeldNotes> heldStack {};
    int heldCount = 0;
    int activeStringIndex = -1;
    int lastPlayedFret = 0;

    double pitchBendSemitones = 0.0;
    double modWheel = 0.0;
    double vibratoPhase = 0.0;
    double lastAppliedPitchOffset = 0.0;
    ParamSmoother pitchBendSmoother;
    ParamSmoother modWheelSmoother;
    bool sustainPedal = false;
};

} // namespace bassx::dsp
