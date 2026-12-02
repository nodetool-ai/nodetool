#include "HostClient.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMetaObject>
#include <QPointer>
#include <sqlite3.h>

namespace {

struct SqliteStmtFinalizer {
  void operator()(sqlite3_stmt* stmt) const noexcept {
    if (stmt != nullptr) {
      sqlite3_finalize(stmt);
    }
  }
};
using SqliteStmtPtr = std::unique_ptr<sqlite3_stmt, SqliteStmtFinalizer>;

QString extractDatabasePathFromModelOptions(const std::string& modelOptionsJson) {
  if (modelOptionsJson.empty()) {
    return {};
  }
  const QJsonDocument doc = QJsonDocument::fromJson(
      QByteArray(modelOptionsJson.data(), static_cast<qsizetype>(modelOptionsJson.size())));
  if (!doc.isObject()) {
    return {};
  }
  return doc.object().value(QStringLiteral("databasePath")).toString();
}

}  // namespace

void HostClient::SqliteCloser::operator()(sqlite3* db) const noexcept {
  if (db != nullptr) {
    sqlite3_close_v2(db);
  }
}

HostClient::HostClient(QObject* parent)
    : QObject(parent),
      m_dispatchState(std::make_shared<DispatchState>()),
      m_resourceObserver(this) {
  m_dispatchState->client = this;

  m_pollTimer.setInterval(m_pollIntervalMs);
  connect(&m_pollTimer, &QTimer::timeout, this, &HostClient::checkExternalDatabaseChanges);
  connect(&m_fsWatcher, &QFileSystemWatcher::fileChanged, this,
          [this](const QString&) { checkExternalDatabaseChanges(); });
  connect(&m_fsWatcher, &QFileSystemWatcher::directoryChanged, this,
          [this](const QString&) { checkExternalDatabaseChanges(); });

  connect(&m_resourceObserver, &nodetool::host::RemoteResourceObserver::connectedChanged, this,
          &HostClient::remoteStreamConnectedChanged);
  connect(&m_resourceObserver, &nodetool::host::RemoteResourceObserver::collectionChanged, this,
          &HostClient::notifyCollectionChanged);
  connect(&m_resourceObserver, &nodetool::host::RemoteResourceObserver::resyncRequested, this,
          &HostClient::databaseChanged);
}

HostClient::~HostClient() {
  m_pollTimer.stop();
  {
    std::lock_guard lock(m_dispatchState->mutex);
    m_dispatchState->client = nullptr;
    m_dispatchState->completed.clear();
    m_dispatchState->drainQueued = false;
  }
  closeRemote();
  cancelAllCalls();
  closeWatchDb();
  m_runner = nullptr;
  m_ownedRunner.reset();
}

void HostClient::setRunner(gr::GraphRunner* runner) {
  if (m_runner == runner && !m_ownedRunner && !m_remoteTransport) {
    return;
  }
  const bool wasReady = ready();
  const QString prevBackend = backend();
  closeRemote();
  cancelAllCalls();
  m_runner = runner;
  m_ownedRunner.reset();
  if (wasReady != ready() || prevBackend != backend()) {
    emit readyChanged();
  }
}

void HostClient::setOwnedRunner(std::unique_ptr<gr::GraphRunner> runner) {
  const bool wasReady = ready();
  const QString prevBackend = backend();
  closeRemote();
  cancelAllCalls();
  m_runner = nullptr;
  m_ownedRunner = std::move(runner);
  m_runner = m_ownedRunner.get();
  if (wasReady != ready() || prevBackend != backend()) {
    emit readyChanged();
  }
}

gr::SqliteSchemaCheckResult HostClient::checkDatabaseSchema(const QString& databasePath,
                                                            const gr::SqliteSchemaGuard& guard) {
  const auto result = gr::checkSqliteSchemaVersion(databasePath.toStdString(), guard);
  if (result.ok()) {
    setSchemaError({}, {});
  } else {
    setSchemaError(QString::fromStdString(result.code), QString::fromStdString(result.message));
  }
  return result;
}

bool HostClient::openLocal(const QString& bundlePath, gr::HostOptions options, QString* errorOut) {
  const QString configuredDb = extractDatabasePathFromModelOptions(options.context.modelOptionsJson);
  if (options.sqliteSchemaGuard.enabled() && !configuredDb.isEmpty()) {
    const auto check = checkDatabaseSchema(configuredDb, options.sqliteSchemaGuard);
    if (!check.ok()) {
      if (errorOut != nullptr) {
        *errorOut = QString::fromStdString(check.message);
      }
      return false;
    }
  } else {
    setSchemaError({}, {});
  }

  auto created = std::make_unique<gr::GraphRunner>(bundlePath.toStdString(), std::move(options));
  setOwnedRunner(std::move(created));
  setDatabasePath(configuredDb);
  return true;
}

bool HostClient::openRemote(const QString& baseUrl, const QString& authToken) {
  const QUrl parsed = nodetool::host::normalizeServerBaseUrl(baseUrl);
  if (!parsed.isValid()) {
    return false;
  }

  const bool wasReady = ready();
  const QString prevBackend = backend();

  closeRemote();
  cancelAllCalls();
  m_runner = nullptr;
  m_ownedRunner.reset();
  setDatabasePath({});
  setSchemaError({}, {});

  m_remoteBaseUrl = parsed.toString();
  m_remoteTransport = std::make_shared<nodetool::host::RemoteHostTransport>(
      m_remoteBaseUrl.toStdString(), authToken.toStdString());
  m_resourceObserver.start(parsed, authToken);

  if (wasReady != ready() || prevBackend != backend()) {
    emit readyChanged();
  }
  return true;
}

bool HostClient::ready() const {
  return (m_runner != nullptr && m_runner->ready()) || m_remoteTransport != nullptr;
}

QString HostClient::backend() const {
  if (m_remoteTransport != nullptr) {
    return QStringLiteral("server-client");
  }
  if (m_runner != nullptr) {
    return QStringLiteral("native");
  }
  return QStringLiteral("none");
}

void HostClient::setDatabasePath(const QString& path) {
  if (m_databasePath == path) {
    return;
  }
  m_databasePath = path;
  configureDatabaseWatcher();
  emit databasePathChanged();
}

void HostClient::setPollIntervalMs(int intervalMs) {
  const int clamped = intervalMs < 0 ? 0 : intervalMs;
  if (m_pollIntervalMs == clamped) {
    return;
  }
  m_pollIntervalMs = clamped;
  m_pollTimer.setInterval(m_pollIntervalMs);
  if (m_pollIntervalMs > 0 && !m_databasePath.isEmpty()) {
    if (!m_pollTimer.isActive()) {
      m_pollTimer.start();
    }
  } else {
    m_pollTimer.stop();
  }
  emit pollIntervalMsChanged();
}

HostCallResult* HostClient::call(const QString& service, const QVariantMap& params) {
  const QString json = QString::fromUtf8(
      QJsonDocument(QJsonObject::fromVariantMap(params)).toJson(QJsonDocument::Compact));
  return callJson(service, json);
}

HostCallResult* HostClient::callJson(const QString& service, const QString& requestJson) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to HostClient
  auto* result = new HostCallResult(this, this);
  QPointer<HostCallResult> weakResult(result);
  const uint64_t token = callAsync(
      service, requestJson, [weakResult](gr::ServiceCallResult callResult) {
        if (weakResult) {
          weakResult->settle(callResult);
        }
      });
  result->attachCallId(token);
  return result;
}

nodetool::host::RawCallResponse HostClient::callSync(std::string_view service,
                                                     std::string_view requestJson,
                                                     std::chrono::milliseconds timeout) {
  if (m_remoteTransport) {
    nodetool::host::RawCallResponse raw =
        m_remoteTransport->callSync(service, requestJson, timeout);
    if (raw.ok) {
      const QString mutated = mutatingCollectionForService(
          QString::fromUtf8(service.data(), static_cast<qsizetype>(service.size())));
      if (!mutated.isEmpty()) {
        notifyCollectionChanged(mutated);
      }
    }
    return raw;
  }
  if (m_runner != nullptr) {
    const gr::ServiceCallResult res = m_runner->call(
        std::string(service), std::string(requestJson), static_cast<int>(timeout.count()));
    if (res.status == gr::ServiceCallResult::Status::Ok) {
      const QString mutated = mutatingCollectionForService(
          QString::fromUtf8(service.data(), static_cast<qsizetype>(service.size())));
      if (!mutated.isEmpty()) {
        notifyCollectionChanged(mutated);
      }
      return nodetool::host::RawCallResponse{.ok = true, .valueJson = res.json, .error = {}};
    }
    nodetool::host::ErrorCode code = nodetool::host::ErrorCode::Unknown;
    if (res.status == gr::ServiceCallResult::Status::Cancelled || res.errorCode == "cancelled" ||
        res.errorCode == "call_cancelled") {
      code = nodetool::host::ErrorCode::Cancelled;
    } else if (res.errorCode == "not_found") {
      code = nodetool::host::ErrorCode::NotFound;
    } else if (res.errorCode == "conflict") {
      code = nodetool::host::ErrorCode::Conflict;
    } else if (res.errorCode == "not_granted") {
      code = nodetool::host::ErrorCode::NotGranted;
    } else if (res.errorCode == "invalid") {
      code = nodetool::host::ErrorCode::Invalid;
    } else if (res.status == gr::ServiceCallResult::Status::Stopped ||
               res.errorCode == "runner_stopped" || res.errorCode == "runner_unavailable" ||
               res.errorCode == "call_timeout" || res.errorCode == "service_timeout" ||
               res.errorCode == "reentrant_call" || res.errorCode == "service_not_supported" ||
               res.errorCode == "no_runner" || res.errorCode == "transport") {
      code = nodetool::host::ErrorCode::Transport;
    }
    return nodetool::host::RawCallResponse{
        .ok = false,
        .valueJson = {},
        .error = nodetool::host::Error{
            .code = code,
            .message = res.errorMessage.empty() ? res.errorCode : res.errorMessage,
            .backend = "native",
        },
    };
  }
  return nodetool::host::RawCallResponse{
      .ok = false,
      .valueJson = {},
      .error = nodetool::host::Error{
          .code = nodetool::host::ErrorCode::Transport,
          .message = "HostClient has no active local runner or remote server",
          .backend = "none",
      },
  };
}

uint64_t HostClient::callAsync(const QString& service, const QString& requestJson,
                               std::function<void(gr::ServiceCallResult)> onUiThread) {
  if (m_remoteTransport) {
    const uint64_t token = m_nextToken++;
    m_pending.insert(token, PendingCall{service, 0, 0, std::move(onUiThread)});

    QPointer<HostClient> weakClient(this);
    const nodetool::host::CancelToken remoteToken = m_remoteTransport->callAsync(
        service.toStdString(), requestJson.toStdString(),
        [weakClient, token](nodetool::host::RawCallResponse raw) {
          if (!weakClient) {
            return;
          }
          weakClient->handleCallFinished(token, nodetool::host::toServiceCallResult(raw));
        });

    if (auto it = m_pending.find(token); it != m_pending.end()) {
      it->remoteCallId = remoteToken.id;
    }
    return token;
  }

  if (m_runner == nullptr) {
    gr::ServiceCallResult denied;
    denied.status = gr::ServiceCallResult::Status::Error;
    denied.errorCode = "not_granted";
    denied.errorMessage = "No GraphRunner or remote server is attached to HostClient";
    if (onUiThread) {
      onUiThread(std::move(denied));
    }
    return 0;
  }

  const uint64_t token = m_nextToken++;
  m_pending.insert(token, PendingCall{service, 0, 0, std::move(onUiThread)});

  auto state = m_dispatchState;
  const uint64_t runnerCallId = m_runner->callAsync(
      service.toStdString(), requestJson.toStdString(),
      [state, token](gr::ServiceCallResult res) mutable {
        std::lock_guard lock(state->mutex);
        if (state->client == nullptr) {
          return;
        }
        state->completed.push_back(CompletedCall{token, std::move(res)});
        if (!state->drainQueued) {
          state->drainQueued = true;
          QMetaObject::invokeMethod(state->client, "drainCompletedCalls", Qt::QueuedConnection);
        }
      });

  if (auto it = m_pending.find(token); it != m_pending.end()) {
    it->runnerCallId = runnerCallId;
  }
  return token;
}

bool HostClient::cancelCall(uint64_t requestToken) {
  if (requestToken == 0) {
    return false;
  }
  const auto it = m_pending.find(requestToken);
  if (it == m_pending.end()) {
    return false;
  }
  if (it->remoteCallId != 0 && m_remoteTransport) {
    const uint64_t remoteId = it->remoteCallId;
    return m_remoteTransport->cancel(nodetool::host::CancelToken{remoteId});
  }
  if (it->runnerCallId != 0 && m_runner != nullptr) {
    return m_runner->cancelCall(it->runnerCallId);
  }
  return false;
}

void HostClient::notifyCollectionChanged(const QString& collection) {
  if (!collection.isEmpty()) {
    emit collectionChanged(collection);
  }
}

void HostClient::drainCompletedCalls() {
  std::vector<CompletedCall> batch;
  {
    std::lock_guard lock(m_dispatchState->mutex);
    batch.swap(m_dispatchState->completed);
    m_dispatchState->drainQueued = false;
  }
  QPointer<HostClient> self(this);
  for (auto& item : batch) {
    if (!self) {
      return;
    }
    handleCallFinished(item.token, std::move(item.result));
  }
}

void HostClient::handleCallFinished(uint64_t requestToken, gr::ServiceCallResult result) {
  const auto it = m_pending.find(requestToken);
  if (it == m_pending.end()) {
    return;
  }
  PendingCall pending = std::move(it.value());
  m_pending.erase(it);

  const bool wasOk = result.ok();
  const QString mutatedCollection = wasOk ? mutatingCollectionForService(pending.service) : QString{};

  if (pending.callback) {
    pending.callback(std::move(result));
  }
  if (!mutatedCollection.isEmpty()) {
    emit collectionChanged(mutatedCollection);
  }
}

void HostClient::cancelAllCalls() {
  if (m_remoteTransport) {
    m_remoteTransport->cancelAll();
  }
  if (m_runner != nullptr) {
    for (auto it = m_pending.cbegin(); it != m_pending.cend(); ++it) {
      if (it->runnerCallId != 0) {
        m_runner->cancelCall(it->runnerCallId);
      }
    }
  }
  m_pending.clear();
}

void HostClient::closeRemote() {
  m_resourceObserver.stop();
  if (m_remoteTransport) {
    m_remoteTransport->cancelAll();
    m_remoteTransport.reset();
  }
  m_remoteBaseUrl.clear();
}

void HostClient::configureDatabaseWatcher() {
  m_pollTimer.stop();
  closeWatchDb();
  const QStringList watchedFiles = m_fsWatcher.files();
  if (!watchedFiles.isEmpty()) {
    m_fsWatcher.removePaths(watchedFiles);
  }
  const QStringList watchedDirs = m_fsWatcher.directories();
  if (!watchedDirs.isEmpty()) {
    m_fsWatcher.removePaths(watchedDirs);
  }
  m_hadDatabaseFile = false;
  m_hasDataVersion = false;
  m_lastDataVersion = 0;

  if (m_databasePath.isEmpty()) {
    return;
  }

  refreshWatchedPaths();
  if (QFileInfo::exists(m_databasePath)) {
    m_hadDatabaseFile = true;
    int64_t version = 0;
    if (readDataVersion(version)) {
      m_lastDataVersion = version;
      m_hasDataVersion = true;
    }
  }
  if (m_pollIntervalMs > 0) {
    m_pollTimer.start(m_pollIntervalMs);
  }
}

void HostClient::closeWatchDb() {
  m_watchDb.reset();
}

void HostClient::refreshWatchedPaths() {
  if (m_databasePath.isEmpty()) {
    return;
  }
  const QFileInfo info(m_databasePath);
  const QString dirPath = info.absolutePath();
  if (QDir(dirPath).exists() && !m_fsWatcher.directories().contains(dirPath)) {
    m_fsWatcher.addPath(dirPath);
  }
  const QString dbAbs = info.absoluteFilePath();
  if (QFileInfo::exists(dbAbs) && !m_fsWatcher.files().contains(dbAbs)) {
    m_fsWatcher.addPath(dbAbs);
  }
  const QString walPath = dbAbs + QStringLiteral("-wal");
  if (QFileInfo::exists(walPath) && !m_fsWatcher.files().contains(walPath)) {
    m_fsWatcher.addPath(walPath);
  }
}

bool HostClient::readDataVersion(int64_t& versionOut) {
  if (m_databasePath.isEmpty() || !QFileInfo::exists(m_databasePath)) {
    closeWatchDb();
    return false;
  }
  if (!m_watchDb) {
    sqlite3* raw = nullptr;
    const QByteArray utf8 = m_databasePath.toUtf8();
    const int rc = sqlite3_open_v2(utf8.constData(), &raw, SQLITE_OPEN_READONLY, nullptr);
    SqliteDbPtr opened(raw);
    if (rc != SQLITE_OK || !opened) {
      return false;
    }
    sqlite3_busy_timeout(opened.get(), 200);
    m_watchDb = std::move(opened);
  }

  sqlite3_stmt* rawStmt = nullptr;
  const int prepRc =
      sqlite3_prepare_v2(m_watchDb.get(), "PRAGMA data_version;", -1, &rawStmt, nullptr);
  SqliteStmtPtr stmt(rawStmt);
  if (prepRc != SQLITE_OK || !stmt) {
    closeWatchDb();
    return false;
  }
  const int stepRc = sqlite3_step(stmt.get());
  if (stepRc != SQLITE_ROW) {
    closeWatchDb();
    return false;
  }
  versionOut = sqlite3_column_int64(stmt.get(), 0);
  return true;
}

void HostClient::checkExternalDatabaseChanges() {
  if (m_databasePath.isEmpty()) {
    return;
  }
  refreshWatchedPaths();
  if (!QFileInfo::exists(m_databasePath)) {
    closeWatchDb();
    m_hasDataVersion = false;
    return;
  }

  int64_t version = 0;
  if (!readDataVersion(version)) {
    return;
  }

  if (!m_hadDatabaseFile) {
    m_hadDatabaseFile = true;
    m_hasDataVersion = true;
    m_lastDataVersion = version;
    emit databaseChanged();
    return;
  }
  if (!m_hasDataVersion) {
    m_hasDataVersion = true;
    m_lastDataVersion = version;
    emit databaseChanged();
    return;
  }
  if (version != m_lastDataVersion) {
    m_lastDataVersion = version;
    emit databaseChanged();
  }
}

void HostClient::setSchemaError(const QString& code, const QString& message) {
  if (m_lastSchemaErrorCode != code) {
    m_lastSchemaErrorCode = code;
    emit lastSchemaErrorCodeChanged();
  }
  if (m_lastSchemaError != message) {
    m_lastSchemaError = message;
    emit lastSchemaErrorChanged();
  }
}

QString HostClient::mutatingCollectionForService(const QString& service) {
  constexpr QLatin1StringView kPrefix("host.db.");
  if (!service.startsWith(kPrefix)) {
    return {};
  }
  const QString tail = service.mid(kPrefix.size());
  const qsizetype dot = tail.indexOf(QLatin1Char('.'));
  if (dot <= 0 || dot + 1 >= tail.size()) {
    return {};
  }
  const QString collection = tail.left(dot);
  const QString op = tail.mid(dot + 1);
  if (op == QLatin1String("create") || op == QLatin1String("update") ||
      op == QLatin1String("delete")) {
    return collection;
  }
  return {};
}
