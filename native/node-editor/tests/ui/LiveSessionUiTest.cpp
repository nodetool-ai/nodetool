// WP20 Editor UI integration tests (realtime design 9.1, 14.2, 19 Q1/Q4/Q10):
// 1. Live picture window (QWindow inside QWidget::createWindowContainer) +
//    transport/status sidebar positioned BESIDE (never overlapping) the picture.
// 2. Open/close lifecycle without leaks; detachSurface() called strictly before
//    QWindow/widget destruction.
// 3. No-key mixed fixture (shared scalar driving both audio gain and shader
//    amount with a delayed batch image source): scalar edits route via setParam
//    while batch is pending, delayed image arrives without restarting transport.
// 4. Play, pause, reset controls and plan swap state preservation (audio
//    analysis left disconnected).
// 5. Negative/inverted checks proving invalid graphs/params/open failures fail.
#include "graph/WorkflowGraphModel.h"
#include "interfaces/LiveSessionState.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"
#include "ui/EditorWindow.h"
#include "ui/LivePicturePanel.h"

#include <QApplication>
#include <QColor>
#include <QDockWidget>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPlatformSurfaceEvent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWidget>
#include <QSignalSpy>
#include <QWindow>
#include <QtTest>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <limits>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace nodetool;
using namespace nodetool::node_editor;

namespace {

QQuickItem *namedItem(QQuickItem *root, const QString &name) {
    if (!root) {
        return nullptr;
    }
    if (root->objectName() == name) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = namedItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}

void clickQuickItem(QQuickWidget *widget, QQuickItem *item) {
    QVERIFY(widget);
    QVERIFY(item);
    QTRY_VERIFY(item->isVisible() && item->width() > 0 && item->height() > 0);
    const QPoint pos = item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint();
    QTest::mouseClick(widget->quickWindow(), Qt::LeftButton, Qt::NoModifier, pos);
    QCoreApplication::processEvents();
}

// Tracks live session instances and event ordering across open/close cycles.
struct FakeSessionTracker {
    std::atomic<int> liveInstances{0};
    std::atomic<int> totalOpened{0};
    std::atomic<int> totalDestroyed{0};
    std::atomic<int> detachCalls{0};
    std::atomic<int> playCalls{0};
    std::atomic<int> pauseCalls{0};
    std::atomic<int> resetCalls{0};
    std::atomic<int> updateCalls{0};
    std::atomic<int> setParamCalls{0};
    std::atomic<int> resizeCalls{0};
    bool failNextOpen = false;
    bool startBatchPending = true;

    std::mutex mutex;
    LiveSessionOpenOptions lastOpenOptions;
    std::vector<std::string> eventLog;
    std::vector<std::tuple<std::string, std::string, std::string>> paramWrites;
    double sharedScalar = 0.5;
    double audioGain = 0.5;
    double shaderAmount = 0.5;
    bool batchImageArrived = false;
    std::uint64_t slotVersion = 0;

    void record(const std::string &event) {
        std::lock_guard lock(mutex);
        eventLog.push_back(event);
    }
};

// Deterministic fake LiveSessionHandle for UI/editor lifecycle & mixed-fixture tests.
class FakeLiveSession final : public LiveSessionHandle {
public:
    FakeLiveSession(std::shared_ptr<FakeSessionTracker> tracker, LiveSessionOpenOptions options)
        : tracker_(std::move(tracker)), options_(std::move(options)) {
        tracker_->liveInstances.fetch_add(1);
        tracker_->totalOpened.fetch_add(1);
        stats_.playing = options_.startPlaying;
        stats_.surfaceAttached = options_.surface.valid();
        stats_.audioDeviceRunning = options_.startPlaying;
        stats_.batchRunsInFlight = tracker_->startBatchPending ? 1 : 0;
        stats_.batchRunsStarted = tracker_->startBatchPending ? 1 : 0;
        stats_.framesRendered = 12;
        stats_.quanta = 64;
        stats_.streamFrame = std::uint64_t{64} * std::uint64_t{128};
        {
            std::lock_guard lock(tracker_->mutex);
            tracker_->lastOpenOptions = options_;
        }
        tracker_->record("open");
    }

    FakeLiveSession(const FakeLiveSession &) = delete;
    FakeLiveSession &operator=(const FakeLiveSession &) = delete;
    FakeLiveSession(FakeLiveSession &&) = delete;
    FakeLiveSession &operator=(FakeLiveSession &&) = delete;

    ~FakeLiveSession() override {
        try {
            tracker_->record("destroy");
        } catch (...) {
            qWarning("FakeLiveSession::~FakeLiveSession caught exception");
        }
        tracker_->liveInstances.fetch_sub(1);
        tracker_->totalDestroyed.fetch_add(1);
    }

    void update(std::string graphJson) override {
        tracker_->updateCalls.fetch_add(1);
        tracker_->record("update");
        const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(graphJson));
        const auto nodes = doc.object().value(QStringLiteral("nodes")).toArray();

        LiveCompileReportSnapshot report;
        report.revision = ++stats_.planRevision;
        report.ok = true;
        if (stats_.planRevision > 1) {
            ++stats_.planSwaps;
            // Unchanged live nodes preserve state across swaps.
            stats_.linkedStates = 2;
            stats_.stateBlocks = 2;
        } else {
            stats_.stateBlocks = 2;
        }
        stats_.publishedPlans = stats_.planRevision;

        for (const auto &v : nodes) {
            const auto node = v.toObject();
            const QString id = node.value(QStringLiteral("id")).toString();
            const QString type = node.value(QStringLiteral("type")).toString();
            if (type.startsWith(QLatin1String("nodetool.image.")) || type == QLatin1String("lib.image.draw.LinearGradient")) {
                report.stoppedNodes.push_back({id.toStdString(), "no_live_descriptor", "Runs in batch region"});
                report.batchRegionIds.push_back("batch-0");
            } else {
                report.liveNodeIds.push_back(id.toStdString());
            }
            if (id == QLatin1String("ctrl")) {
                const double val = node.value(QStringLiteral("properties")).toObject().value(QStringLiteral("value")).toDouble(0.5);
                std::lock_guard lock(tracker_->mutex);
                tracker_->sharedScalar = val;
                tracker_->audioGain = val;
                tracker_->shaderAmount = val;
                stats_.lastAudioPeak = val * 0.8;
                stats_.lastAudioRms = val * 0.5;
            }
        }
        report_ = std::move(report);
        if (options_.onMessage) {
            options_.onMessage(R"({"type":"live_compile_report","ok":true})");
        }
    }

    void setParam(std::string nodeId, std::string field, std::string valueJson) override {
        tracker_->setParamCalls.fetch_add(1);
        tracker_->record("setParam:" + nodeId + "." + field + "=" + valueJson);
        double parsed = 0.0;
        const auto arr = QJsonDocument::fromJson(QByteArray::fromStdString("[" + valueJson + "]")).array();
        if (!arr.isEmpty() && arr.first().isDouble()) {
            parsed = arr.first().toDouble();
        }
        {
            std::lock_guard lock(tracker_->mutex);
            tracker_->paramWrites.emplace_back(nodeId, field, valueJson);
            if (nodeId == "ctrl" && field == "value") {
                tracker_->sharedScalar = parsed;
                // Shared scalar drives both audio gain and shader amount simultaneously.
                tracker_->audioGain = parsed;
                tracker_->shaderAmount = parsed;
                stats_.lastAudioPeak = parsed * 0.8;
                stats_.lastAudioRms = parsed * 0.5;
                ++stats_.syncedParamsApplied;
            }
        }
        if (stats_.playing) {
            stats_.framesRendered += 2;
            stats_.streamFrame += 256;
        }
    }

    void play() override {
        tracker_->playCalls.fetch_add(1);
        tracker_->record("play");
        stats_.playing = true;
        stats_.audioDeviceRunning = true;
        stats_.framesRendered += 4;
        stats_.streamFrame += 512;
    }

    void pause() override {
        tracker_->pauseCalls.fetch_add(1);
        tracker_->record("pause");
        stats_.playing = false;
        stats_.audioDeviceRunning = false;
    }

    void reset() override {
        tracker_->resetCalls.fetch_add(1);
        tracker_->record("reset");
        stats_.streamFrame = 0;
        stats_.quanta = 0;
    }

    bool attachSurface(const LiveSurfaceTarget &surface, std::string *) override {
        stats_.surfaceAttached = surface.valid();
        tracker_->record("attachSurface");
        return stats_.surfaceAttached;
    }

    void resizeSurface(int, int) override {
        tracker_->resizeCalls.fetch_add(1);
        tracker_->record("resizeSurface");
    }

    void detachSurface() override {
        tracker_->detachCalls.fetch_add(1);
        tracker_->record("detachSurface");
        stats_.surfaceAttached = false;
    }

    void deliverMessageFromWorker(std::string messageJson) {
        if (!options_.onMessage) {
            return;
        }
        auto cb = options_.onMessage;
        std::thread worker([cb = std::move(cb), payload = std::move(messageJson)]() {
            cb(payload);
        });
        worker.join();
    }

    void completeDelayedBatchImage() {
        {
            std::lock_guard lock(tracker_->mutex);
            tracker_->batchImageArrived = true;
            ++tracker_->slotVersion;
        }
        stats_.batchRunsInFlight = 0;
        ++stats_.batchRunsCompleted;
        ++stats_.slotUpdatesPublished;
        // Transport continues smoothly without restart.
        if (stats_.playing) {
            stats_.framesRendered += 6;
            stats_.streamFrame += 1024;
        }
        if (options_.onMessage) {
            options_.onMessage(R"({"type":"live_stats"})");
        }
    }

    LiveSessionStatsSnapshot stats() const override { return stats_; }
    LiveCompileReportSnapshot lastCompileReport() const override { return report_; }
    bool waitForRevision(std::uint64_t rev, int) const override { return stats_.planRevision >= rev; }
    bool waitForSlotVersion(const std::string &, std::uint64_t minVersion, int) const override {
        std::lock_guard lock(tracker_->mutex);
        return tracker_->slotVersion >= minVersion;
    }

    bool readLastFrameRgba(std::vector<std::uint8_t> &outRgba, std::uint32_t &outWidth,
                           std::uint32_t &outHeight) const override {
        outWidth = 160;
        outHeight = 90;
        outRgba.resize(static_cast<std::size_t>(outWidth) * static_cast<std::size_t>(outHeight) * 4u);
        double amount = 0.5;
        bool hasBatch = false;
        {
            std::lock_guard lock(tracker_->mutex);
            amount = tracker_->shaderAmount;
            hasBatch = tracker_->batchImageArrived;
        }
        const auto intensity = static_cast<std::uint8_t>(std::clamp(amount * 255.0, 0.0, 255.0));
        for (std::uint32_t y = 0; y < outHeight; ++y) {
            for (std::uint32_t x = 0; x < outWidth; ++x) {
                const std::size_t idx = (static_cast<std::size_t>(y) * outWidth + x) * 4u;
                const auto gx = static_cast<std::uint8_t>((x * 255u) / outWidth);
                const auto gy = static_cast<std::uint8_t>((y * 255u) / outHeight);
                outRgba[idx + 0] = hasBatch ? static_cast<std::uint8_t>((gx + intensity) / 2) : intensity;
                outRgba[idx + 1] = hasBatch ? static_cast<std::uint8_t>((gy + intensity) / 2) : static_cast<std::uint8_t>(intensity / 2);
                outRgba[idx + 2] = hasBatch ? 220u : 120u;
                outRgba[idx + 3] = 255u;
            }
        }
        return true;
    }

private:
    std::shared_ptr<FakeSessionTracker> tracker_;
    LiveSessionOpenOptions options_;
    LiveSessionStatsSnapshot stats_;
    LiveCompileReportSnapshot report_;
};

QJsonObject mixedFixtureWorkflow() {
    // M3 mixed fixture: delayed local image source (batch) -> live shader -> VideoOut,
    // plus live tone -> live gain -> AudioOutput, with one shared scalar driving
    // BOTH audio gain and shader exposure/amount (audio analysis left disconnected).
    const QJsonArray nodes{
        QJsonObject{{"id", "img"}, {"type", "lib.image.draw.LinearGradient"},
                    {"data", QJsonObject{{"width", 256}, {"height", 256}}},
                    {"ui_properties", QJsonObject{{"title", "Delayed Image"}, {"position", QJsonObject{{"x", 40}, {"y", 20}}}}}},
        QJsonObject{{"id", "ctrl"}, {"type", "nodetool.constant.Float"},
                    {"data", QJsonObject{{"value", 0.35}}},
                    {"ui_properties", QJsonObject{{"title", "Shared Amount"}, {"position", QJsonObject{{"x", 40}, {"y", 340}}}}}},
        QJsonObject{{"id", "shader"}, {"type", "nodetool.shader.color.exposureTone"},
                    {"data", QJsonObject{{"exposure", 0.35}}},
                    {"ui_properties", QJsonObject{{"title", "Exposure Shader"}, {"position", QJsonObject{{"x", 360}, {"y", 20}}}}}},
        QJsonObject{{"id", "vout"}, {"type", "nodetool.live.VideoOut"},
                    {"data", QJsonObject{{"width", 1280}, {"height", 720}}},
                    {"ui_properties", QJsonObject{{"title", "Video Out"}, {"position", QJsonObject{{"x", 680}, {"y", 20}}}}}},
        QJsonObject{{"id", "tone"}, {"type", "nodetool.audio.synth.Oscillator"},
                    {"data", QJsonObject{{"frequency", 220.0}}},
                    {"ui_properties", QJsonObject{{"title", "Tone"}, {"position", QJsonObject{{"x", 340}, {"y", 300}}}}}},
        QJsonObject{{"id", "gain"}, {"type", "nodetool.audio.realtime.Gain"},
                    {"data", QJsonObject{{"gain", 0.35}}},
                    {"ui_properties", QJsonObject{{"title", "Gain"}, {"position", QJsonObject{{"x", 660}, {"y", 320}}}}}},
        QJsonObject{{"id", "aout"}, {"type", "nodetool.audio.realtime.AudioOutput"},
                    {"data", QJsonObject{}},
                    {"ui_properties", QJsonObject{{"title", "Audio Out"}, {"position", QJsonObject{{"x", 920}, {"y", 320}}}}}},
    };
    const QJsonArray edges{
        QJsonObject{{"id", "e1"}, {"source", "img"}, {"sourceHandle", "output"}, {"target", "shader"}, {"targetHandle", "source"}},
        QJsonObject{{"id", "e2"}, {"source", "ctrl"}, {"sourceHandle", "output"}, {"target", "shader"}, {"targetHandle", "exposure"}},
        QJsonObject{{"id", "e3"}, {"source", "shader"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
        QJsonObject{{"id", "e4"}, {"source", "tone"}, {"sourceHandle", "chunk"}, {"target", "gain"}, {"targetHandle", "chunk"}},
        QJsonObject{{"id", "e5"}, {"source", "ctrl"}, {"sourceHandle", "output"}, {"target", "gain"}, {"targetHandle", "gain"}},
        QJsonObject{{"id", "e6"}, {"source", "gain"}, {"sourceHandle", "chunk"}, {"target", "aout"}, {"targetHandle", "chunk"}},
    };
    return QJsonObject{
        {"id", "wf-live-mixed"},
        {"name", "Mixed Live Fixture"},
        {"graph", QJsonObject{{"nodes", nodes}, {"edges", edges}}},
    };
}

QJsonObject batchOnlyWorkflow() {
    const QJsonArray nodes{
        QJsonObject{{"id", "a"}, {"type", "nodetool.constant.Integer"}, {"data", QJsonObject{{"value", 7}}}},
        QJsonObject{{"id", "out"}, {"type", "nodetool.output.Output"}, {"data", QJsonObject{{"name", "result"}}}},
    };
    const QJsonArray edges{
        QJsonObject{{"id", "e"}, {"source", "a"}, {"sourceHandle", "output"}, {"target", "out"}, {"targetHandle", "value"}},
    };
    return QJsonObject{
        {"id", "wf-batch-only"},
        {"name", "Batch Only"},
        {"graph", QJsonObject{{"nodes", nodes}, {"edges", edges}}},
    };
}

QJsonArray fixtureCatalog() {
    return QJsonDocument::fromJson(R"([
        {"node_type":"lib.image.draw.LinearGradient","title":"Delayed Image","properties":[{"name":"width","type":{"type":"int"}},{"name":"height","type":{"type":"int"}}],"outputs":[{"name":"output","type":{"type":"image"}}]},
        {"node_type":"nodetool.constant.Float","title":"Shared Amount","properties":[{"name":"value","type":{"type":"float"}}],"outputs":[{"name":"output","type":{"type":"float"}}]},
        {"node_type":"nodetool.shader.color.exposureTone","title":"Exposure Shader","properties":[{"name":"source","type":{"type":"image"}},{"name":"exposure","type":{"type":"float"}}],"outputs":[{"name":"output","type":{"type":"image"}}]},
        {"node_type":"nodetool.live.VideoOut","title":"Video Out","properties":[{"name":"image","type":{"type":"image"}},{"name":"width","type":{"type":"int"}},{"name":"height","type":{"type":"int"}}],"outputs":[]},
        {"node_type":"nodetool.audio.synth.Oscillator","title":"Tone","properties":[{"name":"frequency","type":{"type":"float"}}],"outputs":[{"name":"chunk","type":{"type":"chunk"}}]},
        {"node_type":"nodetool.audio.realtime.Gain","title":"Gain","properties":[{"name":"chunk","type":{"type":"chunk"}},{"name":"gain","type":{"type":"float"}}],"outputs":[{"name":"chunk","type":{"type":"chunk"}}]},
        {"node_type":"nodetool.audio.realtime.AudioOutput","title":"Audio Out","properties":[{"name":"chunk","type":{"type":"chunk"}}],"outputs":[]}
    ])").array();
}

}  // namespace

class LiveSessionUiTest : public QObject {
    Q_OBJECT
private slots:
    void openCloseLifecycleAndLeakGuard() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        bool detachedBeforeWindowDestroy = false;
        bool windowDestroyed = false;
        int surfaceSentinel = 1;
        {
            EditorWindow window(nullptr, {.cloudAccount = false});
            window.resize(1280, 860);
            window.setCatalog(fixtureCatalog());
            QVERIFY(window.document()->load(mixedFixtureWorkflow()).ok);
            window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            window.show();
            QCoreApplication::processEvents();

            // Repeated open/close cycles must leave zero leaked sessions.
            for (int cycle = 0; cycle < 5; ++cycle) {
                window.action(QStringLiteral("Run"));
                QVERIFY(window.liveSessionActive());
                QCOMPARE(tracker->liveInstances.load(), 1);

                auto *panel = window.livePicturePanel();
                QVERIFY(panel);
                QVERIFY(panel->pictureWindow() != nullptr);
                QVERIFY(panel->pictureContainer() != nullptr);
                QVERIFY(panel->transportPanel() != nullptr);
                QCoreApplication::processEvents();
                // Design 9.1 / 14.2: transport controls sit BESIDE the picture, never over it.
                QVERIFY(!panel->controlsOverlapPicture());

                window.action(QStringLiteral("Stop"));
                QVERIFY(!window.liveSessionActive());
                QCOMPARE(tracker->liveInstances.load(), 0);
            }

            // Leave a live session with an attached surface open when EditorWindow is
            // destroyed: destructor must detach the surface BEFORE destroying QWindow
            // and BEFORE destroying the LiveSession handle.
            auto *panel = window.livePicturePanel();
            QVERIFY(panel);
            panel->setSurfaceProvider([&surfaceSentinel](QWindow *) {
                LiveSurfaceTarget target;
                target.kind = LiveSurfaceKind::MetalLayer;
                target.handleA = &surfaceSentinel;
                target.width = 640;
                target.height = 360;
                target.backingScale = 2.0;
                target.isFirstSurface = true;
                return target;
            });
            connect(panel->pictureWindow(), &QObject::destroyed, this, [&] {
                windowDestroyed = true;
            });
            connect(panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                detachedBeforeWindowDestroy = !windowDestroyed;
            });
            {
                std::lock_guard lock(tracker->mutex);
                tracker->eventLog.clear();
            }
            window.action(QStringLiteral("Run"));
            QVERIFY(window.liveSessionActive());
            QCOMPARE(tracker->liveInstances.load(), 1);
            {
                std::lock_guard lock(tracker->mutex);
                QVERIFY(tracker->lastOpenOptions.surface.valid());
            }
        }
        QVERIFY2(windowDestroyed, "Expected QWindow to be destroyed with EditorWindow");
        QVERIFY2(detachedBeforeWindowDestroy,
                 "detachSurface() must run strictly before QWindow destruction");
        QCOMPARE(tracker->liveInstances.load(), 0);
        QCOMPARE(tracker->totalOpened.load(), 6);
        QCOMPARE(tracker->totalDestroyed.load(), 6);
        QVERIFY(tracker->detachCalls.load() >= 1);
        {
            std::lock_guard lock(tracker->mutex);
            const auto detachIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "detachSurface");
            const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
            QVERIFY2(detachIt != tracker->eventLog.end(), "Missing detachSurface in teardown log");
            QVERIFY2(destroyIt != tracker->eventLog.end(), "Missing destroy in teardown log");
            QVERIFY2(detachIt < destroyIt, "detachSurface must precede session destroy");
        }
    }

    void surfaceDetachOrderingBeforeWindowDestruction() {
        const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
        if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
            QFAIL("Mixed fixture missing graph");
            return;
        }
        const auto &graph = mixedDoc.graph->value->get();

        // Part 1: QEvent::PlatformSurface (SurfaceAboutToBeDestroyed) detaches the
        // attached surface immediately before QWindow destruction and is idempotent.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });

            LivePicturePanel panel(&qmlEngine, &state);
            int surfaceSentinel = 1;
            panel.setSurfaceProvider([&surfaceSentinel](QWindow *) {
                LiveSurfaceTarget target;
                target.kind = LiveSurfaceKind::MetalLayer;
                target.handleA = &surfaceSentinel;
                target.width = 640;
                target.height = 360;
                target.backingScale = 2.0;
                target.isFirstSurface = true;
                return target;
            });

            bool windowDestroyed = false;
            bool detachedBeforeWindowDestroy = false;
            connect(panel.pictureWindow(), &QObject::destroyed, this, [&] {
                windowDestroyed = true;
            });
            connect(&panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                detachedBeforeWindowDestroy = !windowDestroyed;
            });

            QString err;
            QVERIFY(controller.open(graph, QStringLiteral("wf-surface-event"), &panel, nullptr, &err));
            QCOMPARE(tracker->detachCalls.load(), 0);

            QPlatformSurfaceEvent aboutToDestroyEvt(QPlatformSurfaceEvent::SurfaceAboutToBeDestroyed);
            QCoreApplication::sendEvent(panel.pictureWindow(), &aboutToDestroyEvt);

            QVERIFY(detachedBeforeWindowDestroy);
            QVERIFY(!windowDestroyed);
            QCOMPARE(tracker->detachCalls.load(), 1);
            // Subsequent detachSurfaceNow() must be idempotent.
            panel.detachSurfaceNow();
            QCOMPARE(tracker->detachCalls.load(), 1);

            controller.close();
            QCOMPARE(tracker->liveInstances.load(), 0);
            {
                std::lock_guard lock(tracker->mutex);
                const auto detachIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "detachSurface");
                const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
                QVERIFY(detachIt != tracker->eventLog.end());
                QVERIFY(destroyIt != tracker->eventLog.end());
                QVERIFY(detachIt < destroyIt);
            }
        }

        // Part 2: Direct ~LivePicturePanel() teardown while controller/session is still
        // alive must invoke detachSurface() strictly before QWindow destruction and before
        // session destruction.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });

            bool windowDestroyed = false;
            bool detachedBeforeWindowDestroy = false;
            int surfaceSentinel = 2;
            {
                LivePicturePanel panel(&qmlEngine, &state);
                panel.setSurfaceProvider([&surfaceSentinel](QWindow *) {
                    LiveSurfaceTarget target;
                    target.kind = LiveSurfaceKind::MetalLayer;
                    target.handleA = &surfaceSentinel;
                    target.width = 640;
                    target.height = 360;
                    target.backingScale = 1.0;
                    target.isFirstSurface = true;
                    return target;
                });
                connect(panel.pictureWindow(), &QObject::destroyed, this, [&] {
                    windowDestroyed = true;
                });
                connect(&panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                    detachedBeforeWindowDestroy = !windowDestroyed;
                });

                QString err;
                QVERIFY(controller.open(graph, QStringLiteral("wf-panel-dtor"), &panel, nullptr, &err));
                QCOMPARE(tracker->detachCalls.load(), 0);
            }
            // Panel and its QWindow are now destroyed; detachSurface must have run first.
            QVERIFY(windowDestroyed);
            QVERIFY(detachedBeforeWindowDestroy);
            QCOMPARE(tracker->detachCalls.load(), 1);
            QCOMPARE(tracker->liveInstances.load(), 1);

            controller.close();
            QCOMPARE(tracker->liveInstances.load(), 0);
            {
                std::lock_guard lock(tracker->mutex);
                const auto detachIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "detachSurface");
                const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
                QVERIFY(detachIt != tracker->eventLog.end());
                QVERIFY(destroyIt != tracker->eventLog.end());
                QVERIFY(detachIt < destroyIt);
            }
        }
    }

    void serializeGraphJsonNormalizesPropertiesAndFiltersBypassed() {
        const auto doc = schema::WorkflowResponse::fromJson(QJsonDocument::fromJson(R"({
            "id": "wf-norm",
            "name": "Normalize Test",
            "graph": {
                "nodes": [
                    {
                        "id": "ctrl",
                        "type": "nodetool.constant.Float",
                        "data": {"value": 0.42},
                        "dynamic_properties": {"extra": 7}
                    },
                    {
                        "id": "bypassed_node",
                        "type": "nodetool.shader.Exposure",
                        "data": {"exposure": 1.5},
                        "ui_properties": {"bypassed": true}
                    },
                    {
                        "id": "vout",
                        "type": "nodetool.live.VideoOut",
                        "data": {"width": 1280, "height": 720}
                    }
                ],
                "edges": [
                    {"id": "e_keep", "source": "ctrl", "sourceHandle": "output", "target": "vout", "targetHandle": "image"},
                    {"id": "e_drop", "source": "ctrl", "sourceHandle": "output", "target": "bypassed_node", "targetHandle": "exposure"}
                ]
            }
        })").object());
        if (!doc.graph.has_value() || !doc.graph->value.has_value()) {
            QFAIL("Normalize fixture missing graph");
            return;
        }
        const auto &graph = doc.graph->value->get();

        const std::string jsonStr = LiveSessionController::serializeGraphJson(graph);
        const QJsonObject root = QJsonDocument::fromJson(QByteArray::fromStdString(jsonStr)).object();
        const QJsonArray nodes = root.value(QStringLiteral("nodes")).toArray();
        const QJsonArray edges = root.value(QStringLiteral("edges")).toArray();

        // Bypassed node and its incident edge must be filtered out.
        QCOMPARE(nodes.size(), 2);
        QCOMPARE(edges.size(), 1);
        QCOMPARE(edges.first().toObject().value(QStringLiteral("id")).toString(), QStringLiteral("e_keep"));

        bool sawCtrl = false;
        for (const auto &v : nodes) {
            const QJsonObject n = v.toObject();
            QVERIFY2(!n.contains(QStringLiteral("data")), "Serialized live node must emit 'properties', not 'data'");
            QVERIFY2(n.contains(QStringLiteral("properties")), "Serialized live node missing 'properties'");
            if (n.value(QStringLiteral("id")).toString() == QLatin1String("ctrl")) {
                sawCtrl = true;
                const QJsonObject props = n.value(QStringLiteral("properties")).toObject();
                QCOMPARE(props.value(QStringLiteral("value")).toDouble(), 0.42);
                QCOMPARE(props.value(QStringLiteral("extra")).toInt(), 7);
            }
        }
        QVERIFY(sawCtrl);
    }

    void wp19NodeUpdateErrorStatusSurfacesError() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        FakeLiveSession *rawFake = nullptr;

        LiveSessionState state;
        LiveSessionController controller(&state);
        controller.setSessionFactory([tracker, &rawFake](const std::shared_ptr<gr::GraphRunner> &,
                                                         const LiveSessionOpenOptions &opts,
                                                         std::string *) -> std::unique_ptr<LiveSessionHandle> {
            auto created = std::make_unique<FakeLiveSession>(tracker, opts);
            rawFake = created.get();
            return created;
        });

        const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
        if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
            QFAIL("Mixed fixture missing graph");
            return;
        }
        QString err;
        QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-err"), nullptr, nullptr, &err));
        QVERIFY(rawFake != nullptr);

        QSignalSpy errorSpy(&controller, &LiveSessionController::errorOccurred);
        // WP19 LiveSession::Impl::emitNodeError emits status="error".
        rawFake->deliverMessageFromWorker(
            R"({"type":"node_update","node_id":"img","status":"error","error":"Delayed image decode failed"})");
        QTRY_COMPARE(errorSpy.count(), 1);
        QCOMPARE(errorSpy.first().first().toString(), QStringLiteral("Delayed image decode failed"));
        QCOMPARE(state.errorText(), QStringLiteral("Delayed image decode failed"));

        controller.close();
        QCOMPARE(tracker->liveInstances.load(), 0);
    }

    void mixedFixtureSharedScalarAndDelayedBatch() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        FakeLiveSession *rawFake = nullptr;

        EditorWindow window(nullptr, {.cloudAccount = false});
        window.resize(1360, 900);
        window.setCatalog(fixtureCatalog());
        QVERIFY(window.document()->load(mixedFixtureWorkflow()).ok);
        window.setLiveSessionFactory([tracker, &rawFake](const std::shared_ptr<gr::GraphRunner> &,
                                                         const LiveSessionOpenOptions &opts,
                                                         std::string *) -> std::unique_ptr<LiveSessionHandle> {
            auto created = std::make_unique<FakeLiveSession>(tracker, opts);
            rawFake = created.get();
            return created;
        });
        window.show();
        QCoreApplication::processEvents();

        // Q1: Running a graph with a live output opens a live session.
        window.action(QStringLiteral("Run"));
        QVERIFY(window.liveSessionActive());
        QVERIFY(rawFake != nullptr);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // Q4: Session picture size comes from VideoOut (1280x720), independent of container size.
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->lastOpenOptions.width, 1280);
            QCOMPARE(tracker->lastOpenOptions.height, 720);
        }

        // Compiler live-node status text and canvas live-node marking.
        QTRY_VERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Video Out")));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Audio Out")));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Exposure Shader")));
        QVERIFY(window.liveSessionState()->stoppedNodesSummary().contains(QStringLiteral("Delayed Image")));
        QVERIFY(window.liveSessionState()->batchPending());

        auto *model = window.findChild<WorkflowGraphModel *>();
        QVERIFY(model);
        bool shaderMarkedLive = false;
        bool batchMarkedLive = false;
        for (const auto nodeId : model->allNodeIds()) {
            const QString resId = model->resourceId(nodeId);
            if (resId == QLatin1String("shader")) {
                shaderMarkedLive = model->isLiveNode(nodeId);
            } else if (resId == QLatin1String("img")) {
                batchMarkedLive = model->isLiveNode(nodeId);
            }
        }
        QVERIFY(shaderMarkedLive);
        QVERIFY(!batchMarkedLive);

        // While the delayed batch image is still pending, tweak the shared scalar.
        const int updatesBeforeScalar = tracker->updateCalls.load();
        const int resetsBeforeScalar = tracker->resetCalls.load();
        window.liveSessionController()->onParamDraft(QStringLiteral("ctrl"), QStringLiteral("value"), 0.85);
        QVERIFY(window.selectNode(QStringLiteral("ctrl")));
        QVERIFY(window.commitProperty(QStringLiteral("ctrl"), QStringLiteral("value"), 0.85));

        // Live scalar tweaks route via setParam without recompiling or restarting transport.
        QVERIFY(tracker->setParamCalls.load() >= 1);
        QCOMPARE(tracker->updateCalls.load(), updatesBeforeScalar);
        QCOMPARE(tracker->resetCalls.load(), resetsBeforeScalar);
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->audioGain, 0.85);
            QCOMPARE(tracker->shaderAmount, 0.85);
        }

        // Capture frame pixels before batch arrives, then deliver delayed batch image.
        std::vector<std::uint8_t> beforeRgba;
        std::uint32_t bw = 0, bh = 0;
        QVERIFY(rawFake->readLastFrameRgba(beforeRgba, bw, bh));
        const std::uint64_t streamFrameBefore = rawFake->stats().streamFrame;

        rawFake->completeDelayedBatchImage();
        window.liveSessionController()->syncNow();
        QCoreApplication::processEvents();

        // New image arrives without restarting transport.
        QVERIFY(!window.liveSessionState()->batchPending());
        QCOMPARE(tracker->resetCalls.load(), 0);
        QVERIFY(rawFake->stats().streamFrame > streamFrameBefore);
        QVERIFY(rawFake->stats().slotUpdatesPublished >= 1);

        std::vector<std::uint8_t> afterRgba;
        std::uint32_t aw = 0, ah = 0;
        QVERIFY(rawFake->readLastFrameRgba(afterRgba, aw, ah));
        QVERIFY(beforeRgba != afterRgba);

        // Optional screenshot capture when requested via env var for WP20 evidence.
        const QString screenshotPath = qEnvironmentVariable("NODETOOL_LIVE_SCREENSHOT");
        if (!screenshotPath.isEmpty()) {
            window.fit();
            for (int i = 0; i < 6; ++i) {
                QCoreApplication::processEvents();
                QTest::qWait(50);
            }
            const QPixmap shot = window.grab();
            QVERIFY(!shot.isNull());
            QVERIFY(shot.save(screenshotPath));
        }

        window.closeLiveSession();
        QVERIFY(!window.liveSessionActive());
    }

    void transportControlsAndPlanSwapPreservesState() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        tracker->startBatchPending = false;

        EditorWindow window(nullptr, {.cloudAccount = false});
        window.resize(1280, 860);
        window.setCatalog(fixtureCatalog());
        QVERIFY(window.document()->load(mixedFixtureWorkflow()).ok);
        window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &opts,
                                               std::string *) -> std::unique_ptr<LiveSessionHandle> {
            return std::make_unique<FakeLiveSession>(tracker, opts);
        });
        window.show();
        QCoreApplication::processEvents();

        window.action(QStringLiteral("Run"));
        QVERIFY(window.liveSessionActive());
        auto *panel = window.livePicturePanel();
        QVERIFY(panel);
        auto *transport = panel->transportPanel();
        QVERIFY(transport && transport->rootObject());

        // Exercise Pause, Play, Reset via the QML controls beside the picture.
        clickQuickItem(transport, namedItem(transport->rootObject(), QStringLiteral("live-pause")));
        QCOMPARE(tracker->pauseCalls.load(), 1);
        QVERIFY(!window.liveSessionState()->playing());

        clickQuickItem(transport, namedItem(transport->rootObject(), QStringLiteral("live-play")));
        QCOMPARE(tracker->playCalls.load(), 1);
        QVERIFY(window.liveSessionState()->playing());

        clickQuickItem(transport, namedItem(transport->rootObject(), QStringLiteral("live-reset")));
        QCOMPARE(tracker->resetCalls.load(), 1);

        // Batch node draft does not swallow subsequent commit -> update() trigger.
        const int paramsBeforeBatchDraft = tracker->setParamCalls.load();
        window.liveSessionController()->onParamDraft(QStringLiteral("img"), QStringLiteral("width"), 512);
        QCOMPARE(tracker->setParamCalls.load(), paramsBeforeBatchDraft);

        // Graph topology/batch edit triggers update() -> plan swap preserves unchanged node state.
        QVERIFY(window.selectNode(QStringLiteral("img")));
        QVERIFY(window.commitProperty(QStringLiteral("img"), QStringLiteral("width"), 512));
        QCOMPARE(tracker->updateCalls.load(), 2);
        window.liveSessionController()->syncNow();
        QCOMPARE(window.liveSessionState()->planRevision(), quint64(2));
        QCOMPARE(window.liveSessionState()->planSwaps(), quint64(1));
        QVERIFY(window.liveSessionState()->linkedStates() > 0);

        // Closing via QML live-close button cleanly tears down session with zero leaks.
        clickQuickItem(transport, namedItem(transport->rootObject(), QStringLiteral("live-close")));
        QVERIFY(!window.liveSessionActive());
        QCOMPARE(tracker->liveInstances.load(), 0);
    }

    void negativeChecksRejectInvalidInputs() {
        // 1. Batch-only graph has no live output and must be rejected by LiveSessionController::open.
        const auto batchDoc = schema::WorkflowResponse::fromJson(batchOnlyWorkflow());
        if (!batchDoc.graph.has_value() || !batchDoc.graph->value.has_value()) {
            QFAIL("Batch-only fixture missing graph");
        }
        const auto &batchGraph = batchDoc.graph->value->get();
        QVERIFY(!LiveSessionController::hasLiveOutput(batchGraph));

        LiveSessionState state;
        LiveSessionController controller(&state);
        QString err;
        QVERIFY(!controller.open(batchGraph, QStringLiteral("wf-batch-only"), nullptr, nullptr, &err));
        QVERIFY(!err.isEmpty());
        QVERIFY(!controller.isActive());

        // 2. Failed backend open surfaces error and leaks no session.
        const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
        if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
            QFAIL("Mixed fixture missing graph");
        }
        const auto &mixedGraph = mixedDoc.graph->value->get();
        QVERIFY(LiveSessionController::hasLiveOutput(mixedGraph));
        controller.setSessionFactory([](const std::shared_ptr<gr::GraphRunner> &,
                                        const LiveSessionOpenOptions &,
                                        std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
            if (outErr) {
                *outErr = "Adapter cannot present to surface";
            }
            return nullptr;
        });
        QString openErr;
        QVERIFY(!controller.open(mixedGraph, QStringLiteral("wf-live-mixed"), nullptr, nullptr, &openErr));
        QCOMPARE(openErr, QStringLiteral("Adapter cannot present to surface"));
        QVERIFY(!controller.isActive());
        QCOMPARE(state.errorText(), QStringLiteral("Adapter cannot present to surface"));

        // 3. Non-finite scalar draft (NaN / Inf) is rejected before reaching setParam.
        auto tracker = std::make_shared<FakeSessionTracker>();
        controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &opts,
                                               std::string *) -> std::unique_ptr<LiveSessionHandle> {
            return std::make_unique<FakeLiveSession>(tracker, opts);
        });
        QVERIFY(controller.open(mixedGraph, QStringLiteral("wf-live-mixed"), nullptr, nullptr, &openErr));
        const int before = tracker->setParamCalls.load();
        controller.onParamDraft(QStringLiteral("ctrl"), QStringLiteral("value"), std::numeric_limits<double>::quiet_NaN());
        controller.onParamDraft(QStringLiteral("ctrl"), QStringLiteral("value"), std::numeric_limits<double>::infinity());
        QCOMPARE(tracker->setParamCalls.load(), before);
        controller.close();
        QCOMPARE(tracker->liveInstances.load(), 0);
    }
};

QTEST_MAIN(LiveSessionUiTest)
#include "LiveSessionUiTest.moc"
