#include "ai/catalog/ModelCatalogController.h"
#include "ai/catalog/EntityReferenceController.h"
#include "TestHttpServer.h"
#include <nodetool/app_host/services.h>
#include <nodetool/qt/receiver.h>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QTemporaryDir>
#include <QTest>
#include <QThread>
#include <QUrlQuery>
#include <atomic>

namespace {
QByteArray answer(const QJsonValue& data) {
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", data}}}}).toJson(QJsonDocument::Compact);
}
QJsonObject input(const QUrl& url) {
    return QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object();
}
}
class CatalogServerTest : public QObject {
    Q_OBJECT
private slots:
    void teardownWithoutEventLoop() {
        TestHttpServer server;
        server.setJson([](const QByteArray&, const QUrl&) { return answer(QJsonArray{}); });
        auto catalog = std::make_unique<ModelCatalogController>();
        // No event processing: the answer stays queued, as when the
        // application event loop has already stopped. The query is an Op, not
        // a thread of the panel, and the destructor drops its Task.
        catalog->configure(server.base());
        QVERIFY(catalog->loading());
        QVERIFY(!catalog->findChild<QThread*>());
        catalog.reset();
        QTest::qWait(200);
    }
    // A call that the server refuses with UNAUTHORIZED is sent once more, and
    // only once (the endpoint rule of nodetool/app_host/endpoint.h).
    void unauthorizedIsSentOnceMore() {
        TestHttpServer server;
        int calls = 0;  // the server answers on this thread
        server.setJson([&calls](const QByteArray& path, const QUrl&) {
            if (path != "/trpc/models.providers") return answer(QJsonArray{});
            ++calls;
            if (calls == 1 || calls == 3 || calls == 4)
                return QByteArray(R"({"error":{"message":"expired token","data":{"code":"UNAUTHORIZED","httpStatus":401}}})");
            return answer(QJsonArray{QJsonObject{{"provider", "video-provider"}, {"capabilities", QJsonArray{"text_to_video"}}}});
        });
        const auto services = nodetool::app::serverServices(server.base().toString().toStdString(), {});
        QVERIFY(services);
        QObject anchor;
        const auto receiver = nodetool::qt::Receiver::create(&anchor);
        std::optional<nodetool::Result<std::vector<nodetool::app::ProviderInfo>>> first;
        auto task = services->providers()->listProviders().then(receiver, [&first](auto result) { first.emplace(std::move(result)); });
        QTRY_VERIFY_WITH_TIMEOUT(first.has_value(), 10000);
        if (!first) QFAIL("no answer");
        QVERIFY2(first->has_value(), first->has_value() ? "" : first->error().message.c_str());
        QCOMPARE(first->value().size(), std::size_t{1});
        QCOMPARE(first->value().front().id, std::string("video-provider"));
        QCOMPARE(calls, 2);

        std::optional<nodetool::Result<std::vector<nodetool::app::ProviderInfo>>> second;
        task = services->providers()->listProviders().then(receiver, [&second](auto result) { second.emplace(std::move(result)); });
        QTRY_VERIFY_WITH_TIMEOUT(second.has_value(), 10000);
        if (!second) QFAIL("no answer");
        QVERIFY(!second->has_value());
        QCOMPARE(second->error().code, nodetool::Errc::Unauthorized);
        QCOMPARE(calls, 4);
    }
    void providerContracts() {
        QTemporaryDir settings;
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, settings.path());
        TestHttpServer server;
        QVERIFY(server.base().port() != 7777);
        server.setJson([](const QByteArray& path, const QUrl& url) {
            if (path == "/trpc/models.providers") return answer(QJsonArray{
                QJsonObject{{"provider", "video-provider"}, {"capabilities", QJsonArray{"text_to_video"}}, {"access", "remote_api"}, {"display_name", "Video"}},
                QJsonObject{{"provider", "speech-provider"}, {"capabilities", QJsonArray{"text_to_speech"}}},
                QJsonObject{{"provider", "music-provider"}, {"capabilities", QJsonArray{"text_to_music"}}}});
            if (path == "/trpc/models.videoByProvider" && input(url).value("provider") == "video-provider")
                return answer(QJsonArray{QJsonObject{{"id", "video/model"}, {"name", "Video Model"}, {"type", "video_model"}, {"provider", "video-provider"}, {"supported_tasks", QJsonArray{"text_to_video"}}, {"durations", QJsonArray{4, 8}}, {"aspect_ratios", QJsonArray{"16:9"}}}});
            if (path == "/trpc/models.ttsByProvider" && input(url).value("provider") == "speech-provider")
                return answer(QJsonArray{QJsonObject{{"id", "speech/model"}, {"name", "Speech Model"}, {"type", "tts_model"}, {"voices", QJsonArray{"alloy"}}}});
            if (path == "/trpc/models.musicByProvider" && input(url).value("provider") == "music-provider")
                return answer(QJsonArray{QJsonObject{{"id", "music/model"}, {"name", "Music Model"}, {"type", "music_model"}}});
            return QByteArray(R"({"error":{"message":"unexpected contract","data":{"code":"BAD_REQUEST"}}})");
        });
        ModelCatalogController catalog;
        catalog.configure(server.base());
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 10000);
        QCOMPARE(catalog.models().first().toMap().value("id").toString(), QStringLiteral("video/model"));
        catalog.selectModel("video/model", "video-provider");
        QCOMPARE(catalog.constraints().value("aspectRatios").toList(), QVariantList{"16:9"});
        catalog.setMode("audio");
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 10000);
        catalog.selectModel("speech/model", "speech-provider");
        QCOMPARE(catalog.constraints().value("voices").toList(), QVariantList{"alloy"});
        catalog.setMode("music");
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 10000);
        catalog.selectModel("music/model", "music-provider");
        QCOMPARE(catalog.selectedModelType(), QStringLiteral("music_model"));
        QVERIFY(catalog.error().isEmpty());
        for (const auto& request : server.requests()) QCOMPARE(request.method, QByteArray("GET"));
    }
    void huggingFaceCatalogContract() {
        TestHttpServer server;
        QVERIFY(server.base().port() != 7777);
        server.setJson([](const QByteArray& path, const QUrl& url) {
            if (path != "/trpc/models.huggingfaceByType" || input(url).value("model_type") != "hf.model" || (input(url).value("scope") != "local" && input(url).value("scope") != "worker"))
                return QByteArray(R"({"error":{"message":"unexpected catalog query","data":{"code":"BAD_REQUEST"}}})");
            return answer(QJsonArray{QJsonObject{{"repo_id", "owner/model"}, {"name", "Model"}, {"path", QJsonValue::Null}}});
        });
        ModelCatalogController catalog;
        catalog.setMode("huggingface_model");
        catalog.configure(server.base());
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 10000);
        QCOMPARE(catalog.models().first().toMap().value("id").toString(), QStringLiteral("owner/model"));
        QVERIFY(catalog.error().isEmpty());
        catalog.setModelScope("worker");
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 10000);
        QCOMPARE(catalog.modelScope(), QStringLiteral("worker"));
        bool foundLocal = false, foundWorker = false;
        for (const auto& request : server.requests()) {
            QCOMPARE(request.method, QByteArray("GET"));
            if (!request.target.startsWith("/trpc/models.huggingfaceByType?")) continue;
            const auto scope = input(QUrl::fromEncoded(QByteArray("http://localhost") + request.target)).value("scope").toString();
            foundLocal = foundLocal || scope == "local";
            foundWorker = foundWorker || scope == "worker";
        }
        QVERIFY(foundLocal);
        QVERIFY(foundWorker);
    }
    void projectEntityContract() {
        TestHttpServer server;
        QVERIFY(server.base().port() != 7777);
        server.setJson([](const QByteArray& path, const QUrl& url) {
            if (path != "/trpc/assets.search" || input(url).value("project_id") != "project-one"
                || input(url).value("page_size") != 200 || input(url).value("query") != ""
                || input(url).value("kind") != "entity")
                return QByteArray(R"({"error":{"message":"unexpected search","data":{"code":"BAD_REQUEST"}}})");
            const QJsonObject marker{
                {"kind", "character"}, {"name", "Mara"}, {"descriptor", "Red coat"},
                {"reference_asset_id", "new-picture"}
            };
            const QJsonObject metadata{{"nodetool_entity", marker}};
            const QJsonObject entityAsset{{"id", "entity-id"}, {"metadata", metadata}};
            const QJsonObject ordinaryAsset{{"id", "ordinary-image"}};
            const QJsonArray assets{entityAsset, ordinaryAsset};
            const QJsonObject result{
                {"assets", assets}, {"next_cursor", QJsonValue::Null},
                {"total_count", 2}, {"is_global_search", true}
            };
            return answer(result);
        });
        EntityReferenceController entities;
        entities.setProjectId("project-one");
        entities.configure(server.base());
        QTRY_VERIFY_WITH_TIMEOUT(!entities.loading() && entities.entities().size() == 1, 10000);
        entities.toggleEntity("entity-id");
        QCOMPARE(entities.selectedIds(), QVariantList{"entity-id"});
        QCOMPARE(entities.selectedEntities().first().toMap().value("referenceAssetId").toString(), QStringLiteral("new-picture"));
        entities.toggleEntity("ordinary-image");
        QCOMPARE(entities.selectedIds().size(), 1);
        entities.toggleEntity("entity-id");
        QVERIFY(entities.selectedIds().isEmpty());
        QVERIFY(entities.error().isEmpty());
        entities.setProjectId("project-two");
        QVERIFY(entities.entities().isEmpty());
        QTRY_VERIFY_WITH_TIMEOUT(!entities.loading() && !entities.error().isEmpty(), 10000);
        entities.toggleEntity("entity-id");
        QVERIFY(entities.selectedIds().isEmpty());
        QVERIFY(entities.entities().isEmpty());
        for (const auto& request : server.requests()) QCOMPARE(request.method, QByteArray("GET"));
    }

    // F26: Destroying EntityReferenceController while a detached reload worker is in flight must not UAF.
    void destroyEntityReferenceControllerMidReloadIsSafe() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        std::atomic<bool> answered{false};
        server.setJson([&](const QByteArray&, const QUrl&) {
            QTest::qWait(60);
            answered.store(true);
            return answer(QJsonObject{{"assets", QJsonArray{}}, {"total_count", 0}});
        });
        {
            EntityReferenceController entities;
            entities.setProjectId("project-one");
            entities.configure(server.base());
            QTest::qWait(10);
        }
        QTRY_VERIFY_WITH_TIMEOUT(answered.load(), 5000);
        QCoreApplication::processEvents();
    }

    // F14: EntityReferenceController requests kind:"entity", follows next_cursor,
    // and preserves selected IDs across failed or incomplete refreshes.
    void paginatesEntitiesAndPreservesSelectionsOnIncompleteOrFailedRefresh() {
        TestHttpServer server;
        QVERIFY(server.base().port() > 0);
        enum class Mode { CompleteTwoPages, Fail, RepeatedCursor, OnlyFirstComplete };
        std::atomic<int> mode{static_cast<int>(Mode::CompleteTwoPages)};
        const QJsonObject entityOne{
            {"id", "entity-1"},
            {"metadata", QJsonObject{{"nodetool_entity", QJsonObject{{"kind", "character"}, {"name", "Mara"}, {"descriptor", "Coat"}}}}}
        };
        const QJsonObject entityTwo{
            {"id", "entity-2"},
            {"metadata", QJsonObject{{"nodetool_entity", QJsonObject{{"kind", "style"}, {"name", "Ink"}, {"descriptor", "Wash"}}}}}
        };
        server.setJson([&](const QByteArray& path, const QUrl& url) {
            const auto query = input(url);
            if (path != "/trpc/assets.search" || query.value("kind") != "entity") {
                return QByteArray(R"({"error":{"message":"missing kind:entity","data":{"code":"BAD_REQUEST"}}})");
            }
            const auto currentMode = static_cast<Mode>(mode.load());
            if (currentMode == Mode::Fail) {
                return QByteArray(R"({"error":{"message":"server unavailable","data":{"code":"INTERNAL_SERVER_ERROR"}}})");
            }
            const auto cursor = query.value("cursor").toString();
            if (currentMode == Mode::CompleteTwoPages) {
                if (cursor.isEmpty()) {
                    return answer(QJsonObject{{"assets", QJsonArray{entityOne}}, {"next_cursor", "page-2"}});
                }
                return answer(QJsonObject{{"assets", QJsonArray{entityOne, entityTwo}}, {"next_cursor", QJsonValue::Null}});
            }
            if (currentMode == Mode::RepeatedCursor) {
                return answer(QJsonObject{{"assets", QJsonArray{entityOne}}, {"next_cursor", "stuck-cursor"}});
            }
            return answer(QJsonObject{{"assets", QJsonArray{entityOne}}, {"next_cursor", QJsonValue::Null}});
        });
        EntityReferenceController controller;
        controller.setProjectId("proj");
        controller.configure(server.base());
        QTRY_VERIFY_WITH_TIMEOUT(!controller.loading() && controller.entities().size() == 2, 10000);
        controller.toggleEntity("entity-2");
        QCOMPARE(controller.selectedIds(), QVariantList{"entity-2"});

        mode.store(static_cast<int>(Mode::Fail));
        controller.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!controller.loading() && !controller.error().isEmpty(), 10000);
        QCOMPARE(controller.selectedIds(), QVariantList{"entity-2"});
        QCOMPARE(controller.entities().size(), 2);

        mode.store(static_cast<int>(Mode::RepeatedCursor));
        controller.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!controller.loading() && controller.error().isEmpty(), 10000);
        QCOMPARE(controller.selectedIds(), QVariantList{"entity-2"});

        mode.store(static_cast<int>(Mode::OnlyFirstComplete));
        controller.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!controller.loading() && controller.entities().size() == 1, 10000);
        QVERIFY(controller.selectedIds().isEmpty());
    }
};
QTEST_GUILESS_MAIN(CatalogServerTest)
#include "tst_catalogserver.moc"
