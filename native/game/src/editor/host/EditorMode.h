#pragma once
#include <QString>
#include <QStringList>
#include <QUrl>
#include <chrono>
#include <filesystem>
#include <nodetool/core/result.h>

namespace nodetool::game {

// How main opens the editor (game-editor-migration A4g). Immutable value.
struct EditorMode {
  enum class Kind { Empty, File, Host };
  Kind kind = Kind::Empty;
  // File mode: the document path.
  QString path;
  // Host mode: the game id and the --server value. An empty server leaves
  // the backend to the startup probe (A6b): a live server gives remote mode,
  // no server gives local mode.
  QString gameId;
  QUrl server;
};

// A positional path gives file mode. --game-id gives host mode. Both
// together are an error. --server picks the remote backend and skips the
// probe. In file mode --server only feeds the assistant. Pure function.
// Unset options are null strings.
nodetool::Result<EditorMode> parseEditorMode(const QStringList &positional, const QString &gameId,
                                             const QString &server);

// The server and the token that the remote host and the file-mode assistant
// use (game-editor-migration A5a). main reads them once, here, and passes the
// value on. Immutable value.
struct SessionOptions {
  // --server, else NODETOOL_SERVER_URL, else http://127.0.0.1:7777.
  QUrl server;
  // NODETOOL_TOKEN. Empty when unset.
  QString token;
};

// Reads NODETOOL_SERVER_URL and NODETOOL_TOKEN. `serverFlag` is the --server
// value, null when unset. The only reader of these variables in the editor.
SessionOptions readSessionOptions(const QString &serverFlag);

// The startup probe of A6b: true when `server` answers GET /health with a 2xx
// status within `timeout`. An https URL is probed over TLS, and is false
// when this Qt build has no TLS backend (probeSupported tells). Blocks: call off the UI thread. main probes
// SessionOptions::server, so NODETOOL_SERVER_URL moves the probe off
// http://127.0.0.1:7777, for tests.
bool probeServer(const QUrl &server, std::chrono::milliseconds timeout);
inline constexpr std::chrono::milliseconds kServerProbeTimeout{750};
// False for an https URL when this Qt build has no TLS backend.
bool probeSupported(const QUrl &server);

// The NodeTool data folder that local mode opens: `dataDirFlag` (--data-dir)
// when set, else %APPDATA%/nodetool on Windows and
// $XDG_DATA_HOME/nodetool (fallback ~/.local/share/nodetool) elsewhere, as
// the server's getNodetoolDataDir. Reads the environment only.
std::filesystem::path localDataDir(const QString &dataDirFlag);

} // namespace nodetool::game
