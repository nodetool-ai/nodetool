#pragma once
#include "model/DocumentEdit.h"

#include <QJsonObject>

namespace nt::tracks {
QJsonObject addTrack(QJsonObject doc, const QJsonObject& payload);
QJsonObject insertTrack(QJsonObject doc, const QJsonObject& payload);
QJsonObject duplicateTrack(QJsonObject doc, const QJsonObject& payload);
QJsonObject removeTrack(QJsonObject doc, const QJsonObject& payload);
QJsonObject reorderTracks(QJsonObject doc, const QJsonObject& payload);
QJsonObject addTextOnTop(QJsonObject doc, const QJsonObject& payload);
// The JSON port of patchTrack. It stays for the comparison test of
// typed-document.md step 3.3 until step 3.5 deletes the JSON edits.
QJsonObject patchTrackJson(QJsonObject doc, const QJsonObject& payload, const QString& field);
// setTrackName, setTrackHeight, setTrackVisible, setTrackLocked, setTrackMuted
// and setTrackSolo: sets `field` of each track whose id is `trackId` to the
// payload value, with the JSON result of patchTrackJson. A value with a wrong
// JSON type, and a missing value, go to `extras` as fromJson puts them (D2).
nt::app::EditResult patchTrack(const nt::schema::Root& root, const QJsonObject& payload, const QString& field);
}
