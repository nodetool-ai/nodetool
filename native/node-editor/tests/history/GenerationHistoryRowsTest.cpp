// GenerationHistory lists through nodetool_rows_fake (A2 of the node editor migration).
#include "run/GenerationHistory.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;

namespace {
QJsonObject workflow() {
  return {{"id", "workflow"},
          {"graph", QJsonObject{{"nodes", QJsonArray{QJsonObject{{"id", "node"}, {"type", "generator"}}}}, {"edges", QJsonArray{}}}}};
}
std::string imageRow(const char *id, const char *user = "one") {
  return QStringLiteral(R"({"id":"%1","user_id":"%2","workflow_id":"workflow","node_id":"node","job_id":"job","name":"%1.png","content_type":"image/png","created_at":"2026-11-05T00:00:00.000Z"})")
      .arg(id, user).toStdString();
}
} // namespace

class GenerationHistoryRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;

private slots:
  void init() {
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "one";
    grants.readRows = {rows::Kind::Asset};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
    server_.reset();
  }

  void mediaGenerationsLoadThroughRows() {
    server_->put(rows::Kind::Asset, "image", imageRow("image"));
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one");
    history.setWorkflow(workflow());
    history.selectNode("node");
    history.refresh();
    QTRY_VERIFY(!history.loading());
    QVERIFY2(history.error().isEmpty(), qPrintable(history.error()));
    QVERIFY(history.contains("node", "image"));
    QCOMPARE(history.outputs("node", "image")["output"].toObject()["type"].toString(), QString("image"));
  }

  void refusedDownloadUrlSkipsOnlyThatAsset() {
    server_->put(rows::Kind::Asset, "image", imageRow("image"));
    const auto text = [](const char *id, const char *url) {
      return QStringLiteral(R"({"id":"%1","user_id":"one","workflow_id":"workflow","node_id":"node","job_id":"job","name":"%1.txt","content_type":"text/plain","created_at":"2026-11-05T00:00:01.000Z","get_url":"%2"})")
          .arg(id, url).toStdString();
    };
    // Plain http on another origin is refused before a request; the private
    // storage host is refused by the egress policy.
    server_->put(rows::Kind::Asset, "plain", text("plain", "http://storage.example/plain.txt"));
    server_->put(rows::Kind::Asset, "private", text("private", "https://10.0.0.1/private.txt"));
    QStringList asked;
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one", [&asked](const QString &target, bool) {
      asked.append(target);
      nodetool::Completion<QByteArray> completion;
      auto op = completion.operation();
      completion.complete(nodetool::Error{nodetool::Errc::NotGranted, "private address", {}});
      return op;
    }, QUrl("https://api.example"));
    history.setWorkflow(workflow());
    history.selectNode("node");
    history.refresh();
    QTRY_VERIFY(!history.loading());
    QVERIFY2(history.error().isEmpty(), qPrintable(history.error()));
    QVERIFY(history.contains("node", "image"));
    QVERIFY(!history.contains("node", "plain"));
    QVERIFY(!history.contains("node", "private"));
    QCOMPARE(asked, QStringList{"https://10.0.0.1/private.txt"});
  }

  void foreignAccountRowFailsTheScopeCheck() {
    server_->put(rows::Kind::Asset, "image", imageRow("image", "other"));
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one");
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QTRY_VERIFY(!history.loading());
    QVERIFY(history.error().contains("scope"));
  }

  void readErrorIsReported() {
    server_->failNext(nodetool::Errc::Offline);
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one");
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QTRY_VERIFY(!history.loading());
    QVERIFY(!history.error().isEmpty());
  }

  void hostSwitchDuringAListReloads() {
    server_->put(rows::Kind::Asset, "image", imageRow("image"));
    server_->hold(true);
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one");
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QTRY_VERIFY(server_->reading());
    history.setRows(rows_, "one"); // a new host: the stale read is dropped and the list reloads
    server_->hold(false);
    QTRY_VERIFY(!history.loading());
    QVERIFY(history.contains("node", "image"));
    QCOMPARE(server_->reads(), std::size_t{2});
  }

  void refreshWithoutAHostWaitsQuietlyAndRunsOnArrival() {
    server_->put(rows::Kind::Asset, "image", imageRow("image"));
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QVERIFY(history.error().isEmpty());
    QCOMPARE(server_->reads(), std::size_t{0});
    history.setRows(rows_, "one");
    QTRY_VERIFY(history.contains("node", "image"));
    QVERIFY(history.error().isEmpty());
  }

  void queuedRefreshSurvivesRepeatedNullHosts() {
    server_->put(rows::Kind::Asset, "image", imageRow("image"));
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    history.setRows(nullptr, "one");
    history.setRows(nullptr, "one");
    history.setRows(rows_, "one");
    QTRY_VERIFY(history.contains("node", "image"));
  }

  void refreshOfflineFailsAtOnce() {
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setWorkflow(workflow());
    history.refresh();
    QVERIFY(!history.error().isEmpty());
    history.expectHost(true);
    history.refresh();
    QVERIFY(history.error().isEmpty());
    history.expectHost(false);
    QVERIFY(!history.error().isEmpty());
  }

  void hostFailureFailsAQueuedRefresh() {
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    history.failWaiting("Server connection failed: refused");
    QCOMPARE(history.error(), QString("Server connection failed: refused"));
    history.setRows(rows_, "one");
    QTest::qWait(50);
    QCOMPARE(server_->reads(), std::size_t{0});
  }

  void plainHttpOnAnotherOriginIsRefused() {
    server_->put(rows::Kind::Asset, "text",
                 QJsonDocument(QJsonObject{{"id", "text"}, {"user_id", "one"}, {"workflow_id", "workflow"}, {"node_id", "node"}, {"job_id", "job"}, {"name", "t.txt"}, {"content_type", "text/plain"}, {"created_at", "2026-11-05T00:00:00.000Z"}, {"get_url", "http://10.0.0.5/t.txt"}}).toJson().toStdString());
    int calls = 0;
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one", [&calls](const QString &, bool) {
      ++calls;
      nodetool::Completion<QByteArray> completion;
      auto op = completion.operation();
      completion.complete(QByteArray("hello"));
      return op;
    }, QUrl("http://127.0.0.1:7777"));
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QTRY_VERIFY(!history.loading());
    // The refused asset is skipped without a request, and the list still loads.
    QVERIFY2(history.error().isEmpty(), qPrintable(history.error()));
    QVERIFY(!history.contains("node", "text"));
    QCOMPARE(calls, 0);
  }

  void refreshWithoutAWorkflowAsksToConnect() {
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.refresh();
    QVERIFY(history.error().contains("Connect"));
  }

  void crossOriginTextDownloadsWithoutCredentials() {
    server_->put(rows::Kind::Asset, "text",
                 QJsonDocument(QJsonObject{{"id", "text"}, {"user_id", "one"}, {"workflow_id", "workflow"}, {"node_id", "node"}, {"job_id", "job"}, {"name", "t.txt"}, {"content_type", "text/plain"}, {"created_at", "2026-11-05T00:00:00.000Z"}, {"get_url", "https://storage.example/t.txt?sig=1"}}).toJson().toStdString());
    QList<QPair<QString, bool>> targets;
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one", [&targets](const QString &target, bool external) {
      targets.append({target, external});
      nodetool::Completion<QByteArray> completion;
      auto op = completion.operation();
      completion.complete(QByteArray("hello"));
      return op;
    }, QUrl("https://api.example"));
    history.setWorkflow(workflow());
    history.expectHost(true);
    history.refresh();
    QTRY_VERIFY(!history.loading());
    QVERIFY2(history.error().isEmpty(), qPrintable(history.error()));
    QCOMPARE(targets.size(), 1);
    QCOMPARE(targets.first().first, QString("https://storage.example/t.txt?sig=1"));
    QVERIFY(targets.first().second);
    QCOMPARE(history.outputs("node", "text")["output"].toString(), QString("hello"));
  }
};

QTEST_GUILESS_MAIN(GenerationHistoryRowsTest)
#include "GenerationHistoryRowsTest.moc"
