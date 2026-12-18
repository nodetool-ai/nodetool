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
#include <cmath>
#include <cstdio>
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
        return out;
    }

    bool waitForRevision(std::uint64_t revision, int timeoutMs) const override {
        return session_->waitForRevision(revision, timeoutMs);
    }
    bool waitForSlotVersion(const std::string &slotId, std::uint64_t minVersion, int timeoutMs) const override {
        return session_->waitForSlotVersion(slotId, minVersion, timeoutMs);
    }
    bool readLastFrameRgba(std::vector<std::uint8_t> &outRgba, std::uint32_t &outWidth,
                           std::uint32_t &outHeight) const override {
        return session_->readLastFrameRgba(outRgba, outWidth, outHeight);
    }

private:
    std::unique_ptr<gr::LiveSession> session_;
};
#endif

}  // namespace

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

LiveSessionController::LiveSessionController(LiveSessionState *state, QObject *parent)
    : QObject(parent),
      state_(state),
      factory_(openGraphRunnerLiveSession) {
    // 4 Hz UI telemetry refresh (design section 14.1).
    pollTimer_.setInterval(250);
    connect(&pollTimer_, &QTimer::timeout, this, &LiveSessionController::syncNow);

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

bool LiveSessionController::hasLiveOutput(const schema::Graph &graph) {
    for (const auto &nodeBox : graph.nodes) {
        const auto &node = nodeBox.get();
        if (!isBypassedNode(node) && isLiveOutputNodeType(node.type)) {
            return true;
        }
    }
    return false;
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

bool LiveSessionController::open(const schema::Graph &graph, const QString &workflowId, LivePicturePanel *panel,
                                 std::shared_ptr<gr::GraphRunner> runner, QString *error) {
    close();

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
    sessionSize_ = preferences_.pictureSize.value_or(sessionPictureSize(graph));
    sampleRate_ = preferences_.sampleRate.value_or(44100);

    LiveSessionOpenOptions opts;
    opts.sessionId = QUuid::createUuid().toString(QUuid::WithoutBraces).toStdString();
    opts.workflowId = workflowId.toStdString();
    opts.width = std::max(1, sessionSize_.width());
    opts.height = std::max(1, sessionSize_.height());
    opts.sampleRate = sampleRate_;
    opts.startPlaying = preferences_.startPlaying;
    opts.adaptiveQuality = preferences_.adaptiveQuality;

    const bool offscreen = QGuiApplication::platformName() == QLatin1String("offscreen");
    const bool nullAudioEnv = qEnvironmentVariable("NODETOOL_LIVE_NULL_AUDIO") == QLatin1String("1");
    if (preferences_.audioMode.has_value()) {
        opts.audio = *preferences_.audioMode;
    } else {
        opts.audio = (offscreen || nullAudioEnv) ? LiveAudioMode::Null : LiveAudioMode::System;
    }
    if (const QString audioDeviceEnv = qEnvironmentVariable("NODETOOL_LIVE_AUDIO_DEVICE").trimmed();
        !audioDeviceEnv.isEmpty()) {
        opts.audioDeviceName = audioDeviceEnv.toStdString();
    }

    if (panel_ && !preferences_.forceTextureTarget) {
        opts.surface = panel_->ensureNativeSurface();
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
        if (state_) {
            state_->setSessionState(false, false, tr("Error"), msg);
        }
        emit errorOccurred(msg);
        return false;
    }

    session_ = std::move(handle);
    surfaceAttached_ = opts.surface.valid();
    playing_ = opts.startPlaying;
    lastError_.clear();
    lastReportRevision_ = 0;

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
    }

    snapshotGraph(graph);
    session_->update(serializeGraphJson(graph));

    if (state_) {
        state_->setSessionState(true, playing_, playing_ ? tr("Playing") : tr("Paused"));
    }
    pollTimer_.start();
    syncNow();
    emit activeChanged(true);
    return true;
}

void LiveSessionController::onGraphEdited(const schema::Graph &graph) {
    if (!session_) {
        return;
    }
    if (!hasLiveOutput(graph)) {
        close();
        return;
    }

    const bool topoChanged = topologyChanged(graph);
    if (!topoChanged && !liveNodeIds_.isEmpty()) {
        // Check if every diff is a scalar property edit on an active live node.
        struct ScalarEdit {
            QString nodeId;
            QString field;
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
            // Non-live / batch node edits must trigger update() so dirty batch
            // regions re-run through the compiler's inputHash check.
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
                const auto encoded = serializeScalarParam(newVal);
                if (!encoded.has_value()) {
                    canUseFastParamPath = false;
                    break;
                }
                scalarEdits.push_back({node.id, key, *encoded});
            }
            if (!canUseFastParamPath) {
                break;
            }
        }

        if (canUseFastParamPath) {
            snapshotGraph(graph);
            for (const auto &edit : scalarEdits) {
                session_->setParam(edit.nodeId.toStdString(), edit.field.toStdString(), edit.valueJson);
            }
            return;
        }
    }

    snapshotGraph(graph);
    session_->update(serializeGraphJson(graph));
}

void LiveSessionController::onParamDraft(const QString &nodeId, const QString &field, const QJsonValue &value) {
    if (!session_ || nodeId.isEmpty() || field.isEmpty()) {
        return;
    }
    // Batch/stopped node edits must flow through onGraphEdited -> update() so
    // dirty batch regions re-run; only live nodes take the fast setParam path.
    if (!liveNodeIds_.isEmpty() && !liveNodeIds_.contains(nodeId)) {
        return;
    }
    const auto encoded = serializeScalarParam(value);
    if (!encoded.has_value()) {
        return;
    }
    if (auto it = trackedNodes_.find(nodeId); it != trackedNodes_.end()) {
        it->data.insert(field, value);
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

void LiveSessionController::close() {
    pollTimer_.stop();
    if (bridge_) {
        bridge_->owner = nullptr;
    }
    // Always detach the surface BEFORE destroying the session or window (design section 7).
    if (panel_) {
        panel_->detachSurfaceNow();
        panel_->disconnect(this);
        panel_->setDetachCallback({});
        panel_->clearOffscreenFrame();
    }
    detachSurface();
    const bool wasActive = session_ != nullptr;
    session_.reset();
    runner_.reset();
    panel_.clear();
    playing_ = false;
    lastError_.clear();
    lastReportRevision_ = 0;
    trackedNodes_.clear();
    trackedEdges_.clear();

    if (!liveNodeIds_.isEmpty()) {
        liveNodeIds_.clear();
        emit liveNodesChanged(liveNodeIds_);
    }
    if (state_) {
        state_->resetState();
    }
    if (wasActive) {
        emit activeChanged(false);
    }
}

void LiveSessionController::syncNow() {
    if (!session_) {
        return;
    }
    const auto report = session_->lastCompileReport();
    if (report.revision != lastReportRevision_ || (report.revision == 0 && (!report.liveNodeIds.empty() || !report.diagnostics.empty()))) {
        lastReportRevision_ = report.revision;
        applyCompileReport(report);
    }
    const auto s = session_->stats();
    applyStats(s);

    // On offscreen QPA without an attached presentation surface, show the latest
    // texture target frame inside the offscreen fallback canvas.
    if (panel_ && panel_->isOffscreenPlatform() && !surfaceAttached_ && s.framesRendered > 0) {
        std::vector<std::uint8_t> rgba;
        std::uint32_t w = 0;
        std::uint32_t h = 0;
        if (session_->readLastFrameRgba(rgba, w, h) && w > 0 && h > 0
            && rgba.size() >= static_cast<std::size_t>(w) * static_cast<std::size_t>(h) * 4u) {
            QImage frame(rgba.data(), static_cast<int>(w), static_cast<int>(h),
                         static_cast<int>(w * 4u), QImage::Format_RGBA8888);
            panel_->setOffscreenFrame(frame.copy());
        }
    }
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
    QSet<QString> nextLive;
    QStringList liveLabels;
    for (const auto &idStd : report.liveNodeIds) {
        const QString id = QString::fromStdString(idStd);
        nextLive.insert(id);
        liveLabels.append(nodeDisplayLabel(id));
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

    if (!report.ok && !report.diagnostics.empty()) {
        const auto &d = report.diagnostics.front();
        lastError_ = QString::fromStdString(d.detail.empty() ? d.reason : d.detail);
        emit errorOccurred(lastError_);
    } else if (report.ok) {
        lastError_.clear();
    }

    const QString liveSummary = liveLabels.isEmpty()
                                    ? tr("No live nodes")
                                    : tr("Live: %1").arg(liveLabels.join(QStringLiteral(", ")));
    const QString stoppedSummary = stoppedLines.join(QStringLiteral("\n"));

    if (state_) {
        state_->setCompileReport(liveLabels, stoppedLines, liveSummary, stoppedSummary);
        state_->setSessionState(true, playing_, playing_ ? tr("Playing") : tr("Paused"), lastError_);
    }

    if (nextLive != liveNodeIds_) {
        liveNodeIds_ = std::move(nextLive);
        emit liveNodesChanged(liveNodeIds_);
    }
}

void LiveSessionController::applyStats(const LiveSessionStatsSnapshot &s) {
    playing_ = s.playing;
    QString res = QStringLiteral("%1×%2").arg(sessionSize_.width()).arg(sessionSize_.height());
    if (s.renderScale > 0.0 && s.renderScale < 0.99) {
        res += QStringLiteral(" · %1%").arg(qRound(s.renderScale * 100.0));
    }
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
                         s.surfaceAttached, s.gpuDeviceLost);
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
