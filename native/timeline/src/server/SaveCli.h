#pragma once

// The headless save harness (M5b):
//
//   nodetool-timeline --server URL --timeline ID --save
//       [--move-clip CLIP:MS] [--set-clip-field CLIP:KEY=JSON]
//       [--wait-before-save FILE] [--wait-before-write FILE] [--autosave] [--save-report FILE]
//   nodetool-timeline --data-dir DIR --timeline ID --save [the same options]
//
// The second form saves a timeline of the local database through the startup
// factory and the host's documents() (docs/plans/native-apps/daemon.md,
// section 3): in process, or through nodetool-daemon with NODETOOL_DAEMON=1.
// Its JSON also holds `instance`, the editing instance of this process, and on
// a conflict `currentUpdatedAt`, the row's revision read after the refusal. A
// failed open prints `{"error":...,"code":...}` and exits 1.
//
// Loads the timeline, applies each edit as one undo command on a
// TimelineModel, and saves through AutosaveController. --wait-before-save
// prints `{"loaded":...}` and waits until FILE exists (a second client can
// save in between). --autosave waits for the debounced save instead of
// calling it. Prints one JSON line: ok, conflict, updatedAt, unknownFields,
// dirty before and after, the error, and the kept copy. Exit 0 on a save,
// 3 on a conflict, 1 on any other failure.

#include <QString>

#include <functional>
#include <memory>

namespace nt::server {

class TimelineHost;

// What the startup factory gives the local form. `host` null and `retargeted`
// false: the open failed with `error` and `code`. `retargeted`: a NodeTool
// server owns the folder, and argv now names that server (D2).
struct LocalSaveHost {
    std::shared_ptr<TimelineHost> host;
    QString error;
    QString code;
    bool retargeted = false;
};
// Runs on the main thread, after the QCoreApplication exists.
using LocalSaveOpener = std::function<LocalSaveHost()>;

// `openLocal` is called only when the source is a local timeline.
int saveCli(int argc, char** argv, const LocalSaveOpener& openLocal = {});

}  // namespace nt::server
