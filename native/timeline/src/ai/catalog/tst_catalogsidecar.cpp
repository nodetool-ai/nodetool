// The model picker of a local project, with no NodeTool server: its list comes
// from the Providers group of the host's Services, which reaches the provider
// sidecar (nodetool/app_host/endpoint.h). The sidecar serves the full server's
// model procedures. The sidecar is tests/sidecar_stub.mjs with the
// procedures of NT_SIDECAR_STUB_TRPC. The local host uses the real daemon of
// NODETOOL_DAEMON_PATH.
#include "ai/catalog/ModelCatalogController.h"
#include "server/BundledServer.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QtTest>

#include <filesystem>
#include <memory>
#include <string_view>

namespace {

constexpr int kStartWaitMs = 30000;

QJsonObject readRecord(const QString& path) {
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) return {};
    return QJsonDocument::fromJson(file.readAll()).object();
}

std::filesystem::path pathOf(const QString& folder) {
    const QByteArray u8 = folder.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(u8.constData()), static_cast<std::size_t>(u8.size())));
}

// The answers of the stub sidecar, in the full server's output shapes.
QJsonObject procedures() {
    const QJsonObject fal{{"provider", "fal_ai"}, {"capabilities", QJsonArray{"text_to_video"}},
                          {"access", "remote_api"}, {"display_name", "FAL"}};
    const QJsonObject catalog{{"provider", "fal_ai"}, {"name", "FAL"}, {"configured", true},
                              {"keys", QJsonArray{"FAL_API_KEY"}}};
    const QJsonObject execution{{"kind", "api"}, {"state", "ready"}, {"label", "API"}};
    const QJsonObject model{{"id", "fal-ai/video-model"}, {"name", "Video Model"}, {"type", "video_model"},
                            {"provider", "fal_ai"}, {"supported_tasks", QJsonArray{"text_to_video"}},
                            {"durations", QJsonArray{5, 10}}, {"execution", execution}};
    return {{"models.providers", QJsonArray{fal}},
            {"settings.providerCatalog", QJsonArray{catalog}},
            {"models.rankedKeys", QJsonArray{"fal_ai:fal-ai/video-model"}},
            {"models.videoByProvider", QJsonArray{model}}};
}

}  // namespace

class CatalogSidecarTest : public QObject {
    Q_OBJECT
    QTemporaryDir m_scratch;
    QString m_record;
    std::unique_ptr<QTemporaryDir> m_data;
    std::shared_ptr<nt::server::TimelineHost> m_host;

    bool openHost(bool daemon) {
        if (daemon) {
            qunsetenv("NODETOOL_DAEMON");
        } else {
            qputenv("NODETOOL_DAEMON", "0");
            // The in-process store opens an existing database file only.
            QFile database(QDir(dataDir()).filePath("nodetool.sqlite3"));
            if (!database.open(QIODevice::WriteOnly)) return false;
        }
        nt::server::LocalHostOptions options;
        options.dataDir = pathOf(dataDir());
        options.userId = "local-u";
        auto opened = nt::server::TimelineHost::openLocal(std::move(options));
        if (!opened) {
            qWarning("openLocal: %s", opened.error().message.c_str());
            return false;
        }
        m_host = std::move(opened).value();
        nt::server::setActiveTimelineHost(m_host);
        return m_host->appHost()->usesDaemon() == daemon;
    }

    QString dataDir() const { return QFileInfo(m_data->path()).canonicalFilePath(); }

private slots:
    void initTestCase() {
        QStandardPaths::setTestModeEnabled(true);
        QVERIFY(m_scratch.isValid());
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, QDir(m_scratch.path()).filePath("settings"));
        qputenv("NT_SIDECAR_SCRIPT", QByteArray(NT_SIDECAR_STUB));
        qputenv("NODETOOL_TIMELINE_CACHE_DIR", QDir(m_scratch.path()).filePath("cache").toUtf8());
        // The daemon gets a master key store with no answer, so no case reads the keychain.
        qputenv("NODETOOL_DAEMON_TEST_KEY_STORE", "none");
        qunsetenv("NODETOOL_SERVER_URL");
        qunsetenv("NODETOOL_LOCAL_DATASTORE");
        m_record = QDir(m_scratch.path()).filePath("record.json");
        qputenv("NT_SIDECAR_STUB_RECORD", m_record.toUtf8());
        const QString fixture = QDir(m_scratch.path()).filePath("trpc.json");
        QFile file(fixture);
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write(QJsonDocument(procedures()).toJson(QJsonDocument::Compact));
        file.close();
        qputenv("NT_SIDECAR_STUB_TRPC", fixture.toUtf8());
    }

    void init() {
        m_data = std::make_unique<QTemporaryDir>();
        QVERIFY(m_data->isValid());
        QFile::remove(m_record);
    }

    void cleanup() {
        nt::server::stopSidecar();
        nt::server::setActiveTimelineHost(nullptr);
        if (m_host) {
            (void)m_host->shutdown();
            m_host.reset();
        }
        qunsetenv("NODETOOL_DAEMON");
        qunsetenv("NT_SIDECAR_STUB_REFUSE_FIRST");
    }

    // The picker of a local project lists the sidecar's models. Building the
    // picker starts nothing (R3). Opening it starts the sidecar, and each call
    // carries the sidecar's bearer token.
    void pickerFillsFromSidecar() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        ModelCatalogController catalog;
        catalog.setMode("video");
        QTest::qWait(500);
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!QFile::exists(m_record));
        QVERIFY(catalog.models().isEmpty());
        QVERIFY2(catalog.error().isEmpty(), qPrintable(catalog.error()));
        const auto providers = m_host->appHost()->services()->providers();
        QVERIFY(!providers->ready());
        QVERIFY(providers->supports("models.videoByProvider"));
        QVERIFY(!providers->supports("models.huggingfaceByType"));

        catalog.prepareOpen();
        catalog.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, kStartWaitMs);
        QVERIFY2(catalog.error().isEmpty(), qPrintable(catalog.error()));
        const auto model = catalog.models().first().toMap();
        QCOMPARE(model.value("id").toString(), QStringLiteral("fal-ai/video-model"));
        QCOMPARE(model.value("provider").toString(), QStringLiteral("fal_ai"));
        QVERIFY(catalog.hasAvailable("fal-ai/video-model", "fal_ai"));
        QVERIFY(!catalog.providerKeyMissing("fal_ai"));
        QVERIFY(nt::server::sidecarRunning());

        QVERIFY(providers->ready());
        const auto endpoint = nt::server::readySidecar(dataDir());
        QVERIFY(endpoint.has_value());
        if (!endpoint) QFAIL("no sidecar endpoint");
        QCOMPARE(endpoint->url.host(), QStringLiteral("127.0.0.1"));
        QCOMPARE(endpoint->token.size(), 64);

        const QJsonArray calls = readRecord(m_record).value("trpc").toArray();
        QStringList names;
        for (const auto& value : calls) {
            const auto call = value.toObject();
            names.append(call.value("name").toString());
            QVERIFY2(call.value("bearer").toBool(), qPrintable(call.value("name").toString()));
            QCOMPARE(call.value("method").toString(), QStringLiteral("GET"));
            if (call.value("name").toString() == "models.videoByProvider") {
                const auto input = QJsonDocument::fromJson(call.value("input").toString().toUtf8()).object();
                QCOMPARE(input.value("provider").toString(), QStringLiteral("fal_ai"));
            }
        }
        QVERIFY2(names.contains("models.providers"), qPrintable(names.join(',')));
        QVERIFY2(names.contains("models.videoByProvider"), qPrintable(names.join(',')));
        QVERIFY2(names.contains("settings.providerCatalog"), qPrintable(names.join(',')));

        // A second picker loads from the running sidecar with no request of its own.
        ModelCatalogController second;
        second.setMode("video");
        QTRY_VERIFY_WITH_TIMEOUT(!second.loading() && second.models().size() == 1, kStartWaitMs);
    }

    // The endpoint is resolved for each call: after the sidecar stops, the
    // next opened picker starts it again and reaches its new port and token
    // with the same host.
    void restartedSidecarIsFoundAgain() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        QVERIFY(openHost(true));
        ModelCatalogController first;
        first.setMode("video");
        first.prepareOpen();
        first.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!first.loading() && first.models().size() == 1, kStartWaitMs);
        const auto before = nt::server::readySidecar(dataDir());
        QVERIFY(before.has_value());
        if (!before) QFAIL("no sidecar endpoint");

        nt::server::stopSidecar();
        QVERIFY(!nt::server::sidecarRunning());
        QVERIFY(!m_host->appHost()->services()->providers()->ready());

        ModelCatalogController again;
        again.setMode("video");
        again.prepareOpen();
        again.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!again.loading() && again.models().size() == 1, kStartWaitMs);
        QVERIFY2(again.error().isEmpty(), qPrintable(again.error()));
        const auto after = nt::server::readySidecar(dataDir());
        QVERIFY(after.has_value());
        if (!after) QFAIL("no sidecar endpoint after the restart");
        QVERIFY(after->token != before->token);
    }

    // A call that the sidecar refuses with 401, as for a token of an earlier
    // start, resolves the endpoint again and is sent once more.
    void refusedCallIsSentOnceMore() {
        if (qEnvironmentVariableIsEmpty("NODETOOL_DAEMON_PATH")) QSKIP("NODETOOL_DAEMON_PATH is not set");
        qputenv("NT_SIDECAR_STUB_REFUSE_FIRST", "1");
        QVERIFY(openHost(true));
        ModelCatalogController catalog;
        catalog.setMode("video");
        // The deferred first reload of the panel runs before the open, and asks nothing.
        QTest::qWait(200);
        catalog.prepareOpen();
        catalog.reload();
        QTRY_VERIFY_WITH_TIMEOUT(!catalog.loading() && catalog.models().size() == 1, kStartWaitMs);
        qunsetenv("NT_SIDECAR_STUB_REFUSE_FIRST");
        QVERIFY2(catalog.error().isEmpty(), qPrintable(catalog.error()));
        const QJsonArray calls = readRecord(m_record).value("trpc").toArray();
        QVERIFY(calls.size() >= 2);
        QCOMPARE(calls.at(0).toObject().value("name").toString(), QStringLiteral("models.providers"));
        int providerCalls = 0;
        for (const auto& value : calls) {
            QVERIFY(value.toObject().value("bearer").toBool());
            if (value.toObject().value("name").toString() == "models.providers") ++providerCalls;
        }
        QCOMPARE(providerCalls, 2);
    }

    // A local project whose data the in-process store owns has no sidecar:
    // the picker says why instead of asking for a server. The host switch
    // itself reloads the picker (ActiveHostSignals::servicesChanged).
    void inProcessOwnerSaysWhy() {
        ModelCatalogController catalog;
        catalog.setMode("video");
        QTRY_VERIFY_WITH_TIMEOUT(catalog.error().contains(QStringLiteral("Connect to a server")), kStartWaitMs);
        QVERIFY(openHost(false));
        QTRY_VERIFY_WITH_TIMEOUT(catalog.error().contains(QStringLiteral("NODETOOL_DAEMON=0")), kStartWaitMs);
        QVERIFY2(catalog.error().contains(QStringLiteral("NODETOOL_DAEMON=0")), qPrintable(catalog.error()));
        QVERIFY(!catalog.loading());
        QVERIFY(!nt::server::sidecarRunning());
    }
};

QTEST_GUILESS_MAIN(CatalogSidecarTest)
#include "tst_catalogsidecar.moc"
