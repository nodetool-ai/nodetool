#pragma once
#include "edit/ClipOps.h"
#include "model/DocumentEdit.h"
#include <QJsonArray>
#include <QMap>

namespace nt::edit::clipboard {
int copyClipsToClipboard(const ClipList &clips);
bool hasClipboardClips();
QJsonArray clipboardSnapshot();
int clipboardClipCount();
std::optional<QJsonObject> firstClipboardClip();
void clearClipClipboard();
ClipList buildPastedClips(const QJsonArray &tracks, double atMs,
                          const std::optional<IdSet> &targetedTrackIds = std::nullopt);
ClipList cloneClips(const ClipList &clips);
ClipList cloneClipsToTrack(const ClipList &clips, const QString &trackId);
QJsonObject makeClip(const QJsonObject &overrides);

QStringList pasteAttributeGroups();
bool attributeGroupApplies(const QString &group, const QJsonObject &target);
using AttributePatch = QMap<QString, QJsonValue>;
AttributePatch attributePatch(const QJsonObject &source, const QJsonObject &target, const IdSet &groups);
struct TrackBounds {
    QString trackId;
    double top = 0;
    double bottom = 0;
};
QStringList marqueeSelection(const ClipList &clips, const std::vector<TrackBounds> &rows, double startMs, double endMs,
                             double top, double bottom, const QStringList &baseSelection = {});
// The clipboard edits on the typed rows: copy, cut, paste, pasteInsert, the
// paste attributes pair, the three duplicates and altDragCopy. The clipboard
// holds clip JSON: that is the boundary. A null root: no change.
nt::app::EditResult applyClipboardEditTyped(const QString &name, const nt::schema::Root &root, const QJsonObject &payload);
} // namespace nt::edit::clipboard
