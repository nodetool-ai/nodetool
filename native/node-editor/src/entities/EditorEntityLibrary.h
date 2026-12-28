#pragma once

#include "EntitySource.h"

#include <nodetool/app_host/assets.h>
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>

#include <QHash>
#include <QJsonObject> // json-boundary: entity metadata CAS markers
#include <QSet>
#include <QString>
#include <QStringList>
#include <QUrl>

#include <functional>
#include <memory>
#include <vector>

namespace nodetool::node_editor {

class EditorHost;

// NodeTool.Entities EntitySource backend adapter for native/node-editor over
// EditorHost (supporting both remote server via EditorRpc/Rows and local daemon
// via Rows/AppHost::assets/AppHost::call).
//
// Thread affinity: UI thread only. Every host call returns a nodetool::Op
// delivered back to this thread through nodetool::qt::Receiver + QPointer.
// Ownership: owned by EditorWindow (or test fixture). Cancels in-flight tasks
// on reset, host change, and destruction.
class EditorEntityLibrary final : public EntitySource {
    Q_OBJECT
    Q_PROPERTY(QString projectId READ projectId WRITE setProjectId NOTIFY projectIdChanged)
public:
    // Injectable test backend so unit tests can exercise listing, create/edit/CAS,
    // remove/undo, image loading, upload, and resolveImages without a server.
    struct Backend {
        bool isLocal = false;
        QUrl baseUrl;
        std::shared_ptr<nodetool::rows::Rows> rows;
        std::shared_ptr<nodetool::app::Assets> assets;
        std::function<nodetool::Op<QJsonValue>(const QString &procedure, const QJsonObject &input, bool mutation)> trpc; // json-boundary: tRPC wire values
        std::function<nodetool::Op<QByteArray>(const QString &filePath, const QJsonObject &fields)> upload; // json-boundary: asset upload metadata
        std::function<nodetool::Op<void>(const QString &projectId, const QString &entityId)> assignProject;
    };

    explicit EditorEntityLibrary(QObject *parent = nullptr);
    ~EditorEntityLibrary() override;
    EditorEntityLibrary(const EditorEntityLibrary &) = delete;
    EditorEntityLibrary &operator=(const EditorEntityLibrary &) = delete;

    void setHost(const std::shared_ptr<EditorHost> &host);
    void setBackendForTest(Backend backend);

    QString projectId() const { return m_projectId; }
    void setProjectId(const QString &id);

    bool configured() const override;
    QVariantList entities() const override { return m_entities; }
    QVariantMap imageUrls() const override { return m_imageUrls; }
    QVariantList images() const override { return m_images; }
    bool loading() const override { return m_loading; }
    bool imagesLoading() const override { return m_imagesLoading; }
    bool uploading() const override { return m_uploading; }
    QString uploadError() const override { return m_uploadError; }
    bool saving() const override { return m_saving; }
    QString error() const override { return m_error; }
    QString imagesError() const override { return m_imagesError; }
    QString saveError() const override { return m_saveError; }
    QString actionError() const override { return m_actionError; }
    bool canUndo() const override { return !m_removed.isEmpty(); }
    QString removedName() const override;

    Q_INVOKABLE void ensureLoaded() override;
    Q_INVOKABLE void reload() override;
    Q_INVOKABLE void resetForDocument(bool reloadNow = false) override;
    Q_INVOKABLE void loadImages() override;
    Q_INVOKABLE void uploadImages(const QList<QUrl> &files) override;
    Q_INVOKABLE void resolveImages(const QStringList &ids) override;
    Q_INVOKABLE void save(const QVariantMap &draft) override;
    Q_INVOKABLE void remove(const QString &id) override;
    Q_INVOKABLE void undoRemove() override;
    Q_INVOKABLE void dismissRemoved() override;
    Q_INVOKABLE void clearActionError() override;

signals:
    void projectIdChanged();

private:
    enum class WriteMode { Save, Remove, Restore };

    struct PageLoadState;
    struct WriteState;

    Backend activeBackend() const;
    QString effectiveProjectId() const;
    void resetState();
    void track(nodetool::Task task);
    void loadList(bool images);
    void fetchNextPage(const std::shared_ptr<PageLoadState> &state, const QString &cursor);
    void finishListLoad(const std::shared_ptr<PageLoadState> &state, const QString &error);
    void startWrite(const QVariantMap &draft, WriteMode mode);
    void runWriteAttempt(const std::shared_ptr<WriteState> &state);
    void finishWrite(const std::shared_ptr<WriteState> &state, const QVariantMap &entity,
                     const QJsonObject &writtenMarker, const QJsonObject &removedMarker,
                     const QString &error, bool stale);
    void finishUpload();
    void uploadNext(const QList<QUrl> &files, int index, const QStringList &uploaded, const QStringList &errors,
                    quint64 epoch);

    std::weak_ptr<EditorHost> m_host;
    bool m_hasTestBackend = false;
    Backend m_testBackend;

    QString m_projectId;
    QString m_error;
    QString m_imagesError;
    QString m_saveError;
    QString m_actionError;
    QString m_uploadError;

    QVariantList m_entities;
    QVariantList m_images;
    QVariantMap m_imageUrls;

    struct RemovedEntry {
        QString id;
        QJsonObject marker; // json-boundary: nodetool_entity marker snapshot
    };
    QList<RemovedEntry> m_removed;
    QHash<QString, QJsonObject> m_listedMarkers; // json-boundary: nodetool_entity markers
    QSet<QString> m_removing;

    bool m_loading = false;
    bool m_imagesLoading = false;
    bool m_saving = false;
    bool m_loaded = false;
    bool m_uploading = false;
    bool m_uploadRefreshPending = false;
    QStringList m_uploadedIds;

    quint64 m_revision = 0;
    quint64 m_imagesRevision = 0;
    quint64 m_scopeEpoch = 0;

    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
};

} // namespace nodetool::node_editor
