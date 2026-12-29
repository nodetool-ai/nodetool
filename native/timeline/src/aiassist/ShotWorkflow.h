#pragma once
#include "assets/TimelineMediaConsumer.h"
#include "ai/GenerationTransport.h"
#include "assets/AssetMedia.h"
#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include <QPointer>
#include <QStringList>
#include <QThread>
#include <QTimer>
#include <functional>
#include <memory>
#include <vector>
#include "server/SessionRpc.h"
#include <QtQmlIntegration/qqmlintegration.h>

// UI thread only. Worker threads run RPC planning and CAS persistence and post
// results back to this object via QMetaObject::invokeMethod(..., Qt::QueuedConnection).
class ShotWorkflow : public nt::assets::TimelineMediaConsumer {
    Q_OBJECT
    Q_INTERFACES(QQmlParserStatus)
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString state READ state NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QVariantMap board READ board NOTIFY changed)
    Q_PROPERTY(QVariantMap pendingCandidate READ pendingCandidate NOTIFY changed)
    Q_PROPERTY(int maxConcurrency READ maxConcurrency WRITE setMaxConcurrency NOTIFY maxConcurrencyChanged)
    Q_PROPERTY(QStringList activeShotIds READ activeShotIds NOTIFY activeRendersChanged)
    Q_PROPERTY(int activeRenderCount READ activeRenderCount NOTIFY activeRendersChanged)
    Q_PROPERTY(int queuedRenderCount READ queuedRenderCount NOTIFY activeRendersChanged)
public:
    static constexpr int kDefaultMaxConcurrency = 3;
    static constexpr int kMaxAllowedConcurrency = 8;
    using Call = std::function<nt::server::RpcResult(bool, const QString&, const QJsonObject&)>;
    void setCall(Call call) { m_call = std::move(call); }
    using MediaResolver = std::function<nt::Clip(nt::server::SessionRpcClient&, const QString&, const QJsonObject&, const QJsonObject&, nt::assets::MediaProtection&, quint64)>;
    void setMediaResolver(MediaResolver resolver) { m_mediaResolver = std::move(resolver); }
    explicit ShotWorkflow(QObject* parent = nullptr);
    explicit ShotWorkflow(const nt::server::AssetCacheRoot& cache, QObject* parent = nullptr);
    ~ShotWorkflow() override;
    TimelineModel* timeline() const { return m_timeline; }
    void setTimeline(TimelineModel* timeline);
    bool busy() const;
    QString state() const { return m_state; }
    QString error() const { return m_error; }
    QVariantMap board() const { return m_board.toVariantMap(); }
    QVariantMap pendingCandidate() const { return m_candidate.toVariantMap(); }
    int maxConcurrency() const { return m_maxConcurrency; }
    void setMaxConcurrency(int limit);
    QStringList activeShotIds() const;
    int activeRenderCount() const;
    int queuedRenderCount() const;
    Q_INVOKABLE bool isShotRendering(const QString& shotId) const;
    Q_INVOKABLE QVariantList candidates(const QJsonObject& board, const QString& shotId, const QString& kind) const;
    Q_INVOKABLE void render(const QJsonObject& board, const QString& shotId, const QString& kind, const QJsonObject& model, const QJsonObject& options = {});
    Q_INVOKABLE void renderBatch(const QJsonObject& board, const QStringList& shotIds, const QString& kind, const QJsonObject& model, const QJsonObject& options = {});
    Q_INVOKABLE bool cancelShotRender(const QString& shotId);
    Q_INVOKABLE void accept(const QJsonObject& board, const QString& shotId, const QString& kind, int index);
    Q_INVOKABLE bool link(const QJsonObject& board, const QString& clipId, const QString& shotId);
    Q_INVOKABLE bool unlink(const QString& clipId);
    // The first clip that plays a take of the shot (not a script line), or "" when none does.
    Q_INVOKABLE QString clipForShot(const QString& boardId, const QString& shotId) const;
    Q_INVOKABLE void derive(const QJsonObject& board, const QString& clipId, int frameCount, const QString& action);
    Q_INVOKABLE void recover(const QJsonObject& board, const QString& shotId, const QString& kind);
    // The prompt a render of this shot sends, before reference images are attached.
    Q_INVOKABLE QString prompt(const QJsonObject& document, const QJsonObject& shot, const QString& kind) const;
    Q_INVOKABLE void cancel();
signals:
    void changed();
    void saved(QJsonObject board);
    void maxConcurrencyChanged();
    void activeRendersChanged();
    void shotRenderStarted(QString shotId, QString kind);
    void shotRenderCompleted(QString shotId, QString kind);
    void shotRenderFailed(QString shotId, QString error);
    void shotRenderCancelled(QString shotId);
private:
    friend class ShotWorkflowTest;
    struct BatchItem {
        QString shotId;
        QString kind;
        QJsonObject model;
        QJsonObject options;
    };
    struct BatchJob {
        quint64 serial = 0;
        QString shotId;
        QString kind;
        QJsonObject model;
        QJsonObject options;
        QString requestId;
        QJsonObject request;
        QJsonObject renderInputs;
        QJsonObject candidate;
        QJsonArray requests;
        QJsonArray productionCandidates;
        int requestIndex = 0;
        QString checkpointPath;
        QString state;
        bool dispatched = false;
        bool cancelled = false;
        QPointer<QThread> worker;
    };
    struct PendingBatchSave {
        QString shotId;
        QString kind;
        QJsonObject model;
        QJsonObject candidate;
        QString checkpointPath;
        QJsonArray requests;
        QJsonArray productionCandidates;
        int requestIndex = 0;
        QJsonObject options;
    };
    Call m_call;
    MediaResolver m_mediaResolver;
    void receive(const QJsonObject& frame);
    void persist(const QJsonObject& board, const QJsonObject& localEdit = {});
    void fail(const QString& error);
    bool singleBusy() const;
    bool batchActive() const;
    void trackWorker(QThread* worker);
    void pumpBatch();
    void startBatchJob(BatchJob& job);
    void dispatchBatchJob(BatchJob& job);
    bool saveBatchCheckpoint(BatchJob& job);
    BatchJob* findBatchJob(quint64 serial);
    void failBatchJob(quint64 serial, const QString& error);
    void enqueueBatchSave(PendingBatchSave save);
    void pumpBatchSaves();
    void finishBatchIfIdle();
    // A 3D clip on this timeline is linked to the shot.
    bool hasBlockoutClip(const QString& boardId, const QString& shotId) const;
    // Applies timeline.blockout.forShot's answer to the queued clip requests.
    void applyBlockout(const QJsonObject& source);
    bool current() const;
    QString documentId() const;
    // Refreshes m_target, unless a test call hook supplies the data.
    void refreshTarget();
    bool checkpoint();
    void lookup();
    void startRender();
    void selectQueuedRequest();
    void resetProtection();
    nt::ai::GenerationTransport m_transport;
    QTimer m_poll;
    QPointer<TimelineModel> m_timeline;
    std::optional<nt::server::SaveTarget> m_target;
    QThread* m_worker = nullptr;
    std::vector<QPointer<QThread>> m_trackedWorkers;
    QJsonObject m_board;
    QJsonObject m_request;
    QJsonObject m_renderInputs;
    QJsonObject m_candidate;
    QJsonArray m_requests;
    QJsonArray m_productionCandidates;
    int m_requestIndex = 0;
    bool m_dispatched = false;
    bool m_stopQueue = false;
    QString m_shotId;
    QString m_kind;
    QString m_requestId;
    QString m_lookupId;
    QString m_checkpoint;
    QString m_state;
    QString m_error;
    quint64 m_generation = 0;
    quint64 m_epoch = 0;
    int m_maxConcurrency = kDefaultMaxConcurrency;
    quint64 m_batchEpoch = 0;
    quint64 m_nextJobSerial = 0;
    QJsonObject m_batchBoard;
    std::vector<BatchItem> m_batchQueue;
    std::vector<std::unique_ptr<BatchJob>> m_batchJobs;
    std::vector<PendingBatchSave> m_batchSaveQueue;
    QPointer<QThread> m_batchSaveWorker;
    bool m_batchHadSuccess = false;
    bool m_batchHadFailure = false;
    bool m_batchHadCancel = false;
};
