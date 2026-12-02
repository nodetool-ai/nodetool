#pragma once

// Typed read access to the instrument of a track, for the edits and the audio
// processors. The instrument codecs (bassParamsFromTyped and the like) map the
// variant to the engine parameters.
//
// Thread affinity: free functions, callable from any thread.

#include "model/generated/TimelineSchema.h"

#include <variant>

namespace nt::midi {

// The typed instrument of a track, or null when the track has none.
inline const schema::MidiInstrument* instrumentOf(const schema::TimelineTrack& track) {
    return track.instrument ? &track.instrument->get() : nullptr;
}

// The instrument as variant type `T`, or null when the track has another type.
template <typename T>
const T* instrumentAs(const schema::MidiInstrument* instrument) {
    return instrument ? std::get_if<T>(instrument) : nullptr;
}

}  // namespace nt::midi
