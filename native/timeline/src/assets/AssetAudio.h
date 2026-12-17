#pragma once

#include <nodetool/app_host/assets.h>
#include <nodetool/media/media.h>

#include <QJsonObject>

#include <stop_token>

namespace nt::assets {
// Blocking media acquisition through MediaStore, decode, and import through Assets.
// Runs on a worker thread.
QJsonObject extractLinkedAudio(nodetool::MediaStore& media, nodetool::app::Assets& assets,
                               const QJsonObject& video, std::stop_token stop = {});
}  // namespace nt::assets
