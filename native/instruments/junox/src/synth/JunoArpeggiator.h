#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

namespace junox
{

/**
 * Authentic Roland Juno-60 Hardware Arpeggiator (Allocation-Free RT-Safe).
 *
 * Features:
 * - Modes: UP (0), UP&DOWN (1), DOWN (2)
 * - Octave Range: 1, 2, or 3 octaves
 * - HOLD latch memory: releasing keys keeps notes cycling; playing a new chord
 *   after releasing all keys replaces the latched set.
 * - Free-running rate (1.5 Hz .. 25 Hz) or DAW Host Tempo Sync.
 * - Zero heap allocations: fixed-capacity std::array buffers + template callbacks.
 */
class JunoArpeggiator
{
public:
    static constexpr size_t kMaxHeldNotes = 64;
    static constexpr size_t kMaxExpandedNotes = kMaxHeldNotes * 3;
    static constexpr size_t kMaxSequenceNotes = kMaxExpandedNotes * 2;

    void prepare(double newSampleRate) noexcept
    {
        sampleRate = std::max(8000.0, newSampleRate);
        reset();
    }

    void reset() noexcept
    {
        heldCount = 0;
        latchedCount = 0;
        sequenceCount = 0;
        stepIndex = 0;
        phaseSamples = 0.0;
        currentlySoundingNote = -1;
        lastVelocity = 0.85f;
        allKeysReleasedSinceLatch = true;
    }

    template <typename OnNoteOff>
    void setEnabled(bool shouldEnable, OnNoteOff&& onNoteOff) noexcept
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

    template <typename OnNoteOff>
    void setHold(bool shouldHold, OnNoteOff&& onNoteOff) noexcept
    {
        if (hold == shouldHold)
            return;

        hold = shouldHold;
        if (!hold)
        {
            // Release latched notes that are not physically held
            copyNotes(heldNotes, heldCount, latchedNotes, latchedCount);
            rebuildSequence();
            if (sequenceCount == 0 && currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }
        }
        else
        {
            copyNotes(heldNotes, heldCount, latchedNotes, latchedCount);
            allKeysReleasedSinceLatch = (heldCount == 0);
            rebuildSequence();
        }
    }

    void setModeAndRange(int newMode, int newRange) noexcept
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

    void noteOn(int midiNote, float velocity) noexcept
    {
        lastVelocity = std::clamp(velocity, 0.05f, 1.0f);

        if (hold && allKeysReleasedSinceLatch && heldCount == 0)
        {
            // Starting a fresh chord while HOLD is on clears the old latch
            latchedCount = 0;
            stepIndex = 0;
            phaseSamples = 0.0;
        }
        allKeysReleasedSinceLatch = false;

        insertSortedUnique(heldNotes, heldCount, midiNote);

        if (hold)
        {
            insertSortedUnique(latchedNotes, latchedCount, midiNote);
        }
        else
        {
            copyNotes(heldNotes, heldCount, latchedNotes, latchedCount);
        }

        const bool wasEmpty = (sequenceCount == 0);
        rebuildSequence();
        if (wasEmpty && sequenceCount > 0)
        {
            stepIndex = 0;
            // Trigger immediately on next sample!
            phaseSamples = 1.0e9;
        }
    }

    template <typename OnNoteOff>
    void noteOff(int midiNote, OnNoteOff&& onNoteOff) noexcept
    {
        removeNote(heldNotes, heldCount, midiNote);

        if (heldCount == 0)
            allKeysReleasedSinceLatch = true;

        if (!hold)
        {
            copyNotes(heldNotes, heldCount, latchedNotes, latchedCount);
            rebuildSequence();
            if (sequenceCount == 0 && currentlySoundingNote >= 0)
            {
                onNoteOff(currentlySoundingNote, 0.0f);
                currentlySoundingNote = -1;
            }
        }
    }

    template <typename OnNoteOff>
    void clearAll(OnNoteOff&& onNoteOff) noexcept
    {
        heldCount = 0;
        latchedCount = 0;
        sequenceCount = 0;
        if (currentlySoundingNote >= 0)
        {
            onNoteOff(currentlySoundingNote, 0.0f);
            currentlySoundingNote = -1;
        }
        stepIndex = 0;
        phaseSamples = 0.0;
    }

    // Advance one sample; invokes onNoteOn / onNoteOff when step boundaries occur
    template <typename OnNoteOn, typename OnNoteOff>
    void processSample(float rateSlider,
                       bool hostSync,
                       double hostBpm,
                       OnNoteOn&& onNoteOn,
                       OnNoteOff&& onNoteOff) noexcept
    {
        if (!enabled || sequenceCount == 0)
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

            if (stepIndex >= static_cast<int>(sequenceCount))
                stepIndex = 0;

            const int note = sequence[static_cast<size_t>(stepIndex)];
            stepIndex = (stepIndex + 1) % static_cast<int>(sequenceCount);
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
    bool hasActiveNotes() const noexcept { return sequenceCount > 0; }
    int getCurrentNote() const noexcept { return currentlySoundingNote; }

private:
    static void insertSortedUnique(std::array<int, kMaxHeldNotes>& arr, size_t& count, int note) noexcept
    {
        for (size_t i = 0; i < count; ++i)
        {
            if (arr[i] == note)
                return;
        }
        if (count >= kMaxHeldNotes)
            return;
        size_t pos = count;
        while (pos > 0 && arr[pos - 1] > note)
        {
            arr[pos] = arr[pos - 1];
            --pos;
        }
        arr[pos] = note;
        ++count;
    }

    static void removeNote(std::array<int, kMaxHeldNotes>& arr, size_t& count, int note) noexcept
    {
        size_t out = 0;
        for (size_t i = 0; i < count; ++i)
        {
            if (arr[i] != note)
                arr[out++] = arr[i];
        }
        count = out;
    }

    static void copyNotes(const std::array<int, kMaxHeldNotes>& src, size_t srcCount,
                          std::array<int, kMaxHeldNotes>& dst, size_t& dstCount) noexcept
    {
        for (size_t i = 0; i < srcCount; ++i)
            dst[i] = src[i];
        dstCount = srcCount;
    }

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

    void rebuildSequence() noexcept
    {
        sequenceCount = 0;
        const auto& base = hold ? latchedNotes : heldNotes;
        const size_t baseCount = hold ? latchedCount : heldCount;
        if (baseCount == 0)
            return;

        // Expand across 1, 2, or 3 octaves in fixed-capacity stack buffer
        std::array<int, kMaxExpandedNotes> expanded{};
        size_t expandedCount = 0;
        for (int oct = 0; oct <= range; ++oct)
        {
            for (size_t i = 0; i < baseCount; ++i)
            {
                const int shifted = base[i] + oct * 12;
                if (shifted <= 127 && expandedCount < kMaxExpandedNotes)
                    expanded[expandedCount++] = shifted;
            }
        }

        if (expandedCount == 0)
            return;

        if (mode == 0) // UP
        {
            for (size_t i = 0; i < expandedCount; ++i)
                sequence[sequenceCount++] = expanded[i];
        }
        else if (mode == 2) // DOWN
        {
            for (size_t i = expandedCount; i > 0; --i)
                sequence[sequenceCount++] = expanded[i - 1];
        }
        else // UP & DOWN
        {
            for (size_t i = 0; i < expandedCount; ++i)
                sequence[sequenceCount++] = expanded[i];
            if (expandedCount > 2)
            {
                for (size_t i = expandedCount - 2; i >= 1; --i)
                {
                    if (sequenceCount < kMaxSequenceNotes)
                        sequence[sequenceCount++] = expanded[i];
                }
            }
        }

        if (stepIndex >= static_cast<int>(sequenceCount))
            stepIndex = 0;
    }

    double sampleRate = 44100.0;
    bool enabled = false;
    bool hold = false;
    int mode = 0;
    int range = 0;

    std::array<int, kMaxHeldNotes> heldNotes{};
    size_t heldCount = 0;
    std::array<int, kMaxHeldNotes> latchedNotes{};
    size_t latchedCount = 0;
    std::array<int, kMaxSequenceNotes> sequence{};
    size_t sequenceCount = 0;

    int stepIndex = 0;
    double phaseSamples = 0.0;
    int currentlySoundingNote = -1;
    float lastVelocity = 0.85f;
    bool allKeysReleasedSinceLatch = true;
};

} // namespace junox
