#pragma once
// Manages the lifecycle of one realtime LiveSession inside a node-editor tab
// (realtime design 7, 11.1, 14.1, 14.2, RT-D4, RT-D7g, RT-F50, Q1, Q4, Q10).
//
// Thread affinity: UI thread only. Worker messages from LiveSession::onMessage
// hop onto the UI thread via QMetaObject::invokeMethod with a QPointer guard
// (native-rules #11, #12).
//
// Ownership:
// - Owned by EditorWindow (one per tab) via std::unique_ptr.
// - Holds std::shared_ptr<gr::GraphRunner> BEFORE std::unique_ptr<LiveSessionHandle>
//   so C++ member destruction order guarantees GraphRunner always outlives
//   LiveSession (design section 7, RT-F50).
// - Calls detachSurface() before the host LivePicturePanel / QWindow is destroyed.
#include "model/generated/NodeEditorSchema.h"
#include "run/LiveSessionBackend.h"

#include <QHash>
#include <QImage>
#include <QJsonObject> // json-boundary: live node property diffs and ProcessingMessage payloads
#include <QJsonValue>  // json-boundary: dynamic scalar property values for setParam
#include <QObject>
#include <QPair>
#include <QPointer>
#include <QSet>
#include <QSize>
#include <QString>
#include <QTimer>
#include <map>
#include <memory>
#include <optional>
#include <string>

namespace nodetool::node_editor {

class LivePicturePanel;
class LiveSessionState;

struct LiveSessionPreferences {
    std::optional<LiveAudioMode> audioMode;
    std::string audioDeviceName;
    std::optional<QSize> pictureSize;
    std::optional<int> sampleRate;
    bool forceTextureTarget = false;
    bool startPlaying = true;
    bool adaptiveQuality = true;
    // Keeps offscreen QPA runs on Null audio by default (never touches speakers);
    // tests using a fake backend may disable this to exercise audio-mode transitions.
    bool suppressSystemAudioOffscreen = true;
};

class LiveSessionController final : public QObject {
    Q_OBJECT
public:
    explicit LiveSessionController(LiveSessionState *state, QObject *parent = nullptr);
    ~LiveSessionController() override;
    LiveSessionController(const LiveSessionController &) = delete;
    LiveSessionController &operator=(const LiveSessionController &) = delete;

    // Q1 / Q2: live device outputs that open a live session when Run is triggered.
    static bool isLiveOutputNodeType(const QString &type);
    static bool hasVideoOutput(const schema::Graph &graph);
    static bool hasAudioOutput(const schema::Graph &graph);
    static bool hasLiveOutput(const schema::Graph &graph);

    // Q4: session picture size (from VideoOut node properties if set, else default).
    static QSize sessionPictureSize(const schema::Graph &graph, QSize defaultSize = QSize(1920, 1080));

    // Formats a graph as {"nodes": [...], "edges": [...]} JSON for LiveSession::update().
    static std::string serializeGraphJson(const schema::Graph &graph);

    void setSessionFactory(LiveSessionFactory factory);
    void setPreferences(const LiveSessionPreferences &preferences);
    const LiveSessionPreferences &preferences() const { return preferences_; }

    // Updates audio preferences and, when a live session is active with changed
    // audio configuration, cleanly reopens it preserving the current graph and
    // play/pause state. Rolls back to prior preferences and session on failure.
    bool applyAudioPreferences(const LiveSessionPreferences &preferences, QString *error = nullptr);

    // Opens a live session for `graph`, attaching `panel`'s native surface (or
    // falling back to a texture target on offscreen platforms) and submitting
    // the initial graph plan.
    bool open(const schema::Graph &graph, const QString &workflowId, LivePicturePanel *panel,
              std::shared_ptr<gr::GraphRunner> runner, QString *error = nullptr);

    // Routes live scalar property edits on live nodes to setParam() and
    // topology or batch/structural edits to update().
    void onGraphEdited(const schema::Graph &graph);

    // Routes an uncommitted live slider/number scrub directly to setParam()
    // when (nodeId, field) is a confirmed writable parameter binding.
    void onParamDraft(const QString &nodeId, const QString &field, const QJsonValue &value); // json-boundary: dynamic scalar draft

    // Routes an ordered batch of live scalar updates (e.g. MiniKeyboard note +
    // frequency + velocity + gate) directly to setParam() in exact order with
    // zero graph update() recompiles.
    void onParamDraftBatch(const QString &nodeId, const QVector<QPair<QString, QJsonValue>> &updates); // json-boundary: dynamic scalar draft batch

    // Restores the committed document value (or fallbackValue when unset in data)
    // for a cancelled live slider/number draft.
    void onParamDraftCancelled(const QString &nodeId, const QString &field,
                               const QJsonValue &fallbackValue = {}); // json-boundary: dynamic scalar fallback

    void play();
    void pause();
    void reset();
    void detachSurface();
    void reattachSurface();
    void setPollingSuspended(bool suspended);
    void close();

    // Forces an immediate state/report/stats refresh from the active session.
    void syncNow();

    bool isActive() const noexcept { return session_ != nullptr; }
    bool isPlaying() const noexcept { return playing_; }
    bool isPollingActive() const { return pollTimer_.isActive(); }
    LiveAudioMode activeAudioMode() const noexcept { return activeAudioMode_; }
    int activeSampleRate() const noexcept { return sampleRate_; }
    const std::string &activeAudioDeviceName() const noexcept { return activeAudioDeviceName_; }
    bool activeHasAudioOutput() const noexcept { return activeHasAudioOutput_; }
    bool audioDeviceRunning() const noexcept { return audioDeviceRunning_; }
    LiveSessionHandle *handle() const noexcept { return session_.get(); }
    QSet<QString> liveNodeIds() const { return liveNodeIds_; }
    const std::vector<LiveWireValueSnapshot> &wireValues() const noexcept { return lastWireValues_; }
    LiveSessionStatsSnapshot stats() const;
    LiveCompileReportSnapshot lastCompileReport() const;

signals:
    void activeChanged(bool active);
    void liveNodesChanged(const QSet<QString> &nodeIds);
    void wireValuesChanged(const std::vector<LiveWireValueSnapshot> &values);
    void errorOccurred(const QString &message);
    void sessionMessage(const QJsonObject &message); // json-boundary: live ProcessingMessage

private:
    struct TrackedNode {
        QString type;
        QString label;
        bool bypassed = false;
        QJsonObject data; // json-boundary: tracked node property map for scalar diffing
    };
    struct TrackedEdge {
        QString source;
        QString sourceHandle;
        QString target;
        QString targetHandle;
        bool operator==(const TrackedEdge &) const = default;
    };

    struct SubmittedSnapshot {
        QHash<QString, QString> nodeTypesById;
        QSet<QString> videoOutNodeIds;
        schema::Graph graph;
    };
    struct AcceptedBaseline {
        schema::Graph graph;
        LiveAudioMode audioMode = LiveAudioMode::Null;
    };
    struct PendingAudioRollback {
        LiveAudioMode previousMode = LiveAudioMode::Null;
        schema::Graph previousGraph;
        bool previousPlaying = true;
    };

    struct MessageBridge {
        // Touched on the UI thread only; nulled in close() / destructor.
        LiveSessionController *owner = nullptr;
    };
    struct ReadbackWorker;

    LiveAudioMode resolveAudioMode(bool hasAudio) const;
    static SubmittedSnapshot makeSubmittedSnapshot(const schema::Graph &graph);
    bool openInternal(const schema::Graph &graph, const QString &workflowId, LivePicturePanel *panel,
                      std::shared_ptr<gr::GraphRunner> runner, std::optional<LiveAudioMode> forcedAudioMode,
                      bool startPlaying, bool suppressDeactivate,
                      std::optional<PendingAudioRollback> audioRollback, QString *error);
    void closeInternal(bool emitDeactivate, bool resetUiState);
    void snapshotGraph(const schema::Graph &graph);
    bool topologyChanged(const schema::Graph &graph) const;
    void handleSessionMessage(const QByteArray &messageJson);
    void deliverOffscreenFrame(const QImage &frame);
    void requestOffscreenReadbackIfNeeded(std::uint64_t framesRendered);
    void applyCompileReport(const LiveCompileReportSnapshot &report);
    void applyStats(const LiveSessionStatsSnapshot &stats);
    void onPollTick();
    void refreshWireValues();
    void clearWireValues();
    QString nodeDisplayLabel(const QString &nodeId) const;
    static std::optional<std::string> serializeScalarParam(const QJsonValue &value); // json-boundary: scalar value check
    static QString formatStreamTime(std::uint64_t streamFrame, int sampleRate);

    LiveSessionState *state_ = nullptr; // non-owning; outlives controller (owned by EditorWindow)
    QPointer<LivePicturePanel> panel_;
    LiveSessionFactory factory_;
    LiveSessionPreferences preferences_;
    // Shared with queued UI-thread message callbacks so worker threads never
    // read a QPointer or raw controller pointer (native-rules #11, #12).
    std::shared_ptr<MessageBridge> bridge_ = std::make_shared<MessageBridge>();

    // Member declaration order enforces teardown safety (RT-F50):
    // readbackWorker_ stops & joins FIRST, session_ destroys SECOND, runner_ LAST.
    std::shared_ptr<gr::GraphRunner> runner_;
    std::shared_ptr<LiveSessionHandle> session_;
    std::unique_ptr<ReadbackWorker> readbackWorker_;

    QTimer pollTimer_;
    int pollTickCounter_ = 0;
    QSize sessionSize_{1920, 1080};
    int sampleRate_ = 44100;
    bool playing_ = false;
    bool announcedActive_ = false;
    bool surfaceAttached_ = false;
    bool needsVideoSurface_ = false;
    bool activeHasVideoOutput_ = false;
    bool activeHasAudioOutput_ = false;
    bool audioDeviceRunning_ = false;
    bool pendingHasVideoOutput_ = false;
    bool pollingSuspended_ = false;
    LiveAudioMode activeAudioMode_ = LiveAudioMode::Null;
    std::string activeAudioDeviceName_;
    schema::Graph lastSubmittedGraph_;
    QString activeWorkflowId_;
    QString lastError_;
    std::uint64_t sessionGeneration_ = 0;
    std::uint64_t nextSubmissionRevision_ = 0;
    std::uint64_t lastAcceptedRevision_ = 0;
    std::uint64_t lastReportRevision_ = 0;
    bool lastReportOk_ = true;
    bool lastCompileAccepted_ = true;
    std::size_t lastReportDiagCount_ = 0;
    std::uint64_t lastRequestedReadbackFrame_ = 0;
    QSet<QString> liveNodeIds_;
    std::vector<LiveWireValueSnapshot> lastWireValues_;
    QSet<QPair<QString, QString>> activeWritableParams_;
    QHash<QPair<QString, QString>, QJsonValue> activeDrafts_; // json-boundary: uncommitted live preview values
    std::map<std::uint64_t, SubmittedSnapshot> pendingSubmissions_;
    SubmittedSnapshot activeAcceptedSnapshot_;
    std::optional<AcceptedBaseline> lastAcceptedBaseline_;
    std::optional<PendingAudioRollback> pendingAudioRollback_;
    QHash<QString, TrackedNode> trackedNodes_;
    QList<TrackedEdge> trackedEdges_;
};

}  // namespace nodetool::node_editor
