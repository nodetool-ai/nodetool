#include "PreviewSession.h"

#include <QDir>
#include <QFileInfo>
#include <QSettings>
#include <QUrl>

#include "model/DocumentController.h"

namespace {

constexpr int kMaxRecentProjects = 8;
const QString kRecentKey = QStringLiteral("recentProjects");
const QString kLastProjectKey = QStringLiteral("lastProject");

QString normalizePath(const QString &pathOrUrl) {
    const QUrl url(pathOrUrl);
    const QString path = url.isLocalFile() ? url.toLocalFile() : pathOrUrl;
    // Resolve symlinks so one file never opens under two paths.
    const QFileInfo info(path);
    const QString canonical = info.canonicalFilePath();
    return canonical.isEmpty() ? QDir::cleanPath(info.absoluteFilePath()) : canonical;
}

}  // namespace

PreviewSession::PreviewSession(nt::document_editor::DocumentController &controller, QObject *parent)
    : QObject(parent), m_controller(controller) {
    const QStringList stored = QSettings().value(kRecentKey).toStringList();
    for (const QString &path : stored) {
        if (QFileInfo(path).isDir()) {
            m_recentProjects.append(path);
        }
    }
    connect(&m_files, &nodetool::files::ProjectFiles::openFileRequested, this, [this](const QString &relativePath) {
        const QString absolute = m_files.resolveLocalFile(relativePath);
        if (!absolute.isEmpty() && isEditableFile(absolute)) {
            openFile(absolute);
        }
    });
}

QString PreviewSession::projectName() const {
    return m_projectPath.isEmpty() ? QString() : QFileInfo(m_projectPath).fileName();
}

bool PreviewSession::isEditableFile(const QString &path) {
    const QString suffix = QFileInfo(path).suffix().toLower();
    return suffix == QStringLiteral("md") || suffix == QStringLiteral("markdown") || suffix == QStringLiteral("txt");
}

bool PreviewSession::openProject(const QString &pathOrUrl) {
    const QString path = normalizePath(pathOrUrl);
    if (!QFileInfo(path).isDir()) {
        forgetRecentProject(path);
        return false;
    }
    // The open document stays open across a project switch, so nothing needs saving here.
    if (path != m_projectPath) {
        m_projectPath = path;
        m_files.setLocalFolder(path);
        m_files.setProjectName(projectName());
        emit projectChanged();
    }
    rememberProject(path);
    return true;
}

bool PreviewSession::openFile(const QString &absolutePath) {
    const QString path = normalizePath(absolutePath);
    if (path == m_currentFile) {
        return true;
    }
    if (!saveCurrentIfDirty()) {
        if (m_currentFile.isEmpty()) {
            setError(tr("This document has unsaved changes and no file destination. Use Save As before opening another file."));
            return false;
        }
        const QString detail = m_controller.lastLocalSaveError();
        setError(detail.isEmpty()
                     ? tr("Could not save %1. Your edits are still open.").arg(QFileInfo(m_currentFile).fileName())
                     : tr("Could not save %1: %2").arg(QFileInfo(m_currentFile).fileName(), detail));
        return false;
    }
    if (!m_controller.loadLocalFile(path)) {
        setError(tr("Could not open %1.").arg(QFileInfo(path).fileName()));
        return false;
    }
    setError({});
    m_controller.setDocumentDirectory(QFileInfo(path).absolutePath());
    m_currentFile = path;
    emit currentFileChanged();
    return true;
}

bool PreviewSession::saveAs(
    const QString &format,
    const QString &directory,
    const QString &name,
    bool allowOverwrite,
    bool *overwriteRequired,
    QString *targetPathOut) {
    if (overwriteRequired) {
        *overwriteRequired = false;
    }
    if (targetPathOut) {
        targetPathOut->clear();
    }
    if (format != QLatin1StringView("md") && format != QLatin1StringView("txt")) {
        setError(tr("Format '%1' is not supported for local Save As.").arg(format));
        return false;
    }
    const QString trimmedName = name.trimmed();
    if (trimmedName.isEmpty()) {
        setError(tr("Enter a file name to save."));
        return false;
    }
    const QString ext = QLatin1Char('.') + format;
    const QString fileName =
        trimmedName.endsWith(ext, Qt::CaseInsensitive) ? trimmedName : (trimmedName + ext);
    const QString baseDir =
        !directory.trimmed().isEmpty()
            ? directory.trimmed()
            : (!m_currentFile.isEmpty()
                   ? QFileInfo(m_currentFile).absolutePath()
                   : (!m_projectPath.isEmpty() ? m_projectPath : QDir::currentPath()));
    const QString target = normalizePath(QDir(baseDir).filePath(fileName));
    if (targetPathOut) {
        *targetPathOut = target;
    }

    const QFileInfo targetInfo(target);
    if (targetInfo.exists() && target != m_currentFile && !allowOverwrite) {
        if (overwriteRequired) {
            *overwriteRequired = true;
        }
        setError(tr("%1 already exists. Confirm to replace it.").arg(targetInfo.fileName()));
        return false;
    }

    if (!m_controller.saveLocalFile(target)) {
        const QString detail = m_controller.lastLocalSaveError();
        setError(detail.isEmpty()
                     ? tr("Could not save %1.").arg(targetInfo.fileName())
                     : tr("Could not save %1: %2").arg(targetInfo.fileName(), detail));
        return false;
    }

    setError({});
    const QString canonicalTarget = normalizePath(target);
    if (targetPathOut) {
        *targetPathOut = canonicalTarget;
    }
    if (m_currentFile != canonicalTarget) {
        m_currentFile = canonicalTarget;
        emit currentFileChanged();
    }
    return true;
}

void PreviewSession::forgetRecentProject(const QString &path) {
    if (m_recentProjects.removeAll(path) > 0) {
        QSettings().setValue(kRecentKey, m_recentProjects);
        emit recentProjectsChanged();
    }
}

bool PreviewSession::restoreLastProject() {
    const QString last = QSettings().value(kLastProjectKey).toString();
    return !last.isEmpty() && openProject(last);
}

bool PreviewSession::saveCurrentIfDirty() {
    if (!m_controller.dirty()) {
        return true;
    }
    if (m_currentFile.isEmpty()) {
        return false;
    }
    return m_controller.saveLocalFile(m_currentFile);
}

void PreviewSession::setError(const QString &error) {
    if (error != m_error) {
        m_error = error;
        emit errorChanged();
    }
}

void PreviewSession::rememberProject(const QString &path) {
    m_recentProjects.removeAll(path);
    m_recentProjects.prepend(path);
    while (m_recentProjects.size() > kMaxRecentProjects) {
        m_recentProjects.removeLast();
    }
    QSettings settings;
    settings.setValue(kRecentKey, m_recentProjects);
    settings.setValue(kLastProjectKey, path);
    emit recentProjectsChanged();
}
