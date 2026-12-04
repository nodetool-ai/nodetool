#include "model/DocumentJsonView.h"
#include "server/AutosaveController.h"
#include "server/ServerTimelineMedia.h"
#include "server/ServerTimelineProbe.h"
#include "server/AssetCache.h"
#include "server/sync/DocumentApplier.h"

#include <nodetool/core/detail/tsan.h>
#include <nodetool/documents/local.h>
#include <nodetool/documents/server.h>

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
#include <filesystem>
#include <fstream>
#include <future>
#include <iterator>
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
    for (const auto* key : {"fps", "width", "height"}) {
        content.insert(QLatin1String(key), raw.value(QLatin1String(key)));
    }
    return content;
}

QJsonObject rawOf(const nt::schema::Root& root) { return root ? root->toJson() : QJsonObject{}; }

// The typed save projection: the document with the sequence-row fields that a
// save does not send cleared. fps, width and height stay, as in saveContent.
nt::schema::Document saveProjection(const nt::schema::Document& doc) {
    auto projected = doc;
    projected.editCold([](auto& cold) {
        cold.id.clear();
        cold.projectId.clear();
        cold.workflowId.reset();
        cold.name.clear();
        cold.durationMs = 0;
        cold.createdAt.clear();
        cold.updatedAt.clear();
        cold.schemaVersion.reset();
    });
    using Field = nt::schema::Document::Field;
    for (const Field field : {Field::Id, Field::ProjectId, Field::Name, Field::DurationMs, Field::CreatedAt, Field::UpdatedAt}) {
        projected.setOmitted(field);
    }
    // A row key with a wrong JSON type is in `extras` (D2). The save drops it too.
    for (const char* key : {"id", "projectId", "workflowId", "name", "durationMs", "createdAt", "updatedAt",
                            "schemaVersion"}) {
        projected.extras.remove(QLatin1String(key));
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

std::shared_ptr<docs::Documents> shareDocuments(std::unique_ptr<docs::Documents> documents) {
    return {documents.release(), [](docs::Documents* raw) {
        std::unique_ptr<docs::Documents> owned(raw);
        if (!QCoreApplication::instance()) { return; }
        auto* thread = QThread::create([owned = std::move(owned)]() mutable { // NOLINT(cppcoreguidelines-owning-memory): deleted by deleteLater on finished
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            owned.reset();
        });
        QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
        thread->moveToThread(QCoreApplication::instance()->thread());
        QObject::connect(QCoreApplication::instance(), &QObject::destroyed, thread, [thread] { thread->wait(); },
                         Qt::DirectConnection);
        thread->start();
    }};
}

std::shared_ptr<docs::Documents> openServerDocuments(const SaveTarget& target, const ServerClient& client) {
    docs::server::ServerOptions options;
    options.baseUrl = target.server.toString().toStdString();
    options.token = target.token.toStdString();
    options.accountKey = client.userKey().toStdString();
    options.expectedInstance = target.expectedInstance.toStdString();
    options.workThreads = 2;
    docs::DocumentGrants grants;
    grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Timeline};
    auto opened = docs::server::open(std::move(options), std::move(grants));
    if (!opened) {
        qCWarning(syncLog, "save: no Documents for %s: %s", qPrintable(target.server.toString()), opened.error().message.c_str());
        return {};
    }
    return shareDocuments(std::move(opened).value());
}

bool isLoopbackHost(const QString& host) {
    const QString lower = host.toLower();
    return lower == u"127.0.0.1" || lower == u"localhost" || lower == u"::1" || lower == u"[::1]";
}

QUrl normalizeLoopbackUrl(const QUrl& url) {
    QUrl normalized = url;
    if (normalized.host().compare(u"localhost", Qt::CaseInsensitive) == 0) {
        normalized.setHost(QStringLiteral("127.0.0.1"));
    }
    return normalized;
}

QString defaultLocalDatabasePath() {
    const QString dbEnv = qEnvironmentVariable("DB_PATH").trimmed();
    if (!dbEnv.isEmpty()) return dbEnv;
#ifdef Q_OS_WIN
    const QString appData = qEnvironmentVariable("APPDATA");
    const QString base = appData.isEmpty() ? QDir::homePath() + QStringLiteral("/AppData/Roaming") : appData;
    return QDir(base).filePath(QStringLiteral("nodetool/nodetool.sqlite3"));
#else
    const QString xdg = qEnvironmentVariable("XDG_DATA_HOME");
    const QString base = xdg.isEmpty() ? QDir::homePath() + QStringLiteral("/.local/share") : xdg;
    return QDir(base).filePath(QStringLiteral("nodetool/nodetool.sqlite3"));
#endif
}

std::filesystem::path pathFromQString(const QString& value) {
#ifdef _WIN32
    return std::filesystem::path(value.toStdWString());
#else
    return std::filesystem::path(value.toStdString());
#endif
}

QString defaultLocalModuleDir() {
    const QString env = qEnvironmentVariable("NODETOOL_DOCUMENTS_MODULE_DIR").trimmed();
    if (!env.isEmpty()) return env;
    if (QCoreApplication::instance()) {
        const QDir appDir(QCoreApplication::applicationDirPath());
        const QString beside = appDir.filePath(QStringLiteral("modules"));
        if (QFileInfo::exists(beside + QStringLiteral("/documents.bin"))) return beside;
        const QString resources = appDir.filePath(QStringLiteral("../Resources/modules"));
        if (QFileInfo::exists(resources + QStringLiteral("/documents.bin"))) return resources;
    }
#ifdef NT_TIMELINE_DOCUMENTS_MODULE_DIR
    const QString compiled = QStringLiteral(NT_TIMELINE_DOCUMENTS_MODULE_DIR);
    if (QFileInfo::exists(compiled + QStringLiteral("/documents.bin"))) return compiled;
#endif
    return {};
}

std::optional<std::string> readBinaryFile(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    return std::string(std::istreambuf_iterator<char>(in), {});
}

bool instanceFileMatchesTarget(const std::filesystem::path& instancePath, const QUrl& targetUrl,
                               const std::filesystem::path& canonicalDb) {
    const auto raw = readBinaryFile(instancePath);
    if (!raw) return false;
    const QJsonDocument doc = QJsonDocument::fromJson(QByteArray::fromStdString(*raw));
    if (!doc.isObject()) return false;
    const QJsonObject obj = doc.object();
    const int targetPort = targetUrl.port(targetUrl.scheme() == u"https" ? 443 : 80);
    int filePort = obj.value(u"port").toInt(0);
    if (filePort <= 0) {
        for (const char* key : {"baseUrl", "base_url", "url"}) {
            const QString u = obj.value(QLatin1String(key)).toString();
            if (!u.isEmpty()) {
                const QUrl parsed(u);
                filePort = parsed.port(parsed.scheme() == u"https" ? 443 : 80);
                break;
            }
        }
    }
    if (filePort <= 0 || filePort != targetPort) return false;
    const QString fileDb = obj.value(u"dbPath").toString(obj.value(u"db_path").toString());
    if (!fileDb.isEmpty() && !canonicalDb.empty()) {
        std::error_code ec;
        const auto resolvedFileDb = std::filesystem::weakly_canonical(pathFromQString(fileDb), ec);
        if (ec || resolvedFileDb != canonicalDb) return false;
    }
    return true;
}

}  // namespace

std::shared_ptr<docs::Documents> openSameFolderLocalDocuments(const SaveTarget& target, const ServerClient&) {
    if (!target.server.isValid() || (target.server.scheme() != u"http" && target.server.scheme() != u"https") ||
        !isLoopbackHost(target.server.host())) {
        return {};
    }
    const QString dbPathStr = target.localDatabasePath.isEmpty() ? defaultLocalDatabasePath() : target.localDatabasePath;
    if (dbPathStr.isEmpty()) return {};
    const std::filesystem::path dbPath = pathFromQString(dbPathStr);
    std::error_code ec;
    if (!std::filesystem::is_regular_file(dbPath, ec)) return {};
    const std::filesystem::path canonicalDb = std::filesystem::weakly_canonical(dbPath, ec);
    if (ec || canonicalDb.empty()) return {};
    const std::filesystem::path dataDir = canonicalDb.parent_path();
    const std::filesystem::path instancePath = dataDir / "server.instance.json";
    if (!std::filesystem::is_regular_file(instancePath, ec)) return {};
    if (!instanceFileMatchesTarget(instancePath, target.server, canonicalDb)) return {};

    const QString moduleDirStr = target.localModuleDir.isEmpty() ? defaultLocalModuleDir() : target.localModuleDir;
    if (moduleDirStr.isEmpty()) {
        qCInfo(syncLog, "save: local documents.bin not found; falling back to fixed server backend for %s",
               qPrintable(target.server.toString()));
        return {};
    }
    const std::filesystem::path moduleDir = pathFromQString(moduleDirStr);
    const auto binText = readBinaryFile(moduleDir / "documents.bin");
    const auto manifestText = readBinaryFile(moduleDir / "documents.manifest.json");
    if (!binText || !manifestText) {
        qCInfo(syncLog, "save: local documents bundle incomplete in %s; falling back to fixed server backend",
               qPrintable(moduleDirStr));
        return {};
    }

    docs::local::LocalOptions options;
    options.database = canonicalDb;
    options.writeBytecode.assign(binText->begin(), binText->end());
    options.writeManifest = *manifestText;
    options.localServerBaseUrl = normalizeLoopbackUrl(target.server).toString().toStdString();
    options.serverToken = target.token.toStdString();
    options.requireInitialServer = true;
    if (!target.localProjectFolders.isEmpty()) {
        for (const QString& folder : target.localProjectFolders) {
            options.projectFolders.push_back(pathFromQString(folder));
        }
    } else {
        options.projectFolders.push_back(dataDir / "projects");
        options.projectFolders.push_back(dataDir);
    }

    docs::DocumentGrants grants;
    grants.ownerId = "1";
    grants.readDocuments = grants.writeDocuments = {docs::DocumentKind::Timeline};

    auto opened = docs::local::LocalDocuments::open(std::move(options), std::move(grants));
    if (!opened) {
        qCWarning(syncLog, "save: local Documents failover unavailable for %s: %s",
                  qPrintable(target.server.toString()), opened.error().message.c_str());
        return {};
    }
    if (opened.value()->mode() != docs::local::BackendMode::Server) {
        (void)opened.value()->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        return {};
    }
    return shareDocuments(std::move(opened).value());
}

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
                                       DocumentFn document, QString baseUpdatedAt, QObject* parent)
    : QObject(parent),
      m_cache(std::move(cache)),
      m_target(std::move(target)),
      m_undo(undo),
      m_document(std::move(document)),
      m_base(std::move(baseUpdatedAt)),
      m_client(std::make_unique<ServerClient>(m_target.server, m_target.token)),
      m_receiver(std::make_shared<QtReceiver>()) {
    m_client->setExpectedInstance(m_target.expectedInstance);
    m_documents = m_target.documents;
    if (!m_documents) m_documents = openSameFolderLocalDocuments(m_target, *m_client);
    if (!m_documents) m_documents = openServerDocuments(m_target, *m_client);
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
        m_changes.reset();
    } else {
        startExternalSync();
    }
}

void AutosaveController::startExternalSync() {
    if (!m_externalSync || m_changes || m_deleted) {
        return;
    }
    m_changes = std::make_unique<sync::ResourceChangeClient>(m_syncUrl.isEmpty() ? m_target.server : m_syncUrl,
        m_target.timelineId, m_target.token);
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
        // openServerTimeline owns its ServerClient on this worker thread.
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
        ExternalConflict candidate{conflict, {}, {}};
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
        m_externalConflicts.removeAt(i);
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

QStringList AutosaveController::copyDirs() const {
    QStringList dirs;
    if (!m_target.backupDir.isEmpty()) dirs << m_target.backupDir;
    for (const auto& root : m_fallbackDirs) {
        dirs << QDir(root).filePath(safePathPart(m_client->serverKey()) + u'/' + safePathPart(m_client->userKey()));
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
    QJsonParseError error{};
    const auto json = QJsonDocument::fromJson(file.readAll(), &error);
    if (error.error != QJsonParseError::NoError || !json.isObject()) {
        return fail(QStringLiteral("The earlier copy is not a timeline document."));
    }
    const auto raw = json.object();
    if (!raw.value("clips").isArray() || !raw.value("tracks").isArray() ||
        (!raw.value("id").toString().isEmpty() && raw.value("id").toString() != m_target.timelineId)) {
        return fail(QStringLiteral("The earlier copy is not a copy of this timeline."));
    }
    const auto apply = [this, timeline, &fail, &raw](const nt::Timeline* resolved, const QJsonObject& mediaReport) {
        if (resolved) {
            for (const auto& media : resolved->clips) sync::registerMedia(timeline, media);
        }
        const QJsonObject payload{{QStringLiteral("document"), documentForSave(raw)}};
        quint64 token = 0;
        const bool invoked = QMetaObject::invokeMethod(timeline, "applyEdit", Qt::DirectConnection,
            Q_RETURN_ARG(quint64, token), Q_ARG(QString, QStringLiteral("restoreDocument")), Q_ARG(QJsonObject, payload));
        if (!invoked || token == 0) return fail(QStringLiteral("The earlier copy made no change or could not be restored."));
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
    bool needsMedia = false;
    for (const auto& value : raw.value("clips").toArray()) {
        const auto clip = value.toObject();
        if (!clip.value("currentAssetId").toString().isEmpty() ||
            !clip.value("generatedMatte").toObject().value("assetId").toString().isEmpty()) {
            needsMedia = true;
            break;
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
    connect(worker, &QThread::finished, this, [guard, target, result, raw, startingRoot] {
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
            if (result->timeline->pendingMedia) {
                guard->m_restoredMedia = result->timeline->pendingMedia->bind(*target, [target](const nt::Clip& media) {
                    if (target) { sync::registerMedia(target.data(), media); }
                });
            }
            const auto missing = result->report.value("missingAssets").toArray();
            const auto rejected = result->report.value("rejectedMedia").toArray();
            guard->m_earlierCopyError = missing.isEmpty() && rejected.isEmpty() ? QString() :
                QStringLiteral("The document was restored, but %1 media file(s) could not be loaded. The affected clips show placeholders.")
                    .arg(missing.size() + rejected.size());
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
    const QByteArray bytes = QJsonDocument(doc).toJson(QJsonDocument::Indented);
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
    for (const QString& fallback : m_fallbackDirs) {
        if (!path.isEmpty()) break;
        const QString dir = QDir(fallback).filePath(safePathPart(m_client->serverKey()) + u'/' +
                                                   safePathPart(m_client->userKey()));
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
    // an event loop, as ServerClient::mutate does, so edits can arrive.
    std::promise<Encoded> done;
    auto result = done.get_future();
    QEventLoop loop;
    std::unique_ptr<QThread> worker(QThread::create(
        [root, hook = m_beforeEncode, done = std::move(done)]() mutable {
            if (hook) { hook(); }
            Encoded encoded;
            encoded.document = rawOf(root);
            encoded.content = saveContentOf(encoded.document);
            encoded.body = QJsonDocument(encoded.content).toJson(QJsonDocument::Compact);
            done.set_value(std::move(encoded));
        }));
    connect(worker.get(), &QThread::finished, &loop, &QEventLoop::quit);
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
    QElapsedTimer elapsed;
    elapsed.start();
    // A pending save goes first, with its own id, base and body (section 7.4).
    const bool repeat = m_pending.has_value();
    if (!repeat) {
        // D22: the request holds the root that it captured until its result arrives.
        const auto captured = m_document();
        Encoded encoded = encodeOnWorker(captured);
        m_pending = PendingSave{QUuid::createUuid().toString(QUuid::Id128), m_base, captured, std::move(encoded.document),
                                std::move(encoded.body)};
    }
    const PendingSave sent = *m_pending;
    const QJsonObject& raw = sent.raw;
    const auto& captured = sent.root;
    const auto r = send(sent, deadlineMs);
    m_saving = false;
    if (m_pendingExternal) {
        m_externalRetry.start();
    }
    if (m_deleted) {
        return keepConflictCopy();
    }
    if (r) {
        m_pending.reset();
        const auto& reply = r.value();
        result.ok = true;
        result.updatedAt = QString::fromStdString(reply.revision.updatedAt);
        // The server can file a loose timeline under another project while it is open.
        const QString project = QString::fromStdString(reply.projectId);
        if (!project.isEmpty() && project != raw.value(u"projectId").toString()) {
            emit projectChanged(project);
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
        emit stateChanged();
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
    m_quitDeadline.emplace(std::max(0, timeoutMs));
    QElapsedTimer budget;
    budget.start();
    m_flushing = true;
    const auto finishFlush = qScopeGuard([this] { m_flushing = false; });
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
        // The explicit closing flush may wait for one worker recovery. Normal
        // external fetches never spin a nested event loop on the GUI thread.
        if (m_fetching && budget.elapsed() < timeoutMs) {
            QEventLoop wait;
            QTimer deadline;
            deadline.setSingleShot(true);
            connect(&deadline, &QTimer::timeout, &wait, &QEventLoop::quit);
            connect(this, &AutosaveController::stateChanged, &wait, [this, &wait] {
                if (!m_fetching) {
                    wait.quit();
                }
            });
            deadline.start(timeoutMs - static_cast<int>(budget.elapsed()));
            wait.exec();
            if (!m_fetching && !m_recoveryStopped && !m_deleted && dirty() && budget.elapsed() < timeoutMs) {
                const int remaining = timeoutMs - static_cast<int>(budget.elapsed());
                save(remaining);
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
        const QByteArray json = QJsonDocument(doc).toJson(QJsonDocument::Compact);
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
