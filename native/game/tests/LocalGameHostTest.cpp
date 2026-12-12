#include "NativeGameJsonCodec.h"
#include "document/Document.h"
#include "editor/EditorController.h"
#include "editor/host/DatabaseSnapshot.h"
#include "editor/host/EditorMode.h"
#include "editor/host/GameHost.h"
#include "editor/host/GameWorkspaceModel.h"
#include "editor/host/HostGameAssetStage.h"
#include "editor/host/HostGameStore.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QtTest>
#include <filesystem>
#include <future>
#include <nodetool/secrets/secrets.h>
#include <optional>
#include <sqlite3.h>
#include <atomic>
#include <thread>

// Local mode (game-editor-migration A6): GameHost::openLocal against a
// scratch data folder made by the documents module's write fixture.

using namespace nodetool::game;
namespace fs = std::filesystem;

namespace {

fs::path toPath(const QString &path) { return fs::path(path.toStdU16String()); }

template <class T> struct Outcome {
  std::optional<nodetool::Result<T>> result;
  GameStore::Done<T> sink() {
    return [this](nodetool::Result<T> value) { result.emplace(std::move(value)); };
  }
  bool wait() {
    return QTest::qWaitFor([this] { return result.has_value(); }, 20000);
  }
};

// A migrated database with one project folder and a native game at revision 0.
struct LocalFixture {
  QTemporaryDir dir;
  fs::path dataDir;
  fs::path folder;
  QString gameId;

  bool make() {
    if (!dir.isValid()) {
      return false;
    }
    dataDir = toPath(dir.filePath(QStringLiteral("data")));
    folder = toPath(dir.filePath(QStringLiteral("project")));
    QDir().mkpath(dir.filePath(QStringLiteral("data")));
    QProcess node;
    node.start(QStringLiteral(GAME_NODE_EXECUTABLE),
               {QStringLiteral(GAME_WRITE_FIXTURE_SCRIPT), dir.filePath(QStringLiteral("data/nodetool.sqlite3")),
                dir.filePath(QStringLiteral("project")), QStringLiteral("1")});
    if (!node.waitForFinished(120000) || node.exitCode() != 0) {
      qWarning() << node.readAllStandardError();
      return false;
    }
    const auto made = QJsonDocument::fromJson(node.readAllStandardOutput().trimmed()).object();
    gameId = made.value(QStringLiteral("gameId")).toString();
    return !gameId.isEmpty();
  }

  LocalGameOptions options(nodetool::app::LocalOwner owner = nodetool::app::LocalOwner::Auto) const {
    LocalGameOptions options;
    options.owner = owner;
    options.dataDir = dataDir;
    options.projectFolders = {folder};
    options.secretItems = nodetool::secrets::memoryItems();
    return options;
  }
};

// openLocal blocks, so it runs on a helper thread as main runs it.
nodetool::Result<std::shared_ptr<GameHost>> openOffThread(LocalGameOptions options) {
  return std::async(std::launch::async, [options = std::move(options)]() mutable {
           return GameHost::openLocal(std::move(options));
         }).get();
}

void closeOffThread(std::shared_ptr<GameHost> host) {
  std::async(std::launch::async, [host = std::move(host)]() mutable {
    (void)host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    host.reset();
  }).get();
}

std::string titleOf(const schema::NativeGameDocument &doc) {
  return schema::toJson(doc).at("title").get<std::string>();
}

QByteArray fontBytes() {
  QFile font(QFileInfo(QStringLiteral(__FILE__))
                 .dir()
                 .filePath(QStringLiteral("../../ui_primitives/resources/fonts/inter-latin-400-normal.ttf")));
  return font.open(QIODevice::ReadOnly) ? font.readAll() : QByteArray();
}

bool saveAndWait(EditorController &editor) {
  auto ok = std::make_shared<std::optional<bool>>();
  editor.save({}, [ok](bool value) { *ok = value; });
  return QTest::qWaitFor([ok] { return ok->has_value(); }, 20000) && ok->value();
}

bool openAndWait(EditorController &editor, const QString &gameId) {
  auto ok = std::make_shared<std::optional<bool>>();
  editor.open(gameId, true, [ok](bool value) { *ok = value; });
  return QTest::qWaitFor([ok] { return ok->has_value(); }, 20000) && ok->value();
}

} // namespace

class LocalGameHostTest final : public QObject {
  Q_OBJECT
private slots:
  void opensSavesAndReopens() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    QTemporaryDir drafts;
    auto opened = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
    auto host = opened.value();
    QVERIFY(!host->isRemote());
    QVERIFY(host->documents() != nullptr);
    QVERIFY(host->media() != nullptr);
    QVERIFY(host->secrets() != nullptr);
    QCOMPARE(host->projectFolders(), std::vector<fs::path>{fixture.folder});

    // A second app on the same data folder meets writer.lock.
    auto second = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY(!second.has_value());
    QCOMPARE(second.error().code, nodetool::Errc::Busy);
    QVERIFY2(QString::fromStdString(second.error().message).contains(QStringLiteral("Close the other NodeTool app")),
             second.error().message.c_str());

    {
      HostGameStore store(host, drafts.path());
      Outcome<GameStoreLoad> loaded;
      store.load(fixture.gameId, false, loaded.sink());
      QVERIFY(loaded.wait());
      QVERIFY2(loaded.result->has_value(), loaded.result->has_value() ? "" : loaded.result->error().message.c_str());
      QCOMPARE(titleOf(loaded.result->value().document), std::string("Write fixture game"));
      QCOMPARE(store.baseRevision(), std::string("0"));

      auto edited = schema::toJson(loaded.result->value().document);
      edited["title"] = "Edited locally";
      Outcome<GameStoreSaved> saved;
      store.save(validateDocumentTyped(edited), loaded.result->value().base, saved.sink());
      QVERIFY(saved.wait());
      QVERIFY2(saved.result->has_value(), saved.result->has_value() ? "" : saved.result->error().message.c_str());
      QCOMPARE(store.baseRevision(), std::string("1"));
      store.setHost(nullptr);
    }
    closeOffThread(std::move(host));

    // The edit is in the project folder and survives a restart.
    auto reopened = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY2(reopened.has_value(), reopened ? "" : reopened.error().message.c_str());
    host = reopened.value();
    {
      HostGameStore store(host, drafts.path());
      Outcome<GameStoreLoad> loaded;
      store.load(fixture.gameId, false, loaded.sink());
      QVERIFY(loaded.wait());
      QVERIFY(loaded.result->has_value());
      QCOMPARE(titleOf(loaded.result->value().document), std::string("Edited locally"));
      QCOMPARE(store.baseRevision(), std::string("1"));
      store.setHost(nullptr);
    }
    closeOffThread(std::move(host));
  }

  // R7: the read-only snapshot uses the online backup API. A copy taken
  // while a writer commits in a loop passes integrity_check, and every
  // transaction in it is whole: each commit adds one row to both tables.
  void snapshotWhileWriterCommitsIsConsistent() {
    QTemporaryDir scratch;
    const fs::path source = toPath(scratch.filePath(QStringLiteral("nodetool.sqlite3")));
    sqlite3 *writer = nullptr;
    QCOMPARE(sqlite3_open(source.string().c_str(), &writer), SQLITE_OK);
    QCOMPARE(sqlite3_exec(writer,
                          "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=50;"
                          "CREATE TABLE a(id INTEGER PRIMARY KEY, pad BLOB);"
                          "CREATE TABLE b(id INTEGER PRIMARY KEY, pad BLOB);",
                          nullptr, nullptr, nullptr),
             SQLITE_OK);
    std::atomic<bool> stop{false};
    std::atomic<int> commits{0};
    std::thread loop([&] {
      sqlite3_busy_timeout(writer, 5000);
      while (!stop.load()) {
        if (sqlite3_exec(writer,
                         "BEGIN IMMEDIATE; INSERT INTO a(pad) VALUES (randomblob(3000));"
                         "INSERT INTO b(pad) VALUES (randomblob(3000)); COMMIT;",
                         nullptr, nullptr, nullptr) == SQLITE_OK) {
          commits.fetch_add(1);
        }
      }
    });
    QVERIFY(QTest::qWaitFor([&] { return commits.load() > 200; }, 20000));
    for (int round = 0; round < 10; ++round) {
      const fs::path copy = toPath(scratch.filePath(QStringLiteral("copy-%1.sqlite3").arg(round)));
      auto made = snapshotDatabase(source, copy);
      QVERIFY2(made.has_value(), made ? "" : made.error().message.c_str());
      sqlite3 *reader = nullptr;
      QCOMPARE(sqlite3_open_v2(copy.string().c_str(), &reader, SQLITE_OPEN_READONLY, nullptr), SQLITE_OK);
      sqlite3_stmt *query = nullptr;
      QCOMPARE(sqlite3_prepare_v2(reader,
                                  "SELECT (SELECT group_concat(integrity_check) FROM pragma_integrity_check),"
                                  " (SELECT count(*) FROM a), (SELECT count(*) FROM b)",
                                  -1, &query, nullptr),
               SQLITE_OK);
      QCOMPARE(sqlite3_step(query), SQLITE_ROW);
      const QString integrity = QString::fromUtf8(reinterpret_cast<const char *>(sqlite3_column_text(query, 0)));
      const int rowsA = sqlite3_column_int(query, 1);
      const int rowsB = sqlite3_column_int(query, 2);
      sqlite3_finalize(query);
      sqlite3_close(reader);
      QCOMPARE(integrity, QStringLiteral("ok"));
      QVERIFY(rowsA > 0);
      QCOMPARE(rowsA, rowsB);
    }
    stop.store(true);
    loop.join();
    sqlite3_close(writer);
  }

  // A6c: a writer-lock conflict opens the game read-only, with the
  // formatWriterLockError text as the notice, and refuses saves.
  void writerLockConflictOpensReadOnly() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    QTemporaryDir scratch;
    auto holder = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY2(holder.has_value(), holder ? "" : holder.error().message.c_str());

    auto options = fixture.options(nodetool::app::LocalOwner::InProcess);
    options.snapshotDir = toPath(scratch.filePath(QStringLiteral("read-only")));
    auto opened = openOffThread(options);
    QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
    auto host = opened.value();
    const QString reason = host->readOnlyReason();
    QVERIFY2(reason.contains(QStringLiteral("Close the other NodeTool app")), qPrintable(reason));
    QVERIFY(reason.contains(QStringLiteral("read-only")));

    const auto sources = [&] {
      int count = 0;
      for (const auto &entry : fs::directory_iterator(fixture.folder / "games" / fixture.gameId.toStdString() / "native")) {
        count += entry.is_regular_file() ? 1 : 0;
      }
      return count;
    };
    const int before = sources();
    // A draft another instance left in the shared draft folder.
    const QString drafts = scratch.filePath(QStringLiteral("drafts"));
    QVERIFY(QDir().mkpath(drafts));
    const QString otherDraft = QDir(drafts).filePath(fixture.gameId + QStringLiteral(".1.draft.json"));
    {
      QFile file(otherDraft);
      QVERIFY(file.open(QIODevice::WriteOnly));
      file.write("{\"other\":true}");
    }
    {
      EditorController editor;
      auto store = std::make_unique<HostGameStore>(host, drafts);
      store->setReadOnly(reason);
      editor.useStorage(std::move(store));
      QCOMPARE(editor.readOnlyNotice(), reason);
      QVERIFY(openAndWait(editor, fixture.gameId));
      QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Write fixture game"));
      const auto ops = Json::array({{{"kind", "setTitle"}, {"title", "Refused"}}});
      QVERIFY(editor.transact(QString::fromStdString(ops.dump()), editor.revision()));
      QVERIFY(!saveAndWait(editor));
      QVERIFY2(editor.diagnostic().contains(QStringLiteral("read-only")), qPrintable(editor.diagnostic()));
      QVERIFY(editor.dirty());
      QSignalSpy closed(&editor, &EditorController::closeReady);
      QVERIFY(editor.discardThenClose());
      QVERIFY(closed.wait(10000) || closed.count() == 1);
    }
    QCOMPARE(sources(), before);
    // Read-only mode leaves the shared draft folder as it found it.
    QCOMPARE(QDir(drafts).entryList(QDir::Files), QStringList{QFileInfo(otherDraft).fileName()});
    closeOffThread(std::move(host));
    closeOffThread(std::move(holder).value());
  }

  // F2: a live server that answers the first probe too slowly holds
  // writer.lock. The Busy open probes again, longer, and picks remote mode
  // before it takes a snapshot.
  void busyDataFolderProbesASlowServerAgain() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    QTemporaryDir scratch;
    auto holder = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY2(holder.has_value(), holder ? "" : holder.error().message.c_str());

    std::promise<quint16> portPromise;
    auto portFuture = portPromise.get_future();
    std::atomic<bool> stop{false};
    std::jthread slowServer([&portPromise, &stop] {
      QTcpServer server;
      if (!server.listen(QHostAddress::LocalHost)) {
        portPromise.set_value(0);
        return;
      }
      portPromise.set_value(server.serverPort());
      while (!stop) {
        if (!server.waitForNewConnection(100)) {
          continue;
        }
        std::unique_ptr<QTcpSocket> socket(server.nextPendingConnection());
        socket->waitForReadyRead(2000);
        socket->readAll();
        std::this_thread::sleep_for(std::chrono::milliseconds(1200));
        socket->write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
        socket->waitForBytesWritten(1000);
        socket->disconnectFromHost();
      }
    });
    const quint16 port = portFuture.get();
    QVERIFY(port != 0);

    HostChoice choice;
    choice.probe = QUrl(QStringLiteral("http://127.0.0.1:%1").arg(port));
    choice.local = fixture.options(nodetool::app::LocalOwner::InProcess);
    choice.local.snapshotDir = toPath(scratch.filePath(QStringLiteral("read-only")));
    auto remoteUrl = std::make_shared<QUrl>();
    auto chosen = std::async(std::launch::async, [choice, remoteUrl] {
      return openGameHost(
          choice,
          [remoteUrl](const QUrl &url) -> nodetool::Result<std::shared_ptr<GameHost>> {
            *remoteUrl = url;
            return nodetool::Error{nodetool::Errc::Offline, "fake remote", {}};
          },
          probeServer);
    });
    QVERIFY(QTest::qWaitFor([&] { return chosen.wait_for(std::chrono::seconds(0)) == std::future_status::ready; },
                            20000));
    auto result = chosen.get();
    stop = true;
    QCOMPARE(*remoteUrl, choice.probe);
    QCOMPARE(result.target, choice.probe.toString());
    QVERIFY(!QFileInfo::exists(scratch.filePath(QStringLiteral("read-only"))));
    closeOffThread(std::move(holder).value());
  }

  // F4: the assets of a game live in the folder of its workspace row, also
  // when an earlier project folder holds a games/<id> folder of the same name.
  void assetRefUsesTheGameWorkspaceFolder() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    const fs::path decoy = toPath(fixture.dir.filePath(QStringLiteral("decoy")));
    fs::create_directories(decoy / "games" / fixture.gameId.toStdString());
    const auto ref = localGameAssetRef({decoy, fixture.folder}, fixture.dataDir / "nodetool.sqlite3");
    AssetManifestEntry entry;
    entry.digest = "abc";
    const auto found = std::async(std::launch::async, [&] { return ref(fixture.gameId.toStdString(), entry); }).get();
    QVERIFY(found.has_value());
    QCOMPARE(QString::fromStdString(found->id),
             QString::fromStdU16String((fixture.folder / "games" / fixture.gameId.toStdString() / "assets" / "abc").u16string()));
    // No database row: the first project folder that holds games/<id>.
    const auto fallback = localGameAssetRef({decoy, fixture.folder}, {});
    QCOMPARE(QString::fromStdString(fallback(fixture.gameId.toStdString(), entry)->id),
             QString::fromStdU16String((decoy / "games" / fixture.gameId.toStdString() / "assets" / "abc").u16string()));
  }

  // The Done-when path headless: the editor opens a game by id in local
  // mode, edits, saves, restarts with the edit, and stages the assets the
  // external player reads.
  void editorEditsRestartsAndStagesPlayerAssets() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    QTemporaryDir scratch;
    const QString drafts = scratch.filePath(QStringLiteral("drafts"));
    const QString session = scratch.filePath(QStringLiteral("session"));
    const QByteArray font = fontBytes();
    QVERIFY(!font.isEmpty());
    const auto digest = QCryptographicHash::hash(font, QCryptographicHash::Sha256).toHex().toStdString();
    // Assets live at <projectFolder>/games/<id>/assets/<sha256>.
    const fs::path assetDir = fixture.folder / "games" / fixture.gameId.toStdString() / "assets";
    fs::create_directories(assetDir);
    {
      QFile asset(QString::fromStdU16String((assetDir / digest).u16string()));
      QVERIFY(asset.open(QIODevice::WriteOnly));
      QCOMPARE(asset.write(font), font.size());
    }

    const auto openEditor = [&](EditorController &editor, std::shared_ptr<GameHost> host) {
      auto store = std::make_unique<HostGameStore>(host, drafts);
      editor.useStorage(std::move(store),
                        std::make_unique<HostGameAssetStage>(host, session, localGameAssetRef(host->projectFolders())));
    };

    auto opened = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY2(opened.has_value(), opened ? "" : opened.error().message.c_str());
    {
      EditorController editor;
      openEditor(editor, opened.value());
      QVERIFY(openAndWait(editor, fixture.gameId));
      const auto ops = Json::array({{{"kind", "setTitle"}, {"title", "Edited in the editor"}}});
      QVERIFY(editor.transact(QString::fromStdString(ops.dump()), editor.revision()));
      QVERIFY(saveAndWait(editor));
      QVERIFY(!editor.dirty());
    }
    closeOffThread(std::move(opened).value());

    // Asset entries reach the stored game through a store save, as an install does.
    opened = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY(opened.has_value());
    {
      HostGameStore store(opened.value(), drafts);
      Outcome<GameStoreLoad> loaded;
      store.load(fixture.gameId, false, loaded.sink());
      QVERIFY(loaded.wait());
      QVERIFY(loaded.result->has_value());
      QCOMPARE(titleOf(loaded.result->value().document), std::string("Edited in the editor"));
      auto withAsset = schema::toJson(loaded.result->value().document);
      withAsset["assets"] = Json::array({{{"id", "hud"},
                                          {"kind", "font"},
                                          {"path", "fonts/hud.ttf"},
                                          {"digest", digest},
                                          {"size", font.size()}}});
      Outcome<GameStoreSaved> saved;
      store.save(validateDocumentTyped(withAsset), loaded.result->value().base, saved.sink());
      QVERIFY(saved.wait());
      QVERIFY2(saved.result->has_value(), saved.result->has_value() ? "" : saved.result->error().message.c_str());
      store.setHost(nullptr);
    }
    closeOffThread(std::move(opened).value());

    // Restart: the edit is present and the assets stage for the player.
    opened = openOffThread(fixture.options(nodetool::app::LocalOwner::InProcess));
    QVERIFY(opened.has_value());
    {
      EditorController editor;
      openEditor(editor, opened.value());
      QVERIFY(openAndWait(editor, fixture.gameId));
      QCOMPARE(editor.document().at("title").get<std::string>(), std::string("Edited in the editor"));
      QTRY_VERIFY_WITH_TIMEOUT(editor.assetsLoaded(), 20000);
      QCOMPARE(editor.diagnostic(), QString());
      QCOMPARE(editor.loadedFontCount(), 1);
      const QString playerDocument = editor.prepareExternalPlayerDocument();
      const QDir playerRoot = QFileInfo(playerDocument).dir();
      QVERIFY(playerRoot.absolutePath().startsWith(QDir(session).absolutePath()));
      QFile staged(playerRoot.filePath(QStringLiteral("fonts/hud.ttf")));
      QVERIFY(staged.open(QIODevice::ReadOnly));
      QCOMPARE(staged.readAll(), font);
      QFile::remove(playerDocument);
      // GAME_LOCAL_E2E_LAUNCH=1 also starts the external player on the staged folder.
      if (qEnvironmentVariableIntValue("GAME_LOCAL_E2E_LAUNCH") == 1) {
        QVERIFY2(editor.externalPlayerAvailable(), "game-player is not beside the test");
        QVERIFY(editor.launchExternalPlayer());
      }
    }
    closeOffThread(std::move(opened).value());
  }

  void workspaceListsRealLocalSqlitePersonalFolder() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    const QString personalPath = fixture.dir.filePath(QStringLiteral("Personal"));
    QVERIFY(QDir().mkpath(personalPath));
    {
      QFile file(QDir(personalPath).filePath(QStringLiteral("readme.txt")));
      QVERIFY(file.open(QIODevice::WriteOnly));
      file.write("hello personal");
    }

    // Seed a Personal project row linked to a local workspace row in the migrated SQLite DB.
    const QString dbFile = fixture.dir.filePath(QStringLiteral("data/nodetool.sqlite3"));
    sqlite3 *raw = nullptr;
    QCOMPARE(sqlite3_open(dbFile.toUtf8().constData(), &raw), SQLITE_OK);
    const std::string sql =
        "INSERT OR REPLACE INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) "
        "VALUES ('ws_personal_local', '1', 'Personal', '" +
        personalPath.toStdString() +
        "', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');"
        "INSERT OR REPLACE INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) "
        "VALUES ('personal:1', '1', 'Personal', 'personal', 'ws_personal_local', "
        "'2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');";
    char *errMsg = nullptr;
    const int rc = sqlite3_exec(raw, sql.c_str(), nullptr, nullptr, &errMsg);
    const QString errStr = errMsg ? QString::fromUtf8(errMsg) : QString();
    sqlite3_free(errMsg);
    sqlite3_close(raw);
    QVERIFY2(rc == SQLITE_OK, qPrintable(errStr));

    auto opened = openOffThread(fixture.options());
    QVERIFY2(opened.has_value(), opened.has_value() ? "" : opened.error().message.c_str());
#if defined(NODETOOL_APP_HOST_DAEMON)
    QVERIFY(opened.value()->usesDaemon());
#endif
    {
      EditorController editor;
      editor.workspace()->setHost(opened.value());
      QTRY_COMPARE_WITH_TIMEOUT(editor.workspace()->folderState(), QStringLiteral("ok"), 10000);
      QCOMPARE(editor.workspace()->activeProjectName(), QStringLiteral("Personal"));
      QCOMPARE(QDir::cleanPath(editor.workspace()->activeProjectFolderPath()),
               QDir::cleanPath(personalPath));
      QCOMPARE(editor.workspace()->activeProjectWorkspaceId(), QStringLiteral("ws_personal_local"));
      QVERIFY(editor.workspace()->revealable());
      QTRY_VERIFY_WITH_TIMEOUT(editor.workspace()->projectFiles()->rowCount() >= 1, 5000);
      editor.workspace()->setHost(nullptr);
    }
    closeOffThread(std::move(opened).value());
  }

  // Regression: background WorkspaceHostOpener must keep its Receiver alive on
  // the UI thread past worker exit so the daemon host reaches GameWorkspaceModel
  // and populates both Files and Library instead of immediately dropping the
  // session on the worker thread.
  void workspaceHostOpenerDeliversDaemonHostAndPopulatesFilesAndLibrary() {
    LocalFixture fixture;
    QVERIFY(fixture.make());
    const QString personalPath = fixture.dir.filePath(QStringLiteral("Personal"));
    QVERIFY(QDir().mkpath(personalPath));
    {
      QFile file(QDir(personalPath).filePath(QStringLiteral("scene.json")));
      QVERIFY(file.open(QIODevice::WriteOnly));
      file.write("{}");
    }

    const QString dbFile = fixture.dir.filePath(QStringLiteral("data/nodetool.sqlite3"));
    sqlite3 *raw = nullptr;
    QCOMPARE(sqlite3_open(dbFile.toUtf8().constData(), &raw), SQLITE_OK);
    const std::string sql =
        "INSERT OR REPLACE INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) "
        "VALUES ('ws_personal_bg', '1', 'Personal', '" +
        personalPath.toStdString() +
        "', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');"
        "INSERT OR REPLACE INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) "
        "VALUES ('personal:1', '1', 'Personal', 'personal', 'ws_personal_bg', "
        "'2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');"
        "INSERT OR REPLACE INTO nodetool_assets (id, user_id, parent_id, project_id, name, content_type, created_at) "
        "VALUES ('0123456789abcdef0123456789abcdef', '1', '1', 'personal:1', 'hero.png', 'image/png', "
        "'2026-01-01T00:00:00Z');";
    char *errMsg = nullptr;
    const int rc = sqlite3_exec(raw, sql.c_str(), nullptr, nullptr, &errMsg);
    const QString errStr = errMsg ? QString::fromUtf8(errMsg) : QString();
    sqlite3_free(errMsg);
    sqlite3_close(raw);
    QVERIFY2(rc == SQLITE_OK, qPrintable(errStr));

    std::shared_ptr<GameHost> deliveredHost;
    {
      EditorController editor;
      WorkspaceHostOpener opener(&editor);
      HostChoice choice;
      choice.probe = QUrl(QStringLiteral("http://127.0.0.1:1"));
      choice.firstProbe = std::chrono::milliseconds(25);
      choice.local = fixture.options();
      choice.local.readOnlyFallback = true;

      editor.workspace()->projectFiles()->setFolderResolving(true);
      QVERIFY(opener.start(
          choice, false,
          [](const QUrl &) -> nodetool::Result<std::shared_ptr<GameHost>> {
            return nodetool::Error{nodetool::Errc::Offline, "unexpected remote open", {}};
          },
          [&editor, &deliveredHost](std::shared_ptr<GameHost> host, const QString &error) {
            QVERIFY2(error.isEmpty(), qPrintable(error));
            deliveredHost = host;
            editor.workspace()->setHost(std::move(host));
          },
          [](const QUrl &, std::chrono::milliseconds) { return false; }));

      QTRY_VERIFY_WITH_TIMEOUT(editor.workspace()->hasHost(), 20000);
      QVERIFY(deliveredHost != nullptr);
#if defined(NODETOOL_APP_HOST_DAEMON)
      QVERIFY(deliveredHost->usesDaemon());
#endif
      QTRY_COMPARE_WITH_TIMEOUT(editor.workspace()->folderState(), QStringLiteral("ok"), 10000);
      QCOMPARE(editor.workspace()->projectFiles()->folderResolving(), false);
      QTRY_VERIFY_WITH_TIMEOUT(editor.workspace()->projectFiles()->rowCount() >= 1, 5000);

      QVERIFY(editor.workspace()->assetLibrary()->configured());
      editor.workspace()->assetLibrary()->refresh();
      QTRY_VERIFY_WITH_TIMEOUT(
          editor.workspace()->assetLibrary()->assetModel()->rowCount() >= 1 &&
              editor.workspace()
                      ->assetLibrary()
                      ->assetModel()
                      ->get(QStringLiteral("0123456789abcdef0123456789abcdef"))
                      .value(QStringLiteral("name"))
                      .toString() == QStringLiteral("hero.png"),
          10000);

      // The daemon session stays alive after the background worker exits: a subsequent
      // project refresh succeeds without error.
      editor.workspace()->refreshProjects();
      QTRY_COMPARE_WITH_TIMEOUT(editor.workspace()->projectsLoading(), false, 10000);
      QCOMPARE(editor.workspace()->statusError(), QString());

      editor.workspace()->setHost(nullptr);
    }
    if (deliveredHost) {
      closeOffThread(std::move(deliveredHost));
    }
  }

  // When nodetool-daemon reports ServerOwnsFolder with the running server URL,
  // WorkspaceHostOpener connects remotely to that URL instead of failing empty.
  void workspaceHostOpenerFollowsServerOwnsFolder() {
    QObject target;
    WorkspaceHostOpener opener(&target);
    HostChoice choice;
    choice.probe = QUrl(QStringLiteral("http://127.0.0.1:7777"));
    choice.local.dataDir = toPath(QDir::tempPath());

    QUrl contactedUrl;
    bool finished = false;
    QString deliveredError;
    QVERIFY(opener.start(
        choice, true,
        [&contactedUrl](const QUrl &url) -> nodetool::Result<std::shared_ptr<GameHost>> {
          contactedUrl = url;
          return GameHost::adopt(nullptr, nullptr);
        },
        [&finished, &deliveredError](std::shared_ptr<GameHost> host, const QString &error) {
          finished = host != nullptr;
          deliveredError = error;
          GameHost::release(std::move(host));
        },
        [](const QUrl &, std::chrono::milliseconds) { return false; },
        [](LocalGameOptions) -> nodetool::Result<std::shared_ptr<GameHost>> {
          return nodetool::Error{nodetool::Errc::ServerOwnsFolder,
                                 "A NodeTool server owns this folder: http://127.0.0.1:8899",
                                 "http://127.0.0.1:8899"};
        }));

    QTRY_VERIFY_WITH_TIMEOUT(finished, 5000);
    QCOMPARE(deliveredError, QString());
    QCOMPARE(contactedUrl, QUrl(QStringLiteral("http://127.0.0.1:8899")));
  }

  // Canceling WorkspaceHostOpener before Qt drains the queued delivery must
  // release the pending GameHost off the UI thread instead of running
  // GameHost::shutdown() synchronously inside Receiver::~Receiver().
  void workspaceHostOpenerCancelReleasesUndrainedHostOffUiThread() {
    QObject target;
    WorkspaceHostOpener opener(&target);
    HostChoice choice;
    choice.probe = QUrl(QStringLiteral("http://127.0.0.1:1"));
    choice.local.dataDir = toPath(QDir::tempPath());

    auto posted = std::make_shared<std::promise<void>>();
    auto postedFuture = posted->get_future();
    std::weak_ptr<GameHost> weakHost;
    bool callbackRan = false;
    QVERIFY(opener.start(
        choice, true,
        [](const QUrl &) -> nodetool::Result<std::shared_ptr<GameHost>> {
          return nodetool::Error{nodetool::Errc::Offline, "unused", {}};
        },
        [&callbackRan](std::shared_ptr<GameHost> host, const QString &) {
          callbackRan = true;
          GameHost::release(std::move(host));
        },
        [](const QUrl &, std::chrono::milliseconds) { return false; },
        [posted, &weakHost](LocalGameOptions) -> nodetool::Result<std::shared_ptr<GameHost>> {
          auto host = GameHost::adopt(nullptr, nullptr);
          weakHost = host;
          posted->set_value();
          return host;
        }));

    // Wait for the worker to produce the host without pumping Qt's event loop so
    // the delivery remains queued in Receiver when cancel() runs.
    QCOMPARE(postedFuture.wait_for(std::chrono::seconds(5)), std::future_status::ready);
    opener.cancel();
    QCoreApplication::processEvents();
    QVERIFY(!callbackRan);
    QTRY_VERIFY_WITH_TIMEOUT(weakHost.expired(), 5000);
  }
};

QTEST_MAIN(LocalGameHostTest)
#include "LocalGameHostTest.moc"
