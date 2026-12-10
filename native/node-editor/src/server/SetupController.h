#pragma once
#include "../model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON overload
#include "../host/HostCall.h"
#include <QJsonObject> // json-boundary: tRPC wire values and legacy JSON facades
#include <nodetool/qt/receiver.h>
#include <nodetool/rows/rows.h>
#include <QUrl>
#include <QProcess>
#include <QPointer>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>
#include <functional>
namespace nodetool::node_editor {
struct SetupRuntimeEntry {
    QString id;
    QString status;
    bool installed = false;
    QVariantMap fields;
};
struct SetupPackEntry {
    QString id;
    bool enabled = false;
    QVariantMap fields;
};
struct SetupTemplateEntry {
    QString id;
    QString name;
    QString packageName;
    bool hasPackageName = false;
    QVariantMap fields;
};
// Runtimes, built-in packs and workflow templates. Runtimes come from the
// nodetool CLI (QProcess). The first-workflow check reads Rows, and packs and
// templates go to EditorRpc (A4 of
// docs/plans/native-apps/node-editor-migration.md).
//
// UI thread only. Replies arrive on the UI thread through receiver_.
class SetupController final : public QObject {
    Q_OBJECT
    Q_PROPERTY(
        bool firstWorkflowEligible READ firstWorkflowEligible NOTIFY changed)
    Q_PROPERTY(QVariantList templates READ templates NOTIFY changed)
    Q_PROPERTY(QVariantList packs READ packs NOTIFY changed)
    Q_PROPERTY(QString state READ state NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    Q_PROPERTY(QVariantList runtimes READ runtimes NOTIFY changed)
    Q_PROPERTY(QString progress READ progress NOTIFY changed)
    Q_PROPERTY(QString guidance READ guidance NOTIFY changed)
    Q_PROPERTY(bool canInstall READ canInstall NOTIFY changed)
public:
    explicit SetupController(QObject *parent = nullptr) : QObject(parent) {
    }
    ~SetupController() override;
    QVariantList runtimes() const;
    QString progress() const {
        return progress_;
    }
    QString guidance() const {
        return guidance_;
    }
    bool canInstall() const;
    Q_INVOKABLE void installRuntime(const QString &id);
    Q_INVOKABLE void installAll();
    Q_INVOKABLE void copyGuidance();
    void showAllRuntimes();
    void offerWorkflowTyped(const QString &workflowId, const schema::Rows<schema::GraphNode> &nodes,
                            const QVector<schema::NodeMetadata> &metadata);
    void offerWorkflow(const QJsonObject &workflow, const QJsonArray &metadata); // json-boundary: legacy JSON overload
    void missingRuntimeTyped(const schema::MissingRuntimeDetails &details);
    void missingRuntime(const QJsonObject &details); // json-boundary: legacy JSON overload
    void setInstallScope(QObject *scope) {
        installScope_ = scope;
    }
    bool firstWorkflowEligible() const {
        return firstWorkflowEligible_;
    }
    QVariantList templates() const;
    Q_INVOKABLE void browseTemplates();
    Q_INVOKABLE void chooseTemplate(int index);
    QVariantList packs() const;
    QString state() const {
        return state_;
    }
    QString error() const {
        return error_;
    }
    const QHash<QString, bool> &typedStatuses() const { return statuses_; }
    QJsonObject statuses() const; // json-boundary: legacy JSON facade
    // Resets every state and reads through the host's services. Null leaves
    // none: each request then fails with "Connect to a server".
    void setHost(const std::shared_ptr<EditorHost> &host);
    // The seam setHost uses. `origin` decides whether the CLI may install.
    void setServices(QUrl origin, std::shared_ptr<nodetool::rows::Rows> rows, TrpcCall call, bool sidecarRuntimes = false);
    Q_INVOKABLE void refresh();
    Q_INVOKABLE void enable(const QString &id);
    Q_INVOKABLE void retry() {
        if (!lastRuntimes_.isEmpty()) {
            startInstalls(lastRuntimes_);
        } else if (!last_.isEmpty()) {
            enable(last_);
        } else {
            refresh();
        }
    }
    Q_INVOKABLE void cancel();
signals:
    void changed();
    void templateChosen(QJsonObject workflow); // json-boundary: tRPC workflows.create wire response
    void registryRefreshRequested();
    void runtimeOfferRequested();

private:
    void loadRuntimes(bool preserveState = false);
    void applyRuntimeRows(const QJsonArray &packages); // json-boundary: sidecar/CLI runtime rows decode
    void startInstalls(const QStringList &ids);
    void startSidecarInstalls(const QStringList &ids);
    void pollSidecarJob();
    void applySidecarJob(const QJsonObject &job); // json-boundary: sidecar runtimes.job wire decode
    void stopSidecarJob();
    void nextInstall();
    void stopProcess();
    void releaseInstallScope();
    void readProgress();
    bool localServer() const;
    QString cli_;
    QProcess listProcess_;
    QProcess installProcess_;
    QTimer sidecarPollTimer_;
    QString sidecarJobId_;
    bool sidecarRuntimes_ = false;
    QVector<SetupRuntimeEntry> runtimes_;
    QString progress_, guidance_, checkedWorkflow_;
    QStringList queue_, lastRuntimes_, offered_, guidanceIds_;
    QPointer<QObject> installScope_;
    bool cancelled_ = false;
    bool ownsInstallScope_ = false;
    qint64 processGroup_ = 0;
    void signalInstall(bool force);
    void request(const QString &route, const QJsonObject &body, bool mutation, // json-boundary: tRPC wire values
                 std::function<void(QJsonObject)> done); // json-boundary: tRPC wire values
    QUrl origin_;
    bool localMode_ = false;
    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::rows::Rows> rows_;
    TrpcCall call_;
    QString state_, error_, last_;
    QVector<SetupPackEntry> packs_;
    QVector<SetupTemplateEntry> templates_;
    QHash<QString, bool> statuses_;
    quint64 epoch_ = 0, identityEpoch_ = 0;
    bool firstWorkflowEligible_ = false;
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // Declared after receiver_, so destroyed first.
    HostTasks tasks_;
};
} // namespace nodetool::node_editor
