#pragma once
#include "assets/TimelineMediaConsumer.h"
#include "model/TimelineModel.h"
#include "server/SessionRpc.h"
#include "assets/AssetMedia.h"
#include <nodetool/qt/receiver.h>
#include <QPointer>
#include <functional>
#include <atomic>
#include <memory>
#include <QtQmlIntegration/qqmlintegration.h>
namespace nodetool::daemon { class Client; }

// UI thread only. Background RPCs post results back through m_receiver.
class AssistController : public nt::assets::TimelineMediaConsumer {
    Q_OBJECT
    Q_INTERFACES(QQmlParserStatus)
    QML_ELEMENT
    Q_PROPERTY(TimelineModel* timeline READ model WRITE setModel NOTIFY changed)
    Q_PROPERTY(QVariantList words READ words NOTIFY changed)
    Q_PROPERTY(QVariantList beats READ beats NOTIFY changed)
    Q_PROPERTY(QVariantList scriptRows READ scriptRows NOTIFY changed)
    Q_PROPERTY(QVariantMap scriptHeader READ scriptHeader NOTIFY changed)
    Q_PROPERTY(QUrl scriptEditorLink READ scriptEditorUrl NOTIFY changed)
    Q_PROPERTY(bool scriptDirty READ scriptDirty NOTIFY scriptDraftsChanged)
    Q_PROPERTY(quint64 scriptDraftRevision READ scriptDraftRevision NOTIFY scriptDraftsChanged)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QVariant result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    // True after a call found no server. Panels show this as a state, not as an error.
    Q_PROPERTY(bool offline READ offline NOTIFY changed)
    Q_PROPERTY(bool documentOnly MEMBER m_documentOnly)
    Q_PROPERTY(bool linkedResourcesActive READ linkedResourcesActive WRITE setLinkedResourcesActive NOTIFY changed)
public:
    using MediaResolver = std::function<nt::Clip(const QJsonObject&)>;
    void setMediaResolver(MediaResolver resolver) { m_mediaResolver = std::move(resolver); }
    using Call = std::function<nt::server::RpcResult(bool, const QString&, const QJsonObject&)>;
    explicit AssistController(QObject* parent = nullptr);
    explicit AssistController(const nt::server::AssetCacheRoot& cache, QObject* parent = nullptr);
    ~AssistController() override;
    TimelineModel* model() const { return m_model; }
    void setModel(TimelineModel* model);
    void setCall(Call call) { m_call = std::move(call); }
    QVariantList words() const;
    QVariantList beats() const;
    QVariantList scriptRows() const;
    bool scriptDirty() const;
    quint64 scriptDraftRevision() const { return m_scriptDraftRevision; }
    Q_INVOKABLE bool hasScriptLineDraft(const QString& scriptId, const QString& lineId) const;
    // The id of the script line `step` lines after `lineId` (before it when negative), counting
    // only lines of the script, not retained drafts. Empty when there is none.
    Q_INVOKABLE QString neighbourScriptLine(const QString& lineId, int step) const;
    QVariantMap scriptHeader() const;
    Q_INVOKABLE QUrl scriptEditorUrl() const;
    Q_INVOKABLE bool addScriptLine();
    Q_INVOKABLE bool createLinkedScript();
    Q_INVOKABLE bool patchScriptLine(const QString& lineId, const QString& text);
    Q_INVOKABLE void setScriptLineDraft(const QString& scriptId, const QString& lineId, const QString& text);
    Q_INVOKABLE bool discardScriptDrafts(const QString& scriptId);
    Q_INVOKABLE bool saveScriptLineDraft(const QString& scriptId, const QString& lineId);
    Q_INVOKABLE bool removeEmptyScriptLineForScript(const QString& scriptId, const QString& lineId, const QString& text);
    Q_INVOKABLE bool removeEmptyScriptLine(const QString& lineId, const QString& text);
    Q_INVOKABLE bool addBeat(const QString& text, const QString& provider, const QString& model, const QString& voice);
    Q_INVOKABLE bool setBeatText(const QString& clipId, const QString& text);
    Q_INVOKABLE bool deleteBeat(const QString& clipId);
    Q_INVOKABLE bool reorderBeats(const QStringList& ids);
    QString error() const { return m_error; }
    QVariant result() const { return m_result; }
    bool busy() const { return m_busy; }
    bool offline() const { return m_offline; }
    Q_INVOKABLE bool correctWord(const QString& clipId, int index, const QString& text);
    Q_INVOKABLE bool deleteWords(double startMs, double endMs);
    Q_INVOKABLE bool removeFillers();
    Q_INVOKABLE bool refreshLinkedScript();
    Q_INVOKABLE bool extractScript();
    Q_INVOKABLE bool assembleStoryboard(const QJsonObject& board);
    Q_INVOKABLE void updateResource(const QJsonObject& resource);
    Q_INVOKABLE bool listContextResources(const QString& kind, bool linkedOnly = false);
    Q_INVOKABLE bool openEntity(const QString& id);
    Q_INVOKABLE bool saveEntity(const QJsonObject& entity, const QJsonValue& expectedMetadata);
    Q_INVOKABLE bool listScripts();
    Q_INVOKABLE bool listStoryboards();
    Q_INVOKABLE bool openScript(const QString& id);
    Q_INVOKABLE bool applyScriptRevision(const QString& id);
    Q_INVOKABLE bool openClipScript(const QString& clipId);
    Q_INVOKABLE bool openStoryboard(const QString& id);
    Q_INVOKABLE bool linkScript(const QString& id, bool linked);
    Q_INVOKABLE bool saveScript(const QJsonObject& script);
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& storyboard);
    // The StoryWorkspace contract: drafts stay per server and timeline, and
    // the scripts and storyboards that clips on this timeline link.
    Q_INVOKABLE QString draftScope() const;
    Q_INVOKABLE bool protectsDraftAssets() const;
    Q_INVOKABLE bool draftAssetsReady(const QString& draftId, const QByteArray& payload) const;
    Q_INVOKABLE bool registerDraftAssets(const QString& draftId, const QString& kind, const QByteArray& payload);
    Q_INVOKABLE bool releaseDraftAssets(const QString& draftId);
    Q_INVOKABLE bool saveRegisteredDraft(const QJsonObject& resource, const QString& draftId);
    Q_INVOKABLE QVariantList linkedResources() const;
    bool linkedResourcesActive() const { return m_linkedResourcesActive; }
    void setLinkedResourcesActive(bool active) {
        if (active == m_linkedResourcesActive) { return; }
        m_linkedResourcesActive = active;
        emit changed();
    }
    // Merges fields into one line or speaker of the open script and saves it.
    Q_INVOKABLE bool scriptOnTimeline() const;
    Q_INVOKABLE bool updateScriptLine(const QString& lineId, const QJsonObject& fields);
    Q_INVOKABLE bool updateScriptSpeaker(const QString& speakerId, const QJsonObject& fields);
signals:
    void changed();
    void scriptDraftsChanged();
    void draftAssetsSettled(const QString& draftId, const QString& error);
private:
    struct LineDraft { QString text; bool remove = false; };
    bool call(bool write, const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration = 0);
    struct DraftLease {
        // Shared with the active host and daemon operations.
        std::shared_ptr<nodetool::daemon::Client> client;
        QByteArray payload;
        std::uint64_t generation = 0;
        bool pending = false;
    };
    QHash<QString, DraftLease> m_draftLeases;
    void confirmScriptDrafts(const QJsonObject& submitted, const QJsonObject& confirmed);
    QPointer<TimelineModel> m_model;
    Call m_call;
    MediaResolver m_mediaResolver;
    bool m_busy = false;
    // Connected to TimelineModel::changed only while a call runs.
    QMetaObject::Connection m_invalidateConnection;
    void setBusy(bool busy);
    // The clip fields that words, beats and scriptRows depend on.
    static QStringList rowFields();
    bool m_offline = false;
    bool m_documentOnly = false;
    bool m_linkedResourcesActive = true;
    // Shared between the UI thread and the detached RPC worker so cancellation outlives controller destruction.
    std::shared_ptr<std::atomic_bool> m_cancelled;
    // Shared with detached workers via weak_ptr so UI dispatch synchronizes with destruction.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    QString m_error;
    QVariant m_result;
    QString m_resultScope;
    QHash<QString, QString> m_scriptRevisions;
    QHash<QString, QHash<QString, LineDraft>> m_scriptDrafts;
    quint64 m_scriptDraftRevision = 0;
    QString m_pendingCommitId;
    QString m_timelineId;
};
