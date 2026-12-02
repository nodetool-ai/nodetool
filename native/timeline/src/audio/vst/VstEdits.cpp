#include "audio/vst/VstEdits.h"
#include "app/EditRegistry.h"
#include "midi/TrackInstrumentEdit.h"

namespace nt::audio::vst {

nt::app::EditResult setTrackInstrument(const schema::Root& root, const QJsonObject& payload) {
    // json-boundary: the command payload carries the instrument as a JSON object
    const QJsonObject instrument = payload.value(u"instrument").toObject();
    if (instrument.value(u"type").toString().isEmpty()) { return {}; }
    return nt::midi::editTrackInstrumentFromJson(root, payload.value(u"trackId").toString(), instrument);
}

nt::app::EditResult setTrackInstrumentState(const schema::Root& root, const QJsonObject& payload) {
    const QJsonValue stateVal = payload.value(u"state");
    // An empty or non-string state clears the plugin state.
    const std::optional<QString> nextState = stateVal.isString() && !stateVal.toString().isEmpty()
        ? std::optional(stateVal.toString()) : std::nullopt;
    return nt::midi::editTrackInstrument(root, payload.value(u"trackId").toString(),
        [&](const schema::MidiInstrument* current) -> std::optional<schema::MidiInstrument> {
            const auto* vst = nt::midi::instrumentAs<schema::VstMidiInstrument>(current);
            if (!vst) { return std::nullopt; }
            const bool same = vst->state.has_value() == nextState.has_value()
                && (!nextState || vst->state->get() == *nextState);
            if (same) { return std::nullopt; }
            return schema::MidiInstrument(vst->withState(nextState));
        });
}

void registerVstEdits() {
    static const bool registered = [] {
        nt::app::registerEdit(QStringLiteral("setTrackInstrument"), setTrackInstrument);
        nt::app::registerEdit(QStringLiteral("setTrackInstrumentState"), setTrackInstrumentState);
        return true;
    }();
    (void)registered;
}

}  // namespace nt::audio::vst
