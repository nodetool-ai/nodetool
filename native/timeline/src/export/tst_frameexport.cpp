// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#include "../../tests/TestAssetCacheRoot.h"
#include "export/FrameExporter.h"
#include "assets/AssetMedia.h"
#include "../../tests/TestHttpServer.h"
#include "server/ServerTimelineMedia.h"
#include "server/SessionRpc.h"
#include <nodetool/media/remote.h>
#include <QScopeGuard>
#include "model/TimelineJson.h"
#include <QFile>
#include <QProcess>
#include <QDir>
#include <memory>
#include <QJsonArray>
#include <QJsonDocument>
#include <QTemporaryDir>
#include <QImageReader>
#include <QSignalSpy>
#include <QQmlComponent>
#include <QQmlEngine>
#include "playback/PlaybackClock.h"
#include <QElapsedTimer>
#include <QSemaphore>
#include <QtTest>
#include <atomic>
#include <memory>

namespace {
namespace h = nodetool;
namespace remote = nodetool::media::remote;
// Thread-safe transport. Answers assets.get with an original, or with 404, and serves its bytes.
class OriginalTransport final : public remote::Transport {
public:
    explicit OriginalTransport(bool available) : m_available(available) {}
    // The test reads the count after the MediaStore has destroyed this transport.
    std::shared_ptr<std::atomic<int>> bodies = std::make_shared<std::atomic<int>>(0);
    void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token) override {
        if (request.url.find("assets.get") != std::string::npos) {
            if (!m_available) { reply(remote::Response{404, {}, {}}); return; }
            const QJsonObject asset{{"get_url", "/original.png"}, {"content_type", "image/png"}, {"size", 7},
                {"updated_at", "v1"}, {"proxy_status", "ready"}, {"proxy_url", "/proxy.png?v=p"}};
            reply(remote::Response{200, {}, QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}})
                .toJson(QJsonDocument::Compact).toStdString()});
            return;
        }
        if (request.url.find("proxy") != std::string::npos) { reply(h::Error{h::Errc::NotFound, "proxy", {}}); return; }
        ++*bodies;
        sink(h::Bytes(std::vector<std::byte>(7, std::byte{'p'})), [reply](h::Result<void> written) {
            if (written) { reply(remote::Response{200, {{"content-length", "7"}}, {}}); }
            else { reply(written.error()); }
        });
    }
    h::ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return h::ShutdownStatus::Complete; }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
private:
    const bool m_available;
};
}  // namespace

class TestFrameExport : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_testCache;
    QTemporaryDir m_dir;
    QString dirPath() const { return m_dir.path(); }
private slots:
    void defaultCppExporterRequiresCache_data() {
        QTest::addColumn<bool>("write");
        QTest::newRow("get") << false;
        QTest::newRow("set") << true;
    }

    void defaultCppExporterRequiresCache() {
        QFETCH(bool, write);
        constexpr auto childFlag = "NODETOOL_TEST_DEFAULT_CPP_FRAME_EXPORTER";
        if (qEnvironmentVariableIsSet(childFlag)) {
            TimelineModel model;
            FrameExporter exporter;
            if (write) {
                exporter.setTimeline(&model);
            } else {
                QCOMPARE(exporter.timeline(), nullptr);
            }
            return;
        }

        QProcess child;
        auto environment = QProcessEnvironment::systemEnvironment();
        environment.insert(childFlag, "1");
        child.setProcessEnvironment(environment);
        child.setProcessChannelMode(QProcess::MergedChannels);
        const QString row = QString::fromLatin1(QTest::currentDataTag());
        child.start(QCoreApplication::applicationFilePath(), {"defaultCppExporterRequiresCache:" + row});
        QVERIFY(child.waitForFinished());
        const auto output = child.readAll();
        QVERIFY2(child.exitStatus() == QProcess::CrashExit, output.constData());
        QVERIFY2(output.contains("Missing timeline asset cache for C++ consumer"), output.constData());
    }

    void qmlExporterRequiresHostCache() {
        constexpr auto childFlag = "NODETOOL_TEST_MISSING_FRAME_EXPORTER_CACHE";
        if (qEnvironmentVariableIsSet(childFlag)) {
            qmlRegisterType<FrameExporter>("FrameExportTest", 1, 0, "FrameExporter");
            QQmlEngine engine;
            QQmlComponent component(&engine);
            component.setData("import FrameExportTest 1.0; FrameExporter {}", QUrl());
            const std::unique_ptr<QObject> mounted(component.create());
            QVERIFY2(mounted, qPrintable(component.errorString()));
            return;
        }

        QProcess child;
        auto environment = QProcessEnvironment::systemEnvironment();
        environment.insert(childFlag, "1");
        child.setProcessEnvironment(environment);
        child.start(QCoreApplication::applicationFilePath(), {"qmlExporterRequiresHostCache"});
        QVERIFY(child.waitForFinished());
        QCOMPARE(child.exitStatus(), QProcess::CrashExit);
        QVERIFY(child.readAllStandardOutput().contains("Missing timeline asset cache") ||
                child.readAllStandardError().contains("Missing timeline asset cache"));
    }

    void captureAndSave_data() {
        QTest::addColumn<QString>("mode");
        for (const auto& mode : {"png", "jpeg", "unwritable", "second", "delete capture", "delete save"}) {
            QTest::newRow(mode) << QString(mode);
        }
    }
    void captureAndSave() {
        QFETCH(QString, mode);
        QTemporaryDir dir;
        TimelineModel model;
        const auto raw = QJsonDocument::fromJson(R"({"fps":30,"width":640,"height":360,"durationMs":1000,
            "tracks":[{"id":"v","type":"video"}],"clips":[{"id":"c","trackId":"v","mediaType":"video",
            "status":"generated","startMs":0,"durationMs":1000,"inPointMs":0}]})").object();
        auto input = raw;
        auto clips = input.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaPath", QStringLiteral(NT_EXPORT_FIXTURES) + "/media/seek-360p30.mp4");
        clips[0] = clip; input.insert("clips", clips);
        auto parsed = nt::parseTimeline(input);
        QVERIFY(parsed.timeline);
        model.setTimeline(*parsed.timeline);
        const auto before = model.documentJson();
        const int undo = model.undoStack()->count();
        qmlRegisterType<FrameExporter>("FrameExportTest", 1, 0, "FrameExporter");
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine);
        component.setData("import FrameExportTest 1.0; FrameExporter {}", QUrl());
        std::unique_ptr<QObject> mounted(component.createWithInitialProperties(
            {{"timeline", QVariant::fromValue(&model)}}));
        QVERIFY2(mounted, qPrintable(component.errorString()));
        auto* exporter = qobject_cast<FrameExporter*>(mounted.get());
        QVERIFY(exporter);
        QCOMPARE(exporter->timeline(), &model);
        exporter->captureForTest()->setExecutable(QStringLiteral(NT_EXPORT_BINARY));
        PlaybackClock clock;
        clock.seek(500);
        exporter->captureProgram(clock.time());
        QCOMPARE(exporter->state(), QString("capturing"));
        if (mode == "delete capture") { mounted.reset(); return; }
        clock.seek(800);
        if (mode == "second") exporter->captureProgram(600);
        QTRY_COMPARE_WITH_TIMEOUT(exporter->state(), QString("ready"), 60000);
        QCOMPARE(exporter->timeMs(), mode == "second" ? 600.0 : 500.0);
        QCOMPARE(exporter->frameSize(), QSize(640, 360));
        QVERIFY(!exporter->image().isNull());
        const auto url = exporter->fileUrl(dir.path(), "frame", mode == "jpeg" ? "jpeg" : "png");
        const auto output = mode == "unwritable" ? QUrl::fromLocalFile(dir.filePath("missing/frame.png")) : url;
        QSignalSpy saved(exporter, &FrameExporter::saved);
        exporter->saveToFile(output, mode == "jpeg" ? "jpeg" : "png");
        QCOMPARE(exporter->state(), QString("saving"));
        if (mode == "delete save") { mounted.reset(); return; }
        if (mode == "unwritable") {
            QTRY_COMPARE(exporter->state(), QString("ready"));
            QVERIFY(!exporter->error().isEmpty());
            QCOMPARE(saved.size(), 0);
        } else {
            QTRY_COMPARE(exporter->state(), QString("saved"));
            QCOMPARE(saved.size(), 1);
            QCOMPARE(exporter->savedPath(), output.toLocalFile());
            QCOMPARE(exporter->lastFolder(), dir.path());
            FrameExporter other(m_testCache.root());
            QCOMPARE(other.lastFolder(), dir.path());
            // Release the reader before replacing the file on Windows.
            {
                QImageReader reader(output.toLocalFile());
                QCOMPARE(reader.size(), QSize(640, 360));
                QCOMPARE(reader.format(), mode == "jpeg" ? QByteArray("jpeg") : QByteArray("png"));
                if (mode == "png") QCOMPARE(reader.read(), exporter->image().convertToFormat(QImage::Format_RGB32));
            }
            exporter->saveToFile(output, mode == "jpeg" ? "jpeg" : "png");
            QTRY_COMPARE(saved.size(), 2);
        }
        QCOMPARE(model.documentJson(), before);
        QCOMPARE(model.undoStack()->count(), undo);
    }
    void sourceAndRefusals() {
        FrameExporter exporter(m_testCache.root());
        exporter.captureForTest()->setExecutable(QStringLiteral(NT_EXPORT_BINARY));
        const auto still = QDir(dirPath()).filePath("frameexport-source.png");
        QImage picture(23, 17, QImage::Format_RGB32); picture.fill(Qt::red);
        QVERIFY(picture.save(still));
        exporter.captureSource({{"mediaType", "image"}}, still, 9999);
        QCOMPARE(exporter.state(), QString("capturing"));
        QTRY_VERIFY_WITH_TIMEOUT(exporter.state() != "capturing", 60000);
        QCOMPARE(exporter.state(), QString("ready"));
        QCOMPARE(exporter.image().pixelColor(0, 0), QColor(Qt::red));
        exporter.captureSource({{"mediaType", "video"}}, QStringLiteral(NT_EXPORT_FIXTURES) + "/media/seek-360p30.mp4", 500);
        QTRY_COMPARE_WITH_TIMEOUT(exporter.state(), QString("ready"), 60000);
        QCOMPARE(exporter.frameSize(), QSize(640, 360));
        exporter.saveToLibrary("   ", "png");
        QCOMPARE(exporter.state(), QString("ready"));
        QCOMPARE(exporter.error(), QString("Enter a name for the frame."));
        exporter.captureSource({{"mediaType", "audio"}}, "unused.wav", 0);
        QCOMPARE(exporter.state(), QString("failed"));
        QCOMPARE(exporter.error(), QString("This asset has no picture to export."));
        exporter.captureProgram(0);
        QTRY_COMPARE(exporter.state(), QString("failed"));
        QVERIFY(!exporter.error().isEmpty());
        exporter.reset();
        QCOMPARE(exporter.state(), QString("idle"));
        QVERIFY(exporter.image().isNull());
    }
    void originalMediaNeverUsesProxy_data() {
        QTest::addColumn<bool>("available");
        QTest::newRow("original") << true;
        QTest::newRow("original fails") << false;
    }
    void originalMediaNeverUsesProxy() {
        QFETCH(bool, available);
        TestHttpServer http;
        QVERIFY(http.base().port() != 7777);
        const QByteArray bytes("original video bytes");
        http.setFile("/original.mp4", ServedFile(bytes));
        http.setFile("/proxy.mp4", ServedFile("proxy bytes"));
        http.setJson([&](const QByteArray&, const QUrl&) {
            const QJsonObject asset{{"id", "asset"}, {"get_url", available ? "/original.mp4" : "/missing.mp4"},
                {"size", bytes.size()}, {"content_type", "video/mp4"}, {"proxy_status", "ready"},
                {"proxy_url", "/proxy.mp4?v=proxy"}};
            return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson();
        });
        QTemporaryDir dir;
        nt::assets::MediaProtection protection{nt::server::AssetCacheRoot(dir.path())};
        nt::assets::ResolvedMediaFile result;
        auto thread = std::unique_ptr<QThread>(QThread::create([&] {
            nt::server::SessionRpcClient client(http.base());
            result = nt::assets::resolveOriginalMedia(client, "asset", protection);
        }));
        const auto join = qScopeGuard([&] { thread->requestInterruption(); thread->wait(); });
        thread->start();
        QTRY_VERIFY_WITH_TIMEOUT(thread->isFinished(), 5000);
        thread->wait();
        QCOMPARE(result.ok(), available);
        if (available) {
            QVERIFY(QDir::fromNativeSeparators(result.path).contains("/original/"));
            QFile file(result.path); QVERIFY(file.open(QIODevice::ReadOnly)); QCOMPARE(file.readAll(), bytes);
        } else { QVERIFY(!result.error.isEmpty()); }
        QCOMPARE(http.countRequests("GET", "/proxy.mp4"), 0);
        QCOMPARE(http.countRequests("GET", "/trpc/assets.get"), 1);
    }
    void libraryOriginalComesFromTheHost_data() {
        QTest::addColumn<bool>("available");
        QTest::newRow("original") << true;
        QTest::newRow("missing") << false;
    }
    void libraryOriginalComesFromTheHost() {
        QFETCH(bool, available);
        QTemporaryDir cache;
        auto transport = std::make_unique<OriginalTransport>(available);
        const auto bodies = transport->bodies;
        remote::Options options;
        options.baseUrl = "http://127.0.0.1:7777";
        options.cacheRoot = cache.path().toStdString();
        options.sharedFolders = {cache.filePath("no-shared-folder").toStdString()};
        options.accountKey = "account";
        options.transport = std::move(transport);
        auto opened = remote::open(std::move(options), {.readAssetMedia = true});
        QVERIFY(opened);
        const auto media = nt::server::shareMediaStore(std::move(opened).value());
        FrameExporter exporter(m_testCache.root());
        exporter.setMediaHostForTest([media] { return media; });
        // No capture helper runs here: a found original ends at the helper's start, a missing one before it.
        exporter.captureForTest()->setExecutable(QDir(dirPath()).filePath("no-capture-helper"));
        exporter.captureSource({{"id", "asset"}, {"mediaType", "image"}}, {}, 0);
        QCOMPARE(exporter.state(), QString("capturing"));
        QTRY_COMPARE_WITH_TIMEOUT(exporter.state(), QString("failed"), 10000);
        if (available) {
            QVERIFY2(exporter.error().contains("frame capture", Qt::CaseInsensitive), qPrintable(exporter.error()));
            QCOMPARE(bodies->load(), 1);
        } else {
            QCOMPARE(exporter.error(), QString("The original media could not be downloaded. Reconnect and try again."));
            QCOMPARE(bodies->load(), 0);
        }
    }
    void cancellingDoesNotWaitForABlockedWorker() {
        // A Source capture can sit on another download's cache lock, which does not see an interruption.
        // native-rules #1: std::shared_ptr shared with a worker, no justification comment
        auto gate = std::make_shared<QSemaphore>();
        auto finished = std::make_shared<std::atomic_bool>(false);
        {
            FrameExporter exporter(m_testCache.root());
            exporter.startWorkerForTest([gate, finished] { gate->acquire(); finished->store(true); });
            QElapsedTimer timer;
            timer.start();
            exporter.reset();
            QVERIFY2(timer.elapsed() < 1000, "reset waited for the worker");
            QCOMPARE(exporter.state(), QStringLiteral("idle"));
        }
        gate->release();
        QTRY_VERIFY(finished->load());
    }
    void namesAndFileExists() {
        QTemporaryDir dir;
        FrameExporter exporter(m_testCache.root());
        const auto file = exporter.fileUrl(dir.path(), " a/b\\c:*?\"<>| ", "jpeg");
        QCOMPARE(file.toLocalFile(), dir.filePath("a_b_c_______.jpg"));
        QVERIFY(!exporter.fileExists(file));
        QFile output(file.toLocalFile());
        QVERIFY(output.open(QIODevice::WriteOnly));
        output.close();
        QVERIFY(exporter.fileExists(file));
    }
};
QTEST_MAIN(TestFrameExport)
#include "tst_frameexport.moc"
