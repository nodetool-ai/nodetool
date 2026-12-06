#pragma once
// Where a transcript cut should really start and end (issue #8145).
//
// Speech-to-text word times are often tens of milliseconds off the sound. A cut placed on them can
// clip the next word's first consonant or leave the start of the removed one. resolveCut moves each
// edge of a removed span onto measured quiet next to it, and holds the cut when no quiet lies there.
// It only moves an edge whose word time is not already in quiet, so the pauses around a removed word
// stay as long as they were.
//
// Pure functions over a level strip. No Qt and no shared state: callable from any thread.
#include <optional>
#include <string>
#include <vector>

namespace nt::transcript {

// RMS level in dBFS of consecutive `stepMs` windows, the first starting at `startMs` (sequence time).
struct LevelStrip {
    double startMs = 0;
    double stepMs = 5;
    std::vector<float> db;
    double endMs() const { return startMs + stepMs * static_cast<double>(db.size()); }
};

struct Span {
    double startMs = 0;
    double endMs = 0;
};

struct EdgePace {
    double airMs = 50;         // quiet kept next to the speech that stays, on each side of the cut
    double searchMs = 200;     // how far from a word time an edge may move
    double minQuietMs = 20;    // a shorter quiet run is a gap inside a word, not a place to cut
};

enum class EdgeStatus { Unchanged, Snapped };

struct ResolvedCut {
    bool held = false;      // no safe cut: leave the words in place
    std::string reason;     // when held: "no-quiet-before", "no-quiet-after", "inside-word"
    double startMs = 0;
    double endMs = 0;
    EdgeStatus start = EdgeStatus::Unchanged;
    EdgeStatus end = EdgeStatus::Unchanged;
};

// The level under which a step counts as quiet. It follows the room: the floor and speech level are
// read from the strip, so a noisy room's tone still counts as quiet. A strip with no clear quiet in it
// (less than 12 dB between floor and speech) only treats near silence (-50 dBFS) as quiet.
double quietThresholdDb(const LevelStrip& strip);

// Resolves the cut of `removed`. `before` and `after` are the words that stay on each side, when there
// are any. An edge never moves past the start of `before` or the end of `after`, nor out of the strip.
ResolvedCut resolveCut(const LevelStrip& strip, Span removed, std::optional<Span> before, std::optional<Span> after,
                       const EdgePace& pace = {});

}  // namespace nt::transcript
