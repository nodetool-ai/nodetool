// The tracks region (M2) in an offscreen window: the QML module loaded into a
// QQuickView on the offscreen platform with the software scene graph, so no
// window ever appears on screen. Synthetic Qt wheel, native-gesture and mouse
// events drive it; the assertions read the view state, the models and the
// item tree.
//
// Cases copied from the web tests in web/src/components/timeline/Tracks/__tests__/:
// TracksRegionWheelZoom, TracksRegionHorizontalVirtualization,
// TracksRegionVirtualization, TimelineScrollbar and timelineWheel.
#include "TestAssetCacheRoot.h"
#include "JsonTestEdit.h"
#include "TestDocument.h"
#include "measure/StressDocument.h"
#include "model/LaneClipModel.h"
#include "aiassist/AssistController.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "qt-json/DocumentJson.h"
#include "model/TrackWindowModel.h"
#include "audio/automation/AutomationController.h"
#include "preview/FfmpegSource.h"
#include <QSemaphore>
#include <QThreadPool>
#include "edit/ClipGestureController.h"
#include "edit/transitions/TransitionEdits.h"
#include "edit/trim/TrimMode.h"
#include "app/EditRegistry.h"
#include "app/MenuRegistry.h"
#include <QScopeGuard>
#include "edit/EditActions.h"
#include "playback/PlaybackClock.h"
#include "preview/PreviewCompositor.h"
#ifdef Q_OS_LINUX
#include "preview/hw/HwWindow.h"
#include <QDir>
#endif
#include "ui/BenchMedia.h"
#include "ui/MediaPreviews.h"
#include "server/AutosaveController.h"
#include "server/CacheRoot.h"
#include "TestHttpServer.h"
#include "ui/RulerCanvas.h"
#include "ui/TimelineGestureArea.h"
#include "ui/TimelineViewState.h"
#include "ui/TimelineWheel.h"

#include <QGuiApplication>
#include <QFile>
#include <QKeyEvent>
#include <QUndoStack>
#include <QJsonArray>
#include <QElapsedTimer>
#include <QProcess>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QQmlComponent>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNativeGestureEvent>
#include <QPointer>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickView>
#include <QQuickItemGrabResult>
#include <QRandomGenerator>
#include <QSignalSpy>
#include <QScopeGuard>
#include <QTest>
#include <QWheelEvent>
#include <QAbstractItemModelTester>
#include "ui/ClipChromeLayer.h"
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <rhi/qrhi.h>
#include <qpa/qwindowsysteminterface.h>

#ifdef Q_OS_UNIX
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <csignal>
#include <cstdio>
#include <condition_variable>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#endif

#include <atomic>
#include <thread>
#include <QTemporaryDir>
#include "account/CloudTimelineSaver.h"
#include "nodetool/account/account_session.h"
#include "nodetool/account/cloud_drafts.h"
#include "nodetool/account/crypto.h"
#include "nodetool/account/http_transport.h"
#include "nodetool/account/storage.h"
#include "test_support.h"
#include "nodetool/account/qt/AccountServers.h"
#include "nodetool/account/qt/CloudDocument.h"

#include <cmath>
#include <functional>
#include <memory>

using namespace nt::ui;

namespace {

constexpr int kRegionWidth = 1600;
constexpr int kRegionHeight = 600;
constexpr double kHeaderWidth = 320;
constexpr double kToolbar = 40; // TimelineMetrics.toolbarHeight
constexpr double kRuler = 40;  // TimelineMetrics.rulerHeight

struct Layout {
    int tracks = 0;
    int clipsPerTrack = 0;
    double clipStepMs = 1000;
    double clipDurationMs = 800;
    double clipStart(int k) const { return k * clipStepMs; }
};

bool writeSourceVideo(const QString& path, int frames) {
    QFile video(path);
    if (!video.open(QIODevice::WriteOnly)) { return false; }
    const QByteArray header("YUV4MPEG2 W2 H2 F1:1 Ip A1:1 C420jpeg\n");
    if (video.write(header) != header.size()) { return false; }
    for (int i = 0; i < frames; ++i) {
        if (video.write("FRAME\n") != 6 || video.write(QByteArray(6, '\x7f')) != 6) { return false; }
    }
    return video.flush();
}

// The fixture as the document JSON the server sends, parsed the way a load
// parses it, so the raw JSON the edits work on is there (D4).
QJsonObject makeTimelineJson(const Layout& layout) {
    QJsonArray tracks;
    QJsonArray clips;
    for (int i = 0; i < layout.tracks; ++i) {
        const QString trackId = QStringLiteral("track-%1").arg(i);
        const bool audio = i % 4 == 3;
        tracks.append(QJsonObject{{"id", trackId},
                                  {"name", QStringLiteral("Track %1").arg(i)},
                                  {"type", audio ? "audio" : "video"},
                                  {"index", i},
                                  {"visible", true},
                                  {"locked", false},
                                  {"muted", false}});
        for (int k = 0; k < layout.clipsPerTrack; ++k) {
            clips.append(QJsonObject{{"id", QStringLiteral("c-%1-%2").arg(i).arg(k)},
                                     {"trackId", trackId},
                                     {"name", QStringLiteral("Clip %1").arg(k)},
                                     {"startMs", layout.clipStart(k)},
                                     {"durationMs", layout.clipDurationMs},
                                     {"mediaType", audio ? "audio" : "video"},
                                     {"sourceType", "imported"},
                                     {"status", "generated"},
                                     {"versions", QJsonArray()},
                                     {"notModelled", QJsonObject{{"kept", k}}}});
        }
    }
    return {{"id", "ui"},       {"name", "ui"},     {"fps", 30},          {"width", 1920},
            {"height", 1080},   {"durationMs", layout.clipsPerTrack * layout.clipStepMs},
            {"tracks", tracks}, {"clips", clips},   {"markers", QJsonArray()}};
}

nt::Timeline parseTimeline(const QJsonObject& doc) {
    nt::ParseResult parsed = nt::parseTimelineJson(QJsonDocument(doc).toJson());
    if (!parsed.timeline) qFatal("fixture does not parse: %s", qPrintable(parsed.error));
    return *parsed.timeline;
}

nt::Timeline makeTimeline(const Layout& layout) {
    return parseTimeline(makeTimelineJson(layout));
}

// A signed-in account, a cloud server that holds one timeline and refuses
// nothing, and the local drafts in memory, for CloudTimelineSaver.
constexpr const char* kCloud = "https://nt.example";

// One draft row per document, as the local server keeps them. Thread-safe:
// `mutex_` guards the rows.
class MemoryDrafts final : public nodetool::account::DraftStore {
public:
    std::atomic<bool> rejectWrites{false};
    std::optional<std::string> put(const nodetool::account::CloudDocumentKey& key,
                                   const nodetool::account::CloudBase& base, const std::string& draft) override {
        const std::lock_guard lock(mutex_);
        if (rejectWrites.load()) { return std::nullopt; }
        rows_[key.documentId] = {key, "d" + std::to_string(++next_), base, draft, {}, {}};
        return rows_[key.documentId].draftId;
    }
    std::optional<nodetool::account::AcceptOutcome> accept(const nodetool::account::CloudDocumentKey& key,
                                                           const std::string& draftId,
                                                           const nodetool::account::CloudBase&,
                                                           const nodetool::account::CloudBase& base, const std::string&,
                                                           const nodetool::account::CloudDocumentOptions&) override {
        const std::lock_guard lock(mutex_);
        const auto it = rows_.find(key.documentId);
        if (it == rows_.end()) return nodetool::account::AcceptOutcome::NoDraft;
        if (it->second.draftId == draftId) {
            rows_.erase(it);
            return nodetool::account::AcceptOutcome::Deleted;
        }
        it->second.base = base;
        return nodetool::account::AcceptOutcome::Rebased;
    }
    bool markUnsent(const nodetool::account::CloudDocumentKey&, const std::string&, const std::string&) override {
        return true;
    }
    nodetool::account::DraftLoad load(const nodetool::account::CloudDocumentKey& key) override {
        const std::lock_guard lock(mutex_);
        const auto it = rows_.find(key.documentId);
        return {true, it == rows_.end() ? std::nullopt : std::optional<nodetool::account::StoredDraft>(it->second)};
    }
    nodetool::account::DraftList list(const std::string&, const std::string&) override {
        const std::lock_guard lock(mutex_);
        nodetool::account::DraftList out{true, {}};
        for (const auto& [id, row] : rows_) out.drafts.push_back(row);
        return out;
    }

private:
    std::mutex mutex_;
    std::map<std::string, nodetool::account::StoredDraft> rows_;
    int next_ = 0;
};

// Forwards to the rig's drafts, which outlive every saver of a test.
// Thread-safe: the target is.
class RigDrafts final : public nodetool::account::DraftStore {
public:
    explicit RigDrafts(DraftStore& target) : t_(target) {}
    std::optional<std::string> put(const nodetool::account::CloudDocumentKey& k, const nodetool::account::CloudBase& b,
                                   const std::string& d) override { return t_.put(k, b, d); }
    std::optional<nodetool::account::AcceptOutcome> accept(const nodetool::account::CloudDocumentKey& k,
                                                           const std::string& id, const nodetool::account::CloudBase& s,
                                                           const nodetool::account::CloudBase& b, const std::string& r,
                                                           const nodetool::account::CloudDocumentOptions& o) override {
        return t_.accept(k, id, s, b, r, o);
    }
    bool markUnsent(const nodetool::account::CloudDocumentKey& k, const std::string& id, const std::string& r) override {
        return t_.markUnsent(k, id, r);
    }
    nodetool::account::DraftLoad load(const nodetool::account::CloudDocumentKey& k) override { return t_.load(k); }
    nodetool::account::DraftList list(const std::string& s, const std::string& a) override { return t_.list(s, a); }

private:
    DraftStore& t_;
};

// The cloud: the capabilities, the timeline, and an update that is offline,
// so every edit stays in the local drafts. Thread-safe: it holds no state.
class OfflineCloud final : public nodetool::account::HttpTransport {
public:
    nodetool::account::HttpResponse send(const nodetool::account::HttpRequest& request) override {
        if (request.url.find("/api/sync/capabilities") != std::string::npos) {
            return {200, R"({"protocol_version":1,"min_client_protocol_version":1,"kinds":{)"
                         R"("timeline":{"read":[1],"write":[1],"modes":["whole"]}}})"};
        }
        if (request.url.find("timeline.get") != std::string::npos) {
            return {200, R"({"result":{"data":{"id":"t1","name":"Cut","updatedAt":"r1"}}})"};
        }
        return {503, "{}"};
    }
};

// Thread affinity: the test thread. Owns the session, shared with the
// savers' documents as the app shares it.
struct CloudSaverRig {
    account_test::TempDir data;
    nodetool::account::MemorySecretStore keychain;
    account_test::FakeClock clock;
    account_test::FakeTokenServer server{clock};
    std::shared_ptr<nodetool::account::AccountSession> session;
    MemoryDrafts drafts;

    CloudSaverRig() {
        nodetool::account::AccountSessionOptions options;
        options.dataDir = data.path();
        options.serverOrigin = kCloud;
        options.userId = "u1";
        options.nowMs = clock.fn();
        server.addCode("code", "u1", "Ada");
        const auto tokens = server.exchangeCode({"code", "v", "http://127.0.0.1/callback", kCloud});
        nodetool::account::recordSignIn(keychain, options, tokens.tokens);
        // Shared with each CloudDocument the savers open, as the app shares it.
        session = std::make_shared<nodetool::account::AccountSession>(keychain, server, options);
    }

    // Leaves `draft` in the local drafts, as a window closed with edits unsent.
    void keep(const std::string& draft) {
        drafts.put({nodetool::account::serverKey(kCloud), session->accountId(), "timeline", "t1"}, {"r1", "h1"}, draft);
    }

    nt::account::CloudTimelineOptions options() {
        nt::account::CloudTimelineOptions options;
        options.saveIdleMs = 20;
        options.origin = QUrl(kCloud);
        options.timelineId = "t1";
        options.role = "owner";
        options.localServer = QUrl("http://127.0.0.1:1");
        options.draftStore = [this] { return std::make_unique<RigDrafts>(drafts); };
        options.transport = [] { return std::make_unique<OfflineCloud>(); };
        return options;
    }
};

void collect(QQuickItem* item, const std::function<void(QQuickItem*)>& fn) {
    fn(item);
    for (QQuickItem* child : item->childItems()) collect(child, fn);
}

void dropDeferredDeletes() {
    QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
}

#ifdef Q_OS_UNIX
class StalledLocalIo {
    struct State {
        std::mutex mutex;
        std::condition_variable changed;
        bool released = false;
        std::atomic<int> entered{0};
    };
    // native-rules #1: std::shared_ptr without a comment saying why unique ownership is impossible
    std::shared_ptr<State> m_state = std::make_shared<State>();

public:
    StalledLocalIo(const QStringList& paths, const QByteArray& operation, bool firstOnly = false) {
        setLocalIoStallForTesting([state = m_state, paths, operation, firstOnly](const char* op, const QString& path) {
            if (operation != op || !paths.contains(path)) return;
            std::unique_lock lock(state->mutex);
            if (firstOnly && state->entered.load() > 0) {
                return;
            }
            ++state->entered;
            // A final bound also protects the red run from a broken watchdog.
            state->changed.wait_for(lock, std::chrono::seconds(15), [&state]() { return state->released; });
        });
    }
    ~StalledLocalIo() {
        setLocalIoStallForTesting({});
        release();
    }
    int entered() const { return m_state->entered.load(); }
    void release() {
        std::scoped_lock lock(m_state->mutex);
        m_state->released = true;
        m_state->changed.notify_all();
    }
};

class FifoDescriptor {
public:
    explicit FifoDescriptor(int fd) : m_fd(fd) {}
    ~FifoDescriptor() {
        if (m_fd >= 0) {
            ::close(m_fd);
        }
    }
    FifoDescriptor(const FifoDescriptor&) = delete;
    FifoDescriptor& operator=(const FifoDescriptor&) = delete;
    FifoDescriptor(FifoDescriptor&& other) noexcept : m_fd(std::exchange(other.m_fd, -1)) {}
    FifoDescriptor& operator=(FifoDescriptor&& other) noexcept {
        if (this != &other) {
            FifoDescriptor old(std::exchange(m_fd, std::exchange(other.m_fd, -1)));
        }
        return *this;
    }
    int get() const { return m_fd; }

private:
    int m_fd;
};

// The writer releases a blocked old-code syscall even when an assertion fails.
class StalledFifo {
public:
    std::atomic<bool> connected{false};
    std::atomic<bool> sent{false};

    StalledFifo(const QByteArray& path, bool connectWriter, const QByteArray& bytes = {})
        : m_thread([this, path = path.toStdString(), connectWriter, bytes = bytes.toStdString()](std::stop_token stop) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(8);
            int fd = -1;
            while (std::chrono::steady_clock::now() < deadline) {
                if (connectWriter || stop.stop_requested()) {
                    fd = ::open(path.c_str(), O_WRONLY | O_NONBLOCK);
                    if (fd >= 0) break;
                    if (stop.stop_requested()) return;
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
            if (fd < 0) return;
            FifoDescriptor writer(fd);
            connected = true;
            sent = bytes.empty() || ::write(writer.get(), bytes.data(), bytes.size()) == static_cast<ssize_t>(bytes.size());
            while (!stop.stop_requested() && std::chrono::steady_clock::now() < deadline) {
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
        }) {}
    ~StalledFifo() { release(); }
    void release() { m_thread.request_stop(); }
    StalledFifo(const StalledFifo&) = delete;
    StalledFifo& operator=(const StalledFifo&) = delete;

private:
    std::jthread m_thread;
};
#endif

}  // namespace

class TestTracksUi : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_testCache;

    TimelineModel* model = nullptr;
    PlaybackClock* clock = nullptr;
    std::unique_ptr<QQuickView> view;
    QQuickItem* region = nullptr;
    TimelineViewState* vs = nullptr;
    TrackWindowModel* rows = nullptr;
    Layout layout;

    void load(const Layout& l, double initialMsPerPx = 0, double initialScroll = 0) {
        unload();
        layout = l;
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        model->setTimeline(makeTimeline(l));
        clock->setDurationMs(model->contentEndMs());
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        QVERIFY2(view->status() == QQuickView::Ready, qPrintable(view->errors().isEmpty() ? QString() : view->errors().first().toString()));
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        QVERIFY(vs && rows);
        // Seed before exposure so setup does not render the entire fitted timeline first.
        if (initialMsPerPx > 0) {
            vs->setViewportWidthPx(kRegionWidth - kHeaderWidth);
            vs->zoomTo(initialMsPerPx, 0);
            vs->setScrollLeftPx(initialScroll);
            vs->flush();
        }
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        frame();
        if (initialMsPerPx > 0) {
            QCOMPARE(vs->msPerPx(), initialMsPerPx);
            QCOMPARE(vs->scrollLeftPx(), initialScroll);
        }
    }

    void unload() {
        view.reset();
        // native-rules #2: naked delete of an object that has the parent this
        delete model;
        // native-rules #2: naked delete of an object that has the parent this
        delete clock;
        model = nullptr;
        clock = nullptr;
        dropDeferredDeletes();
    }

    // Renders one frame: polish (the view state's flush), sync, render.
    void frame() {
        QSignalSpy swapped(view.get(), &QQuickWindow::frameSwapped);
        view->update();
        QVERIFY(swapped.wait(2000));
        dropDeferredDeletes();
    }

    // A zoom set the way the web tests seed it: msPerPx with the playhead at 0
    // and the scroll at `scroll`.
    void seed(double msPerPx, double scroll) {
        vs->zoomTo(msPerPx, 0);
        vs->setScrollLeftPx(scroll);
        frame();
        QCOMPARE(vs->msPerPx(), msPerPx);
        QCOMPARE(vs->scrollLeftPx(), scroll);
    }

    // In region coordinates.
    QPointF lanesPoint(double viewportX, double rowsY = 20) const {
        return {kHeaderWidth + viewportX, kToolbar + kRuler + rowsY};
    }

    // Qt deltas: a trackpad pixel delta (Qt sign) or a mouse notch angle.
    void wheel(QPointF pos, QPoint pixelDelta, QPoint angleDelta, Qt::KeyboardModifiers mods = {}) {
        QWheelEvent ev(pos, view->mapToGlobal(pos), pixelDelta, angleDelta, Qt::NoButton, mods, Qt::NoScrollPhase,
                       false);
        QCoreApplication::sendEvent(view.get(), &ev);
    }

    void pinch(QPointF pos, double value) {
        // native-rules #14: test-only static
        static const QPointingDevice* touchpad = [] {
            // native-rules #2: naked new, never freed after registerInputDevice
            auto* d = new QPointingDevice(QStringLiteral("test touchpad"), 4242, QInputDevice::DeviceType::TouchPad,
                                          QPointingDevice::PointerType::Finger, QInputDevice::Capability::Position, 2,
                                          0);
            QWindowSystemInterface::registerInputDevice(d);
            return d;
        }();
        QNativeGestureEvent ev(Qt::ZoomNativeGesture, touchpad, 2, pos, pos, view->mapToGlobal(pos), value, {}, 0);
        QCoreApplication::sendEvent(view.get(), &ev);
    }

    // Delegates are not QObject children of the region, so search the item tree.
    QQuickItem* itemNamed(const QString& name) const {
        QQuickItem* found = nullptr;
        collect(region, [&](QQuickItem* it) {
            if (!found && it->objectName() == name) found = it;
        });
        return found;
    }

    QList<QQuickItem*> itemsNamed(const QString& prefix) const {
        QList<QQuickItem*> out;
        collect(region, [&](QQuickItem* it) {
            if (it->objectName().startsWith(prefix)) out.append(it);
        });
        return out;
    }

    // The clips a correct culling keeps: every clip of every row in the track
    // window that intersects the clip window, computed from the fixture.
    int expectedClipItems() const {
        const ClipWindow w = vs->clipWindow();
        int perTrack = 0;
        for (int k = 0; k < layout.clipsPerTrack; ++k) {
            if (clipInWindow(layout.clipStart(k), layout.clipDurationMs, w)) ++perTrack;
        }
        return perTrack * (rows->windowEnd() - rows->windowStart());
    }

    QList<LaneClipModel*> laneModels() const {
        QList<LaneClipModel*> out;
        for (QQuickItem* lane : itemsNamed(QStringLiteral("trackLane-"))) {
            if (auto* m = lane->property("clipModel").value<LaneClipModel*>()) out.append(m);
        }
        return out;
    }


    // ── M4 helpers ──
    ClipGestureController* controller() const {
        return region->findChild<ClipGestureController*>(QStringLiteral("clipGestures"));
    }
    QPoint clipPoint(const QString& id, double localX, double localY = 20) {
        QQuickItem* c = itemNamed(QStringLiteral("clip-") + id);
        if (!c) qFatal("no clip %s", qPrintable(id));
        return c->mapToScene(QPointF(localX, localY)).toPoint();
    }
    void drag(QPoint from, QPoint to, int steps, Qt::KeyboardModifiers pressMods = {},
              Qt::KeyboardModifiers releaseMods = {}) {
        QTest::mousePress(view.get(), Qt::LeftButton, pressMods, from);
        for (int i = 1; i <= steps; ++i) {
            QTest::mouseEvent(QTest::MouseMove, view.get(), Qt::NoButton, pressMods, from + (to - from) * i / steps);
        }
        QTest::mouseRelease(view.get(), Qt::LeftButton, releaseMods, to);
        frame();
    }
    QJsonObject clipJson(const QString& id) const {
        for (const QJsonValue& v : model->clipsJson())
            if (v.toObject().value("id").toString() == id) return v.toObject();
        return {};
    }
    static QVariantList webShortcutGroups(const QVariantMap& sheet) {
        auto groups = sheet.value("groups").toList();
        groups.removeIf([](const QVariant& group) {
            return group.toMap().value("title").toString() == "Extensions";
        });
        return groups;
    }
    QJsonArray toJsonArray(const nt::edit::ClipList& clips) const {
        QJsonArray out;
        for (const auto& c : clips) out.append(c);
        return out;
    }
    void key(int k, Qt::KeyboardModifiers mods = {}, const QString& text = {}, bool autoRepeat = false) {
        QKeyEvent press(QEvent::KeyPress, k, mods, text, autoRepeat);
        QCoreApplication::sendEvent(view.get(), &press);
        QKeyEvent release(QEvent::KeyRelease, k, mods, text, autoRepeat);
        QCoreApplication::sendEvent(view.get(), &release);
        frame();
    }

    static void registryModes() {
        QTest::addColumn<bool>("registered");
        QTest::newRow("builtins") << true;
        QTest::newRow("fallback") << false;
    }

private slots:
    void a9MixerRowsExposeOnlyRequestedDeviceFields() {
        const QJsonObject raw{{"id", "a"}, {"name", "Keys"}, {"type", "midi"}, {"volumeDb", -8.0}, {"pan", 0.4},
            {"muted", true}, {"solo", true}, {"automationMode", "touch"}, {"automation", QJsonArray{QJsonObject{}}},
            {"instrument", QJsonObject{{"type", "vst"}, {"plugin", QJsonObject{{"name", "Piano"}}}}},
            {"effects", QJsonArray{QJsonObject{{"id", "gain"}, {"type", "gain"}, {"enabled", true}},
                                   QJsonObject{{"id", "vst"}, {"type", "vst"}, {"enabled", false},
                                               {"plugin", QJsonObject{{"name", "Echo"}}}}}}};
        const auto row = MixerChannelRow::fromTrack(nt::schema::TimelineTrack::fromJson(raw));
        QCOMPARE(row.id(), QString("a"));
        QCOMPARE(row.name(), QString("Keys"));
        QCOMPARE(row.type(), QString("midi"));
        QCOMPARE(row.volumeDb(), -8.0);
        QCOMPARE(row.pan(), 0.4);
        QVERIFY(row.muted() && row.solo() && row.hasAutomation());
        QCOMPARE(row.automationMode(), QString("touch"));
        QCOMPARE(row.instrument().type(), QString("vst"));
        QCOMPARE(row.instrument().plugin().name(), QString("Piano"));
        const auto effects = row.effects();
        QCOMPARE(effects.size(), 2);
        QCOMPARE(effects[0].id(), QString("gain"));
        QVERIFY(effects[0].enabled());
        QVERIFY(!effects[1].enabled());
        QCOMPARE(effects[1].plugin().name(), QString("Echo"));
        const MixerChannelRow empty;
        QCOMPARE(empty.volumeDb(), 0.0);
        QCOMPARE(empty.pan(), 0.0);
        QCOMPARE(empty.automationMode(), QString("read"));
        QVERIFY(empty.effects().isEmpty());
    }
    void a9TrackWindowScalarRolesFollowEditsAndReuse() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({20, 1}));
        TrackWindowModel window;
        TimelineViewState view;
        view.setViewportHeightPx(100);
        window.setTracks(doc.tracks());
        window.setViewState(&view);
        window.setReuseRows(true);
        const auto names = window.roleNames();
        for (const auto& name : {"trackColor", "volume", "pan", "automationMode", "hasAutomation"}) {
            QVERIFY(names.values().contains(name));
        }
        QSignalSpy updates(&window, &QAbstractItemModel::dataChanged);
        QVERIFY(doc.applyEdit("a9.track", {}, nt::test::jsonTestEdit([](QJsonObject raw, const QJsonObject&) {
            auto tracks = raw.value("tracks").toArray();
            auto track = tracks[0].toObject();
            track.insert("color", "#123456");
            track.insert("volumeDb", -9.0);
            track.insert("pan", 0.25);
            track.insert("automationMode", "off");
            track.insert("automation", QJsonArray{QJsonObject{}});
            tracks[0] = track;
            raw.insert("tracks", tracks);
            return raw;
        })));
        const auto at = window.index(0);
        QCOMPARE(window.data(at, TrackListModel::ColorRole).toString(), QString("#123456"));
        QCOMPARE(window.data(at, TrackListModel::VolumeRole).toDouble(), -9.0);
        QCOMPARE(window.data(at, TrackListModel::PanRole).toDouble(), 0.25);
        QCOMPARE(window.data(at, TrackListModel::AutomationModeRole).toString(), QString("off"));
        QVERIFY(window.data(at, TrackListModel::HasAutomationRole).toBool());
        QVERIFY(!updates.isEmpty());
        const auto roles = updates.first()[2].value<QList<int>>();
        for (const auto role : {TrackListModel::ColorRole, TrackListModel::VolumeRole, TrackListModel::PanRole,
                               TrackListModel::AutomationModeRole, TrackListModel::HasAutomationRole}) {
            QVERIFY(roles.contains(role));
        }
        QVERIFY(!roles.contains(TrackListModel::NameRole));
        view.setScrollTopPx(900);
        for (int row = 0; row < window.rowCount(); ++row) {
            const auto index = window.index(row);
            const auto source = doc.tracks()->index(window.data(index, TrackWindowModel::SourceRowRole).toInt());
            for (const auto role : {TrackListModel::ColorRole, TrackListModel::VolumeRole, TrackListModel::PanRole,
                                   TrackListModel::AutomationModeRole, TrackListModel::HasAutomationRole}) {
                QCOMPARE(window.data(index, role), doc.tracks()->data(source, role));
            }
        }
    }
    void laneChromeHandlesLargeOverlapComponentsAndClearsThem() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 5000}));
        TimelineViewState state;
        state.setContentEndMs(doc.contentEndMs());
        state.setViewportWidthPx(1000);
        state.flush();
        LaneClipModel lane;
        lane.setTrackId("track-0");
        lane.setViewState(&state);
        lane.setTimeline(&doc);
        // GUI-thread probe avoids constructing thousands of QML delegates.
        struct ChromeProbe : ClipChromeLayer { using ClipChromeLayer::prepare; } chrome;
        chrome.setModel(&lane);
        chrome.setViewState(&state);
        chrome.setHeight(48);
        chrome.prepare();
        QVERIFY(chrome.coversLane());
        QVERIFY(chrome.clipCount() > 0 && chrome.clipCount() < 50);
        auto overlapping = makeTimeline({1, 5000});
        for (auto& clip : overlapping.clips) {
            clip.startMs = 0;
            nt::testjson::put(clip, QStringLiteral("startMs"), 0);
        }
        doc.setTimeline(std::move(overlapping));
        chrome.prepare();
        QVERIFY(!chrome.coversLane());
        QVERIFY(chrome.overlaps("c-0-0") && chrome.overlaps("c-0-4999"));
        QCOMPARE(chrome.clipCount(), 0);
        doc.setTimeline(makeTimeline({1, 5000}));
        chrome.prepare();
        QVERIFY(chrome.coversLane());
        QVERIFY(!chrome.overlaps("c-0-0") && !chrome.overlaps("c-0-4999"));
        lane.setTimeline(nullptr);
        chrome.prepare();
        QVERIFY(!chrome.coversLane());
        QCOMPARE(chrome.clipCount(), 0);
    }

    void clipChromeMatchesTheDelegateAndRetainsScrollGeometry() {
        load({1, 60}, 10, 0);
        seed(10, 0);
        frame(); frame();
        auto* chrome = qobject_cast<ClipChromeLayer*>(itemNamed("clipChrome-track-0"));
        QVERIFY(chrome);
        QVERIFY(chrome->coversLane());
        QVERIFY(chrome->clipCount() > 0);
        QTest::mouseMove(view.get(), QPoint(0,0));
        frame();
        const int builds = chrome->buildCount();
        vs->setScrollLeftPx(1);
        frame();
        QCOMPARE(chrome->buildCount(), builds);
        auto* clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        const QPointF bodyPoint = clip->mapToScene(QPointF(20, 25));
        const QPointF bandPoint = clip->mapToScene(QPointF(60, 5));
        const auto layered = view->grabWindow();
        for (auto* shell : itemsNamed("clip-")) { shell->setProperty("layerChrome", false); }
        chrome->setVisible(false);
        frame();
        const auto delegates = view->grabWindow();
        for (const auto& point : {bodyPoint, bandPoint}) {
            const auto a = layered.pixelColor(point.toPoint());
            const auto b = delegates.pixelColor(point.toPoint());
            QVERIFY(std::abs(a.red()-b.red()) <= 1 && std::abs(a.green()-b.green()) <= 1 && std::abs(a.blue()-b.blue()) <= 1);
        }
    }

    void headerLaneHeightsReactWhenTheTotalHeightStaysTheSame() {
        load({4, 10}, 10, 0);
        frame(); frame();
        rows->reportExtraHeight("track-0", 30);
        frame();
        const double total = rows->contentHeight();
        auto* first = itemNamed("trackHeaderLanes-track-0");
        auto* second = itemNamed("trackHeaderLanes-track-1");
        QVERIFY(first && second);
        QCOMPARE(first->height(), 30.0);
        rows->setExtraRowHeights({{"track-0", 20.0}, {"track-1", 10.0}});
        frame();
        QCOMPARE(rows->contentHeight(), total);
        QCOMPARE(first->height(), 20.0);
        QCOMPARE(second->height(), 10.0);
    }

    void pooledTrackHeadersKeepTheFocusedResizeIdentity() {
        load({100, 10}, 10, 0);
        auto* header = itemNamed("trackHeader-track-0");
        QVERIFY(header);
        QVERIFY(QMetaObject::invokeMethod(region, "focusTrackResize", Q_ARG(QString, QString("track-0"))));
        frame();
        const QPointer<QQuickItem> focused = view->activeFocusItem();
        QVERIFY(focused && header->isAncestorOf(focused));
        vs->setScrollTopPx(5000);
        frame(); frame();
        QVERIFY(focused && focused->hasActiveFocus());
        QCOMPARE(header->property("trackId").toString(), QString("track-0"));
    }

    void laneChromeTracksTypographyChangesOnTheGuiThread() {
        load({1, 4}, 10, 0);
        frame(); frame();
        auto* chrome = qobject_cast<ClipChromeLayer*>(itemNamed("clipChrome-track-0"));
        QVERIFY(chrome && chrome->nameStyle());
        auto* style = chrome->nameStyle();
        const auto original = style->property("font").value<QFont>();
        const auto beforeImage = view->grabWindow();
        auto resized = original;
        resized.setLetterSpacing(QFont::AbsoluteSpacing, 2);
        const int before = chrome->buildCount();
        QVERIFY(style->setProperty("font", resized));
        frame();
        const bool rebuilt = chrome->buildCount() > before;
        const bool changed = view->grabWindow() != beforeImage;
        style->setProperty("font", original);
        frame();
        QVERIFY(rebuilt);
        QVERIFY(changed);
    }

    void laneChromeRebindsSelectionWithoutLeavingAHole() {
        load({1, 60}, 10, 0);
        seed(10, 0);
        controller()->setSelection({"c-0-2"});
        frame(); frame();
        QVERIFY(!itemNamed("clip-c-0-2")->property("layerChrome").toBool());
        vs->setScrollLeftPx(15000);
        frame(); frame();
        for (auto* clip : itemsNamed("clip-")) {
            QVERIFY(!clip->property("selected").toBool());
            QVERIFY(clip->property("layerChrome").toBool());
        }
        vs->setScrollLeftPx(0);
        frame(); frame();
        auto* selected = itemNamed("clip-c-0-2");
        QVERIFY(selected && selected->property("selected").toBool());
        QVERIFY(!selected->property("layerChrome").toBool());
        controller()->setSelection({});
        frame(); frame();
        QVERIFY(selected->property("layerChrome").toBool());
    }

    void overlappingClipsKeepTheirContentStacking() {
        load({1, 4}, 10, 0);
        seed(10, 0);
        frame();
        auto* chrome = qobject_cast<ClipChromeLayer*>(itemNamed("clipChrome-track-0"));
        QVERIFY(chrome && chrome->coversLane());
        QVERIFY(model->moveClip("c-0-2", 1200));
        frame(); frame();
        QVERIFY(!chrome->coversLane());
        QVERIFY(!itemNamed("clip-c-0-2")->property("layerChrome").toBool());
        QVERIFY(itemNamed("clip-c-0-0")->property("layerChrome").toBool());
        QVERIFY(itemNamed("clip-c-0-3")->property("layerChrome").toBool());
        controller()->setSelection({"c-0-2"});
        frame();
        QVERIFY(itemNamed("clip-c-0-2")->property("selected").toBool());
    }

    void emptyClipDoesNotLoadTrimGuide() {
        load({1, 4}, 10, 0);
        seed(10, 0);
        auto* clip = itemNamed("clip-c-0-0");
        QVERIFY(clip);
        clip->setProperty("clipId", "");
        QCoreApplication::processEvents();
        QVERIFY(!itemNamed("trimSourceGuide-"));
    }

    void trimOverlayRetainsClipIdentity() {
        load({1, 4}, 10, 0);
        seed(10, 0);
        QVERIFY(!itemNamed("trimEditMarks-c-0-0"));
        controller()->trimMode()->selectEdge("c-0-0", true, "trim", false, false);
        QTRY_VERIFY(itemNamed("trimEditMarks-c-0-0"));
    }

    void moveDoesNotNotifyTrimOrRubberBand() {
        load({1, 4}, 10, 0);
        seed(10, 0);
        QSignalSpy trim(controller(), &ClipGestureController::trimSourceRangeChanged);
        QSignalSpy band(controller(), &ClipGestureController::rubberBandChanged);
        const auto from = clipPoint("c-0-2", 30);
        drag(from, from + QPoint(40, 0), 6);
        QCOMPARE(trim.count(), 0);
        QCOMPARE(band.count(), 0);
        QVERIFY(controller()->trimSourceClipId().isEmpty());
    }

    void assistNotifiesOnClipReorder() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 2}));
        AssistController assist;
        assist.setModel(&doc);
        QSignalSpy updates(&assist, &AssistController::changed);
        auto clips = doc.clipsJson();
        const QJsonValue first = clips[0];
        clips[0] = clips[1];
        clips[1] = first;
        QVERIFY(doc.replaceClips(clips));
        QCOMPARE(updates.size(), 1);
    }

    void replacingDocumentReleasesExcessPooledLanes() {
        load({64, 100}, 10, 0);
        seed(10, 0);
        vs->setScrollTopPx(2400);
        frame();
        model->setTimeline(makeTimeline({1, 2}));
        frame();
        frame();
        QVERIFY(region->findChildren<LaneClipModel*>().size() <= 3);
    }

    void keyboardFocusedClipKeepsItsIdentityAcrossScroll() {
        load({1, 400}, 10, 0);
        seed(10, 0);
        QPointer<QQuickItem> clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        clip->forceActiveFocus(Qt::TabFocusReason);
        vs->setScrollLeftPx(20000);
        frame();
        QVERIFY(clip);
        QCOMPARE(clip->property("clipId").toString(), QString("c-0-2"));
        QVERIFY(clip->hasActiveFocus());
        controller()->forceActiveFocus();
        frame();
        QVERIFY(!itemNamed("clip-c-0-2"));
    }

    void keyboardFocusSelectsAClipAndLoadsFadeDetails() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        auto* clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        QVERIFY(!itemNamed("fadeGrip-in-c-0-2"));
        clip->forceActiveFocus(Qt::TabFocusReason);
        QCOMPARE(controller()->selection(), QStringList{"c-0-2"});
        QTRY_VERIFY(itemNamed("fadeGrip-in-c-0-2"));
    }

    void fadeTabReachesTheNextUnselectedClipInTimeOrder() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        QVERIFY(model->moveClip("c-0-2", 3500));
        frame();
        auto* earlier = itemNamed("clip-c-0-3");
        auto* later = itemNamed("clip-c-0-2");
        QVERIFY(earlier && later);
        earlier->forceActiveFocus(Qt::TabFocusReason);
        QTRY_VERIFY(itemNamed("fadeGrip-out-c-0-3"));
        itemNamed("fadeGrip-out-c-0-3")->forceActiveFocus();
        QTest::keyClick(view.get(), Qt::Key_Tab);
        QVERIFY(later->hasActiveFocus());
        QCOMPARE(controller()->selection(), QStringList{"c-0-2"});
        QTest::keyClick(view.get(), Qt::Key_Tab);
        QTRY_VERIFY(itemNamed("fadeGrip-in-c-0-2"));
        QVERIFY(itemNamed("fadeGrip-in-c-0-2")->hasActiveFocus());
    }

    void fadeTabOrderFollowsTimelineAfterReuse() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        controller()->setSelection({"c-0-2", "c-0-3"});
        QVERIFY(model->moveClip("c-0-2", 3500));
        frame();
        auto* earlierOut = itemNamed("fadeGrip-out-c-0-3");
        auto* laterIn = itemNamed("fadeGrip-in-c-0-2");
        QVERIFY(earlierOut && laterIn);
        earlierOut->forceActiveFocus();
        QTest::keyClick(view.get(), Qt::Key_Tab);
        QVERIFY(itemNamed("clip-c-0-2")->hasActiveFocus());
        QTest::keyClick(view.get(), Qt::Key_Tab);
        QTRY_VERIFY(itemNamed("fadeGrip-in-c-0-2"));
        laterIn = itemNamed("fadeGrip-in-c-0-2");
        QVERIFY(laterIn->hasActiveFocus());
        QTest::keyClick(view.get(), Qt::Key_Backtab);
        QVERIFY(earlierOut->hasActiveFocus());
    }

    void transitionReuseCancelsItsPreview() {
        if (!nt::app::findEdit("setTransitionDuration")) {
            QVERIFY(nt::app::registerEdit("setTransitionDuration", nt::edit::transitions::setTransitionDurationTyped));
        }
        load({1, 20}, 10, 0);
        seed(10, 0);
        auto values = model->clipsJson();
        auto source = values[2].toObject();
        source["transitionIn"] = QJsonObject{{"type", "crossfade"}, {"durationMs", 200}};
        values[2] = source;
        QVERIFY(model->replaceClips(values));
        frame();
        auto* grip = itemNamed("clip-transition-handle-c-0-2");
        QVERIFY(grip);
        const auto point = grip->mapToScene({4, 25}).toPoint();
        QTest::mouseMove(view.get(), point);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, point);
        QTest::mouseMove(view.get(), point + QPoint(10, 0));
        QVERIFY(model->findClip("c-0-2")->transitionIn->durationMs > 200);
        auto* clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        clip->setProperty("clipId", "c-0-3");
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, point + QPoint(10, 0));
        QCOMPARE(model->findClip("c-0-2")->transitionIn->durationMs, 200.0);
        QVERIFY(!model->findClip("c-0-3")->transitionIn);
        QCOMPARE(model->undoStack()->count(), 0);
    }

    void returningTracksUseTheirRetainedLane() {
        load({64, 100}, 10, 0);
        seed(10, 0);
        vs->setScrollTopPx(2400);
        frame();
        view->resize(kRegionWidth, 200);
        frame();
        for (const int offset : {0, 2800, 320, 960, 160, 2400, 640, 0, 1800, 3200, 0}) {
            vs->setScrollTopPx(offset);
            frame();
            QSet<QString> tracks;
            const auto lanes = region->findChildren<LaneClipModel*>();
            QVERIFY(!lanes.isEmpty());
            for (auto* lane : lanes) {
                if (lane->trackId().isEmpty()) { continue; }
                QVERIFY2(!tracks.contains(lane->trackId()), qPrintable(lane->trackId()));
                tracks.insert(lane->trackId());
            }
        }
    }

    void reassignmentClearsToolHover() {
        load({1, 400}, 10, 0);
        seed(10, 0);
        controller()->setActiveTool("cut");
        QTest::mouseMove(view.get(), clipPoint("c-0-2", 30));
        QVERIFY(controller()->previewsCut("c-0-2"));
        QVERIFY(model->moveClip("c-0-2", 200000));
        frame();
        QVERIFY(!controller()->previewsCut("c-0-2"));
    }

    void idleSlotsNeverOwnAGesture() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        QVERIFY(model->moveClip("c-0-2", 90000));
        frame();
        const auto idle = itemsNamed("pooledClip");
        QVERIFY(!idle.isEmpty());
        for (auto* item : idle) { QVERIFY(!item->property("underGesture").toBool()); }
    }

    void verticalScrollKeepsTheGestureLane() {
        load({64, 100}, 10, 0);
        seed(10, 0);
        QPointer<QQuickItem> clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        const auto point = clipPoint("c-0-2", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, point);
        QCOMPARE(controller()->activeClipId(), QString("c-0-2"));
        vs->setScrollTopPx(2400);
        frame();
        QVERIFY(clip);
        QCOMPARE(clip->property("clipId").toString(), QString("c-0-2"));
        QVERIFY(clip->isVisible());
        QCOMPARE(controller()->activeClipId(), QString("c-0-2"));
        controller()->cancelGesture();
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, point);
    }

    void detailPinClearsOnlyItsOwnerAndOnDeletion() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        auto* first = itemNamed("clip-c-0-1");
        auto* second = itemNamed("clip-c-0-2");
        QVERIFY(first && second);
        auto bodyOf = [](QQuickItem* clip) {
            for (auto* child : clip->childItems()) {
                if (child->metaObject()->indexOfProperty("detailFocusActive") >= 0) { return child; }
            }
            return static_cast<QQuickItem*>(nullptr);
        };
        auto* a = bodyOf(first);
        auto* b = bodyOf(second);
        QVERIFY(a && b);
        auto* lane = itemNamed("trackLane-track-0");
        a->setProperty("detailFocusActive", true);
        b->setProperty("detailFocusActive", true);
        a->setProperty("detailFocusActive", false);
        QCOMPARE(lane->property("detailClipId").toString(), QString("c-0-2"));
        const auto point = clipPoint("c-0-3", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, point);
        auto* clips = lane->property("clipModel").value<LaneClipModel*>();
        QCOMPARE(clips->pinnedClipId(), QString("c-0-3"));
        vs->setScrollLeftPx(5000);
        vs->flush();
        QVERIFY(clips->clipIds().contains("c-0-2"));
        QVERIFY(clips->clipIds().contains("c-0-3"));
        controller()->cancelGesture();
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, point);
        auto raw = model->clipsJson();
        for (qsizetype i = raw.size(); i-- > 0;) {
            if (raw[i].toObject().value("id") == "c-0-2") { raw.removeAt(i); }
        }
        QVERIFY(model->replaceClips(raw));
        frame();
        QVERIFY(lane->property("detailClipId").toString().isEmpty());
    }

    void reentrantEditsNotifyEveryRestackedClip() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 4}));
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        QSet<QString> notified;
        bool edited = false;
        connect(&lane, &QAbstractItemModel::dataChanged, &lane,
            [&](const QModelIndex& first, const QModelIndex& last, const QList<int>& roles) {
                if (roles.contains(LaneClipModel::StackingIndexRole)) {
                    for (int row = first.row(); row <= last.row(); ++row) {
                        notified.insert(lane.data(lane.index(row), LaneClipModel::ClipIdRole).toString());
                    }
                }
                if (edited) { return; }
                edited = true;
                auto values = doc.clipsJson();
                auto renamed = values[0].toObject();
                renamed["name"] = "Renamed during notification";
                values[0] = renamed;
                QVERIFY(doc.replaceClips(values));
            });
        QVERIFY(doc.moveClip("c-0-3", 500));
        QVERIFY(edited);
        QCOMPARE(notified, (QSet<QString>{"c-0-1", "c-0-2", "c-0-3"}));
    }

    void poolNotificationsExposeACompleteWindow() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 100}));
        TimelineViewState state;
        state.setViewportWidthPx(1000);
        state.setContentEndMs(doc.contentEndMs());
        state.flush();
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setViewState(&state);
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        QStringList observed;
        connect(&lane, &QAbstractItemModel::dataChanged, &lane, [&] {
            if (observed.isEmpty()) { observed = lane.clipIds(); }
        });
        state.setScrollLeftPx(5000);
        state.flush();
        QVERIFY(!observed.isEmpty());
        observed.sort();
        auto finalIds = lane.clipIds();
        finalIds.sort();
        QCOMPARE(observed, finalIds);
    }

    void reassignedClipRecreatesItsPanels() {
        load({1, 400}, 10, 0);
        seed(10, 0);
        controller()->setSelection({"c-0-2", "c-0-200"});
        QTRY_VERIFY(itemNamed("fadeGrip-in-c-0-2"));
        QPointer<QQuickItem> oldGrip = itemNamed("fadeGrip-in-c-0-2");
        QPointer<QQuickItem> clip = itemNamed("clip-c-0-2");
        auto changed = model->clipsJson();
        for (qsizetype i = 0; i < changed.size(); ++i) {
            auto value = changed[i].toObject();
            if (value["id"] == "c-0-2") { value["startMs"] = 200001; }
            if (value["id"] == "c-0-200") { value["startMs"] = 2000; }
            changed[i] = value;
        }
        QVERIFY(model->replaceClips(changed));
        frame();
        QVERIFY(!oldGrip);
        QTRY_VERIFY(itemNamed("fadeGrip-in-c-0-200"));
        QVERIFY(clip);
    }

    void releasingAPinDuringSlotRebindingKeepsTheWindowConsistent() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 50}));
        bool released = false;
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        lane.setPinnedClipId("c-0-49");
        TimelineViewState state;
        state.setContentEndMs(doc.contentEndMs());
        state.setViewportWidthPx(1000);
        state.flush();
        lane.setViewState(&state);
        connect(&lane, &QAbstractItemModel::dataChanged, &lane, [&lane, &released] {
            if (released) { return; }
            released = true;
            lane.setPinnedClipId({});
        });
        state.setScrollLeftPx(1000);
        state.flush();
        QVERIFY(released);
        LaneClipModel expected;
        expected.setTrackId("track-0");
        expected.setTimeline(&doc);
        expected.setViewState(&state);
        auto actualIds = lane.clipIds();
        auto expectedIds = expected.clipIds();
        actualIds.sort();
        expectedIds.sort();
        QCOMPARE(actualIds, expectedIds);
    }

    void largeClipPoolShrinksOnlyAfterItsPinIsReleased() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 5000}));
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        QCOMPARE(lane.rowCount(), 5000);
        lane.setPinnedClipId("c-0-4999");
        const QPersistentModelIndex pin = lane.index(4999);
        TimelineViewState state;
        state.setContentEndMs(doc.contentEndMs());
        state.setViewportWidthPx(1000);
        state.flush();
        lane.setViewState(&state);
        QVERIFY(pin.isValid());
        QCOMPARE(lane.data(pin, LaneClipModel::ClipIdRole).toString(), QString("c-0-4999"));
        lane.setPinnedClipId({});
        QVERIFY(lane.rowCount() <= 16);
        QVERIFY(!lane.clipIds().contains("c-0-4999"));
        QVERIFY(lane.clipIds().contains("c-0-0"));
    }

    void clipSlotsReuseAcrossScrollAndTrackChanges() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({4, 400}));
        TimelineViewState state;
        state.setViewportWidthPx(1000);
        state.setContentEndMs(doc.contentEndMs());
        state.flush();
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setViewState(&state);
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        const int slotCount = lane.rowCount();
        QVERIFY(slotCount > 0);
        lane.setPinnedClipId("c-0-2");
        const auto pin = lane.clipIds().indexOf("c-0-2");
        QVERIFY(pin >= 0);
        QSignalSpy removed(&lane, &QAbstractItemModel::rowsRemoved);
        state.setScrollLeftPx(20000);
        state.flush();
        QCOMPARE(lane.data(lane.index(pin), LaneClipModel::ClipIdRole).toString(), QString("c-0-2"));
        lane.setPinnedClipId({});
        const int capacity = lane.rowCount();
        lane.setTrackId("track-1");
        QCOMPARE(lane.rowCount(), capacity);
        QCOMPARE(removed.size(), 0);
        QVERIFY(!lane.clipIds().isEmpty());
        for (const auto& id : lane.clipIds()) { QVERIFY(id.startsWith("c-1-")); }
        lane.setTrackId("");
        QVERIFY(lane.rowCount() <= capacity);
        QVERIFY(lane.rowCount() <= 16);
        QVERIFY(lane.clipIds().isEmpty());
        const std::weak_ptr<const nt::Timeline> previous = doc.snapshot();
        auto raw = doc.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        raw["name"] = "Rename while pooled";
        QVERIFY(doc.settleDocument(raw));
        doc.trackClipIndices("track-0");
        QVERIFY(previous.expired());
        lane.setTrackId("track-0");
        QVERIFY(!lane.clipIds().isEmpty());
    }

    void lanesAndClipsSurviveVerticalScroll() {
        load({64, 400}, 10, 0);
        seed(10, 0);
        QList<QPointer<QQuickItem>> previous;
        for (auto* lane : itemsNamed("trackLane-")) { previous.append(lane); }
        QVERIFY(!previous.isEmpty());
        vs->setScrollTopPx(2400);
        frame();
        frame();
        for (const auto& lane : previous) { QVERIFY(lane); }
        QCOMPARE(itemsNamed("clip-").size(), expectedClipItems());
        // A reused slot follows the new clip's selection and presentation.
        auto* clip = itemsNamed("clip-").first();
        const auto id = clip->property("clipId").toString();
        controller()->setSelection({id});
        frame();
        QVERIFY(clip->property("selected").toBool());
        QCOMPARE(clip->property("name").toString(), QString::fromStdString(model->findClip(id)->name));
    }

    void laneReleasesSnapshotAfterMetadataEdit() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 1}));
        LaneClipModel lane;
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        const std::weak_ptr<const nt::Timeline> previous = doc.snapshot();
        auto raw = doc.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        raw["name"] = "Renamed sequence";
        QVERIFY(doc.settleDocument(raw));
        doc.trackClipIndices("track-0");
        QVERIFY(previous.expired());
        QCOMPARE(lane.clipIds(), QStringList{"c-0-0"});
    }

    void trackWindowForwardsAllRoles() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({20, 1}));
        TimelineViewState view;
        view.setViewportHeightPx(100);
        TrackWindowModel window;
        window.setTracks(doc.tracks());
        window.setViewState(&view);
        view.setScrollTopPx(640);
        QVERIFY(window.data(window.index(0), TrackWindowModel::SourceRowRole).toInt() > 0);
        QSignalSpy updates(&window, &QAbstractItemModel::dataChanged);
        const int source = window.data(window.index(0), TrackWindowModel::SourceRowRole).toInt();
        emit doc.tracks()->dataChanged(doc.tracks()->index(source), doc.tracks()->index(source), {});
        QCOMPARE(updates.size(), 1);
        QCOMPARE(updates.first()[0].value<QModelIndex>().row(), 0);
        QVERIFY(updates.first()[2].value<QList<int>>().isEmpty());
    }

    void trackRenameNotifiesOnlyItsRowAndRoles() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({2, 1}));
        TrackWindowModel window;
        window.setTracks(doc.tracks());
        QSignalSpy sourceUpdates(doc.tracks(), &QAbstractItemModel::dataChanged);
        QSignalSpy windowUpdates(&window, &QAbstractItemModel::dataChanged);
        QVERIFY(doc.applyEdit("rename-test", {}, nt::test::jsonTestEdit([](QJsonObject raw, const QJsonObject&) {
            auto tracks = raw.value("tracks").toArray();
            auto track = tracks[0].toObject();
            track.insert("name", "Renamed");
            tracks[0] = track;
            raw.insert("tracks", tracks);
            return raw;
        })));
        QCOMPARE(sourceUpdates.size(), 1);
        QCOMPARE(sourceUpdates.first()[0].value<QModelIndex>().row(), 0);
        QCOMPARE(sourceUpdates.first()[2].value<QList<int>>(), QList<int>{TrackListModel::NameRole});
        QCOMPARE(windowUpdates.size(), 2);
        QCOMPARE(windowUpdates[0][2].value<QList<int>>(), QList<int>{TrackListModel::NameRole});
        QCOMPARE(windowUpdates[1][2].value<QList<int>>(), QList<int>{TrackWindowModel::TrackRole});
        for (const auto& update : windowUpdates) {
            QCOMPARE(update[0].value<QModelIndex>().row(), 0);
            QCOMPARE(update[1].value<QModelIndex>().row(), 0);
            const auto roles = update[2].value<QList<int>>();
            QVERIFY(roles == QList<int>{TrackListModel::NameRole} || roles == QList<int>{TrackWindowModel::TrackRole});
        }
    }

    void laneExposesOnlyScalarPresentationRoles() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 1}));
        LaneClipModel lane;
        lane.setTrackId("track-0");
        lane.setTimeline(&doc);
        QSignalSpy updates(&lane, &QAbstractItemModel::dataChanged);
        auto clip = doc.clipObject(*doc.findClip("c-0-0"));  // json-boundary: clip JSON equals the expected JSON
        clip.insert("labelColor", "#123456");
        clip.insert("loopLengthMs", 400);
        clip.insert("speedMultiplier", 2);
        clip.insert("speedBaked", true);
        clip.insert("effects", QJsonArray{QJsonObject{{"id", "fx"}, {"type", "blur"}}});
        clip.insert("status", "queued");
        QVERIFY(doc.patchClips({clip}));
        QCOMPARE(updates.count(), 1);
        const auto changedRoles = updates.first().at(2).value<QList<int>>();
        QVERIFY(changedRoles.contains(LaneClipModel::StatusRole));
        QVERIFY(changedRoles.contains(LaneClipModel::LabelColorRole));
        QVERIFY(changedRoles.contains(LaneClipModel::SpeedMultiplierRole));
        QVERIFY(!changedRoles.contains(LaneClipModel::StartMsRole));
        QVERIFY(!changedRoles.contains(LaneClipModel::NameRole));
        const auto row = lane.index(0);
        QCOMPARE(lane.data(row, LaneClipModel::StatusRole).toString(), QString("queued"));
        QCOMPARE(lane.data(row, LaneClipModel::LabelColorRole).toString(), QString("#123456"));
        QCOMPARE(lane.data(row, LaneClipModel::LoopLengthMsRole).toDouble(), 400.0);
        QCOMPARE(lane.data(row, LaneClipModel::SpeedMultiplierRole).toDouble(), 2.0);
        QVERIFY(lane.data(row, LaneClipModel::SpeedBakedRole).toBool());
        QVERIFY(lane.data(row, LaneClipModel::HasEffectsRole).toBool());
        for (const auto role : lane.roleNames().keys()) {
            const auto value = lane.data(row, role);
            QVERIFY(value.metaType() != QMetaType::fromType<QVariantMap>());
            QVERIFY(value.metaType() != QMetaType::fromType<QVariantList>());
        }
    }
    void cleanup() { unload(); }

    // ── Drag cost bench ──
    // Prints the median and p90 cost of one live move step at 3200 clips.
    // Runs only with NT_DRAG_BENCH=1: the numbers depend on the machine.
    void dragCostBench() {
        if (!qEnvironmentVariableIsSet("NT_DRAG_BENCH")) QSKIP("set NT_DRAG_BENCH=1");
        load({8, 400}, 10, 0);
        seed(10, 0);
        // NT_DRAG_BENCH_PREVIEW=1: the playhead stays on the moved clip, so
        // every step writes the document for the program preview.
        if (qEnvironmentVariableIsSet("NT_DRAG_BENCH_PREVIEW")) {
            const QJsonObject clip = clipJson("c-0-2");
            clock->seek(clip.value("startMs").toDouble() + clip.value("durationMs").toDouble() / 2);
        }
        const QPoint from = clipPoint("c-0-2", 30);
        QSignalSpy writes(model, &TimelineModel::clipsChanged);
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, from);
        std::vector<qint64> costs;
        std::vector<qint64> moves;
        const int steps = std::max(120, qEnvironmentVariableIntValue("NT_DRAG_BENCH"));
        for (int i = 1; i <= steps; ++i) {
            QElapsedTimer t;
            t.start();
            QTest::mouseMove(view.get(), from + QPoint(i % 2 ? 4 + i % 5 : -4 - i % 5, 0));
            moves.push_back(t.nsecsElapsed() / 1000);
            frame();
            costs.push_back(t.nsecsElapsed() / 1000);
        }
        qInfo("document writes during the drag: %lld, live %f", (long long)writes.count(), controller()->liveStartMs("c-0-2"));
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, from);
        std::sort(costs.begin(), costs.end());
        std::sort(moves.begin(), moves.end());
        qInfo("drag step: median %lld us, p90 %lld us; move event alone: median %lld us, p90 %lld us",
              costs[costs.size() / 2], costs[costs.size() * 9 / 10], moves[moves.size() / 2], moves[moves.size() * 9 / 10]);
    }

    // ── --ui-bench media check ──
    // The 8-track bench with hardware decode started its measured range while
    // the layers still showed the keyframe before their in-points (frame error
    // 41, falling to 0 over ~0.2 s), and failed its own drawn check. The
    // measured range starts only once the newest frame passes that check.
    void uiBenchStartsOnceTheMediaIsExact() {
        FrameStat stat;
        stat.mediaLayers = 8;
        stat.missingMediaLayers = 0;
        stat.frameError = 41;
        QVERIFY(!nt::ui::frameDrewMedia(stat, 4));
        QVERIFY(!nt::ui::benchMediaReady({stat}, 4));
        stat.frameError = 1;
        QVERIFY(nt::ui::frameDrewMedia(stat, 4));
        QVERIFY(nt::ui::benchMediaReady({stat}, 4));
        stat.missingMediaLayers = 1;
        QVERIFY(!nt::ui::benchMediaReady({stat}, 4));
        stat.missingMediaLayers = 0;
        stat.mediaLayers = 3;
        QVERIFY(!nt::ui::benchMediaReady({stat}, 4));
        QVERIFY(!nt::ui::benchMediaReady({}, 4));
    }

    // ── Zoom ──
    // The expectations come from the web tests, not from the native formula:
    // TracksRegionWheelZoom.test.tsx (the anchor, a bounded large delta) and
    // timelineWheel.test.ts `wheelZoomFactor` (a 2x Chromium pinch zooms 4x; a
    // mouse notch is one step between x1.2 and x1.4, and equal opposite
    // notches cancel). The web code is web/src/components/timeline/Tracks/
    // timelineWheel.ts at e173cc68f6 on main (DESIGN.md D29).
    void ctrlWheelZoomsAtTheCursor() {
        load({8, 400}, 10, 1000);
        seed(10, 1000);
        // DOM deltaY -100 (one notch toward the user's screen) at clientX 500.
        wheel(lanesPoint(500), {0, 100}, {0, 120}, Qt::ControlModifier);
        frame();
        QVERIFY(vs->msPerPx() < 10);
        QVERIFY(vs->msPerPx() > 10 / 1.4);
        QVERIFY(vs->msPerPx() < 10 / 1.2);
        // The time under the cursor (1500 px x 10 ms) stays under the cursor.
        QVERIFY(std::abs(vs->scrollLeftPx() - (15000.0 / vs->msPerPx() - 500.0)) < 1e-6);
        // The opposite notch cancels exactly.
        wheel(lanesPoint(500), {0, -100}, {0, -120}, Qt::ControlModifier);
        frame();
        QVERIFY(std::abs(vs->msPerPx() - 10.0) < 1e-9);
    }

    void eventsInOneFrameApplyOnce() {
        load({8, 400}, 10, 1000);
        seed(10, 1000);
        const int flushes = vs->flushCount();
        QSignalSpy zoomSpy(vs, &TimelineViewState::msPerPxChanged);
        // A 2x pinch-out split into the 10 small events a trackpad delivers,
        // all inside one frame.
        for (int i = 0; i < 10; ++i) pinch(lanesPoint(400), std::pow(2.0, 0.1) - 1.0);
        QCOMPARE(zoomSpy.count(), 0);  // nothing applies before the frame
        frame();
        QCOMPARE(zoomSpy.count(), 1);
        QVERIFY(vs->flushCount() > flushes);
        // The web: a 2x pinch zooms by 4x.
        QVERIFY(std::abs(vs->msPerPx() - 2.5) < 1e-6);
    }

    void largeDeltaZoomsByABoundedFactor() {
        load({8, 400}, 10, 0);
        seed(10, 0);
        // A mouse notch reported as a huge delta: DOM -2000.
        wheel(lanesPoint(500), {0, 2000}, {0, 0}, Qt::ControlModifier);
        frame();
        QVERIFY(vs->msPerPx() > 1);
        QVERIFY(vs->msPerPx() < 10);
        // Capped: no more than one notch.
        QVERIFY(vs->msPerPx() > 10 / 1.4);
    }

    void mouseNotchIsAChromiumNotch() {
        load({8, 400}, 10, 0);
        seed(10, 0);
        // One notch away from the user: angle +120, DOM deltaY -100.
        wheel(lanesPoint(0), {}, {0, 120}, Qt::ControlModifier);
        frame();
        QVERIFY(vs->msPerPx() > 10 / 1.4);
        QVERIFY(vs->msPerPx() < 10 / 1.2);
    }

    void pinchOverTheRulerZooms() {
        load({8, 400}, 10, 0);
        seed(10, 0);
        wheel(QPointF(kHeaderWidth + 400, kToolbar + 10), {0, 100}, {}, Qt::ControlModifier);
        frame();
        QVERIFY(vs->msPerPx() < 10);
    }

    void nativePinchZoomsAtTheFingers() {
        load({8, 400}, 10, 2000);
        seed(10, 2000);
        pinch(lanesPoint(600), 0.1);
        frame();
        auto* area = region->findChild<TimelineGestureArea*>(QStringLiteral("timelineGestureArea"));
        QCOMPARE(area->gestureEvents(), 1);
        // The web zooms by the square of the finger scale.
        QVERIFY(std::abs(vs->msPerPx() - 10.0 / (1.1 * 1.1)) < 1e-9);
        QVERIFY(std::abs(vs->timeAtViewportX(600) - (2000.0 + 600.0) * 10.0) < 1e-6);
    }

    void zoomButtonsKeepThePlayheadPinned() {
        load({8, 400}, 10, 1500);
        seed(10, 1500);
        clock->seek(20000);  // viewport x 500
        auto* zoomIn = region->findChild<QQuickItem*>(QStringLiteral("zoomIn"));
        QVERIFY(zoomIn);
        const QPointF p = zoomIn->mapToScene(QPointF(zoomIn->width() / 2, zoomIn->height() / 2));
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, p.toPoint());
        frame();
        QCOMPARE(vs->msPerPx(), 8.0);
        QVERIFY(std::abs(20000.0 / vs->msPerPx() - vs->scrollLeftPx() - 500.0) < 1e-9);
    }

    void zoomToFitShowsAllContent() {
        load({8, 400}, 10, 3000);
        seed(10, 3000);
        vs->zoomToFit();
        frame();
        QCOMPARE(vs->scrollLeftPx(), 0.0);
        QCOMPARE(vs->msPerPx(), model->contentEndMs() / (vs->viewportWidthPx() - 64));
    }
    void fitButtonRestoresThePreviousScaleAndScroll() {
        load({8, 80}, 10, 3000);
        seed(10, 3000);
        auto* button = region->findChild<QQuickItem*>("zoomFit");
        QVERIFY(button);
        const auto point = button->mapToScene(QPointF(button->width() / 2, button->height() / 2)).toPoint();
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, point);
        frame();
        QCOMPARE(vs->scrollLeftPx(), 0.0);
        QVERIFY(vs->msPerPx() > 10);
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, point);
        frame();
        QCOMPARE(vs->msPerPx(), 10.0);
        QCOMPARE(vs->scrollLeftPx(), 3000.0);
    }
    void selectionZoomFramesTheSelectedClips() {
        load({8, 80}, 10, 3000);
        seed(10, 3000);
        controller()->setSelection({"c-0-2", "c-0-5"});
        const auto before = model->documentJson();
        triggerMenuItem(QStringLiteral("timelineOptionsButton"), QStringLiteral("timelineOptionsMenu"), QStringLiteral("zoomSelection"));
        QVERIFY(vs->msPerPx() < 10);
        QVERIFY(vs->timeAtViewportX(0) <= 2000);
        QVERIFY(vs->timeAtViewportX(vs->viewportWidthPx()) >= 5800);
        QCOMPARE(model->documentJson(), before);
        QCOMPARE(model->undoStack()->count(), 0);
    }
    void trackHeaderSplitterResizesPersistsAndResets() {
        QTemporaryDir settings;
        QVERIFY(settings.isValid());
        const auto previous = qgetenv("NODETOOL_TIMELINE_PREFERENCES");
        qputenv("NODETOOL_TIMELINE_PREFERENCES", QFile::encodeName(settings.filePath("preferences.ini")));
        const auto restore = qScopeGuard([previous]() {
            if (previous.isNull()) { qunsetenv("NODETOOL_TIMELINE_PREFERENCES"); }
            else { qputenv("NODETOOL_TIMELINE_PREFERENCES", previous); }
        });
        load({8, 40});
        auto* splitter = itemNamed("trackHeaderSplitter");
        QVERIFY(splitter);
        const double before = region->property("headerWidth").toDouble();
        const auto point = splitter->mapToScene(QPointF(splitter->width() / 2, splitter->height() / 2)).toPoint();
        drag(point, point + QPoint(80, 0), 4);
        QCOMPARE(region->property("headerWidth").toDouble(), before + 80);
        QCOMPARE(itemNamed("trackHeader-track-0")->width(), before + 79);
        load({8, 40});
        QCOMPARE(region->property("headerWidth").toDouble(), before + 80);
        splitter = itemNamed("trackHeaderSplitter");
        const auto reset = splitter->mapToScene(QPointF(splitter->width() / 2, splitter->height() / 2)).toPoint();
        QTest::mouseDClick(view.get(), Qt::LeftButton, {}, reset);
        frame();
        QCOMPARE(region->property("headerWidth").toDouble(), before);
        splitter->forceActiveFocus(Qt::TabFocusReason);
        QTest::keyClick(view.get(), Qt::Key_Right);
        frame();
        QCOMPARE(region->property("headerWidth").toDouble(), before + 8);
        clock->seek(3000);
        QTest::keyClick(view.get(), Qt::Key_Home);
        frame();
        QCOMPARE(region->property("headerWidth").toDouble(), before);
        QCOMPARE(clock->time(), 3000.0);
        QCOMPARE(model->undoStack()->count(), 0);
    }
    void truncatedTrackNameRevealsItsFullText() {
        const Layout l{1, 4};
        auto json = makeTimelineJson(l);
        auto tracks = json.value("tracks").toArray();
        auto track = tracks[0].toObject();
        const QString name = QString("A long descriptive track name ").repeated(8);
        track.insert("name", name);
        tracks[0] = track;
        json.insert("tracks", tracks);
        loadJson(json, l);
        auto* label = itemNamed("trackName-track-0");
        QVERIFY(label);
        QVERIFY(label->property("truncated").toBool());
        auto* tip = label->findChild<QObject*>("trackNameTooltip");
        QVERIFY(tip);
        const auto point = label->mapToScene(QPointF(label->width() / 2, label->height() / 2)).toPoint();
        QTest::mouseMove(view.get(), point);
        QTRY_VERIFY(tip->property("visible").toBool());
        QCOMPARE(tip->property("text").toString(), name);
    }
    void edgeScrollingSupportsTimelineGestures_data() {
        QTest::addColumn<QString>("kind");
        for (const auto& kind : {"trim", "slip", "marquee", "reorder"}) {
            QTest::newRow(kind) << QString::fromLatin1(kind);
        }
    }
    void edgeScrollingSupportsTimelineGestures() {
        QFETCH(QString, kind);
        load({40, 40}, 10, 0);
        seed(10, 0);
        controller()->setSnapEnabled(false);
        QPoint from;
        if (kind == "reorder") {
            auto* grip = itemNamed("trackGrip-track-0");
            QVERIFY(grip);
            from = grip->mapToScene(QPointF(grip->width() / 2, grip->height() / 2)).toPoint();
        } else if (kind == "marquee") {
            from = lanesPoint(90).toPoint();
        } else {
            if (kind == "slip") { controller()->setActiveTool("slip"); }
            from = clipPoint("c-0-9", kind == "trim" ? 76 : 35);
        }
        const auto before = model->documentJson();
        const auto to = kind == "reorder" ? QPoint(from.x(), kRegionHeight - 20)
            : lanesPoint(vs->viewportWidthPx() - 2).toPoint();
        QTest::mousePress(view.get(), Qt::LeftButton, {}, from);
        QTest::mouseMove(view.get(), to);
        frame();
        frame();
        if (kind == "reorder") { QVERIFY(vs->scrollTopPx() > 0); }
        else { QVERIFY(vs->scrollLeftPx() > 0); }
        const double firstScroll = kind == "reorder" ? vs->scrollTopPx() : vs->scrollLeftPx();
        QTRY_VERIFY_WITH_TIMEOUT((kind == "reorder" ? vs->scrollTopPx() : vs->scrollLeftPx()) > firstScroll, 500);
        QTest::keyClick(view.get(), Qt::Key_Escape);
        QCOMPARE(controller()->gestureKind(), QString());
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, to);
        const double left = vs->scrollLeftPx();
        const double top = vs->scrollTopPx();
        frame();
        frame();
        QCOMPARE(vs->scrollLeftPx(), left);
        QCOMPARE(vs->scrollTopPx(), top);
        QCOMPARE(model->documentJson(), before);
        QCOMPARE(model->undoStack()->count(), 0);
    }
    void snapBypassChangesDuringAHeldDrag() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        clock->seek(3000);
        const auto from = clipPoint("c-0-2", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, from);
        QTest::mouseMove(view.get(), from + QPoint(17, 0));
        QCOMPARE(controller()->liveStartMs("c-0-2"), 2200.0);
        QTest::keyPress(view.get(), Qt::Key_Alt);
        QCOMPARE(controller()->liveStartMs("c-0-2"), 2170.0);
        QCOMPARE(controller()->snapGuideMs(), -1.0);
        QTest::keyRelease(view.get(), Qt::Key_Alt);
        QCOMPARE(controller()->liveStartMs("c-0-2"), 2200.0);
        QCOMPARE(controller()->property("snapGuideLabel").toString(), QString("Playhead"));
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, from + QPoint(17, 0));
        QCOMPARE(model->undoStack()->count(), 1);
    }
    void nearVerticalMoveKeepsItsOriginalTime() {
        const Layout l{2, 10};
        auto json = makeTimelineJson(l);
        auto clips = json.value("clips").toArray();
        auto clip = clips[2].toObject();
        clip.insert("startMs", 2055);
        clips[2] = clip;
        json.insert("clips", clips);
        loadJson(json, l);
        seed(10, 0);
        const auto from = clipPoint("c-0-2", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, from);
        QTest::mouseMove(view.get(), from + QPoint(1, 64));
        const double live = controller()->liveStartMs("c-0-2");
        QCOMPARE(live >= 0 ? live : clipJson("c-0-2").value("startMs").toDouble(), 2055.0);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, from + QPoint(1, 64));
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2055.0);
        QCOMPARE(clipJson("c-0-2").value("trackId").toString(), QString("track-1"));
    }
    void razorHoverShowsTheCutOnLinkedClips_data() {
        QTest::addColumn<double>("msPerPx");
        QTest::newRow("whole-ms") << 10.0;
        QTest::newRow("fractional-ms") << 7.5;
    }
    void razorHoverShowsTheCutOnLinkedClips() {
        QFETCH(double, msPerPx);
        const Layout l{2, 10};
        auto json = makeTimelineJson(l);
        auto clips = json.value("clips").toArray();
        for (const auto index : {2, 12}) {
            auto clip = clips[index].toObject();
            clip.insert("linkId", "linked");
            clips[index] = clip;
        }
        json.insert("clips", clips);
        loadJson(json, l);
        seed(msPerPx, 0);
        controller()->setActiveTool("cut");
        const auto before = model->documentJson();
        const auto point = clipPoint("c-0-2", 30);
        const double expected = vs->timeAtViewportX(point.x() - region->property("headerWidth").toDouble());
        if (msPerPx == 7.5) { QVERIFY(std::fmod(expected, 1.0) != 0); }
        QTest::mouseMove(view.get(), point);
        auto* area = itemNamed("clip-c-0-2")->findChild<QQuickItem*>("clipBodyArea");
        QVERIFY(area);
        QCOMPARE(area->property("cursorShape").toInt(), int(Qt::CrossCursor));
        QTRY_COMPARE(controller()->property("toolPreview").toMap().value("timeMs").toDouble(), expected);
        const auto ids = controller()->property("toolPreview").toMap().value("clipIds").toStringList();
        QVERIFY(ids.contains("c-0-2") && ids.contains("c-1-2"));
        const auto* line = itemNamed("razorPreview-c-1-2");
        QVERIFY(line && line->isVisible());
        QCOMPARE(model->documentJson(), before);
        QCOMPARE(model->undoStack()->count(), 0);
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, point);
        QCOMPARE(model->undoStack()->count(), 1);
        QCOMPARE(model->clipCount(), 22);
        QJsonObject left;
        for (const auto& value : model->clipsJson()) {
            const auto c = value.toObject();
            if (c.value("trackId") == "track-0" && c.value("startMs").toDouble() == 2000) { left = c; break; }
        }
        QVERIFY(!left.isEmpty());
        QCOMPARE(left.value("durationMs").toDouble(), expected - 2000);
        model->undoStack()->undo();
        QCOMPARE(model->documentJson(), before);
    }
    void unavailableRazorTargetsUseTheForbiddenCursor_data() {
        QTest::addColumn<bool>("remapped");
        QTest::newRow("locked-linked-peer") << false;
        QTest::newRow("variable-speed") << true;
    }
    void unavailableRazorTargetsUseTheForbiddenCursor() {
        QFETCH(bool, remapped);
        const Layout l{2, 10};
        auto json = makeTimelineJson(l);
        auto clips = json.value("clips").toArray();
        for (const auto index : {2, 12}) {
            auto clip = clips[index].toObject();
            clip.insert("linkId", "linked");
            if (index == 12 && !remapped) { clip.insert("locked", true); }
            if (index == 2 && remapped) {
                clip.insert("timeRemap", QJsonObject{{"keyframes", QJsonArray{
                    QJsonObject{{"t", 0}, {"sourceMs", 0}}, QJsonObject{{"t", 0.5}, {"sourceMs", 100}},
                    QJsonObject{{"t", 1}, {"sourceMs", 800}}}}});
            }
            clips[index] = clip;
        }
        json.insert("clips", clips);
        loadJson(json, l);
        seed(10, 0);
        controller()->setActiveTool("cut");
        const auto before = model->documentJson();
        const auto point = clipPoint("c-0-2", 30);
        QTest::mouseMove(view.get(), lanesPoint(600, 200).toPoint());
        QTest::mouseMove(view.get(), point);
        auto* area = itemNamed("clip-c-0-2")->findChild<QQuickItem*>("clipBodyArea");
        QVERIFY(area);
        QTRY_COMPARE(area->property("cursorShape").toInt(), int(Qt::ForbiddenCursor));
        QVERIFY(!controller()->property("toolPreview").toMap().value("available").toBool());
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, point);
        QCOMPARE(model->documentJson(), before);
        QCOMPARE(model->undoStack()->count(), 0);
    }
    void trimLimitFeedbackExplainsTheSourceBoundary() {
        const Layout l{1, 1};
        auto json = makeTimelineJson(l);
        auto clips = json.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("currentAssetId", "source");
        clip.insert("inPointMs", 200);
        clip.insert("outPointMs", 1000);
        clips[0] = clip;
        json.insert("clips", clips);
        loadJson(json, l);
        seed(10, 0);
        controller()->setSnapEnabled(false);
        const auto from = clipPoint("c-0-0", 76);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, from);
        QTest::mouseMove(view.get(), from + QPoint(50, 0));
        QCOMPARE(clipJson("c-0-0").value("durationMs").toDouble(), 800.0);
        QCOMPARE(controller()->trimSourceClipId(), QString("c-0-0"));
        const auto feedback = controller()->property("trimSourceRange").toMap();
        QCOMPARE(feedback.value("startMs").toDouble(), -200.0);
        QCOMPARE(feedback.value("endMs").toDouble(), 800.0);
        QCOMPARE(feedback.value("limitReason").toString(), QString("Source end"));
        auto* guide = itemNamed("trimSourceGuide-c-0-0");
        auto* message = itemNamed("trimLimitFeedback-c-0-0");
        QVERIFY(guide && guide->isVisible());
        QVERIFY(message && message->isVisible());
        frame();
        auto* extent = itemNamed("trimSourceExtent-c-0-0");
        QVERIFY(extent);
        const auto image = view->grabWindow();
        QVERIFY(!image.isNull());
        const auto at = extent->mapToScene(QPointF(extent->width() / 2, extent->height() / 2)) * image.devicePixelRatio();
        QCOMPARE(image.pixelColor(int(at.x()), int(at.y())), extent->property("color").value<QColor>());
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, from + QPoint(50, 0));
        QVERIFY(controller()->property("trimSourceRange").toMap().isEmpty());
    }

    void sourceProbeDoesNotStartAnUntouchedTrim() {
        QTemporaryDir media;
        QVERIFY(media.isValid());
        const auto file = media.filePath("source.y4m");
        QVERIFY(writeSourceVideo(file, 2));
        const auto facts = nt::probeMedia(file.toStdString());
        QVERIFY(facts.opened);
        QCOMPARE(facts.durationSec, 2.0);
        auto* pool = QThreadPool::globalInstance();
        const int previousMaximum = pool->maxThreadCount();
        // native-rules #1: std::shared_ptr without a comment saying why unique ownership is impossible
        auto entered = std::make_shared<QSemaphore>();
        // native-rules #1: std::shared_ptr without a comment saying why unique ownership is impossible
        auto proceed = std::make_shared<QSemaphore>();
        pool->setMaxThreadCount(1);
        const auto restorePool = qScopeGuard([pool, proceed, previousMaximum]() {
            proceed->release();
            pool->waitForDone(3000);
            pool->setMaxThreadCount(previousMaximum);
        });
        pool->start([entered, proceed]() { entered->release(); proceed->acquire(); });
        QVERIFY(entered->tryAcquire(1, 5000));
        const Layout l{1, 2};
        auto json = makeTimelineJson(l);
        auto clips = json.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("mediaPath", file);
        clip.insert("currentAssetId", "source");
        clip.insert("durationMs", 1490);
        clip.insert("inPointMs", 0);
        clip.insert("outPointMs", 1490);
        clips[0] = clip;
        auto neighbour = clips[1].toObject();
        neighbour.insert("startMs", 1500);
        clips[1] = neighbour;
        json.insert("clips", clips);
        loadJson(json, l);
        seed(10, 0);
        QCOMPARE(controller()->sourceCapMs("c-0-0"), 1490.0);
        const auto before = model->documentJson();
        auto* item = itemNamed("clip-c-0-0");
        QVERIFY(item);
        const auto point = clipPoint("c-0-0", item->width() - 3);
        bool pressed = true;
        const auto releasePointer = qScopeGuard([this, &pressed, point]() {
            if (pressed && view) {
                controller()->cancelGesture();
                QTest::mouseRelease(view.get(), Qt::LeftButton, {}, point);
            }
        });
        QTest::mousePress(view.get(), Qt::LeftButton, {}, point);
        QCOMPARE(controller()->gestureKind(), QString("trim"));
        proceed->release();
        QTRY_COMPARE(controller()->sourceCapMs("c-0-0"), 2000.0);
        QCOMPARE(model->documentJson(), before);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, point);
        pressed = false;
        QCOMPARE(model->documentJson(), before);
        QCOMPARE(model->undoStack()->count(), 0);
    }
    void reusedClipsKeepTheirOverlapOrder() {
        load({1, 100}, 10, 0);
        seed(10, 0);
        auto clips = model->clipsJson();
        for (int i = 0; i < clips.size(); ++i) {
            auto clip = clips[i].toObject();
            const auto id = clip.value("id").toString();
            if (id != "c-0-10" && id != "c-0-33") { continue; }
            clip["durationMs"] = 100000;
            clips[i] = clip;
        }
        QVERIFY(model->replaceClips(clips));
        QPointer<QQuickItem> earlier = itemNamed("clip-c-0-10");
        QVERIFY(earlier);
        vs->setScrollLeftPx(3200);
        frame();
        frame();
        auto* later = itemNamed("clip-c-0-33");
        auto* lane = itemNamed("trackLane-track-0");
        QVERIFY(earlier);
        QVERIFY(later);
        QVERIFY(lane);
        QVERIFY(later->z() > earlier->z());
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, later->mapToScene(QPointF(20, 20)).toPoint());
        QCOMPARE(controller()->selection(), QStringList{"c-0-33"});
        QVERIFY(model->moveClip("c-0-33", 9500));
        frame();
        QVERIFY(earlier->z() > later->z());
        const double withinEarlier = vs->scrollLeftPx() - earlier->x() + 100;
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, earlier->mapToScene(QPointF(withinEarlier, 20)).toPoint());
        QCOMPARE(controller()->selection(), QStringList{"c-0-10"});
    }

    void sharedClipMenuClosesWhenItsSlotIsReassigned() {
        load({2, 400}, 10, 0);
        seed(10, 0);
        QTest::mouseClick(view.get(), Qt::RightButton, {}, clipPoint("c-0-2", 30));
        auto* menu = region->findChild<QObject*>("registryContextMenu-clip");
        QVERIFY(menu);
        QTRY_VERIFY(menu->property("opened").toBool());
        QPointer<QQuickItem> anchor = itemNamed("clip-c-0-2");
        auto changed = model->clipsJson();
        for (qsizetype i = 0; i < changed.size(); ++i) {
            auto value = changed[i].toObject();
            if (value["id"] == "c-0-2") { value["startMs"] = 200001; }
            if (value["id"] == "c-0-200") { value["startMs"] = 2000; }
            changed[i] = value;
        }
        QVERIFY(model->replaceClips(changed));
        QVERIFY(anchor);
        QVERIFY(anchor->isVisible());
        QCOMPARE(anchor->property("clipId").toString(), QString("c-0-200"));
        frame();
        QVERIFY(model->findClip("c-0-2"));
        QTRY_VERIFY_WITH_TIMEOUT(!menu->property("visible").toBool(), 1000);
    }

    void contextMenuKeepsTheMultiSelectionAndUsesItForDelete() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        const auto first = clipPoint("c-0-2", 30);
        const auto second = clipPoint("c-0-3", 30);
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, first);
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::ShiftModifier, second);
        const QStringList selected{"c-0-2", "c-0-3"};
        QCOMPARE(controller()->selection(), selected);
        const auto before = model->documentJson();
        auto* clip = itemNamed("clip-c-0-2");
        QVERIFY(clip);
        QTest::mouseClick(view.get(), Qt::RightButton, {}, first);
        auto* menu = region->findChild<QObject*>("registryContextMenu-clip");
        QVERIFY(menu);
        QTRY_VERIFY(menu->property("opened").toBool());
        QCOMPARE(controller()->selection(), selected);
        QTest::keyClick(view.get(), Qt::Key_Delete);
        QCOMPARE(model->documentJson(), before);
        QTest::keyClick(view.get(), Qt::Key_Escape);
        QTRY_VERIFY(!menu->property("visible").toBool());
        QTest::mouseClick(view.get(), Qt::RightButton, {}, second);
        QTRY_VERIFY(menu->property("opened").toBool());
        QCOMPARE(menu->property("context").toMap().value("clipId").toString(), QString("c-0-3"));
        QCOMPARE(region->findChildren<QObject*>("registryContextMenu-clip").size(), 1);
        QCOMPARE(controller()->selection(), selected);
        QTest::keyClick(view.get(), Qt::Key_Escape);
        QTRY_VERIFY(!menu->property("visible").toBool());
        // The clip menu is taller than the default window, and this test clicks its last row.
        view->resize(view->width(), 1400);
        frame();
        QTest::mouseClick(view.get(), Qt::RightButton, {}, clipPoint("c-0-2", 30));
        QTRY_VERIFY(menu->property("opened").toBool());
        frame();
        auto* remove = menu->findChild<QQuickItem*>("clipMenu-deleteSelected");
        QVERIFY(remove);
        const auto point = remove->mapToScene(QPointF(remove->width() / 2, remove->height() / 2)).toPoint();
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, point);
        QVERIFY(clipJson("c-0-2").isEmpty());
        QVERIFY(clipJson("c-0-3").isEmpty());
        QCOMPARE(model->undoStack()->count(), 1);
        model->undoStack()->undo();
        QCOMPARE(model->documentJson(), before);
    }

    void opensFittedWhenTheContentOverflows() {
        load({8, 400});
        // 400 s at 10 ms/px is 40 000 px: the first layout fits it.
        QCOMPARE(vs->msPerPx(), model->contentEndMs() / (vs->viewportWidthPx() - 64));
    }

    // ── Pan and scroll ──
    void horizontalSwipePansTheLanes() {
        load({8, 400}, 10, 1000);
        seed(10, 1000);
        // Trackpad swipe left: Qt pixel delta x -40 is DOM deltaX +40.
        wheel(lanesPoint(300), {-40, -6}, {});
        frame();
        QCOMPARE(vs->scrollLeftPx(), 1040.0);
        QCOMPARE(vs->scrollTopPx(), 0.0);
    }

    void shiftWheelPansTheLanes() {
        load({8, 400}, 10, 1000);
        seed(10, 1000);
        wheel(lanesPoint(300), {0, -30}, {}, Qt::ShiftModifier);
        frame();
        QCOMPARE(vs->scrollLeftPx(), 1030.0);
    }

    void verticalWheelScrollsTheTracks() {
        load({40, 50}, 10, 0);
        seed(10, 0);
        wheel(lanesPoint(300), {0, -90}, {});
        frame();
        QCOMPARE(vs->scrollTopPx(), 90.0);
        // Over the headers: forwarded to the lanes.
        wheel(QPointF(100, kToolbar + kRuler + 50), {0, -60}, {});
        frame();
        QCOMPARE(vs->scrollTopPx(), 150.0);
        // A plain wheel over the ruler is not the region's.
        wheel(QPointF(kHeaderWidth + 300, kToolbar + 10), {0, -60}, {});
        frame();
        QCOMPARE(vs->scrollTopPx(), 150.0);
        QCOMPARE(vs->scrollLeftPx(), 0.0);
    }

    void scrollStopsAtTheContentEdge() {
        load({8, 400}, 10, 0);
        seed(10, 0);
        vs->setScrollLeftPx(1e9);
        QCOMPARE(vs->scrollLeftPx(), vs->maxScrollLeftPx());
        QCOMPARE(vs->maxScrollLeftPx(), totalWidthPx(model->contentEndMs(), 10) - vs->viewportWidthPx());
    }

    // ── Scrollbar (TimelineScrollbar.tsx) ──
    void scrollbarThumbDragAndTroughClick() {
        load({8, 400}, 10, 0);
        seed(10, 0);
        auto* thumb = region->findChild<QQuickItem*>(QStringLiteral("scrollbarThumb"));
        QVERIFY(thumb);
        const ScrollThumb t = computeScrollThumb(vs->totalWidthPx(), vs->viewportWidthPx(), 0, vs->viewportWidthPx());
        QCOMPARE(thumb->width(), t.thumbWidth);
        QCOMPARE(thumb->x(), 0.0);
        const QPoint start = thumb->mapToScene(QPointF(thumb->width() / 2, 4)).toPoint();
        QTest::mousePress(view.get(), Qt::LeftButton, {}, start);
        for (int dx = 10; dx <= 100; dx += 10) QTest::mouseMove(view.get(), start + QPoint(dx, 0));
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, start + QPoint(100, 0));
        frame();
        const double expected = thumbDragScrollLeft(t, 0, 100);
        QCOMPARE(vs->scrollLeftPx(), expected);
        QVERIFY(std::abs(thumb->x() - expected / t.maxScroll * t.thumbTravel) < 1e-9);

        // A trough click centres the thumb on the pointer.
        auto* trough = region->findChild<QQuickItem*>(QStringLiteral("scrollbarTrough"));
        const ScrollThumb now = computeScrollThumb(vs->totalWidthPx(), vs->viewportWidthPx(), vs->scrollLeftPx(), vs->viewportWidthPx());
        const QPoint click = trough->mapToScene(QPointF(900, 4)).toPoint();
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, click);
        frame();
        QCOMPARE(vs->scrollLeftPx(), troughClickScrollLeft(now, 900));
    }

    // ── Ruler seek ──
    void rulerClickSeeksAndDragScrubs() {
        load({8, 400}, 10, 1000);
        seed(10, 1000);
        const QPoint p(static_cast<int>(kHeaderWidth + 200), static_cast<int>(kToolbar + 10));
        QTest::mousePress(view.get(), Qt::LeftButton, {}, p);
        QCOMPARE(clock->time(), (200.0 + 1000.0) * 10.0);
        QTest::mouseMove(view.get(), p + QPoint(50, 0));
        QCOMPARE(clock->time(), (250.0 + 1000.0) * 10.0);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, p + QPoint(50, 0));
        // The playhead line sits under the click.
        auto* playhead = region->findChild<QQuickItem*>(QStringLiteral("playhead"));
        frame();
        QCOMPARE(playhead->x() + 8, 250.0);
    }

    // ── Vertical virtualization (TracksRegionVirtualization.test.tsx) ──
    void mountsOnlyTheVisibleRows() {
        load({319, 2});
        const double rowsHeight = kRegionHeight - kToolbar - kRuler - 14;
        const int visibleRows = static_cast<int>(std::ceil(rowsHeight / 64.0));
        QCOMPARE(itemsNamed(QStringLiteral("trackHeader-")).size(), visibleRows + 3);
        QCOMPARE(itemsNamed(QStringLiteral("trackLane-")).size(), visibleRows + 3);
        vs->setScrollTopPx(200 * 64);
        frame();
        QVERIFY(itemNamed(QStringLiteral("trackHeader-track-200")) != nullptr);
        QVERIFY(itemNamed(QStringLiteral("trackHeader-track-0")) == nullptr);
        QVERIFY(itemsNamed(QStringLiteral("trackHeader-")).size() < 20);
        QCOMPARE(rows->contentHeight(), 319.0 * 64.0);
        // Header and lane of a row share the vertical position.
        auto* header = itemNamed(QStringLiteral("trackHeader-track-200"));
        auto* lane = itemNamed(QStringLiteral("trackLane-track-200"));
        QCOMPARE(header->mapToScene({0, 0}).y(), lane->mapToScene({0, 0}).y());
        QCOMPARE(header->mapToScene({0, 0}).y(), kToolbar + kRuler);
    }

    void visibleTrackWindowMatchesTheWeb() {
        // trackWindow.ts on 10 rows of 64 px with one of 120 px.
        std::vector<double> tops;
        std::vector<double> heights;
        double top = 0;
        for (int i = 0; i < 10; ++i) {
            const double h = i == 4 ? 120 : 64;
            tops.push_back(top);
            heights.push_back(h);
            top += h;
        }
        nt::TrackWindow w = nt::visibleTrackWindow(tops, heights, 0, 100);
        QCOMPARE(w.start, 0);
        QCOMPARE(w.end, 5);
        QCOMPARE(w.top, 0.0);
        QCOMPARE(w.bottom, top - tops[5]);
        w = nt::visibleTrackWindow(tops, heights, 300, 100);
        // Row 4 (256..376) holds the scroll; rows 1..7 with 3 of overscan.
        QCOMPARE(w.start, 1);
        QCOMPARE(w.end, 9);
        w = nt::visibleTrackWindow({}, {}, 0, 100);
        QCOMPARE(w.start, 0);
        QCOMPARE(w.end, 0);
    }

    void verticalZoomScalesRowsAndKeepsTheTopRow() {
        load({100, 2});
        vs->setScrollTopPx(10 * 64 + 32);  // half way into row 10
        frame();
        vs->setVerticalZoom(1.5);
        frame();
        QCOMPARE(rows->contentHeight(), 100 * 96.0);
        QCOMPARE(vs->scrollTopPx(), 10 * 96.0 + 48.0);
        auto* lane = itemNamed(QStringLiteral("trackLane-track-10"));
        QCOMPARE(lane->height(), 96.0);
    }

    // ── Horizontal virtualization (TracksRegionHorizontalVirtualization.test.tsx) ──
    void windowsSparseTracksAsTheTimelineScrolls() {
        load({1, 10});
        // 10 clips of 500 ms every second, a 500 px viewport at 10 ms/px.
        view->resize(static_cast<int>(kHeaderWidth + 500), kRegionHeight);
        frame();
        seed(10, 0);
        QVERIFY(itemNamed(QStringLiteral("clip-c-0-0")));
        QVERIFY(!itemNamed(QStringLiteral("clip-c-0-9")));
        vs->setScrollLeftPx(700);
        frame();
        // maxScroll clamps 700 to the content: 10 s -> 1000 px + 200 -> 1280 - 500.
        QCOMPARE(vs->scrollLeftPx(), 700.0);
        QVERIFY(!itemNamed(QStringLiteral("clip-c-0-0")));
        QVERIFY(itemNamed(QStringLiteral("clip-c-0-9")));
    }

    void culledClipCountStaysBoundedOnALargeTimeline_data() {
        QTest::addColumn<int>("tracks");
        QTest::addColumn<int>("clipsPerTrack");
        QTest::newRow("50 tracks x 200 clips") << 50 << 200;
        QTest::newRow("200 tracks, 2000 clips") << 200 << 10;
    }
    void culledClipCountStaysBoundedOnALargeTimeline() {
        QFETCH(int, tracks);
        QFETCH(int, clipsPerTrack);
        load({tracks, clipsPerTrack});
        QRandomGenerator rng(42);
        int maxSeen = 0;
        for (int step = 0; step < 40; ++step) {
            switch (step % 4) {
            case 0: vs->setScrollLeftPx(rng.bounded(vs->maxScrollLeftPx() + 1)); break;
            case 1: vs->setScrollTopPx(rng.bounded(vs->maxScrollTopPx() + 1)); break;
            case 2: vs->zoomTo(0.5 + rng.bounded(40.0), 0); break;
            case 3: wheel(lanesPoint(rng.bounded(1200)), {0, rng.bounded(30) - 15}, {}, Qt::ControlModifier); break;
            }
            frame();
            const int items = itemsNamed(QStringLiteral("clip-")).size();
            const int expected = expectedClipItems();
            QCOMPARE(items, expected);
            maxSeen = std::max(maxSeen, items);
        }
        // At the default zoom a lane holds a few screens of clips, whatever
        // the document length.
        vs->zoomTo(10, 0);
        frame();
        const int atDefault = itemsNamed(QStringLiteral("clip-")).size();
        QCOMPARE(atDefault, expectedClipItems());
        QVERIFY2(atDefault * 10 < tracks * clipsPerTrack, qPrintable(QString::number(atDefault)));
        qInfo("instantiated clips: max %d over the script, %d at 10 ms/px, of %d", maxSeen, atDefault,
              tracks * clipsPerTrack);
    }

    // D28: a dragged clip keeps its delegate and its grab past the window and
    // the overscan, and the drop lands at the pointer.
    void draggedClipSurvivesPastTheOverscan() {
        load({4, 400}, 10, 0);
        seed(10, 0);
        QPointer<QQuickItem> clip = itemNamed(QStringLiteral("clip-c-0-2"));
        QVERIFY(clip);
        auto* gestures = region->findChild<QQuickItem*>(QStringLiteral("clipGestures"));
        QVERIFY(gestures);
        auto* laneModel = laneModels().first();
        const QPoint press = clip->mapToScene(QPointF(20, 20)).toPoint();
        QTest::mousePress(view.get(), Qt::LeftButton, {}, press);
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        QCOMPARE(laneModel->pinnedClipId(), QStringLiteral("c-0-2"));
        // Scroll the clip's own place far past the window and the overscan.
        const double scroll = 20000;
        vs->setScrollLeftPx(scroll);
        frame();
        frame();
        const double clipEndPx = (2000.0 + 800.0) / 10.0;
        QVERIFY(clipEndPx < vs->clipWindowStartMs() / 10.0);
        QVERIFY2(clip, "the dragged clip's delegate was destroyed");
        // The gesture controller holds the pointer, whatever the delegate does.
        QCOMPARE(view->mouseGrabberItem(), gestures);
        QTest::mouseMove(view.get(), press + QPoint(60, 0));
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(60, 0));
        frame();
        // Pointer travel 60 px plus scroll travel 20 000 px at 10 ms/px.
        const double expectedStart = 2000.0 + (60.0 + scroll) * 10.0;
        const nt::Clip* moved = nullptr;
        for (const auto& c : model->timeline().clips)
            if (c.id == "c-0-2") moved = &c;
        QCOMPARE(moved->startMs, expectedStart);
        // The drop is under the pointer: the time at the pointer minus the
        // grab offset inside the clip.
        const double pointerViewportX = press.x() + 60 - kHeaderWidth;
        QCOMPARE(vs->timeAtViewportX(pointerViewportX) - 20.0 * 10.0, expectedStart);
        QCOMPARE(laneModel->pinnedClipId(), QString());
        QVERIFY(clip);  // now inside the window at its new place
        QCOMPARE(clip->x() - vs->scrollLeftPx(), expectedStart / 10.0 - scroll);
    }

    // Without the pin a pooled delegate can be reassigned to another clip.
    void withoutThePinTheDelegateIsReassigned() {
        load({4, 400}, 10, 0);
        seed(10, 0);
        QPointer<QQuickItem> clip = itemNamed(QStringLiteral("clip-c-0-2"));
        auto* laneModel = laneModels().first();
        const QPoint press = clip->mapToScene(QPointF(20, 20)).toPoint();
        QTest::mousePress(view.get(), Qt::LeftButton, {}, press);
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        laneModel->setPinnedClipId(QString());
        vs->setScrollLeftPx(20000);
        frame();
        frame();
        QVERIFY(clip);
        QVERIFY(clip->property("clipId").toString() != "c-0-2");
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(40, 0));
    }

    void moveKeepsTheDelegate() {
        load({2, 20}, 10, 0);
        seed(10, 0);
        QPointer<QQuickItem> clip = itemNamed(QStringLiteral("clip-c-0-1"));
        QVERIFY(model->moveClip(QStringLiteral("c-0-1"), 3500));
        frame();
        QVERIFY(clip);
        QCOMPARE(clip->x(), 350.0);
    }

    // D30: playback moves the playhead and nothing else.
    void playbackTouchesNoModelOrDelegate() {
        load({50, 200}, 10, 0);
        seed(10, 0);
        auto* ruler = region->findChild<RulerCanvas*>(QStringLiteral("rulerCanvas"));
        auto* playhead = region->findChild<QQuickItem*>(QStringLiteral("playhead"));
        const QList<LaneClipModel*> lanes = laneModels();
        QVERIFY(!lanes.isEmpty());
        struct Counters {
            int laneRecomputes = 0;
            int rowWindowUpdates = 0;
            int clipWindowUpdates = 0;
            int rulerPaints = 0;
            int clipItems = 0;
        };
        const auto read = [&]() {
            Counters c;
            for (LaneClipModel* m : lanes) c.laneRecomputes += m->recomputeCount();
            c.rowWindowUpdates = rows->windowUpdates();
            c.clipWindowUpdates = vs->clipWindowUpdates();
            c.rulerPaints = ruler->paintCount();
            c.clipItems = itemsNamed(QStringLiteral("clip-")).size();
            return c;
        };
        std::vector<std::unique_ptr<QSignalSpy>> dataSpies;
        for (LaneClipModel* m : lanes) dataSpies.push_back(std::make_unique<QSignalSpy>(m, &QAbstractItemModel::dataChanged));
        QSignalSpy rowData(rows, &QAbstractItemModel::dataChanged);
        QList<QPointer<QQuickItem>> clipsBefore;
        for (QQuickItem* it : itemsNamed(QStringLiteral("clip-"))) clipsBefore.append(it);

        const Counters before = read();
        const double x0 = playhead->x();
        clock->play();
        for (int i = 0; i < 60; ++i) {
            QTest::qWait(5);
            clock->tick();
            frame();
        }
        clock->pause();
        // A seek and a scrub over the ruler move the playhead too.
        clock->seek(9000);
        frame();
        const Counters after = read();
        QVERIFY(playhead->x() != x0);
        QCOMPARE(after.laneRecomputes, before.laneRecomputes);
        QCOMPARE(after.rowWindowUpdates, before.rowWindowUpdates);
        QCOMPARE(after.clipWindowUpdates, before.clipWindowUpdates);
        QCOMPARE(after.rulerPaints, before.rulerPaints);
        QCOMPARE(after.clipItems, before.clipItems);
        for (const auto& spy : dataSpies) QCOMPARE(spy->count(), 0);
        QCOMPARE(rowData.count(), 0);
        for (const auto& p : clipsBefore) QVERIFY(p);

        // The counters do move on a scroll: the check can fail.
        vs->setScrollLeftPx(5000);
        frame();
        const Counters scrolled = read();
        QVERIFY(scrolled.laneRecomputes > after.laneRecomputes);
        QVERIFY(scrolled.clipWindowUpdates > after.clipWindowUpdates);
        QVERIFY(scrolled.rulerPaints > after.rulerPaints);
    }

    // F2: a scroll during a drag, then a release with no move: the drop is
    // still under the pointer (useClipDrag reapplies the move before commit).
    void dropAfterAScrollWithoutAMoveLandsAtThePointer() {
        load({4, 400}, 10, 0);
        seed(10, 0);
        QQuickItem* clip = itemNamed(QStringLiteral("clip-c-0-2"));
        QVERIFY(clip);
        const QPoint press = clip->mapToScene(QPointF(20, 20)).toPoint();
        QTest::mousePress(view.get(), Qt::LeftButton, {}, press);
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        vs->setScrollLeftPx(3000);
        frame();
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(40, 0));
        frame();
        double start = -1;
        for (const auto& c : model->timeline().clips)
            if (c.id == "c-0-2") start = c.startMs;
        QCOMPARE(start, 2000.0 + (40.0 + 3000.0) * 10.0);
    }

    // F3: replacing a scrolled document with a shorter one resets the row
    // model without row signals inside the reset.
    void replacingWithAShorterDocumentKeepsTheRowModelValid() {
        load({100, 2});
        QAbstractItemModelTester tester(rows, QAbstractItemModelTester::FailureReportingMode::QtTest);
        vs->setScrollTopPx(90 * 64);
        frame();
        QSignalSpy inserted(rows, &QAbstractItemModel::rowsInserted);
        QSignalSpy aboutToReset(rows, &QAbstractItemModel::modelAboutToBeReset);
        QSignalSpy reset(rows, &QAbstractItemModel::modelReset);
        bool insertedInsideReset = false;
        connect(rows, &QAbstractItemModel::rowsAboutToBeInserted, this,
                [&]() { insertedInsideReset = insertedInsideReset || aboutToReset.count() > reset.count(); });
        model->setTimeline(makeTimeline({10, 2}));
        frame();
        QVERIFY(!insertedInsideReset);
        QCOMPARE(vs->scrollTopPx(), vs->maxScrollTopPx());
        QCOMPARE(rows->rowCount(), rows->windowEnd() - rows->windowStart());
        QCOMPARE(itemsNamed(QStringLiteral("trackHeader-")).size(), rows->rowCount());
        QVERIFY(rows->rowCount() > 0);
    }

    void perf2HoverOnlyUpdatesItsClip() {
        load({4,100});
        auto* target=itemNamed("clip-c-0-0");
        auto* untouched=itemNamed("clip-c-1-0");
        QVERIFY(target && untouched);
        const int handlersBefore=untouched->property("toolPreviewHandlerRuns").toInt();
        QSignalSpy updates(untouched,SIGNAL(toolPreviewChanged()));
        const auto at=target->mapToScene({20,20});
        for (int i=0;i<120;++i) {
            controller()->updateToolHover("c-0-0","body",at.x()+i*0.1,at.y(),0);
        }
        qInfo()<<"PERF2 observed unrelated hover updates"<<updates.count();
        QCOMPARE(updates.count(),0);
        QCOMPARE(untouched->property("toolPreviewHandlerRuns").toInt(),handlersBefore);
        QVERIFY2(itemsNamed("musicLoopRepeats-").isEmpty(),"Non-loop clips allocated seam canvases");
        qInfo()<<"PERF2 unrelated clip hover binding updates / 120 moves"<<updates.count();
        const auto readsBefore=controller()->selectionReads();
        controller()->setSelection({"c-0-0"});
        QVERIFY(controller()->selectionReads()-readsBefore<=2);
        QVERIFY(target->property("selected").toBool());
        controller()->setSelection({"c-1-0"});
        QVERIFY(!target->property("selected").toBool());
        QVERIFY(untouched->property("selected").toBool());
    }

    void perf2SelectionSubscriptionsAreBounded() {
        load({4,100});
        const auto before=controller()->selectionReads();
        controller()->setSelection({"c-0-0"});
        QVERIFY(controller()->selectionReads()-before<=2);
    }

    void perf2SeamCanvasesAreLazy() {
        load({4,100},10,0);
        const int seams=itemsNamed("musicLoopRepeats-").size();
        qInfo()<<"PERF2 observed non-loop seam canvases"<<seams;
        QCOMPARE(seams,0);
        auto clip=model->clipObject(*model->findClip("c-0-0"));  // json-boundary: clip JSON equals the expected JSON
        clip["durationMs"]=1000000;
        clip["loopLengthMs"]=1000;
        QVERIFY(model->patchClips({clip}));
        frame();
        auto* canvas=itemNamed("musicLoopRepeats-c-0-0");
        QVERIFY(canvas);
        QVERIFY(canvas->width()>0);
        QVERIFY(canvas->width()<=vs->viewportWidthPx());
    }

    void perf2ForeignPinDoesNotScanLane() {
        TimelineModel doc; doc.setTimeline(makeTimeline({2,200}));
        TimelineViewState state; state.setViewportWidthPx(600); state.zoomTo(10,0); state.flush();
        LaneClipModel lane; lane.setTrackId("track-1"); lane.setTimeline(&doc); lane.setViewState(&state);
        const auto before=lane.windowVisits();
        lane.setPinnedClipId("c-0-199");
        const auto visits=lane.windowVisits()-before;
        qInfo()<<"PERF2 observed foreign-pin clip visits"<<visits;
        QVERIFY(visits<20);
    }

    void perf2UnrelatedInsertionDoesNotRebuildLane() {
        TimelineModel doc; doc.setTimeline(makeTimeline({2,200}));
        LaneClipModel lane; lane.setTrackId("track-1"); lane.setTimeline(&doc);
        const auto before=lane.rebuildCount();
        auto clips=doc.clipsJson();
        auto added=doc.clipObject(*doc.findClip("c-0-0")); added["id"]="added"; clips.append(added);  // json-boundary: clip JSON equals the expected JSON
        QVERIFY(doc.replaceClips(clips));
        const auto rebuilds=lane.rebuildCount()-before;
        qInfo()<<"PERF2 observed unrelated insertion lane rebuilds"<<rebuilds;
        QCOMPARE(rebuilds,0);
    }

    void perf2SharedLaneIndexAndForeignPin() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({64,200}));
        TimelineViewState state;
        state.setViewportWidthPx(600);
        state.zoomTo(10,0);
        state.flush();
        std::vector<std::unique_ptr<LaneClipModel>> lanes;
        for (int t=0; t<64; ++t) {
            auto lane=std::make_unique<LaneClipModel>();
            lane->setTrackId(QStringLiteral("track-%1").arg(t));
            lane->setTimeline(&doc);
            lane->setViewState(&state);
            lanes.push_back(std::move(lane));
        }
        quint64 rebuildVisits=0;
        for (const auto& lane : lanes) { rebuildVisits+=lane->rebuildClipVisits(); }
        qInfo()<<"PERF2 observed lane rebuild visits"<<rebuildVisits;
        QCOMPARE(rebuildVisits,12800);
        QCOMPARE(doc.trackIndexVisits(),12800);
        quint64 visits=0;
        for (auto& lane : lanes) {
            const auto before=lane->windowVisits();
            lane->setPinnedClipId("c-0-199");
            visits+=lane->windowVisits()-before;
        }
        QVERIFY2(visits<1500,qPrintable(QString::number(visits)));
        const auto untouched=lanes[1]->rebuildCount();
        auto clip=doc.clipObject(*doc.findClip("c-0-0"));  // json-boundary: clip JSON equals the expected JSON
        clip.insert("name","renamed");
        const auto indexBefore=doc.trackIndexVisits();
        QVERIFY(doc.patchClips({clip}));
        QVERIFY(doc.trackIndexVisits()-indexBefore<=200);
        QCOMPARE(lanes[1]->rebuildCount(),untouched);
        auto clips=doc.clipsJson();
        auto added=doc.clipObject(*doc.findClip("c-0-0")); added["id"]="added";  // json-boundary: clip JSON equals the expected JSON
        clips.append(added);
        QVERIFY(doc.replaceClips(clips));
        QCOMPARE(lanes[1]->rebuildCount(),untouched);
        qInfo()<<"PERF2 lane index visits"<<doc.trackIndexVisits()<<"pin window visits"<<visits;
    }

    void perf2ForeignEditReleasesIndexedSnapshot() {
        TimelineModel doc; doc.setTimeline(makeTimeline({2,200}));
        LaneClipModel lane; lane.setTrackId("track-1"); lane.setTimeline(&doc);
        const std::weak_ptr<const nt::Timeline> before=doc.snapshot();
        auto clip=doc.clipObject(*doc.findClip("c-0-0")); clip["name"]="foreign edit";  // json-boundary: clip JSON equals the expected JSON
        QVERIFY(doc.patchClips({clip}));
        QVERIFY(before.expired());
        const auto* empty=&doc.trackClipIndices("missing-0");
        for (int i=1;i<10000;++i) { QCOMPARE(&doc.trackClipIndices(QString("missing-%1").arg(i)),empty); }
        QCOMPARE(lane.clipIds().front(),QString("c-1-0"));
    }

    void perf2EffectQueriesAreBounded() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({64,200}));
        const auto before=doc.clipQueryVisits();
        for (int i=0;i<120;++i) {
            const auto clip=doc.clipAt("track-32",5000);
            QVERIFY(!clip.isEmpty());
        }
        const auto visits=doc.clipQueryVisits()-before;
        QVERIFY2(visits<2000,qPrintable(QString::number(visits)));
        QCOMPARE(doc.trackIndexVisits(),12800);
        const auto reads=doc.effectClipReads();
        QCOMPARE(doc.effectClips({"c-0-0","c-63-199"}).size(),2);
        QCOMPARE(doc.effectClipReads()-reads,2);
        qInfo()<<"PERF2 effect hit-test visits / 120 queries"<<visits;
        const auto selected=doc.effectClips({"c-63-199","c-0-0","c-0-0"});
        QCOMPARE(selected.size(),2);
        QCOMPARE(selected.front().toMap().value("id").toString(),QString("c-0-0"));
        QVERIFY(doc.clipAt("track-32",5800).isEmpty());
    }

    // F7: a lane model follows a replaced document without being recreated.
    void laneModelFollowsADocumentReplacement() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 5}));
        TimelineViewState state;
        state.setViewportWidthPx(100000);
        state.flush();
        LaneClipModel lane;
        lane.setTimeline(&doc);
        lane.setTrackId(QStringLiteral("track-0"));
        lane.setViewState(&state);
        QCOMPARE(lane.count(), 5);
        const std::weak_ptr<const nt::Timeline> first = doc.snapshot();
        doc.setTimeline(makeTimeline({1, 3}));
        QCOMPARE(lane.count(), 3);
        QCOMPARE(lane.trackClipCount(), 3);
        QVERIFY2(first.expired(), "the lane model still holds the replaced document");
        doc.close();
        QCOMPARE(lane.count(), 0);
    }

    void laneModelNotifiesWhenRegisteredMediaResolves_data() {
        QTest::addColumn<bool>("audio");
        QTest::newRow("video") << false;
        QTest::newRow("audio") << true;
    }

    void laneModelNotifiesWhenRegisteredMediaResolves() {
        QFETCH(bool, audio);
        const auto type = audio ? nt::MediaType::Audio : nt::MediaType::Video;
        nt::Timeline timeline = makeTimeline({1, 1});
        timeline.clips.front().mediaType = type;
        timeline.clips.front().mediaPath.clear();
        timeline.clips.front().audioPath.clear();
        TimelineModel doc;
        doc.setTimeline(std::move(timeline));
        LaneClipModel lane;
        lane.setTimeline(&doc);
        lane.setTrackId(QStringLiteral("track-0"));
        QCOMPARE(lane.count(), 1);
        QCOMPARE(lane.data(lane.index(0), LaneClipModel::MediaSourceRole).toString(), QString());
        QSignalSpy changed(&lane, &QAbstractItemModel::dataChanged);
        nt::Clip media = doc.snapshot()->clips.front();
        media.mediaPath = "/resolved/video.mp4";
        media.audioPath = "/resolved/audio.wav";
        const QJsonObject raw = doc.clipObject(media);  // json-boundary: clip JSON equals the expected JSON
        doc.registerMedia(media);
        QCOMPARE(doc.clipObject(doc.snapshot()->clips.front()), raw);  // json-boundary: clip JSON equals the expected JSON
        QCOMPARE(changed.count(), 1);
        const auto roles = changed.front().at(2).value<QList<int>>();
        QVERIFY(roles.isEmpty() || roles.contains(LaneClipModel::MediaSourceRole));
        QCOMPARE(lane.data(lane.index(0), LaneClipModel::MediaSourceRole).toString(),
                 type == nt::MediaType::Audio ? QStringLiteral("/resolved/audio.wav")
                                              : QStringLiteral("/resolved/video.mp4"));
        doc.registerMedia(media);
        QCOMPARE(changed.count(), 1);
    }

    // F6: the first content decides the fit; an edit that moves the content
    // end does not rezoom, a resize still refits.
    void contentEditsDoNotRefit() {
        load({8, 200});
        const double fitted = vs->msPerPx();
        QCOMPARE(fitted, model->contentEndMs() / (vs->viewportWidthPx() - 64));
        QVERIFY(model->moveClip(QStringLiteral("c-0-199"), 300000));
        frame();
        QCOMPARE(vs->msPerPx(), fitted);
        view->resize(kRegionWidth - 400, kRegionHeight);
        frame();
        QCOMPARE(vs->msPerPx(), model->contentEndMs() / (vs->viewportWidthPx() - 64));
        // After a manual zoom nothing refits.
        vs->zoomTo(20, 0);
        view->resize(kRegionWidth, kRegionHeight);
        frame();
        QCOMPARE(vs->msPerPx(), 20.0);
    }

    // F8: a long transition draws only the stripes in view.
    void transitionStripesAreBoundedByTheViewport() {
        unload();
        layout = {1, 1, 1000, 120000};
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        QJsonObject json = makeTimelineJson(layout);
        QJsonArray clips = json.value("clips").toArray();
        QJsonObject firstClip = clips.at(0).toObject();
        firstClip.insert("transitionIn", QJsonObject{{"type", "crossfade"}, {"durationMs", 60000}});
        clips.replace(0, firstClip);
        json.insert("clips", clips);
        model->setTimeline(parseTimeline(json));
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        frame();
        seed(0.5, 0);
        QQuickItem* wedge = itemNamed(QStringLiteral("transitionWedge"));
        QVERIFY(wedge);
        QCOMPARE(wedge->width(), 120000.0);
        const int stripes = wedge->property("stripeCount").toInt();
        const double step = 6 * std::sqrt(2.0);
        const int bound = static_cast<int>((vs->viewportWidthPx() + wedge->height()) / step) + 4;
        QVERIFY2(stripes > 0 && stripes <= bound, qPrintable(QStringLiteral("%1 stripes, bound %2").arg(stripes).arg(bound)));
        // Scrolled to the middle, the stripes still cover the viewport.
        vs->setScrollLeftPx(50000);
        frame();
        QVERIFY(wedge->property("stripeCount").toInt() <= bound);
        const double first = wedge->property("firstStripeX").toDouble();
        QVERIFY(first <= 50000);
        QVERIFY(first + wedge->height() + step > 50000);
    }

    // ── M4: editing ──

    // S1 F1: every registered controller edit can replace the built-in action.
    void controllerEditsUseRegistry_data() {
        QTest::addColumn<QString>("registration");
        QTest::addColumn<QString>("editName");
        QTest::addColumn<QString>("tool");
        QTest::addColumn<QString>("part");
        QTest::addColumn<int>("keyCode");
        QTest::addColumn<int>("modifiers");
        QTest::addColumn<bool>("rippleMode");
        QTest::addColumn<bool>("multi");
        const auto row = [](const char* label, const char* name, const char* tool, const char* part,
                            int key = 0, int modifiers = 0, bool ripple = false, bool multi = false) {
            for (const QString& registration : {QStringLiteral("override"), QStringLiteral("register"),
                                                QStringLiteral("refuse")}) {
                const QByteArray rowName = QByteArray(label) + '-' + registration.toLatin1();
                QTest::newRow(rowName.constData()) << registration << QString::fromLatin1(name)
                    << QString::fromLatin1(tool) << QString::fromLatin1(part) << key << modifiers << ripple << multi;
            }
        };
        row("delete", "deleteSelected", "select", "", Qt::Key_Delete);
        row("shift-delete", "rippleDeleteSelected", "select", "", Qt::Key_Delete, Qt::ShiftModifier);
        row("ripple-mode-delete", "rippleDeleteSelected", "select", "", Qt::Key_Delete, 0, true);
        row("plain-head", "trimClipStart", "select", "start");
        row("plain-tail", "trimClipEnd", "select", "end");
        row("ripple-head", "rippleTrimClipStart", "ripple", "start");
        row("ripple-tail", "rippleTrimClipEnd", "ripple", "end");
        row("roll-head", "rollClipEdge", "roll", "start");
        row("roll-tail", "rollClipEdge", "select", "end", 0, Qt::ControlModifier);
        row("stretch-head", "rateStretchClip", "rateStretch", "start");
        row("stretch-tail", "rateStretchClip", "rateStretch", "end");
        row("insert-drop", "resolveDropAction", "select", "body", 0, Qt::ControlModifier);
        row("move", "moveClip", "select", "body");
        row("multi-move", "moveSelectedClips", "select", "body", 0, 0, false, true);
        row("slip", "slipClip", "slip", "body");
        row("slide", "slideClip", "slide", "body");
        row("cut", "splitClipAtTime", "cut", "body");
        row("split-key", "splitSelectedAtPlayhead", "select", "", Qt::Key_K, Qt::ControlModifier);
        row("nudge", "nudge", "select", "", Qt::Key_Right, Qt::AltModifier);
    }

    void controllerEditsUseRegistry() {
        QFETCH(QString, registration);
        QFETCH(QString, editName);
        QFETCH(QString, tool);
        QFETCH(QString, part);
        QFETCH(int, keyCode);
        QFETCH(int, modifiers);
        QFETCH(bool, rippleMode);
        QFETCH(bool, multi);
        load({4, 20, 800, 800}, 10, 0);
        seed(10, 0);
        auto* g = controller();
        g->setSnapEnabled(false);
        g->setLinkedSelection(false);
        g->setActiveTool(tool);
        g->setRippleMode(rippleMode);
        g->setSelection(multi ? QStringList{"c-0-2", "c-1-2"} : QStringList{"c-0-2"});
        clock->seek(2000);
        // A finite source cap, including the neighbour that bounds a head roll.
        QJsonArray clips = model->clipsJson();
        for (qsizetype i = 0; i < clips.size(); ++i) {
            auto clip = clips.at(i).toObject();
            clip.insert("currentAssetId", "asset-" + clip.value("id").toString());
            clip.insert("inPointMs", 200);
            clip.insert("outPointMs", 1000);
            clips.replace(i, clip);
        }
        QVERIFY(model->replaceClips(clips));
        frame();
        const QJsonArray before = model->clipsJson();
        const QByteArray documentBefore = model->documentJson();
        const QJsonObject rawBefore = model->documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        const auto previousEdits = nt::app::edits();
        const auto previousOverrides = nt::app::editOverrides();
        const auto restore = qScopeGuard([previousEdits, previousOverrides] {
            nt::app::edits() = previousEdits;
            nt::app::editOverrides() = previousOverrides;
        });
        const bool refusing = registration == "refuse";
        std::vector<QJsonObject> documents;
        std::vector<QJsonObject> payloads;
        std::vector<int> undoCounts;
        const nt::app::Edit edit = nt::test::jsonTestEdit([&](QJsonObject raw, const QJsonObject& payload) {
            documents.push_back(raw);
            payloads.push_back(payload);
            undoCounts.push_back(model->undoStack()->count());
            if (refusing) {
                return raw;
            }
            QJsonArray result = raw.value("clips").toArray();
            for (qsizetype i = 0; i < result.size(); ++i) {
                auto clip = result.at(i).toObject();
                clip.insert("registryVisits", clip.value("registryVisits").toInt() + 1);
                result.replace(i, clip);
            }
            raw.insert("clips", result);
            return raw;
        });
        if (registration == "register") {
            nt::app::edits().remove(editName);
            QVERIFY(nt::app::registerEdit(editName, edit));
        } else {
            QVERIFY(nt::app::overrideEdit(editName, edit));
        }
        if (keyCode) {
            QVERIFY(g->handleKey(keyCode, keyCode == Qt::Key_K ? "k" : "", modifiers, false));
        } else {
            const double x = part == "start" ? 3 : part == "end" ? 76 : 30;
            const QPoint from = clipPoint("c-0-2", x);
            const auto mods = static_cast<Qt::KeyboardModifiers>(modifiers);
            drag(from, from + QPoint(30, 0), 6,
                 editName == "resolveDropAction" ? Qt::NoModifier : mods,
                 editName == "resolveDropAction" ? mods : Qt::NoModifier);
        }
        QVERIFY2(!payloads.empty(), qPrintable(editName + " bypassed its registered override"));
        QCOMPARE(clipJson("c-0-2").value("registryVisits").toInt(), refusing ? 0 : int(payloads.size()));
        for (size_t i = 0; i < documents.size(); ++i) {
            auto raw = documents[i];
            const auto inputClips = raw.take("clips").toArray();
            auto expectedRaw = rawBefore;
            expectedRaw.remove("clips");
            QCOMPARE(raw, expectedRaw);
            // A move step writes only the clips under the playhead (for the
            // preview); the others reach the document on release.
            const bool live = editName == "moveClip" || editName == "moveSelectedClips";
            if (!live) QCOMPARE(inputClips.at(0).toObject().value("registryVisits").toInt(), refusing ? 0 : int(i));
            QCOMPARE(undoCounts[i], 0);  // previews never push commands
            QCOMPARE(payloads[i].value("linked"), QJsonValue(false));
        }
        const auto payload = payloads.back();
        if (editName == "deleteSelected" || editName == "rippleDeleteSelected" || editName == "resolveDropAction") {
            QCOMPARE(payload.value("selectedIds").toArray(), QJsonArray{"c-0-2"});
        } else if (editName == "splitSelectedAtPlayhead") {
            QCOMPARE(payload.value("selectedIds").toArray(), QJsonArray{"c-0-2"});
            QCOMPARE(payload.value("timeMs"), QJsonValue(2000));
        } else {
            QCOMPARE(payload.value("clipId").toString(), QStringLiteral("c-0-2"));
        }
        if (part == "end" || editName == "rollClipEdge" || editName == "slipClip") {
            if (editName != "rateStretchClip") {
                QCOMPARE(payload.value("maxSourceDurationMs"), QJsonValue(1000));
            }
        }
        if (editName == "rateStretchClip") {
            QCOMPARE(payload.value("edge").toString(), part);
            QCOMPARE(payload.value("durationMs"), QJsonValue(part == "start" ? 500 : 1100));
        } else if (editName == "slipClip") {
            QCOMPARE(payload.value("sourceDeltaMs"), QJsonValue(-300));
        } else if (editName == "splitClipAtTime") {
            QCOMPARE(payload.value("atMs"), QJsonValue(1900));
        } else if (editName == "nudge") {
            QCOMPARE(payload.value("frames"), QJsonValue(1));
        } else if (editName.contains("Trim") || editName.startsWith("trim") || editName == "rollClipEdge" ||
                   editName == "moveClip" || editName == "moveSelectedClips" || editName == "slideClip") {
            QCOMPARE(payload.value("deltaMs"), QJsonValue(part == "start" && editName != "rollClipEdge" ? -300 : 300));
        }
        if (editName == "rollClipEdge") {
            QCOMPARE(payload.value("edge").toString(), part);
        }
        if (editName == "moveSelectedClips") {
            QCOMPARE(payload.value("selectedIds").toArray(), (QJsonArray{"c-0-2", "c-1-2"}));
        }
        if (editName == "resolveDropAction") {
            QCOMPARE(payload.value("mode").toString(), QStringLiteral("insert"));
            QVERIFY(documents.front().value("clips").toArray() != before);  // receives the live move
        }
        QCOMPARE(model->undoStack()->count(), refusing && editName != "resolveDropAction" ? 0 : 1);
        if (editName == "deleteSelected" || editName == "rippleDeleteSelected") {
            if (!refusing) {
                QCOMPARE(model->undoStack()->undoText(), rippleMode || modifiers & Qt::ShiftModifier
                         ? QStringLiteral("Ripple delete") : QStringLiteral("Delete clips"));
            }
            g->setSelection({});
            QVERIFY(!g->handleKey(Qt::Key_Delete, "", modifiers, false));
            QCOMPARE(payloads.size(), size_t(1));
        }
        const QByteArray after = model->documentJson();
        model->undoStack()->undo();
        QCOMPARE(model->documentJson(), documentBefore);
        QVERIFY(!model->undoStack()->canUndo());
        model->undoStack()->redo();
        QCOMPARE(model->documentJson(), after);
    }

    void registeredSplitKeepsTheRightHalvesSelectedOnALargeDocument() {
        TimelineModel timeline;
        timeline.setTimeline(makeTimeline({4, 10000}));
        PlaybackClock playback;
        playback.setDurationMs(timeline.contentEndMs());
        playback.seek(2400);
        ClipGestureController gestures;
        gestures.setTimeline(&timeline);
        gestures.setClock(&playback);
        gestures.setSelection({"c-0-2", "c-1-2"});
        const auto before = timeline.clipsJson();
        const auto doc = gestures.editDoc();
        QStringList rightHalves;
        const auto previousOverrides = nt::app::editOverrides();
        const auto restore = qScopeGuard([previousOverrides] { nt::app::editOverrides() = previousOverrides; });
        QVERIFY(nt::app::overrideEdit("splitSelectedAtPlayhead", nt::test::jsonTestEdit([&](QJsonObject raw, const QJsonObject& payload) {
            const auto split = nt::edit::splitSelectedAtPlayhead(doc, payload.value("timeMs").toDouble(),
                                                                {"c-0-2", "c-1-2"});
            rightHalves = split.rightHalfIds;
            raw.insert("clips", toJsonArray(split.clips));
            return raw;
        })));
        QVERIFY(gestures.handleKey(Qt::Key_K, "k", int(Qt::ControlModifier), false));
        QCOMPARE(rightHalves.size(), 2);
        QCOMPARE(gestures.selection(), rightHalves);
        QCOMPARE(timeline.clipCount(), 40002);
        QCOMPARE(timeline.undoStack()->count(), 1);
        timeline.undoStack()->undo();
        QCOMPARE(timeline.clipsJson(), before);
    }

    // A drag of any length is one undo entry, applied live on every move.
    void aDragIsOneUndoEntry_data() { registryModes(); }
    void aDragIsOneUndoEntry() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({4, 20}, 10, 0);
        seed(10, 0);
        QUndoStack* undo = model->undoStack();
        const int entries = undo->count();
        const int live = controller()->liveUpdates();
        const QByteArray before = model->documentJson();
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(237, 0), 60, Qt::AltModifier);
        QCOMPARE(undo->count(), entries + 1);
        QVERIFY2(controller()->liveUpdates() - live > 30, "the lanes did not follow the drag live");
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2000.0 + 2370.0);
        undo->undo();
        frame();
        QCOMPARE(model->documentJson(), before);
    }

    // A trim gesture gives the document the store action gives (the actions
    // are checked against the web store by scripts/op-conformance.mjs).
    void trimGesturesMatchTheStoreActions_data() { registryModes(); }
    void trimGesturesMatchTheStoreActions() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({4, 20, 800, 800});  // abutting clips: every edge is a cut
        seed(10, 0);
        auto* g = controller();
        g->setSnapEnabled(false);
        const auto doc0 = g->editDoc();
        // Plain trim of the end edge by 50 px (500 ms).
        drag(clipPoint("c-0-2", 76), clipPoint("c-0-2", 76) + QPoint(50, 0), 10);
        QCOMPARE(model->clipsJson(), toJsonArray(nt::edit::trimClipEnd(doc0, "c-0-2", 500, std::nullopt, true)));
        model->undoStack()->undo();
        frame();
        // Ripple mode: the later clips follow.
        g->setRippleMode(true);
        drag(clipPoint("c-0-2", 76), clipPoint("c-0-2", 76) + QPoint(-30, 0), 10);
        QCOMPARE(model->clipsJson(),
                 toJsonArray(nt::edit::rippleTrimClipEnd(doc0, "c-0-2", -300, std::nullopt, true)));
        model->undoStack()->undo();
        frame();
        g->setRippleMode(false);
        // Ctrl/Cmd rolls the cut with the neighbour.
        drag(clipPoint("c-0-2", 76), clipPoint("c-0-2", 76) + QPoint(20, 0), 10, Qt::ControlModifier);
        QCOMPARE(model->clipsJson(),
                 toJsonArray(nt::edit::rollClipEdge(doc0, "c-0-2", "end", 200, std::nullopt, true)));
        model->undoStack()->undo();
        frame();
        // A head trim.
        drag(clipPoint("c-0-2", 3), clipPoint("c-0-2", 3) + QPoint(20, 0), 10);
        QCOMPARE(model->clipsJson(), toJsonArray(nt::edit::trimClipStart(doc0, "c-0-2", -200, true)));
        const QStringList modes{ClipGestureController::trimModeFor("select", false, false),
                                ClipGestureController::trimModeFor("select", false, true),
                                ClipGestureController::trimModeFor("select", true, true),
                                ClipGestureController::trimModeFor("ripple", false, false),
                                ClipGestureController::trimModeFor("roll", false, false),
                                ClipGestureController::trimModeFor("rateStretch", true, true)};
        QCOMPARE(modes, (QStringList{"trim", "ripple", "roll", "ripple", "roll", "stretch"}));
    }

    // Both clip edges snap within 8 px to clip edges, the playhead and the
    // 1 s ticks; Alt (or the magnet off) moves freely.
    void moveSnapsBothEdges() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        // 17 px: start 2170 (no candidate within 80 ms), end 2970 -> 3000.
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(17, 0), 6);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2200.0);
        model->undoStack()->undo();
        frame();
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(17, 0), 6, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2170.0);
        QCOMPARE(controller()->snapGuideMs(), -1.0);
    }

    // A clip follows the pointer onto another lane whose type takes it, and
    // the overwrite drop clears what it lands on there.
    void moveAcrossLanes_data() { registryModes(); }
    void moveAcrossLanes() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({4, 10}, 10, 0);
        seed(10, 0);
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(0, 64), 8, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-2").value("trackId").toString(), QStringLiteral("track-1"));
        QVERIFY(clipJson("c-1-2").isEmpty());  // fully covered: overwritten
        // An audio lane does not take a video clip: it stays on the last lane
        // that did (track-2), as the web drag does.
        drag(clipPoint("c-0-3", 30), clipPoint("c-0-3", 30) + QPoint(0, 3 * 64), 12, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-3").value("trackId").toString(), QStringLiteral("track-2"));
        // Ctrl/Cmd on release inserts: everything from the drop on moves right.
        const double before = clipJson("c-0-6").value("startMs").toDouble();
        drag(clipPoint("c-0-4", 30), clipPoint("c-0-4", 30) + QPoint(0, 1), 3, Qt::AltModifier, Qt::ControlModifier);
        QVERIFY(clipJson("c-0-6").value("startMs").toDouble() >= before);
    }

    void clicksSelect() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        auto* g = controller();
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-0-2", 30));
        QCOMPARE(g->selection(), QStringList{"c-0-2"});
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::ShiftModifier, clipPoint("c-0-4", 30));
        QCOMPARE(g->selection(), (QStringList{"c-0-2", "c-0-4"}));
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::ControlModifier, clipPoint("c-0-2", 30));
        QCOMPARE(g->selection(), QStringList{"c-0-4"});
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-0-4", 30));
        QCOMPARE(g->selection(), QStringList{"c-0-4"});
        // The empty lane clears it.
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-0-4", 90));
        QCOMPARE(g->selection(), QStringList{});
        QCOMPARE(model->undoStack()->count(), 0);  // a click edits nothing
        // A multi-selection moves together.
        g->setSelection({"c-0-2", "c-1-5"});
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(33, 0), 6, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2330.0);
        QCOMPARE(clipJson("c-1-5").value("startMs").toDouble(), 5330.0);
    }

    // The editing keys resolve through the web keymap (Premiere preset).
    void editingKeys_data() { registryModes(); }
    void editingKeys() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({2, 10}, 10, 0);
        seed(10, 0);
        region->forceActiveFocus();
        auto* g = controller();
        QUndoStack* undo = model->undoStack();
        const QByteArray original = model->documentJson();
        g->setSelection({"c-0-2"});
        clock->seek(2400);
        key(Qt::Key_K, Qt::ControlModifier, "k");  // split at the playhead
        QVERIFY(clipJson("c-0-2").isEmpty());
        QCOMPARE(g->selection().size(), 1);
        const QString right = g->selection().first();
        QCOMPARE(clipJson(right).value("startMs").toDouble(), 2400.0);
        key(Qt::Key_Delete);
        QVERIFY(clipJson(right).isEmpty());
        QCOMPARE(undo->count(), 2);
        key(Qt::Key_Z, Qt::ControlModifier, "z");
        key(Qt::Key_Z, Qt::ControlModifier, "z");
        QCOMPARE(model->documentJson(), original);
        key(Qt::Key_Z, Qt::ControlModifier | Qt::ShiftModifier, "Z");  // redo
        QCOMPARE(undo->index(), 1);
        undo->undo();
        frame();
        // Ripple delete closes the gap on every unlocked track.
        g->setSelection({"c-0-0"});
        key(Qt::Key_Delete, Qt::ShiftModifier);
        // The deleted span (0-800) closes; the 200 ms gap after it stays.
        QCOMPARE(clipJson("c-0-1").value("startMs").toDouble(), 200.0);
        QCOMPARE(clipJson("c-1-1").value("startMs").toDouble(), 1000.0);  // c-1-0 straddles: track frozen
        undo->undo();
        frame();
        // Ctrl+A selects every clip; Escape clears.
        key(Qt::Key_A, Qt::ControlModifier, "a");
        QCOMPARE(g->selection().size(), 20);
        key(Qt::Key_A, Qt::ControlModifier | Qt::ShiftModifier, "A");
        QCOMPARE(g->selection().size(), 0);
        // Nudge one frame (30 fps), then a held key: one undo entry per hold.
        g->setSelection({"c-0-2"});
        // A push drops the redo entries: count from the current index.
        const int entries = undo->index();
        key(Qt::Key_Right, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2033.0);
        for (int i = 0; i < 5; ++i) key(Qt::Key_Right, Qt::AltModifier, {}, true);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2200.0);
        QCOMPARE(undo->index(), entries + 1);
        key(Qt::Key_Right, Qt::AltModifier | Qt::ShiftModifier);  // a second
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 3200.0);
        QCOMPARE(undo->index(), entries + 2);
    }

    // Undo and redo restore the document byte for byte, through every kind of
    // edit, on a shipped fixture.
    void undoRedoRoundTripsByteForByte() {
        unload();
        nt::ParseResult loaded = nt::loadTimelineFile(QStringLiteral(NT_FIXTURES_DIR "/overlaps.json"));
        QVERIFY(loaded.timeline);
        layout = {};
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        model->setTimeline(*loaded.timeline);
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        frame();
        region->forceActiveFocus();
        QFile file(QStringLiteral(NT_FIXTURES_DIR "/overlaps.json"));
        QVERIFY(file.open(QIODevice::ReadOnly));
        const QByteArray raw = file.readAll();
        const QByteArray original = nt::qtjson::exactJson(QJsonDocument::fromJson(raw).object(), raw);
        QCOMPARE(model->documentJson(), original);

        auto* g = controller();
        QStringList ids;
        for (const QJsonValue& v : model->clipsJson()) ids.append(v.toObject().value("id").toString());
        std::vector<QByteArray> states{model->documentJson()};
        int step = 0;
        const auto record = [&]() {
            ++step;
            if (model->documentJson() != states.back()) {
                states.push_back(model->documentJson());
            } else {
                qWarning("edit step %d changed nothing", step);
            }
        };
        // Gestures on whatever clips are on screen, then keys.
        QStringList visible;
        for (const QString& id : ids)
            if (itemNamed(QStringLiteral("clip-") + id) && itemNamed(QStringLiteral("clip-") + id)->width() > 40) visible.append(id);
        QVERIFY(visible.size() >= 3);
        drag(clipPoint(visible[0], 20), clipPoint(visible[0], 20) + QPoint(25, 0), 8, Qt::AltModifier);
        record();
        const double w1 = itemNamed(QStringLiteral("clip-") + visible[1])->width();
        drag(clipPoint(visible[1], w1 - 3), clipPoint(visible[1], w1 - 3) + QPoint(-15, 0), 5);
        record();
        g->setRippleMode(true);
        drag(clipPoint(visible[2], 3), clipPoint(visible[2], 3) + QPoint(12, 0), 5);
        record();
        g->setRippleMode(false);
        g->setSelection({visible[2]});
        clock->seek(clipJson(visible[2]).value("startMs").toDouble() + 100);
        key(Qt::Key_K, Qt::ControlModifier, "k");
        record();
        key(Qt::Key_Right, Qt::AltModifier);
        record();
        key(Qt::Key_Delete, Qt::ShiftModifier);
        record();
        key(Qt::Key_A, Qt::ControlModifier, "a");
        key(Qt::Key_Delete);
        record();
        QVERIFY2(states.size() >= 7, qPrintable(QStringLiteral("%1 states, %2 commands").arg(states.size()).arg(model->undoStack()->count())));
        QCOMPARE(model->undoStack()->count(), static_cast<int>(states.size()) - 1);
        // Back to the start, one state at a time, then forward again.
        for (int i = static_cast<int>(states.size()) - 2; i >= 0; --i) {
            model->undoStack()->undo();
            QCOMPARE(model->documentJson(), states[static_cast<size_t>(i)]);
        }
        QCOMPARE(model->documentJson(), original);
        for (size_t i = 1; i < states.size(); ++i) {
            model->undoStack()->redo();
            QCOMPARE(model->documentJson(), states[i]);
        }
    }

    // D4: an edit writes the fields it owns and keeps every other one,
    // parentId and animations included.
    void editsKeepTheRawJson() {
        QJsonObject json = makeTimelineJson({2, 10});
        QJsonArray clips = json.value("clips").toArray();
        QJsonObject c = clips.at(2).toObject();
        c.insert("parentId", "some-group");
        c.insert("animations", QJsonArray{QJsonObject{{"id", "a1"}, {"role", "in"}, {"preset", "fade"}, {"durationMs", 300}}});
        c.insert("futureField", QJsonObject{{"x", 1}});
        clips.replace(2, c);
        json.insert("clips", clips);
        json.insert("somethingTheNativeModelIgnores", QJsonArray{1, 2, 3});
        unload();
        layout = {2, 10};
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        model->setTimeline(parseTimeline(json));
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        frame();
        seed(10, 0);
        drag(clipPoint("c-0-2", 30), clipPoint("c-0-2", 30) + QPoint(10, 0), 4, Qt::AltModifier);
        QJsonObject expected = c;
        expected.insert("startMs", 2100.0);
        QCOMPARE(clipJson("c-0-2"), expected);
        QCOMPARE(QJsonDocument::fromJson(model->documentJson()).object().value("somethingTheNativeModelIgnores"),
                 QJsonValue(QJsonArray{1, 2, 3}));
    }

    // An edit updates only the lanes whose clips changed (the playhead rule
    // for edits): the other lanes send no row signal and keep every delegate.
    void anEditTouchesOnlyItsLanes() {
        load({8, 20}, 10, 0);
        seed(10, 0);
        QMap<QString, LaneClipModel*> lanes;
        for (QQuickItem* lane : itemsNamed(QStringLiteral("trackLane-")))
            lanes.insert(lane->objectName().mid(10), lane->property("clipModel").value<LaneClipModel*>());
        QVERIFY(lanes.size() >= 6);
        QMap<QString, int> signalCount;
        QObject connections;
        for (auto it = lanes.begin(); it != lanes.end(); ++it) {
            const QString id = it.key();
            connect(it.value(), &QAbstractItemModel::rowsInserted, &connections, [&signalCount, id]() { ++signalCount[id]; });
            connect(it.value(), &QAbstractItemModel::rowsRemoved, &connections, [&signalCount, id]() { ++signalCount[id]; });
            connect(it.value(), &QAbstractItemModel::rowsMoved, &connections, [&signalCount, id]() { ++signalCount[id]; });
            connect(it.value(), &QAbstractItemModel::dataChanged, &connections, [&signalCount, id]() { ++signalCount[id]; });
        }
        QList<QPointer<QQuickItem>> otherClips;
        for (QQuickItem* c : itemsNamed(QStringLiteral("clip-c-")))
            if (!c->objectName().startsWith(QLatin1String("clip-c-2-"))) otherClips.append(c);
        const int liveBefore = controller()->liveUpdates();
        QQuickItem* moved = itemsNamed(QStringLiteral("clip-c-2-5")).value(0);
        QVERIFY(moved);
        const qreal xBefore = moved->x();
        const QPoint from = clipPoint("c-2-5", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, from);
        for (int i = 1; i <= 10; ++i) QTest::mouseMove(view.get(), from + QPoint(15, 0) * i / 10);
        frame();
        QVERIFY(controller()->liveUpdates() - liveBefore > 0);
        // The steps show through the live list: the clip moved, no lane changed.
        QVERIFY(moved->x() > xBefore);
        for (auto it = lanes.begin(); it != lanes.end(); ++it) QCOMPARE(signalCount.value(it.key()), 0);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, from + QPoint(15, 0));
        frame();
        // The release writes the move once: only the moved clip's row in its own lane.
        for (auto it = lanes.begin(); it != lanes.end(); ++it) {
            if (it.key() != "track-2") QCOMPARE(signalCount.value(it.key()), 0);
        }
        for (const auto& p : otherClips) QVERIFY(p);
        QCOMPARE(lanes.value("track-2")->dataChangedRows(), 1);
    }


    // F1: a document replaced during a gesture ends the gesture; neither its
    // release nor a cancel writes the old clips into the new document.
    void aNewDocumentEndsTheGesture() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        const QPoint press = clipPoint("c-0-2", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, press);
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        model->setTimeline(makeTimeline({3, 4}));
        const QByteArray replaced = model->documentJson();
        QTest::mouseMove(view.get(), press + QPoint(60, 0));
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(60, 0));
        frame();
        QCOMPARE(model->documentJson(), replaced);
        QCOMPARE(model->undoStack()->count(), 0);
        QCOMPARE(controller()->activeClipId(), QString());
    }

    // A move writes the document during the drag only when the program
    // preview can show it: here the playhead is on the moved clip.
    void aMoveUnderThePlayheadUpdatesTheDocumentLive() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        const QJsonObject clip = clipJson("c-0-2");
        clock->seek(clip.value("startMs").toDouble() + 1);
        const QByteArray original = model->documentJson();
        const QPoint press = clipPoint("c-0-2", 30);
        QSignalSpy preview(model, &TimelineModel::previewChanged);
        QSignalSpy clips(model, &TimelineModel::changed);
        QSignalSpy timeline(model, &TimelineModel::timelineChanged);
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, press);
        // The clip leaves the playhead at this step: the preview must lose it.
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QVERIFY(model->documentJson() != original);
        QVERIFY(controller()->liveStartMs("c-0-2") >= 0);
        // Only the preview heard the step.
        QCOMPARE(preview.count(), 1);
        QCOMPARE(clips.count(), 0);
        QCOMPARE(timeline.count(), 0);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(10, 0));
        frame();
        // The release tells the other listeners once.
        QCOMPARE(clips.count(), 1);
        QCOMPARE(model->undoStack()->count(), 1);
        QCOMPARE(controller()->liveStartMs("c-0-2"), -1.0);
    }

    // Trimming a clip's end updates live geometry without emitting document
    // change or preview signals when the playhead frame is unaffected, then
    // commits once on release.
    void trimEndStaysLiveUntilRelease() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        const QJsonObject clip = clipJson("c-0-2");
        const double startMs = clip.value("startMs").toDouble();
        const double durMs = clip.value("durationMs").toDouble();
        // Playhead sits inside the clip well before the trimmed end: frame is unchanged.
        clock->seek(startMs + 100);
        controller()->setSnapEnabled(false);
        const QByteArray original = model->documentJson();
        const QPoint handle = clipPoint("c-0-2", durMs / 10.0 - 3);
        QSignalSpy preview(model, &TimelineModel::previewChanged);
        QSignalSpy changed(model, &TimelineModel::changed);
        QSignalSpy source(model, &TimelineSource::sourceChanged);
        QTest::mousePress(view.get(), Qt::LeftButton, {}, handle);
        QTest::mouseMove(view.get(), handle + QPoint(-15, 0));
        QTest::mouseMove(view.get(), handle + QPoint(-30, 0));
        QCOMPARE(controller()->liveDurationMs("c-0-2"), durMs - 300.0);
        QCOMPARE(model->documentJson(), original);
        QCOMPARE(changed.count(), 0);
        QCOMPARE(preview.count(), 0);
        QCOMPARE(source.count(), 0);
        auto* clipItem = itemNamed("clip-c-0-2");
        QVERIFY(clipItem);
        QCOMPARE(clipItem->width(), (durMs - 300.0) / 10.0);
        // Dragging past the playhead updates the preview once, still without settled changed.
        QTest::mouseMove(view.get(), handle + QPoint(-(durMs / 10.0 - 5), 0));
        QCOMPARE(changed.count(), 0);
        QCOMPARE(preview.count(), 1);
        // Release settles and pushes one undo step.
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, handle + QPoint(-(durMs / 10.0 - 5), 0));
        frame();
        QCOMPARE(changed.count(), 1);
        QCOMPARE(model->undoStack()->count(), 1);
        QCOMPARE(controller()->liveDurationMs("c-0-2"), -1.0);
    }

    // F6: Escape cancels the gesture and restores the press state; a key
    // command during a gesture cancels the gesture before it runs.
    void escapeCancelsAndKeysEndTheGesture() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        region->forceActiveFocus();
        const QByteArray original = model->documentJson();
        const QPoint press = clipPoint("c-0-2", 30);
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, press);
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        QVERIFY(controller()->liveStartMs("c-0-2") >= 0);  // live, not in the document
        QCOMPARE(model->documentJson(), original);
        key(Qt::Key_Escape);
        QCOMPARE(controller()->liveStartMs("c-0-2"), -1.0);
        QCOMPARE(model->documentJson(), original);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(40, 0));
        frame();
        QCOMPARE(model->documentJson(), original);
        QCOMPARE(model->undoStack()->count(), 0);
        // Delete during a drag: the drag is cancelled, then the delete runs on
        // the press state, and undo returns to it exactly.
        controller()->setSelection({"c-0-4"});
        QTest::mousePress(view.get(), Qt::LeftButton, Qt::AltModifier, press);
        QTest::mouseMove(view.get(), press + QPoint(10, 0));
        QTest::mouseMove(view.get(), press + QPoint(40, 0));
        key(Qt::Key_Delete);
        QTest::mouseRelease(view.get(), Qt::LeftButton, {}, press + QPoint(40, 0));
        frame();
        QVERIFY(clipJson("c-0-4").isEmpty());
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2000.0);
        QCOMPARE(model->undoStack()->count(), 1);
        model->undoStack()->undo();
        QCOMPARE(model->documentJson(), original);
    }

    // F7: the trims stop at the source's end: the probed length of the media
    // file, or (unknown length) the furthest out-point seen on the asset; a
    // head roll uses the neighbour's source.
    void trimsStopAtTheSourceEnd() {
        QTemporaryDir source;
        QVERIFY(source.isValid());
        const auto media = source.filePath("source.y4m");
        QVERIFY(writeSourceVideo(media, 10));
        const nt::MediaFacts facts = nt::probeMedia(media.toStdString());
        QVERIFY(facts.opened);
        QCOMPARE(facts.durationSec, 10.0);
        const double sourceMs = facts.durationSec * 1000.0;
        QJsonObject json = makeTimelineJson({2, 0});
        QJsonArray clips;
        clips.append(QJsonObject{{"id", "probed"}, {"trackId", "track-0"}, {"name", "probed"}, {"startMs", 0},
                                 {"durationMs", 1000}, {"inPointMs", 0}, {"mediaType", "video"},
                                 {"mediaPath", media}, {"sourceType", "imported"}, {"status", "generated"}});
        clips.append(QJsonObject{{"id", "left"}, {"trackId", "track-1"}, {"name", "left"}, {"startMs", 0},
                                 {"durationMs", 1000}, {"inPointMs", 0}, {"outPointMs", 1000},
                                 {"currentAssetId", "asset-left"}, {"mediaType", "video"},
                                 {"sourceType", "imported"}, {"status", "generated"}});
        clips.append(QJsonObject{{"id", "right"}, {"trackId", "track-1"}, {"name", "right"}, {"startMs", 1000},
                                 {"durationMs", 1000}, {"inPointMs", 1000}, {"outPointMs", 2000},
                                 {"currentAssetId", "asset-right"}, {"mediaType", "video"},
                                 {"sourceType", "imported"}, {"status", "generated"}});
        json.insert("clips", clips);
        json.insert("durationMs", 20000);
        unload();
        layout = {2, 0};
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        model->setTimeline(parseTimeline(json));
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        frame();
        seed(20, 0);  // 20 ms/px: a 900 px drag reaches past the 10 s source
        auto* g = controller();
        g->setSnapEnabled(false);
        QTRY_COMPARE(g->sourceCapMs("probed"), sourceMs);
        QCOMPARE(g->sourceCapMs("left"), 1000.0);  // unknown length: the out-point seen
        // Trim the probed clip's end far past its source.
        drag(clipPoint("probed", 46), clipPoint("probed", 46) + QPoint(900, 0), 10);
        QCOMPARE(clipJson("probed").value("outPointMs").toDouble(), sourceMs);
        QCOMPARE(clipJson("probed").value("durationMs").toDouble(), sourceMs);
        // Ripple and roll obey the same cap.
        g->setRippleMode(true);
        drag(clipPoint("left", 46), clipPoint("left", 46) + QPoint(50, 0), 5);
        QCOMPARE(clipJson("left").value("durationMs").toDouble(), 1000.0);
        g->setRippleMode(false);
        // A head roll later grows the left neighbour: its source caps it.
        drag(clipPoint("right", 3), clipPoint("right", 3) + QPoint(30, 0), 5, Qt::ControlModifier);
        QCOMPARE(clipJson("left").value("durationMs").toDouble(), 1000.0);
        QCOMPARE(clipJson("right").value("startMs").toDouble(), 1000.0);
        // A head roll earlier shrinks it: no cap in the way.
        drag(clipPoint("right", 3), clipPoint("right", 3) + QPoint(-30, 0), 5, Qt::ControlModifier);
        QCOMPARE(clipJson("left").value("durationMs").toDouble(), 400.0);
    }

    // ── M2b: the toolbar tools ──
    // Loads a document given as JSON (the fixture of `l` with edits).
    void loadJson(const QJsonObject& json, const Layout& l) {
        unload();
        layout = l;
        model = new TimelineModel(this);
        clock = new PlaybackClock(this);
        model->setTimeline(parseTimeline(json));
        clock->setDurationMs(model->contentEndMs());
        view = std::make_unique<QQuickView>();
        m_testCache.install(*view->engine());
        view->setInitialProperties({{QStringLiteral("timeline"), QVariant::fromValue(model)},
                                    {QStringLiteral("clock"), QVariant::fromValue(clock)}});
        view->loadFromModule("NodeTool.Timeline", "TracksRegion");
        QVERIFY(view->status() == QQuickView::Ready);
        view->setResizeMode(QQuickView::SizeRootObjectToView);
        view->resize(kRegionWidth, kRegionHeight);
        view->show();
        QVERIFY(QTest::qWaitForWindowExposed(view.get()));
        region = view->rootObject();
        vs = region->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
        rows = region->findChild<TrackWindowModel*>(QStringLiteral("trackWindowModel"));
        QVERIFY(vs && rows);
        frame();
    }
    QJsonObject withClipFields(QJsonObject json, const QString& id, const QJsonObject& fields) {
        QJsonArray clips = json.value("clips").toArray();
        for (int i = 0; i < clips.size(); ++i) {
            QJsonObject c = clips.at(i).toObject();
            if (c.value("id").toString() != id) continue;
            for (auto it = fields.begin(); it != fields.end(); ++it) c.insert(it.key(), it.value());
            clips.replace(i, c);
        }
        json.insert("clips", clips);
        return json;
    }
    QQuickItem* menuItemNamed(QObject* menu, const QString& name) const {
        if (menu) {
            if (auto* direct = menu->findChild<QQuickItem*>(name)) return direct;
            if (auto* content = menu->property("contentItem").value<QQuickItem*>()) {
                QQuickItem* found = nullptr;
                collect(content, [&](QQuickItem* it) {
                    if (!found && it->objectName() == name) found = it;
                });
                if (found) return found;
            }
        }
        QQuickItem* found = nullptr;
        collect(view->contentItem(), [&](QQuickItem* it) {
            if (!found && it->objectName() == name) found = it;
        });
        return found;
    }
    void openMenuAndWaitForItem(const QString& buttonName, const QString& menuName, const QString& itemId,
                                QObject*& menuOut, QQuickItem*& itemOut, bool firstRow = false) {
        click(itemCenter(buttonName));
        menuOut = region->findChild<QObject*>(menuName);
        QVERIFY2(menuOut, qPrintable(menuName));
        QTRY_VERIFY(menuOut->property("opened").toBool());
        const QString itemName = QStringLiteral("menu-item-") + itemId;
        QQuickItem* found = nullptr;
        QTRY_VERIFY2((found = menuItemNamed(menuOut, itemName))
                     && found->isVisible()
                     && found->width() > 0 && found->height() > 0
                     && (firstRow || found->y() > 0),
                     qPrintable(itemName));
        itemOut = found;
    }
    void triggerMenuItem(const QString& buttonName, const QString& menuName, const QString& itemId, bool firstRow = false) {
        QObject* menu = nullptr;
        QQuickItem* menuItem = nullptr;
        openMenuAndWaitForItem(buttonName, menuName, itemId, menu, menuItem, firstRow);
        if (QTest::currentTestFailed()) return;
        click(menuItem->mapToScene(QPointF(menuItem->width() / 2, menuItem->height() / 2)).toPoint());
        QTRY_VERIFY(!menu->property("visible").toBool());
    }
    void click(QPoint at, Qt::KeyboardModifiers mods = {}) {
        QTest::mouseClick(view.get(), Qt::LeftButton, mods, at);
        frame();
    }
    QPoint itemCenter(const QString& name) {
        QQuickItem* it = itemNamed(name);
        if (!it) qFatal("no item %s", qPrintable(name));
        return it->mapToScene(QPointF(it->width() / 2, it->height() / 2)).toPoint();
    }

    void cutToolSplitsAtThePointer_data() { registryModes(); }
    void cutToolSplitsAtThePointer() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({2, 6}, 10, 0);
        seed(10, 0);
        controller()->setActiveTool(QStringLiteral("cut"));
        const int before = model->clipCount();
        // c-0-1 runs 1000..1800 ms: x 30 is 1300 ms.
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-0-1", 30));
        frame();
        QCOMPARE(model->clipCount(), before + 1);
        // Both halves get new ids (splitClip.ts).
        QVERIFY(clipJson("c-0-1").isEmpty());
        QList<std::pair<double, double>> halves;
        for (const QJsonValue& v : model->clipsJson()) {
            const QJsonObject c = v.toObject();
            if (c.value("trackId").toString() == "track-0" && c.value("startMs").toDouble() >= 1000 &&
                c.value("startMs").toDouble() < 2000)
                halves.append({c.value("startMs").toDouble(), c.value("durationMs").toDouble()});
        }
        std::sort(halves.begin(), halves.end());
        QCOMPARE(halves, (QList<std::pair<double, double>>{{1000, 300}, {1300, 500}}));
        QCOMPARE(model->undoStack()->count(), 1);
        // Inside an 8 px edge grip the Cut tool still cuts (BODY_TOOLS): 3 px
        // into c-0-2 (2000..2800 ms) is 2030 ms.
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-0-2", 3));
        frame();
        QCOMPARE(model->clipCount(), before + 2);
        QVERIFY(clipJson("c-0-2").isEmpty());
        halves.clear();
        for (const QJsonValue& v : model->clipsJson()) {
            const QJsonObject c = v.toObject();
            if (c.value("trackId").toString() == "track-0" && c.value("startMs").toDouble() >= 2000 &&
                c.value("startMs").toDouble() < 3000)
                halves.append({c.value("startMs").toDouble(), c.value("durationMs").toDouble()});
        }
        std::sort(halves.begin(), halves.end());
        QCOMPARE(halves, (QList<std::pair<double, double>>{{2000, 30}, {2030, 770}}));
        QCOMPARE(model->undoStack()->count(), 2);
    }

    void trackSelectToolSelectsFromThePointerOn() {
        load({3, 6}, 10, 0);
        seed(10, 0);
        auto* g = controller();
        g->setActiveTool(QStringLiteral("trackSelect"));
        // At 2300 ms on c-1-2: every clip that ends after it, the pressed one first.
        QTest::mouseClick(view.get(), Qt::LeftButton, {}, clipPoint("c-1-2", 30));
        frame();
        QStringList expected{QStringLiteral("c-1-2")};
        for (int t = 0; t < 3; ++t)
            for (int k = 2; k < 6; ++k)
                if (!(t == 1 && k == 2)) expected.append(QStringLiteral("c-%1-%2").arg(t).arg(k));
        QStringList got = g->selection();
        QCOMPARE(got.first(), QStringLiteral("c-1-2"));
        std::sort(got.begin() + 1, got.end());
        std::sort(expected.begin() + 1, expected.end());
        QCOMPARE(got, expected);
        // Shift keeps to the pressed clip's track; backward selects up to it.
        g->setActiveTool(QStringLiteral("trackSelectBackward"));
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::ShiftModifier, clipPoint("c-1-2", 30));
        frame();
        QCOMPARE(g->selection(), (QStringList{"c-1-2", "c-1-0", "c-1-1"}));
    }

    void slipToolMovesTheSourceUnderTheClip_data() { registryModes(); }
    void slipToolMovesTheSourceUnderTheClip() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        Layout l{2, 4};
        loadJson(withClipFields(makeTimelineJson(l), "c-0-1", QJsonObject{{"inPointMs", 1000}}), l);
        seed(10, 0);
        auto* g = controller();
        g->setActiveTool(QStringLiteral("slip"));
        // Right shows earlier source: 20 px at 10 ms/px is 200 ms.
        drag(clipPoint("c-0-1", 40), clipPoint("c-0-1", 40) + QPoint(20, 0), 4);
        QCOMPARE(clipJson("c-0-1").value("inPointMs").toDouble(), 800.0);
        QCOMPARE(clipJson("c-0-1").value("startMs").toDouble(), 1000.0);
        QCOMPARE(model->undoStack()->count(), 1);
        QCOMPARE(model->undoStack()->undoText(), QStringLiteral("Slip clip"));
        // Past the source start the slip stops at 0.
        drag(clipPoint("c-0-1", 40), clipPoint("c-0-1", 40) + QPoint(200, 0), 4);
        QCOMPARE(clipJson("c-0-1").value("inPointMs").toDouble(), 0.0);
    }

    void slideToolTrimsTheNeighbours_data() { registryModes(); }
    void slideToolTrimsTheNeighbours() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        Layout l{2, 4, 1000, 1000};  // touching clips
        load(l);
        seed(10, 0);
        controller()->setActiveTool(QStringLiteral("slide"));
        drag(clipPoint("c-0-1", 40), clipPoint("c-0-1", 40) + QPoint(20, 0), 4);
        QCOMPARE(clipJson("c-0-1").value("startMs").toDouble(), 1200.0);
        QCOMPARE(clipJson("c-0-1").value("durationMs").toDouble(), 1000.0);
        QCOMPARE(clipJson("c-0-0").value("durationMs").toDouble(), 1200.0);
        QCOMPARE(clipJson("c-0-2").value("startMs").toDouble(), 2200.0);
        QCOMPARE(clipJson("c-0-2").value("durationMs").toDouble(), 800.0);
        QCOMPARE(model->undoStack()->count(), 1);
        model->undoStack()->undo();
        QCOMPARE(clipJson("c-0-1").value("startMs").toDouble(), 1000.0);
    }

    void rateStretchToolChangesTheSpeed_data() { registryModes(); }
    void rateStretchToolChangesTheSpeed() {
        QFETCH(bool, registered);
        const auto previousEdits = nt::app::edits();
        const auto restore = qScopeGuard([previousEdits] { nt::app::edits() = previousEdits; });
        if (!registered) {
            nt::app::edits().clear();
        }
        load({2, 4}, 10, 0);
        seed(10, 0);
        controller()->setActiveTool(QStringLiteral("rateStretch"));
        // End edge +10 px = +100 ms (Alt: no snap): 900 ms at 800/900 speed.
        drag(clipPoint("c-0-1", 78), clipPoint("c-0-1", 78) + QPoint(10, 0), 2, Qt::AltModifier);
        QCOMPARE(clipJson("c-0-1").value("durationMs").toDouble(), 900.0);
        QVERIFY(std::abs(clipJson("c-0-1").value("speedMultiplier").toDouble() - 800.0 / 900.0) < 1e-9);
        QCOMPARE(model->undoStack()->count(), 1);
    }

    void handAndZoomToolsActOnTheLanes() {
        load({4, 200}, 10, 0);
        seed(10, 0);
        auto* g = controller();
        g->setActiveTool(QStringLiteral("hand"));
        drag(lanesPoint(400).toPoint(), lanesPoint(300).toPoint(), 4);
        QCOMPARE(vs->scrollLeftPx(), 100.0);
        QCOMPARE(model->undoStack()->count(), 0);  // a press on a clip does not edit
        g->setActiveTool(QStringLiteral("zoom"));
        const double timeUnder = vs->timeAtViewportX(500);
        click(lanesPoint(500).toPoint());
        QCOMPARE(vs->msPerPx(), 5.0);
        QVERIFY(std::abs(vs->timeAtViewportX(500) - timeUnder) < 1e-6);
        click(lanesPoint(500).toPoint(), Qt::AltModifier);
        QCOMPARE(vs->msPerPx(), 10.0);
    }

    void toolKeysAndTooltipsComeFromTheKeymap() {
        load({2, 4});
        auto* g = controller();
        const QList<std::tuple<int, Qt::KeyboardModifiers, QString, QString>> keys{
            {Qt::Key_C, {}, "c", "cut"},         {Qt::Key_H, {}, "h", "hand"},
            {Qt::Key_Y, {}, "y", "slip"},        {Qt::Key_U, {}, "u", "slide"},
            {Qt::Key_R, {}, "r", "rateStretch"}, {Qt::Key_A, {}, "a", "trackSelect"},
            {Qt::Key_A, Qt::ShiftModifier, "A", "trackSelectBackward"},
            {Qt::Key_Z, {}, "z", "zoom"},         {Qt::Key_V, {}, "v", "select"}};
        region->forceActiveFocus();
        for (const auto& [k, mods, text, tool] : keys) {
            key(k, mods, text);
            QCOMPARE(g->activeTool(), tool);
        }
        QCOMPARE(g->shortcutFor("cutTool"), QStringLiteral("C"));
        QCOMPARE(g->shortcutFor("stepFrameBack"), QStringLiteral("←"));
        QCOMPARE(g->shortcutFor("trackSelectBackwardTool"), QStringLiteral("Shift+A"));
        g->setKeyboardPreset(QStringLiteral("fcp"));
        QCOMPARE(g->shortcutFor("cutTool"), QStringLiteral("B"));
        QCOMPARE(itemNamed("tool_cut")->property("heading").toString(), QStringLiteral("Cut (B)"));
    }

    // nextToolbarFit: labels while the row fits, icons once it overflows, and
    // labels again only when the bar is as wide as the labelled row was.
    void toolbarDropsItsLabelsWhenNarrow() {
        load({2, 4});
        QQuickItem* select = itemNamed("tool_select");
        QQuickItem* moreTools = itemNamed("moreToolsButton");
        QQuickItem* dropMode = itemNamed("dropModeButton");
        auto* toolbar = itemNamed("timelineToolbar");
        QVERIFY(select && moreTools && dropMode && toolbar);
        view->resize(2000, kRegionHeight);
        frame();
        QVERIFY2(!select->property("compact").toBool(), qPrintable(QStringLiteral("toolbar width=%1 available=%2 row=%3 needed=%4")
            .arg(toolbar->width()).arg(toolbar->property("available").toDouble()).arg(toolbar->property("rowWidth").toDouble())
            .arg(toolbar->property("neededWidth").toDouble())));
        QVERIFY(select->width() > 28);
        QVERIFY(!moreTools->property("compact").toBool());
        QVERIFY(moreTools->width() > 28);
        QVERIFY(!dropMode->property("compact").toBool());
        QVERIFY(dropMode->width() > 28);
        const int narrowWidth = std::max(300, static_cast<int>(std::floor(toolbar->property("rowWidth").toDouble())));
        view->resize(narrowWidth, kRegionHeight);
        frame();
        QVERIFY(select->property("compact").toBool());
        QVERIFY(moreTools->property("compact").toBool());
        QVERIFY(dropMode->property("compact").toBool());
        QCOMPARE(select->width(), 28.0);
        QCOMPARE(moreTools->width(), 28.0);
        QCOMPARE(dropMode->width(), 28.0);
        QVERIFY(toolbar->property("rowWidth").toDouble() <= toolbar->property("available").toDouble());
        QVERIFY(!itemNamed("zoomSlider")->isVisible());
        const int overflowWidth = std::max(220, static_cast<int>(std::floor(toolbar->property("rowWidth").toDouble())) - 12);
        view->resize(overflowWidth, kRegionHeight);
        frame();
        auto* viewport = itemNamed("timelineToolViewport");
        auto* add = itemNamed("timelineAddButton");
        QVERIFY(viewport && add);
        QVERIFY(viewport->clip());
        QVERIFY(viewport->width() > 0);
        QVERIFY(viewport->property("contentWidth").toDouble() > viewport->width());
        QVERIFY(viewport->mapToScene(QPointF(viewport->width(), 0)).x()
                <= add->mapToScene(QPointF()).x());
        view->resize(2000, kRegionHeight);
        frame();
        QVERIFY(!select->property("compact").toBool());
        QVERIFY(!moreTools->property("compact").toBool());
        QVERIFY(!dropMode->property("compact").toBool());
        QVERIFY(moreTools->width() > 28);
        QVERIFY(dropMode->width() > 28);
        QVERIFY(itemNamed("zoomSlider")->isVisible());
    }

    void dropModesAreOneChoice() {
        load({2, 4});
        auto* g = controller();
        auto* dropModeButton = itemNamed("dropModeButton");
        QVERIFY(dropModeButton);
        QCOMPARE(g->dropMode(), QStringLiteral("overwrite"));
        QCOMPARE(dropModeButton->property("label").toString(), QStringLiteral("Overwrite"));
        QObject* dropMenu = nullptr;
        QQuickItem* insertItem = nullptr;
        openMenuAndWaitForItem(QStringLiteral("dropModeButton"), QStringLiteral("dropModeMenu"),
                               QStringLiteral("insert"), dropMenu, insertItem);
        if (QTest::currentTestFailed()) return;
        auto* overwriteItem = menuItemNamed(dropMenu, QStringLiteral("menu-item-overwrite"));
        QVERIFY(overwriteItem);
        QVERIFY(overwriteItem->property("checked").toBool());
        QVERIFY(!insertItem->property("checked").toBool());
        click(insertItem->mapToScene(QPointF(insertItem->width() / 2, insertItem->height() / 2)).toPoint());
        QTRY_VERIFY(!dropMenu->property("visible").toBool());
        QCOMPARE(g->dropMode(), QStringLiteral("insert"));
        QCOMPARE(dropModeButton->property("label").toString(), QStringLiteral("Insert"));
        QVERIFY(!dropModeButton->property("active").toBool());

        QQuickItem* overlapItem = nullptr;
        openMenuAndWaitForItem(QStringLiteral("dropModeButton"), QStringLiteral("dropModeMenu"),
                               QStringLiteral("overlap"), dropMenu, overlapItem);
        if (QTest::currentTestFailed()) return;
        auto* checkedInsertItem = menuItemNamed(dropMenu, QStringLiteral("menu-item-insert"));
        overwriteItem = menuItemNamed(dropMenu, QStringLiteral("menu-item-overwrite"));
        QVERIFY(checkedInsertItem && overwriteItem);
        QVERIFY(checkedInsertItem->property("checked").toBool());
        QVERIFY(!overwriteItem->property("checked").toBool());
        click(overlapItem->mapToScene(QPointF(overlapItem->width() / 2, overlapItem->height() / 2)).toPoint());
        QTRY_VERIFY(!dropMenu->property("visible").toBool());
        QCOMPARE(g->dropMode(), QStringLiteral("overlap"));
        QCOMPARE(dropModeButton->property("label").toString(), QStringLiteral("Overlap"));

        click(itemCenter("snapToggle"));
        QVERIFY(!g->snapEnabled());
        triggerMenuItem(QStringLiteral("timelineOptionsButton"), QStringLiteral("timelineOptionsMenu"), QStringLiteral("linked"));
        QVERIFY(!g->linkedSelection());
        QVERIFY(region->property("followPlayhead").toBool());
        triggerMenuItem(QStringLiteral("timelineOptionsButton"), QStringLiteral("timelineOptionsMenu"), QStringLiteral("follow"));
        QVERIFY(!region->property("followPlayhead").toBool());
        triggerMenuItem(QStringLiteral("timelineOptionsButton"), QStringLiteral("timelineOptionsMenu"), QStringLiteral("ripple"));
        QVERIFY(g->rippleMode());

        auto* moreTools = itemNamed("moreToolsButton");
        QVERIFY(moreTools);
        QVERIFY(!moreTools->property("active").toBool());
        QCOMPARE(moreTools->property("label").toString(), QStringLiteral("Tools"));
        triggerMenuItem(QStringLiteral("moreToolsButton"), QStringLiteral("moreToolsMenu"), QStringLiteral("slip"));
        QCOMPARE(g->activeTool(), QStringLiteral("slip"));
        QVERIFY(moreTools->property("active").toBool());
        QCOMPARE(moreTools->property("label").toString(), QStringLiteral("Slip"));
        click(itemCenter("tool_select"));
        QCOMPARE(g->activeTool(), QStringLiteral("select"));
        QVERIFY(!moreTools->property("active").toBool());
        QCOMPARE(moreTools->property("label").toString(), QStringLiteral("Tools"));

        QObject* addMenu = nullptr;
        QQuickItem* addTextItem = nullptr;
        openMenuAndWaitForItem(QStringLiteral("timelineAddButton"), QStringLiteral("timelineAddMenu"),
                               QStringLiteral("addText"), addMenu, addTextItem, true);
        if (QTest::currentTestFailed()) return;
        QVERIFY(addTextItem->isEnabled());
        auto* generateItem = menuItemNamed(addMenu, QStringLiteral("menu-item-generate"));
        QVERIFY(generateItem);
        QVERIFY(generateItem->isEnabled());
        click(addTextItem->mapToScene(QPointF(addTextItem->width() / 2, addTextItem->height() / 2)).toPoint());
        QTRY_VERIFY(!addMenu->property("visible").toBool());
    }

    // ── M2b: markers and the in/out range ──
    void markersAddSeekDeleteAndUndo() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        region->forceActiveFocus();
        clock->seek(2500);
        key(Qt::Key_M, {}, "m");
        key(Qt::Key_M, {}, "m", true);  // a held key adds no second marker
        QCOMPARE(model->markersJson().size(), 1);
        const QJsonObject m = model->markersJson().at(0).toObject();
        QCOMPARE(m.value("label").toString(), QStringLiteral("Marker 1"));
        QCOMPARE(m.value("timeMs").toDouble(), 2500.0);
        QCOMPARE(m.value("id").toString().size(), 32);
        clock->seek(6000);
        key(Qt::Key_M, {}, "m");
        frame();
        const QList<QQuickItem*> flags = itemsNamed("timelineMarker");
        QCOMPARE(flags.size(), 2);
        if (qEnvironmentVariableIsSet("NT_SHOT_DIR"))
            view->grabWindow().copy(0, 0, 1000, 160).save(qEnvironmentVariable("NT_SHOT_DIR") + "/native-markers.png");
        auto* ruler = region->findChild<RulerCanvas*>(QStringLiteral("rulerCanvas"));
        QCOMPARE(ruler->markers().size(), 2);
        // The glyph is centred on its time and draws no label; a click seeks.
        QQuickItem* first = flags[0]->property("label").toString() == "Marker 1" ? flags[0] : flags[1];
        QCOMPARE(first->mapToItem(ruler, QPointF(first->width() / 2, 0)).x(), 250.0);
        QVERIFY(!first->findChild<QQuickItem*>(QStringLiteral("markerLabel")));
        clock->seek(0);
        click(first->mapToScene(QPointF(first->width() / 2, first->height() / 2)).toPoint());
        QCOMPARE(clock->time(), 2500.0);
        // Next and previous marker.
        key(Qt::Key_M, Qt::ShiftModifier, "M");
        QCOMPARE(clock->time(), 6000.0);
        // Qt Meta is physical Ctrl on macOS, which KEY1 deliberately ignores.
        key(Qt::Key_M, Qt::ShiftModifier | Qt::MetaModifier, "M");
        QCOMPARE(clock->time(), 6000.0);
        key(Qt::Key_M, Qt::ShiftModifier | Qt::ControlModifier, "M");
        QCOMPARE(clock->time(), 2500.0);
        // Delete through the ruler, then undo it and the adds.
        auto* rulerItem = region->findChild<QQuickItem*>(QStringLiteral("timeRuler"));
        QVERIFY(rulerItem);
        const QString firstId = model->markersJson().at(0).toObject().value("id").toString();
        QVERIFY(QMetaObject::invokeMethod(rulerItem, "deleteMarkerRequested", Q_ARG(QString, firstId)));
        frame();
        QCOMPARE(model->markersJson().size(), 1);
        model->undoStack()->undo();
        QCOMPARE(model->markersJson().size(), 2);
        model->undoStack()->undo();
        model->undoStack()->undo();
        QCOMPARE(model->markersJson().size(), 0);
        frame();
        QCOMPARE(itemsNamed("timelineMarker").size(), 0);
    }

    // Alt+drag on a marker sets its duration as one undo entry, and the range shows its name.
    void altDragExtendsAMarkerToARange() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        region->forceActiveFocus();
        clock->seek(2500);
        key(Qt::Key_M, {}, "m");
        frame();
        QQuickItem* flag = itemsNamed("timelineMarker").value(0);
        QVERIFY(flag);
        auto* label = flag->findChild<QQuickItem*>(QStringLiteral("markerRangeLabel"));
        QVERIFY(label);
        QVERIFY(!label->isVisible());
        const QPoint from = flag->mapToScene(QPointF(flag->width() / 2, flag->height() / 2)).toPoint();
        clock->seek(0);
        drag(from, from + QPoint(100, 0), 5, Qt::AltModifier, Qt::AltModifier);
        frame();
        // 100 px at 10 ms per px, within one pixel of the rounded press point.
        QVERIFY(qAbs(model->markersJson().at(0).toObject().value("durationMs").toDouble() - 1000.0) <= 10.0);
        QCOMPARE(clock->time(), 0.0);  // the Alt drag does not seek
        flag = itemsNamed("timelineMarker").value(0);
        label = flag->findChild<QQuickItem*>(QStringLiteral("markerRangeLabel"));
        QVERIFY(label->isVisible());
        QCOMPARE(label->property("text").toString(), QStringLiteral("Marker 1"));
        model->undoStack()->undo();
        QCOMPARE(model->markersJson().at(0).toObject().value("durationMs").toDouble(0), 0.0);
        QCOMPARE(model->markersJson().size(), 1);
    }

    void inOutRangeFollowsThePlaybackStore() {
        load({2, 10}, 10, 0);
        seed(10, 0);
        region->forceActiveFocus();
        auto* ruler = region->findChild<RulerCanvas*>(QStringLiteral("rulerCanvas"));
        clock->seek(1000);
        key(Qt::Key_I, {}, "i");
        clock->seek(4000);
        key(Qt::Key_O, {}, "o");
        QCOMPARE(vs->rangeInMs(), 1000.0);
        QCOMPARE(vs->rangeOutMs(), 4000.0);
        QCOMPARE(ruler->rangeInMs(), 1000.0);
        QCOMPARE(ruler->rangeOutMs(), 4000.0);
        frame();
        if (qEnvironmentVariableIsSet("NT_SHOT_DIR"))
            view->grabWindow().copy(0, 0, 1000, 160).save(qEnvironmentVariable("NT_SHOT_DIR") + "/native-range.png");
        key(Qt::Key_I, Qt::ShiftModifier, "I");
        QCOMPARE(clock->time(), 1000.0);
        // An in point at or after the out point drops the out point.
        clock->seek(5000);
        key(Qt::Key_I, {}, "i");
        QCOMPARE(vs->rangeInMs(), 5000.0);
        QCOMPARE(vs->rangeOutMs(), -1.0);
        clock->seek(2000);
        key(Qt::Key_O, {}, "o");
        QCOMPARE(vs->rangeInMs(), -1.0);
        QCOMPARE(vs->rangeOutMs(), 2000.0);
        key(Qt::Key_X, Qt::ShiftModifier | Qt::MetaModifier, "X");
        QCOMPARE(vs->rangeOutMs(), 2000.0);
        key(Qt::Key_X, Qt::ShiftModifier | Qt::ControlModifier, "X");
        QCOMPARE(vs->rangeOutMs(), -1.0);
        QCOMPARE(model->undoStack()->count(), 0);  // the range is view state
    }

    void shortcutSheetShowsTheWebRows() {
        load({2, 4});
        auto* g = controller();
        QSignalSpy toggled(region, SIGNAL(shortcutsRequested()));
        region->forceActiveFocus();
        key(Qt::Key_Question, Qt::ShiftModifier, "?");
        QCOMPARE(toggled.count(), 1);
        triggerMenuItem(QStringLiteral("timelineOptionsButton"), QStringLiteral("timelineOptionsMenu"), QStringLiteral("shortcuts"));
        QCOMPARE(toggled.count(), 2);
        // The sheet itself: the web's groups, rows and keys under the preset.
        QQmlComponent component(view->engine());
        component.loadFromModule("NodeTool.Timeline", "ShortcutsSheet");
        std::unique_ptr<QObject> sheet(component.createWithInitialProperties({{"gestures", QVariant::fromValue(g)}}));
        QVERIFY2(sheet, qPrintable(component.errorString()));
        auto* sheetItem = qobject_cast<QQuickItem*>(sheet.get());
        QVERIFY(sheetItem);
        sheetItem->setParentItem(region);
        sheetItem->setSize(region->size());
        sheetItem->setZ(100);
        auto* focusBefore = view->activeFocusItem();
        QVERIFY(focusBefore);
        sheet->setProperty("open", true);
        auto* dialog = sheet->findChild<QObject*>(QStringLiteral("shortcutsDialog"));
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->property("visible").toBool());
        const QVariantMap content = sheet->property("content").toMap();
        QCOMPARE(content.value("title").toString(), QStringLiteral("Keyboard shortcuts"));
        const QVariantList groups = webShortcutGroups(content);
        QCOMPARE(groups.size(), 13);
        QCOMPARE(groups.first().toMap().value("title").toString(), QStringLiteral("Tools"));
        const QVariantMap cut = groups.first().toMap().value("rows").toList().at(6).toMap();
        QCOMPARE(cut.value("label").toString(), QStringLiteral("Cut (blade) tool"));
        const auto combos = [](const QVariantMap& row) {
            QList<QStringList> out;
            for (const QVariant& c : row.value("combos").toList()) out.append(c.toStringList());
            return out;
        };
        QCOMPARE(combos(cut), (QList<QStringList>{{"C"}}));
        int rows = 0;
        for (const QVariant& gv : groups) rows += gv.toMap().value("rows").toList().size();
        // 177, plus the music Range tool and the seventh workspace (Music).
        QCOMPARE(rows, 184);
        if (qEnvironmentVariableIsSet("NT_SHOT_DIR")) {
            view->resize(1600, 1000);
            sheetItem->setSize(region->size());
            frame();
            view->grabWindow().save(qEnvironmentVariable("NT_SHOT_DIR") + "/native-sheet.png");
        }
        g->setKeyboardPreset(QStringLiteral("premiere"));
        sheet->setProperty("open", false);
        sheet->setProperty("open", true);
        QVariantMap redo;
        for (const QVariant& gv : webShortcutGroups(sheet->property("content").toMap()))
            for (const QVariant& rv : gv.toMap().value("rows").toList())
                if (rv.toMap().value("id").toString() == QStringLiteral("redo")) redo = rv.toMap();
        QCOMPARE(combos(redo), (QList<QStringList>{{"Ctrl", "Shift", "Z"}, {"Ctrl", "Y"}}));
        view->resize(320, 480);
        sheetItem->setSize(region->size());
        frame();
        QVERIFY(dialog->property("x").toDouble() >= 0);
        QVERIFY(dialog->property("y").toDouble() >= 0);
        QVERIFY(dialog->property("x").toDouble() + dialog->property("width").toDouble() <= view->width());
        QVERIFY(dialog->property("y").toDouble() + dialog->property("height").toDouble() <= view->height());
        if (qEnvironmentVariableIsSet("NT_SHOT_DIR"))
            view->grabWindow().save(qEnvironmentVariable("NT_SHOT_DIR") + "/native-sheet-narrow.png");
        QTest::keyClick(view.get(), Qt::Key_Escape);
        QTRY_VERIFY(!sheet->property("open").toBool());
        QCOMPARE(view->activeFocusItem(), focusBefore);
        sheet->setProperty("open", true);
        QTRY_VERIFY(dialog->property("visible").toBool());
        QTest::mouseClick(view.get(), Qt::LeftButton, Qt::NoModifier, {2, 2});
        QTRY_VERIFY(!sheet->property("open").toBool());
        sheet->setProperty("open", true);
        QTRY_VERIFY(dialog->property("visible").toBool());
        key(Qt::Key_Question, Qt::ShiftModifier, "?");
        QTRY_VERIFY(!sheet->property("open").toBool());
    }

    // ── M2b: waveforms and filmstrips ──
    // audioPeaks.test.ts and filmstripCells.test.ts, the same expectations.
    void picturesSampleLikeTheWeb() {
        const std::vector<float> full{0.1f, 0.2f, 0.3f, 0.4f, 0.5f, 0.6f, 0.7f, 0.8f, 0.9f, 1.0f};
        QCOMPARE(samplePeaksWindow(full, 1000, 0, 1000, 5).size(), size_t(5));
        auto w = samplePeaksWindow(full, 1000, 500, 1000, 5);
        QCOMPARE(w.front(), 0.6f);
        QCOMPARE(w.back(), 1.0f);
        w = samplePeaksWindow(full, 1000, -200, 2000, 4);
        QCOMPARE(w.size(), size_t(4));
        QCOMPARE(w.front(), 0.2f);
        QCOMPARE(w.back(), 1.0f);
        w = samplePeaksWindow(full, 0, 0, 1000, 5);
        QVERIFY(std::all_of(w.begin(), w.end(), [](float v) { return v == 0; }));

        std::vector<Thumbnail> thumbs;
        for (int k = 0; k < 24; ++k) thumbs.push_back({double(k), QImage()});
        QCOMPARE(selectFilmstripCells(thumbs, 4, 0, 23000), (std::vector<int>{0, 8, 15, 23}));
        QCOMPARE(selectFilmstripCells(thumbs, 3, 10000, 20000), (std::vector<int>{10, 15, 20}));
        QCOMPARE(selectFilmstripCells(thumbs, 1, 7000, 12000), (std::vector<int>{7}));
        QCOMPARE(selectFilmstripCells(thumbs, 4, 0, 10000), (std::vector<int>{0, 3, 7, 10}));
        QCOMPARE(selectFilmstripCells(thumbs, 2, 20000, 40000), (std::vector<int>{20, 23}));
        QVERIFY(selectFilmstripCells({}, 4, 0, 1000).empty());
        QVERIFY(selectFilmstripCells(thumbs, 0, 0, 1000).empty());
        QCOMPARE(beyondSourceFraction(thumbs, 0, 24000), 0.0);
        QCOMPARE(beyondSourceFraction(thumbs, 5000, 12000), 0.0);
        QVERIFY(std::abs(beyondSourceFraction(thumbs, 20000, 28000) - 0.5) < 1e-9);
        QCOMPARE(beyondSourceFraction(thumbs, 30000, 40000), 1.0);
        QCOMPARE(beyondSourceFraction({thumbs[0]}, 0, 99000), 0.0);
    }

    // The thumbnails are the frames FFmpeg's command line shows at the same
    // times (the web seeks a <video> to i / 23 of the length).
    void thumbnailsAreTheFramesAtTheirTimes() {
        const QString media = QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4");
        const std::vector<Thumbnail> thumbs = extractThumbnails(media);
        QCOMPARE(thumbs.size(), size_t(24));
        QCOMPARE(thumbs[0].image.size(), QSize(160, 90));
        for (int i = 0; i < 24; ++i) QVERIFY(std::abs(thumbs[size_t(i)].timeSec - std::min(19.999, i * 20.0 / 23)) < 1e-9);
        // Only a missing command line skips; any failure of it fails.
        const QString ffmpegBin = QStandardPaths::findExecutable("ffmpeg");
        if (ffmpegBin.isEmpty()) QSKIP("no ffmpeg command line on PATH");
        // Frame n of the clip from FFmpeg's command line, at the same size.
        const auto cliFrame = [&](int n) -> QImage {
            QProcess ffmpeg;
            ffmpeg.start(ffmpegBin, {"-v", "error", "-i", media, "-vf",
                                    QStringLiteral("select=eq(n\\,%1),scale=160:90").arg(n), "-sws_flags", "bilinear",
                                    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"});
            if (!ffmpeg.waitForFinished(60000) || ffmpeg.exitStatus() != QProcess::NormalExit ||
                ffmpeg.exitCode() != 0) {
                qWarning("ffmpeg frame %d failed: %s", n, ffmpeg.readAllStandardError().constData());
                return {};
            }
            const QByteArray rgb = ffmpeg.readAllStandardOutput();
            if (rgb.size() != 160 * 90 * 3) {
                qWarning("ffmpeg frame %d: %lld bytes", n, static_cast<long long>(rgb.size()));
                return {};
            }
            return QImage(reinterpret_cast<const uchar*>(rgb.constData()), 160, 90, 160 * 3, QImage::Format_RGB888)
                .convertToFormat(QImage::Format_RGB32);
        };
        const auto diff = [](const QImage& a, const QImage& b) {
            double sum = 0;
            for (int y = 0; y < 90; ++y)
                for (int x = 0; x < 160; ++x) {
                    const QRgb p = a.pixel(x, y), q = b.pixel(x, y);
                    sum += std::abs(qRed(p) - qRed(q)) + std::abs(qGreen(p) - qGreen(q)) + std::abs(qBlue(p) - qBlue(q));
                }
            return sum / (160 * 90 * 3);
        };
        for (int i : {1, 5, 22}) {
            const double t = thumbs[size_t(i)].timeSec;
            // The frame a <video> shows at t: the one that starts at or before it.
            const int n = static_cast<int>(std::floor(t * 30 + 1e-6));
            const QImage same = cliFrame(n);
            const QImage prev = cliFrame(n - 1);
            const QImage next = cliFrame(n + 1);
            QVERIFY(!same.isNull() && !prev.isNull() && !next.isNull());
            // The numbered clip changes its digits every frame: the picture is
            // nearer frame n than its neighbours.
            const double d0 = diff(thumbs[size_t(i)].image, same);
            const double before = diff(thumbs[size_t(i)].image, prev);
            const double after = diff(thumbs[size_t(i)].image, next);
            QVERIFY2(d0 < before && d0 < after,
                     qPrintable(QStringLiteral("t %1: %2 vs %3 / %4").arg(t).arg(d0).arg(before).arg(after)));
        }
    }

    void thumbnailsReuseTheSameKeyframe() {
#ifdef Q_OS_UNIX
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString media = dir.filePath("long-gop.mp4");
        QProcess ffmpeg;
        ffmpeg.start("ffmpeg", {"-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24",
                               "-t", "3", "-c:v", "libx264", "-g", "72", "-keyint_min", "72",
                               "-sc_threshold", "0", "-bf", "2", media});
        QVERIFY(ffmpeg.waitForFinished(30000));
        QCOMPARE(ffmpeg.exitCode(), 0);
        std::atomic<int> seeks{0};
        setLocalIoStallForTesting([&](const char* operation, const QString& path) {
            if (path == media && QByteArray(operation) == "lseek") ++seeks;
        });
        const auto resetHook = qScopeGuard([] { setLocalIoStallForTesting({}); });
        const auto thumbs = extractThumbnails(media);
        QCOMPARE(thumbs.size(), size_t(24));
        QVERIFY2(seeks.load() < 12, qPrintable(QStringLiteral("Repeated seeks into one GOP: %1").arg(seeks.load())));
#endif
    }

    void picturesDecodeOffTheGuiThreadOnceAndDraw() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        const int decodesBefore = cache.decodeCount();
        const QString audio = QStringLiteral(NT_FIXTURES_DIR "/media/clicks-48k.wav");
        const QString video = QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4");
        Layout l{4, 3};
        QJsonObject json = makeTimelineJson(l);
        for (int k = 0; k < 3; ++k) {
            json = withClipFields(json, QStringLiteral("c-3-%1").arg(k), {{"mediaPath", audio}, {"inPointMs", k * 1000}});
            json = withClipFields(json, QStringLiteral("c-0-%1").arg(k), {{"mediaPath", video}, {"inPointMs", k * 1000},
                                                                          {"durationMs", 4000}});
        }
        loadJson(json, l);
        seed(10, 0);
        QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 30000);
        frame();
        // One decode per file, however many clips use it, none on the GUI thread.
        QCOMPARE(cache.decodeCount() - decodesBefore, 2);
        QCOMPARE(cache.guiThreadDecodes(), 0);
        auto* wave = qobject_cast<WaveformItem*>(itemNamed("clip-c-3-1")->findChild<QQuickItem*>("waveform"));
        QQuickItem* waveItem = nullptr;
        collect(itemNamed("clip-c-3-1"), [&](QQuickItem* it) { if (it->objectName() == "waveform") waveItem = it; });
        wave = qobject_cast<WaveformItem*>(waveItem);
        QVERIFY(wave && wave->loaded());
        // 800 ms over 80 px: a bar per 2 px, over the clip's own source window.
        QCOMPARE(wave->barCount(), 40);
        QCOMPARE(wave->inPointMs(), 1000.0);
        QCOMPARE(wave->outPointMs(), 1800.0);
        QQuickItem* stripItem = nullptr;
        collect(itemNamed("clip-c-0-1"), [&](QQuickItem* it) { if (it->objectName() == "filmstrip") stripItem = it; });
        auto* strip = qobject_cast<FilmstripItem*>(stripItem);
        QVERIFY(strip && strip->loaded());
        // A 4000 ms clip at 10 ms/px is 400 px: 6 cells of 60 px, from 1 s on.
        QCOMPARE(strip->cellCount(), 6);
        QCOMPARE(strip->cellThumbnails(), (QVariantList{1, 2, 3, 4, 5, 6}));
        // The six cells are drawn over the whole strip, and the frame shows them.
        QCOMPARE(strip->drawnCells(), 6);
        QVERIFY(coversSpan(strip->cellRects(), 0, strip->width()));
        QVERIFY2(pictureColours(strip, 0, strip->width()) > 64,
                 qPrintable(QString::number(pictureColours(strip, 0, strip->width()))));

        // D30: playback repaints no picture; a zoom does.
        const int wavePaints = wave->paintCount();
        const int stripPaints = strip->paintCount();
        clock->play();
        for (int i = 0; i < 30; ++i) {
            QTest::qWait(5);
            clock->tick();
            frame();
        }
        clock->pause();
        QCOMPARE(wave->paintCount(), wavePaints);
        QCOMPARE(strip->paintCount(), stripPaints);
        vs->zoomTo(5, 0);
        frame();
        QVERIFY(wave->paintCount() > wavePaints);
        QVERIFY(strip->paintCount() > stripPaints);
        QCOMPARE(wave->barCount(), 80);
        // A second document with the same files decodes nothing again.
        const int decodes = cache.decodeCount();
        loadJson(json, l);
        QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 30000);
        QCOMPARE(cache.decodeCount(), decodes);
    }


    // ── M2b: the save state of a server timeline ──
    // A stand-in with the AutosaveController's properties (src/server/
    // AutosaveController.h: dirty, saving, conflict, unknownFields, lastError).
    void saveStateShowsAsTheWebShowsIt() {
        load({2, 2});
        QQmlEngine* engine = view->engine();
        QQmlComponent fake(engine);
        fake.setData("import QtQuick\nQtObject { property bool dirty: false; property bool saving: false;"
                     " property bool conflict: false; property var unknownFields: []; property string lastError: \"\";"
                     " property string keptCopy: \"\"; property string recoveryError: \"\" }",
                     QUrl());
        std::unique_ptr<QObject> saver(fake.create());
        QVERIFY2(saver, qPrintable(fake.errorString()));
        QQmlComponent harness(engine);
        harness.setData("import QtQuick\nimport NodeTool.Timeline\nColumn { width: 900; property alias bar: bar;"
                        " property alias banners: banners; property QtObject saver: null; property TimelineModel model;"
                        " DocumentBar { id: bar; width: 900; timeline: parent.model; autosave: parent.saver }"
                        " SaveBanners { id: banners; width: 900; autosave: parent.saver } }",
                        QUrl());
        std::unique_ptr<QObject> root(harness.createWithInitialProperties(
            {{"saver", QVariant::fromValue(saver.get())}, {"model", QVariant::fromValue(model)}}));
        QVERIFY2(root, qPrintable(harness.errorString()));
        auto* rootItem = qobject_cast<QQuickItem*>(root.get());
        rootItem->setParentItem(region);
        rootItem->setZ(100);
        const auto find = [&](const QString& name) {
            QQuickItem* found = nullptr;
            collect(rootItem, [&](QQuickItem* it) { if (!found && it->objectName() == name) found = it; });
            return found;
        };
        const auto label = [&]() { return find("saveStatus")->property("label").toString(); };
        const auto shot = [&](const QString& name) {
            frame();
            if (qEnvironmentVariableIsSet("NT_SHOT_DIR"))
                view->grabWindow().copy(0, 0, 900, 200).save(qEnvironmentVariable("NT_SHOT_DIR") + "/save-" + name + ".png");
        };
        QCOMPARE(find("saveLabel"), nullptr);
        const qreal indicatorWidth = find("saveStatus")->width();
        QVERIFY(indicatorWidth > 0);
        QCOMPARE(label(), QStringLiteral("Saved"));
        QCOMPARE(find("saveDot")->property("color").value<QColor>(), QColor("#50fa7b"));
        shot("saved");
        saver->setProperty("dirty", true);
        QCOMPARE(label(), QStringLiteral("Unsaved changes"));
        QCOMPARE(find("saveDot")->property("color").value<QColor>(), QColor("#ffb86c"));
        QCOMPARE(find("saveStatus")->width(), indicatorWidth);
        saver->setProperty("saving", true);
        QCOMPARE(label(), QStringLiteral("Saving…"));
        QVERIFY(find("saveSpinner")->isVisible());
        QCOMPARE(find("saveStatus")->width(), indicatorWidth);
        saver->setProperty("saving", false);
        saver->setProperty("lastError", "HTTP 500");
        QCOMPARE(label(), QStringLiteral("Not saved"));
        QCOMPARE(find("saveStatus")->width(), indicatorWidth);
        QVERIFY(!find("conflictBanner")->isVisible());  // a failed save is the status, not a banner
        saver->setProperty("conflict", true);
        saver->setProperty("lastError", "the timeline changed on the server; your copy is in 8941.local.json");
        QVERIFY(find("conflictBanner")->isVisible());
        QString detail;
        collect(find("conflictBanner"), [&](QQuickItem* it) { if (it->objectName() == "alertDetail") detail = it->property("text").toString(); });
        QCOMPARE(detail, saver->property("lastError").toString());
        // With the copy properties the review asks of the controller.
        saver->setProperty("keptCopy", "/cache/ui.local.json");
        collect(find("conflictBanner"), [&](QQuickItem* it) { if (it->objectName() == "alertDetail") detail = it->property("text").toString(); });
        QVERIFY(detail.endsWith(QStringLiteral(" A copy of your edits is in /cache/ui.local.json.")));
        saver->setProperty("keptCopy", "");
        saver->setProperty("recoveryError", "disk full");
        collect(find("conflictBanner"), [&](QQuickItem* it) { if (it->objectName() == "alertDetail") detail = it->property("text").toString(); });
        QVERIFY(detail.endsWith(QStringLiteral(" The copy of your edits could not be written: disk full.")));
        saver->setProperty("recoveryError", "");
        shot("conflict");
        saver->setProperty("conflict", false);
        saver->setProperty("lastError", "");
        QVERIFY(!find("conflictBanner")->isVisible());
        saver->setProperty("unknownFields", QStringList{"clips[3].lut", "tempo.swing"});
        QVERIFY(find("unknownFieldsBanner")->isVisible());
        QString title;
        collect(find("unknownFieldsBanner"), [&](QQuickItem* it) { if (it->objectName() == "alertTitle") title = it->property("text").toString(); });
        QVERIFY2(title.startsWith(QStringLiteral("The server does not know 2 fields of this timeline, so it did not save it.")), qPrintable(title));
        QVERIFY2(title.contains(QStringLiteral("Update the app")), qPrintable(title));
        shot("unknown-fields");
        // Dismissed until a new refusal arrives.
        rootItem->property("banners").value<QObject*>()->setProperty("unknownFieldsDismissed", true);
        QVERIFY(!find("unknownFieldsBanner")->isVisible());
        saver->setProperty("unknownFields", QStringList{"x"});
        QVERIFY(find("unknownFieldsBanner")->isVisible());
        // A local file has no saver: no status.
        rootItem->setProperty("saver", QVariant::fromValue<QObject*>(nullptr));
        QVERIFY(!find("saveStatus")->isVisible());
    }

    // The Account control sits in the document bar only when main gives the
    // account servers. The account here has a temporary data folder, a
    // keychain in memory and cloud features turned off, so it reaches no
    // server.
    // Cloud sign-in is opt-in (ACC1). The document bar shows no account
    // control, a fresh account is signed out, so the timeline works on this
    // computer, and File holds the account entries, which drive the bar's
    // hidden account host.
    void documentBarKeepsCloudSignInInTheFileMenu() {
        load({2, 2});
        QTemporaryDir data;
        nodetool::account::qt::AccountServers servers(
            data.path().toStdString(), "https://nt.example", [&data](const std::string& origin) {
                nodetool::account::qt::AccountServices services;
                services.dataDir = data.path().toStdString();
                services.serverOrigin = origin;
                services.app = "timeline";
                services.store = std::make_unique<nodetool::account::MemorySecretStore>();
                return services;
            });
        QQmlComponent harness(view->engine());
        harness.setData("import QtQuick\nimport NodeTool.Timeline\nItem { width: 1200; height: 40; property alias bar: bar;"
                        " property TimelineModel model; property AccountServers servers: null;"
                        " DocumentBar { id: bar; width: 1200; timeline: parent.model; accountServers: parent.servers } }",
                        QUrl());
        std::unique_ptr<QObject> root(harness.createWithInitialProperties({{"model", QVariant::fromValue(model)}}));
        QVERIFY2(root, qPrintable(harness.errorString()));
        auto* rootItem = qobject_cast<QQuickItem*>(root.get());
        rootItem->setParentItem(region);
        const auto find = [&](const QString& name) {
            QQuickItem* found = nullptr;
            collect(rootItem, [&](QQuickItem* it) { if (!found && it->objectName() == name) found = it; });
            return found;
        };
        const auto visibleAccountControls = [&] {
            QStringList names;
            collect(rootItem, [&](QQuickItem* it) {
                if (it->objectName().startsWith(QStringLiteral("account-")) && it->isVisible() && it->width() > 0)
                    names << it->objectName();
            });
            return names;
        };
        auto* host = find("documentAccount");
        QVERIFY(host);
        QVERIFY(!host->property("available").toBool());
        QVERIFY(visibleAccountControls().isEmpty());

        root->setProperty("servers", QVariant::fromValue(&servers));
        QTRY_VERIFY(host->property("available").toBool());
        // A fresh state is local: signed out, with no cloud control in the bar.
        QVERIFY(!host->property("signedIn").toBool());
        QVERIFY(!host->property("signingIn").toBool());
        QCOMPARE(host->width(), 0.0);
        QTRY_VERIFY(find("account-server-button") != nullptr);
        QVERIFY2(visibleAccountControls().isEmpty(), qPrintable(visibleAccountControls().join(", ")));
        QVERIFY(!find("shareButton")->isVisible());
        QVERIFY(!find("documentCloudStatus")->isVisible());

        // File holds the entries, and they reach the host.
        QStringList actions;
        for (const auto& entry : nt::app::shellMenuEntries(QStringLiteral("File")))
            if (entry.group == QStringLiteral("account")) actions << entry.action;
        QCOMPARE(actions, (QStringList{"accountSignIn", "accountOtherServer", "accountSwitchServer", "shareTimeline"}));
        const QVariantMap context{{"kind", "shell"}, {"gestures", QVariant::fromValue<QObject*>(controller())}};
        const auto entry = [](const QString& action) {
            for (const auto& e : nt::app::shellMenuEntries())
                if (e.action == action) return e;
            return nt::app::ShellMenuEntry{};
        };
        QCOMPARE(nt::app::shellEntryLabel(entry("accountSignIn"), context), QStringLiteral("Sign In to NodeTool Cloud…"));
        QVERIFY(entry("accountOtherServer").enabled(context));
        QVERIFY(!entry("accountSwitchServer").enabled(context));
        QVERIFY(!entry("shareTimeline").enabled(context));
        QVERIFY(entry("accountOtherServer").run(context));
        auto* dialog = root->findChild<QObject*>(QStringLiteral("account-server-dialog"));
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->property("visible").toBool());
    }

    void acc1Shots() {
        const QString dir = qEnvironmentVariable("ACC1_SHOTS");
        if (dir.isEmpty()) QSKIP("ACC1_SHOTS unset");
        load({2, 2});
        QTemporaryDir data;
        nodetool::account::qt::AccountServers servers(
            data.path().toStdString(), "https://nt.example", [&data](const std::string& origin) {
                nodetool::account::qt::AccountServices services;
                services.dataDir = data.path().toStdString();
                services.serverOrigin = origin;
                services.app = "timeline";
                services.store = std::make_unique<nodetool::account::MemorySecretStore>();
                return services;
            });
        const auto grab = [&](const QString& barUrl, const QString& file) {
            QQmlComponent harness(view->engine());
            harness.setData(("import QtQuick\nimport NodeTool.Timeline\nimport \"" + barUrl + "\" as B\n"
                             "Rectangle { width: 1200; height: 40; color: \"black\"; property TimelineModel model; property AccountServers servers: null;"
                             " B.Bar { width: 1200; timeline: parent.model; accountServers: parent.servers } }").toUtf8(),
                            QUrl());
            std::unique_ptr<QObject> root(harness.createWithInitialProperties(
                {{"model", QVariant::fromValue(model)}, {"servers", QVariant::fromValue(&servers)}}));
            QVERIFY2(root, qPrintable(harness.errorString()));
            auto* item = qobject_cast<QQuickItem*>(root.get());
            item->setParentItem(view->contentItem());
            item->setZ(1000);
            QTest::qWait(400);
            const auto result = item->grabToImage();
            QVERIFY(result);
            QSignalSpy ready(result.data(), &QQuickItemGrabResult::ready);
            QVERIFY(ready.wait(5000));
            QVERIFY(result->image().save(dir + "/" + file));
        };
        grab(QUrl::fromLocalFile(dir + "/../acc1-before").toString(), "documentbar-before.png");
        grab(QUrl::fromLocalFile(dir + "/../acc1-after").toString(), "documentbar-after.png");
        // The File menu, as the shell lists it while signed out.
        QFile listing(dir + "/timeline-file-menu-account-entries.txt");
        QVERIFY(listing.open(QIODevice::WriteOnly));
        const QVariantMap context{{"kind", "shell"}, {"gestures", QVariant::fromValue<QObject*>(controller())}};
        for (const auto& entry : nt::app::shellMenuEntries(QStringLiteral("File")))
            listing.write((entry.group + "  " + nt::app::shellEntryLabel(entry, context)
                           + ((entry.enabled && !entry.enabled(context)) ? "  (disabled)" : "") + "\n").toUtf8());
    }

    // A cloud timeline shows its synchronization status in place of the
    // server save status.
    void documentBarShowsTheCloudStatus() {
        load({2, 2});
        nodetool::account::qt::CloudDocument document(nodetool::account::qt::CloudDocumentServices{});
        QQmlComponent harness(view->engine());
        harness.setData("import QtQuick\nimport NodeTool.Timeline\nItem { width: 1200; height: 40;"
                        " property TimelineModel model; property CloudDocument cloud: null;"
                        " DocumentBar { width: 1200; timeline: parent.model; cloudDocument: parent.cloud } }",
                        QUrl());
        std::unique_ptr<QObject> root(harness.createWithInitialProperties({{"model", QVariant::fromValue(model)}}));
        QVERIFY2(root, qPrintable(harness.errorString()));
        auto* rootItem = qobject_cast<QQuickItem*>(root.get());
        rootItem->setParentItem(region);
        const auto find = [&](const QString& name) {
            QQuickItem* found = nullptr;
            collect(rootItem, [&](QQuickItem* it) { if (!found && it->objectName() == name) found = it; });
            return found;
        };
        QVERIFY(!find("documentCloudStatus")->property("active").toBool());
        root->setProperty("cloud", QVariant::fromValue(&document));
        QTRY_VERIFY(find("cloud-sync-status") != nullptr);
        QCOMPARE(find("cloud-sync-status")->property("message").toString(), QStringLiteral("Opening"));
        QVERIFY(!find("saveStatus")->isVisible());
        // Share needs the account the timeline was opened with.
        QVERIFY(!find("shareButton")->isVisible());
        QVERIFY(!find("shareDialog")->property("active").toBool());
    }

    // A draft replaces the document part of the sequence. The sequence row
    // fields stay, and fields the draft dropped are gone.
    void cloudDraftKeepsTheSequenceRow() {
        const QJsonObject raw{{"id", "t1"}, {"name", "Cut"}, {"fps", 30}, {"updatedAt", "u1"},
                              {"clips", QJsonArray{}}, {"tracks", QJsonArray{}}, {"markers", QJsonArray{}}};
        const QJsonObject draft{{"clips", QJsonArray{QJsonObject{{"id", "c"}}}}, {"tracks", QJsonArray{}}};
        const QJsonObject merged = nt::account::CloudTimelineSaver::withDraft(nt::server::rootFromJson(raw), draft);
        QCOMPARE(merged.value("id").toString(), QStringLiteral("t1"));
        QCOMPARE(merged.value("name").toString(), QStringLiteral("Cut"));
        QCOMPARE(merged.value("updatedAt").toString(), QStringLiteral("u1"));
        QCOMPARE(merged.value("clips").toArray().size(), 1);
        QVERIFY(!merged.contains("markers"));
        // The settings a draft names replace the row's.
        const QJsonObject withRate =
            nt::account::CloudTimelineSaver::withDraft(nt::server::rootFromJson(raw), QJsonObject{{"tracks", QJsonArray{}}, {"fps", 24}});
        QCOMPARE(withRate.value("fps").toInt(), 24);
    }

    void cloudManualSaveRejectsTrackEffectPreview() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        nt::account::CloudTimelineSaver saver(model, rig.session, rig.options());
        QTRY_VERIFY(!model.readOnly());
        QJsonArray committed;
        for (const auto& row : model.timeline().tracks) { committed.append(model.trackObject(row)); }  // json-boundary: previewTrackEffects takes a JSON track array
        auto track = committed[0].toObject();
        track.insert("effects", QJsonArray{QJsonObject{{"id", "preview"}, {"type", "gain"}}});
        QVERIFY(model.previewTrackEffects(QJsonArray{track}));
        const auto result = saver.saveDocument();
        QVERIFY(!result.ok);
        QVERIFY(!result.error.isEmpty());
        QVERIFY(model.previewTrackEffects(committed));
        QVERIFY(saver.saveDocument().ok);
    }

    void cloudManualSaveClearsARecoveredWriteError() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        nt::account::CloudTimelineSaver saver(model, rig.session, rig.options());
        QTRY_VERIFY(!model.readOnly());
        rig.drafts.rejectWrites = true;
        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 24}, {"width", 1920}, {"height", 1080}}));
        QVERIFY(!saver.saveDocument().ok);
        QVERIFY(!saver.error().isEmpty());
        rig.drafts.rejectWrites = false;
        QVERIFY(saver.saveDocument().ok);
        QVERIFY(saver.error().isEmpty());
    }

    void cloudManualSaveRejectsAnEmptyDocument() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        nt::account::CloudTimelineSaver saver(model, rig.session, rig.options());
        QTRY_VERIFY(!model.readOnly());
        model.close();
        QVERIFY(!saver.saveDocument().ok);
    }

    // Review F1: every change of the undo stack reaches the cloud document,
    // through the saver itself: a settings-only change, an undo and a redo.
    // The last one is in the local drafts when the window goes.
    void cloudSaverSendsEveryStackChange() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        auto saver = std::make_unique<nt::account::CloudTimelineSaver>(model, rig.session, rig.options());
        auto* document = qobject_cast<nodetool::account::qt::CloudDocument*>(saver->document());
        QVERIFY(document);
        QTRY_VERIFY(!model.readOnly());
        const auto fpsOf = [](const QString& text) {
            return QJsonDocument::fromJson(text.toUtf8()).object().value("fps").toInt();
        };

        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 24}, {"width", 1920}, {"height", 1080}}) != 0);
        QTRY_COMPARE(fpsOf(document->content()), 24);
        model.undoStack()->undo();
        QTRY_COMPARE(fpsOf(document->content()), 30);
        model.undoStack()->redo();
        QTRY_COMPARE(fpsOf(document->content()), 24);

        // Manual Save persists the last edit without waiting for the draft tick.
        QVERIFY(saver->saveDocument().ok);
        const auto savedRows = rig.drafts.list({}, {}).drafts;
        QCOMPARE(savedRows.size(), std::size_t(1));
        QCOMPARE(fpsOf(QString::fromStdString(savedRows[0].draft)), 24);
        model.setReadOnly(true);
        QVERIFY(!saver->saveDocument().ok);
        // Closing right after the change keeps it on this computer.
        saver.reset();
        const auto rows = rig.drafts.list({}, {}).drafts;
        QCOMPARE(rows.size(), std::size_t(1));
        QCOMPARE(fpsOf(QString::fromStdString(rows[0].draft)), 24);
    }

    void cloudSaverSnapshotHandoffMeasurement() {
        StressStats stats;
        TimelineModel model;
        model.setTimeline(parseTimeline(buildStressDocument(stats)));
        QElapsedTimer timer;
        timer.start();
        qsizetype bytes = 0;
        for (int i = 0; i < 10; ++i) {
            bytes = QJsonDocument(nt::account::CloudTimelineSaver::cloudDraft(model.root()))
                        .toJson(QJsonDocument::Compact).size();
        }
        const double beforeMs = timer.nsecsElapsed() / 1e6 / 10;
        timer.restart();
        for (int i = 0; i < 1000; ++i) {
            const auto snapshot = model.documentSnapshot();
            QVERIFY(snapshot);
        }
        const double afterMs = timer.nsecsElapsed() / 1e6 / 1000;
        qInfo() << "Cloud save GUI serialization versus immutable handoff ms" << beforeMs << afterMs
                << "bytes" << bytes;
        QVERIFY(bytes > 1000000);

        // The worker encoding: the address cache writes the bytes of
        // `cloudDraft` and encodes again only the nodes an edit replaced.
        const auto expected = QJsonDocument(nt::account::CloudTimelineSaver::cloudDraft(model.root()))
                                  .toJson(QJsonDocument::Compact);
        SnapshotJsonCache cold;
        timer.restart();
        const auto first = cold.serialize(model.documentSnapshot(), &nt::account::CloudTimelineSaver::isCloudDraftKey);
        const double coldMs = timer.nsecsElapsed() / 1e6;
        QCOMPARE(first, expected);
        const auto encodedCold = cold.encodedEntities();
        QVERIFY(model.moveClip(model.root()->clips[0].get().id, model.root()->clips[0].get().startMs + 10));
        timer.restart();
        const auto second = cold.serialize(model.documentSnapshot(), &nt::account::CloudTimelineSaver::isCloudDraftKey);
        const double warmMs = timer.nsecsElapsed() / 1e6;
        QCOMPARE(second, QJsonDocument(nt::account::CloudTimelineSaver::cloudDraft(model.root()))
                             .toJson(QJsonDocument::Compact));
        // The move replaced few clip boxes: the cache encodes only those.
        const auto encodedWarm = cold.encodedEntities() - encodedCold;
        QVERIFY2(encodedWarm >= 1 && encodedWarm < 10, qPrintable(QString::number(encodedWarm)));
        qInfo() << "Stress toJson on the worker ms, without and with the address cache" << coldMs << warmMs;
    }

    // Edits in quick succession produce one save after the edits stop.
    void cloudSaverWaitsForEditsToStop() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        std::atomic<int> serialized{0};
        auto options = rig.options();
        options.saveIdleMs = 300;
        options.saveMaxDeferMs = 800;
        options.beforeSerialize = [&serialized] { ++serialized; };
        nt::account::CloudTimelineSaver saver(model, rig.session, std::move(options));
        QTRY_VERIFY(!model.readOnly());
        const int before = serialized.load();
        for (int fps : {24, 25, 26}) {
            QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", fps}, {"width", 1920}, {"height", 1080}}));
            QTest::qWait(100);
        }
        QTest::qWait(100);
        QCOMPARE(serialized.load(), before);
        QTRY_COMPARE(serialized.load(), before + 1);
        QTest::qWait(400);
        QCOMPARE(serialized.load(), before + 1);
        QElapsedTimer edits;
        edits.start();
        int fps = 30;
        while (serialized.load() == before + 1 && edits.elapsed() < 1200) {
            QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", ++fps}, {"width", 1920}, {"height", 1080}}));
            QTest::qWait(40);
        }
        QCOMPARE(serialized.load(), before + 2);
        QVERIFY(edits.elapsed() < 1100);
    }

    void cloudSaverOrdersEditsDuringSerialization() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        QSemaphore entered, resume;
        const auto guiThread = QThread::currentThreadId();
        std::atomic<bool> ranOnGui{false};
        auto options = rig.options();
        options.saveIdleMs = 0;
        options.beforeSerialize = [&entered, &resume, &ranOnGui, guiThread] {
            if (QThread::currentThreadId() == guiThread) { ranOnGui = true; }
            entered.release();
            resume.acquire();
        };
        auto saver = std::make_unique<nt::account::CloudTimelineSaver>(model, rig.session, std::move(options));
        // Release all workers before the saver joins, including on assertion failure.
        const auto release = qScopeGuard([&resume] { resume.release(100); });
        auto* document = qobject_cast<nodetool::account::qt::CloudDocument*>(saver->document());
        QTRY_VERIFY(!model.readOnly());
        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 24}, {"width", 1920}, {"height", 1080}}));
        QTRY_VERIFY_WITH_TIMEOUT(entered.available() > 0, 5000);
        QVERIFY(entered.tryAcquire(1, 0));
        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 25}, {"width", 1920}, {"height", 1080}}));
        model.undoStack()->undo();
        model.undoStack()->redo();
        resume.release(100);
        QVERIFY(saver->saveDocument().ok);
        QCOMPARE(QJsonDocument::fromJson(document->content().toUtf8()).object().value("fps").toInt(), 25);
        QVERIFY(!ranOnGui.load());
        auto rows = rig.drafts.list({}, {}).drafts;
        QCOMPARE(rows.size(), std::size_t(1));
        QCOMPARE(QJsonDocument::fromJson(QByteArray::fromStdString(rows[0].draft)).object().value("fps").toInt(), 25);
        // Destruction must also drain an edit whose result has not reached the UI.
        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 26}, {"width", 1920}, {"height", 1080}}));
        saver.reset();
        rows = rig.drafts.list({}, {}).drafts;
        QCOMPARE(rows.size(), std::size_t(1));
        QCOMPARE(QJsonDocument::fromJson(QByteArray::fromStdString(rows[0].draft)).object().value("fps").toInt(), 26);
    }

    void cloudSaverOrdersReentrantEdits() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        nt::account::CloudTimelineSaver saver(model, rig.session, rig.options());
        auto* document = qobject_cast<nodetool::account::qt::CloudDocument*>(saver.document());
        QTRY_VERIFY(!model.readOnly());
        connect(document, &nodetool::account::qt::CloudDocument::stateChanged, &model,
                [document = QPointer<nodetool::account::qt::CloudDocument>(document),
                 target = QPointer<TimelineModel>(&model), edited = false]() mutable {
            if (!document || !target) { return; }
            if (!edited && QJsonDocument::fromJson(document->content().toUtf8()).object().value("fps").toInt() == 24) {
                edited = true;
                target->applyEdit("setProjectSettings", QJsonObject{{"fps", 25}, {"width", 1920}, {"height", 1080}});
            }
        });
        QVERIFY(model.applyEdit("setProjectSettings", QJsonObject{{"fps", 24}, {"width", 1920}, {"height", 1080}}));
        QTRY_COMPARE(QJsonDocument::fromJson(document->content().toUtf8()).object().value("fps").toInt(), 25);
        QVERIFY(saver.saveDocument().ok);
        const auto rows = rig.drafts.list({}, {}).drafts;
        QCOMPARE(rows.size(), std::size_t(1));
        QCOMPARE(QJsonDocument::fromJson(QByteArray::fromStdString(rows[0].draft)).object(),
                 nt::account::CloudTimelineSaver::cloudDraft(model.root()));
    }

    // A kept draft goes to the document once it is applied whole: the
    // restored document and its settings together.
    void cloudSaverSendsARestoredDraftWhole() {
        CloudSaverRig rig;
        TimelineModel model;
        model.setTimeline(makeTimeline({1, 2}));
        QJsonObject kept = nt::account::CloudTimelineSaver::cloudDraft(nt::server::rootFromJson(makeTimelineJson({1, 1})));
        kept.insert("fps", 25);
        rig.keep(QJsonDocument(kept).toJson(QJsonDocument::Compact).toStdString());
        nt::account::CloudTimelineSaver saver(model, rig.session, rig.options());
        auto* document = qobject_cast<nodetool::account::qt::CloudDocument*>(saver.document());
        QTRY_VERIFY(!model.readOnly());
        QTRY_COMPARE(QJsonDocument::fromJson(document->content().toUtf8()).object().value("fps").toInt(), 25);
        QCOMPARE(model.timeline().document().clips.size(), std::size_t{1});
        QCOMPARE(QJsonDocument::fromJson(document->content().toUtf8()).object().value("clips").toArray().size(), 1);
    }

    // What a cloud timeline sends: its document with the frame rate and size,
    // and no other sequence row field.
    void cloudDraftCarriesTheSettings() {
        const QJsonObject raw{{"id", "t1"}, {"name", "Cut"}, {"fps", 25}, {"width", 1280}, {"height", 720},
                              {"updatedAt", "u1"}, {"clips", QJsonArray{}}, {"tracks", QJsonArray{}}};
        const QJsonObject draft = nt::account::CloudTimelineSaver::cloudDraft(nt::server::rootFromJson(raw));
        QCOMPARE(draft.value("fps").toInt(), 25);
        QCOMPARE(draft.value("width").toInt(), 1280);
        QCOMPARE(draft.value("height").toInt(), 720);
        QVERIFY(draft.value("clips").isArray());
        QVERIFY(!draft.contains("id"));
        QVERIFY(!draft.contains("name"));
        QVERIFY(!draft.contains("updatedAt"));
    }

    // Review F10: a probed source length belongs to one version of a file. A
    // new document whose file was replaced in place probes it again.
    void aReplacedFileIsProbedAgain() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString file = dir.filePath("clip.mp4");
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/seek-360p30.mp4"), file));  // 10 s
        QJsonObject json = makeTimelineJson({1, 0});
        json.insert("clips", QJsonArray{QJsonObject{{"id", "v"}, {"trackId", "track-0"}, {"name", "v"},
                                                    {"startMs", 0}, {"durationMs", 1000}, {"mediaType", "video"},
                                                    {"mediaPath", file}, {"sourceType", "imported"},
                                                    {"status", "generated"}}});
        loadJson(json, {1, 0});
        QTRY_COMPARE(controller()->sourceCapMs("v"), 10000.0);
        // Retire the old name before deletion: Windows keeps a deleted file's
        // name reserved until active thumbnail readers close their handles.
        const QString retired = dir.filePath("retired.mp4");
        QVERIFY(QFile::rename(file, retired));
        QVERIFY(QFile::remove(retired));
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4"), file));  // 20 s
        model->setTimeline(parseTimeline(json));
        QTRY_COMPARE(controller()->sourceCapMs("v"), 20000.0);
    }


    // Review F6 (TrackLane.tsx): a press on the empty lane under a track
    // select tool selects the block from there, Shift keeps to that lane, and
    // the playhead stays.
    void trackSelectFromAnEmptyLane() {
        load({3, 6}, 10, 0);
        seed(10, 0);
        auto* g = controller();
        clock->seek(0);
        g->setActiveTool(QStringLiteral("trackSelect"));
        // Track 1, x 290 px = 2900 ms: in the gap after c-1-2 (2000..2800).
        const QPoint gap = itemNamed("trackLane-track-1")->mapToScene(QPointF(290 - vs->scrollLeftPx(), 20)).toPoint();
        click(gap);
        QStringList got = g->selection();
        std::sort(got.begin(), got.end());
        QStringList expected;
        for (int t = 0; t < 3; ++t)
            for (int k = 3; k < 6; ++k) expected.append(QStringLiteral("c-%1-%2").arg(t).arg(k));
        QCOMPARE(got, expected);
        QCOMPARE(clock->time(), 0.0);
        g->setActiveTool(QStringLiteral("trackSelectBackward"));
        click(gap, Qt::ShiftModifier);
        QCOMPARE(g->selection(), (QStringList{"c-1-0", "c-1-1", "c-1-2"}));
        QCOMPARE(clock->time(), 0.0);
        // With Select the press clears and seeks, as before.
        g->setActiveTool(QStringLiteral("select"));
        click(gap);
        QVERIFY(g->selection().isEmpty());
        QCOMPARE(clock->time(), 2900.0);
    }


    // Review F7: X marks the clip (markClipRange), and the sheet shows the
    // actions the native editor does not run as unavailable.
    void markClipAndUnavailableShortcuts() {
        // Each track's clip under 2300 ms has its own span, and the top
        // track is locked: the mark is the span of track 1's clip.
        Layout l{3, 6};
        QJsonObject json = makeTimelineJson(l);
        QJsonArray tracks = json.value("tracks").toArray();
        QJsonObject top = tracks.at(0).toObject();
        top.insert("locked", true);
        tracks.replace(0, top);
        json.insert("tracks", tracks);
        json = withClipFields(json, "c-1-2", {{"startMs", 2100}, {"durationMs", 900}});
        json = withClipFields(json, "c-2-2", {{"startMs", 1900}, {"durationMs", 600}});
        loadJson(json, l);
        seed(10, 0);
        region->forceActiveFocus();
        auto* g = controller();
        // No selection: the clip under the playhead on the topmost unlocked track.
        clock->seek(2300);
        key(Qt::Key_X, {}, "x");
        QCOMPARE(vs->rangeInMs(), 2100.0);
        QCOMPARE(vs->rangeOutMs(), 3000.0);
        // The top track unlocked: its clip wins over the lower ones.
        top.insert("locked", false);
        tracks.replace(0, top);
        json.insert("tracks", tracks);
        loadJson(json, l);
        seed(10, 0);
        region->forceActiveFocus();
        g = controller();
        clock->seek(2300);
        key(Qt::Key_X, {}, "x");
        QCOMPARE(vs->rangeInMs(), 2000.0);
        QCOMPARE(vs->rangeOutMs(), 2800.0);
        // A selection: its span.
        g->setSelection({"c-0-1", "c-2-3"});
        key(Qt::Key_X, {}, "x");
        QCOMPARE(vs->rangeInMs(), 1000.0);
        QCOMPARE(vs->rangeOutMs(), 3800.0);
        // In a gap with nothing selected: no change.
        g->setSelection({});
        clock->seek(3900);
        key(Qt::Key_X, {}, "x");
        QCOMPARE(vs->rangeInMs(), 1000.0);

        const QVariantMap sheet = g->shortcutSheet();
        QHash<QString, bool> available;
        for (const QVariant& gv : webShortcutGroups(sheet))
            for (const QVariant& rv : gv.toMap().value("rows").toList())
                available.insert(rv.toMap().value("id").toString(), rv.toMap().value("available").toBool());
        QCOMPARE(available.size(), 184);
        for (const char* yes : {"markClip", "cutTool", "markIn", "addMarker", "splitAtPlayhead", "undo", "playPause",
                                "rollCut", "insertOnDrop", "disableSnapping", "toggleLoop", "playInToOut", "copy", "groupClips",
                                "matchFrame", "selectEditPoint", "toggleScrubAudio"})
            QVERIFY2(available.value(yes), yes);
        for (const char* no : {"goToStart"})
            QVERIFY2(!available.value(no, true), no);
    }


    // Review F3: the banners with the real AutosaveController against a test
    // server.
    void saveBannersFollowTheRealController() {
        load({1, 1});
        TestHttpServer http;
        QUndoStack undo;
        QJsonObject raw = model->documentObject();  // json-boundary: whole-document JSON equals the expected JSON
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QFile blocker(dir.filePath("blocked"));
        QVERIFY(blocker.open(QIODevice::WriteOnly));
        blocker.close();
        const auto banners = [&](nt::server::AutosaveController* saver) {
            QQmlComponent c(view->engine());
            c.setData("import QtQuick\nimport NodeTool.Timeline\nSaveBanners { width: 900 }", QUrl());
            auto* item = qobject_cast<QQuickItem*>(c.createWithInitialProperties({{"autosave", QVariant::fromValue<QObject*>(saver)}}));
            if (!item) qFatal("%s", qPrintable(c.errorString()));
            item->setParentItem(region);
            return std::unique_ptr<QQuickItem>(item);
        };
        const auto text = [&](QQuickItem* root, const QString& banner, const QString& part) {
            QString out;
            collect(root, [&](QQuickItem* it) {
                if (it->objectName() == banner)
                    collect(it, [&](QQuickItem* t) { if (t->objectName() == part) out = t->property("text").toString(); });
            });
            return out;
        };
        const auto visible = [&](QQuickItem* root, const QString& banner) {
            bool v = false;
            collect(root, [&](QQuickItem* it) { if (it->objectName() == banner) v = it->isVisible(); });
            return v;
        };
        struct Bump : QUndoCommand {
            int* v;
            explicit Bump(int* p) : v(p) {}
            void redo() override { ++*v; }
            void undo() override { --*v; }
        };
        int value = 0;
        const auto docFn = [&]() { QJsonObject d = raw; d.insert("durationMs", 1000 + value); return d; };
        const QByteArray refusal = R"({"error":{"message":"The document has fields the schema does not declare. Nothing was saved.","data":{"code":"BAD_REQUEST","httpStatus":400,"apiCode":"UNKNOWN_FIELDS","unknownFields":["document.clips[0].lut"]}}})";
        const QByteArray conflictBody = R"({"error":{"message":"Timeline has been modified since last load","data":{"code":"CONFLICT","httpStatus":409,"apiCode":"ALREADY_EXISTS"}}})";

        // A refusal for undeclared keys: the banner names the fields and the recovery copy.
        {
            http.setPost([&](const QByteArray&, const QByteArray&) { return refusal; });
            nt::server::SaveTarget t{http.base(), QString(), QStringLiteral("ui"), dir.path()};
            nt::server::AutosaveController saver(nt::server::AssetCacheRoot(dir.path()), t, &undo, [&] { return nt::server::rootFromJson(docFn()); }, QStringLiteral("u0"));
            saver.setQuitFallbackDirs({dir.filePath("blocked/also-not")});
            saver.setAutosave(false);
            // native-rules #2: naked new handed to QUndoStack::push, a raw pointer that the stack owns
            undo.push(new Bump(&value));
            const nt::server::SaveResult r = saver.saveNow();
            QVERIFY(!r.ok && !r.conflict);
            QCOMPARE(r.keptCopy, dir.filePath(QStringLiteral("ui.recovery.json")));
            auto root = banners(&saver);
            frame();
            QVERIFY(visible(root.get(), "unknownFieldsBanner"));
            QCOMPARE(text(root.get(), "unknownFieldsBanner", "alertDetail"),
                     QStringLiteral("document.clips[0].lut. A copy of your edits is in ") + r.keptCopy + u'.');
        }
        // A conflict: the banner shows, with the controller's own error.
        {
            http.setPost([&](const QByteArray&, const QByteArray&) { return conflictBody; });
            nt::server::SaveTarget t{http.base(), QString(), QStringLiteral("ui"), dir.path()};
            nt::server::AutosaveController saver(nt::server::AssetCacheRoot(dir.path()), t, &undo, [&] { return nt::server::rootFromJson(docFn()); }, QStringLiteral("u0"));
            saver.setQuitFallbackDirs({dir.filePath(QStringLiteral("fallback"))});
            saver.setAutosave(false);
            // native-rules #2: naked new handed to QUndoStack::push, a raw pointer that the stack owns
            undo.push(new Bump(&value));
            const nt::server::SaveResult r = saver.saveNow();
            QVERIFY(r.conflict);
            auto root = banners(&saver);
            frame();
            QVERIFY(visible(root.get(), "conflictBanner"));
            QVERIFY(!visible(root.get(), "unknownFieldsBanner"));
            QCOMPARE(text(root.get(), "conflictBanner", "alertDetail").left(saver.lastError().size()), saver.lastError());
        }
    }


    // ── Review F1, F2, F4, F5: the clip picture caches ──
    QJsonObject mediaDoc(const QList<std::tuple<QString, QString, double>>& clips) {
        // clips: (id, file, durationMs); video on track 0, audio on track 3.
        QJsonObject json = makeTimelineJson({4, 0});
        QJsonArray out;
        double start = 0;
        for (const auto& [id, file, durationMs] : clips) {
            const bool audio = file.endsWith(".wav");
            out.append(QJsonObject{{"id", id}, {"trackId", audio ? "track-3" : "track-0"}, {"name", id},
                                   {"startMs", start}, {"durationMs", durationMs}, {"inPointMs", 0},
                                   {"mediaType", audio ? "audio" : "video"}, {"mediaPath", file},
                                   {"sourceType", "imported"}, {"status", "generated"}});
            if (!audio) start += durationMs;
        }
        json.insert("clips", out);
        json.insert("durationMs", std::max(1000.0, start));
        return json;
    }
    // Whether rects (cells 2 px apart) leave no gap over [from, to].
    static bool coversSpan(const QVariantList& rects, double from, double to) {
        std::vector<std::pair<double, double>> spans;
        for (const QVariant& r : rects) spans.emplace_back(r.toRectF().left(), r.toRectF().right());
        std::sort(spans.begin(), spans.end());
        double reach = from;
        for (const auto& [a, b] : spans) {
            if (a > reach + 2.5) break;
            reach = std::max(reach, b);
        }
        if (reach < to - 2.5) qWarning("covered %g..%g of %g..%g (%d rects)", from, reach, from, to, int(rects.size()));
        return reach >= to - 2.5;
    }
    // The distinct colours the window shows over [from, to] of `item` (its
    // own px), on the screen part: a drawn filmstrip shows many, a bare
    // clip body a few.
    int pictureColours(QQuickItem* item, double from, double to) {
        const QImage shot = view->grabWindow();
        const QRect area = item->mapRectToScene(QRectF(from, 0, to - from, item->height())).toAlignedRect() &
                           QRect(QPoint(int(kHeaderWidth), 0), QSize(int(shot.width() - kHeaderWidth), shot.height()));
        QSet<QRgb> colours;
        for (int y = area.top(); y <= area.bottom(); y += 2)
            for (int x = area.left(); x <= area.right(); x += 2) colours.insert(shot.pixel(x, y));
        return int(colours.size());
    }
    QQuickItem* pictureItem(const QString& clipId, const QString& name) {
        QQuickItem* found = nullptr;
        if (QQuickItem* c = itemNamed(QStringLiteral("clip-") + clipId))
            collect(c, [&](QQuickItem* it) { if (it->objectName() == name) found = it; });
        return found;
    }

    // F4: a file replaced in place gets new pictures in the next document.
    void aReplacedFileGetsNewPictures() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        QTemporaryDir dir;
        const QString file = dir.filePath("sound.wav");
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/tone-440-48k-mono.wav"), file));  // 6 s
        const QJsonObject json = mediaDoc({{"a", file, 1000}});
        loadJson(json, {4, 0});
        QTRY_VERIFY(qobject_cast<WaveformItem*>(pictureItem("a", "waveform")) && qobject_cast<WaveformItem*>(pictureItem("a", "waveform"))->loaded());
        QCOMPARE(qobject_cast<WaveformItem*>(pictureItem("a", "waveform"))->sourceDurationMs(), 6000.0);
        QVERIFY(QFile::remove(file));
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/clicks-48k.wav"), file));  // 20 s
        loadJson(json, {4, 0});
        QTRY_VERIFY(qobject_cast<WaveformItem*>(pictureItem("a", "waveform")) && qobject_cast<WaveformItem*>(pictureItem("a", "waveform"))->loaded());
        QCOMPARE(qobject_cast<WaveformItem*>(pictureItem("a", "waveform"))->sourceDurationMs(), 20000.0);
    }

    // F5: decodes nobody waits for any more are dropped or interrupted.
    void abandonedDecodesStop() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        QTemporaryDir dir;
        const QString big = QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-2160p30-hevc.mp4");
        auto subscriber = std::make_unique<QObject>();
        for (int i = 0; i < 6; ++i) {
            const QString link = dir.filePath(QStringLiteral("big-%1.mp4").arg(i));
            QVERIFY(QFile::link(big, link));
            QVERIFY(!cache.thumbnails(link, QStringLiteral("video"), subscriber.get()));
        }
        QCOMPARE(cache.pendingCount(), 6);
        QElapsedTimer timer;
        timer.start();
        subscriber.reset();  // the document closed
        QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 10000);
        cache.waitForIdle();
        // Six 4K HEVC filmstrips take many seconds; dropped ones take none.
        QVERIFY2(timer.elapsed() < 3000, qPrintable(QString::number(timer.elapsed())));
        QCOMPARE(cache.cancelledCount(), 6);
        QCOMPARE(cache.cachedThumbnailSets(), 0);
    }

    // F1: one texture per file and window, shared by its clips, and the
    // unused ones freed under the byte budget.
    void filmstripTexturesAreSharedAndBudgeted() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        QTemporaryDir dir;
        const QString a = QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4");
        const QString b = dir.filePath("b.mp4");
        // A Windows QFile::link is a .lnk shortcut, not decodable media.
        QVERIFY(QFile::copy(a, b));
        QJsonObject json = mediaDoc({{"v1", a, 2000}, {"v2", a, 2000}, {"v3", a, 2000}, {"w1", b, 2000}});
        json.insert("durationMs", 600000);  // room to scroll the clips away
        loadJson(json, {4, 0});
        seed(10, 0);
        QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 30000);
        frame();
        frame();
        FilmstripTextureStats st = filmstripTextureStats(view.get());
        QCOMPARE(st.textures, 2);
        QCOMPARE(st.unused, 0);
        QVERIFY(st.bytes > 0);
        // Scroll every clip out of the window: the delegates go, and with no
        // budget for unused textures the textures go too.
        setFilmstripTextureBudget(view.get(), 0);
        vs->setScrollLeftPx(50000);
        frame();
        frame();
        st = filmstripTextureStats(view.get());
        QCOMPARE(itemsNamed("clip-").size(), 0);
        QCOMPARE(st.textures, 0);
        QCOMPARE(st.bytes, qint64(0));
        // Back in view: the texture comes back from the shared atlas.
        setFilmstripTextureBudget(view.get(), 64 << 20);
        vs->setScrollLeftPx(0);
        frame();
        frame();
        QCOMPARE(filmstripTextureStats(view.get()).textures, 2);
    }

    // F2: a long clip at the finest zoom draws only what crosses the view.
    void longClipsDrawOnlyTheirVisiblePart() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        const QString audio = QStringLiteral(NT_FIXTURES_DIR "/media/clicks-48k.wav");
        const QString video = QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4");
        loadJson(mediaDoc({{"a", audio, 20000}, {"v", video, 20000}}), {4, 0});  // both from 0
        seed(MIN_MS_PER_PX, 0);  // 20 s is 40000 px
        QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 30000);
        frame();
        auto* wave = qobject_cast<WaveformItem*>(pictureItem("a", "waveform"));
        auto* strip = qobject_cast<FilmstripItem*>(pictureItem("v", "filmstrip"));
        QVERIFY(wave && strip);
        QTRY_VERIFY(wave->loaded() && strip->loaded());
        frame();
        const double viewport = vs->viewportWidthPx();
        QVERIFY2(wave->barCount() <= int(3 * viewport / 2) + 2, qPrintable(QString::number(wave->barCount())));
        QVERIFY2(strip->drawnCells() <= int(3 * viewport / 60) + 2, qPrintable(QString::number(strip->drawnCells())));
        QCOMPARE(strip->cellCount(), int(std::floor(40000.0 / 60)));
        // The cells cover the visible part, and the frame shows them.
        QVERIFY2(strip->drawnCells() >= int(viewport / 60), qPrintable(QString::number(strip->drawnCells())));
        QVERIFY(coversSpan(strip->cellRects(), 0, viewport));
        QVERIFY(pictureColours(strip, 0, viewport) > 64);
        // Far along the clip the bars and cells there exist; the start is not drawn.
        const int paints = wave->paintCount();
        const int stripPaints = strip->paintCount();
        vs->setScrollLeftPx(30000);
        frame();
        QVERIFY(wave->paintCount() > paints);
        QVERIFY(strip->paintCount() > stripPaints);
        QVERIFY2(strip->drawnCells() >= int(viewport / 60) && strip->drawnCells() <= int(3 * viewport / 60) + 2,
                 qPrintable(QString::number(strip->drawnCells())));
        QVERIFY(coversSpan(strip->cellRects(), 30000, 30000 + viewport));
        QVERIFY(strip->cellRects().first().toRectF().left() >= 30000 - 2 * viewport - 62);
        QVERIFY(pictureColours(strip, 30000, 30000 + viewport) > 64);
        const QVariantList bars = wave->barRects();
        QVERIFY(!bars.isEmpty());
        QVERIFY(bars.first().toRectF().left() >= 30000 - 2 * viewport - 2);
        QVERIFY(bars.last().toRectF().right() <= 30000 + 3 * viewport + 2);
        // A small scroll inside the drawn span regenerates nothing.
        const int paints2 = wave->paintCount();
        vs->setScrollLeftPx(30010);
        frame();
        QCOMPARE(wave->paintCount(), paints2);
    }

    // rv2 F1: the scene graph invalidated and made again. The textures the
    // filmstrip holds are those of the new graph: none of them reads as
    // unused, and a trim to a zero budget frees none the frame draws. The
    // software scene graph cannot be invalidated and made again, so the case
    // runs in a child process on the platform QRhi through
    // QQuickRenderControl (Metal on macOS): no window is created.
    void filmstripTexturesSurviveASceneGraphInvalidation() {
        if (qEnvironmentVariableIsSet("NT_TRACKSUI_OFFSCREEN_SUITE")) {
            QSKIP("Platform QRhi coverage runs separately as tst_tracksui_scenegraph (window label)");
        }
        if (!qEnvironmentVariableIsSet("NT_TRACKSUI_RHI")) {
            QProcess child;
            QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
            env.remove(QStringLiteral("QT_QPA_PLATFORM"));
            env.remove(QStringLiteral("QT_QUICK_BACKEND"));
            env.insert(QStringLiteral("NT_TRACKSUI_RHI"), QStringLiteral("1"));
            child.setProcessEnvironment(env);
            child.setProcessChannelMode(QProcess::MergedChannels);
            child.start(QCoreApplication::applicationFilePath(),
                        {QStringLiteral("filmstripTexturesSurviveASceneGraphInvalidation")});
            QVERIFY(child.waitForFinished(120000));
            const QByteArray out = child.readAll();
            // A host with no platform QRhi (a CI runner with no display).
            if (out.contains("SKIP   : TestTracksUi::filmstripTexturesSurviveASceneGraphInvalidation()") ||
                (child.exitCode() != 0 && out.contains("platform plugin")))
                QSKIP(qPrintable(QStringLiteral("no platform QRhi for the render control:\n") + QString::fromUtf8(out)));
            QVERIFY2(child.exitStatus() == QProcess::NormalExit && child.exitCode() == 0, out.constData());
            QVERIFY2(out.contains("PASS   : TestTracksUi::filmstripTexturesSurviveASceneGraphInvalidation()"),
                     out.constData());
            return;
        }
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        const QSize size(400, 60);
        QQuickRenderControl control;
        QQuickWindow window(&control);
        window.resize(size);
#ifdef Q_OS_LINUX
        nt::hw::prepareWindow(&window);  // a Vulkan scene graph needs an instance on the window
#endif
        auto* strip = new FilmstripItem(window.contentItem());
        strip->setSize(QSizeF(size));
        strip->setClipWidthPx(size.width());
        strip->setInPointMs(0);
        strip->setOutPointMs(4000);
        strip->setSource(QStringLiteral(NT_FIXTURES_DIR "/media/numbered-a-1080p30.mp4"));
        // The render target lives in the render control's QRhi: made after
        // each initialize, gone before each invalidate.
        struct Target {
            std::unique_ptr<QRhiTexture> texture;
            std::unique_ptr<QRhiRenderBuffer> depthStencil;
            std::unique_ptr<QRhiTextureRenderTarget> rt;
            std::unique_ptr<QRhiRenderPassDescriptor> rp;
            void reset() {
                rt.reset();
                rp.reset();
                depthStencil.reset();
                texture.reset();
            }
        } target;
        const auto start = [&]() -> bool {
            if (!control.initialize()) return false;
            QRhi* rhi = control.rhi();
            target.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, size, 1, QRhiTexture::RenderTarget));
            target.depthStencil.reset(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
            if (!target.texture->create() || !target.depthStencil->create()) return false;
            QRhiTextureRenderTargetDescription desc{QRhiColorAttachment(target.texture.get())};
            desc.setDepthStencilBuffer(target.depthStencil.get());
            target.rt.reset(rhi->newTextureRenderTarget(desc));
            target.rp.reset(target.rt->newCompatibleRenderPassDescriptor());
            target.rt->setRenderPassDescriptor(target.rp.get());
            if (!target.rt->create()) return false;
            window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target.rt.get()));
            return true;
        };
        const auto render = [&]() {
            QCoreApplication::processEvents();
            control.polishItems();
            control.beginFrame();
            control.sync();
            control.render();
            control.endFrame();
        };
        if (!start()) QSKIP("no QRhi for the render control");
        QTRY_VERIFY_WITH_TIMEOUT(strip->loaded(), 30000);
        render();
        render();
        FilmstripTextureStats st = filmstripTextureStats(&window);
        QCOMPARE(st.textures, 1);
        QCOMPARE(st.unused, 0);

        QSignalSpy invalidated(&window, &QQuickWindow::sceneGraphInvalidated);
        window.setRenderTarget(QQuickRenderTarget());
        target.reset();
        control.invalidate();
        QCOMPARE(invalidated.count(), 1);
        QCOMPARE(filmstripTextureStats(&window).textures, 0);
        QVERIFY2(start(), "no QRhi for the render control after the invalidation");
        render();
        render();
        st = filmstripTextureStats(&window);
        QCOMPARE(st.textures, 1);
        QCOMPARE(st.unused, 0);
        // With no budget for unused textures the trim keeps the drawn one.
        setFilmstripTextureBudget(&window, 0);
        strip->setOutPointMs(3990);  // a repaint with the same texture
        render();
        render();
        st = filmstripTextureStats(&window);
        QCOMPARE(st.textures, 1);
        QCOMPARE(st.unused, 0);
        QCOMPARE(strip->drawnCells(), strip->cellCount());
        // native-rules #2: naked delete of an item that has a parent item
        delete strip;
        render();
        window.setRenderTarget(QQuickRenderTarget());
        target.reset();
        control.invalidate();
    }

#ifdef Q_OS_UNIX
    void replacementDecodesWhileOldFileReadIsAbandoned() {
        auto& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(0);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QVERIFY(QTest::qWaitFor([]() { return outstandingLocalIoForTesting() == 0; }, 3000));
        const QString path = dir.filePath("sound.wav");
        const QString replacement = dir.filePath("replacement.wav");
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/tone-440-48k-mono.wav"), path));
        QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/clicks-48k.wav"), replacement));
        // Stall only the read of the original, already opened inode.
        StalledLocalIo stall({path}, "read", true);
        const auto cleanup = qScopeGuard([&]() {
            stall.release();
            cache.setOpenTimeoutMs(-1);
            cache.clear();
            QVERIFY(QTest::qWaitFor([]() { return outstandingLocalIoForTesting() == 0; }, 3000));
        });
        auto subscriber = std::make_unique<QObject>();
        QVERIFY(!cache.peaks(path, subscriber.get()));
        QVERIFY(QTest::qWaitFor([&]() { return stall.entered() == 1; }, 2000));
        {
            std::jthread releaseOnTimeout([&stall](std::stop_token stop) {
                const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1500);
                while (!stop.stop_requested() && std::chrono::steady_clock::now() < deadline) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(5));
                }
                if (!stop.stop_requested()) {
                    stall.release();
                }
            });
            subscriber.reset();
            cache.waitForIdle();
            releaseOnTimeout.request_stop();
        }
        QCoreApplication::processEvents();
        QCOMPARE(cache.pendingCount(), 0);
        QCOMPARE(outstandingLocalIoForTesting(), 1);
        // Rename over the path while the old helper still owns the old inode.
        QCOMPARE(std::rename(QFile::encodeName(replacement).constData(), QFile::encodeName(path).constData()), 0);
        QObject replacementSubscriber;
        QVERIFY(!cache.peaks(path, &replacementSubscriber));
        QVERIFY2(QTest::qWaitFor([&]() { return cache.peaks(path, &replacementSubscriber) != nullptr; }, 2000),
                 "replacement media was blocked by an abandoned read of the old file version");
        QCOMPARE(cache.peaks(path, &replacementSubscriber)->durationMs, 20000.0);
        cache.waitForIdle();
        QCOMPARE(outstandingLocalIoForTesting(), 1);
        QCOMPARE(stall.entered(), 1);
    }

    void m2bF5AbandonedHelpersBounded_data() {
        QTest::addColumn<QByteArray>("operation");
        QTest::newRow("open") << QByteArray("open");
        QTest::newRow("read") << QByteArray("read");
    }

    void m2bF5AbandonedHelpersBounded() {
        QFETCH(QByteArray, operation);
        constexpr int helperCap = 8;
        auto& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(0);
        const auto restoreTimeout = qScopeGuard([&cache]() { cache.setOpenTimeoutMs(-1); });
        QVERIFY(QTest::qWaitFor([]() { return outstandingLocalIoForTesting() == 0; }, 3000));
        QTest::qWait(1);  // Initialize Qt's event dispatcher before counting descriptors.
#ifdef Q_OS_LINUX
        const auto descriptorCount = []() {
            return QDir(QStringLiteral("/proc/self/fd")).entryList(QDir::AllEntries | QDir::NoDotAndDotDot).size();
        };
        const auto baselineDescriptors = descriptorCount();
        QVERIFY(baselineDescriptors > 0);
#endif
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString fixture = QStringLiteral(NT_FIXTURES_DIR "/media/tone-440-48k-mono.wav");
        QStringList paths;
        for (int i = 0; i < helperCap + 4; ++i) {
            paths.append(dir.filePath(QStringLiteral("stalled-%1.wav").arg(i)));
            QVERIFY(QFile::copy(fixture, paths.last()));
        }
        const QString normal = dir.filePath("normal.wav");
        QVERIFY(QFile::copy(fixture, normal));
        StalledLocalIo stall(paths, operation);
        const auto cleanup = qScopeGuard([&]() {
            stall.release();
            cache.clear();
            QVERIFY2(QTest::qWaitFor([]() { return outstandingLocalIoForTesting() == 0; }, 3000),
                     "helpers did not exit during cleanup");
        });
        const auto abandon = [&](std::unique_ptr<QObject>& subscriber) {
            std::jthread releaseOnTimeout([&stall](std::stop_token stop) {
                const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1500);
                while (!stop.stop_requested() && std::chrono::steady_clock::now() < deadline) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(5));
                }
                if (!stop.stop_requested()) {
                    stall.release();
                }
            });
            subscriber.reset();
            QElapsedTimer timer;
            timer.start();
            cache.waitForIdle();
            const auto elapsed = timer.elapsed();
            releaseOnTimeout.request_stop();
            QCoreApplication::processEvents();
            return elapsed < 1500;
        };
        for (int round = 0; round < 6; ++round) {
            // Fast failures are cached for 30 s. Every round must start a job.
            cache.clear();
            auto subscriber = std::make_unique<QObject>();
            const int before = cache.decodeCount();
            const int entries = stall.entered();
            QVERIFY(!cache.peaks(paths.first(), subscriber.get()));
            QCOMPARE(cache.decodeCount(), before + 1);
            const bool reachedOrFailed = QTest::qWaitFor([&]() {
                return stall.entered() > entries || cache.pendingCount() == 0;
            }, 2000);
            if (!reachedOrFailed) {
                stall.release();
            }
            QVERIFY2(reachedOrFailed, "repeated request neither reached the hook nor failed fast");
            QVERIFY2(abandon(subscriber), "abandonment blocked the decode worker");
        }
        QCOMPARE(outstandingLocalIoForTesting(), 1);
        QCOMPARE(stall.entered(), 1);

        QObject normalSubscriber;
        QVERIFY(!cache.peaks(normal, &normalSubscriber));
        const bool normalCompleted = QTest::qWaitFor([&]() {
            return cache.peaks(normal, &normalSubscriber) != nullptr;
        }, 1500);
        if (!normalCompleted) {
            stall.release();
        }
        QVERIFY2(normalCompleted, "an abandoned helper blocked normal decoding");

        for (qsizetype i = 1; i < paths.size(); ++i) {
            auto subscriber = std::make_unique<QObject>();
            const int before = cache.decodeCount();
            const int entries = stall.entered();
            QVERIFY(!cache.peaks(paths[i], subscriber.get()));
            QCOMPARE(cache.decodeCount(), before + 1);
            const bool reachedOrFailed = QTest::qWaitFor([&]() {
                return stall.entered() > entries || cache.pendingCount() == 0;
            }, 2000);
            if (!reachedOrFailed) {
                stall.release();
            }
            QVERIFY2(reachedOrFailed, "distinct request neither reached the hook nor failed fast");
            QVERIFY2(abandon(subscriber), "saturated helpers blocked the decode worker");
            QCOMPARE(outstandingLocalIoForTesting(), std::min(helperCap, static_cast<int>(i) + 1));
        }
        QCOMPARE(stall.entered(), helperCap);
        // At capacity even an unstalled local file must fail without waiting.
        QVERIFY(!cache.peaks(fixture, &normalSubscriber));
        const bool saturatedCompleted = QTest::qWaitFor([&cache]() { return cache.pendingCount() == 0; }, 1500);
        stall.release();
        QVERIFY2(saturatedCompleted, "admission at capacity blocked a decode worker");
        QVERIFY(!cache.peaks(fixture, &normalSubscriber));
        QVERIFY(QTest::qWaitFor([]() { return outstandingLocalIoForTesting() == 0; }, 3000));
        cache.waitForIdle();
#ifdef Q_OS_LINUX
        QVERIFY2(QTest::qWaitFor([&]() { return descriptorCount() <= baselineDescriptors; }, 3000),
                 "abandoned helpers leaked file descriptors");
#endif
        cache.clear();
        QVERIFY(!cache.peaks(fixture, &normalSubscriber));
        QVERIFY2(QTest::qWaitFor([&]() { return cache.peaks(fixture, &normalSubscriber) != nullptr; }, 1500),
                 "the decode pool did not recover after helper reclamation");
    }

    void m2bF5RegularStallStops_data() {
        QTest::addColumn<QString>("kind");
        QTest::addColumn<QByteArray>("operation");
        QTest::addColumn<bool>("abandon");
        for (const auto& kind : {QStringLiteral("peaks"), QStringLiteral("video"), QStringLiteral("image")}) {
            for (const auto& operation : {QByteArray("open"), QByteArray("fstat"), QByteArray("read"), QByteArray("lseek")}) {
                if (kind != u"video" && operation == "lseek") continue;
                for (bool abandon : {true, false}) {
                    if (operation == "lseek" && !abandon) continue;
                    const QByteArray name = kind.toUtf8() + '-' + operation + (abandon ? "-abandoned" : "-timeout");
                    QTest::newRow(name.constData()) << kind << operation << abandon;
                }
            }
        }
    }

    void m2bF5RegularStallStops() {
        QFETCH(QString, kind);
        QFETCH(QByteArray, operation);
        QFETCH(bool, abandon);
        auto& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(abandon ? 0 : 500);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString path = dir.filePath(kind == u"image" ? "stalled.png" : kind == u"peaks" ? "stalled.wav" : "stalled.mp4");
        if (kind == u"image") {
            QImage image(64, 32, QImage::Format_RGB32);
            image.fill(Qt::blue);
            QVERIFY(image.save(path));
        } else {
            // The small video can now decode without leaving AVIO's buffer.
            // Use a larger file to exercise cancellation of a real lseek.
            const QString fixture = kind == u"peaks" ? "tone-440-48k-mono.wav"
                                    : operation == "lseek" ? "numbered-a-1080p30.mp4" : "seek-360p30.mp4";
            QVERIFY(QFile::copy(QStringLiteral(NT_FIXTURES_DIR "/media/") + fixture, path));
        }
        StalledLocalIo stall({path}, operation);
        const auto cleanup = qScopeGuard([&]() {
            stall.release();
            cache.setOpenTimeoutMs(-1);
            cache.clear();
        });
        auto subscriber = std::make_unique<QObject>();
        if (kind == u"peaks") {
            QVERIFY(!cache.peaks(path, subscriber.get()));
        } else {
            QVERIFY(!cache.thumbnails(path, kind, subscriber.get()));
        }
        QVERIFY2(QTest::qWaitFor([&]() { return stall.entered() > 0; }, 2000), "regular-file syscall hook was not reached");
        if (abandon) {
            QElapsedTimer timer;
            timer.start();
            std::jthread releaseOnTimeout([&stall](std::stop_token stop) {
                const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1500);
                while (!stop.stop_requested() && std::chrono::steady_clock::now() < deadline) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(5));
                }
                if (!stop.stop_requested()) stall.release();
            });
            subscriber.reset();
            cache.waitForIdle();
            const qint64 elapsed = timer.elapsed();
            releaseOnTimeout.request_stop();
            stall.release();
            QCoreApplication::processEvents();
            QVERIFY2(elapsed < 1500, qPrintable(QStringLiteral("M2b F5: abandoned regular %1 %2 took %3 ms")
                                                 .arg(kind, QString::fromLatin1(operation)).arg(elapsed)));
        } else {
            const bool finished = QTest::qWaitFor([&]() { return cache.pendingCount() == 0; }, 3000);
            stall.release();
            QVERIFY2(finished, "M2b F5: regular-file syscall exceeded the 3 s deadline bound");
        }
        QCOMPARE(cache.pendingCount(), 0);
    }

    void m2bF5RegularStallsDoNotExhaustPool_data() {
        QTest::addColumn<QByteArray>("operation");
        QTest::newRow("open") << QByteArray("open");
        QTest::newRow("read") << QByteArray("read");
    }

    void m2bF5RegularStallsDoNotExhaustPool() {
        QFETCH(QByteArray, operation);
        auto& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(0);
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString fixture = QStringLiteral(NT_FIXTURES_DIR "/media/tone-440-48k-mono.wav");
        const QString first = dir.filePath("first.wav"), second = dir.filePath("second.wav");
        QVERIFY(QFile::copy(fixture, first));
        QVERIFY(QFile::copy(fixture, second));
        StalledLocalIo stall({first, second}, operation);
        const auto cleanup = qScopeGuard([&]() {
            stall.release();
            cache.setOpenTimeoutMs(-1);
            cache.clear();
        });
        auto a = std::make_unique<QObject>();
        auto b = std::make_unique<QObject>();
        QVERIFY(!cache.peaks(first, a.get()));
        QVERIFY(!cache.peaks(second, b.get()));
        QVERIFY2(QTest::qWaitFor([&]() { return stall.entered() == 2; }, 2000), "two regular-file jobs did not stall");
        a.reset();
        b.reset();
        QObject third;
        QVERIFY(!cache.peaks(fixture, &third));
        const bool completed = QTest::qWaitFor([&]() { return cache.peaks(fixture, &third) != nullptr; }, 1500);
        stall.release();
        QVERIFY2(completed, "M2b F5: two abandoned regular-file jobs exhausted the decode pool");
    }

    void m2bF5RegularImageStillDecodes() {
        QTemporaryDir dir;
        // No extension: the device must still allow content-based probing.
        const QString path = dir.filePath("picture");
        QImage image(640, 320, QImage::Format_RGB32);
        image.fill(QColor(42, 84, 126));
        QVERIFY(image.save(path, "PNG"));
        const auto thumbs = loadImageThumbnail(path, 160, nullptr, 500);
        QCOMPARE(thumbs.size(), size_t(1));
        QCOMPARE(thumbs[0].image.size(), QSize(160, 80));
        QCOMPARE(thumbs[0].image.pixelColor(80, 40), image.pixelColor(320, 160));
    }

    void m2bF5NoWriterTimesOut_data() {
        QTest::addColumn<QString>("kind");
        QTest::newRow("peaks") << QStringLiteral("peaks");
        QTest::newRow("video") << QStringLiteral("video");
    }

    void m2bF5NoWriterTimesOut() {
        QFETCH(QString, kind);
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(500);
        const auto restoreTimeout = qScopeGuard([&cache]() { cache.setOpenTimeoutMs(-1); });
        QTemporaryDir dir;
        const QByteArray path = QFile::encodeName(dir.filePath(kind == u"peaks" ? "stalled.wav" : "stalled.mp4"));
        QCOMPARE(::mkfifo(path.constData(), 0600), 0);
        StalledFifo writer(path, false);
        QObject subscriber;
        if (kind == u"peaks") {
            QVERIFY(!cache.peaks(QFile::decodeName(path), &subscriber));
        } else {
            QVERIFY(!cache.thumbnails(QFile::decodeName(path), kind, &subscriber));
        }
        const bool finished = QTest::qWaitFor([&cache]() { return cache.pendingCount() == 0; }, 3000);
        writer.release();
        cache.waitForIdle();
        QCoreApplication::processEvents();
        QVERIFY2(finished, "M2b F5: no-writer FIFO exceeded the 3 s bound");
        QCOMPARE(cache.pendingCount(), 0);
    }

    void m2bF5SilentReadStops_data() {
        QTest::addColumn<QString>("kind");
        QTest::addColumn<bool>("abandon");
        for (const auto& kind : {QStringLiteral("peaks"), QStringLiteral("video"), QStringLiteral("image")}) {
            QTest::newRow(qPrintable(kind + "-abandoned")) << kind << true;
            QTest::newRow(qPrintable(kind + "-timeout")) << kind << false;
        }
    }

    void m2bF5SilentReadStops() {
        QFETCH(QString, kind);
        QFETCH(bool, abandon);
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        cache.setOpenTimeoutMs(abandon ? 0 : 500);
        const auto restoreTimeout = qScopeGuard([&cache]() { cache.setOpenTimeoutMs(-1); });
        QTemporaryDir dir;
        const QString suffix = kind == u"image" ? ".png" : kind == u"peaks" ? ".wav" : ".mp4";
        const QByteArray path = QFile::encodeName(dir.filePath("silent" + suffix));
        QCOMPARE(::mkfifo(path.constData(), 0600), 0);
        // PNG signature, IHDR length/type and a partial width, then no bytes.
        const QByteArray partialPng = kind == u"image" ? QByteArray::fromHex("89504e470d0a1a0a0000000d494844520000") : QByteArray();
        StalledFifo writer(path, true, partialPng);
        auto subscriber = std::make_unique<QObject>();
        if (kind == u"peaks") {
            QVERIFY(!cache.peaks(QFile::decodeName(path), subscriber.get()));
        } else {
            QVERIFY(!cache.thumbnails(QFile::decodeName(path), kind, subscriber.get()));
        }
        QVERIFY(QTest::qWaitFor([&writer]() { return writer.connected.load() && writer.sent.load(); }, 2000));
        QTest::qWait(100);  // let the worker enter the stalled read
        if (abandon) {
            QElapsedTimer timer;
            timer.start();
            std::jthread releaseOnTimeout([&writer](std::stop_token stop) {
                const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(1500);
                while (!stop.stop_requested() && std::chrono::steady_clock::now() < deadline) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(5));
                }
                if (!stop.stop_requested()) writer.release();
            });
            subscriber.reset();
            cache.waitForIdle();
            const qint64 elapsed = timer.elapsed();
            releaseOnTimeout.request_stop();
            QVERIFY2(elapsed < 1500, qPrintable(QStringLiteral("M2b F5: abandoned %1 read took %2 ms").arg(kind).arg(elapsed)));
        } else {
            const bool finished = QTest::qWaitFor([&cache]() { return cache.pendingCount() == 0; }, 3000);
            writer.release();
            cache.waitForIdle();
            QCoreApplication::processEvents();
            QVERIFY2(finished, "M2b F5: silent FIFO exceeded the 3 s bound");
        }
        QCOMPARE(cache.pendingCount(), 0);
    }
#endif

#ifdef Q_OS_UNIX
    // m2b F5: an open that stalls (a pipe fed a few bytes at a time) stops
    // when nobody waits for it, and gives up after the open timeout when
    // somebody does.
    void stalledOpensStopAndTimeOut() {
        MediaPreviewCache& cache = MediaPreviewCache::instance();
        cache.clear();
        ::signal(SIGPIPE, SIG_IGN);
        QTemporaryDir dir;
        // A writer that opens the pipe once a reader does, then trickles
        // bytes until told to stop (at most 8 s).
        struct Trickle {
            std::atomic<bool> stop{false};
            std::atomic<bool> connected{false};
            std::thread thread;
            explicit Trickle(const QByteArray& path) {
                thread = std::thread([this, path]() {
                    QElapsedTimer t;
                    t.start();
                    int fd = -1;
                    while (fd < 0 && !stop && t.elapsed() < 8000) {
                        fd = ::open(path.constData(), O_WRONLY | O_NONBLOCK);
                        if (fd < 0) std::this_thread::sleep_for(std::chrono::milliseconds(5));
                    }
                    if (fd < 0) return;
                    connected = true;
                    const char bytes[16] = {0x12, 0x34, 0x56, 0x78, 0x1, 0x2, 0x3, 0x4, 0x5, 0x6, 0x7, 0x8, 0x9, 0xa, 0xb, 0xc};
                    while (!stop && t.elapsed() < 8000) {
                        if (::write(fd, bytes, sizeof bytes) < 0 && errno == EPIPE) break;
                        std::this_thread::sleep_for(std::chrono::milliseconds(20));
                    }
                    ::close(fd);
                });
            }
            ~Trickle() {
                stop = true;
                thread.join();
            }
        };
        const auto pipeAt = [&](const QString& name) {
            const QByteArray path = QFile::encodeName(dir.filePath(name));
            if (::mkfifo(path.constData(), 0600) != 0) qFatal("mkfifo failed");
            return path;
        };

        // Abandoned: the open stops at its next read.
        {
            const QByteArray path = pipeAt("abandoned.mp4");
            Trickle writer(path);
            auto subscriber = std::make_unique<QObject>();
            QVERIFY(!cache.thumbnails(QFile::decodeName(path), QStringLiteral("video"), subscriber.get()));
            QTRY_VERIFY_WITH_TIMEOUT(writer.connected.load(), 5000);
            QTest::qWait(200);  // inside the probe
            QElapsedTimer timer;
            timer.start();
            subscriber.reset();
            cache.waitForIdle();
            QVERIFY2(timer.elapsed() < 1500, qPrintable(QString::number(timer.elapsed())));
            QCOMPARE(cache.pendingCount(), 0);
        }
        // Waited for, but stalled: the open gives up after the timeout.
        {
            cache.setOpenTimeoutMs(500);
            const QByteArray path = pipeAt("stalled.wav");
            Trickle writer(path);
            QObject subscriber;
            QVERIFY(!cache.peaks(QFile::decodeName(path), &subscriber));
            QElapsedTimer timer;
            timer.start();
            QTRY_COMPARE_WITH_TIMEOUT(cache.pendingCount(), 0, 6000);
            QVERIFY2(timer.elapsed() < 3000, qPrintable(QString::number(timer.elapsed())));
            cache.setOpenTimeoutMs(-1);
        }
        cache.clear();
    }

#endif

    // m4 F7: an audio clip known only by its audioPath, whose probe fails or
    // is still pending, is capped at its out-point as an asset clip is.
    void audioPathOnlyClipsHaveTheFallbackCap() {
        QJsonObject json = makeTimelineJson({4, 0});
        QJsonArray clips;
        clips.append(QJsonObject{{"id", "sound"}, {"trackId", "track-3"}, {"name", "sound"}, {"startMs", 0},
                                 {"durationMs", 1000}, {"inPointMs", 0}, {"outPointMs", 1000},
                                 {"mediaType", "audio"}, {"audioPath", "/nonexistent/nodetool/sound.wav"},
                                 {"sourceType", "imported"}, {"status", "generated"}});
        json.insert("clips", clips);
        json.insert("durationMs", 20000);
        loadJson(json, {4, 0});
        seed(10, 0);
        auto* g = controller();
        g->setSnapEnabled(false);
        QCOMPARE(g->sourceCapMs("sound"), 1000.0);
        drag(clipPoint("sound", 96), clipPoint("sound", 96) + QPoint(200, 0), 10);
        QCOMPARE(clipJson("sound").value("durationMs").toDouble(), 1000.0);
        QCOMPARE(clipJson("sound").value("outPointMs").toDouble(), 1000.0);
    }

    // D19: moving a clip past a neighbor emits StackingIndexRole on the
    // neighbor row while the neighbor's schema::TimelineClip box keeps its address.
    void restackingEmitsStackingIndexWithSameNeighborBoxAddress() {
        TimelineModel doc;
        doc.setTimeline(makeTimeline({1, 2}));
        TimelineViewState state;
        state.setViewportWidthPx(100000);
        state.flush();
        LaneClipModel lane;
        lane.setReuseDelegates(true);
        lane.setTimeline(&doc);
        lane.setTrackId(QStringLiteral("track-0"));
        lane.setViewState(&state);
        QCOMPARE(lane.count(), 2);

        const auto* neighborBefore = doc.findSchemaClip(QStringLiteral("c-0-1"));
        QVERIFY(neighborBefore != nullptr);
        QSignalSpy dataChanged(&lane, &QAbstractItemModel::dataChanged);

        // Move c-0-0 past c-0-1 so c-0-1 restacks from index 1 to index 0 without editing c-0-1.
        QVERIFY(doc.moveClip(QStringLiteral("c-0-0"), 50000.0));
        QCOMPARE(doc.findSchemaClip(QStringLiteral("c-0-1")), neighborBefore);

        bool neighborNotifiedStacking = false;
        for (const auto& call : dataChanged) {
            const int first = call.at(0).value<QModelIndex>().row();
            const int last = call.at(1).value<QModelIndex>().row();
            const auto roles = call.at(2).value<QList<int>>();
            for (int r = first; r <= last; ++r) {
                if (lane.data(lane.index(r), LaneClipModel::ClipIdRole).toString() == QStringLiteral("c-0-1")) {
                    if (roles.isEmpty() || roles.contains(LaneClipModel::StackingIndexRole)) {
                        neighborNotifiedStacking = true;
                    }
                }
            }
        }
        QVERIFY(neighborNotifiedStacking);
    }

    // Step 2.8: hot clip edits execute natively on the typed tree (zero JSON
    // adapter calls) and match the legacy JSON implementation byte-for-byte.
    void hotClipEditsMatchLegacyJsonWithZeroAdapterCalls() {
        QJsonArray tracks{
            QJsonObject{{"id", "v1"}, {"name", "V1"}, {"type", "video"}, {"index", 0}},
            QJsonObject{{"id", "v2"}, {"name", "V2"}, {"type", "video"}, {"index", 1}},
            QJsonObject{{"id", "a1"}, {"name", "A1"}, {"type", "audio"}, {"index", 2}},
            QJsonObject{{"id", "vLocked"}, {"name", "Locked"}, {"type", "video"}, {"index", 3}, {"locked", true}},
        };
        QJsonArray clips{
            QJsonObject{{"id", "c1"}, {"trackId", "v1"}, {"name", "c1"}, {"mediaType", "video"},
                        {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                        {"startMs", 1000.0}, {"durationMs", 2000.0}, {"inPointMs", 200.0}, {"outPointMs", 2200.0},
                        {"linkId", "link-1"}},
            QJsonObject{{"id", "c1a"}, {"trackId", "a1"}, {"name", "c1a"}, {"mediaType", "audio"},
                        {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                        {"startMs", 1000.0}, {"durationMs", 2000.0}, {"inPointMs", 200.0}, {"outPointMs", 2200.0},
                        {"linkId", "link-1"}},
            QJsonObject{{"id", "c2"}, {"trackId", "v2"}, {"name", "c2"}, {"mediaType", "video"},
                        {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                        {"startMs", 4000.0}, {"durationMs", 1500.0}, {"inPointMs", 0.0}, {"outPointMs", 1500.0}},
            QJsonObject{{"id", "cLocked"}, {"trackId", "vLocked"}, {"name", "cLocked"}, {"mediaType", "video"},
                        {"sourceType", "imported"}, {"status", "generated"}, {"versions", QJsonArray{}},
                        {"startMs", 500.0}, {"durationMs", 1000.0}},
        };
        const QJsonObject raw{
            {"id", "hot-test"}, {"name", "Hot"}, {"fps", 30.0}, {"width", 1920}, {"height", 1080},
            {"tracks", tracks}, {"clips", clips}, {"markers", QJsonArray{}},
        };
        const QList<QPair<QString, QJsonObject>> cases{
            {QStringLiteral("moveClip"), {{"clipId", "c1"}, {"deltaMs", 250.0}, {"toTrackId", "v2"}}},
            {QStringLiteral("moveSelectedClips"), {{"clipId", "c1"}, {"clipIds", QJsonArray{"c1", "c2"}}, {"deltaMs", -300.0}}},
            {QStringLiteral("nudge"), {{"clipId", "c2"}, {"clipIds", QJsonArray{"c2"}}, {"frames", 3.0}}},
            {QStringLiteral("trimClipStart"), {{"clipId", "c1"}, {"deltaMs", 150.0}}},
            {QStringLiteral("trimClipEnd"), {{"clipId", "c1"}, {"deltaMs", -200.0}, {"maxSourceDurationMs", 5000.0}}},
            {QStringLiteral("moveClip"), {{"clipId", "cLocked"}, {"deltaMs", 100.0}}},
        };
        const auto parsed = nt::parseTimeline(raw);
        QVERIFY(parsed.timeline);
        for (const auto& [name, payload] : cases) {
            const auto edit = nt::app::findEdit(name);
            QVERIFY2(edit && edit.isTyped(), qPrintable(name));
            TimelineModel doc;
            doc.setTimeline(*parsed.timeline);
            const QJsonObject beforeRaw = doc.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
            doc.applyEdit(name, payload);
            const QJsonObject expectedRaw = edit(beforeRaw, payload);
            QCOMPARE(doc.documentObject(), expectedRaw);  // json-boundary: whole-document JSON equals the expected JSON
        }
    }

};

int main(int argc, char** argv) {
    if (qEnvironmentVariableIsSet("NT_TRACKSUI_RHI")) {
        // The child of a render-control case: the platform QRhi, never a
        // window, never the foreground (as main.cpp does for --screenshot).
        qputenv("QT_MAC_DISABLE_FOREGROUND_APPLICATION_TRANSFORM", "1");
        qputenv("QT_MAC_SET_RAISE_PROCESS", "0");
    } else {
        // No window may appear on screen: force the offscreen platform and the
        // software scene graph even when the test runs outside ctest.
        qputenv("QT_QPA_PLATFORM", "offscreen");
        qputenv("QT_QUICK_BACKEND", "software");
    }
    QGuiApplication app(argc, argv);
    MediaPreviewCache::instance().setThumbnailCacheDirectoryForTesting({});
    TestTracksUi test;
    return QTest::qExec(&test, argc, argv);
}

#include "tst_tracksui.moc"
