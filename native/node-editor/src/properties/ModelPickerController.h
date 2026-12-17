#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonArray> // json-boundary: legacy JSON facade and download command
#include <QJsonObject> // json-boundary: tRPC/WS transport and dynamic node property values
#include <QObject>
#include <QPointer>
#include <QSet>
#include <QUrl>
#include "ModelPickerHost.h"
#include <memory>
namespace nodetool::node_editor {
class WorkflowDocument;
class EditorHost;
// The editor's side of the model picker: credential checks, provider settings
// and workflow model defaults. nt::modelpicker::Host owns the catalogs, the
// tRPC calls and the /ws/download socket.
class ModelPickerController final : public QObject {
 Q_OBJECT
 Q_PROPERTY(bool loading READ loading NOTIFY changed)
 Q_PROPERTY(QString error READ error NOTIFY changed)
public:
 explicit ModelPickerController(QObject* parent = nullptr, nt::modelpicker::Host* sharedPicker = nullptr);
 nt::modelpicker::Host* pickerHost() { return m_picker.data(); }
 bool loading() const { return m_picker && !identity().isEmpty() && m_picker->loading(); }
 QString error() const { return m_error; }
 struct Account {
  QUrl origin;
  QString token;
  QString userId;
 };
 // Connects the catalogs of the host's account, or disconnects them for null
 // and for a local host. Downloads and replies belong to the account that
 // started them.
 void setHost(const std::shared_ptr<EditorHost>& host);
 // Connects the catalogs of `account`: tRPC through `rpc`, and /ws/download
 // over nodetool::net::WebSocket, through `client` when it is set.
 void connectAccount(Account account, nt::modelpicker::Host::Rpc rpc, std::shared_ptr<nodetool::net::Client> client);
 // `nodeType` selects the recommended downloads, as useRecommendedModelsForNode.
 Q_INVOKABLE QObject* catalogFor(const QString& modelType, const QStringList& allowedProviders, const QStringList& tasks, const QString& nodeType = {});
 // Opens provider settings on the server's web app, as PackSetup does.
 Q_INVOKABLE void openProviderSettings(const QString& provider);
 void fillWorkflowDefaultsTyped(WorkflowDocument* document, const QHash<QString, schema::NodeMetadata>& metadata);
 void fillWorkflowDefaults(WorkflowDocument* document, const QJsonArray& metadata); // json-boundary: legacy JSON facade
 QVariantMap downloads() const { return m_picker ? m_picker->downloads() : QVariantMap{}; }
signals:
 void changed();
 void providerSettingsRequested(QUrl url, QString provider);
private:
 void applyWorkflowDefaults();
 QPointer<WorkflowDocument> m_document;
 QHash<QString, schema::NodeMetadata> m_metadata;
 QHash<QString, QPointer<nt::modelpicker::Catalog>> m_defaultCatalogs;
 quint64 m_documentEpoch = 0;
 QMetaObject::Connection m_documentConnection, m_documentChangedConnection;
 QHash<QString, QJsonObject> m_documentBaseline; // json-boundary: dynamic node data map snapshot
 QHash<QString, QSet<QString>> m_touchedProperties;
 bool m_documentReplaced = true;
 QStringList m_recommendedKeys;
 bool m_recommendationsRequested = false, m_recommendationsLoaded = false;
 QString identity() const;
 std::unique_ptr<nt::modelpicker::Host> m_ownedPicker;
 // Non-owning when shared from tabOwner_->modelPicker_; QPointer guards teardown order.
 QPointer<nt::modelpicker::Host> m_picker;
 bool m_sharedPicker = false;
 void reset();
 Account m_account;
 QString m_localIdentity;
 QString m_error;
};
}
