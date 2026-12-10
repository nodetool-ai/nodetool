#include "EditorWindow.h"
#include "document/ChildSources.h"
#include "graph/CardBodies.h"
#include "properties/ComfyWorkflowLoader.h"
#include <QDialog>
#include <QQuickItem>
#include <QQuickWidget>
#include <QVBoxLayout>
#include <cmath>
#include <functional>

namespace nodetool {
void EditorWindow::loadChildSource(const QString &nodeId, const QString &kind, const QString &sourceId) {
    if (!tabOwner_) {
        activeEditor_->loadChildSource(nodeId, kind, sourceId);
        return;
    }
    const auto node = document_.typedNode(nodeId);
    if (!node) { return; }
    const auto picker = childPicker(node->type);
    if (picker.property.isEmpty() || picker.kind != kind || sourceId.isEmpty() || readOnly()) { return; }
    if (!host_.lock()) {
        notify(QStringLiteral("error"), tr("Connect to a server to choose a %1.").arg(kind));
        return;
    }
    const auto epoch = documentEpoch_;
    const auto credentials = credentialsEpoch_;
    const auto before = node->data;
    // The node may change while the source loads. A stale answer is dropped.
    const auto current = [this, nodeId, epoch, credentials, before] {
        const auto latest = document_.typedNode(nodeId);
        return epoch == documentEpoch_ && credentials == credentialsEpoch_ && latest && latest->data == before;
    };
    const auto store = [this, nodeId, picker, sourceId](const QJsonObject &graph, const QJsonObject &snapshot, const QString &title) { // json-boundary: document command batch
        const QJsonObject command{{"op", "batch"}, {"commands", QJsonArray{ // json-boundary: document command batch
            QJsonObject{{"op", "setProperty"}, {"id", nodeId}, {"name", picker.property}, {"value", sourceId}}, // json-boundary: document command batch
            QJsonObject{{"op", "setChildSnapshot"}, {"id", nodeId}, {"graph", graph}, {"snapshot", snapshot}}}}}; // json-boundary: document command batch
        const auto result = document_.applyCommand(command, title);
        if (!result) { notify(QStringLiteral("error"), result.error); }
    };
    if (kind == QStringLiteral("workflow")) {
        const auto host = document_.workflowId();
        childSources_.workflow(sourceId, [this, current, store, host, sourceId](nodetool::Result<QJsonObject> loaded) { // json-boundary: workflow body
            if (!current()) { return; }
            if (!loaded) {
                notify(QStringLiteral("error"), tr("Failed to load workflow"));
                return;
            }
            const auto &workflow = loaded.value();
            const auto typedWorkflow = node_editor::schema::WorkflowResponse::fromJson(workflow);
            // A workflow open in a tab answers with its live graph.
            const auto live = [this](const QString &id) -> node_editor::schema::Graph {
                for (auto *tab : tabOwner_->tabs_) {
                    if (tab->document_.workflowId() == id) { return tab->document_.typedGraph(); }
                }
                return {};
            };
            if (!host.isEmpty() && node_editor::createsWorkflowCycle(host, typedWorkflow, live)) {
                notify(QStringLiteral("error"), tr("\"%1\" runs this workflow, so it cannot run inside it.").arg(typedWorkflow.name));
                return;
            }
            const auto graph = workflow["graph"].toObject();
            store(graph, QJsonObject{{"id", sourceId}, {"name", typedWorkflow.name}, {"graph", graph}}, tr("Select workflow")); // json-boundary: child workflow snapshot payload
        });
        return;
    }
    const auto storedOperation = before ? before->toObject()["app_json"].toObject()["operation_id"].toString() : QString{};
    childSources_.application(sourceId, [this, current, store, storedOperation](nodetool::Result<QJsonObject> loaded) { // json-boundary: applications.get body
        if (!current()) { return; }
        if (!loaded) {
            notify(QStringLiteral("error"), tr("This app could not be loaded."));
            return;
        }
        const auto application = loaded.value();
        const auto document = node_editor::applicationDocument(application);
        if (document.isEmpty()) {
            notify(QStringLiteral("error"), tr("This app's document could not be read."));
            return;
        }
        const auto operation = node_editor::applicationOperation(document, storedOperation);
        if (operation.isEmpty()) {
            notify(QStringLiteral("error"), tr("This app has no workflow operation to run."));
            return;
        }
        const auto workflowId = operation["workflowId"].toString();
        childSources_.workflow(workflowId, [this, current, store, application, document, operation](nodetool::Result<QJsonObject> workflow) { // json-boundary: workflow body
            if (!current()) { return; }
            if (!workflow) {
                notify(QStringLiteral("error"), tr("The workflow behind this app could not be loaded."));
                return;
            }
            const auto graph = workflow.value()["graph"].toObject();
            store(graph, node_editor::applicationSnapshot(application, document, operation, graph), tr("Select app"));
        });
    });
}

void EditorWindow::showComfyWorkflowDialog(const QString &nodeId) {
    if (!tabOwner_) {
        activeEditor_->showComfyWorkflowDialog(nodeId);
        return;
    }
    const auto comfyNode = document_.typedNode(nodeId);
    if (readOnly() || !comfyNode || !comfySchemaNode(comfyNode->type) || !engine_) { return; }
    // A modal dialog over the editor, parented to this window and deleted on close.
    auto *dialog = new QDialog(this); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (this) and WA_DeleteOnClose
    dialog->setObjectName(QStringLiteral("comfy-workflow-dialog-host"));
    dialog->setWindowTitle(tr("Load ComfyUI workflow"));
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);
    auto *quick = new QQuickWidget(engine_, dialog); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (dialog)
    // The loader is the QQuickWidget's child, so it outlives the root's bindings.
    auto *loader = new node_editor::ComfyWorkflowLoader(quick); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (quick)
    loader->setRest(node_editor::restCall(host_.lock()));
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({{"loader", QVariant::fromValue(loader)}});
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/ComfyWorkflowDialog.qml")));
    if (!quick->rootObject()) { dialog->deleteLater(); return; }
    auto *layout = new QVBoxLayout(dialog); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (dialog)
    layout->setContentsMargins(0, 0, 0, 0);
    layout->addWidget(quick);
    const auto root = quick->rootObject();
    dialog->resize(int(std::ceil(root->implicitWidth())), int(std::ceil(root->implicitHeight())));
    connect(root, &QQuickItem::implicitHeightChanged, dialog, [dialog, root = QPointer<QQuickItem>(root)] {
        if (root) { dialog->resize(dialog->width(), int(std::ceil(root->implicitHeight()))); }
    });
    connect(root, SIGNAL(completed()), dialog, SLOT(accept()));
    connect(this, &EditorWindow::documentEpochChanged, dialog, &QDialog::reject);
    connect(this, &EditorWindow::credentialsEpochChanged, dialog, &QDialog::reject);
    connect(loader, &node_editor::ComfyWorkflowLoader::applied, this, [this, nodeId](const QJsonObject &schema, const QStringList &exposed) { // json-boundary: opaque ComfyUI schema payload
        const auto node = document_.typedNode(nodeId);
        if (!node || readOnly()) { return; }
        const auto result = document_.applyCommand(
            node_editor::comfySchemaCommand(*node, document_.typedGraph().edges,
                                            node_editor::ComfyResolvedSchema::fromJson(schema), exposed),
            tr("Load ComfyUI workflow"));
        if (!result) { notify(QStringLiteral("error"), result.error); }
    });
    dialog->show();
    quick->setFocus(Qt::PopupFocusReason);
    QMetaObject::invokeMethod(root, "activate");
}
} // namespace nodetool
