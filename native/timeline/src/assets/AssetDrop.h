#pragma once
#include "model/DocumentEdit.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <optional>

namespace nt::assets {
// The media kind a file name names by its extension: "video", "image", "audio", or empty for
// any other file. A timeline track takes only these three kinds from a file drop.
QString fileMediaKind(const QString& name);
// A MIME type for a file of fileMediaKind, such as "video/mp4", or empty. assetMediaType reads
// it, so a file stands in for its asset while a drag hovers over a track.
QString fileContentType(const QString& name);

// A file of the project Files panel, as its "project-file" drag (ProjectFiles::dragData) names
// it: the project, the path in the folder, and the asset id of the folder that holds it.
struct ProjectFileRef {
    QString projectId;
    QString path;
    QString directoryId;
    QString name() const { return path.section(u'/', -1); }
};
// Decodes the application/x-nodetool-drag text. Empty for another drag type or a field that
// is missing or too long.
std::optional<ProjectFileRef> parseProjectFileDrag(const QString& text);
// The asset of `file` in one page of assets.list for its folder: the row whose workspace_path is
// the file's path, or, for a row without workspace_path, whose name is the file's name. Empty
// when no row matches.
QJsonObject projectFileAsset(const QJsonArray& assets, const ProjectFileRef& file);

// assets.dropAsset and add_media_clip on the typed rows: the asset as a clip, with a linked
// audio clip for a video with sound. A null root: no change. Throws `OpError` for a bar or a
// beat that is not valid.
nt::app::EditResult dropAssetEdit(const nt::schema::Root& root, const QJsonObject& payload);
// Adds (or, when `resetExisting` is true, resets) a linked audio placeholder on an audio track
// for each video clip in `videoClipIds` that has a currentAssetId. Returns a null root when
// nothing changes.
nt::app::EditResult extractLinkedAudioEdit(const nt::schema::Root& root, const QStringList& videoClipIds,
                                           bool resetExisting = false);
QJsonObject settleLinkedAudio(QJsonObject raw, const QJsonObject& payload);
double snapAssetDropMs(const QJsonArray& clips, const QString& trackId, double atMs, double snapMs);
}
