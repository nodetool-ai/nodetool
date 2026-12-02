#pragma once

// The typed instrument edits that the registry runs. Each one keeps the rules
// of the JSON edit that it replaced. A null root in the result means no
// change. They live apart from the instrument headers, because the audio
// registrar objects include those without the document schema.
//
// Thread affinity: free functions, callable from any thread.

#include "model/DocumentEdit.h"

#include <QJsonObject>
#include <QString>

#include <optional>

namespace nt::midi {

// `bass.setPreset` { trackId, preset }, `bass.setParams` { trackId, ... }.
nt::app::EditResult setBassPresetEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setBassParamsEdit(const schema::Root& root, const QJsonObject& payload);
// `wavetable.setPreset` { trackId, preset }, `wavetable.setParams` { trackId, ... }.
nt::app::EditResult setWavetablePresetEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setWavetableParamsEdit(const schema::Root& root, const QJsonObject& payload);
// `modal.setPreset` { trackId, preset }, `modal.setParams` { trackId, ... }.
nt::app::EditResult setModalPresetEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setModalParamsEdit(const schema::Root& root, const QJsonObject& payload);
// `sampler.setParams`, `.setZones`, `.addZone`, `.updateZone`, `.removeZone`: patch the sampler
// instrument of a MIDI track. A track with another instrument starts from an empty sampler.
nt::app::EditResult setSamplerParamsEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult setSamplerZonesEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult addSamplerZoneEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult updateSamplerZoneEdit(const schema::Root& root, const QJsonObject& payload);
nt::app::EditResult removeSamplerZoneEdit(const schema::Root& root, const QJsonObject& payload);
// The typed built-in instrument for a type and preset. Null for an unknown pair.
std::optional<schema::MidiInstrument> builtinInstrumentTyped(const QString& type, const QString& preset = {});

// `instrument.setBuiltin` { trackId, type, preset? }: replaces a MIDI track's instrument with a
// built-in one. Unknown types, locked tracks and non-MIDI tracks give no change.
nt::app::EditResult setBuiltinInstrumentEdit(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::midi
