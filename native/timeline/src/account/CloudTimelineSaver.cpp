#include "CloudTimelineSaver.h"
#include "server/ServerTimelineProbe.h"

#include "model/TimelineModel.h"
#include "nodetool/account/account_session.h"
#include "nodetool/account/cloud_drafts.h"
#include "nodetool/account/net_http_transport.h"
#include "nodetool/account/qt/CloudDocument.h"
#include "server/AutosaveController.h"
#include "qt-json/DocumentJson.h"

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QEvent>
#include <QJsonDocument>
#include <QScopeGuard>
#include <QUndoStack>

#include <chrono>
#include <utility>
#include <vector>

namespace nt::account {

namespace accountlib = nodetool::account;

namespace {
constexpr const char* kSettings[] = {"fps", "width", "height"};
}  // namespace

QJsonObject CloudTimelineSaver::withDraft(const nt::schema::Root& root, const QJsonObject& draft) {
    const QJsonObject rawSequence = root ? root->toJson() : QJsonObject{};
    QJsonObject merged = draft;
    const QJsonObject document = server::documentForSave(rawSequence);
    for (auto it = rawSequence.begin(); it != rawSequence.end(); ++it) {
        if (!document.contains(it.key()) && !merged.contains(it.key())) {
            merged.insert(it.key(), it.value());
        }
    }
    return merged;
}

bool CloudTimelineSaver::isCloudDraftKey(QStringView key) {
    for (const char* row : {"id", "projectId", "workflowId", "name", "durationMs", "createdAt", "updatedAt",
                            "schemaVersion"}) {
        if (key == QLatin1String(row)) { return false; }
    }
    return true;
}

QJsonObject CloudTimelineSaver::cloudDraft(const nt::schema::Root& root) {
    const QJsonObject rawSequence = root ? root->toJson() : QJsonObject{};
    QJsonObject draft = server::documentForSave(rawSequence);
    for (const char* key : kSettings) {
        if (rawSequence.contains(QLatin1String(key))) {
            draft.insert(QLatin1String(key), rawSequence.value(QLatin1String(key)));
        }
    }
    return draft;
}

CloudTimelineSaver::CloudTimelineSaver(TimelineModel& model, std::shared_ptr<accountlib::AccountSession> session,
                                       CloudTimelineOptions options, QObject* parent)
    : QObject(parent), m_model(model), m_options(std::move(options)) {
    std::vector<std::pair<std::string, std::string>> headers;
    if (!m_options.localToken.isEmpty()) {
        headers.emplace_back("Authorization", ("Bearer " + m_options.localToken).toStdString());
    }
    const QUrl local = m_options.localServer.adjusted(QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment);
    accountlib::qt::CloudDocumentServices services;
    services.session = std::move(session);
    services.store = m_options.draftStore
                         ? m_options.draftStore()
                         : accountlib::makeLocalServerDraftStore(std::make_unique<accountlib::NetHttpTransport>(),
                                                                 local.toString(QUrl::StripTrailingSlash).toStdString(),
                                                                 std::move(headers));
    if (m_options.transport) {
        services.transport = m_options.transport();
    }
    services.kind = "timeline";
    services.documentId = m_options.timelineId.toStdString();
    services.role = m_options.role.toStdString();
    m_document = std::make_unique<accountlib::qt::CloudDocument>(std::move(services));
    connect(m_document.get(), &accountlib::qt::CloudDocument::opened, this,
            [this](const QString&, const QString& draft) { applyDraft(draft); });
    connect(m_document.get(), &accountlib::qt::CloudDocument::openFailed, this,
            [this](const QString& reason) { fail(tr("Cloud timeline not opened: %1").arg(reason)); });
    connect(m_document.get(), &accountlib::qt::CloudDocument::stateChanged, this, &CloudTimelineSaver::updateReadOnly);
    connect(&m_model, &TimelineModel::commandSettled, this, &CloudTimelineSaver::sendEdit);
    // Settings, moves, undo and redo change the stack without settling a
    // command, as the server autosave hears them (AutosaveController).
    connect(m_model.undoStack(), &QUndoStack::indexChanged, this, &CloudTimelineSaver::sendEdit);
    // No edit before the draft this account kept is known and applied: an
    // edit on the server's revision would replace that draft.
    // Edits arrive per gesture step. Save after the edits stop for a short
    // time, and at least once per max interval while edits continue.
    m_saveDebounce.setTimerType(Qt::PreciseTimer);
    m_saveDebounce.setSingleShot(true);
    m_saveDebounce.setInterval(m_options.saveIdleMs);
    connect(&m_saveDebounce, &QTimer::timeout, this, &CloudTimelineSaver::captureEdit);
    m_saveDeadline.setTimerType(Qt::PreciseTimer);
    m_saveDeadline.setSingleShot(true);
    m_saveDeadline.setInterval(m_options.saveMaxDeferMs);
    connect(&m_saveDeadline, &QTimer::timeout, this, &CloudTimelineSaver::captureEdit);
    m_serializationPoll.setInterval(1);
    connect(&m_serializationPoll, &QTimer::timeout, this, [self = QPointer<CloudTimelineSaver>(this)] {
        if (self) { self->finishSerialization(false); }
    });
    if (auto* app = QCoreApplication::instance()) {
        connect(app, &QCoreApplication::aboutToQuit, this, [self = QPointer<CloudTimelineSaver>(this)] {
            if (self) { self->flushSerialization(); self->m_document->writeLocally(); }
        });
    }
    updateReadOnly();
    m_document->open();
}

CloudTimelineSaver::~CloudTimelineSaver() {
    flushSerialization();
    if (m_worker) {
        m_worker->wait();
    }
}

QObject* CloudTimelineSaver::document() const { return m_document.get(); }

void CloudTimelineSaver::guardClose(QWindow* window) {
    if (m_window) {
        m_window->removeEventFilter(this);
    }
    m_window = window;
    if (window) {
        window->installEventFilter(this);
    }
}

bool CloudTimelineSaver::eventFilter(QObject* watched, QEvent* event) {
    if (event->type() != QEvent::Close || watched != m_window || m_closeApproved) {
        return QObject::eventFilter(watched, event);
    }
    flushSerialization();
    if (!m_encodingFailed && m_document->writeLocally()) {
        return QObject::eventFilter(watched, event);
    }
    event->ignore();
    if (!m_closeBlocked) {
        m_closeBlocked = true;
        emit closeBlockedChanged();
    }
    return true;
}

nt::server::SaveDocumentResult CloudTimelineSaver::saveDocument() {
    if (!m_model.root()) {
        return {.ok = false, .error = QStringLiteral("Open a document first.")};
    }
    if (m_model.readOnly()) {
        return {.ok = false, .error = QStringLiteral("The document is read-only.")};
    }
    if (m_saveDebounce.isActive()) { captureEdit(); }
    // The draft is the save projection, so the typed comparison decides (D22).
    if (!m_lastSnapshot || !server::sameSaveContent(m_model.documentSnapshot(), m_lastSnapshot)) {
        return {.ok = false, .error = tr("Finish or cancel the current edit before saving.")};
    }
    flushSerialization();
    if (m_encodingFailed) { return {.ok = false, .error = m_error}; }
    const bool ok = m_document->writeLocally();
    if (!ok) {
        fail(tr("Could not write the cloud document's local draft."));
    } else if (!m_error.isEmpty()) {
        fail({});
    }
    return {.ok = ok, .error = ok ? QString() : m_error};
}

void CloudTimelineSaver::retryClose() {
    cancelClose();
    if (m_window) {
        m_window->close();
    }
}

void CloudTimelineSaver::discardAndClose() {
    m_closeApproved = true;
    cancelClose();
    if (m_window) {
        m_window->close();
    }
}

void CloudTimelineSaver::cancelClose() {
    if (m_closeBlocked) {
        m_closeBlocked = false;
        emit closeBlockedChanged();
    }
}

void CloudTimelineSaver::updateReadOnly() { m_model.setReadOnly(m_recovering || m_document->readOnly()); }

void CloudTimelineSaver::recovered() {
    m_recovering = false;
    updateReadOnly();
}

void CloudTimelineSaver::sendEdit() {
    if (m_recovering || m_applying) {
        return;
    }
    if (!m_saveDeadline.isActive()) { m_saveDeadline.start(); }
    m_saveDebounce.start();
}

void CloudTimelineSaver::captureEdit() {
    m_saveDebounce.stop();
    m_saveDeadline.stop();
    if (m_recovering || m_applying) {
        return;
    }
    const auto snapshot = m_model.documentSnapshot();
    if (snapshot == m_lastSnapshot) { return; }
    m_lastSnapshot = snapshot;
    m_pendingSnapshot = snapshot;
    finishSerialization(false);
}

void CloudTimelineSaver::finishSerialization(bool wait) {
    bool publish = false;
    bool reportFailure = false;
    if (m_serialization.valid()) {
        if (!wait && m_serialization.wait_for(std::chrono::seconds(0)) != std::future_status::ready) { return; }
        auto result = m_serialization.get();
        m_saveCache = std::move(result.cache);
        m_encodingFailed = result.text.isEmpty();
        if (m_encodingFailed) {
            reportFailure = true;
        } else if (result.hash != m_lastHash || result.text != m_lastSent) {
            m_lastHash = std::move(result.hash);
            m_lastSent = std::move(result.text);
            publish = true;
        }
    }
    if (m_pendingSnapshot) {
        auto snapshot = std::exchange(m_pendingSnapshot, {});
        m_serialization = std::async(std::launch::async,
            [snapshot = std::move(snapshot), cache = std::move(m_saveCache), source = m_sourceJson,
             beforeSerialize = m_options.beforeSerialize]() mutable {
                if (beforeSerialize) { beforeSerialize(); }
                const auto bytes = source.isEmpty()
                    ? cache.serialize(snapshot, &CloudTimelineSaver::isCloudDraftKey)
                    : nt::qtjson::exactJson(cloudDraft(snapshot), source);
                return Serialized{QString::fromUtf8(bytes),
                    QCryptographicHash::hash(bytes, QCryptographicHash::Sha256), std::move(cache)};
            });
        m_serializationPoll.start();
    } else {
        m_serializationPoll.stop();
    }
    // edit() emits stateChanged synchronously. A listener may commit another
    // edit, so finish updating the worker/poll state before publishing.
    if (reportFailure) { fail(tr("Could not encode the timeline draft.")); }
    else if (publish) { m_document->edit(m_lastSent); }
}

void CloudTimelineSaver::flushSerialization() {
    if (m_saveDebounce.isActive()) { captureEdit(); }
    while (m_serialization.valid() || m_pendingSnapshot) { finishSerialization(true); }
}

void CloudTimelineSaver::fail(const QString& error) {
    m_error = error;
    emit errorChanged();
}

void CloudTimelineSaver::applyDraft(const QString& text) {
    const auto bytes = text.toUtf8();
    const QJsonObject draft = QJsonDocument::fromJson(bytes).object();
    m_sourceJson = draft.isEmpty() ? m_model.timeline().sourceJson : bytes;
    const auto current = m_model.root();
    if (draft.isEmpty() || draft == cloudDraft(current)) {
        // The revision opened is what the cloud holds: nothing to send yet.
        m_lastSnapshot = m_model.documentSnapshot();
        recovered();
        return;
    }
    const QJsonObject raw = withDraft(current, draft);
    const server::ServerOpenOptions options{m_options.origin, m_options.timelineId, m_options.cacheRoot,
        m_options.accessToken, true, {}, m_options.authorizer};
    // The worker owns the promise. get() gives the UI a synchronized,
    // immutable result, including when Qt itself is not TSan-instrumented.
    std::promise<server::ServerOpenResult> completion;
    const auto handoff = completion.get_future().share();
    auto* worker = QThread::create([options, raw, completion = std::move(completion)]() mutable {
        completion.set_value(server::resolveProbedTimelineDocumentMedia(options, raw));
    });
    // Parented to this object, which waits for it in its destructor.
    worker->setParent(this);
    m_worker = worker;
    connect(worker, &QThread::finished, this,
            [self = QPointer<CloudTimelineSaver>(this), worker = QPointer<QThread>(worker), handoff, draft] {
        if (!self || !worker) { return; }
        const auto& result = handoff.get();
        worker->deleteLater();
        if (!result.timeline) {
            // The window stays read-only, so the kept draft is not replaced.
            self->fail(tr("The edits kept on this computer could not be opened: %1").arg(result.error));
            return;
        }
        // The edits below go onto the stack as one restored draft: none is
        // sent until all are applied, so the cloud never sees half of it.
        self->m_applying = true;
        self->recovered();
        const auto applied = qScopeGuard([self] {
            if (!self) { return; }
            self->m_applying = false;
            self->sendEdit();
        });
        for (const auto& media : result.timeline->clips) {
            self->m_model.registerMedia(media);
        }
        const QJsonObject before = cloudDraft(self->m_model.root());
        if (server::documentForSave(draft) != server::documentForSave(before) &&
            self->m_model.applyEdit(QStringLiteral("restoreDocument"), QJsonObject{{QStringLiteral("document"), draft}}) == 0) {
            self->m_recovering = true;
            self->updateReadOnly();
            self->fail(tr("The edits kept on this computer could not be applied."));
            return;
        }
        if (result.timeline->pendingMedia) {
            const QPointer<TimelineModel> model(&self->m_model);
            self->m_recoveredMedia = result.timeline->pendingMedia->bind(self->m_model, [model](const nt::Clip& media) {
                if (model) { model->registerMedia(media); }
            });
        }
        QJsonObject settings;
        bool changed = false;
        for (const char* key : kSettings) {
            const QLatin1String name(key);
            settings.insert(name, draft.contains(name) ? draft.value(name) : before.value(name));
            changed = changed || settings.value(name) != before.value(name);
        }
        if (changed) {
            // setProjectSettings keeps a tempo it is not given.
            if (self->m_model.applyEdit(QStringLiteral("setProjectSettings"), settings) == 0) {
                self->fail(tr("The frame rate and size kept on this computer could not be applied."));
            }
        }
    });
    worker->start();
}

}  // namespace nt::account
