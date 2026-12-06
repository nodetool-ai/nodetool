#pragma once

// Local datastore startup configuration and fail-fast writer.lock host opening.
// When local datastore mode is active (--local-datastore / --data-dir /
// --local-db / NODETOOL_LOCAL_DATASTORE=1 / NODETOOL_DAEMON=1), the app needs
// no Node.js BundledServer process. With NODETOOL_DAEMON=1 nodetool-daemon
// owns the database and this app is one of its clients
// (docs/plans/native-apps/daemon.md, section 3). Otherwise the app opens
// nodetool::datastore::Datastore itself with single-app writer.lock exclusion.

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
// `local://timeline/ID` into argv as the positional source. NODETOOL_DAEMON=1
// enables local mode only when the command line names no server. Returns 0 on
// success or 2 on usage error. `out` must outlive argv.
int takeLocalDatastoreArgs(int& argc, char** argv, LocalDatastoreConfig& out);

// Opens TimelineHost in Local Datastore mode with fail-fast writer.lock
// enforcement. Does not spawn or require BundledServer. Blocks for the
// daemon's start in daemon mode (up to 10 s).
LocalDatastoreOpenResult openLocalDatastoreHost(const LocalDatastoreConfig& config);

// A NodeTool server owns the folder and publishes its address (D2): turns the
// local timeline source into that server's label, in place in argv, and pins
// saves to the lock holder's instance (NODETOOL_TIMELINE_EXPECT_INSTANCE). The
// normal server open then runs. False when `result` is another failure or the
// command line names no timeline. Call before any thread reads the environment.
bool continueOnOwningServer(LocalDatastoreConfig& config, const LocalDatastoreOpenResult& result);

}  // namespace nt::app
