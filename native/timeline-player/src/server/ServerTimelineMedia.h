#pragma once

#include "model/TimelineTypes.h"
#include <nodetool/host/host.h>
#include <QJsonObject>

namespace nt::server {
QString mediaErrorCode(nodetool::host::Errc code);
// Shares a Host whose last release shuts it down on a thread of its own (section 6.4).
std::shared_ptr<nodetool::host::Host> shareHost(std::unique_ptr<nodetool::host::Host> host);
// Immutable plan. Host and load result can finish independently of an adopted model.
std::shared_ptr<const TimelineMedia> timelineMedia(
    std::shared_ptr<nodetool::host::Host> host, std::vector<Clip> clips,
    QJsonObject report, std::function<bool()> signedOut = {});
} // namespace nt::server
