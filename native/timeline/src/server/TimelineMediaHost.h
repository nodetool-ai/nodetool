#pragma once

// The Host source that timeline readers acquire media through, with no QML
// dependency. TimelineHostContext.h installs it on a QML engine.

#include <nodetool/host/host.h>
#include <QString>
#include <functional>
#include <memory>

namespace nt::server {

// UI thread only. Returns the Host for the current server, or null when no
// server is connected.
using MediaHostSource = std::function<std::shared_ptr<nodetool::host::Host>()>;

// Opens a server Host for the current save target on first use, and opens a
// new one when the target changes. `cacheRoot` is the asset cache folder.
MediaHostSource serverMediaHost(QString cacheRoot);

}  // namespace nt::server
