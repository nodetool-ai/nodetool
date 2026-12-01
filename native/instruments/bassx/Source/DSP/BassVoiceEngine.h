#pragma once

#include "BassModelParams.h"
#include "BodyResonator.h"
#include "DspUtils.h"
#include "PhysicalString.h"
#include "PickupModel.h"

#include <array>
#include <atomic>

namespace bassx::dsp {

// Strict Monophonic 5-String Physical Bass Engine (B0, E1, A1, D2, G2).
// Handles:
//  - Ergonomic fretboard string allocation (always mutes all other strings so strings never overlap!)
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
        vibratoPhase = 0.0;
        pitchBendSemitones = 0.0;
        modWheel = 0.0;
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
        sustainPedal = false;
        activeStringIndex = -1;
        heldCount = 0;
    }

    void noteOn(int midiNote, float velocity, const BassParameters& params) noexcept
    {
        const int note = foldToBassRange(midiNote);
        const int stringIdx = chooseStringForNote(note, params);

        // Enforce strict single-string muting: choke ALL other strings immediately!
        for (int i = 0; i < kNumStrings; ++i)
        {
            if (i != stringIdx)
                strings[static_cast<size_t>(i)].muteChoke();
        }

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
            return; // Older already-overridden note released: keep current note ringing!

        if (heldCount > 0)
        {
            // Last-note priority pull-off back to the still-held note (still strictly 1 string at a time!)
            const auto& prev = heldStack[static_cast<size_t>(heldCount - 1)];
            const int targetString = chooseStringForNote(prev.foldedMidi, params);
            for (int i = 0; i < kNumStrings; ++i)
            {
                if (i != targetString)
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

    void setPitchBend(double normalizedMinusOneToOne, const BassParameters& params) noexcept
    {
        pitchBendSemitones = clampd(normalizedMinusOneToOne, -1.0, 1.0) * 2.0; // +-2 semitones
        updateStringPitchOffsets(params);
    }

    void setModWheel(double normalizedZeroToOne) noexcept
    {
        modWheel = clampd(normalizedZeroToOne, 0.0, 1.0);
    }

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
        // Natural finger vibrato via Mod Wheel (5.2 Hz subtle pitch modulation up to +-38 cents)
        if (modWheel > 0.005)
        {
            vibratoPhase += 5.2 / sampleRate;
            if (vibratoPhase >= 1.0) vibratoPhase -= 1.0;
            if (++vibratoUpdateCounter >= 16)
            {
                vibratoUpdateCounter = 0;
                updateStringPitchOffsets(params);
            }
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
    struct HeldNote
    {
        int rawMidi = 0;
        int foldedMidi = 28;
        float velocity = 0.8f;
    };

    static int foldToBassRange(int midiNote) noexcept
    {
        int note = midiNote;
        while (note < 23) note += 12;
        while (note > 72) note -= 12;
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

        int bestString = minString;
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

    void updateStringPitchOffsets(const BassParameters& params) noexcept
    {
        const double vibSemitones = std::sin(kTwoPi * vibratoPhase) * modWheel * 0.38;
        const double totalOffset = pitchBendSemitones + vibSemitones;
        for (auto& s : strings)
            s.setTargetPitchOffset(totalOffset, params);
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
    int vibratoUpdateCounter = 0;
    bool sustainPedal = false;
};

} // namespace bassx::dsp
