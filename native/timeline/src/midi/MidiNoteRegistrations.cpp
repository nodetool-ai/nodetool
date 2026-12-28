#include "app/EditRegistry.h"
#include "midi/MidiNotes.h"

namespace {
bool registerNotePatches() noexcept {
    for (const auto* key : {"midi.moveNotes", "midi.resizeNotes", "midi.setNoteVelocities", "midi.addNotes", "midi.removeNotes", "midi.patchNotes"}) {
        const QString name(key);
        nt::app::registerEdit(name, nt::app::TypedEdit(
            [name](const nt::schema::Root& before, const QJsonObject& payload) {
                if (payload.contains(u"noteIds") && !payload.contains(u"notes") &&
                    (name == u"midi.moveNotes" || name == u"midi.resizeNotes")) {
                    QStringList ids;
                    for (const auto& value : payload.value(u"noteIds").toArray()) { ids.append(value.toString()); }
                    const auto clipId = payload.value(u"clipId").toString();
                    const auto delta = payload.value(u"deltaTick").toDouble();
                    if (name == u"midi.moveNotes") {
                        return nt::midi::moveTypedNotes(before, clipId, ids, delta, payload.value(u"deltaPitch").toDouble());
                    }
                    return nt::midi::resizeTypedNotes(before, clipId, ids, delta, payload.value(u"minTick").toDouble());
                }
                return nt::midi::patchTypedNotes(name, before, payload);
            }));
    }
    return true;
}
const bool patchesRegistered = registerNotePatches();
const bool setNotesRegistered = nt::app::registerEdit("midi.setNotes", nt::app::TypedEdit(&nt::midi::setTypedClipNotes));
const bool setControllersRegistered = nt::app::registerEdit("midi.setControllers", nt::app::TypedEdit(&nt::midi::setTypedClipControllers));
const bool setEventsRegistered = nt::app::registerEdit("midi.setEvents", nt::app::TypedEdit(&nt::midi::setTypedClipEvents));

} // namespace
