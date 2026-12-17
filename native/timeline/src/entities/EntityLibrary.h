#pragma once
#include "EntitySource.h"
#include "server/TimelineHost.h"
#include <QJsonObject>
#include <QHash>
#include <QObject>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QSet>
#include <QtQmlIntegration/qqmlintegration.h>
#include <memory>
#include <stop_token>

// The timeline's EntitySource over its TimelineHost: asset rows, the session RPC and the media store.
// UI thread only. Worker threads run Row/MediaStore queries and post results back via queued calls.
class EntityLibrary : public EntitySource {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QString projectId READ projectId WRITE setProjectId NOTIFY changed)
public:
    explicit EntityLibrary(QObject* parent = nullptr);
    ~EntityLibrary() override;
    void setHostForTest(std::shared_ptr<nt::server::TimelineHost> host);
    QString projectId() const { return m_projectId; }
    void setProjectId(const QString& id);
    bool configured() const override;
    QVariantList entities() const override { return m_entities; }
    QVariantMap imageUrls() const override { return m_imageUrls; }
    QVariantList images() const override { return m_images; }
    bool loading() const override { return m_loading; }
    bool imagesLoading() const override { return m_imagesLoading; }
    bool uploading() const override { return m_uploading; }
    QString uploadError() const override { return m_uploadError; }
    void uploadImages(const QList<QUrl>& files) override;
    void resolveImages(const QStringList& ids) override;
    bool saving() const override { return m_saving; }
    QString error() const override { return m_error; }
    QString imagesError() const override { return m_imagesError; }
    QString saveError() const override { return m_saveError; }
    QString actionError() const override { return m_actionError; }
    bool canUndo() const override { return !m_removed.isEmpty(); }
    QString removedName() const override;
    void clearActionError() override;
    void ensureLoaded() override;
    void resetForDocument(bool reloadNow = false) override;
    Q_INVOKABLE void configure(const QUrl& server, const QString& token = {});
    void reload() override;
    void loadImages() override;
    void save(const QVariantMap& draft) override;
    void remove(const QString& id) override;
    void undoRemove() override;
    void dismissRemoved() override;
private:
    std::shared_ptr<nt::server::TimelineHost> resolveHost();
    void cancelWork();
    void reset();
    void load(bool images);
    void finishUpload();
    enum class Write { Save, Remove, Restore };
    void write(const QVariantMap& draft, Write mode);
    QString m_projectId, m_token, m_error, m_imagesError, m_saveError, m_actionError;
    QString m_uploadError;
    bool m_uploading = false, m_uploadRefreshPending = false;
    QStringList m_uploadedIds;
    QUrl m_server;
    std::shared_ptr<nt::server::TimelineHost> m_testHost;
    std::shared_ptr<nt::server::TimelineHost> m_cachedHost;
    QString m_cachedHostKey;
    // Shared with worker threads so reset/reconfigure/destructor cancels in-flight row/session calls.
    std::shared_ptr<std::stop_source> m_workStop;
    QVariantList m_entities, m_images;
    QVariantMap m_imageUrls;
    struct Removed { QString id; QJsonObject marker; };
    QList<Removed> m_removed;
    QHash<QString, QJsonObject> m_listedMarkers;
    QSet<QString> m_removing;
    bool m_loading = false, m_imagesLoading = false, m_saving = false, m_loaded = false;
    quint64 m_revision = 0, m_imagesRevision = 0, m_scopeEpoch = 0;
};
