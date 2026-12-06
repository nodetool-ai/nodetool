#pragma once

#include "server/SessionRpc.h"

#include <nodetool/media/media.h>

#include <QJsonObject>

#include <stop_token>

namespace nt::assets {
// Blocking media acquisition through MediaStore, decode, and upload.
// Runs on a worker thread.
QJsonObject extractLinkedAudio(nodetool::MediaStore& media, nt::server::SessionRpcClient& client,
                               const QJsonObject& video, std::stop_token stop = {});
QJsonObject extractLinkedAudio(nt::server::SessionRpcClient& client, const QJsonObject& video);
}  // namespace nt::assets
