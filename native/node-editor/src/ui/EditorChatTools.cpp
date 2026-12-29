#include "EditorWindow.h"
#include "host/EditorHost.h"
#include "host/RowJson.h"
#include "EditorChatSearch.h"
#include "document/ConnectionTypes.h"
#include "graph/BodyConnectionRules.h"
#include "canvas/CanvasStyle.h"
#include "graph/NodeCreation.h"
#include "properties/CodeInference.h"
#include "workflow/code_inference.h"
#include <QApplication>
#include <QClipboard>
#include <QCryptographicHash>
#include <QFile>
#include <QJsonDocument> // json-boundary: chat tool JSON protocol and HTTP wire codec
#include "host/HostCall.h"
#include <nodetool/app_host/services.h>
#include <nodetool/qt/receiver.h>
#include <QPointer>
#include <QRegularExpression>
#include <QTimer>
#include <QUrlQuery>
#include <QUuid>
#include "ui/CanvasSurface.h"
#include <algorithm>
#include <cmath>
#include <memory>

namespace nodetool {
// The agent tools' server calls (A6 of docs/plans/native-apps/node-editor-migration.md).
// UI thread only. A credentials change bumps the epoch and drops the calls in flight.
struct EditorWindow::AgentToolState {
    quint64 epoch = 0;
    std::shared_ptr<nodetool::qt::Receiver> receiver;
    node_editor::HostTasks tasks;
};

namespace {
const QMap<QString, QStringList> &agentToolRequiredFields() {
    static const QMap<QString, QStringList> required{
        {"ui_get_graph", {}},
        {"ui_add_node", {"id", "type", "position"}},
        {"ui_connect_nodes", {"source_node_id", "source_handle", "target_node_id", "target_handle"}},
        {"ui_move_node", {"node_id", "position"}},
        {"ui_set_node_title", {"node_id", "title"}},
        {"ui_delete_node", {"node_id"}},
        {"ui_delete_edge", {"edge_id"}},
        {"ui_update_node_data", {"node_id", "data"}},
        {"ui_search_nodes", {"query"}},
        {"ui_search_models", {"kind"}},
        {"ui_switch_tab", {"tab_index"}},
        {"ui_copy", {"text"}},
        {"ui_paste", {}},
        {"ui_open_workflow", {"workflow_id"}},
        {"ui_new_workflow", {}},
        {"ui_apply_graph_patch", {}},
        {"ui_focus_nodes", {"node_ids"}},
        {"ui_undo", {"based_on_revision"}},
        {"ui_run_workflow", {"workflow_id"}},
        {"ui_open_document", {"type", "id"}}};
    return required;
}
bool valueMatchesTyped(const QJsonValue &value, const node_editor::schema::PropertyTypeMetadata &type, int depth = 0) { // json-boundary: chat tool dynamic property value validation
    if (depth > 128) {
        return false;
    }
    const auto &kind = type.type;
    const auto argsSize = type.type_args.has_value() ? type.type_args->size() : std::size_t{0};
    if (kind == QLatin1String("any")) {
        return true;
    }
    if (kind == QLatin1String("null")) {
        return value.isNull();
    }
    if (kind == QLatin1String("str")) {
        return value.isString();
    }
    if (kind == QLatin1String("int") || kind == QLatin1String("float") || kind == QLatin1String("number")) {
        return value.isDouble() && std::isfinite(value.toDouble());
    }
    if (kind == QLatin1String("bool") || kind == QLatin1String("boolean")) {
        return value.isBool();
    }
    if (kind == QLatin1String("enum")) {
        if (!value.isString()) { return false; }
        if (!type.values.has_value() || !type.values->value.has_value() || type.values->value->empty()) { return true; }
        for (const auto &allowed : *type.values->value) {
            if (const auto *s = std::get_if<QString>(&allowed); s && *s == value.toString()) { return true; }
            if (const auto *j = std::get_if<QJsonValue>(&allowed); j && *j == value) { return true; } // json-boundary: unparsed enum variant arm
        }
        return false;
    }
    if (kind == QLatin1String("union")) {
        if (type.type_args.has_value()) {
            for (const auto &arg : *type.type_args) {
                if (arg && valueMatchesTyped(value, *arg, depth + 1)) {
                    return true;
                }
            }
        }
        return false;
    }
    if (kind == QLatin1String("list") || kind == QLatin1String("tuple")) {
        if (!value.isArray()) {
            return false;
        }
        const auto values = value.toArray();
        if (argsSize == 0) {
            return true;
        }
        if (kind == QLatin1String("tuple") && static_cast<std::size_t>(values.size()) != argsSize) {
            return false;
        }
        for (qsizetype i = 0; i < values.size(); ++i) {
            const auto &argPtr = (*type.type_args)[kind == QLatin1String("list") ? std::size_t{0} : static_cast<std::size_t>(i)];
            if (!argPtr || !valueMatchesTyped(values[i], *argPtr, depth + 1)) {
                return false;
            }
        }
        return true;
    }
    if (kind == QLatin1String("dict") && argsSize >= 2) {
        if (!value.isObject()) {
            return false;
        }
        const auto &valPtr = (*type.type_args)[1];
        const auto object = value.toObject();
        for (auto it = object.begin(); it != object.end(); ++it) {
            if (!valPtr || !valueMatchesTyped(it.value(), *valPtr, depth + 1)) {
                return false;
            }
        }
    }
    return !kind.isEmpty() && value.isObject();
}
QJsonObject readNode(const node_editor::schema::GraphNode &typedNode) { // json-boundary: chat tool ui_get_graph node serialization
    const auto node = typedNode.toJson();
    const auto ui = node["ui_properties"].toObject();
    auto data = node["chat_data"].toObject();
    for (const auto &key :
         {"color", "collapsed", "bypassed", "model_id", "endpoint_id", "selected_generation",
          "selected_generations", "title", "setup_step_id", "selectable"}) {
        if (ui.contains(key)) {
            data[key] = ui[key];
        }
    }
    data["originalType"] = node["type"];
    data["properties"] = node["data"].toObject();
    for (const auto &key :
         {"dynamic_properties", "dynamic_inputs", "dynamic_outputs", "dynamic_output_correlation"}) {
        data[key] = node[key].toObject();
    }
    data["collapsed"] = data["collapsed"].toBool();
    data["bypassed"] = data["bypassed"].toBool();
    if (data.contains("setup_step_id")) {
        data["setupStepId"] = data.take("setup_step_id");
    }
    return {{"id", node["id"]},
            {"type", node["type"]},
            {"position", node["ui_properties"].toObject()["position"].toObject()},
            {"parentId", node["parent_id"].toString()},
            {"data", data}};
}
constexpr auto RevisionIdentity = "nodetool.chatRevisionIdentity";
constexpr auto RevisionEdit = "nodetool.chatRevisionEdit";
// The web hashes graph content (packages/protocol/src/workflow-document-revision.ts).
// Native names the document instance and its change count instead, so a revision
// costs the same at any graph size. Every graph change emits changed(), which
// advances the count. A change and its undo give a new revision, where the web
// would return the earlier hash. The digest keeps the web's "graph:<64 hex>" form.
QString documentRevision(const node_editor::WorkflowDocument &document) {
    const auto key = document.property(RevisionIdentity).toString() + QChar(0x1f) +
                     QString::number(document.property(RevisionEdit).toULongLong());
    const auto digest = QCryptographicHash::hash(key.toUtf8(), QCryptographicHash::Sha256);
    return "graph:" + QString::fromLatin1(digest.toHex());
}
bool parsesCode(const QString &code) {
    const QByteArray utf8 = code.toUtf8();
    return nodetool::document_cores::workflow::analyzeCodeBody(
        std::string_view(utf8.constData(), static_cast<std::size_t>(utf8.size()))).parseOk;
}
QJsonObject graphResult(node_editor::WorkflowDocument &document, // json-boundary: chat tool ui_get_graph output
                        const QHash<QString, node_editor::schema::NodeMetadata> &metadataByType) {
    QJsonArray nodes; // json-boundary: chat tool ui_get_graph output
    QJsonArray edges; // json-boundary: chat tool ui_get_graph output
    QJsonArray errors; // json-boundary: chat tool ui_get_graph output
    QJsonArray suggestions; // json-boundary: chat tool ui_get_graph output
    QSet<QString> incoming;
    QSet<QString> outgoing;
    QSet<QString> connected;
    const auto workflowId = document.workflowId();
    for (const auto &box : document.typedEdges()) {
        const auto &stored = box.get();
        const QJsonObject edge{{"id", stored.idOr()}, // json-boundary: chat tool ui_get_graph output
                               {"source", stored.source},
                               {"target", stored.target},
                               {"sourceHandle", stored.sourceHandle},
                               {"targetHandle", stored.targetHandle},
                               {"edge_type", node_editor::isControlWireEdge(stored) ? "control" : "data"}};
        edges.append(edge);
        incoming.insert(stored.target);
        outgoing.insert(stored.source);
        connected.insert(stored.target + QStringLiteral("::") + stored.targetHandle);
    }
    for (const auto &box : document.typedNodes()) {
        const auto &typedNode = box.get();
        auto node = readNode(typedNode);
        auto nodeData = node["data"].toObject();
        nodeData["workflow_id"] = workflowId;
        node["data"] = nodeData;
        nodes.append(node);
        const auto &id = typedNode.id;
        const auto &type = typedNode.type;
        const auto label = type + QStringLiteral(" (") + id + QStringLiteral(")");
        const auto code = nodeData["properties"].toObject()["code"].toString();
        if (type == QLatin1String("nodetool.code.Code") && !code.trimmed().isEmpty() && !connected.contains(id + QStringLiteral("::code")) &&
            !parsesCode(code)) {
            errors.append(QStringLiteral("Node ") + label + QStringLiteral(": the code does not parse as JavaScript."));
        }
        const auto metaIt = metadataByType.constFind(type);
        if (metaIt != metadataByType.cend()) {
            const auto &meta = *metaIt;
            if (meta.properties.has_value()) {
                for (const auto &prop : *meta.properties) {
                    const auto &name = prop.name;
                    const QJsonValue v = nodeData[name]; // json-boundary: dynamic chat_data property lookup
                    if (prop.required.value_or(false) && !connected.contains(id + QStringLiteral("::") + name) &&
                        (v.isUndefined() || v.isNull() || v == "")) {
                        errors.append(QStringLiteral("Node ") + label + QStringLiteral(": required property \"") + name +
                                      QStringLiteral("\" is not connected and has no value set."));
                    }
                }
            }
            if (!incoming.contains(id) && !outgoing.contains(id) && !type.startsWith(QLatin1String("nodetool.input.")) &&
                !type.startsWith(QLatin1String("nodetool.constant.")) && !type.startsWith(QLatin1String("nodetool.output.")) &&
                !type.contains(QLatin1String("base_node.Group")) && !type.contains(QLatin1String("base_node.Comment"))) {
                suggestions.append(QStringLiteral("Node ") + label +
                                   QStringLiteral(" has no connections. Consider connecting it or removing it."));
            }
        }
    }

    return {{"ok", true},
            {"workflow_id", workflowId},
            {"source", "editor"},
            {"document_revision", documentRevision(document)},
            {"nodes", nodes},
            {"edges", edges},
            {"validation",
             QJsonObject{{"errors", errors}, {"warnings", QJsonArray{}}, {"suggestions", suggestions}}}}; // json-boundary: chat tool ui_get_graph output
}
std::optional<node_editor::schema::PropertyTypeMetadata> handleTypeTyped(
    const node_editor::schema::GraphNode &node, const node_editor::schema::NodeMetadata *meta,
    const QString &name, bool output) {
    if (output) {
        if (node.dynamic_outputs().has_value()) {
            const auto &dyn = *node.dynamic_outputs();
            if (const auto it = dyn.find(name); it != dyn.end()) {
                return it->second;
            }
        }
        if (meta && meta->outputs.has_value()) {
            for (const auto &slot : *meta->outputs) {
                if (slot.name == name) { return slot.type; }
            }
        }
        return std::nullopt;
    }
    if (node.dynamic_inputs().has_value()) {
        const auto &dyn = *node.dynamic_inputs();
        if (const auto it = dyn.find(name); it != dyn.end()) {
            const auto parsed = node_editor::normalizedDynamicPortTypeTyped(it->second);
            if (!parsed.type.isEmpty()) { return parsed; }
        }
    }
    if (node.dynamic_properties().has_value() && node.dynamic_properties()->toObject().contains(name)) {
        return node_editor::schema::PropertyTypeMetadata{}.withType(QStringLiteral("any"));
    }
    if (meta && meta->properties.has_value()) {
        for (const auto &prop : *meta->properties) {
            if (prop.name == name) { return prop.type; }
        }
    }
    return std::nullopt;
}
// The fields of a runtime node state an agent can act on. The cards keep the rest.
QJsonObject agentRunState(const node_editor::NodeRuntimeState &state) { // json-boundary: chat tool report output
    QJsonObject result; // json-boundary: chat tool report output
    if (!state.status.isEmpty()) {
        result[QStringLiteral("status")] = state.status;
    }
    if (!state.error.isEmpty()) {
        result[QStringLiteral("error")] = state.error;
    }
    if (state.outputs.has_value() && !state.outputs->isEmpty()) {
        const auto &outputs = *state.outputs;
        result[QStringLiteral("output")] = outputs.size() == 1 ? outputs.begin().value() : QJsonValue(outputs); // json-boundary: chat tool report output
    }
    return result;
}
// web/src/lib/tools/builtin/runReport.ts buildRunReport.
QJsonObject runReport(node_editor::WorkflowDocument &document, const node_editor::NodeRuntimeModel &runtime, // json-boundary: chat tool ui_run_workflow output
                      const QString &jobId, const QString &status, const QString &jobError) {
    QJsonObject outputs; // json-boundary: chat tool ui_run_workflow output
    QJsonArray nodeErrors; // json-boundary: chat tool ui_run_workflow output
    for (const auto &box : document.typedNodes()) {
        const auto &node = box.get();
        const auto &id = node.id;
        const auto state = agentRunState(runtime.runNodeState(jobId, id));
        const auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
        if (node.type.startsWith(QLatin1String("nodetool.output.")) && state.contains("output")) {
            const auto name = data["properties"].toObject()["name"].toString();
            outputs[name.isEmpty() ? id : name] = state["output"];
        }
        if (state.contains("error")) {
            QJsonObject entry{{"node_id", id}, {"message", state["error"]}}; // json-boundary: chat tool ui_run_workflow output
            if (!data["title"].toString().isEmpty()) {
                entry["title"] = data["title"];
            }
            nodeErrors.append(entry);
        }
    }
    QJsonObject report{{"ok", true}, // json-boundary: chat tool ui_run_workflow output
                       {"workflow_id", document.workflowId()},
                       {"job_id", jobId},
                       {"status", status},
                       {"outputs", outputs},
                       {"node_errors", nodeErrors}};
    if (!jobError.isEmpty()) {
        report["error"] = jobError;
    }
    return report;
}
} // namespace

QJsonArray EditorWindow::agentToolManifest() { // json-boundary: MCP/agent tool schema manifest
    const auto &required = agentToolRequiredFields();
    // The manifest is the web registry's own JSON schema for these tools,
    // written by scripts/generate-chat-web-fixtures.mjs.
    QJsonArray tools;
    QFile manifest(":/editor/chat/tool-manifest.json");
    if (manifest.open(QIODevice::ReadOnly)) {
        for (const auto &entry : QJsonDocument::fromJson(manifest.readAll()).array()) { // json-boundary: bundled tool-manifest.json resource decode
            if (required.contains(entry.toObject()["name"].toString())) {
                tools.append(entry);
            }
        }
    }
    return tools;
}

void EditorWindow::setAgentEditing(bool running, std::function<void()> onStop) {
    if (!tabOwner_) {
        for (auto *tab : tabs_) {
            tab->setAgentEditing(running, onStop);
        }
        return;
    }
    agentEditing_ = running;
    stopAgentEdit_ = running ? std::move(onStop) : std::function<void()>{};
    if (agentBannerOverlay_) {
        layoutOverlays();
    }
}

void EditorWindow::stopAgentEditing() {
    if (!tabOwner_) {
        if (activeEditor_) {
            activeEditor_->stopAgentEditing();
        }
        return;
    }
    if (stopAgentEdit_) {
        auto fn = stopAgentEdit_;
        fn();
    }
}

QString EditorWindow::workflowId() const {
    if (!tabOwner_) {
        return activeEditor_ ? activeEditor_->workflowId() : QString();
    }
    return document_.workflowId();
}

QStringList EditorWindow::openWorkflowIds() const {
    const auto *owner = tabOwner_ ? tabOwner_ : this;
    QStringList ids;
    for (const auto *tab : owner->tabs_) {
        const auto id = tab->document_.workflowId();
        if (!id.isEmpty() && !ids.contains(id)) {
            ids.append(id);
        }
    }
    return ids;
}

EditorWindow *EditorWindow::tabForWorkflow(const QString &id) const {
    const auto *owner = tabOwner_ ? tabOwner_ : this;
    if (id.isEmpty()) {
        return owner->activeEditor_;
    }
    QList<EditorWindow *> matches;
    for (auto *tab : owner->tabs_) {
        const auto &tabId = tab->document_.workflowId();
        if (tabId == id) {
            return tab;
        }
        if (QRegularExpression("^[0-9a-f]{12}$").match(id).hasMatch() &&
            QRegularExpression("^[0-9a-f]{32}$").match(tabId).hasMatch() &&
            tabId.startsWith(id)) {
            matches.append(tab);
        }
    }
    return matches.size() == 1 ? matches.first() : nullptr;
}

void EditorWindow::initializeAgentTools() {
    document_.setProperty(RevisionIdentity, QUuid::createUuid().toString(QUuid::Id128));
    connect(&document_, &node_editor::WorkflowDocument::changed, this, [this] {
        const auto edit = document_.property(RevisionEdit).toULongLong();
        document_.setProperty(RevisionEdit, edit + 1);
    });
    agentTools_ = std::make_shared<AgentToolState>();
    agentTools_->receiver = nodetool::qt::Receiver::create(this);
    connect(&session_, &node_editor::WorkflowSession::serverChanged, this, [account = agentTools_] {
        ++account->epoch;
        account->tasks.clear();
    });
}

void EditorWindow::dispatchAgentTool(const QString &name, const QJsonObject &args, // json-boundary: MCP/agent tool JSON protocol
                                     std::function<void(QJsonObject)> reply) {
    if (!tabOwner_) {
        if (activeEditor_) {
            activeEditor_->dispatchAgentTool(name, args, std::move(reply));
        } else if (reply) {
            reply({{"ok", false}, {"error", "No editor tab is open."}});
        }
        return;
    }
    if (!agentTools_) {
        initializeAgentTools();
    }
    const auto &required = agentToolRequiredFields();
    const auto account = agentTools_;
    auto input = args;
    // Shared with async tool callbacks so every dispatch replies at most once.
    auto sendReply = std::make_shared<std::function<void(QJsonObject)>>(std::move(reply));
    const auto fail = [sendReply](const QString &error) {
        if (auto fn = std::exchange(*sendReply, {})) {
            fn({{"ok", false}, {"error", error}});
        }
    };
    const auto complete = [sendReply](const QJsonObject &result) { // json-boundary: chat tool JSON protocol
        if (auto fn = std::exchange(*sendReply, {})) {
            fn(result);
        }
    };
            if (!required.contains(name)) {
                fail("Unknown tool: " + name);
                return;
            }
            for (const auto &key : {"include_properties", "include_outputs", "strict_match"}) {
                if (!input.contains(key)) {
                    continue;
                }
                if (input[key].isString() && (input[key] == "true" || input[key] == "false")) {
                    input[key] = input[key] == "true";
                }
                if (!input[key].isBool()) {
                    fail("Invalid input: " + QString(key));
                    return;
                }
            }
            for (const auto &key : {"input_type", "output_type", "based_on_revision"}) {
                if (input.contains(key) && !input[key].isString()) {
                    fail("Invalid input: " + QString(key));
                    return;
                }
            }
            if (input.contains("limit") &&
                (!input["limit"].isDouble() || input["limit"].toDouble() < 1 ||
                 input["limit"].toDouble() > (name == "ui_search_models" ? 50 : 100) ||
                 (name == "ui_search_models" &&
                  std::floor(input["limit"].toDouble()) != input["limit"].toDouble()))) {
                fail("Invalid input: limit");
                return;
            }
            for (const auto &key : required[name]) {
                const auto value = input[key];
                const bool valid =
                    key == "position" ? value.isObject() || (name == "ui_add_node" && value.isString())
                    : key == "data"   ? value.isObject()
                    : key == "node_ids" ? value.isArray() && !value.toArray().isEmpty()
                    : key == "tab_index"
                        ? value.isDouble()
                        : value.isString() && (!key.endsWith("id") || !value.toString().isEmpty());
                if (!valid) {
                    fail("Invalid input: " + key);
                    return;
                }
            }
            if (input.contains("workflow_id") && !input["workflow_id"].isNull() &&
                !input["workflow_id"].isString()) {
                fail("Invalid input: workflow_id");
                return;
            }
            if (input.contains("workflow_id") && input["workflow_id"].isString() &&
                input["workflow_id"].toString().isEmpty()) {
                fail("No current workflow selected");
                return;
            }
            auto *owner = tabOwner_ ? tabOwner_ : this;
            auto *target = owner->activeEditor();
            const auto workflowId = input["workflow_id"].toString();
            if (!workflowId.isEmpty()) {
                target = nullptr;
                QList<EditorWindow *> matches;
                for (auto *tab : owner->tabs_) {
                    const auto &id = tab->document_.workflowId();
                    if (id == workflowId) {
                        matches.clear();
                        matches.append(tab);
                        break;
                    }
                    if (QRegularExpression("^[0-9a-f]{12}$").match(workflowId).hasMatch() &&
                        QRegularExpression("^[0-9a-f]{32}$").match(id).hasMatch() &&
                        id.startsWith(workflowId)) {
                        matches.append(tab);
                    }
                }
                if (matches.size() == 1) {
                    target = matches.first();
                }
            }
            if (name == "ui_switch_tab") {
                const auto index = input["tab_index"].toDouble();
                if (index < 0 || std::floor(index) != index || index >= owner->tabs_.size()) {
                    fail("Tab index is out of range");
                    return;
                }
                owner->activateTab(static_cast<int>(index));
                complete({{"ok", true},
                          {"tab_index", index},
                          {"workflow_id", owner->activeEditor()->document_.workflowId()}});
                return;
            }
            if (name == "ui_copy") {
                QApplication::clipboard()->setText(input["text"].toString());
                complete({{"ok", true}, {"text_length", input["text"].toString().size()}});
                return;
            }
            if (name == "ui_paste") {
                complete({{"ok", true}, {"text", QApplication::clipboard()->text()}});
                return;
            }
            if (name == "ui_open_document") {
                if (input["type"] != "workflow") {
                    fail("This host opens workflow documents only");
                    return;
                }
                target = nullptr;
                for (auto *tab : owner->tabs_) {
                    if (tab->document_.workflowId() == input["id"].toString()) {
                        target = tab;
                    }
                }
            }
            // Opens a workflow by id and completes the call with `result` once its
            // tab has loaded it.
            const auto openAndComplete = [this, owner, account, complete, fail](const QString &id,
                                                                                const QJsonObject &result) { // json-boundary: chat tool JSON protocol
                const auto epoch = account->epoch;
                // Qt parent: this window. The timer deletes itself when it finishes.
                auto *timer = new QTimer(this); // NOLINT(cppcoreguidelines-owning-memory): parented to this
                timer->setInterval(20);
                // Shared by timer callbacks so elapsed time survives across ticks.
                auto elapsed = std::make_shared<int>(0);
                connect(timer, &QTimer::timeout, this,
                        [owner = QPointer<EditorWindow>(owner), timer, elapsed, id, result, account, epoch, complete, fail] {
                            *elapsed += timer->interval();
                            if (!owner || account->epoch != epoch) {
                                timer->deleteLater();
                                return;
                            }
                            for (auto *tab : owner->tabs_) {
                                const auto loaded = tab->document_.workflowId();
                                // An agent passes a 12-character prefix; the tab holds the full id.
                                const bool prefix =
                                    QRegularExpression("^[0-9a-f]{12}$").match(id).hasMatch() &&
                                    QRegularExpression("^[0-9a-f]{32}$").match(loaded).hasMatch() &&
                                    loaded.startsWith(id);
                                if (loaded == id || prefix) {
                                    auto replyObj = result;
                                    for (const auto key : {QStringLiteral("id"), QStringLiteral("workflow_id")}) {
                                        if (replyObj.contains(key)) {
                                            replyObj[key] = loaded;
                                        }
                                    }
                                    if (replyObj.contains("url")) {
                                        replyObj["url"] = "workflow://" + loaded;
                                    }
                                    complete(replyObj);
                                    timer->deleteLater();
                                    return;
                                }
                            }
                            if (*elapsed >= 15000) {
                                fail("Workflow editor did not load");
                                timer->deleteLater();
                            }
                        });
                owner->openWorkflow(id);
                timer->start();
            };
            if ((name == "ui_open_workflow" || name == "ui_open_document") && !target) {
                const auto id = name == "ui_open_document" ? input["id"].toString() : workflowId;
                openAndComplete(id,
                                name == "ui_open_document"
                                    ? QJsonObject{{"ok", true}, // json-boundary: chat tool JSON protocol
                                                  {"type", "workflow"},
                                                  {"id", id},
                                                  {"already_open", false},
                                                  {"url", "workflow://" + id}}
                                    : QJsonObject{{"ok", true}, {"workflow_id", id}}); // json-boundary: chat tool JSON protocol
                return;
            }
            if (name == "ui_new_workflow") {
                if (input.contains("name") && !input["name"].isString()) {
                    fail("Invalid input: name");
                    return;
                }
                const auto liveHost = host_.lock();
                const auto title = input["name"].toString().trimmed();
                const QJsonObject body{{"name", title.isEmpty() ? QStringLiteral("New Workflow") : title}, // json-boundary: workflow creation wire request
                                       {"access", "private"},
                                       {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}}; // json-boundary: workflow creation wire request
                const auto epoch = account->epoch;
                if (liveHost && liveHost->isLocal() && liveHost->documents()) {
                    const auto bytes = node_editor::rowjson::bytesOf(QJsonDocument(body).toJson(QJsonDocument::Compact)); // json-boundary: documents.create workflow input
                    account->tasks.add(
                        liveHost->documents()
                            ->create(nodetool::documents::DocumentKind::Workflow, bytes)
                            .then(account->receiver, [account, epoch, openAndComplete, fail](nodetool::Result<nodetool::documents::DocumentEnvelope> made) {
                                if (account->epoch != epoch) { return; }
                                if (!made || made.value().id.empty()) {
                                    fail("Could not create the workflow: " +
                                         (made ? QStringLiteral("invalid reply") : QString::fromStdString(made.error().message).left(200)));
                                    return;
                                }
                                const QString id = QString::fromStdString(made.value().id);
                                openAndComplete(id, {{"ok", true}, {"workflow_id", id}, {"url", "workflow://" + id}});
                            }));
                    return;
                }
                const auto rest = node_editor::restCall(liveHost);
                if (!rest) {
                    fail("Connect to a server to create a workflow");
                    return;
                }
                account->tasks.add(rest("POST", QStringLiteral("/api/workflows"), QJsonDocument(body).toJson(QJsonDocument::Compact)) // json-boundary: REST wire codec
                    .then(account->receiver, [account, epoch, openAndComplete, fail](nodetool::Result<QByteArray> reply) {
                    if (account->epoch != epoch) {
                        return;
                    }
                    const auto id = reply ? QJsonDocument::fromJson(reply.value()).object()["id"].toString() : QString(); // json-boundary: REST wire decode
                    if (id.isEmpty()) {
                        fail("Could not create the workflow: " + (reply ? QStringLiteral("invalid reply") : QString::fromStdString(reply.error().message).left(200)));
                        return;
                    }
                    openAndComplete(id,
                                    {{"ok", true}, {"workflow_id", id}, {"url", "workflow://" + id}});
                }));
                return;
            }
            if (!target) {
                fail("Workflow is not open in this editor window.");
                return;
            }
            auto &document = target->document_;
            for (const auto &key : {"node_id", "source_node_id", "target_node_id", "edge_id"}) {
                const auto id = input[key].toString();
                if (!QRegularExpression("^[0-9a-f]{12}$").match(id).hasMatch()) {
                    continue;
                }
                QStringList matches;
                bool exact = false;
                auto checkId = [&](const QString &full) {
                    exact = exact || full == id;
                    if (QRegularExpression("^[0-9a-f]{32}$").match(full).hasMatch() && full.startsWith(id)) {
                        matches.append(full);
                    }
                };
                if (QString::fromLatin1(key) == QLatin1String("edge_id")) {
                    for (const auto &box : document.typedEdges()) { checkId(box.get().idOr()); }
                } else {
                    for (const auto &box : document.typedNodes()) { checkId(box.get().id); }
                }
                if (exact) {
                    continue;
                }
                if (matches.size() > 1) {
                    fail("Resource prefix is ambiguous: " + id);
                    return;
                }
                if (matches.size() == 1) {
                    input[key] = matches.first();
                }
            }

            const auto &metadata = target->metadata_;
            const auto &metadataByType = target->metadataByType_;
            const auto metaPtr = [&metadataByType](const QString &type) -> const node_editor::schema::NodeMetadata * {
                const auto it = metadataByType.constFind(type);
                return it == metadataByType.cend() ? nullptr : &(*it);
            };
            if (name == "ui_open_workflow" || name == "ui_open_document") {
                owner->activateSurface(owner->tabs_.indexOf(target));
                const auto openId = document.workflowId();
                if (name == "ui_open_document") {
                    complete({{"ok", true},
                              {"type", "workflow"},
                              {"id", openId},
                              {"already_open", true},
                              {"url", "workflow://" + openId}});
                } else {
                    complete({{"ok", true}, {"workflow_id", openId}});
                }
                return;
            }
            if (name == "ui_get_graph") {
                auto result = graphResult(document, metadataByType);
                // The canvas shows one run at a time; report that run on each node.
                const auto shown = target->runtime_.selectedRunId();
                if (!shown.isEmpty()) {
                    auto nodes = result["nodes"].toArray();
                    for (qsizetype i = 0; i < nodes.size(); ++i) {
                        auto node = nodes[i].toObject();
                        const auto state = agentRunState(target->runtime_.nodeState(node["id"].toString()));
                        if (!state.isEmpty()) {
                            node["last_run"] = state;
                            nodes[i] = node;
                        }
                    }
                    result["nodes"] = nodes;
                    result["last_run_job_id"] = shown;
                }
                complete(result);
                return;
            }
            if (name == "ui_focus_nodes") {
                if (!input["node_ids"].isArray() || input["node_ids"].toArray().isEmpty()) {
                    fail("Invalid input: node_ids");
                    return;
                }
                target->ensureProjected();
                QJsonArray focused; // json-boundary: chat tool JSON protocol
                QJsonArray missing; // json-boundary: chat tool JSON protocol
                QList<QtNodes::NodeId> matches;
                for (const auto &value : input["node_ids"].toArray()) {
                    const auto wanted = value.toString();
                    bool found = false;
                    for (auto modelId : target->model_.allNodeIds()) {
                        if (target->model_.resourceId(modelId) == wanted) {
                            matches.append(modelId);
                            found = true;
                            break;
                        }
                    }
                    (found ? focused : missing).append(wanted);
                }
                if (matches.isEmpty()) {
                    QStringList names;
                    for (const auto &value : missing) {
                        names << value.toString();
                    }
                    fail("No node found for " + names.join(", ") + ". Read ui_get_graph for the node ids.");
                    return;
                }
                // The empty selection between these steps would sync the inspector too.
                target->selectingNode_ = true;
                target->canvas_->selection().clear();
                target->selectingNode_ = false;
                for (auto modelId : matches) {
                    target->canvas_->selection().setNode(modelId, true);
                }
                target->fitSelection();
                QJsonObject result{{"ok", true}, {"focused", focused}}; // json-boundary: chat tool JSON protocol
                if (!missing.isEmpty()) {
                    result["missing"] = missing;
                }
                complete(result);
                return;
            }
            if (name == "ui_search_nodes") {
                // web/src/lib/tools/builtin/searchNodes.ts execute.
                const auto query = input["query"].toString().trimmed();
                // The web tool searches the metadata store, which has no code snippets.
                QVector<node_editor::schema::NodeMetadata> nodes;
                nodes.reserve(metadata.size());
                for (const auto &entry : metadata) {
                    if (!entry.extras.contains(QStringLiteral("code_snippet"))) {
                        nodes.append(entry);
                    }
                }
                auto preferred = computeNodeSearchResultsTyped(nodes, query, input["input_type"].toString(),
                                                               input["output_type"].toString(),
                                                               input["strict_match"].toBool());
                const auto totalMatches = preferred.size();
                const auto namespaceRank = [](const QString &type) {
                    if (type.startsWith(QLatin1String("nodetool."))) {
                        return 0;
                    }
                    return type.startsWith(QLatin1String("huggingface.")) ? 2 : 1;
                };
                std::stable_sort(preferred.begin(), preferred.end(),
                                 [&namespaceRank](const node_editor::schema::NodeMetadata &a,
                                                  const node_editor::schema::NodeMetadata &b) {
                                     return namespaceRank(a.node_type) < namespaceRank(b.node_type);
                                 });
                const auto limit = static_cast<qsizetype>(std::floor(std::clamp(input["limit"].toDouble(25), 1.0, 100.0)));
                QJsonArray results; // json-boundary: chat tool JSON protocol
                const auto count = std::min(preferred.size(), limit);
                for (qsizetype idx = 0; idx < count; ++idx) {
                    const auto &meta = preferred[idx];
                    QJsonObject result{{"node_type", meta.node_type}, // json-boundary: chat tool JSON protocol
                                       {"title", meta.title},
                                       {"namespace", meta.namespace_}};
                    if (input["include_properties"].toBool()) {
                        QJsonArray fields; // json-boundary: chat tool JSON protocol
                        QJsonArray handles; // json-boundary: chat tool JSON protocol
                        if (meta.properties.has_value()) {
                            for (const auto &prop : *meta.properties) {
                                QJsonObject handle{{"name", prop.name}, {"type", prop.type.toJson()}}; // json-boundary: chat tool JSON protocol
                                handles.append(handle);
                                if (prop.required.has_value()) { handle["required"] = *prop.required; }
                                fields.append(handle);
                            }
                        }
                        result["properties"] = fields;
                        result["input_handles"] = handles;
                    }
                    if (input["include_outputs"].toBool()) {
                        QJsonArray fields; // json-boundary: chat tool JSON protocol
                        QJsonArray handles; // json-boundary: chat tool JSON protocol
                        if (meta.outputs.has_value()) {
                            for (const auto &slot : *meta.outputs) {
                                QJsonObject handle{{"name", slot.name}, {"type", slot.type.toJson()}}; // json-boundary: chat tool JSON protocol
                                handles.append(handle);
                                if (slot.stream.has_value()) { handle["stream"] = *slot.stream; }
                                fields.append(handle);
                            }
                        }
                        result["outputs"] = fields;
                        result["output_handles"] = handles;
                    }
                    results.append(result);
                }
                complete({{"ok", true},
                          {"query", query},
                          {"count", results.size()},
                          {"total_matches", totalMatches},
                          {"results", results}});
                return;
            }
            if (name == "ui_search_models") {
                const QStringList kinds{"text_to_image",  "image_to_image",  "text_to_video",
                                        "image_to_video", "video_to_video",  "reference_to_video",
                                        "text_to_speech", "text_to_music",   "audio_to_audio",
                                        "speech_to_text", "text_generation", "embedding"};
                const auto kind = input["kind"].toString();
                if (!kinds.contains(kind)) {
                    fail("Invalid model kind");
                    return;
                }
                const auto liveHost = host_.lock();
                const auto epoch = account->epoch;
                const auto limit = std::clamp(input["limit"].toInt(20), 1, 50);
                if (liveHost && liveHost->isLocal()) {
                    const auto providers = liveHost->app().services() ? liveHost->app().services()->providers() : nullptr;
                    if (!providers) {
                        fail("Provider service is unavailable");
                        return;
                    }
                    using nodetool::app::ModelKind;
                    ModelKind modelKind = ModelKind::Language;
                    if (kind == "text_to_image" || kind == "image_to_image") { modelKind = ModelKind::Image; }
                    else if (kind == "text_to_video" || kind == "image_to_video" || kind == "video_to_video" || kind == "reference_to_video") { modelKind = ModelKind::Video; }
                    else if (kind == "text_to_speech") { modelKind = ModelKind::Speech; }
                    else if (kind == "text_to_music") { modelKind = ModelKind::Music; }
                    else if (kind == "audio_to_audio") { modelKind = ModelKind::AudioToAudio; }
                    else if (kind == "speech_to_text") { modelKind = ModelKind::Transcription; }
                    else if (kind == "embedding") { modelKind = ModelKind::Embedding; }

                    const auto finishModels = [kind, limit, complete](const QJsonArray &all) {
                        QJsonArray models; // json-boundary: chat tool JSON protocol
                        for (const auto &entry : all) {
                            const auto raw = entry.toObject();
                            QJsonObject model; // json-boundary: chat tool JSON protocol
                            for (const auto &key : {"type", "provider", "repo_id", "path", "downloaded", "description"}) {
                                model[key] = raw.contains(key) ? raw[key] : QJsonValue(QJsonValue::Null); // json-boundary: chat tool JSON protocol
                            }
                            model["id"] = raw["id"].toString(raw["repo_id"].toString(raw["name"].toString()));
                            model["name"] = raw["name"].toString(raw["id"].toString(raw["repo_id"].toString()));
                            models.append(model);
                            if (models.size() >= limit) { break; }
                        }
                        complete(QJsonObject{{"ok", true}, // json-boundary: chat tool JSON protocol
                                             {"kind", kind},
                                             {"count", models.size()},
                                             {"models", models},
                                             {"usage", "Pass the chosen entry directly as the node's "
                                                       "`model` property: ui_update_node_data({ node_id, "
                                                       "data: { properties: { model: <entry> } } })"}});
                    };

                    account->tasks.add(providers->listProviders().then(
                        account->receiver, [account, epoch, providers, kind, modelKind, finishModels, fail](nodetool::Result<std::vector<nodetool::app::ProviderInfo>> listed) {
                            if (account->epoch != epoch) { return; }
                            if (!listed) {
                                fail("Could not enumerate models");
                                return;
                            }
                            std::vector<std::string> ids;
                            const std::string kindStd = kind.toStdString();
                            for (const auto &p : listed.value()) {
                                const bool hasCap = p.capabilities.empty() ||
                                                    std::find(p.capabilities.begin(), p.capabilities.end(), kindStd) != p.capabilities.end();
                                if (hasCap) { ids.push_back(p.id); }
                            }
                            if (ids.empty()) {
                                finishModels(QJsonArray{});
                                return;
                            }
                            struct Collector {
                                int remaining = 0;
                                QJsonArray collected;
                            };
                            auto collector = std::make_shared<Collector>();
                            collector->remaining = static_cast<int>(ids.size());
                            for (const auto &pid : ids) {
                                nodetool::app::ModelQuery mq;
                                mq.kind = modelKind;
                                mq.provider = pid;
                                account->tasks.add(providers->listModels(std::move(mq)).then(
                                    account->receiver, [account, epoch, collector, finishModels](nodetool::Result<std::vector<nodetool::app::ModelInfo>> result) {
                                        if (account->epoch != epoch) { return; }
                                        if (result) {
                                            for (const auto &m : result.value()) {
                                                if (!m.entry.isEmpty()) {
                                                    collector->collected.append(m.entry);
                                                } else {
                                                    collector->collected.append(QJsonObject{{"id", QString::fromStdString(m.id)},
                                                                                            {"name", QString::fromStdString(m.name)},
                                                                                            {"provider", QString::fromStdString(m.provider)}}); // json-boundary: chat tool JSON protocol
                                                }
                                            }
                                        }
                                        if (--collector->remaining == 0) { finishModels(collector->collected); }
                                    }));
                            }
                        }));
                    return;
                }
                const auto trpc = node_editor::trpcCall(liveHost);
                if (!trpc) {
                    fail("Connect to a server to search models");
                    return;
                }
                account->tasks.add(trpc("models.availableForKind", QJsonObject{{"kind", kind}}, false)
                    .then(account->receiver, [account, epoch, kind, limit, complete, fail](nodetool::Result<QJsonValue> response) { // json-boundary: tRPC wire value
                        if (account->epoch != epoch) {
                            return;
                        }
                        if (!response || !response.value().isArray()) {
                            fail("Could not enumerate models");
                            return;
                        }
                        QJsonArray models; // json-boundary: chat tool JSON protocol
                        for (const auto &entry : response.value().toArray()) {
                            const auto raw = entry.toObject();
                            QJsonObject model; // json-boundary: chat tool JSON protocol
                            for (const auto &key :
                                 {"type", "provider", "repo_id", "path", "downloaded", "description"}) {
                                model[key] = raw.contains(key) ? raw[key] : QJsonValue(QJsonValue::Null); // json-boundary: chat tool JSON protocol
                            }
                            model["id"] = raw["id"].toString(raw["repo_id"].toString(raw["name"].toString()));
                            model["name"] =
                                raw["name"].toString(raw["id"].toString(raw["repo_id"].toString()));
                            models.append(model);
                            if (models.size() >= limit) {
                                break;
                            }
                        }
                        complete(QJsonObject{{"ok", true}, // json-boundary: chat tool JSON protocol
                                             {"kind", kind},
                                             {"count", models.size()},
                                             {"models", models},
                                             {"usage", "Pass the chosen entry directly as the node's "
                                                       "`model` property: ui_update_node_data({ node_id, "
                                                       "data: { properties: { model: <entry> } } })"}});
                    }));
                return;
            }
            if (target->readOnly()) {
                fail(target->readOnlyReason());
                return;
            }
            if (input.contains("based_on_revision") &&
                input["based_on_revision"] != documentRevision(document)) {
                fail("document_revision_conflict: The editor graph changed since your read. Read "
                     "ui_get_graph again and retry.");
                return;
            }
            if (name == "ui_undo") {
                if (input["based_on_revision"] != documentRevision(document)) {
                    fail("document_revision_conflict: The graph changed after your last edit, so nothing was "
                         "undone. Read ui_get_graph and change the graph with the edit tools instead.");
                    return;
                }
                const auto undone = std::min(std::clamp(input["steps"].toInt(1), 1, 20),
                                             document.undoDepth());
                if (undone == 0) {
                    fail("There is no edit to undo.");
                    return;
                }
                for (int step = 0; step < undone; ++step) {
                    document.undo();
                }
                complete({{"ok", true}, {"undone", undone}, {"document_revision", documentRevision(document)}});
                return;
            }
            if (name == "ui_run_workflow") {
                if (input.contains("params") && !input["params"].isObject()) {
                    fail("Invalid input: params");
                    return;
                }
                const auto snap = document.typedSnapshot();
                const auto job = target->session_.runTyped(snap, input["params"].toObject());
                if (job.isEmpty()) {
                    fail("Workflow run was not submitted. Connect and reconcile pending runs before "
                         "retrying.");
                    return;
                }
                if (!input["wait"].toBool()) {
                    complete({{"ok", true}, {"workflow_id", snap.id}, {"job_id", job}});
                    return;
                }
                const auto seconds = input["timeout_seconds"].toInt(300);
                // Owned by the target editor through its Qt parent. It ends the wait,
                // and closing the tab destroys it with its connections and timer.
                auto *waiter = new QObject(target); // NOLINT(cppcoreguidelines-owning-memory): parented to target
                const QPointer<EditorWindow> editor(target);
                const auto finish = [editor, waiter, job, complete](const QString &status, const QString &error) {
                    if (!editor || waiter->property("done").toBool()) {
                        return;
                    }
                    waiter->setProperty("done", true);
                    complete(runReport(editor->document_, editor->runtime_, job, status, error));
                    waiter->deleteLater();
                };
                connect(&target->session_, &node_editor::WorkflowSession::runEvent, waiter,
                        [waiter, job, finish](const QString &id, const QJsonObject &event) { // json-boundary: runEvent wire signal
                    const auto status = event["status"].toString();
                    if (id != job || event["type"] != "job_update" || !node_editor::isTerminalRunStatus(status)) {
                        return;
                    }
                    const auto error = event["error"].toString();
                    const auto reported = status == "failed" ? QStringLiteral("error") : status;
                    // Node errors of a failed job can land after its terminal frame.
                    QTimer::singleShot(0, waiter, [finish, reported, error] { finish(reported, error); });
                });
                QTimer::singleShot(std::clamp(seconds, 1, 1800) * 1000, waiter,
                                   [finish] { finish(QStringLiteral("running"), QString()); });
                return;
            }
            // One graph edit: validates `input` for tool `name`, applies one document
            // command, and returns the tool result or the error to report.
            struct Mutation {
                QJsonObject result; // json-boundary: chat tool JSON protocol
                QString error;
            };
            const auto mutateOn = [&](node_editor::WorkflowDocument &targetDoc, QJsonArray *collectedCommands,
                                      const QString &name, const QJsonObject &input) -> Mutation { // json-boundary: chat tool JSON protocol
                QJsonObject command; // json-boundary: document command dispatch
                QJsonObject result{{"ok", true}}; // json-boundary: chat tool JSON protocol
                const auto id = input["node_id"].toString();
                if (name == "ui_add_node") {
                    const auto *meta = metaPtr(input["type"].toString());
                    if (!meta) {
                        return Mutation{{}, "Node type not found: " + input["type"].toString() +
                             ". Use ui_search_nodes to find the correct type."};
                    }
                    if (input.contains("properties") && !input["properties"].isObject()) {
                        return Mutation{{}, "Invalid input: properties"};
                    }
                    auto position = input["position"].toObject();
                    if (input["position"].isObject() &&
                        (!position["x"].isDouble() || !position["y"].isDouble() ||
                         !std::isfinite(position["x"].toDouble()) || !std::isfinite(position["y"].toDouble()))) {
                        return Mutation{{}, "Invalid input: position"};
                    }
                    if (input["position"].isString()) {
                        const auto text = input["position"].toString();
                        position = QJsonDocument::fromJson(text.toUtf8()).object(); // json-boundary: chat tool stringified JSON position decode
                        if (position.isEmpty()) {
                            auto match = QRegularExpression("(-?\\d+(?:\\.\\d+)?)[^\\d-]+(-?\\d+(?:\\.\\d+)?)")
                                             .match(text);
                            if (match.hasMatch()) {
                                position = {{"x", match.captured(1).toDouble()},
                                            {"y", match.captured(2).toDouble()}};
                            }
                        }
                    }
                    if (!position["x"].isDouble() || !position["y"].isDouble()) {
                        const auto count = targetDoc.nodeCount();
                        position = {{"x", 120 + (count % 6) * 240}, {"y", 120 + (count / 6) * 160}};
                    }
                    QJsonArray warnings; // json-boundary: chat tool JSON protocol
                    const auto provided = input["properties"].toObject();
                    if (meta->properties.has_value()) {
                        for (const auto &property : *meta->properties) {
                            const auto &key = property.name;
                            if (provided.contains(key) && !valueMatchesTyped(provided[key], property.type)) {
                                return Mutation{{}, "Value for property " + key + " does not match type " +
                                     property.type.type};
                            }
                            const auto hasDefault = property.default_.has_value();
                            const bool emptyDefault = !hasDefault || property.default_->isNull() || property.default_->isUndefined()
                                || (*property.default_ == "")
                                || (property.default_->isObject() && property.default_->toObject().isEmpty());
                            if (property.required.value_or(false) && !provided.contains(key) && emptyDefault) {
                                warnings.append("Required property '" + key +
                                                "' is not set. Use ui_update_node_data to set it.");
                            }
                        }
                    }
                    if (!warnings.isEmpty()) {
                        result["warnings"] = warnings;
                    }
                    NodeCreationOptions options;
                    options.id = input["id"].toString();
                    auto node = createNativeNodeTyped(*meta, {position["x"].toDouble(), position["y"].toDouble()}, {},
                                                      input["properties"].toObject(), options);
                    node = node_editor::withInferredCodePorts(node);
                    command = {{"op", "addNode"}, {"node", node.toJson()}};
                } else if (name == "ui_connect_nodes") {
                    const auto source = targetDoc.typedNode(input["source_node_id"].toString());
                    const auto targetNode = targetDoc.typedNode(input["target_node_id"].toString());
                    if (!source || !targetNode) {
                        return Mutation{{}, "Connection endpoint not found"};
                    }
                    const auto sourceHandle = input["source_handle"].toString();
                    const auto targetHandle = input["target_handle"].toString();
                    const auto sourceType =
                        handleTypeTyped(*source, metaPtr(source->type), sourceHandle, true);
                    const auto *targetMeta = metaPtr(targetNode->type);
                    const auto targetType = handleTypeTyped(*targetNode, targetMeta, targetHandle, false);
                    if (!sourceType) {
                        return Mutation{{}, "Source handle '" + sourceHandle + "' not found"};
                    }
                    QJsonArray commands; // json-boundary: document command batch
                    if (!targetType) {
                        const auto &type = targetNode->type;
                        const bool hasDynOut = targetNode->dynamic_outputs().has_value()
                            && targetNode->dynamic_outputs()->find(targetHandle) != targetNode->dynamic_outputs()->end();
                        if (!targetMeta || !targetMeta->supports_dynamic_inputs.value_or(false) || targetHandle.trimmed().isEmpty() ||
                            type == QLatin1String("nodetool.code.Code") || schemaOnlyInputs(type) || hasDynOut) {
                            return Mutation{{}, "Target handle '" + targetHandle + "' not found"};
                        }
                        commands.append(QJsonObject{{"op", "addDynamicInput"}, // json-boundary: document command batch
                                                    {"id", targetNode->id},
                                                    {"name", targetHandle},
                                                    {"type", sourceType->toJson()}});
                        result["declared_input"] = targetHandle;
                    }
                    for (const auto &box : targetDoc.typedEdges()) {
                        const auto &edge = box.get();
                        if (edge.source == source->id && edge.target == targetNode->id &&
                            edge.sourceHandle == sourceHandle && edge.targetHandle == targetHandle) {
                            return Mutation{{{"ok", true}, {"edge_id", edge.idOr()}, {"note", "edge already exists"}}, {}};
                        }
                    }
                    const auto edgeId = QUuid::createUuid().toString(QUuid::Id128);
                    commands.append(QJsonObject{{"op", "addEdge"}, // json-boundary: document command batch
                                                {"edge", QJsonObject{{"id", edgeId}, // json-boundary: document command batch
                                                                     {"source", source->id},
                                                                     {"target", targetNode->id},
                                                                     {"sourceHandle", sourceHandle},
                                                                     {"targetHandle", targetHandle}}}});
                    command = {{"op", "batch"}, {"commands", commands}};
                    result["edge_id"] = edgeId;
                } else if (name == "ui_move_node") {
                    const auto position = input["position"].toObject();
                    if (!position["x"].isDouble() || !position["y"].isDouble()) {
                        return Mutation{{}, "Invalid input: position"};
                    }
                    command = {
                        {"op", "moveNodes"}, {"space", "absolute"}, {"positions", QJsonObject{{id, position}}}}; // json-boundary: document command payload
                    result["position"] = position;
                } else if (name == "ui_set_node_title") {
                    command = {
                        {"op", "patchChatData"}, {"id", id}, {"data", QJsonObject{{"title", input["title"]}}}}; // json-boundary: document command payload
                    result["title"] = input["title"];
                } else if (name == "ui_delete_node") {
                    command = {{"op", "removeNodes"}, {"ids", QJsonArray{id}}}; // json-boundary: document command payload
                } else if (name == "ui_delete_edge") {
                    command = {{"op", "removeEdge"}, {"id", input["edge_id"]}};
                    result["edge_id"] = input["edge_id"];
                } else if (name == "ui_update_node_data") {
                    const auto properties = input["data"].toObject()["properties"].toObject();
                    const auto existing = targetDoc.typedNode(id);
                    const auto *meta = existing ? metaPtr(existing->type) : nullptr;
                    const QSet<QString> models{"language_model", "image_model",     "tts_model",
                                               "asr_model",      "embedding_model", "video_model"};
                    if (meta && meta->properties.has_value()) {
                        for (const auto &property : *meta->properties) {
                            const auto &field = property.name;
                            const auto &type = property.type.type;
                            if (models.contains(type) && properties[field].isString()) {
                                return Mutation{{}, "Property '" + field + "' is a " + type +
                                     " object, not a string. Pass the full object from ui_search_models."};
                            }
                        }
                    }
                    command = {{"op", "patchChatData"}, {"id", id}, {"data", input["data"]}};
                }
                if (!id.isEmpty()) {
                    result["node_id"] = id;
                }
                const auto edited = targetDoc.applyCommand(command, name);
                if (!edited) {
                    return Mutation{{}, edited.error};
                }
                if (collectedCommands) {
                    if (command.value(QLatin1String("op")).toString() == QLatin1String("batch")) {
                        for (const auto &sub : command.value(QLatin1String("commands")).toArray()) {
                            collectedCommands->append(sub);
                        }
                    } else {
                        collectedCommands->append(command);
                    }
                }
                return Mutation{result, {}};
            };
            const auto mutate = [&](const QString &name, const QJsonObject &input) -> Mutation { // json-boundary: chat tool JSON protocol
                return mutateOn(document, nullptr, name, input);
            };
            if (name == "ui_apply_graph_patch") {
                QJsonArray applied; // json-boundary: chat tool JSON protocol
                QString failure;
                const auto asObject = [](const QJsonValue &value) { return value.toObject(); }; // json-boundary: chat tool JSON protocol
                if (document.isLiveMode()) {
                    // Stage and validate the entire patch against a temporary non-live
                    // document before submitting one atomic live batch (CPP-75).
                    node_editor::WorkflowDocument staging;
                    staging.setTypedNodeMetadata(document.typedMetadata());
                    const auto loaded = staging.loadTyped(document.typedSnapshot());
                    if (!loaded) {
                        fail(loaded.error + " No change was applied.");
                        return;
                    }
                    QJsonArray batchCommands; // json-boundary: live batch payload
                    const auto runStaged = [&](const char *key, const QString &tool, const auto &toInput) {
                        if (!failure.isEmpty()) { return; }
                        const auto entries = input[QLatin1String(key)].toArray();
                        for (qsizetype index = 0; index < entries.size() && failure.isEmpty(); ++index) {
                            const auto edit = mutateOn(staging, &batchCommands, tool, toInput(entries[index]));
                            if (!edit.error.isEmpty()) {
                                failure = QStringLiteral("%1[%2]: %3").arg(QLatin1String(key)).arg(index).arg(edit.error);
                                return;
                            }
                            auto entry = edit.result;
                            entry.remove("ok");
                            entry["op"] = QLatin1String(key);
                            applied.append(entry);
                        }
                    };
                    runStaged("delete_edge_ids", "ui_delete_edge",
                              [](const QJsonValue &value) { return QJsonObject{{"edge_id", value}}; }); // json-boundary: chat tool JSON protocol
                    runStaged("delete_node_ids", "ui_delete_node",
                              [](const QJsonValue &value) { return QJsonObject{{"node_id", value}}; }); // json-boundary: chat tool JSON protocol
                    runStaged("add_nodes", "ui_add_node", asObject);
                    runStaged("update_nodes", "ui_update_node_data", asObject);
                    runStaged("move_nodes", "ui_move_node", asObject);
                    runStaged("add_edges", "ui_connect_nodes", asObject);
                    if (!failure.isEmpty()) {
                        fail(failure + " No change was applied.");
                        return;
                    }
                    if (!batchCommands.isEmpty()) {
                        const auto committed = document.applyCommand(
                            QJsonObject{{"op", "batch"}, {"commands", batchCommands}}, // json-boundary: atomic live batch
                            QStringLiteral("Agent graph patch"));
                        if (!committed) {
                            fail(committed.error + " No change was applied.");
                            return;
                        }
                    }
                    complete({{"ok", true},
                              {"applied", applied},
                              {"source", "editor"},
                              {"document_revision", documentRevision(document)}});
                    return;
                }
                // One undo step for the whole patch. A failed operation undoes the
                // operations before it, so the patch applies whole or not at all.
                const auto undoIndex = document.undoStack()->index();
                document.undoStack()->beginMacro(QStringLiteral("Agent graph patch"));
                const auto run = [&](const char *key, const QString &tool, const auto &toInput) {
                    if (!failure.isEmpty()) {
                        return;
                    }
                    const auto entries = input[QLatin1String(key)].toArray();
                    for (qsizetype index = 0; index < entries.size() && failure.isEmpty(); ++index) {
                        const auto edit = mutate(tool, toInput(entries[index]));
                        if (!edit.error.isEmpty()) {
                            failure = QStringLiteral("%1[%2]: %3").arg(QLatin1String(key)).arg(index).arg(edit.error);
                            return;
                        }
                        auto entry = edit.result;
                        entry.remove("ok");
                        entry["op"] = QLatin1String(key);
                        applied.append(entry);
                    }
                };
                run("delete_edge_ids", "ui_delete_edge",
                    [](const QJsonValue &value) { return QJsonObject{{"edge_id", value}}; }); // json-boundary: chat tool JSON protocol
                run("delete_node_ids", "ui_delete_node",
                    [](const QJsonValue &value) { return QJsonObject{{"node_id", value}}; }); // json-boundary: chat tool JSON protocol
                run("add_nodes", "ui_add_node", asObject);
                run("update_nodes", "ui_update_node_data", asObject);
                run("move_nodes", "ui_move_node", asObject);
                run("add_edges", "ui_connect_nodes", asObject);
                document.undoStack()->endMacro();
                if (!failure.isEmpty()) {
                    if (document.undoStack()->index() > undoIndex) {
                        document.undo();
                    }
                    fail(failure + " No change was applied.");
                    return;
                }
                complete({{"ok", true},
                          {"applied", applied},
                          {"source", "editor"},
                          {"document_revision", documentRevision(document)}});
                return;
            }
            const auto edit = mutate(name, input);
            if (!edit.error.isEmpty()) {
                fail(edit.error);
                return;
            }
            auto result = edit.result;
            result["source"] = "editor";
            result["document_revision"] = documentRevision(document);
            complete(result);
}
} // namespace nodetool
