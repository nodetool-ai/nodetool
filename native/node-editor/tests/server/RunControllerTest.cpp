// RunController on the scripted run backend (runs::fake): tracking under the
// client job ID, lifecycle, link state, and a stop that returns at once.
#include "run/RunController.h"
#include <nodetool/runs/fake.h>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>
#include <chrono>
#include <condition_variable>
#include <mutex>
using namespace nodetool::node_editor;
namespace runs = nodetool::runs;
namespace {
runs::RunRequest request() {
  runs::RunRequest request;
  request.workflowId = "w1";
  request.graph = runs::bytesOf(R"({"name":"Flow","graph":{"nodes":[{"id":"n1","type":"x.Node","data":{}}],"edges":[]}})");
  return request;
}
QString jobId(char c) { return QString(32, QLatin1Char(c)); }
struct Fixture {
  std::shared_ptr<runs::fake::RunServer> server = std::make_shared<runs::fake::RunServer>();
  RunController controller;
  Fixture() {
    runs::fake::FakeOptions options;
    options.server = server;
    controller.setServer(std::shared_ptr<runs::Runs>(runs::fake::make(std::move(options))));
  }
};
} // namespace

class RunControllerTest final : public QObject {
  Q_OBJECT
private slots:
  void tracksTheRunUnderTheClientJobId() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    QSignalSpy messages(&f.controller, &RunController::runMessage);
    const auto id = jobId('a');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "starting"});
    QVERIFY(f.controller.runs().contains(id));
    QVERIFY(!f.controller.inProcess(id));
    QTRY_COMPARE(f.server->jobs().size(), std::size_t(1));
    QCOMPARE(QString::fromStdString(f.server->jobs().front()), id);
    f.server->emit(id.toStdString(), R"({"type":"job_update","job_id":")" + id.toStdString() + R"(","status":"running","job_seq":1})");
    QTRY_COMPARE(messages.count(), 1);
    const auto first = messages.first().at(1).toJsonObject();
    QCOMPARE(f.controller.track(first), RunController::Track::Lifecycle);
    QCOMPARE(f.controller.runs().value(id).status, QString("running"));
    // A replayed frame changes nothing.
    QCOMPARE(f.controller.track(first), RunController::Track::Duplicate);
    const QJsonObject done{{"type", "job_update"}, {"job_id", id}, {"status", "completed"}, {"job_seq", 2}};
    QCOMPARE(f.controller.track(done), RunController::Track::Lifecycle);
    QVERIFY(f.controller.runs().value(id).terminal);
    const QJsonObject late{{"type", "job_update"}, {"job_id", id}, {"status", "running"}, {"job_seq", 3}};
    QCOMPARE(f.controller.track(late), RunController::Track::Late);
  }

  // A prediction stamped with a job ID still reaches the shared panel's signal.
  void jobPredictionReachesServerMessage() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    QSignalSpy server(&f.controller, &RunController::serverMessage);
    QSignalSpy run(&f.controller, &RunController::runMessage);
    const auto id = jobId('p');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "starting"});
    QTRY_COMPARE(f.server->jobs().size(), std::size_t(1));
    f.server->emit(id.toStdString(), R"({"type":"prediction","id":"pr1","status":"booting","job_id":")" + id.toStdString() + R"("})");
    QTRY_COMPARE(server.count(), 1);
    QCOMPARE(server.first().at(0).toJsonObject().value("id").toString(), QString("pr1"));
    QTRY_COMPARE(run.count(), 1);
  }

  void lostRunSettlesAsFailed() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    const auto id = jobId('b');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "running"});
    const QJsonObject lost{{"type", "job_resumed"}, {"job_id", id}, {"status", "unknown"}};
    QCOMPARE(f.controller.track(lost), RunController::Track::Lost);
    QCOMPARE(f.controller.runs().value(id).status, QString("failed"));
    QVERIFY(f.controller.runs().value(id).terminal);
  }

  void stopReturnsAtOnceAndCancels() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    const auto id = jobId('c');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "running"});
    QTRY_COMPARE(f.server->jobs().size(), std::size_t(1));
    const auto begin = std::chrono::steady_clock::now();
    QVERIFY(f.controller.stop(id));
    const auto took = std::chrono::steady_clock::now() - begin;
    qInfo("server stop returned in %lld us", static_cast<long long>(std::chrono::duration_cast<std::chrono::microseconds>(took).count()));
    QVERIFY2(took < std::chrono::milliseconds(20), "stop must return within 20 ms");
    QTRY_COMPARE(f.server->cancelled().size(), std::size_t(1));
    QVERIFY(!f.controller.stop(jobId('d')));
  }

  // T10: a stop of an in-process run returns within 20 ms, and the run then
  // settles as cancelled. The run is a 600 s offline synth render.
  void localStopReturnsAtOnceAndCancels() {
    QVERIFY2(QFileInfo::exists(GUEST_BUNDLE), "Build the guest bundle with node native/graph-runner/guest/build.mjs");
    QTemporaryDir workspaces, assets;
    QVERIFY(workspaces.isValid() && assets.isValid());
    qputenv("NODETOOL_WORKSPACES_DIR", QFile::encodeName(workspaces.path()));
    qputenv("ASSET_FOLDER", QFile::encodeName(assets.path()));
    qputenv("NODETOOL_LOCAL_RUNNER", "1");
    RunController::setGuestBundlePath(GUEST_BUNDLE);
    {
      RunController controller;
      QTRY_VERIFY_WITH_TIMEOUT(controller.localReady(), 60000);
      QFile example(QStringLiteral(EXAMPLES_DIR "/render-synth.json"));
      QVERIFY(example.open(QIODevice::ReadOnly));
      auto doc = QJsonDocument::fromJson(example.readAll()).object();
      auto graph = doc["graph"].toObject();
      auto nodes = graph["nodes"].toArray();
      for (qsizetype i = 0; i < nodes.size(); ++i) {
        auto node = nodes[i].toObject();
        if (node["id"] != "out") { continue; }
        node["data"] = QJsonObject{{"duration", 600}};
        nodes[i] = node;
      }
      graph["nodes"] = nodes;
      doc["graph"] = graph;
      const auto workflow = QJsonDocument(doc).toJson(QJsonDocument::Compact);
      QVERIFY(controller.admitsLocally(workflow, {}));
      runs::RunRequest local;
      local.workflowId = doc["id"].toString().toStdString();
      local.graph = runs::bytesOf(workflow.toStdString());
      connect(&controller, &RunController::runMessage, &controller, [&controller](const QString &, const QJsonObject &message, bool) {
        controller.track(message);
      });
      const auto id = jobId('9');
      controller.start(id, true, std::move(local), RunController::TrackedRun{.workflowId = doc["id"].toString(), .status = "starting"});
      QVERIFY(controller.inProcess(id));
      QTRY_COMPARE_WITH_TIMEOUT(controller.runs().value(id).status, QString("running"), 10000);
      const auto begin = std::chrono::steady_clock::now();
      QVERIFY(controller.stop(id));
      const auto took = std::chrono::steady_clock::now() - begin;
      qInfo("local stop returned in %lld us", static_cast<long long>(std::chrono::duration_cast<std::chrono::microseconds>(took).count()));
      QVERIFY2(took < std::chrono::milliseconds(20), "stop must return within 20 ms");
      const auto stopped = std::chrono::steady_clock::now();
      QTRY_COMPARE_WITH_TIMEOUT(controller.runs().value(id).status, QString("cancelled"), 3000);
      qInfo("local run cancelled %lld ms after stop", static_cast<long long>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - stopped).count()));
    }
    QCOMPARE(RunController::finishLocalRunJobs(std::chrono::steady_clock::now() + std::chrono::seconds(2)), std::size_t(0));
    qputenv("NODETOOL_LOCAL_RUNNER", "0");
  }

  void droppedLinkMarksServerRunsUncertain() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    QSignalSpy retries(&f.controller, &RunController::retryScheduled);
    const auto id = jobId('e');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "running"});
    QTRY_COMPARE(f.server->jobs().size(), std::size_t(1));
    f.server->dropLink();
    QTRY_VERIFY(!f.controller.serverReady());
    QCOMPARE(f.controller.link(), runs::LinkState::Reconnecting);
    QCOMPARE(f.controller.attempt(), 1);
    QCOMPARE(retries.count(), 1);
    QVERIFY(f.controller.runs().value(id).uncertain);
    f.server->restoreLink();
    QTRY_VERIFY(f.controller.serverReady());
    f.controller.setServer(nullptr);
    QVERIFY(f.controller.runs().isEmpty());
  }

  void failedStartReportsTheJob() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    QSignalSpy failed(&f.controller, &RunController::startFailed);
    f.server->failNextStart(nodetool::Errc::Offline);
    f.controller.start(jobId('f'), false, request(), RunController::TrackedRun{.workflowId = "w1"});
    QTRY_COMPARE(failed.count(), 1);
    QCOMPARE(failed.first().at(0).toString(), jobId('f'));
    // The backend never sent it: the run settles, so it blocks no later run.
    const auto run = f.controller.runs().value(jobId('f'));
    QVERIFY(run.terminal);
    QVERIFY(!run.uncertain);
    QCOMPARE(run.status, QString("failed"));
  }

  // A start() still on the old backend's lane reports nothing after a host change.
  void replacedServerDropsItsStart() {
    auto lane = std::make_shared<nodetool::Lane>(1);
    std::mutex gate;
    std::condition_variable cv;
    bool release = false;
    auto blocker = lane->submit<void>(nodetool::Priority::Interactive, [&](std::stop_token) -> nodetool::Result<void> {
      std::unique_lock lock(gate);
      cv.wait(lock, [&] { return release; });
      return {};
    });
    auto server = std::make_shared<runs::fake::RunServer>();
    RunController controller;
    runs::fake::FakeOptions options;
    options.server = server;
    options.work = lane;
    controller.setServer(std::shared_ptr<runs::Runs>(runs::fake::make(std::move(options))));
    QSignalSpy failed(&controller, &RunController::startFailed);
    controller.start(jobId('g'), false, request(), RunController::TrackedRun{.workflowId = "w1"});
    runs::fake::FakeOptions next;
    next.server = std::make_shared<runs::fake::RunServer>();
    controller.setServer(std::shared_ptr<runs::Runs>(runs::fake::make(std::move(next))));
    {
      std::lock_guard lock(gate);
      release = true;
    }
    cv.notify_all();
    (void)std::move(blocker).wait();
    (void)lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
    QTest::qWait(50);
    QCOMPARE(failed.count(), 0);
  }

  // Each host keeps its own jitter draws: one made before setServer stays, a
  // retired host's late draw does not reach the next host.
  void jitterBelongsToItsHost() {
    RunController controller;
    auto base = controller.policy();
    base.jitter = [] { return 0.9; };
    controller.setPolicy(base);
    auto first = controller.policy();
    (void)first.jitter();
    auto server = std::make_shared<runs::fake::RunServer>();
    runs::fake::FakeOptions options;
    options.server = server;
    controller.setServer(std::shared_ptr<runs::Runs>(runs::fake::make(std::move(options))));
    QTRY_VERIFY(controller.serverReady());
    QSignalSpy retries(&controller, &RunController::retryScheduled);
    server->dropLink();
    QTRY_COMPARE(retries.count(), 1);
    QCOMPARE(retries.first().at(1).toInt(), base.delayMs(0, 0.9));
    server->restoreLink();
    QTRY_VERIFY(controller.serverReady());
    auto second = controller.policy();
    Q_UNUSED(second);
    auto nextServer = std::make_shared<runs::fake::RunServer>();
    runs::fake::FakeOptions next;
    next.server = nextServer;
    controller.setServer(std::shared_ptr<runs::Runs>(runs::fake::make(std::move(next))));
    QTRY_VERIFY(controller.serverReady());
    (void)first.jitter();
    retries.clear();
    nextServer->dropLink();
    QTRY_COMPARE(retries.count(), 1);
    QCOMPARE(retries.first().at(1).toInt(), base.delayMs(0, 0.5));
  }

  void recognizesPythonNodeTypesAndFiltersGraphForCanRun() {
    QVERIFY(RunController::isPythonNodeType(QStringLiteral("huggingface.text.Generate")));
    QVERIFY(RunController::isPythonNodeType(QStringLiteral("nodetool.nodes.huggingface.vision.Upscale")));
    QVERIFY(RunController::isPythonNodeType(QStringLiteral("mlx.Generate")));
    QVERIFY(RunController::isPythonNodeType(QStringLiteral("nodetool.nodes.mlx.Video")));
    QVERIFY(!RunController::isPythonNodeType(QStringLiteral("nodetool.input.StringInput")));
    QVERIFY(!RunController::isPythonNodeType(QStringLiteral("comfy.LoadCheckpoint")));
    QVERIFY(!RunController::isPythonNodeType(QStringLiteral("huggingface_extra.Fake")));
    QVERIFY(!RunController::isPythonNodeType(QStringLiteral("x.Node")));
    QVERIFY(!RunController::isPythonNodeType(QString()));

    const QByteArray mixedGraph = R"({
      "nodes": [
        {"id": "in1", "type": "nodetool.input.StringInput", "data": {}},
        {"id": "py1", "type": "huggingface.text.Generate", "data": {}},
        {"id": "out1", "type": "nodetool.output.StringOutput", "data": {}}
      ],
      "edges": [
        {"id": "e1", "source": "in1", "target": "py1"},
        {"id": "e2", "source": "py1", "target": "out1"},
        {"id": "e3", "source": "in1", "target": "out1"}
      ]
    })";
    bool hadPython = false;
    const QByteArray filtered = RunController::stripPythonNodesForLocalCheck(mixedGraph, &hadPython);
    QVERIFY(hadPython);
    const QJsonObject filteredObj = QJsonDocument::fromJson(filtered).object();
    QCOMPARE(filteredObj.value(QStringLiteral("nodes")).toArray().size(), 2);
    QCOMPARE(filteredObj.value(QStringLiteral("edges")).toArray().size(), 1);
    QCOMPARE(filteredObj.value(QStringLiteral("edges")).toArray().first().toObject().value(QStringLiteral("id")).toString(),
             QStringLiteral("e3"));

    const QByteArray pureTsGraph = R"({"nodes":[{"id":"n1","type":"x.Node","data":{}}],"edges":[]})";
    bool tsHadPython = true;
    (void)RunController::stripPythonNodesForLocalCheck(pureTsGraph, &tsHadPython);
    QVERIFY(!tsHadPython);
  }

  void admitsLocalGraphsWithPythonNodesWhenBridgeInstalled() {
    if (!QFileInfo::exists(GUEST_BUNDLE)) {
      QSKIP("Guest bundle not built");
    }
    QTemporaryDir workspaces, assets;
    QVERIFY(workspaces.isValid() && assets.isValid());
    qputenv("NODETOOL_WORKSPACES_DIR", QFile::encodeName(workspaces.path()));
    qputenv("ASSET_FOLDER", QFile::encodeName(assets.path()));
    qputenv("NODETOOL_LOCAL_RUNNER", "1");
    RunController::setGuestBundlePath(GUEST_BUNDLE);
    {
      RunController controller;
      QTRY_VERIFY_WITH_TIMEOUT(controller.localReady(), 60000);

      const QByteArray pythonWorkflow = R"({
        "id": "wf-py-1",
        "name": "Python Local Workflow",
        "graph": {
          "nodes": [
            {"id": "py1", "type": "huggingface.text.Generate", "data": {}}
          ],
          "edges": []
        }
      })";
      QVERIFY(controller.runnerSupports(pythonWorkflow));
      QVERIFY(controller.admitsLocally(pythonWorkflow, {}));

      const QByteArray unknownWorkflow = R"({
        "id": "wf-unknown-1",
        "name": "Unsupported Workflow",
        "graph": {
          "nodes": [
            {"id": "py1", "type": "huggingface.text.Generate", "data": {}},
            {"id": "bad1", "type": "x.UnsupportedServerNode", "data": {}}
          ],
          "edges": []
        }
      })";
      QVERIFY(!controller.runnerSupports(unknownWorkflow));
      QVERIFY(!controller.admitsLocally(unknownWorkflow, {}));
    }
    QCOMPARE(RunController::finishLocalRunJobs(std::chrono::steady_clock::now() + std::chrono::seconds(2)), std::size_t(0));
    qputenv("NODETOOL_LOCAL_RUNNER", "0");
  }
};
QTEST_GUILESS_MAIN(RunControllerTest)
#include "RunControllerTest.moc"
