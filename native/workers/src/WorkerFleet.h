#pragma once
#include <QHash>
#include <QJsonObject> // json-boundary: tRPC transport input/reply
#include <QJsonValue>  // json-boundary: tRPC transport reply
#include <QObject>
#include <QtQml/qqmlregistration.h>
#include <QSet>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <functional>

namespace nodetool::workers {

// What WorkersPanel.qml reads and does: the GPU workers the server rents
// (the web app's useWorkers hook and WorkersPanel component).
// It lists profiles and instances, polls each booting worker until it answers,
// attaches a worker started here once it is ready, and runs the lifecycle
// mutations. Instances bill continuously, so Stop, Terminate and Stop all are
// one click away.
//
// It owns no network access. The host injects two functions: the transport for
// the server's tRPC `worker.*` routes, and the API key store. Each function
// calls its reply once, on the UI thread. Without a transport the panel shows
// its empty state.
//
// UI thread only.
class WorkerFleet : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("A WorkerFleet comes from its owner.")
    Q_PROPERTY(bool available READ available NOTIFY changed)
    Q_PROPERTY(QVariantList profiles READ profiles NOTIFY changed)
    // The shown instances, each with display fields: displayStatus, tone,
    // hint, uptime, cost, healthy, booting, comfyEndpoint.
    Q_PROPERTY(QVariantList instances READ instances NOTIFY changed)
    Q_PROPERTY(QVariantList comfyPresets READ comfyPresets NOTIFY changed)
    // {runpod, vast, verda}: whether each provider has an API key. Empty while unknown.
    Q_PROPERTY(QVariantMap apiKeyStatus READ apiKeyStatus NOTIFY changed)
    // The hourly cost of the billing instances, such as "$1.20/hr". Empty with no instances.
    Q_PROPERTY(QString rateText READ rateText NOTIFY changed)
    Q_PROPERTY(bool loading READ loading NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(bool provisioning READ provisioning NOTIFY changed)
    Q_PROPERTY(QString stoppingId READ stoppingId NOTIFY changed)
    Q_PROPERTY(QString startingPresetId READ startingPresetId NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    // {title, details} after a reconcile found orphans. Empty otherwise.
    Q_PROPERTY(QVariantMap orphanWarning READ orphanWarning NOTIFY changed)
public:
    using Reply = std::function<void(const QJsonValue &data, const QString &error)>; // json-boundary: tRPC transport reply
    using Transport = std::function<void(const QString &procedure, const QJsonObject &input, bool mutation, Reply reply)>; // json-boundary: tRPC transport

    // The result of an API key save: "saved", "rejected" or "failed".
    using ApiKeyReply = std::function<void(const QString &result)>;
    // Stores `value` under the secret `name`, such as RUNPOD_API_KEY. With
    // verify, it checks the key with the provider first and reports
    // "rejected" for a key the provider refuses, without keeping it.
    using ApiKeyStore = std::function<void(const QString &name, const QString &value, bool verify, ApiKeyReply reply)>;

    explicit WorkerFleet(QObject *parent = nullptr);
    ~WorkerFleet() override;

    // A new transport clears the state, and a null one disables the panel.
    // Replies of the previous transport are dropped.
    void setTransport(Transport transport);
    // Null disables saving a key.
    void setApiKeyStore(ApiKeyStore store);
    // An API key store over the transport: settings.secrets.validate, then
    // settings.secrets.upsert. For hosts with no secrets service.
    static ApiKeyStore trpcApiKeyStore(Transport transport);
    // The clock for uptime, in ms since the epoch. A test fixes it.
    void setClock(std::function<qint64()> clock);

    bool available() const { return available_; }
    QVariantList profiles() const { return profiles_; }
    QVariantList instances() const;
    QVariantList comfyPresets() const { return presets_; }
    QVariantMap apiKeyStatus() const { return apiKeyStatus_; }
    QString rateText() const;
    bool loading() const { return loading_; }
    bool busy() const { return busy_; }
    bool provisioning() const { return provisioning_; }
    QString stoppingId() const { return stoppingId_; }
    QString startingPresetId() const { return startingPresetId_; }
    QString error() const { return error_; }
    QVariantMap orphanWarning() const { return orphanWarning_; }

    // The panel polls only while it is open.
    Q_INVOKABLE void setActive(bool active);
    Q_INVOKABLE void refresh();
    Q_INVOKABLE void provision(const QString &profileName);
    Q_INVOKABLE void startPreset(const QString &presetId);
    Q_INVOKABLE void stop(const QString &id);
    Q_INVOKABLE void resume(const QString &id);
    Q_INVOKABLE void terminate(const QString &id);
    Q_INVOKABLE void stopAll();
    Q_INVOKABLE void attach(const QString &id);
    Q_INVOKABLE void detach();
    Q_INVOKABLE void reconcile();
    // The fields of WorkerProfilesDialog: name, target, image, gpu, vcpu,
    // disk, token_policy, idle_timeout_minutes, max_lifetime_minutes. Blank
    // numbers are left out. With start, provisions the profile after it saves.
    Q_INVOKABLE void createProfile(const QVariantMap &form, bool start);
    Q_INVOKABLE void deleteProfile(const QString &name);
    // Checks the key with the provider, then stores it. force stores a key the check could not verify.
    Q_INVOKABLE void saveApiKey(const QString &target, const QString &key, bool force);
    Q_INVOKABLE void clearError();
    Q_INVOKABLE void dismissOrphanWarning();
    // "RunPod A40", with a number when a profile already has the name.
    Q_INVOKABLE QString suggestProfileName(const QString &base) const;
    Q_INVOKABLE QString providerLabel(const QString &target) const;

signals:
    void changed();
    // A provision started from the Start dialog finished. The dialog closes on success.
    void provisionFinished(bool ok);
    // A profile form saved (and started, when asked). error is empty on success.
    void profileFinished(const QString &error, bool started);
    // The API key form: "saved", "rejected" or "failed".
    void apiKeyFinished(const QString &target, const QString &result);

private:
    void request(const QString &procedure, const QJsonObject &input, bool mutation, Reply reply); // json-boundary: tRPC transport
    void loadInstances();
    void loadProfiles();
    void loadApiKeyStatus();
    void pollHealth();
    void probe(const QString &id);
    // Evaluates pending auto-attachments against cached health, instance status, busy_, and hasAttached().
    void maybeAutoAttach();
    void markInstanceAttachedLocally(const QString &id);
    void startWorker(const QString &profileName, std::function<void(const QString &error)> done);
    // Runs a lifecycle mutation, shows its failure in the banner and reloads the instances.
    void lifecycle(const QString &procedure, const QJsonObject &input, std::function<void()> done = {}); // json-boundary: tRPC transport
    void fail(const QString &error);
    bool hasAttached() const;

    struct WorkerHealth {
        bool healthy = false;
        QString comfyEndpoint;
    };

    Transport transport_;
    ApiKeyStore apiKeys_;
    std::function<qint64()> clock_;
    // Replies from an earlier transport are dropped.
    int epoch_ = 0;
    int apiKeyEpoch_ = 0;
    quint64 instancesSeq_ = 0;
    quint64 lastAppliedInstancesSeq_ = 0;
    quint64 attachConfirmMinSeq_ = 0;
    bool available_ = false;
    bool active_ = false;
    QVariantList profiles_;
    QVariantList instances_;
    QVariantList presets_;
    QVariantMap apiKeyStatus_;
    QHash<QString, WorkerHealth> health_;
    QSet<QString> probing_;
    // Pending auto-attach worker id -> minimum instancesSeq_ allowed to prune it if absent.
    QHash<QString, quint64> autoAttach_;
    bool loading_ = false;
    bool loaded_ = false;
    bool busy_ = false;
    bool provisioning_ = false;
    QString stoppingId_;
    QString startingPresetId_;
    QString error_;
    QVariantMap orphanWarning_;
    QTimer instancesTimer_;
    QTimer healthTimer_;
};

}  // namespace nodetool::workers
