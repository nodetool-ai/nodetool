#include "LiveSessionController.h"

#include "interfaces/LiveSessionState.h"
#include "ui/LivePicturePanel.h"

#include <nodetool/graph_runner.h>
#if __has_include(<nodetool/live_session.h>)
#include <nodetool/live_session.h>
#define NT_NODE_EDITOR_HAS_LIVE_SESSION_API 1
#else
#define NT_NODE_EDITOR_HAS_LIVE_SESSION_API 0
#endif

#include <QCoreApplication>
#include <QGuiApplication>
#include <QImage>
#include <QJsonArray>    // json-boundary: live ProcessingMessage decode and scalar encoding
#include <QJsonDocument> // json-boundary: graph JSON and ProcessingMessage codec
#include <QMetaObject>
#include <QUuid>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <mutex>
#include <thread>
#include <utility>

namespace nodetool::node_editor {
namespace {

bool isBypassedNode(const schema::GraphNode &node) {
    if (!node.ui_properties.has_value() || !node.ui_properties->value.has_value()) {
        return false;
    }
    const auto &ui = node.ui_properties->value->get();
    return ui.bypassedOr(false) || ui.extras.value(QLatin1String("disabled")).toBool(false);
}

QString labelForNode(const schema::GraphNode &node) {
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
        const auto &ui = node.ui_properties->value->get();
        const QString title = ui.titleOr().trimmed();
        if (!title.isEmpty()) {
            return title;
        }
        const QString name = ui.extras.value(QLatin1String("name")).toString().trimmed();
        if (!name.isEmpty()) {
            return name;
        }
    }
    const int dot = node.type.lastIndexOf(QLatin1Char('.'));
    if (dot >= 0 && dot + 1 < node.type.size()) {
        return node.type.mid(dot + 1);
    }
    return node.id;
}

// Properties that exist only for editor UI state and are intentionally excluded
// from live runtime writable_params (e.g. MiniKeyboard octave and latch).
bool isUiOnlyLiveProperty(const QString &nodeType, const QString &field) {
    return nodeType == QLatin1String("nodetool.audio.live.MiniKeyboard")
           && (field == QLatin1String("octave") || field == QLatin1String("latch"));
}

// Normalize node property map matching kernel/normalize.cpp:
// prefer "properties" if present, else "data", then merge "dynamic_properties".
QJsonObject nodePropertiesObject(const schema::GraphNode &node) {
    QJsonObject props; // json-boundary: live graph node property map
    if (const QJsonValue existing = node.extras.value(QStringLiteral("properties")); existing.isObject()) {
        props = existing.toObject();
    } else if (node.data.has_value() && node.data->isObject()) {
        props = node.data->toObject();
    }
    if (const auto &dyn = node.dynamic_properties(); dyn.has_value() && dyn->isObject()) {
        const QJsonObject dynObj = dyn->toObject();
        for (auto it = dynObj.constBegin(); it != dynObj.constEnd(); ++it) {
            props.insert(it.key(), it.value());
        }
    }
    return props;
}

#if NT_NODE_EDITOR_HAS_LIVE_SESSION_API
// AC2_1 / SC2_1: Dependent template helpers so C++20 only instantiates the
// matching branch for both 3-arg and 4-arg readLastFrameRgba() and reports
// with or without writableParams.
template <typename ReportT>
void copyWritableParamsIfPresent(const ReportT &r, LiveCompileReportSnapshot &out) {
    if constexpr (requires { r.writableParams; }) {
        out.writableParams.reserve(r.writableParams.size());
        for (const auto &p : r.writableParams) {
            out.writableParams.push_back({p.nodeId, p.field});
        }
    }
}

template <typename SessionT>
std::vector<LiveWireValueSnapshot> copyWireValuesIfPresent(const SessionT &session) {
    std::vector<LiveWireValueSnapshot> out;
    if constexpr (requires { session.wireValues(); }) {
        const auto raw = session.wireValues();
        out.reserve(raw.size());
        for (const auto &v : raw) {
            LiveWireValueSnapshot snap;
            snap.sourceNodeId = v.sourceNodeId;
            snap.sourceHandle = v.sourceHandle;
            snap.kind = (v.kind == gr::LiveWireKind::Audio) ? LiveWireValueKind::Audio : LiveWireValueKind::Control;
            snap.value = v.value;
            snap.peak = v.peak;
            snap.rms = v.rms;
            out.push_back(std::move(snap));
        }
    }
    return out;
}

template <typename SessionT>
bool readSessionFrameRgba(const SessionT &session, std::vector<std::uint8_t> &outRgba,
                          std::uint32_t &outWidth, std::uint32_t &outHeight, int timeoutMs) {
    if constexpr (requires { session.readLastFrameRgba(outRgba, outWidth, outHeight, timeoutMs); }) {
        return session.readLastFrameRgba(outRgba, outWidth, outHeight, timeoutMs);
    } else {
        Q_UNUSED(timeoutMs);
        return session.readLastFrameRgba(outRgba, outWidth, outHeight);
    }
}

gr::LiveSurfaceDescriptor toGrSurface(const LiveSurfaceTarget &surface) {
    gr::LiveSurfaceDescriptor out;
    switch (surface.kind) {
    case LiveSurfaceKind::None:
        out.kind = gr::LiveSurfaceKind::None;
        break;
    case LiveSurfaceKind::MetalLayer:
        out.kind = gr::LiveSurfaceKind::MetalLayer;
        break;
    case LiveSurfaceKind::WindowsHwnd:
        out.kind = gr::LiveSurfaceKind::WindowsHwnd;
        break;
    case LiveSurfaceKind::XlibWindow:
        out.kind = gr::LiveSurfaceKind::XlibWindow;
        break;
    case LiveSurfaceKind::XcbWindow:
        out.kind = gr::LiveSurfaceKind::XcbWindow;
        break;
    case LiveSurfaceKind::WaylandSurface:
        out.kind = gr::LiveSurfaceKind::WaylandSurface;
        break;
    }
    out.handleA = surface.handleA;
    out.handleB = surface.handleB;
    out.windowId = surface.windowId;
    out.width = surface.width;
    out.height = surface.height;
    out.isFirstSurface = surface.isFirstSurface;
    return out;
}

// Adapter bridging LiveSessionHandle directly to gr::LiveSession (WP19).
// Thread affinity: UI thread for control methods; stats/report/wait are thread-safe.
class GraphRunnerLiveSessionHandle final : public LiveSessionHandle {
public:
    explicit GraphRunnerLiveSessionHandle(std::unique_ptr<gr::LiveSession> session)
        : session_(std::move(session)) {}
    ~GraphRunnerLiveSessionHandle() override = default;

    void update(std::string graphJson) override { session_->update(std::move(graphJson)); }
    void setParam(std::string nodeId, std::string field, std::string valueJson) override {
        session_->setParam(std::move(nodeId), std::move(field), std::move(valueJson));
    }
    void play() override { session_->play(); }
    void pause() override { session_->pause(); }
    void reset() override { session_->reset(); }
    bool attachSurface(const LiveSurfaceTarget &surface, std::string *error) override {
        return session_->attachSurface(toGrSurface(surface), error);
    }
    void resizeSurface(int width, int height) override { session_->resizeSurface(width, height); }
    void detachSurface() override { session_->detachSurface(); }

    LiveSessionStatsSnapshot stats() const override {
        const auto s = session_->stats();
        LiveSessionStatsSnapshot out;
        out.planRevision = s.planRevision;
        out.planSwaps = s.planSwaps;
        out.publishedPlans = s.publishedPlans;
        out.rejectedPlans = s.rejectedPlans;
        out.playing = s.playing;
        out.audioDeviceRunning = s.audioDeviceRunning;
        out.gpuDeviceLost = s.gpuDeviceLost;
        out.surfaceAttached = s.surfaceAttached;
        out.quanta = s.quanta;
        out.streamFrame = s.streamFrame;
        out.underruns = s.underruns;
        out.syncedParamsApplied = s.syncedParamsApplied;
        out.sinkRamps = s.sinkRamps;
        out.stateBlocks = s.stateBlocks;
        out.linkedStates = s.linkedStates;
        out.controlStateBlocks = s.controlStateBlocks;
        out.linkedControlStates = s.linkedControlStates;
        out.lastAudioPeak = s.lastAudioPeak;
        out.lastAudioRms = s.lastAudioRms;
        out.framesRendered = s.framesRendered;
        out.idleSkips = s.idleSkips;
        out.missedRefreshes = s.missedRefreshes;
        out.renderScale = s.renderScale;
        out.linkedRetainedOutputs = s.linkedRetainedOutputs;
        out.batchRunsStarted = s.batchRunsStarted;
        out.batchRunsCompleted = s.batchRunsCompleted;
        out.batchRunsFailed = s.batchRunsFailed;
        out.batchRunsInFlight = s.batchRunsInFlight;
        out.slotUpdatesPublished = s.slotUpdatesPublished;
        out.sessionTextureBytes = s.sessionTextureBytes;
        out.streamSlotUnderruns = s.streamSlotUnderruns;
        return out;
    }

    std::vector<LiveWireValueSnapshot> wireValues() const override {
        return copyWireValuesIfPresent(*session_);
    }

    LiveCompileReportSnapshot lastCompileReport() const override {
        const auto r = session_->lastCompileReport();
        LiveCompileReportSnapshot out;
        out.revision = r.revision;
        out.ok = r.ok;
        out.liveNodeIds = r.liveNodeIds;
        out.batchRegionIds = r.batchRegionIds;
        out.stoppedNodes.reserve(r.stoppedNodes.size());
        for (const auto &s : r.stoppedNodes) {
            out.stoppedNodes.push_back({s.nodeId, s.reason, s.detail});
        }
        out.diagnostics.reserve(r.diagnostics.size());
        for (const auto &d : r.diagnostics) {
            out.diagnostics.push_back({d.nodeId, d.reason, d.detail});
        }
        copyWritableParamsIfPresent(r, out);
        return out;
    }

    bool waitForRevision(std::uint64_t revision, int timeoutMs) const override {
        return session_->waitForRevision(revision, timeoutMs);
    }
    bool waitForSlotVersion(const std::string &slotId, std::uint64_t minVersion, int timeoutMs) const override {
        return session_->waitForSlotVersion(slotId, minVersion, timeoutMs);
    }
    bool readLastFrameRgba(std::vector<std::uint8_t> &outRgba, std::uint32_t &outWidth,
                           std::uint32_t &outHeight, int timeoutMs) const override {
        return readSessionFrameRgba(*session_, outRgba, outWidth, outHeight, timeoutMs);
    }

private:
    std::unique_ptr<gr::LiveSession> session_;
};
#endif

}  // namespace

std::vector<LiveAudioDeviceInfo> listGraphRunnerAudioOutputDevices(std::string *error) {
    if (error) {
        error->clear();
    }
#if NT_NODE_EDITOR_HAS_LIVE_SESSION_API
    const auto devices = gr::listLiveAudioOutputDevices(error);
    std::vector<LiveAudioDeviceInfo> result;
    result.reserve(devices.size());
    for (const auto &d : devices) {
        LiveAudioDeviceInfo info;
        info.name = d.name;
        info.isDefault = d.isDefault;
        info.defaultSampleRate = d.defaultSampleRate;
        info.channels = d.channels;
        result.push_back(std::move(info));
    }
    return result;
#else
    if (error) {
        *error = "Audio device enumeration is not available in this build.";
    }
    return {};
#endif
}

std::unique_ptr<LiveSessionHandle> openGraphRunnerLiveSession(
    const std::shared_ptr<gr::GraphRunner> &runner,
    const LiveSessionOpenOptions &options,
    std::string *error) {
    if (!runner) {
        if (error) {
            *error = "Local graph runner is not ready.";
        }
        return nullptr;
    }
#if NT_NODE_EDITOR_HAS_LIVE_SESSION_API
    gr::LiveOptions grOpts;
    grOpts.sessionId = options.sessionId;
    grOpts.workflowId = options.workflowId;
    if (options.surface.valid()) {
        grOpts.target = gr::PresentTarget::fromSurface(toGrSurface(options.surface));
    } else {
        grOpts.target = gr::PresentTarget::texture();
    }
    grOpts.sampleRate = options.sampleRate;
    grOpts.audio = options.audio == LiveAudioMode::System ? gr::AudioBackend::System : gr::AudioBackend::Null;
    grOpts.audioDeviceName = options.audioDeviceName;
    grOpts.frameRate = options.useDisplayFrameRate ? gr::FrameRate::fromDisplay()
                                                   : gr::FrameRate::fixed(options.fixedFps);
    grOpts.width = options.width;
    grOpts.height = options.height;
    grOpts.seed = options.seed;
    grOpts.textureBudgetBytes = options.textureBudgetBytes;
    grOpts.startPlaying = options.startPlaying;
    grOpts.adaptiveQuality = options.adaptiveQuality;
    grOpts.onMessage = options.onMessage;

    auto session = runner->openLive(std::move(grOpts), error);
    if (!session) {
        return nullptr;
    }
    return std::make_unique<GraphRunnerLiveSessionHandle>(std::move(session));
#else
    Q_UNUSED(options);
    if (error) {
        *error = "GraphRunner::openLive is not available in this build (WP19 header missing).";
    }
    return nullptr;
#endif
}

// Single background worker for offscreen frame readback (S12, AC7, SC7).
//
// Thread affinity & ownership (native/AGENTS.md Rules #1, #9, #10, #12):
// - Public methods (trigger, stopAndJoin) are called strictly on the UI thread.
// - All shared worker state lives in `ReadbackState` held by std::shared_ptr so
//   the background std::thread never captures raw `this`.
// - `stopAndJoin()` sets `cancelled` + `stop`, wakes the worker, and joins it
//   before LiveSessionController releases `session_` or `runner_`.
struct LiveSessionController::ReadbackWorker final {
    static constexpr int kReadbackTimeoutMs = 200;

    struct State {
        std::mutex mutex;
        std::condition_variable cv;
        bool stop = false;                           // guarded by mutex
        bool requested = false;                      // guarded by mutex
        std::shared_ptr<LiveSessionHandle> session;  // guarded by mutex
        std::weak_ptr<MessageBridge> bridge;         // guarded by mutex
        std::atomic<bool> inFlight{false};
        std::atomic<bool> cancelled{false};
    };

    std::shared_ptr<State> state = std::make_shared<State>();
    std::thread thread; // owned and joined on UI thread

    ReadbackWorker() = default;
    ReadbackWorker(const ReadbackWorker &) = delete;
    ReadbackWorker &operator=(const ReadbackWorker &) = delete;
    ReadbackWorker(ReadbackWorker &&) = delete;
    ReadbackWorker &operator=(ReadbackWorker &&) = delete;

    ~ReadbackWorker() {
        try {
            stopAndJoin();
        } catch (...) {
            std::fputs("LiveSessionController::ReadbackWorker::~ReadbackWorker caught exception\n", stderr);
        }
    }

    bool trigger(std::shared_ptr<LiveSessionHandle> sess, std::weak_ptr<MessageBridge> br) {
        if (!sess || state->inFlight.exchange(true, std::memory_order_acq_rel)) {
            return false;
        }
        state->cancelled.store(false, std::memory_order_release);
        if (!thread.joinable()) {
            {
                std::lock_guard lock(state->mutex);
                state->stop = false;
            }
            thread = std::thread([st = state]() { run(st); });
        }
        {
            std::lock_guard lock(state->mutex);
            state->session = std::move(sess);
            state->bridge = std::move(br);
            state->requested = true;
        }
        state->cv.notify_one();
        return true;
    }

    void stopAndJoin() {
        state->cancelled.store(true, std::memory_order_release);
        {
            std::lock_guard lock(state->mutex);
            state->stop = true;
            state->requested = false;
            state->session.reset();
            state->bridge.reset();
        }
        state->cv.notify_one();
        if (thread.joinable()) {
            thread.join();
        }
        state->inFlight.store(false, std::memory_order_release);
    }

private:
    static void run(const std::shared_ptr<State> &st) {
        for (;;) {
            std::shared_ptr<LiveSessionHandle> localSession;
            std::weak_ptr<MessageBridge> localBridge;
            {
                std::unique_lock lock(st->mutex);
                st->cv.wait(lock, [&st]() { return st->stop || st->requested; });
                if (st->stop) {
                    return;
                }
                st->requested = false;
                localSession = std::move(st->session);
                localBridge = std::move(st->bridge);
            }
            if (localSession && !st->cancelled.load(std::memory_order_acquire)) {
                try {
                    std::vector<std::uint8_t> rgba;
                    std::uint32_t w = 0;
                    std::uint32_t h = 0;
                    if (localSession->readLastFrameRgba(rgba, w, h, kReadbackTimeoutMs)
                        && !st->cancelled.load(std::memory_order_acquire)
                        && w > 0 && h > 0 && w <= 16384u && h <= 16384u
                        && rgba.size() >= static_cast<std::size_t>(w) * static_cast<std::size_t>(h) * 4u) {
                        const auto stride = static_cast<qsizetype>(w) * 4;
                        const QImage view(rgba.data(), static_cast<int>(w), static_cast<int>(h),
                                          stride, QImage::Format_RGBA8888);
                        QImage copy = view.copy();
                        if (auto *app = QCoreApplication::instance()) {
                            QMetaObject::invokeMethod(
                                app,
                                [localBridge, copy = std::move(copy)]() noexcept {
                                    try {
                                        if (const auto locked = localBridge.lock(); locked && locked->owner) {
                                            locked->owner->deliverOffscreenFrame(copy);
                                        }
                                    } catch (...) {
                                        std::fputs("LiveSessionController offscreen frame delivery caught exception\n", stderr);
                                    }
                                },
                                Qt::QueuedConnection);
                        }
                    }
                } catch (...) {
                    std::fputs("LiveSessionController offscreen readback caught exception\n", stderr);
                }
            }
            localSession.reset();
            st->inFlight.store(false, std::memory_order_release);
        }
    }
};

LiveSessionController::LiveSessionController(LiveSessionState *state, QObject *parent)
    : QObject(parent),
      state_(state),
      factory_(openGraphRunnerLiveSession),
      readbackWorker_(std::make_unique<ReadbackWorker>()) {
    // Single UI clock (PERFORMANCE.md rule 43): ~16.7 Hz live wire telemetry,
    // with stats/compile/readback refreshed every 4th tick (~4 Hz, design 14.1).
    pollTimer_.setInterval(60);
    connect(&pollTimer_, &QTimer::timeout, this, &LiveSessionController::onPollTick);

    if (state_) {
        connect(state_, &LiveSessionState::playRequested, this, &LiveSessionController::play);
        connect(state_, &LiveSessionState::pauseRequested, this, &LiveSessionController::pause);
        connect(state_, &LiveSessionState::resetRequested, this, &LiveSessionController::reset);
        connect(state_, &LiveSessionState::stopRequested, this, &LiveSessionController::close);
    }
}

LiveSessionController::~LiveSessionController() {
    try {
        close();
    } catch (...) {
        qWarning("LiveSessionController::~LiveSessionController caught exception during cleanup");
    }
}

bool LiveSessionController::isLiveOutputNodeType(const QString &type) {
    return type == QLatin1String("nodetool.live.VideoOut")
           || type == QLatin1String("nodetool.audio.realtime.AudioOutput");
}

bool LiveSessionController::hasVideoOutput(const schema::Graph &graph) {
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (!isBypassedNode(node) && node.type == QLatin1String("nodetool.live.VideoOut")) {
            return true;
        }
    }
    return false;
}

bool LiveSessionController::hasAudioOutput(const schema::Graph &graph) {
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (!isBypassedNode(node) && node.type == QLatin1String("nodetool.audio.realtime.AudioOutput")) {
            return true;
        }
    }
    return false;
}

bool LiveSessionController::hasLiveOutput(const schema::Graph &graph) {
    return hasVideoOutput(graph) || hasAudioOutput(graph);
}

QSize LiveSessionController::sessionPictureSize(const schema::Graph &graph, QSize defaultSize) {
    // Q4: Picture size is a session setting, read from VideoOut if configured,
    // decoupled from the container window size.
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (isBypassedNode(node) || node.type != QLatin1String("nodetool.live.VideoOut")) {
            continue;
        }
        const QJsonObject props = nodePropertiesObject(node); // json-boundary: VideoOut dimensions
        const int w = props.value(QStringLiteral("width")).toInt(0);
        const int h = props.value(QStringLiteral("height")).toInt(0);
        if (w > 0 && h > 0) {
            return QSize(w, h);
        }
    }
    return defaultSize;
}

std::string LiveSessionController::serializeGraphJson(const schema::Graph &graph) {
    // Normalize editor GraphNode::toJson() ("data" + "dynamic_properties") to
    // compiler-expected "properties" (matching kernel/normalize.cpp:85-97) and
    // filter bypassed nodes + their incident edges consistently with hasLiveOutput().
    QJsonObject root = graph.toJson(); // json-boundary: live graph snapshot
    QSet<QString> activeNodeIds;
    QJsonArray normalizedNodes; // json-boundary: live graph snapshot
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (isBypassedNode(node)) {
            continue;
        }
        activeNodeIds.insert(node.id);
        QJsonObject obj = node.toJson(); // json-boundary: live graph snapshot
        obj.insert(QStringLiteral("properties"), nodePropertiesObject(node));
        obj.remove(QStringLiteral("data"));
        normalizedNodes.append(obj);
    }

    QJsonArray filteredEdges; // json-boundary: live graph snapshot
    for (const auto &edgeBox : graph.edges) {
        const auto &edge = edgeBox.get();
        if (activeNodeIds.contains(edge.source) && activeNodeIds.contains(edge.target)) {
            filteredEdges.append(edge.toJson());
        }
    }

    root.insert(QStringLiteral("nodes"), normalizedNodes);
    root.insert(QStringLiteral("edges"), filteredEdges);
    return QJsonDocument(root).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: live graph snapshot
}

void LiveSessionController::setSessionFactory(LiveSessionFactory factory) {
    factory_ = factory ? std::move(factory) : LiveSessionFactory(openGraphRunnerLiveSession);
}

void LiveSessionController::setPreferences(const LiveSessionPreferences &preferences) {
    preferences_ = preferences;
}

bool LiveSessionController::applyAudioPreferences(const LiveSessionPreferences &preferences, QString *error) {
    const LiveSessionPreferences previousPrefs = preferences_;
    const LiveAudioMode previousMode = activeAudioMode_;
    preferences_ = preferences;
    if (!session_) {
        return true;
    }

    const schema::Graph currentGraph = lastAcceptedBaseline_.has_value()
                                           ? lastAcceptedBaseline_->graph
                                           : lastSubmittedGraph_;
    const bool hasAudio = hasAudioOutput(currentGraph);
    const LiveAudioMode desiredAudio = resolveAudioMode(hasAudio);
    const int desiredSampleRate = preferences_.sampleRate.value_or(44100);
    std::string desiredDeviceName;
    if (const QString audioDeviceEnv = qEnvironmentVariable("NODETOOL_LIVE_AUDIO_DEVICE").trimmed();
        !audioDeviceEnv.isEmpty()) {
        desiredDeviceName = audioDeviceEnv.toStdString();
    } else {
        desiredDeviceName = preferences_.audioDeviceName;
    }

    if (!hasAudio && desiredSampleRate == sampleRate_) {
        return true;
    }
    const bool audioChanged = desiredAudio != activeAudioMode_
                              || desiredSampleRate != sampleRate_
                              || (desiredAudio == LiveAudioMode::System && desiredDeviceName != activeAudioDeviceName_);
    if (!audioChanged) {
        return true;
    }

    const bool wasPlaying = playing_;
    auto *savedPanel = panel_.data();
    auto savedRunner = runner_;
    const QString savedWorkflowId = activeWorkflowId_;
    const std::optional<AcceptedBaseline> savedBaseline = lastAcceptedBaseline_;

    std::optional<PendingAudioRollback> rollback;
    if (savedBaseline.has_value()) {
        rollback = PendingAudioRollback{savedBaseline->audioMode, savedBaseline->graph, wasPlaying};
    }
    QString reopenErr;
    if (openInternal(currentGraph, savedWorkflowId, savedPanel, savedRunner, desiredAudio,
                     wasPlaying, /*suppressDeactivate=*/true, std::move(rollback), &reopenErr)) {
        return true;
    }

    // Reopen failed (for example, selected audio device is unavailable): restore prior
    // preferences and live session so playback continues without dropping the session.
    preferences_ = previousPrefs;
    if (error) {
        *error = reopenErr;
    }
    if (!announcedActive_) {
        return false;
    }
    const schema::Graph &rollbackGraph = savedBaseline.has_value() ? savedBaseline->graph : currentGraph;
    const LiveAudioMode rollbackMode = savedBaseline.has_value() ? savedBaseline->audioMode : previousMode;
    if (openInternal(rollbackGraph, savedWorkflowId, savedPanel, savedRunner,
                     rollbackMode, wasPlaying, /*suppressDeactivate=*/true,
                     std::nullopt, nullptr)) {
        lastError_ = reopenErr;
        if (state_) {
            state_->setCandidateError(lastError_);
        }
        if (!lastError_.isEmpty()) {
            emit errorOccurred(lastError_);
        }
        return false;
    }
    closeInternal(/*emitDeactivate=*/true, /*resetUiState=*/true);
    lastError_ = reopenErr;
    if (state_) {
        state_->setSessionState(false, false, tr("Error"), lastError_);
    }
    if (!lastError_.isEmpty()) {
        emit errorOccurred(lastError_);
    }
    return false;
}

LiveAudioMode LiveSessionController::resolveAudioMode(bool hasAudio) const {
    if (preferences_.audioMode.has_value()) {
        return *preferences_.audioMode;
    }
    const bool offscreen = preferences_.suppressSystemAudioOffscreen
                           && QGuiApplication::platformName() == QLatin1String("offscreen");
    const bool nullAudioEnv = qEnvironmentVariable("NODETOOL_LIVE_NULL_AUDIO") == QLatin1String("1");
    if (!hasAudio || offscreen || nullAudioEnv) {
        return LiveAudioMode::Null;
    }
    return LiveAudioMode::System;
}

LiveSessionController::SubmittedSnapshot LiveSessionController::makeSubmittedSnapshot(const schema::Graph &graph) {
    SubmittedSnapshot snap;
    snap.graph = graph;
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (isBypassedNode(node)) {
            continue;
        }
        snap.nodeTypesById.insert(node.id, node.type);
        if (node.type == QLatin1String("nodetool.live.VideoOut")) {
            snap.videoOutNodeIds.insert(node.id);
        }
    }
    return snap;
}

bool LiveSessionController::open(const schema::Graph &graph, const QString &workflowId, LivePicturePanel *panel,
                                 std::shared_ptr<gr::GraphRunner> runner, QString *error) {
    return openInternal(graph, workflowId, panel, std::move(runner), std::nullopt,
                        preferences_.startPlaying, /*suppressDeactivate=*/false, std::nullopt, error);
}

bool LiveSessionController::openInternal(const schema::Graph &graph, const QString &workflowId, LivePicturePanel *panel,
                                         std::shared_ptr<gr::GraphRunner> runner,
                                         std::optional<LiveAudioMode> forcedAudioMode,
                                         bool startPlaying, bool suppressDeactivate,
                                         std::optional<PendingAudioRollback> audioRollback, QString *error) {
    closeInternal(/*emitDeactivate=*/!suppressDeactivate, /*resetUiState=*/!suppressDeactivate);

    if (!hasLiveOutput(graph)) {
        const QString msg = tr("Graph has no active live output node.");
        if (error) {
            *error = msg;
        }
        if (state_) {
            state_->setSessionState(false, false, tr("Error"), msg);
        }
        emit errorOccurred(msg);
        return false;
    }

    panel_ = panel;
    activeWorkflowId_ = workflowId;
    sessionSize_ = preferences_.pictureSize.value_or(sessionPictureSize(graph));
    sampleRate_ = preferences_.sampleRate.value_or(44100);

    LiveSessionOpenOptions opts;
    opts.sessionId = QUuid::createUuid().toString(QUuid::WithoutBraces).toStdString();
    opts.workflowId = workflowId.toStdString();
    opts.width = std::max(1, sessionSize_.width());
    opts.height = std::max(1, sessionSize_.height());
    opts.sampleRate = sampleRate_;
    opts.startPlaying = startPlaying;
    opts.adaptiveQuality = preferences_.adaptiveQuality;

    const bool hasVideo = hasVideoOutput(graph);
    const bool hasAudio = hasAudioOutput(graph);
    needsVideoSurface_ = hasVideo;
    activeHasVideoOutput_ = hasVideo;
    activeHasAudioOutput_ = hasAudio;
    pendingHasVideoOutput_ = hasVideo;
    opts.audio = forcedAudioMode.value_or(resolveAudioMode(hasAudio));
    activeAudioMode_ = opts.audio;
    if (const QString audioDeviceEnv = qEnvironmentVariable("NODETOOL_LIVE_AUDIO_DEVICE").trimmed();
        !audioDeviceEnv.isEmpty()) {
        opts.audioDeviceName = audioDeviceEnv.toStdString();
    } else if (!preferences_.audioDeviceName.empty()) {
        opts.audioDeviceName = preferences_.audioDeviceName;
    }
    activeAudioDeviceName_ = opts.audioDeviceName;

    // S11: Only request a native GPU surface when the graph has a VideoOut sink.
    if (hasVideo && panel_ && !preferences_.forceTextureTarget) {
        opts.surface = panel_->ensureNativeSurface();
        // A12 / S6: When a native surface is required (non-offscreen platform or
        // custom surface provider) and cannot be created, fail explicitly rather
        // than silently presenting a blank unreadable texture target.
        const bool requiresNativeSurface = !panel_->isOffscreenPlatform() || panel_->hasCustomSurfaceProvider();
        if (requiresNativeSurface && !opts.surface.valid()) {
            const QString msg = tr("Could not create a native presentation surface for the live picture window.");
            lastError_ = msg;
            if (error) {
                *error = msg;
            }
            if (state_) {
                state_->setSessionState(false, false, tr("Error"), msg);
            }
            emit errorOccurred(msg);
            panel_.clear();
            return false;
        }
    }

    // Native-rules #11, #12: worker threads never touch QObject/QPointer or raw `this`.
    // Bridge owner is only read/written on the UI thread.
    bridge_ = std::make_shared<MessageBridge>();
    bridge_->owner = this;
    const std::weak_ptr<MessageBridge> weakBridge = bridge_;
    opts.onMessage = [weakBridge](const std::string &message) {
        auto *app = QCoreApplication::instance();
        if (!app) {
            return;
        }
        const QByteArray payload(message.data(), static_cast<qsizetype>(message.size()));
        QMetaObject::invokeMethod(
            app,
            [weakBridge, payload]() noexcept {
                try {
                    if (const auto locked = weakBridge.lock(); locked && locked->owner) {
                        locked->owner->handleSessionMessage(payload);
                    }
                } catch (...) {
                    std::fputs("LiveSessionController queued message handler caught exception\n", stderr);
                }
            },
            Qt::QueuedConnection);
    };

    // Keep runner_ alive for the lifetime of session_ (RT-F50).
    runner_ = std::move(runner);

    std::string openError;
    auto handle = factory_(runner_, opts, &openError);
    if (!handle) {
        if (panel_ && opts.surface.valid()) {
            panel_->detachSurfaceNow();
        }
        runner_.reset();
        const QString msg = openError.empty() ? tr("Failed to open live session.") : QString::fromStdString(openError);
        lastError_ = msg;
        if (error) {
            *error = msg;
        }
        if (!suppressDeactivate) {
            if (state_) {
                state_->setSessionState(false, false, tr("Error"), msg);
            }
            emit errorOccurred(msg);
        }
        return false;
    }

    session_ = std::shared_ptr<LiveSessionHandle>(std::move(handle));
    ++sessionGeneration_;
    surfaceAttached_ = opts.surface.valid();
    playing_ = opts.startPlaying;
    lastError_.clear();
    nextSubmissionRevision_ = 0;
    lastAcceptedRevision_ = 0;
    lastReportRevision_ = 0;
    lastReportOk_ = true;
    lastCompileAccepted_ = true;
    lastReportDiagCount_ = 0;
    lastRequestedReadbackFrame_ = 0;
    activeWritableParams_.clear();
    activeDrafts_.clear();
    pendingSubmissions_.clear();
    pendingAudioRollback_ = std::move(audioRollback);
    pollingSuspended_ = panel_ && !panel_->isVisible();

    if (panel_) {
        const QPointer<LiveSessionController> self(this);
        panel_->setDetachCallback([self]() {
            if (self) {
                self->detachSurface();
            }
        });
        connect(panel_, &LivePicturePanel::surfaceResized, this, [self](int w, int h) {
            if (self && self->session_ && self->surfaceAttached_) {
                self->session_->resizeSurface(w, h);
            }
        });
        connect(panel_, &LivePicturePanel::surfaceRecreated, this, [self]() {
            if (self) {
                self->reattachSurface();
            }
        });
        connect(panel_, &LivePicturePanel::panelVisibilityChanged, this, [self](bool visible) {
            if (self) {
                self->setPollingSuspended(!visible);
            }
        });
    }

    snapshotGraph(graph);
    lastSubmittedGraph_ = graph;
    auto initialSnap = makeSubmittedSnapshot(graph);
    if (!pendingAudioRollback_.has_value()) {
        // AC3_3 / SC3_3: Do not seed lastAcceptedBaseline_ until applyCompileReport()
        // confirms report.ok == true so an initially rejected graph never becomes a baseline.
        activeAcceptedSnapshot_ = initialSnap;
    }
    pendingSubmissions_.emplace(++nextSubmissionRevision_, std::move(initialSnap));
    session_->update(serializeGraphJson(graph));

    if (state_) {
        state_->setSessionState(true, playing_, playing_ ? tr("Playing") : tr("Paused"));
    }
    if (!pollingSuspended_) {
        pollTimer_.start();
    }
    syncNow();
    if (!suppressDeactivate && session_) {
        announcedActive_ = true;
        emit activeChanged(true);
    }
    return session_ != nullptr;
}

void LiveSessionController::onGraphEdited(const schema::Graph &graph) {
    if (!session_) {
        return;
    }
    if (!hasLiveOutput(graph)) {
        close();
        return;
    }

    // AC6 / AC2_2 / AC3_2 / AC3_3: Transactional audio-mode transition when adding
    // or removing AudioOutput changes Null <-> System. Always rolls back to the
    // atomic lastAcceptedBaseline_ (graph + audioMode) so overlapping mode edits
    // never corrupt the rollback baseline.
    const LiveAudioMode desiredAudio = resolveAudioMode(hasAudioOutput(graph));
    if (desiredAudio != activeAudioMode_) {
        const bool wasPlaying = playing_;
        auto *savedPanel = panel_.data();
        auto savedRunner = runner_;
        const QString savedWorkflowId = activeWorkflowId_;
        const std::optional<AcceptedBaseline> savedBaseline = lastAcceptedBaseline_;

        std::optional<PendingAudioRollback> rollback;
        if (savedBaseline.has_value()) {
            rollback = PendingAudioRollback{savedBaseline->audioMode, savedBaseline->graph, wasPlaying};
        }
        QString reopenErr;
        if (!openInternal(graph, savedWorkflowId, savedPanel, savedRunner, desiredAudio,
                          wasPlaying, /*suppressDeactivate=*/true, std::move(rollback), &reopenErr)) {
            // If syncNow() inside openInternal() already rolled back and deactivated on terminal
            // compile rejection + rollback failure, do not retry rollback or overwrite lastError_.
            if (!announcedActive_) {
                return;
            }
            // Reopen failed before new handle could be created: restore last accepted baseline.
            if (savedBaseline.has_value()
                && openInternal(savedBaseline->graph, savedWorkflowId, savedPanel, savedRunner,
                                savedBaseline->audioMode, wasPlaying, /*suppressDeactivate=*/true,
                                std::nullopt, nullptr)) {
                lastError_ = reopenErr;
                if (state_) {
                    state_->setCandidateError(lastError_);
                }
                if (!lastError_.isEmpty()) {
                    emit errorOccurred(lastError_);
                }
                return;
            }
            // AC3_2 / SC3_2: Both replacement and rollback failed -> full deactivation so
            // announcedActive_ emits activeChanged(false), clearing dock, badges, and coordinator.
            closeInternal(/*emitDeactivate=*/true, /*resetUiState=*/true);
            lastError_ = reopenErr;
            if (state_) {
                state_->setSessionState(false, false, tr("Error"), lastError_);
            }
            if (!lastError_.isEmpty()) {
                emit errorOccurred(lastError_);
            }
        }
        return;
    }

    // SC4: Defer video presenter detach/attach until the candidate compile
    // actually succeeds so a rejected candidate never tears down the active picture.
    pendingHasVideoOutput_ = hasVideoOutput(graph);

    const bool topoChanged = topologyChanged(graph);
    // AC3_5 / AC4_1: Only take the fast scalar path when the latest submitted
    // topology is the accepted topology (no pending submissions and no newer
    // rejected revision sitting in trackedNodes_), keeping lastAcceptedBaseline_ aligned.
    if (!topoChanged && lastCompileAccepted_ && pendingSubmissions_.empty()
        && lastAcceptedRevision_ == nextSubmissionRevision_ && !activeWritableParams_.isEmpty()) {
        // A3: Only confirmed writable parameter bindings take the setParam() fast
        // path; structural or unknown numeric edits (e.g. Delay.delay_frames or
        // VideoOut.width) flow through update() so the compiler recompiles.
        struct ScalarEdit {
            QString nodeId;
            QString field;
            QJsonValue value;
            std::string valueJson;
        };
        QList<ScalarEdit> scalarEdits;
        bool canUseFastParamPath = true;

        for (const auto &nodeBox : graph.nodes) {
            const auto &node = nodeBox.get();
            const auto it = trackedNodes_.constFind(node.id);
            if (it == trackedNodes_.constEnd()) {
                canUseFastParamPath = false;
                break;
            }
            const QJsonObject nextData = nodePropertiesObject(node); // json-boundary: dynamic node property map
            if (nextData == it->data) {
                continue;
            }
            if (!liveNodeIds_.contains(node.id)) {
                canUseFastParamPath = false;
                break;
            }
            QSet<QString> keys;
            for (auto k = it->data.begin(); k != it->data.end(); ++k) {
                keys.insert(k.key());
            }
            for (auto k = nextData.begin(); k != nextData.end(); ++k) {
                keys.insert(k.key());
            }
            for (const auto &key : keys) {
                const QJsonValue oldVal = it->data.value(key);
                const QJsonValue newVal = nextData.value(key);
                if (oldVal == newVal) {
                    continue;
                }
                if (isUiOnlyLiveProperty(node.type, key)) {
                    continue;
                }
                if (!activeWritableParams_.contains({node.id, key})) {
                    canUseFastParamPath = false;
                    break;
                }
                const auto encoded = serializeScalarParam(newVal);
                if (!encoded.has_value()) {
                    canUseFastParamPath = false;
                    break;
                }
                scalarEdits.push_back({node.id, key, newVal, *encoded});
            }
            if (!canUseFastParamPath) {
                break;
            }
        }

        if (canUseFastParamPath) {
            snapshotGraph(graph);
            lastSubmittedGraph_ = graph;
            if (!scalarEdits.empty() && lastAcceptedBaseline_.has_value()) {
                lastAcceptedBaseline_->graph = graph;
                activeAcceptedSnapshot_.graph = graph;
            }
            // Order multi-param edits cleanly: send gate-off before pitch/velocity
            // changes and pitch/velocity before gate-on so synths never glitch.
            if (scalarEdits.size() > 1) {
                std::stable_sort(scalarEdits.begin(), scalarEdits.end(), [](const ScalarEdit &a, const ScalarEdit &b) {
                    auto rank = [](const ScalarEdit &e) -> int {
                        if (e.field == QLatin1String("gate")) {
                            return e.value.toDouble(0.0) >= 0.5 ? 2 : 0;
                        }
                        return 1;
                    };
                    return rank(a) < rank(b);
                });
            }
            for (const auto &edit : scalarEdits) {
                const QPair<QString, QString> paramKey{edit.nodeId, edit.field};
                const auto draftIt = activeDrafts_.find(paramKey);
                const bool alreadyPushed = (draftIt != activeDrafts_.end() && draftIt.value() == edit.value);
                if (draftIt != activeDrafts_.end()) {
                    activeDrafts_.erase(draftIt);
                }
                if (!alreadyPushed) {
                    session_->setParam(edit.nodeId.toStdString(), edit.field.toStdString(), edit.valueJson);
                }
            }
            return;
        }
    }

    activeDrafts_.clear();
    snapshotGraph(graph);
    lastSubmittedGraph_ = graph;
    while (pendingSubmissions_.size() >= 64) {
        pendingSubmissions_.erase(pendingSubmissions_.begin());
    }
    pendingSubmissions_.emplace(++nextSubmissionRevision_, makeSubmittedSnapshot(graph));
    session_->update(serializeGraphJson(graph));
}

void LiveSessionController::onParamDraft(const QString &nodeId, const QString &field, const QJsonValue &value) {
    if (!session_ || nodeId.isEmpty() || field.isEmpty()) {
        return;
    }
    // A3: Only confirmed writable parameter bindings take the setParam() draft path.
    if (!activeWritableParams_.contains({nodeId, field})) {
        return;
    }
    const auto encoded = serializeScalarParam(value);
    if (!encoded.has_value()) {
        return;
    }
    // A10 / S7: Keep draft previews separate from committed trackedNodes_ values
    // so Escape / gesture cancellation can restore the committed value cleanly.
    activeDrafts_.insert({nodeId, field}, value);
    session_->setParam(nodeId.toStdString(), field.toStdString(), *encoded);
}

void LiveSessionController::onParamDraftBatch(const QString &nodeId,
                                              const QVector<QPair<QString, QJsonValue>> &updates) {
    if (!session_ || nodeId.isEmpty() || updates.isEmpty()) {
        return;
    }
    for (const auto &[field, value] : updates) {
        onParamDraft(nodeId, field, value);
    }
}

void LiveSessionController::onParamDraftCancelled(const QString &nodeId, const QString &field,
                                                  const QJsonValue &fallbackValue) {
    if (!session_ || nodeId.isEmpty() || field.isEmpty()) {
        return;
    }
    const QPair<QString, QString> key{nodeId, field};
    activeDrafts_.remove(key);
    if (!activeWritableParams_.contains(key)) {
        return;
    }
    const auto it = trackedNodes_.constFind(nodeId);
    if (it == trackedNodes_.constEnd()) {
        return;
    }
    QJsonValue committed = it->data.value(field); // json-boundary: dynamic scalar restore value
    if (committed.isUndefined() || committed.isNull()) {
        committed = fallbackValue;
    }
    const auto encoded = serializeScalarParam(committed);
    if (!encoded.has_value()) {
        return;
    }
    session_->setParam(nodeId.toStdString(), field.toStdString(), *encoded);
}

void LiveSessionController::play() {
    if (!session_) {
        return;
    }
    session_->play();
    playing_ = true;
    if (state_) {
        state_->setSessionState(true, true, tr("Playing"), lastError_);
    }
    syncNow();
}

void LiveSessionController::pause() {
    if (!session_) {
        return;
    }
    session_->pause();
    playing_ = false;
    clearWireValues();
    if (state_) {
        state_->setSessionState(true, false, tr("Paused"), lastError_);
    }
    syncNow();
}

void LiveSessionController::reset() {
    if (!session_) {
        return;
    }
    session_->reset();
    syncNow();
}

void LiveSessionController::detachSurface() {
    if (session_ && surfaceAttached_) {
        session_->detachSurface();
    }
    surfaceAttached_ = false;
}

void LiveSessionController::reattachSurface() {
    if (!session_ || !panel_ || surfaceAttached_ || !needsVideoSurface_ || preferences_.forceTextureTarget) {
        return;
    }
    const LiveSurfaceTarget target = panel_->ensureNativeSurface();
    if (!target.valid()) {
        return;
    }
    std::string attachErr;
    if (session_->attachSurface(target, &attachErr)) {
        surfaceAttached_ = true;
        syncNow();
        return;
    }
    panel_->detachSurfaceNow();
    if (!attachErr.empty()) {
        lastError_ = QString::fromStdString(attachErr);
        if (state_) {
            state_->setCandidateError(lastError_);
        }
        emit errorOccurred(lastError_);
    }
}

void LiveSessionController::setPollingSuspended(bool suspended) {
    if (pollingSuspended_ == suspended) {
        return;
    }
    pollingSuspended_ = suspended;
    if (suspended) {
        pollTimer_.stop();
    } else if (session_) {
        pollTimer_.start();
        syncNow();
    }
}

void LiveSessionController::close() {
    closeInternal(/*emitDeactivate=*/true, /*resetUiState=*/true);
}

void LiveSessionController::closeInternal(bool emitDeactivate, bool resetUiState) {
    pollTimer_.stop();
    pollTickCounter_ = 0;
    clearWireValues();
    if (bridge_) {
        bridge_->owner = nullptr;
    }
    // SC7: Detach surface BEFORE joining the readback worker so any active
    // render-loop capture wakes promptly instead of stalling close().
    if (panel_) {
        panel_->detachSurfaceNow();
        panel_->disconnect(this);
        panel_->setDetachCallback({});
        panel_->clearOffscreenFrame();
    }
    detachSurface();
    // Join any offscreen readback worker BEFORE destroying session_ / runner_ (AC7, RT-F50).
    if (readbackWorker_) {
        readbackWorker_->stopAndJoin();
    }
    session_.reset();
    ++sessionGeneration_;
    runner_.reset();
    panel_.clear();
    playing_ = false;
    needsVideoSurface_ = false;
    activeHasVideoOutput_ = false;
    activeHasAudioOutput_ = false;
    audioDeviceRunning_ = false;
    pendingHasVideoOutput_ = false;
    pollingSuspended_ = false;
    activeAudioMode_ = LiveAudioMode::Null;
    activeAudioDeviceName_.clear();
    lastSubmittedGraph_ = {};
    activeWorkflowId_.clear();
    lastError_.clear();
    nextSubmissionRevision_ = 0;
    lastAcceptedRevision_ = 0;
    lastReportRevision_ = 0;
    lastReportOk_ = true;
    lastCompileAccepted_ = true;
    lastReportDiagCount_ = 0;
    lastRequestedReadbackFrame_ = 0;
    trackedNodes_.clear();
    trackedEdges_.clear();
    activeWritableParams_.clear();
    activeDrafts_.clear();
    pendingSubmissions_.clear();
    pendingAudioRollback_.reset();
    if (resetUiState) {
        activeAcceptedSnapshot_ = {};
        lastAcceptedBaseline_.reset();
        if (!liveNodeIds_.isEmpty()) {
            liveNodeIds_.clear();
            emit liveNodesChanged(liveNodeIds_);
        }
        if (state_) {
            state_->resetState();
        }
    }
    // AC3_2 / SC3_2: Use announcedActive_ rather than local `session_ != nullptr`
    // so terminal failure after a suppressed reopen still emits activeChanged(false).
    if (emitDeactivate && announcedActive_) {
        announcedActive_ = false;
        emit activeChanged(false);
    }
}

void LiveSessionController::syncNow() {
    if (!session_) {
        return;
    }
    // SC4_1: Use non-owning sessionGeneration_ rather than copying session_
    // so rollback closeInternal() destroys the rejected session (releasing WP19's
    // exclusive GPU BatchGate) BEFORE opening the replacement session.
    const std::uint64_t savedGen = sessionGeneration_;
    const auto report = session_->lastCompileReport();
    // AC10: WP19 initializes lastReport as {revision: 0, ok: false, diagnostics: {}}
    // before the first async compile finishes. Treat that as pending, not an error.
    const bool pendingInitialReport = (report.revision == 0 && !report.ok && report.diagnostics.empty());
    if (!pendingInitialReport
        && (report.revision != lastReportRevision_
            || report.ok != lastReportOk_
            || report.diagnostics.size() != lastReportDiagCount_
            || (report.revision == 0 && (!report.liveNodeIds.empty() || !report.diagnostics.empty())))) {
        lastReportRevision_ = report.revision;
        lastReportOk_ = report.ok;
        lastReportDiagCount_ = report.diagnostics.size();
        applyCompileReport(report);
    }
    // AC3_1 / SC3_1 / SC4_1: applyCompileReport() may have rolled back or closed session_.
    if (!session_ || sessionGeneration_ != savedGen) {
        return;
    }
    const auto s = session_->stats();
    applyStats(s);
    if (playing_ && !pollingSuspended_) {
        refreshWireValues();
    } else if (!playing_) {
        clearWireValues();
    }
    requestOffscreenReadbackIfNeeded(s.framesRendered);
}

void LiveSessionController::onPollTick() {
    if (!session_ || pollingSuspended_) {
        return;
    }
    ++pollTickCounter_;
    if (pollTickCounter_ >= 4) {
        pollTickCounter_ = 0;
        syncNow();
        return;
    }
    if (playing_) {
        refreshWireValues();
    }
}

void LiveSessionController::refreshWireValues() {
    if (!session_ || !playing_ || pollingSuspended_) {
        if (!playing_) {
            clearWireValues();
        }
        return;
    }
    auto next = session_->wireValues();
    auto approxEqual = [](float a, float b) noexcept {
        return std::abs(a - b) <= 1e-4f;
    };
    bool changed = next.size() != lastWireValues_.size();
    if (!changed) {
        for (std::size_t i = 0; i < next.size(); ++i) {
            const auto &a = next[i];
            const auto &b = lastWireValues_[i];
            if (a.sourceNodeId != b.sourceNodeId || a.sourceHandle != b.sourceHandle || a.kind != b.kind
                || !approxEqual(a.value, b.value) || !approxEqual(a.peak, b.peak) || !approxEqual(a.rms, b.rms)) {
                changed = true;
                break;
            }
        }
    }
    if (changed) {
        lastWireValues_ = std::move(next);
        emit wireValuesChanged(lastWireValues_);
    }
}

void LiveSessionController::clearWireValues() {
    if (!lastWireValues_.empty()) {
        lastWireValues_.clear();
        emit wireValuesChanged(lastWireValues_);
    }
}

void LiveSessionController::requestOffscreenReadbackIfNeeded(std::uint64_t framesRendered) {
    // S12 / A13: Perform offscreen readback off the GUI thread (at most 1 in
    // flight) and suspend when the panel/tab is hidden.
    if (!session_ || !panel_ || !readbackWorker_ || pollingSuspended_ || surfaceAttached_ || !needsVideoSurface_
        || !panel_->isOffscreenPlatform() || framesRendered == 0 || framesRendered == lastRequestedReadbackFrame_) {
        return;
    }
    if (readbackWorker_->trigger(session_, bridge_)) {
        lastRequestedReadbackFrame_ = framesRendered;
    }
}

void LiveSessionController::deliverOffscreenFrame(const QImage &frame) {
    if (!session_ || !panel_ || surfaceAttached_ || pollingSuspended_) {
        return;
    }
    panel_->setOffscreenFrame(frame);
}

LiveSessionStatsSnapshot LiveSessionController::stats() const {
    return session_ ? session_->stats() : LiveSessionStatsSnapshot{};
}

LiveCompileReportSnapshot LiveSessionController::lastCompileReport() const {
    return session_ ? session_->lastCompileReport() : LiveCompileReportSnapshot{};
}

void LiveSessionController::snapshotGraph(const schema::Graph &graph) {
    trackedNodes_.clear();
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        TrackedNode entry;
        entry.type = node.type;
        entry.label = labelForNode(node);
        entry.bypassed = isBypassedNode(node);
        entry.data = nodePropertiesObject(node); // json-boundary: dynamic node property map
        trackedNodes_.insert(node.id, std::move(entry));
    }
    trackedEdges_.clear();
    trackedEdges_.reserve(static_cast<qsizetype>(graph.edges.size()));
    for (const auto &edgeBox : graph.edges) {
        const auto &e = edgeBox.get();
        trackedEdges_.push_back({e.source, e.sourceHandle, e.target, e.targetHandle});
    }
}

bool LiveSessionController::topologyChanged(const schema::Graph &graph) const {
    if (static_cast<int>(graph.nodes.size()) != trackedNodes_.size()
        || static_cast<int>(graph.edges.size()) != trackedEdges_.size()) {
        return true;
    }
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        const auto it = trackedNodes_.constFind(node.id);
        if (it == trackedNodes_.constEnd()
            || it->type != node.type
            || it->bypassed != isBypassedNode(node)) {
            return true;
        }
    }
    for (qsizetype i = 0; i < trackedEdges_.size(); ++i) {
        const auto &e = graph.edges[static_cast<std::size_t>(i)].get();
        const TrackedEdge current{e.source, e.sourceHandle, e.target, e.targetHandle};
        if (!(current == trackedEdges_[i])) {
            return true;
        }
    }
    return false;
}

void LiveSessionController::handleSessionMessage(const QByteArray &messageJson) {
    if (!session_) {
        return;
    }
    const auto doc = QJsonDocument::fromJson(messageJson); // json-boundary: live ProcessingMessage decode
    if (!doc.isObject()) {
        return;
    }
    const QJsonObject obj = doc.object();
    const QString type = obj.value(QStringLiteral("type")).toString();
    if (type == QLatin1String("node_update")) {
        const QString status = obj.value(QStringLiteral("status")).toString();
        if (status == QLatin1String("error") || status == QLatin1String("failed")) {
            const QString err = obj.value(QStringLiteral("error")).toString();
            if (!err.isEmpty()) {
                lastError_ = err;
                if (state_) {
                    state_->setSessionState(true, playing_, playing_ ? tr("Playing") : tr("Paused"), lastError_);
                }
                emit errorOccurred(err);
            }
        }
    } else if (type == QLatin1String("live_compile_report") || type == QLatin1String("live_stats")) {
        syncNow();
    }
    emit sessionMessage(obj);
}

void LiveSessionController::applyCompileReport(const LiveCompileReportSnapshot &report) {
    // AC10: Pending initial compile before first async report completes.
    if (report.revision == 0 && !report.ok && report.diagnostics.empty()) {
        return;
    }

    // A4 / S8 / SC4 / AC2_2 / AC3_2 / AC3_4: A failed candidate compile leaves
    // the previous plan running and retires the rejected revision so no later
    // report can accidentally match it.
    if (!report.ok) {
        lastCompileAccepted_ = false;
        if (report.revision > 0) {
            pendingSubmissions_.erase(report.revision);
        }
        QString errMsg;
        if (!report.diagnostics.empty()) {
            const auto &d = report.diagnostics.front();
            errMsg = QString::fromStdString(d.detail.empty() ? d.reason : d.detail);
        }
        if (errMsg.isEmpty()) {
            errMsg = tr("Live graph compilation failed; previous plan remains active.");
        }
        if (pendingAudioRollback_.has_value()) {
            auto rb = std::move(*pendingAudioRollback_);
            pendingAudioRollback_.reset();
            auto *savedPanel = panel_.data();
            auto savedRunner = runner_;
            const QString savedWorkflowId = activeWorkflowId_;
            if (openInternal(rb.previousGraph, savedWorkflowId, savedPanel, savedRunner,
                             rb.previousMode, rb.previousPlaying, /*suppressDeactivate=*/true,
                             std::nullopt, nullptr)) {
                lastError_ = errMsg;
                if (state_) {
                    state_->setCandidateError(lastError_);
                }
                emit errorOccurred(lastError_);
                return;
            }
            // AC3_2 / SC3_2: Rollback factory also failed -> full deactivation.
            closeInternal(/*emitDeactivate=*/true, /*resetUiState=*/true);
            lastError_ = errMsg;
            if (state_) {
                state_->setSessionState(false, false, tr("Error"), lastError_);
            }
            emit errorOccurred(lastError_);
            return;
        }
        lastError_ = errMsg;
        if (state_) {
            state_->setCandidateError(lastError_);
        }
        emit errorOccurred(lastError_);
        return;
    }

    // AC2_3 / AC3_4 / SC3_4: Resolve exact revision from pendingSubmissions_ so
    // delayed valid reports match their own submitted topology and retired or
    // superseded revisions are ignored completely.
    if (report.revision > 0) {
        const auto it = pendingSubmissions_.find(report.revision);
        if (it == pendingSubmissions_.end()) {
            return;
        }
        activeAcceptedSnapshot_ = it->second;
        lastAcceptedBaseline_ = AcceptedBaseline{activeAcceptedSnapshot_.graph, activeAudioMode_};
        lastAcceptedRevision_ = report.revision;
        pendingSubmissions_.erase(pendingSubmissions_.begin(), std::next(it));
    } else {
        lastAcceptedBaseline_ = AcceptedBaseline{activeAcceptedSnapshot_.graph, activeAudioMode_};
        lastAcceptedRevision_ = nextSubmissionRevision_;
    }

    pendingAudioRollback_.reset();
    lastCompileAccepted_ = true;

    QSet<QString> nextLive;
    QStringList liveLabels;
    for (const auto &idStd : report.liveNodeIds) {
        const QString id = QString::fromStdString(idStd);
        nextLive.insert(id);
        liveLabels.append(nodeDisplayLabel(id));
    }

    bool confirmedHasVideo = false;
    for (const auto &id : nextLive) {
        if (activeAcceptedSnapshot_.videoOutNodeIds.contains(id)) {
            confirmedHasVideo = true;
            break;
        }
    }
    if (nextLive.isEmpty()) {
        confirmedHasVideo = !activeAcceptedSnapshot_.videoOutNodeIds.isEmpty();
    }

    // SC4 / AC2_3: Transition the presentation surface strictly from the accepted revision's topology.
    if (confirmedHasVideo != activeHasVideoOutput_) {
        activeHasVideoOutput_ = confirmedHasVideo;
        needsVideoSurface_ = confirmedHasVideo;
        if (!confirmedHasVideo) {
            if (panel_) {
                panel_->detachSurfaceNow();
            }
            detachSurface();
        } else {
            reattachSurface();
        }
    }

    QStringList stoppedLines;
    for (const auto &s : report.stoppedNodes) {
        const QString id = QString::fromStdString(s.nodeId);
        const QString label = nodeDisplayLabel(id);
        const QString reason = QString::fromStdString(s.reason);
        const QString detail = QString::fromStdString(s.detail);
        stoppedLines.append(detail.isEmpty() ? QStringLiteral("%1 (%2)").arg(label, reason)
                                             : QStringLiteral("%1: %2").arg(label, detail));
    }

    QSet<QPair<QString, QString>> nextWritable;
    for (const auto &binding : report.writableParams) {
        const QString nid = QString::fromStdString(binding.nodeId);
        const QString fld = QString::fromStdString(binding.field);
        if (!nid.isEmpty() && !fld.isEmpty()) {
            nextWritable.insert({nid, fld});
        }
    }
    activeWritableParams_ = std::move(nextWritable);

    lastError_.clear();

    const QString liveSummary = liveLabels.isEmpty()
                                    ? tr("No live nodes")
                                    : tr("Live: %1").arg(liveLabels.join(QStringLiteral(", ")));
    const QString stoppedSummary = stoppedLines.join(QStringLiteral("\n"));

    if (state_) {
        state_->setCompileReport(liveLabels, stoppedLines, liveSummary, stoppedSummary);
        state_->setSessionState(true, playing_, playing_ ? tr("Playing") : tr("Paused"), {});
    }

    if (nextLive != liveNodeIds_) {
        liveNodeIds_ = std::move(nextLive);
        emit liveNodesChanged(liveNodeIds_);
    }
}

void LiveSessionController::applyStats(const LiveSessionStatsSnapshot &s) {
    playing_ = s.playing;
    audioDeviceRunning_ = s.audioDeviceRunning;
    QString res = QStringLiteral("%1×%2").arg(sessionSize_.width()).arg(sessionSize_.height());
    if (s.renderScale > 0.0 && s.renderScale < 0.99) {
        res += QStringLiteral(" · %1%").arg(qRound(s.renderScale * 100.0));
    }
    const double streamSeconds =
        sampleRate_ > 0 ? static_cast<double>(s.streamFrame) / static_cast<double>(sampleRate_) : 0.0;
    const QString timeText = formatStreamTime(s.streamFrame, sampleRate_);
    const QString statusText = s.gpuDeviceLost ? tr("Device lost")
                               : s.playing     ? tr("Playing")
                                               : tr("Paused");
    QString errText = lastError_;
    if (s.gpuDeviceLost && errText.isEmpty()) {
        errText = tr("GPU device lost. Audio continues; restart session to resume video.");
    }
    if (state_) {
        state_->setSessionState(true, s.playing, statusText, errText);
        state_->setStats(res, timeText, s.framesRendered, s.planRevision, s.planSwaps,
                         s.underruns, s.linkedStates, static_cast<int>(s.batchRunsInFlight),
                         s.surfaceAttached, s.gpuDeviceLost, streamSeconds, s.audioDeviceRunning);
    }
}

QString LiveSessionController::nodeDisplayLabel(const QString &nodeId) const {
    const auto it = trackedNodes_.constFind(nodeId);
    if (it != trackedNodes_.constEnd() && !it->label.isEmpty()) {
        return it->label;
    }
    return nodeId;
}

std::optional<std::string> LiveSessionController::serializeScalarParam(const QJsonValue &value) {
    if (value.isDouble()) {
        const double num = value.toDouble();
        if (!std::isfinite(num)) {
            return std::nullopt;
        }
        return QString::number(num, 'g', 15).toStdString();
    }
    if (value.isBool()) {
        return value.toBool() ? std::string("true") : std::string("false");
    }
    if (value.isArray()) {
        const auto arr = value.toArray();
        if (arr.isEmpty() || arr.size() > 4) {
            return std::nullopt;
        }
        for (const auto &el : arr) {
            if (!el.isDouble() || !std::isfinite(el.toDouble())) {
                return std::nullopt;
            }
        }
        return QJsonDocument(arr).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: vector scalar param
    }
    return std::nullopt;
}

QString LiveSessionController::formatStreamTime(std::uint64_t streamFrame, int sampleRate) {
    const double seconds = sampleRate > 0 ? static_cast<double>(streamFrame) / static_cast<double>(sampleRate) : 0.0;
    const int totalTenths = static_cast<int>(std::floor(seconds * 10.0));
    const int minutes = totalTenths / 600;
    const int secs = (totalTenths / 10) % 60;
    const int tenths = totalTenths % 10;
    return QStringLiteral("%1:%2.%3")
        .arg(minutes)
        .arg(secs, 2, 10, QLatin1Char('0'))
        .arg(tenths);
}

}  // namespace nodetool::node_editor
