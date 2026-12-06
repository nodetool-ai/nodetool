#pragma once

// The Files dock's tree for the timeline: a NodeTool.Files ProjectFiles that
// follows the open timeline's project folder (ProjectFolderState) and the
// autosave socket's `workspacefile` pushes. It talks to the server the
// timeline was opened from, with that server's token. It gives the
// ProjectFiles a Backend over its own QNetworkAccessManager, so credentials
// stay in this object's functions.
//
// UI thread only. It owns m_files and m_network by value, with the replies
// of m_network as its children; m_network is destroyed first. It owns m_files and at most one LookupWorker
// QThread at a time while resolving a clicked .timeline.json file via
// projects.documentByFile. The destructor interrupts and waits on any running
// lookup worker. The folder, autosave controller, and session belong to the
// editor/app, so they are held as QPointer and their connections end in the
// destructor.

#include "ProjectFiles.h"

#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QObject>
#include <QPointer>
#include <QThread>
#include <QUrl>
#include <QVariantMap>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>

#include "server/projectfolder/ProjectFolderState.h"

namespace nt::server {
class TimelineSession;
}
namespace nodetool {
class MediaStore;
}
class AssetBrowser;
class TimelineModel;

class TimelineProjectFiles : public QObject {
    Q_OBJECT
    QML_ELEMENT
    // The nodetool::files::ProjectFiles that FilesPanel.qml takes.
    Q_PROPERTY(QObject* files READ files CONSTANT)
    Q_PROPERTY(ProjectFolderState* folder READ folder WRITE setFolder NOTIFY folderChanged)
    // The AutosaveController of the open server timeline, or null.
    Q_PROPERTY(QObject* autosave READ autosave WRITE setAutosave NOTIFY autosaveChanged)
    // The active window's TimelineSession for opening timeline files in place.
    Q_PROPERTY(QObject* session READ session WRITE setSession NOTIFY sessionChanged)
    Q_PROPERTY(bool opening READ opening NOTIFY openStateChanged)
    Q_PROPERTY(QString openError READ openError NOTIFY openStateChanged)
public:
    explicit TimelineProjectFiles(QObject* parent = nullptr);
    ~TimelineProjectFiles() override;

    QObject* files() { return &m_files; }
    nodetool::files::ProjectFiles& model() { return m_files; }
    ProjectFolderState* folder() const { return m_folder; }
    void setFolder(ProjectFolderState* folder);
    QObject* autosave() const { return m_autosave; }
    void setAutosave(QObject* autosave);
    QObject* session() const;
    void setSession(QObject* session);
    bool opening() const { return !m_lookup.isNull() || m_awaitingSwitch; }
    QString openError() const { return m_openError; }
    Q_INVOKABLE void clearOpenError();
    // Retries folder resolution when the project folder could not be loaded,
    // or refreshes the file listing otherwise.
    Q_INVOKABLE void retry();

signals:
    void folderChanged();
    void autosaveChanged();
    void sessionChanged();
    void openStateChanged();

private:
    class LookupWorker : public QThread {
    public:
        LookupWorker(QUrl server, QString token, QString expectedInstance, QString projectId, QString path,
                     QObject* parent)
            : QThread(parent),
              m_server(std::move(server)),
              m_token(std::move(token)),
              m_expectedInstance(std::move(expectedInstance)),
              m_projectId(std::move(projectId)),
              m_path(std::move(path)) {}
        QString timelineId;
        QString timelineName;
        QString error;

    protected:
        void run() override;

    private:
        QUrl m_server;
        QString m_token;
        QString m_expectedInstance;
        QString m_projectId;
        QString m_path;
    };

    void syncFolder();
    void openFile(const QString& relativePath);
    void setOpenError(const QString& error);
    void stopLookup();
    void configureFiles(const QUrl& origin, const QString& token);
    nodetool::files::ProjectFiles m_files;
    // Declared after m_files, so its replies end before the tree does.
    QNetworkAccessManager m_network;
    QPointer<ProjectFolderState> m_folder;
    QPointer<QObject> m_autosave;
    QPointer<nt::server::TimelineSession> m_session;
    QPointer<LookupWorker> m_lookup;
    quint64 m_lookupGeneration = 0;
    bool m_awaitingSwitch = false;
    QString m_openError;
    QUrl m_configuredOrigin;
    QString m_configuredToken;
    QMetaObject::Connection m_folderConnection, m_autosaveConnection, m_sessionSwitched, m_sessionFailed;
};

// A stand-in for a dragged file while it hovers over the tracks. `present` is
// false when the drag carries no file (a Library asset or a Source monitor
// lift). `kind` is "video", "image" or "audio", or empty for any other file,
// and `count` is the number of files the drag carries.
// A value type: it is copied and holds no QObject.
struct TimelineFileStandIn {
    Q_GADGET
    QML_VALUE_TYPE(timelineFileStandIn)
    Q_PROPERTY(bool present MEMBER present)
    Q_PROPERTY(QString name MEMBER name)
    Q_PROPERTY(QString kind MEMBER kind)
    Q_PROPERTY(int count MEMBER count)
public:
    bool present = false;
    QString name, kind, contentType;
    int count = 0;
    // {id, name, kind, content_type, count}, the asset that AssetBrowser::canDrop reads.
    QVariantMap asset() const;
    bool operator==(const TimelineFileStandIn&) const = default;
};

// Places a video, image or audio file on a timeline track: a file of the Files
// panel (its "project-file" drag, see ProjectFiles::dragData) or one local
// file from the OS file manager (text/uri-list). The file becomes its library
// asset, then AssetBrowser::drop inserts the clip as one undoable edit and
// registers its media, as a drag from the Library does.
// - A Files panel file is the asset whose workspace_path it is, found with
//   assets.list for the file's folder (assetOfFile on the web).
// - A file from the OS is imported into the timeline's project first.
// A video or audio asset without a duration gets one from FFmpeg's probe of
// the file, read from disk when the project folder is on this machine.
//
// UI thread only. It owns at most one Worker QThread at a time, parented to
// this object, which reads only the values it was given. The destructor
// interrupts and waits on a running worker. The folder and the browser belong
// to the editor, so they are held as QPointer and checked when the worker ends.
class TimelineFileDrop : public QObject {
    Q_OBJECT
    QML_ELEMENT
    // The editor's ProjectFolderState: the server and folder of a Files panel file.
    Q_PROPERTY(ProjectFolderState* folder READ folder WRITE setFolder NOTIFY folderChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    // Why the last drop placed no clip, or empty.
    Q_PROPERTY(QString error READ error NOTIFY stateChanged)
public:
    explicit TimelineFileDrop(QObject* parent = nullptr);
    ~TimelineFileDrop() override;

    // The drag type of a Files panel row (ProjectFiles::DragMime).
    static constexpr auto DragMime = "application/x-nodetool-drag";

    ProjectFolderState* folder() const { return m_folder; }
    void setFolder(ProjectFolderState* folder);
    bool busy() const { return !m_worker.isNull(); }
    QString error() const { return m_error; }

    // The drag type of a Library asset or a Source monitor lift.
    static constexpr auto AssetMime = "application/x-nodetool-asset";

    // The stand-in for the dragged file.
    TimelineFileStandIn describe(const QString& dragText, const QList<QUrl>& urls) const;
    // The stand-in for a drag with `keys`. A drag that carries AssetMime is
    // not a file drag, so its stand-in is not present.
    Q_INVOKABLE TimelineFileStandIn describe(const QStringList& keys, const QString& dragText,
                                             const QList<QUrl>& urls) const;
    // The stand-in of no drag.
    Q_INVOKABLE TimelineFileStandIn noFile() const { return {}; }
    // True when `browser` (an AssetBrowser) can drop `file` on `trackId`, or on
    // a new track when `trackId` is empty.
    Q_INVOKABLE bool canDrop(QObject* browser, const TimelineFileStandIn& file, const QString& trackId) const;
    // Starts placing the dragged file at `startMs` on `trackId`, or on a new
    // track when `trackId` is empty. False with `error` set when the drag
    // carries no single media file, the track cannot take it, or no server is
    // connected. True when the asset lookup started: the clip lands when it ends.
    Q_INVOKABLE bool place(QObject* browser, const QString& dragText, const QList<QUrl>& urls,
                           const QString& trackId, double startMs, const QString& mode, double snapMs);
    // Resolves a single dragged image or video file (Files panel or OS file manager) into a
    // library asset without touching any timeline tracks, emitting `resolved(...)` on success.
    Q_INVOKABLE bool resolveFile(const QString& targetId, const QString& dragText, const QList<QUrl>& urls,
                                 const QString& fallbackProjectId = {});
    Q_INVOKABLE void clearError();

    // Tests: the server to ask, in place of the folder's or the open timeline's.
    void setServerForTest(const QUrl& server, const QString& token);

signals:
    void folderChanged();
    void stateChanged();
    // A clip of `name` was inserted.
    void placed(const QString& name);
    // A dragged image/video file was resolved to a library asset for `targetId`.
    void resolved(const QString& targetId, const QString& kind, const QString& assetId, const QString& uri);

private:
    struct Job {
        QUrl server;
        QString token;
        QString expectedInstance;
        // A Files panel file: its project, path and folder asset id. Empty for an OS file.
        QString projectId;
        QString path;
        QString directoryId;
        // The file on this machine, or empty when only the server has it.
        QString localPath;
        QString name;
        QString contentType;
        // The project of the open timeline, for an imported OS file.
        QString importProject;
    };
    class Worker : public QThread {
    public:
        // `media` probes a remote file; null leaves the duration to AssetBrowser::drop.
        // Shared with the timeline host, which owns the store's lifetime.
        Worker(Job job, std::shared_ptr<nodetool::MediaStore> media, QObject* parent)
            : QThread(parent), m_job(std::move(job)), m_media(std::move(media)) {}
        QJsonObject asset;
        QString error;

    protected:
        void run() override;

    private:
        Job m_job;
        std::shared_ptr<nodetool::MediaStore> m_media;
    };

    void setError(const QString& error);
    void stopWorker();
    QPointer<ProjectFolderState> m_folder;
    QPointer<Worker> m_worker;
    quint64 m_generation = 0;
    QString m_error;
    QUrl m_testServer;
    QString m_testToken;
};
