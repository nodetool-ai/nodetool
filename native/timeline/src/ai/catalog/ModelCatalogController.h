#pragma once
#include "ModelPickerCatalog.h"
#include <nodetool/app_host/services.h>
#include <nodetool/core/result.h>
#include <QUrl>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>
#include <vector>

namespace nodetool::qt {
class Receiver;
}

// The model list of the timeline's pickers. It asks the Providers group of
// the active host's Services (nodetool/app_host/services.h), which reaches
// the server of a server timeline or the provider sidecar of a local
// project. A reload never starts the sidecar until a person opens a picker
// or a form that needs the list (prepareOpen, activate), so opening a
// project starts no Node process (sidecar.md, rule R3).
// Thread affinity: UI thread only. Each query is an Op delivered through a
// receiver on this object. The Tasks are members, so a reload and the
// destructor cancel the queries in flight.
class ModelCatalogController : public nt::modelpicker::Catalog {
    Q_OBJECT
    QML_ELEMENT
public:
    explicit ModelCatalogController(QObject* parent = nullptr);
    ~ModelCatalogController() override;
    ModelCatalogController(const ModelCatalogController&) = delete;
    ModelCatalogController& operator=(const ModelCatalogController&) = delete;
    // Tools and tests: the models of this server instead of the active host's.
    Q_INVOKABLE void configure(const QUrl& server, const QString& token = {});
    // Tests: these Services instead of the active host's.
    void setServices(std::shared_ptr<const nodetool::app::Services> services);
    Q_INVOKABLE void reload() override;
    // The picker opens: from now on a reload may start the provider sidecar.
    Q_INVOKABLE void prepareOpen() override;
    // A form that needs the list opens: allows the start, as prepareOpen, and reloads.
    Q_INVOKABLE void activate();
private:
    std::shared_ptr<const nodetool::app::Services> services() const;
    void query(const QString& procedure, const QJsonObject& input, const Completion& done);
    // Shared with the caller of configure or setServices. Null: the active host's.
    std::shared_ptr<const nodetool::app::Services> m_explicit;
    // Shared with the Tasks, which post their answers through it.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
    bool m_mayStart = false;
};
