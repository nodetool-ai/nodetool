#include "app/EditRegistry.h"
#include "edit/tracks/TrackEdits.h"

namespace {
const bool add = nt::app::registerEdit("addTrack", nt::tracks::addTrackEdit);
const bool insert = nt::app::registerEdit("insertTrack", nt::tracks::insertTrackEdit);
const bool duplicate = nt::app::registerEdit("duplicateTrack", nt::tracks::duplicateTrackEdit);
const bool remove = nt::app::registerEdit("removeTrack", nt::tracks::removeTrackEdit);
const bool addText = nt::app::registerEdit("addTextOnTop", nt::tracks::addTextOnTopEdit);
const bool reorder = nt::app::registerEdit("reorderTracks", nt::tracks::reorderTracksEdit);
const bool patches = [] {
    for (const auto& field : {"name", "heightPx", "visible", "locked", "muted", "solo"}) {
        const auto name = QString::fromLatin1(field);
        const auto suffix = name == "heightPx" ? QStringLiteral("Height") : name.first(1).toUpper() + name.sliced(1);
        nt::app::registerEdit("setTrack" + suffix, [name](const nt::schema::Root& root, const QJsonObject& payload) {
            return nt::tracks::patchTrack(root, payload, name);
        });
    }
    return true;
}();
}
