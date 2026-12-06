#include "transcript/SpeechEdges.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace nt::transcript {
namespace {

constexpr double kNoClearQuietDb = 12;   // floor to speech: under this the strip holds no clear quiet
constexpr double kNearSilenceDb = -50;
constexpr double kSameMs = 0.5;

double percentile(std::vector<float> values, double fraction) {
    if (values.empty()) { return -120; }
    const auto at = static_cast<std::size_t>(std::clamp(fraction, 0.0, 1.0) * static_cast<double>(values.size() - 1));
    std::nth_element(values.begin(), values.begin() + static_cast<std::ptrdiff_t>(at), values.end());
    return std::max(-120.0, static_cast<double>(values[at]));
}

struct Run {
    double startMs = 0;
    double endMs = 0;
};

// The quiet runs of the strip at least `minMs` long, in sequence time.
std::vector<Run> quietRuns(const LevelStrip& strip, double thresholdDb, double minMs) {
    std::vector<Run> runs;
    std::size_t i = 0;
    while (i < strip.db.size()) {
        if (!(strip.db[i] < thresholdDb)) { ++i; continue; }
        std::size_t j = i;
        while (j < strip.db.size() && strip.db[j] < thresholdDb) { ++j; }
        const Run run{strip.startMs + strip.stepMs * static_cast<double>(i), strip.startMs + strip.stepMs * static_cast<double>(j)};
        if (run.endMs - run.startMs + kSameMs >= minMs) { runs.push_back(run); }
        i = j;
    }
    return runs;
}

// The point nearest `wordMs` in [lo, hi] that lies in a quiet run, at least `airMs` past the speech that stays:
// after the run's start for a cut's start (the kept speech is before it), before the run's end for a cut's end.
std::optional<double> nearestQuiet(const std::vector<Run>& runs, double wordMs, double lo, double hi, double airMs, bool cutStart) {
    std::optional<double> best;
    for (const auto& run : runs) {
        double from = run.startMs, to = run.endMs;
        if (cutStart) { from = std::min(run.startMs + airMs, run.endMs); }
        else { to = std::max(run.endMs - airMs, run.startMs); }
        from = std::max(from, lo);
        to = std::min(to, hi);
        if (to < from) { continue; }
        const double at = std::clamp(wordMs, from, to);
        if (!best || std::abs(at - wordMs) < std::abs(*best - wordMs)) { best = at; }
    }
    return best;
}

// Whether [from, to] holds any step at or above the quiet threshold.
bool containsSound(const LevelStrip& strip, double thresholdDb, double from, double to) {
    for (std::size_t i = 0; i < strip.db.size(); ++i) {
        const double at = strip.startMs + strip.stepMs * (static_cast<double>(i) + 0.5);
        if (at > from && at < to && strip.db[i] >= thresholdDb) { return true; }
    }
    return false;
}

}  // namespace

double quietThresholdDb(const LevelStrip& strip) {
    const double floor = percentile(strip.db, 0.1);
    const double speech = percentile(strip.db, 0.9);
    if (speech - floor < kNoClearQuietDb) { return kNearSilenceDb; }
    double threshold = floor + std::clamp((speech - floor) / 3, 4.0, 10.0);
    threshold = std::min(threshold, speech - kNoClearQuietDb);
    // Digital silence in the strip must not make ordinary room tone count as sound.
    return std::max(threshold, std::min(-60.0, speech - 30));
}

ResolvedCut resolveCut(const LevelStrip& strip, Span removed, std::optional<Span> before, std::optional<Span> after,
                       const EdgePace& pace) {
    ResolvedCut cut;
    cut.startMs = removed.startMs;
    cut.endMs = removed.endMs;
    const double threshold = quietThresholdDb(strip);
    const auto runs = quietRuns(strip, threshold, pace.minQuietMs);
    const double lowest = std::max(strip.startMs, before ? before->startMs : -std::numeric_limits<double>::infinity());
    const double highest = std::min(strip.endMs(), after ? after->endMs : std::numeric_limits<double>::infinity());

    const auto start = nearestQuiet(runs, removed.startMs, std::max(lowest, removed.startMs - pace.searchMs),
                                    std::min(removed.endMs, removed.startMs + pace.searchMs), pace.airMs, true);
    if (!start) { cut.held = true; cut.reason = "no-quiet-before"; return cut; }
    const auto end = nearestQuiet(runs, removed.endMs, std::max(removed.startMs, removed.endMs - pace.searchMs),
                                  std::min(highest, removed.endMs + pace.searchMs), pace.airMs, false);
    if (!end) { cut.held = true; cut.reason = "no-quiet-after"; return cut; }
    // The cut must take some sound. Edges that both found quiet on the far side of the word would otherwise
    // cut only silence and keep the word.
    if (*end <= *start || !containsSound(strip, threshold, *start, *end)) { cut.held = true; cut.reason = "inside-word"; return cut; }
    cut.startMs = *start;
    cut.endMs = *end;
    cut.start = std::abs(*start - removed.startMs) < kSameMs ? EdgeStatus::Unchanged : EdgeStatus::Snapped;
    cut.end = std::abs(*end - removed.endMs) < kSameMs ? EdgeStatus::Unchanged : EdgeStatus::Snapped;
    return cut;
}

}  // namespace nt::transcript
