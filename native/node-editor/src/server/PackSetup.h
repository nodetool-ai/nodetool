#pragma once
#include "../host/HostCall.h"
#include <QJsonObject> // json-boundary: tRPC wire values
#include <nodetool/qt/receiver.h>
#include <nodetool/secrets/secrets.h>
#include <QSet>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>
#include <functional>

namespace nodetool::node_editor {
struct BuiltinPack {
    QString id;
    bool required = false;
    bool enabled = false;
    QVariantMap fields;
};
struct SecretEntry {
    QString key;
    bool configured = false;
    bool operator==(const SecretEntry &) const = default;
};
// Built-in packs and the provider keys they need. Packs go to EditorRpc
// (packs.*), keys to Secrets::list (A4 of
// docs/plans/native-apps/node-editor-migration.md).
//
// UI thread only. Replies arrive on the UI thread through m_receiver.
class PackSetup : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantList packs READ packs NOTIFY changed)
    Q_PROPERTY(QVariantList categories READ categories NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
    // The node library leaves out nodes whose key is missing once the secrets
    // have loaded, unless the user shows them (web hooks/useNodeProviderFilter.ts).
    Q_PROPERTY(bool secretsLoaded READ secretsLoaded NOTIFY changed)
    Q_PROPERTY(QStringList configuredKeys READ configuredKeys NOTIFY changed)
    Q_PROPERTY(bool showNodesWithoutKey READ showNodesWithoutKey WRITE setShowNodesWithoutKey NOTIFY changed)
public:
    explicit PackSetup(QObject *parent = nullptr);
    QVariantList packs() const;
    QVariantList categories() const;
    Q_INVOKABLE void setCategory(const QString &id, bool enabled);
    Q_INVOKABLE void setAllCategories(bool enabled);
    Q_INVOKABLE bool namespaceVisible(const QString &name) const;
    QString error() const { return error_; }
    bool secretsLoaded() const { return secretsLoaded_; }
    QStringList configuredKeys() const;
    // Every secret settings.secrets.list returns, configured or not.
    QStringList secretKeys() const;
    bool showNodesWithoutKey() const { return showNodesWithoutKey_; }
    void setShowNodesWithoutKey(bool show);
    // Replaces the services with the host's. The same host is a no-op. Null leaves none.
    void setHost(const std::shared_ptr<EditorHost> &host);
    // The seam setHost uses. Tests pass memory secrets and a scripted call.
    void setServices(QUrl origin, std::shared_ptr<nodetool::Secrets> secrets, TrpcCall call);
    void setNodeTypes(const QStringList &types);
    void activeEditorChanged() { sync(); }
    Q_INVOKABLE void refreshSecrets();
    Q_INVOKABLE void openProviderSettings();
    Q_INVOKABLE void refresh();
    Q_INVOKABLE void setEnabled(const QString &id, bool enabled);
signals:
    void changed();
    void providerSettingsRequested();
    void registryRefreshRequested();
private:
    void sync();
    void request(const QString &route, const QJsonObject &body, bool mutation, // json-boundary: tRPC wire values
                 std::function<void(QJsonObject)> done); // json-boundary: tRPC wire values
    QTimer secretTimer_;
    QUrl origin_;
    QString error_;
    // Shared with the host. Null without one.
    std::shared_ptr<nodetool::Secrets> secretStore_;
    TrpcCall call_;
    std::weak_ptr<EditorHost> host_;
    QVector<BuiltinPack> packs_;
    QVector<SecretEntry> secrets_;
    // Cached because QML asks for every catalog namespace on each refresh.
    QStringList enabledCategories_;
    QStringList nodeTypes_;
    QSet<QString> pending_;
    bool secretsLoaded_ = false;
    bool showNodesWithoutKey_ = false;
    quint64 epoch_ = 0;
    std::shared_ptr<nodetool::qt::Receiver> receiver_ = nodetool::qt::Receiver::create(this);
    // Declared after receiver_, so destroyed first.
    HostTasks tasks_;
};
}
