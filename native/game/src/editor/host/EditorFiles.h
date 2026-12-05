#pragma once
#include <QByteArray>
#include <QString>
#include <QStringList>
#include <nodetool/core/result.h>
#include <string>

// The path and file helpers of the editor outside the stores and the asset
// stage. They live under src/editor/host, the one editor folder that
// check_editor_io.py lets name QDir and QFile. Free functions with no state.

namespace nodetool::game {

// `rawPath` made absolute against `documentDirPath` when relative, then
// cleaned. Empty for an empty path. Pure path arithmetic, no file access.
QString resolveLocalAssetPath(const std::string &rawPath, const QString &documentDirPath);

// `name` inside `directory`. Pure path arithmetic.
QString joinPath(const QString &directory, const QString &name);

// Where the external game player may sit beside the editor in `appDir`, in
// search order. Pure path arithmetic.
QStringList externalPlayerCandidates(const QString &appDir);

// Writes `bytes` to a new file .nodetool-play-<id>.json in `directory`,
// which it creates when missing. An empty `directory` is the temporary folder. Returns the file path. Blocks on a small
// local write, on the calling thread.
nodetool::Result<QString> writeExternalPlayerDocument(const QString &directory, const QByteArray &bytes);

// Removes the file at `path`. Does nothing for an empty path.
void removeFile(const QString &path);

// The host-mode session folder of this process in the temporary folder.
// Pure path arithmetic.
QString editorSessionDirectory(qint64 pid);

// Creates `path` and its parents. False when that fails.
bool makePath(const QString &path);

// Removes `path` and everything in it. Blocks: call off the UI thread.
bool removeDirectory(const QString &path);

} // namespace nodetool::game
