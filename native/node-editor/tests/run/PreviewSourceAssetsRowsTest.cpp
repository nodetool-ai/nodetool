// PreviewSourceAssets over nodetool_rows_fake (A2 of the node editor migration).
#include "../../src/run/PreviewSourceAssets.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QJsonObject>
#include <QSignalSpy>
#include <QTest>

using nodetool::node_editor::PreviewSourceAssets;
namespace rows = nodetool::rows;

class PreviewSourceAssetsRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;

  void open() {
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Asset};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
  }
  void put(const char *id, const char *node, const char *job, const char *created) {
    server_->put(rows::Kind::Asset, id,
                 QStringLiteral(R"({"id":"%1","user_id":"u1","name":"%1.png","content_type":"image/png","created_at":"%2","workflow_id":"wf","node_id":"%3","job_id":"%4"})")
                     .arg(id, created, node, job).toStdString());
  }

private slots:
  void cleanup() {
    if (rows_) { (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }
    rows_.reset();
    server_.reset();
  }

  void readsTheLastJobThroughRows() {
    open();
    put("old", "src", "job-1", "2026-01-01T00:00:00Z");
    put("new", "src", "job-2", "2026-01-02T00:00:00Z");
    put("other", "elsewhere", "job-3", "2026-01-03T00:00:00Z");
    PreviewSourceAssets assets;
    assets.setRows(rows_);
    assets.request("wf", {{"preview", {"src", "output"}}});
    QTRY_VERIFY(assets.values().contains("preview"));
    QCOMPARE(assets.values().value("preview").toObject()["uri"].toString(), "asset://new");
    QCOMPARE(server_->reads(), std::size_t{1});
    assets.request("wf", {{"preview", {"src", "output"}}});
    QTest::qWait(20);
    QCOMPARE(server_->reads(), std::size_t{1}); // once per workflow and source
  }

  void staleReplyAfterWorkflowChangeIsDropped() {
    open();
    put("a", "src", "job-1", "2026-01-01T00:00:00Z");
    server_->hold(true);
    PreviewSourceAssets assets;
    assets.setRows(rows_);
    assets.request("wf", {{"preview", {"src", "output"}}});
    QTRY_VERIFY(server_->reading());
    assets.request("other-wf", {});
    server_->hold(false);
    QTest::qWait(50);
    QVERIFY(assets.values().isEmpty());
  }

  void failedReadLeavesNoValue() {
    open();
    put("a", "src", "job-1", "2026-01-01T00:00:00Z");
    server_->failNext(nodetool::Errc::Offline);
    PreviewSourceAssets assets;
    assets.setRows(rows_);
    assets.request("wf", {{"preview", {"src", "output"}}});
    QTRY_COMPARE(server_->reads(), std::size_t{1});
    QTest::qWait(20);
    QVERIFY(assets.values().isEmpty());
  }

  void destroyedWithAReadInFlight() {
    open();
    put("a", "src", "job-1", "2026-01-01T00:00:00Z");
    server_->hold(true);
    {
      PreviewSourceAssets assets;
      assets.setRows(rows_);
      assets.request("wf", {{"preview", {"src", "output"}}});
      QTRY_VERIFY(server_->reading());
    }
    server_->hold(false);
    QTest::qWait(20);
  }
};

QTEST_GUILESS_MAIN(PreviewSourceAssetsRowsTest)
#include "PreviewSourceAssetsRowsTest.moc"
