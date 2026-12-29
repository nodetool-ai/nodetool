#pragma once
#include <QHash>
#include <QJsonObject>
#include <QJsonValue>
#include <QObject>
#include <QPointer>
#include <QVariant>
#include <QTimer>
#include <QtQmlIntegration/qqmlintegration.h>

#include <deque>
#include <functional>
#include <memory>

namespace nt::documentservice { class DocumentServiceClient; }
class StoryboardTextDraft;
class StoryboardShotModel;
class StoryboardSceneModel;

// UI thread only.
// Keeps unsubmitted edits only. The controller owns loaded resources, transport
// and persistence, and the host app supplies it. A controller has the
// properties result, busy and error, the signal changed(), and the invokable
// saveStoryboard(QJsonObject, QByteArray). documentBytes() supplies the loaded
// document in its original key order. It may also have saveScript(QJsonObject, QByteArray),
// saveEntity(QJsonObject, QJsonValue), draftScope() and linkedResources().
// draftScope() separates drafts of one document opened in different scopes.
class StoryWorkspace : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_MOC_INCLUDE("StoryboardTextDraft.h")
    Q_MOC_INCLUDE("StoryboardShotModel.h")
    Q_MOC_INCLUDE("StoryboardSceneModel.h")
    Q_PROPERTY(QObject* controller READ controller WRITE setController NOTIFY changed)
    Q_PROPERTY(QString resourceId READ resourceId NOTIFY resourceChanged)
    Q_PROPERTY(QString resourceName READ resourceName NOTIFY resourceChanged)
    Q_PROPERTY(QString updatedAt READ updatedAt NOTIFY resourceChanged)
    Q_PROPERTY(QString brief READ brief NOTIFY resourceChanged)
    Q_PROPERTY(QString style READ style NOTIFY resourceChanged)
    Q_PROPERTY(QString aspectRatio READ aspectRatio NOTIFY resourceChanged)
    Q_PROPERTY(QString directorModelId READ directorModelId NOTIFY resourceChanged)
    Q_PROPERTY(QString imageModelId READ imageModelId NOTIFY resourceChanged)
    Q_PROPERTY(QString videoModelId READ videoModelId NOTIFY resourceChanged)
    Q_PROPERTY(QString linkedScriptId READ linkedScriptId NOTIFY resourceChanged)
    Q_PROPERTY(QStringList boardEntityIds READ boardEntityIds NOTIFY resourceChanged)
    Q_PROPERTY(quint64 resourceRevision READ resourceRevision NOTIFY resourceChanged)
    Q_PROPERTY(StoryboardTextDraft* textDraft READ textDraft CONSTANT)
    Q_PROPERTY(StoryboardShotModel* shotModel READ shotModel CONSTANT)
    Q_PROPERTY(StoryboardSceneModel* sceneModel READ sceneModel CONSTANT)
    Q_PROPERTY(bool dirty READ dirty NOTIFY changed)
    Q_PROPERTY(bool hasPendingTextDraft READ hasPendingTextDraft NOTIFY changed)
    Q_PROPERTY(bool hasUnsavedChanges READ hasUnsavedChanges NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QVariantList linkedResources READ linkedResources NOTIFY changed)
    Q_PROPERTY(QStringList entityIds READ entityIds NOTIFY changed)
    Q_PROPERTY(bool serviceMode READ serviceMode NOTIFY changed)
    Q_PROPERTY(bool serviceAvailable READ serviceAvailable NOTIFY changed)
    Q_PROPERTY(bool serviceCanEdit READ serviceCanEdit NOTIFY changed)
    Q_PROPERTY(bool hasScriptTextDrafts READ hasScriptTextDrafts NOTIFY changed)
    Q_PROPERTY(QStringList orphanScriptDraftIds READ orphanScriptDraftIds NOTIFY changed)
    Q_PROPERTY(int scriptTextDraftRevision READ scriptTextDraftRevision NOTIFY changed)
    Q_PROPERTY(bool serviceEditsRetained READ serviceEditsRetained NOTIFY changed)
    Q_PROPERTY(bool projectSaveEnabled READ projectSaveEnabled NOTIFY changed)
    Q_PROPERTY(bool canUndo READ canUndo NOTIFY changed)
    Q_PROPERTY(bool canRedo READ canRedo NOTIFY changed)
public:
    explicit StoryWorkspace(QObject* parent = nullptr);
    ~StoryWorkspace() override;
    bool serviceMode() const { return bool(m_service); }
    bool serviceAvailable() const;
    bool serviceCanEdit() const;
    bool servicePending() const;
    qint64 serviceRevision() const;
    quint64 documentGeneration() const { return m_documentGeneration; }
    bool saving() const;
    StoryboardTextDraft* textDraft() const { return m_textDraft.get(); }
    StoryboardShotModel* shotModel() const { return m_shotModel.get(); }
    StoryboardSceneModel* sceneModel() const { return m_sceneModel.get(); }
    Q_INVOKABLE QJsonObject activeResourceJson() const { return activeResource(); }
    bool replaceResourceGuarded(const QJsonObject& edited,
                                const QString& expectedDocId,
                                qint64 expectedServiceRevision,
                                quint64 expectedLocalGeneration,
                                std::function<void()> onServiceApplied = {});
    bool canUndo() const;
    bool projectSaveEnabled() const;
    bool serviceEditsRetained() const;
    Q_INVOKABLE void discardRetainedServiceEdits();
    bool canRedo() const;
    // A service-backed workspace remains attached to the same session until closed.
    Q_INVOKABLE bool openDocumentService(int port, const QString& token);
    Q_INVOKABLE bool reconnectDocumentService();
    Q_INVOKABLE bool editScript(const QString& operation, const QJsonObject& payload);
    Q_INVOKABLE bool editStoryboard(const QString& operation, const QJsonObject& payload);
    QVariantMap scriptTextDrafts() const;
    bool hasScriptTextDrafts() const { return !m_scriptTextDrafts.isEmpty(); }
    QStringList orphanScriptDraftIds() const;
    int scriptTextDraftRevision() const { return m_scriptTextDraftRevision; }
    Q_INVOKABLE bool hasScriptTextDraft(const QString& lineId) const;
    Q_INVOKABLE QString scriptTextDraft(const QString& lineId) const;
    Q_INVOKABLE void stageScriptText(const QString& lineId, const QString& text);
    Q_INVOKABLE bool submitScriptText(const QString& lineId);
    Q_INVOKABLE void discardScriptText(const QString& lineId);
    Q_INVOKABLE bool undo();
    Q_INVOKABLE bool redo();
    QObject* controller() const { return m_controller; }
    void setController(QObject* controller);
    QString resourceId() const;
    QString resourceName() const;
    QString updatedAt() const;
    QString brief() const;
    QString style() const;
    QString aspectRatio() const;
    QString directorModelId() const;
    QString imageModelId() const;
    QString videoModelId() const;
    QString linkedScriptId() const;
    QStringList boardEntityIds() const;
    quint64 resourceRevision() const { return m_resourceRevision; }
    bool dirty() const;
    bool hasPendingTextDraft() const;
    bool hasUnsavedChanges() const;
    QString error() const;
    QStringList entityIds() const;
    QVariantList linkedResources() const;
    Q_INVOKABLE bool patchShot(const QString& id, const QString& field, const QJsonValue& value);
    Q_INVOKABLE bool patchSpeaker(const QString& id, const QString& field, const QJsonValue& value);
    Q_INVOKABLE bool patchEntity(const QString& field, const QJsonValue& value);
    Q_INVOKABLE bool patchDocument(const QString& field, const QJsonValue& value);
    Q_INVOKABLE bool applyShotDraft(const QString& shotId, const QJsonObject& patch);
    Q_INVOKABLE bool nudgeShot(const QString& shotId, int direction);
    Q_INVOKABLE bool removeShotVersion(const QString& shotId, const QString& kind, int index);
    Q_INVOKABLE bool assignShotMedia(const QString& shotId, const QString& kind,
                                     const QString& assetId, const QString& uri = {});
    // Board edits. insertShot and duplicateShot return the new shot's id, or an empty string.
    Q_INVOKABLE QString insertShot(const QString& afterShotId);
    Q_INVOKABLE QString duplicateShot(const QString& shotId);
    Q_INVOKABLE bool removeShot(const QString& shotId);
    Q_INVOKABLE bool moveShot(const QString& shotId, const QString& sceneId, int position);
    Q_INVOKABLE bool patchBoard(const QString& field, const QJsonValue& value);
    Q_INVOKABLE bool toggleShotEntity(const QString& shotId, const QString& entityId);
    Q_INVOKABLE QString createScene(const QString& slugline = {}, const QString& afterSceneId = {});
    Q_INVOKABLE bool updateScene(const QString& sceneId, const QJsonObject& patch);
    Q_INVOKABLE bool mergeSceneIntoPrevious(const QString& sceneId);
    // Keeps an edit made elsewhere, such as a script line, as the draft of the open document.
    Q_INVOKABLE bool replaceResource(const QJsonObject& edited);
    Q_INVOKABLE bool save();
    Q_INVOKABLE void discard();
    Q_INVOKABLE QString json(const QJsonValue& value) const;
    Q_INVOKABLE QString jsonDraft(const QString& shotId, const QString& field, const QJsonValue& fallback) const;
    Q_INVOKABLE void setJsonDraft(const QString& shotId, const QString& field, const QString& text);
    Q_INVOKABLE bool patchJson(const QString& shotId, const QString& field, const QString& text);
signals:
    void changed();
    void resourceChanged();
    void saveFinished(bool ok, const QString& error);
private slots:
    void observe();
    void draftAssetsSettled(const QString& draftId, const QString& error);
private:
    bool busy() const;
    QString controllerError() const;
    struct Draft {
        QJsonObject base;
        QJsonObject edited;
        QByteArray document;
    };
    struct LocalSnapshot {
        bool isEntity = false;
        QJsonObject payload;
        QByteArray document;
        bool hasName = false;
        QString name;
        bool hasTimelineId = false;
        QJsonValue timelineId;
        bool operator==(const LocalSnapshot& other) const = default;
    };
    QString key() const;
    QJsonObject current() const;
    QJsonObject activeResource() const;
    QJsonObject controllerResource() const;
    QByteArray activeDocumentBytes() const;
    bool retain(const QJsonObject& edited, const QString& error, bool recordHistory = true, QByteArray document = {});
    bool keepDraft(const Draft& draft, bool recordHistory);
    static LocalSnapshot captureLocalSnapshot(const QJsonObject& resource, const QByteArray& document);
    static QJsonObject applyLocalSnapshot(QJsonObject base, const LocalSnapshot& snapshot);
    void clearLocalHistory();
    bool dispatchServiceStoryboardOp(const QString& operation, const QJsonObject& payload);
    bool protectsDraftAssets() const;
    bool requestDraftProtection(const QJsonObject& resource, const QByteArray& document);
    void refreshDraftProtection();
    void releaseDraftProtection();
    void attachConfiguredService();
    bool connectDocumentService(quint16 port, const QString& token);
    QString m_attachmentKey;
    QString m_attachmentError;
    QVariantMap m_localServiceLaunch;
    bool m_relaunching = false;
    bool m_projectWriteRequested = false;
    bool m_projectBaseVerified = false;
    QJsonObject m_projectBase;
    QString m_serviceKey;
    QTimer m_draftRefresh;
    QString m_draftLeaseId;
    QString m_draftLeaseKey;
    Draft m_pendingDraft;
    bool m_pendingDraftRecordHistory = true;
    bool m_pendingRegistration = false;
    bool m_pendingSave = false;
    qint64 m_pendingServiceSaveRevision = -1;
    bool receiveServiceSnapshot(const QJsonObject& snapshot);
    bool receiveServiceDelta(const QJsonObject& frame);
    void serviceStateChanged();
    QPointer<QObject> m_controller;
    std::unique_ptr<nt::documentservice::DocumentServiceClient> m_service;
    std::unique_ptr<StoryboardTextDraft> m_textDraft;
    std::unique_ptr<StoryboardShotModel> m_shotModel;
    std::unique_ptr<StoryboardSceneModel> m_sceneModel;
    void syncProjectionModels();
    quint64 m_resourceRevision = 0;
    quint64 m_documentGeneration = 0;
    QJsonObject m_serviceResource;
    QByteArray m_serviceDocument;
    QJsonObject m_serviceObservedResource;
    QHash<QString, Draft> m_drafts;
    std::deque<LocalSnapshot> m_localUndo;
    std::deque<LocalSnapshot> m_localRedo;
    QString m_localHistoryKey;
    QJsonObject m_localHistoryLoaded;
    struct ScriptTextDraft { QString base; QString text; };
    QHash<QString, ScriptTextDraft> m_scriptTextDrafts;
    int m_scriptTextDraftRevision = 0;
    struct JsonDraft { QString text; QString error; };
    QHash<QString, QHash<QString, JsonDraft>> m_jsonDrafts;
    QString m_submitting;
    QJsonObject m_submitted;
    QString m_error;
    QString m_observedKey;
    QJsonObject m_observedResource;
    QVariantList m_observedLinked;
    QString m_observedError;
    bool m_observedBusy = false;
    bool m_hasObserved = false;
    bool m_observedTextDraftPending = false;
    quint64 m_saveFinishedSeq = 0;
    void emitSaveFinished(bool ok, const QString& error);
    mutable QByteArray m_cachedScope;
    mutable QString m_cachedScopeHash;
};
