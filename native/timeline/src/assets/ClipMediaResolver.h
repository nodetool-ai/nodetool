#pragma once
#include "assets/AssetMedia.h"
#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/CacheRoot.h"
#include "server/SessionRpc.h"
#include "server/TimelineHost.h"

#include <QHash>
#include <QJsonObject>
#include <QPointer>
#include <QQmlEngine>
#include <QSet>
#include <QThread>

#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <stop_token>
#include <utility>

// UI thread only. Gives every asset-backed clip of one TimelineModel its media, however the clip
// arrived: a drop, an Assistant command, a workflow, an undo or redo, or a document from another
// process. It watches the model. For each clip that has a `currentAssetId` and no registered
// media, it resolves the asset once on a worker thread and calls TimelineModel::registerMedia.
// It also extracts the linked audio of a placed video and settles the placeholder clip.
//
// Owner: the TimelineModel it serves is its Qt parent (attach), so the model destroys it. The
// editor attaches it next to its model (main.cpp). An AssetBrowser attaches one to a model that
// has none. A worker thread is a Qt child of the resolver. The destructor interrupts the worker
// and waits for it. A worker that does not stop in time loses its parent and deletes itself when
// it finishes. It holds its inputs by value and shares only the thread-safe MediaProtection.
class ClipMediaResolver final : public QObject {
    Q_OBJECT
public:
    ~ClipMediaResolver() override;
    static ClipMediaResolver* forTimeline(TimelineModel* model);
    // The model's resolver. Makes it, as a child of `model`, when the model has none.
    static ClipMediaResolver* attach(TimelineModel& model, const nt::server::AssetCacheRoot& cache);

    // True with a Host or a server to read media from.
    bool configured() const;
    bool busy() const { return !m_thread.isNull(); }
    bool hasPendingMedia() const { return m_dirty || busy() || !m_requests.empty(); }
    // The QML engine whose installed Host comes before the active Host.
    void setEngine(QQmlEngine* engine);
    void setHostForTest(std::shared_ptr<nt::server::TimelineHost> host);

    // The asset row of the placement edit that runs between the two calls. The audio that the
    // edit links to a video is extracted from this asset. Without it, the resolver reads the
    // asset from the linked video clip.
    void beginPlacement(const QJsonObject& asset);
    void endPlacement();
    // Looks at the document now. A model change does the same on its own.
    void resolvePending();
    // Resolves the clip's media again, also when it has media.
    void resolveClip(const QString& clipId);

signals:
    void mediaIdle();

private:
    friend class TestAssetBrowser;
    struct Result {
        std::optional<nt::Clip> media = {};
        QJsonObject settlement = {};
    };
    struct RequestContext {
        std::shared_ptr<nt::server::TimelineHost> host;
        // Strong service handles captured on the UI thread before the worker starts.
        std::shared_ptr<nodetool::MediaStore> media;
        std::shared_ptr<nodetool::app::Assets> assets;
        std::optional<nt::server::SaveTarget> target;
        std::stop_token stop;
        RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                       std::optional<nt::server::SaveTarget> targetValue,
                       std::stop_token stopToken = {},
                       std::shared_ptr<nodetool::app::Assets> assetsValue = nullptr);
        RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                       std::shared_ptr<nodetool::MediaStore> mediaValue,
                       std::shared_ptr<nodetool::app::Assets> assetsValue,
                       std::optional<nt::server::SaveTarget> targetValue);
    };
    struct Request {
        std::function<Result(RequestContext&)> work;
        std::function<void(const Result&)> done;
    };
    struct AudioSettlement {
        quint64 token;
        QJsonObject payload;
        QJsonObject capturedDocument;
    };
    using ClipAsset = std::pair<QString, QString>;

    ClipMediaResolver(TimelineModel& model, const nt::server::AssetCacheRoot& cache);
    const std::shared_ptr<nt::assets::MediaProtection>& mediaProtection() const { return m_protection; }
    std::shared_ptr<nt::server::TimelineHost> resolveHost();
    void request(std::function<Result(RequestContext&)> work, std::function<void(const Result&)> done);
    void queueMedia(const QJsonObject& asset, const QJsonObject& clip, quint64 generation);
    void queueLinkedAudio(const QJsonObject& asset, const QString& audioClipId, quint64 generation, quint64 token,
                          const QJsonObject& capturedResult, const QString& createdAudioTrackId);
    // The asset whose audio the placeholder clip `audio` stands for, or an empty object.
    QJsonObject linkedAudioSource(const nt::Clip& audio, const nt::schema::Root& before) const;
    void reconcileLinkedAudio();
    void documentReplaced();
    void modelChanged(const ChangeSet& changes);
    void undoIndexChanged();
    void scheduleTick();
    void tick();
    enum class Look { LinkedAudio, All };
    void scan(Look look);
    void adoptLoadedClips();
    void refreshTarget();
    void protectDocumentMedia();
    QSet<ClipAsset> assetClips() const;

    const QPointer<TimelineModel> m_model;
    const QString m_cachePath;
    // Shared with worker threads, which pin the files and leases they fetch after the resolver
    // can be gone.
    const std::shared_ptr<nt::assets::MediaProtection> m_protection;
    std::optional<nt::server::SaveTarget> m_target;
    QPointer<QQmlEngine> m_engine;
    // Shared with the workers that read through the Host.
    std::shared_ptr<nt::server::TimelineHost> m_testHost;
    std::shared_ptr<nt::server::TimelineHost> m_cachedHost;
    QString m_cachedHostKey;
    // The running worker, a Qt child of the resolver.
    QPointer<QThread> m_thread;
    std::deque<Request> m_requests;
    // The (clip id, asset id) pairs that have a request or a result, or that the loaded
    // document's media plan delivers. Cleared when a document replaces the old one.
    QSet<ClipAsset> m_seen;
    // The pairs of a document that replaced the old one, until the next look decides whether
    // the document's media plan delivers them.
    QSet<ClipAsset> m_loaded;
    bool m_adoptLoaded = false;
    // The placeholder clips whose audio extraction started.
    QSet<QString> m_extracting;
    // Shared settled snapshot per undo command token so sibling clips in a batched
    // command accumulate their audio settlements instead of overwriting each other.
    QHash<quint64, QJsonObject> m_commandDocuments;
    QHash<QString, AudioSettlement> m_settlements;
    std::optional<QJsonObject> m_placement;
    bool m_reconciling = false;
    bool m_dirty = false;
    bool m_protectDue = false;
    bool m_tickQueued = false;
};
