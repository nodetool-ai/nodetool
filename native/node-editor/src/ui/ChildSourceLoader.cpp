#include "EditorWindow.h"
#include "document/ChildSources.h"
#include "graph/CardBodies.h"
#include "properties/ComfyWorkflowLoader.h"
#include <QDialog>
#include <QJsonDocument> // json-boundary: REST/tRPC HTTP wire codec
#include <QQuickItem>
#include <QQuickWidget>
#include <QVBoxLayout>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QUrlQuery>
#include <cmath>
#include <functional>
#include "nodetool/account/qt/ServerToken.h"

namespace nodetool {
namespace {
// One GET against the tab owner's server at origin, which alone receives the token. done receives the parsed body, or an
// empty object when the request failed. The manager is parented to window and
// deletes itself with the reply, and the reply's handler runs on the UI thread
// with window as its context, so it never outlives the window.
void getJson(EditorWindow *window, const QUrl &origin, const QUrl &url, const QString &token, const QString &user, std::function<void(QJsonObject)> done) { // json-boundary: REST/tRPC HTTP wire codec
    auto *network = new QNetworkAccessManager(window);
    QNetworkRequest request(url);
    request.setTransferTimeout(30000);
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    // The headers every native server client sends.
    nodetool::account::qt::attachServerToken(request, origin, token);
    request.setRawHeader("x-user-id", user.toUtf8());
    auto *reply = network->get(request);
    QObject::connect(reply, &QNetworkReply::finished, window, [reply, network, done = std::move(done)] {
        const auto bytes = reply->readAll();
        const auto ok = reply->error() == QNetworkReply::NoError;
        network->deleteLater();
        done(ok ? QJsonDocument::fromJson(bytes).object() : QJsonObject{}); // json-boundary: REST/tRPC HTTP wire codec
    });
}

QUrl trpcUrl(const QUrl &origin, const QString &procedure, const QJsonObject &input) { // json-boundary: tRPC HTTP wire codec
    auto url = origin.resolved(QUrl(QStringLiteral("/trpc/") + procedure));
    QUrlQuery query;
    query.addQueryItem(QStringLiteral("input"), QString::fromUtf8(QJsonDocument(input).toJson(QJsonDocument::Compact))); // json-boundary: tRPC HTTP wire codec
    url.setQuery(query);
    return url;
}

QUrl workflowUrl(const QUrl &origin, const QString &id) {
    return origin.resolved(QUrl(QStringLiteral("/api/workflows/") + QString::fromLatin1(QUrl::toPercentEncoding(id))));
}
} // namespace

void EditorWindow::loadChildSource(const QString &nodeId, const QString &kind, const QString &sourceId) {
    if (!tabOwner_) {
        activeEditor_->loadChildSource(nodeId, kind, sourceId);
        return;
    }
    const auto node = document_.typedNode(nodeId);
    const auto picker = childPicker(node ? node->type : QString{});
    if (picker.property.isEmpty() || picker.kind != kind || sourceId.isEmpty() || readOnly()) { return; }
    const auto origin = tabOwner_->tabsOrigin_;
    const auto token = tabOwner_->tabsToken_;
    const auto user = tabOwner_->tabsUser_;
    if (origin.isEmpty()) {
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
        getJson(this, origin, workflowUrl(origin, sourceId), token, user, [this, current, store, host, sourceId](const QJsonObject &workflow) { // json-boundary: REST workflow HTTP response
            if (!current()) { return; }
            if (workflow["id"].toString() != sourceId || !workflow["graph"].isObject()) {
                notify(QStringLiteral("error"), tr("Failed to load workflow"));
                return;
            }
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
    getJson(this, origin, trpcUrl(origin, QStringLiteral("applications.get"), {{"id", sourceId}}), token, user,
            [this, current, store, origin, token, user, storedOperation](const QJsonObject &body) { // json-boundary: tRPC applications.get HTTP response
        if (!current()) { return; }
        const auto application = body["result"].toObject()["data"].toObject();
        if (application.isEmpty()) {
            notify(QStringLiteral("error"), tr("This app could not be loaded."));
            return;
        }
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
        getJson(this, origin, workflowUrl(origin, workflowId), token, user,
                [this, current, store, application, document, operation, workflowId](const QJsonObject &workflow) { // json-boundary: REST workflow HTTP response
            if (!current()) { return; }
            if (workflow["id"].toString() != workflowId || !workflow["graph"].isObject()) {
                notify(QStringLiteral("error"), tr("The workflow behind this app could not be loaded."));
                return;
            }
            const auto graph = workflow["graph"].toObject();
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
    auto *dialog = new QDialog(this);
    dialog->setObjectName(QStringLiteral("comfy-workflow-dialog-host"));
    dialog->setWindowTitle(tr("Load ComfyUI workflow"));
    dialog->setAttribute(Qt::WA_DeleteOnClose);
    dialog->setModal(true);
    auto *quick = new QQuickWidget(engine_, dialog);
    // The loader is the QQuickWidget's child, so it outlives the root's bindings.
    auto *loader = new node_editor::ComfyWorkflowLoader(quick);
    loader->configure(tabOwner_->tabsOrigin_, tabOwner_->tabsToken_);
    quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
    quick->setInitialProperties({{"loader", QVariant::fromValue(loader)}});
    quick->setSource(QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/ComfyWorkflowDialog.qml")));
    if (!quick->rootObject()) { dialog->deleteLater(); return; }
    auto *layout = new QVBoxLayout(dialog);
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
