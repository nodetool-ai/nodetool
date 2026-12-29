#include "DocumentServiceClient.h"
#include "qt-json/OrderedJson.h"
#include "../../timeline/src/documentservice/CommandCatalogue.h"

#include <QHostAddress>
#include <QJsonArray>
#include <QPointer>
#include <QUuid>

#include <utility>

namespace nt::documentservice {
namespace savejson = nodetool::document_cores::savejson;
namespace {
constexpr qint64 maxRequest = 1024 * 1024;
constexpr qint64 maxFrame = 32 * 1024 * 1024;
constexpr int responseTimeoutMs = 5000;

bool validHistory(const QJsonObject& history) {
    return history.value(u"canUndo").isBool() && history.value(u"canRedo").isBool() &&
           history.value(u"undoText").isString() && history.value(u"redoText").isString();
}

} // namespace

DocumentServiceClient::DocumentServiceClient(quint16 port, QString token, DocumentReceiver receiveDocument,
                                             EditPolicy editPolicy)
    : m_port(port), m_token(std::move(token)), m_receiveDocument(std::move(receiveDocument)),
      m_editPolicy(editPolicy) {
    m_socket.setReadBufferSize(maxFrame + 1);
    m_timeout.setSingleShot(true);
    m_timeout.setInterval(responseTimeoutMs);
    connect(&m_socket, &QTcpSocket::connected, this, &DocumentServiceClient::connected);
    connect(&m_socket, &QTcpSocket::readyRead, this, &DocumentServiceClient::drain);
    connect(&m_socket, &QTcpSocket::disconnected, this, &DocumentServiceClient::disconnected);
    connect(&m_socket, &QTcpSocket::errorOccurred, this, &DocumentServiceClient::socketError);
    connect(&m_timeout, &QTimer::timeout, this, &DocumentServiceClient::timedOut);
    connect(this, &DocumentServiceClient::stateChanged, this, &DocumentServiceClient::flushEdits,
            Qt::QueuedConnection);
    connect(this, &DocumentServiceClient::stateChanged, this, &DocumentServiceClient::flushAutomation,
            Qt::QueuedConnection);
}

DocumentServiceClient::~DocumentServiceClient() {
    m_timeout.stop();
    m_socket.disconnect(this);
    m_socket.abort();
}

bool DocumentServiceClient::reconnect() {
    if (automationRetryAvailable()) {
        m_automationBlocked = false;
        m_automationError.clear();
        emit stateChanged();
        return true;
    }
    if (m_socket.state() != QAbstractSocket::UnconnectedState || m_waitingForSnapshot) { return false; }
    m_error.clear();
    m_waitingForSnapshot = true;
    m_receivedCommands = false;
    m_timeout.start();
    m_socket.connectToHost(QHostAddress::LocalHost, m_port);
    emit stateChanged();
    return true;
}

bool DocumentServiceClient::ready() const {
    return m_socket.state() == QAbstractSocket::ConnectedState && !m_waitingForSnapshot &&
           !m_applying && m_receivedCommands;
}

bool DocumentServiceClient::send(const QJsonObject& request, QByteArrayView documentJson) {
    auto encoded = nt::qtjson::toOrdered(request);
    if (!encoded) { return false; }
    // A queued replacement retains the exact document from its edit, even
    // if a newer snapshot arrived before dispatch. Batch members without an
    // explicit document use the last snapshot for field ordering.
    const auto prepare = [this, documentJson](savejson::Ordered& call) {
        auto payload = call.find("payload");
        if (payload == call.end() || !payload->contains("document")) { return true; }
        auto& document = (*payload)["document"];
        std::string error;
        if (!documentJson.isEmpty()) {
            return savejson::parseStrict({documentJson.data(), static_cast<std::size_t>(documentJson.size())},
                                         document, error) && document.is_object();
        }
        savejson::Ordered snapshot;
        if (!savejson::parseStrict(m_snapshotJson.toStdString(), snapshot, error)) { return false; }
        const auto member = snapshot.find("document");
        document = nt::qtjson::applyProjection(std::move(document), member == snapshot.end() ? snapshot : *member);
        return true;
    };
    if (!prepare(encoded.value)) { return false; }
    if (const auto edits = encoded.value.find("edits"); edits != encoded.value.end()) {
        for (auto& edit : *edits) {
            if (!prepare(edit)) { return false; }
        }
    }
    if (!documentJson.isEmpty() && !savejson::checkDepth(encoded.value)) { return false; }
    const auto frame = QByteArray::fromStdString(savejson::stringifyExact(encoded.value)) + '\n';
    return frame.size() <= maxRequest && m_socket.write(frame) == frame.size();
}

void DocumentServiceClient::connected() {
    m_socket.setSocketOption(QAbstractSocket::LowDelayOption, 1);
    if (!send({{"op", "open"}, {"token", m_token}}) || !send({{"op", "commands"}, {"format", "canonical"}})) {
        fail(tr("Could not open the document service session."));
    }
}

void DocumentServiceClient::disconnected() {
    if (m_waitingForSnapshot || m_receivedCommands || pending()) {
        fail(tr("Disconnected from the document service."));
    }
}

void DocumentServiceClient::socketError() { fail(tr("Document service: %1").arg(m_socket.errorString())); }
void DocumentServiceClient::timedOut() { fail(tr("The document service did not respond.")); }

QJsonObject DocumentServiceClient::wireEdit(const QString& name, const QJsonObject& payload, bool& canonical) const {
    if (const auto call = commands::canonicalWireCall(name, payload); call && m_canonicalCommands.contains(call->name)) {
        canonical = true;
        return {{"name", call->name}, {"payload", call->payload}};
    }
    canonical = m_canonicalCommands.contains(name) && !m_legacyCommands.contains(name);
    if (canonical || m_legacyCommands.contains(name)) { return {{"name", name}, {"payload", payload}}; }
    return {};
}

bool DocumentServiceClient::edit(const QString& name, const QJsonObject& payload, EditCheck check, EditApplied applied,
                                 QByteArray documentJson) {
    if ((!ready() && !check) || m_editsBlocked) { return false; }
    bool canonical = false;
    auto request = wireEdit(name, payload, canonical);
    if (request.isEmpty()) {
        m_error = tr("The document service does not support %1.").arg(name);
        emit stateChanged();
        return false;
    }
    request.insert("op", "edit");
    if (canonical) { request.insert("format", "canonical"); }
    return enqueueEdit(std::move(request), std::move(check), std::move(applied), std::move(documentJson));
}

bool DocumentServiceClient::editBatch(const QJsonArray& edits, const QString& label, EditCheck check, EditApplied applied) {
    if ((!ready() && !check) || m_editsBlocked) { return false; }
    QJsonArray mapped;
    bool allCanonical = !edits.isEmpty();
    for (const auto& value : edits) {
        const auto member = value.toObject();
        const auto name = member.value(u"name").toString();
        const auto payload = member.value(u"payload");
        bool canonical = false;
        const auto request = wireEdit(name, payload.toObject(), canonical);
        if (member.size() != 2 || !payload.isObject() || request.isEmpty()) {
            m_error = tr("The document service does not support this edit group.");
            emit stateChanged();
            return false;
        }
        mapped.append(request);
        allCanonical &= canonical;
    }
    QJsonObject request{{"op", "edit_batch"}, {"edits", mapped}};
    if (!label.isNull()) { request.insert("label", label); }
    if (allCanonical) { request.insert("format", "canonical"); }
    return enqueueEdit(std::move(request), std::move(check), std::move(applied));
}

bool DocumentServiceClient::enqueueEdit(QJsonObject request, EditCheck check, EditApplied applied, QByteArray documentJson) {
    if (m_editPolicy == EditPolicy::Single) {
        if (!ready() || pending() || m_editsBlocked) { return false; }
        if (check && !check()) {
            m_error = tr("The document changed before this edit could be sent.");
            emit stateChanged();
            return false;
        }
        if (!mutate(std::move(request), documentJson)) { return false; }
        m_singleApplied = std::move(applied);
        return true;
    }
    m_edits.enqueue({std::move(request), std::move(check), std::move(applied), std::move(documentJson)});
    if (m_socket.state() == QAbstractSocket::UnconnectedState) {
        retainEdits(tr("Disconnected from the document service."));
    }
    if (!ready() || inFlight()) { emit stateChanged(); }
    else { flushEdits(); }
    return true;
}

void DocumentServiceClient::flushEdits() {
    if (!ready() || inFlight() || m_editsBlocked || m_edits.isEmpty()) { return; }
    auto& edit = m_edits.head();
    if (edit.check && !edit.check()) {
        retainEdits(tr("The clips or tracks changed during this edit."));
        emit stateChanged();
        return;
    }
    edit.request.insert("mutationId", QUuid::createUuid().toString(QUuid::Id128));
    edit.request.insert("expectedRevision", m_revision);
    m_sendingEdit = true;
    const QPointer<DocumentServiceClient> self(this);
    if (!sendMutation(edit.request, edit.documentJson) && self) {
        retainEdits(m_error);
        emit stateChanged();
    }
}

void DocumentServiceClient::retainEdits(const QString& error) {
    if (m_edits.isEmpty() || m_editsBlocked) { return; }
    m_sendingEdit = false;
    m_editsBlocked = true;
    m_editError = tr("%1 %n edit(s) retained.", nullptr, m_edits.size()).arg(error);
}

void DocumentServiceClient::discardRetainedEdits() {
    if (!m_editsBlocked) { return; }
    m_edits.clear();
    m_editsBlocked = false;
    m_editError.clear();
    m_error.clear();
    emit stateChanged();
}

bool DocumentServiceClient::undo() { return canUndo() && mutate({{"op", "undo"}}); }
bool DocumentServiceClient::redo() { return canRedo() && mutate({{"op", "redo"}}); }

bool DocumentServiceClient::mutate(QJsonObject request, QByteArrayView documentJson) {
    if (!ready() || pending() || m_editsBlocked) { return false; }
    const auto id = QUuid::createUuid().toString(QUuid::Id128);
    request.insert("mutationId", id);
    request.insert("expectedRevision", m_revision);
    return sendMutation(request, documentJson);
}

bool DocumentServiceClient::sendMutation(const QJsonObject& request, QByteArrayView documentJson) {
    if (!send(request, documentJson)) {
        m_error = tr("Could not send this edit to the document service.");
        emit stateChanged();
        return false;
    }
    m_pendingId = request.value(u"mutationId").toString();
    m_error.clear();
    m_timeout.start();
    emit stateChanged();
    return true;
}

void DocumentServiceClient::recordAutomation(QJsonObject payload) {
    m_automationPasses.enqueue(std::move(payload));
    emit stateChanged();
}

void DocumentServiceClient::flushAutomation() {
    if (!ready() || pending() || m_editsBlocked || m_automationBlocked || m_automationPasses.isEmpty()) { return; }
    m_automationResending = !m_automationRequest.isEmpty();
    if (!m_automationResending) {
        const auto name = QStringLiteral("writeTrackAutomationPass");
        const auto call = commands::canonicalWireCall(name, m_automationPasses.head());
        if (!call || !m_canonicalCommands.contains(name)) {
            m_automationBlocked = true;
            m_automationError = tr("Automation recording is retained. The document service cannot apply this pass.");
            emit stateChanged();
            return;
        }
        m_automationRequest = {{"op", "edit"}, {"format", "canonical"}, {"name", call->name},
                               {"payload", call->payload}, {"expectedRevision", m_revision},
                               {"mutationId", QUuid::createUuid().toString(QUuid::Id128)}};
    }
    const QPointer<DocumentServiceClient> self(this);
    if (!sendMutation(m_automationRequest) && self) {
        m_automationBlocked = true;
        m_automationError = tr("Automation recording is retained. The pass could not be sent.");
        emit stateChanged();
    }
}

bool DocumentServiceClient::pendingAutomation() const {
    return inFlight() && m_pendingId == m_automationRequest.value(u"mutationId").toString();
}

void DocumentServiceClient::completeAutomation() {
    m_automationPasses.dequeue();
    m_automationRequest = {};
    m_automationError.clear();
}

void DocumentServiceClient::drain() {
    const QPointer<DocumentServiceClient> self(this);
    while (self && m_socket.canReadLine()) {
        const auto line = m_socket.readLine();
        if (line.size() > maxFrame) { fail(tr("Document service reply is too large.")); return; }
        savejson::Ordered parsed;
        std::string error;
        if (!savejson::parseStrict(line.toStdString(), parsed, error) || !parsed.is_object()) {
            fail(tr("Invalid document service reply."));
            return;
        }
        const auto response = nt::qtjson::toQJson(parsed);
        if (!response) { fail(response.error); return; }
        const auto document = parsed.find("document");
        receive(response.value.toObject(), document == parsed.end() ? QByteArray{} :
                QByteArray::fromStdString(savejson::stringifyExact(*document)));
    }
    if (self && m_socket.bytesAvailable() >= maxFrame) { fail(tr("Document service reply is too large.")); }
}

void DocumentServiceClient::receive(const QJsonObject& response, QByteArray snapshotJson) {
    const auto type = response.value(u"type").toString();
    if (type == u"saved") {
        if (m_waitingForSnapshot) { return; }
        const auto revision = response.value(u"revision").toInteger(-1);
        if (revision != m_revision || response.value(u"savedRevision").toInteger(-1) != revision) {
            fail(tr("Invalid document service save notification."));
        }
        return;
    }
    if (type == u"commands") {
        const auto canonical = response.value(u"canonicalCommands");
        const auto legacy = canonical.isUndefined() ? response.value(u"commands") : response.value(u"legacyCommands");
        if (!legacy.isArray() || (!canonical.isUndefined() && !canonical.isArray())) {
            fail(tr("Invalid document service command list."));
            return;
        }
        m_canonicalCommands.clear();
        m_legacyCommands.clear();
        for (const auto& entry : canonical.toArray()) { m_canonicalCommands.insert(entry.toString()); }
        for (const auto& entry : legacy.toArray()) { m_legacyCommands.insert(entry.toString()); }
        m_receivedCommands = true;
        if (!m_waitingForSnapshot && !pending()) { m_timeout.stop(); }
        emit stateChanged();
        return;
    }
    if (type == u"error" || type == u"replay") {
        // A refresh supersedes a pending mutation and may follow its already queued receipt.
        if (m_waitingForSnapshot && m_revision >= 0) { return; }
        if (!inFlight() || response.value(u"mutationId").toString() != m_pendingId) {
            fail(tr("Unexpected document service receipt."));
            return;
        }
        const bool automation = pendingAutomation();
        m_pendingId.clear();
        m_singleApplied = {};
        m_timeout.stop();
        const auto code = response.value(u"code").toString();
        if (m_sendingEdit) {
            if (code == u"revision_conflict" && m_edits.head().check) {
                // A guarded gesture can revalidate its dependencies after the refresh.
                m_sendingEdit = false;
            } else {
                retainEdits(tr("Document service refused the edit (%1).").arg(code));
            }
        }
        if (automation && type == u"replay") { completeAutomation(); }
        if (automation && type == u"error") {
            const bool conflict = code == u"revision_conflict";
            // A retry preserves the original id and expected revision. A
            // conflict outside the replay window cannot rule out a lost receipt.
            const auto sentRevision = m_automationRequest.value(u"expectedRevision").toInteger();
            const auto currentRevision = response.value(u"revision").toInteger(-1);
            const bool uncertain = m_automationResending && conflict && currentRevision - sentRevision > 128;
            if (!uncertain) { m_automationRequest = {}; }
            if (!conflict || uncertain) {
                m_automationBlocked = true;
                m_automationError = tr("Automation recording is retained. The document service refused the pass (%1).").arg(code);
            }
        }
        const QString message = type == u"error" && !automation ? tr("Document service refused the edit (%1).").arg(code) : QString{};
        if (type == u"replay" || code == u"revision_conflict" || response.value(u"revision").toInteger(-1) != m_revision) {
            synchronize(message);
        } else {
            m_error = message;
            emit stateChanged();
        }
        return;
    }
    const auto revision = response.value(u"revision").toInteger(-1);
    const auto history = response.value(u"history").toObject();
    const bool snapshot = type == u"snapshot";
    if (snapshot) {
        if (!m_waitingForSnapshot || revision < 0 || !validHistory(history)) {
            fail(tr("Invalid document service snapshot."));
            return;
        }
    } else if (type == u"changed") {
        if (m_waitingForSnapshot) { return; }
        if (m_revision < 0 || revision != m_revision + 1 ||
            response.value(u"baseRevision").toInteger(-1) != m_revision || !validHistory(history)) {
            synchronize(tr("Refreshing the document service state."));
            return;
        }
    } else {
        fail(tr("Unknown document service reply."));
        return;
    }

    const QPointer<DocumentServiceClient> self(this);
    const auto previous = m_snapshotJson;
    if (snapshot) { m_snapshotJson = std::move(snapshotJson); }
    m_applying = true;
    const bool accepted = m_receiveDocument(snapshot ? Frame::Snapshot : Frame::Delta,
                                             snapshot ? response.value(u"document").toObject() : response);
    if (!self) { return; }
    m_applying = false;
    if (!accepted) {
        if (snapshot) {
            m_snapshotJson = previous;
            fail(tr("The document service returned an invalid document."));
        }
        else { synchronize(tr("Refreshing the document service state.")); }
        return;
    }

    EditApplied applied;
    if (snapshot) {
        m_waitingForSnapshot = false;
        if (m_receivedCommands) { m_timeout.stop(); }
    } else if (inFlight() && response.value(u"mutationId").toString() == m_pendingId) {
        if (pendingAutomation()) { completeAutomation(); }
        if (m_sendingEdit) {
            m_sendingEdit = false;
            applied = m_edits.dequeue().applied;
        } else if (m_singleApplied) {
            applied = std::exchange(m_singleApplied, {});
        }
        m_pendingId.clear();
        m_timeout.stop();
    }
    m_revision = revision;
    m_canUndo = history.value(u"canUndo").toBool();
    m_canRedo = history.value(u"canRedo").toBool();
    m_undoText = history.value(u"undoText").toString();
    m_redoText = history.value(u"redoText").toString();
    if (applied) { applied(); }
    if (self) { emit stateChanged(); }
}

void DocumentServiceClient::synchronize(const QString& error) {
    if (m_sendingEdit) { retainEdits(error); }
    m_pendingId.clear();
    m_singleApplied = {};
    m_waitingForSnapshot = true;
    m_error = error;
    m_timeout.start();
    if (send({{"op", "read"}})) { emit stateChanged(); }
    else { fail(tr("Could not refresh the document service.")); }
}

void DocumentServiceClient::fail(const QString& error) {
    retainEdits(error);
    m_timeout.stop();
    m_waitingForSnapshot = false;
    m_receivedCommands = false;
    m_pendingId.clear();
    m_singleApplied = {};
    m_error = m_automationPasses.isEmpty() ? error : tr("%1 Automation recording is retained.").arg(error);
    m_socket.abort();
    emit stateChanged();
}

} // namespace nt::documentservice
