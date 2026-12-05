#include "document/Document.h"
#include "editor/host/GameAssetStage.h"
#include <QTemporaryDir>
#include <QtTest>
#include <atomic>
#include <chrono>
#include <memory>
#include <optional>
#include <thread>

using namespace nodetool::game;

namespace {

AssetManifestEntry modelEntry(const char *id = "model") {
  return AssetManifestEntry{.id = id,
                            .kind = "model",
                            .path = "model.gltf",
                            .digest = std::string(64, '0'),
                            .size = 1,
                            .dependencies = {}};
}

// Work that reports its root and runs until a stop request when `block` is set.
// `running` counts the work calls that have not returned.
struct Probe {
  std::shared_ptr<std::atomic<int>> running = std::make_shared<std::atomic<int>>(0);
  std::shared_ptr<std::atomic<int>> stopped = std::make_shared<std::atomic<int>>(0);

  GameAssetStage::Work<StagedAssets> work(bool block) const {
    return [running = running, stopped = stopped, block](const StagedAssets &staged,
                                                         std::stop_token stop)
               -> nodetool::Result<StagedAssets> {
      ++*running;
      while (block && !stop.stop_requested()) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      if (stop.stop_requested()) {
        ++*stopped;
      }
      --*running;
      return staged;
    };
  }
};

struct Outcome {
  std::shared_ptr<std::optional<nodetool::Result<StagedAssets>>> result =
      std::make_shared<std::optional<nodetool::Result<StagedAssets>>>();
  std::shared_ptr<int> calls = std::make_shared<int>(0);
  GameAssetStage::Done<StagedAssets> sink() const {
    return [result = result, calls = calls](nodetool::Result<StagedAssets> value) {
      ++*calls;
      result->emplace(std::move(value));
    };
  }
};

} // namespace

class GameAssetStageTest final : public QObject {
  Q_OBJECT
private slots:
  void fileStageRootIsTheDocumentDirectory() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    QVERIFY(stage.root().isEmpty());
    stage.setLocation(dir.filePath("game.json"));
    QCOMPARE(stage.root(), QFileInfo(dir.filePath("game.json")).absolutePath());
    const auto before = stage.generation();
    stage.setLocation(QString{});
    QVERIFY(stage.root().isEmpty());
    QVERIFY(stage.generation() > before);
  }

  void loadDeliversTheRootAndGeneration() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    stage.setLocation(dir.filePath("game.json"));
    Probe probe;
    Outcome outcome;
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), outcome.sink());
    QVERIFY(stage.busy());
    // The completion never runs inside the call.
    QCOMPARE(*outcome.calls, 0);
    QTRY_COMPARE(*outcome.calls, 1);
    QVERIFY(outcome.result->value());
    QCOMPARE(outcome.result->value().value().root, stage.root());
    QCOMPARE(outcome.result->value().value().generation, stage.generation());
    QVERIFY(!stage.busy());
  }

  void unsavedDocumentWithAssetsFails() {
    FileGameAssetStage stage;
    Probe probe;
    Outcome withAssets;
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), withAssets.sink());
    QTRY_COMPARE(*withAssets.calls, 1);
    QVERIFY(!withAssets.result->value());
    QVERIFY(QString::fromStdString(withAssets.result->value().error().message)
                .contains("Save the document"));
    // The work never ran.
    QCOMPARE(probe.running->load(), 0);
    QCOMPARE(probe.stopped->load(), 0);

    // A document without assets loads without a root.
    Outcome empty;
    stage.load<StagedAssets>({}, probe.work(false), empty.sink());
    QTRY_COMPARE(*empty.calls, 1);
    QVERIFY(empty.result->value());
    QVERIFY(empty.result->value().value().root.isEmpty());
  }

  void documentSwitchDuringLoadLeavesNoRunningWork() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    stage.setLocation(dir.filePath("a.json"));
    Probe probe;
    Outcome first;
    stage.load<StagedAssets>({modelEntry()}, probe.work(true), first.sink());
    QTRY_COMPARE(probe.running->load(), 1);

    stage.setLocation(dir.filePath("other/b.json"));
    QVERIFY(!stage.busy());
    QTRY_COMPARE(probe.running->load(), 0);
    QCOMPARE(probe.stopped->load(), 1);

    // The new document loads on the same lane.
    Outcome second;
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), second.sink());
    QTRY_COMPARE(*second.calls, 1);
    QCOMPARE(second.result->value().value().root, stage.root());
    // The cancelled load never completes, also after its work returned.
    stage.waitForLane();
    QCoreApplication::processEvents();
    QCOMPARE(*first.calls, 0);
    QCOMPARE(probe.running->load(), 0);
  }

  void sameDirectoryDocumentSwitchKeepsTheLoad() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    stage.setLocation(dir.filePath("a.json"));
    const auto root = stage.root();
    Probe probe;
    Outcome first;
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), first.sink());
    const auto generation = stage.generation();
    // Another document in the same directory resolves assets the same way.
    stage.setLocation(dir.filePath("b.json"));
    QCOMPARE(stage.root(), root);
    QCOMPARE(stage.generation(), generation);
    QVERIFY(stage.busy());
    QTRY_COMPARE(*first.calls, 1);
    QCOMPARE(first.result->value().value().root, root);

    // A new load for the switched document replaces a running one.
    Outcome second;
    Outcome third;
    stage.load<StagedAssets>({modelEntry()}, probe.work(true), second.sink());
    QTRY_COMPARE(probe.running->load(), 1);
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), third.sink());
    QTRY_COMPARE(*third.calls, 1);
    stage.waitForLane();
    QCoreApplication::processEvents();
    QCOMPARE(*second.calls, 0);
    QCOMPARE(probe.stopped->load(), 1);
  }

  void newLoadCancelsThePreviousOne() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    stage.setLocation(dir.filePath("game.json"));
    Probe probe;
    Outcome first;
    Outcome second;
    stage.load<StagedAssets>({modelEntry()}, probe.work(true), first.sink());
    QTRY_COMPARE(probe.running->load(), 1);
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), second.sink());
    QTRY_COMPARE(*second.calls, 1);
    QCOMPARE(probe.stopped->load(), 1);
    stage.waitForLane();
    QCoreApplication::processEvents();
    QCOMPARE(*first.calls, 0);
  }

  void completionQueuedBeforeTheSwitchIsDropped() {
    QTemporaryDir dir;
    FileGameAssetStage stage;
    stage.setLocation(dir.filePath("game.json"));
    Probe probe;
    Outcome outcome;
    stage.load<StagedAssets>({modelEntry()}, probe.work(false), outcome.sink());
    // The work finishes while the UI event loop does not run, so its
    // completion is queued but not delivered.
    stage.waitForLane();
    stage.cancel();
    QTest::qWait(50);
    QCOMPARE(*outcome.calls, 0);
  }

  void destructionStopsRunningWork() {
    QTemporaryDir dir;
    Probe probe;
    Outcome outcome;
    {
      FileGameAssetStage stage;
      stage.setLocation(dir.filePath("game.json"));
      stage.load<StagedAssets>({modelEntry()}, probe.work(true), outcome.sink());
      QTRY_COMPARE(probe.running->load(), 1);
    }
    QTRY_COMPARE(probe.running->load(), 0);
    QCOMPARE(probe.stopped->load(), 1);
    QTest::qWait(50);
    QCOMPARE(*outcome.calls, 0);
  }

  void manifestKeepsImportSettings() {
    const Json document = {
        {"id", "game"},
        {"engine", "native-cpp-1"},
        {"schemaVersion", 4},
        {"dimension", "3d"},
        {"title", "Manifest"},
        {"initialSceneId", "scene"},
        {"assets",
         Json::array({{{"id", "hero"},
                       {"kind", "model"},
                       {"path", "models/hero.glb"},
                       {"digest", std::string(64, 'a')},
                       {"size", 12},
                       {"importSettings", {{"maxVertices", 7}}}},
                      {{"id", "skin"},
                       {"kind", "image"},
                       {"path", "skin.png"},
                       {"digest", std::string(64, 'b')},
                       {"size", 5}}})},
        {"scenes", Json::array({{{"id", "scene"}, {"entities", Json::array()}}})}};
    const auto manifest = assetManifestOf(validateDocumentTyped(document));
    QCOMPARE(manifest.size(), std::size_t{2});
    QCOMPARE(manifest[0].id, std::string("hero"));
    QCOMPARE(manifest[0].kind, std::string("model"));
    QCOMPARE(manifest[0].path, std::string("models/hero.glb"));
    QCOMPARE(manifest[0].size, std::size_t{12});
    QVERIFY(manifest[0].importSettings.has_value());
    QCOMPARE(manifest[0].importSettings->maxVertices, std::optional<std::size_t>{7});
    QCOMPARE(manifest[1].kind, std::string("image"));
    QCOMPARE(manifest[1].size, std::size_t{5});
    QVERIFY(!manifest[1].importSettings.has_value());
  }
};

QTEST_MAIN(GameAssetStageTest)
#include "GameAssetStageTest.moc"
