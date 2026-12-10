#pragma once
#include "../model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: legacy JSON overloads and Comfy API wire types
#include <QJsonObject> // json-boundary: legacy JSON overloads and Comfy API wire types
#include "../host/HostCall.h"
#include <nodetool/qt/receiver.h>
#include <nodetool/secrets/secrets.h>
#include <nodetool/settings/settings.h>
#include <QObject>
#include <QStringList>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <QVector>
#include <functional>
#include <optional>

namespace nodetool::node_editor {

struct ComfyServerStatus {
    QString version;
    QString device;
    QStringList checkpoints;
    QStringList diffusionModels;
    QStringList loras;
    bool hasCheckpoints = false;
    bool hasDiffusionModels = false;
    bool hasLoras = false;
    QJsonObject raw; // json-boundary: legacy status() facade

    static ComfyServerStatus fromJson(const QJsonObject &status); // json-boundary: Comfy server-status HTTP wire decode
};

struct ComfyPreset {
    QString id;
    QString label;
    QString profileName;
    double minHourlyUsd = 0.0;
    double maxHourlyUsd = 0.0;
    int maxLifetimeMinutes = 0;
    QStringList gpus;

    static ComfyPreset fromJson(const QJsonObject &preset); // json-boundary: worker.comfyPresets tRPC wire decode
};

struct ComfyWorkerInstance {
    QString id;
    QString profileName;
    QString status;
    QString wsUrl;
    QString token;
    std::optional<double> estimatedCostUsd;

    static ComfyWorkerInstance fromJson(const QJsonObject &worker); // json-boundary: worker.instances.list tRPC wire decode
};

struct ComfySavedTarget {
    QString target;
    QString serverUrl;
    bool isEmpty() const { return target.isEmpty() && serverUrl.isEmpty(); }
    QJsonObject toSettingsJson() const; // json-boundary: settings.update tRPC wire encode
};

// Pure parts of the web Comfy backend, so tests can check them without a server.
// web/src/components/panels/ComfyTargetSelector.tsx comfyTargetLabel.
QString comfyTargetLabel(const QString &target, const QString &serverUrl, const QString &workerUrl);
// "cloud", "server" or "worker". An unset target follows the legacy server-first rule.
QString comfyTargetKind(const QString &target, const QString &serverUrl);
// web/src/lib/comfy/comfyServerStatus.ts describeComfyServer and describeComfyModels.
QString describeComfyServerTyped(const ComfyServerStatus &status);
QString describeComfyModelsTyped(const ComfyServerStatus &status);
QString describeComfyServer(const QJsonObject &status); // json-boundary: legacy JSON overload
QString describeComfyModels(const QJsonObject &status); // json-boundary: legacy JSON overload
// web/src/lib/comfy/comfyStarterGraph.ts pickStarterCheckpoint.
QString pickStarterCheckpoint(const QStringList &checkpoints);
// comfyStarterGraph's API-format prompt, on `checkpoint` when it is not empty.
QJsonObject comfyStarterPrompt(const QString &checkpoint, int seed); // json-boundary: external ComfyUI API prompt payload
// mergeComfyCatalog in web/src/serverState/useComfyNodeMetadata.ts: the new
// target's records, plus the previous target's comfy records it lacks, hidden,
// because a card on the canvas still needs its metadata.
QVector<schema::NodeMetadata> nextComfyRecordsTyped(const QVector<schema::NodeMetadata> &previous,
                                                    const QVector<schema::NodeMetadata> &incoming);
QJsonArray nextComfyRecords(const QJsonArray &previous, const QJsonArray &incoming); // json-boundary: legacy JSON overload
// The base catalog with the Comfy records merged in by node type.
QVector<schema::NodeMetadata> mergeComfyCatalogTyped(const QVector<schema::NodeMetadata> &base,
                                                     const QVector<schema::NodeMetadata> &records);
QJsonArray mergeComfyCatalog(const QJsonArray &base, const QJsonArray &records); // json-boundary: legacy JSON overload
// NodeMenu.tsx: a Comfy workflow offers only ComfyUI node classes and no other
// workflow offers them. Entries of the other kind come back hidden.
QVector<schema::NodeMetadata> comfyMenuMetadataTyped(const QVector<schema::NodeMetadata> &metadata, bool comfyWorkflow);
QJsonArray comfyMenuMetadata(const QJsonArray &metadata, bool comfyWorkflow); // json-boundary: legacy JSON overload
bool comfyWorkflowTyped(const schema::WorkflowResponse &workflow);
bool comfyWorkflow(const QJsonObject &workflow); // json-boundary: legacy JSON overload
// comfyEndpointFromWsUrl in packages/compute/src/comfy-server.ts: a ComfyUI
// pod's stored WebSocket URL as the HTTP endpoint the target points at.
QString comfyEndpointFromWsUrl(const QString &wsUrl);
// A Comfy preset's listed price (worker.comfyPresets hourlyUsd), such as
// "$0.72–$1.19/hr", or one figure when the range is a single price.
QString comfyPresetPriceTyped(const ComfyPreset &preset);
QString comfyPresetPrice(const QJsonObject &preset); // json-boundary: legacy JSON overload
// The confirm text before renting a preset: GPU, price, who bills, and the
// automatic shutdown.
QString comfyRentConfirmTextTyped(const ComfyPreset &preset);
QString comfyRentConfirmText(const QJsonObject &preset); // json-boundary: legacy JSON overload
// The toolbar label while a rented worker starts, such as
// "Starting MiniMax H3 worker… 3 min".
QString comfyRentLabel(const QString &presetLabel, qint64 elapsedMs);

// Where Comfy workflows run, as the web ComfyTargetSelector and
// LocalComfyConnect read and write it: the COMFY_TARGET, COMFY_SERVER_URL and
// COMFY_WORKER_URL settings, the running workers, the saved ComfyUI's status,
// the target's node catalog and new Comfy workflows.
//
// The COMFY_* settings go through Settings::list and Settings::update, the
// worker token through Secrets::set, and /api/comfy/*, /api/workflows and
// worker.* through EditorRpc (A4 and A6 of
// docs/plans/native-apps/node-editor-migration.md).
//
// UI thread only. The window that owns the tabs owns it as a member, and a
// reply that finishes after setHost() changed the account is ignored.
class ComfyBackend final : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString target READ target NOTIFY changed)
    Q_PROPERTY(QString serverUrl READ serverUrl NOTIFY changed)
    Q_PROPERTY(QString workerUrl READ workerUrl NOTIFY changed)
    Q_PROPERTY(QString label READ label NOTIFY changed)
    // "idle" (no address saved), "checking", "connected" or "error".
    Q_PROPERTY(QString statusState READ statusState NOTIFY changed)
    Q_PROPERTY(QString statusText READ statusText NOTIFY changed)
    Q_PROPERTY(QString modelsText READ modelsText NOTIFY changed)
    Q_PROPERTY(QVariantList workers READ workers NOTIFY changed)
    // Renting a ComfyUI worker from the target control: the presets
    // (worker.comfyPresets), whether RunPod has a key, the rent in progress and
    // the rented ComfyUI workers that still bill.
    Q_PROPERTY(QVariantList rentPresets READ rentPresets NOTIFY changed)
    Q_PROPERTY(bool rentKeyMissing READ rentKeyMissing NOTIFY changed)
    Q_PROPERTY(bool renting READ renting NOTIFY changed)
    Q_PROPERTY(QString rentLabel READ rentLabel NOTIFY changed)
    Q_PROPERTY(QVariantList rentedWorkers READ rentedWorkers NOTIFY changed)
public:
    explicit ComfyBackend(QObject *parent = nullptr);
    ~ComfyBackend() override;
    // Reads through the host's services. A host on the same server and
    // account keeps the state. Null leaves none.
    void setHost(const std::shared_ptr<EditorHost> &host);
    // The seam setHost uses. Tests pass memory settings and secrets.
    void setServices(std::shared_ptr<nodetool::Settings> settings, std::shared_ptr<nodetool::Secrets> secrets,
                     TrpcCall trpc, RestCall rest);
    bool configured() const { return trpc_ != nullptr || rest_ != nullptr; }
    // The settings have been read once for this account.
    bool ready() const { return settingsRead_; }
    QString target() const { return target_; }
    QString kind() const { return comfyTargetKind(target_, serverUrl_); }
    QString serverUrl() const { return serverUrl_; }
    QString workerUrl() const { return workerUrl_; }
    QString label() const { return comfyTargetLabel(target_, serverUrl_, workerUrl_); }
    QString statusState() const { return statusState_; }
    QString statusText() const { return statusText_; }
    QString modelsText() const { return modelsText_; }
    const ComfyServerStatus &typedStatus() const { return status_; }
    QJsonObject status() const { return status_.raw; } // json-boundary: legacy status() facade
    // Running or attached workers: {id, name, host, wsUrl, token}.
    QVariantList workers() const;
    // The presets a worker can be rented with: {id, label, price, confirm}.
    // Empty when the server has no worker manager.
    QVariantList rentPresets() const;
    // The server reported no RunPod API key, so renting would fail.
    bool rentKeyMissing() const { return keyStatusRead_ && !runpodKey_; }
    bool renting() const { return !rentPreset_.isEmpty(); }
    // The toolbar label while a rented worker starts. Empty otherwise.
    QString rentLabel() const;
    // The preset workers that bill until released, newest first:
    // {id, name, status, cost, current}. current: the target points at it.
    QVariantList rentedWorkers() const;
    // The toolbar text: the rent in progress, else the target's label.
    QString toolbarLabel() const { return renting() ? rentLabel() : label(); }
    // How often a starting worker is polled, and how long it may take before
    // the wait stops. A test shortens both.
    void setRentTiming(int pollMs, qint64 timeoutMs);
    // Rents a ComfyUI worker with the preset (worker.startComfyPreset), polls it
    // until ComfyUI answers, then points the Comfy target at it. The caller has
    // confirmed the cost.
    Q_INVOKABLE void rentWorker(const QString &presetId);
    // Ends the rent in progress and releases its worker.
    Q_INVOKABLE void cancelRent();
    // Terminates a rented worker, which ends its billing. When the target
    // points at it, the target returns to where it was before the rent.
    Q_INVOKABLE void releaseWorker(const QString &id);
    // Reads the settings and the workers, then checks the saved ComfyUI.
    Q_INVOKABLE void refresh();
    Q_INVOKABLE void checkStatus();
    Q_INVOKABLE void selectCloud();
    Q_INVOKABLE void selectServer(const QString &url);
    // A Comfy preset pod has no worker bridge, so it becomes a server with its URL.
    Q_INVOKABLE void selectWorker(const QString &id);
    // GET /api/comfy/nodes. `done` gets the typed records or the error.
    void loadCatalogTyped(std::function<void(QVector<schema::NodeMetadata>, QString)> done);
    void loadCatalog(std::function<void(QJsonArray, QString)> done); // json-boundary: legacy JSON callback
    // useStartComfyWorkflow: the starter graph on one of the saved server's
    // checkpoints, saved as a new Comfy workflow. Emits workflowCreated.
    Q_INVOKABLE void createWorkflow(const QString &projectId = {});
    // The starter graph as a NodeTool graph of comfy.* nodes, from POST
    // /api/comfy/import-graph. `done` gets the graph or the error.
    void starterGraph(std::function<void(QJsonObject, QString)> done); // json-boundary: REST import-graph wire payload
signals:
    void changed();
    // The target changed, so a loaded Comfy catalog is stale.
    void targetChanged();
    void workflowCreated(const QString &id);
    void errorOccurred(const QString &message);
    // A rented worker is ready and the target points at it, or it was released.
    void noticeOccurred(const QString &message);
private:
    using Done = std::function<void(QJsonValue, QString)>; // json-boundary: REST/tRPC wire callback
    void rest(const QByteArray &method, const QString &path, const QJsonObject &body, Done done); // json-boundary: REST wire boundary
    void trpc(const QString &route, const QJsonObject &body, bool mutation, Done done); // json-boundary: tRPC wire boundary
    // Delivers `op` on the UI thread while the account is unchanged.
    template<class T> void deliver(nodetool::Op<T> op, std::function<void(nodetool::Result<T>)> done);
    void apply(const QJsonObject &settings, const QJsonObject &secrets = {}); // json-boundary: COMFY_* setting values
    void readSettings(std::function<void()> then = {});
    void loadWorkers();
    void pollRent();
    void endRent();
    std::optional<ComfyPreset> preset(const QString &id) const;
    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::Settings> settings_;
    std::shared_ptr<nodetool::Secrets> secrets_;
    TrpcCall trpc_;
    RestCall rest_;
    std::weak_ptr<EditorHost> host_;
    QString target_, serverUrl_, workerUrl_;
    QString statusState_ = QStringLiteral("idle"), statusText_, modelsText_;
    ComfyServerStatus status_;
    QVector<ComfyWorkerInstance> workers_;
    QString statusUrl_;
    quint64 epoch_ = 0;
    quint64 statusEpoch_ = 0;
    bool creating_ = false;
    bool settingsRead_ = false;
    QVector<ComfyPreset> presets_;
    bool runpodKey_ = false, keyStatusRead_ = false;
    // The rent in progress: its preset, its instance once the server made one,
    // when it started, and the target to return to when its worker goes.
    QString rentPreset_, rentInstance_;
    qint64 rentStarted_ = 0;
    bool rentCancelled_ = false, rentProbing_ = false;
    ComfySavedTarget targetBeforeRent_;
    QTimer rentTimer_;
    qint64 rentTimeoutMs_ = 30 * 60 * 1000;
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // Declared after receiver_, so destroyed first.
    HostTasks tasks_;
};
}  // namespace nodetool::node_editor
