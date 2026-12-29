#include "WorkflowBrowser.h"
#include <QJsonArray> // json-boundary: workflow rows and document bodies
#include <QJsonDocument> // json-boundary: document body codec
#include <QJsonObject> // json-boundary: workflow rows and document bodies
#include "qt-json/QmlJson.h"
#include <QPointer>
#include <QRegularExpression>
#include <QSettings>
#include <QSet>
#include <QUuid>
#include <algorithm>
#include "../host/EditorHost.h"
#include "../host/HostCall.h"
#include "../host/RowJson.h"

namespace nodetool::node_editor {
WorkflowBrowser::WorkflowBrowser(QObject *parent) : QObject(parent) {
  m_watchDebounce.setSingleShot(true);
  m_watchDebounce.setInterval(150);
  connect(&m_watchDebounce, &QTimer::timeout, this, &WorkflowBrowser::reloadShown);
}
void WorkflowBrowser::cancel() {
  ++m_epoch;
  m_tasks.clear();
  m_loading = false;
  m_projectsLoading = false;
  m_busy = false;
}
void WorkflowBrowser::setHost(const std::shared_ptr<EditorHost> &host) {
  if (!host) {
    m_waitProjects = m_waitRefresh = m_waitTriggers = false;
    m_project.clear();
    m_search.clear();
    setServices(nullptr, nullptr, {});
    return;
  }
  std::weak_ptr<EditorHost> weak = host;
  Query query;
  if (!host->isLocal()) {
    query = [weak](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: tRPC wire values
      auto live = weak.lock();
      if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
      return live->rpc().query(procedure, input);
    };
  } else if (hasDaemon(host)) {
    query = [weak](const QString &procedure, const QJsonObject &input) -> nodetool::Op<QJsonValue> { // json-boundary: daemon RPC wire values
      auto live = weak.lock();
      if (!live) { return rowjson::failedOp<QJsonValue>(nodetool::Error{nodetool::Errc::Cancelled, "host closed", {}}); }
      return daemonCallJson(live, procedure, input);
    };
  }
  setServices(host->rows(), host->documents(), std::move(query));
}
void WorkflowBrowser::reloadShown() {
  if (!m_rowStore || (!m_listed && !m_loading)) { return; }
  refresh();
  loadTriggers();
}
void WorkflowBrowser::setServices(std::shared_ptr<nodetool::rows::Rows> rows,
                                  std::shared_ptr<nodetool::documents::Documents> documents, Query query) {
  cancel();
  m_watch = nodetool::Subscription{};
  m_rowStore = std::move(rows);
  m_documents = std::move(documents);
  m_query = std::move(query);
  m_rows.clear();
  m_listed = false;
  m_projects.clear();
  m_triggers.clear();
  m_selected.clear();
  m_next.clear();
  m_error.clear();
  const bool projects = m_waitProjects, list = m_waitRefresh, triggers = m_waitTriggers;
  m_waitProjects = m_waitRefresh = m_waitTriggers = false;
  if (!m_rowStore) { emit changed(); return; }
  m_hostComing = false;
  // A workflow made, renamed or deleted elsewhere, or a Resync after a
  // reconnect, reloads a list that is shown.
  m_watch = m_rowStore->watch(nodetool::rows::Kind::Workflow, m_receiver, [self = QPointer(this)](const nodetool::rows::RowEvent &) {
    if (self && !self->m_watchDebounce.isActive()) { self->m_watchDebounce.start(); }
  });
  // The owner lists after the projects load, so a waiting list follows it.
  if (projects) { loadProjects(); }
  else if (list) { refresh(); }
  if (triggers && !projects) { loadTriggers(); }
  if (!projects && !list) { emit changed(); }
}
void WorkflowBrowser::expectHost(bool coming) {
  m_hostComing = coming;
  if (!coming) { m_waitProjects = m_waitRefresh = m_waitTriggers = false; }
}
void WorkflowBrowser::failWaiting(const QString &message) {
  m_hostComing = false;
  // The trigger badge is optional, so a waiting badge alone leaves the list without an error.
  const bool list = m_waitProjects || m_waitRefresh;
  m_waitProjects = m_waitRefresh = m_waitTriggers = false;
  if (list) { fail(message); }
}
template<class T> void WorkflowBrowser::track(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done) {
  const auto epoch = m_epoch;
  // Finished calls leave the list here, so it holds only calls in flight.
  std::erase_if(m_tasks, [](const nodetool::Task &task) { return !task.pending(); });
  m_tasks.push_back(std::move(op).then(m_receiver, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<T> result) {
    if (self && self->m_epoch == epoch) { done(std::move(result)); }
  }));
}
void WorkflowBrowser::failRequest(const nodetool::Error &error) {
  fail(tr("Server request failed (%1)").arg(QString::fromStdString(error.message)));
}
QVariantList WorkflowBrowser::rows() const {
  // WorkflowList.tsx filters by name, favourites and every selected tag, and
  // WorkflowListView.tsx orders by name or by newest update with day groups.
  struct Row { QVariantMap map; QDateTime updated; };
  QList<Row> kept;
  for (const auto &row : m_rows) {
    if (!row.name.contains(m_search, Qt::CaseInsensitive)) { continue; }
    if (m_favoritesOnly && !m_favorites.contains(row.id)) { continue; }
    if (!std::all_of(m_selectedTags.begin(), m_selectedTags.end(), [&](const QString &tag) { return row.tags.contains(tag); })) { continue; }
    kept.append({row.fields, row.updated});
  }
  if (m_sortBy == "name") {
    std::stable_sort(kept.begin(), kept.end(), [](const Row &a, const Row &b) {
      // String.localeCompare orders letters before case.
      const auto left = a.map["name"].toString(), right = b.map["name"].toString();
      const auto folded = QString::compare(left, right, Qt::CaseInsensitive);
      return folded != 0 ? folded < 0 : QString::localeAwareCompare(left, right) < 0;
    });
  } else {
    std::stable_sort(kept.begin(), kept.end(), [](const Row &a, const Row &b) { return a.updated > b.updated; });
  }
  const auto now = m_now.isValid() ? m_now : QDateTime::currentDateTimeUtc();
  QVariantList result;
  for (auto &row : kept) {
    const auto id = row.map["id"].toString();
    row.map["favorite"] = m_favorites.contains(id);
    row.map["selected"] = m_selected.contains(id);
    row.map["current"] = !id.isEmpty() && id == m_current;
    row.map["group"] = m_sortBy == "date" && row.updated.isValid() ? dayGroup(row.updated, now) : QString();
    row.map["updatedLabel"] = row.updated.isValid() ? relativeDate(row.updated, now) : QString();
    row.map["trigger"] = m_triggers.value(id);
    result.append(row.map);
  }
  return result;
}
QStringList WorkflowBrowser::availableTags() const {
  QSet<QString> tags;
  for (const auto &row : m_rows) {
    for (const auto &tag : row.tags) { tags.insert(tag); }
  }
  QStringList sorted(tags.begin(), tags.end());
  sorted.sort();
  return sorted;
}
namespace {
QString ago(qint64 count, const QString &singular, const QString &plural) {
  return QStringLiteral("%1 %2 ago").arg(count).arg(count == 1 ? singular : plural);
}
// Whole calendar months from `from` to `to`, as date-fns differenceInMonths counts them.
qint64 calendarMonths(const QDateTime &from, const QDateTime &to) {
  qint64 months = (to.date().year() - from.date().year()) * 12 + to.date().month() - from.date().month();
  if (months > 0 && from.addMonths(int(months)) > to) { --months; }
  return std::max<qint64>(months, 0);
}
}
QString WorkflowBrowser::dayGroup(const QDateTime &updated, const QDateTime &now) {
  const auto days = updated.toUTC().date().daysTo(now.toUTC().date());
  if (days <= 0) { return QStringLiteral("Today"); }
  if (days == 1) { return QStringLiteral("Yesterday"); }
  if (days < 7) { return QStringLiteral("%1 days ago").arg(days); }
  // formatDateAndTime.ts relativeTime: calendar years and months, then weeks.
  const auto months = calendarMonths(updated, now);
  if (months >= 12) { return ago(months / 12, "year", "years"); }
  if (months >= 1) { return ago(months, "month", "months"); }
  return ago(updated.daysTo(now) / 7, "week", "weeks");
}
QString WorkflowBrowser::relativeDate(const QDateTime &updated, const QDateTime &now) {
  // Intl.RelativeTimeFormat with numeric "auto" over WorkflowListItem.tsx's units.
  const auto seconds = updated.secsTo(now);
  if (seconds < 5) { return QStringLiteral("now"); }
  struct Unit { const char *name; const char *previous; qint64 seconds; };
  static constexpr Unit units[] = {{"year", "last year", 31'557'600}, {"month", "last month", 2'629'800},
                                   {"week", "last week", 604'800}, {"day", "yesterday", 86'400},
                                   {"hour", nullptr, 3'600}, {"minute", nullptr, 60}, {"second", nullptr, 1}};
  for (const auto &unit : units) {
    if (seconds < unit.seconds) { continue; }
    const auto count = seconds / unit.seconds;
    if (count == 1 && unit.previous) { return QString::fromLatin1(unit.previous); }
    return QStringLiteral("%1 %2%3 ago").arg(count).arg(QString::fromLatin1(unit.name), count == 1 ? "" : "s");
  }
  return QStringLiteral("now");
}
QString WorkflowBrowser::nextCopyName(const QString &name, const QStringList &existing) {
  static const QRegularExpression suffix(QStringLiteral(" \\(\\d+\\)$"));
  auto base = name;
  base.remove(suffix);
  const QRegularExpression pattern("^" + QRegularExpression::escape(base) + " \\((\\d+)\\)$");
  int highest = 0;
  for (const auto &other : existing) {
    const auto match = pattern.match(other);
    if (match.hasMatch()) { highest = std::max(highest, match.captured(1).toInt()); }
  }
  return QStringLiteral("%1 (%2)").arg(base).arg(highest + 1).left(50);
}
void WorkflowBrowser::setSearch(const QString &text) {
  if (m_search == text) { return; }
  m_search = text;
  emit changed();
}
void WorkflowBrowser::setSortBy(const QString &sortBy) {
  const auto value = sortBy == "name" ? QStringLiteral("name") : QStringLiteral("date");
  if (m_sortBy == value) { return; }
  m_sortBy = value;
  saveViewSetting("workflows/sortBy", m_sortBy);
  emit changed();
}
void WorkflowBrowser::setFavoritesOnly(bool only) {
  if (m_favoritesOnly == only) { return; }
  m_favoritesOnly = only;
  emit changed();
}
void WorkflowBrowser::setShowGraphPreview(bool show) {
  if (m_showGraphPreview == show) { return; }
  m_showGraphPreview = show;
  saveViewSetting("workflows/showGraphPreview", m_showGraphPreview);
  emit changed();
}
void WorkflowBrowser::setSelectionMode(bool on) {
  if (m_selectionMode == on) { return; }
  m_selectionMode = on;
  if (!on) { m_selected.clear(); }
  emit changed();
}
void WorkflowBrowser::setCurrentId(const QString &id) {
  if (m_current == id) { return; }
  m_current = id;
  emit changed();
}
void WorkflowBrowser::toggleFavorite(const QString &id) {
  if (id.isEmpty()) { return; }
  // The web store and this one both read the stored list first, so a
  // favourite set in another tab is kept.
  if (m_persist) { m_favorites = QSettings().value("workflows/favorites").toStringList(); }
  if (m_favorites.removeAll(id) == 0) { m_favorites.append(id); }
  saveViewSetting("workflows/favorites", m_favorites);
  emit changed();
}
void WorkflowBrowser::toggleSelected(const QString &id) {
  if (id.isEmpty()) { return; }
  if (m_selected.removeAll(id) == 0) { m_selected.append(id); }
  emit changed();
}
void WorkflowBrowser::toggleTag(const QString &tag) {
  if (tag.isEmpty()) { return; }
  if (m_selectedTags.removeAll(tag) == 0) { m_selectedTags.append(tag); }
  saveViewSetting("workflows/selectedTags", m_selectedTags);
  emit changed();
}
void WorkflowBrowser::clearTags() {
  if (m_selectedTags.isEmpty()) { return; }
  m_selectedTags.clear();
  saveViewSetting("workflows/selectedTags", m_selectedTags);
  emit changed();
}
void WorkflowBrowser::restoreViewSettings() {
  QSettings settings;
  m_persist = true;
  m_favorites = settings.value("workflows/favorites").toStringList();
  m_sortBy = settings.value("workflows/sortBy", "date").toString() == "name" ? "name" : "date";
  m_showGraphPreview = settings.value("workflows/showGraphPreview", false).toBool();
  m_selectedTags = settings.value("workflows/selectedTags").toStringList();
  emit changed();
}
// Each tab holds its own browser, so a save writes only the setting that
// changed. Writing every key would put back another tab's older choices.
void WorkflowBrowser::saveViewSetting(const QString &key, const QVariant &value) const {
  if (!m_persist) { return; }
  QSettings().setValue(key, value);
}
void WorkflowBrowser::setProjectId(const QString &id) {
  if (m_project == id) { return; }
  cancel();
  m_project = id;
  m_rows.clear();
  m_next.clear();
  refresh();
}
void WorkflowBrowser::setScopeProject(const QString &id) {
  if (m_project == id) { return; }
  const bool shouldReload = m_rowStore && (m_listed || m_loading);
  if (shouldReload) { cancel(); }
  m_project = id;
  m_rows.clear();
  m_next.clear();
  if (shouldReload) {
    refresh();
  } else {
    emit changed();
  }
}
void WorkflowBrowser::fail(const QString &message) {
  m_error = message;
  m_loading = false;
  m_projectsLoading = false;
  m_busy = false;
  emit changed();
}
void WorkflowBrowser::refresh() {
  if (m_busy) { return; }
  if (!m_rowStore) {
    if (m_hostComing) { m_waitRefresh = true; } else { fail(tr("Connect to a server")); }
    return;
  }
  cancel();
  page(false);
}
void WorkflowBrowser::documentFileChanged(const QJsonObject &resource) { // json-boundary: WebSocket documentfile push payload
  if (!m_rowStore || resource.value("type").toString() == QLatin1String("timeline")) { return; }
  if (!m_listed && !m_loading) { return; }
  refresh();
}
void WorkflowBrowser::loadTriggers() {
  // WorkflowTriggerIndicator.tsx: a bolt on each workflow with an armed
  // trigger, in the error colour when one failed or the dispatcher disarmed it.
  // The badge is optional, so a failure leaves the list alone. A refresh
  // cancels a pending call, so the owner calls this after it.
  if (!m_rowStore) { m_waitTriggers = m_hostComing; return; }
  if (!m_query) { return; }
  track<QJsonValue>(m_query("jobs.triggersRunning", {}), [this](nodetool::Result<QJsonValue> response) { // json-boundary: tRPC wire value
    if (!response) { return; }
    struct TriggerInfo {
      QString disabledReason;
      QString lastError;
      bool hasDisabledReason = false;
      bool enabled = false;
    };
    const auto triggers = response.value().toObject()["triggers"].toArray();
    QHash<QString, QList<TriggerInfo>> byWorkflow;
    for (const auto &trigger : triggers) {
      const auto object = trigger.toObject();
      if (object["workflow_id"].isString()) {
        byWorkflow[object["workflow_id"].toString()].append({
            object["disabled_reason"].toString(), object["last_error"].toString(),
            object["disabled_reason"].isString(), object["enabled"].toBool()});
      }
    }
    QVariantMap badges;
    for (auto it = byWorkflow.cbegin(); it != byWorkflow.cend(); ++it) {
      std::optional<QString> stoppedReason;
      std::optional<QString> failedError;
      int armed = 0;
      for (const auto &trigger : it.value()) {
        if (!stoppedReason && trigger.hasDisabledReason) { stoppedReason = trigger.disabledReason; }
        if (trigger.enabled) {
          ++armed;
          if (!failedError && !trigger.lastError.isEmpty()) { failedError = trigger.lastError; }
        }
      }
      QString label;
      if (stoppedReason) {
        const auto &reason = *stoppedReason;
        label = reason == "failures" ? tr("Trigger disabled after %1 consecutive failures.").arg(5)
              : reason == "expired" ? tr("Trigger disabled because its expiry has passed.")
              : reason == "max_runs" ? tr("Trigger disabled because it reached its run limit.")
              : tr("Trigger disabled.");
      } else if (failedError) {
        label = tr("Trigger armed, but the last run failed: %1").arg(*failedError);
      } else if (armed == 1) {
        label = tr("Trigger armed");
      } else {
        label = tr("%1 triggers armed").arg(armed);
      }
      badges.insert(it.key(), QVariantMap{{"label", label}, {"failing", stoppedReason.has_value() || failedError.has_value()}});
    }
    m_triggers = badges;
    emit changed();
  });
}
void WorkflowBrowser::loadNext() {
  if (!m_loading && !m_busy && hasNext()) { page(true); }
}
void WorkflowBrowser::page(bool append) {
  if (!append) { m_pageCursors.clear(); }
  m_error.clear(); m_loading = true; emit changed();
  nodetool::rows::ListOptions options;
  options.limit = 100;
  options.projectId = m_project.toStdString();
  if (append) { options.cursor = m_next.toStdString(); }
  track<nodetool::rows::RowPage>(m_rowStore->listPage(nodetool::rows::Kind::Workflow, std::move(options)), [this, append](nodetool::Result<nodetool::rows::RowPage> page) {
    if (!page) { failRequest(page.error()); return; }
    const auto workflows = rowjson::workflows(page.value());
    if (!workflows) { fail(tr("Server returned an invalid workflow page")); return; }
    auto rows = append ? m_rows : QVector<WorkflowListRow>{};
    QSet<QString> ids;
    for (const auto &row : rows) { ids.insert(row.id); }
    for (const auto &row : workflows.value()) {
      const auto item = row.toObject();
      if (!item["id"].isString() || item["id"].toString().isEmpty() || !item["name"].isString()) {
        fail(tr("Server returned an invalid workflow row")); return;
      }
      const auto id = item["id"].toString();
      if (!ids.contains(id)) {
        QStringList tags;
        for (const auto &tag : item.value("tags").toArray()) {
          if (tag.isString()) { tags.append(tag.toString()); }
        }
        rows.append({id, item["name"].toString(), std::move(tags),
                     QDateTime::fromString(item.value("updated_at").toString(), Qt::ISODateWithMs),
                     item.toVariantMap()});
        ids.insert(id);
      }
    }
    const auto next = QString::fromStdString(page.value().nextCursor);
    if (!next.isEmpty() && m_pageCursors.contains(next)) {
      m_next.clear();
      fail(tr("Server repeated its pagination cursor"));
      return;
    }
    if (!next.isEmpty()) { m_pageCursors.insert(next); }
    m_rows = std::move(rows); m_next = next; m_loading = false; m_listed = true; emit changed();
  });
}
void WorkflowBrowser::loadProjects() {
  if (m_projectsLoading || m_busy || m_loading) { return; }
  if (!m_rowStore) {
    if (m_hostComing) { m_waitProjects = true; } else { fail(tr("Connect to a server")); }
    return;
  }
  m_projectsLoading = true;
  m_error.clear();
  emit changed();
  track<nodetool::rows::RowPage>(m_rowStore->listPage(nodetool::rows::Kind::Project, {}), [this](nodetool::Result<nodetool::rows::RowPage> page) {
    if (!page) { failRequest(page.error()); return; }
    const auto data = rowjson::projects(page.value());
    if (!data) { fail(tr("Server returned an invalid project list")); return; }
    QVariantList projects;
    for (const auto &row : data.value()) {
      const auto obj = row.toObject();
      if (!obj["id"].isString() || !obj["name"].isString()) {
        fail(tr("Server returned an invalid project row")); return;
      }
      projects.append(obj.toVariantMap());
    }
    m_projects = std::move(projects); m_projectsLoading = false; emit changed();
  });
}
bool WorkflowBrowser::mutationReady(const QString &name) {
  if (m_busy || m_loading || m_projectsLoading) { return false; }
  if (!m_documents) { fail(tr("Connect to a server first")); return false; }
  if (name.trimmed().isEmpty()) { fail(tr("Enter a workflow name")); return false; }
  m_busy = true; m_error.clear(); emit changed(); return true;
}
void WorkflowBrowser::createWorkflow(const QString &name) {
  if (!mutationReady(name)) { return; }
  QJsonObject body{{"name", name.trimmed()}, {"access", "private"}, // json-boundary: workflows.create input
                   {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}}; // json-boundary: workflows.create input
  if (!m_project.isEmpty()) { body.insert("project_id", m_project); }
  track<nodetool::documents::DocumentEnvelope>(m_documents->create(nodetool::documents::DocumentKind::Workflow, rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact))), // json-boundary: workflows.create input
      [this](nodetool::Result<nodetool::documents::DocumentEnvelope> made) {
    if (!made) { failRequest(made.error()); return; }
    const auto id = QString::fromStdString(made.value().id);
    if (id.isEmpty()) { fail(tr("Server returned an invalid workflow")); return; }
    m_busy = false; emit created(id); refresh();
  });
}
void WorkflowBrowser::loadWorkflow(const QString &id, std::function<void(QJsonObject, nodetool::documents::Revision)> done) { // json-boundary: workflow document body
  track<nodetool::documents::DocumentEnvelope>(m_documents->load(nodetool::documents::DocumentKind::Workflow, id.toStdString()),
      [this, id, done = std::move(done)](nodetool::Result<nodetool::documents::DocumentEnvelope> loaded) {
    if (!loaded) { failRequest(loaded.error()); return; }
    const auto view = loaded.value().body.view();
    const auto parsed = QJsonDocument::fromJson(QByteArray(reinterpret_cast<const char *>(view.data()), qsizetype(view.size()))).object(); // json-boundary: workflow document body
    const auto body = parsed.value(QLatin1String("workflow")).isObject() ? parsed.value(QLatin1String("workflow")).toObject() : parsed;
    if (body["id"].toString() != id || !body["graph"].isObject()) { fail(tr("Server returned an invalid workflow")); return; }
    done(body, loaded.value().revision);
  });
}
// workflows.update takes the workflow body fields; the response-only fields
// (etag, schemas, timestamps) stay behind.
void WorkflowBrowser::saveWorkflow(const QString &id, const QJsonObject &body, const nodetool::documents::Revision &base) { // json-boundary: workflow save input
  if (base.updatedAt.empty()) { fail(tr("Server returned an invalid workflow")); return; }
  QJsonObject input; // json-boundary: workflows.update input
  for (const auto *key : {"name", "tool_name", "package_name", "path", "tags", "description", "thumbnail", "thumbnail_url",
                          "access", "graph", "settings", "run_mode", "workspace_id", "html_app", "app_doc"}) {
    if (body.contains(key)) { input.insert(key, body[key]); }
  }
  nodetool::documents::SaveRequest request;
  request.kind = nodetool::documents::DocumentKind::Workflow;
  request.id = id.toStdString();
  request.mutationId = QUuid::createUuid().toString(QUuid::Id128).toStdString();
  request.base = base;
  request.body = rowjson::bytesOf(QJsonDocument(input).toJson(QJsonDocument::Compact)); // json-boundary: workflows.update input
  track<nodetool::documents::SaveResult>(m_documents->save(std::move(request)), [this, id](nodetool::Result<nodetool::documents::SaveResult> saved) {
    if (!saved) { failRequest(saved.error()); return; }
    m_busy = false; emit renamed(id); refresh();
  });
}
void WorkflowBrowser::renameWorkflow(const QString &id, const QString &name) {
  if (!id.isEmpty() && !name.trimmed().isEmpty() && editOpenWorkflow(id, {{"name", name.trimmed()}})) { return; }
  if (id.isEmpty() || !mutationReady(name)) { return; }
  loadWorkflow(id, [this, id, name](QJsonObject body, nodetool::documents::Revision revision) { // json-boundary: workflow document body
    body.insert("name", name.trimmed());
    saveWorkflow(id, body, revision);
  });
}
// A separate PUT would move the server revision under the open tab, and its
// next save would report a conflict.
bool WorkflowBrowser::editOpenWorkflow(const QString &id, const QVariantMap &patch) {
  if (!m_openEditor || m_busy || m_loading || m_projectsLoading) { return false; }
  const auto result = m_openEditor(id, patch);
  if (!result) { return false; }
  if (!result->isEmpty()) { fail(*result); }
  return true;
}
void WorkflowBrowser::deleteWorkflow(const QString &id) {
  if (id.isEmpty() || !mutationReady()) { return; }
  track<void>(m_documents->remove(nodetool::documents::DocumentKind::Workflow, id.toStdString()), [this, id](nodetool::Result<void> removed) {
    if (!removed) { failRequest(removed.error()); return; }
    m_busy = false; m_selected.removeAll(id); emit deleted(id); refresh();
  });
}
void WorkflowBrowser::deleteWorkflows(const QStringList &ids) {
  if (ids.isEmpty() || !mutationReady()) { return; }
  deleteNext(ids, 0);
}
// One delete after another. A failed one is counted and the rest still go,
// as WorkflowDeleteDialog.tsx settles every delete before it reports.
void WorkflowBrowser::deleteNext(QStringList ids, int failures) {
  if (ids.isEmpty()) {
    m_busy = false;
    refresh();
    // After refresh(), which clears the error and keeps loading.
    if (failures > 0) { m_error = tr("Failed to delete %n workflow(s)", nullptr, failures); emit changed(); }
    return;
  }
  const auto id = ids.takeFirst();
  track<void>(m_documents->remove(nodetool::documents::DocumentKind::Workflow, id.toStdString()), [this, id, ids, failures](nodetool::Result<void> removed) {
    if (removed) { m_selected.removeAll(id); emit deleted(id); }
    deleteNext(ids, failures + (removed ? 0 : 1));
  });
}
void WorkflowBrowser::duplicateWorkflow(const QString &id) {
  if (id.isEmpty() || !mutationReady()) { return; }
  // WorkflowManagerStore copy(): the stored workflow's fields under the next
  // free "Name (n)", private, in the list's project.
  QStringList names;
  for (const auto &row : m_rows) { names.append(row.name); }
  loadWorkflow(id, [this, names](QJsonObject source, nodetool::documents::Revision) { // json-boundary: workflow document body
    QJsonObject body{{"name", nextCopyName(source["name"].toString(), names)}, {"access", "private"}}; // json-boundary: workflows.create input
    for (const auto *key : {"description", "thumbnail", "thumbnail_url", "tags", "graph", "settings", "run_mode",
                            "tool_name", "workspace_id", "html_app", "app_doc"}) {
      if (source.contains(key) && !source[key].isNull()) { body.insert(key, source[key]); }
    }
    if (!m_project.isEmpty()) { body.insert("project_id", m_project); }
    else if (source["project_id"].isString()) { body.insert("project_id", source["project_id"]); }
    track<nodetool::documents::DocumentEnvelope>(m_documents->create(nodetool::documents::DocumentKind::Workflow, rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact))), // json-boundary: workflows.create input
        [this](nodetool::Result<nodetool::documents::DocumentEnvelope> copy) {
      if (!copy) { failRequest(copy.error()); return; }
      const auto newId = QString::fromStdString(copy.value().id);
      if (newId.isEmpty()) { fail(tr("Server returned an invalid workflow")); return; }
      m_busy = false; emit created(newId); refresh();
    });
  });
}
void WorkflowBrowser::updateWorkflow(const QString &id, const QVariantMap &patch) {
  static const QStringList fields{"name", "description", "tags", "run_mode", "tool_name", "workspace_id"};
  QVariantMap cleanPatch;
  QJsonObject convertedPatch; // json-boundary: validated workflows.update input
  for (auto it = patch.cbegin(); it != patch.cend(); ++it) {
    if (!fields.contains(it.key())) { continue; }
    const auto converted = nt::qtjson::qmlVariantToJson(it.value());
    if (!converted) {
      fail(tr("Invalid metadata field '%1': %2").arg(it.key(), converted.error));
      return;
    }
    cleanPatch.insert(it.key(), it.value());
    convertedPatch.insert(it.key(), converted.value);
  }
  if (convertedPatch.contains("name")) {
    const QString trimmed = convertedPatch["name"].toString().trimmed();
    if (trimmed.isEmpty()) { fail(tr("Enter a workflow name")); return; }
    cleanPatch["name"] = trimmed;
    convertedPatch["name"] = trimmed;
  }
  if (!id.isEmpty() && !cleanPatch.isEmpty() && editOpenWorkflow(id, cleanPatch)) { return; }
  if (id.isEmpty() || convertedPatch.isEmpty() || !mutationReady()) { return; }
  loadWorkflow(id, [this, id, convertedPatch](QJsonObject body, nodetool::documents::Revision revision) { // json-boundary: workflow document body
    for (auto it = convertedPatch.constBegin(); it != convertedPatch.constEnd(); ++it) {
      body.insert(it.key(), it.value()); // json-boundary: workflows.update input
    }
    saveWorkflow(id, body, revision);
  });
}
}
