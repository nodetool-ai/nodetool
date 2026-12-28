// Project and file session for the standalone document editor preview.
// A project is a local folder. The session owns the folder tree model, a list of
// recent projects, and which Markdown file the DocumentController edits.
// Thread affinity: UI thread only.
#pragma once

#include <QObject>
#include <QString>
#include <QStringList>

#include "ProjectFiles.h"

namespace nt::document_editor {
class DocumentController;
}

class PreviewSession : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString projectPath READ projectPath NOTIFY projectChanged)
    Q_PROPERTY(QString projectName READ projectName NOTIFY projectChanged)
    Q_PROPERTY(QStringList recentProjects READ recentProjects NOTIFY recentProjectsChanged)
    Q_PROPERTY(QString currentFile READ currentFile NOTIFY currentFileChanged)
    Q_PROPERTY(QString error READ error NOTIFY errorChanged)
    Q_PROPERTY(nodetool::files::ProjectFiles *files READ files CONSTANT)

public:
    // `controller` is borrowed and must outlive the session.
    explicit PreviewSession(nt::document_editor::DocumentController &controller, QObject *parent = nullptr);

    QString projectPath() const { return m_projectPath; }
    QString projectName() const;
    QStringList recentProjects() const { return m_recentProjects; }
    QString currentFile() const { return m_currentFile; }
    QString error() const { return m_error; }
    nodetool::files::ProjectFiles *files() { return &m_files; }

    // Accepts a local path or a file:// URL. Returns false when it is not a folder.
    Q_INVOKABLE bool openProject(const QString &pathOrUrl);
    // Accepts an absolute path. Saves the current file first when it has edits, and
    // keeps it open when that save fails, so no edit is lost.
    Q_INVOKABLE bool openFile(const QString &absolutePath);
    // Writes the open document atomically to a destination file, updates
    // `currentFile` and controller identity on success, and requires explicit
    // confirmation (`allowOverwrite`) before replacing a different existing file.
    Q_INVOKABLE bool saveAs(
        const QString &format,
        const QString &directory,
        const QString &name,
        bool allowOverwrite = false,
        bool *overwriteRequired = nullptr,
        QString *targetPathOut = nullptr);
    Q_INVOKABLE void forgetRecentProject(const QString &path);
    // Reopens the last project. Returns false when there is none or it is gone.
    bool restoreLastProject();

    static bool isEditableFile(const QString &path);

signals:
    void projectChanged();
    void recentProjectsChanged();
    void currentFileChanged();
    void errorChanged();

private:
    // False when the current file has edits and could not be written.
    bool saveCurrentIfDirty();
    void setError(const QString &error);
    void rememberProject(const QString &path);

    nt::document_editor::DocumentController &m_controller;
    nodetool::files::ProjectFiles m_files;
    QString m_projectPath;
    QString m_currentFile;
    QStringList m_recentProjects;
    QString m_error;
};
