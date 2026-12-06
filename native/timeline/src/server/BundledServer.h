#pragma once

// Starts the NodeTool server that a "with server" package ships inside the
// app (scripts/stage-server.sh). The backend directory holds server.mjs,
// node_modules and the Node binary in runtime/node (runtime/node.exe on
// Windows). It is Contents/Resources/backend on macOS, backend next to the
// executable on Windows, and usr/share/nodetool-timeline/backend in the
// Linux AppImage. NT_BUNDLED_BACKEND_DIR names another backend directory
// for a development run.
//
// The server listens on a free loopback port. Its output goes to server.log
// in the app's local data folder. The process that starts it owns it. Other
// app processes opened from that process (Open timeline, Recent, an imported
// Premiere sequence) inherit its URL and join it: each holds a lock file in
// the folder that NT_BUNDLED_SERVER_USERS names. When the owner quits, it
// first saves, then hides its windows and waits until no other process
// holds a lock, then stops the server. So a window opened from the owner
// keeps its server after the owner's window closes, and the AppImage mount
// that holds the server stays mounted while the server runs.

//
// The provider sidecar (docs/plans/native-apps/sidecar.md, section 4.1) starts
// through the same code: `node sidecar.mjs --data-dir <folder>` with a free
// loopback port, sidecar.log in the same data folder, and an owner set of its
// own (the users folder sidecar-users/<pid>). It starts at the first tier 1
// call of a local timeline (rule R3), or after the open of a local project
// whose daemon holds an unfinished generation (OpenGenerationCheck.h). The
// open never waits for it. It stops with stopBundledServer(), stopSidecar() or
// the application's quit. Each start makes a
// new token of 64 hex characters, which stays in this process's memory: it
// goes only into the sidecar's environment and into the bearer header of the
// calls. So a process that the owner opens does not join the sidecar. It
// starts its own at its first call.

#include <QString>
#include <QStringList>
#include <QUrl>

#include <functional>

class QObject;

namespace nt::server {

// Returns the URL of the started server. Returns an empty URL when the app
// has no bundled backend, when NODETOOL_SERVER_URL is set, or on failure,
// which writes the reason to `error`. A started server sets
// NODETOOL_SERVER_URL, NT_BUNDLED_SERVER_URL and NT_BUNDLED_SERVER_USERS in
// this process's environment, so every app process it starts inherits them.
QUrl startBundledServer(QString* error);

// Stops the server this process started, once no window it opened still
// uses it, and the provider sidecar this process started. Call after the
// last save: the save needs the server.
void stopBundledServer();

// Where the provider sidecar answers, for one start.
struct SidecarEndpoint {
    QUrl url;
    // The bearer token of this start. Never write it to a log or a file.
    QString token;
};

// Called on the UI thread with the endpoint, or with an empty endpoint and
// the reason, which names the log file when the sidecar ran.
using SidecarDone = std::function<void(const SidecarEndpoint& endpoint, const QString& error)>;

// UI thread only. Starts the provider sidecar for the absolute data folder
// `dataDir` (the folder whose daemon serves the local project), unless it
// already runs for that folder, and calls `done` once GET /health answers
// 200. A sidecar of another folder stops first. Calls that arrive during a
// start wait for that start. `done` is dropped when `context` is destroyed
// first. The program is backend/runtime/node with backend/sidecar.mjs, or
// NODETOOL_NODE (else `node` on PATH) with NT_SIDECAR_SCRIPT in a
// development run. NODETOOL_DAEMON_PATH names the daemon, else the daemon
// beside the executable or in ../Helpers.
void requestSidecar(const QString& dataDir, QObject* context, SidecarDone done);

// Stops the sidecar this process started, if any.
void stopSidecar();

// True while the sidecar process of this process runs.
bool sidecarRunning();

// The log file of the sidecar: sidecar.log in the app's local data folder.
QString sidecarLogPath();

// For a process started by the owner of a bundled server: holds this
// process's lock in NT_BUNDLED_SERVER_USERS until the process exits, so the
// owner keeps the server running. Does nothing in any other process.
void joinBundledServer();

// The URL of the bundled server this process started or joined, or empty.
QUrl bundledServerUrl();

// Call right before starting another app process that will use this
// process's bundled server. If this process then quits before the new one
// has joined, the owner waits for it (up to 30 s) instead of stopping the
// server under it.
void noteBundledServerHandoff();

// The program to start for another app window: the AppImage itself when
// the app runs from one, so the new window does not depend on this
// process's AppImage mount, else this executable.
QString appRelaunchProgram();

}  // namespace nt::server
