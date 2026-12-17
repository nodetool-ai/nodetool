#pragma once
#include <QDateTime>
#include <QJsonObject> // json-boundary: workflow rows, document bodies and documentfile push
#include <QJsonValue> // json-boundary: tRPC wire values
#include <QObject>
#include <QSet>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>
#include <functional>
#include <memory>
#include <optional>
#include <vector>
#include <nodetool/core/result.h>
#include <nodetool/documents/documents.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

namespace nodetool::node_editor {
class EditorHost;
struct WorkflowListRow {
  QString id;
  QString name;
  QStringList tags;
  QDateTime updated;
  QVariantMap fields;
};
// Reads through the EditorHost: workflow pages and projects with Rows::listPage,
// trigger badges with EditorRpc, and create, rename, edit, duplicate and delete
// with Documents (trpc/routers/workflows.ts). A load asked for before the host
// arrives runs when setHost delivers it. A mutation without a host fails.
// WorkflowBrowser.qml takes it as a required property, named
// WorkflowBrowserModel in QML.
//
// The list view follows web/src/components/workflows/WorkflowList.tsx: a name
// search, favourites, tag filters, date or name order with day groups, a graph
// preview, a selection mode with bulk delete, duplicate and edit. The view
// choices and the favourites persist in QSettings once the owner calls
// restoreViewSettings(), as the web keeps them in local storage.
//
// UI thread only. Completions arrive on the UI thread through m_receiver.
class WorkflowBrowser : public QObject {
  Q_OBJECT
  Q_PROPERTY(QVariantList rows READ rows NOTIFY changed)
  Q_PROPERTY(QVariantList projects READ projects NOTIFY changed)
  Q_PROPERTY(QString projectId READ projectId WRITE setProjectId NOTIFY changed)
  Q_PROPERTY(QString search READ search WRITE setSearch NOTIFY changed)
  Q_PROPERTY(bool loading READ loading NOTIFY changed)
  Q_PROPERTY(bool projectsLoading READ projectsLoading NOTIFY changed)
  Q_PROPERTY(bool busy READ busy NOTIFY changed)
  Q_PROPERTY(bool hasNext READ hasNext NOTIFY changed)
  Q_PROPERTY(QString error READ error NOTIFY changed)
  // Rows loaded before any filter, for the empty state's wording.
  Q_PROPERTY(int loadedCount READ loadedCount NOTIFY changed)
  // "date" (newest first, grouped by day) or "name".
  Q_PROPERTY(QString sortBy READ sortBy WRITE setSortBy NOTIFY changed)
  Q_PROPERTY(bool favoritesOnly READ favoritesOnly WRITE setFavoritesOnly NOTIFY changed)
  Q_PROPERTY(bool showGraphPreview READ showGraphPreview WRITE setShowGraphPreview NOTIFY changed)
  Q_PROPERTY(bool selectionMode READ selectionMode WRITE setSelectionMode NOTIFY changed)
  Q_PROPERTY(QStringList selectedIds READ selectedIds NOTIFY changed)
  Q_PROPERTY(QStringList selectedTags READ selectedTags NOTIFY changed)
  Q_PROPERTY(QStringList availableTags READ availableTags NOTIFY changed)
  // The workflow open in this window's tab, which its row highlights.
  Q_PROPERTY(QString currentId READ currentId WRITE setCurrentId NOTIFY changed)
public:
  explicit WorkflowBrowser(QObject *parent = nullptr);
  // A tRPC query on the host's server: procedure and input to `result.data`.
  using Query = std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonObject &input)>; // json-boundary: tRPC wire values
  // Null on sign-out or a server change: clears the list, its project and
  // search, and any load still waiting. A host runs the waiting load.
  void setHost(const std::shared_ptr<EditorHost> &host);
  // The seam setHost uses. Tests pass nodetool_rows_fake and
  // nodetool_documents_fake. A replacement keeps the project and search.
  void setServices(std::shared_ptr<nodetool::rows::Rows> rows,
                   std::shared_ptr<nodetool::documents::Documents> documents, Query query);
  QVariantList rows() const;
  QVariantList projects() const { return m_projects; }
  QString projectId() const { return m_project; }
  QString search() const { return m_search; }
  bool loading() const { return m_loading; }
  bool projectsLoading() const { return m_projectsLoading; }
  bool busy() const { return m_busy; }
  bool hasNext() const { return !m_next.isEmpty(); }
  QString error() const { return m_error; }
  int loadedCount() const { return m_rows.size(); }
  QString sortBy() const { return m_sortBy; }
  bool favoritesOnly() const { return m_favoritesOnly; }
  bool showGraphPreview() const { return m_showGraphPreview; }
  bool selectionMode() const { return m_selectionMode; }
  QStringList selectedIds() const { return m_selected; }
  QStringList selectedTags() const { return m_selectedTags; }
  QStringList availableTags() const;
  QString currentId() const { return m_current; }
  void setProjectId(const QString &id);
  // Updates the active project scope from the global project selector. Reloads
  // only when the browser already has a host and has loaded or is loading.
  void setScopeProject(const QString &id);
  void setSearch(const QString &text);
  void setSortBy(const QString &sortBy);
  void setFavoritesOnly(bool only);
  void setShowGraphPreview(bool show);
  void setSelectionMode(bool on);
  void setCurrentId(const QString &id);
  // Reads the view choices and favourites from QSettings and keeps writing
  // them there. Without this call they live only as long as the browser.
  void restoreViewSettings();
  // The clock the day groups and relative dates read. Tests pin it.
  void setNow(const QDateTime &now) { m_now = now; emit changed(); }
  // web/src/utils/groupByDate.ts and the row date of WorkflowListItem.tsx.
  static QString dayGroup(const QDateTime &updated, const QDateTime &now);
  static QString relativeDate(const QDateTime &updated, const QDateTime &now);
  // web/src/utils/nextCopyName.ts.
  static QString nextCopyName(const QString &name, const QStringList &existing);
  Q_INVOKABLE void toggleFavorite(const QString &id);
  Q_INVOKABLE bool isFavorite(const QString &id) const { return m_favorites.contains(id); }
  Q_INVOKABLE void toggleSelected(const QString &id);
  Q_INVOKABLE void toggleTag(const QString &tag);
  Q_INVOKABLE void clearTags();
  Q_INVOKABLE void duplicateWorkflow(const QString &id);
  // Merges `patch` (name, description, tags, run_mode, tool_name,
  // workspace_id) into the stored workflow, as WorkflowForm.tsx saves it.
  Q_INVOKABLE void updateWorkflow(const QString &id, const QVariantMap &patch);
  Q_INVOKABLE void deleteWorkflows(const QStringList &ids);
  Q_INVOKABLE void loadTriggers();
  Q_INVOKABLE void refresh();
  // A `documentfile` push: the file of a workflow became invalid, went
  // missing or is fine again. Reloads a list that has loaded or is loading.
  void documentFileChanged(const QJsonObject &resource); // json-boundary: WebSocket documentfile push payload
  Q_INVOKABLE void loadNext();
  Q_INVOKABLE void loadProjects();
  Q_INVOKABLE void createWorkflow(const QString &name);
  Q_INVOKABLE void renameWorkflow(const QString &id, const QString &name);
  Q_INVOKABLE void deleteWorkflow(const QString &id);
  // The panel's requests that need the editor window: open a workflow in a
  // tab, ask before deleting one, and reload the list and its projects.
  Q_INVOKABLE void open(const QString &id) { emit openRequested(id); }
  Q_INVOKABLE void confirmDelete(const QString &id, const QString &name) { emit deleteRequested(id, name); }
  Q_INVOKABLE void confirmDeleteSelected() { if (!m_selected.isEmpty()) { emit deleteSelectedRequested(m_selected); } }
  Q_INVOKABLE void reload() { emit reloadRequested(); }
  // A workflow open in a tab saves its own name and details, so its session
  // keeps the server revision. The editor answers nullopt when the workflow is
  // not open, an empty string when the tab took the change, or an error.
  using OpenWorkflowEditor = std::function<std::optional<QString>(const QString &id, const QVariantMap &patch)>;
  void setOpenWorkflowEditor(OpenWorkflowEditor editor) { m_openEditor = std::move(editor); }
  // Fails the loads that wait for a host with `message`, as when the host does not open.
  void failWaiting(const QString &message);
  // A Connect with a server (`coming`) makes loads wait for its host. Without one, and
  // after a failed host, a list fails at once until the next Connect.
  void expectHost(bool coming);
signals:
  void changed();
  void created(QString id);
  void renamed(QString id);
  void deleted(QString id);
  void openRequested(const QString &id);
  void deleteRequested(const QString &id, const QString &name);
  void deleteSelectedRequested(const QStringList &ids);
  void reloadRequested();
private:
  void reloadShown();
  void cancel();
  void fail(const QString &message);
  void failRequest(const nodetool::Error &error);
  void page(bool append);
  // Delivers `op` to `done` on the UI thread while the epoch holds.
  template<class T> void track(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done);
  // Loads workflow `id` and hands its body and revision to `done`.
  void loadWorkflow(const QString &id, std::function<void(QJsonObject, nodetool::documents::Revision)> done); // json-boundary: workflow document body
  void saveWorkflow(const QString &id, const QJsonObject &body, const nodetool::documents::Revision &base); // json-boundary: workflow save input
  bool mutationReady(const QString &name = QStringLiteral("valid"));
  void deleteNext(QStringList ids, int failures);
  bool editOpenWorkflow(const QString &id, const QVariantMap &patch);
  void saveViewSetting(const QString &key, const QVariant &value) const;
  // Shared with the host. Null without one.
  std::shared_ptr<nodetool::rows::Rows> m_rowStore;
  std::shared_ptr<nodetool::documents::Documents> m_documents;
  Query m_query;
  // Loads asked for without a host, run by setServices.
  bool m_waitProjects = false, m_waitRefresh = false, m_waitTriggers = false;
  // True between a Connect with a server and the arrival or failure of its host.
  bool m_hostComing = false;
  // A page has loaded, so the list is shown even when it has no rows.
  bool m_listed = false;
  QString m_project, m_search, m_next, m_error;
  QString m_sortBy = QStringLiteral("date"), m_current;
  QStringList m_favorites, m_selected, m_selectedTags;
  QDateTime m_now;
  QVector<WorkflowListRow> m_rows;
  QVariantList m_projects;
  // workflow id -> {label, failing} from jobs.triggersRunning.
  QVariantMap m_triggers;
  QSet<QString> m_pageCursors;
  quint64 m_epoch = 0;
  bool m_loading = false, m_busy = false, m_projectsLoading = false;
  bool m_favoritesOnly = false, m_showGraphPreview = false, m_selectionMode = false;
  bool m_persist = false;
  OpenWorkflowEditor m_openEditor;
  std::shared_ptr<nodetool::qt::Receiver> m_receiver = nodetool::qt::Receiver::create(this);
  // In-flight host calls. Declared after m_receiver, so destroyed first. Cleared when the epoch moves.
  std::vector<nodetool::Task> m_tasks;
  // Rows::watch(Workflow) on the current host. Declared after m_receiver, so
  // destroyed first. Replaced by setServices.
  nodetool::Subscription m_watch;
  // Folds a burst of workflow events into one reload.
  QTimer m_watchDebounce;
};
}
