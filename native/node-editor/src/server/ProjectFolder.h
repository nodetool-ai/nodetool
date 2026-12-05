#pragma once
#include <QJsonObject> // json-boundary: tRPC HTTP wire boundary and documentfile push
#include <QNetworkAccessManager>
#include <QObject>
#include <QUrl>
#include <functional>
#include <optional>
#include "nodetool/account/qt/ProjectLockState.h"

#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <memory>
#include <vector>

namespace nodetool::node_editor {
class EditorHost;
struct ProjectFolderInfo {
  QString path;
  QString workspaceId;
  bool accessible = false;
};
struct ProjectInfo {
  QString id;
  QString name;
  bool hasFolder = false;
  ProjectFolderInfo folder;
};
struct DocumentFileInfo {
  QString state;
  QString path;
  QString error;
  bool operator==(const DocumentFileInfo &) const = default;
};
// The folder of the project a tab shows, and the file state of the workflow
// open in it. Contracts: projects.list, projects.documents, projects.relocate
// and projects.restoreDocumentFile in
// packages/websocket/src/trpc/routers/projects.ts. ProjectFolderNotice.qml and
// DocumentFileBanner.qml take it as a required property. The editor window
// owns one per tab. Credentials never leave this object's memory.
// `lock` is the project lock `.nodetool/open.lock` of a folder on this
// computer (WP2.13). While another app holds it the tab is read-only and
// ProjectLockBanner names the holder.
//
// UI thread only.
class ProjectFolder : public QObject {
  Q_OBJECT
  Q_PROPERTY(QString projectName READ projectName NOTIFY changed)
  // Empty until the project list answers, "none" for a project without a
  // folder, "missing" for a folder the server cannot reach, "ok" otherwise.
  Q_PROPERTY(QString folderState READ folderState NOTIFY changed)
  // The folder's absolute path on the server's disk. Empty for a cloud folder.
  Q_PROPERTY(QString folderPath READ folderPath NOTIFY changed)
  Q_PROPERTY(QString workspaceId READ workspaceId NOTIFY changed)
  // Whether the folder exists on this machine, so a file manager can show it.
  Q_PROPERTY(bool revealable READ revealable NOTIFY changed)
  Q_PROPERTY(QString revealLabel READ revealLabel CONSTANT)
  Q_PROPERTY(QString locateError READ locateError NOTIFY changed)
  // The open workflow's file: empty when there is none or it is unknown, else
  // "ok", "invalid" or "missing".
  Q_PROPERTY(QString fileState READ fileState NOTIFY changed)
  Q_PROPERTY(QString filePath READ filePath NOTIFY changed)
  Q_PROPERTY(QString fileError READ fileError NOTIFY changed)
  Q_PROPERTY(QString restoreError READ restoreError NOTIFY changed)
  Q_PROPERTY(bool busy READ busy NOTIFY changed)
  Q_PROPERTY(nodetool::account::qt::ProjectLockState *lock READ lock CONSTANT)
public:
  explicit ProjectFolder(QObject *parent = nullptr);
  // Server without a host: the legacy HTTP path. Removed in A8.
  void configure(const QUrl &origin, const QString &token, const QString &userId);
  // A tRPC call with no Rows procedure: projects.documents (GET), projects.relocate
  // and projects.restoreDocumentFile (POST). Injected, so the later move to
  // native/project-folder (P6) needs no EditorRpc. Completes with result.data.
  using Call = std::function<nodetool::Op<QJsonValue>(const QByteArray &method, const QString &procedure, const QJsonObject &input)>; // json-boundary: tRPC wire values
  // While a host is set, the project list reads Rows::listPage(Project) and the
  // other calls go to EditorRpc. Null returns to configure()'s path.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The seam setHost uses, with the account whose Personal project the tab shows.
  void setRows(std::shared_ptr<nodetool::rows::Rows> rows, Call call, const QString &userId);
  // The tab's project, empty for Personal. A change loads it.
  void setProject(const QString &projectKey);
  // The server workflow open in the tab, or empty. A change loads its file state.
  void setDocument(const QString &workflowId);
  // The project's id from projects.list, empty until it answers.
  QString projectId() const { return m_project ? m_project->id : QString{}; }
  QString projectName() const { return m_project ? m_project->name : QString{}; }
  QString folderState() const;
  QString folderPath() const { return (m_project && m_project->hasFolder) ? m_project->folder.path : QString{}; }
  QString workspaceId() const { return (m_project && m_project->hasFolder) ? m_project->folder.workspaceId : QString{}; }
  bool revealable() const;
  static QString revealLabel();
  QString locateError() const { return m_locateError; }
  QString fileState() const { return m_file.state; }
  QString filePath() const { return m_file.path; }
  QString fileError() const { return m_file.error; }
  QString restoreError() const { return m_restoreError; }
  bool busy() const { return m_busy; }
  nodetool::account::qt::ProjectLockState *lock() { return &m_lock; }
  const nodetool::account::qt::ProjectLockState *lock() const { return &m_lock; }
  // The app's locks, which the tab owner keeps. Null leaves the tab writable.
  void setLocks(nodetool::account::ProjectLocks *locks) { m_lock.setLocks(locks); }
  // Reads the project list, then the open workflow's file state.
  Q_INVOKABLE void refresh();
  // Opens the folder in the platform's file manager.
  Q_INVOKABLE void reveal();
  // Points the project at its folder's new place. Local servers only: a
  // production server answers an error, which locateError shows.
  Q_INVOKABLE void locate(const QUrl &folder);
  // Writes the missing file of the open workflow again from the document.
  Q_INVOKABLE void restoreFile();
  // A `documentfile` push. Reads the file state again when it names the open
  // workflow.
  void documentFileChanged(const QJsonObject &resource); // json-boundary: WebSocket documentfile push payload
signals:
  void changed();
private:
  using Done = std::function<void(QJsonValue, QString)>; // json-boundary: tRPC HTTP wire boundary
  void request(const QByteArray &method, const QString &procedure, const QJsonObject &input, Done done); // json-boundary: tRPC HTTP wire boundary
  void loadDocuments();
  // Names the folder to the lock when the server reports one on this computer.
  void updateLock();
  QNetworkAccessManager m_network;
  QUrl m_origin;
  QString m_token, m_user, m_key, m_document, m_locateError, m_restoreError;
  std::optional<ProjectInfo> m_project;
  DocumentFileInfo m_file;
  quint64 m_epoch = 0;
  bool m_busy = false;
  nodetool::account::qt::ProjectLockState m_lock{nullptr};
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::rows::Rows> m_rows;
  Call m_call;
  // Owned. Delivers completions on this object's thread.
  std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
  // In-flight host calls. Declared after m_receiver, so destroyed first. Cleared when the epoch moves.
  std::vector<nodetool::Task> m_tasks;
};
}
