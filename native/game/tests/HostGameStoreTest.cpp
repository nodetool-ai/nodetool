#include "NativeGameJsonCodec.h"
#include "document/Document.h"
#include "editor/EditorController.h"
#include "editor/host/GameAssetStage.h"
#include "editor/host/GameHost.h"
#include "editor/host/HostGameAssetStage.h"
#include "editor/host/HostGameStore.h"
#include <QElapsedTimer>
#include <QDir>
#include <QFile>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>
#include <nodetool/documents/fake.h>
#include <optional>

using namespace nodetool::game;
using nodetool::documents::DocumentKind;

namespace {

constexpr auto kGame = "0123456789abcdef0123456789abcdef";

Json fixtureJson(const char *title = "Host fixture", int revision = 0) {
  return {{"scripts", Json::array({{{"id", "valid"},
                                    {"language", "luau"},
                                    {"source", "return function() return {} end"}}})},
          {"id", kGame},
          {"engine", "native-cpp-1"},
          {"schemaVersion", 4},
          {"dimension", "3d"},
          {"title", title},
          {"revision", revision},
          {"initialSceneId", "scene"},
          {"scenes",
           Json::array({{{"id", "scene"},
                         {"entities", Json::array({{{"id", "cube"},
                                                    {"name", "Cube"},
                                                    {"visual",
                                                     {{"kind", "primitive"}, {"shape", "box"}}}}})}}})}};
}

schema::NativeGameDocument fixture(const char *title = "Host fixture", int revision = 0) {
  return validateDocumentTyped(fixtureJson(title, revision));
}

std::string titleOf(const schema::NativeGameDocument &doc) {
  return schema::toJson(doc).at("title").get<std::string>();
}

// The stored body of a native game save is {"document": candidate}.
Json storedDocument(const nodetool::documents::fake::DocumentServer &server) {
  auto body = Json::parse(server.body(DocumentKind::NativeGame, kGame));
  return body.contains("document") ? body.at("document") : body;
}

template <class T> struct Outcome {
  std::optional<nodetool::Result<T>> result;
  GameStore::Done<T> sink() {
    return [this](nodetool::Result<T> value) { result.emplace(std::move(value)); };
  }
  bool wait() {
    return QTest::qWaitFor([this] { return result.has_value(); }, 10000);
  }
};

// One fake documents backend per host. Hosts that share a server model a
// reconnect to the same server.
std::shared_ptr<GameHost> fakeHost(const std::shared_ptr<nodetool::documents::fake::DocumentServer> &server,
                                   std::string instance) {
  nodetool::documents::DocumentGrants grants;
  grants.ownerId = "1";
  grants.readDocuments = {DocumentKind::NativeGame};
  grants.writeDocuments = {DocumentKind::NativeGame};
  auto documents = nodetool::documents::fake::make(
      nodetool::documents::fake::FakeOptions{.work = {}, .instanceId = std::move(instance), .server = server},
      grants);
  return GameHost::adopt(std::shared_ptr<nodetool::documents::Documents>(std::move(documents)), nullptr);
}

} // namespace

class HostGameStoreTest : public QObject {
  Q_OBJECT

  std::shared_ptr<nodetool::documents::fake::DocumentServer> server_;

  void loadInto(HostGameStore &store) {
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY2(loaded.result->has_value(), loaded.result->has_value() ? "" : loaded.result->error().message.c_str());
  }

private slots:
  void init() {
    server_ = std::make_shared<nodetool::documents::fake::DocumentServer>();
    server_->put(DocumentKind::NativeGame, kGame, fixtureJson().dump());
  }
  void cleanup() { server_.reset(); }

  void loadReadsTheRevision() {
    HostGameStore store(fakeHost(server_, "editor"));
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    // A completion never runs inside the call.
    QVERIFY(!loaded.result.has_value());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QCOMPARE(loaded.result->value().location, QString::fromLatin1(kGame));
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Host fixture"));
    QCOMPARE(store.baseRevision(), std::string("0"));
    QCOMPARE(store.location(), QString::fromLatin1(kGame));
  }

  void loadRecordsTheWorkspaceForAssetRefs() {
    auto row = fixtureJson();
    row["workspaceId"] = "0123456789abcdef0123456789abcdef";
    server_->put(DocumentKind::NativeGame, kGame, row.dump());
    HostGameStore store(fakeHost(server_, "editor"));
    auto refFor = remoteGameAssetRef([workspaces = store.workspaces()](const std::string &gameId) {
      return workspaces->of(gameId);
    });
    AssetManifestEntry entry;
    entry.digest = std::string(64, 'a');
    QVERIFY(!refFor(kGame, entry).has_value());
    loadInto(store);
    const auto ref = refFor(kGame, entry);
    QVERIFY(ref.has_value());
    QCOMPARE(ref->id, "workspace://0123456789abcdef0123456789abcdef/games/" + std::string(kGame) + "/assets/" + entry.digest);
  }

  void loadOfAMissingGameFails() {
    HostGameStore store(fakeHost(server_, "editor"));
    Outcome<GameStoreLoad> loaded;
    store.load(QStringLiteral("ffffffffffffffffffffffffffffffff"), false, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(!loaded.result->has_value());
    QCOMPARE(loaded.result->error().code, nodetool::Errc::NotFound);
  }

  void saveAdvancesTheRevision() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    Outcome<GameStoreSaved> first;
    store.save(fixture("First"), std::nullopt, first.sink());
    QVERIFY(first.wait());
    QVERIFY2(first.result->has_value(), first.result->has_value() ? "" : first.result->error().message.c_str());
    QCOMPARE(store.baseRevision(), std::string("1"));
    QCOMPARE(server_->revision(DocumentKind::NativeGame, kGame), std::string("1"));
    QCOMPARE(storedDocument(*server_).at("revision").get<int>(), 1);
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("First"));
    QCOMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), false);

    Outcome<GameStoreSaved> second;
    store.save(fixture("Second"), std::nullopt, second.sink());
    QVERIFY(second.wait());
    QVERIFY(second.result->has_value());
    QCOMPARE(store.baseRevision(), std::string("2"));
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(2));
  }

  void saveValidatesInProcess() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    auto invalid = fixtureJson("Broken");
    invalid["initialSceneId"] = "missing";
    std::optional<schema::NativeGameDocument> typed;
    try {
      typed = schema::fromJson_NativeGameDocument(invalid);
    } catch (...) {
      QSKIP("The codec refuses the invalid fixture before validation");
    }
    Outcome<GameStoreSaved> saved;
    store.save(*typed, std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Invalid);
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(0));
  }

  void lostAcknowledgementReplays() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->loseNextReply(nodetool::Errc::Timeout);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    QVERIFY(!lost.result->has_value());
    QCOMPARE(lost.result->error().code, nodetool::Errc::Timeout);
    // The save committed, its reply was lost. The base did not move.
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(store.baseRevision(), std::string("0"));

    Outcome<GameStoreSaved> retry;
    store.save(fixture("Once"), std::nullopt, retry.sink());
    QVERIFY(retry.wait());
    QVERIFY2(retry.result->has_value(), retry.result->has_value() ? "" : retry.result->error().message.c_str());
    // The retry replayed the same mutation id: no second write, no conflict.
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(store.baseRevision(), std::string("1"));
  }

  void retryableServerErrorReplays() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    // HTTP 408, 429 and 5xx arrive as a retryable Internal error: the save may have committed.
    server_->loseNextReply(nodetool::Errc::Internal);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    QVERIFY(!lost.result->has_value());
    QCOMPARE(lost.result->error().code, nodetool::Errc::Internal);
    Outcome<GameStoreSaved> retry;
    store.save(fixture("Once"), std::nullopt, retry.sink());
    QVERIFY(retry.wait());
    QVERIFY2(retry.result->has_value(), retry.result->has_value() ? "" : retry.result->error().message.c_str());
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(store.baseRevision(), std::string("1"));
  }

  void editAfterAnUnknownOutcomeReplaysTheOldSaveFirst() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->loseNextReply(nodetool::Errc::Offline);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    // A further edit: the old save replays and reports the revision it made,
    // then the new document saves on that revision. No self-conflict.
    Outcome<GameStoreSaved> other;
    store.save(fixture("Other"), std::nullopt, other.sink());
    QVERIFY(other.wait());
    QVERIFY2(other.result->has_value(), other.result->has_value() ? "" : other.result->error().message.c_str());
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(2));
    QCOMPARE(store.baseRevision(), std::string("2"));
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Other"));
  }

  void editAfterAnUncommittedUnknownSaveLandsBoth() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    // The first save never reached the row. Its replay commits it now, then the edit follows.
    server_->failNext(nodetool::Errc::Timeout);
    Outcome<GameStoreSaved> lost;
    store.save(fixture("Once"), std::nullopt, lost.sink());
    QVERIFY(lost.wait());
    QVERIFY(!lost.result->has_value());
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(0));
    Outcome<GameStoreSaved> other;
    store.save(fixture("Other"), std::nullopt, other.sink());
    QVERIFY(other.wait());
    QVERIFY2(other.result->has_value(), other.result->has_value() ? "" : other.result->error().message.c_str());
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Other"));
    QCOMPARE(store.baseRevision(), std::string("2"));
  }

  void hostSwitchWithAQueuedEditDoesNotSelfConflict() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "first")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    const auto setTitle = [&editor](const char *title) {
      return editor.transact(
          QString::fromStdString(Json::array({{{"kind", "setTitle"}, {"title", title}}}).dump()), editor.revision());
    };
    QVERIFY(setTitle("First"));
    server_->hold(true);
    QSignalSpy finished(&editor, &EditorController::saveFinished);
    QVERIFY(editor.save());
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));
    // An edit and a save wait behind the running save.
    QVERIFY(setTitle("Second"));
    QVERIFY(editor.save());
    // The reconnect leaves the first save's outcome unknown, and it committed.
    static_cast<HostGameStore *>(editor.store())->setHost(fakeHost(server_, "second"));
    server_->hold(false);
    QTRY_COMPARE(finished.size(), 2);
    QCOMPARE(finished.at(0).at(0).toBool(), false);
    QVERIFY2(finished.at(1).at(0).toBool(), qPrintable(editor.diagnostic()));
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Second"));
    QVERIFY(!editor.dirty());
  }

  void concurrentWriterConflicts() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    QSignalSpy changed(&store, &GameStore::changed);
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Mine"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Conflict);
    QCOMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), true);
    QCOMPARE(Json::parse(server_->body(DocumentKind::NativeGame, kGame)).at("title").get<std::string>(),
             std::string("Theirs"));
  }

  void saveAsIsUnsupported() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    Outcome<GameStoreSaved> saved;
    store.saveAs(QStringLiteral("other"), fixture(), saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::Unsupported);
  }

  void hostSwitchDuringASave() {
    HostGameStore store(fakeHost(server_, "first"));
    loadInto(store);
    server_->hold(true);
    Outcome<GameStoreSaved> held;
    store.save(fixture("Switched"), std::nullopt, held.sink());
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));

    // Replacing the host returns at once, while the old host still has a save in flight.
    QElapsedTimer timer;
    timer.start();
    store.setHost(fakeHost(server_, "second"));
    QVERIFY2(timer.elapsed() < 100, qPrintable(QString::number(timer.elapsed())));
    QVERIFY(!held.result.has_value());
    QVERIFY(held.wait());
    QVERIFY(!held.result->has_value());
    QCOMPARE(held.result->error().code, nodetool::Errc::Cancelled);
    server_->hold(false);

    // The retry of the same payload on the new host lands once, whether or not
    // the old save committed.
    Outcome<GameStoreSaved> retry;
    store.save(fixture("Switched"), std::nullopt, retry.sink());
    QVERIFY(retry.wait());
    QVERIFY2(retry.result->has_value(), retry.result->has_value() ? "" : retry.result->error().message.c_str());
    QCOMPARE(store.baseRevision(), std::string("1"));
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(1));
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Switched"));
  }

  void destructionDuringASaveDoesNotBlock() {
    auto store = std::make_unique<HostGameStore>(fakeHost(server_, "editor"));
    loadInto(*store);
    server_->hold(true);
    bool ran = false;
    store->save(fixture("Gone"), std::nullopt, [&ran](nodetool::Result<GameStoreSaved>) { ran = true; });
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));
    QElapsedTimer timer;
    timer.start();
    store.reset();
    QVERIFY2(timer.elapsed() < 100, qPrintable(QString::number(timer.elapsed())));
    server_->hold(false);
    QTest::qWait(50);
    QVERIFY(!ran);
  }

  void draftDispositionRule() {
    QCOMPARE(draftDisposition("3", "3"), DraftDisposition::Recover);
    QCOMPARE(draftDisposition("2", "3"), DraftDisposition::Conflict);
    QCOMPARE(draftDisposition("4", "3"), DraftDisposition::Conflict);
    QCOMPARE(hostDraftPath("/d", QString::fromLatin1(kGame), "3"),
             QStringLiteral("/d/") + QString::fromLatin1(kGame) + QStringLiteral(".3.draft.json"));
    QVERIFY(hostDraftPath("/d", QStringLiteral("../escape"), "3").isEmpty());
    QVERIFY(hostDraftPath("/d", QString::fromLatin1(kGame), "r3").isEmpty());
    QVERIFY(hostDraftPath({}, QString::fromLatin1(kGame), "3").isEmpty());
  }

  void draftOnTheCurrentRevisionIsRecovered() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
      QVERIFY(written.result->has_value());
      QVERIFY(QFile::exists(hostDraftPath(drafts.path(), QString::fromLatin1(kGame), "0")));
    }
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QVERIFY(loaded.result->value().recovered);
    QVERIFY(!loaded.result->value().draftConflict);
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Draft"));
    QCOMPARE(titleOf(loaded.result->value().base), std::string("Host fixture"));
  }

  void draftOnAnOlderRevisionOpensAsAConflict() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
    }
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QVERIFY(!loaded.result->value().recovered);
    QVERIFY(loaded.result->value().draftConflict);
    QCOMPARE(titleOf(loaded.result->value().document), std::string("Theirs"));
  }

  void saveRemovesTheDraft() {
    QTemporaryDir drafts;
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    loadInto(store);
    Outcome<void> written;
    store.writeDraft(fixture("Draft"), written.sink());
    QVERIFY(written.wait());
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Draft"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(saved.result->has_value());
    QTRY_VERIFY(QDir(drafts.path()).entryList(QDir::Files).isEmpty());
  }

  void echoIsDropped() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"7", 0}, "editor", {}});
    QTRY_COMPARE(store.droppedEchoes(), 1);
    QCOMPARE(changed.size(), 0);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"7", 0}, "other", {}});
    QTRY_COMPARE(changed.size(), 1);
    QCOMPARE(changed.at(0).at(1).toBool(), true);
  }

  void ownRevisionWithoutWriterIsDropped() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"0", 0}, {}, {}});
    QTest::qWait(100);
    QCOMPARE(changed.size(), 0);
  }

  void eventWithoutRevisionLoadsAndCompares() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy changed(&store, &GameStore::changed);
    // The server sends native game events without a revision. Same revision: no change.
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {}, {}, {}});
    QTest::qWait(150);
    QCOMPARE(changed.size(), 0);
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, {}, nodetool::documents::ChangeEvent::Resync, {}, {}, {}});
    QTRY_COMPARE(changed.size(), 1);
  }

  void deletionBlocksSaves() {
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    QSignalSpy removed(&store, &GameStore::removed);
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Deleted, {}, "other", {}});
    QTRY_COMPARE(removed.size(), 1);
    QVERIFY(store.deleted());
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Late"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QVERIFY(!saved.result->has_value());
    QCOMPARE(saved.result->error().code, nodetool::Errc::NotFound);
    QCOMPARE(server_->writes(DocumentKind::NativeGame, kGame), std::size_t(0));
  }

  void cleanEditorReloadsAnExternalChange() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QCOMPARE(opened.at(0).at(0).toBool(), true);
    QVERIFY(!editor.dirty());
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"1", 0}, "other", {}});
    QTRY_COMPARE(opened.size(), 2);
    QCOMPARE(titleOf(editor.typedDocument()), std::string("Theirs"));
    QCOMPARE(static_cast<HostGameStore *>(editor.store())->baseRevision(), std::string("1"));
  }

  void dirtyEditorShowsAConflict() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QVERIFY(editor.transact(QString::fromStdString(Json::array({{{"kind", "setTitle"}, {"title", "Mine"}}}).dump()),
                            editor.revision()));
    QVERIFY(editor.dirty());
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"1", 0}, "other", {}});
    QTRY_VERIFY(editor.diagnostic().contains("changed in another editor"));
    QVERIFY(editor.dirty());
    QCOMPARE(titleOf(editor.typedDocument()), std::string("Mine"));
    QCOMPARE(opened.size(), 1);
  }
  void conflictDraftSurvivesTheNextEdit() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
    }
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    Outcome<GameStoreLoad> loaded;
    store.load(QString::fromLatin1(kGame), true, loaded.sink());
    QVERIFY(loaded.wait());
    QVERIFY(loaded.result->has_value());
    QVERIFY(loaded.result->value().draftConflict);
    const auto kept = loaded.result->value().conflictDraft;
    QVERIFY(!kept.isEmpty());
    QVERIFY(QFile::exists(kept));
    // The next edit writes a draft on the new base. The conflict draft stays.
    Outcome<void> next;
    store.writeDraft(fixture("Next"), next.sink());
    QVERIFY(next.wait());
    QVERIFY(next.result->has_value());
    QVERIFY(QFile::exists(kept));
    QVERIFY(QFile::exists(hostDraftPath(drafts.path(), QString::fromLatin1(kGame), store.baseRevision())));
    const auto target = drafts.filePath(QStringLiteral("exported.json"));
    Outcome<void> exported;
    store.exportConflictDraft(target, exported.sink());
    QVERIFY(exported.wait());
    QVERIFY2(exported.result->has_value(), exported.result->has_value() ? "" : exported.result->error().message.c_str());
    QFile file(target);
    QVERIFY(file.open(QIODevice::ReadOnly));
    QCOMPARE(Json::parse(file.readAll().toStdString()).at("title").get<std::string>(), std::string("Draft"));
  }

  void conflictNoticeNamesTheKeptDraft() {
    QTemporaryDir drafts;
    {
      HostGameStore store(fakeHost(server_, "editor"), drafts.path());
      loadInto(store);
      Outcome<void> written;
      store.writeDraft(fixture("Draft"), written.sink());
      QVERIFY(written.wait());
    }
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor"), drafts.path()));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    QVERIFY(editor.diagnostic().contains("older revision"));
    QVERIFY(!editor.dirty());
    QVERIFY(editor.diagnostic().contains(QStringLiteral(".conflict.json")));
    QVERIFY(editor.diagnostic().contains(QStringLiteral("exportConflictDraft")));
    const auto target = drafts.filePath(QStringLiteral("rpc.json"));
    std::optional<bool> answered;
    editor.dispatch(Json{{"operation", "exportConflictDraft"}, {"path", target.toStdString()}},
                    [&answered](const Json *result, const Error *) { answered = result != nullptr; });
    QTRY_VERIFY(answered.has_value());
    QVERIFY(*answered);
    QVERIFY(QFile::exists(target));
  }

  void staleOpenKeepsTheBaseOfTheShownGame() {
    constexpr auto kOther = "fedcba9876543210fedcba9876543210";
    auto other = fixtureJson("Other game");
    other["id"] = kOther;
    server_->put(DocumentKind::NativeGame, kOther, other.dump());
    HostGameStore store(fakeHost(server_, "editor"));
    loadInto(store);
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Saved"), std::nullopt, saved.sink());
    QVERIFY(saved.wait());
    QCOMPARE(store.baseRevision(), std::string("1"));
    Outcome<GameStoreLoad> moved;
    store.load(QString::fromLatin1(kOther), false, moved.sink());
    QVERIFY(moved.wait());
    QVERIFY(moved.result->has_value());
    // The editor still shows the first game and points the store back at it.
    store.setLocation(QString::fromLatin1(kGame));
    QCOMPARE(store.baseRevision(), std::string("1"));
    Outcome<GameStoreSaved> again;
    store.save(fixture("Again"), std::nullopt, again.sink());
    QVERIFY(again.wait());
    QVERIFY2(again.result->has_value(), again.result->has_value() ? "" : again.result->error().message.c_str());
  }

  void draftWrittenDuringASaveSurvivesIt() {
    QTemporaryDir drafts;
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    loadInto(store);
    server_->hold(true);
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Saved"), std::nullopt, saved.sink());
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));
    store.writeDraft(fixture("Later"), [](nodetool::Result<void>) {});
    server_->hold(false);
    QVERIFY(saved.wait());
    QVERIFY(saved.result->has_value());
    // The edit made during the save is still recoverable, on the new base.
    const auto path = hostDraftPath(drafts.path(), QString::fromLatin1(kGame), "1");
    QTRY_VERIFY(QFile::exists(path));
    QFile file(path);
    QVERIFY(file.open(QIODevice::ReadOnly));
    QCOMPARE(Json::parse(file.readAll().toStdString()).at("title").get<std::string>(), std::string("Later"));
  }

  void draftDoesNotWaitForASave() {
    QTemporaryDir drafts;
    HostGameStore store(fakeHost(server_, "editor"), drafts.path());
    loadInto(store);
    server_->hold(true);
    Outcome<GameStoreSaved> saved;
    store.save(fixture("Saved"), std::nullopt, saved.sink());
    QVERIFY(QTest::qWaitFor([this] { return server_->saving(); }, 10000));
    Outcome<void> written;
    store.writeDraft(fixture("Draft"), written.sink());
    const bool done = QTest::qWaitFor([&written] { return written.result.has_value(); }, 2000);
    server_->hold(false);
    QVERIFY(saved.wait());
    QVERIFY(done);
  }

  void editDuringAReloadKeepsTheEdit() {
    EditorController editor;
    editor.useStorage(std::make_unique<HostGameStore>(fakeHost(server_, "editor")));
    QSignalSpy opened(&editor, &EditorController::openFinished);
    editor.open(QString::fromLatin1(kGame), true, {});
    QTRY_COMPARE(opened.size(), 1);
    // Runs after the editor's own handler, which started the reload.
    connect(editor.store(), &GameStore::changed, &editor, [&editor](const QString &, bool external) {
      if (external) {
        (void)editor.transact(
            QString::fromStdString(Json::array({{{"kind", "setTitle"}, {"title", "Mine"}}}).dump()),
            editor.revision());
      }
    });
    server_->writeConcurrently(DocumentKind::NativeGame, kGame, fixtureJson("Theirs", 1).dump());
    server_->publish({DocumentKind::NativeGame, kGame, nodetool::documents::ChangeEvent::Updated, {"1", 0}, "other", {}});
    QTRY_VERIFY(editor.diagnostic().contains("changed in another editor"));
    QTest::qWait(100);
    QCOMPARE(titleOf(editor.typedDocument()), std::string("Mine"));
    QVERIFY(editor.dirty());
    // The edit sits on the old base. Saving reports the conflict, it overwrites nothing.
    QSignalSpy finished(&editor, &EditorController::saveFinished);
    QVERIFY(editor.save());
    QTRY_COMPARE(finished.size(), 1);
    QCOMPARE(finished.at(0).at(0).toBool(), false);
    QCOMPARE(storedDocument(*server_).at("title").get<std::string>(), std::string("Theirs"));
  }

  void externalPlayerFolderExistsWithoutAssets() {
    QTemporaryDir session;
    EditorController editor;
    auto host = fakeHost(server_, "editor");
    editor.useStorage(std::make_unique<HostGameStore>(host),
                      std::make_unique<HostGameAssetStage>(host, session.path(), GameAssetRef{}));
    editor.openDocumentTyped(fixture(), QString::fromLatin1(kGame));
    QString path;
    try {
      path = editor.prepareExternalPlayerDocument();
    } catch (const std::exception &e) {
      QFAIL(e.what());
    }
    QVERIFY(QFile::exists(path));
    QVERIFY(path.startsWith(session.path()));
    QFile::remove(path);
  }
};

QTEST_MAIN(HostGameStoreTest)
#include "HostGameStoreTest.moc"
