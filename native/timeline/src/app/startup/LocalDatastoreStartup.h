#pragma once

// Local datastore startup configuration and fail-fast writer.lock host opening.
// Local mode defaults to nodetool-daemon (docs/plans/native-apps/daemon.md,
// section 3): an interactive launch with no server configured connects to the
// daemon without spawning a Node.js BundledServer process. Setting
// NODETOOL_DAEMON=0 opts out to in-process Datastore mode (with --local-datastore
// / --data-dir / --local-db / NODETOOL_LOCAL_DATASTORE=1) or bundled server mode.

#include "server/TimelineHost.h"

#include <nodetool/core/result.h>

#include <QString>
#include <QUrl>

#include <memory>
#include <string>

namespace nt::app {

// Immutable configuration resolved from CLI arguments and environment.
struct LocalDatastoreConfig {
    bool enabled = false;
    // True when neither a server flag nor NODETOOL_SERVER_URL nor NODETOOL_DAEMON=0
    // was set, so an interactive launch with no fixture source opens the daemon.
    bool defaultToDaemon = false;
    QString dataDir;
    QString database;
    QString writeModuleDir;
    QString readModuleDir;
    QString userId;
    // `--timeline ID` with no server on the command line: a timeline of the
    // local database. argv then holds `timelineLabel` as the positional source.
    QString timelineId;
    // `local://timeline/<id>`, or the server label after continueOnOwningServer.
    // argv points into this buffer, so the object stays in place and the text
    // only changes inside the reserved capacity.
    std::string timelineLabel;
};

// Result of opening the local datastore host at startup.
struct LocalDatastoreOpenResult {
    std::shared_ptr<nt::server::TimelineHost> host;
    bool writerLocked = false;
    QString error;
    // The failure with its code and subject (daemon.md D2). Meaningful when host is null.
    nodetool::Error failure;
    // Errc::ServerOwnsFolder with a published address: the server, and the
    // instance id its writer.lock record names.
    QUrl serverUrl;
    QString serverInstance;
};

// The name of an open failure for stderr and the save report, such as `busy`
// or `server_owns_folder`.
QString localOpenErrorCode(const nodetool::Error& error);

// Strips --local-datastore, --data-dir, --local-db, --write-module-dir, and
// --read-module-dir from argv before QCommandLineParser runs, and reads
// NODETOOL_LOCAL_DATASTORE / NODETOOL_DAEMON / NODETOOL_DATA_DIR /
// NODETOOL_*_MODULE_DIR defaults. Runs before takeServerArgs: when the command
// line names no server, it also takes `--timeline ID` and puts
// `local://timeline/ID` into argv as the positional source. Without a server
// flag, NODETOOL_SERVER_URL, or NODETOOL_DAEMON=0, `defaultToDaemon` is set so
// interactive startup and `--timeline ID` use nodetool-daemon by default.
// Returns 0 on success or 2 on usage error. `out` must outlive argv.
int takeLocalDatastoreArgs(int& argc, char** argv, LocalDatastoreConfig& out);

// Opens TimelineHost in Local Datastore mode with fail-fast writer.lock
// enforcement. Does not spawn or require BundledServer. Blocks for the
// daemon's start in daemon mode (up to 10 s).
LocalDatastoreOpenResult openLocalDatastoreHost(const LocalDatastoreConfig& config);

// A NodeTool server owns the folder and publishes its address (D2): turns a
// local timeline source into that server's label in place in argv, or configures
// NODETOOL_SERVER_URL for the interactive Timelines list when no timeline ID
// was given, and pins saves to the lock holder's instance
// (NODETOOL_TIMELINE_EXPECT_INSTANCE). False when `result` is another failure.
// Call before any thread reads the environment.
bool continueOnOwningServer(LocalDatastoreConfig& config, const LocalDatastoreOpenResult& result);

}  // namespace nt::app
