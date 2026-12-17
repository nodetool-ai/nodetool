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

  void searchPushesFiltersAndPaginatesThroughCursor() {
    QList<QJsonObject> inputs;
    AssetLibrary library;
    library.setRows(rows_, [&inputs](const QByteArray &method, const QString &name, const QJsonObject &input) {
      Q_UNUSED(method);
      Q_UNUSED(name);
      inputs.append(input);
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      const auto cursor = input.value("cursor").toString();
      if (cursor.isEmpty()) {
        completion.complete(QJsonValue(QJsonObject{
            {"assets", QJsonArray{
                QJsonObject{{"id", "nonmatch"}, {"name", "dog.png"}, {"content_type", "image/png"}, {"favorite", true}}
            }},
            {"next_cursor", "p2"}
        }));
      } else {
        completion.complete(QJsonValue(QJsonObject{
            {"assets", QJsonArray{
                QJsonObject{{"id", "older-fav"}, {"name", "cat-old.png"}, {"content_type", "image/png"}, {"favorite", true},
                            {"metadata", QJsonObject{{"tags", QJsonArray{"Hero"}}}}}
            }},
            {"next_cursor", QJsonValue::Null}
        }));
      }
      return op;
    }, "u1");
    library.refresh();
    QTRY_VERIFY(!library.busy());
    library.setTypeFilter("image");
    library.setFavoritesOnly(true);
    library.setTagFilter("hero");
    library.setSearchText("cat");
    QTRY_VERIFY(!library.busy() && library.assetModel()->rowCount() == 1);
    QCOMPARE(library.assetModel()->indexOf("older-fav"), 0);
    QVERIFY(inputs.size() >= 2);
    const auto &first = inputs.at(inputs.size() - 2);
    const auto &second = inputs.last();
    QCOMPARE(first.value("favorite").toBool(), true);
    QCOMPARE(first.value("content_type").toString(), QString("image"));
    QCOMPARE(first.value("tags").toArray(), QJsonArray{"hero"});
    QCOMPARE(second.value("cursor").toString(), QString("p2"));
  }

  void folderListingPaginatesThroughRowsCursor() {
    // Thread affinity: UI thread only (test double completing synchronously).
    class PagingRows final : public rows::Rows {
    public:
      static nodetool::Bytes bytesFromString(std::string_view text) {
        std::vector<std::byte> raw(text.size());
        for (std::size_t i = 0; i < text.size(); ++i) raw[i] = static_cast<std::byte>(text[i]);
        return nodetool::Bytes(std::move(raw));
      }
      QStringList seenCursors;
      nodetool::Op<nodetool::Bytes> get(rows::Kind, std::string_view, nodetool::Priority) override {
        nodetool::Completion<nodetool::Bytes> c; auto op = c.operation();
        c.complete(nodetool::Error{nodetool::Errc::NotFound, "unused", {}}); return op;
      }
      nodetool::Op<nodetool::Bytes> getMany(rows::Kind, std::span<const std::string>, nodetool::Priority) override {
        nodetool::Completion<nodetool::Bytes> c; auto op = c.operation();
        c.complete(bytesFromString("[]")); return op;
      }
      nodetool::Op<nodetool::Bytes> list(rows::Kind, std::string, nodetool::Priority) override {
        nodetool::Completion<nodetool::Bytes> c; auto op = c.operation();
        c.complete(bytesFromString("[]")); return op;
      }
      nodetool::Op<rows::RowPage> listPage(rows::Kind, rows::ListOptions options, nodetool::Priority) override {
        const auto query = QJsonDocument::fromJson(QByteArray::fromStdString(options.rawQueryJson)).object();
        const auto cursor = query.value("cursor").toString();
        seenCursors.append(cursor);
        nodetool::Completion<rows::RowPage> c; auto op = c.operation();
        rows::RowPage page;
        if (cursor.isEmpty()) {
          page.body = bytesFromString(
              R"({"assets":[{"id":"a1","user_id":"u1","parent_id":"u1","name":"a1.png","content_type":"image/png","created_at":"2026-01-02T00:00:00Z"}],"next":"c2"})");
          page.hasMore = true;
          page.nextCursor = "c2";
        } else {
          page.body = bytesFromString(
              R"({"assets":[{"id":"a1","user_id":"u1","parent_id":"u1","name":"a1.png","content_type":"image/png","created_at":"2026-01-02T00:00:00Z"},{"id":"a2","user_id":"u1","parent_id":"u1","name":"a2.png","content_type":"image/png","created_at":"2026-01-01T00:00:00Z"}],"next":null})");
          page.hasMore = false;
        }
        c.complete(std::move(page));
        return op;
      }
      nodetool::Op<nodetool::Bytes> loadDocument(rows::DocumentKind, std::string_view, nodetool::Priority) override {
        nodetool::Completion<nodetool::Bytes> c; auto op = c.operation();
        c.complete(nodetool::Error{nodetool::Errc::NotFound, "unused", {}}); return op;
      }
      nodetool::Subscription watch(rows::Kind, std::shared_ptr<nodetool::Receiver>,
                                   std::function<void(const rows::RowEvent &)>) override { return {}; }
      std::string_view backend() const noexcept override { return "paging-fake"; }
      std::string_view instanceId() const noexcept override { return "paging-fake"; }
      rows::RowGrants grants() const override { return {}; }
      void setProject(std::string) override {}
      nodetool::ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return nodetool::ShutdownStatus::Complete; }
    };

    // Shared between the test and AssetLibrary::setRows.
    auto pagingRows = std::make_shared<PagingRows>();
    AssetLibrary library;
    library.setRows(pagingRows, call(), "u1");
    library.refresh();
    QTRY_VERIFY(!library.busy());
    QCOMPARE(pagingRows->seenCursors, (QStringList{"", "c2"}));
    QCOMPARE(library.assetModel()->rowCount(), 2);
    QCOMPARE(library.assetModel()->indexOf("a1"), 0);
    QCOMPARE(library.assetModel()->indexOf("a2"), 1);
  }
};

QTEST_GUILESS_MAIN(AssetLibraryRowsTest)
#include "tst_media_library.moc"
