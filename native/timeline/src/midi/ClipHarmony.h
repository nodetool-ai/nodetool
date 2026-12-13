#pragma once
// The notes a midi clip with `harmony` plays (mirrors packages/timeline/src/harmony/expand.ts).
//
// Arp and comp steps sit on the document beat grid from `tempo.offsetMs`, so
// clips on different tracks stay in step with each other and with the chord
// track. Every native reader of midi notes (playback, bounce, VST hosts and
// note drawing) calls this before it reads `clip.notes`, as web does with
// `applyClipHarmony`.

#include "model/generated/TimelineSchema.h"

#include <optional>

namespace nt::midi {

// Velocity of an accented step and of a plain one.
inline constexpr int kHarmonyAccentVelocity = 127;
inline constexpr int kHarmonyPlainVelocity = 91;

// Whether the clip's `harmony` changes what it plays.
[[nodiscard]] bool isHarmonyActive(const schema::TimelineClip& clip);

// The notes `clip` plays when `written` are its written notes, in content
// ticks, sorted. `clip`'s startMs, durationMs and inPointMs place the notes on
// the document grid. Returns `written` unchanged when harmony is off.
[[nodiscard]] schema::List<schema::MidiNote> expandClipHarmony(const schema::TimelineClip& clip,
                                                               const schema::List<schema::MidiNote>& written,
                                                               const schema::Document* doc,
                                                               std::optional<double> overrideBpm = std::nullopt);

// `clip` with its notes replaced by what it plays and its harmony removed, or
// nullopt when its harmony is off or it is a step pattern clip (pattern
// expansion applies harmony itself).
[[nodiscard]] std::optional<schema::TimelineClip> harmonizedClip(const schema::TimelineClip& clip,
                                                                 const schema::Document* doc,
                                                                 std::optional<double> overrideBpm = std::nullopt);

}  // namespace nt::midi
