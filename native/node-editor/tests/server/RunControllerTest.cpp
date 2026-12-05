// RunController on the scripted run backend (runs::fake): tracking under the
// client job ID, lifecycle, link state, and a stop that returns at once.
#include "run/RunController.h"
#include <nodetool/runs/fake.h>
#include <QSignalSpy>
#include <QtTest>
#include <chrono>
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
    QVERIFY2(took < std::chrono::milliseconds(20), "stop must return within 20 ms");
    QTRY_COMPARE(f.server->cancelled().size(), std::size_t(1));
    QVERIFY(!f.controller.stop(jobId('d')));
  }

  void droppedLinkMarksServerRunsUncertain() {
    Fixture f;
    QTRY_VERIFY(f.controller.serverReady());
    QSignalSpy retries(&f.controller, &RunController::retryScheduled);
    const auto id = jobId('e');
    f.controller.start(id, false, request(), RunController::TrackedRun{.workflowId = "w1", .status = "running"});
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
  }
};
QTEST_GUILESS_MAIN(RunControllerTest)
#include "RunControllerTest.moc"
