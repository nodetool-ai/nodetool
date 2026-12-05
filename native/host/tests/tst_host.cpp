#include "HostCallResult.h"
#include "HostClient.h"
#include "HostDbModel.h"
#include "HostQmlSingleton.h"
#include "nodetool/graph_runner.h"
#include "nodetool/sqlite_schema_guard.h"

#include <QAbstractItemModel>
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHostAddress>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QProcess>
#include <QProcessEnvironment>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QSignalSpy>
#include <QTcpServer>
#include <QTemporaryDir>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QtTest>
#include <sqlite3.h>

#include <atomic>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>

namespace {

// Waits by polling instead of connecting `finished` to a local QEventLoop.
// That connection is orphaned when the loop goes out of scope, and Qt frees its
// slot object later on the network thread, where TSan cannot see Qt's locking.
bool waitForReply(QNetworkReply* reply, int timeoutMs) {
  return QTest::qWaitFor([reply] { return reply->isFinished(); }, timeoutMs);
}

struct SqliteCloser {
  void operator()(sqlite3* db) const noexcept {
    if (db != nullptr) {
      sqlite3_close_v2(db);
    }
  }
};
using SqliteDbPtr = std::unique_ptr<sqlite3, SqliteCloser>;

bool execSql(const QString& dbPath, const QString& sql) {
  sqlite3* raw = nullptr;
  const QByteArray utf8 = dbPath.toUtf8();
  const int openFlags = static_cast<int>(static_cast<unsigned>(SQLITE_OPEN_READWRITE) |
                                         static_cast<unsigned>(SQLITE_OPEN_CREATE));
  if (sqlite3_open_v2(utf8.constData(), &raw, openFlags, nullptr) != SQLITE_OK) {
    SqliteDbPtr db(raw);
    return false;
  }
  SqliteDbPtr db(raw);
  sqlite3_busy_timeout(db.get(), 5000);
  char* err = nullptr;
  const QByteArray sqlUtf8 = sql.toUtf8();
  const int rc = sqlite3_exec(db.get(), sqlUtf8.constData(), nullptr, nullptr, &err);
  if (err != nullptr) {
    qWarning("SQLite error: %s", err);
    sqlite3_free(err);
  }
  return rc == SQLITE_OK;
}

QString resolveBundlePath() {
  const QByteArray envPath = qgetenv("NODETOOL_HOST_GUEST_BUNDLE");
  if (!envPath.isEmpty()) {
    return QString::fromUtf8(envPath);
  }
  return QStringLiteral(NODETOOL_HOST_GUEST_BUNDLE);
}

gr::HostOptions makeLocalOptions(const QString& rootDir, const QString& dbPath,
                                 const QString& userId = QStringLiteral("local-user")) {
  const QString assetsDir = rootDir + QStringLiteral("/assets");
  QDir().mkpath(assetsDir);

  gr::HostOptions options;
  options.spareContext = false;
  options.sqliteDirectory = rootDir.toStdString();
  options.assetDir = assetsDir.toStdString();
  options.context.userId = userId.toStdString();

  QJsonObject modelOpts;
  modelOpts.insert(QStringLiteral("databasePath"), dbPath);
  options.context.modelOptionsJson =
      QJsonDocument(modelOpts).toJson(QJsonDocument::Compact).toStdString();
  return options;
}

bool waitForResult(HostCallResult* result, int timeoutMs = 15000) {
  if (result == nullptr) {
    return false;
  }
  if (result->done()) {
    return true;
  }
  QSignalSpy spy(result, &HostCallResult::finished);
  return spy.wait(timeoutMs) || result->done();
}

// 1x1 transparent PNG data URI for a real workflow run producing an image asset.
constexpr const char* kOneByOnePngDataUri =
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

QString resolveServerEntry() {
  const QByteArray envPath = qgetenv("NODETOOL_HOST_SERVER_ENTRY");
  if (!envPath.isEmpty()) {
    return QString::fromUtf8(envPath);
  }
  return QStringLiteral(NODETOOL_HOST_SERVER_ENTRY);
}

QString resolveNodeExecutable() {
  const QByteArray envPath = qgetenv("NODETOOL_HOST_NODE_EXECUTABLE");
  if (!envPath.isEmpty()) {
    return QString::fromUtf8(envPath);
  }
  return QStringLiteral(NODETOOL_HOST_NODE_EXECUTABLE);
}

quint16 allocateEphemeralPort() {
  QTcpServer probe;
  if (!probe.listen(QHostAddress::LocalHost, 0)) {
    return 0;
  }
  const quint16 port = probe.serverPort();
  probe.close();
  return port;
}

// RAII wrapper for a real NodeTool Fastify server process used by remote Host
// integration tests. Always terminates the child process on scope exit.
//
// Thread affinity: UI thread only.
class ServerProcessGuard {
public:
  ServerProcessGuard() = default;
  ~ServerProcessGuard() { stop(); }
  ServerProcessGuard(const ServerProcessGuard&) = delete;
  ServerProcessGuard& operator=(const ServerProcessGuard&) = delete;

  bool start(const QString& rootDir, const QString& authToken, QString* errorOut = nullptr) {
    const QString entry = resolveServerEntry();
    if (!QFileInfo::exists(entry)) {
      if (errorOut != nullptr) {
        *errorOut = QStringLiteral("Missing server entry: ") + entry;
      }
      return false;
    }
    const quint16 port = allocateEphemeralPort();
    if (port == 0) {
      if (errorOut != nullptr) {
        *errorOut = QStringLiteral("Failed to allocate an ephemeral localhost port");
      }
      return false;
    }

    const QString dbPath = rootDir + QStringLiteral("/server.sqlite3");
    const QString assetsDir = rootDir + QStringLiteral("/assets");
    const QString projectsDir = rootDir + QStringLiteral("/projects");
    QDir().mkpath(assetsDir);
    QDir().mkpath(projectsDir);

    QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
    env.insert(QStringLiteral("HOST"), QStringLiteral("127.0.0.1"));
    env.insert(QStringLiteral("PORT"), QString::number(port));
    env.insert(QStringLiteral("DB_PATH"), dbPath);
    env.insert(QStringLiteral("ASSET_FOLDER"), assetsDir);
    env.insert(QStringLiteral("PROJECTS_DIR"), projectsDir);
    env.insert(QStringLiteral("SERVER_AUTH_TOKEN"), authToken);
    env.insert(QStringLiteral("NODETOOL_STORAGE_BACKEND"), QStringLiteral("file"));
    env.insert(QStringLiteral("NODETOOL_PYTHON_ON_DEMAND"), QStringLiteral("true"));
    env.insert(QStringLiteral("NODETOOL_TRUST_LOCALHOST"), QStringLiteral("false"));
    env.remove(QStringLiteral("SUPABASE_URL"));
    env.remove(QStringLiteral("SUPABASE_ANON_KEY"));
    env.remove(QStringLiteral("SUPABASE_JWT_SECRET"));

    m_process.setProcessEnvironment(env);
    m_process.setProcessChannelMode(QProcess::MergedChannels);
    m_process.start(resolveNodeExecutable(), QStringList{entry});
    if (!m_process.waitForStarted(10000)) {
      if (errorOut != nullptr) {
        *errorOut = QStringLiteral("Failed to start server process: ") + m_process.errorString();
      }
      return false;
    }

    m_baseUrl = QStringLiteral("http://127.0.0.1:%1").arg(port);
    QNetworkAccessManager nam;
    QElapsedTimer deadline;
    deadline.start();

    while (deadline.elapsed() < 30000) {
      if (m_process.state() != QProcess::Running) {
        if (errorOut != nullptr) {
          *errorOut = QStringLiteral("Server exited early: ") +
                      QString::fromUtf8(m_process.readAll());
        }
        return false;
      }

      QNetworkRequest req(QUrl(m_baseUrl + QStringLiteral("/health")));
      req.setTransferTimeout(1500);
      QNetworkReply* reply = nam.get(req);
      waitForReply(reply, 5000);
      const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
      reply->deleteLater();
      if (status == 200) {
        return true;
      }
      QTest::qWait(100);
    }

    if (errorOut != nullptr) {
      *errorOut = QStringLiteral("Timed out waiting for server /health. Output:\n") +
                  QString::fromUtf8(m_process.readAll());
    }
    stop();
    return false;
  }

  void stop() {
    if (m_process.state() == QProcess::NotRunning) {
      return;
    }
    m_process.terminate();
    if (!m_process.waitForFinished(3000)) {
      m_process.kill();
      m_process.waitForFinished(2000);
    }
  }

  QString baseUrl() const { return m_baseUrl; }

private:
  QProcess m_process;
  QString m_baseUrl;
};

}  // namespace

// QtTest suite for NodeTool.Host (HostClient, HostDbModel, HostCallResult,
// Host/Db QML singletons) backed by an in-process GraphRunner against a local
// SQLite database with no HTTP server process.
//
// Thread affinity: UI thread only.
class HostModuleTest : public QObject {
  Q_OBJECT

private slots:
  void hostClientAsyncCrudStoryboards() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    QVERIFY2(QFileInfo::exists(bundle), qPrintable(QStringLiteral("Missing bundle: ") + bundle));

    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));
    HostClient client;
    QString openError;
    QVERIFY2(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath), &openError),
             qPrintable(openError));
    QVERIFY2(client.runner()->waitUntilLoaded(30000),
             client.runner()->loadError().c_str());

    // Track thread affinity of callbacks and collectionChanged emissions.
    QSignalSpy collectionSpy(&client, &HostClient::collectionChanged);
    auto callbackThread = std::make_shared<QThread*>(nullptr);
    QString createdId;
    QString createdUpdatedAt;

    // 1. Create storyboard asynchronously via HostClient::call.
    HostCallResult* createRes =
        client.call(QStringLiteral("host.db.storyboards.create"),
                    QVariantMap{{QStringLiteral("name"), QStringLiteral("Act I")}});
    connect(createRes, &HostCallResult::finished, this,
            [callbackThread]() { *callbackThread = QThread::currentThread(); });
    QVERIFY(waitForResult(createRes));
    QVERIFY2(createRes->ok(), qPrintable(createRes->error()));
    QCOMPARE(*callbackThread, QCoreApplication::instance()->thread());

    const QVariantMap created = createRes->value().toMap();
    createdId = created.value(QStringLiteral("id")).toString();
    createdUpdatedAt = created.value(QStringLiteral("updatedAt")).toString();
    QVERIFY(!createdId.isEmpty());
    QCOMPARE(created.value(QStringLiteral("name")).toString(), QStringLiteral("Act I"));
    QCOMPARE(collectionSpy.count(), 1);
    QCOMPARE(collectionSpy.at(0).at(0).toString(), QStringLiteral("storyboards"));

    // 2. List storyboards and confirm created row appears.
    HostCallResult* listRes = client.call(QStringLiteral("host.db.storyboards.list"));
    QVERIFY(waitForResult(listRes));
    QVERIFY2(listRes->ok(), qPrintable(listRes->error()));
    const QVariantList rows = listRes->value().toMap().value(QStringLiteral("rows")).toList();
    QCOMPARE(rows.size(), 1);
    QCOMPARE(rows.at(0).toMap().value(QStringLiteral("id")).toString(), createdId);

    // 3. Update storyboard and verify CAS conflict error propagation.
    HostCallResult* updateRes = client.call(
        QStringLiteral("host.db.storyboards.update"),
        QVariantMap{
            {QStringLiteral("id"), createdId},
            {QStringLiteral("name"), QStringLiteral("Act I Revised")},
            {QStringLiteral("baseUpdatedAt"), createdUpdatedAt},
        });
    QVERIFY(waitForResult(updateRes));
    QVERIFY2(updateRes->ok(), qPrintable(updateRes->error()));
    QCOMPARE(updateRes->value().toMap().value(QStringLiteral("name")).toString(),
             QStringLiteral("Act I Revised"));

    HostCallResult* conflictRes = client.call(
        QStringLiteral("host.db.storyboards.update"),
        QVariantMap{
            {QStringLiteral("id"), createdId},
            {QStringLiteral("name"), QStringLiteral("Stale")},
            {QStringLiteral("baseUpdatedAt"), createdUpdatedAt},
        });
    QVERIFY(waitForResult(conflictRes));
    QVERIFY(!conflictRes->ok());
    QCOMPARE(conflictRes->errorCode(), QStringLiteral("conflict"));

    // 4. Delete storyboard and verify get returns null.
    HostCallResult* deleteRes = client.call(
        QStringLiteral("host.db.storyboards.delete"),
        QVariantMap{{QStringLiteral("id"), createdId}});
    QVERIFY(waitForResult(deleteRes));
    QVERIFY2(deleteRes->ok(), qPrintable(deleteRes->error()));

    HostCallResult* getAfterDelete = client.call(
        QStringLiteral("host.db.storyboards.get"),
        QVariantMap{{QStringLiteral("id"), createdId}});
    QVERIFY(waitForResult(getAfterDelete));
    QVERIFY(getAfterDelete->ok());
    QVERIFY(!getAfterDelete->value().isValid());
    QCOMPARE(getAfterDelete->rawJson(), QStringLiteral("null"));
  }

  void hostDbModelQmlStoryboardsLiveAndIncremental() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));

    HostClient client;
    client.setPollIntervalMs(50);
    QVERIFY(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath)));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

    // Seed one initial storyboard before QML loads.
    HostCallResult* seedRes =
        client.call(QStringLiteral("host.db.storyboards.create"),
                    QVariantMap{{QStringLiteral("name"), QStringLiteral("Opening Sequence")}});
    QVERIFY(waitForResult(seedRes));
    QVERIFY2(seedRes->ok(), qPrintable(seedRes->error()));
    const QString initialId = seedRes->value().toMap().value(QStringLiteral("id")).toString();

    // Load a QML component importing NodeTool.Host and binding ListView to HostDbModel.
    QQmlEngine engine;
    auto* hostSingleton = engine.singletonInstance<HostQmlSingleton*>(
        QStringLiteral("NodeTool.Host"), QStringLiteral("Host"));
    QVERIFY(hostSingleton != nullptr);
    hostSingleton->setClient(&client);

    QQmlComponent component(&engine);
    component.setData(R"(
import QtQuick
import NodeTool.Host

Item {
    width: 320
    height: 240

    property var lastCreateResult: null
    property var imperativeModel: Db.model("storyboards", {})

    HostDbModel {
        id: boardsModel
        objectName: "boardsModel"
        collection: "storyboards"
    }

    ListView {
        id: listView
        objectName: "boardsView"
        anchors.fill: parent
        model: boardsModel
        delegate: Item {
            required property string rowId
            required property string name
            required property string updatedAt
            required property var row
            objectName: "delegate_" + rowId
            height: 24
            width: 300
            Text {
                objectName: "label_" + parent.rowId
                text: parent.name
            }
        }
    }

    function createBoard(boardName) {
        lastCreateResult = Db.create("storyboards", { name: boardName })
        return lastCreateResult
    }
}
)",
                      QUrl(QStringLiteral("qrc:/tst_host_storyboards.qml")));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));

    std::unique_ptr<QObject> root(component.create());
    QVERIFY2(root != nullptr, qPrintable(component.errorString()));

    auto* boardsModel = root->findChild<HostDbModel*>(QStringLiteral("boardsModel"));
    QVERIFY(boardsModel != nullptr);
    auto* imperativeModel =
        qvariant_cast<HostDbModel*>(root->property("imperativeModel"));
    QVERIFY(imperativeModel != nullptr);

    QSignalSpy resetSpy(boardsModel, &QAbstractItemModel::modelAboutToBeReset);
    QSignalSpy insertSpy(boardsModel, &QAbstractItemModel::rowsInserted);
    QSignalSpy changeSpy(boardsModel, &QAbstractItemModel::dataChanged);
    QSignalSpy removeSpy(boardsModel, &QAbstractItemModel::rowsRemoved);

    // Wait for initial local DB row to appear in both models with no server running.
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 1, 10000);
    QTRY_COMPARE_WITH_TIMEOUT(imperativeModel->count(), 1, 10000);
    QCOMPARE(boardsModel->data(boardsModel->index(0), HostDbModel::IdRole).toString(), initialId);
    QCOMPARE(boardsModel->data(boardsModel->index(0), HostDbModel::NameRole).toString(),
             QStringLiteral("Opening Sequence"));
    QCOMPARE(resetSpy.count(), 0);

    // Create a second storyboard from QML via Db.create() and verify live update.
    QVariant createRet;
    QVERIFY(QMetaObject::invokeMethod(root.get(), "createBoard",
                                      Q_RETURN_ARG(QVariant, createRet),
                                      Q_ARG(QVariant, QStringLiteral("Climax Sequence"))));
    auto* qmlCreateResult = qvariant_cast<HostCallResult*>(createRet);
    QVERIFY(qmlCreateResult != nullptr);
    QVERIFY(waitForResult(qmlCreateResult));
    QVERIFY2(qmlCreateResult->ok(), qPrintable(qmlCreateResult->error()));
    const QString secondId =
        qmlCreateResult->value().toMap().value(QStringLiteral("id")).toString();
    QVERIFY(!secondId.isEmpty());

    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 2, 10000);
    QTRY_COMPARE_WITH_TIMEOUT(imperativeModel->count(), 2, 10000);
    QVERIFY(boardsModel->indexOf(secondId) >= 0);
    QCOMPARE(boardsModel->get(secondId).value(QStringLiteral("name")).toString(),
             QStringLiteral("Climax Sequence"));
    QCOMPARE(resetSpy.count(), 0);
    QVERIFY(insertSpy.count() >= 1);

    // Verify QML ListView bound the new row count.
    auto* listView = root->findChild<QObject*>(QStringLiteral("boardsView"));
    QVERIFY(listView != nullptr);
    QTRY_COMPARE_WITH_TIMEOUT(listView->property("count").toInt(), 2, 5000);

    // Rename the second board and verify dataChanged fires without resetting the model.
    HostCallResult* renameRes = client.call(
        QStringLiteral("host.db.storyboards.update"),
        QVariantMap{
            {QStringLiteral("id"), secondId},
            {QStringLiteral("name"), QStringLiteral("Finale Sequence")},
        });
    QVERIFY(waitForResult(renameRes));
    QVERIFY2(renameRes->ok(), qPrintable(renameRes->error()));

    QTRY_COMPARE_WITH_TIMEOUT(
        boardsModel->get(secondId).value(QStringLiteral("name")).toString(),
        QStringLiteral("Finale Sequence"), 10000);
    QVERIFY(changeSpy.count() >= 1);
    QCOMPARE(resetSpy.count(), 0);

    // Delete the initial board and verify rowsRemoved fires without resetting the model.
    HostCallResult* delRes = client.call(
        QStringLiteral("host.db.storyboards.delete"),
        QVariantMap{{QStringLiteral("id"), initialId}});
    QVERIFY(waitForResult(delRes));
    QVERIFY2(delRes->ok(), qPrintable(delRes->error()));

    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 1, 10000);
    QCOMPARE(boardsModel->indexOf(initialId), -1);
    QVERIFY(removeSpy.count() >= 1);
    QCOMPARE(resetSpy.count(), 0);
  }

  void hostDbModelQmlAssetsLiveFromWorkflowRunAndExternalSqlite() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));

    HostClient client;
    client.setPollIntervalMs(50);
    QVERIFY(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath)));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

    // Initialize schema by running an initial assets.list call.
    HostCallResult* initList = client.call(QStringLiteral("host.db.assets.list"));
    QVERIFY(waitForResult(initList));
    QVERIFY2(initList->ok(), qPrintable(initList->error()));

    // Seed one local asset directly in SQLite (simulating existing local server data).
    QVERIFY(execSql(
        dbPath,
        QStringLiteral(
            "INSERT INTO nodetool_assets "
            "(id, user_id, parent_id, name, content_type, size, created_at, updated_at, project_id) "
            "VALUES ('seedasset00000000000000000000001', 'local-user', 'local-user', "
            "'seed-frame.png', 'image/png', 128, '2026-12-02T10:00:00.000Z', "
            "'2026-12-02T10:00:00.000Z', 'default');")));

    // Load QML ListView bound to HostDbModel { collection: "assets" } with no server.
    QQmlEngine engine;
    auto* hostSingleton = engine.singletonInstance<HostQmlSingleton*>(
        QStringLiteral("NodeTool.Host"), QStringLiteral("Host"));
    QVERIFY(hostSingleton != nullptr);
    hostSingleton->setClient(&client);

    QQmlComponent component(&engine);
    component.setData(R"(
import QtQuick
import NodeTool.Host

Item {
    width: 320
    height: 240

    HostDbModel {
        id: assetsModel
        objectName: "assetsModel"
        collection: "assets"
    }

    ListView {
        id: assetsView
        objectName: "assetsView"
        anchors.fill: parent
        model: assetsModel
        delegate: Item {
            required property string rowId
            required property string name
            required property string contentType
            required property string parentId
            required property string updatedAt
            required property string rowJson
            required property var row
            height: 24
            width: 300
        }
    }
}
)",
                      QUrl(QStringLiteral("qrc:/tst_host_assets.qml")));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));
    std::unique_ptr<QObject> root(component.create());
    QVERIFY2(root != nullptr, qPrintable(component.errorString()));

    auto* assetsModel = root->findChild<HostDbModel*>(QStringLiteral("assetsModel"));
    QVERIFY(assetsModel != nullptr);
    QSignalSpy resetSpy(assetsModel, &QAbstractItemModel::modelAboutToBeReset);

    // 1. Initial local SQLite asset appears in QML with no server process.
    QTRY_COMPARE_WITH_TIMEOUT(assetsModel->count(), 1, 10000);
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::IdRole).toString(),
             QStringLiteral("seedasset00000000000000000000001"));
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::NameRole).toString(),
             QStringLiteral("seed-frame.png"));
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::ContentTypeRole).toString(),
             QStringLiteral("image/png"));
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::ParentIdRole).toString(),
             QStringLiteral("local-user"));
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::UpdatedAtRole).toString(),
             QStringLiteral("2026-12-02T10:00:00.000Z"));
    QVERIFY(!assetsModel->data(assetsModel->index(0), HostDbModel::RowJsonRole).toString().isEmpty());
    QCOMPARE(assetsModel->data(assetsModel->index(0), HostDbModel::RowRole)
                 .toMap()
                 .value(QStringLiteral("name"))
                 .toString(),
             QStringLiteral("seed-frame.png"));

    // 2. Run a real workflow in GraphRunner that creates a persisted output asset.
    // Shared completion state for the worker-thread job callback.
    struct RunState {
      std::mutex mutex;
      std::condition_variable cv;
      bool done = false;
      std::string terminalStatus;
    };
    auto runState = std::make_shared<RunState>();

    const QString graphJson = QStringLiteral(R"({
      "nodes": [
        {
          "id": "out1",
          "type": "nodetool.output.Output",
          "data": {
            "name": "generated_image",
            "value": {
              "type": "image",
              "uri": "%1"
            }
          }
        }
      ],
      "edges": []
    })")
                                  .arg(QString::fromLatin1(kOneByOnePngDataUri));

    client.runner()->submit(
        "job-asset-live", "wf-asset-live", graphJson.toStdString(), "{}",
        [runState](const std::string& msg, bool last) {
          const QJsonDocument doc = QJsonDocument::fromJson(
              QByteArray(msg.data(), static_cast<qsizetype>(msg.size())));
          const QJsonObject obj = doc.object();
          std::lock_guard lock(runState->mutex);
          if (obj.value(QStringLiteral("type")).toString() == QLatin1String("job_update")) {
            const QString status = obj.value(QStringLiteral("status")).toString();
            if (status == QLatin1String("completed") || status == QLatin1String("failed") ||
                status == QLatin1String("cancelled")) {
              if (runState->terminalStatus.empty()) {
                runState->terminalStatus = status.toStdString();
              }
            }
          }
          if (last) {
            runState->done = true;
            runState->cv.notify_all();
          }
        });

    {
      std::unique_lock lock(runState->mutex);
      QVERIFY(runState->cv.wait_for(lock, std::chrono::seconds(20),
                                    [&runState] { return runState->done; }));
      QCOMPARE(QString::fromStdString(runState->terminalStatus), QStringLiteral("completed"));
    }

    // Without manual refresh(), HostClient detects the SQLite commit and
    // HostDbModel updates live in QML with the new workflow-generated asset.
    QTRY_COMPARE_WITH_TIMEOUT(assetsModel->count(), 2, 10000);
    auto* assetsView = root->findChild<QObject*>(QStringLiteral("assetsView"));
    QVERIFY(assetsView != nullptr);
    QTRY_COMPARE_WITH_TIMEOUT(assetsView->property("count").toInt(), 2, 5000);
    QCOMPARE(resetSpy.count(), 0);

    // 3. Simulate another process inserting an asset row into shared nodetool.sqlite3.
    QVERIFY(execSql(
        dbPath,
        QStringLiteral(
            "INSERT INTO nodetool_assets "
            "(id, user_id, parent_id, name, content_type, size, created_at, updated_at, project_id) "
            "VALUES ('externalasset0000000000000000002', 'local-user', 'local-user', "
            "'external-clip.mp4', 'video/mp4', 4096, '2026-12-02T12:00:00.000Z', "
            "'2026-12-02T12:00:00.000Z', 'default');")));

    QTRY_COMPARE_WITH_TIMEOUT(assetsModel->count(), 3, 10000);
    QVERIFY(assetsModel->indexOf(QStringLiteral("externalasset0000000000000000002")) >= 0);
    QCOMPARE(resetSpy.count(), 0);
  }

  void hostDbModelCursorPagination() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));

    HostClient client;
    QVERIFY(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath)));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

    // Initialize DB tables.
    HostCallResult* initList = client.call(QStringLiteral("host.db.assets.list"));
    QVERIFY(waitForResult(initList));
    QVERIFY2(initList->ok(), qPrintable(initList->error()));

    // Insert 5 deterministic assets.
    for (int i = 1; i <= 5; ++i) {
      const QString id = QStringLiteral("pageasset0000000000000000000000%1").arg(i);
      const QString sql =
          QStringLiteral(
              "INSERT INTO nodetool_assets "
              "(id, user_id, parent_id, name, content_type, size, created_at, updated_at, project_id) "
              "VALUES ('%1', 'local-user', 'local-user', 'item-%2.png', 'image/png', 64, "
              "'2026-12-02T10:0%2:00.000Z', '2026-12-02T10:0%2:00.000Z', 'default');")
              .arg(id)
              .arg(i);
      QVERIFY(execSql(dbPath, sql));
    }

    HostDbModel model;
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelAboutToBeReset);
    model.setAutoRefresh(false);
    model.setCollection(QStringLiteral("assets"));
    model.setQuery(QVariantMap{{QStringLiteral("page_size"), 2}});
    model.setClient(&client);
    model.refresh();

    QTRY_COMPARE_WITH_TIMEOUT(model.count(), 2, 10000);
    QVERIFY(model.hasMore());
    QVERIFY(model.canFetchMore({}));

    model.fetchMore({});
    QTRY_COMPARE_WITH_TIMEOUT(model.count(), 4, 10000);
    QVERIFY(model.hasMore());
    QVERIFY(model.canFetchMore({}));

    model.fetchMore({});
    QTRY_COMPARE_WITH_TIMEOUT(model.count(), 5, 10000);
    QVERIFY(!model.hasMore());
    QVERIFY(!model.canFetchMore({}));
    QCOMPARE(resetSpy.count(), 0);
  }

  void sqliteSchemaGuardRefusesMismatchedDatabase() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString badDb = tempDir.filePath(QStringLiteral("stale.sqlite3"));
    const QString goodDb = tempDir.filePath(QStringLiteral("matching.sqlite3"));

    const QString ddl = QStringLiteral(
        "CREATE TABLE _nodetool_migrations ("
        "version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, "
        "applied_at TEXT NOT NULL, execution_time_ms INTEGER NOT NULL, baselined INTEGER DEFAULT 0);");
    QVERIFY(execSql(
        badDb, ddl + QStringLiteral("INSERT INTO _nodetool_migrations VALUES "
                                    "('20261201_000001', 'stale', 'abc', "
                                    "'2026-12-01T00:00:00Z', 1, 0);")));
    QVERIFY(execSql(
        goodDb, ddl + QStringLiteral("INSERT INTO _nodetool_migrations VALUES "
                                     "('20261206_000002', 'expected', 'abc', "
                                     "'2026-12-02T00:00:00Z', 1, 0);")));

    // 1. HostClient::openLocal refuses a mismatched DB before starting a runner.
    {
      auto options = makeLocalOptions(tempDir.path(), badDb);
      options.sqliteSchemaGuard.expectedVersion = "20261206_000002";

      HostClient client;
      QString errorOut;
      QVERIFY(!client.openLocal(bundle, std::move(options), &errorOut));
      QCOMPARE(client.runner(), nullptr);
      QCOMPARE(client.lastSchemaErrorCode(), QStringLiteral("schema_version_mismatch"));
      QVERIFY(client.lastSchemaError().contains(QStringLiteral("20261201_000001")));
      QVERIFY(client.lastSchemaError().contains(QStringLiteral("20261206_000002")));
      QVERIFY(!errorOut.isEmpty());
    }

    // 2. Even when GraphRunner is constructed directly with SqliteSchemaGuard,
    // loading against the mismatched DB is refused by the host capability and
    // HostDbModel surfaces the error with zero rows.
    {
      auto options = makeLocalOptions(tempDir.path(), badDb);
      options.sqliteSchemaGuard.expectedVersion = "20261206_000002";

      auto runner = std::make_unique<gr::GraphRunner>(bundle.toStdString(), std::move(options));
      QVERIFY(!runner->waitUntilLoaded(30000));
      const QString loadErr = QString::fromStdString(runner->loadError());
      QVERIFY2(loadErr.contains(QStringLiteral("schema_version_mismatch")),
               qPrintable(loadErr));

      HostClient client;
      client.setOwnedRunner(std::move(runner));

      HostDbModel model;
      model.setCollection(QStringLiteral("assets"));
      model.setClient(&client);

      QTRY_VERIFY_WITH_TIMEOUT(!model.error().isEmpty(), 10000);
      QCOMPARE(model.errorCode(), QStringLiteral("runner_unavailable"));
      QCOMPARE(model.count(), 0);
    }

    // 3. Matching schema version opens and lists cleanly.
    {
      auto options = makeLocalOptions(tempDir.path(), goodDb);
      options.sqliteSchemaGuard.expectedVersion = "20261206_000002";

      HostClient client;
      QString errorOut;
      QVERIFY2(client.openLocal(bundle, std::move(options), &errorOut), qPrintable(errorOut));
      QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

      HostCallResult* listRes = client.call(QStringLiteral("host.db.assets.list"));
      QVERIFY(waitForResult(listRes));
      QVERIFY2(listRes->ok(), qPrintable(listRes->error()));
    }
  }

  void destroyingHostClientCancelsPendingCallsCleanly() {
    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));

    {
      HostClient client;
      QVERIFY(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath)));
      QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

      // Enqueue several calls and immediately destroy HostClient before they settle.
      for (int i = 0; i < 4; ++i) {
        HostCallResult* res = client.call(QStringLiteral("host.db.storyboards.list"));
        QVERIFY(res != nullptr);
      }
    }

    // Drain any queued Qt events that might have been posted before teardown.
    QCoreApplication::processEvents();
    QVERIFY(true);
  }

  void typedCppHostApiSyncAndAsync() {
    namespace nh = nodetool::host;

    QTemporaryDir tempDir;
    QVERIFY(tempDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString dbPath = tempDir.filePath(QStringLiteral("nodetool.sqlite3"));

    HostClient client;
    QVERIFY(client.openLocal(bundle, makeLocalOptions(tempDir.path(), dbPath)));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());

    // 1. Pure C++ sync Host::fromRunner (no QVariantMap, no stringly-typed services).
    nh::Host pureHost = nh::Host::fromRunner(*client.runner());
    QCOMPARE(pureHost.backend(), std::string("native"));

    auto created = pureHost.db().storyboards().create({.name = "Act I"});
    QVERIFY2(created.ok(), created.error ? created.error->message.c_str() : "create failed");
    QCOMPARE(created->name, std::string("Act I"));

    auto fetched = pureHost.db().storyboards().get(created->id);
    QVERIFY(fetched.ok());
    const auto& fetchedRow = *fetched;
    if (!fetchedRow.has_value()) {
      QFAIL("expected fetched storyboard");
    }
    QCOMPARE(fetchedRow->name, std::string("Act I"));

    auto updated = pureHost.db().storyboards().update(
        created->id, {.name = "Act I Revised", .baseUpdatedAt = created->updatedAt});
    QVERIFY2(updated.ok(), updated.error ? updated.error->message.c_str() : "update failed");
    QCOMPARE(updated->name, std::string("Act I Revised"));

    // Stale CAS returns typed ErrorCode::Conflict.
    auto conflict = pureHost.db().storyboards().update(
        created->id, {.name = "Stale", .baseUpdatedAt = created->updatedAt});
    QVERIFY(!conflict.ok());
    if (!conflict.error.has_value()) {
      QFAIL("expected conflict error");
    }
    QCOMPARE(conflict.error->code, nh::ErrorCode::Conflict);

    // Missing id returns typed ErrorCode::NotFound.
    auto missing = pureHost.db().storyboards().update("missing-id-0000", {.name = "Nope"});
    QVERIFY(!missing.ok());
    if (!missing.error.has_value()) {
      QFAIL("expected not-found error");
    }
    QCOMPARE(missing.error->code, nh::ErrorCode::NotFound);

    // Multi-collection typed calls: scripts, timelines, workflows, threads + messages, projects.
    auto script = pureHost.db().scripts().create({.name = "Pilot Script"});
    QVERIFY2(script.ok(), script.error ? script.error->message.c_str() : "");
    QCOMPARE(script->name, std::string("Pilot Script"));

    auto timeline = pureHost.db().timelineSequences().create({.name = "Rough Cut", .fps = 24});
    QVERIFY2(timeline.ok(), timeline.error ? timeline.error->message.c_str() : "");
    QCOMPARE(timeline->fps, 24);

    auto workflow = pureHost.db().workflows().create({.name = "Render Pipeline"});
    QVERIFY2(workflow.ok(), workflow.error ? workflow.error->message.c_str() : "");
    QCOMPARE(workflow->name, std::string("Render Pipeline"));

    auto project = pureHost.db().projects().create({.name = "Feature Film"});
    QVERIFY2(project.ok(), project.error ? project.error->message.c_str() : "");
    QCOMPARE(project->name, std::string("Feature Film"));

    auto thread = pureHost.db().threads().create({.title = "Director Notes"});
    QVERIFY2(thread.ok(), thread.error ? thread.error->message.c_str() : "");
    auto msg = pureHost.db().messages().create(
        {.threadId = thread->id, .role = "user", .contentJson = R"("Hello from C++20")"});
    QVERIFY2(msg.ok(), msg.error ? msg.error->message.c_str() : "");
    QCOMPARE(msg->role, std::string("user"));

    auto removed = pureHost.db().storyboards().remove(created->id);
    QVERIFY(removed.ok());
    QVERIFY(*removed);

    // 2. Qt UI-thread async Host via HostClient::host(): callbacks land on UI thread
    //    and mutations notify HostDbModel automatically.
    HostDbModel boardsModel;
    boardsModel.setCollection(QStringLiteral("storyboards"));
    boardsModel.setClient(&client);
    QTRY_VERIFY_WITH_TIMEOUT(!boardsModel.loading(), 10000);
    QCOMPARE(boardsModel.count(), 0);

    nh::Host qtHost = client.host();
    bool callbackRan = false;
    QThread* callbackThread = nullptr;
    std::string asyncCreatedId;

    qtHost.db().storyboards().create(
        {.name = "Async Board"},
        [&](nh::Result<nh::StoryboardRow> res) {
          callbackRan = true;
          callbackThread = QThread::currentThread();
          if (res) {
            asyncCreatedId = res->id;
          }
        });

    QTRY_VERIFY_WITH_TIMEOUT(callbackRan, 10000);
    QCOMPARE(callbackThread, QThread::currentThread());
    QVERIFY(!asyncCreatedId.empty());

    // HostDbModel receives collectionChanged and inserts the new row without reset.
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel.count(), 1, 10000);
    QCOMPARE(boardsModel.data(boardsModel.index(0, 0), HostDbModel::NameRole).toString(),
             QStringLiteral("Async Board"));
  }

  void remoteHttpHostApiAndQmlModel() {
    namespace nh = nodetool::host;

    QTemporaryDir serverDir;
    QVERIFY(serverDir.isValid());
    const QString authToken = QStringLiteral("test-host-remote-token-0123456789abcdef");

    ServerProcessGuard server;
    QString serverError;
    QVERIFY2(server.start(serverDir.path(), authToken, &serverError), qPrintable(serverError));
    const QString baseUrl = server.baseUrl();

    // 1. Standalone Host::fromServer validates auth enforcement and backend name.
    {
      nh::Host badAuth = nh::Host::fromServer(baseUrl.toStdString(), "wrong-token");
      QCOMPARE(badAuth.backend(), std::string("server-client"));
      auto denied = badAuth.db().storyboards().list();
      QVERIFY(!denied.ok());
      if (!denied.error.has_value()) {
        QFAIL("expected not-granted error");
      }
      QCOMPARE(denied.error->code, nh::ErrorCode::NotGranted);

      nh::Host direct = nh::Host::fromServer(baseUrl.toStdString(), authToken.toStdString());
      auto initialList = direct.db().storyboards().list();
      QVERIFY2(initialList.ok(),
               initialList.error ? initialList.error->message.c_str() : "list failed");
      QCOMPARE(initialList->rows.size(), size_t{0});
    }

    // 2. HostClient::openRemote connects over HTTP/tRPC + /ws resource_change.
    HostClient client;
    QCOMPARE(client.backend(), QStringLiteral("none"));
    QVERIFY(!client.ready());

    QVERIFY(client.openRemote(baseUrl, authToken));
    QVERIFY(client.ready());
    QCOMPARE(client.backend(), QStringLiteral("server-client"));
    QTRY_VERIFY_WITH_TIMEOUT(client.remoteStreamConnected(), 10000);

    // 3. Same typed C++20 Host CRUD against the real Fastify server.
    nh::Host remoteHost = client.host();
    QCOMPARE(remoteHost.backend(), std::string("server-client"));

    // Storyboards: create, get, list, update + CAS, stale CAS -> Conflict, missing -> NotFound, delete.
    auto sbCreated = remoteHost.db().storyboards().create({.name = "Remote Act I"});
    QVERIFY2(sbCreated.ok(), sbCreated.error ? sbCreated.error->message.c_str() : "create failed");
    QCOMPARE(sbCreated->name, std::string("Remote Act I"));

    auto sbFetched = remoteHost.db().storyboards().get(sbCreated->id);
    QVERIFY2(sbFetched.ok(), sbFetched.error ? sbFetched.error->message.c_str() : "get failed");
    const auto& sbFetchedRow = *sbFetched;
    if (!sbFetchedRow.has_value()) {
      QFAIL("expected fetched remote storyboard");
    }
    QCOMPARE(sbFetchedRow->name, std::string("Remote Act I"));

    auto sbListed = remoteHost.db().storyboards().list();
    QVERIFY2(sbListed.ok(), sbListed.error ? sbListed.error->message.c_str() : "list failed");
    QCOMPARE(sbListed->rows.size(), size_t{1});
    QCOMPARE(sbListed->rows[0].id, sbCreated->id);

    auto sbUpdated = remoteHost.db().storyboards().update(
        sbCreated->id, {.name = "Remote Act I Revised", .baseUpdatedAt = sbCreated->updatedAt});
    QVERIFY2(sbUpdated.ok(), sbUpdated.error ? sbUpdated.error->message.c_str() : "update failed");
    QCOMPARE(sbUpdated->name, std::string("Remote Act I Revised"));

    auto sbConflict = remoteHost.db().storyboards().update(
        sbCreated->id, {.name = "Stale Write", .baseUpdatedAt = sbCreated->updatedAt});
    QVERIFY(!sbConflict.ok());
    if (!sbConflict.error.has_value()) {
      QFAIL("expected remote conflict error");
    }
    QCOMPARE(sbConflict.error->code, nh::ErrorCode::Conflict);

    auto sbMissing = remoteHost.db().storyboards().update("missing-id-0000", {.name = "Nope"});
    QVERIFY(!sbMissing.ok());
    if (!sbMissing.error.has_value()) {
      QFAIL("expected remote not-found error");
    }
    QCOMPARE(sbMissing.error->code, nh::ErrorCode::NotFound);

    auto sbRemoved = remoteHost.db().storyboards().remove(sbCreated->id);
    QVERIFY2(sbRemoved.ok(), sbRemoved.error ? sbRemoved.error->message.c_str() : "remove failed");
    QVERIFY(*sbRemoved);

    auto sbAfterDelete = remoteHost.db().storyboards().get(sbCreated->id);
    QVERIFY(sbAfterDelete.ok());
    QVERIFY(!sbAfterDelete->has_value());

    // Scripts CRUD.
    auto script = remoteHost.db().scripts().create({.name = "Remote Pilot Script"});
    QVERIFY2(script.ok(), script.error ? script.error->message.c_str() : "script create failed");
    QCOMPARE(script->name, std::string("Remote Pilot Script"));
    auto scriptList = remoteHost.db().scripts().list();
    QVERIFY2(scriptList.ok(), scriptList.error ? scriptList.error->message.c_str() : "");
    QVERIFY(!scriptList->rows.empty());
    QVERIFY(remoteHost.db().scripts().remove(script->id).ok());

    // TimelineSequences CRUD.
    auto timeline =
        remoteHost.db().timelineSequences().create({.name = "Remote Rough Cut", .fps = 24});
    QVERIFY2(timeline.ok(),
             timeline.error ? timeline.error->message.c_str() : "timeline create failed");
    QCOMPARE(timeline->fps, 24);
    auto timelineList = remoteHost.db().timelineSequences().list();
    QVERIFY2(timelineList.ok(), timelineList.error ? timelineList.error->message.c_str() : "");
    QVERIFY(!timelineList->rows.empty());
    QVERIFY(remoteHost.db().timelineSequences().remove(timeline->id).ok());

    // Workflows CRUD (including update merging full body).
    auto workflow = remoteHost.db().workflows().create({.name = "Remote Render Pipeline"});
    QVERIFY2(workflow.ok(),
             workflow.error ? workflow.error->message.c_str() : "workflow create failed");
    QCOMPARE(workflow->name, std::string("Remote Render Pipeline"));
    auto wfUpdated = remoteHost.db().workflows().update(
        workflow->id, {.name = "Remote Render Pipeline v2", .baseUpdatedAt = workflow->updatedAt});
    QVERIFY2(wfUpdated.ok(), wfUpdated.error ? wfUpdated.error->message.c_str() : "");
    QCOMPARE(wfUpdated->name, std::string("Remote Render Pipeline v2"));
    QVERIFY(remoteHost.db().workflows().remove(workflow->id).ok());

    // Projects CRUD.
    auto project = remoteHost.db().projects().create({.name = "Remote Feature Film"});
    QVERIFY2(project.ok(),
             project.error ? project.error->message.c_str() : "project create failed");
    QCOMPARE(project->name, std::string("Remote Feature Film"));
    auto projFetched = remoteHost.db().projects().get(project->id);
    QVERIFY2(projFetched.ok(), projFetched.error ? projFetched.error->message.c_str() : "");
    const auto& projFetchedRow = *projFetched;
    if (!projFetchedRow.has_value()) {
      QFAIL("expected fetched remote project");
    }
    QCOMPARE(projFetchedRow->name, std::string("Remote Feature Film"));
    auto projUpdated =
        remoteHost.db().projects().update(project->id, {.name = "Remote Feature Film II"});
    QVERIFY2(projUpdated.ok(), projUpdated.error ? projUpdated.error->message.c_str() : "");
    QCOMPARE(projUpdated->name, std::string("Remote Feature Film II"));
    QVERIFY(remoteHost.db().projects().remove(project->id).ok());

    // Threads + Messages.
    auto thread = remoteHost.db().threads().create({.title = "Remote Director Notes"});
    QVERIFY2(thread.ok(), thread.error ? thread.error->message.c_str() : "thread create failed");
    auto msg = remoteHost.db().messages().create(
        {.threadId = thread->id, .role = "user", .contentJson = R"("Hello over HTTP tRPC")"});
    QVERIFY2(msg.ok(), msg.error ? msg.error->message.c_str() : "message create failed");
    QCOMPARE(msg->role, std::string("user"));
    auto msgList = remoteHost.db().messages().list({.threadId = thread->id});
    QVERIFY2(msgList.ok(), msgList.error ? msgList.error->message.c_str() : "");
    QCOMPARE(msgList->rows.size(), size_t{1});
    QVERIFY(remoteHost.db().threads().remove(thread->id).ok());

    // Settings (non-secret read-only list).
    auto settingsList = remoteHost.db().settings().list();
    QVERIFY2(settingsList.ok(),
             settingsList.error ? settingsList.error->message.c_str() : "settings list failed");

    // 4. QML ListView bound to HostDbModel { collection: "storyboards" } (identical QML to local mode).
    auto seeded = remoteHost.db().storyboards().create({.name = "Seeded Remote Board"});
    QVERIFY2(seeded.ok(), seeded.error ? seeded.error->message.c_str() : "");

    QQmlEngine engine;
    auto* hostSingleton = engine.singletonInstance<HostQmlSingleton*>(
        QStringLiteral("NodeTool.Host"), QStringLiteral("Host"));
    QVERIFY(hostSingleton != nullptr);
    hostSingleton->setClient(&client);
    QCOMPARE(hostSingleton->backend(), QStringLiteral("server-client"));

    QQmlComponent component(&engine);
    component.setData(R"(
import QtQuick
import NodeTool.Host

Item {
    width: 320
    height: 240

    HostDbModel {
        id: boardsModel
        objectName: "boardsModel"
        collection: "storyboards"
    }

    ListView {
        id: listView
        objectName: "boardsView"
        anchors.fill: parent
        model: boardsModel
        delegate: Item {
            required property string rowId
            required property string name
            height: 24
            width: 300
            Text {
                text: parent.name
            }
        }
    }
}
)",
                      QUrl(QStringLiteral("qrc:/tst_host_remote_storyboards.qml")));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));

    std::unique_ptr<QObject> root(component.create());
    QVERIFY2(root != nullptr, qPrintable(component.errorString()));

    auto* boardsModel = root->findChild<HostDbModel*>(QStringLiteral("boardsModel"));
    QVERIFY(boardsModel != nullptr);
    auto* listView = root->findChild<QObject*>(QStringLiteral("boardsView"));
    QVERIFY(listView != nullptr);

    QSignalSpy resetSpy(boardsModel, &QAbstractItemModel::modelAboutToBeReset);

    // Initial remote row loads over HTTP.
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 1, 10000);
    QTRY_COMPARE_WITH_TIMEOUT(listView->property("count").toInt(), 1, 5000);
    QCOMPARE(boardsModel->data(boardsModel->index(0), HostDbModel::NameRole).toString(),
             QStringLiteral("Seeded Remote Board"));
    QCOMPARE(resetSpy.count(), 0);

    // Create a second storyboard asynchronously through client.host() -> live UI-thread update.
    bool asyncDone = false;
    QThread* asyncThread = nullptr;
    remoteHost.db().storyboards().create(
        {.name = "Async Remote Board"}, [&](nh::Result<nh::StoryboardRow> res) {
          asyncDone = res.ok();
          asyncThread = QThread::currentThread();
        });
    QTRY_VERIFY_WITH_TIMEOUT(asyncDone, 10000);
    QCOMPARE(asyncThread, QThread::currentThread());
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 2, 10000);
    QCOMPARE(resetSpy.count(), 0);

    // Independent HTTP mutation outside HostClient -> WebSocket resource_change pushes live update!
    {
      QNetworkAccessManager externalNam;
      QNetworkRequest req(QUrl(baseUrl + QStringLiteral("/trpc/storyboards.create")));
      req.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
      req.setRawHeader("Authorization", "Bearer " + authToken.toUtf8());
      QNetworkReply* reply =
          externalNam.post(req, QByteArray(R"({"name":"External Client Board"})"));
      QVERIFY(waitForReply(reply, 10000));
      QCOMPARE(reply->error(), QNetworkReply::NoError);
      reply->deleteLater();
    }

    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 3, 10000);
    QTRY_COMPARE_WITH_TIMEOUT(listView->property("count").toInt(), 3, 5000);
    QCOMPARE(resetSpy.count(), 0);

    // 5. Switch HostClient dynamically: openLocal -> openRemote -> openLocal cleanly.
    QTemporaryDir localDir;
    QVERIFY(localDir.isValid());
    const QString bundle = resolveBundlePath();
    const QString localDb = localDir.filePath(QStringLiteral("local.sqlite3"));

    QString localErr;
    QVERIFY2(client.openLocal(bundle, makeLocalOptions(localDir.path(), localDb), &localErr),
             qPrintable(localErr));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());
    QCOMPARE(client.backend(), QStringLiteral("native"));
    QCOMPARE(remoteHost.backend(), std::string("native"));
    QVERIFY(!client.remoteStreamConnected());

    auto localBoard = remoteHost.db().storyboards().create({.name = "Local Only Board"});
    QVERIFY2(localBoard.ok(), localBoard.error ? localBoard.error->message.c_str() : "");
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 1, 10000);
    QCOMPARE(boardsModel->data(boardsModel->index(0), HostDbModel::NameRole).toString(),
             QStringLiteral("Local Only Board"));

    // Switch back to remote server -> model refreshes to the 3 remote rows.
    QVERIFY(client.openRemote(baseUrl, authToken));
    QCOMPARE(client.backend(), QStringLiteral("server-client"));
    QCOMPARE(remoteHost.backend(), std::string("server-client"));
    QCOMPARE(client.runner(), nullptr);
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 3, 10000);

    // Switch back to local one more time before teardown.
    QVERIFY2(client.openLocal(bundle, makeLocalOptions(localDir.path(), localDb), &localErr),
             qPrintable(localErr));
    QVERIFY2(client.runner()->waitUntilLoaded(30000), client.runner()->loadError().c_str());
    QCOMPARE(client.backend(), QStringLiteral("native"));
    QTRY_COMPARE_WITH_TIMEOUT(boardsModel->count(), 1, 10000);
  }
};

QTEST_MAIN(HostModuleTest)
#include "tst_host.moc"
