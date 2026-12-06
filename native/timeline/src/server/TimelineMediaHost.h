#pragma once

// The MediaStore source and active TimelineHost lookup that timeline readers
// acquire media through, with no QML dependency. TimelineHostContext.h installs
// them on a QML engine.

#include <nodetool/media/media.h>
#include <QString>
#include <functional>
#include <memory>

namespace nt::server {

class TimelineHost;
struct SaveTarget;

// Returns true iff `host` is local OR is a remote host matching `target`'s (server, token, expectedInstance).
bool matchesTarget(const TimelineHost& host, const SaveTarget& target);

// UI thread only. Returns the MediaStore for the active host (Local Datastore
// or Remote ServerSession), or null when no host is connected.
using MediaHostSource = std::function<std::shared_ptr<nodetool::MediaStore>()>;

// Returns a MediaHostSource backed directly by `host`'s MediaStore.
MediaHostSource mediaHostFor(std::shared_ptr<TimelineHost> host);

// Returns a MediaHostSource that uses the active TimelineHost (Local or Remote)
// when installed, or opens a shared remote TimelineHost for the current save
// target on first use and reopens when the target changes. `cacheRoot` is the
// asset cache folder.
MediaHostSource serverMediaHost(QString cacheRoot);

// Installs, reads, or clears the active process-level TimelineHost on
// QCoreApplication (UI thread only; no static mutable globals).
void setActiveTimelineHost(std::shared_ptr<TimelineHost> host);
std::shared_ptr<TimelineHost> activeTimelineHost();
void clearActiveTimelineHost();

}  // namespace nt::server
