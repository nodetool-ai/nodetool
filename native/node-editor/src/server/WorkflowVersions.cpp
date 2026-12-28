#include "WorkflowVersions.h"
#include "host/EditorHost.h"
#include "host/RowJson.h"
#include <nodetool/documents/documents.h>
#include <QJsonDocument> // json-boundary: tRPC HTTP wire codec and version preview formatting
#include "qt-json/QmlJson.h"
#include <QDateTime>
#include <QHash>
#include <QSet>
#include <QPointer>
#include <QRegularExpression>
#include <QClipboard>
#include <QGuiApplication>
#include <QLocale>
#include <QTimeZone>
#include <algorithm>
#include <span>
#include <vector>
#include <limits>
#include <utility>
namespace nodetool::node_editor {
namespace {
QDateTime parseTimestamp(const QString &iso) {
    auto parsed = QDateTime::fromString(iso, Qt::ISODateWithMs);
    if (!parsed.isValid()) {
        parsed = QDateTime::fromString(iso, Qt::ISODate);
    }
    return parsed;
}
int wholeMonths(const QDateTime &past, const QDateTime &now) {
    int months = (now.date().year() - past.date().year()) * 12 + now.date().month() - past.date().month();
    if (past.addMonths(months) > now) {
        --months;
    }
    return months;
}
}
QString WorkflowVersions::relativeTime(const QDateTime &pastTime, const QDateTime &nowTime) {
    const auto ago = [](qint64 count, const QString &singular, const QString &plural) {
        return count == 1 ? QStringLiteral("1 %1 ago").arg(singular) : QStringLiteral("%1 %2 ago").arg(count).arg(plural);
    };
    const auto seconds = pastTime.msecsTo(nowTime) / 1000;
    if (seconds < 1) {
        return QStringLiteral("just now");
    }
    // Months and years follow the calendar, as date-fns does for the web.
    const auto past = pastTime.toLocalTime();
    const auto now = nowTime.toLocalTime();
    const auto months = wholeMonths(past, now);
    if (months >= 12) {
        return ago(months / 12, QStringLiteral("year"), QStringLiteral("years"));
    }
    if (months >= 1) {
        return ago(months, QStringLiteral("month"), QStringLiteral("months"));
    }
    auto days = past.date().daysTo(now.date());
    if (past.addDays(days) > now) {
        --days;
    }
    const auto weeks = days / 7;
    if (weeks >= 1) {
        return ago(weeks, QStringLiteral("week"), QStringLiteral("weeks"));
    }
    if (days >= 1) {
        return ago(days, QStringLiteral("day"), QStringLiteral("days"));
    }
    if (seconds >= 3600) {
        return ago(seconds / 3600, QStringLiteral("hour"), QStringLiteral("hours"));
    }
    if (seconds >= 60) {
        return ago(seconds / 60, QStringLiteral("min"), QStringLiteral("min"));
    }
    return ago(seconds, QStringLiteral("sec"), QStringLiteral("sec"));
}
QString WorkflowVersions::absoluteTime(const QDateTime &time) {
    if (!time.isValid()) {
        return QStringLiteral("—");
    }
    const auto local = time.toLocalTime();
    const QLocale locale;
    return locale.toString(local.date(), QStringLiteral("MMM d, yyyy")) + QStringLiteral(", ") + locale.toString(local.time(), QLocale::ShortFormat);
}
QString WorkflowVersions::saveType(const QVariantMap &row) {
    const auto declared = row.value("save_type").toString();
    if (QStringList{"manual", "autosave", "checkpoint", "restore"}.contains(declared)) {
        return declared;
    }
    const auto name = row.value("name").toString().toLower();
    if (name.isEmpty()) {
        return QStringLiteral("autosave");
    }
    for (const auto &type : {QStringLiteral("manual"), QStringLiteral("checkpoint"), QStringLiteral("restore")}) {
        if (name.contains(type)) {
            return type;
        }
    }
    return QStringLiteral("autosave");
}
QString WorkflowVersions::relativeLabel(const QString &iso, qint64 clock) const {
    const auto past = parseTimestamp(iso);
    if (!past.isValid()) {
        return tr("Time unavailable");
    }
    return relativeTime(past, QDateTime::fromMSecsSinceEpoch(clock, QTimeZone::UTC));
}
QString WorkflowVersions::absoluteLabel(const QString &iso) const {
    return absoluteTime(parseTimestamp(iso));
}
void WorkflowVersions::copyText(const QString &text) {
    QGuiApplication::clipboard()->setText(text);
    m_copied = text;
    m_copiedTimer.start();
    emit copiedChanged();
}
void WorkflowVersions::setClockSource(std::function<QDateTime()> source) {
    m_now = std::move(source);
    tickClock();
}
void WorkflowVersions::setClockInterval(int milliseconds) {
    m_clockInterval = milliseconds;
    scheduleClock();
}
void WorkflowVersions::tickClock() {
    m_clock = m_now().toMSecsSinceEpoch();
    emit clockChanged();
    scheduleClock();
}
void WorkflowVersions::scheduleClock() {
    if (m_rows.isEmpty()) {
        m_clockTimer.stop();
        return;
    }
    if (m_clockInterval > 0) {
        m_clockTimer.start(m_clockInterval);
        return;
    }
    // Labels count seconds for the first minute, then minutes.
    qint64 youngest = std::numeric_limits<qint64>::max();
    for (const auto &row : m_rows) {
        const auto created = parseTimestamp(row.toMap().value("created_at").toString());
        if (created.isValid()) {
            youngest = std::min(youngest, created.msecsTo(QDateTime::fromMSecsSinceEpoch(m_clock, QTimeZone::UTC)));
        }
    }
    m_clockTimer.start(youngest < 60000 ? 1000 : 15000);
}
void WorkflowVersions::selectVersionId(const QString &id) {
    for (int index = 0; index < m_rows.size(); ++index) {
        if (m_rows[index].toMap().value("id").toString() == id) {
            inspect(index);
            return;
        }
    }
}
void WorkflowVersions::createVersion(const QString &name) {
    if (!available()) {
        m_error = tr("Save this local workflow to a server first.");
        emit changed();
        return;
    }
    if (m_busy) {
        return;
    }
    if (!m_lockReason.isEmpty()) {
        m_error = m_lockReason;
        emit changed();
        return;
    }
    if (m_document->isReadOnly() || m_session->conflictPending() || m_session->saving()) {
        m_error = tr("Resolve server sync before saving a version.");
        emit changed();
        return;
    }
    const auto title = name.trimmed();
    const auto submit = [this, title] {
        QJsonObject input; // json-boundary: tRPC versions.create input payload
        if (!title.isEmpty()) {
            input.insert("name", title);
        }
        request(nodetool::documents::VersionCall::Create, input, [this](QJsonObject data) { // json-boundary: tRPC wire values
            if (data["id"].toString().isEmpty() || !data["version"].isDouble()) {
                m_error = tr("Invalid server response");
                return;
            }
            m_selectAfterLoad = data["id"].toString();
            reloadIfShowing("versions");
        });
    };
    m_session->flushDocumentNotification();
    if (!m_session->dirty()) {
        submit();
        return;
    }
    // The server snapshots its own row, so local edits must reach it first.
    m_busy = true;
    m_error.clear();
    emit changed();
    const auto epoch = m_epoch;
    // native-rules #1: shared_ptr<QList<Connection>> shared by lambda copies, no justification comment
    auto links = std::make_shared<QList<QMetaObject::Connection>>();
    const auto release = [this, links] {
        for (const auto &link : *links) {
            disconnect(link);
        }
    };
    links->append(connect(m_session, &WorkflowSession::saved, this, [this, epoch, release, submit] {
        release();
        if (epoch != m_epoch) {
            return;
        }
        m_busy = false;
        emit changed();
        submit();
    }));
    links->append(connect(m_session, &WorkflowSession::errorOccurred, this, [this, epoch, release](const QString &) {
        release();
        if (epoch != m_epoch) {
            return;
        }
        m_busy = false;
        emit changed();
    }));
    m_session->save();
}
namespace {
// Items in first-seen order with the last duplicate's value, as a JavaScript Map keeps them.
template <typename T>
struct OrderedItems {
    QStringList order;
    QHash<QString, T> items;
    void insert(const QString &key, T item)
    {
        if (!items.contains(key)) {
            order.append(key);
        }
        items.insert(key, std::move(item));
    }
};

QString edgeKeyTyped(const schema::GraphEdge &edge)
{
    const auto srcHandle = edge.sourceHandle.isEmpty() ? QStringLiteral("default") : edge.sourceHandle;
    const auto tgtHandle = edge.targetHandle.isEmpty() ? QStringLiteral("default") : edge.targetHandle;
    const QJsonArray parts{edge.source, srcHandle, edge.target, tgtHandle}; // json-boundary: canonical JSON tuple key matching computeGraphDiff
    return QString::fromUtf8(QJsonDocument(parts).toJson(QJsonDocument::Compact)); // json-boundary: canonical JSON tuple key matching computeGraphDiff
}

// Keys of the first object, then the keys only the second has, each sorted by name.
QStringList keyUnion(const QJsonObject &first, const QJsonObject &second) // json-boundary: dynamic property map diff
{
    QStringList keys = first.keys();
    for (const auto &key : second.keys()) {
        if (!first.contains(key)) {
            keys.append(key);
        }
    }
    return keys;
}

void appendChanges(QVariantList &changes, const QJsonObject &first, const QJsonObject &second) // json-boundary: dynamic property map diff
{
    for (const auto &key : keyUnion(first, second)) {
        if (first[key] != second[key]) {
            changes.append(QVariantMap{{"key", key}, {"oldValue", first[key].toVariant()}, {"newValue", second[key].toVariant()}});
        }
    }
}

QVariantList nodeChangesTyped(const schema::GraphNode &before, const schema::GraphNode &after)
{
    const auto beforeJson = before.toJson(); // json-boundary: QML version diff change payload
    const auto afterJson = after.toJson(); // json-boundary: QML version diff change payload
    QVariantList changes;
    appendChanges(changes, beforeJson["data"].toObject(), afterJson["data"].toObject());
    appendChanges(changes, beforeJson["dynamic_properties"].toObject(), afterJson["dynamic_properties"].toObject());
    appendChanges(changes, {{"parent_id", beforeJson["parent_id"]}}, {{"parent_id", afterJson["parent_id"]}});
    for (const auto &key : {"dynamic_inputs", "dynamic_outputs"}) {
        appendChanges(changes, {{key, beforeJson[key].toObject()}}, {{key, afterJson[key].toObject()}});
    }
    // Selection and stacking order are saved with the node but are not edits.
    auto layoutBefore = beforeJson["ui_properties"].toObject();
    auto layoutAfter = afterJson["ui_properties"].toObject();
    for (const auto &key : {"selected", "zIndex"}) {
        layoutBefore.remove(key);
        layoutAfter.remove(key);
    }
    appendChanges(changes, {{"ui_properties", layoutBefore}}, {{"ui_properties", layoutAfter}});
    return changes;
}
}

QVariantMap WorkflowVersions::graphDiffTyped(const schema::Graph &oldGraph, const schema::Graph &newGraph)
{
    QVariantMap result;
    bool any = false;
    {
        OrderedItems<schema::GraphNode> before, after;
        for (const auto &box : oldGraph.nodes) { before.insert(box.get().id, box.get()); }
        for (const auto &box : newGraph.nodes) { after.insert(box.get().id, box.get()); }
        QVariantList added, removed, modified;
        for (const auto &key : after.order) {
            const auto &next = after.items[key];
            if (!before.items.contains(key)) {
                added.append(next.toJson().toVariantMap());
                continue;
            }
            const auto &old = before.items[key];
            const auto changes = nodeChangesTyped(old, next);
            if (!changes.isEmpty()) {
                modified.append(QVariantMap{{"id", key}, {"type", next.type}, {"changes", changes}});
            }
        }
        for (const auto &key : before.order) {
            if (!after.items.contains(key)) {
                removed.append(before.items[key].toJson().toVariantMap());
            }
        }
        result.insert(QStringLiteral("addedNodes"), added);
        result.insert(QStringLiteral("removedNodes"), removed);
        result.insert(QStringLiteral("modifiedNodes"), modified);
        any = any || !added.isEmpty() || !removed.isEmpty() || !modified.isEmpty();
    }
    {
        OrderedItems<schema::GraphEdge> before, after;
        for (const auto &box : oldGraph.edges) { before.insert(edgeKeyTyped(box.get()), box.get()); }
        for (const auto &box : newGraph.edges) { after.insert(edgeKeyTyped(box.get()), box.get()); }
        QVariantList added, removed, modified;
        for (const auto &key : after.order) {
            const auto &next = after.items[key];
            if (!before.items.contains(key)) {
                added.append(next.toJson().toVariantMap());
                continue;
            }
            const auto &old = before.items[key];
            QVariantList changes;
            appendChanges(changes, old.toJson(), next.toJson());
            if (!changes.isEmpty()) {
                modified.append(QVariantMap{{"id", key}, {"type", next.extras.value(QLatin1String("type")).toString()}, {"changes", changes}});
            }
        }
        for (const auto &key : before.order) {
            if (!after.items.contains(key)) {
                removed.append(before.items[key].toJson().toVariantMap());
            }
        }
        result.insert(QStringLiteral("addedEdges"), added);
        result.insert(QStringLiteral("removedEdges"), removed);
        result.insert(QStringLiteral("modifiedEdges"), modified);
        any = any || !added.isEmpty() || !removed.isEmpty() || !modified.isEmpty();
    }
    result.insert(QStringLiteral("hasChanges"), any);
    return result;
}

QVariantMap WorkflowVersions::graphDiff(const QJsonObject &oldGraph, const QJsonObject &newGraph) // json-boundary: legacy JSON overload
{
    return graphDiffTyped(schema::Graph::fromJson(oldGraph), schema::Graph::fromJson(newGraph));
}

QVariantMap WorkflowVersions::comparison() const
{
    if (m_diffValid) {
        return m_diff;
    }
    const auto inspected = m_selected.valid ? m_selected.typedGraph : schema::Graph{};
    auto before = m_document->typedGraph();
    auto after = inspected;
    int oldVersion = 0;
    int newVersion = m_selected.version;
    if (m_compareIndex >= 0 && m_compareIndex < m_rows.size()) {
        const auto otherRow = m_rows[m_compareIndex].toMap();
        const auto otherVersion = otherRow.value(QStringLiteral("version")).toInt();
        const auto otherGraph = schema::Graph::fromJson(QJsonObject::fromVariantMap(otherRow.value(QStringLiteral("graph")).toMap())); // json-boundary: QML row graph map decode
        // The web compares the lower version number with the higher one (VersionHistoryPanel.tsx, `diff`).
        if (otherVersion > newVersion) {
            before = inspected;
            after = otherGraph;
            oldVersion = newVersion;
            newVersion = otherVersion;
        } else {
            before = otherGraph;
            oldVersion = otherVersion;
        }
    }
    m_diff = graphDiffTyped(before, after);
    m_diff.insert("oldGraph", before.toJson().toVariantMap());
    m_diff.insert("newGraph", after.toJson().toVariantMap());
    // Version 0 stands for the current document.
    m_diff.insert("oldVersion", oldVersion);
    m_diff.insert("newVersion", newVersion);
    m_diffValid = true;
    return m_diff;
}

void WorkflowVersions::deselect()
{
    m_selectedIndex = -1;
    m_compareIndex = -1;
    m_selected = {};
    m_preview.clear();
    emit changed();
}

void WorkflowVersions::reloadIfShowing(const QString &kind)
{
    // Queued so the reply that triggered it finishes first. A panel opened meanwhile owns the data.
    QMetaObject::invokeMethod(this, [this, kind] {
        if (m_panel == kind) {
            load(kind);
        }
    }, Qt::QueuedConnection);
}

void WorkflowVersions::deleteSelected() {
 if (!m_selected.valid) { return; }
 request(nodetool::documents::VersionCall::Delete, {{"version_id", m_selected.id}}, [this](QJsonObject) { reloadIfShowing("versions"); }); // json-boundary: tRPC wire values
}
WorkflowVersions::WorkflowVersions(WorkflowSession *session, WorkflowDocument *document, QObject *parent)
 : QObject(parent), m_session(session), m_document(document), m_documents(session->host() ? session->host()->documents() : nullptr) {
 connect(this, &WorkflowVersions::changed, this, [this] { m_diffValid = false; });
 m_clockTimer.setSingleShot(true);
 connect(&m_clockTimer, &QTimer::timeout, this, &WorkflowVersions::tickClock);
 m_copiedTimer.setSingleShot(true);
 m_copiedTimer.setInterval(2000);
 connect(&m_copiedTimer, &QTimer::timeout, this, [this] { m_copied.clear(); emit copiedChanged(); });
 m_clock = m_now().toMSecsSinceEpoch();
 connect(session, &WorkflowSession::serverChanged, this, [this] { reset(); m_documents = {}; });
 connect(session, &WorkflowSession::hostChanged, this, [this](const std::shared_ptr<EditorHost> &host) { m_documents = host ? host->documents() : nullptr; });
 connect(session, &WorkflowSession::stateChanged, this, [this] {
  const auto id = available() ? m_session->workflow()["id"].toString() : QString{};
  if (id != m_id) { reset(); m_id = id; }
  emit changed();
 });
 connect(session, &WorkflowSession::workflowOpened, this, [this] { reset(); m_id = available() ? m_session->workflow()["id"].toString() : QString{}; });
 connect(session, &WorkflowSession::saved, this, [this] {
  if (m_panel == QLatin1String("metadata") && available()) { loadTriggers(); }
 });
 connect(document, &WorkflowDocument::changed, this, &WorkflowVersions::changed);
 connect(session, &WorkflowSession::errorOccurred, this, [this](const QString &error) { m_error = error; emit changed(); });
}
void WorkflowVersions::finishRestore() {
 if (!m_restoreAutosave.has_value()) { return; }
 const bool autosave = *m_restoreAutosave;
 m_restoreAutosave.reset();
 m_session->setVersionRestoreBusy(false);
 m_session->setAutosaveEnabled(autosave);
}
void WorkflowVersions::reset() { ++m_epoch; m_selectAfterLoad.clear(); m_pendingLoad.clear(); m_clockTimer.stop(); m_tasks.clear(); m_busy = false; finishRestore(); m_triggersBusy = false; m_rows.clear(); m_triggers.clear(); m_selectedIndex = -1; m_compareIndex = -1; m_selected = {}; m_preview.clear(); m_error.clear(); emit changed(); }
void WorkflowVersions::request(nodetool::documents::VersionCall call, QJsonObject input, std::function<void(QJsonObject)> done) { // json-boundary: workflows.versions.* wire values
 if (m_busy) { return; }
 if (!available()) { m_error = tr("Save this local workflow to a server first."); emit changed(); return; }
 input.insert("id", m_id);
 // A local host binds without hostChanged, so the session's host fills an empty binding.
 if (!m_documents && m_session->host()) { m_documents = m_session->host()->documents(); }
 if (!m_documents) { m_error = tr("Connect to a server to see versions."); emit changed(); return; }
 m_busy = true; m_error.clear(); emit changed();
 const auto epoch = m_epoch;
 const auto body = QJsonDocument(input).toJson(QJsonDocument::Compact); // json-boundary: workflows.versions.* input
 const auto view = std::as_bytes(std::span(body.constData(), static_cast<std::size_t>(body.size())));
 m_tasks.add(m_documents->workflowVersions(call, nodetool::Bytes(std::vector<std::byte>(view.begin(), view.end()))).then(m_receiver, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<nodetool::Bytes> reply) {
  if (!self || epoch != self->m_epoch) { return; }
  if (!reply) {
   const auto code = reply.error().code;
   self->m_error = code == nodetool::Errc::NotGranted ? tr("Permission denied. Versions require editor access.")
                 : code == nodetool::Errc::Corrupt ? tr("Invalid server response")
                 : tr("Server request failed: ") + QString::fromStdString(reply.error().message);
  } else {
   const auto bytes = reply.value().view();
   const QByteArray text(reinterpret_cast<const char *>(bytes.data()), static_cast<qsizetype>(bytes.size())); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
   const auto data = QJsonDocument::fromJson(text); // json-boundary: workflows.versions.* reply
   // A null reply carries no data, as an object with no members.
   if (!data.isObject() && text.trimmed() != "null") { self->m_error = tr("Invalid server response"); }
   else { done(data.object()); }
  }
  self->m_busy = false; self->finishRestore(); emit self->changed();
  // A panel opened while this request ran asked for its own data. Fetch it now.
  if (!self->m_pendingLoad.isEmpty()) { self->load(std::exchange(self->m_pendingLoad, QString{})); }
 }));
}
void WorkflowVersions::load(const QString &kind) {
 m_panel = kind;
 m_rows.clear(); m_selectedIndex = -1; m_compareIndex = -1; m_selected = {}; m_preview.clear();
 m_pendingLoad.clear();
 if (kind == "metadata") {
  m_error = available() ? QString{} : tr("Save this local workflow to a server first.");
  emit changed();
  if (available()) { loadTriggers(); }
  return;
 }
 if (m_busy) { m_pendingLoad = kind; emit changed(); return; }
 request(nodetool::documents::VersionCall::List, {}, [this, kind](QJsonObject data) { // json-boundary: tRPC wire values
  // The reply is for a panel that is no longer shown. Its data must not replace the current panel's.
  if (m_panel != kind) { return; }
  {
   for (const auto &entry : data["versions"].toArray()) {
    auto row = entry.toObject().toVariantMap();
    row.insert("size_bytes", QJsonDocument(entry.toObject()["graph"].toObject()).toJson(QJsonDocument::Compact).size()); // json-boundary: serialized version graph byte size
    const auto type = saveType(row);
    row.insert("save_type", type);
    row.insert("save_label", type == "autosave" ? tr("Auto") : type == "restore" ? tr("Restored") : type == "checkpoint" ? tr("Checkpoint") : tr("Manual"));
    m_rows.append(row);
   }
   tickClock();
   if (!m_selectAfterLoad.isEmpty()) {
    const auto id = m_selectAfterLoad;
    m_selectAfterLoad.clear();
    selectVersionId(id);
   }
  }
 });
}
void WorkflowVersions::setLockReason(const QString &reason) {
 if (m_lockReason == reason) { return; }
 m_lockReason = reason; emit changed();
}
void WorkflowVersions::inspect(int index) {
 if (index < 0 || index >= m_rows.size()) { return; }
 m_selectedIndex = index;
 const auto row = m_rows[index].toMap();
 const auto rawGraphObj = QJsonObject::fromVariantMap(row.value(QStringLiteral("graph")).toMap()); // json-boundary: QML version graph preview formatting
 m_selected = {row.value(QStringLiteral("id")).toString(), row.value(QStringLiteral("version")).toInt(),
               schema::Graph::fromJson(rawGraphObj), row.value(QStringLiteral("graph")).toMap(), true};
 m_preview = QString::fromUtf8(QJsonDocument(rawGraphObj).toJson()); emit changed(); // json-boundary: human-readable JSON preview string
}
void WorkflowVersions::restore(bool confirmDirty) {
 // Another app holds the project lock, so the server must not rewrite the workflow file.
 if (m_busy) { return; }
 if (!m_lockReason.isEmpty()) { m_error = m_lockReason; emit changed(); return; }
 if (!available()) { m_error = tr("Save this local workflow to a server first."); emit changed(); return; }
 if (!m_selected.valid || m_session->saving() || m_session->conflictPending() || m_document->isReadOnly()) { m_error = tr("Resolve server sync before restoring."); emit changed(); return; }
 if (m_session->dirty() && !confirmDirty) { m_error = tr("Unsaved work: confirm replacement. Undo retains the current graph."); emit changed(); return; }
 const auto before = m_document->typedSnapshot();
 // Keep autosave paused through the request. finishRestore() restores the preference on completion or reset.
 m_restoreAutosave = m_session->autosaveEnabled();
 m_session->setAutosaveEnabled(false);
 m_session->setVersionRestoreBusy(true);
 request(nodetool::documents::VersionCall::Restore, {{"version", m_selected.version}}, [this, before](QJsonObject data) { // json-boundary: tRPC wire values
  if (m_document->typedSnapshot() != before) { m_error = tr("Document changed during restore. Compare server sync before continuing."); m_session->refreshRemoteWorkflow(); return; }
  if (data["id"].toString() != before.id || data["updated_at"].toString().isEmpty() || !data["graph"].isObject()) { m_error = tr("Invalid restore response. Local work is preserved."); return; }
  const auto result = m_document->applyCommand({{"op", "replaceGraph"}, {"graph", data["graph"]}}, tr("Restore workflow version"));
  if (!result) { m_error = result.error; m_session->refreshRemoteWorkflow(); return; }
  m_session->acknowledgeRestoredVersion(data);
 });
 if (!m_busy) { finishRestore(); }
}
void WorkflowVersions::saveMetadata(const QVariantMap &patch) {
 if (!available() || m_busy || m_session->saving() || m_session->conflictPending()) { m_error = tr("Server workflow is unavailable or needs sync."); emit changed(); return; }
 QJsonObject staged; // json-boundary: validated QML metadata patch
 for (const auto *key : {"name", "description", "tags", "run_mode", "workspace_id", "tool_name"}) {
  const QString field = QString::fromLatin1(key);
  if (!patch.contains(field)) { continue; }
  const auto converted = nt::qtjson::qmlVariantToJson(patch[field]);
  if (!converted) {
   m_error = tr("Invalid metadata field '%1': %2").arg(field, converted.error);
   emit changed();
   return;
  }
  auto value = converted.value; // json-boundary: QML metadata patch conversion
  if (field == QLatin1String("tool_name")) { value = value.toString().remove(QRegularExpression("[^A-Za-z0-9_]")); }
  if (field == QLatin1String("workspace_id") && value.toString().isEmpty()) { value = QJsonValue::Null; } // json-boundary: explicit null workspace_id clear
  staged.insert(field, value);
 }
 if (staged.contains("name") && staged["name"].toString().trimmed().isEmpty()) { m_error = tr("Enter a workflow name."); emit changed(); return; }
 if (staged.contains("run_mode") && !QStringList{"workflow", "chat", "app", "tool"}.contains(staged["run_mode"].toString())) { m_error = tr("Run mode must be workflow, chat, app or tool."); emit changed(); return; }
 m_error.clear();
 if (staged.isEmpty()) { emit changed(); return; }
 auto snapshot = m_document->snapshot();
 for (auto it = staged.constBegin(); it != staged.constEnd(); ++it) {
  snapshot.insert(it.key(), it.value());
 }
 m_document->reconcileMetadata(snapshot); m_session->save();
}

void WorkflowVersions::triggerCall(const QString &method, const QJsonObject &params, bool mutation, std::function<void(QJsonValue)> done) { // json-boundary: triggers.* / jobs.trigger* wire values
 auto host = m_session->host();
 if (!host || host->revoked()) {
  m_error = tr("Connect to a server or local daemon to manage triggers.");
  emit changed();
  return;
 }
 if (!hasDaemon(host) && host->isLocal()) {
  m_triggers.clear();
  emit changed();
  return;
 }
 auto op = hasDaemon(host)
     ? daemonCallJson(host, method, params)
     : (mutation ? host->rpc().mutate(method, params) : host->rpc().query(method, params));
 m_triggersBusy = true;
 m_error.clear();
 emit changed();
 const auto epoch = m_epoch;
 m_tasks.add(std::move(op).then(m_receiver, [self = QPointer(this), epoch, done = std::move(done)](nodetool::Result<QJsonValue> reply) {
  if (!self || epoch != self->m_epoch) { return; }
  self->m_triggersBusy = false;
  if (!reply) {
   self->m_error = QString::fromStdString(reply.error().message);
  } else {
   done(reply.value());
  }
  emit self->changed();
 }));
}

WorkflowTriggersModel::WorkflowTriggersModel(QObject *parent) : QAbstractListModel(parent) {}

int WorkflowTriggersModel::rowCount(const QModelIndex &parent) const {
 return parent.isValid() ? 0 : static_cast<int>(m_rows.size());
}

QVariant WorkflowTriggersModel::data(const QModelIndex &index, int role) const {
 if (!index.isValid() || index.row() < 0 || index.row() >= static_cast<int>(m_rows.size())) { return {}; }
 const auto &row = m_rows[static_cast<std::size_t>(index.row())];
 switch (role) {
  case TriggerIdRole: return row.id;
  case NodeIdRole: return row.nodeId;
  case KindLabelRole: return row.kindLabel;
  case ScheduleLabelRole: return row.scheduleLabel;
  case EnabledRole: return row.enabled;
  case DisabledReasonRole: return row.disabledReason;
  case NextFireAtRole: return row.nextFireAt;
  case LastFiredAtRole: return row.lastFiredAt;
  case LastErrorRole: return row.lastError;
  case RunCountRole: return row.runCount;
  default: return {};
 }
}

QHash<int, QByteArray> WorkflowTriggersModel::roleNames() const {
 return {
     {TriggerIdRole, QByteArrayLiteral("triggerId")},
     {NodeIdRole, QByteArrayLiteral("nodeId")},
     {KindLabelRole, QByteArrayLiteral("kindLabel")},
     {ScheduleLabelRole, QByteArrayLiteral("scheduleLabel")},
     {EnabledRole, QByteArrayLiteral("triggerEnabled")},
     {DisabledReasonRole, QByteArrayLiteral("disabledReason")},
     {NextFireAtRole, QByteArrayLiteral("nextFireAt")},
     {LastFiredAtRole, QByteArrayLiteral("lastFiredAt")},
     {LastErrorRole, QByteArrayLiteral("lastError")},
     {RunCountRole, QByteArrayLiteral("runCount")},
 };
}

void WorkflowTriggersModel::setRows(std::vector<WorkflowTriggerRow> rows) {
 beginResetModel();
 m_rows = std::move(rows);
 endResetModel();
}

void WorkflowTriggersModel::clear() {
 if (m_rows.empty()) { return; }
 beginResetModel();
 m_rows.clear();
 endResetModel();
}

void WorkflowVersions::loadTriggers() {
 if (!available() || m_id.isEmpty()) {
  m_triggers.clear();
  emit changed();
  return;
 }
 triggerCall(QStringLiteral("triggers.listByWorkflow"), {{QStringLiteral("workflowId"), m_id}}, false, [this](QJsonValue value) { // json-boundary: triggers.listByWorkflow wire value
  std::vector<WorkflowTriggerRow> list;
  const auto items = value.toObject().value(QStringLiteral("triggers")).toArray();
  list.reserve(static_cast<std::size_t>(items.size()));
  for (const auto &entry : items) {
   const auto obj = entry.toObject();
   const auto kind = obj.value(QStringLiteral("kind")).toString();
   QString scheduleLabel;
   const auto cronExpr = obj.value(QStringLiteral("cron_expr")).toString();
   const auto cronTz = obj.value(QStringLiteral("cron_tz")).toString();
   const auto intervalSec = obj.value(QStringLiteral("interval_seconds")).toDouble();
   if (!cronExpr.isEmpty()) {
    scheduleLabel = cronTz.isEmpty() ? cronExpr : QStringLiteral("%1 (%2)").arg(cronExpr, cronTz);
   } else if (intervalSec > 0.0) {
    scheduleLabel = tr("Every %1s").arg(QString::number(intervalSec));
   }
   WorkflowTriggerRow row;
   row.id = obj.value(QStringLiteral("id")).toString();
   row.nodeId = obj.value(QStringLiteral("node_id")).toString();
   row.kindLabel = kind == QLatin1String("schedule") ? tr("Schedule")
                   : kind == QLatin1String("file_watch") ? tr("File Watch")
                   : kind == QLatin1String("manual") ? tr("Manual")
                   : kind == QLatin1String("webhook") ? tr("Webhook") : kind;
   row.scheduleLabel = scheduleLabel;
   row.enabled = obj.value(QStringLiteral("enabled")).toBool();
   row.disabledReason = obj.value(QStringLiteral("disabled_reason")).toString();
   row.nextFireAt = obj.value(QStringLiteral("next_fire_at")).toString();
   row.lastFiredAt = obj.value(QStringLiteral("last_fired_at")).toString();
   row.lastError = obj.value(QStringLiteral("last_error")).toString();
   row.runCount = obj.value(QStringLiteral("run_count")).toInt();
   list.push_back(std::move(row));
  }
  m_triggers.setRows(std::move(list));
 });
}

void WorkflowVersions::startTrigger(const QString &id) {
 if (id.isEmpty()) { return; }
 triggerCall(QStringLiteral("jobs.triggerStart"), {{QStringLiteral("id"), id}}, true, [this](QJsonValue) { loadTriggers(); }); // json-boundary: jobs.triggerStart wire value
}

void WorkflowVersions::stopTrigger(const QString &id) {
 if (id.isEmpty()) { return; }
 triggerCall(QStringLiteral("jobs.triggerStop"), {{QStringLiteral("id"), id}}, true, [this](QJsonValue) { loadTriggers(); }); // json-boundary: jobs.triggerStop wire value
}

void WorkflowVersions::fireTrigger(const QString &id) {
 if (id.isEmpty()) { return; }
 triggerCall(QStringLiteral("triggers.fire"), {{QStringLiteral("registrationId"), id}}, true, [this](QJsonValue) { loadTriggers(); }); // json-boundary: triggers.fire wire value
}
}
