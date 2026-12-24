#include "StoryWorkspace.h"
#include "StoryDrafts.h"
#include "documentservice/DocumentServiceClient.h"
#include "documentservice/SharedDocumentLauncher.h"
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QJsonArray>
#include <QSet>
#include <QUuid>
#include <utility>

namespace {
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
}
StoryWorkspace::~StoryWorkspace() { releaseDraftProtection(); }

bool StoryWorkspace::openDocumentService(int port, const QString& token) {
    if (m_service || port < 1 || port > 65535 || token.isEmpty() || token.size() > 128 ||
        busy() || !m_submitting.isEmpty() || dirty()) {
        return false;
    }
    releaseDraftProtection();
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
bool StoryWorkspace::projectSaveEnabled() const { return m_service && m_projectWriteRequested; }
bool StoryWorkspace::serviceEditsRetained() const { return m_service && m_service->editsRetained(); }
void StoryWorkspace::discardRetainedServiceEdits() {
    if (serviceEditsRetained()) { m_service->discardRetainedEdits(); }
}
bool StoryWorkspace::canUndo() const { return serviceCanEdit() && m_service->canUndo(); }
bool StoryWorkspace::canRedo() const { return serviceCanEdit() && m_service->canRedo(); }
bool StoryWorkspace::undo() { return canUndo() && m_service->undo(); }
bool StoryWorkspace::redo() { return canRedo() && m_service->redo(); }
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
    return true;
}

bool StoryWorkspace::receiveServiceDelta(const QJsonObject& frame) {
    auto document = m_serviceResource.value(u"document").toObject();
    if (frame.value(u"kind").toString() == u"script" && document.value(u"sections").isArray()) {
        if (!applyScriptDelta(document, frame)) { return false; }
        m_serviceResource.insert("document", document);
        return true;
    }
    if (frame.value(u"kind").toString() != u"storyboard" || !document.value(u"shots").isArray()) { return false; }
    auto shots = document.value(u"shots").toArray();
    const auto delta = frame.value(u"shots").toObject();
    const auto order = delta.value(u"order");
    const auto fields = delta.value(u"fields");
    if (!order.isArray() || !fields.isArray()) { return false; }

    QHash<QString, QJsonObject> byId;
    for (const auto& value : shots) {
        const auto shot = value.toObject();
        byId.insert(shot.value(u"id").toString(), shot);
    }
    QSet<qsizetype> written;
    for (const auto& value : order.toArray()) {
        const auto entry = value.toObject();
        const auto at = entry.value(u"at").toInteger(-1);
        const auto id = entry.value(u"id").toString();
        if (at < 0 || at >= shots.size() || written.contains(at) || !byId.contains(id)) { return false; }
        written.insert(at);
        shots[at] = byId.value(id);
    }
    QSet<QString> patched;
    for (const auto& value : fields.toArray()) {
        const auto entry = value.toObject();
        const auto id = entry.value(u"id").toString();
        if (!byId.contains(id) || patched.contains(id) ||
            !entry.value(u"set").isObject() || !entry.value(u"unset").isArray()) { return false; }
        patched.insert(id);
        auto& shot = byId[id];
        const auto set = entry.value(u"set").toObject();
        for (auto it = set.begin(); it != set.end(); ++it) {
            if (it.key() != u"index" && it.key() != u"scene_id") { return false; }
            shot.insert(it.key(), it.value());
        }
        for (const auto& removed : entry.value(u"unset").toArray()) {
            const auto key = removed.toString();
            if ((key != u"index" && key != u"scene_id") || set.contains(key)) { return false; }
            shot.remove(key);
        }
    }
    QSet<QString> seen;
    for (qsizetype i = 0; i < shots.size(); ++i) {
        const auto id = shots.at(i).toObject().value(u"id").toString();
        if (seen.contains(id)) { return false; }
        seen.insert(id);
        shots[i] = byId.value(id);
    }
    document.insert("shots", shots);
    m_serviceResource.insert("document", document);
    return true;
}

void StoryWorkspace::serviceStateChanged() {
    if (m_serviceObservedResource != m_serviceResource) {
        m_serviceObservedResource = m_serviceResource;
        emit resourceChanged();
    }
    emit changed();
}

void StoryWorkspace::setController(QObject* controller) {
    if (m_controller == controller) { return; }
    if (!m_pendingDraft.isEmpty()) { m_drafts.insert(m_draftLeaseKey, {m_pendingDraftBase, m_pendingDraft}); }
    releaseDraftProtection();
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
QVariantMap StoryWorkspace::resource() const {
    if (m_service) { return m_serviceResource.toVariantMap(); }
    const auto draftKey = key();
    return m_drafts.contains(draftKey) ? m_drafts.value(draftKey).edited.toVariantMap() : current().toVariantMap();
}
bool StoryWorkspace::dirty() const {
    if (m_service) {
        return m_service->pending() || m_service->editsRetained() || !m_scriptTextDrafts.isEmpty() ||
            (m_projectWriteRequested && m_projectBase.value(u"document") != m_serviceResource.value(u"document"));
    }
    const auto draftKey = key();
    return !m_pendingDraft.isEmpty() || m_drafts.contains(draftKey) || !m_jsonDrafts.value(draftKey).isEmpty();
}
bool StoryWorkspace::retain(const QJsonObject& edited, const QString& error) {
    if (m_service) { return false; }
    m_error = error;
    if (!error.isEmpty() || current().value("id").toString().isEmpty() || !m_controller || busy()) { emit changed(); return false; }
    if (protectsDraftAssets() && edited.value(u"document").isObject()) {
        if (m_pendingRegistration || !requestDraftProtection(edited)) {
            m_error = QStringLiteral("Wait for the local daemon to protect this draft.");
            emit changed();
            return false;
        }
        m_pendingDraft = edited;
        m_pendingDraftBase = current();
        emit changed();
        return true;
    }
    return keepDraft(edited, current());
}
bool StoryWorkspace::keepDraft(const QJsonObject& edited, const QJsonObject& base) {
    const auto draftKey = key();
    if (!m_drafts.contains(draftKey)) { m_drafts.insert(draftKey, {base, edited}); }
    else { m_drafts[draftKey].edited = edited; }
    if (m_drafts.value(draftKey).base == edited) { m_drafts.remove(draftKey); }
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
        m_serviceKey.clear();
        m_attachmentKey.clear();
    }
    if (m_service || dirty() || requestedKey == m_attachmentKey) { return; }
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
            if (!self->openDocumentService(port, token) && !self->dirty()) {
                self->m_attachmentError = QStringLiteral("The shared document service could not open this document.");
                emit self->changed();
            }
        });
}

bool StoryWorkspace::protectsDraftAssets() const {
    return m_controller && m_controller->metaObject()->indexOfMethod("protectsDraftAssets()") >= 0 &&
        invoke(m_controller.data(), "protectsDraftAssets", false);
}
bool StoryWorkspace::requestDraftProtection(const QJsonObject& resource) {
    const auto document = resource.value(u"document").toObject();
    const auto kind = document.contains(u"shots") ? QStringLiteral("storyboard") : QStringLiteral("script");
    if (m_draftLeaseId.isEmpty()) {
        m_draftLeaseId = QUuid::createUuid().toString(QUuid::Id128);
        m_draftLeaseKey = key();
    }
    const auto payload = QJsonDocument(document).toJson(QJsonDocument::Compact);
    m_pendingRegistration = invoke(m_controller.data(), "registerDraftAssets", false,
                                   Q_ARG(QString, m_draftLeaseId), Q_ARG(QString, kind), Q_ARG(QByteArray, payload));
    return m_pendingRegistration;
}
void StoryWorkspace::refreshDraftProtection() {
    if (m_service) { return; }
    if (!protectsDraftAssets() || current().value(u"id").toString().isEmpty() || m_draftLeaseKey != key()) {
        if (!m_pendingDraft.isEmpty()) {
            const auto draft = m_drafts.value(m_draftLeaseKey, {m_pendingDraftBase, m_pendingDraft});
            m_drafts.insert(m_draftLeaseKey, {draft.base, m_pendingDraft});
        }
        releaseDraftProtection();
    }
    if (!protectsDraftAssets() || current().value(u"id").toString().isEmpty()) { return; }
    if (!m_draftRefresh.isActive()) { m_draftRefresh.start(); }
    const auto active = m_pendingDraft.isEmpty() ? QJsonObject::fromVariantMap(resource()) : m_pendingDraft;
    const auto document = active.value(u"document").toObject();
    if (m_pendingRegistration || (!document.contains(u"shots") && !document.contains(u"sections"))) { return; }
    const auto payload = QJsonDocument(document).toJson(QJsonDocument::Compact);
    if (!invoke(m_controller.data(), "draftAssetsReady", false, Q_ARG(QString, m_draftLeaseId), Q_ARG(QByteArray, payload))) {
        requestDraftProtection(active);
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
    m_pendingDraftBase = {};
    m_pendingRegistration = false;
    m_pendingSave = false;
    m_pendingServiceSaveRevision = -1;
}
void StoryWorkspace::draftAssetsSettled(const QString& draftId, const QString& error) {
    if (draftId != m_draftLeaseId || m_draftLeaseKey != key()) { return; }
    m_pendingRegistration = false;
    const auto candidate = std::exchange(m_pendingDraft, {});
    const auto base = std::exchange(m_pendingDraftBase, {});
    const bool submit = std::exchange(m_pendingSave, false);
    const auto serviceRevision = std::exchange(m_pendingServiceSaveRevision, -1);
    if (!error.isEmpty()) {
        m_pendingDraft = candidate;
        m_pendingDraftBase = base;
        if (m_error != error) { m_error = error; emit changed(); }
        return;
    }
    m_error.clear();
    if (!candidate.isEmpty()) { keepDraft(candidate, base); }
    else { emit changed(); }
    if (submit) {
        if (m_service && m_service->revision() != serviceRevision) {
            m_error = QStringLiteral("The shared document changed while checking its assets. Save again to use the current revision.");
            emit changed();
            return;
        }
        save();
    }
}
bool StoryWorkspace::patchShot(const QString& id, const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchShot(QJsonObject::fromVariantMap(resource()), id, field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchSpeaker(const QString& id, const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchSpeaker(QJsonObject::fromVariantMap(resource()), id, field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchEntity(const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchEntity(QJsonObject::fromVariantMap(resource()), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchDocument(const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchDocument(QJsonObject::fromVariantMap(resource()), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::applyShotDraft(const QString& shotId, const QJsonObject& patch) {
    const auto result = nt::storyworkspace::applyShotDraft(QJsonObject::fromVariantMap(resource()), shotId, patch);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::nudgeShot(const QString& shotId, int direction) {
    if (m_service) {
        if (!serviceCanEdit()) { return false; }
        const auto result = nt::storyworkspace::nudgeShot(m_serviceResource, shotId, direction);
        if (!result.ok()) { return false; }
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
    const auto result = nt::storyworkspace::nudgeShot(QJsonObject::fromVariantMap(resource()), shotId, direction);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::removeShotVersion(const QString& shotId, const QString& kind, int index) {
    const auto result = nt::storyworkspace::removeShotVersion(QJsonObject::fromVariantMap(resource()), shotId, kind, index);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::assignShotMedia(const QString& shotId, const QString& kind,
                                     const QString& assetId, const QString& uri) {
    const auto result = nt::storyworkspace::assignShotMedia(QJsonObject::fromVariantMap(resource()), shotId, kind, assetId, uri);
    return retain(result.resource, result.error);
}
QString StoryWorkspace::insertShot(const QString& afterShotId) {
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    const auto result = nt::storyworkspace::insertShot(QJsonObject::fromVariantMap(resource()), afterShotId, id);
    return retain(result.resource, result.error) ? id : QString{};
}
QString StoryWorkspace::duplicateShot(const QString& shotId) {
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    const auto result = nt::storyworkspace::duplicateShot(QJsonObject::fromVariantMap(resource()), shotId, id);
    return retain(result.resource, result.error) ? id : QString{};
}
bool StoryWorkspace::removeShot(const QString& shotId) {
    const auto result = nt::storyworkspace::removeShot(QJsonObject::fromVariantMap(resource()), shotId);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::moveShot(const QString& shotId, const QString& sceneId, int position) {
    if (m_service) {
        return serviceCanEdit() && m_service->edit("moveShot",
            {{"shotId", shotId}, {"sceneId", sceneId}, {"position", position}});
    }
    const auto result = nt::storyworkspace::moveShot(QJsonObject::fromVariantMap(resource()), shotId, sceneId, position);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::patchBoard(const QString& field, const QJsonValue& value) {
    const auto result = nt::storyworkspace::patchBoard(QJsonObject::fromVariantMap(resource()), field, value);
    return retain(result.resource, result.error);
}
bool StoryWorkspace::replaceResource(const QJsonObject& edited) {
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
    if (!m_pendingDraft.isEmpty()) {
        m_pendingSave = requestDraftProtection(m_pendingDraft);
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
        draft = {m_projectBase, candidate};
    } else {
        for (const auto& raw : m_jsonDrafts.value(key())) {
            if (!raw.error.isEmpty()) { m_error = raw.error; emit changed(); return false; }
        }
        if (!m_drafts.contains(key())) { m_jsonDrafts.remove(key()); emit changed(); return true; }
        draft = m_drafts.value(key());
        if (draft.base != current()) { m_error = "The document changed remotely. Copy your draft before discarding it and reopening the document."; emit changed(); return false; }
    }
    m_submitting = key(); m_submitted = draft.edited; m_error.clear();
    const auto document = draft.edited.value("document").toObject();
    if (protectsDraftAssets() && !document.isEmpty() &&
        !invoke(m_controller.data(), "draftAssetsReady", false, Q_ARG(QString, m_draftLeaseId),
                Q_ARG(QByteArray, QJsonDocument(document).toJson(QJsonDocument::Compact)))) {
        m_submitting.clear();
        m_submitted = {};
        m_pendingSave = requestDraftProtection(draft.edited);
        m_pendingServiceSaveRevision = m_service ? m_service->revision() : -1;
        return m_pendingSave;
    }
    const bool started = protectsDraftAssets() && !document.isEmpty() ?
        invoke(m_controller.data(), "saveRegisteredDraft", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QString, m_draftLeaseId)) :
        document.contains("shots") ? invoke(m_controller.data(), "saveStoryboard", false, Q_ARG(QJsonObject, draft.edited)) :
        document.contains("sections") ? invoke(m_controller.data(), "saveScript", false, Q_ARG(QJsonObject, draft.edited)) :
        invoke(m_controller.data(), "saveEntity", false, Q_ARG(QJsonObject, draft.edited), Q_ARG(QJsonValue, draft.base.value("metadata")));
    if (!started) { m_submitting.clear(); m_error = "Save could not start. Your draft is retained."; emit changed(); }
    return started;
}
void StoryWorkspace::observe() {
    bool submissionSettled = false;
    if (!m_submitting.isEmpty() && m_controller && !busy()) {
        submissionSettled = true;
        const auto saved = controllerResource();
        const bool entity = m_submitted.value("metadata").isObject();
        const auto field = entity ? QStringLiteral("metadata") : QStringLiteral("document");
        if (controllerError().isEmpty() && key() == m_submitting && saved.value("id") == m_submitted.value("id") && saved.value(field) == m_submitted.value(field) && (entity || saved.value("name") == m_submitted.value("name"))) {
            if (m_service) { m_projectBase = saved; }
            else { m_drafts.remove(m_submitting); m_jsonDrafts.remove(m_submitting); }
        } else { m_error = "Save was not confirmed. Your draft is retained. Retry after reconnecting, or reopen to check for conflicts."; }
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
    if (!submissionSettled && m_hasObserved && activeKey == m_observedKey && loaded == m_observedResource &&
        busyNow == m_observedBusy && errorNow == m_observedError && linked == m_observedLinked) {
        return;
    }
    if (m_observedKey != activeKey) {
        m_observedKey = activeKey; m_error.clear();
        for (const auto& raw : m_jsonDrafts.value(activeKey)) { if (!raw.error.isEmpty()) { m_error = raw.error; break; } }
    }
    m_hasObserved = true;
    m_observedResource = loaded;
    m_observedBusy = busyNow;
    m_observedError = errorNow;
    m_observedLinked = linked;
    emit resourceChanged(); emit changed();
}
void StoryWorkspace::discard() { if (m_service || !m_controller || busy()) { return; } m_drafts.remove(key()); m_jsonDrafts.remove(key()); releaseDraftProtection(); refreshDraftProtection(); m_error.clear(); attachConfiguredService(); emit resourceChanged(); emit changed(); }
QStringList StoryWorkspace::entityIds() const {
    const auto document = QJsonObject::fromVariantMap(resource()).value("document").toObject();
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
    if (value.isUndefined() || value.isNull()) { return "[]"; }
    return QString::fromUtf8(value.isArray() ? QJsonDocument(value.toArray()).toJson(QJsonDocument::Indented) : QJsonDocument(value.toObject()).toJson(QJsonDocument::Indented));
}
bool StoryWorkspace::patchJson(const QString& shotId, const QString& field, const QString& text) {
    if (m_service) { return false; }
    QJsonParseError error;
    const auto parsed = QJsonDocument::fromJson(text.toUtf8(), &error);
    if (error.error != QJsonParseError::NoError) { m_error = "Invalid JSON: " + error.errorString(); emit changed(); return false; }
    const QJsonValue value = parsed.isArray() ? QJsonValue(parsed.array()) : QJsonValue(parsed.object());
    return shotId.isEmpty() ? patchDocument(field, value) : patchShot(shotId, field, value);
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
