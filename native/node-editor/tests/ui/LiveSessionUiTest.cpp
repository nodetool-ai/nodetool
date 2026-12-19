// WP20 Editor UI integration tests (realtime design 9.1, 14.2, 19 Q1/Q4/Q10):
// 1. Live picture window (QWindow inside QWidget::createWindowContainer) +
//    transport/status sidebar positioned BESIDE (never overlapping) the picture.
// 2. Open/close lifecycle without leaks; detachSurface() called strictly before
//    QWindow/widget destruction, and SurfaceCreated reattaches cleanly.
// 3. No-key mixed fixture (shared scalar driving both audio VCA gain and shader
//    exposure with a delayed batch image source): confirmed writable scalar edits
//    route via setParam while batch is pending; structural edits (e.g. Delay
//    delay_frames) route via update(); delayed image arrives without restarting
//    transport; Escape cancels canvas slider drafts restoring committed value.
// 4. Play, pause, reset controls, plan swap state preservation, and failed
//    compile diagnostics preserving active Live badges & writable params.
// 5. Queued open cancellation on tab close (no processEvents re-entrancy),
//    double-Run dock visibility, open-failure dock dismissal, single active live
//    session across tabs, Stop command-menu enablement, project/runner admission,
//    sink-aware backends, off-GUI-thread readback, and hidden-tab poll suspension.
// 6. Negative/inverted checks proving invalid graphs/params/surfaces fail cleanly.
#include "canvas/CanvasInteraction.h"
#include "graph/CardBodies.h"
#include "graph/WorkflowGraphModel.h"
#include "interfaces/LiveSessionState.h"
#include "interfaces/WorkflowHeader.h"
#include "run/LiveSessionBackend.h"
#include "run/LiveSessionController.h"
#include "run/RunController.h"
#include "server/WorkflowSession.h"
#include "ui/CanvasSurface.h"
#include "ui/EditorWindow.h"
#include "ui/LivePicturePanel.h"

#include <QApplication>
#include <QColor>
#include <QDockWidget>
#include <QFile>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMouseEvent>
#include <QPlatformSurfaceEvent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWidget>
#include <QScopeGuard>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTimer>
#include <QWindow>
#include <QtTest>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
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

// Tracks live session instances, backend calls, and event ordering across open/close cycles.
struct FakeSessionTracker {
    std::atomic<int> liveInstances{0};
    std::atomic<int> totalOpened{0};
    std::atomic<int> totalDestroyed{0};
    std::atomic<int> attachCalls{0};
    std::atomic<int> detachCalls{0};
    std::atomic<int> playCalls{0};
    std::atomic<int> pauseCalls{0};
    std::atomic<int> resetCalls{0};
    std::atomic<int> updateCalls{0};
    std::atomic<int> setParamCalls{0};
    std::atomic<int> resizeCalls{0};
    std::atomic<int> readbackCalls{0};
    std::atomic<int> readbackOnGuiThreadCalls{0};
    std::atomic<int> concurrentReadbacks{0};
    std::atomic<int> maxConcurrentReadbacks{0};
    std::atomic<bool> nextCompileFails{false};
    std::atomic<bool> delayInitialCompile{false};
    std::atomic<bool> holdNextCompileReport{false};
    std::thread::id guiThreadId = std::this_thread::get_id();
    bool failNextOpen = false;
    bool startBatchPending = true;

    std::mutex readbackGateMutex;
    std::condition_variable readbackGateCv;
    bool blockReadback = false;
    bool readbackEntered = false;

    std::mutex mutex;
    LiveSessionOpenOptions lastOpenOptions;
    std::string lastUpdateGraphJson;
    std::vector<std::string> eventLog;
    std::vector<std::tuple<std::string, std::string, std::string>> paramWrites;
    double sharedScalar = 0.35;
    double audioGain = 0.35;
    double toneFrequency = 220.0;
    double shaderAmount = 0.35;
    bool batchImageArrived = false;
    std::uint64_t slotVersion = 0;

    void record(const std::string &event) {
        std::lock_guard lock(mutex);
        eventLog.push_back(event);
    }

    void unblockReadback() {
        {
            std::lock_guard lock(readbackGateMutex);
            blockReadback = false;
        }
        readbackGateCv.notify_all();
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
        {
            std::lock_guard lock(tracker_->mutex);
            tracker_->lastUpdateGraphJson = graphJson;
        }
        tracker_->record("update");
        const std::uint64_t rev = ++nextRevision_;
        if (tracker_->delayInitialCompile.exchange(false)) {
            // Simulate WP19 initial async state before first compile completes:
            // revision == 0, ok == false, diagnostics empty.
            report_ = LiveCompileReportSnapshot{};
            return;
        }
        const auto doc = QJsonDocument::fromJson(QByteArray::fromStdString(graphJson));
        const auto nodes = doc.object().value(QStringLiteral("nodes")).toArray();

        LiveCompileReportSnapshot report;
        report.revision = rev;
        if (tracker_->nextCompileFails.exchange(false)) {
            report.ok = false;
            report.diagnostics.push_back({"shader", "cycle", "Compile rejected candidate plan"});
            ++stats_.rejectedPlans;
            report_ = std::move(report);
            if (options_.onMessage) {
                options_.onMessage(R"({"type":"live_compile_report","ok":false})");
            }
            return;
        }
        report.ok = true;
        stats_.planRevision = rev;
        if (rev > 1) {
            ++stats_.planSwaps;
            // Unchanged live nodes preserve state across swaps.
            stats_.linkedStates = 2;
            stats_.stateBlocks = 2;
        } else {
            stats_.stateBlocks = 2;
        }
        stats_.publishedPlans = rev;

        for (const auto &v : nodes) {
            const auto node = v.toObject();
            const QString id = node.value(QStringLiteral("id")).toString();
            const QString type = node.value(QStringLiteral("type")).toString();
            if (type.startsWith(QLatin1String("nodetool.image.")) || type == QLatin1String("lib.image.draw.LinearGradient")) {
                report.stoppedNodes.push_back({id.toStdString(), "no_live_descriptor", "Runs in batch region"});
                report.batchRegionIds.push_back("batch-0");
            } else {
                report.liveNodeIds.push_back(id.toStdString());
                // Match compiler writable parameter bindings: structural fields like
                // Delay.delay_frames and VideoOut.width/height are intentionally excluded.
                if (type == QLatin1String("nodetool.constant.Float")) {
                    report.writableParams.push_back({id.toStdString(), "value"});
                } else if (type == QLatin1String("nodetool.shader.color.exposureTone")) {
                    report.writableParams.push_back({id.toStdString(), "exposure"});
                } else if (type == QLatin1String("nodetool.audio.synth.Oscillator")) {
                    report.writableParams.push_back({id.toStdString(), "frequency"});
                } else if (type == QLatin1String("nodetool.audio.synth.VCA")) {
                    report.writableParams.push_back({id.toStdString(), "gain"});
                }
            }
            if (id == QLatin1String("ctrl")) {
                const double val = node.value(QStringLiteral("properties")).toObject().value(QStringLiteral("value")).toDouble(0.35);
                std::lock_guard lock(tracker_->mutex);
                tracker_->sharedScalar = val;
                tracker_->audioGain = val;
                tracker_->shaderAmount = val;
                stats_.lastAudioPeak = val * 0.8;
                stats_.lastAudioRms = val * 0.5;
            }
        }
        if (tracker_->holdNextCompileReport.exchange(false)) {
            heldReport_ = std::move(report);
            return;
        }
        report_ = std::move(report);
        if (options_.onMessage) {
            options_.onMessage(R"({"type":"live_compile_report","ok":true})");
        }
    }

    bool hasHeldReport() const { return heldReport_.has_value(); }

    void publishHeldReport() {
        if (heldReport_.has_value()) {
            report_ = std::move(*heldReport_);
            heldReport_.reset();
            if (options_.onMessage) {
                options_.onMessage(R"({"type":"live_compile_report","ok":true})");
            }
        }
    }

    void publishReport(LiveCompileReportSnapshot report) {
        const bool ok = report.ok;
        report_ = std::move(report);
        if (options_.onMessage) {
            options_.onMessage(ok ? R"({"type":"live_compile_report","ok":true})"
                                  : R"({"type":"live_compile_report","ok":false})");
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
                // Shared scalar drives both audio VCA gain and shader exposure simultaneously.
                tracker_->audioGain = parsed;
                tracker_->shaderAmount = parsed;
                stats_.lastAudioPeak = parsed * 0.8;
                stats_.lastAudioRms = parsed * 0.5;
                ++stats_.syncedParamsApplied;
            } else if (nodeId == "tone" && field == "frequency") {
                tracker_->toneFrequency = parsed;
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
        tracker_->attachCalls.fetch_add(1);
        stats_.surfaceAttached = surface.valid();
        tracker_->record("attachSurface");
        return stats_.surfaceAttached;
    }

    void resizeSurface(int width, int height) override {
        tracker_->resizeCalls.fetch_add(1);
        tracker_->record("resizeSurface:" + std::to_string(width) + "x" + std::to_string(height));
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

    void advanceRenderedFrames(std::uint64_t delta = 1) {
        stats_.framesRendered += delta;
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
                           std::uint32_t &outHeight, int timeoutMs = 200) const override {
        tracker_->readbackCalls.fetch_add(1);
        if (std::this_thread::get_id() == tracker_->guiThreadId) {
            tracker_->readbackOnGuiThreadCalls.fetch_add(1);
        }
        const int active = tracker_->concurrentReadbacks.fetch_add(1) + 1;
        int prevMax = tracker_->maxConcurrentReadbacks.load();
        while (active > prevMax && !tracker_->maxConcurrentReadbacks.compare_exchange_weak(prevMax, active)) {}
        const auto decGuard = qScopeGuard([this]() { tracker_->concurrentReadbacks.fetch_sub(1); });

        {
            std::unique_lock lock(tracker_->readbackGateMutex);
            tracker_->readbackEntered = true;
            tracker_->readbackGateCv.notify_all();
            // AC9 / SC7: bounded wait so test assertions or close() never deadlock/stall.
            const bool unblocked = tracker_->readbackGateCv.wait_for(
                lock, std::chrono::milliseconds(std::max(10, timeoutMs)),
                [this]() { return !tracker_->blockReadback; });
            if (!unblocked) {
                return false;
            }
        }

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
    std::uint64_t nextRevision_ = 0;
    LiveSessionStatsSnapshot stats_;
    LiveCompileReportSnapshot report_;
    std::optional<LiveCompileReportSnapshot> heldReport_;
};

QJsonObject mixedFixtureWorkflow() {
    // M3 mixed fixture: delayed local image source (batch) -> live shader -> VideoOut,
    // plus live tone -> registered nodetool.audio.synth.VCA (input audio) -> AudioOutput,
    // with one shared scalar driving BOTH audio gain and shader exposure (audio analysis
    // left disconnected; that is WP22).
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
        QJsonObject{{"id", "vca"}, {"type", "nodetool.audio.synth.VCA"},
                    {"data", QJsonObject{{"gain", 0.35}}},
                    {"ui_properties", QJsonObject{{"title", "VCA"}, {"position", QJsonObject{{"x", 660}, {"y", 320}}}}}},
        QJsonObject{{"id", "aout"}, {"type", "nodetool.audio.realtime.AudioOutput"},
                    {"data", QJsonObject{}},
                    {"ui_properties", QJsonObject{{"title", "Audio Out"}, {"position", QJsonObject{{"x", 920}, {"y", 320}}}}}},
    };
    const QJsonArray edges{
        QJsonObject{{"id", "e1"}, {"source", "img"}, {"sourceHandle", "output"}, {"target", "shader"}, {"targetHandle", "source"}},
        QJsonObject{{"id", "e2"}, {"source", "ctrl"}, {"sourceHandle", "output"}, {"target", "shader"}, {"targetHandle", "exposure"}},
        QJsonObject{{"id", "e3"}, {"source", "shader"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
        QJsonObject{{"id", "e4"}, {"source", "tone"}, {"sourceHandle", "chunk"}, {"target", "vca"}, {"targetHandle", "audio"}},
        QJsonObject{{"id", "e5"}, {"source", "ctrl"}, {"sourceHandle", "output"}, {"target", "vca"}, {"targetHandle", "gain"}},
        QJsonObject{{"id", "e6"}, {"source", "vca"}, {"sourceHandle", "chunk"}, {"target", "aout"}, {"targetHandle", "chunk"}},
    };
    return QJsonObject{
        {"id", "wf-live-mixed"},
        {"name", "Mixed Live Fixture"},
        {"graph", QJsonObject{{"nodes", nodes}, {"edges", edges}}},
    };
}

QJsonObject mixedFixtureWithDelayNode() {
    auto wf = mixedFixtureWorkflow();
    auto graph = wf.value(QStringLiteral("graph")).toObject();
    auto nodes = graph.value(QStringLiteral("nodes")).toArray();
    nodes.append(QJsonObject{
        {"id", "delay"},
        {"type", "nodetool.audio.live.Delay"},
        {"data", QJsonObject{{"delay_frames", 128}}},
        {"ui_properties", QJsonObject{{"title", "Delay"}, {"position", QJsonObject{{"x", 780}, {"y", 420}}}}},
    });
    graph.insert(QStringLiteral("nodes"), nodes);
    wf.insert(QStringLiteral("graph"), graph);
    return wf;
}

QJsonObject audioOnlyWorkflow() {
    const QJsonArray nodes{
        QJsonObject{{"id", "tone"}, {"type", "nodetool.audio.synth.Oscillator"}, {"data", QJsonObject{{"frequency", 440.0}}}},
        QJsonObject{{"id", "aout"}, {"type", "nodetool.audio.realtime.AudioOutput"}, {"data", QJsonObject{}}},
    };
    const QJsonArray edges{
        QJsonObject{{"id", "e1"}, {"source", "tone"}, {"sourceHandle", "chunk"}, {"target", "aout"}, {"targetHandle", "chunk"}},
    };
    return QJsonObject{
        {"id", "wf-audio-only"},
        {"name", "Audio Only"},
        {"graph", QJsonObject{{"nodes", nodes}, {"edges", edges}}},
    };
}

QJsonObject videoOnlyWorkflow() {
    const QJsonArray nodes{
        QJsonObject{{"id", "shader"}, {"type", "nodetool.shader.color.exposureTone"}, {"data", QJsonObject{{"exposure", 0.5}}}},
        QJsonObject{{"id", "vout"}, {"type", "nodetool.live.VideoOut"}, {"data", QJsonObject{{"width", 640}, {"height", 360}}}},
    };
    const QJsonArray edges{
        QJsonObject{{"id", "e1"}, {"source", "shader"}, {"sourceHandle", "output"}, {"target", "vout"}, {"targetHandle", "image"}},
    };
    return QJsonObject{
        {"id", "wf-video-only"},
        {"name", "Video Only"},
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
        {"node_type":"nodetool.constant.Float","title":"Shared Amount","properties":[{"name":"value","type":{"type":"float"},"min":0.0,"max":1.0,"default":0.35}],"outputs":[{"name":"output","type":{"type":"float"}}]},
        {"node_type":"nodetool.shader.color.exposureTone","title":"Exposure Shader","properties":[{"name":"source","type":{"type":"image"}},{"name":"exposure","type":{"type":"float"},"min":0.0,"max":2.0}],"outputs":[{"name":"output","type":{"type":"image"}}]},
        {"node_type":"nodetool.live.VideoOut","title":"Video Out","properties":[{"name":"image","type":{"type":"image"}},{"name":"width","type":{"type":"int"}},{"name":"height","type":{"type":"int"}}],"outputs":[]},
        {"node_type":"nodetool.audio.synth.Oscillator","title":"Tone","properties":[{"name":"frequency","type":{"type":"float"}}],"outputs":[{"name":"chunk","type":{"type":"chunk"}}]},
        {"node_type":"nodetool.audio.synth.VCA","title":"VCA","properties":[{"name":"audio","type":{"type":"chunk"}},{"name":"gain","type":{"type":"float"},"min":0.0,"max":2.0}],"outputs":[{"name":"chunk","type":{"type":"chunk"}}]},
        {"node_type":"nodetool.audio.live.Delay","title":"Delay","properties":[{"name":"chunk","type":{"type":"chunk"}},{"name":"delay_frames","type":{"type":"int"}}],"outputs":[{"name":"chunk","type":{"type":"chunk"}}]},
        {"node_type":"nodetool.audio.realtime.AudioOutput","title":"Audio Out","properties":[{"name":"chunk","type":{"type":"chunk"}}],"outputs":[]},
        {"node_type":"nodetool.image.Load","title":"Load Image","properties":[{"name":"image","type":{"type":"image"}}],"outputs":[{"name":"output","type":{"type":"image"}}]}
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
                QTRY_VERIFY(window.liveSessionActive());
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
                tracker->record("surfaceWindowDestroyed");
            });
            connect(panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                detachedBeforeWindowDestroy = !windowDestroyed;
            });
            {
                std::lock_guard lock(tracker->mutex);
                tracker->eventLog.clear();
            }
            window.action(QStringLiteral("Run"));
            QTRY_VERIFY(window.liveSessionActive());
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
            const auto winDestroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "surfaceWindowDestroyed");
            const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
            QVERIFY2(detachIt != tracker->eventLog.end(), "Missing detachSurface in teardown log");
            QVERIFY2(winDestroyIt != tracker->eventLog.end(), "Missing surfaceWindowDestroyed in teardown log");
            QVERIFY2(destroyIt != tracker->eventLog.end(), "Missing destroy in teardown log");
            QVERIFY2(detachIt < winDestroyIt, "detachSurface must precede QWindow destruction");
            QVERIFY2(detachIt < destroyIt, "detachSurface must precede session destroy");
        }
    }

    void surfaceDetachAndRecreateOrdering() {
        const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
        if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
            QFAIL("Mixed fixture missing graph");
            return;
        }
        const auto &graph = mixedDoc.graph->value->get();

        // Part 1 (F4 + A6/S13 + A11/S9): PlatformSurface SurfaceAboutToBeDestroyed
        // detaches idempotently before QWindow destruction, SurfaceCreated reattaches
        // while active, and SurfaceCreated after close/teardown does NOT reattach.
        // All observation flags are declared strictly BEFORE panel (A6/S13 ASan safety).
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            bool windowDestroyed = false;
            bool detachedBeforeWindowDestroy = false;
            int surfaceSentinel = 1;
            {
                QQmlEngine qmlEngine;
                LiveSessionState state;
                LiveSessionController controller(&state);
                controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                       const LiveSessionOpenOptions &opts,
                                                       std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });

                LivePicturePanel panel(&qmlEngine, &state);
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
                connect(panel.pictureWindow(), &QObject::destroyed, this, [&] {
                    windowDestroyed = true;
                    tracker->record("surfaceWindowDestroyed");
                });
                connect(&panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                    detachedBeforeWindowDestroy = !windowDestroyed;
                });

                QString err;
                QVERIFY(controller.open(graph, QStringLiteral("wf-surface-event"), &panel, nullptr, &err));
                QCOMPARE(tracker->detachCalls.load(), 0);
                QCOMPARE(tracker->attachCalls.load(), 0);

                QPlatformSurfaceEvent aboutToDestroyEvt(QPlatformSurfaceEvent::SurfaceAboutToBeDestroyed);
                QCoreApplication::sendEvent(panel.pictureWindow(), &aboutToDestroyEvt);
                QVERIFY(detachedBeforeWindowDestroy);
                QVERIFY(!windowDestroyed);
                QCOMPARE(tracker->detachCalls.load(), 1);
                // Idempotent detach.
                panel.detachSurfaceNow();
                QCOMPARE(tracker->detachCalls.load(), 1);

                // A11 / S9: SurfaceCreated reattaches presentation on the active session.
                QPlatformSurfaceEvent createdEvt(QPlatformSurfaceEvent::SurfaceCreated);
                QCoreApplication::sendEvent(panel.pictureWindow(), &createdEvt);
                QCOMPARE(tracker->attachCalls.load(), 1);
                QVERIFY(panel.isSurfaceAttached());

                controller.close();
                QCOMPARE(tracker->liveInstances.load(), 0);
                // SurfaceCreated after close must NOT reattach.
                QCoreApplication::sendEvent(panel.pictureWindow(), &createdEvt);
                QCOMPARE(tracker->attachCalls.load(), 1);
            }
            QVERIFY(windowDestroyed);
            {
                std::lock_guard lock(tracker->mutex);
                const auto detachIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "detachSurface");
                const auto winDestroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "surfaceWindowDestroyed");
                const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
                QVERIFY(detachIt != tracker->eventLog.end());
                QVERIFY(winDestroyIt != tracker->eventLog.end());
                QVERIFY(destroyIt != tracker->eventLog.end());
                QVERIFY(detachIt < winDestroyIt);
                QVERIFY(detachIt < destroyIt);
            }
        }

        // Part 2: Direct ~LivePicturePanel() teardown while controller/session is still
        // alive must invoke detachSurface() strictly before QWindow destruction and before
        // session destruction.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            bool windowDestroyed = false;
            bool detachedBeforeWindowDestroy = false;
            int surfaceSentinel = 2;
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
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
                    tracker->record("surfaceWindowDestroyed");
                });
                connect(&panel, &LivePicturePanel::aboutToDestroySurface, this, [&] {
                    detachedBeforeWindowDestroy = !windowDestroyed;
                });

                QString err;
                QVERIFY(controller.open(graph, QStringLiteral("wf-panel-dtor"), &panel, nullptr, &err));
                QCOMPARE(tracker->detachCalls.load(), 0);
            }
            QVERIFY(windowDestroyed);
            QVERIFY(detachedBeforeWindowDestroy);
            QCOMPARE(tracker->detachCalls.load(), 1);
            QCOMPARE(tracker->liveInstances.load(), 1);

            controller.close();
            QCOMPARE(tracker->liveInstances.load(), 0);
            {
                std::lock_guard lock(tracker->mutex);
                const auto detachIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "detachSurface");
                const auto winDestroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "surfaceWindowDestroyed");
                const auto destroyIt = std::find(tracker->eventLog.begin(), tracker->eventLog.end(), "destroy");
                QVERIFY(detachIt != tracker->eventLog.end());
                QVERIFY(winDestroyIt != tracker->eventLog.end());
                QVERIFY(destroyIt != tracker->eventLog.end());
                QVERIFY(detachIt < winDestroyIt);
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

    void mixedFixtureSharedScalarDelayedBatchAndEscapeCancel() {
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
        QTRY_VERIFY(window.liveSessionActive());
        QVERIFY(rawFake != nullptr);
        QCOMPARE(tracker->updateCalls.load(), 1);

        // Q4: Session picture size comes from VideoOut (1280x720), independent of container size.
        {
            std::lock_guard lock(tracker->mutex);
            QCOMPARE(tracker->lastOpenOptions.width, 1280);
            QCOMPARE(tracker->lastOpenOptions.height, 720);
        }

        // Compiler live-node status text and canvas live-node marking (with registered VCA).
        QTRY_VERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Video Out")));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Audio Out")));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Exposure Shader")));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("VCA")));
        QVERIFY(window.liveSessionState()->stoppedNodesSummary().contains(QStringLiteral("Delayed Image")));
        QVERIFY(window.liveSessionState()->batchPending());

        auto *model = window.findChild<WorkflowGraphModel *>();
        QVERIFY(model);
        QtNodes::NodeId toneNodeId = QtNodes::InvalidNodeId;
        bool shaderMarkedLive = false;
        bool batchMarkedLive = false;
        for (const auto nodeId : model->allNodeIds()) {
            const QString resId = model->resourceId(nodeId);
            if (resId == QLatin1String("shader")) {
                shaderMarkedLive = model->isLiveNode(nodeId);
            } else if (resId == QLatin1String("img")) {
                batchMarkedLive = model->isLiveNode(nodeId);
            } else if (resId == QLatin1String("tone")) {
                toneNodeId = nodeId;
            }
        }
        QVERIFY(shaderMarkedLive);
        QVERIFY(!batchMarkedLive);
        QVERIFY(toneNodeId != QtNodes::InvalidNodeId);

        // AC8 / SC8 & A10 / S7: Require the real unconnected interactive Freq knob row
        // on the Tone VCO card (no fallback signal emission) and drive pointer drag +
        // Escape through the canvas viewport, verifying committed 220.0 Hz is restored!
        QVERIFY(window.scene() != nullptr);
        {
            const auto &layout = model->layout(toneNodeId);
            const NodeRow *knobRow = nullptr;
            for (const auto &row : layout.rows) {
                if ((row.kind == NodeRowKind::Knob || row.kind == NodeRowKind::Slider)
                    && row.propertyName == QLatin1String("frequency")) {
                    knobRow = &row;
                    break;
                }
            }
            QVERIFY2(knobRow != nullptr, "AC8/SC8: Expected real Freq knob row on Tone card");
            window.fit();
            QCoreApplication::processEvents();
            auto &surface = window.canvas();
            surface.setFocus();
            const QPointF startScene = surface.mapFromNode(toneNodeId, knobRow->rect.center());
            const QPointF dragScene = startScene - QPointF(0.0, 60.0);
            const QPoint startVp = surface.mapFromScene(startScene);
            const QPoint dragVp = surface.mapFromScene(dragScene);
            QTest::mousePress(&surface.viewportWidget(), Qt::LeftButton, Qt::NoModifier, startVp);
            QMouseEvent moveEvt(QEvent::MouseMove, QPointF(dragVp),
                                QPointF(surface.viewportWidget().mapToGlobal(dragVp)),
                                Qt::NoButton, Qt::LeftButton, Qt::NoModifier);
            QApplication::sendEvent(&surface.viewportWidget(), &moveEvt);
            QCoreApplication::processEvents();
            // Live knob drag pushed draft to setParam("tone", "frequency", ...).
            {
                std::lock_guard lock(tracker->mutex);
                QVERIFY2(std::abs(tracker->toneFrequency - 220.0) > 1.0,
                         "Expected real canvas knob drag to push a live frequency draft");
            }
            // AC8 / SC8: Escape delivered through the canvas widget keyPressEvent cancels
            // the knob drag and restores committed 220.0 Hz without stopping the session!
            surface.setFocus();
            QCoreApplication::processEvents();
            QTest::keyClick(&surface.hostWidget(), Qt::Key_Escape);
            QCoreApplication::processEvents();
            QVERIFY2(window.liveSessionActive(), "Escape during knob drag must cancel drag, not stop live session");
            {
                std::lock_guard lock(tracker->mutex);
                QCOMPARE(tracker->toneFrequency, 220.0);
            }
        }

        // While the delayed batch image is still pending, commit the shared scalar.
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

    void transportControlsStructuralEditsAndFailedCompileRecovery() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        tracker->startBatchPending = false;

        EditorWindow window(nullptr, {.cloudAccount = false});
        window.resize(1280, 860);
        window.setCatalog(fixtureCatalog());
        QVERIFY(window.document()->load(mixedFixtureWithDelayNode()).ok);
        window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &opts,
                                               std::string *) -> std::unique_ptr<LiveSessionHandle> {
            return std::make_unique<FakeLiveSession>(tracker, opts);
        });
        window.show();
        QCoreApplication::processEvents();

        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(window.liveSessionActive());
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

        // A3: Structural numeric property edit on a live node (Delay.delay_frames) is NOT
        // in activeWritableParams_; draft is ignored and commit MUST trigger update().
        const int paramsBeforeDelay = tracker->setParamCalls.load();
        const int updatesBeforeDelay = tracker->updateCalls.load();
        window.liveSessionController()->onParamDraft(QStringLiteral("delay"), QStringLiteral("delay_frames"), 256);
        QCOMPARE(tracker->setParamCalls.load(), paramsBeforeDelay);
        QVERIFY(window.selectNode(QStringLiteral("delay")));
        QVERIFY(window.commitProperty(QStringLiteral("delay"), QStringLiteral("delay_frames"), 256));
        QCOMPARE(tracker->updateCalls.load(), updatesBeforeDelay + 1);
        QCOMPARE(tracker->setParamCalls.load(), paramsBeforeDelay);

        // Batch node draft does not swallow subsequent commit -> update() trigger.
        const int paramsBeforeBatchDraft = tracker->setParamCalls.load();
        const int updatesBeforeBatch = tracker->updateCalls.load();
        window.liveSessionController()->onParamDraft(QStringLiteral("img"), QStringLiteral("width"), 512);
        QCOMPARE(tracker->setParamCalls.load(), paramsBeforeBatchDraft);
        QVERIFY(window.selectNode(QStringLiteral("img")));
        QVERIFY(window.commitProperty(QStringLiteral("img"), QStringLiteral("width"), 512));
        QCOMPARE(tracker->updateCalls.load(), updatesBeforeBatch + 1);
        window.liveSessionController()->syncNow();
        QVERIFY(window.liveSessionState()->planSwaps() >= 2);
        QVERIFY(window.liveSessionState()->linkedStates() > 0);

        // A4 / S8: Failed candidate compile keeps active canvas "Live" badges,
        // liveNodesSummary, and active writable params intact while surfacing the error,
        // then recovers cleanly on the next valid compile.
        tracker->nextCompileFails.store(true);
        QVERIFY(window.commitProperty(QStringLiteral("img"), QStringLiteral("width"), 384));
        window.liveSessionController()->syncNow();
        QCOMPARE(window.liveSessionState()->errorText(), QStringLiteral("Compile rejected candidate plan"));
        QVERIFY(window.liveSessionState()->liveNodesSummary().contains(QStringLiteral("Exposure Shader")));
        auto *model = window.findChild<WorkflowGraphModel *>();
        QVERIFY(model);
        bool shaderStillLive = false;
        for (const auto nid : model->allNodeIds()) {
            if (model->resourceId(nid) == QLatin1String("shader")) {
                shaderStillLive = model->isLiveNode(nid);
            }
        }
        QVERIFY2(shaderStillLive, "A4/S8: Failed compile must preserve active Live canvas badges");
        // Live writable params still work against the running plan during compile rejection.
        const int paramsDuringReject = tracker->setParamCalls.load();
        window.liveSessionController()->onParamDraft(QStringLiteral("ctrl"), QStringLiteral("value"), 0.6);
        QCOMPARE(tracker->setParamCalls.load(), paramsDuringReject + 1);

        // Next valid compile clears the candidate error.
        QVERIFY(window.commitProperty(QStringLiteral("img"), QStringLiteral("width"), 640));
        window.liveSessionController()->syncNow();
        QVERIFY(window.liveSessionState()->errorText().isEmpty());

        // Closing via QML live-close button cleanly tears down session with zero leaks.
        clickQuickItem(transport, namedItem(transport->rootObject(), QStringLiteral("live-close")));
        QVERIFY(!window.liveSessionActive());
        QCOMPARE(tracker->liveInstances.load(), 0);
    }

    void queuedOpenDockLifecycleStopMenuAndMultiTabArbitration() {
        auto tracker = std::make_shared<FakeSessionTracker>();
        EditorWindow window(nullptr, {.cloudAccount = false});
        window.resize(1280, 860);
        window.setCatalog(fixtureCatalog());
        QVERIFY(window.document()->load(mixedFixtureWorkflow()).ok);
        window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &opts,
                                               std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
            if (tracker->failNextOpen) {
                tracker->failNextOpen = false;
                if (outErr) { *outErr = "Injected open failure"; }
                return nullptr;
            }
            return std::make_unique<FakeLiveSession>(tracker, opts);
        });
        window.show();
        QCoreApplication::processEvents();

        // A2 / S2: openLiveSession() must NOT synchronously pump processEvents().
        bool queuedRanDuringOpen = false;
        QTimer::singleShot(0, &window, [&] { queuedRanDuringOpen = true; });
        QVERIFY(window.openLiveSession());
        QVERIFY2(!queuedRanDuringOpen, "A2/S2: openLiveSession pumped processEvents synchronously");
        QTRY_VERIFY(window.liveSessionActive());

        // S14: Command menu Stop action must be enabled and stop the active live session.
        emit window.workflowHeader()->actionRequested(QStringLiteral("Stop"));
        QVERIFY2(!window.liveSessionActive(), "S14: Stop command menu action did not stop live session");
        QCOMPARE(tracker->liveInstances.load(), 0);

        // A7: Clicking Run twice while already active must keep the live dock visible.
        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(window.liveSessionActive());
        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(window.liveSessionActive());
        auto *dock = window.findChild<QDockWidget *>(QStringLiteral("live-picture-dock"));
        QVERIFY(dock);
        QVERIFY2(dock->isVisible(), "A7: Double-Run hid the live picture dock");
        QCOMPARE(tracker->liveInstances.load(), 1);

        // A8: Failed open hides the dock, and live-close button hides dock even if inactive.
        window.closeLiveSession();
        QVERIFY(!dock->isVisible());
        tracker->failNextOpen = true;
        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(!window.liveOpenPending());
        QVERIFY(!window.liveSessionActive());
        QVERIFY2(!dock->isVisible(), "A8: Failed open left NoDockWidgetFeatures live dock visible");
        // Manually show dock while inactive and click live-close -> must dismiss cleanly.
        dock->show();
        QCoreApplication::processEvents();
        QVERIFY(dock->isVisible());
        auto *panel = window.livePicturePanel();
        QVERIFY(panel && panel->transportPanel() && panel->transportPanel()->rootObject());
        clickQuickItem(panel->transportPanel(), namedItem(panel->transportPanel()->rootObject(), QStringLiteral("live-close")));
        QVERIFY2(!dock->isVisible(), "A8: live-close button must hide dock even when session is inactive");

        // S10: Two tabs cannot run simultaneous live sessions on the shared GPU batch gate.
        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(window.liveSessionActive());
        QCOMPARE(tracker->liveInstances.load(), 1);

        window.newTab();
        QCOMPARE(window.activeTab(), 1);
        window.setCatalog(fixtureCatalog());
        QVERIFY(window.document()->load(mixedFixtureWorkflow()).ok);
        window.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                               const LiveSessionOpenOptions &opts,
                                               std::string *) -> std::unique_ptr<LiveSessionHandle> {
            return std::make_unique<FakeLiveSession>(tracker, opts);
        });
        window.action(QStringLiteral("Run"));
        QTRY_VERIFY(window.liveSessionActive());
        // Opening on tab 1 must have closed tab 0's session first.
        QCOMPARE(tracker->liveInstances.load(), 1);

        // A2 / S2: Queue a tab close on tab 1 right before calling openLiveSession()
        // so tab 1 is destroyed before the queued continuation runs (zero UAF/leaks).
        QTimer::singleShot(0, &window, [&window] { window.closeSurface(1); });
        window.openLiveSession();
        QCoreApplication::processEvents();
        QTRY_COMPARE(tracker->liveInstances.load(), 0);
        QCOMPARE(window.activeTab(), 0);

        // S3: Non-Personal project without local daemon host must be rejected cleanly.
        auto remoteProjectWf = mixedFixtureWorkflow();
        remoteProjectWf.insert(QStringLiteral("project_id"), QStringLiteral("proj-remote-cloud"));
        QVERIFY(window.document()->load(remoteProjectWf).ok);
        QString projectErr;
        QVERIFY(!window.openLiveSession(&projectErr));
        QVERIFY(!projectErr.isEmpty());
        QVERIFY(!window.liveSessionActive());

        // A9 / S5: Live workflow without custom factory & without local runner must NOT
        // fall through to finite WorkflowSession::run(); reports explicit error instead.
        const QByteArray prevLocalRunnerEnv = qgetenv("NODETOOL_LOCAL_RUNNER");
        qputenv("NODETOOL_LOCAL_RUNNER", "0");
        {
            EditorWindow noRunnerWindow(nullptr, {.cloudAccount = false});
            noRunnerWindow.setCatalog(fixtureCatalog());
            QVERIFY(noRunnerWindow.document()->load(mixedFixtureWorkflow()).ok);
            noRunnerWindow.action(QStringLiteral("Run"));
            QCoreApplication::processEvents();
            QVERIFY(!noRunnerWindow.liveSessionActive());
            QVERIFY(!noRunnerWindow.liveSessionState()->errorText().isEmpty());
        }
        if (prevLocalRunnerEnv.isNull()) {
            qunsetenv("NODETOOL_LOCAL_RUNNER");
        } else {
            qputenv("NODETOOL_LOCAL_RUNNER", prevLocalRunnerEnv);
        }
    }

    void sinkAwareBackendsOffscreenReadbackAndHiddenPolling() {
        // S11: Audio-only graph must NOT request a native GPU surface.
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
            int surfaceCalls = 0;
            int sentinel = 1;
            panel.setSurfaceProvider([&](QWindow *) {
                ++surfaceCalls;
                LiveSurfaceTarget t;
                t.kind = LiveSurfaceKind::MetalLayer;
                t.handleA = &sentinel;
                t.width = 640;
                t.height = 360;
                return t;
            });

            const auto audioDoc = schema::WorkflowResponse::fromJson(audioOnlyWorkflow());
            if (!audioDoc.graph.has_value() || !audioDoc.graph->value.has_value()) {
                QFAIL("Audio-only fixture missing graph");
                return;
            }
            QString err;
            QVERIFY(controller.open(audioDoc.graph->value->get(), QStringLiteral("wf-audio"), &panel, nullptr, &err));
            QCOMPARE(surfaceCalls, 0);
            {
                std::lock_guard lock(tracker->mutex);
                QVERIFY(!tracker->lastOpenOptions.surface.valid());
            }
            controller.close();
        }

        // S11 + A12/S6: Video-only graph uses Null audio and fails explicitly if
        // required native surface creation returns invalid.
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
            // Invalid custom surface -> must fail explicitly (A12/S6).
            panel.setSurfaceProvider([](QWindow *) { return LiveSurfaceTarget{}; });

            const auto videoDoc = schema::WorkflowResponse::fromJson(videoOnlyWorkflow());
            if (!videoDoc.graph.has_value() || !videoDoc.graph->value.has_value()) {
                QFAIL("Video-only fixture missing graph");
                return;
            }
            QString err;
            QVERIFY(!controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-video-fail"), &panel, nullptr, &err));
            QVERIFY(err.contains(QStringLiteral("native presentation surface")));
            QCOMPARE(tracker->totalOpened.load(), 0);

            // Now supply valid surface -> opens with Null audio backend (S11).
            int sentinel = 3;
            panel.setSurfaceProvider([&sentinel](QWindow *) {
                LiveSurfaceTarget t;
                t.kind = LiveSurfaceKind::MetalLayer;
                t.handleA = &sentinel;
                t.width = 640;
                t.height = 360;
                return t;
            });
            QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-video-ok"), &panel, nullptr, &err));
            {
                std::lock_guard lock(tracker->mutex);
                QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::Null);
                QVERIFY(tracker->lastOpenOptions.surface.valid());
            }
            controller.close();
        }

        // S12 + A13 + AC9 + AC2_5/SC2_6: Offscreen frame readback runs OFF the GUI thread
        // with at most 1 in flight; unblockGuard is declared AFTER controller so on any
        // unwind it unblocks BEFORE ~LiveSessionController() joins the readback worker.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            tracker->blockReadback = true;
            FakeLiveSession *rawFake = nullptr;

            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            const auto unblockGuard = qScopeGuard([tracker]() { tracker->unblockReadback(); });
            controller.setSessionFactory([tracker, &rawFake](const std::shared_ptr<gr::GraphRunner> &,
                                                             const LiveSessionOpenOptions &opts,
                                                             std::string *) -> std::unique_ptr<LiveSessionHandle> {
                auto created = std::make_unique<FakeLiveSession>(tracker, opts);
                rawFake = created.get();
                return created;
            });
            LivePicturePanel panel(&qmlEngine, &state);
            panel.resize(800, 400);
            panel.show();
            QCoreApplication::processEvents();

            const auto videoDoc = schema::WorkflowResponse::fromJson(videoOnlyWorkflow());
            if (!videoDoc.graph.has_value() || !videoDoc.graph->value.has_value()) {
                QFAIL("Video-only fixture missing graph");
                return;
            }
            QString err;
            // open() triggers syncNow() -> offscreen readback starts asynchronously and
            // MUST return immediately on GUI thread even while readback is blocked!
            QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-readback"), &panel, nullptr, &err));
            QVERIFY(rawFake != nullptr);
            QVERIFY(controller.isPollingActive());

            {
                std::unique_lock lock(tracker->readbackGateMutex);
                QVERIFY(tracker->readbackGateCv.wait_for(lock, std::chrono::seconds(2),
                                                         [&] { return tracker->readbackEntered; }));
            }
            // While 1 readback is blocked, another syncNow() must NOT spawn a 2nd concurrent readback.
            rawFake->advanceRenderedFrames(3);
            controller.syncNow();
            QCOMPARE(tracker->maxConcurrentReadbacks.load(), 1);
            QCOMPARE(tracker->readbackOnGuiThreadCalls.load(), 0);

            tracker->unblockReadback();
            QTRY_VERIFY(tracker->readbackCalls.load() >= 1);
            QCOMPARE(tracker->readbackOnGuiThreadCalls.load(), 0);
            QCOMPARE(tracker->maxConcurrentReadbacks.load(), 1);

            // A13: Hiding panel suspends 250ms poll timer; showing resumes and refreshes.
            panel.hide();
            QCoreApplication::processEvents();
            QVERIFY2(!controller.isPollingActive(), "A13: Poll timer must suspend while live panel is hidden");

            panel.show();
            QCoreApplication::processEvents();
            QVERIFY2(controller.isPollingActive(), "A13: Poll timer must resume when live panel is shown");

            controller.close();
            QCOMPARE(tracker->liveInstances.load(), 0);
        }
    }

    void negativeChecksRejectInvalidInputs() {
        // 1. Batch-only graph has no live output and must be rejected by LiveSessionController::open.
        const auto batchDoc = schema::WorkflowResponse::fromJson(batchOnlyWorkflow());
        if (!batchDoc.graph.has_value() || !batchDoc.graph->value.has_value()) {
            QFAIL("Batch-only fixture missing graph");
            return;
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
            return;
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

    void pendingInitialCompileAudioReopenAndAdmissionGuards() {
        // AC10: WP19 initial pending report (revision == 0, ok == false, diagnostics empty)
        // must NOT show a false compile error; completing compile rev 1 populates badges cleanly.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            tracker->delayInitialCompile.store(true);
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
            if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
                QFAIL("Mixed fixture missing graph");
                return;
            }
            QSignalSpy errSpy(&controller, &LiveSessionController::errorOccurred);
            QString err;
            QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac10"), nullptr, nullptr, &err));
            QVERIFY2(state.errorText().isEmpty(), "AC10: pending initial report must not surface false error");
            QCOMPARE(errSpy.count(), 0);
            // Subsequent real compile completes cleanly.
            controller.onGraphEdited(mixedDoc.graph->value->get());
            controller.syncNow();
            QVERIFY(state.errorText().isEmpty());
            QVERIFY(state.liveNodesSummary().contains(QStringLiteral("Video Out")));
            controller.close();
        }

        // SC4: Failed candidate removing VideoOut keeps active presenter attached;
        // subsequent succeeding audio-only compile detaches it cleanly.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            int sentinel = 7;
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            LivePicturePanel panel(&qmlEngine, &state);
            panel.setSurfaceProvider([&sentinel](QWindow *) {
                LiveSurfaceTarget t;
                t.kind = LiveSurfaceKind::MetalLayer;
                t.handleA = &sentinel;
                t.width = 640;
                t.height = 360;
                return t;
            });
            const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
            const auto audioDoc = schema::WorkflowResponse::fromJson(audioOnlyWorkflow());
            if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()
                || !audioDoc.graph.has_value() || !audioDoc.graph->value.has_value()) {
                QFAIL("Missing fixture graph");
                return;
            }
            QString err;
            QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-sc4"), &panel, nullptr, &err));
            QCOMPARE(tracker->detachCalls.load(), 0);
            tracker->nextCompileFails.store(true);
            controller.onGraphEdited(audioDoc.graph->value->get());
            controller.syncNow();
            QCOMPARE(tracker->detachCalls.load(), 0);
            QVERIFY2(panel.isSurfaceAttached(), "SC4: failed candidate edit must not detach active presenter");

            // Now compile succeeds with audio-only -> detaches cleanly.
            controller.onGraphEdited(audioDoc.graph->value->get());
            controller.syncNow();
            QCOMPARE(tracker->detachCalls.load(), 1);
            QVERIFY(!panel.isSurfaceAttached());
            controller.close();
        }

        // AC6: Video-only session starts with Null audio and reopens with System audio
        // when AudioOutput is added while active (preserving paused transport state).
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            LiveSessionState state;
            LiveSessionController controller(&state);
            LiveSessionPreferences prefs;
            prefs.suppressSystemAudioOffscreen = false;
            controller.setPreferences(prefs);
            controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                   const LiveSessionOpenOptions &opts,
                                                   std::string *) -> std::unique_ptr<LiveSessionHandle> {
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            const auto videoDoc = schema::WorkflowResponse::fromJson(videoOnlyWorkflow());
            const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
            if (!videoDoc.graph.has_value() || !videoDoc.graph->value.has_value()
                || !mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
                QFAIL("Missing fixture graph");
                return;
            }
            QString err;
            QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac6"), nullptr, nullptr, &err));
            QCOMPARE(tracker->totalOpened.load(), 1);
            {
                std::lock_guard lock(tracker->mutex);
                QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::Null);
            }
            controller.pause();
            QVERIFY(!controller.isPlaying());

            // Adding AudioOutput transitions Null -> System and preserves paused state.
            controller.onGraphEdited(mixedDoc.graph->value->get());
            QCOMPARE(tracker->totalOpened.load(), 2);
            QCOMPARE(tracker->liveInstances.load(), 1);
            {
                std::lock_guard lock(tracker->mutex);
                QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::System);
                QCOMPARE(tracker->lastOpenOptions.startPlaying, false);
            }
            QVERIFY(!controller.isPlaying());
            controller.close();
        }

        // AC2: Live admission checks local assets for graphs containing nodetool.live.VideoOut
        // without falsely rejecting live-domain nodes via finite GraphRunner::canRun().
        {
            QTemporaryDir assetRoot;
            QVERIFY(assetRoot.isValid());
            auto wf = videoOnlyWorkflow();
            auto g = wf.value(QStringLiteral("graph")).toObject();
            auto nodes = g.value(QStringLiteral("nodes")).toArray();
            nodes.append(QJsonObject{
                {"id", "src"},
                {"type", "nodetool.image.Load"},
                {"data", QJsonObject{{"image", QJsonObject{{"uri", "asset://liveimg01"}}}}},
            });
            g.insert(QStringLiteral("nodes"), nodes);
            wf.insert(QStringLiteral("graph"), g);
            const auto doc = schema::WorkflowResponse::fromJson(wf);
            if (!doc.graph.has_value() || !doc.graph->value.has_value()) {
                QFAIL("Missing asset graph");
                return;
            }
            // Asset missing locally -> rejected.
            QVERIFY(!RunController::liveAssetsAreLocal(doc.graph->value->get(), assetRoot.path()));
            // Asset present locally -> admitted even with nodetool.live.VideoOut!
            QFile f(assetRoot.filePath(QStringLiteral("liveimg01.png")));
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write("png");
            f.close();
            QVERIFY(RunController::liveAssetsAreLocal(doc.graph->value->get(), assetRoot.path()));
        }

        // AC5 & SC3: Rejected rerun closes prior active session (no background leak),
        // and finishOpenLiveSession() re-admits the current snapshot before opening.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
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
            QTRY_VERIFY(window.liveSessionActive());
            QCOMPARE(tracker->liveInstances.load(), 1);
            auto *dock = window.findChild<QDockWidget *>(QStringLiteral("live-picture-dock"));
            QVERIFY(dock && dock->isVisible());

            // AC5: Switch session project to remote without replacing document -> rejected rerun
            // MUST close the still-running prior session instead of leaving it orphaned!
            window.session()->setOpenProject(QStringLiteral("proj-remote-cloud"));
            QString err;
            QVERIFY(!window.openLiveSession(&err));
            QVERIFY(!err.isEmpty());
            QCOMPARE(tracker->liveInstances.load(), 0);
            QVERIFY(!window.liveSessionActive());
            QVERIFY(!dock->isVisible());

            // SC3: Reset to Personal, start queued openLiveSession(), then switch to remote
            // project BEFORE queued finishOpenLiveSession() runs -> re-admission must reject!
            window.session()->setOpenProject(QString{});
            QVERIFY(window.openLiveSession(&err));
            QVERIFY(window.liveOpenPending());
            window.session()->setOpenProject(QStringLiteral("proj-remote-cloud"));
            QCoreApplication::processEvents();
            QTRY_VERIFY(!window.liveOpenPending());
            QCOMPARE(tracker->liveInstances.load(), 0);
            QVERIFY(!window.liveSessionActive());
            QVERIFY(!dock->isVisible());
        }
    }

    void round3AudioRollbackDelayedReportAndShadowedAssets() {
        // AC2_4 / SC2_4: dynamic_properties overriding a shadowed missing data asset
        // (and bypassed nodes referencing missing assets) must pass local admission.
        {
            QTemporaryDir assetRoot;
            QVERIFY(assetRoot.isValid());
            QFile f(assetRoot.filePath(QStringLiteral("present_override.png")));
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write("png");
            f.close();
            QFile dotted(assetRoot.filePath(QStringLiteral("clip.v1.wav")));
            QVERIFY(dotted.open(QIODevice::WriteOnly));
            dotted.write("wav");
            dotted.close();

            const QJsonObject wf{
                {"id", "wf-shadow"},
                {"name", "Shadowed Asset"},
                {"graph", QJsonObject{
                    {"nodes", QJsonArray{
                        QJsonObject{
                            {"id", "src"},
                            {"type", "nodetool.image.Load"},
                            {"data", QJsonObject{{"image", QJsonObject{{"uri", "asset://missing_shadowed"}}}}},
                            {"dynamic_properties", QJsonObject{{"image", QJsonObject{{"uri", "asset://present_override"}}}}},
                        },
                        QJsonObject{
                            {"id", "audio_src"},
                            {"type", "nodetool.audio.Load"},
                            {"data", QJsonObject{{"audio", QJsonObject{{"asset_id", "clip.v1"}}}}},
                        },
                        QJsonObject{
                            {"id", "bypassed_src"},
                            {"type", "nodetool.image.Load"},
                            {"data", QJsonObject{{"image", QJsonObject{{"uri", "asset://missing_bypassed"}}}}},
                            {"ui_properties", QJsonObject{{"bypassed", true}}},
                        },
                        QJsonObject{
                            {"id", "vout"},
                            {"type", "nodetool.live.VideoOut"},
                            {"data", QJsonObject{{"width", 640}, {"height", 360}}},
                        },
                    }},
                    {"edges", QJsonArray{}},
                }},
            };
            const auto doc = schema::WorkflowResponse::fromJson(wf);
            if (!doc.graph.has_value() || !doc.graph->value.has_value()) {
                QFAIL("missing graph");
                return;
            }
            const auto ids = RunController::collectGraphLiveAssetIds(doc.graph->value->get());
            QCOMPARE(ids.size(), 2);
            QVERIFY(ids.contains(QStringLiteral("present_override")));
            QVERIFY(ids.contains(QStringLiteral("clip.v1")));
            QVERIFY2(RunController::liveAssetsAreLocal(doc.graph->value->get(), assetRoot.path()),
                     "SC3_8/AC2_4: dynamic_properties override + dotted legacy asset clip.v1 -> clip.v1.wav must pass");
        }

        // AC2_3 / SC2_3: Delayed valid rev N report arriving AFTER rev N+1 removed VideoOut
        // and failed compile must NOT detach the active VideoOut presenter.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            FakeLiveSession *rawFake = nullptr;
            int sentinel = 9;
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker, &rawFake](const std::shared_ptr<gr::GraphRunner> &,
                                                             const LiveSessionOpenOptions &opts,
                                                             std::string *) -> std::unique_ptr<LiveSessionHandle> {
                auto created = std::make_unique<FakeLiveSession>(tracker, opts);
                rawFake = created.get();
                return created;
            });
            LivePicturePanel panel(&qmlEngine, &state);
            panel.setSurfaceProvider([&sentinel](QWindow *) {
                LiveSurfaceTarget t;
                t.kind = LiveSurfaceKind::MetalLayer;
                t.handleA = &sentinel;
                t.width = 640;
                t.height = 360;
                return t;
            });
            const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
            const auto audioDoc = schema::WorkflowResponse::fromJson(audioOnlyWorkflow());
            if (!mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()
                || !audioDoc.graph.has_value() || !audioDoc.graph->value.has_value()) {
                QFAIL("missing graph");
                return;
            }
            QString err;
            QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac23"), &panel, nullptr, &err));
            QVERIFY(rawFake != nullptr);

            // AC3_7: Submit a genuine structural edit N (mutating VideoOut.width 1280 -> 960,
            // still retaining VideoOut) so it bypasses the fast scalar path and holds rev N.
            auto mixedEditedWf = mixedFixtureWorkflow();
            auto mixedEditedGraph = mixedEditedWf.value(QStringLiteral("graph")).toObject();
            auto editedNodes = mixedEditedGraph.value(QStringLiteral("nodes")).toArray();
            for (int i = 0; i < editedNodes.size(); ++i) {
                auto n = editedNodes[i].toObject();
                if (n.value(QStringLiteral("id")).toString() == QLatin1String("vout")) {
                    auto data = n.value(QStringLiteral("data")).toObject();
                    data.insert(QStringLiteral("width"), 960);
                    n.insert(QStringLiteral("data"), data);
                    editedNodes[i] = n;
                }
            }
            mixedEditedGraph.insert(QStringLiteral("nodes"), editedNodes);
            mixedEditedWf.insert(QStringLiteral("graph"), mixedEditedGraph);
            const auto mixedEditedDoc = schema::WorkflowResponse::fromJson(mixedEditedWf);
            if (!mixedEditedDoc.graph.has_value() || !mixedEditedDoc.graph->value.has_value()) {
                QFAIL("missing edited mixed graph");
                return;
            }
            const int updatesBeforeEditN = tracker->updateCalls.load();
            tracker->holdNextCompileReport.store(true);
            controller.onGraphEdited(mixedEditedDoc.graph->value->get());
            QVERIFY2(tracker->updateCalls.load() > updatesBeforeEditN,
                     "AC3_7: edit N must be a genuine structural update(), not a fast-path no-op");
            QVERIFY2(rawFake->hasHeldReport(),
                     "AC3_7: edit N must actually populate FakeLiveSession::heldReport_");
            // Submit edit N+1 (removes VideoOut, fails compile) — overwrites trackedNodes_!
            tracker->nextCompileFails.store(true);
            controller.onGraphEdited(audioDoc.graph->value->get());
            controller.syncNow();
            // Now delayed valid rev N report arrives!
            rawFake->publishHeldReport();
            controller.syncNow();
            QCOMPARE(tracker->detachCalls.load(), 0);
            QVERIFY2(panel.isSurfaceAttached(),
                     "AC2_3/SC2_3: delayed valid rev N report detached presenter because trackedNodes_ had rev N+1");
            controller.close();
        }

        // AC2_2 / SC2_2: Transactional audio-mode transitions in BOTH directions:
        // (1) Null -> System open failure restores Null session & surfaces error;
        // (2) System -> Null open failure restores System session & surfaces error;
        // (3) Null -> System compile rejection rolls back to Null session & surfaces diagnostic.
        {
            const auto videoDoc = schema::WorkflowResponse::fromJson(videoOnlyWorkflow());
            const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
            if (!videoDoc.graph.has_value() || !videoDoc.graph->value.has_value()
                || !mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()) {
                QFAIL("missing graph");
                return;
            }

            // (1) Null -> System open failure -> restores Null.
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                LiveSessionState state;
                LiveSessionController controller(&state);
                LiveSessionPreferences prefs;
                prefs.suppressSystemAudioOffscreen = false;
                controller.setPreferences(prefs);
                int openAttempt = 0;
                controller.setSessionFactory([tracker, &openAttempt](const std::shared_ptr<gr::GraphRunner> &,
                                                                     const LiveSessionOpenOptions &opts,
                                                                     std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                    ++openAttempt;
                    if (openAttempt == 2) {
                        if (outErr) { *outErr = "Audio device busy"; }
                        return nullptr;
                    }
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });
                QSignalSpy activeSpy(&controller, &LiveSessionController::activeChanged);
                QString err;
                QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac22-1"), nullptr, nullptr, &err));
                controller.onGraphEdited(mixedDoc.graph->value->get());
                QVERIFY2(controller.isActive(), "AC2_2/SC2_2: failed Null->System reopen destroyed working session");
                QCOMPARE(tracker->liveInstances.load(), 1);
                QCOMPARE(state.errorText(), QStringLiteral("Audio device busy"));
                // Never emitted spurious activeChanged(false) while recovering.
                QCOMPARE(activeSpy.count(), 1);
                {
                    std::lock_guard lock(tracker->mutex);
                    QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::Null);
                }
                controller.close();
            }

            // (2) System -> Null open failure -> restores System.
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                LiveSessionState state;
                LiveSessionController controller(&state);
                LiveSessionPreferences prefs;
                prefs.suppressSystemAudioOffscreen = false;
                controller.setPreferences(prefs);
                int openAttempt = 0;
                controller.setSessionFactory([tracker, &openAttempt](const std::shared_ptr<gr::GraphRunner> &,
                                                                     const LiveSessionOpenOptions &opts,
                                                                     std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                    ++openAttempt;
                    if (openAttempt == 2) {
                        if (outErr) { *outErr = "Reopen failed"; }
                        return nullptr;
                    }
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });
                QString err;
                QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac22-2"), nullptr, nullptr, &err));
                controller.onGraphEdited(videoDoc.graph->value->get());
                QVERIFY2(controller.isActive(), "AC2_2/SC2_2: failed System->Null reopen destroyed working session");
                QCOMPARE(tracker->liveInstances.load(), 1);
                QCOMPARE(state.errorText(), QStringLiteral("Reopen failed"));
                {
                    std::lock_guard lock(tracker->mutex);
                    QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::System);
                }
                controller.close();
            }

            // (3) Null -> System compile rejection -> rolls back to Null session & surfaces diagnostic.
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                LiveSessionState state;
                LiveSessionController controller(&state);
                LiveSessionPreferences prefs;
                prefs.suppressSystemAudioOffscreen = false;
                controller.setPreferences(prefs);
                controller.setSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                       const LiveSessionOpenOptions &opts,
                                                       std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });
                QString err;
                QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac22-3"), nullptr, nullptr, &err));
                tracker->nextCompileFails.store(true);
                controller.onGraphEdited(mixedDoc.graph->value->get());
                QVERIFY2(controller.isActive(), "AC2_2/SC2_2: compile rejection on audio-mode transition must roll back");
                QCOMPARE(tracker->liveInstances.load(), 1);
                QCOMPARE(state.errorText(), QStringLiteral("Compile rejected candidate plan"));
                {
                    std::lock_guard lock(tracker->mutex);
                    QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::Null);
                }
                controller.close();
            }
        }
    }

    void round4RollbackSafetyRevisionMatchingAndPreflight() {
        const auto videoDoc = schema::WorkflowResponse::fromJson(videoOnlyWorkflow());
        const auto mixedDoc = schema::WorkflowResponse::fromJson(mixedFixtureWorkflow());
        const auto audioDoc = schema::WorkflowResponse::fromJson(audioOnlyWorkflow());
        if (!videoDoc.graph.has_value() || !videoDoc.graph->value.has_value()
            || !mixedDoc.graph.has_value() || !mixedDoc.graph->value.has_value()
            || !audioDoc.graph.has_value() || !audioDoc.graph->value.has_value()) {
            QFAIL("missing fixture graphs");
            return;
        }

        // AC3_1 / SC3_1 + AC3_2 / SC3_2: Compile rejection during audio-mode transition
        // followed by rollback factory failure MUST NOT crash in syncNow(), MUST emit
        // activeChanged(false), clear live badges, hide dock, and clear coordinator owner.
        {
            // (a) Synchronous compile rejection + rollback failure on LiveSessionController.
            auto tracker = std::make_shared<FakeSessionTracker>();
            LiveSessionState state;
            LiveSessionController controller(&state);
            LiveSessionPreferences prefs;
            prefs.suppressSystemAudioOffscreen = false;
            controller.setPreferences(prefs);
            int openAttempt = 0;
            controller.setSessionFactory([tracker, &openAttempt](const std::shared_ptr<gr::GraphRunner> &,
                                                                 const LiveSessionOpenOptions &opts,
                                                                 std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                ++openAttempt;
                if (openAttempt == 3) {
                    if (outErr) { *outErr = "Rollback audio backend failed"; }
                    return nullptr;
                }
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            QSignalSpy activeSpy(&controller, &LiveSessionController::activeChanged);
            QSignalSpy nodesSpy(&controller, &LiveSessionController::liveNodesChanged);
            QString err;
            QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac31-sync"), nullptr, nullptr, &err));
            QCOMPARE(activeSpy.count(), 1);
            QCOMPARE(activeSpy.at(0).at(0).toBool(), true);
            QVERIFY(!controller.liveNodeIds().isEmpty());

            tracker->nextCompileFails.store(true);
            controller.onGraphEdited(mixedDoc.graph->value->get());
            QVERIFY2(!controller.isActive(), "AC3_1/AC3_2: failed rollback must leave controller inactive");
            QCOMPARE(openAttempt, 3);
            QCOMPARE(tracker->liveInstances.load(), 0);
            QCOMPARE(activeSpy.count(), 2);
            QCOMPARE(activeSpy.at(1).at(0).toBool(), false);
            QVERIFY(controller.liveNodeIds().isEmpty());
            QVERIFY(!state.active());
            QCOMPARE(state.errorText(), QStringLiteral("Compile rejected candidate plan"));
            QVERIFY(nodesSpy.count() >= 2);
        }

        {
            // (b) Async compile rejection (via syncNow()) + rollback failure inside EditorWindow:
            // must NOT null-deref in syncNow(), must hide dock, clear badges, and release coordinator.
            auto tracker = std::make_shared<FakeSessionTracker>();
            FakeLiveSession *latestFake = nullptr;
            int openAttempt = 0;
            EditorWindow win(nullptr, {.cloudAccount = false});
            win.resize(1280, 860);
            win.setCatalog(fixtureCatalog());
            QVERIFY(win.document()->load(videoOnlyWorkflow()).ok);
            LiveSessionPreferences prefs;
            prefs.suppressSystemAudioOffscreen = false;
            win.setLiveSessionPreferences(prefs);
            win.setLiveSessionFactory([tracker, &latestFake, &openAttempt](
                                          const std::shared_ptr<gr::GraphRunner> &,
                                          const LiveSessionOpenOptions &opts,
                                          std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                ++openAttempt;
                if (openAttempt == 3) {
                    if (outErr) { *outErr = "Rollback factory failed"; }
                    return nullptr;
                }
                auto created = std::make_unique<FakeLiveSession>(tracker, opts);
                latestFake = created.get();
                return created;
            });
            win.show();
            QCoreApplication::processEvents();
            QString err;
            QVERIFY(win.openLiveSession(&err));
            QTRY_VERIFY(win.liveSessionActive());
            auto *dock = win.findChild<QDockWidget *>(QStringLiteral("live-picture-dock"));
            QVERIFY(dock && dock->isVisible());

            // Transition Null -> System with delayed initial compile (pending).
            tracker->delayInitialCompile.store(true);
            win.liveSessionController()->onGraphEdited(mixedDoc.graph->value->get());
            QCOMPARE(openAttempt, 2);
            QVERIFY(win.liveSessionActive());
            QVERIFY(latestFake != nullptr);

            // Now async compile rejects -> triggers rollback attempt #3 which returns nullptr!
            LiveCompileReportSnapshot failReport;
            failReport.revision = 1;
            failReport.ok = false;
            failReport.diagnostics.push_back({"shader", "cycle", "Async compile rejected"});
            latestFake->publishReport(std::move(failReport));
            win.liveSessionController()->syncNow();
            QCoreApplication::processEvents();

            QCOMPARE(openAttempt, 3);
            QVERIFY2(!win.liveSessionActive(), "AC3_1/AC3_2: async rollback failure must deactivate EditorWindow");
            QCOMPARE(tracker->liveInstances.load(), 0);
            QVERIFY2(!dock->isVisible(), "AC3_2/SC3_2: terminal rollback failure must hide live dock");
            QVERIFY(win.liveSessionController()->liveNodeIds().isEmpty());
            QCOMPARE(win.liveSessionState()->errorText(), QStringLiteral("Async compile rejected"));
        }

        // AC3_3 / SC3_3: Overlapping audio-mode edits while the first candidate's compile is
        // still pending must roll back to the atomic lastAcceptedBaseline_ (graph + audioMode).
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            LiveSessionState state;
            LiveSessionController controller(&state);
            LiveSessionPreferences prefs;
            prefs.suppressSystemAudioOffscreen = false;
            controller.setPreferences(prefs);
            int openAttempt = 0;
            controller.setSessionFactory([tracker, &openAttempt](const std::shared_ptr<gr::GraphRunner> &,
                                                                 const LiveSessionOpenOptions &opts,
                                                                 std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                ++openAttempt;
                if (openAttempt == 3) {
                    if (outErr) { *outErr = "Second mode transition failed"; }
                    return nullptr;
                }
                return std::make_unique<FakeLiveSession>(tracker, opts);
            });
            QString err;
            // Accepted baseline: videoDoc + Null audio.
            QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac33"), nullptr, nullptr, &err));
            QCOMPARE(openAttempt, 1);

            // Edit 1: Null -> System with delayed initial compile (not yet accepted).
            tracker->delayInitialCompile.store(true);
            controller.onGraphEdited(mixedDoc.graph->value->get());
            QCOMPARE(openAttempt, 2);

            // Edit 2 (overlapping before Edit 1 compiles): System -> Null, factory fails (#3).
            // Rollback (#4) MUST restore original accepted baseline (videoDoc + Null), not System!
            controller.onGraphEdited(videoDoc.graph->value->get());
            QCOMPARE(openAttempt, 4);
            QVERIFY(controller.isActive());
            QCOMPARE(tracker->liveInstances.load(), 1);
            {
                std::lock_guard lock(tracker->mutex);
                QCOMPARE(tracker->lastOpenOptions.audio, LiveAudioMode::Null);
                QVERIFY(tracker->lastUpdateGraphJson.find("nodetool.live.VideoOut") != std::string::npos);
                QVERIFY(tracker->lastUpdateGraphJson.find("nodetool.audio.realtime.AudioOutput") == std::string::npos);
            }
            controller.close();
        }

        // AC3_4 / AC3_5 / SC3_4:
        // (1) Rejected revision is retired from pendingSubmissions_ and cannot match a stale report;
        // (2) Fast scalar path is disabled while a structural submission is still pending.
        {
            auto tracker = std::make_shared<FakeSessionTracker>();
            FakeLiveSession *rawFake = nullptr;
            int sentinel = 11;
            QQmlEngine qmlEngine;
            LiveSessionState state;
            LiveSessionController controller(&state);
            controller.setSessionFactory([tracker, &rawFake](const std::shared_ptr<gr::GraphRunner> &,
                                                             const LiveSessionOpenOptions &opts,
                                                             std::string *) -> std::unique_ptr<LiveSessionHandle> {
                auto created = std::make_unique<FakeLiveSession>(tracker, opts);
                rawFake = created.get();
                return created;
            });
            LivePicturePanel panel(&qmlEngine, &state);
            panel.setSurfaceProvider([&sentinel](QWindow *) {
                LiveSurfaceTarget t;
                t.kind = LiveSurfaceKind::MetalLayer;
                t.handleA = &sentinel;
                t.width = 640;
                t.height = 360;
                return t;
            });
            QString err;
            QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac34"), &panel, nullptr, &err));
            QVERIFY(rawFake != nullptr);

            // Submit rev 2 (audio-only, removes VideoOut) and reject it.
            tracker->nextCompileFails.store(true);
            controller.onGraphEdited(audioDoc.graph->value->get());
            controller.syncNow();
            QCOMPARE(tracker->detachCalls.load(), 0);
            QVERIFY(panel.isSurfaceAttached());

            // Even if a spurious ok report with rev 2 arrives later, rev 2 was retired on rejection,
            // so activeAcceptedSnapshot_ remains rev 1 (with VideoOut) and presenter stays attached!
            LiveCompileReportSnapshot spuriousRev2;
            spuriousRev2.revision = 2;
            spuriousRev2.ok = true;
            spuriousRev2.liveNodeIds = {"tone", "vca", "aout"};
            rawFake->publishReport(std::move(spuriousRev2));
            controller.syncNow();
            QCOMPARE(tracker->detachCalls.load(), 0);
            QVERIFY2(panel.isSurfaceAttached(),
                     "AC3_4/SC3_4: retired rejected revision 2 must not overwrite activeAcceptedSnapshot_");
            controller.close();
        }

        // AC4_2 / SC4_2 + AC4_1:
        // (1) Starting from an observed accepted report (lastCompileAccepted_ == true, no rejection),
        //     a pending structural submission disables the fast scalar path;
        // (2) When delayed rev 2 succeeds AFTER rev 3 failed (so pendingSubmissions_ is empty and
        //     lastCompileAccepted_ == true while trackedNodes_ holds rejected rev 3), a scalar tweak
        //     still routes through update() rather than setParam() because lastAcceptedRevision_ != nextSubmissionRevision_.
        {
            auto makeModifiedMixed = [](const QString &nodeId, const QString &field, const QJsonValue &val) {
                auto wf = mixedFixtureWorkflow();
                auto g = wf.value(QStringLiteral("graph")).toObject();
                auto nodes = g.value(QStringLiteral("nodes")).toArray();
                for (int i = 0; i < nodes.size(); ++i) {
                    auto n = nodes[i].toObject();
                    if (n.value(QStringLiteral("id")).toString() == nodeId) {
                        auto data = n.value(QStringLiteral("data")).toObject();
                        data.insert(field, val);
                        n.insert(QStringLiteral("data"), data);
                        nodes[i] = n;
                    }
                }
                g.insert(QStringLiteral("nodes"), nodes);
                wf.insert(QStringLiteral("graph"), g);
                return wf;
            };
            const auto structDoc = schema::WorkflowResponse::fromJson(
                makeModifiedMixed(QStringLiteral("vout"), QStringLiteral("width"), 960));
            const auto rejectedHeightDoc = schema::WorkflowResponse::fromJson(
                makeModifiedMixed(QStringLiteral("vout"), QStringLiteral("height"), 540));
            auto structScalarWf = makeModifiedMixed(QStringLiteral("vout"), QStringLiteral("width"), 960);
            {
                auto g = structScalarWf.value(QStringLiteral("graph")).toObject();
                auto nodes = g.value(QStringLiteral("nodes")).toArray();
                for (int i = 0; i < nodes.size(); ++i) {
                    auto n = nodes[i].toObject();
                    if (n.value(QStringLiteral("id")).toString() == QLatin1String("ctrl")) {
                        auto data = n.value(QStringLiteral("data")).toObject();
                        data.insert(QStringLiteral("value"), 0.8);
                        n.insert(QStringLiteral("data"), data);
                        nodes[i] = n;
                    }
                }
                g.insert(QStringLiteral("nodes"), nodes);
                structScalarWf.insert(QStringLiteral("graph"), g);
            }
            const auto structScalarDoc = schema::WorkflowResponse::fromJson(structScalarWf);
            auto rejectedScalarWf = makeModifiedMixed(QStringLiteral("vout"), QStringLiteral("height"), 540);
            {
                auto g = rejectedScalarWf.value(QStringLiteral("graph")).toObject();
                auto nodes = g.value(QStringLiteral("nodes")).toArray();
                for (int i = 0; i < nodes.size(); ++i) {
                    auto n = nodes[i].toObject();
                    if (n.value(QStringLiteral("id")).toString() == QLatin1String("ctrl")) {
                        auto data = n.value(QStringLiteral("data")).toObject();
                        data.insert(QStringLiteral("value"), 0.75);
                        n.insert(QStringLiteral("data"), data);
                        nodes[i] = n;
                    }
                }
                g.insert(QStringLiteral("nodes"), nodes);
                rejectedScalarWf.insert(QStringLiteral("graph"), g);
            }
            const auto rejectedScalarDoc = schema::WorkflowResponse::fromJson(rejectedScalarWf);
            const auto cleanScalarDoc = schema::WorkflowResponse::fromJson(
                makeModifiedMixed(QStringLiteral("ctrl"), QStringLiteral("value"), 0.55));
            if (!structDoc.graph.has_value() || !structDoc.graph->value.has_value()
                || !rejectedHeightDoc.graph.has_value() || !rejectedHeightDoc.graph->value.has_value()
                || !structScalarDoc.graph.has_value() || !structScalarDoc.graph->value.has_value()
                || !rejectedScalarDoc.graph.has_value() || !rejectedScalarDoc.graph->value.has_value()
                || !cleanScalarDoc.graph.has_value() || !cleanScalarDoc.graph->value.has_value()) {
                QFAIL("missing modified fixture graphs");
                return;
            }

            // (1) AC4_2 / SC4_2: Fresh accepted session (no rejection) + held structural edit rev 2.
            {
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
                QString err;
                QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac42"), nullptr, nullptr, &err));
                QVERIFY(rawFake != nullptr);
                // Sanity check: before any pending structural edit, scalar tweak takes fast setParam().
                const int sp0 = tracker->setParamCalls.load();
                const int up0 = tracker->updateCalls.load();
                controller.onGraphEdited(cleanScalarDoc.graph->value->get());
                QCOMPARE(tracker->setParamCalls.load(), sp0 + 1);
                QCOMPARE(tracker->updateCalls.load(), up0);

                // Now submit structural edit rev 2 with held report (lastCompileAccepted_ is STILL true!).
                tracker->holdNextCompileReport.store(true);
                controller.onGraphEdited(structDoc.graph->value->get());
                QVERIFY(rawFake->hasHeldReport());

                const int sp1 = tracker->setParamCalls.load();
                const int up1 = tracker->updateCalls.load();
                controller.onGraphEdited(structScalarDoc.graph->value->get());
                QCOMPARE(tracker->setParamCalls.load(), sp1);
                QCOMPARE(tracker->updateCalls.load(), up1 + 1);
                controller.close();
            }

            // (2) AC4_1: Delayed valid rev 2 arrives AFTER rev 3 failed compile.
            // pendingSubmissions_ is now empty AND lastCompileAccepted_ == true,
            // yet trackedNodes_ holds rejected rev 3 -> scalar edit MUST NOT take fast path!
            {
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
                QString err;
                QVERIFY(controller.open(mixedDoc.graph->value->get(), QStringLiteral("wf-ac41"), nullptr, nullptr, &err));
                QVERIFY(rawFake != nullptr);

                // Rev 2 (valid, held).
                tracker->holdNextCompileReport.store(true);
                controller.onGraphEdited(structDoc.graph->value->get());
                QVERIFY(rawFake->hasHeldReport());
                // Rev 3 (fails compile) -> trackedNodes_ now has vout.height = 540.
                tracker->nextCompileFails.store(true);
                controller.onGraphEdited(rejectedHeightDoc.graph->value->get());
                controller.syncNow();
                // Delayed rev 2 now arrives -> accepted, pendingSubmissions_ empty, lastCompileAccepted_ == true!
                rawFake->publishHeldReport();
                controller.syncNow();

                // Scalar tweak on top of rejected rev 3 topology MUST route via update(), not setParam()!
                const int spBefore = tracker->setParamCalls.load();
                const int upBefore = tracker->updateCalls.load();
                controller.onGraphEdited(rejectedScalarDoc.graph->value->get());
                QCOMPARE(tracker->setParamCalls.load(), spBefore);
                QCOMPARE(tracker->updateCalls.load(), upBefore + 1);
                controller.close();
            }
        }

        // SC4_1 + AC3_3 residual:
        // (1) During async syncNow() compile-rejection rollback, the rejected session MUST already
        //     be destroyed (liveInstances == 0) BEFORE the rollback factory is invoked so WP19's
        //     exclusive GPU BatchGate is released first;
        // (2) An initial open() whose compile has never succeeded must NOT seed lastAcceptedBaseline_.
        {
            // (1) SC4_1: Verify liveInstances == 0 when rollback factory runs inside syncNow().
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                FakeLiveSession *latestFake = nullptr;
                int openAttempt = 0;
                int liveInstancesDuringRollbackOpen = -1;
                LiveSessionState state;
                LiveSessionController controller(&state);
                LiveSessionPreferences prefs;
                prefs.suppressSystemAudioOffscreen = false;
                controller.setPreferences(prefs);
                controller.setSessionFactory([tracker, &latestFake, &openAttempt, &liveInstancesDuringRollbackOpen](
                                                 const std::shared_ptr<gr::GraphRunner> &,
                                                 const LiveSessionOpenOptions &opts,
                                                 std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    ++openAttempt;
                    if (openAttempt == 3) {
                        liveInstancesDuringRollbackOpen = tracker->liveInstances.load();
                    }
                    auto created = std::make_unique<FakeLiveSession>(tracker, opts);
                    latestFake = created.get();
                    return created;
                });
                QString err;
                QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-sc41"), nullptr, nullptr, &err));
                tracker->delayInitialCompile.store(true);
                controller.onGraphEdited(mixedDoc.graph->value->get());
                QCOMPARE(openAttempt, 2);
                QVERIFY(latestFake != nullptr);

                LiveCompileReportSnapshot failReport;
                failReport.revision = 1;
                failReport.ok = false;
                failReport.diagnostics.push_back({"shader", "cycle", "Async compile rejected"});
                latestFake->publishReport(std::move(failReport));
                controller.syncNow();

                QCOMPARE(openAttempt, 3);
                QCOMPARE(liveInstancesDuringRollbackOpen, 0);
                QVERIFY(controller.isActive());
                QCOMPARE(tracker->liveInstances.load(), 1);
                controller.close();
            }

            // (2) AC3_3 residual: Initial open() with delayed compile (never accepted yet)
            // -> failing audio-mode reopen must deactivate cleanly rather than restoring unaccepted graph.
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                int openAttempt = 0;
                LiveSessionState state;
                LiveSessionController controller(&state);
                LiveSessionPreferences prefs;
                prefs.suppressSystemAudioOffscreen = false;
                controller.setPreferences(prefs);
                controller.setSessionFactory([tracker, &openAttempt](const std::shared_ptr<gr::GraphRunner> &,
                                                                     const LiveSessionOpenOptions &opts,
                                                                     std::string *outErr) -> std::unique_ptr<LiveSessionHandle> {
                    ++openAttempt;
                    if (openAttempt == 2) {
                        if (outErr) { *outErr = "Audio device busy"; }
                        return nullptr;
                    }
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });
                tracker->delayInitialCompile.store(true);
                QString err;
                QVERIFY(controller.open(videoDoc.graph->value->get(), QStringLiteral("wf-ac33-unaccepted"), nullptr, nullptr, &err));
                QCOMPARE(openAttempt, 1);

                controller.onGraphEdited(mixedDoc.graph->value->get());
                QCOMPARE(openAttempt, 2);
                QVERIFY2(!controller.isActive(),
                         "AC3_3 residual: unaccepted initial open must not seed lastAcceptedBaseline_");
                QCOMPARE(tracker->liveInstances.load(), 0);
            }
        }

        // SC3_7: verifyLiveAssetsExistInDir obeys atomic cancellation flag immediately.
        {
            QTemporaryDir assetDir;
            QVERIFY(assetDir.isValid());
            QFile f(assetDir.filePath(QStringLiteral("present_asset.png")));
            QVERIFY(f.open(QIODevice::WriteOnly));
            f.write("png");
            f.close();
            const QSet<QString> ids{QStringLiteral("present_asset")};
            auto cancel = std::make_shared<std::atomic<bool>>(false);
            QVERIFY(RunController::verifyLiveAssetsExistInDir(ids, assetDir.path(), cancel));
            cancel->store(true, std::memory_order_release);
            QVERIFY2(!RunController::verifyLiveAssetsExistInDir(ids, assetDir.path(), cancel),
                     "SC3_7: cancelled preflight scan must bail out and return false");
        }

        // AC3_6 / SC3_5 + SC3_6:
        // (1) Preflight retry exhaustion fails admission explicitly (0 sessions opened, error surfaced);
        // (2) Tab B failing local-asset preflight or re-admission MUST NOT disturb Tab A's active live session.
        {
            QTemporaryDir assetDir;
            QVERIFY(assetDir.isValid());
            QFile okFile(assetDir.filePath(QStringLiteral("asset_r0.png")));
            QVERIFY(okFile.open(QIODevice::WriteOnly));
            okFile.write("png");
            okFile.close();

            const QByteArray prevAssetFolder = qgetenv("ASSET_FOLDER");
            qputenv("ASSET_FOLDER", assetDir.path().toUtf8());
            auto restoreEnv = qScopeGuard([&prevAssetFolder]() {
                if (prevAssetFolder.isNull()) {
                    qunsetenv("ASSET_FOLDER");
                } else {
                    qputenv("ASSET_FOLDER", prevAssetFolder);
                }
            });

            auto makeAssetLiveWorkflow = [](const QString &assetId) {
                auto wf = videoOnlyWorkflow();
                auto g = wf.value(QStringLiteral("graph")).toObject();
                auto nodes = g.value(QStringLiteral("nodes")).toArray();
                nodes.append(QJsonObject{
                    {"id", "src"},
                    {"type", "nodetool.image.Load"},
                    {"data", QJsonObject{{"image", QJsonObject{{"uri", QStringLiteral("asset://") + assetId}}}}},
                });
                g.insert(QStringLiteral("nodes"), nodes);
                wf.insert(QStringLiteral("graph"), g);
                return wf;
            };

            // (1) AC3_6 / SC3_5: Asset ID mutates on every preflight attempt (retries 0, 1, 2) ->
            // must fail admission explicitly instead of opening unchecked assets!
            {
                auto tracker = std::make_shared<FakeSessionTracker>();
                EditorWindow win(nullptr, {.cloudAccount = false});
                win.resize(1280, 860);
                win.setCatalog(fixtureCatalog());
                QVERIFY(win.document()->load(makeAssetLiveWorkflow(QStringLiteral("asset_r0"))).ok);
                win.setLiveSessionFactory([tracker](const std::shared_ptr<gr::GraphRunner> &,
                                                    const LiveSessionOpenOptions &opts,
                                                    std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    return std::make_unique<FakeLiveSession>(tracker, opts);
                });
                QList<int> retries;
                auto *activeTab = win.activeEditor();
                QVERIFY(activeTab != nullptr);
                QObject::connect(activeTab, &EditorWindow::liveAssetPreflightScheduled, activeTab,
                                 [&win, &retries](int retryCount) {
                                     retries.append(retryCount);
                                     const QString nextUri = QStringLiteral("asset://missing_r%1").arg(retryCount + 1);
                                     QVERIFY(win.commitFinishedEdit(
                                         QStringLiteral("src"), QStringLiteral("image"),
                                         QVariantMap{{QStringLiteral("type"), QStringLiteral("image")},
                                                     {QStringLiteral("uri"), nextUri}}));
                                 });
                win.show();
                QCoreApplication::processEvents();
                QString err;
                QVERIFY(win.openLiveSession(&err));
                QTRY_VERIFY(!win.liveOpenPending());
                QCOMPARE(retries, (QList<int>{0, 1, 2}));
                QCOMPARE(tracker->totalOpened.load(), 0);
                QVERIFY(!win.liveSessionActive());
                auto *dock = win.findChild<QDockWidget *>(QStringLiteral("live-picture-dock"));
                QVERIFY(dock && !dock->isVisible());
                QVERIFY(win.liveSessionState()->errorText().contains(QStringLiteral("changed during verification")));
            }

            // (2) SC3_6: Tab A has active live session; Tab B fails local-asset preflight
            // -> Tab A MUST remain active and undisturbed!
            {
                auto trackerA = std::make_shared<FakeSessionTracker>();
                auto trackerB = std::make_shared<FakeSessionTracker>();
                EditorWindow tabA(nullptr, {.cloudAccount = false});
                EditorWindow tabB(nullptr, {.cloudAccount = false});
                tabA.resize(1024, 720);
                tabB.resize(1024, 720);
                tabA.setCatalog(fixtureCatalog());
                tabB.setCatalog(fixtureCatalog());
                QVERIFY(tabA.document()->load(mixedFixtureWorkflow()).ok);
                QVERIFY(tabB.document()->load(makeAssetLiveWorkflow(QStringLiteral("missing_tab_b"))).ok);
                tabA.setLiveSessionFactory([trackerA](const std::shared_ptr<gr::GraphRunner> &,
                                                      const LiveSessionOpenOptions &opts,
                                                      std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    return std::make_unique<FakeLiveSession>(trackerA, opts);
                });
                tabB.setLiveSessionFactory([trackerB](const std::shared_ptr<gr::GraphRunner> &,
                                                      const LiveSessionOpenOptions &opts,
                                                      std::string *) -> std::unique_ptr<LiveSessionHandle> {
                    return std::make_unique<FakeLiveSession>(trackerB, opts);
                });
                tabA.show();
                tabB.show();
                QCoreApplication::processEvents();

                QString err;
                QVERIFY(tabA.openLiveSession(&err));
                QTRY_VERIFY(tabA.liveSessionActive());
                QCOMPARE(trackerA->liveInstances.load(), 1);
                auto *dockA = tabA.findChild<QDockWidget *>(QStringLiteral("live-picture-dock"));
                QVERIFY(dockA && dockA->isVisible());

                // Tab B starts async preflight for missing asset -> fails admission!
                QVERIFY(tabB.openLiveSession(&err));
                QTRY_VERIFY(!tabB.liveOpenPending());
                QCOMPARE(trackerB->totalOpened.load(), 0);
                QVERIFY(!tabB.liveSessionActive());

                // Tab A MUST still be running with its dock visible!
                QVERIFY2(tabA.liveSessionActive(),
                         "SC3_6: failed Tab B preflight must not prematurely close Tab A's active live session");
                QCOMPARE(trackerA->liveInstances.load(), 1);
                QVERIFY(dockA->isVisible());

                tabA.closeLiveSession();
                QCOMPARE(trackerA->liveInstances.load(), 0);
            }
        }
    }
};

QTEST_MAIN(LiveSessionUiTest)
#include "LiveSessionUiTest.moc"
