#include "editor/host/EditorMode.h"
#include <QtGlobal>

namespace nodetool::game {

nodetool::Result<EditorMode> parseEditorMode(const QStringList &positional, const QString &gameId,
                                             const QString &server) {
  using nodetool::Errc;
  if (positional.size() > 1) {
    return nodetool::Error{Errc::Invalid, "Give one game document path", {}};
  }
  const bool hostRequested = !gameId.isNull();
  if (hostRequested && !positional.isEmpty()) {
    return nodetool::Error{Errc::Invalid, "Give a document path or --game-id, not both", {}};
  }
  if (!hostRequested) {
    EditorMode mode;
    if (!positional.isEmpty()) {
      mode.kind = EditorMode::Kind::File;
      mode.path = positional.first();
    }
    return mode;
  }
  EditorMode mode;
  mode.kind = EditorMode::Kind::Host;
  mode.gameId = gameId.trimmed();
  if (mode.gameId.isEmpty()) {
    return nodetool::Error{Errc::Invalid, "--game-id needs a game id", {}};
  }
  if (server.isNull()) {
    return nodetool::Error{Errc::Unsupported, "--game-id needs --server. Local mode is not available yet", {}};
  }
  mode.server = QUrl(server.trimmed(), QUrl::StrictMode);
  if (!mode.server.isValid() || mode.server.host().isEmpty() ||
      (mode.server.scheme() != QLatin1String("http") && mode.server.scheme() != QLatin1String("https"))) {
    return nodetool::Error{Errc::Invalid, "--server needs an http or https URL", server.toStdString()};
  }
  return mode;
}

SessionOptions readSessionOptions(const QString &serverFlag) {
  SessionOptions options;
  QString server = serverFlag.trimmed();
  if (server.isEmpty()) {
    server = qEnvironmentVariable("NODETOOL_SERVER_URL").trimmed();
  }
  if (server.isEmpty()) {
    server = QStringLiteral("http://127.0.0.1:7777");
  }
  options.server = QUrl(server);
  options.token = qEnvironmentVariable("NODETOOL_TOKEN");
  return options;
}

} // namespace nodetool::game
