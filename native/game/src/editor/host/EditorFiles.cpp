#include "editor/host/EditorFiles.h"
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QUuid>

namespace nodetool::game {

QString resolveLocalAssetPath(const std::string &rawPath, const QString &documentDirPath) {
  if (rawPath.empty()) {
    return {};
  }
  const QString qpath = QString::fromStdString(rawPath);
  const QFileInfo info(qpath);
  if (info.isRelative() && !documentDirPath.isEmpty()) {
    return QDir::cleanPath(QDir(documentDirPath).absoluteFilePath(qpath));
  }
  return QDir::cleanPath(info.absoluteFilePath());
}

QString joinPath(const QString &directory, const QString &name) { return QDir(directory).filePath(name); }

QStringList externalPlayerCandidates(const QString &appDir) {
  if (appDir.isEmpty()) {
    return {};
  }
  const QDir base(appDir);
  QStringList candidates;
#ifdef Q_OS_WIN
  candidates << base.filePath(QStringLiteral("game-player.exe")) << base.filePath(QStringLiteral("game-player"));
#elif defined(Q_OS_MACOS)
  candidates << base.filePath(QStringLiteral("game-player"))
             << base.filePath(QStringLiteral("game-player.app/Contents/MacOS/game-player"))
             << base.filePath(QStringLiteral("../../../game-player"))
             << base.filePath(QStringLiteral("../../../game-player.app/Contents/MacOS/game-player"));
#else
  candidates << base.filePath(QStringLiteral("game-player"));
#endif
  return candidates;
}

nodetool::Result<QString> writeExternalPlayerDocument(const QString &folder, const QByteArray &bytes) {
  const QString directory = folder.isEmpty() ? QDir::tempPath() : folder;
  if (!QDir().mkpath(directory)) {
    return nodetool::Error{nodetool::Errc::Internal, "Cannot create the external player folder", {}};
  }
  const QString shortId = QUuid::createUuid().toString(QUuid::Id128).left(12);
  const QString path = QDir(directory).filePath(QStringLiteral(".nodetool-play-%1.json").arg(shortId));
  // A fresh, unique file that the child reads after this returns.
  QFile file(path);
  if (!file.open(QIODevice::WriteOnly | QIODevice::NewOnly)) {
    return nodetool::Error{nodetool::Errc::Internal, "Cannot write the external player document", {}};
  }
  // A short write only shows at flush or close. The child must not read a
  // truncated document.
  const bool written = file.write(bytes) == bytes.size() && file.flush();
  file.close();
  if (!written || file.error() != QFileDevice::NoError) {
    file.remove();
    return nodetool::Error{nodetool::Errc::Internal, "Cannot write the external player document", {}};
  }
  return path;
}

void removeFile(const QString &path) {
  if (!path.isEmpty()) {
    QFile::remove(path);
  }
}

QString editorSessionDirectory(qint64 pid) {
  return QDir(QDir::tempPath()).filePath(QStringLiteral("nodetool-game-editor-%1").arg(pid));
}

bool makePath(const QString &path) { return QDir().mkpath(path); }

bool removeDirectory(const QString &path) { return QDir(path).removeRecursively(); }

} // namespace nodetool::game
