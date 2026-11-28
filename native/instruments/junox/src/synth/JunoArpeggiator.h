#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <functional>
#include <vector>

namespace junox
{

/**
 * Authentic Roland Juno-60 Hardware Arpeggiator.
 *
 * Features:
 * - Modes: UP (0), UP&DOWN (1), DOWN (2)
 * - Octave Range: 1, 2, or 3 octaves
 * - HOLD latch memory: releasing keys keeps notes cycling; playing a new chord
 *   after releasing all keys replaces the latched set.
 * - Free-running rate (1.5 Hz .. 25 Hz) or DAW Host Tempo Sync.
 */
class JunoArpeggiator
{
public:
    using NoteCallback = std::function<void(int midiNote, float velocity)>;

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        reset();
    }

    void reset() noexcept
    {
        heldNotes.clear();
        latchedNotes.clear();
        sequence.clear();
        stepIndex = 0;
        phaseSamples = 0.0;
        currentlySoundingNote = -1;
        lastVelocity = 0.85f;
        allKeysReleasedSinceLatch = true;
    }

    void setEnabled(bool shouldEnable, const NoteCallback& onNoteOff)
    {
        if (enabled == shouldEnable)
            return;

        enabled = shouldEnable;
        if (!enabled)
        {
            if (currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }
            phaseSamples = 0.0;
            stepIndex = 0;
        }
        else
        {
            stepIndex = 0;
            phaseSamples = 0.0;
            rebuildSequence();
        }
    }

    void setHold(bool shouldHold, const NoteCallback& onNoteOff)
    {
        if (hold == shouldHold)
            return;

        hold = shouldHold;
        if (!hold)
        {
            // Release latched notes that are not physically held
            latchedNotes = heldNotes;
            rebuildSequence();
            if (sequence.empty() && currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }
        }
        else
        {
            latchedNotes = heldNotes;
            allKeysReleasedSinceLatch = heldNotes.empty();
            rebuildSequence();
        }
    }

    void setModeAndRange(int newMode, int newRange)
    {
        const int clampedMode = std::clamp(newMode, 0, 2);
        const int clampedRange = std::clamp(newRange, 0, 2);
        if (clampedMode != mode || clampedRange != range)
        {
            mode = clampedMode;
            range = clampedRange;
            rebuildSequence();
        }
    }

    void noteOn(int midiNote, float velocity)
    {
        lastVelocity = std::clamp(velocity, 0.05f, 1.0f);

        if (hold && allKeysReleasedSinceLatch && heldNotes.empty())
        {
            // Starting a fresh chord while HOLD is on clears the old latch
            latchedNotes.clear();
            stepIndex = 0;
            phaseSamples = 0.0;
        }
        allKeysReleasedSinceLatch = false;

        if (std::find(heldNotes.begin(), heldNotes.end(), midiNote) == heldNotes.end())
            heldNotes.push_back(midiNote);
        std::sort(heldNotes.begin(), heldNotes.end());

        if (hold)
        {
            if (std::find(latchedNotes.begin(), latchedNotes.end(), midiNote) == latchedNotes.end())
                latchedNotes.push_back(midiNote);
            std::sort(latchedNotes.begin(), latchedNotes.end());
        }
        else
        {
            latchedNotes = heldNotes;
        }

        const bool wasEmpty = sequence.empty();
        rebuildSequence();
        if (wasEmpty && !sequence.empty())
        {
            stepIndex = 0;
            // Trigger immediately on next sample!
            phaseSamples = 1.0e9;
        }
    }

    void noteOff(int midiNote, const NoteCallback& onNoteOff)
    {
        heldNotes.erase(std::remove(heldNotes.begin(), heldNotes.end(), midiNote), heldNotes.end());

        if (heldNotes.empty())
            allKeysReleasedSinceLatch = true;

        if (!hold)
        {
            latchedNotes = heldNotes;
            rebuildSequence();
            if (sequence.empty() && currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }
        }
    }

    void clearAll(const NoteCallback& onNoteOff)
    {
        heldNotes.clear();
        latchedNotes.clear();
        sequence.clear();
        if (currentlySoundingNote >= 0)
        {
            onNoteOff(currentlySoundingNote, 0.0f);
            currentlySoundingNote = -1;
        }
        stepIndex = 0;
        phaseSamples = 0.0;
    }

    // Advance one sample; invokes onNoteOn / onNoteOff when step boundaries occur
    void processSample(float rateSlider,
                       bool hostSync,
                       double hostBpm,
                       const NoteCallback& onNoteOn,
                       const NoteCallback& onNoteOff)
    {
        if (!enabled || sequence.empty())
            return;

        const double stepHz = computeStepHz(rateSlider, hostSync, hostBpm);
        const double stepSamples = std::max(64.0, sampleRate / stepHz);
        const double gateSamples = stepSamples * 0.58; // Authentic crisp Juno-60 arp gate (~58%)

        if (phaseSamples >= stepSamples)
        {
            // Trigger next note in sequence
            if (currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }

            if (stepIndex >= static_cast<int>(sequence.size()))
                stepIndex = 0;

            const int note = sequence[static_cast<size_t>(stepIndex)];
            stepIndex = (stepIndex + 1) % static_cast<int>(sequence.size());
            phaseSamples = 0.0;

            currentlySoundingNote = note;
            onNoteOn(note, lastVelocity);
        }
        else if (currentlySoundingNote >= 0 && phaseSamples >= gateSamples)
        {
            onNoteOff(currentlySoundingNote, 0.0f);
            currentlySoundingNote = -1;
        }

        phaseSamples += 1.0;
    }

    bool isEnabled() const noexcept { return enabled; }
    bool isHoldEnabled() const noexcept { return hold; }
    bool hasActiveNotes() const noexcept { return !sequence.empty(); }
    int getCurrentNote() const noexcept { return currentlySoundingNote; }

private:
    static double computeStepHz(float rateSlider, bool hostSync, double hostBpm) noexcept
    {
        const double x = std::clamp(static_cast<double>(rateSlider), 0.0, 1.0);
        if (!hostSync)
        {
            // Authentic Juno-60 Arp Rate: ~1.5 Hz to ~25 Hz exponential
            return 1.5 * std::pow(16.6667, x);
        }

        const double bpm = std::clamp(hostBpm, 30.0, 300.0);
        // Musical subdivisions: 1/2, 1/4, 1/4T, 1/8, 1/8T, 1/16, 1/16T, 1/32
        static constexpr std::array<double, 8> kBeatsPerStep{
            2.0, 1.0, 2.0 / 3.0, 0.5, 1.0 / 3.0, 0.25, 1.0 / 6.0, 0.125
        };
        const int idx = std::clamp(static_cast<int>(std::floor(x * 7.999)), 0, 7);
        return (bpm / 60.0) / kBeatsPerStep[static_cast<size_t>(idx)];
    }

    void rebuildSequence()
    {
        sequence.clear();
        const auto& base = hold ? latchedNotes : heldNotes;
        if (base.empty())
            return;

        // Expand across 1, 2, or 3 octaves
        std::vector<int> expanded;
        expanded.reserve(base.size() * static_cast<size_t>(range + 1));
        for (int oct = 0; oct <= range; ++oct)
        {
            for (int n : base)
            {
                const int shifted = n + oct * 12;
                if (shifted <= 127)
                    expanded.push_back(shifted);
            }
        }

        if (expanded.empty())
            return;

        if (mode == 0) // UP
        {
            sequence = expanded;
        }
        else if (mode == 2) // DOWN
        {
            sequence.assign(expanded.rbegin(), expanded.rend());
        }
        else // UP & DOWN
        {
            sequence = expanded;
            if (expanded.size() > 2)
            {
                for (int i = static_cast<int>(expanded.size()) - 2; i >= 1; --i)
                    sequence.push_back(expanded[static_cast<size_t>(i)]);
            }
            else if (expanded.size() == 2)
            {
                // 2 notes naturally bounce A, B, A, B
            }
        }

        if (stepIndex >= static_cast<int>(sequence.size()))
            stepIndex = 0;
    }

    double sampleRate = 44100.0;
    bool enabled = false;
    bool hold = false;
    int mode = 0;
    int range = 0;

    std::vector<int> heldNotes;
    std::vector<int> latchedNotes;
    std::vector<int> sequence;

    int stepIndex = 0;
    double phaseSamples = 0.0;
    int currentlySoundingNote = -1;
    float lastVelocity = 0.85f;
    bool allKeysReleasedSinceLatch = true;
};

} // namespace junox
