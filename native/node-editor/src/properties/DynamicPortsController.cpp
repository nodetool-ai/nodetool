#include "DynamicPortsController.h"
#include "document/ConnectionTypes.h"
#include <QSet>
#include <map>

namespace nodetool::node_editor {
namespace {
QString typeKey(const schema::PropertyTypeMetadata& type) {
    if (type.type == QLatin1String("list") && type.type_args.has_value()
        && type.type_args->size() == 1 && type.type_args->front().get()) {
        return QStringLiteral("list[") + type.type_args->front().get()->type + QStringLiteral("]");
    }
    return type.type;
}

schema::PropertyTypeMetadata makeSimpleType(const QString& name) {
    schema::PropertyTypeMetadata meta;
    meta.omittedFields_.set();
    meta = meta.withType(name);
    meta.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
    meta.optional = false;
    return meta;
}

schema::PropertyTypeMetadata makeListType(const QString& elemName) {
    schema::PropertyTypeMetadata elem;
    elem.omittedFields_.set();
    elem = elem.withType(elemName);
    schema::PropertyTypeMetadata meta;
    meta.omittedFields_.set();
    meta = meta.withType(QStringLiteral("list"));
    meta.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{
        schema::Indirect<schema::PropertyTypeMetadata>{std::move(elem)}};
    meta.optional = false;
    return meta;
}

QVariantMap option(const schema::PropertyTypeMetadata& type) {
    const auto key = typeKey(type);
    return {{QStringLiteral("label"), key},
            {QStringLiteral("value"), key},
            {QStringLiteral("metadata"), type.toJson().toVariantMap()}};
}
} // namespace

DynamicPortsController::DynamicPortsController(WorkflowDocument* document, QObject* parent)
    : QObject(parent), document_(document) {
    if (document) {
        connect(document, &WorkflowDocument::changed, this, &DynamicPortsController::changed);
        connect(document, &QObject::destroyed, this, &DynamicPortsController::changed);
    }
}

void DynamicPortsController::setTypedNodeMetadata(QHash<QString, schema::NodeMetadata> metadata) {
    metadata_ = std::move(metadata);
    emit changed();
}

void DynamicPortsController::setNodeMetadata(const QJsonArray& metadata) { // json-boundary: legacy JSON facade
    metadata_.clear();
    for (const auto& value : metadata) {
        const auto entry = schema::NodeMetadata::fromJson(value.toObject());
        if (!entry.node_type.isEmpty()) { metadata_.insert(entry.node_type, entry); }
    }
    emit changed();
}

void DynamicPortsController::setSelectedNode(const QString& id) {
    if (id == selectedNode_) { return; }
    selectedNode_ = id;
    error_.clear();
    emit changed();
}

const schema::NodeMetadata* DynamicPortsController::definition() const {
    if (!document_) { return nullptr; }
    const auto* node = document_->typedNode(selectedNode_);
    if (!node) { return nullptr; }
    const auto found = metadata_.constFind(node->type);
    return found == metadata_.cend() ? nullptr : &(*found);
}

bool DynamicPortsController::supportsInputs() const {
    const auto* def = definition();
    return def && def->supports_dynamic_inputsOr(false);
}

bool DynamicPortsController::supportsOutputs() const {
    const auto* def = definition();
    return def && def->supports_dynamic_outputsOr(false);
}

bool DynamicPortsController::readOnly() const {
    return !document_ || document_->isReadOnly() || document_->typedNode(selectedNode_) == nullptr;
}

QVariantList DynamicPortsController::rows(bool output) const {
    QVariantList result;
    if (!document_) { return result; }
    const auto* node = document_->typedNode(selectedNode_);
    if (!node) { return result; }
    std::map<QString, schema::PropertyTypeMetadata> ports;
    if (output) {
        if (const auto& dynOut = node->dynamic_outputs(); dynOut.has_value()) {
            for (const auto& [k, v] : *dynOut) { ports.emplace(k, v); }
        }
    } else {
        if (const auto& dynIn = node->dynamic_inputs(); dynIn.has_value()) {
            for (const auto& [k, v] : *dynIn) { ports.emplace(k, normalizedDynamicPortTypeTyped(v)); }
        }
        if (const auto& values = node->dynamic_properties(); values.has_value() && values->isObject()) {
            const auto obj = values->toObject();
            for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
                if (!ports.contains(it.key())) {
                    schema::PropertyTypeMetadata anyType;
                    anyType.omittedFields_.set();
                    ports.emplace(it.key(), anyType.withType(QStringLiteral("any")));
                }
            }
        }
    }
    QSet<QString> connected;
    for (const auto& box : document_->typedEdges()) {
        const auto& edge = box.get();
        if ((output ? edge.source : edge.target) == selectedNode_) {
            connected.insert(output ? edge.sourceHandle : edge.targetHandle);
        }
    }
    // The web offers the type chip only on an unconnected input of a node whose
    // inputs the user owns (PropertyInput.tsx:530-535, dynamicSlotTypes.ts:88-111).
    const auto data = node->data.has_value() ? node->data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
    const bool schemaDriven = node->type.startsWith(QLatin1String("fal."))
        || node->type.startsWith(QLatin1String("kie."))
        || node->type.startsWith(QLatin1String("replicate."))
        || node->type.startsWith(QLatin1String("comfy."))
        || node->type == QLatin1String("nodetool.workflows.workflow_node.Workflow")
        || node->type == QLatin1String("nodetool.workflows.subgraph.Subgraph")
        || data.contains(QLatin1String("endpoint_id")) || data.contains(QLatin1String("model_id"));
    for (const auto& [name, declared] : ports) {
        const auto& type = declared.type;
        const auto key = typeKey(declared);
        const bool isConnected = connected.contains(name);
        result.append(QVariantMap{{QStringLiteral("name"), name},
                                  {QStringLiteral("type"), type.isEmpty() ? QStringLiteral("any") : type},
                                  {QStringLiteral("typeKey"), key.isEmpty() ? QStringLiteral("any") : key},
                                  {QStringLiteral("connected"), isConnected},
                                  {QStringLiteral("retypable"), !output && !isConnected && !schemaDriven}});
    }
    return result;
}

bool DynamicPortsController::apply(QJsonObject command) { // json-boundary: document command boundary
    if (readOnly()) { error_ = QStringLiteral("Select an editable node"); emit changed(); return false; }
    command.insert(QStringLiteral("id"), selectedNode_);
    const auto result = document_->applyCommand(command);
    error_ = result.error;
    emit changed();
    return result.ok;
}

QVariantList DynamicPortsController::outputTypes() const {
    QVariantList result;
    for (const auto& name : {QStringLiteral("bool"), QStringLiteral("int"), QStringLiteral("float"), QStringLiteral("str")}) {
        result.append(option(makeSimpleType(name)));
    }
    return result;
}

QVariantList DynamicPortsController::inputTypes() const {
    QVariantList result;
    const auto* def = definition();
    if (def && def->allowed_dynamic_slot_types.has_value() && !def->allowed_dynamic_slot_types->empty()) {
        for (const auto& type : *def->allowed_dynamic_slot_types) {
            result.append(option(type));
        }
        return result;
    }
    const QStringList base{QStringLiteral("any"), QStringLiteral("str"), QStringLiteral("int"), QStringLiteral("float"),
                           QStringLiteral("bool"), QStringLiteral("image"), QStringLiteral("audio"), QStringLiteral("video"),
                           QStringLiteral("document"), QStringLiteral("dataframe")};
    for (const auto& name : base) { result.append(option(makeSimpleType(name))); }
    for (const auto& name : base) {
        if (name != QLatin1String("any")) { result.append(option(makeListType(name))); }
    }
    return result;
}

bool DynamicPortsController::addPort(bool output, const QString& name, const QString& type) {
    QJsonObject command{{QStringLiteral("op"), output ? QStringLiteral("addDynamicOutput") : QStringLiteral("addDynamicInput")}, // json-boundary: document command payload
                        {QStringLiteral("name"), name.trimmed()}};
    bool found = !output && type.isEmpty();
    for (const auto& entry : output ? outputTypes() : inputTypes()) {
        const auto row = entry.toMap();
        if (row.value(QStringLiteral("value")).toString() == type) {
            command.insert(QStringLiteral("type"), QJsonObject::fromVariantMap(row.value(QStringLiteral("metadata")).toMap())); // json-boundary: document command payload
            found = true;
            break;
        }
    }
    if (!found) { error_ = QStringLiteral("Choose a supported port type"); emit changed(); return false; }
    return apply(command);
}

bool DynamicPortsController::renamePort(bool output, const QString& name, const QString& newName) {
    return apply({{QStringLiteral("op"), output ? QStringLiteral("renameDynamicOutput") : QStringLiteral("renameDynamicInput")},
                  {QStringLiteral("name"), name}, {QStringLiteral("newName"), newName.trimmed()}});
}

bool DynamicPortsController::setPortType(const QString& name, const QString& type) {
    for (const auto& entry : inputTypes()) {
        const auto row = entry.toMap();
        if (row.value(QStringLiteral("value")).toString() == type) {
            return apply({{QStringLiteral("op"), QStringLiteral("setDynamicInputType")},
                          {QStringLiteral("name"), name},
                          {QStringLiteral("type"), QJsonObject::fromVariantMap(row.value(QStringLiteral("metadata")).toMap())}}); // json-boundary: document command payload
        }
    }
    error_ = QStringLiteral("Choose a supported port type");
    emit changed();
    return false;
}

bool DynamicPortsController::removePort(bool output, const QString& name) {
    return apply({{QStringLiteral("op"), output ? QStringLiteral("removeDynamicOutput") : QStringLiteral("removeDynamicInput")},
                  {QStringLiteral("name"), name}});
}

void DynamicPortsController::clearError() {
    if (!error_.isEmpty()) { error_.clear(); emit changed(); }
}
}
