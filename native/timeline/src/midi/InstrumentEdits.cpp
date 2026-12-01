#include "midi/InstrumentEdits.h"
#include "midi/BassSynthPresets.h"
#include "midi/WavetablePresets.h"
#include "midi/modal/ModalPresets.h"
#include "app/EditRegistry.h"
#include "midi/InstrumentTypedEdits.h"
#include "midi/TrackInstrumentEdit.h"

#include <QJsonArray>

namespace nt::midi {

QStringList builtinInstrumentTypes() {
    return {QStringLiteral("drum"), QStringLiteral("bass"), QStringLiteral("wavetable"),
            QStringLiteral("sampler"), QStringLiteral("modal"), QStringLiteral("subtractive")};
}

std::optional<schema::MidiInstrument> builtinInstrumentTyped(const QString& type, const QString& preset) {
    if (type == u"subtractive") {
        if (!preset.isEmpty()) { return std::nullopt; }
        schema::MidiInstrumentSubtractive out;
        out.type = type;
        out.waveform = schema::MidiInstrumentSubtractiveWaveform::Saw;
        out.attackMs = 5;
        out.decayMs = 120;
        out.sustain = 0.7;
        out.releaseMs = 150;
        out.cutoffHz = 4000;
        out.resonance = 0.7;
        out.gainDb = -6;
        return schema::MidiInstrument(std::move(out));
    }
    if (type == u"drum") {
        const QString kit = preset.isEmpty() ? QStringLiteral("808") : preset;
        const auto parsed = schema::fromJsonString_MidiInstrumentDrumKit(kit);
        if (!parsed) { return std::nullopt; }
        schema::MidiInstrumentDrum out;
        out.type = type;
        out.kit = parsed;
        out.baseNote = 36;
        out.gainDb = 0;
        return schema::MidiInstrument(std::move(out));
    }
    if (type == u"sampler") {
        if (!preset.isEmpty()) { return std::nullopt; }
        schema::SamplerMidiInstrument out;
        out.type = type;
        out.oneShot = false;
        out.attackMs = 2;
        out.releaseMs = 120;
        out.gainDb = -6;
        return schema::MidiInstrument(std::move(out));
    }
    if (type == u"bass") {
        const QString id = preset.isEmpty() ? bassPresetIds().value(0) : preset;
        const auto* found = findBassPreset(id.toStdString());
        return found ? std::optional(schema::MidiInstrument(bassParamsToTyped(found->params, id))) : std::nullopt;
    }
    if (type == u"wavetable") {
        const QString id = preset.isEmpty() ? wavetablePresetIds().value(0) : preset;
        const auto* found = findWavetablePreset(id.toStdString());
        return found ? std::optional(schema::MidiInstrument(wavetableParamsToTyped(found->params, id))) : std::nullopt;
    }
    if (type == u"modal") {
        const QString id = preset.isEmpty() ? modalPresetIds().value(0) : preset;
        const auto* found = findModalPreset(id.toStdString());
        return found ? std::optional(schema::MidiInstrument(modalParamsToTyped(found->params, id))) : std::nullopt;
    }
    return std::nullopt;
}

// json-boundary: tests, the demo and QML read a built-in instrument as an object
QJsonObject builtinInstrument(const QString& type, const QString& preset) {
    const auto typed = builtinInstrumentTyped(type, preset);
    return typed ? schema::toJson_MidiInstrument(*typed).toObject() : QJsonObject{};  // json-boundary: tests, the demo and QML read a built-in instrument as an object
}

nt::app::EditResult setBuiltinInstrumentEdit(const schema::Root& root, const QJsonObject& payload) {
    const auto next = builtinInstrumentTyped(payload.value(u"type").toString(), payload.value(u"preset").toString());
    if (!next) { return {}; }
    return editTrackInstrument(root, payload.value(u"trackId").toString(),
        [&](const schema::MidiInstrument*) { return next; });
}

void registerInstrumentEdits() {
    static const bool registered = [] {
        nt::app::registerEdit(QStringLiteral("instrument.setBuiltin"), setBuiltinInstrumentEdit);
        return true;
    }();
    (void)registered;
}

}  // namespace nt::midi
