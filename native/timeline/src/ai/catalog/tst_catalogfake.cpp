// The timeline's model picker against a scripted Providers group
// (nodetool/app_host/services_fake.h): no server, no sidecar, no network.
#include "ai/catalog/ModelCatalogController.h"
#include <nodetool/app_host/services_fake.h>

#include <QJsonArray>
#include <QJsonObject>
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>

#include <algorithm>
#include <memory>

namespace {

namespace app = nodetool::app;

std::shared_ptr<app::fake::FakeProviders> videoProviders() {
    auto providers = std::make_shared<app::fake::FakeProviders>();
    providers->setProviders({{"fal_ai", "FAL", "remote_api", {"text_to_video"}}});
    providers->setProviderCatalog({{"fal_ai", "FAL", true, {"FAL_API_KEY"}}});
    providers->setRankedKeys({"fal_ai:fal-ai/video-model"});
    app::ModelInfo model{"fal-ai/video-model", "fal_ai", "Video Model", "video_model",
                         app::ModelExecution{"ready", "api", "API"},
                         QJsonObject{{"supported_tasks", QJsonArray{"text_to_video"}}, {"aspect_ratios", QJsonArray{"16:9"}}}};
    providers->setModels(app::ModelKind::Video, "fal_ai", {model});
    return providers;
}

}  // namespace

class CatalogFakeTest : public QObject {
    Q_OBJECT
    QTemporaryDir m_settings;

private slots:
    void initTestCase() {
        QVERIFY(m_settings.isValid());
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, m_settings.path());
    }

    // The picker fills from the typed group: the entry fields reach the
    // constraints, the typed execution makes the model available.
    void pickerFillsFromProviders() {
        const auto providers = videoProviders();
        ModelCatalogController catalog;
        catalog.setMode("video");
        catalog.setServices(app::fake::services(providers));
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 5000);
        QVERIFY2(catalog.error().isEmpty(), qPrintable(catalog.error()));
        QVERIFY(catalog.hasAvailable("fal-ai/video-model", "fal_ai"));
        QVERIFY(!catalog.providerKeyMissing("fal_ai"));
        catalog.selectModel("fal-ai/video-model", "fal_ai");
        QCOMPARE(catalog.constraints().value("aspectRatios").toList(), QVariantList{"16:9"});
        const auto calls = providers->calls();
        QVERIFY(std::ranges::find(calls, "models.providers") != calls.end());
        QVERIFY(std::ranges::find(calls, "settings.providerCatalog") != calls.end());
        QVERIFY(std::ranges::find(calls, "models.videoByProvider") != calls.end());
    }

    // A group that would start a process first is not asked until a person
    // opens the picker (sidecar.md, rule R3), and shows no error meanwhile.
    void waitsForOpenWhileNotReady() {
        const auto providers = videoProviders();
        providers->setReady(false);
        ModelCatalogController catalog;
        catalog.setMode("video");
        catalog.setServices(app::fake::services(providers));
        QTest::qWait(200);
        QVERIFY(providers->calls().empty());
        QVERIFY(catalog.models().isEmpty());
        QVERIFY2(catalog.error().isEmpty(), qPrintable(catalog.error()));
        QVERIFY(!catalog.loading());

        catalog.prepareOpen();
        catalog.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, 5000);
    }

    // A failed sidecar start names its log file.
    void sidecarFailureNamesTheLog() {
        const auto providers = videoProviders();
        providers->failNext("models.providers",
                            nodetool::Error{nodetool::Errc::SidecarFailed, "The provider sidecar did not start.",
                                            "/data/nodetool-timeline/sidecar.log"});
        ModelCatalogController catalog;
        catalog.setMode("video");
        // The deferred first reload of the panel runs first, with no services.
        QTest::qWait(50);
        catalog.setServices(app::fake::services(providers));
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && !catalog.error().isEmpty(), 5000);
        QVERIFY2(catalog.error().contains("/data/nodetool-timeline/sidecar.log"), qPrintable(catalog.error()));
    }

    // A list this host does not serve says so.
    void unsupportedListSaysSo() {
        const auto providers = videoProviders();
        providers->setUnsupported({"models.huggingfaceByType"});
        ModelCatalogController catalog;
        catalog.setMode("huggingface_model");
        catalog.setServices(app::fake::services(providers));
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && !catalog.error().isEmpty(), 5000);
        QVERIFY2(catalog.error().contains("NodeTool server"), qPrintable(catalog.error()));
    }

    // Favorites and the selection follow the account key, not the endpoint.
    void identityIsTheAccountKey() {
        const auto providers = videoProviders();
        ModelCatalogController first;
        first.setMode("video");
        first.setServices(app::fake::services(providers, "account-a"));
        QTRY_VERIFY_WITH_TIMEOUT(!first.loading() && first.models().size() == 1, 5000);
        first.toggleFavorite("fal-ai/video-model", "fal_ai");
        first.setGroup("Favorites");

        ModelCatalogController same;
        same.setMode("video");
        same.setServices(app::fake::services(providers, "account-a"));
        QTRY_VERIFY_WITH_TIMEOUT(!same.loading() && same.models().size() == 1, 5000);
        same.setGroup("Favorites");
        QCOMPARE(same.results()->rowCount(), 1);

        ModelCatalogController other;
        other.setMode("video");
        other.setServices(app::fake::services(providers, "account-b"));
        QTRY_VERIFY_WITH_TIMEOUT(!other.loading() && other.models().size() == 1, 5000);
        other.setGroup("Favorites");
        QCOMPARE(other.results()->rowCount(), 0);
    }
};

QTEST_GUILESS_MAIN(CatalogFakeTest)
#include "tst_catalogfake.moc"
