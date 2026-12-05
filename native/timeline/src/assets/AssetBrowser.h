#pragma once
#include "assets/TimelineMediaConsumer.h"
#include "server/AutosaveController.h"
#include "server/SessionRpc.h"
#include "server/TimelineHost.h"
#include "model/TimelineModel.h"
#include "model/TrackWindowModel.h"
#include "assets/AssetMedia.h"
#include "AssetListModel.h"
#include <QJsonArray>
#include <QJsonObject>
#include <QPointer>
#include <QElapsedTimer>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QtQmlIntegration/qqmlintegration.h>
#include <functional>
#include <atomic>
#include <deque>
#include <memory>
#include <optional>

class AssetBrowser : public nt::assets::TimelineMediaConsumer {
    Q_OBJECT
    Q_INTERFACES(QQmlParserStatus)
    QML_ELEMENT
    Q_PROPERTY(bool configured READ configured NOTIFY libraryScopeChanged)
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    Q_PROPERTY(QString error READ error NOTIFY stateChanged)
    Q_PROPERTY(QVariantMap thumbnails READ thumbnails NOTIFY thumbnailsChanged)
    // Full-size image URLs, filled by requestThumbnail with the thumbnail.
    Q_PROPERTY(QVariantMap originals READ originals NOTIFY thumbnailsChanged)
    // The name and entity kind of each asset requestThumbnail fetched.
    Q_PROPERTY(QVariantMap details READ details NOTIFY thumbnailsChanged)
    // A cached copy of the rows for script callers. Views use assetModel.
    Q_PROPERTY(QVariantList assets READ assets NOTIFY assetsChanged)
    Q_PROPERTY(AssetListModel* assetModel READ assetModel CONSTANT)
    Q_PROPERTY(TimelineModel* timeline READ timeline WRITE setTimeline NOTIFY timelineChanged)
    Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY filtersChanged)
    Q_PROPERTY(QString typeFilter READ typeFilter WRITE setTypeFilter NOTIFY filtersChanged)
    Q_PROPERTY(QString tagFilter READ tagFilter WRITE setTagFilter NOTIFY filtersChanged)
    Q_PROPERTY(bool favoritesOnly READ favoritesOnly WRITE setFavoritesOnly NOTIFY filtersChanged)
    Q_PROPERTY(QString libraryScope READ libraryScope NOTIFY libraryScopeChanged)
    Q_PROPERTY(QVariantList breadcrumbs READ breadcrumbs NOTIFY folderChanged)
    Q_PROPERTY(QVariantList transfers READ transfers NOTIFY transfersChanged)
    Q_PROPERTY(QString folderId READ folderId WRITE setFolderId NOTIFY folderChanged)
    // The open server timeline's AutosaveController. Its `workspacefile` push
    // for the project folder refreshes the rows: an outside rename changes an
    // asset's name, an outside delete makes it offline.
    Q_PROPERTY(QObject* autosave READ autosave WRITE setAutosave NOTIFY autosaveChanged)
    // The workspace of the project's folder (ProjectFolderState). Empty while
    // unknown: then every `workspacefile` push refreshes.
    Q_PROPERTY(QString folderWorkspaceId READ folderWorkspaceId WRITE setFolderWorkspaceId NOTIFY autosaveChanged)
public:
    explicit AssetBrowser(QObject* parent = nullptr);
    explicit AssetBrowser(const nt::server::AssetCacheRoot& cache, QObject* parent = nullptr);
    ~AssetBrowser() override;
    void setHostForTest(std::shared_ptr<nt::server::TimelineHost> host);
    bool configured() const;
    bool busy() const { return !m_thread.isNull(); }
    QString error() const { return m_error; }
    QVariantMap thumbnails() const { return m_thumbnails; }
    QVariantMap originals() const { return m_originals; }
    QVariantMap details() const { return m_details; }
    Q_INVOKABLE void requestThumbnail(const QString& assetId);
    // Asks the server for one asset. assetLocated follows when it exists.
    Q_INVOKABLE void locateAsset(const QString& assetId);
    QVariantList assets() const { return m_assetList; }
    AssetListModel* assetModel() { return &m_model; }
    QString searchText() const { return m_searchText; }
    QString typeFilter() const { return m_typeFilter; }
    QString tagFilter() const { return m_tagFilter; }
    bool favoritesOnly() const { return m_favoritesOnly; }
    void setSearchText(const QString& value);
    void setTypeFilter(const QString& value);
    void setTagFilter(const QString& value);
    void setFavoritesOnly(bool value);
    QString libraryScope() const;
    QVariantList breadcrumbs() const;
    QVariantList transfers() const { return m_transfers; }
    Q_INVOKABLE void createFolder(const QString& name);
    Q_INVOKABLE void renameAsset(const QString& id, const QString& name);
    Q_INVOKABLE void moveAsset(const QString& id, const QString& parentId);
    Q_INVOKABLE void deleteAsset(const QString& id);
    Q_INVOKABLE void setAssetTags(const QString& id, const QStringList& tags);
    Q_INVOKABLE void setFavorite(const QString& id, bool favorite);
    Q_INVOKABLE void retryImport(const QString& id);
    Q_INVOKABLE void clearFinishedTransfers();
    TimelineModel* timeline() const;
    void setTimeline(TimelineModel* model);
    QString folderId() const { return m_folderId; }
    void setFolderId(const QString& id);
    Q_INVOKABLE void openFolder(const QString& id);
    Q_INVOKABLE void goUp();
    Q_INVOKABLE void refresh();
    Q_INVOKABLE void importFiles(const QList<QUrl>& urls);
    Q_INVOKABLE QString mediaType(const QVariantMap& asset) const;
    Q_INVOKABLE QString trackAt(TrackWindowModel* rows, double contentY) const;
    Q_INVOKABLE bool canDrop(const QVariantMap& asset, const QString& trackId) const;
    Q_INVOKABLE bool drop(const QVariantMap& asset, const QString& trackId, double startMs,
                          const QString& mode, double snapMs);
    Q_INVOKABLE bool placeSource(const QJsonObject& payload);
    // Runs `edit` as the placement edit `editName` and resolves the media of the clips it adds,
    // as a drop does. The Assistant's add_media_clip goes through here with its checked edit.
    bool placeAsset(const QString& editName, const QJsonObject& payload, const nt::app::Edit& edit);
    Q_INVOKABLE void resolveClipMedia(const QVariantMap& asset, const QString& clipId);
    Q_INVOKABLE QUrl mediaUrl(const QString& path) const;
    QObject* autosave() const { return m_autosave; }
    void setAutosave(QObject* autosave);
    QString folderWorkspaceId() const { return m_folderWorkspaceId; }
    void setFolderWorkspaceId(const QString& id);
    // Files in workspace `workspaceId` changed outside this view.
    void workspaceFilesChanged(const QString& workspaceId);
    // Points an offline asset at the file's new place (assets.relinkExternal).
    Q_INVOKABLE void relinkAsset(const QString& id, const QUrl& file);
signals:
    void autosaveChanged();
    void thumbnailsChanged();
    void filtersChanged();
    void libraryScopeChanged();
    void transfersChanged();
    void stateChanged();
    void assetsChanged();
    // refresh() sent a new query. The rows change only when its result differs.
    void queryStarted();
    void timelineChanged();
    void folderChanged();
    void assetLocated(const QVariantMap& asset);
private:
    friend class TestAssetBrowser;
    friend class TestLibraryData;
    struct QueuedImport {
        QString file;
        QJsonObject fields;
        QString folder;
        QString id;
    };
    struct Result {
        QJsonArray assets;
        QString error;
        bool replace = false;
        QStringList failedWatchIds = {};
        QJsonObject settlement = {};
        std::optional<QString> folder = {};
        std::optional<nt::Clip> media = {};
        std::optional<quint64> queryGeneration = {};
        bool display = true;
        // The project the server files the timeline under, when the work asked.
        std::optional<QString> project = {};
    };
    struct RequestContext {
        std::shared_ptr<nt::server::TimelineHost> host;
        // Strong service handles captured on the UI thread before launching the worker.
        std::shared_ptr<nodetool::rows::Rows> rows;
        std::shared_ptr<nodetool::MediaStore> media;
        std::shared_ptr<nodetool::session::ServerSession> session;
        bool isLocal = false;
        QString localUserId;
        std::optional<nt::server::SaveTarget> target;
        std::stop_token stop;
        std::unique_ptr<nt::server::SessionRpcClient> client;
        RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                       std::optional<nt::server::SaveTarget> targetValue,
                       std::stop_token stopToken = {},
                       std::unique_ptr<nt::server::SessionRpcClient> clientValue = nullptr);
        RequestContext(std::shared_ptr<nt::server::TimelineHost> hostValue,
                       std::shared_ptr<nodetool::rows::Rows> rowsValue,
                       std::shared_ptr<nodetool::MediaStore> mediaValue,
                       std::shared_ptr<nodetool::session::ServerSession> sessionValue,
                       bool isLocalValue,
                       QString localUserIdValue,
                       std::optional<nt::server::SaveTarget> targetValue,
                       std::stop_token stopToken = {},
                       std::unique_ptr<nt::server::SessionRpcClient> clientValue = nullptr);
        nt::server::SessionRpcClient* writeClient();
    };
    void request(std::function<Result(RequestContext&)> work,
                 std::function<void(const Result&)> done = {},
                 std::optional<quint64> documentEpoch = {},
                 std::shared_ptr<std::atomic_bool> queryCancel = {});
    std::shared_ptr<nt::server::TimelineHost> resolveHost();
    void updateAsset(const QJsonObject& fields);
    QString projectId() const;
    QString timelineId() const;
    // True at most once a minute: whether the next request asks the server for the timeline's project.
    bool projectCheckDue();
    void transferState(const QString& id, const QString& status, const QString& error = {});
    void importNext();
    QueuedImport takeNextImport();
    void pollProxies();
    void receive(const Result& result);
    // Diffs next into the model. reset clears the view, for a new folder, project or filter.
    void applyAssets(const QJsonArray& next, bool reset = false);
    // `edit` is null for the registered edit of `editName`.
    bool applyDrop(const QJsonObject& payload, const QString& editName = "assets.dropAsset",
                   const nt::app::Edit* edit = nullptr);
    void queueMedia(const QJsonObject& asset, const QJsonObject& clip,
                    QPointer<TimelineModel> model, quint64 generation);
    void queueLinkedAudio(const QJsonObject& asset, const QString& audioClipId,
                          QPointer<TimelineModel> model, quint64 generation, quint64 token,
                          const QJsonObject& capturedResult, const QString& createdAudioTrackId);
    void resetDocumentState();
    void protectDocumentMedia();
    void scheduleProtectDocumentMedia();
    bool m_protectQueued = false;
    void reconcileLinkedAudio();
    struct AudioSettlement {
        quint64 token;
        QJsonObject payload;
        QJsonObject capturedDocument;
    };
    QHash<QString, AudioSettlement> m_settlements;
    bool m_reconciling = false;
    std::optional<nt::server::SaveTarget> m_target;
    std::shared_ptr<nt::server::TimelineHost> m_testHost;
    std::shared_ptr<nt::server::TimelineHost> m_cachedHost;
    QString m_cachedHostKey;
    QPointer<TimelineModel> m_timeline;
    QPointer<nt::server::AutosaveController> m_autosave;
    QString m_folderWorkspaceId;
    QElapsedTimer m_projectCheck;
    QPointer<QThread> m_thread;
    QJsonArray m_assets;
    QVariantList m_assetList;
    AssetListModel m_model;
    QVariantMap m_thumbnails;
    QVariantMap m_originals;
    QVariantMap m_details;
    QHash<QString, int> m_pending;
    std::deque<QueuedImport> m_files;
    QString m_searchText;
    QString m_typeFilter;
    QString m_tagFilter;
    bool m_favoritesOnly = false;
    quint64 m_queryGeneration = 0;
    quint64 m_documentEpoch = 0;
    // native-rules #1: std::shared_ptr atomic flag shared with a worker, no justification comment
    std::shared_ptr<std::atomic_bool> m_activeQueryCancel;
    bool m_hasQueried = false;
    QString m_libraryProject;
    QUrl m_libraryServer;
    QHash<QString, QString> m_folderNames;
    QVariantList m_transfers;
    QHash<QString, QueuedImport> m_imports;
    QString m_error;
    QString m_folderId;
    QStringList m_folderPath;
    struct Request {
        std::function<Result(RequestContext&)> work;
        std::function<void(const Result&)> done;
        std::optional<quint64> documentEpoch;
        // Shared with the worker thread so a newer query cancels the in-flight page loop.
        std::shared_ptr<std::atomic_bool> queryCancel;
    };
    std::deque<Request> m_requests;
    QTimer m_poll;
};
