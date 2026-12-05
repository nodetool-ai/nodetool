#pragma once
#include <QString>
#include <QStringList>
#include <QUrl>
#include <nodetool/core/result.h>

namespace nodetool::game {

// How main opens the editor (game-editor-migration A4g). Immutable value.
struct EditorMode {
  enum class Kind { Empty, File, Host };
  Kind kind = Kind::Empty;
  // File mode: the document path.
  QString path;
  // Host mode: the game id and the server.
  QString gameId;
  QUrl server;
};

// A positional path gives file mode. --game-id gives host mode. Both
// together are an error. --server picks the remote backend. Until local mode
// lands (A6), --game-id needs --server. In file mode --server only feeds the
// assistant. Pure function. Unset options are null strings.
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

} // namespace nodetool::game
