// AssetPickerController over nodetool_rows_fake (A2 of the node editor migration).
#include "host/RowJson.h"
#include "properties/AssetPickerController.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

using namespace nodetool::node_editor;
namespace rows = nodetool::rows;

namespace {
std::string assetRow(const char *id, const char *type) {
  return QStringLiteral(R"({"id":"%1","user_id":"u1","name":"%1","content_type":"%2","created_at":"2026-01-01T00:00:00Z","thumb_url":"/api/thumb/%1"})")
      .arg(id, type).toStdString();
}
} // namespace

class AssetPickerRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;
  QStringList procedures_;

  AssetPickerController::Query query(QJsonValue reply) {
    return [this, reply](const QString &procedure, const QJsonValue &) {
      procedures_.append(procedure);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(reply);
      return op;
    };
  }

private slots:
  void init() {
    procedures_.clear();
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Asset};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    server_->put(rows::Kind::Asset, "img", assetRow("img", "image/png"));
    server_->put(rows::Kind::Asset, "clip", assetRow("clip", "video/mp4"));
    server_->put(rows::Kind::Asset, "dir", assetRow("dir", "folder"));
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  void browsingListsThroughRowsAndFiltersByKind() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    picker.search("k", "image", {});
    QTRY_COMPARE(listed.size(), 1);
    const auto items = listed.first().at(1).toList();
    QCOMPARE(items.size(), 1);
    QCOMPARE(items.first().toMap()["id"].toString(), QString("img"));
    QVERIFY(procedures_.isEmpty());
  }

  void textSearchGoesToAssetsSearch() {
    AssetPickerController picker;
    const QJsonObject reply{{"assets", QJsonArray{QJsonObject{{"id", "found"}, {"content_type", "image/png"}}}}, {"next_cursor", "c2"}};
    picker.setRows(rows_, query(reply), QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    picker.search("k", "image", "cat");
    QTRY_COMPARE(listed.size(), 1);
    QCOMPARE(procedures_, QStringList{"assets.search"});
    QCOMPARE(listed.first().at(2).toString(), QString("c2"));
    QCOMPARE(listed.first().at(1).toList().first().toMap()["id"].toString(), QString("found"));
  }

  // Browsing any asset searches the whole library: an unfiltered list is the
  // home folder only, and nested assets would be out of reach.
  void browsingAnyAssetSearchesTheLibrary() {
    AssetPickerController picker;
    const QJsonObject reply{{"assets", QJsonArray{QJsonObject{{"id", "nested"}, {"content_type", "text/plain"}}}}};
    picker.setRows(rows_, query(reply), QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    picker.search("k", "document", {});
    QTRY_COMPARE(listed.size(), 1);
    QCOMPARE(procedures_, QStringList{"assets.search"});
    QCOMPARE(listed.first().at(1).toList().first().toMap()["id"].toString(), QString("nested"));
  }

  // A backend without assets.search still browses through the list.
  void browsingFallsBackToTheList() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    picker.search("k", "asset", {});
    QTRY_COMPARE(listed.size(), 1);
    QCOMPARE(listed.first().at(1).toList().size(), 2);
  }

  void describeReadsTheRowAndResolvesTheThumbnail() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy described(&picker, &AssetPickerController::described);
    picker.describe("k", "img");
    QTRY_COMPARE(described.size(), 1);
    QCOMPARE(described.first().at(1).toMap()["thumb_url"].toString(), QString("https://example.test/api/thumb/img"));
  }

  void readFailureIsReported() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy failed(&picker, &AssetPickerController::failed);
    server_->failNext(nodetool::Errc::Offline);
    picker.search("k", "asset", {});
    QTRY_COMPARE(failed.size(), 1);
  }

  void cancelDropsTheReply() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    server_->hold(true);
    picker.search("k", "asset", {});
    QTRY_VERIFY(server_->reading());
    picker.cancel("k");
    server_->hold(false);
    QTest::qWait(50);
    QCOMPARE(listed.size(), 0);
  }

  void clearedRunsBeforeQueuedSearches() {
    AssetPickerController picker;
    QStringList order;
    // A cleared() handler closes the "gone" edit, so its queued search must not run.
    connect(&picker, &AssetPickerController::cleared, &picker, [&] { order.append("cleared"); picker.cancel("gone"); });
    connect(&picker, &AssetPickerController::listed, &picker, [&](const QString &key) { order.append("listed:" + key); });
    picker.expectHost(true);
    picker.search("gone", "image", {});
    picker.search("k", "image", {});
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QTRY_COMPARE(order.size(), 2);
    QCOMPARE(order, (QStringList{"cleared", "listed:k"}));
  }

  void searchAndDescribeWithoutAHostRunOnArrival() {
    AssetPickerController picker;
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    QSignalSpy described(&picker, &AssetPickerController::described);
    QSignalSpy failed(&picker, &AssetPickerController::failed);
    picker.expectHost(true);
    picker.search("list", "image", {});
    picker.describe("one", "img");
    QCOMPARE(failed.size(), 0);
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QTRY_COMPARE(listed.size(), 1);
    QTRY_COMPARE(described.size(), 1);
    QCOMPARE(described.first().at(1).toMap()["id"].toString(), QString("img"));
    QCOMPARE(failed.size(), 0);
  }

  void searchAndDescribeOfflineFailAtOnce() {
    AssetPickerController picker;
    QSignalSpy failed(&picker, &AssetPickerController::failed);
    picker.search("list", "image", {});
    picker.describe("one", "img");
    QCOMPARE(failed.size(), 2);
    picker.expectHost(true);
    picker.search("later", "image", {});
    QCOMPARE(failed.size(), 2);
    picker.expectHost(false);
    QCOMPARE(failed.size(), 3);
  }

  void uploadWithoutAServerClientFails() {
    AssetPickerController picker;
    picker.setRows(rows_, query({}), QUrl("https://example.test"));
    QSignalSpy failed(&picker, &AssetPickerController::failed);
    picker.upload("k", "image", QUrl::fromLocalFile("/tmp/none.png"));
    QCOMPARE(failed.size(), 1);
  }

  void searchContinuesPastFilteredEmptyPage() {
    QStringList cursors;
    AssetPickerController picker;
    picker.setRows(rows_, [&cursors](const QString &, const QJsonValue &input) {
      const auto cursor = input.toObject().value("cursor").toString();
      cursors.append(cursor);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      if (cursor.isEmpty()) {
        // Only a folder on page 1: local filtering for "document" removes every entry.
        completion.complete(QJsonValue(QJsonObject{
            {"assets", QJsonArray{QJsonObject{{"id", "dir-1"}, {"name", "Folder"}, {"content_type", "folder"}}}},
            {"next_cursor", "c2"}
        }));
      } else {
        completion.complete(QJsonValue(QJsonObject{
            {"assets", QJsonArray{QJsonObject{{"id", "doc-1"}, {"name", "Guide.pdf"}, {"content_type", "application/pdf"}}}},
            {"next_cursor", "c3"}
        }));
      }
      return op;
    }, QUrl("https://example.test"));
    QSignalSpy listed(&picker, &AssetPickerController::listed);
    picker.search("k", "document", {});
    QTRY_COMPARE(listed.size(), 1);
    QCOMPARE(cursors, (QStringList{"", "c2"}));
    const auto items = listed.first().at(1).toList();
    QCOMPARE(items.size(), 1);
    QCOMPARE(items.first().toMap()["id"].toString(), QString("doc-1"));
    QCOMPARE(listed.first().at(2).toString(), QString("c3"));
  }
};

QTEST_GUILESS_MAIN(AssetPickerRowsTest)
#include "AssetPickerRowsTest.moc"
