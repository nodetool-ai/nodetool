// DocumentPickerController over nodetool_rows_fake (A2 of the node editor migration).
#include "properties/DocumentPickerController.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;

class DocumentPickerRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;

private slots:
  void init() {
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Script, rows::Kind::Storyboard, rows::Kind::ImageDocument, rows::Kind::Timeline};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  void listsEachKindThroughRows() {
    server_->put(rows::Kind::Script, "s1", R"({"id":"s1","title":"Pilot"})");
    server_->put(rows::Kind::ImageDocument, "i1", R"({"id":"i1","name":"Poster"})");
    DocumentPickerController picker;
    picker.setRows(rows_, QUrl("https://example.test"));
    QSignalSpy listed(&picker, &DocumentPickerController::listed);
    picker.load("a", "script");
    picker.load("b", "sketch");
    QTRY_COMPARE(listed.size(), 2);
    QHash<QString, QString> ids;
    for (const auto &args : listed) { ids.insert(args.at(0).toString(), args.at(1).toList().first().toMap()["id"].toString()); }
    QCOMPARE(ids.value("a"), QString("s1"));
    QCOMPARE(ids.value("b"), QString("i1"));
    QCOMPARE(picker.targetUrl("script", "s1"), QUrl("https://example.test/studio/script/s1"));
  }

  void rowWithoutIdFails() {
    server_->put(rows::Kind::Timeline, "t1", R"({"name":"no id"})");
    DocumentPickerController picker;
    picker.setRows(rows_, QUrl("https://example.test"));
    QSignalSpy failed(&picker, &DocumentPickerController::failed);
    picker.load("k", "timeline");
    QTRY_COMPARE(failed.size(), 1);
  }

  void readErrorAndUnsupportedKindFail() {
    DocumentPickerController picker;
    picker.setRows(rows_, QUrl("https://example.test"));
    QSignalSpy failed(&picker, &DocumentPickerController::failed);
    picker.load("k", "workflow");
    QCOMPARE(failed.size(), 1);
    server_->failNext(nodetool::Errc::Offline);
    picker.load("k", "storyboard");
    QTRY_COMPARE(failed.size(), 2);
  }

  void loadWithoutAHostRunsOnArrival() {
    server_->put(rows::Kind::Script, "s1", R"({"id":"s1"})");
    DocumentPickerController picker;
    QSignalSpy listed(&picker, &DocumentPickerController::listed);
    QSignalSpy failed(&picker, &DocumentPickerController::failed);
    picker.expectHost(true);
    picker.load("k", "script");
    QCOMPARE(failed.size(), 0);
    picker.setRows(rows_, QUrl("https://example.test"));
    QTRY_COMPARE(listed.size(), 1);
    QCOMPARE(listed.first().at(0).toString(), QString("k"));
    QCOMPARE(failed.size(), 0);
  }

  void loadOfflineFailsAtOnce() {
    DocumentPickerController picker;
    QSignalSpy failed(&picker, &DocumentPickerController::failed);
    picker.load("k", "script");
    QCOMPARE(failed.size(), 1);
    picker.expectHost(true);
    picker.load("k", "script");
    QCOMPARE(failed.size(), 1);
    picker.expectHost(false);
    QCOMPARE(failed.size(), 2);
  }

  void clearedRunsBeforeQueuedLoads() {
    server_->put(rows::Kind::Script, "s1", R"({"id":"s1"})");
    DocumentPickerController picker;
    QStringList order;
    // A cleared() handler closes the "gone" edit, so its queued load must not run.
    connect(&picker, &DocumentPickerController::cleared, &picker, [&] { order.append("cleared"); picker.cancel("gone"); });
    connect(&picker, &DocumentPickerController::listed, &picker, [&](const QString &key) { order.append("listed:" + key); });
    picker.expectHost(true);
    picker.load("gone", "script");
    picker.load("k", "script");
    picker.setRows(rows_, QUrl("https://example.test"));
    QTRY_COMPARE(order.size(), 2);
    QCOMPARE(order, (QStringList{"cleared", "listed:k"}));
  }

  void hostChangeDropsAPendingList() {
    server_->put(rows::Kind::Script, "s1", R"({"id":"s1"})");
    DocumentPickerController picker;
    picker.setRows(rows_, QUrl("https://example.test"));
    QSignalSpy listed(&picker, &DocumentPickerController::listed);
    server_->hold(true);
    picker.load("k", "script");
    QTRY_VERIFY(server_->reading());
    picker.setRows(nullptr, {});
    server_->hold(false);
    QTest::qWait(50);
    QCOMPARE(listed.size(), 0);
  }
};

QTEST_GUILESS_MAIN(DocumentPickerRowsTest)
#include "DocumentPickerRowsTest.moc"
