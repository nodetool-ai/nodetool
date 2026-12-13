#pragma once
// Chord track helpers (mirrors packages/timeline/src/harmony/{chords,chordRange,
// progressionLibrary,detect,compLibrary}.ts): chord names, the progression and
// comp libraries, range edits on a chord list and chord detection from notes.
//
// Thread affinity: free functions and constant tables, callable from any thread.

#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>
#include <QStringList>

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string_view>
#include <vector>

namespace nt::midi::chords {

struct ProgressionStep {
    int degree;
    std::string_view quality;
    int beats;
};

struct ProgressionDef {
    std::string_view id;
    std::string_view name;
    std::string_view mood;
    std::string_view family;
    std::size_t first;
    std::size_t count;
};

struct CompEntry {
    std::string_view name;
    std::string_view family;
    std::string_view groove;
    std::string_view variation;
    // 16 hex digits: the voice mask of each step (bass 1, low 2, mid 4, top 8).
    std::string_view comp;
    unsigned ties;     // bit i: step i holds
    unsigned accents;  // bit i: step i is accented
    double rate;
    double gate;
    double strum;
    std::string_view strumDir;
    std::string_view voicing;
};

#include "midi/HarmonyLibrary.inc"

inline constexpr int kStepCount = 16;

// What a chord edit reads of the document tempo.
struct TempoInfo {
    double bpm = 120.0;
    double offsetMs = 0.0;
    int beatsPerBar = 4;
    int beatUnit = 4;
    int keyTonic = -1;  // pitch class, -1: no key
    bool keyMinor = false;

    [[nodiscard]] std::int64_t beatTicks() const;
    [[nodiscard]] std::int64_t barTicks() const;
    [[nodiscard]] double msToTick(double ms) const;  // document tick of a timeline time
    [[nodiscard]] double tickToMs(double tick) const;
};
[[nodiscard]] TempoInfo tempoOf(const schema::Document& doc);

// "C", "C♯" ... indexed by pitch class, as the editor shows roots.
[[nodiscard]] QString pitchName(int pitchClass);
// The display name: "Am", "F♯maj7". The symbol: ASCII with a slash bass ("C/E").
[[nodiscard]] QString chordName(int root, std::string_view quality);
[[nodiscard]] QString chordSymbol(int root, std::string_view quality, int inversion);
// The quality id of a stored chord ("maj", "m7" ...), empty when unknown.
[[nodiscard]] std::string_view qualityId(const schema::TimelineChord& chord);
// The quality ids in the order the editor lists them, and their long names.
[[nodiscard]] const std::array<std::string_view, 28>& qualityIds();
[[nodiscard]] QString qualityLongName(std::string_view quality);
// The number of tones of a quality, so the inversion picker can bound itself.
[[nodiscard]] int qualityToneCount(std::string_view quality);
// The roman numerals of a progression ("I", "vi7").
[[nodiscard]] QStringList progressionNumerals(const ProgressionDef& p);

[[nodiscard]] schema::TimelineChord makeChord(const QString& id, std::int64_t startTick, std::int64_t durationTick, int root,
                                              std::string_view quality, int inversion);

using ChordList = std::vector<schema::TimelineChord>;
using MintId = std::function<QString()>;

[[nodiscard]] ChordList sortChords(ChordList chords);
// `chords` with `chord` placed over them: an overlapped chord is trimmed or split,
// and a split tail gets an id from `mint` (placeChord).
[[nodiscard]] ChordList placeChord(const ChordList& chords, const schema::TimelineChord& chord, const MintId& mint);
// `chords` with `[fromTick, toTick)` emptied (clearChordRange).
[[nodiscard]] ChordList clearChordRange(const ChordList& chords, std::int64_t fromTick, std::int64_t toTick,
                                        const MintId& mint);
// Progression `index` in `key` repeated over `[fromTick, toTick)` widened to whole
// bars, replacing what was there (web progressionFill.ts).
[[nodiscard]] ChordList fillProgression(const ChordList& chords, std::size_t index, int key, std::int64_t fromTick,
                                        std::int64_t toTick, std::int64_t barTicks, const MintId& mint);
// The library progression the chords hold in `key` from the first chord, or -1.
[[nodiscard]] int progressionIndex(const ChordList& chords, int key);

struct DetectNote {
    int pitch = 0;
    std::int64_t startTick = 0;
    std::int64_t durationTick = 0;
};
struct DetectWindow {
    std::int64_t startTick = 0;
    std::int64_t endTick = 0;
};
// One chord per run of windows from the notes sounding in them (detectChordsFromNotes).
[[nodiscard]] ChordList detectChordsFromNotes(const std::vector<DetectNote>& notes,
                                              const std::vector<DetectWindow>& windows, const MintId& mint);

// The comp library entry a pattern matches, or -1 (compLibraryIndex).
[[nodiscard]] int compLibraryIndex(const std::array<int, kStepCount>& comp, unsigned ties, unsigned accents, double rate);
[[nodiscard]] std::array<int, kStepCount> compSteps(const CompEntry& entry);

}  // namespace nt::midi::chords
