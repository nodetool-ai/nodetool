#pragma once

// Local datastore startup configuration and fail-fast writer.lock host opening.
// When local datastore mode is active (--local-datastore / --local-db /
// NODETOOL_LOCAL_DATASTORE=1), the app opens nodetool::datastore::Datastore
// directly with single-app writer.lock exclusion and does not require a
// Node.js BundledServer process.

#include "server/TimelineHost.h"

#include <QString>

#include <memory>

namespace nt::app {

// Immutable configuration resolved from CLI arguments and environment.
struct LocalDatastoreConfig {
    bool enabled = false;
    QString dataDir;
    QString database;
    QString writeModuleDir;
    QString readModuleDir;
    QString userId;
};

// Result of opening the local datastore host at startup.
struct LocalDatastoreOpenResult {
    std::shared_ptr<nt::server::TimelineHost> host;
    bool writerLocked = false;
    QString error;
};

// Strips --local-datastore, --data-dir, --local-db, --write-module-dir, and
// --read-module-dir from argv before QCommandLineParser runs, and reads
// NODETOOL_LOCAL_DATASTORE / NODETOOL_DATA_DIR / NODETOOL_*_MODULE_DIR
// defaults. Returns 0 on success or 2 on usage error.
int takeLocalDatastoreArgs(int& argc, char** argv, LocalDatastoreConfig& out);

// Opens TimelineHost in Local Datastore mode with fail-fast writer.lock
// enforcement. Does not spawn or require BundledServer.
LocalDatastoreOpenResult openLocalDatastoreHost(const LocalDatastoreConfig& config);

}  // namespace nt::app
