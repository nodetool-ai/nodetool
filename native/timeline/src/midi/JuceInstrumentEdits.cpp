#include "midi/JuceInstrumentEdits.h"
#include "JuceInstrument.h"
#include "app/EditRegistry.h"
#include "audio/vst/VstEdits.h"
#include "midi/TrackInstrumentEdit.h"
#include <QJsonArray>
#include <stdexcept>

namespace nt::midi {
namespace {
QJsonObject trackFor(const QJsonObject& doc, const QJsonObject& payload) {
    for (const auto& value : doc.value("tracks").toArray()) {
        const auto track = value.toObject();
        if (track.value("id") == payload.value("trackId")) { return track; }
    }
    throw std::invalid_argument("Unknown MIDI track");
}
QJsonObject instrumentFor(const QJsonObject& track) {
    if (track.value("type") != QJsonValue("midi")) { throw std::invalid_argument("Choose a MIDI track"); }
    const auto instrument = track.value("instrument").toObject();
    if (instrument.value("type") != QJsonValue("juce")) { throw std::invalid_argument("Track has no JUCE instrument"); }
    return instrument;
}
// The next instrument for a track object with `type`, `locked` and `instrument`.
// Throws `std::invalid_argument` with the refusal text.
QJsonObject changedInstrumentOf(const QString& command, const QJsonObject& track, const QJsonObject& payload) {
    if (track.value("locked").toBool()) { throw std::invalid_argument("Unlock the track first"); }
    if (track.value("type") != QJsonValue("midi")) { throw std::invalid_argument("Choose a MIDI track"); }
    if (command == u"instrument.setJuce") {
        const auto device = payload.value("device").toString();
        if (!juceDeviceIds().contains(device)) { throw std::invalid_argument("Unknown JUCE device"); }
        return {{"type", "juce"}, {"device", device}, {"state", ""}, {"gainDb", 0}};
    }
    auto instrument = instrumentFor(track);
    if (command == u"instrument.setJuceState") {
        const auto state = payload.value("state");
        if (!state.isString() || !QByteArray::fromBase64Encoding(state.toString().toLatin1(), QByteArray::AbortOnBase64DecodingErrors)) {
            throw std::invalid_argument("JUCE state must be base64");
        }
        instrument.insert("state", state);
        return instrument;
    }
    nt::jucebridge::JuceInstrument processor(instrument, {});
    const auto parameters = payload.value("parameters").toObject();
    if (parameters.isEmpty()) { throw std::invalid_argument("Pass parameters keyed by parameter id"); }
    for (auto it = parameters.begin(); it != parameters.end(); ++it) {
        if (!it.value().isDouble() || !processor.setParameter(it.key(), it.value().toDouble())) {
            throw std::invalid_argument(("Unknown JUCE parameter or value outside range: " + it.key()).toStdString());
        }
    }
    return processor.document();
}
QJsonObject changedInstrument(const QString& command, const QJsonObject& doc, const QJsonObject& payload) {
    return changedInstrumentOf(command, trackFor(doc, payload), payload);
}
// The track fields that the checks read, as a small object: the document stays typed.
QJsonObject trackSummary(const schema::TimelineTrack& track) {
    return {{"type", track.typeOr()}, {"locked", track.lockedOr()}, {"instrument", nt::midi::instrumentObject(track)}};
}
nt::app::EditResult editTyped(const QString& command, const schema::Root& root, const QJsonObject& payload) {
    try {
        const auto trackId = payload.value("trackId");
        if (!trackId.isString()) { return {}; }
        const auto index = nt::app::findTrackIndex(root, trackId.toString());
        if (!index) { return {}; }
        const auto instrument = changedInstrumentOf(command, trackSummary(root->tracks[*index].get()), payload);
        // The old edit called setTrackInstrument: a type, an unlocked MIDI track and a changed instrument.
        // json-boundary: the JUCE bridge keeps its parameters and state as an object
        return nt::audio::vst::setTrackInstrument(root, {{"trackId", trackId}, {"instrument", instrument}});
    } catch (const std::exception&) {
        // Invalid edits leave the document and undo stack unchanged.
        return {};
    }
}
}
QStringList juceDeviceIds() {
    QStringList result;
    for (const auto device : nt::jucebridge::devices()) { result.append(QString::fromUtf8(device.data(), static_cast<qsizetype>(device.size()))); }
    return result;
}
QJsonObject juceInstrumentQuery(const QString& command, const QJsonObject& doc, const QJsonObject& payload) {
    try {
        if (command == u"instrument.listJuceDevices") { return {{"ok", true}, {"devices", QJsonArray::fromStringList(juceDeviceIds())}}; }
        const auto instrument = command == u"instrument.listJuceParameters" && !payload.contains("trackId")
            ? QJsonObject{{"type", "juce"}, {"device", payload.value("device")}, {"state", ""}, {"gainDb", 0}}
            : instrumentFor(trackFor(doc, payload));
        if (!juceDeviceIds().contains(instrument.value("device").toString())) { throw std::invalid_argument("Unknown JUCE device"); }
        if (command == u"instrument.getJuceState") {
            return {{"ok", true}, {"device", instrument.value("device")}, {"state", instrument.value("state")}};
        }
        nt::jucebridge::JuceInstrument processor(instrument, {});
        return {{"ok", true}, {"device", instrument.value("device")}, {"parameters", processor.parameters()}};
    } catch (const std::exception& e) {
        return {{"ok", false}, {"error", QString::fromUtf8(e.what())}};
    }
}
QString validateJuceInstrumentEdit(const QString& command, const QJsonObject& doc, const QJsonObject& payload) {
    try { (void)changedInstrument(command, doc, payload); return {}; }
    catch (const std::exception& e) { return QString::fromUtf8(e.what()); }
}
void registerJuceInstrumentEdits() {
    static const bool registered = [] {
        for (const auto* id : {"instrument.setJuce", "instrument.setJuceParameters", "instrument.setJuceState"}) {
            const auto command = QString::fromLatin1(id);
            nt::app::registerEdit(command, [command](const schema::Root& root, const QJsonObject& payload) { return editTyped(command, root, payload); });
        }
        return true;
    }();
    (void)registered;
}
}
