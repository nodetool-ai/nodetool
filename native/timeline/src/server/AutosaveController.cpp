#include "model/DocumentJsonView.h"
#include "qt-json/DocumentJson.h"
#include "server/AutosaveController.h"
#include "server/ServerTimelineMedia.h"
#include "server/ServerTimelineProbe.h"
#include "server/CacheRoot.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#include "server/sync/DocumentApplier.h"

#include <nodetool/core/detail/tsan.h>
#include <nodetool/documents/server.h>
#include <nodetool/protocol/refs.h>
#include <nodetool/session/session.h>

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QEventLoop>
#include <QHash>
#include <QPointer>
#include <QLoggingCategory>
#include <QScopeGuard>
#include <QThread>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>
#include <QStandardPaths>
#include <QUndoStack>
#include <QUuid>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <future>
#include <memory>
#include <stdexcept>
#include <utility>

namespace nt::server {
Q_LOGGING_CATEGORY(syncLog, "nodetool.timeline.sync", QtInfoMsg)

namespace {

// native-rules #14: namespace-scope mutable atomic counter shared by all controllers
std::atomic<int> liveWorkers{0};

QJsonObject saveContentOf(const QJsonObject& raw) {
    QJsonObject content{{QStringLiteral("document"), documentForSave(raw)}};
    if (const auto name = raw.value(QStringLiteral("name")); name.isString() && !name.toString().isEmpty()) {
        content.insert(QStringLiteral("name"), name);
    }
    for (const auto* key : {"fps", "width", "height"}) {
        content.insert(QLatin1String(key), raw.value(QLatin1String(key)));
    }
    return content;
}

QJsonObject rawOf(const nt::schema::Root& root) { return root ? root->toJson() : QJsonObject{}; }

// The typed save projection: the document with the sequence-row fields that a
// save does not send cleared. name, fps, width and height stay, as in saveContent.
nt::schema::Document saveProjection(const nt::schema::Document& doc) {
    auto projected = doc;
    projected.editCold([](auto& cold) {
        cold.id.clear();
        cold.projectId.clear();
        cold.workflowId.reset();
        cold.durationMs = 0;
        cold.createdAt.clear();
        cold.updatedAt.clear();
        cold.schemaVersion.reset();
    });
    using Field = nt::schema::Document::Field;
    for (const Field field : {Field::Id, Field::ProjectId, Field::DurationMs, Field::CreatedAt, Field::UpdatedAt}) {
        projected.setOmitted(field);
    }
    // A row key with a wrong JSON type is in `extras` (D2). The save drops it too.
    for (const char* key : {"id", "projectId", "workflowId", "durationMs", "createdAt", "updatedAt",
                            "schemaVersion"}) {
        projected.extras.remove(QLatin1String(key));
    }
    if (!projected.has(Field::Name) || projected.nameOr().isEmpty()) {
        projected.editCold([](auto& cold) { cold.name.clear(); });
        projected.setOmitted(Field::Name);
        projected.extras.remove(QStringLiteral("name"));
    }
    return projected;
}

bool sameDocument(const nt::schema::Root& a, const nt::schema::Root& b) {
    return a == b || (a && b && *a == *b);
}

namespace host = nodetool;
namespace docs = nodetool::documents;

// No answer, a server error or throttling: worth another try. A conflict or
// a rejected document is not.
bool transient(const host::Error& e) {
    return e.code == host::Errc::Offline || e.code == host::Errc::Timeout ||
           ((e.code == host::Errc::Internal || e.code == host::Errc::Busy) && e.retryable);
}

// The server may have committed the save: keep it pending and repeat it.
bool outcomeUnknown(const host::Error& e) { return transient(e) || e.code == host::Errc::Cancelled; }

QString describe(const host::Error& e) {
    return e.message.empty() ? QStringLiteral("request failed") : QString::fromStdString(e.message);
}

// Thread-safe post. Callbacks run on the anchor's thread. The anchor is
// deleted on its own thread, so the last owner may be any thread.
class QtReceiver final : public host::Receiver {
public:
    QtReceiver() : m_anchor(std::make_unique<QObject>().release()) {}  // released into m_anchor, freed by deleteLater
    ~QtReceiver() override { m_anchor->deleteLater(); }
    QtReceiver(const QtReceiver&) = delete;
    QtReceiver& operator=(const QtReceiver&) = delete;
    void post(std::function<void()> fn) override {
        QMetaObject::invokeMethod(m_anchor, std::move(fn), Qt::QueuedConnection);
    }
private:
    QObject* m_anchor;  // owned: deleted through deleteLater in the destructor
};

std::shared_ptr<docs::Documents> shareDocumentsWithSession(
    std::unique_ptr<docs::Documents> documents,
    std::shared_ptr<nodetool::session::ServerSession> ownedSession) {
    return {documents.release(), [session = std::move(ownedSession)](docs::Documents* raw) mutable {
        std::unique_ptr<docs::Documents> owned(raw);
        if (!QCoreApplication::instance()) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            (void)owned->shutdown(deadline);
            owned.reset();
            if (session) {
                (void)session->shutdown(deadline);
                session.reset();
            }
            return;
        }
        auto* thread = QThread::create([owned = std::move(owned), session = std::move(session)]() mutable { // NOLINT(cppcoreguidelines-owning-memory): deleted by deleteLater on finished
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            (void)owned->shutdown(deadline);
            owned.reset();
            if (session) {
                (void)session->shutdown(deadline);
                session.reset();
            }
        });
        QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
        thread->moveToThread(QCoreApplication::instance()->thread());
        QObject::connect(QCoreApplication::instance(), &QObject::destroyed, thread, [thread] { thread->wait(); },
                         Qt::DirectConnection);
        thread->start();
    }};
}

struct OpenedServerDocuments {
    std::shared_ptr<nodetool::session::ServerSession> session;
    std::shared_ptr<docs::Documents> documents;
};

OpenedServerDocuments openServerDocuments(const SaveTarget& target) {
    if (!target.server.isValid() || target.server.host().isEmpty()) {
        return {};
    }
    nodetool::session::SessionOptions sessionOpts;
    sessionOpts.baseUrl = target.server.toEncoded().toStdString();
    sessionOpts.token = target.token.toStdString();
    sessionOpts.accountKey = userKeyFor({}, target.token).toStdString();
    sessionOpts.expectedInstance = target.expectedInstance.toStdString();
    auto createdSession = nodetool::session::ServerSession::create(std::move(sessionOpts));
    if (!createdSession) {
        qCWarning(syncLog, "save: no ServerSession for %s: %s", qPrintable(target.server.toString()),
                  createdSession.error().message.c_str());
        return {};
    }
    auto session = std::move(createdSession).value();

    docs::server::ServerOptions options;
    options.baseUrl = session->baseUrl();
    options.token = session->token();
    options.accountKey = session->accountKey();
    options.expectedInstance = session->expectedInstance();
    options.workThreads = 2;
    options.session = session;
    docs::DocumentGrants grants;
    grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Timeline};
    auto opened = docs::server::open(std::move(options), std::move(grants));
    if (!opened) {
        qCWarning(syncLog, "save: no Documents for %s: %s", qPrintable(target.server.toString()),
                  opened.error().message.c_str());
        (void)session->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        return {};
    }
    auto sharedDocs = shareDocumentsWithSession(std::move(opened).value(), session);
    return {std::move(session), std::move(sharedDocs)};
}

}  // namespace

QJsonObject documentForSave(const nt::schema::Root& root) { return documentForSave(rawOf(root)); }

QJsonObject saveContent(const nt::schema::Root& root) { return saveContentOf(rawOf(root)); }

bool sameSaveContent(const nt::schema::Root& a, const nt::schema::Root& b) {
    if (a == b) { return true; }
    if (!a || !b) { return false; }
    return saveProjection(*a) == saveProjection(*b);
}

nt::schema::Root rootFromJson(const QJsonObject& rawSequence) {
    return std::make_shared<const nt::schema::Document>(nt::schema::Document::fromJson(rawSequence));
}

QJsonObject documentForSave(const QJsonObject& raw) {
    QJsonObject doc = raw;
    // The sequence row, not the document (`timelineSequenceResponse` minus
    // `timelineDocument`). Editable size and rate are sent beside the document.
    for (const char* key : {"id", "projectId", "workflowId", "name", "fps", "width", "height", "durationMs",
                            "createdAt", "updatedAt", "schemaVersion"}) {
        doc.remove(QLatin1String(key));
    }
    return doc;
}

AutosaveController::AutosaveController(AssetCacheRoot cache, SaveTarget target, QUndoStack* undo,
                                       DocumentFn document, QString baseUpdatedAt, QByteArray sourceJson, QObject* parent)
    : QObject(parent),
      m_cache(std::move(cache)),
      m_target(std::move(target)),
      m_undo(undo),
      m_document(std::move(document)),
      m_base(std::move(baseUpdatedAt)),
      m_sourceJson(std::move(sourceJson)),
      m_receiver(std::make_shared<QtReceiver>()) {
    m_host = m_target.host;
    if (!m_host && !m_target.documents) {
        if (const auto active = activeTimelineHost()) {
            const bool matchesLocal = active->isLocal() && m_target.server.isEmpty();
            const bool matchesRemote = active->isRemote() && active->baseUrl() == m_target.server &&
                                       active->token() == m_target.token &&
                                       active->expectedInstance() == m_target.expectedInstance;
            if (matchesLocal || matchesRemote) {
                m_host = active;
            }
        }
    }
    m_documents = m_target.documents;
    if (m_host) {
        m_session = m_host->session();
        if (!m_documents) {
            m_documents = m_host->documents();
        }
    } else if (!m_documents) {
        auto opened = openServerDocuments(m_target);
        m_session = std::move(opened.session);
        m_documents = std::move(opened.documents);
    }
    m_ackRoot = m_document();  // the loaded content is what the server holds
    m_committedRoot = m_ackRoot;
    m_mergeBase = sync::mergeDocumentOf(rawOf(m_ackRoot));
    const QString appData = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
    if (!appData.isEmpty()) m_fallbackDirs << QDir(appData).filePath(QStringLiteral("recovery"));
    m_fallbackDirs << QDir(QDir::tempPath()).filePath(QStringLiteral("nodetool-timeline-recovery"));
    findEarlierCopies();
    m_timer.setTimerType(Qt::PreciseTimer);
    m_timer.setSingleShot(true);
    m_timer.setInterval(5000);  // D34: 5 s idle, at most 30 s of continued edits.
    m_deadline.setTimerType(Qt::PreciseTimer);
    m_deadline.setSingleShot(true);
    m_deadline.setInterval(30000);
    connect(&m_deadline, &QTimer::timeout, this, &AutosaveController::debounceExpired);
    connect(&m_timer, &QTimer::timeout, this, &AutosaveController::debounceExpired);
    m_retry.setSingleShot(true);
    connect(&m_retry, &QTimer::timeout, this, [this]() {
        if (m_retryRecovery && !m_deleted && !m_fetching && !m_saving) {
            m_retryRecovery = false;
            m_recoveryStopped = false;
            fetchExternal(true);
        } else if (dirty() && !m_recoveryStopped && !m_saving) {
            saveNow();
        }
    });
    connect(m_undo, &QUndoStack::indexChanged, this, &AutosaveController::documentChanged);
    connect(m_undo, &QUndoStack::cleanChanged, this, &AutosaveController::stateChanged);
    m_externalRetry.setSingleShot(true);
    m_externalRetry.setInterval(25);
    connect(&m_externalRetry, &QTimer::timeout, this, &AutosaveController::processExternal);
    QTimer::singleShot(0, this, &AutosaveController::startExternalSync);
}

AutosaveController::~AutosaveController() {
    if ((m_timer.isActive() || m_deadline.isActive()) && !m_quitDeadline) { flushBeforeQuit(2000); }
    m_localWatch.reset();
    m_changes.reset();
    // Fetch workers own their inputs and result and delete themselves after
    // finishing. Both workers share one shutdown wait budget.
    const QDeadlineTimer deadline = m_quitDeadline.value_or(QDeadlineTimer(2000));
    if (m_fetchWorker) m_fetchWorker->requestInterruption();
    if (m_restoreWorker) m_restoreWorker->requestInterruption();
    const auto remaining = [&deadline] { return static_cast<unsigned long>(std::max<qint64>(0, deadline.remainingTime())); };
    if (m_fetchWorker && !m_fetchWorker->wait(remaining())) {
        qCWarning(syncLog, "sync: fetch worker still running after shutdown wait");
    } else if (m_fetchWorker) {
        // A finished worker's deleteLater never runs once the event loop has
        // stopped at quit, so delete it here.
        // native-rules #2: naked delete of a QThread that also has deleteLater queued on finished
        delete m_fetchWorker.data();
    }
    if (m_restoreWorker && !m_restoreWorker->wait(remaining())) {
        qCWarning(syncLog, "sync: restore media worker still running after shutdown wait");
    } else if (m_restoreWorker) {
        // native-rules #2: naked delete of a QThread that also has deleteLater queued on finished
        delete m_restoreWorker.data();
    }
}

void AutosaveController::restartStoppedChain() {
    if (!m_recoveryStopped || m_deleted) {
        return;
    }
    m_recoveryStopped = false;
    m_casRecoveries = 0;
    m_retryAttempt = 0;
    m_retryRecovery = false;
    m_retry.stop();
}

int AutosaveController::liveFetchWorkers() { return liveWorkers.load(); }

void AutosaveController::setExternalSync(bool on) {
    m_externalSync = on;
    if (!on) {
        m_localWatch.reset();
        m_changes.reset();
    } else {
        startExternalSync();
    }
}

void AutosaveController::startExternalSync() {
    if (!m_externalSync || m_changes || m_localWatch || m_deleted) {
        return;
    }
    if ((m_host && m_host->isLocal()) || (m_documents && m_documents->backend() == "local")) {
        if (!m_documents) { return; }
        const QPointer<AutosaveController> guard(this);
        m_localWatch = std::make_unique<nodetool::Subscription>(m_documents->watch(
            docs::DocumentKind::Timeline, m_target.timelineId.toStdString(), m_receiver,
            [guard](const docs::DocumentEvent& ev) {
                if (!guard) { return; }
                if (ev.event == docs::ChangeEvent::Resync) {
                    guard->refreshExternal();
                    return;
                }
                if (ev.event == docs::ChangeEvent::Deleted) {
                    guard->externalChanged(QStringLiteral("deleted"), {}, {}, false);
                    return;
                }
                if (!ev.writerInstance.empty() && guard->m_documents &&
                    ev.writerInstance == guard->m_documents->instanceId()) {
                    return;
                }
                QJsonArray ops;
                bool hasOps = false;
                if (!ev.ops.empty()) {
                    const auto span = ev.ops.view();
                    const auto parsed = QJsonDocument::fromJson(QByteArray(
                        reinterpret_cast<const char*>(span.data()), static_cast<qsizetype>(span.size())));
                    if (parsed.isArray()) {
                        ops = parsed.array();
                        hasOps = true;
                    }
                }
                guard->externalChanged(QStringLiteral("updated"),
                                       QString::fromStdString(ev.revision.updatedAt), ops, hasOps);
            }));
        return;
    }
    if (m_host && m_host->isRemote()) {
        m_changes = m_host->createChangeClient(m_target.timelineId, m_syncUrl);
    } else {
        m_changes = std::make_unique<sync::ResourceChangeClient>(m_syncUrl.isEmpty() ? m_target.server : m_syncUrl,
            m_target.timelineId, m_target.token);
        if (m_session) {
            m_changes->setSession(m_session);
        }
    }
    if (!m_changes) {
        return;
    }
    connect(m_changes.get(), &sync::ResourceChangeClient::changed, this, &AutosaveController::externalChanged);
    connect(m_changes.get(), &sync::ResourceChangeClient::refreshNeeded, this, &AutosaveController::refreshExternal);
    connect(m_changes.get(), &sync::ResourceChangeClient::workspaceFilesChanged, this,
            &AutosaveController::workspaceFilesChanged);
    connect(m_changes.get(), &sync::ResourceChangeClient::documentFileChanged, this,
            &AutosaveController::documentFileChanged);
    connect(m_changes.get(), &sync::ResourceChangeClient::stateChanged, this, [this] {
        if (m_changes->state() == sync::ResourceChangeClient::State::Connected) {
            qCInfo(syncLog, "sync: listening for %s", qPrintable(m_target.timelineId));
        }
        if (m_changes->state() == sync::ResourceChangeClient::State::Failed) {
            syncFailure(m_changes->reason(), false);
        }
        emit stateChanged();
    });
    syncOpenProject();
    m_changes->start();
}

void AutosaveController::syncOpenProject() {
    if (m_changes) {
        const auto root = m_document();
        m_changes->setOpenProject(root && root->has(nt::schema::Document::Field::ProjectId) ? root->projectId() : QString());
    }
}

void AutosaveController::externalChanged(QString event, QString updatedAt, QJsonArray ops, bool hasOps) {
    if (event == u"deleted") {
        m_deleted = true;
        m_pendingExternal = false;
        m_fetched.reset();
        m_fetchedLeases.clear();
        m_externalConflicts.clear();
        m_timer.stop();
        m_deadline.stop();
        m_retry.stop();
        keepConflictCopy();
        m_externalState = QStringLiteral("deleted");
        m_lastError = m_keptCopy.isEmpty()
            ? QStringLiteral("The server timeline was deleted and could not be kept locally: %1").arg(m_recoveryError)
            : QStringLiteral("The server timeline was deleted. Edits are kept locally.");
        qCWarning(syncLog, "sync: failed: %s", qPrintable(m_lastError));
        emit stateChanged();
        return;
    }
    // web/src/stores/documentSync.ts:317-337: only updates, ignore own echo.
    if (event != u"updated" || (!updatedAt.isEmpty() && updatedAt == m_base) || m_deleted) {
        return;
    }
    queueExternal(ops, hasOps, false);
}

void AutosaveController::refreshExternal() {
    if (!m_deleted) {
        queueExternal({}, false, true);
    }
}

void AutosaveController::queueExternal(const QJsonArray& ops, bool hasOps, bool withoutOps) {
    restartStoppedChain();
    m_pendingExternal = true;
    m_pendingHasOps = m_pendingHasOps && hasOps;
    m_pendingWithoutOps = m_pendingWithoutOps || withoutOps;
    for (const auto& op : ops) {
        m_pendingOps.append(op);
    }
    processExternal();
}

void AutosaveController::processExternal() {
    if (m_deleted || m_saving) {
        return;
    }
    if (m_fetched) {
        if (previewActive()) {
            m_externalRetry.start();
            return;
        }
        const bool recovery = m_recovering;
        const bool applied = applyFetched();
        m_fetched.reset();
        m_fetchedLeases.clear();
        m_fetching = false;
        m_recovering = false;
        if (applied) {
            clearLocalCopyIfClean();
        }
        if (recovery && applied) {
            if (m_casRecoveries >= 5 && dirty()) {
                syncFailure(QStringLiteral("CAS recovery limit reached"), true);
            } else if (dirty()) {
                scheduleSave();
            }
        }
        if (!m_recoveryStopped && dirty()) {
            scheduleSave();
        }
        emit stateChanged();
    }
    if (m_fetching || !m_pendingExternal || m_recoveryStopped) {
        return;
    }
    if (previewActive()) {
        m_externalRetry.start();
        return;
    }
    m_activeOps = std::exchange(m_pendingOps, {});
    m_activeHasOps = std::exchange(m_pendingHasOps, true);
    m_activeWithoutOps = std::exchange(m_pendingWithoutOps, false);
    m_pendingExternal = false;
    fetchExternal(false);
}

void AutosaveController::fetchExternal(bool recovery) {
    if (m_fetching || m_deleted) {
        return;
    }
    if ((m_host && m_host->isLocal()) && !m_target.server.isValid()) {
        m_externalState = QStringLiteral("idle");
        emit stateChanged();
        return;
    }
    m_fetching = true;
    m_recovering = recovery;
    if (recovery) {
        m_activeOps = {};
        m_activeHasOps = false;
        m_activeWithoutOps = true;
    }
    m_timer.stop();
    m_deadline.stop();
    m_retry.stop();
    m_externalState = recovery ? QStringLiteral("recovering") : QStringLiteral("fetching");
    m_fetchElapsed.start();
    const ServerOpenOptions options{m_target.server, m_target.timelineId, m_cache, m_target.token,
        true, m_target.expectedInstance, {}};
    // native-rules #1: std::shared_ptr result shared with the worker, no justification comment
    auto result = std::make_shared<ServerOpenResult>();
    const QPointer<AutosaveController> guard(this);
    ++liveWorkers;
    auto* worker = QThread::create([options, result] {
        const auto finished = qScopeGuard([] { --liveWorkers; });
        // openServerTimeline runs off the UI thread on this worker.
        *result = openProbedServerTimeline(options);
        NT_TSAN_RELEASE(result.get());
    });
    connect(worker, &QThread::finished, this, [guard, result, recovery] {
        NT_TSAN_ACQUIRE(result.get());
        if (!guard) {
            return;
        }
        if (guard->m_deleted) {
            guard->m_fetching = false;
            emit guard->stateChanged();
            return;
        }
        if (!result->timeline) {
            guard->m_fetching = false;
            guard->m_recovering = false;
            guard->syncFailure(result->error, recovery);
            if (recovery) {
                // ServerOpenResult has no error classification. Every failed
                // recovery fetch remains stopped, with its local copy, until
                // this recovery retry or a new chain starts.
                const int delay = std::min(30000, guard->m_retryBaseMs << std::min(guard->m_retryAttempt, 15));
                ++guard->m_retryAttempt;
                guard->m_retryRecovery = true;
                guard->m_retry.start(delay);
            }
            if (!guard->m_recoveryStopped && guard->dirty()) {
                guard->scheduleSave();
            }
            if (guard->m_pendingExternal) {
                guard->m_externalRetry.start();
            }
            return;
        }
        guard->m_fetched = std::move(result->timeline);
        guard->m_fetchedLeases = std::move(result->mediaLeases);
        guard->processExternal();
    }, Qt::QueuedConnection);
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    // native-rules #1: worker has two owners, deleteLater on finished and delete in the destructor
    m_fetchWorker = worker;
    worker->start();
    emit stateChanged();
}

bool AutosaveController::applyFetched() {
    const auto& resolved = *m_fetched;
    const QString revision = resolved.document().updatedAtOr();
    const auto serverRaw = DocumentJsonView().document(resolved.root);  // json-boundary: the sync merge and applier take a JSON document
    // web/src/stores/timeline/TimelineStore.ts:1998-2006, and
    // useTimelineExternalSync.ts:107-131: recheck revision AND dirty after fetch.
    const auto candidate = QDateTime::fromString(revision, Qt::ISODateWithMs);
    const auto current = QDateTime::fromString(m_base, Qt::ISODateWithMs);
    if (revision.isEmpty() || revision == m_base || (candidate.isValid() && current.isValid() && candidate < current)) {
        if (m_recovering) {
            syncFailure(QStringLiteral("server revision did not advance"), true);
        } else {
            m_externalState = QStringLiteral("idle");
        }
        if (dirty()) {
            scheduleSave();
        }
        return false;
    }
    const bool wasDirty = dirty();
    auto raw = serverRaw;
    auto nextBase = sync::mergeDocumentOf(serverRaw);
    QList<sync::MergeConflict> conflicts;
    if (wasDirty) {
        // web/src/hooks/timeline/useTimelineExternalSync.ts:132-184 and
        // web/src/hooks/timeline/useTimelineAutosave.ts:234-281.
        // Refused units retain their prior base, so a later write offers them again.
        auto ops = m_activeOps;
        for (const auto& op : m_pendingOps) {
            ops.append(op);
        }
        const bool hasOps = m_activeHasOps && (!m_pendingExternal || m_pendingHasOps);
        try {
            const auto merged = sync::mergeTimelineDocuments(m_mergeBase, sync::mergeDocumentOf(rawOf(m_document())),
                sync::mergeDocumentOfSequence(serverRaw, m_mergeBase),
                hasOps ? std::optional{ops} : std::nullopt, m_activeWithoutOps);
            raw = sync::applyMergeDocument(serverRaw, merged.doc);
            nextBase = sync::mergeDocumentOf(merged.nextBase);
            conflicts = merged.conflicts;
        } catch (const std::invalid_argument& error) {
            syncFailure(QString::fromUtf8(error.what()), m_recovering);
            return false;
        }
    }
    // Block indexChanged from setTimeline clearing history. A failed applier
    // must leave both the model and this controller's base untouched.
    m_syncing = true;
    const bool applied = sync::applyDocument(m_undo, raw, resolved);
    m_syncing = false;
    if (!applied) {
        syncFailure(QStringLiteral("cannot apply external timeline: no document applier or invalid document"), m_recovering);
        return false;
    }
    if (!wasDirty) {
        m_externalConflicts.clear();
    } else if (!m_externalConflicts.isEmpty()) {
        const auto latestServer = sync::mergeDocumentOfSequence(serverRaw, m_mergeBase);
        static const QHash<QString, QString> collections{{"clip", "clips"}, {"track", "tracks"},
            {"trackFolder", "trackFolders"}, {"marker", "markers"}, {"mediaTrack", "mediaTracks"},
            {"transcript", "transcript"}};
        QHash<QString, QHash<QString, QJsonValue>> latestUnits;
        for (auto field = collections.cbegin(); field != collections.cend(); ++field) {
            auto& units = latestUnits[field.key()];
            const auto values = latestServer.value(field.value()).toArray();
            units.reserve(values.size());
            for (const auto& value : values) { units.insert(value.toObject().value("id").toString(), value); }
        }
        m_externalConflicts.removeIf([&](const ExternalConflict& candidate) {
            const auto& unit = candidate.unit;
            if (unit.kind == u"document") { return unit.external != latestServer; }
            if (unit.kind == u"field") { return unit.external != latestServer.value(unit.id); }
            const auto units = latestUnits.constFind(unit.kind);
            return units == latestUnits.cend() || unit.external != units->value(unit.id, QJsonValue::Null);
        });
    }
    m_base = revision;
    m_sourceJson = resolved.sourceJson;
    m_ackRoot = rootFromJson(serverRaw);
    m_mergeBase = nextBase;
    // The fetched revision holds the pending save's outcome: the merge kept
    // the edit if the server did not. A repeat would move the base back.
    m_pending.reset();
    m_committedRoot = m_document();
    QHash<QString, const nt::Clip*> resolvedClips;
    if (!conflicts.isEmpty()) {
        for (const auto& clip : resolved.clips) {
            resolvedClips.insert(QString::fromStdString(clip.id), &clip);
        }
    }
    for (auto conflict : conflicts) {
        if (conflict.id.isEmpty()) {
            conflict.id = conflict.kind;
        }
        ExternalConflict candidate{conflict, {}, {}, resolved.pendingMedia};
        if (conflict.kind == u"document") {
            candidate.media = resolved.clips;
        } else if (conflict.kind == u"clip") {
            if (const auto* clip = resolvedClips.value(conflict.id, nullptr)) {
                candidate.media.push_back(*clip);
            }
        }
        if (!candidate.media.empty()) candidate.mediaLeases = m_fetchedLeases;
        m_externalConflicts.removeIf([&](const ExternalConflict& old) {
            return old.unit.id == conflict.id && old.unit.kind == conflict.kind;
        });
        m_externalConflicts.append(std::move(candidate));
    }
    m_externalState = wasDirty ? QStringLiteral("merged") : QStringLiteral("adopted");
    m_lastError.clear();
    syncClean();
    if (m_casRecoveries > 0) {
        keepConflictCopy();
    }
    if (dirty()) {
        scheduleSave();
    }
    qCInfo(syncLog, "sync: %s %s in %lld ms", m_recovering ? "recovered" : wasDirty ? "merged" : "adopted",
        qPrintable(revision), static_cast<long long>(m_fetchElapsed.elapsed()));
    emit stateChanged();
    return true;
}

void AutosaveController::syncFailure(const QString& error, bool recovery) {
    keepConflictCopy();
    if (recovery) {
        m_recoveryStopped = true;
        m_conflict = true;
    }
    m_externalState = QStringLiteral("error");
    m_lastError = (recovery ? QStringLiteral("conflict: ") : QStringLiteral("sync: ")) + error;
    if (!m_recoveryError.isEmpty()) {
        m_lastError += QStringLiteral("; ") + m_recoveryError;
    }
    qCWarning(syncLog, "sync: failed: %s", qPrintable(m_lastError));
    emit stateChanged();
}

QVariantList AutosaveController::externalConflicts() const {
    QVariantList list;
    for (const auto& candidate : m_externalConflicts) {
        const auto& conflict = candidate.unit;
        list.append(QVariantMap{{"kind", conflict.kind}, {"id", conflict.id},
            {"label", conflict.label}, {"reason", conflict.reason}});
    }
    return list;
}

bool AutosaveController::acceptExternalConflict(const QString& id, QObject* timeline) {
    if (!timeline || m_saving || m_fetching || previewActive()) {
        return false;
    }
    for (qsizetype i = 0; i < m_externalConflicts.size(); ++i) {
        const auto& candidate = m_externalConflicts[i];
        const auto& conflict = candidate.unit;
        if (conflict.id != id) {
            continue;
        }
        const QJsonObject payload{{"kind", conflict.kind}, {"id", conflict.id},
            {"reason", conflict.reason}, {"external", conflict.external}};
        for (const auto& media : candidate.media) {
            sync::registerMedia(timeline, media);
        }
        quint64 token = 0;
        const bool invoked = QMetaObject::invokeMethod(timeline, "applyEdit", Qt::DirectConnection,
            Q_RETURN_ARG(quint64, token), Q_ARG(QString, QStringLiteral("acceptExternalUnit")), Q_ARG(QJsonObject, payload));
        if (!invoked || token == 0) {
            return false;
        }
        auto pendingMedia = candidate.pendingMedia;
        m_externalConflicts.removeAt(i);
        if (pendingMedia) {
            QPointer<QObject> target(timeline);
            m_conflictMedia.push_back(pendingMedia->bind(*timeline, [target](const nt::Clip& media) {
                if (target) { sync::registerMedia(target.data(), media); }
            }));
        }
        emit stateChanged();
        return true;
    }
    return false;
}

bool AutosaveController::discardExternalConflict(const QString& id) {
    for (qsizetype i = 0; i < m_externalConflicts.size(); ++i) {
        if (m_externalConflicts[i].unit.id == id) {
            m_externalConflicts.removeAt(i);
            emit stateChanged();
            return true;
        }
    }
    return false;
}

void AutosaveController::clearLocalCopyIfClean() {
    if (dirty() || m_recoveryStopped || m_deleted) {
        return;
    }
    m_conflict = false;
    m_casRecoveries = 0;
    // Only this session's files. Never touch earlierCopy archives.
    for (const auto& path : m_sessionCopies) {
        if (QFileInfo(path).fileName() == safePathPart(m_target.timelineId) + QStringLiteral(".local.json") &&
            !m_earlierCopies.contains(path)) {
                QFile::remove(path);
            }
    }
    if (!m_keptCopy.isEmpty() && !QFile::exists(m_keptCopy)) {
        m_keptCopy.clear();
        m_copyRoot = {};
        m_recoveryError.clear();
    }
}

bool AutosaveController::previewActive() const { return !sameSaveContent(m_document(), m_committedRoot); }

// D22: the current root against the root that the server acknowledged.
bool AutosaveController::dirty() const { return !sameSaveContent(m_document(), m_ackRoot); }

QString AutosaveController::keptCopy() const {
    return sameDocument(m_document(), m_copyRoot) ? m_keptCopy : QString();
}

QString AutosaveController::recoveryError() const {
    if (!m_keptCopy.isEmpty() && keptCopy().isEmpty()) {
        return QStringLiteral("the recovery copy does not contain the current document");
    }
    return m_recoveryError;
}

void AutosaveController::syncClean() {
    if (m_syncing) return;
    m_syncing = true;
    if (!dirty()) {
        m_undo->setClean();
    } else if (m_undo->isClean()) {
        m_undo->resetClean();  // this index's content is not the saved content
    }
    m_syncing = false;
}

void AutosaveController::documentChanged() {
    if (m_syncing) return;
    const auto committed = m_document();
    const bool newEdit = !sameSaveContent(committed, m_committedRoot);
    m_committedRoot = committed;
    syncClean();
    if (m_deleted || m_conflict) {
        keepConflictCopy();
    }
    if (newEdit) {
        restartStoppedChain();
    }
    if (!m_fetching && !m_saving) {
        clearLocalCopyIfClean();
    }
    scheduleSave();
    if (m_fetched || m_pendingExternal) {
        m_externalRetry.start();
    }
    emit stateChanged();
}

void AutosaveController::setAutosave(bool on) {
    m_autosave = on;
    if (!on) { m_timer.stop(); m_deadline.stop(); }
    else if (dirty()) {
        scheduleSave();
    }
}

void AutosaveController::scheduleSave() {
    if (m_autosave) {
        if (!m_deadline.isActive()) { m_deadline.start(); }
        m_timer.start();
    }
}

void AutosaveController::debounceExpired() {
    if (!m_autosave || m_saving || m_fetching || m_flushing) {
        return;
    }
    if (previewActive()) {
        // replaceClips previews emit no undo notification. Cancellation also
        // emits none, so keep checking until the committed content returns.
        m_timer.start();
        return;
    }
    m_timer.stop();
    m_deadline.stop();
    syncClean();
    if (m_recoveryStopped || m_deleted) {
        keepConflictCopy();
    } else if (dirty()) {
        saveNow();
    }
    emit stateChanged();
}

QString AutosaveController::fallbackSubdir() const {
    if (m_host && m_host->isLocal()) {
        return localAutosaveSubdir(*m_host);
    }
    return safePathPart(serverKeyFor(m_target.server)) + u'/' + safePathPart(userKeyFor({}, m_target.token));
}

QStringList AutosaveController::copyDirs() const {
    QStringList dirs;
    if (!m_target.backupDir.isEmpty()) dirs << m_target.backupDir;
    const QString subdir = fallbackSubdir();
    for (const auto& root : m_fallbackDirs) {
        dirs << QDir(root).filePath(subdir);
    }
    dirs.removeDuplicates();
    return dirs;
}

void AutosaveController::findEarlierCopies() {
    const QString stem = safePathPart(m_target.timelineId);
    QSet<QString> found(m_earlierCopies.cbegin(), m_earlierCopies.cend());
    for (const auto& dir : copyDirs()) {
        for (const auto& kind : {QStringLiteral("recovery"), QStringLiteral("local")}) {
            const QString prefix = stem + u'.' + kind;
            const QString path = QDir(dir).filePath(prefix + QStringLiteral(".json"));
            if (QFileInfo(path).isFile() && !m_sessionCopies.contains(path) && !found.contains(path)) {
                const QString archived = QDir(dir).filePath(prefix + u'.' +
                    QDateTime::currentDateTimeUtc().toString(QStringLiteral("yyyyMMddTHHmmsszzz")) + u'.' +
                    QUuid::createUuid().toString(QUuid::Id128) + QStringLiteral(".json"));
                if (QFile::rename(path, archived)) {
                    m_earlierCopies << archived;
                    found.insert(archived);
                } else {
                    // Refuse to overwrite or remove the original if moving
                    // it failed. It can still be restored or discarded.
                    m_earlierCopies << path;
                    found.insert(path);
                    m_earlierCopyError = QStringLiteral("Could not move the earlier copy: %1").arg(path);
                }
            }
            const auto archives = QDir(dir).entryList({prefix + QStringLiteral(".*.json")}, QDir::Files, QDir::Name);
            for (const auto& file : archives) {
                const QString archived = QDir(dir).filePath(file);
                if (!found.contains(archived)) {
                    m_earlierCopies << archived;
                    found.insert(archived);
                }
            }
        }
    }
}

void AutosaveController::setQuitFallbackDirs(const QStringList& dirs) {
    m_fallbackDirs = dirs;
    findEarlierCopies();
    emit stateChanged();
}

bool AutosaveController::restoreEarlierCopy(QObject* timeline) {
    const auto fail = [this](const QString& error) {
        m_earlierCopyError = error;
        emit stateChanged();
        return false;
    };
    if (!timeline || earlierCopy().isEmpty() || m_saving || m_restoringEarlier ||
        previewActive()) {
        return fail(QStringLiteral("The earlier copy cannot be restored during an edit or save."));
    }
    QFile file(earlierCopy());
    if (!file.open(QIODevice::ReadOnly)) return fail(file.errorString());
    const QByteArray rawBytes = nt::qtjson::jsonAt(file.readAll(), {});
    QJsonParseError error{};
    const auto json = QJsonDocument::fromJson(rawBytes, &error);
    if (error.error != QJsonParseError::NoError || !json.isObject()) {
        return fail(QStringLiteral("The earlier copy is not a timeline document."));
    }
    const auto raw = json.object();
    if (!raw.value("clips").isArray() || !raw.value("tracks").isArray() ||
        (!raw.value("id").toString().isEmpty() && raw.value("id").toString() != m_target.timelineId)) {
        return fail(QStringLiteral("The earlier copy is not a copy of this timeline."));
    }
    const auto apply = [this, timeline, &fail, &raw, &rawBytes](const nt::Timeline* resolved, const QJsonObject& mediaReport) {
        if (resolved) {
            for (const auto& media : resolved->clips) sync::registerMedia(timeline, media);
        }
        const QJsonObject payload{{QStringLiteral("document"), documentForSave(raw)}};
        quint64 token = 0;
        const bool invoked = QMetaObject::invokeMethod(timeline, "applyEdit", Qt::DirectConnection,
            Q_RETURN_ARG(quint64, token), Q_ARG(QString, QStringLiteral("restoreDocument")), Q_ARG(QJsonObject, payload));
        if (!invoked || token == 0) return fail(QStringLiteral("The earlier copy made no change or could not be restored."));
        m_sourceJson = rawBytes;
        const auto missing = mediaReport.value("missingAssets").toArray();
        const auto rejected = mediaReport.value("rejectedMedia").toArray();
        if (!missing.isEmpty() || !rejected.isEmpty()) {
            m_earlierCopyError = QStringLiteral("The document was restored, but %1 media file(s) could not be loaded. The affected clips show placeholders.")
                .arg(missing.size() + rejected.size());
        } else {
            m_earlierCopyError.clear();
        }
        emit stateChanged();
        return true;
    };
    bool needsMedia = !nodetool::protocol::refsOf(
        std::string_view(rawBytes.constData(), static_cast<std::size_t>(rawBytes.size()))).empty();
    if (!needsMedia) {
        for (const auto& value : raw.value("clips").toArray()) {
            const auto clip = value.toObject();
            if (!clip.value("currentAssetId").toString().isEmpty() ||
                !clip.value("generatedMatte").toObject().value("assetId").toString().isEmpty()) {
                needsMedia = true;
                break;
            }
        }
    }
    if (!needsMedia) return apply(nullptr, {});

    const ServerOpenOptions options{m_target.server, m_target.timelineId, m_cache,
        m_target.token, true, m_target.expectedInstance, {}};
    const auto startingRoot = m_document();
    const QPointer<AutosaveController> guard(this);
    const QPointer<QObject> target(timeline);
    // native-rules #1: std::shared_ptr result shared with the worker, no justification comment
    auto result = std::make_shared<ServerOpenResult>();
    m_restoringEarlier = true;
    m_earlierCopyError.clear();
    auto* worker = QThread::create([options, raw, result] {
        *result = resolveProbedTimelineDocumentMedia(options, raw);
    });
    connect(worker, &QThread::finished, this, [guard, target, result, raw, rawBytes, startingRoot] {
        if (!guard) return;
        guard->m_restoringEarlier = false;
        if (!target || guard->m_saving || !sameSaveContent(guard->m_document(), startingRoot)) {
            guard->m_earlierCopyError = QStringLiteral("The timeline changed while loading earlier media. Restore the copy again.");
            emit guard->stateChanged();
            return;
        }
        if (!result->timeline) {
            guard->m_earlierCopyError = QStringLiteral("The earlier document could not be restored: %1").arg(result->error);
            emit guard->stateChanged();
            return;
        }
        for (const auto& media : result->timeline->clips) sync::registerMedia(target.data(), media);
        const QJsonObject payload{{QStringLiteral("document"), documentForSave(raw)}};
        quint64 token = 0;
        const bool invoked = QMetaObject::invokeMethod(target.data(), "applyEdit", Qt::DirectConnection,
            Q_RETURN_ARG(quint64, token), Q_ARG(QString, QStringLiteral("restoreDocument")), Q_ARG(QJsonObject, payload));
        if (!invoked || token == 0) {
            guard->m_earlierCopyError = QStringLiteral("The earlier copy made no change or could not be restored.");
        } else {
            guard->m_sourceJson = rawBytes;
            const auto updateUnavailableMediaError = [guard](const QJsonObject& report) {
                if (!guard) { return; }
                const auto missing = report.value("missingAssets").toArray();
                const auto rejected = report.value("rejectedMedia").toArray();
                const QString nextError = missing.isEmpty() && rejected.isEmpty() ? QString() :
                    QStringLiteral("The document was restored, but %1 media file(s) could not be loaded. The affected clips show placeholders.")
                        .arg(missing.size() + rejected.size());
                if (guard->m_earlierCopyError != nextError) {
                    guard->m_earlierCopyError = nextError;
                    emit guard->stateChanged();
                }
            };
            if (result->timeline->pendingMedia) {
                auto pending = result->timeline->pendingMedia;
                guard->m_restoredMedia = pending->bind(*target, [target, pending, updateUnavailableMediaError](const nt::Clip& media) {
                    if (target) { sync::registerMedia(target.data(), media); }
                    updateUnavailableMediaError(pending->report());
                });
                updateUnavailableMediaError(pending->report());
            } else {
                updateUnavailableMediaError(result->report);
            }
        }
        emit guard->stateChanged();
    }, Qt::QueuedConnection);
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    // native-rules #1: worker has two owners, deleteLater on finished and delete in the destructor
    m_restoreWorker = worker;
    worker->start();
    emit stateChanged();
    return true;
}

bool AutosaveController::discardEarlierCopy() {
    if (earlierCopy().isEmpty()) return false;
    if (m_restoringEarlier) {
        m_earlierCopyError = QStringLiteral("Wait for the earlier copy's media to finish loading before discarding it.");
        emit stateChanged();
        return false;
    }
    if (!QFile::remove(earlierCopy())) {
        m_earlierCopyError = QStringLiteral("Could not delete the earlier copy: %1").arg(earlierCopy());
        emit stateChanged();
        return false;
    }
    m_earlierCopies.removeFirst();
    m_earlierCopyError.clear();
    emit stateChanged();
    return true;
}

QString AutosaveController::copyPath(const QString& suffix) const {
    if (m_target.backupDir.isEmpty()) return {};
    return QDir(m_target.backupDir).filePath(safePathPart(m_target.timelineId) + u'.' + suffix + QStringLiteral(".json"));
}

QString AutosaveController::writeCopy(const QString& suffix, const QJsonObject& doc, QString* error) {
    return writeCopyIn(m_target.backupDir, suffix, doc, error);
}

QString AutosaveController::writeCopyIn(const QString& dir, const QString& suffix, const QJsonObject& doc,
                                        QString* error) {
    const auto fail = [&](const QString& why) {
        if (error) *error = why;
        return QString();
    };
    if (dir.isEmpty()) return fail(QStringLiteral("no folder for the %1 copy").arg(suffix));
    if (!QDir().mkpath(dir)) return fail(QStringLiteral("cannot create %1").arg(dir));
    const QString path = QDir(dir).filePath(safePathPart(m_target.timelineId) + u'.' + suffix + QStringLiteral(".json"));
    if (m_earlierCopies.contains(path)) return fail(QStringLiteral("an earlier session still owns %1").arg(path));
    QSaveFile f(path);
    if (!f.open(QIODevice::WriteOnly)) return fail(QStringLiteral("cannot open %1: %2").arg(path, f.errorString()));
    const QByteArray bytes = nt::qtjson::exactJson(doc, m_sourceJson);
    if (bytes.isEmpty()) {
        f.cancelWriting();
        return fail(QStringLiteral("Could not encode the recovery document."));
    }
    if (f.write(bytes) != bytes.size()) {
        f.cancelWriting();
        return fail(QStringLiteral("cannot write %1").arg(path));
    }
    if (!f.commit()) return fail(QStringLiteral("cannot save %1: %2").arg(path, f.errorString()));
    m_sessionCopies.insert(path);
    return path;
}

QString AutosaveController::writeCopyWithFallbacks(const QString& suffix, const QJsonObject& doc,
                                                   QString* error) {
    QString why;
    QString path = writeCopy(suffix, doc, &why);
    QStringList failures;
    if (path.isEmpty()) failures << why;
    const QString subdir = fallbackSubdir();
    for (const QString& fallback : m_fallbackDirs) {
        if (!path.isEmpty()) break;
        const QString dir = QDir(fallback).filePath(subdir);
        path = writeCopyIn(dir, suffix, doc, &why);
        if (path.isEmpty()) failures << why;
    }
    *error = path.isEmpty() ? failures.join(QStringLiteral("; ")) : QString();
    return path;
}

void AutosaveController::removeCopy(const QString& suffix) const {
    const QString path = copyPath(suffix);
    if (m_sessionCopies.contains(path) && !m_earlierCopies.contains(path)) QFile::remove(path);
}

SaveResult AutosaveController::saveNow() { return save(); }

host::Result<docs::SaveResult> AutosaveController::send(const PendingSave& pending, int deadlineMs) {
    if (!m_documents) return host::Error{host::Errc::Offline, "no Documents handle for the server", {}};
    auto body = std::make_shared<const QByteArray>(pending.body);
    const auto view = std::as_bytes(std::span(body->constData(), static_cast<std::size_t>(body->size())));
    docs::SaveRequest request{docs::DocumentKind::Timeline, m_target.timelineId.toStdString(), pending.mutationId.toStdString(),
                              docs::Revision{pending.base.toStdString(), 0}, host::Bytes::adopt(body, view), {}};
    // The callback and this frame share the reply. The Task silences the callback
    // before this frame ends, so the loop pointer is only read while it lives.
    auto reply = std::make_shared<std::optional<host::Result<docs::SaveResult>>>();
    QEventLoop loop;
    QPointer<QEventLoop> waiting(&loop);
    auto task = m_documents->save(std::move(request)).then(m_receiver, [reply, waiting](host::Result<docs::SaveResult> r) {
        reply->emplace(std::move(r));
        if (waiting) waiting->quit();
    });
    connect(this, &QObject::destroyed, &loop, [&task, waiting] {
        task.cancel();
        if (waiting) waiting->quit();
    });
    QTimer deadline;
    if (deadlineMs > 0) {
        deadline.setSingleShot(true);
        connect(&deadline, &QTimer::timeout, &loop, [&task] { task.cancel(); });
        deadline.start(deadlineMs);
    }
    if (!reply->has_value()) loop.exec();
    if (!reply->has_value()) return host::Error{host::Errc::Cancelled, "save wait ended", {}};
    return std::move(**reply);
}

AutosaveController::Encoded AutosaveController::encodeOnWorker(const nt::schema::Root& root) {
    // The worker owns the promise and a copy of the root pointer. The nodes
    // are immutable, so it reads them with no lock (D8). This thread waits in
    // an event loop while awaiting completion, so edits can arrive.
    std::promise<Encoded> done;
    auto result = done.get_future();
    QEventLoop loop;
    const bool isLocal = (m_host && m_host->isLocal()) || (m_documents && m_documents->backend() == "local");
    std::unique_ptr<QThread> worker(QThread::create(
        [root, source = m_sourceJson, hook = m_beforeEncode, isLocal, done = std::move(done)]() mutable {
            if (hook) { hook(); }
            Encoded encoded;
            encoded.document = rawOf(root);
            const auto fields = saveContentOf(encoded.document);
            const auto document = nt::qtjson::exactJson(fields.value(u"document"), source);
            if (!document.isEmpty()) { encoded.body = nt::qtjson::withDocument(fields, document); }
            if (encoded.body.isEmpty()) {
                encoded.validationError = host::Error{host::Errc::Invalid, "Could not encode the timeline document.", {}};
                done.set_value(std::move(encoded));
                return;
            }
            const std::string_view bodyView(encoded.body.constData(), static_cast<std::size_t>(encoded.body.size()));
            encoded.assetRefs = nodetool::protocol::refsOf(bodyView);
            if (isLocal) {
                if (auto valid = docs::validateTimelineSaveInput(bodyView); !valid) {
                    encoded.validationError = std::move(valid).error();
                }
            }
            done.set_value(std::move(encoded));
        }));
    connect(worker.get(), &QThread::finished, &loop, &QEventLoop::quit);
    connect(this, &QObject::destroyed, &loop, &QEventLoop::quit);
    worker->start();
    loop.exec();
    worker->wait();
    return result.get();
}

SaveDocumentResult AutosaveController::saveDocument() {
    m_timer.stop();
    m_deadline.stop();
    m_retry.stop();
    const auto result = saveNow();
    QString error = result.error;
    if (!result.ok && !result.recoveryError.isEmpty()) {
        if (!error.isEmpty()) error += QStringLiteral("; ");
        error += result.recoveryError;
    }
    return {.ok = result.ok, .error = error, .conflict = result.conflict};
}

SaveResult AutosaveController::keepConflictCopy() {
    SaveResult result;
    result.conflict = true;
    result.error = QStringLiteral("a conflict is open; edits are kept locally, not on the server");
    const auto current = m_document();
    result.keptCopy = writeCopyWithFallbacks(QStringLiteral("local"), rawOf(current), &result.recoveryError);
    m_keptCopy = result.keptCopy;
    m_copyRoot = current;
    m_recoveryError = result.recoveryError;
    emit stateChanged();
    return result;
}

SaveResult AutosaveController::save(int deadlineMs) {
    const QPointer<AutosaveController> self(this);
    SaveResult result;
    if (m_saving || m_fetching) {
        result.error = QStringLiteral("a save is in flight");
        return result;
    }
    if (previewActive()) {
        result.error = QStringLiteral("an uncommitted preview is active; save waits for commit or cancellation");
        scheduleSave();
        return result;
    }
    if (m_recoveryStopped || m_deleted) {
        return keepConflictCopy();
    }
    if (m_base.isEmpty()) {
        // Without a base the server would take the save whatever it holds.
        result.error = QStringLiteral("no baseUpdatedAt: refusing to save over the server copy");
        m_lastError = result.error;
        emit stateChanged();
        return result;
    }
    m_saving = true;
    m_timer.stop();
    m_deadline.stop();
    emit stateChanged();
    if (!self) {
        result.error = QStringLiteral("autosave controller destroyed");
        return result;
    }
    QElapsedTimer elapsed;
    elapsed.start();
    // A pending save goes first, with its own id, base and body (section 7.4).
    const bool repeat = m_pending.has_value();
    std::optional<host::Error> preflightError;
    if (!repeat) {
        // D22: the request holds the root that it captured until its result arrives.
        const auto captured = m_document();
        Encoded encoded = encodeOnWorker(captured);
        if (!self) {
            result.error = QStringLiteral("autosave controller destroyed");
            return result;
        }
        m_lastAssetRefs.clear();
        m_lastAssetRefs.reserve(static_cast<qsizetype>(encoded.assetRefs.size()));
        for (const auto& ref : encoded.assetRefs) {
            m_lastAssetRefs.append(QString::fromStdString(ref));
        }
        if (encoded.validationError) {
            preflightError = std::move(encoded.validationError);
        } else {
            m_pending = PendingSave{QUuid::createUuid().toString(QUuid::Id128), m_base, captured,
                                    std::move(encoded.document), std::move(encoded.body),
                                    std::move(encoded.assetRefs)};
        }
    }
    const std::optional<PendingSave> sent = preflightError ? std::nullopt : m_pending;
    const host::Result<docs::SaveResult> r =
        preflightError ? host::Result<docs::SaveResult>(*preflightError)
                       : (sent ? send(*sent, deadlineMs)
                               : host::Result<docs::SaveResult>(host::Error{host::Errc::Internal, "missing pending save", {}}));
    if (!self) {
        result.error = QStringLiteral("autosave controller destroyed");
        return result;
    }
    m_saving = false;
    if (m_pendingExternal) {
        m_externalRetry.start();
    }
    if (m_deleted) {
        return keepConflictCopy();
    }
    if (r && sent) {
        const QJsonObject& raw = sent->sequence;
        const auto& captured = sent->root;
        m_pending.reset();
        const auto& reply = r.value();
        result.ok = true;
        result.updatedAt = QString::fromStdString(reply.revision.updatedAt);
        // The server can file a loose timeline under another project while it is open.
        const QString project = QString::fromStdString(reply.projectId);
        if (!project.isEmpty() && project != raw.value(u"projectId").toString()) {
            emit projectChanged(project);
            if (!self) { return result; }
            if (m_changes) { m_changes->setOpenProject(project); }
        }
        m_base = result.updatedAt;
        m_mergeBase = sync::mergeDocumentOf(raw);
        m_casRecoveries = 0;
        // The captured root, never the current one: an edit made while the
        // worker encoded or the request was out stays dirty (D22).
        m_ackRoot = captured;
        m_retryAttempt = 0;
        m_retry.stop();
        m_lastError.clear();
        m_unknownFields.clear();
        syncClean();
        // A recovery copy stays until the server holds the current document.
        // An edit made while the save was in flight is not in the server copy.
        if (dirty()) {
            scheduleSave();
        } else {
            removeCopy(QStringLiteral("recovery"));
        }
        if (!dirty()) {
            m_keptCopy.clear();
            m_copyRoot = {};
            m_recoveryError.clear();
        }
        clearLocalCopyIfClean();
        emit saved(result.updatedAt);
        if (!self) { return result; }
        emit stateChanged();
        if (!self) { return result; }
        // The repeat advanced the base: the newer edit goes now, with a new id.
        if (repeat && dirty() && !previewActive() && !m_deleted) {
            const int left = deadlineMs > 0 ? deadlineMs - static_cast<int>(elapsed.elapsed()) : 0;
            if (deadlineMs <= 0 || left > 0) return save(left);
        }
        return result;
    }
    const host::Error& failure = r.error();
    if (failure.code != host::Errc::Conflict && !outcomeUnknown(failure)) m_pending.reset();
    // The current document, edits made during the request included.
    const auto current = m_document();
    QString why;
    if (failure.code == host::Errc::Conflict) {
        // The other writer's revision is never overwritten. The repeat is over.
        m_pending.reset();
        m_conflict = true;
        result = keepConflictCopy();
        m_retry.stop();
        m_lastError = QStringLiteral("conflict: %1").arg(describe(failure));
        emit conflictDetected();
        if (!self) { return result; }
        // web/src/stores/documentSync.ts:76,138-166 bounds a CAS chain.
        if (m_casRecoveries >= 5 || (m_flushing && m_casRecoveries > 0)) {
            syncFailure(m_flushing ? QStringLiteral("closing flush already used its recovery")
                                  : QStringLiteral("CAS recovery limit reached"), true);
        } else {
            ++m_casRecoveries;
            fetchExternal(true);
        }
        emit stateChanged();
        return result;
    }
    result.error = describe(failure);
    // Undeclared keys: the server kept nothing, and the same body would be refused again.
    m_unknownFields.clear();
    for (const auto& path : failure.unknownFields) m_unknownFields << QString::fromStdString(path);
    result.unknownFields = m_unknownFields;
    result.keptCopy = writeCopy(QStringLiteral("recovery"), rawOf(current), &why);
    result.recoveryError = why;
    m_keptCopy = result.keptCopy;
    m_copyRoot = current;
    m_recoveryError = why;
    m_lastError = result.error;
    if (!why.isEmpty()) m_lastError += QStringLiteral("; the recovery copy failed: %1").arg(why);
    std::fprintf(stderr, "save: failed: %s; %s\n", qPrintable(result.error),
                 result.keptCopy.isEmpty() ? qPrintable(QStringLiteral("recovery copy NOT written: ") + why)
                                           : qPrintable(QStringLiteral("recovery copy in ") + result.keptCopy));
    if (transient(failure)) {
        const int delay = std::min(30000, m_retryBaseMs << std::min(m_retryAttempt, 15));
        ++m_retryAttempt;
        m_retry.start(delay);
    }
    emit stateChanged();
    return result;
}

bool AutosaveController::flushBeforeQuit(int timeoutMs) {
    const QPointer<AutosaveController> self(this);
    m_quitDeadline.emplace(std::max(0, timeoutMs));
    QElapsedTimer budget;
    budget.start();
    m_flushing = true;
    const auto finishFlush = qScopeGuard([self] { if (self) { self->m_flushing = false; } });
    m_timer.stop();
    m_deadline.stop();
    m_retry.stop();
    // A pending save of unknown outcome may have committed an edit that the
    // document no longer holds, so it is settled even when nothing is dirty.
    if (!dirty() && !m_pending && !m_deleted) {
        return true;
    }
    if ((dirty() || m_pending) && !m_recoveryStopped && !m_deleted) {
        // `timeoutMs` bounds the elapsed time; the transfer timeout only
        // bounds silence, which a slow answer never reaches.
        save(timeoutMs);
        if (!self) { return false; }
        // The explicit closing flush may wait for one worker recovery. Normal
        // external fetches never spin a nested event loop on the GUI thread.
        if (m_fetching && budget.elapsed() < timeoutMs) {
            QEventLoop wait;
            QTimer deadline;
            deadline.setSingleShot(true);
            connect(&deadline, &QTimer::timeout, &wait, &QEventLoop::quit);
            connect(this, &QObject::destroyed, &wait, &QEventLoop::quit);
            connect(this, &AutosaveController::stateChanged, &wait, [this, &wait] {
                if (!m_fetching) {
                    wait.quit();
                }
            });
            deadline.start(timeoutMs - static_cast<int>(budget.elapsed()));
            wait.exec();
            if (!self) { return false; }
            if (!m_fetching && !m_recoveryStopped && !m_deleted && dirty() && budget.elapsed() < timeoutMs) {
                const int remaining = timeoutMs - static_cast<int>(budget.elapsed());
                save(remaining);
                if (!self) { return false; }
            }
        }
        m_retry.stop();
        if (!dirty() && !m_pending && !m_deleted) {
            return true;
        }
    }
    if (!dirty() && !keptCopy().isEmpty()) return false;
    const QString suffix = m_recoveryStopped || m_deleted || m_casRecoveries > 0 ? QStringLiteral("local")
                                                                              : QStringLiteral("recovery");
    const auto root = m_document();
    const QJsonObject doc = rawOf(root);
    const QString path = writeCopyWithFallbacks(suffix, doc, &m_recoveryError);
    m_keptCopy = path;
    m_copyRoot = root;
    emit stateChanged();
    if (path.isEmpty()) {
        std::fprintf(stderr, "save: error: quitting with unsaved edits that no folder took: %s\n",
                     qPrintable(m_recoveryError));
        const QByteArray json = nt::qtjson::exactJson(doc, m_sourceJson);
        std::fprintf(m_lastResortStream, "save: BEGIN unsaved document %s\n", qPrintable(m_target.timelineId));
        std::fwrite(json.constData(), 1, static_cast<size_t>(json.size()), m_lastResortStream);
        std::fprintf(m_lastResortStream, "\nsave: END unsaved document %s\n", qPrintable(m_target.timelineId));
        std::fflush(m_lastResortStream);
    } else {
        std::fprintf(stderr, "save: quitting with unsaved edits; current document kept in %s\n", qPrintable(path));
    }
    return false;
}

int exitCodeAfterQuit(AutosaveController* autosave, int rc, int timeoutMs) {
    if (!autosave || autosave->flushBeforeQuit(timeoutMs)) return rc;
    // A copy on disk is the designed path for unsaved edits; none is a loss.
    return autosave->keptCopy().isEmpty() ? kExitUnsavedEditsLost : rc;
}

}  // namespace nt::server
