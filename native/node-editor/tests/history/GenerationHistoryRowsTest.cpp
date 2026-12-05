// GenerationHistory lists through nodetool_rows_fake (A2 of the node editor migration).
#include "run/GenerationHistory.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QJsonArray>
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

  void foreignAccountRowFailsTheScopeCheck() {
    server_->put(rows::Kind::Asset, "image", imageRow("image", "other"));
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setRows(rows_, "one");
    history.setWorkflow(workflow());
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
    history.refresh();
    QTRY_VERIFY(server_->reading());
    history.setRows(rows_, "one"); // a new host: the stale read is dropped and the list reloads
    server_->hold(false);
    QTRY_VERIFY(!history.loading());
    QVERIFY(history.contains("node", "image"));
    QCOMPARE(server_->reads(), std::size_t{2});
  }

  void noHostAndNoServerAsksToConnect() {
    ExecutionGenerationStore store;
    GenerationHistory history(&store);
    history.setWorkflow(workflow());
    history.refresh();
    QVERIFY(history.error().contains("Connect"));
  }
};

QTEST_GUILESS_MAIN(GenerationHistoryRowsTest)
#include "GenerationHistoryRowsTest.moc"
