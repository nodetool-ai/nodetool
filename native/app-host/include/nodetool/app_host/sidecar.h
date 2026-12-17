#pragma once

// Starts the provider sidecar (docs/plans/native-apps/sidecar.md, section
// 4.1): `node sidecar.mjs --data-dir <folder> --exit-on-stdin-close` with a
// free loopback port and sidecar.log in the app's local data folder. It starts
// at the first call of a local host that needs it (rule R3), never at the
// open. It stops with stopSidecar() or the application's quit
// (quit_signals.h makes SIGTERM and SIGINT a quit). Its stdin is a pipe whose
// write end only this process holds. The pipe closes when this process ends
// for any reason, a crash or SIGKILL included, and the sidecar then exits by
// itself. Each start makes a new token of 64 hex characters, which stays in
// this process's memory: it goes only into the sidecar's environment and into
// the bearer header of the calls.
//
// The app's backend folder holds sidecar.mjs and the Node binary in
// runtime/node (runtime/node.exe on Windows): Contents/Resources/backend on
// macOS, backend next to the executable on Windows, and
// usr/share/<application name>/backend in a Linux AppImage.
// NT_BUNDLED_BACKEND_DIR names another backend folder for a development run.
//
// The process has one owner per app process: an object parented to the
// QCoreApplication. EndpointResolver (endpoint.h) and the timeline's
// generation transport reach it through these functions.

#include <QProcess>
#include <QString>
#include <QStringList>
#include <QUrl>

#include <functional>
#include <memory>
#include <optional>

class QObject;

namespace nodetool::net {
class Client;
struct Request;
}

namespace nodetool::app {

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
// start wait for that start. `done` runs from the event loop and is dropped
// when `context` is destroyed first. The program is backend/runtime/node with
// backend/sidecar.mjs, or NODETOOL_NODE (else `node` on PATH) with
// NT_SIDECAR_SCRIPT in a development run. NODETOOL_DAEMON_PATH names the
// daemon, else the daemon beside the executable or in ../Helpers.
void requestSidecar(const QString& dataDir, QObject* context, SidecarDone done);

// UI thread only. As requestSidecar, after a call to the endpoint with
// `unreachableToken` could not connect. A sidecar closes its port before its
// process ends, for example when its daemon link gives up, so the process can
// still run. When that endpoint is still the current one, the host asks GET
// /health once: 200 answers with the same endpoint, any other answer stops
// the process and starts a new sidecar.
void requestSidecarAfterFailure(const QString& dataDir, const QString& unreachableToken, QObject* context, SidecarDone done);

// UI thread only. The endpoint of the sidecar of `dataDir` when it runs and
// has answered GET /health, with no start. nullopt otherwise.
std::optional<SidecarEndpoint> readySidecar(const QString& dataDir);

// UI thread only. Stops the sidecar this process started, if any.
void stopSidecar();

// UI thread only. True while the sidecar process of this process runs.
bool sidecarRunning();

// The log file of the sidecar: sidecar.log in the app's local data folder.
QString sidecarLogPath();

// The helpers that the sidecar start shares with the timeline's bundled
// server (native/timeline/src/server/BundledServer.cpp).
namespace backend {

// The app's backend folder, described above.
QString folder();
// runtime/node, or runtime/node.exe on Windows, relative to folder().
QString nodeBinary();
// The app's local data folder, created when missing.
QString appDataDir();
// A free loopback port, or 0.
int freeLoopbackPort();
// Starts `program` in `process`, with both output channels appended to
// `logPath`. Returns false with the reason in `error`. `what` names the
// process in that reason.
bool launch(QProcess& process, const QString& program, const QStringList& arguments,
            const QProcessEnvironment& environment, const QString& workingDirectory, const QString& logPath,
            const QString& what, QString* error);
// GET <url>/health with no redirect and a 2 s limit.
nodetool::net::Request healthRequest(const QUrl& url);
// A client that reaches loopback /health only.
std::unique_ptr<nodetool::net::Client> healthClient();

}  // namespace backend

}  // namespace nodetool::app
