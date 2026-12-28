#pragma once

#include "ModelPickerCatalog.h"

#include <nodetool/app_host/services.h>
#include <nodetool/core/result.h>
#include <nodetool/qt/receiver.h>

#include <QPointer>
#include <QUrl>

#include <memory>
#include <vector>

namespace nodetool::node_editor {

class EditorHost;
class EditorHostContext;

// NodeTool.ModelPicker ModelCatalogController implementation for native/node-editor.
// Bridges ShotRenderDialog.qml (which instantiates ModelCatalogController) to the
// active EditorHost's Services::providers(), covering both remote server sessions
// and local daemon provider sidecars without global mutable state.
//
// Thread affinity: UI thread only. Async provider queries complete on worker
// threads and deliver back via nodetool::qt::Receiver.
// Ownership: created by QML (parented to its QML item) or by tests. Cancels
// all in-flight tasks in the destructor.
class EditorModelCatalogController : public nt::modelpicker::Catalog {
    Q_OBJECT
public:
    explicit EditorModelCatalogController(QObject *parent = nullptr);
    ~EditorModelCatalogController() override;
    EditorModelCatalogController(const EditorModelCatalogController &) = delete;
    EditorModelCatalogController &operator=(const EditorModelCatalogController &) = delete;

    void setHost(const std::shared_ptr<EditorHost> &host);
    void setServices(std::shared_ptr<const nodetool::app::Services> services);

    Q_INVOKABLE void reload() override;
    Q_INVOKABLE void prepareOpen() override;

private:
    void attachEngineContext();
    std::shared_ptr<const nodetool::app::Services> resolveServices() const;
    void runQuery(const QString &procedure, const QJsonObject &input, const Completion &done); // json-boundary: tRPC wire values

    std::weak_ptr<EditorHost> m_explicitHost;
    std::shared_ptr<const nodetool::app::Services> m_explicitServices;
    QPointer<EditorHostContext> m_engineContext;
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
    bool m_mayStart = false;
};

} // namespace nodetool::node_editor
