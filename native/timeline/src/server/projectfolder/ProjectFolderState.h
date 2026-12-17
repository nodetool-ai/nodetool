#pragma once

// The folder of the open timeline's project and the state of the timeline's
// file in it (docs/project-folders/prd.md). UI thread only. The calls go to
// the Files group of the open timeline (nodetool::Files of
// native/host-files): the server's for a timeline on a server, the daemon's
// for a Local host. One call runs at a time, from the UI thread, delivered
// through Op::then on this object's receiver. Destroying this object drops
// the call's Task, which cancels it.
//
// - folder() gives the project's folder: its path, whether the host can
//   reach it, and the workspace whose files it holds. A loose timeline (no
//   project, or "default") is in Personal. A Remote host asks the server
//   (projects.list), a Local host the daemon's project and workspace rows.
// - documentFile() gives the timeline's file: `ok`, `invalid` (a file edit
//   was refused, with the error) or `missing`. A Local host has no answer.
// - locate: relocate() points the project at the folder's new place.
// - restoreFile: restoreDocumentFile() writes a missing file again.
// With no group, a local timeline file finds its folder by
// `.nodetool/project.json` up the tree. In local mode a timeline file in
// such a folder uses that folder too.
// After the first refresh(), a new project or timeline in the document, a
// successful Locate, and the autosave socket's `documentfile` push for this
// timeline refresh the state. A refresh asked while a call runs runs once
// after it.
// - lock: the project lock `.nodetool/open.lock` (WP2.13). While another app
//   holds it the timeline is read-only and ProjectLockBanner names the
//   holder. The timeline app opens one timeline per process, so this object
//   keeps the process's ProjectLocks.

#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/SessionRpc.h"

#include "nodetool/account/project_lock.h"
#include "nodetool/account/qt/ProjectLockState.h"

#include <nodetool/host_files/files.h>
#include <nodetool/qt/receiver.h>

#include <QObject>
#include <QPointer>
#include <QUrl>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>
#include <optional>

namespace nt::server {
class TimelineHost;
}

class ProjectFolderState : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    // The AutosaveController of the open server timeline, or null.
    Q_PROPERTY(QObject* autosave READ autosave WRITE setAutosave NOTIFY autosaveChanged)
    Q_PROPERTY(bool configured READ configured NOTIFY changed)
    Q_PROPERTY(bool canSwitchProject READ canSwitchProject NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool loaded READ loaded NOTIFY changed)
    // The project the server answered for: Personal for a loose timeline.
    Q_PROPERTY(QString projectId READ projectId NOTIFY changed)
    Q_PROPERTY(QString projectName READ projectName NOTIFY changed)
    // False until the project is known, and for a project without a folder.
    Q_PROPERTY(bool hasFolder READ hasFolder NOTIFY changed)
    // True when a local timeline file opened from disk sits inside a folder with
    // `.nodetool/project.json` and there is no server save target.
    Q_PROPERTY(bool localFolder READ isLocalFolder NOTIFY changed)
    // Absolute on the host's disk; empty for a cloud folder.
    Q_PROPERTY(QString folderPath READ folderPath NOTIFY changed)
    Q_PROPERTY(bool folderAccessible READ folderAccessible NOTIFY changed)
    Q_PROPERTY(QString workspaceId READ workspaceId NOTIFY changed)
    // The folder exists on this machine, so the file manager can show it.
    Q_PROPERTY(bool canReveal READ canReveal NOTIFY changed)
    // "ok", "invalid", "missing", or empty when the timeline has no file.
    Q_PROPERTY(QString fileState READ fileState NOTIFY changed)
    Q_PROPERTY(QString filePath READ filePath NOTIFY changed)
    Q_PROPERTY(QString fileError READ fileError NOTIFY changed)
    // Why the last refresh failed, why Locate was refused, why Restore failed.
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QString locateError READ locateError NOTIFY changed)
    Q_PROPERTY(QString restoreError READ restoreError NOTIFY changed)
    // The open timeline's server and its token, which run a transfer of the project.
    Q_PROPERTY(QUrl serverUrl READ serverUrl NOTIFY changed)
    Q_PROPERTY(QString serverToken READ serverToken NOTIFY changed)
    // The server this launch of the app started or joined, or empty.
    Q_PROPERTY(QUrl bundledServerUrl READ bundledServerUrl NOTIFY changed)
    // The project is a folder on that bundled server, so File > Publish to
    // Cloud and Synchronize can open the review sheet for it.
    Q_PROPERTY(bool canTransfer READ canTransfer NOTIFY changed)
    // The project lock of the folder on this computer.
    Q_PROPERTY(nodetool::account::qt::ProjectLockState* lock READ lock CONSTANT)
public:
    explicit ProjectFolderState(QObject* parent = nullptr);
    ~ProjectFolderState() override;

    struct LocalProject {
        QString id;
        QString name;
        QString folderPath;
    };
    // Walks up from a local file path looking for `.nodetool/project.json`.
    static std::optional<LocalProject> findEnclosingProjectFolder(const QString& filePath);

    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    QObject* autosave() const { return m_autosave; }
    void setAutosave(QObject* autosave);
    bool configured() const { return m_target.has_value(); }
    bool canSwitchProject() const { return m_target.has_value() || m_files != nullptr; }
    bool busy() const { return m_busy; }
    bool loaded() const { return m_loaded; }
    QString projectId() const { return m_projectId; }
    QString projectName() const { return m_projectName; }
    bool hasFolder() const { return !m_workspaceId.isEmpty() || m_localFolder; }
    bool isLocalFolder() const { return m_localFolder; }
    QString folderPath() const { return m_folderPath; }
    bool folderAccessible() const { return m_folderAccessible; }
    QString workspaceId() const { return m_workspaceId; }
    bool canReveal() const;
    QString fileState() const { return m_fileState; }
    QString filePath() const { return m_filePath; }
    QString fileError() const { return m_fileError; }
    QString error() const { return m_error; }
    QString locateError() const { return m_locateError; }
    QString restoreError() const { return m_restoreError; }
    QUrl serverUrl() const { return m_target ? m_target->server : QUrl(); }
    QString serverToken() const { return m_target ? m_target->token : QString(); }
    static QUrl bundledServerUrl();
    bool canTransfer() const;
    nodetool::account::qt::ProjectLockState* lock() { return &m_lock; }

    Q_INVOKABLE void refresh();
    // Opens the folder in the platform's file manager. False when it is not on this machine.
    Q_INVOKABLE bool reveal();
    Q_INVOKABLE void locate(const QUrl& folder);
    Q_INVOKABLE void restoreFile();
    // The label of reveal() on this platform.
    Q_INVOKABLE static QString revealLabel();

    // The Files group of the open timeline's host, or null. Shared with
    // TimelineProjectFiles, which lists the folder through it.
    const std::shared_ptr<nodetool::Files>& files() const { return m_files; }

    // Test seam: the open timeline's server, instead of serverSaveTarget().
    // The group then asks that server.
    void setTarget(const nt::server::SaveTarget& target) {
        m_explicitTarget = true;
        m_target = target;
        syncFiles();
        emit changed();
    }
    // Test seam: the Files group, instead of the open timeline host's.
    void setFiles(std::shared_ptr<nodetool::Files> files) {
        m_explicitFiles = true;
        m_files = std::move(files);
        emit changed();
    }

signals:
    void timelineChanged();
    void autosaveChanged();
    void changed();

private:
    enum class Call { Refresh, Locate, Restore };
    // What one call answered, read on the UI thread.
    struct Outcome {
        Call call = Call::Refresh;
        std::optional<nodetool::ProjectFolder> project;  // the project, when found
        std::optional<nodetool::DocumentFile> file;      // the timeline's file, when the call asked
        bool fileAsked = false;
        bool refreshAfter = false;
        QString error;
    };
    void begin();
    // Ends the running call: applies `outcome` and runs a refresh that waited.
    void finish(const Outcome& outcome);
    void receive(const Outcome& outcome);
    // Asks the timeline's file after folder() found `project`.
    void askDocumentFile(const nodetool::ProjectFolder& project, const QString& timeline);
    // Builds the group again when the active host or the target changed and
    // the group is not a test's. True when it did.
    bool syncFiles();
    void applyLocalFolder();
    void documentChanged();
    QString documentProject() const;
    QString documentTimeline() const;
    QString documentSourcePath() const;
    QString documentKey() const;
    // Names the folder to the lock when it is on this computer.
    void updateLock();
    // The timeline is read-only while another app holds the lock.
    void applyLock();

    // The open timeline's server: the group's server and the server of a transfer (Publish to Cloud).
    std::optional<nt::server::SaveTarget> m_target;
    bool m_explicitTarget = false;
    // Shared with TimelineProjectFiles, which lists the folder through it.
    // Built for m_filesHost and the target that m_filesKey names.
    std::shared_ptr<nodetool::Files> m_files;
    std::weak_ptr<nt::server::TimelineHost> m_filesHost;
    QString m_filesKey;
    bool m_filesBuilt = false;
    bool m_explicitFiles = false;
    QPointer<TimelineModel> m_timeline;
    QPointer<nt::server::AutosaveController> m_autosave;
    bool m_busy = false;  // a call runs
    bool m_refreshPending = false;
    bool m_wanted = false;  // refresh() was asked once, so document changes refresh
    bool m_loaded = false;
    bool m_localFolder = false;
    QString m_requestKey;  // the project and timeline the last refresh asked for
    QString m_projectId;  // the project the server answered for, Personal for a loose timeline
    QString m_projectName;
    QString m_folderPath;
    bool m_folderAccessible = true;
    QString m_workspaceId;
    QString m_fileState;
    QString m_filePath;
    QString m_fileError;
    QString m_error;
    QString m_locateError;
    QString m_restoreError;
    bool m_lockedTimeline = false;  // applyLock() made m_timeline read-only
    // Delivers the calls on this object's thread. Shared with the calls.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    // The running call. Declared after the receiver, so it is dropped first.
    nodetool::Task m_task;
    // Declared last, so the lock state gives back its count before the
    // locks it borrows are destroyed.
    nodetool::account::ProjectLocks m_locks{"timeline"};
    nodetool::account::qt::ProjectLockState m_lock{&m_locks};
};
