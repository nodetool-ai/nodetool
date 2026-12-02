#pragma once

#include "HostCallResult.h"
#include "RemoteHostTransport.h"
#include "nodetool/graph_runner.h"
#include "nodetool/host.h"
#include "nodetool/sqlite_schema_guard.h"

#include <QFileSystemWatcher>
#include <QHash>
#include <QObject>
#include <QString>
#include <QTimer>
#include <QVariantMap>
#include <QtQml/qqmlregistration.h>
#include <chrono>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string_view>
#include <vector>

struct sqlite3;

// Qt bridge to either an in-process gr::GraphRunner (local SQLite) or a remote
// NodeTool HTTP/tRPC + WebSocket server (`openRemote`), exposing one unified
// interface to QML (`NodeTool.Host` / `HostDbModel`) and C++20 (`host()`).
//
// Thread affinity: UI thread only. Worker callbacks from GraphRunner::callAsync
// cross back to the UI thread through DispatchState (mutex-guarded pointer) and
// QMetaObject::invokeMethod(..., Qt::QueuedConnection).
class HostClient : public QObject {
  Q_OBJECT
  QML_ELEMENT

  Q_PROPERTY(bool ready READ ready NOTIFY readyChanged)
  Q_PROPERTY(QString backend READ backend NOTIFY readyChanged)
  Q_PROPERTY(bool remoteStreamConnected READ remoteStreamConnected NOTIFY remoteStreamConnectedChanged)
  Q_PROPERTY(QString databasePath READ databasePath WRITE setDatabasePath NOTIFY databasePathChanged)
  Q_PROPERTY(int pollIntervalMs READ pollIntervalMs WRITE setPollIntervalMs NOTIFY pollIntervalMsChanged)
  Q_PROPERTY(QString lastSchemaError READ lastSchemaError NOTIFY lastSchemaErrorChanged)
  Q_PROPERTY(QString lastSchemaErrorCode READ lastSchemaErrorCode NOTIFY lastSchemaErrorCodeChanged)

public:
  explicit HostClient(QObject* parent = nullptr);
  ~HostClient() override;
  HostClient(const HostClient&) = delete;
  HostClient& operator=(const HostClient&) = delete;

  // Borrows a caller-owned GraphRunner. Caller must keep it alive until
  // HostClient is destroyed or setRunner(nullptr) is called.
  void setRunner(gr::GraphRunner* runner);
  // Takes unique ownership of a GraphRunner.
  void setOwnedRunner(std::unique_ptr<gr::GraphRunner> runner);
  gr::GraphRunner* runner() const noexcept { return m_runner; }

  // Validates `databasePath` against `guard` without creating or modifying the
  // file, updating lastSchemaError / lastSchemaErrorCode.
  gr::SqliteSchemaCheckResult checkDatabaseSchema(const QString& databasePath,
                                                  const gr::SqliteSchemaGuard& guard);

  // Validates options.sqliteSchemaGuard (when enabled and a databasePath is
  // configured), opens an owned GraphRunner on `bundlePath`, and configures
  // local SQLite change watching. Closes any active remote connection.
  bool openLocal(const QString& bundlePath, gr::HostOptions options, QString* errorOut = nullptr);

  // Connects to a remote or cloud NodeTool server over HTTP/tRPC and opens a
  // `/ws` resource_change observer. Closes any active local runner or watcher.
  Q_INVOKABLE bool openRemote(const QString& baseUrl, const QString& authToken = {});

  bool ready() const;
  QString backend() const;
  bool remoteStreamConnected() const noexcept { return m_resourceObserver.connected(); }
  QString databasePath() const { return m_databasePath; }
  void setDatabasePath(const QString& path);

  int pollIntervalMs() const noexcept { return m_pollIntervalMs; }
  void setPollIntervalMs(int intervalMs);

  QString lastSchemaError() const { return m_lastSchemaError; }
  QString lastSchemaErrorCode() const { return m_lastSchemaErrorCode; }

  // Invokes a guest host service asynchronously, returning a QML-bindable
  // HostCallResult owned by this HostClient.
  Q_INVOKABLE HostCallResult* call(const QString& service, const QVariantMap& params = {});
  Q_INVOKABLE HostCallResult* callJson(const QString& service, const QString& requestJson);

  // Strongly-typed C++20 Host facade whose async callbacks marshal onto
  // HostClient's Qt UI thread and emit collectionChanged() on mutations.
  nodetool::host::Host host(std::optional<std::string> projectId = std::nullopt);

  // Synchronous bridge routing through whichever backend (`native` or
  // `server-client`) is currently active on this HostClient.
  nodetool::host::RawCallResponse callSync(std::string_view service, std::string_view requestJson,
                                           std::chrono::milliseconds timeout);

  // C++ async call returning a request token accepted by cancelCall().
  // `onUiThread` is always invoked on HostClient's owning thread.
  uint64_t callAsync(const QString& service, const QString& requestJson,
                     std::function<void(gr::ServiceCallResult)> onUiThread);
  bool cancelCall(uint64_t requestToken);

  // Explicitly notifies listeners that `collection` changed (for example after
  // an in-process workflow run).
  Q_INVOKABLE void notifyCollectionChanged(const QString& collection);

  // Checks PRAGMA data_version on the watched SQLite database and emits
  // databaseChanged() if another connection committed a write.
  Q_INVOKABLE void checkExternalDatabaseChanges();

signals:
  void readyChanged();
  void remoteStreamConnectedChanged();
  void databasePathChanged();
  void pollIntervalMsChanged();
  void lastSchemaErrorChanged();
  void lastSchemaErrorCodeChanged();
  void collectionChanged(const QString& collection);
  void databaseChanged();

private:
  struct CompletedCall {
    uint64_t token = 0;
    gr::ServiceCallResult result;
  };

  // Shared between HostClient (UI thread) and async worker callbacks.
  // Shared ownership is required because GraphRunner::callAsync callbacks run
  // on the runner worker thread and may still be executing when HostClient is
  // destroyed on the UI thread.
  struct DispatchState {
    std::mutex mutex;
    HostClient* client = nullptr;          // Guarded by mutex; cleared in ~HostClient().
    std::vector<CompletedCall> completed;  // Guarded by mutex; drained on UI thread.
    bool drainQueued = false;              // Guarded by mutex; coalesces queued drains.
  };

  struct PendingCall {
    QString service;
    uint64_t runnerCallId = 0;
    uint64_t remoteCallId = 0;
    std::function<void(gr::ServiceCallResult)> callback;
  };

  struct SqliteCloser {
    void operator()(sqlite3* db) const noexcept;
  };
  using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteCloser>;

  Q_INVOKABLE void drainCompletedCalls();
  void handleCallFinished(uint64_t requestToken, gr::ServiceCallResult result);
  void cancelAllCalls();
  void closeRemote();
  void configureDatabaseWatcher();
  void closeWatchDb();
  void refreshWatchedPaths();
  bool readDataVersion(int64_t& versionOut);
  void setSchemaError(const QString& code, const QString& message);
  static QString mutatingCollectionForService(const QString& service);

  std::shared_ptr<DispatchState> m_dispatchState;
  std::unique_ptr<gr::GraphRunner> m_ownedRunner;
  gr::GraphRunner* m_runner = nullptr;

  // Shared ownership is required because RemoteHostTransport inherits
  // std::enable_shared_from_this so async HTTP continuations hold weak_ptr.
  std::shared_ptr<nodetool::host::RemoteHostTransport> m_remoteTransport;
  QString m_remoteBaseUrl;
  nodetool::host::RemoteResourceObserver m_resourceObserver;

  uint64_t m_nextToken = 1;
  QHash<uint64_t, PendingCall> m_pending;

  QString m_databasePath;
  int m_pollIntervalMs = 250;
  QFileSystemWatcher m_fsWatcher;
  QTimer m_pollTimer;
  SqliteDbPtr m_watchDb;
  bool m_hadDatabaseFile = false;
  bool m_hasDataVersion = false;
  int64_t m_lastDataVersion = 0;

  QString m_lastSchemaError;
  QString m_lastSchemaErrorCode;
};
