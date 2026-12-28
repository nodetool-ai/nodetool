#include "model/DocumentFields.h"
#include "model/StaticTimelineSource.h"
#include "model/TimelineJson.h"
#include "server/ServerTimeline.h"
#include "server/ServerTimelineMedia.h"

#include <QFile>
#include <QDirIterator>
#include <QJsonArray>
#include <QJsonDocument>
#include <QProcess>
#include <QTemporaryDir>
#include <QThread>
#include <QtTest>
#include <array>
#include <atomic>
#include <future>
#include <mutex>

namespace {
namespace h = nodetool;
namespace remote = nodetool::media::remote;

QJsonObject document() {
    return {{"id", "seq"}, {"fps", 30}, {"width", 64}, {"height", 64}, {"durationMs", 100000},
        {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}}}},
        {"clips", QJsonArray{
            QJsonObject{{"id", "end"}, {"trackId", "v"}, {"mediaType", "image"}, {"status", "generated"},
                {"currentAssetId", QString(32, 'b')}, {"startMs", 90000}, {"durationMs", 1000}},
            QJsonObject{{"id", "head"}, {"trackId", "v"}, {"mediaType", "image"}, {"status", "generated"},
                {"currentAssetId", QString(32, 'a')}, {"startMs", 0}, {"durationMs", 1000}}}}};
}
std::string envelope(const QJsonObject& value) {
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", value}}}}).toJson(QJsonDocument::Compact).toStdString();
}
// Thread-safe scripted wire. mutex guards calls and held transfers.
struct Wire {
    std::mutex mutex;
    int metadata = 0;
    int downloads = 0;
};
// Thread-safe transport. Every body download stays pending until shutdown.
class HeldTransport final : public remote::Transport {
public:
    explicit HeldTransport(std::shared_ptr<Wire> wire) : m_wire(std::move(wire)) {}
    void send(remote::Request request, remote::Sink, remote::Reply reply, std::stop_token) override {
        if (request.url.find("timeline.get") != std::string::npos) {
            reply(remote::Response{200, {}, envelope(document())});
        } else if (request.url.ends_with("/ready")) {
            reply(remote::Response{404, {}, "{}"});
        } else if (request.url.find("assets.get") != std::string::npos) {
            { const std::lock_guard lock(m_wire->mutex); ++m_wire->metadata; }
            reply(remote::Response{200, {}, envelope({{"get_url", "/held"}, {"content_type", "image/png"},
                {"size", 10}, {"updated_at", "v1"}})});
        } else {
            const std::lock_guard lock(m_wire->mutex);
            ++m_wire->downloads;
            m_pending.push_back(std::move(reply));
        }
    }
    h::ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override {
        std::vector<remote::Reply> pending;
        { const std::lock_guard lock(m_wire->mutex); pending.swap(m_pending); }
        for (auto& reply : pending) { reply(h::detail::cancelled()); }
        return h::ShutdownStatus::Complete;
    }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
private:
    // The test driver and transports independently retain counters.
    std::shared_ptr<Wire> m_wire;
    std::vector<remote::Reply> m_pending;
};
// Thread-safe record of the first transport shutdown. Outlives the transport.
struct ShutdownProbe {
    std::atomic<bool> stopped = false;
    std::atomic<bool> stoppedOnMain = false;
    std::atomic<bool> finished = false;
};
// Thread-safe transport. Serves every asset at once and records its shutdown thread.
class ServingTransport final : public remote::Transport {
public:
    // The test reads the probe after the MediaStore has destroyed this transport.
    std::shared_ptr<ShutdownProbe> probe = std::make_shared<ShutdownProbe>();
    std::chrono::milliseconds stall{0};
    void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token) override {
        if (request.url.find("assets.get") != std::string::npos) {
            reply(remote::Response{200, {}, envelope({{"get_url", "/body"}, {"content_type", "image/png"}, {"size", 7}, {"updated_at", "v1"}})});
            return;
        }
        if (request.accept && !request.accept(200, {{"content-length", "7"}})) {
            reply(h::detail::cancelled());
            return;
        }
        sink(h::Bytes(std::vector<std::byte>(7, std::byte{'p'})), [reply](h::Result<void> written) {
            if (written) { reply(remote::Response{200, {{"content-length", "7"}}, {}}); }
            else { reply(written.error()); }
        });
    }
    h::ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override {
        if (!probe->stopped.exchange(true)) {
            const auto* application = QCoreApplication::instance();
            probe->stoppedOnMain = application && QThread::currentThread() == application->thread();
            std::this_thread::sleep_until(std::min(deadline, std::chrono::steady_clock::now() + stall));
            probe->finished = true;
        }
        return h::ShutdownStatus::Complete;
    }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
};
// Opens a remote MediaStore on the given transport. The transport lives as long as the store.
std::shared_ptr<h::MediaStore> serverHost(const QTemporaryDir& cache, std::unique_ptr<remote::Transport> transport) {
    remote::Options options;
    options.baseUrl = "http://127.0.0.1:7777";
    options.cacheRoot = cache.path().toStdString();
    options.sharedFolders = {cache.filePath("no-shared-folder").toStdString()};
    options.accountKey = "account";
    options.transport = std::move(transport);
    auto opened = remote::open(std::move(options), {.readAssetMedia = true, .readPackageMedia = true});
    if (!opened) { qFatal("server media store did not open"); }
    return nt::server::shareMediaStore(std::move(opened).value());
}
// Immutable lifetime probe. A closed model must never ask it for a reader.
class LeaseSourceProbe final : public h::detail::LeaseSource {
public:
    explicit LeaseSourceProbe(bool failedProxy = false) : m_failedProxy(failedProxy) {}
    std::uint64_t size() const noexcept override { return 1; }
    std::string_view cacheKey() const noexcept override { return "lifetime-probe"; }
    h::MediaVariant variant() const noexcept override { return m_failedProxy ? h::MediaVariant::Proxy : h::MediaVariant::Original; }
    std::string_view contentType() const noexcept override { return {}; }
    bool complete() const noexcept override { return !m_failedProxy; }
    std::unique_ptr<h::ByteReader> openReader() const override { return {}; }
    h::Op<void> whenComplete() const override {
        h::Completion<void> completion;
        auto op = completion.operation();
        if (m_failedProxy) { completion.complete(h::Error{h::Errc::NotFound, "proxy unavailable", {}}); }
        else { completion.complete({}); }
        return op;
    }
private:
    const bool m_failedProxy;
};

// Model-thread test store. Completions can be handed to a worker for delivery.
class Store final : public h::MediaStore {
public:
    struct Pending {
        h::MediaRef ref;
        h::MediaRequest request;
        h::Completion<h::MediaLease> completion;
    };
    std::vector<Pending> pending;
    std::vector<h::Completion<void>> pendingResolves;
    bool holdResolves = false;
    int resolves = 0;
    int busy = 0;
    h::Op<void> resolve(std::span<const h::MediaRef>, h::Priority) override {
        ++resolves;
        h::Completion<void> completion;
        auto op = completion.operation();
        if (holdResolves) {
            pendingResolves.push_back(std::move(completion));
        } else {
            completion.complete({});
        }
        return op;
    }
    h::Op<h::MediaLease> acquire(h::MediaRef ref, h::MediaRequest request) override {
        Pending item{std::move(ref), request, {}};
        auto op = item.completion.operation();
        if (busy > 0) {
            --busy;
            item.completion.complete(h::Error{h::Errc::Busy, "lane queue is full", {}, true});
            return op;
        }
        pending.push_back(std::move(item));
        return op;
    }
    void prefetch(h::MediaRef, h::MediaRequest) override {}
    h::Subscription watchProgress(std::shared_ptr<h::Receiver>, std::function<void(const h::MediaProgress&)>) override { return {}; }
};
nt::Timeline timeline(const std::shared_ptr<h::MediaStore>& media, std::function<bool()> signedOut = {}) {
    auto parsed = nt::parseTimeline(document());
    if (!parsed.timeline.has_value()) { qFatal("invalid timeline fixture"); }
    auto result = std::move(*parsed.timeline);
    for (auto& clip : result.clips) {
        clip.pictureLoadState = nt::MediaLoadState::Pending;
        clip.mediaPath.clear();
    }
    QJsonArray report;
    for (const auto& clip : result.clips) { report.append(QJsonObject{{"clipId", QString::fromStdString(clip.id)}, {"state", "pending"}}); }
    result.pendingMedia = nt::server::timelineMedia(media, result.clips, {{"assets", report}}, std::move(signedOut));
    return result;
}
} // namespace

nt::Timeline videoTimeline(const std::shared_ptr<h::MediaStore>& media) {
    const QJsonObject source{{"id", "seq"}, {"fps", 30}, {"width", 64}, {"height", 64}, {"durationMs", 1000},
        {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}}}},
        {"clips", QJsonArray{QJsonObject{{"id", "movie"}, {"trackId", "v"}, {"mediaType", "video"}, {"status", "generated"},
            {"currentAssetId", QString(32, 'c')}, {"startMs", 0}, {"durationMs", 1000}}}}};
    auto parsed = nt::parseTimeline(source);
    if (!parsed.timeline.has_value()) { qFatal("invalid video timeline fixture"); }
    auto result = std::move(*parsed.timeline);
    result.clips.front().pictureLoadState = nt::MediaLoadState::Pending;
    result.clips.front().audioLoadState = nt::MediaLoadState::Pending;
    result.clips.front().mediaPath.clear();
    result.pendingMedia = nt::server::timelineMedia(media, result.clips,
        {{"assets", QJsonArray{QJsonObject{{"clipId", "movie"}, {"state", "pending"}}}}}, {});
    return result;
}
std::size_t cachedPayloads(const QTemporaryDir& cache) {
    std::size_t payloads = 0;
    QDirIterator entries(cache.path(), {"*.media"}, QDir::Files, QDirIterator::Subdirectories);
    while (entries.hasNext()) { entries.next(); ++payloads; }
    return payloads;
}
// A child process: the Host's last reference drops just before the application exits.
int hostOutlivesApplication(int argc, char** argv) {
    std::shared_ptr<ShutdownProbe> probe;
    {
        const QTemporaryDir cache;
        const QCoreApplication application(argc, argv);
        auto transport = std::make_unique<ServingTransport>();
        transport->stall = std::chrono::milliseconds(300);
        probe = transport->probe;
        auto host = serverHost(cache, std::move(transport));
        host.reset();
    }
    return probe->finished ? 0 : 3;
}

// Model thread only. No test opens a socket or window.
class TestTimelineMedia : public QObject {
    Q_OBJECT
private slots:
    void documentBeforeHeldDownloads() {
        QTemporaryDir cache;
        // Both independently created transports and the assertions observe these counters.
        const auto wire = std::make_shared<Wire>();
        nt::server::ServerOpenOptions options;
        options.server = QUrl("http://127.0.0.1:7777");
        options.timelineId = "seq";
        options.cacheRoot = nt::server::AssetCacheRoot(cache.path());
        options.transport = [wire] { return std::make_unique<HeldTransport>(wire); };
        std::promise<nt::server::ServerOpenResult> promise;
        auto result = promise.get_future();
        std::jthread worker([options, promise = std::move(promise)]() mutable {
            promise.set_value(nt::server::openServerTimeline(options));
        });
        QVERIFY(result.wait_for(std::chrono::seconds(2)) == std::future_status::ready);
        auto opened = result.get();
        worker.join();
        if (!opened.timeline.has_value()) { QFAIL(qPrintable(opened.error)); }
        QCOMPARE(opened.timeline->clips.size(), 2u);
        QCOMPARE(opened.report.value("summary").toObject().value("downloadsBeforeDocument").toInt(-1), 0);
        { const std::lock_guard lock(wire->mutex); QCOMPARE(wire->metadata, 0); QCOMPARE(wire->downloads, 0); }
        StaticTimelineSource model;
        model.setTimeline(*opened.timeline);
        QTRY_VERIFY(([&] { const std::lock_guard lock(wire->mutex); return wire->downloads == 2; })());
        QVERIFY(!model.snapshot()->clips.front().media.picture);
        QCOMPARE(opened.currentReport().value("assets").toArray().first().toObject().value("state").toString(), QString("pending"));
        model.clear();
    }
    void cacheFailureKeepsDocument() {
        QTemporaryDir directory;
        QFile blocker(directory.filePath("cache"));
        QVERIFY(blocker.open(QIODevice::WriteOnly));
        blocker.close();
        // Both independently created transports and the test observe these counters.
        const auto wire = std::make_shared<Wire>();
        nt::server::ServerOpenOptions options;
        options.server = QUrl("http://127.0.0.1:7777");
        options.timelineId = "seq";
        options.cacheRoot = nt::server::AssetCacheRoot(blocker.fileName());
        options.transport = [wire] { return std::make_unique<HeldTransport>(wire); };
        auto opened = std::async(std::launch::async, [options] { return nt::server::openServerTimeline(options); }).get();
        if (!opened.timeline.has_value()) { QFAIL(qPrintable(opened.error)); }
        QCOMPARE(opened.timeline->clips.size(), 2u);
        const auto entry = opened.report.value("assets").toArray().first().toObject();
        QCOMPARE(entry.value("state").toString(), QString("error"));
        QCOMPARE(entry.value("code").toString(), QString("Internal"));
        const std::lock_guard lock(wire->mutex);
        QCOMPARE(wire->downloads, 0);
        QCOMPARE(wire->metadata, 0);
    }
    void placeholderSwitchesOnModelThread() {
        QTemporaryDir files;
        QFile file(files.filePath("image"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        QCOMPARE(file.write("picture"), 7);
        file.close();
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        std::atomic<bool> wrongThread = false;
        connect(&model, &TimelineSource::sourceChanged, &model, [&] {
            if (QThread::currentThread() != model.thread()) { wrongThread = true; }
        }, Qt::DirectConnection);
        model.setTimeline(timeline(host));
        QVERIFY(!model.snapshot()->clips.back().media.picture);
        QTRY_COMPARE(host->pending.size(), 2u);
        auto completion = host->pending.front().completion;
        std::jthread worker([completion, path = file.fileName().toStdString()] {
            completion.complete(h::MediaLease::openLocal(path));
        });
        worker.join();
        QTRY_VERIFY(model.snapshot()->clips.back().media.picture);
        QVERIFY(!wrongThread.load());
        QVERIFY(model.snapshot()->clips.back().pictureLoadState == nt::MediaLoadState::Ready);
        QVERIFY(!model.snapshot()->clips.back().mediaPath.empty());
        QCOMPARE(host->resolves, 1);
        model.clear();
    }
    void playheadAcquiresFirst_data() {
        QTest::addColumn<double>("playhead");
        QTest::addColumn<char>("asset");
        QTest::newRow("start") << 0.0 << 'a';
        QTest::newRow("end") << 90000.0 << 'b';
    }
    void playheadAcquiresFirst() {
        QFETCH(double, playhead);
        QFETCH(char, asset);
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        model.setMediaPlayhead(playhead);
        model.setTimeline(timeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        QCOMPARE(host->pending.front().ref.id, std::string(32, asset));
        QCOMPARE(host->pending.front().request.priority, h::Priority::Interactive);
        QCOMPARE(host->pending.back().request.priority, h::Priority::Background);
    }
    void failedProxyReacquiresOriginal() {
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        model.setTimeline(timeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        // The acquired lease and completion independently retain this source.
        host->pending.front().completion.complete(h::MediaLease(std::make_shared<LeaseSourceProbe>(true)));
        QTRY_COMPARE(host->pending.size(), 3u);
        QCOMPARE(host->pending.back().ref.id, std::string(32, 'a'));
        QCOMPARE(host->pending.back().request.use, h::MediaUse::Export);
    }
    void cacheRootPinsHostPayload() {
        QTemporaryDir directory;
        h::media::cache::Cache cache({directory.path().toStdString(), "server", "user", 100, {}});
        const h::media::cache::Key key{"asset", h::MediaVariant::Original, "revision", "image/png", 7};
        {
            auto admission = cache.acquire(key);
            QVERIFY(admission);
            const QByteArray bytes("picture");
            QVERIFY(admission.value().writer->append(std::as_bytes(std::span(bytes.constData(), std::size_t(7)))));
            QVERIFY(admission.value().writer->publish());
        }
        const QString payloadPath = QString::fromStdString(cache.pathFor(key).string());
        QVERIFY(QFile::exists(payloadPath));
        const nt::server::AssetCacheRoot root(directory.path());
        {
            const auto lease = root.lease(payloadPath);
            root.evict(1, {});
            QVERIFY(QFile::exists(payloadPath));
        }
        root.evict(1, {});
        QVERIFY(!QFile::exists(payloadPath));
    }
    void userKeyUsesStableAccount() {
        const auto key = nt::server::userKeyFor(QStringLiteral("account"), QStringLiteral("first"));
        QCOMPARE(key.toStdString(), "account-" + h::media::cache::digest("account").substr(0, 24));
        QCOMPARE(nt::server::userKeyFor(QStringLiteral("account"), QStringLiteral("refreshed")), key);
        QCOMPARE(nt::server::userKeyFor(QStringLiteral("account"), QString()), key);
    }
    void errorReportsCode() {
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        auto document = timeline(host);
        const auto report = document.pendingMedia;
        StaticTimelineSource model;
        model.setTimeline(std::move(document));
        QTRY_COMPARE(host->pending.size(), 2u);
        host->pending.front().completion.complete(h::Error{h::Errc::NotFound, "missing", {}});
        QTRY_VERIFY(model.snapshot()->clips.back().pictureLoadState == nt::MediaLoadState::Failed);
        QCOMPARE(model.snapshot()->clips.back().pictureLoadError, std::string("NotFound"));
        QVERIFY(model.snapshot()->clips.back().mediaPath.empty());
        const auto entry = report->report().value("assets").toArray().last().toObject();
        QCOMPARE(entry.value("state").toString(), QString("error"));
        QCOMPARE(entry.value("code").toString(), QString("NotFound"));
    }
    void closeCancelsAndSilences() {
        QTemporaryDir directory;
        QFile file(directory.filePath("image"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("picture");
        file.close();
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        model.setTimeline(timeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        host->pending.front().completion.complete(h::MediaLease::openLocal(file.fileName().toStdString()));
        QTRY_VERIFY(model.snapshot()->clips.back().media.picture);
        const std::weak_ptr<const h::MediaLease> lease = model.snapshot()->clips.back().media.picture;
        std::weak_ptr<LeaseSourceProbe> queued;
        {
            // Producer and operation need independent ownership until delivery.
            auto source = std::make_shared<LeaseSourceProbe>();
            queued = source;
            host->pending.back().completion.complete(h::MediaLease(source));
        }
        QSignalSpy changed(&model, &TimelineSource::sourceChanged);
        model.clear();
        const auto count = changed.count();
        for (auto& pending : host->pending) {
            QVERIFY(pending.completion.stopToken().stop_requested());
            pending.completion.complete(h::Error{h::Errc::Offline, "late", {}});
        }
        QCoreApplication::processEvents();
        QCOMPARE(changed.count(), count);
        QVERIFY(!model.snapshot());
        QVERIFY(lease.expired());
        QVERIFY(queued.expired());
    }
    void closeReleasesLateLease() {
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        model.setTimeline(timeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        model.clear();
        std::weak_ptr<LeaseSourceProbe> late;
        {
            // Producer and operation need independent ownership until completion.
            auto source = std::make_shared<LeaseSourceProbe>();
            late = source;
            host->pending.back().completion.complete(h::MediaLease(source));
        }
        QVERIFY(late.expired());
        QVERIFY(!model.snapshot());
    }
    void busyRetries() {
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        host->busy = 2;
        StaticTimelineSource model;
        model.setTimeline(timeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        for (const auto& clip : model.snapshot()->clips) {
            QVERIFY(clip.pictureLoadState != nt::MediaLoadState::Failed);
        }
        model.clear();
    }
    void closedBindingKeepsSharedHost() {
        QTemporaryDir cache;
        const auto host = serverHost(cache, std::make_unique<ServingTransport>());
        const auto document = timeline(host);
        StaticTimelineSource first;
        first.setTimeline(document);
        QTRY_VERIFY(first.snapshot()->clips.front().media.picture && first.snapshot()->clips.back().media.picture);
        const auto lease = first.snapshot()->clips.front().media.picture;
        StaticTimelineSource second;
        second.setTimeline(document);
        first.clear();
        QTRY_VERIFY(second.snapshot()->clips.front().media.picture && second.snapshot()->clips.back().media.picture);
        const auto read = std::async(std::launch::async, [lease] {
            std::array<std::byte, 7> bytes{};
            return lease->openReader()->read(0, bytes, {});
        }).get();
        QVERIFY(read && read.value() == 7);
        second.clear();
    }
    void lastReleaseLeavesUiThread() {
        QTemporaryDir cache;
        auto transport = std::make_unique<ServingTransport>();
        transport->stall = std::chrono::milliseconds(200);
        const auto probe = transport->probe;
        auto host = serverHost(cache, std::move(transport));
        const auto start = std::chrono::steady_clock::now();
        host.reset();
        QVERIFY(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(10));
        QTRY_VERIFY(probe->stopped.load());
        QVERIFY(!probe->stoppedOnMain.load());
    }
    void hostShutdownEndsBeforeApplicationExit() {
        QProcess child;
        child.start(QCoreApplication::applicationFilePath(), {"--host-outlives-application"});
        QVERIFY(child.waitForFinished(10000));
        QCOMPARE(child.exitStatus(), QProcess::NormalExit);
        QCOMPARE(child.exitCode(), 0);
    }
    void videoAudioFailureKeepsPicture() {
        QTemporaryDir directory;
        QFile file(directory.filePath("movie"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("picture");
        file.close();
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        StaticTimelineSource model;
        model.setTimeline(videoTimeline(host));
        QTRY_COMPARE(host->pending.size(), 2u);
        QCOMPARE(host->pending.front().request.use, h::MediaUse::Picture);
        QCOMPARE(host->pending.back().request.use, h::MediaUse::Audio);
        host->pending.front().completion.complete(h::MediaLease::openLocal(file.fileName().toStdString()));
        QTRY_VERIFY(model.snapshot()->clips.front().media.picture);
        host->pending.back().completion.complete(h::Error{h::Errc::NotFound, "no audio", {}});
        QCoreApplication::processEvents();
        QTRY_VERIFY(model.snapshot()->clips.front().audioPath.empty());
        QTest::qWait(30);
        const auto& clip = model.snapshot()->clips.front();
        QCOMPARE(clip.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(clip.audioLoadState, nt::MediaLoadState::Failed);
        QVERIFY(clip.media.picture);
    }
    void signOutClearsAccountCache() {
        QTemporaryDir cache;
        const auto host = serverHost(cache, std::make_unique<ServingTransport>());
        std::atomic<bool> signedOut = false;
        StaticTimelineSource model;
        model.setTimeline(timeline(host, [&signedOut] { return signedOut.load(); }));
        QTRY_VERIFY(model.snapshot()->clips.front().media.picture && model.snapshot()->clips.back().media.picture);
        QCOMPARE(cachedPayloads(cache), 2u);
        signedOut = true;
        QTRY_COMPARE(cachedPayloads(cache), 0u);
        model.clear();
    }
    void signOutCancels_data() {
        QTest::addColumn<bool>("accountSwitch");
        QTest::newRow("sign-out") << false;
        QTest::newRow("account-switch") << true;
    }
    void signOutCancels() {
        QFETCH(bool, accountSwitch);
        QTemporaryDir directory;
        QFile file(directory.filePath("image"));
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("picture");
        file.close();
        // Test driver and media plan independently retain the scripted store.
        auto host = std::make_shared<Store>();
        bool signedOut = false;
        std::string accountId = "first";
        auto document = timeline(host, [&signedOut, &accountId] { return signedOut || accountId != "first"; });
        const auto report = document.pendingMedia;
        StaticTimelineSource model;
        model.setTimeline(std::move(document));
        QTRY_COMPARE(host->pending.size(), 2u);
        host->pending.front().completion.complete(h::MediaLease::openLocal(file.fileName().toStdString()));
        QTRY_VERIFY(model.snapshot()->clips.back().media.picture);
        const std::weak_ptr<const h::MediaLease> lease = model.snapshot()->clips.back().media.picture;
        if (accountSwitch) { accountId = "second"; }
        else { signedOut = true; }
        QTRY_VERIFY(host->pending.back().completion.stopToken().stop_requested());
        QTRY_VERIFY(lease.expired());
        QVERIFY(!model.snapshot()->clips.back().media.picture);
        QCOMPARE(report->report().value("assets").toArray().first().toObject().value("code").toString(), QString("SignedOut"));
    }
    void invalidAndAbsentRefsNeverStayPending() {
        const QString validId(32, 'a');
        const QString matteId(32, 'b');
        const QJsonObject raw{
            {"id", "seq"}, {"fps", 30}, {"width", 64}, {"height", 64}, {"durationMs", 5000},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}}}},
            {"clips", QJsonArray{
                // Missing currentAssetId on a generated video -> Failed (never Pending).
                QJsonObject{{"id", "missing-id"}, {"trackId", "v"}, {"mediaType", "video"},
                    {"status", "generated"}, {"startMs", 0}, {"durationMs", 1000}},
                // Invalid currentAssetId -> Failed (never Pending).
                QJsonObject{{"id", "invalid-id"}, {"trackId", "v"}, {"mediaType", "video"},
                    {"status", "generated"}, {"currentAssetId", "not-a-valid-ref"},
                    {"startMs", 1000}, {"durationMs", 1000}},
                // Draft clip expects no asset -> Unresolved (never Pending).
                QJsonObject{{"id", "draft-clip"}, {"trackId", "v"}, {"mediaType", "video"},
                    {"status", "draft"}, {"startMs", 2000}, {"durationMs", 1000}},
                // Valid primary + invalid matte -> primary Pending, matte Failed.
                QJsonObject{{"id", "bad-matte"}, {"trackId", "v"}, {"mediaType", "image"},
                    {"status", "generated"}, {"currentAssetId", validId},
                    {"generatedMatte", QJsonObject{{"assetId", "not-a-matte"}, {"status", "ready"}}},
                    {"startMs", 3000}, {"durationMs", 1000}},
                // Valid primary + generating matte -> primary Pending, matte Unresolved.
                QJsonObject{{"id", "gen-matte"}, {"trackId", "v"}, {"mediaType", "image"},
                    {"status", "generated"}, {"currentAssetId", validId},
                    {"generatedMatte", QJsonObject{{"assetId", matteId}, {"status", "generating"}}},
                    {"startMs", 4000}, {"durationMs", 1000}},
            }}};
        QTemporaryDir cache;
        auto host = std::make_shared<Store>();
        nt::server::ServerOpenOptions options;
        options.server = QUrl("http://127.0.0.1:7777");
        options.timelineId = "seq";
        options.cacheRoot = nt::server::AssetCacheRoot(cache.path());
        options.media = host;
        auto opened = nt::server::resolveTimelineDocumentMedia(options, raw);
        if (!opened.timeline.has_value()) { QFAIL(qPrintable(opened.error)); }
        const auto& tl = *opened.timeline;
        const auto* missingClip = tl.findClip("missing-id");
        const auto* invalidClip = tl.findClip("invalid-id");
        const auto* draftClip = tl.findClip("draft-clip");
        const auto* badMatteClip = tl.findClip("bad-matte");
        const auto* genMatteClip = tl.findClip("gen-matte");
        QVERIFY(missingClip && invalidClip && draftClip && badMatteClip && genMatteClip);

        QCOMPARE(missingClip->pictureLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(missingClip->audioLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(missingClip->pictureLoadError, std::string("Invalid"));
        QCOMPARE(missingClip->audioLoadError, std::string("Invalid"));

        QCOMPARE(invalidClip->pictureLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(invalidClip->audioLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(invalidClip->pictureLoadError, std::string("Invalid"));

        QCOMPARE(draftClip->pictureLoadState, nt::MediaLoadState::Unresolved);
        QCOMPARE(draftClip->audioLoadState, nt::MediaLoadState::Unresolved);
        QVERIFY(draftClip->pictureLoadError.empty());

        QCOMPARE(badMatteClip->pictureLoadState, nt::MediaLoadState::Pending);
        QCOMPARE(badMatteClip->matteLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(badMatteClip->matteLoadError, std::string("Invalid"));

        QCOMPARE(genMatteClip->pictureLoadState, nt::MediaLoadState::Pending);
        QCOMPARE(genMatteClip->matteLoadState, nt::MediaLoadState::Unresolved);
        QVERIFY(genMatteClip->matteLoadError.empty());

        // Binding must queue only the two genuinely valid primary requests (no matte requests).
        StaticTimelineSource model;
        model.setTimeline(tl);
        QTRY_COMPARE(host->pending.size(), 2u);
        for (const auto& req : host->pending) {
            QCOMPARE(req.ref.id, validId.toStdString());
            QCOMPARE(req.request.use, h::MediaUse::Picture);
        }
        model.clear();

        // Direct timelineMedia() binding with mistakenly-Pending invalid slots also settles them.
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline.has_value());
        auto direct = std::move(*parsed.timeline);
        for (auto& clip : direct.clips) {
            clip.pictureLoadState = nt::MediaLoadState::Pending;
            clip.audioLoadState = nt::MediaLoadState::Pending;
            if (!nt::doc::generatedMatteAssetId(clip.node.get()).isEmpty()) {
                clip.matteLoadState = nt::MediaLoadState::Pending;
            }
        }
        auto directHost = std::make_shared<Store>();
        direct.pendingMedia = nt::server::timelineMedia(directHost, direct.clips, {}, {});
        model.setTimeline(std::move(direct));
        QTRY_COMPARE(directHost->pending.size(), 2u);
        QTRY_COMPARE(model.snapshot()->findClip("invalid-id")->pictureLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(model.snapshot()->findClip("draft-clip")->pictureLoadState, nt::MediaLoadState::Unresolved);
        QCOMPARE(model.snapshot()->findClip("bad-matte")->matteLoadState, nt::MediaLoadState::Failed);
        QCOMPARE(model.snapshot()->findClip("gen-matte")->matteLoadState, nt::MediaLoadState::Unresolved);
        model.clear();
    }
    void overlappingBindingsPublishPendingGenerations() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const auto writeMedia = [&](const QString& name) {
            const QString path = dir.filePath(name);
            QFile file(path);
            if (!file.open(QIODevice::WriteOnly)) { qFatal("cannot create test media file"); }
            file.write(name.toUtf8());
            file.close();
            return path.toStdString();
        };
        const std::string p1Path = writeMedia("gen1.png");
        const std::string p2Path = writeMedia("gen2.png");
        const std::string p5Path = writeMedia("gen5.png");
        auto p1Open = h::MediaLease::openLocal(p1Path);
        auto p2Open = h::MediaLease::openLocal(p2Path);
        auto p5Open = h::MediaLease::openLocal(p5Path);
        QVERIFY(p1Open.has_value());
        QVERIFY(p2Open.has_value());
        QVERIFY(p5Open.has_value());
        const std::string p1Key(p1Open.value().cacheKey());
        const std::string p2Key(p2Open.value().cacheKey());
        const std::string p5Key(p5Open.value().cacheKey());
        QVERIFY(!p1Key.empty());
        QVERIFY(p2Key != p1Key);
        QVERIFY(p5Key != p1Key);

        const QJsonObject raw{
            {"id", "seq"}, {"fps", 30}, {"width", 64}, {"height", 64}, {"durationMs", 1000},
            {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}}}},
            {"clips", QJsonArray{QJsonObject{
                {"id", "hero"}, {"trackId", "v"}, {"mediaType", "image"}, {"status", "generated"},
                {"currentAssetId", QString(32, 'a')}, {"startMs", 0}, {"durationMs", 1000}}}}};
        auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline.has_value());
        const auto baseClips = parsed.timeline->clips;

        QObject owner;
        nt::Clip live = baseClips.front();
        std::uint64_t highWaterGen = 0;
        int rejectedCount = 0;
        int deliveredCount = 0;
        const auto applyUpdate = [&](const nt::Clip& incoming) {
            ++deliveredCount;
            if (highWaterGen > 0 && incoming.pictureRequestGeneration > 0 &&
                incoming.pictureRequestGeneration < highWaterGen) {
                ++rejectedCount;
                return;
            }
            if (incoming.pictureLoadState == nt::MediaLoadState::Pending &&
                !incoming.media.picture && incoming.mediaPath.empty() &&
                live.pictureReady()) {
                highWaterGen = std::max(highWaterGen, incoming.pictureRequestGeneration);
                live.pictureRequestGeneration = highWaterGen;
                return;
            }
            live = incoming;
            highWaterGen = std::max(highWaterGen, incoming.pictureRequestGeneration);
            live.pictureRequestGeneration = highWaterGen;
        };

        // 1. Binding gen 1 publishes its pending generation immediately on bind(), then becomes Ready.
        auto store1 = std::make_shared<Store>();
        auto binding1 = nt::server::timelineMedia(store1, baseClips, {}, {})->bind(owner, applyUpdate, 0.0);
        const std::uint64_t gen1 = highWaterGen;
        QVERIFY(gen1 > 0);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Pending);
        QTRY_COMPARE(store1->pending.size(), 1u);
        store1->pending.front().completion.complete(std::move(p1Open));
        QTRY_COMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(live.mediaPath, p1Key);
        QVERIFY(live.media.picture != nullptr);
        const auto p1Lease = live.media.picture;

        // 2. Binding gen 2 starts (delayed acquire): advances highWaterGen while keeping gen 1 picture Ready.
        auto store2 = std::make_shared<Store>();
        auto binding2 = nt::server::timelineMedia(store2, baseClips, {}, {})->bind(owner, applyUpdate, 0.0);
        const std::uint64_t gen2 = highWaterGen;
        QVERIFY(gen2 > gen1);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(live.media.picture, p1Lease);
        QTRY_COMPARE(store2->pending.size(), 1u);

        // 3. Binding gen 3 starts with resolve() still held: MUST publish gen 3 immediately before resolve finishes.
        auto store3 = std::make_shared<Store>();
        store3->holdResolves = true;
        auto binding3 = nt::server::timelineMedia(store3, baseClips, {}, {})->bind(owner, applyUpdate, 0.0);
        const std::uint64_t gen3 = highWaterGen;
        QVERIFY(gen3 > gen2);
        QCOMPARE(store3->pendingResolves.size(), 1u);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(live.media.picture, p1Lease);

        // 4. Delayed gen 2 completion arrives before gen 3 resolves: rejected because gen2 < gen3.
        const int beforeGen2 = deliveredCount;
        store2->pending.front().completion.complete(std::move(p2Open));
        QTRY_VERIFY(deliveredCount > beforeGen2);
        QCOMPARE(rejectedCount, 1);
        QCOMPARE(live.media.picture, p1Lease);
        QCOMPARE(live.mediaPath, p1Key);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(highWaterGen, gen3);

        // 5. Delayed gen 4 failure after gen 5 starts (with gen 5 resolve held) cannot clear usable picture.
        auto store4 = std::make_shared<Store>();
        auto binding4 = nt::server::timelineMedia(store4, baseClips, {}, {})->bind(owner, applyUpdate, 0.0);
        const std::uint64_t gen4 = highWaterGen;
        QVERIFY(gen4 > gen3);
        QTRY_COMPARE(store4->pending.size(), 1u);

        auto store5 = std::make_shared<Store>();
        store5->holdResolves = true;
        auto binding5 = nt::server::timelineMedia(store5, baseClips, {}, {})->bind(owner, applyUpdate, 0.0);
        const std::uint64_t gen5 = highWaterGen;
        QVERIFY(gen5 > gen4);
        QCOMPARE(store5->pendingResolves.size(), 1u);

        const int beforeGen4Fail = deliveredCount;
        store4->pending.front().completion.complete(h::Error{h::Errc::NotFound, "stale-failure", {}});
        QTRY_VERIFY(deliveredCount > beforeGen4Fail);
        QCOMPARE(rejectedCount, 2);
        QCOMPARE(live.media.picture, p1Lease);
        QCOMPARE(live.mediaPath, p1Key);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QVERIFY(live.pictureLoadError.empty());
        QCOMPARE(highWaterGen, gen5);

        // 6. Release gen 5 resolve and complete gen 5: updates live picture cleanly.
        store5->pendingResolves.front().complete({});
        QTRY_COMPARE(store5->pending.size(), 1u);
        store5->pending.front().completion.complete(std::move(p5Open));
        QTRY_COMPARE(live.mediaPath, p5Key);
        QCOMPARE(live.pictureLoadState, nt::MediaLoadState::Ready);
        QCOMPARE(live.pictureRequestGeneration, gen5);

        binding5.reset();
        binding4.reset();
        binding3.reset();
        binding2.reset();
        binding1.reset();
    }
};
int main(int argc, char** argv) {
    if (argc == 2 && std::string_view(argv[1]) == "--host-outlives-application") { return hostOutlivesApplication(argc, argv); }
    QCoreApplication application(argc, argv);
    TestTimelineMedia test;
    QTEST_SET_MAIN_SOURCE_PATH
    return QTest::qExec(&test, argc, argv);
}
#include "tst_timelinemedia.moc"
