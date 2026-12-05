#include "editor/host/EditorMode.h"
#include <QDeadlineTimer>
#include <QDir>
#include <QTcpSocket>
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
    // The startup probe picks remote or local mode.
    return mode;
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

bool probeServer(const QUrl &server, std::chrono::milliseconds timeout) {
  if (!server.isValid() || server.host().isEmpty() || server.scheme() != QLatin1String("http")) {
    // An https server is never the local one. It needs --server.
    return false;
  }
  QDeadlineTimer deadline(timeout);
  QTcpSocket socket;
  socket.connectToHost(server.host(), static_cast<quint16>(server.port(80)));
  if (!socket.waitForConnected(static_cast<int>(deadline.remainingTime()))) {
    return false;
  }
  QString path = server.path();
  while (path.endsWith(QLatin1Char('/'))) {
    path.chop(1);
  }
  const QByteArray request = "GET " + (path + QStringLiteral("/health")).toUtf8() + " HTTP/1.1\r\nHost: " +
                             server.authority().toUtf8() + "\r\nConnection: close\r\n\r\n";
  socket.write(request);
  if (!socket.waitForBytesWritten(static_cast<int>(deadline.remainingTime()))) {
    return false;
  }
  QByteArray status;
  while (!status.contains('\n')) {
    if (deadline.hasExpired() || !socket.waitForReadyRead(static_cast<int>(deadline.remainingTime()))) {
      return false;
    }
    status += socket.read(256);
  }
  // HTTP/1.1 200 OK
  const QList<QByteArray> parts = status.left(status.indexOf('\n')).trimmed().split(' ');
  return parts.size() >= 2 && parts[0].startsWith("HTTP/") && parts[1].size() == 3 && parts[1].startsWith('2');
}

std::filesystem::path localDataDir(const QString &dataDirFlag) {
  QString dir = dataDirFlag.trimmed();
  if (dir.isEmpty()) {
#ifdef Q_OS_WIN
    QString base = qEnvironmentVariable("APPDATA");
    if (base.isEmpty()) {
      base = QDir::home().filePath(QStringLiteral("AppData/Roaming"));
    }
#else
    QString base = qEnvironmentVariable("XDG_DATA_HOME");
    if (base.isEmpty()) {
      base = QDir::home().filePath(QStringLiteral(".local/share"));
    }
#endif
    dir = QDir(base).filePath(QStringLiteral("nodetool"));
  }
  return std::filesystem::path(QDir::cleanPath(QDir(dir).absolutePath()).toStdU16String());
}

} // namespace nodetool::game
