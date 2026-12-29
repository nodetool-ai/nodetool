#include "StoryWorkspace.h"
#include "StoryDrafts.h"
#include "StoryboardSceneModel.h"
#include "StoryboardShotModel.h"
#include "StoryboardTextDraft.h"
#include "documentservice/DocumentServiceClient.h"
#include "documentservice/SharedDocumentLauncher.h"
#include "qt-json/DocumentJson.h"
#include "qt-json/OrderedJson.h"
#include "storyboard/storyboard_core.h"
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QJsonArray>
#include <QMetaType>
#include <QSet>
#include <QUuid>
#include <cmath>
#include <cstdint>
#include <limits>
#include <string>
#include <utility>

namespace {
constexpr std::size_t kMaxLocalHistory = 64;

using nodetool::document_cores::savejson::Ordered;
using nodetool::document_cores::storyboard::StoryboardDocumentCore;

std::string dumpExactJson(const Ordered& value) {
    return nodetool::document_cores::savejson::stringifyExact(value, 0);
}

bool applyStoryboardDelta(QJsonObject& resource, QByteArray& document, const QJsonObject& frame) {
    if (frame.value(u"kind").toString() != u"storyboard" ||
        !resource.value(u"document").toObject().value(u"shots").isArray()) {
        return false;
    }
    QJsonObject delta = frame;
    if (delta.value(u"shots").isObject()) {
        auto shotsDelta = delta.value(u"shots").toObject();
        const auto orderVal = shotsDelta.value(u"order");
        if (!shotsDelta.contains(u"orderIds") && orderVal.isArray()) {
            const auto orderArr = orderVal.toArray();
            if (!orderArr.isEmpty() && orderArr.first().isString()) {
                shotsDelta.insert(u"orderIds", orderArr);
                shotsDelta.remove(u"order");
                delta.insert(u"shots", shotsDelta);
            }
        }
    }
    const auto source = nt::qtjson::withDocument(resource, document);
    auto deltaOrd = nt::qtjson::toOrdered(delta);
    if (source.isEmpty() || !deltaOrd) { return false; }
    StoryboardDocumentCore core;
    const auto initRes = core.init(source.toStdString());
    if (!initRes.ok) { return false; }
    const auto res = core.applyDelta(dumpExactJson(deltaOrd.value));
    if (!res.ok) { return false; }
    auto outJson = nt::qtjson::toQJson(res.document);
    if (!outJson || !outJson.value.isObject()) { return false; }
    if (!res.document.contains("document")) { return false; }
    document = QByteArray::fromStdString(dumpExactJson(res.document.at("document")));
    resource = outJson.value.toObject();
    return true;
}

template <typename Result, typename... Arguments>
Result invoke(QObject* target, const char* method, Result fallback, Arguments... arguments) {
    Result result = fallback;
    if (target && !QMetaObject::invokeMethod(target, method, Qt::DirectConnection, qReturnArg(result), arguments...)) { return fallback; }
    return result;
}
QJsonValue scriptLineText(const QJsonObject& resource, const QString& lineId) {
    for (const auto& section : resource.value(u"document").toObject().value(u"sections").toArray()) {
        for (const auto& item : section.toObject().value(u"lines").toArray()) {
            const auto line = item.toObject();
            if (line.value(u"id") == lineId) { return line.value(u"text"); }
        }
    }
    return QJsonValue(QJsonValue::Undefined);
}

struct ScriptRows {
    QHash<QString, QJsonObject> rows;
    QJsonArray order;

    bool insert(QJsonObject row) {
        const auto id = row.value(u"id").toString();
        if (id.isEmpty() || rows.contains(id)) { return false; }
        rows.insert(id, std::move(row));
        order.append(id);
        return true;
    }

    bool apply(const QJsonObject& delta) {
        for (const auto& value : delta.value(u"removed").toArray()) {
            if (!rows.remove(value.toString())) { return false; }
        }
        QSet<QString> patched;
        for (const auto& value : delta.value(u"fields").toArray()) {
            const auto edit = value.toObject();
            const auto id = edit.value(u"id").toString();
            if (id.isEmpty() || patched.contains(id) || !edit.value(u"set").isObject() ||
                !edit.value(u"unset").isArray()) { return false; }
            patched.insert(id);
            auto& row = rows[id];
            const auto set = edit.value(u"set").toObject();
            for (auto it = set.constBegin(); it != set.constEnd(); ++it) { row.insert(it.key(), it.value()); }
            for (const auto& field : edit.value(u"unset").toArray()) { row.remove(field.toString()); }
            if (row.value(u"id") != id) { return false; }
        }
        if (delta.contains(u"order")) {
            if (!delta.value(u"order").isArray()) { return false; }
            order = delta.value(u"order").toArray();
        }
        return true;
    }

    bool append(const QJsonArray& ids, QSet<QString>& seen, QJsonArray& output) const {
        for (const auto& value : ids) {
            const auto id = value.toString();
            if (seen.contains(id) || !rows.contains(id)) { return false; }
            seen.insert(id);
            output.append(rows.value(id));
        }
        return true;
    }
};

bool applyScriptDelta(QJsonObject& document, const QJsonObject& frame) {
    ScriptRows sections, lines, cast;
    QHash<QString, QJsonArray> lineOrder;
    for (const auto& value : document.value(u"sections").toArray()) {
        auto section = value.toObject();
        QJsonArray ids;
        for (const auto& line : section.take("lines").toArray()) {
            ids.append(line.toObject().value(u"id"));
            if (!lines.insert(line.toObject())) { return false; }
        }
        lineOrder.insert(section.value(u"id").toString(), ids);
        if (!sections.insert(std::move(section))) { return false; }
    }
    for (const auto& value : document.value(u"cast").toArray()) {
        if (!cast.insert(value.toObject())) { return false; }
    }
    const auto castDelta = frame.value(u"cast").toObject();
    if (!sections.apply(frame.value(u"sections").toObject()) || !lines.apply(frame.value(u"lines").toObject()) ||
        !cast.apply(castDelta)) { return false; }
    for (const auto& value : frame.value(u"lineOrder").toArray()) {
        const auto row = value.toObject();
        const auto id = row.value(u"sectionId").toString();
        if (!sections.rows.contains(id) || !row.value(u"ids").isArray()) { return false; }
        lineOrder.insert(id, row.value(u"ids").toArray());
    }
    QSet<QString> seenSections, seenLines, seenCast;
    QJsonArray nextSections, nextCast;
    if (!sections.append(sections.order, seenSections, nextSections) || seenSections.size() != sections.rows.size() ||
        !cast.append(cast.order, seenCast, nextCast) || seenCast.size() != cast.rows.size()) { return false; }
    for (qsizetype i = 0; i < nextSections.size(); ++i) {
        auto section = nextSections.at(i).toObject();
        const auto id = section.value(u"id").toString();
        QJsonArray nextLines;
        if (!lineOrder.contains(id) || !lines.append(lineOrder.value(id), seenLines, nextLines)) { return false; }
        section.insert("lines", nextLines);
        nextSections[i] = section;
    }
    if (seenLines.size() != lines.rows.size()) { return false; }
    document.insert("sections", nextSections);
    if (castDelta.value(u"present").toBool(document.contains(u"cast"))) { document.insert("cast", nextCast); }
    else { document.remove("cast"); }
    return true;
}

}
StoryWorkspace::StoryWorkspace(QObject* parent) : QObject(parent) {
    m_draftRefresh.setInterval(2000);
    connect(&m_draftRefresh, &QTimer::timeout, this, &StoryWorkspace::refreshDraftProtection);
    m_shotModel = std::make_unique<StoryboardShotModel>(this);
    m_sceneModel = std::make_unique<StoryboardSceneModel>(this);
    m_textDraft = std::make_unique<StoryboardTextDraft>(this);
    connect(this, &StoryWorkspace::resourceChanged, this, &StoryWorkspace::syncProjectionModels);
    connect(m_textDraft.get(), &StoryboardTextDraft::stateChanged, this, [this] {
        const bool pending = hasPendingTextDraft();
        if (pending != m_observedTextDraftPending) {
            m_observedTextDraftPending = pending;
            emit changed();
        }
    });
}

void StoryWorkspace::syncProjectionModels() {
    ++m_resourceRevision;
    const QJsonObject active = activeResource();
    const QString docId = active.value(u"id").toString();
    const QJsonObject doc = active.value(u"document").toObject();
    if (!docId.isEmpty() && doc.value(u"shots").isArray()) {
        const auto projection = nt::storyboard::projectStoryboardDocument(doc);
        m_shotModel->sync(docId, projection);
        m_sceneModel->sync(docId, projection);
    } else {
        const nt::storyboard::StoryboardProjection empty;
        m_shotModel->sync({}, empty);
        m_sceneModel->sync({}, empty);
    }
}
StoryWorkspace::~StoryWorkspace() { releaseDraftProtection(); }

bool StoryWorkspace::openDocumentService(int port, const QString& token) {
    if (m_service || port < 1 || port > 65535 || token.isEmpty() || token.size() > 128 ||
        busy() || !m_submitting.isEmpty() || hasUnsavedChanges()) {
        return false;
    }
    releaseDraftProtection();
    clearLocalHistory();
    m_error.clear();
    m_serviceKey = key();
    m_serviceResource = current();
    m_projectBase = controllerResource();
    m_projectBaseVerified = false;
    m_serviceObservedResource = m_serviceResource;
    return connectDocumentService(static_cast<quint16>(port), token);
}

bool StoryWorkspace::connectDocumentService(quint16 port, const QString& token) {
    using Client = nt::documentservice::DocumentServiceClient;
    const QPointer<StoryWorkspace> self(this);
    m_service = std::make_unique<Client>(port, token,
        [self](Client::Frame frame, const QJsonObject& payload) {
            return self && (frame == Client::Frame::Snapshot ? self->receiveServiceSnapshot(payload) : self->receiveServiceDelta(payload));
        }, Client::EditPolicy::Ordered);
    connect(m_service.get(), &Client::stateChanged, this, &StoryWorkspace::serviceStateChanged);
    return m_service->reconnect();
}

bool StoryWorkspace::reconnectDocumentService() {
    if (!m_service || m_service->ready() || m_relaunching) { return false; }
    if (m_localServiceLaunch.isEmpty() || m_service->editsRetained()) { return m_service->reconnect(); }
    const auto kind = m_serviceResource.value(u"document").toObject().contains(u"shots")
        ? QStringLiteral("storyboard") : QStringLiteral("script");
    const auto requestedKey = m_serviceKey;
    const QPointer<StoryWorkspace> self(this);
    m_relaunching = true;
    nt::documentservice::launchSharedDocument(m_localServiceLaunch.value(QStringLiteral("binary")).toString(),
        m_localServiceLaunch.value(QStringLiteral("input")).toString(),
        m_localServiceLaunch.value(QStringLiteral("state")).toString(), kind, this,
        [self, requestedKey](quint16 port, const QString& token) {
            if (!self) { return; }
            self->m_relaunching = false;
            if (self->m_serviceKey != requestedKey || !self->m_service || self->m_service->ready()) { return; }
            if (port == 0) {
                self->m_attachmentError = QStringLiteral("The shared document service could not restart. Its checkpoint remains on disk.");
                emit self->changed();
                return;
            }
            self->m_attachmentError.clear();
            self->connectDocumentService(port, token);
        });
    return true;
}
bool StoryWorkspace::editScript(const QString& operation, const QJsonObject& payload) {
    return serviceCanEdit() && m_serviceResource.value(u"document").toObject().value(u"sections").isArray() &&
        m_service->edit(operation, payload);
}

bool StoryWorkspace::dispatchServiceStoryboardOp(const QString& operation, const QJsonObject& payload) {
    if (!serviceCanEdit() || !m_serviceResource.value(u"document").toObject().value(u"shots").isArray()) {
        return false;
    }
    m_error.clear();
    if (operation == u"replaceStoryboard") {
        const auto bytes = nt::qtjson::exactJson(payload.value(u"document"), m_serviceDocument);
        if (bytes.isEmpty()) {
            m_error = tr("The storyboard could not be encoded.");
            emit changed();
            return false;
        }
        return m_service->edit(operation, payload, {}, {}, bytes);
    }
    return m_service->edit(operation, payload);
}

bool StoryWorkspace::editStoryboard(const QString& operation, const QJsonObject& payload) {
    if (operation.trimmed().isEmpty()) { return false; }
    auto opOrd = nt::qtjson::toOrdered(payload);
    if (!opOrd || !opOrd.value.is_object()) {
        m_error = !opOrd ? opOrd.error : QStringLiteral("Storyboard edit payload must be an object.");
        emit changed();
        return false;
    }
    if (m_service) { return dispatchServiceStoryboardOp(operation, payload); }
    const auto active = activeResource();
    if (!active.value(u"document").toObject().value(u"shots").isArray()) {
        m_error = QStringLiteral("Open a storyboard before editing it.");
        emit changed();
        return false;
    }
    const auto source = nt::qtjson::withDocument(active, activeDocumentBytes());
    if (source.isEmpty()) {
        m_error = tr("The storyboard could not be encoded.");
        emit changed();
        return false;
    }
    Ordered op = std::move(opOrd.value);
    op["op"] = operation.toStdString();
    StoryboardDocumentCore core;
    const auto initRes = core.init(source.toStdString());
    if (!initRes.ok) {
        m_error = QString::fromStdString(initRes.errorMessage);
        emit changed();
        return false;
    }
    const auto res = core.applyOp(dumpExactJson(op), QUuid::createUuid().toString(QUuid::Id128).toStdString(), 0);
    if (!res.ok) {
        m_error = QString::fromStdString(res.errorMessage);
        emit changed();
        return false;
    }
    if (!res.changed) {
        m_error.clear();
        emit changed();
        return true;
    }
    auto outJson = nt::qtjson::toQJson(res.document);
    if (!outJson || !outJson.value.isObject() || !res.document.contains("document")) {
        m_error = !outJson ? outJson.error : QStringLiteral("Invalid storyboard document.");
        emit changed();
        return false;
    }
    return retain(outJson.value.toObject(), {}, true, QByteArray::fromStdString(dumpExactJson(res.document.at("document"))));
}
QVariantMap StoryWorkspace::scriptTextDrafts() const {
    QVariantMap values;
    for (auto it = m_scriptTextDrafts.cbegin(); it != m_scriptTextDrafts.cend(); ++it) {
        values.insert(it.key(), it->text);
    }
    return values;
}
QStringList StoryWorkspace::orphanScriptDraftIds() const {
    if (m_scriptTextDrafts.isEmpty()) { return {}; }
    QSet<QString> lineIds;
    const auto active = m_service ? m_serviceResource : (m_drafts.contains(key()) ? m_drafts.value(key()).edited : current());
    for (const auto& section : active.value(u"document").toObject().value(u"sections").toArray()) {
        for (const auto& item : section.toObject().value(u"lines").toArray()) {
            const auto id = item.toObject().value(u"id").toString();
            if (!id.isEmpty()) { lineIds.insert(id); }
        }
    }
    QStringList orphans;
    for (auto it = m_scriptTextDrafts.cbegin(); it != m_scriptTextDrafts.cend(); ++it) {
        if (!lineIds.contains(it.key())) { orphans.append(it.key()); }
    }
    orphans.sort();
    return orphans;
}
bool StoryWorkspace::hasScriptTextDraft(const QString& lineId) const {
    return m_scriptTextDrafts.contains(lineId);
}
QString StoryWorkspace::scriptTextDraft(const QString& lineId) const {
    const auto it = m_scriptTextDrafts.constFind(lineId);
    return it == m_scriptTextDrafts.cend() ? QString{} : it->text;
}
void StoryWorkspace::stageScriptText(const QString& lineId, const QString& text) {
    if (!m_service) { return; }
    const auto current = scriptLineText(m_serviceResource, lineId);
    auto existing = m_scriptTextDrafts.find(lineId);
    if (existing == m_scriptTextDrafts.end()) {
        if (current.isUndefined() || current.toString() == text) { return; }
        m_scriptTextDrafts.insert(lineId, {current.toString(), text});
    } else {
        existing->text = text;
    }
    ++m_scriptTextDraftRevision;
    emit changed();
}
bool StoryWorkspace::submitScriptText(const QString& lineId) {
    if (!serviceCanEdit() || !m_scriptTextDrafts.contains(lineId)) { return false; }
    const auto draft = m_scriptTextDrafts.value(lineId);
    const auto current = scriptLineText(m_serviceResource, lineId);
    if (current == draft.text) { discardScriptText(lineId); return true; }
    if (current.isUndefined() || current != draft.base) {
        m_error = QStringLiteral("This line changed in the shared script. Your text remains available to copy.");
        emit changed();
        return false;
    }
    const QPointer<StoryWorkspace> self(this);
    return m_service->edit("patchScriptLineText", {{"lineId", lineId}, {"text", draft.text}},
        [self, lineId, draft] { return self && scriptLineText(self->m_serviceResource, lineId) == draft.base; },
        [self, lineId, draft] {
            if (self && self->m_scriptTextDrafts.value(lineId).text == draft.text) { self->discardScriptText(lineId); }
        });
}
void StoryWorkspace::discardScriptText(const QString& lineId) {
    if (m_scriptTextDrafts.remove(lineId)) {
        ++m_scriptTextDraftRevision;
        emit changed();
    }
}
bool StoryWorkspace::serviceAvailable() const { return m_service && m_service->ready(); }
bool StoryWorkspace::serviceCanEdit() const {
    return serviceAvailable() && !m_service->pending() && !m_service->editsRetained() &&
        (m_attachmentKey.isEmpty() || m_serviceKey == key());
}
bool StoryWorkspace::servicePending() const { return m_service && m_service->pending(); }
qint64 StoryWorkspace::serviceRevision() const { return m_service ? m_service->revision() : -1; }
bool StoryWorkspace::saving() const { return !m_submitting.isEmpty() || m_pendingSave || m_pendingRegistration; }
bool StoryWorkspace::projectSaveEnabled() const { return m_service && m_projectWriteRequested; }
bool StoryWorkspace::serviceEditsRetained() const { return m_service && m_service->editsRetained(); }
void StoryWorkspace::discardRetainedServiceEdits() {
    if (serviceEditsRetained()) { m_service->discardRetainedEdits(); }
}
bool StoryWorkspace::canUndo() const {
    if (m_service) { return serviceCanEdit() && m_service->canUndo(); }
    return m_controller && !busy() && m_submitting.isEmpty() && !m_pendingRegistration && !m_localUndo.empty();
}
bool StoryWorkspace::canRedo() const {
    if (m_service) { return serviceCanEdit() && m_service->canRedo(); }
    return m_controller && !busy() && m_submitting.isEmpty() && !m_pendingRegistration && !m_localRedo.empty();
}
StoryWorkspace::LocalSnapshot StoryWorkspace::captureLocalSnapshot(const QJsonObject& resource, const QByteArray& document) {
    StoryWorkspace::LocalSnapshot snapshot;
    if (resource.value(u"metadata").isObject() && !resource.value(u"document").isObject()) {
        snapshot.isEntity = true;
        snapshot.payload = resource.value(u"metadata").toObject();
        return snapshot;
    }
    snapshot.payload = resource.value(u"document").toObject();
    snapshot.document = document;
    snapshot.hasName = resource.contains(u"name");
    if (snapshot.hasName) { snapshot.name = resource.value(u"name").toString(); }
    snapshot.hasTimelineId = resource.contains(u"timelineId");
    if (snapshot.hasTimelineId) { snapshot.timelineId = resource.value(u"timelineId"); }
    return snapshot;
}

QJsonObject StoryWorkspace::applyLocalSnapshot(QJsonObject base, const StoryWorkspace::LocalSnapshot& snapshot) {
    if (snapshot.isEntity) {
        base.insert(QStringLiteral("metadata"), snapshot.payload);
        return base;
    }
    base.insert(QStringLiteral("document"), snapshot.payload);
    if (snapshot.hasName) { base.insert(QStringLiteral("name"), snapshot.name); }
    else { base.remove(QStringLiteral("name")); }
    if (snapshot.hasTimelineId) { base.insert(QStringLiteral("timelineId"), snapshot.timelineId); }
    else { base.remove(QStringLiteral("timelineId")); }
    return base;
}

void StoryWorkspace::clearLocalHistory() {
    m_localUndo.clear();
    m_localRedo.clear();
    m_localHistoryKey.clear();
    m_localHistoryLoaded = {};
}

bool StoryWorkspace::undo() {
    if (m_service) { return canUndo() && m_service->undo(); }
    if (!canUndo()) { return false; }
    const auto active = activeResource();
    const auto before = captureLocalSnapshot(active, activeDocumentBytes());
    const auto target = m_localUndo.back();
    const auto restored = applyLocalSnapshot(current(), target);
    m_localUndo.pop_back();
    m_localRedo.push_back(before);
    if (m_localRedo.size() > kMaxLocalHistory) { m_localRedo.pop_front(); }
    if (!retain(restored, {}, false, target.document)) {
        m_localRedo.pop_back();
        m_localUndo.push_back(target);
        return false;
    }
    m_jsonDrafts.remove(key());
    return true;
}

bool StoryWorkspace::redo() {
    if (m_service) { return canRedo() && m_service->redo(); }
    if (!canRedo()) { return false; }
    const auto active = activeResource();
    const auto before = captureLocalSnapshot(active, activeDocumentBytes());
    const auto target = m_localRedo.back();
    const auto restored = applyLocalSnapshot(current(), target);
    m_localRedo.pop_back();
    m_localUndo.push_back(before);
    if (m_localUndo.size() > kMaxLocalHistory) { m_localUndo.pop_front(); }
    if (!retain(restored, {}, false, target.document)) {
        m_localUndo.pop_back();
        m_localRedo.push_back(target);
        return false;
    }
    m_jsonDrafts.remove(key());
    return true;
}
QString StoryWorkspace::error() const {
    if (!m_attachmentError.isEmpty()) { return m_attachmentError; }
    return m_service && !m_service->error().isEmpty() ? m_service->error() : m_error;
}

bool StoryWorkspace::receiveServiceSnapshot(const QJsonObject& snapshot) {
    const bool bare = snapshot.value(u"shots").isArray() || snapshot.value(u"sections").isArray();
    const auto document = bare ? snapshot : snapshot.value(u"document").toObject();
    const auto shots = document.value(u"shots");
    const auto sections = document.value(u"sections");
    if (sections.isArray()) {
        auto verified = document;
        if (!applyScriptDelta(verified, {}) || verified != document) { return false; }
    } else if (!shots.isArray()) { return false; }
    const auto expected = m_serviceResource.value(u"document").toObject();
    if ((expected.value(u"shots").isArray() && !shots.isArray()) ||
        (expected.value(u"sections").isArray() && !sections.isArray())) { return false; }
    QSet<QString> ids;
    for (const auto& value : shots.toArray()) {
        const auto id = value.toObject().value(u"id").toString();
        if (id.trimmed().isEmpty() || ids.contains(id)) { return false; }
        ids.insert(id);
    }
    const auto bytes = m_service->snapshotJson();
    const auto documentJson = bare ? bytes : nt::qtjson::jsonAt(bytes, {"document"});
    if (documentJson.isEmpty()) { return false; }
    if (m_projectWriteRequested && !m_projectBaseVerified) {
        const auto revision = m_projectBase.value(u"updatedAt").toString();
        m_projectBaseVerified = !revision.isEmpty() && (document == m_projectBase.value(u"document") ||
            (!bare && snapshot.value(u"id") == m_projectBase.value(u"id") && snapshot.value(u"updatedAt") == revision));
        if (!m_projectBaseVerified) {
            m_error = QStringLiteral("This session has a different project base. Its draft is available, but saving it to this project is blocked.");
        }
    }
    if (bare) {
        m_serviceResource.insert("document", document);
    } else {
        const auto currentId = m_serviceResource.value(u"id").toString();
        const auto snapshotId = snapshot.value(u"id").toString();
        if (!currentId.isEmpty() && !snapshotId.isEmpty() && currentId != snapshotId) { return false; }
        m_serviceResource = snapshot;
    }
    m_serviceDocument = documentJson;
    return true;
}

bool StoryWorkspace::receiveServiceDelta(const QJsonObject& frame) {
    auto document = m_serviceResource.value(u"document").toObject();
    if (frame.value(u"kind").toString() == u"script" && document.value(u"sections").isArray()) {
        if (!applyScriptDelta(document, frame)) { return false; }
        const auto bytes = nt::qtjson::exactJson(document, m_serviceDocument);
        if (bytes.isEmpty()) { return false; }
        m_serviceDocument = bytes;
        m_serviceResource.insert("document", document);
        return true;
    }
    return applyStoryboardDelta(m_serviceResource, m_serviceDocument, frame);
}

void StoryWorkspace::serviceStateChanged() {
    if (m_serviceObservedResource != m_serviceResource) {
        m_serviceObservedResource = m_serviceResource;
        ++m_documentGeneration;
        emit resourceChanged();
    }
    emit changed();
}

void StoryWorkspace::setController(QObject* controller) {
    if (m_controller == controller) { return; }
    if (!m_pendingDraft.edited.isEmpty()) { m_drafts.insert(m_draftLeaseKey, m_pendingDraft); }
    releaseDraftProtection();
    clearLocalHistory();
    if (m_controller) { disconnect(m_controller, nullptr, this, nullptr); }
    m_controller = controller;
    m_hasObserved = false;
    m_cachedScope.clear();
    m_cachedScopeHash.clear();
    if (controller) {
        connect(controller, SIGNAL(changed()), this, SLOT(observe()));
        if (controller->metaObject()->indexOfSignal("draftAssetsSettled(QString,QString)") >= 0) {
            connect(controller, SIGNAL(draftAssetsSettled(QString,QString)), this, SLOT(draftAssetsSettled(QString,QString)));
            refreshDraftProtection();
        }
    }
    attachConfiguredService();
    ++m_documentGeneration;
    emit resourceChanged(); emit changed();
}
bool StoryWorkspace::busy() const { return m_controller && m_controller->property("busy").toBool(); }
QString StoryWorkspace::controllerError() const { return m_controller ? m_controller->property("error").toString() : QString{}; }
QString StoryWorkspace::key() const {
    if (!m_controller) { return {}; }
    const QByteArray scope = invoke(m_controller.data(), "draftScope", QString{}).toUtf8();
    if (m_cachedScopeHash.isEmpty() || scope != m_cachedScope) {
        m_cachedScope = scope;
        m_cachedScopeHash = QString::fromLatin1(QCryptographicHash::hash(scope, QCryptographicHash::Sha256).toHex());
    }
    const auto loaded = QJsonObject::fromVariantMap(m_controller->property("result").toMap());
    const auto document = loaded.value("document").toObject();
    const QString kind = document.contains("shots") ? "storyboard" : document.contains("sections") ? "script" : "entity";
    return m_cachedScopeHash + ':' + kind + ':' + loaded.value("id").toString();
}
QJsonObject StoryWorkspace::controllerResource() const {
    return m_controller ? QJsonObject::fromVariantMap(m_controller->property("result").toMap()) : QJsonObject{};
}
QJsonObject StoryWorkspace::current() const { return m_service ? m_serviceResource : controllerResource(); }
QJsonObject StoryWorkspace::activeResource() const {
    if (m_service) { return m_serviceResource; }
    const auto draftKey = key();
    return m_drafts.contains(draftKey) ? m_drafts.value(draftKey).edited : current();
}
QByteArray StoryWorkspace::activeDocumentBytes() const {
    if (m_service) { return m_serviceDocument; }
    const auto draft = m_drafts.constFind(key());
    if (draft != m_drafts.cend()) { return draft->document; }
    if (m_controller && m_controller->metaObject()->indexOfMethod("documentBytes()") >= 0) {
        const auto bytes = invoke(m_controller.data(), "documentBytes", QByteArray{});
        if (!bytes.isEmpty()) { return bytes; }
    }
    return nt::qtjson::exactJson(controllerResource().value(u"document"));
}
QString StoryWorkspace::resourceId() const {
    return activeResource().value(u"id").toString();
}
QString StoryWorkspace::resourceName() const {
    return activeResource().value(u"name").toString();
}
QString StoryWorkspace::updatedAt() const {
    return activeResource().value(u"updatedAt").toString();
}
QString StoryWorkspace::brief() const {
    return activeResource().value(u"document").toObject().value(u"brief").toString();
}
QString StoryWorkspace::style() const {
    return activeResource().value(u"document").toObject().value(u"style").toString();
}
QString StoryWorkspace::aspectRatio() const {
    return activeResource().value(u"document").toObject().value(u"aspectRatio").toString();
}
QString StoryWorkspace::directorModelId() const {
    return activeResource().value(u"document").toObject().value(u"directorModel").toObject().value(u"id").toString();
}
QString StoryWorkspace::imageModelId() const {
    return activeResource().value(u"document").toObject().value(u"imageModel").toObject().value(u"id").toString();
}
QString StoryWorkspace::videoModelId() const {
    return activeResource().value(u"document").toObject().value(u"videoModel").toObject().value(u"id").toString();
}
QString StoryWorkspace::linkedScriptId() const {
    return activeResource().value(u"document").toObject().value(u"screenplay").toObject().value(u"script_id").toString();
}
QStringList StoryWorkspace::boardEntityIds() const {
    QStringList ids;
    for (const auto& entry : activeResource().value(u"document").toObject().value(u"entityIds").toArray()) {
        if (entry.isString()) { ids.append(entry.toString()); }
    }
    return ids;
}
bool StoryWorkspace::dirty() const {
    if (m_service) {
        return m_service->pending() || m_service->editsRetained() || !m_scriptTextDrafts.isEmpty() ||
            (m_projectWriteRequested && (m_projectBase.value(u"document") != m_serviceResource.value(u"document") ||
                                         m_projectBase.value(u"name") != m_serviceResource.value(u"name")));
    }
    const auto draftKey = key();
    return !m_pendingDraft.edited.isEmpty() || m_drafts.contains(draftKey) || !m_jsonDrafts.value(draftKey).isEmpty();
}
bool StoryWorkspace::hasPendingTextDraft() const {
    return m_textDraft && m_textDraft->hasAnyDirtyDraft();
}
bool StoryWorkspace::hasUnsavedChanges() const {
    return dirty() || hasPendingTextDraft();
}
void StoryWorkspace::emitSaveFinished(bool ok, const QString& error) {
    ++m_saveFinishedSeq;
    emit saveFinished(ok, error);
}
bool StoryWorkspace::retain(const QJsonObject& edited, const QString& error, bool recordHistory, QByteArray document) {
    if (m_service) { return false; }
    m_error = error;
    if (!error.isEmpty() || current().value("id").toString().isEmpty() || !m_controller || busy()) { emit changed(); return false; }
    auto normalized = edited;
    if (normalized.value(u"document").isObject() && document.isEmpty()) {
        document = nt::qtjson::exactJson(normalized.value(u"document"), activeDocumentBytes());
        if (document.isEmpty()) {
            m_error = tr("The document could not be encoded. Your previous draft is retained.");
            emit changed();
            return false;
        }
        QJsonValue projection;
        if (nt::qtjson::jsonAt(document, {}, &projection).isEmpty() || !projection.isObject()) {
            m_error = tr("The document could not be encoded. Your previous draft is retained.");
            emit changed();
            return false;
        }
        normalized.insert(u"document", projection);
    }
    const auto existing = m_drafts.constFind(key());
    const Draft draft{existing == m_drafts.cend() ? current() : existing->base, normalized, std::move(document)};
    if (protectsDraftAssets() && !draft.document.isEmpty()) {
        if (m_pendingRegistration || !requestDraftProtection(normalized, draft.document)) {
            m_error = QStringLiteral("Wait for the local daemon to protect this draft.");
            emit changed();
            return false;
        }
        m_pendingDraft = draft;
        m_pendingDraftRecordHistory = recordHistory;
        emit changed();
        return true;
    }
    return keepDraft(draft, recordHistory);
}
bool StoryWorkspace::keepDraft(const Draft& draft, bool recordHistory) {
    const auto draftKey = key();
    if (recordHistory) {
        const auto prevSnap = captureLocalSnapshot(activeResource(), activeDocumentBytes());
        const auto nextSnap = captureLocalSnapshot(draft.edited, draft.document);
        if (prevSnap != nextSnap) {
            if (m_localUndo.empty() && m_localRedo.empty()) {
                m_localHistoryKey = draftKey;
                m_localHistoryLoaded = controllerResource();
            } else if (m_localHistoryKey != draftKey) {
                clearLocalHistory();
                m_localHistoryKey = draftKey;
                m_localHistoryLoaded = controllerResource();
            }
            m_localUndo.push_back(prevSnap);
            if (m_localUndo.size() > kMaxLocalHistory) { m_localUndo.pop_front(); }
            m_localRedo.clear();
        }
    }
    if (draft.base == draft.edited) { m_drafts.remove(draftKey); }
    else { m_drafts.insert(draftKey, draft); }
    ++m_documentGeneration;
    emit resourceChanged(); emit changed(); return true;
}
void StoryWorkspace::attachConfiguredService() {
    if (!m_controller) { return; }
    const auto loaded = QJsonObject::fromVariantMap(m_controller->property("result").toMap());
    if (busy() || loaded.value(u"id").toString().isEmpty()) { return; }
    const auto requestedKey = key();
    if (m_service && !m_attachmentKey.isEmpty() && m_serviceKey != requestedKey) {
        if (m_service->pending() || m_service->editsRetained() || !m_scriptTextDrafts.isEmpty()) { return; }
        releaseDraftProtection();
        m_service.reset();
        m_localServiceLaunch.clear();
        m_projectWriteRequested = false;
        m_projectBaseVerified = false;
        m_projectBase = {};
        m_serviceResource = {};
        m_serviceDocument.clear();
        m_serviceKey.clear();
        m_attachmentKey.clear();
    }
    if (m_service || hasUnsavedChanges() || requestedKey == m_attachmentKey) { return; }
    auto endpoint = m_controller->property("documentServiceEndpoint").toMap();
    if (endpoint.isEmpty()) {
        const auto mapping = QJsonDocument::fromJson(qgetenv("NODETOOL_STORY_DOCUMENT_SERVICES")).object();
        endpoint = mapping.value(loaded.value(u"id").toString()).toObject().toVariantMap();
    }
    if (endpoint.isEmpty()) { return; }
    const auto document = loaded.value(u"document").toObject();
    const auto kind = document.value(u"shots").isArray() ? QStringLiteral("storyboard") : QStringLiteral("script");
    if (kind == u"script" && !document.value(u"sections").isArray()) { return; }
    m_attachmentKey = requestedKey;
    m_attachmentError.clear();
    const bool projectSave = endpoint.value(QStringLiteral("projectSave")).toBool();
    if (endpoint.contains(QStringLiteral("port"))) {
        const auto version = endpoint.value(QStringLiteral("protocolVersion"));
        if (version.isValid() && version.toInt() != 2) {
            m_attachmentError = QStringLiteral("This document service uses an incompatible protocol.");
            return;
        }
        m_projectWriteRequested = projectSave && endpoint.value(QStringLiteral("persistent")).toBool();
        if (!openDocumentService(endpoint.value(QStringLiteral("port")).toInt(), endpoint.value(QStringLiteral("token")).toString())) {
            m_attachmentError = QStringLiteral("The shared document service endpoint is invalid.");
        }
        return;
    }
    m_localServiceLaunch = endpoint;
    const QPointer<StoryWorkspace> self(this);
    nt::documentservice::launchSharedDocument(endpoint.value(QStringLiteral("binary")).toString(),
        endpoint.value(QStringLiteral("input")).toString(), endpoint.value(QStringLiteral("state")).toString(), kind, this,
        [self, requestedKey, projectSave](quint16 port, const QString& token) {
            if (!self || self->key() != requestedKey) { return; }
            self->m_projectWriteRequested = projectSave;
            if (!self->openDocumentService(port, token) && !self->hasUnsavedChanges()) {
                self->m_attachmentError = QStringLiteral("The shared document service could not open this document.");
                emit self->changed();
            }
        });
}

bool StoryWorkspace::protectsDraftAssets() const {
    return m_controller && m_controller->metaObject()->indexOfMethod("protectsDraftAssets()") >= 0 &&
        invoke(m_controller.data(), "protectsDraftAssets", false);
}
bool StoryWorkspace::requestDraftProtection(const QJsonObject& resource, const QByteArray& payload) {
    if (payload.isEmpty()) { return false; }
    const auto document = resource.value(u"document").toObject();
    const auto kind = document.contains(u"shots") ? QStringLiteral("storyboard") : QStringLiteral("script");
    if (m_draftLeaseId.isEmpty()) {
        m_draftLeaseId = QUuid::createUuid().toString(QUuid::Id128);
        m_draftLeaseKey = key();
    }
    m_pendingRegistration = invoke(m_controller.data(), "registerDraftAssets", false,
                                   Q_ARG(QString, m_draftLeaseId), Q_ARG(QString, kind), Q_ARG(QByteArray, payload));
    return m_pendingRegistration;
}
void StoryWorkspace::refreshDraftProtection() {
    if (m_service) { return; }
    if (!protectsDraftAssets() || current().value(u"id").toString().isEmpty() || m_draftLeaseKey != key()) {
        if (!m_pendingDraft.edited.isEmpty()) { m_drafts.insert(m_draftLeaseKey, m_pendingDraft); }
        releaseDraftProtection();
    }
    if (!protectsDraftAssets() || current().value(u"id").toString().isEmpty()) { return; }
    if (!m_draftRefresh.isActive()) { m_draftRefresh.start(); }
    const auto active = m_pendingDraft.edited.isEmpty() ? activeResource() : m_pendingDraft.edited;
    const auto document = active.value(u"document").toObject();
    if (m_pendingRegistration || (!document.contains(u"shots") && !document.contains(u"sections"))) { return; }
    const auto payload = m_pendingDraft.edited.isEmpty() ? activeDocumentBytes() : m_pendingDraft.document;
    if (!invoke(m_controller.data(), "draftAssetsReady", false, Q_ARG(QString, m_draftLeaseId), Q_ARG(QByteArray, payload))) {
        requestDraftProtection(active, payload);
    }
}
void StoryWorkspace::releaseDraftProtection() {
    m_draftRefresh.stop();
    if (!m_draftLeaseId.isEmpty() && m_controller) {
        invoke(m_controller.data(), "releaseDraftAssets", false, Q_ARG(QString, m_draftLeaseId));
    }
    m_draftLeaseId.clear();
    m_draftLeaseKey.clear();
    m_pendingDraft = {};
    m_pendingDraftRecordHistory = true;
    m_pendingRegistration = false;
    m_pendingSave = false;
    m_pendingServiceSaveRevision = -1;
}
void StoryWorkspace::draftAssetsSettled(const QString& draftId, const QString& error) {
    if (draftId != m_draftLeaseId || m_draftLeaseKey != key()) { return; }
    m_pendingRegistration = false;
    const auto candidate = std::exchange(m_pendingDraft, {});
    const bool recordHistory = std::exchange(m_pendingDraftRecordHistory, true);
    const bool submit = std::exchange(m_pendingSave, false);
    const auto serviceRevision = std::exchange(m_pendingServiceSaveRevision, -1);
    if (!error.isEmpty()) {
        m_pendingDraft = candidate;
        m_pendingDraftRecordHistory = recordHistory;
        if (m_error != error) { m_error = error; emit changed(); }
        if (submit) { emitSaveFinished(false, m_error); }
        return;
    }
    m_error.clear();
    if (!candidate.edited.isEmpty()) { keepDraft(candidate, recordHistory); }
    else { emit changed(); }
    if (submit) {
        if (m_service && m_service->revision() != serviceRevision) {
            m_error = QStringLiteral("The shared document changed while checking its assets. Save again to use the current revision.");
            emit changed();
            emitSaveFinished(false, m_error);
            return;
        }
        if (!m_service && !dirty()) {
            emitSaveFinished(true, {});
            return;
        }
        const quint64 seqBefore = m_saveFinishedSeq;
        if (!save() && m_saveFinishedSeq == seqBefore) {
            if (m_error.isEmpty()) {
                m_error = QStringLiteral("Save could not start. Your draft is retained.");
                emit changed();
            }
            emitSaveFinished(false, m_error);
        }
    }
}
bool StoryWorkspace::patchShot(const QString& id, const QString& field, const QJsonValue& value) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::patchShot(m_serviceResource, id, field, value);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("patchShotField"),
                                           {{QStringLiteral("shotId"), id},
                                            {QStringLiteral("field"), field},
                                            {QStringLiteral("value"), value}});
    }
    const auto result = nt::storyworkspace::patchShot(activeResource(), id, field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchSpeaker(const QString& id, const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchSpeaker(activeResource(), id, field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchEntity(const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchEntity(activeResource(), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchDocument(const QString& field, const QJsonValue& value) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::patchDocument(m_serviceResource, field, value);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("setEntityIds"),
                                           {{QStringLiteral("entityIds"), value}});
    }
    const auto result = nt::storyworkspace::patchDocument(activeResource(), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::applyShotDraft(const QString& shotId, const QJsonObject& patch) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::applyShotDraft(m_serviceResource, shotId, patch);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("applyShotDraft"),
                                           {{QStringLiteral("shotId"), shotId},
                                            {QStringLiteral("patch"), patch}});
    }
    const auto result = nt::storyworkspace::applyShotDraft(activeResource(), shotId, patch);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::nudgeShot(const QString& shotId, int direction) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const int dir = direction < 0 ? -1 : 1;
        const auto result = nt::storyworkspace::nudgeShot(m_serviceResource, shotId, dir);
        if (!result.ok()) {
            m_error = result.error;
            emit changed();
            return false;
        }
        if (dispatchServiceStoryboardOp(QStringLiteral("nudgeShot"),
                                        {{QStringLiteral("shotId"), shotId},
                                         {QStringLiteral("direction"), dir}})) {
            return true;
        }
        QString sceneId;
        QHash<QString, int> positions;
        const auto shots = result.resource.value(u"document").toObject().value(u"shots").toArray();
        for (const auto& value : shots) {
            const auto shot = value.toObject();
            sceneId = shot.value(u"scene_id").toString();
            const auto position = positions[sceneId]++;
            if (shot.value(u"id") == shotId) { return moveShot(shotId, sceneId, position); }
        }
        return false;
    }
    const auto result = nt::storyworkspace::nudgeShot(activeResource(), shotId, direction);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::removeShotVersion(const QString& shotId, const QString& kind, int index) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::removeShotVersion(m_serviceResource, shotId, kind, index);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("removeShotVersion"),
                                           {{QStringLiteral("shotId"), shotId},
                                            {QStringLiteral("mediaKind"), kind},
                                            {QStringLiteral("index"), index}});
    }
    const auto result = nt::storyworkspace::removeShotVersion(activeResource(), shotId, kind, index);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::assignShotMedia(const QString& shotId, const QString& kind,
                                     const QString& assetId, const QString& uri) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::assignShotMedia(m_serviceResource, shotId, kind, assetId, uri);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        QJsonObject payload{{QStringLiteral("shotId"), shotId}, {QStringLiteral("mediaKind"), kind}};
        if (!assetId.isEmpty()) { payload.insert(QStringLiteral("assetId"), assetId); }
        if (!uri.isEmpty()) { payload.insert(QStringLiteral("uri"), uri); }
        return dispatchServiceStoryboardOp(QStringLiteral("assignShotMedia"), payload);
    }
    const auto result = nt::storyworkspace::assignShotMedia(activeResource(), shotId, kind, assetId, uri);
    return retain(result.resource, result.error);
}
QString StoryWorkspace::insertShot(const QString& afterShotId) {
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    if (m_service) {
        if (!serviceCanEdit()) { return {}; }
        const auto validated = nt::storyworkspace::insertShot(m_serviceResource, afterShotId, id);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return {};
        }
        QJsonObject payload{{QStringLiteral("newShotId"), id}};
        if (!afterShotId.isEmpty()) { payload.insert(QStringLiteral("afterShotId"), afterShotId); }
        return dispatchServiceStoryboardOp(QStringLiteral("insertShot"), payload) ? id : QString{};
    }
    const auto result = nt::storyworkspace::insertShot(activeResource(), afterShotId, id);
    return retain(result.resource, result.error) ? id : QString{};
}
QString StoryWorkspace::duplicateShot(const QString& shotId) {
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    if (m_service) {
        if (!serviceCanEdit()) { return {}; }
        const auto validated = nt::storyworkspace::duplicateShot(m_serviceResource, shotId, id);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return {};
        }
        return dispatchServiceStoryboardOp(QStringLiteral("duplicateShot"),
                                           {{QStringLiteral("shotId"), shotId},
                                            {QStringLiteral("newShotId"), id}})
            ? id : QString{};
    }
    const auto result = nt::storyworkspace::duplicateShot(activeResource(), shotId, id);
    return retain(result.resource, result.error) ? id : QString{};
}
bool StoryWorkspace::removeShot(const QString& shotId) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::removeShot(m_serviceResource, shotId);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("removeShot"), {{QStringLiteral("shotId"), shotId}});
    }
    const auto result = nt::storyworkspace::removeShot(activeResource(), shotId);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::moveShot(const QString& shotId, const QString& sceneId, int position) {
    if (m_service) {
        return dispatchServiceStoryboardOp(QStringLiteral("moveShot"),
            {{QStringLiteral("shotId"), shotId},
             {QStringLiteral("sceneId"), sceneId},
             {QStringLiteral("position"), position}});
    }
    const auto result = nt::storyworkspace::moveShot(activeResource(), shotId, sceneId, position);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchBoard(const QString& field, const QJsonValue& value) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto validated = nt::storyworkspace::patchBoard(m_serviceResource, field, value);
        if (!validated.ok()) {
            m_error = validated.error;
            emit changed();
            return false;
        }
        return dispatchServiceStoryboardOp(QStringLiteral("setBoardMeta"), {{field, value}});
    }
    const auto result = nt::storyworkspace::patchBoard(activeResource(), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::toggleShotEntity(const QString& shotId, const QString& entityId) {
    return editStoryboard(QStringLiteral("toggleShotEntity"),
                          {{QStringLiteral("shotId"), shotId},
                           {QStringLiteral("entityId"), entityId}});
}
QString StoryWorkspace::createScene(const QString& slugline, const QString& afterSceneId) {
    const auto sceneId = QUuid::createUuid().toString(QUuid::Id128);
    const auto shotId = QUuid::createUuid().toString(QUuid::Id128);
    QJsonObject payload{{QStringLiteral("sceneId"), sceneId},
                        {QStringLiteral("shotId"), shotId},
                        {QStringLiteral("slugline"), slugline}};
    if (!afterSceneId.isEmpty()) { payload.insert(QStringLiteral("afterSceneId"), afterSceneId); }
    return editStoryboard(QStringLiteral("createScene"), payload) ? sceneId : QString{};
}
bool StoryWorkspace::updateScene(const QString& sceneId, const QJsonObject& patch) {
    return editStoryboard(QStringLiteral("updateScene"),
                          {{QStringLiteral("sceneId"), sceneId},
                           {QStringLiteral("patch"), patch}});
}
bool StoryWorkspace::mergeSceneIntoPrevious(const QString& sceneId) {
    return editStoryboard(QStringLiteral("mergeSceneIntoPrevious"),
                          {{QStringLiteral("sceneId"), sceneId}});
}
bool StoryWorkspace::replaceResourceGuarded(const QJsonObject& edited,
                                            const QString& expectedDocId,
                                            qint64 expectedServiceRevision,
                                            quint64 expectedLocalGeneration,
                                            std::function<void()> onServiceApplied) {
    const QString activeId = activeResource().value(u"id").toString();
    if (expectedDocId.isEmpty() || activeId != expectedDocId || edited.value(u"id").toString() != expectedDocId) {
        m_error = QStringLiteral("The edit belongs to another document.");
        emit changed();
        return false;
    }
    if (m_service) {
        if (!serviceAvailable() || m_service->editsRetained() ||
            (!m_attachmentKey.isEmpty() && m_serviceKey != key())) {
            return false;
        }
        if (m_service->revision() != expectedServiceRevision) {
            m_error = QStringLiteral("The shared storyboard changed before this edit was sent.");
            emit changed();
            return false;
        }
        const auto doc = edited.value(u"document").toObject();
        if (!doc.value(u"shots").isArray() ||
            !m_serviceResource.value(u"document").toObject().value(u"shots").isArray()) {
            m_error = QStringLiteral("The edit belongs to another document.");
            emit changed();
            return false;
        }
        QJsonObject payload{{QStringLiteral("document"), doc}};
        if (edited.value(u"name").isString()) { payload.insert(QStringLiteral("name"), edited.value(u"name")); }
        if (edited.contains(u"timelineId") && (edited.value(u"timelineId").isString() || edited.value(u"timelineId").isNull())) {
            payload.insert(QStringLiteral("timelineId"), edited.value(u"timelineId"));
        }
        const auto bytes = nt::qtjson::exactJson(doc, m_serviceDocument);
        if (bytes.isEmpty()) {
            m_error = tr("The storyboard could not be encoded.");
            emit changed();
            return false;
        }
        m_error.clear();
        const QPointer<StoryWorkspace> self(this);
        return m_service->edit(
            QStringLiteral("replaceStoryboard"),
            payload,
            [self, expectedDocId, expectedServiceRevision] {
                return self && self->m_service &&
                       self->m_service->revision() == expectedServiceRevision &&
                       self->m_serviceResource.value(u"id").toString() == expectedDocId;
            },
            std::move(onServiceApplied), bytes);
    }
    if (m_documentGeneration != expectedLocalGeneration) {
        m_error = QStringLiteral("The storyboard changed before this edit could be applied.");
        emit changed();
        return false;
    }
    return retain(edited, {});
}
bool StoryWorkspace::replaceResource(const QJsonObject& edited) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const bool same = !edited.value(u"id").toString().isEmpty() && edited.value(u"id") == current().value(u"id");
        const auto doc = edited.value(u"document").toObject();
        if (!same || !doc.value(u"shots").isArray() ||
            !m_serviceResource.value(u"document").toObject().value(u"shots").isArray()) {
            m_error = QStringLiteral("The edit belongs to another document.");
            emit changed();
            return false;
        }
        QJsonObject payload{{QStringLiteral("document"), doc}};
        if (edited.value(u"name").isString()) { payload.insert(QStringLiteral("name"), edited.value(u"name")); }
        if (edited.contains(u"timelineId") && (edited.value(u"timelineId").isString() || edited.value(u"timelineId").isNull())) {
            payload.insert(QStringLiteral("timelineId"), edited.value(u"timelineId"));
        }
        return dispatchServiceStoryboardOp(QStringLiteral("replaceStoryboard"), payload);
    }
    const bool same = !edited.value("id").toString().isEmpty() && edited.value("id") == current().value("id");
    return retain(edited, same ? QString{} : QStringLiteral("The edit belongs to another document."));
}
bool StoryWorkspace::save() {
    if (!m_controller || busy() || !dirty() || !m_submitting.isEmpty()) { return false; }
    if (m_pendingRegistration) {
        m_pendingSave = true;
        m_pendingServiceSaveRevision = m_service ? m_service->revision() : -1;
        return true;
    }
    if (!m_pendingDraft.edited.isEmpty()) {
        m_pendingSave = requestDraftProtection(m_pendingDraft.edited, m_pendingDraft.document);
        return m_pendingSave;
    }
    Draft draft;
    if (m_service) {
        if (!projectSaveEnabled() || !serviceCanEdit() || !m_projectBaseVerified || !m_scriptTextDrafts.isEmpty()) { return false; }
        if (controllerResource() != m_projectBase) {
            m_error = QStringLiteral("The project changed after this session opened. Its service draft is retained.");
            emit changed();
            return false;
        }
        auto candidate = m_projectBase;
        candidate.insert("document", m_serviceResource.value(u"document"));
        if (m_serviceResource.contains(u"name")) {
            candidate.insert("name", m_serviceResource.value(u"name"));
        }
        draft = {m_projectBase, candidate, m_serviceDocument};
    } else {
        for (const auto& raw : m_jsonDrafts.value(key())) {
            if (!raw.error.isEmpty()) { m_error = raw.error; emit changed(); return false; }
        }
        if (!m_drafts.contains(key())) { m_jsonDrafts.remove(key()); emit changed(); emitSaveFinished(true, {}); return true; }
        draft = m_drafts.value(key());
        if (draft.base != current()) { m_error = "The document changed remotely. Copy your draft before discarding it and reopening the document."; emit changed(); return false; }
    }
    m_submitting = key(); m_submitted = draft.edited; m_error.clear();
    const auto document = draft.edited.value("document").toObject();
    if (protectsDraftAssets() && !document.isEmpty() &&
        !invoke(m_controller.data(), "draftAssetsReady", false, Q_ARG(QString, m_draftLeaseId),
                Q_ARG(QByteArray, draft.document))) {
        m_submitting.clear();
        m_submitted = {};
        m_pendingSave = requestDraftProtection(draft.edited, draft.document);
        m_pendingServiceSaveRevision = m_service ? m_service->revision() : -1;
        return m_pendingSave;
    }
    const bool started = protectsDraftAssets() && !document.isEmpty() ?
        invoke(m_controller.data(), "saveRegisteredDraft", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QString, m_draftLeaseId)) :
        document.contains("shots") ? invoke(m_controller.data(), "saveStoryboard", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QByteArray, draft.document)) :
        document.contains("sections") ? invoke(m_controller.data(), "saveScript", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QByteArray, draft.document)) :
        invoke(m_controller.data(), "saveEntity", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QJsonValue, draft.base.value("metadata")));
    if (!started) { m_submitting.clear(); m_error = "Save could not start. Your draft is retained."; emit changed(); }
    return started;
}
void StoryWorkspace::observe() {
    bool submissionSettled = false;
    bool saveConfirmed = false;
    QString saveError;
    if (!m_submitting.isEmpty() && m_controller && !busy()) {
        submissionSettled = true;
        const auto saved = controllerResource();
        const bool entity = m_submitted.value("metadata").isObject();
        const auto field = entity ? QStringLiteral("metadata") : QStringLiteral("document");
        if (controllerError().isEmpty() && key() == m_submitting && saved.value("id") == m_submitted.value("id") && saved.value(field) == m_submitted.value(field) && (entity || saved.value("name") == m_submitted.value("name"))) {
            saveConfirmed = true;
            if (m_service) { m_projectBase = saved; }
            else {
                m_drafts.remove(m_submitting);
                m_jsonDrafts.remove(m_submitting);
                if (!m_localHistoryKey.isEmpty() && m_localHistoryKey == m_submitting) {
                    m_localHistoryLoaded = saved;
                }
            }
        } else {
            saveConfirmed = false;
            m_error = "Save was not confirmed. Your draft is retained. Retry after reconnecting, or reopen to check for conflicts.";
            saveError = m_error;
        }
        m_submitting.clear(); m_submitted = {};
        if (m_service) { releaseDraftProtection(); }
    }
    attachConfiguredService();
    refreshDraftProtection();
    const auto loaded = current();
    const auto activeKey = key();
    const bool busyNow = busy();
    const auto errorNow = controllerError();
    const auto linked = linkedResources();
    bool historyCleared = false;
    if (!m_service && !submissionSettled && (!m_localUndo.empty() || !m_localRedo.empty())) {
        const bool keyChanged = !m_localHistoryKey.isEmpty() && activeKey != m_localHistoryKey;
        const bool externalReload = !busyNow && !m_localHistoryLoaded.isEmpty() && loaded != m_localHistoryLoaded;
        if (keyChanged || externalReload) {
            clearLocalHistory();
            historyCleared = true;
        }
    }
    if (!submissionSettled && !historyCleared && m_hasObserved && activeKey == m_observedKey && loaded == m_observedResource &&
        busyNow == m_observedBusy && errorNow == m_observedError && linked == m_observedLinked) {
        return;
    }
    const bool resourceUpdated = !m_hasObserved || m_observedKey != activeKey || m_observedResource != loaded;
    if (m_observedKey != activeKey) {
        m_observedKey = activeKey; m_error.clear();
        for (const auto& raw : m_jsonDrafts.value(activeKey)) { if (!raw.error.isEmpty()) { m_error = raw.error; break; } }
    }
    m_hasObserved = true;
    m_observedResource = loaded;
    m_observedBusy = busyNow;
    m_observedError = errorNow;
    m_observedLinked = linked;
    if (resourceUpdated && !submissionSettled) {
        ++m_documentGeneration;
    }
    if (submissionSettled) {
        emitSaveFinished(saveConfirmed, saveError);
    }
    emit resourceChanged(); emit changed();
}
void StoryWorkspace::discard() { if (m_service || !m_controller || busy()) { return; } m_drafts.remove(key()); m_jsonDrafts.remove(key()); clearLocalHistory(); releaseDraftProtection(); refreshDraftProtection(); m_error.clear(); attachConfiguredService(); ++m_documentGeneration; emit resourceChanged(); emit changed(); }
QStringList StoryWorkspace::entityIds() const {
    const auto document = activeResource().value("document").toObject();
    QStringList ids; QSet<QString> seen;
    const auto append = [&ids, &seen](const QString& id) { if (!id.isEmpty() && !seen.contains(id)) { seen.insert(id); ids.append(id); } };
    for (const auto& id : document.value("entityIds").toArray()) { append(id.toString()); }
    for (const auto& cast : document.value("cast").toArray()) { append(cast.toObject().value("entityId").toString()); }
    for (const auto& shot : document.value("shots").toArray()) {
        for (const auto& id : shot.toObject().value("entity_ids").toArray()) { append(id.toString()); }
        append(shot.toObject().value("location_id").toString());
    }
    return ids;
}
QString StoryWorkspace::json(const QJsonValue& value) const {
    if (value.isUndefined()) { return QStringLiteral("[]"); }
    return QString::fromUtf8(nt::qtjson::serializeJsonValue(value, true));
}
bool StoryWorkspace::patchJson(const QString& shotId, const QString& field, const QString& text) {
    const QByteArray bytes = text.toUtf8();
    const auto parsed = nt::qtjson::parseJsonValue(bytes);
    if (!parsed) {
        m_error = QStringLiteral("Invalid JSON: ") + parsed.error;
        emit changed();
        return false;
    }
    return shotId.isEmpty() ? patchDocument(field, parsed.value) : patchShot(shotId, field, parsed.value);
}

QString StoryWorkspace::jsonDraft(const QString& shotId, const QString& field, const QJsonValue& fallback) const {
    const auto drafts = m_jsonDrafts.value(key()); const auto fieldKey = shotId + QChar(0x1f) + field;
    return drafts.contains(fieldKey) ? drafts.value(fieldKey).text : json(fallback);
}
void StoryWorkspace::setJsonDraft(const QString& shotId, const QString& field, const QString& text) {
    if (m_service) { return; }
    const auto draftKey = key();
    patchJson(shotId, field, text);
    m_jsonDrafts[draftKey].insert(shotId + QChar(0x1f) + field, {text, m_error});
    emit changed();
}

QVariantList StoryWorkspace::linkedResources() const { return invoke(m_controller.data(), "linkedResources", QVariantList{}); }
