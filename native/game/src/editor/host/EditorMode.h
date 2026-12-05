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
  // Host mode: the game id, the server and the workspace that holds the assets.
  QString gameId;
  QUrl server;
  QString workspaceId;
};

// A positional path gives file mode. --game-id gives host mode. Both
// together are an error. --server picks the remote backend. Until local mode
// lands (A6), --game-id needs --server. In file mode --server only feeds the
// assistant. Pure function. Unset options are null strings.
nodetool::Result<EditorMode> parseEditorMode(const QStringList &positional, const QString &gameId,
                                             const QString &server, const QString &workspaceId);

} // namespace nodetool::game
