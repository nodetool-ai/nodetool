#pragma once

#include <nodetool/core/lane.h>
#include <nodetool/secrets/secrets.h>
#include <nodetool/settings/settings.h>

#include <QObject>
#include <QString>
#include <QtQmlIntegration/qqmlintegration.h>

#include <functional>
#include <memory>
#include <string>

// The services that ProviderSettings edits for one server or one local datastore.
struct ProviderBackends {
    // One tRPC call: `input` and the result are JSON. It carries the server-only
    // procedures (settings.providerCatalog, the raw settings.secrets.list rows,
    // models.llmByProvider). Hosts in local mode leave it empty.
    using Call = std::function<nodetool::Op<std::string>(std::string procedure, std::string input, bool mutation)>;

    std::shared_ptr<nodetool::Settings> settings;
    std::shared_ptr<nodetool::Secrets> secrets;
    Call call;
    // True for a local datastore: the catalog comes from the built-in provider
    // list, and model checks are unavailable.
    bool localMode = false;
};

// Where a ProviderSettings controller gets its services. A host subclasses it
// and gives an instance to ProviderSettings or ProviderSettingsDialog. The
// package never creates one.
//
// UI thread only.
class ProviderSettingsSource : public QObject {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("A host creates provider settings sources in C++.")
public:
    explicit ProviderSettingsSource(QObject* parent = nullptr);
    ~ProviderSettingsSource() override;
    Q_DISABLE_COPY_MOVE(ProviderSettingsSource)

    // Identifies the server, account and instance, or the local datastore.
    // A change drops the loaded catalog, the drafts and the in-flight requests.
    // Empty when no services are available. The controller reads it often, so
    // it must be cheap and must not block.
    virtual QString contextKey() const = 0;
    // The services for the current context. Settings and Secrets are null when
    // none are available.
    virtual ProviderBackends backends() = 0;
    // The text the controller shows when backends() has no services.
    // The default is defaultUnavailableMessage().
    virtual QString unavailableMessage() const;
    static QString defaultUnavailableMessage();

signals:
    // Emit when contextKey() changes. The controller also polls contextKey().
    void contextChanged();
};
