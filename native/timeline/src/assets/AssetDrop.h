#pragma once
#include "model/DocumentEdit.h"

#include <QJsonObject>

namespace nt::assets {
// assets.dropAsset and add_media_clip on the typed rows: the asset as a clip, with a linked
// audio clip for a video with sound. A null root: no change. Throws `OpError` for a bar or a
// beat that is not valid.
nt::app::EditResult dropAssetEdit(const nt::schema::Root& root, const QJsonObject& payload);
QJsonObject settleLinkedAudio(QJsonObject raw, const QJsonObject& payload);
double snapAssetDropMs(const QJsonArray& clips, const QString& trackId, double atMs, double snapMs);
}
