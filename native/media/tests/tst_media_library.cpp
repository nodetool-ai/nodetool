// AssetLibrary over nodetool_rows_fake and an injected call.
#include "AssetLibrary.h"

#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QtTest>

using nodetool::media::AssetLibrary;
namespace rows = nodetool::rows;

class AssetLibraryRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;
  QList<QPair<QByteArray, QString>> calls_;
  nodetool::Result<QJsonValue> reply_ = QJsonValue(QJsonObject{});

  AssetLibrary::Call call() {
    return [this](const QByteArray &method, const QString &name, const QJsonObject &) {
      calls_.append({method, name});
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(reply_);
      return op;
    };
  }
  void put(const char *id, const char *type, const char *created) {
    server_->put(rows::Kind::Asset, id,
                 QStringLiteral(R"({"id":"%1","user_id":"u1","parent_id":"u1","name":"%1","content_type":"%2","created_at":"%3"})")
                     .arg(id, type, created).toStdString());
  }

private slots:
  void init() {
    calls_.clear();
    reply_ = QJsonValue(QJsonObject{});
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Asset};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    put("old", "image/png", "2026-01-01T00:00:00Z");
    put("new", "image/png", "2026-01-02T00:00:00Z");
    put("dir", "folder", "2026-01-01T00:00:00Z");
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  void refreshWithoutAHostListsOnArrival() {
    AssetLibrary library;
    library.refresh();
    QVERIFY(!library.configured());
    library.setRows(rows_, call(), "u1");
    QTRY_COMPARE(library.assetModel()->rowCount(), 3);
  }

  void writesWithoutAHostAskToConnect() {
    AssetLibrary library;
    library.createFolder("New");
    QVERIFY(library.error().contains("Connect"));
    library.moveAsset("old", "dir");
    QVERIFY(library.error().contains("Connect"));
    library.relink("old", QUrl::fromLocalFile("/tmp/x.png"));
    QVERIFY(library.relinkError().contains("Connect"));
    QVERIFY(calls_.isEmpty());
  }

  void homeFolderListsThroughRowsFoldersFirst() {
    AssetLibrary library;
    library.setRows(rows_, call(), "u1");
    QVERIFY(library.configured());
    library.refresh();
    QVERIFY(library.busy());
    QTRY_VERIFY(!library.busy());
    QVERIFY2(library.error().isEmpty(), qPrintable(library.error()));
    QCOMPARE(library.assetModel()->rowCount(), 3);
    QCOMPARE(library.assetModel()->indexOf("dir"), 0);
    QCOMPARE(library.assetModel()->indexOf("new"), 1);
    QCOMPARE(library.folderId(), QString("u1"));
    QVERIFY(calls_.isEmpty());
  }

  void searchGoesToTheInjectedQuery() {
    reply_ = QJsonValue(QJsonObject{{"assets", QJsonArray{QJsonObject{{"id", "hit"}, {"name", "cat.png"}, {"content_type", "image/png"}}}}});
    AssetLibrary library;
    library.setRows(rows_, call(), "u1");
    library.refresh();
    QTRY_VERIFY(!library.busy());
    library.setSearchText("cat");
    QTRY_COMPARE(library.assetModel()->rowCount(), 1);
    QCOMPARE(calls_.last(), (QPair<QByteArray, QString>{"GET", "assets.search"}));
  }

  // A new search stops the request of the one it supersedes.
  void newSearchStopsTheOldOne() {
    QList<nodetool::Completion<QJsonValue>> held;
    AssetLibrary library;
    library.setRows(rows_, [&held](const QByteArray &, const QString &, const QJsonObject &) {
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      held.append(completion);
      return op;
    }, "u1");
    library.refresh();
    QTRY_VERIFY(!library.busy());
    library.setSearchText("c");
    library.setSearchText("ca");
    QCOMPARE(held.size(), 2);
    QVERIFY(held[0].stopToken().stop_requested());
    QVERIFY(!held[1].stopToken().stop_requested());
    held[1].complete(QJsonValue(QJsonObject{{"assets", QJsonArray{QJsonObject{{"id", "hit"}, {"name", "cat.png"}, {"content_type", "image/png"}}}}}));
    QTRY_COMPARE(library.assetModel()->rowCount(), 1);
  }

  void writesUseTheInjectedCall() {
    AssetLibrary library;
    library.setRows(rows_, call(), "u1");
    library.refresh();
    QTRY_VERIFY(!library.busy());
    library.createFolder("New");
    QTRY_COMPARE(calls_.size(), 1);
    QCOMPARE(calls_.last(), (QPair<QByteArray, QString>{"REST", "/api/assets"}));
    library.moveAsset("new", "dir");
    QTRY_COMPARE(calls_.size(), 2);
    QCOMPARE(calls_.last(), (QPair<QByteArray, QString>{"POST", "assets.update"}));
    reply_ = nodetool::Error{nodetool::Errc::Invalid, "outside the allowed roots", {}};
    library.relink("new", QUrl::fromLocalFile("/tmp/x.png"));
    QTRY_VERIFY(library.relinkError().contains("outside the allowed roots"));
  }

  void readErrorShowsAMessage() {
    server_->failNext(nodetool::Errc::Offline);
    AssetLibrary library;
    library.setRows(rows_, call(), "u1");
    library.refresh();
    QTRY_VERIFY(!library.error().isEmpty());
    QVERIFY(!library.busy());
  }

  void projectChangeDropsAStaleListing() {
    server_->hold(true);
    AssetLibrary library;
    library.setRows(rows_, call(), "u1");
    library.refresh();
    QTRY_VERIFY(server_->reading());
    library.setProject("p2"); // an opened browser lists the new project at once
    server_->hold(false);
    QTRY_VERIFY(!library.busy()); // the stale reply did not end the new listing early
    QVERIFY(library.error().isEmpty());
    QCOMPARE(server_->reads(), std::size_t{2});
  }
};

QTEST_GUILESS_MAIN(AssetLibraryRowsTest)
#include "tst_media_library.moc"
