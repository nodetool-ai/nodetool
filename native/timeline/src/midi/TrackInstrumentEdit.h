#pragma once

// The one typed write that every instrument edit shares (typed-document.md D9):
// find the first track with an id, refuse a locked or non-MIDI track, let a
// mutator compute the next typed instrument, and replace `track.instrument`.
//
// The mutator reads and writes the `schema::MidiInstrument` variant. The
// instrument codecs (bassParamsToTyped, samplerSpecFromTyped and the like) map
// that struct to the engine parameters and back. No JSON is built.
// `editTrackInstrumentFromJson` is the one boundary for an instrument that
// arrives as a wire object.
//
// Thread affinity: free functions, callable from any thread.

#include "model/DocumentEdit.h"
#include "midi/InstrumentAccess.h"
#include "model/TimelineJson.h"
#include "model/generated/TimelineSchema.h"

#include <QJsonObject>
#include <QString>

#include <functional>
#include <optional>
#include <variant>

namespace nt::midi {

// The instrument of a track as JSON. An empty object when the track has none.
// json-boundary: queries and the JUCE bridge read the instrument as an object
inline QJsonObject instrumentObject(const schema::TimelineTrack& track) {
    if (!track.instrument) { return {}; }
    return schema::toJson_MidiInstrument(track.instrument->get()).toObject();  // json-boundary: queries and the JUCE bridge read the instrument as an object
}

// Computes the next instrument from the current one (null: the track has none).
// `std::nullopt`: no change.
using InstrumentMutator = std::function<std::optional<schema::MidiInstrument>(const schema::MidiInstrument* current)>;

// The first track with `trackId` must be an unlocked MIDI track. Then `mutate`
// gets its instrument. A result that equals the current instrument is no change.
inline app::EditResult editTrackInstrument(const schema::Root& root, const QString& trackId, const InstrumentMutator& mutate) {
    if (trackId.isEmpty()) { return {}; }
    const auto index = app::findTrackIndex(root, trackId);
    if (!index) { return {}; }
    const auto& track = root->tracks[*index].get();
    if (track.typeOr() != u"midi" || track.lockedOr()) { return {}; }
    const auto* current = instrumentOf(track);
    auto next = mutate(current);
    if (!next || (current && *current == *next)) { return {}; }
    return {app::updateTrackAt(root, *index,
                               [&](schema::TimelineTrack updated) {
                                   updated.instrument = schema::Box<schema::MidiInstrument>(std::move(*next));
                                   schema::dropExtrasKey(updated.extras, QStringLiteral("instrument"));
                                   return updated;
                               }),
            {}};
}

// Replaces the instrument with a wire object: normalize, decode, then store.
// json-boundary: the command payload carries the instrument as a JSON object
inline app::EditResult editTrackInstrumentFromJson(const schema::Root& root, const QString& trackId, const QJsonObject& wire) {
    const auto instrument = schema::fromJson_MidiInstrument(nt::normalizeMidiInstrument(wire));  // json-boundary: the payload instrument
    return editTrackInstrument(root, trackId, [&](const schema::MidiInstrument*) { return std::optional(instrument); });
}

}  // namespace nt::midi
