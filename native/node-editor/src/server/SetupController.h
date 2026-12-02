#pragma once
#include "../model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON overload
#include <QJsonObject> // json-boundary: tRPC HTTP wire boundary and legacy JSON facades
#include <QNetworkAccessManager>
#include <QUrl>
#include <QProcess>
#include <QPointer>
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
    void configure(const QUrl &origin, const QString &token,
                   const QString &user);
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
    void startInstalls(const QStringList &ids);
    void nextInstall();
    void stopProcess();
    void releaseInstallScope();
    void readProgress();
    bool localServer() const;
    QString cli_;
    QProcess listProcess_;
    QProcess installProcess_;
    QVector<SetupRuntimeEntry> runtimes_;
    QString progress_, guidance_, checkedWorkflow_;
    QStringList queue_, lastRuntimes_, offered_, guidanceIds_;
    QPointer<QObject> installScope_;
    bool cancelled_ = false;
    bool ownsInstallScope_ = false;
    qint64 processGroup_ = 0;
    void signalInstall(bool force);
    void request(const QString &route, const QJsonObject &body, bool mutation, // json-boundary: tRPC HTTP wire boundary
                 std::function<void(QJsonObject)> done, // json-boundary: tRPC HTTP wire boundary
                 bool identityOnly = false);
    QNetworkAccessManager network_;
    QUrl origin_;
    QString token_, user_, state_, error_, last_;
    QVector<SetupPackEntry> packs_;
    QVector<SetupTemplateEntry> templates_;
    QHash<QString, bool> statuses_;
    quint64 epoch_ = 0, identityEpoch_ = 0;
    bool firstWorkflowEligible_ = false;
};
} // namespace nodetool::node_editor
