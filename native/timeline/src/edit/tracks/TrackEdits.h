#pragma once
#include "model/DocumentEdit.h"

#include <QJsonObject>

namespace nt::tracks {
// The track edits on the typed rows. A null root: no change.
nt::app::EditResult addTrackEdit(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult insertTrackEdit(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult duplicateTrackEdit(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult removeTrackEdit(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult reorderTracksEdit(const nt::schema::Root& root, const QJsonObject& payload);
nt::app::EditResult addTextOnTopEdit(const nt::schema::Root& root, const QJsonObject& payload);
// The JSON port of patchTrack. It stays for the comparison test of
// typed-document.md step 3.3 until step 3.5 deletes the JSON edits.
QJsonObject patchTrackJson(QJsonObject doc, const QJsonObject& payload, const QString& field);
// setTrackName, setTrackHeight, setTrackVisible, setTrackLocked, setTrackMuted
// and setTrackSolo: sets `field` of each track whose id is `trackId` to the
// payload value, with the JSON result of patchTrackJson. A value with a wrong
// JSON type, and a missing value, go to `extras` as fromJson puts them (D2).
nt::app::EditResult patchTrack(const nt::schema::Root& root, const QJsonObject& payload, const QString& field);
}
