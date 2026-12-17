#pragma once

#include "model/TimelineTypes.h"
#include <nodetool/media/media.h>
#include <QJsonObject>

namespace nt::server {
QString mediaErrorCode(nodetool::Errc code);
// Shares a MediaStore whose last release shuts it down on a thread of its own.
std::shared_ptr<nodetool::MediaStore> shareMediaStore(std::unique_ptr<nodetool::MediaStore> store);
// Immutable plan. MediaStore and load result can finish independently of an adopted model.
std::shared_ptr<const TimelineMedia> timelineMedia(
    std::shared_ptr<nodetool::MediaStore> media, std::vector<Clip> clips,
    QJsonObject report, std::function<bool()> signedOut = {});
} // namespace nt::server
