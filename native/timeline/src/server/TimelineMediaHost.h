#pragma once

// The MediaStore source that timeline readers acquire media through, with no QML
// dependency. TimelineHostContext.h installs it on a QML engine.

#include <nodetool/media/media.h>
#include <QString>
#include <functional>
#include <memory>

namespace nt::server {

// UI thread only. Returns the MediaStore for the current server, or null when no
// server is connected.
using MediaHostSource = std::function<std::shared_ptr<nodetool::MediaStore>()>;

// Opens a remote MediaStore for the current save target on first use, and opens a
// new one when the target changes. `cacheRoot` is the asset cache folder.
MediaHostSource serverMediaHost(QString cacheRoot);

}  // namespace nt::server
