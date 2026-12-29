#include "qt-json/QmlJson.h"
#include "properties/CodeInference.h"
#include "WorkflowGraphModel.h"
#include <utility>
#include "CardBodies.h"
#include <QColor>
#include <QBuffer>
#include "CardMedia.h"
#include "CatalogCategories.h"
#include "document/ChildPorts.h"
#include "document/ConnectionTypes.h"
#include "properties/PropertyFields.h"
#include "ModelLabels.h"
#include "ImageSizePresets.h"
#include <QFont>
#include <algorithm>
#include <cmath>
#include <QFontMetricsF>
#include <QJsonArray> // json-boundary: legacy JSON facade and dynamic property payloads
#include <QJsonDocument> // json-boundary: compact JSON formatting for inline JSON/list/dict summaries
#include <QUrl>
#include <QSet>
#include <QUuid>
#include <tuple>
using namespace QtNodes;
namespace nodetool {
namespace schema = node_editor::schema;
WorkflowGraphModel::WorkflowGraphModel(QObject *p) {
  setParent(p);
  runningClock_.start();
  runningTimer_.setSingleShot(true);
  connect(&runningTimer_, &QTimer::timeout, this, &WorkflowGraphModel::settleRunning);
}
NodeId WorkflowGraphModel::newNodeId() { return next_++; }
QString WorkflowGraphModel::resourceId(NodeId id) const {
  const auto found = nodes_.constFind(id);
  return found == nodes_.cend() ? QString{} : found->get().id;
}
namespace {
schema::GraphNodeUiProperties uiOf(const schema::GraphNode &node) {
  if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
    return node.ui_properties->value->get();
  }
  return {};
}
QString parentIdOf(const schema::GraphNode &node) {
  if (node.parent_id.has_value() && node.parent_id->value.has_value()) { return *node.parent_id->value; }
  return node.extras.value(QLatin1String("parent_id")).toString();
}
QString edgeIdOf(const schema::GraphEdge &edge) {
  if (edge.id.has_value() && edge.id->value.has_value()) { return *edge.id->value; }
  return edge.extras.value(QLatin1String("id")).toString();
}
QJsonObject dataOf(const schema::GraphNode &node) { // json-boundary: dynamic node data map
  return node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
}
QJsonObject dynamicPropsOf(const schema::GraphNode &node) { // json-boundary: dynamic node properties map
  return node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic node properties map
}
QString metadataNodeType(const schema::NodeMetadata &metadata) {
  return !metadata.node_type.isEmpty() ? metadata.node_type : metadata.extras.value(QLatin1String("type")).toString();
}
QString propertyTypeName(const schema::Property &property) {
  if (!property.type.type.isEmpty()) { return property.type.type; }
  if (property.type.extras.value(QLatin1String("type")).isString()) {
    return property.type.extras.value(QLatin1String("type")).toString();
  }
  return property.extras.value(QLatin1String("type")).toString();
}
QString outputTypeName(const schema::OutputSlot &slot) {
  if (!slot.type.type.isEmpty()) { return slot.type.type; }
  return slot.extras.value(QLatin1String("type")).toString();
}
bool listContains(const std::optional<std::vector<QString>> &list, const QString &name) {
  if (!list.has_value()) { return false; }
  for (const auto &entry : *list) { if (entry == name) { return true; } }
  return false;
}
bool vectorContains(const std::optional<schema::Nullable<std::vector<QString>>> &list, const QString &name) {
  if (!list.has_value() || !list->value.has_value()) { return false; }
  return std::find(list->value->cbegin(), list->value->cend(), name) != list->value->cend();
}
bool exposedLabeledContains(const schema::GraphNodeUiProperties &ui, const QString &name) {
  return vectorContains(ui.exposed_inputs_labeled, name);
}
bool dynamicInputsContains(const schema::GraphNode &node, const QString &name) {
  const auto &dyn = node.dynamic_inputs();
  return dyn.has_value() && dyn->find(name) != dyn->end();
}
bool dynamicOutputsContains(const schema::GraphNode &node, const QString &name) {
  const auto &dyn = node.dynamic_outputs();
  return dyn.has_value() && dyn->find(name) != dyn->end();
}
bool dynamicInputsEmpty(const schema::GraphNode &node) {
  const auto &dyn = node.dynamic_inputs();
  return !dyn.has_value() || dyn->empty();
}
bool dynamicOutputsEmpty(const schema::GraphNode &node) {
  const auto &dyn = node.dynamic_outputs();
  return !dyn.has_value() || dyn->empty();
}
QPointF localPositionOf(const schema::GraphNode &node) {
  const auto ui = uiOf(node);
  if (ui.position.has_value()) {
    const auto &p = ui.position->get();
    return {p.x, p.y};
  }
  const auto raw = ui.extras.value(QLatin1String("position")).toObject();
  return {raw.value(QLatin1String("x")).toDouble(), raw.value(QLatin1String("y")).toDouble()};
}
// A card shows only the metadata's inline fields as rows, as web NodeContent.tsx
// and resolveInlineFieldNames do. Metadata without inline_fields shows none. Other
// properties stay in the inspector until an edge targets them, which retains
// their canonical endpoint. Body policy separately decides whether to draw it.
// Model properties show a
// model chip instead, as web resolveModelChipNames does.
// The web edits a list or dictionary table on the card only for the constant
// List and Dict nodes (ListProperty.tsx, DictProperty.tsx). StringListProperty
// edits any list of strings, and JSONProperty and RecordTypeProperty edit on
// every card. Other lists and dictionaries show their label alone.
bool inlineStructured(const QVariantMap &field) {
    const auto kind = field["kind"].toString();
    if (kind == "json" || kind == "record_type") { return true; }
    const auto nodeType = field["nodeType"].toString();
    if (kind == "dict") { return nodeType == "nodetool.constant.Dict"; }
    if (kind != "list") { return false; }
    if (nodeType == "nodetool.constant.List") { return true; }
    const auto args = field["dataType"].toMap()["type_args"].toList();
    return args.size() == 1 && args.first().toMap()["type"].toString() == "str";
}
// The document a constant node links, as the web DocumentConstantProperty:
// its `value` is a drop zone that names the document, never a picker.
QString documentConstantKind(const QString &nodeType, const QString &property) {
    static const QHash<QString, QString> kinds{{"nodetool.constant.Workflow", "workflow"}, {"nodetool.constant.Timeline", "timeline"},
        {"nodetool.constant.Script", "script"}, {"nodetool.constant.Storyboard", "storyboard"},
        {"nodetool.constant.Application", "application"}, {"nodetool.constant.JsScript", "jsscript"},
        {"nodetool.constant.Sketch", "sketch"}};
    return property == QLatin1String("value") ? kinds.value(nodeType) : QString{};
}
QString documentKindLabel(const QString &kind) {
    if (kind == "application") { return QObject::tr("app"); }
    if (kind == "jsscript") { return QObject::tr("JS script"); }
    return kind;
}
QString documentKindIcon(const QString &kind) {
    if (kind == "timeline") { return QStringLiteral("movie"); }
    if (kind == "sketch") { return QStringLiteral("brush"); }
    if (kind == "storyboard") { return QStringLiteral("viewCarousel"); }
    if (kind == "workflow") { return QStringLiteral("accountTree"); }
    return QStringLiteral("document");
}
// WorkflowProperty, WorkflowListProperty and CollectionProperty are selects on the card.
bool inlineResource(const QString &kind) { return kind == "workflow" || kind == "workflow_list" || kind == "collection"; }
QString compactJson(const QJsonValue &value) { // json-boundary: dynamic JSON/list/dict property formatting
    if (value.isString()) { return value.toString(); }
    if (value.isObject()) { return QString::fromUtf8(QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact)); } // json-boundary: dynamic JSON/list/dict property formatting
    if (value.isArray()) { return QString::fromUtf8(QJsonDocument(value.toArray()).toJson(QJsonDocument::Compact)); } // json-boundary: dynamic JSON/list/dict property formatting
    return value.isNull() || value.isUndefined() ? QStringLiteral("null") : value.toVariant().toString();
}
// The painted text of an inline structured or resource field. Empty means unset.
QString inlineSummary(const QVariantMap &field) {
    const auto kind = field["kind"].toString();
    const auto converted = nt::qtjson::qmlVariantToJson(field["value"]);
    if (!converted && field["value"].isValid()) { qWarning() << converted.error; }
    const auto &value = converted.value; // json-boundary: dynamic structured property value
    QStringList lines;
    if (kind == "json") { return value.toObject().value("data").toString(); }
    if (kind == "record_type") {
        for (const auto &column : value.toObject().value("columns").toArray()) {
            lines.append(QStringLiteral("%1 (%2)").arg(column.toObject().value("name").toString(), column.toObject().value("data_type").toString()));
        }
        return lines.join('\n');
    }
    if (kind == "workflow" || kind == "collection") {
        const auto reference = value.toObject();
        return reference.value(kind == "collection" ? "name" : reference.contains("name") ? "name" : "id").toString();
    }
    if (kind == "workflow_list") {
        for (const auto &entry : value.toArray()) { lines.append(entry.toObject().value("id").toString()); }
        return lines.join(QStringLiteral(", "));
    }
    if (kind == "dict") {
        const auto object = value.toObject();
        for (auto it = object.begin(); it != object.end(); ++it) { lines.append(it.key() + QStringLiteral(": ") + compactJson(it.value())); }
        return lines.join('\n');
    }
    for (const auto &entry : value.toArray()) { lines.append(compactJson(entry)); }
    // A string list reads as its chips on one line, a constant List as table rows.
    return lines.join(field["nodeType"].toString() == "nodetool.constant.List" ? QStringLiteral("\n") : QStringLiteral(", "));
}
// The data type the web's List and Dict constants start their select on, read
// from the first value as detectTypeFromList and detectTypeFromDict do.
QString constantTableType(const QVariantMap &field) {
    const auto converted = nt::qtjson::qmlVariantToJson(field["value"]);
    if (!converted && field["value"].isValid()) { qWarning() << converted.error; }
    const auto &value = converted.value; // json-boundary: dynamic list/dict constant value
    QJsonValue first; // json-boundary: dynamic list/dict constant value
    if (value.isArray() && !value.toArray().isEmpty()) { first = value.toArray().first(); }
    else if (value.isObject() && !value.toObject().isEmpty()) { first = *value.toObject().begin(); }
    if (!first.isDouble()) { return QStringLiteral("string"); }
    return first.toDouble() == std::trunc(first.toDouble()) ? QStringLiteral("int") : QStringLiteral("float");
}
// The columns and first rows a dataframe card shows where the web draws its
// ColumnsManager and DataTable. The card cannot edit cells.
QString dataframeSummary(const QVariantMap &frame) {
    QStringList lines;
    QStringList names;
    for (const auto &column : frame["columns"].toList()) {
        const auto map = column.toMap();
        names.append(QStringLiteral("%1 (%2)").arg(map["name"].toString(), map["data_type"].toString()));
    }
    if (!names.isEmpty()) { lines.append(names.join(QStringLiteral(" | "))); }
    const auto rows = frame["data"].toList();
    for (int i = 0; i < rows.size() && i < 4; ++i) {
        QStringList cells;
        for (const auto &cell : rows[i].toList()) { cells.append(cell.toString()); }
        lines.append(cells.join(QStringLiteral(" | ")));
    }
    return lines.join('\n');
}
bool cardField(const schema::NodeMetadata &metadata, const schema::GraphNodeUiProperties &ui, const QString &name) {
    return listContains(metadata.inline_fields, name) || exposedLabeledContains(ui, name);
}
QString contentInputLabel(const schema::NodeMetadata &metadata) {
    // getDynamicInputLabel in web/src/components/node_types/contentCardRegistry.ts.
    static const QSet<QString> templates{
        QStringLiteral("nodetool.agents.Agent"), QStringLiteral("nodetool.agents.Summarizer"),
        QStringLiteral("nodetool.agents.Extractor"), QStringLiteral("nodetool.agents.Classifier"),
        QStringLiteral("openai.agents.RealtimeAgent"), QStringLiteral("mistral.text.ChatComplete")};
    if (templates.contains(metadataNodeType(metadata))) { return QObject::tr("Add another variable"); }
    if (!metadata.outputs.has_value() || metadata.outputs->empty()) { return QObject::tr("Add another input"); }
    const schema::OutputSlot *primary = &metadata.outputs->front();
    const auto named = metadata.primary_outputOr();
    for (const auto &entry : *metadata.outputs) {
        if (!named.isEmpty() && entry.name == named) { primary = &entry; break; }
    }
    auto name = outputTypeName(*primary);
    if (name == "list" && primary->type.type_args.has_value() && !primary->type.type_args->empty()
        && primary->type.type_args->front().get() && primary->type.type_args->front().get()->type == "image") {
        name = "image";
    }
    if (name == "image" || name == "image_mask" || name == "mask") { return QObject::tr("Add another image input"); }
    if (name == "video") { return QObject::tr("Add another video input"); }
    if (name == "audio") { return QObject::tr("Add another audio input"); }
    if (name == "str" || name == "text") { return QObject::tr("Add another text input"); }
    return QObject::tr("Add another input");
}
// Position alone moves an item. Every other field can change the card.
bool samePresentation(const schema::GraphNode &before, const schema::GraphNode &after) {
  if (before == after) { return true; }
  auto stripPos = [](schema::GraphNode node) {
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
      auto ui = node.ui_properties->value->get();
      ui.position.reset();
      ui.extras.remove(QLatin1String("position"));
      node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
          schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
    }
    return node;
  };
  return stripPos(before) == stripPos(after);
}
QSet<QString> changedDisplayNodes(const QHash<QString, QString> &before, const QHash<QString, QString> &after, bool keyed) {
  QSet<QString> result;
  const auto node = [keyed](const QString &key) { return keyed ? key.section(QChar(0), 0, 0) : key; };
  for (auto it = before.cbegin(); it != before.cend(); ++it) {
    if (after.value(it.key()) != it.value()) { result.insert(node(it.key())); }
  }
  for (auto it = after.cbegin(); it != after.cend(); ++it) {
    if (!before.contains(it.key())) { result.insert(node(it.key())); }
  }
  return result;
}
} // namespace
void WorkflowGraphModel::invalidateNode(NodeId id) {
  inputs_.remove(id);
  outputs_.remove(id);
  layouts_.remove(id);
}
void WorkflowGraphModel::projectTyped(const schema::WorkflowResponse &snapshot,
                                      const QVector<schema::NodeMetadata> &catalog, bool readOnly) {
  const auto graph = (snapshot.graph.has_value() && snapshot.graph->value.has_value())
      ? snapshot.graph->value->get()
      : schema::Graph{};
  projectTyped(graph, snapshot.id, catalog, readOnly);
}
void WorkflowGraphModel::project(const QJsonObject &snapshot, // json-boundary: legacy JSON projection facade
                                 const QJsonArray &catalog, bool readOnly) { // json-boundary: legacy JSON projection facade
  const bool wrapped = snapshot.contains("graph");
  const auto graph = schema::Graph::fromJson(wrapped ? snapshot["graph"].toObject() : snapshot);
  const auto workflowId = wrapped ? snapshot["id"].toString() : QString{};
  QVector<schema::NodeMetadata> parsedCatalog;
  parsedCatalog.reserve(catalog.size());
  for (const auto &entry : catalog) {
    parsedCatalog.append(schema::NodeMetadata::fromJson(entry.toObject()));
  }
  projectTyped(graph, workflowId, parsedCatalog, readOnly);
}
void WorkflowGraphModel::projectTyped(const schema::Graph &graph, const QString &workflowId,
                                      const QVector<schema::NodeMetadata> &catalog, bool readOnly) {
  emit projectionAboutToChange();
  // Items cache read-only flags, and every card reads the catalog, so a change
  // of either, another workflow, or the first projection rebuilds the scene.
  const bool reset = !projected_ || readOnly != readOnly_ || workflowId != workflowId_ || catalog != catalog_;
  projected_ = true;
  workflowId_ = workflowId;
  readOnly_ = readOnly;
  if (reset) {
    catalogIndex_.clear();
    catalogMap_.clear();
    for (int i = 0; i < catalog.size(); ++i) {
      const auto &entry = catalog[i];
      // The first entry naming a type wins, as the scan it replaces did.
      for (const auto &type : {entry.node_type, entry.extras.value(QLatin1String("type")).toString()}) {
        if (!type.isEmpty() && !catalogIndex_.contains(type)) {
          catalogIndex_.insert(type, i);
          catalogMap_.insert(type, entry);
        }
      }
    }
  }
  catalog_ = catalog;
  const auto &rawNodes = graph.nodes;
  QHash<NodeId, schema::Box<schema::GraphNode>> nodes;
  for (const auto &box : rawNodes) {
    const auto &id = box.get().id;
    if (!ids_.contains(id)) { ids_[id] = newNodeId(); }
    nodes.insert(ids_[id], box);
  }
  const auto &edges = graph.edges;
  QHash<QString, QVector<schema::GraphEdge>> incident;
  for (const auto &box : edges) {
    const auto &e = box.get();
    incident[e.source].append(e);
    if (e.target != e.source) { incident[e.target].append(e); }
  }
  const auto graphVariables = graphVariableNamesTyped(rawNodes);
  const bool variablesChanged = graphVariables != graphVariables_;
  graphVariables_ = graphVariables;
  QHash<QString, int> inputNames;
  for (const auto &box : rawNodes) {
    const auto &node = box.get();
    if (node.type.startsWith(QStringLiteral("nodetool.input."))) {
      ++inputNames[dataOf(node).value(QLatin1String("name")).toString()];
    }
  }
  // Renaming one input can add or clear the warning on every other input.
  const bool inputNamesChanged = inputNames != inputNames_;
  inputNames_ = inputNames;
  if (reset) {
    inputs_.clear();
    outputs_.clear();
    layouts_.clear();
    legacyMediaFit_.clear();
    nodes_ = std::move(nodes);
    edges_ = edges;
    incident_ = std::move(incident);
    deriveProjection(rawNodes);
    cardMedia_.retain(QSet<QString>(ids_.keyBegin(), ids_.keyEnd()));
    emit modelReset();
    emit projectionChanged();
    return;
  }
  QVector<NodeId> removed, created, updated;
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) {
    if (!nodes.contains(it.key())) { removed.append(it.key()); }
  }
  for (auto it = nodes.cbegin(); it != nodes.cend(); ++it) {
    const auto previous = nodes_.constFind(it.key());
    if (previous == nodes_.cend()) { created.append(it.key()); continue; }
    const auto &currentNode = it.value().get();
    const auto &resource = currentNode.id;
    // A renamed Set Variable node changes the cards that offer its name.
    if (!samePresentation(previous->get(), currentNode) || incident_.value(resource) != incident.value(resource)
        || (variablesChanged && readsGraphVariables(cardBodyForTyped(currentNode.type)))
        || (inputNamesChanged && currentNode.type.startsWith(QStringLiteral("nodetool.input.")))) {
      updated.append(it.key());
    }
  }
  // A body showing its source follows a change of the node that feeds it.
  for (const auto id : QVector<NodeId>(updated)) {
    const auto nodeIt = nodes.constFind(id);
    if (nodeIt == nodes.cend()) { continue; }
    for (const auto &edge : incident.value(nodeIt->get().id)) {
      const auto target = ids_.value(edge.target, InvalidNodeId);
      const auto targetIt = nodes.constFind(target);
      if (edge.target != edge.source && targetIt != nodes.cend() && !updated.contains(target)
          && readsBodySources(cardBodyForTyped(targetIt->get().type))) {
        updated.append(target);
      }
    }
  }
  for (const auto id : removed) { invalidateNode(id); }
  for (const auto id : created) { invalidateNode(id); }
  for (const auto id : updated) { invalidateNode(id); }
  const auto previousPositions = positions_;
  const auto previousDisplay = displayTypes_;
  std::unordered_set<ConnectionId> previousConnections;
  for (const auto &entry : edgeByConnection_) { previousConnections.insert(entry.first); }
  nodes_ = std::move(nodes);
  edges_ = edges;
  incident_ = std::move(incident);
  deriveProjection(rawNodes);
  cardMedia_.retain(QSet<QString>(ids_.keyBegin(), ids_.keyEnd()));
  // Reroute and forward wire colors follow types resolved across the graph.
  auto repaint = changedDisplayNodes(previousDisplay.sources, displayTypes_.sources, true);
  repaint.unite(changedDisplayNodes(previousDisplay.rerouteHandles, displayTypes_.rerouteHandles, false));
  QSet<NodeId> changed(updated.cbegin(), updated.cend());
  for (const auto &resource : repaint) {
    const auto id = ids_.value(resource, InvalidNodeId);
    if (nodes_.contains(id) && previousPositions.contains(id)) { changed.insert(id); }
  }
  // Removal runs before creation, so a wire never outlives an end node and a
  // new wire always finds both items.
  for (const auto &connection : previousConnections) {
    if (!edgeByConnection_.contains(connection)) { emit connectionDeleted(connection); }
  }
  for (const auto id : removed) { emit nodeDeleted(id); }
  for (const auto id : created) { emit nodeCreated(id); }
  for (const auto id : changed) { emit nodeUpdated(id); }
  for (auto it = previousPositions.cbegin(); it != previousPositions.cend(); ++it) {
    const auto next = positions_.constFind(it.key());
    if (next != positions_.cend() && *next != it.value()) { emit nodePositionUpdated(it.key()); }
  }
  for (const auto &entry : edgeByConnection_) {
    if (!previousConnections.contains(entry.first)) { emit connectionCreated(entry.first); }
  }
  emit projectionChanged();
}
void WorkflowGraphModel::deriveProjection(const schema::Rows<schema::GraphNode> &rawNodes) {
  stackingOrder_.clear();
  stackingOrder_.reserve(int(rawNodes.size()));
  groupIds_.clear();
  for (size_t i = 0; i < rawNodes.size(); ++i) {
    const auto &node = rawNodes[i].get();
    const auto id = ids_.value(node.id);
    stackingOrder_.insert(id, int(i));
    if (node.type == QLatin1String("nodetool.workflows.base_node.Group") || node.type == QLatin1String("nodetool.workflows.Group")) {
      groupIds_.insert(id);
    }
  }
  adjacency_.clear();
  edgeByConnection_.clear();
  positions_.clear();
  depths_.clear();
  children_.clear();
  QVector<NodeId> pending;
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) {
    const auto parent = ids_.value(parentIdOf(it.value().get()), InvalidNodeId);
    if (nodeExists(parent) && isGroup(parent) && parent != it.key()) {
      children_[parent].append(it.key());
    } else { pending.append(it.key()); }
  }
  for (qsizetype i = 0; i < pending.size(); ++i) {
    const auto id = pending[i];
    const auto nodeIt = nodes_.constFind(id);
    if (nodeIt == nodes_.cend()) { continue; }
    const auto parent = ids_.value(parentIdOf(nodeIt->get()), InvalidNodeId);
    positions_[id] = localPositionOf(nodeIt->get()) + positions_.value(parent);
    depths_[id] = positions_.contains(parent) ? depths_.value(parent) + 1 : 0;
    pending += children_.value(id);
  }
  // Invalid cycles remain visible at their local coordinates, without recursion.
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) {
    if (positions_.contains(it.key())) { continue; }
    positions_[it.key()] = localPositionOf(it.value().get());
  }
  displayTypes_ = resolveForwardDisplayTypes(rawNodes, edges_, catalogMap_);
  for (const auto &box : edges_) {
    const auto &e = box.get();
    const auto source = ids_.value(e.source, InvalidNodeId);
    const auto target = ids_.value(e.target, InvalidNodeId);
    if (!nodeExists(source) || !nodeExists(target)) {
      continue;
    }
    const auto out = typedPorts(source, PortType::Out);
    const auto in = typedPorts(target, PortType::In);
    for (int x = 0; x < out.size(); ++x) {
      for (int y = 0; y < in.size(); ++y) {
        if (out[x].name == e.sourceHandle && in[y].name == e.targetHandle) {
          ConnectionId connection{source, unsigned(x), target, unsigned(y)};
          edgeByConnection_.try_emplace(connection, e);
          adjacency_[source].insert(connection);
          adjacency_[target].insert(connection);
        }
      }
    }
  }
}
const schema::NodeMetadata *WorkflowGraphModel::catalogEntry(const QString &type) const {
  const auto found = catalogIndex_.constFind(type);
  return found == catalogIndex_.cend() ? nullptr : &catalog_[*found];
}
const schema::GraphNode *WorkflowGraphModel::typedNode(NodeId id) const {
  const auto found = nodes_.constFind(id);
  return found == nodes_.cend() ? nullptr : &found->get();
}
const schema::NodeMetadata *WorkflowGraphModel::typedMetadata(NodeId id) const {
  const auto *node = typedNode(id);
  return node ? catalogEntry(node->type) : nullptr;
}
QJsonObject WorkflowGraphModel::metadata(NodeId id) const { // json-boundary: legacy JSON facade
  const auto *meta = typedMetadata(id);
  return meta ? meta->toJson() : QJsonObject{}; // json-boundary: legacy JSON facade
}
QJsonObject WorkflowGraphModel::nodeSnapshot(NodeId id) const { // json-boundary: legacy JSON facade
  const auto *node = typedNode(id);
  return node ? node->toJson() : QJsonObject{}; // json-boundary: legacy JSON facade
}
QJsonArray WorkflowGraphModel::edgeSnapshot() const { // json-boundary: legacy JSON facade
  QJsonArray out; // json-boundary: legacy JSON facade
  for (const auto &box : edges_) { out.append(box.get().toJson()); }
  return out;
}
void WorkflowGraphModel::setRuntimeModel(node_editor::NodeRuntimeModel *runtime) {
  if (runtime_ == runtime) { return; }
  if (runtime_) { disconnect(runtime_, nullptr, this, nullptr); }
  runtime_ = runtime;
  previews_.clear();
  histograms_.clear();
  runningShown_.clear();
  runningSince_.clear();
  runningTimer_.stop();
  if (runtime_) {
    connect(runtime_, &node_editor::NodeRuntimeModel::nodeChanged, this, [this](const QString &id) {
      refreshRuntimeNode(id);
      if (const auto found = ids_.constFind(id); found != ids_.cend() && nodes_.contains(*found)) { emit runtimeNodeChanged(*found); }
    });
    connect(runtime_, &node_editor::NodeRuntimeModel::edgeChanged, this, [this](const QString &edgeId) {
      for (const auto &[connection, edge] : edgeByConnection_) {
        if (edgeIdOf(edge) == edgeId) { emit runtimeEdgeChanged(connection); }
      }
    });
    // Previews stay across a run change. EditorWindow::syncRuntimePreviews
    // replaces or removes each one, so a card keeps its image until the next loads.
    connect(runtime_, &node_editor::NodeRuntimeModel::projectionChanged, this, [this] {
      for (auto it = ids_.cbegin(); it != ids_.cend(); ++it) { refreshRuntimeNode(it.key()); }
      emit runtimeChanged();
    });
  }
  emit runtimeChanged();
}
void WorkflowGraphModel::refreshRuntimeNode(const QString &id) {
  trackRunning(id);
  const auto found = ids_.constFind(id);
  if (found == ids_.cend()) { return; }
  layouts_.remove(*found);
  emit nodeUpdated(*found);
  refreshSourceReaders(id);
}
void WorkflowGraphModel::trackRunning(const QString &id) {
  const auto found = ids_.constFind(id);
  const auto status = found == ids_.cend() ? QString() : runtimeState(*found).status;
  const bool live = status == "running" || status == "loading" || status == "queued";
  if (found == ids_.cend()) { runningShown_.remove(id); }
  if (live == runningShown_.contains(id)) {
    runningSince_.remove(id);
    return;
  }
  // A change back and forth restarts the wait, because the entry above is removed.
  if (!runningSince_.contains(id)) { runningSince_.insert(id, runningClock_.elapsed()); }
  if (!runningTimer_.isActive()) { runningTimer_.start(runningDelayMs); }
}
void WorkflowGraphModel::settleRunning() {
  const auto now = runningClock_.elapsed();
  qint64 next = -1;
  bool changed = false;
  for (auto it = runningSince_.begin(); it != runningSince_.end();) {
    const auto wait = runningDelayMs - (now - it.value());
    if (wait > 0) {
      next = next < 0 ? wait : std::min(next, wait);
      ++it;
      continue;
    }
    const auto id = it.key();
    it = runningSince_.erase(it);
    if (!runningShown_.remove(id)) { runningShown_.insert(id); }
    changed = true;
    if (const auto found = ids_.constFind(id); found != ids_.cend()) { emit nodeUpdated(*found); }
  }
  if (next >= 0) { runningTimer_.start(int(next)); }
  if (changed) { emit runtimeChanged(); }
}
void WorkflowGraphModel::setRuntimePreview(const QString &nodeId, const QImage &image) {
  if (!ids_.contains(nodeId)) { return; }
  if (image.isNull()) { previews_.remove(nodeId); }
  else { previews_[nodeId] = image.scaled(512, 512, Qt::KeepAspectRatio, Qt::SmoothTransformation); }
  // LevelsBody draws the result's histogram, counted once per result.
  histograms_.remove(nodeId);
  const auto graphId = ids_.value(nodeId);
  const auto *node = typedNode(graphId);
  if (!image.isNull() && node && cardBodyForTyped(node->type, typedMetadata(graphId)) == CardBody::Levels) {
    histograms_.insert(nodeId, imageHistogram(previews_.value(nodeId)));
  }
  refreshRuntimeNode(nodeId);
  emit runtimeChanged();
}
double WorkflowGraphModel::mediaRatio(NodeId id) const {
  const auto *node = typedNode(id);
  const auto type = node ? node->type : QString{};
  // A constant Image or Video shows its value: asset metadata first, then the loaded thumbnail.
  if (node && cardMediaFills(type)) {
    const auto value = dataOf(*node).value(QLatin1String("value"));
    auto natural = cardMediaDimensions(value);
    if (!natural.isValid()) {
      const auto locator = value.toObject().toVariantMap();
      natural = cardMedia_.item(resourceId(id), QStringLiteral("value"), 0, cardMediaIdentity(locator)).natural;
    }
    return cardMediaRatio(natural);
  }
  // A result area shows the run result: its ref's size, then the decoded preview.
  if (const auto result = runtimeState(id).result; result.has_value()) {
    if (const auto ratio = cardMediaRatio(cardMediaDimensions(*result)); ratio > 0) { return ratio; }
  }
  const auto preview = previews_.constFind(resourceId(id));
  return preview == previews_.cend() ? 0 : cardMediaRatio(preview->size());
}
void WorkflowGraphModel::markHandSized(NodeId id, QJsonObject &ui) const { // json-boundary: legacy JSON facade
  if (const auto ratio = mediaRatio(id); ratio > 0) { ui["media_fit_ratio"] = cardMediaFitKey(ratio); }
  else { ui.remove("media_fit_ratio"); }
}
void WorkflowGraphModel::markHandSizedTyped(NodeId id, node_editor::schema::GraphNodeUiProperties &ui) const {
  ui.extras.remove(QLatin1String("media_fit_ratio"));
  if (const auto ratio = mediaRatio(id); ratio > 0) {
    ui.media_fit_ratio = node_editor::schema::Nullable<double>{cardMediaFitKey(ratio)};
  } else {
    ui.media_fit_ratio.reset();
  }
}
QString WorkflowGraphModel::parentResourceId(NodeId id) const {
  const auto *node = typedNode(id);
  return node ? parentIdOf(*node) : QString{};
}
node_editor::schema::GraphNodeUiProperties WorkflowGraphModel::typedUiProperties(NodeId id) const {
  const auto *node = typedNode(id);
  return node ? uiOf(*node) : schema::GraphNodeUiProperties{};
}
std::optional<node_editor::schema::GraphEdge> WorkflowGraphModel::typedEdge(ConnectionId id) const {
  if (const auto found = edgeByConnection_.find(id); found != edgeByConnection_.end()) { return found->second; }
  const auto out = typedPorts(id.outNodeId, PortType::Out);
  const auto in = typedPorts(id.inNodeId, PortType::In);
  if (id.outPortIndex >= unsigned(out.size()) || id.inPortIndex >= unsigned(in.size())) {
    return std::nullopt;
  }
  schema::GraphEdge e;
  e.omittedFields_.set();
  e = e.withSource(resourceId(id.outNodeId))
       .withTarget(resourceId(id.inNodeId))
       .withSourceHandle(out[int(id.outPortIndex)].name)
       .withTargetHandle(in[int(id.inPortIndex)].name);
  return e;
}
std::optional<node_editor::schema::GraphEdge> WorkflowGraphModel::typedEdgeRecord(ConnectionId id) const {
  const auto endpoints = typedEdge(id);
  if (!endpoints.has_value()) { return std::nullopt; }
  for (const auto &box : edges_) {
    const auto &candidate = box.get();
    if (candidate.source == endpoints->source && candidate.target == endpoints->target
        && candidate.sourceHandle == endpoints->sourceHandle && candidate.targetHandle == endpoints->targetHandle) {
      return candidate;
    }
  }
  return std::nullopt;
}
QString WorkflowGraphModel::portName(NodeId id, PortType side, PortIndex index) const {
  const auto list = typedPorts(id, side);
  return index < PortIndex(list.size()) ? list[int(index)].name : QString{};
}
node_editor::schema::PropertyTypeMetadata WorkflowGraphModel::portTypeMetadata(NodeId id, PortType side, PortIndex index) const {
  const auto list = typedPorts(id, side);
  return index < PortIndex(list.size()) ? list[int(index)].type : schema::PropertyTypeMetadata{};
}
bool WorkflowGraphModel::portIsCollect(NodeId id, PortType side, PortIndex index) const {
  const auto declared = portTypeMetadata(id, side, index);
  return declared.type == QLatin1String("list") && declared.type_args.has_value()
      && declared.type_args->size() == 1 && declared.type_args->front().get()
      && declared.type_args->front().get()->type != QLatin1String("any");
}
bool WorkflowGraphModel::portIsControl(NodeId id, PortType side, PortIndex index) const {
  return portTypeMetadata(id, side, index).type == QLatin1String("control");
}
bool WorkflowGraphModel::authoredHeightApplies(NodeId id, const schema::GraphNodeUiProperties &ui) const {
  const auto ratio = mediaRatio(id);
  if (ratio <= 0 || ui.heightOr() <= 0) { return true; }
  const auto key = cardMediaFitKey(ratio);
  const bool hasRatio = (ui.media_fit_ratio.has_value() && ui.media_fit_ratio->value.has_value())
      || ui.extras.contains(QLatin1String("media_fit_ratio"));
  if (hasRatio) { return qFuzzyCompare(ui.media_fit_ratioOr(), key); }
  // A saved height without a key keeps the media the document opened with.
  auto seen = legacyMediaFit_.find(id);
  if (seen == legacyMediaFit_.end()) { seen = legacyMediaFit_.insert(id, key); }
  return qFuzzyCompare(*seen, key);
}
QImage WorkflowGraphModel::runtimePreview(NodeId id) const { return previews_.value(resourceId(id)); }
bool WorkflowGraphModel::hasRuntimeOutput(NodeId id) const {
    const auto state = runtimeState(id);
    const auto *node = typedNode(id);
    const auto type = node ? node->type : QString{};
    const auto body = cardBodyForTyped(type, typedMetadata(id));
    // Match the web editor: only Output, Preview, ContentCard, AudioOut and bespoke
    // preview bodies display runtime output on the canvas card. Errors render in
    // NodeLayout::errorBanner below the header rather than the output area.
    if (type.startsWith(QStringLiteral("nodetool.constant."))
        || type.startsWith(QStringLiteral("nodetool.input."))
        || !showsCardOutput(body)) {
        return false;
    }
    if (!state.text.isEmpty() || state.result.has_value()) {
        return true;
    }
    const auto key = resourceId(id);
    return previews_.contains(key) || canvasMediaNodes_.contains(key);
}
QJsonValue WorkflowGraphModel::upstreamImage(const QString &node, const QString &handle) const { // json-boundary: dynamic media ref / runtime output value
  const auto id = ids_.value(node, InvalidNodeId);
  const auto *found = typedNode(id);
  if (!found) { return {}; }
  const auto state = runtimeState(id);
  for (const auto *map : {state.result ? &*state.result : nullptr, state.outputs ? &*state.outputs : nullptr}) {
    if (!map) { continue; }
    QJsonValue value = map->value(handle); // json-boundary: dynamic runtime output value
    if (value.isArray() && !value.toArray().isEmpty()) { value = value.toArray().last(); }
    if (value.isObject()) { return value; }
  }
  if (found->type == QStringLiteral("nodetool.constant.Image") || found->type == QStringLiteral("nodetool.input.ImageInput")) {
    return dataOf(*found).value(QLatin1String("value"));
  }
  return {};
}
void WorkflowGraphModel::refreshSourceReaders(const QString &node) {
  for (const auto &edge : incident_.value(node)) {
    if (edge.source != node) { continue; }
    const auto target = ids_.value(edge.target, InvalidNodeId);
    const auto *targetNode = typedNode(target);
    if (!targetNode || !readsBodySources(cardBodyForTyped(targetNode->type, typedMetadata(target)))) { continue; }
    layouts_.remove(target);
    emit nodeUpdated(target);
  }
}
void WorkflowGraphModel::setCardMedia(const QString &nodeId, const QString &property, int index, const CardMediaItem &item) {
  if (!ids_.contains(nodeId)) { return; }
  cardMedia_.set(nodeId, property, index, item);
  refreshRuntimeNode(nodeId);
}
void WorkflowGraphModel::clearCardMedia() {
  cardMedia_.clear();
  for (auto it = ids_.cbegin(); it != ids_.cend(); ++it) { layouts_.remove(*it); emit nodeUpdated(*it); }
}
void WorkflowGraphModel::setFocusedNode(const QString &resourceId) {
  if (resourceId == focusedNode_) { return; }
  const auto previous = std::exchange(focusedNode_, resourceId);
  focusedHandle_ = {};
  if (!resourceId.isEmpty()) {
    focusHistory_.append(resourceId);
    while (focusHistory_.size() > 20) { focusHistory_.removeFirst(); }
  }
  // The badge sits above the card, so its bounds change with the focus.
  for (auto it = ids_.cbegin(); it != ids_.cend(); ++it) {
    if (it.key() == previous || it.key() == resourceId) {
      layouts_.remove(*it);
      emit nodeUpdated(*it);
    }
  }
}
void WorkflowGraphModel::setFocusedHandle(QtNodes::PortType side, const QString &name) {
  if (focusedHandle_.side == side && focusedHandle_.name == name) { return; }
  focusedHandle_ = name.isEmpty() ? FocusedHandle{} : FocusedHandle{side, name};
  if (const auto node = ids_.value(focusedNode_, QtNodes::InvalidNodeId); node != QtNodes::InvalidNodeId) { emit nodeUpdated(node); }
}
bool WorkflowGraphModel::focusNextHandle(bool backwards) {
  const auto node = ids_.value(focusedNode_, QtNodes::InvalidNodeId);
  if (node == QtNodes::InvalidNodeId) { setFocusedHandle(QtNodes::PortType::None, {}); return false; }
  QVector<FocusedHandle> handles;
  for (const auto side : {QtNodes::PortType::In, QtNodes::PortType::Out}) {
    const auto list = typedPorts(node, side);
    for (qsizetype i = 0; i < list.size(); ++i) {
      if (portVisible(node, side, QtNodes::PortIndex(i))) { handles.append({side, list[i].name}); }
    }
  }
  qsizetype index = -1;
  for (qsizetype i = 0; i < handles.size(); ++i) {
    if (handles[i].side == focusedHandle_.side && handles[i].name == focusedHandle_.name) { index = i; }
  }
  const auto next = index < 0 ? (backwards ? handles.size() - 1 : 0) : index + (backwards ? -1 : 1);
  if (next < 0 || next >= handles.size()) { setFocusedHandle(QtNodes::PortType::None, {}); return false; }
  setFocusedHandle(handles[next].side, handles[next].name);
  return true;
}
bool WorkflowGraphModel::focusBack() {
  if (focusHistory_.size() < 2) { return false; }
  focusHistory_.removeLast();
  const auto target = focusHistory_.takeLast();
  setFocusedNode(target);
  return true;
}
void WorkflowGraphModel::setConfiguredSecrets(const QStringList &keys, bool known, const QStringList &secretKeys) {
  const QSet<QString> configured(keys.cbegin(), keys.cend());
  const QSet<QString> listed(secretKeys.cbegin(), secretKeys.cend());
  if (configured == configuredSecrets_ && known == secretsKnown_ && listed == secretKeys_) { return; }
  configuredSecrets_ = configured;
  secretsKnown_ = known;
  secretKeys_ = listed;
  for (auto it = ids_.cbegin(); it != ids_.cend(); ++it) {
    const auto *meta = typedMetadata(*it);
    if (!meta) { continue; }
    const auto ns = !meta->namespace_.isEmpty() ? meta->namespace_ : metadataNodeType(*meta);
    if (!catalogKeyGate(ns).isEmpty() || (meta->required_settings.has_value() && !meta->required_settings->empty())) {
      layouts_.remove(*it);
      emit nodeUpdated(*it);
    }
  }
}
void WorkflowGraphModel::setValidationIssues(const QVector<node_editor::FieldValidationIssue> &issues) {
  QHash<QString, QVector<node_editor::FieldValidationIssue>> next;
  for (const auto &issue : issues) {
    if (!issue.nodeId.isEmpty()) { next[issue.nodeId].append(issue); }
  }
  if (next == validationIssues_) { return; }
  QSet<QString> affected;
  for (auto it = validationIssues_.cbegin(); it != validationIssues_.cend(); ++it) { affected.insert(it.key()); }
  for (auto it = next.cbegin(); it != next.cend(); ++it) { affected.insert(it.key()); }
  validationIssues_ = std::move(next);
  for (const auto &resId : affected) {
    if (const auto id = ids_.value(resId, InvalidNodeId); id != InvalidNodeId) {
      layouts_.remove(id);
      emit nodeUpdated(id);
    }
  }
}
void WorkflowGraphModel::clearValidationIssues() {
  setValidationIssues({});
}
void WorkflowGraphModel::clearNodeValidationIssue(const QString &nodeId, const QString &property) {
  auto it = validationIssues_.find(nodeId);
  if (it == validationIssues_.end()) { return; }
  if (property.isEmpty()) {
    validationIssues_.erase(it);
  } else {
    auto &list = it.value();
    const auto before = list.size();
    list.removeIf([&property](const node_editor::FieldValidationIssue &issue) {
      return issue.property == property;
    });
    if (list.size() == before) { return; }
    if (list.isEmpty()) { validationIssues_.erase(it); }
  }
  if (const auto id = ids_.value(nodeId, InvalidNodeId); id != InvalidNodeId) {
    layouts_.remove(id);
    emit nodeUpdated(id);
  }
}
void WorkflowGraphModel::setCanvasMediaNodes(const QSet<QString> &nodes) {
  if (canvasMediaNodes_ == nodes) { return; }
  const auto affected = canvasMediaNodes_ | nodes;
  canvasMediaNodes_ = nodes;
  for (const auto &id : affected) { refreshRuntimeNode(id); }
}
void WorkflowGraphModel::setLiveNodes(const QSet<QString> &nodes) {
  if (liveNodes_ == nodes) { return; }
  const auto affected = liveNodes_ | nodes;
  liveNodes_ = nodes;
  for (const auto &id : affected) { refreshRuntimeNode(id); }
}
void WorkflowGraphModel::setLivePlaybackClock(bool playing, double streamSeconds) {
  const double clamped = std::isfinite(streamSeconds) && streamSeconds > 0.0 ? streamSeconds : 0.0;
  if (livePlaying_ == playing && qFuzzyCompare(liveStreamSeconds_ + 1.0, clamped + 1.0)) { return; }
  livePlaying_ = playing;
  liveStreamSeconds_ = clamped;
  emit liveClockChanged();
}
void WorkflowGraphModel::setLiveWireValues(const QHash<QPair<QString, QString>, LiveEdgeValue> &values) {
  if (liveWireValues_ == values) { return; }
  liveWireValues_ = values;
  emit liveWireValuesChanged();
}
void WorkflowGraphModel::clearLiveWireValues() {
  if (liveWireValues_.isEmpty()) { return; }
  liveWireValues_.clear();
  emit liveWireValuesChanged();
}
std::optional<WorkflowGraphModel::LiveEdgeValue> WorkflowGraphModel::liveEdgeValue(ConnectionId id) const {
  if (liveWireValues_.isEmpty() || id.outNodeId == InvalidNodeId) { return std::nullopt; }
  const QString srcNode = resourceId(id.outNodeId);
  if (srcNode.isEmpty()) { return std::nullopt; }
  const QString srcHandle = portName(id.outNodeId, PortType::Out, id.outPortIndex);
  if (const auto it = liveWireValues_.constFind({srcNode, srcHandle}); it != liveWireValues_.constEnd()) {
    return it.value();
  }
  return std::nullopt;
}
QString WorkflowGraphModel::edgeSourceHandle(ConnectionId id) const {
  if (id.outNodeId == InvalidNodeId) { return {}; }
  return portName(id.outNodeId, PortType::Out, id.outPortIndex);
}
QString WorkflowGraphModel::edgeTargetHandle(ConnectionId id) const {
  if (id.inNodeId == InvalidNodeId) { return {}; }
  return portName(id.inNodeId, PortType::In, id.inPortIndex);
}
QRectF WorkflowGraphModel::canvasPlaybackRect(NodeId id) const {
  if (!canvasMediaNodes_.contains(resourceId(id)) || collapsed(id)) { return {}; }
  const auto &card = layout(id);
  // A card that lays out a result area plays its media there, at full size.
  if (!card.resultRect.isEmpty()) {
    return card.resultRect;
  }
  const auto size = card.size;
  constexpr auto inset = node_metrics::padding + node_metrics::borderWidth;
  // The player fills the card from the end of its content to the footer row,
  // so a taller card gives the player the extra height.
  const auto bottom = double(size.height() - node_metrics::rowHeight);
  const auto top = std::min(card.mediaTop > 0 ? card.mediaTop : bottom - node_metrics::playbackHeight,
                            bottom - node_metrics::playbackHeight);
  return QRectF(inset, top, size.width() - 2 * inset, bottom - top);
}
QRectF WorkflowGraphModel::canvasResultRect(NodeId id) const {
  if (!nodeExists(id) || collapsed(id) || isGroup(id) || isComment(id) || isReroute(id)) { return {}; }
  const auto playback = canvasPlaybackRect(id);
  if (!playback.isEmpty()) { return playback; }
  const auto &card = layout(id);
  constexpr auto inset = node_metrics::padding + node_metrics::borderWidth;
  if (card.sourceTab) { return {}; }
  if (!card.resultRect.isEmpty()) {
    return card.resultRect.adjusted(node_metrics::padding, node_metrics::padding,
                                   -node_metrics::padding, -node_metrics::padding);
  }
  const auto bottomBand = card.progressBand ? node_metrics::progressHeight : 0;
  return QRectF(inset, card.size.height() - bottomBand - node_metrics::previewHeight - node_metrics::rowHeight,
                card.size.width() - 2 * inset, node_metrics::previewHeight - node_metrics::padding);
}
node_editor::NodeRuntimeState WorkflowGraphModel::runtimeState(NodeId id) const {
  return runtime_ ? runtime_->nodeState(resourceId(id)) : node_editor::NodeRuntimeState{};
}
node_editor::EdgeRuntimeState WorkflowGraphModel::runtimeEdgeState(ConnectionId id) const {
  if (!runtime_) { return {}; }
  const auto original = typedEdge(id);
  return original.has_value() ? runtime_->edgeState(edgeIdOf(*original)) : node_editor::EdgeRuntimeState{};
}
bool WorkflowGraphModel::isControlWire(ConnectionId id) const {
  const auto original = typedEdge(id);
  if (!original.has_value()) { return false; }
  return original->edge_typeOr() == QLatin1String("control")
      || original->extras.value(QLatin1String("type")).toString() == QLatin1String("control")
      || original->extras.value(QLatin1String("data")).toObject().value(QLatin1String("edge_type")).toString() == QLatin1String("control");
}
bool WorkflowGraphModel::runtimeWireFlowing(ConnectionId id) const {
  if (isControlWire(id)) { return false; }
  const auto source = runtimeState(id.outNodeId).status;
  return runtimeEdgeState(id).status == "message_sent" || source == "running" || source == "starting" || source == "booting";
}
node_editor::UntakenBranch WorkflowGraphModel::untakenBranch() const {
  if (!runtime_) { return {}; }
  QHash<QString, QString> types;
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) { types.insert(it.value().get().id, it.value().get().type); }
  return node_editor::findUntakenBranch(types, edges_, [this](const QString &edgeId) { return runtime_->edgeState(edgeId); });
}
bool WorkflowGraphModel::runtimeConnected() const { return !runtime_ || runtime_->connected(); }
namespace {
// collapsed.css: a collapsed card is a 40 px strip as wide as its header, at
// least 140 px and never wider than the expanded card. Sockets sit on the
// strip's midline and nothing else draws.
// A Code card the user made taller gives the extra height to its code field.
// Rows and handles below the field move down by the same amount.
void stretchCodeField(NodeLayout &layout, double extra) {
  if (extra <= 0) { return; }
  const auto field = std::find_if(layout.rows.begin(), layout.rows.end(), [](const NodeRow &row) { return row.code; });
  if (field == layout.rows.end()) { return; }
  const auto bottom = field->rect.bottom();
  field->rect.setHeight(field->rect.height() + extra);
  field->height = field->rect.height();
  const auto shift = [&](QRectF &rect) { if (!rect.isEmpty() && rect.top() >= bottom) { rect.translate(0, extra); } };
  for (auto &row : layout.rows) {
    if (row.code || row.y < bottom) { continue; }
    row.y += extra;
    row.fieldY += extra;
    shift(row.rect);
    shift(row.listZone);
    for (auto &part : row.parts) { shift(part); }
    for (auto &item : row.media) { shift(item.rect); }
  }
  for (auto &y : layout.inputY) { if (y >= bottom) { y += extra; } }
  for (auto &y : layout.outputY) { if (y >= bottom) { y += extra; } }
}
NodeLayout collapsedLayout(NodeLayout layout, const schema::GraphNodeUiProperties &ui) {
  namespace nm = node_metrics;
  QFont font(QStringLiteral("Inter"));
  font.setPixelSize(nm::fontTitle);
  const double inset = nm::borderWidth + nm::padding;
  const double badge = ui.bypassedOr() ? nm::disabledBadgeWidth : 0;
  const double natural = 2 * inset + nm::titleOffset + QFontMetricsF(font).horizontalAdvance(layout.title) + badge;
  const int width = int(std::ceil(std::min<double>(layout.size.width(), std::max<double>(nm::collapsedMinimumWidth, natural))));
  layout.collapsed = true;
  layout.size = QSize(width, nm::collapsedHeight);
  layout.minimumSize = layout.size;
  layout.rows.clear();
  layout.errorBanner = {};
  layout.resultRect = {};
  layout.body = CardBody::Generic;
  layout.subgraph = false;
  layout.addOutput = false;
  layout.runningProgress = false;
  layout.progressBand = false;
  layout.inputY.fill(nm::collapsedHeight / 2.0);
  layout.outputY.fill(nm::collapsedHeight / 2.0);
  return layout;
}
}
const NodeLayout &WorkflowGraphModel::layout(NodeId id) const {
  namespace nm = node_metrics;
  if (const auto cached = layouts_.constFind(id); cached != layouts_.cend()) { return *cached; }
  ++layoutBuilds_;
  const auto *nodePtr = typedNode(id);
  const schema::GraphNode emptyNode;
  const auto &node = nodePtr ? *nodePtr : emptyNode;
  const auto *metaPtr = typedMetadata(id);
  const schema::NodeMetadata emptyMeta;
  const auto &meta = metaPtr ? *metaPtr : emptyMeta;
  const auto ui = uiOf(node);
  const auto data = dataOf(node);
  NodeLayout result;
  result.unknown = !metaPtr;
  if (isReroute(id)) {
    result.size=QSize(node_metrics::rerouteWidth,node_metrics::rerouteHeight);
    result.minimumSize=result.size;result.unknown=false;
    result.inputY={node_metrics::rerouteHeight/2.0};result.outputY=result.inputY;
    return *layouts_.insert(id,result);
  }
  if (isGroup(id) || isComment(id)) {
    result.title = isGroup(id) ? data["headline"].toString() : QString{};
    if (isGroup(id) && result.title.isEmpty()) result.title = "Group";
    result.accent = QColor(data[isGroup(id) ? "group_color" : "comment_color"].toString());
    const auto minimumWidth = isGroup(id) ? 200 : 30;
    const auto minimumHeight = isGroup(id) ? 200 : 40;
    result.minimumSize = QSize(minimumWidth, minimumHeight);
    // React Flow stores fractional sizes after a resize. toInt() would read
    // those as missing and fall back to the default size.
    result.size = QSize(std::max(minimumWidth, qRound(ui.widthOr(isGroup(id) ? 400 : 300))),
                        std::max(minimumHeight, qRound(ui.heightOr(isGroup(id) ? 300 : 160))));
    return *layouts_.insert(id, result);
  }
  const auto &type = node.type;
  // Ordinary ui titles are below-card notes in the web editor. Code nodes use
  // the same field as their header title and have no note surface.
  result.title = !meta.title.isEmpty() ? meta.title : type.section('.', -1);
  // A blank stored title follows the metadata, as resolveCodeNodeTitle does.
  if (type == "nodetool.code.Code" && !ui.titleOr().trimmed().isEmpty()) { result.title = ui.titleOr(); }
  // Input nodes show their input name, as web resolveNodeHeaderTitle does.
  if (type.startsWith("nodetool.input.")) {
      const auto name = data["name"].toString().trimmed();
      if (!name.isEmpty()) {
          result.title = name;
      }
  }
  const auto outputs = typedPorts(id, PortType::Out);
  const auto primary = outputs.isEmpty() ? QString{} : outputs.front().type.type;
  result.body = cardBodyForTyped(type, metaPtr);
  // The header icon follows the metadata types, as BaseNode, OutputNode and PreviewNode choose iconType.
  const auto iconType = !metaPtr ? primary : headerIconTypeTyped(result.body, meta);
  result.typeIcon = webTypeIcon(iconType);
  result.icon = typeIcon(iconType);
  result.accent = typeColor(primary);
  // DynamicSchemaNodeShell: the model joins the title, and the provider color
  // edges the card at 25 percent and selects it at full strength.
  const auto provider = schemaProvider(type);
  if (!provider.label.isEmpty()) {
      const auto detail = schemaTitleDetailTyped(provider, ui);
      if (!detail.isEmpty()) { result.title += QStringLiteral(" · ") + detail; }
      result.accent = provider.accent;
      result.edge = provider.accent;
      result.edge.setAlpha(0x40);
  }
  // DynamicComfySchemaNode: the ComfyUI color edges the card at 25 percent,
  // selects it at full strength, and the header carries the workflow loader.
  const bool comfy = comfySchemaNode(type);
  if (comfy) {
      result.accent = comfyAccent();
      result.edge = comfyAccent();
      result.edge.setAlpha(0x40);
      result.headerAction = QStringLiteral("loadComfyWorkflow");
  }
    result.subgraph = type == "nodetool.workflows.subgraph.Subgraph";
    if (result.subgraph) {
        result.icon = "accountTree";
        if (const auto subTitle = data.value(QLatin1String("title")).toString(); !subTitle.isEmpty()) { result.title = subTitle; }
        const auto count = int(node_editor::childGraph(node).nodes.size());
        result.childCount = count == 0 ? tr("empty") : count == 1 ? tr("1 inner node") : tr("%1 inner nodes").arg(count);
    }
  if (meta.outputs.has_value()) {
    for (const auto &port : *meta.outputs) {
      const auto color = typeColor(outputTypeName(port));
      if (!result.runningColors.contains(color)) { result.runningColors.append(color); }
    }
  }
  if (meta.properties.has_value()) {
    for (const auto &port : *meta.properties) {
      const auto color = typeColor(propertyTypeName(port));
      if (!result.runningColors.contains(color)) { result.runningColors.append(color); }
    }
  }
  if (result.runningColors.isEmpty()) { result.runningColors.append(typeColor("any")); }
  while (result.runningColors.size() < 5) { result.runningColors.append(result.runningColors.last()); }
  result.runningColors.resize(5);
  QHash<QString, QVariantMap> fields;
  for (const auto &row : node_editor::propertyFields(node, meta, edges_)) {
    const auto map = row.toMap();
    fields.insert(map["name"].toString(), map);
  }
  QSet<QString> handleOnly;
  if (meta.input_fields.has_value()) {
    for (const auto &name : *meta.input_fields) { handleOnly.insert(name); }
  }
  if (ui.exposed_inputs.has_value() && ui.exposed_inputs->value.has_value()) {
    for (const auto &name : *ui.exposed_inputs->value) { handleOnly.insert(name); }
  }
  if (ui.exposed_inputs_hidden.has_value() && ui.exposed_inputs_hidden->value.has_value()) {
    for (const auto &name : *ui.exposed_inputs_hidden->value) { handleOnly.remove(name); }
  }
  if (ui.exposed_inputs_labeled.has_value() && ui.exposed_inputs_labeled->value.has_value()) {
    for (const auto &name : *ui.exposed_inputs_labeled->value) { handleOnly.remove(name); }
  }
  if (meta.properties.has_value()) {
    for (const auto &port : *meta.properties) {
      if (!cardField(meta, ui, port.name)) {
        handleOnly.insert(port.name);
      }
    }
  }
  // WorkflowNodeContent and AppNodeContent pass editableDynamicInputs={false}:
  // the inputs a source derives are handles without fields.
  const bool sourcePorts = !childPicker(type).property.isEmpty();
  const auto inputs = typedPorts(id, PortType::In);
  if (sourcePorts) {
      QSet<QString> declared;
      if (meta.properties.has_value()) {
        for (const auto &port : *meta.properties) { declared.insert(port.name); }
      }
      // The ports include those derived from the stored copy's graph.
      for (const auto &port : inputs) {
          if (!declared.contains(port.name) && port.name != QStringLiteral("__control__")) { handleOnly.insert(port.name); }
      }
  }
  result.inputY.resize(inputs.size());
  const auto width = ui.widthOr();
  const auto addRenameControls = [&] {
      if (!meta.supports_dynamic_inputsOr()) { return; }
      // DynamicComfySchemaContent hides the action icons of its derived inputs.
      if (comfy) { return; }
      const auto values = dynamicPropsOf(node);
      QSet<QString> staticInputs;
      if (meta.properties.has_value()) {
        for (const auto &entry : *meta.properties) { staticInputs.insert(entry.name); }
      }
      QFont font(QStringLiteral("Inter"));
      font.setPixelSize(nm::fontLabel);
      const QFontMetricsF metrics(font);
      QFont chipFont(QStringLiteral("JetBrains Mono"));
      chipFont.setPixelSize(nm::fontValue);
      const QFontMetricsF chipMetrics(chipFont);
      QSet<QString> connected;
      for (const auto &box : edges_) {
          const auto &edge = box.get();
          if (edge.target == node.id) { connected.insert(edge.targetHandle); }
      }
      // PropertyInput.tsx offers the chip only on an unconnected input of a node
      // whose inputs the user owns (isSchemaDrivenDynamicNode in dynamicSlotTypes.ts).
      const bool schemaDriven = type.startsWith("fal.") || type.startsWith("kie.") || type.startsWith("replicate.")
          || type.startsWith("comfy.") || type == "nodetool.workflows.workflow_node.Workflow"
          || type == "nodetool.workflows.subgraph.Subgraph" || data.contains("endpoint_id") || data.contains("model_id")
          || comfySchemaNode(type);
      const auto &dynInputs = node.dynamic_inputs();
      for (auto &row : result.rows) {
          if (row.port < 0 || row.port >= inputs.size() || row.bare || !portVisible(id, PortType::In, row.port)) { continue; }
          const auto &name = inputs[row.port].name;
          if (!values.contains(name) && !dynamicInputsContains(node, name)) { continue; }
          if (staticInputs.contains(name)) { continue; }
          row.propertyName = name;
          const auto top = row.kind == NodeRowKind::Handle ? row.y - nm::rowHeight / 2.0 : row.y;
          const auto left = nm::borderWidth + nm::padding;
          const auto labelWidth = std::min(metrics.horizontalAdvance(row.label), (result.size.width() - 2 * left) / 2.0);
          row.renameLabelRect = QRectF(left, top, labelWidth, nm::rowHeight);
          row.renameButtonRect = QRectF(row.renameLabelRect.right() + nm::micro, top, nm::iconSize, nm::rowHeight);
          if (readOnly_) { continue; }
          // slotTypeLabel in dynamicSlotTypes.ts: list[T] for a one-argument list.
          schema::PropertyTypeMetadata slotType;
          if (dynInputs.has_value()) {
              if (const auto found = dynInputs->find(name); found != dynInputs->end()) {
                  slotType = node_editor::normalizedDynamicPortTypeTyped(found->second);
              }
          }
          auto key = slotType.type;
          if (key == "list" && slotType.type_args.has_value() && slotType.type_args->size() == 1
              && slotType.type_args->front().get()) {
              key = "list[" + slotType.type_args->front().get()->type + "]";
          }
          row.typeChip = key.isEmpty() ? QStringLiteral("any") : key;
          auto x = row.renameButtonRect.right() + nm::micro;
          if (!connected.contains(name) && !schemaDriven) {
              const auto chipWidth = chipMetrics.horizontalAdvance(row.typeChip) + 2 * nm::chipPadding;
              row.typeChipRect = QRectF(x, top + (nm::rowHeight - nm::chipHeight) / 2.0, chipWidth, nm::chipHeight);
              x = row.typeChipRect.right() + nm::micro;
          }
          row.removeButtonRect = QRectF(x, top, nm::iconSize, nm::rowHeight);
      }
  };
  const auto applyValidationState = [&](double bandTop) {
    const auto issues = validationIssues_.value(resourceId(id));
    QSet<QString> errorProps;
    for (const auto &issue : issues) {
      if (!issue.property.isEmpty()) { errorProps.insert(issue.property); }
    }
    for (auto &row : result.rows) {
      if (!row.propertyName.isEmpty() && errorProps.contains(row.propertyName)) {
        row.error = true;
      } else if (row.kind == NodeRowKind::ModelChip && row.placeholder) {
        row.warning = true;
      }
    }
    if (issues.isEmpty()) { return; }
    result.hasValidationError = true;
    const double shift = nm::warningBandHeight + nm::micro;
    for (auto &row : result.rows) {
      const double rowTop = row.rect.isEmpty() ? row.y : row.rect.top();
      if (rowTop < bandTop - 1.0) { continue; }
      if (!row.rect.isEmpty()) { row.rect.translate(0, shift); }
      row.y += shift;
      row.fieldY += shift;
      for (auto &part : row.parts) { part.translate(0, shift); }
      if (!row.listZone.isEmpty()) { row.listZone.translate(0, shift); }
      for (auto &item : row.media) {
        if (!item.rect.isEmpty()) { item.rect.translate(0, shift); }
      }
    }
    if (!result.resultRect.isEmpty() && result.resultRect.top() >= bandTop - 1.0) {
      result.resultRect.translate(0, shift);
    }
    if (result.mediaTop > 0 && result.mediaTop >= bandTop - 1.0) {
      result.mediaTop += shift;
    }
    for (auto &hy : result.inputY) {
      if (hy >= bandTop - 1.0) { hy += shift; }
    }
    const double bandWidth = double(result.size.width()) - 2.0 * nm::borderWidth;
    NodeRow banner;
    banner.kind = NodeRowKind::Label;
    banner.error = true;
    banner.label = issues.size() == 1
        ? issues.first().message
        : tr("%1 (+%2 more)").arg(issues.first().message).arg(issues.size() - 1);
    banner.rect = QRectF(nm::borderWidth, bandTop, bandWidth, nm::warningBandHeight);
    banner.y = banner.rect.center().y();
    banner.height = banner.rect.height();
    result.rows.prepend(banner);
    result.size.rheight() += int(std::ceil(shift));
    result.minimumSize.rheight() += int(std::ceil(shift));
  };
  const auto applyRuntimeErrorBanner = [&](double bandTop) {
    const auto state = runtimeState(id);
    const bool failed = !state.error.isEmpty() || state.status == QStringLiteral("error") ||
                        state.status == QStringLiteral("failed");
    if (!failed) { return; }
    const QString displayText = !state.error.isEmpty() ? state.error : tr("Node execution failed");
    const double inset = double(nm::borderWidth + nm::padding);
    const double bannerWidth = std::max(80.0, double(result.size.width()) - 2.0 * inset);
    const double innerWidth = std::max(40.0, bannerWidth - 2.0 * nm::errorBannerPadding);

    QFont textFont(QStringLiteral("Inter"));
    textFont.setPixelSize(nm::fontValue);
    textFont.setHintingPreference(QFont::PreferNoHinting);
    const QFontMetricsF textMetrics(textFont);
    const auto textBounds =
        textMetrics.boundingRect(QRectF(0, 0, innerWidth, 1e6), Qt::AlignLeft | Qt::AlignTop | Qt::TextWordWrap,
                                 displayText);
    const double measuredTextH = std::max(textMetrics.lineSpacing(), std::ceil(textBounds.height() + 2.0));
    const double textH = std::min(measuredTextH, double(nm::errorBannerMaxTextHeight));

    QFont buttonFont(QStringLiteral("Inter"));
    buttonFont.setPixelSize(nm::fontValue);
    buttonFont.setWeight(QFont::Medium);
    buttonFont.setHintingPreference(QFont::PreferNoHinting);
    const QFontMetricsF buttonMetrics(buttonFont);
    const auto labeledWidth = [&](const QString &label) {
      return double(2 * nm::errorActionPadX + nm::errorActionIcon + nm::errorActionIconGap) +
             std::ceil(buttonMetrics.horizontalAdvance(label));
    };

    const double bannerTop = double(nm::headerBandBottom + nm::padding);
    const double innerLeft = inset + nm::errorBannerPadding;
    const double actionsTop = bannerTop + nm::errorBannerPadding + textH + nm::errorBannerGap;
    double curX = innerLeft;
    double curY = actionsTop;
    const auto placeAction = [&](double w) {
      if (curX > innerLeft && curX + w > innerLeft + innerWidth + 0.5) {
        curX = innerLeft;
        curY += nm::errorActionHeight + nm::chipGap;
      }
      const QRectF r(curX, curY, std::min(w, innerWidth), nm::errorActionHeight);
      curX = r.right() + nm::chipGap;
      return r;
    };

    NodeErrorBanner banner;
    banner.text = displayText;
    banner.textRect = QRectF(innerLeft, bannerTop + nm::errorBannerPadding, innerWidth, textH);
    banner.logsRect = placeAction(labeledWidth(tr("Logs")));
    banner.reportRect = placeAction(labeledWidth(tr("Report")));
    banner.copyRect = placeAction(double(nm::errorActionHeight));
    const double actionsBottom = curY + nm::errorActionHeight;
    const double bannerH = (actionsBottom - bannerTop) + nm::errorBannerPadding;
    banner.rect = QRectF(inset, bannerTop, bannerWidth, bannerH);

    const double shift = std::max(0.0, (banner.rect.bottom() + nm::padding) - bandTop);
    for (auto &row : result.rows) {
      const double rowTop = row.rect.isEmpty() ? row.y : row.rect.top();
      if (rowTop < bandTop - 1.0) { continue; }
      if (!row.rect.isEmpty()) { row.rect.translate(0, shift); }
      row.y += shift;
      row.fieldY += shift;
      for (auto &part : row.parts) { part.translate(0, shift); }
      if (!row.listZone.isEmpty()) { row.listZone.translate(0, shift); }
      for (auto &item : row.media) {
        if (!item.rect.isEmpty()) { item.rect.translate(0, shift); }
      }
    }
    if (!result.resultRect.isEmpty() && result.resultRect.top() >= bandTop - 1.0) {
      result.resultRect.translate(0, shift);
    }
    if (result.mediaTop > 0 && result.mediaTop >= bandTop - 1.0) {
      result.mediaTop += shift;
    }
    for (auto &hy : result.inputY) {
      if (hy >= bandTop - 1.0) { hy += shift; }
    }
    for (auto &hy : result.outputY) {
      if (hy >= bandTop - 1.0) { hy += shift; }
    }
    result.errorBanner = std::move(banner);
    result.size.rheight() += int(std::ceil(shift));
    result.minimumSize.rheight() += int(std::ceil(shift));
  };
  if (!result.unknown && drawsOwnHandles(result.body)) {
      result.outputY.resize(outputs.size());
      for (int i = 0; i < outputs.size(); ++i) {
          result.outputY[i] = nm::contentTop + nm::rowHeight / 2.0 + i * nm::handleRowStep;
      }
      for (auto &position : result.inputY) {
          position = nm::contentTop + nm::rowHeight / 2.0;
      }
      result.size.setWidth(width > 0 ? int(width) : nm::defaultWidth);
      if (readsBodySources(result.body)) {
          // useUpstreamValue: a wired handle shows its source's value, an unwired one the node's own.
          QVector<std::pair<QString, QJsonValue>> handles; // json-boundary: dynamic media ref value
          if (meta.properties.has_value()) {
              for (const auto &property : *meta.properties) {
                  if (propertyTypeName(property) != QStringLiteral("image") || !bespokeHandleTyped(result.body, metaPtr, property.name)) { continue; }
                  handles.append({property.name, data.value(property.name)});
              }
          }
          // The Compositor's layers are its image_N dynamic inputs.
          if (result.body == CardBody::Compositor) {
              const auto dynProps = dynamicPropsOf(node);
              for (const auto &name : compositorLayerKeysTyped(node)) {
                  handles.append({name, dynProps.value(name)});
              }
          }
          for (const auto &[name, own] : handles) {
              QJsonValue image = own; // json-boundary: dynamic media ref value
              for (const auto &box : edges_) {
                  const auto &edge = box.get();
                  if (edge.target == node.id && edge.targetHandle == name) {
                      image = upstreamImage(edge.source, edge.sourceHandle);
                      break;
                  }
              }
              const auto locator = image.toObject().toVariantMap();
              const auto identity = cardMediaIdentity(locator);
              if (identity.isEmpty()) { continue; }
              auto item = cardMedia_.item(resourceId(id), bodySourceKey(name), 0, identity);
              item.locator = locator;
              item.identity = identity;
              result.sources.insert(name, item);
          }
      }
      // A card fits its result area to the media it shows unless the user sized it for that media.
      const auto ratio = mediaRatio(id);
      const bool authored = authoredHeightApplies(id, ui);
      auto bodyNode = node;
      if (!authored) {
          auto bodyUi = ui;
          bodyUi.height.reset();
          bodyUi.extras.remove(QLatin1String("height"));
          bodyNode.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
              schema::Box<schema::GraphNodeUiProperties>{std::move(bodyUi)}};
      }
      layoutBespokeBody(result, {bodyNode, meta, inputs, int(outputs.size()), fields, dimensionLinks_.contains(resourceId(id)),
                                 graphVariables_, previewTabs_.value(resourceId(id)), result.sources,
                                 histograms_.contains(resourceId(id)) ? std::optional(histograms_.value(resourceId(id))) : std::nullopt,
                                 painters_.value(resourceId(id)),
                                 result.body == CardBody::Painter ? paintMask(resourceId(id), data) : QImage{},
                                 runtimeState(id), expandedListItems_.value(resourceId(id)), &cardMedia_});
      if (ratio > 0 && !authored && !result.resultRect.isEmpty()) {
          const auto area = result.resultRect;
          const auto fitted = std::max(double(nm::outputPlaceholderHeight) / 2, area.width() / ratio);
          const auto extra = int(std::lround(fitted - area.height()));
          resizeResultArea(result, extra);
          result.flexHeight = std::max(0, result.flexHeight + extra);
      }
      if (canvasMediaNodes_.contains(resourceId(id))) {
          if (result.resultRect.isEmpty()) {
              result.mediaTop = result.size.height();
              result.size.rheight() += nm::playbackHeight + nm::rowHeight;
          } else if (result.body == CardBody::Output && result.resultRect.height() < nm::playbackHeight) {
              const auto extra = int(std::ceil(nm::playbackHeight - result.resultRect.height()));
              resizeResultArea(result, extra);
              result.flexHeight += extra;
          }
      } else if (result.resultRect.isEmpty() && hasRuntimeOutput(id)) {
          result.size.rheight() += nm::previewHeight + nm::rowHeight;
      }
      const auto state = runtimeState(id);
      result.progressBand = state.status == "running" && state.total.value_or(0.0) > 0;
      if (result.progressBand) {
          result.size.rheight() += nm::progressHeight;
      }
      double portsEnd = 0.0;
      for (int i = 0; i < inputs.size(); ++i) {
          if (inputs[i].name != "__control__" && portVisible(id, PortType::In, QtNodes::PortIndex(i))) {
              portsEnd = std::max(portsEnd, result.inputY[i] + nm::rowHeight / 2.0 + nm::borderWidth);
          }
      }
      for (int i = 0; i < outputs.size(); ++i) {
          if (outputs[i].name != "__control__" && portVisible(id, PortType::Out, QtNodes::PortIndex(i))) {
              portsEnd = std::max(portsEnd, result.outputY[i] + nm::rowHeight / 2.0 + nm::borderWidth);
          }
      }
      if (portsEnd > 0.0) {
          const int minPortHeight = int(std::ceil(portsEnd + nm::padding));
          if (result.size.height() < minPortHeight) { result.size.setHeight(minPortHeight); }
      }
      // A Preview card resizes freely above the web's 80 px minimum. Other bodies keep their controls.
      // A body such as Compare Images sets a wider minimum than the 150 px corner limit.
      result.minimumSize = QSize(std::max(150, result.minimumSize.width()),
                                 result.body == CardBody::Preview ? nm::outputPlaceholderHeight : result.size.height() - result.flexHeight);
      if (authored) { result.size.setHeight(std::max(result.size.height(), qRound(ui.heightOr()))); }
      applyValidationState(nm::bodyTop);
      applyRuntimeErrorBanner(nm::bodyTop);
      addRenameControls();
      if (ui.collapsedOr()) { result = collapsedLayout(result, ui); }
      return *layouts_.insert(id, result);
  }
  double y = nm::contentTop;
  const auto warning = result.unknown ? tr("Node metadata unavailable. Check runtimes and packs.") : meta.extras.value(QLatin1String("native_dependency_warning")).toString();
  if (!warning.isEmpty()) {
    NodeRow row; row.kind = NodeRowKind::Label; row.label = warning; row.y = y + nm::rowHeight / 2.0; row.height = nm::rowHeight;
    result.rows.append(row); y += nm::rowHeight;
  }
  {
    // BaseNode.tsx draws ApiKeyValidation and InputNodeNameWarning above the body.
    const double bandWidth = (width > 0 ? width : double(nm::defaultWidth)) - 2.0 * nm::borderWidth;
    const auto band = [&](const QString &text) {
      NodeRow row;
      row.kind = NodeRowKind::Label;
      row.warning = true;
      row.label = text;
      row.rect = QRectF(nm::borderWidth, y, bandWidth, nm::warningBandHeight);
      row.y = row.rect.center().y();
      row.height = row.rect.height();
      result.rows.append(row);
      y = row.rect.bottom();
    };
    const auto ns = !meta.namespace_.isEmpty() ? meta.namespace_ : metadataNodeType(meta);
    const auto gate = catalogKeyGate(ns);
    if (secretsKnown_ && !gate.isEmpty() && !configuredSecrets_.contains(gate)) {
      band(tr("%1 is missing!").arg(catalogSecretDisplayName(gate)));
      NodeRow connect;
      connect.kind = NodeRowKind::Action;
      connect.action = QStringLiteral("connectProvider");
      connect.value = gate;
      connect.warning = true;
      connect.label = tr("Connect provider");
      connect.rect = QRectF(nm::warningButtonInset, y, bandWidth + 2.0 * nm::borderWidth - 2.0 * nm::warningButtonInset, nm::warningButtonHeight);
      connect.y = connect.rect.center().y();
      connect.height = connect.rect.height();
      result.rows.append(connect);
      y = connect.rect.bottom() + nm::chipGap;
    }
    // RequiredSettingsWarning: required settings the server lists as secrets
    // and reports unset. The provider key band above already names its gate.
    QStringList missing;
    if (secretsKnown_ && meta.required_settings.has_value()) {
      for (const auto &key : *meta.required_settings) {
        if (key != gate && secretKeys_.contains(key) && !configuredSecrets_.contains(key)) { missing.append(key); }
      }
    }
    if (!missing.isEmpty()) {
      band(missing.size() == 1 ? tr("Required setting %1 is not configured!").arg(missing.first())
                               : tr("Required settings %1 are not configured!").arg(missing.join(QStringLiteral(", "))));
      NodeRow configure;
      configure.kind = NodeRowKind::Action;
      configure.action = QStringLiteral("connectProvider");
      configure.value = missing.first();
      configure.warning = true;
      configure.label = tr("Configure in settings");
      configure.rect = QRectF(nm::warningButtonInset, y, bandWidth + 2.0 * nm::borderWidth - 2.0 * nm::warningButtonInset, nm::warningButtonHeight);
      configure.y = configure.rect.center().y();
      configure.height = configure.rect.height();
      result.rows.append(configure);
      y = configure.rect.bottom() + nm::chipGap;
    }
    if (type.startsWith(QStringLiteral("nodetool.input."))) {
      const auto name = data["name"].toString();
      if (name.trimmed().isEmpty()) {
        band(tr("Name required"));
      } else if (inputNames_.value(name) > 1) {
        band(tr("Duplicate name"));
      }
    }
  }
  // The shell's wrapped text: 13 px on 1.45 em lines for Text, 11 px on 1.4 em for Caption.
  const auto wrappedText = [](const QString &text, int pixels, double lineHeight, double textWidth) {
      QFont font(QStringLiteral("Inter"));
      font.setPixelSize(pixels);
      const QFontMetricsF metrics(font);
      const auto bounds = metrics.boundingRect(QRectF(0, 0, std::max(1.0, textWidth), 1e6), Qt::TextWordWrap, text);
      return std::max(1.0, std::round(bounds.height() / metrics.lineSpacing())) * pixels * lineHeight;
  };
  // A provider node without a schema explains how to load one. The web reads
  // dynamic_inputs, which its loader refetches; native has no loader, so a
  // stored dynamic property also counts as a loaded schema.
  // DynamicComfySchemaContent shows its hint until the workflow gives the node slots.
  const bool comfyHint = comfy && dynamicInputsEmpty(node) && dynamicOutputsEmpty(node);
  const auto hintDescription = comfy ? tr("Run a ComfyUI workflow on any ComfyUI server.") : provider.description;
  const auto hintInstructions = comfy ? tr("Click the upload icon to load a workflow (paste API JSON or drop a .json/.png).") : provider.instructions;
  if (comfyHint || (!provider.label.isEmpty() && dynamicInputsEmpty(node) && dynamicPropsOf(node).isEmpty())) {
      const auto left = double(nm::borderWidth + nm::schemaHintPaddingX);
      const auto textWidth = (width > 0 ? width : double(nm::defaultWidth)) - 2 * left;
      y += nm::schemaHintPaddingY;
      for (const auto &[text, pixels, lineHeight] : {std::tuple{hintDescription, nm::fontLabel, 1.45},
                                                      std::tuple{hintInstructions, nm::fontValue, 1.4}}) {
          NodeRow hint;
          hint.kind = NodeRowKind::Label;
          hint.label = text;
          hint.bare = true;
          hint.wrap = true;
          hint.placeholder = true;
          hint.textSize = pixels;
          hint.rect = QRectF(left, y, textWidth, wrappedText(text, pixels, lineHeight, textWidth));
          hint.y = y;
          hint.height = hint.rect.height();
          result.rows.append(hint);
          y = hint.rect.bottom();
      }
      y += nm::schemaHintPaddingY;
  }
  const auto titleOf = [&](const PortDescriptor &port) {
    return !port.title.isEmpty() ? port.title : displayName(port.name);
  };
  const auto cardWidth = width > 0 ? width : double(nm::defaultWidth);
  const auto inset = double(nm::borderWidth + nm::padding);
  // A content card overlays its handle column on the preview, and the other
  // bodies reserve a band for it above their inline rows.
  const bool contentCard = result.body == CardBody::Content;
  bool anyHandle = false;
  for (int i = 0; i < inputs.size(); ++i) {
    const auto &port = inputs[i];
    if (!handleOnly.contains(port.name) || !portVisible(id, PortType::In, i)) { continue; }
    NodeRow row;
    row.kind = NodeRowKind::Handle;
    row.label = titleOf(port);
    row.typeName = port.type.type;
    row.port = i;
    row.y = y + nm::rowHeight / 2.0;
    result.inputY[i] = row.y;
    result.rows.append(row);
    y += nm::handleRowStep;
    anyHandle = true;
  }
  if (anyHandle) { y -= nm::handleRowStep - nm::rowHeight; }
  double end = y;
  if (contentCard) {
    NodeRow row;
    row.kind = NodeRowKind::Preview;
    // The empty state follows the primary output, as getContentCardVariant does.
    QString variant;
    const auto primaryName = meta.primary_outputOr();
    if (meta.outputs.has_value()) {
      for (const auto &output : *meta.outputs) {
        if (primaryName.isEmpty() || output.name == primaryName) {
          variant = outputTypeName(output);
          if (variant == "list" && output.type.type_args.has_value() && !output.type.type_args->empty()
              && output.type.type_args->front().get() && output.type.type_args->front().get()->type == "image") {
            variant = "image";
          }
          break;
        }
      }
    }
    if (variant == "image") {
        row.icon = "image";
        row.value = tr("Run to generate");
    } else if (variant == "video") {
        row.icon = "movie";
        row.value = tr("Run to generate video");
    } else if (variant == "str" || variant == "text") {
        row.icon = "textFields";
        row.value = tr("Run to generate text");
    } else if (variant == "audio") {
        row.icon = "equalizer";
        row.value = tr("Run to generate audio");
    } else if (variant == "model_3d" || variant == "asset_3d") {
        row.icon = "none";
        row.value = tr("Run to generate 3D");
    } else {
        row.icon = "none";
        row.value = tr("Run model");
    }
    row.y = nm::contentPreviewTop;
    row.height = std::max<double>(nm::previewHeight - (nm::contentPreviewTop - nm::contentTop), y - row.y);
    row.rect = QRectF(inset, row.y, cardWidth - 2 * inset, row.height);
    result.resultRect = row.rect;
    result.rows.append(row);
    y = row.y + row.height + nm::micro;
    // The content card body pads 4 px below its preview, inside the card border.
    end = y + nm::micro + nm::borderWidth;
  } else if (anyHandle) {
    y += nm::padding + nm::borderWidth;
    end = y;
  }
  // Model chips sit under a content card's preview and after a generic card's rows.
  const auto chipNames = modelChipNamesTyped(meta, ui);
  // The field's button text from ModelProperty.tsx: the model name and its
  // provider's display name. The stored value stands in for the catalog entry,
  // which the card does not load.
  const auto fillModelChip = [](NodeRow &chip, const QVariantMap &field) {
      const auto model = field["value"].toMap();
      auto provider = model.value("provider").toString();
      if (provider == "empty") {
          provider.clear();
      }
      const auto allowed = field["allowedProviders"].toStringList();
      if (provider.isEmpty() && field["value"].typeId() == QMetaType::QString && !allowed.isEmpty()) {
          provider = allowed.first();
      }
      const auto details = model.value("name").toString().isEmpty() ? QVariantMap{} : model;
      const auto text = nt::modelpicker::fieldLabel(field["modelType"].toString(), field["value"], details, provider);
      chip.value = text.label;
      chip.typeName = text.secondary;
      chip.placeholder = !text.active;
  };
  const auto addModelChips = [&] {
      for (const auto &name : chipNames) {
          const auto field = fields.value(name);
          if (field.isEmpty() || field["connected"].toBool()) {
              continue;
          }
          NodeRow chip;
          chip.kind = NodeRowKind::ModelChip;
          chip.propertyName = name;
          chip.label = field["label"].toString();
          // One chip drops its label, as NodeModelChips does.
          chip.bare = chipNames.size() == 1;
          if (!chip.bare) {
              chip.y = y;
              y += nm::rowHeight;
          }
          chip.rect = QRectF(inset, y, cardWidth - 2 * inset, nm::modelChipHeight);
          chip.y = chip.bare ? y : chip.y;
          chip.fieldY = y;
          chip.height = nm::modelChipHeight;
          fillModelChip(chip, field);
          result.rows.append(chip);
          y = chip.rect.bottom();
          end = y + nm::micro + nm::borderWidth;
      }
  };
  if (contentCard) {
      addModelChips();
  }
  bool first = true;
  for (int i = 0; i < inputs.size(); ++i) {
    const auto &port = inputs[i];
    const auto &name = port.name;
    if (handleOnly.contains(name)) { continue; }
    // The control handle sits at the top center of the card and has no row.
    if (name == "__control__") { continue; }
    if (compositeHiddenProperty(type, name) || (comfy && !portVisible(id, PortType::In, i))) { continue; }
    if (!first) { y += nm::inlineRowGap; }
    first = false;
    const auto field = fields.value(name);
    const auto kind = field["kind"].toString();
    const auto connected = field["connected"].toBool();
    auto value = field["value"];
    NodeRow row;
    row.propertyName = name;
    row.conditionalUnavailable = field["conditionalUnavailable"].toBool();
    row.label = titleOf(port);
    row.typeName = port.type.type;
    row.port = i;
    row.y = y;
    // A content card shows its choice field without a label row.
    // DataframeProperty.tsx has no label row either.
    const bool documentDropZone = kind == "document" && (type == QStringLiteral("nodetool.constant.Document") || type == QStringLiteral("nodetool.input.DocumentInput"));
    const auto linkedKind = documentConstantKind(type, name);
    const bool bareField = (contentCard && kind == "choice" && !connected) || (kind == "dataframe" && !connected) || (documentDropZone && !connected)
        || (!linkedKind.isEmpty() && !connected);
    // A constant Image, Video or Audio card hides its value label (special_nodes.css).
    const bool bareMedia = !connected && kind == "media" && cardMediaBare(type);
    row.bare = bareField || bareMedia;
    result.inputY[i] = y + (bareField ? nm::fieldHeight : nm::rowHeight) / 2.0;
    if (!row.bare) { y += nm::rowHeight; }
    const auto hasValue = value.isValid() && !value.isNull();
    const auto picker = childPicker(type);
    if (!connected && !linkedKind.isEmpty()) {
      // DocumentConstantProperty.tsx: the linked document's name in a drop
      // zone, or a hint while empty, then Edit. Only a drop changes the value.
      const auto reference = value.toMap();
      const auto documentId = reference.value("id").toString();
      row.kind = NodeRowKind::DropZone;
      row.typeName = QStringLiteral("document:") + linkedKind;
      row.label.clear();
      row.placeholder = documentId.isEmpty();
      row.icon = documentKindIcon(linkedKind);
      row.value = row.placeholder ? tr("Drop a %1 file here").arg(documentKindLabel(linkedKind))
          : !reference.value("name").toString().isEmpty() ? reference.value("name").toString()
          : linkedKind == QStringLiteral("timeline") ? tr("Untitled video") : tr("Untitled %1").arg(documentKindLabel(linkedKind));
      row.options = QStringList{row.placeholder ? tr("From the Files panel") : documentKindLabel(linkedKind)};
      row.rect = QRectF(inset, y + nm::dropZoneGap, cardWidth - 2 * inset, nm::dropZoneHeight);
      row.fieldY = row.rect.y();
      row.height = row.rect.height();
      y = row.rect.bottom();
      if (!row.placeholder) {
        result.rows.append(row);
        row = NodeRow{};
        row.kind = NodeRowKind::Action;
        row.action = QStringLiteral("openDocument");
        row.propertyName = name;
        row.value = linkedKind;
        row.bare = true;
        row.icon = QStringLiteral("edit");
        row.label = tr("Edit");
        row.rect = QRectF(inset, y + nm::chipGap, cardWidth - 2 * inset, nm::fieldHeight);
        row.y = row.rect.y();
        row.height = row.rect.height();
        y = row.rect.bottom();
      }
      y += nm::inlineRowGap;
    } else if (!connected && !picker.property.isEmpty() && name == picker.property) {
      // WorkflowLoader and AppLoader: a select labeled "Select workflow" or
      // "Select app" that shows the picked source's name.
      const auto reference = childPickerReference(picker, data);
      row.kind = NodeRowKind::Field;
      row.choice = true;
      row.label = picker.label;
      row.placeholder = reference.isEmpty();
      row.value = reference.isEmpty() ? tr("Select\u2026") : reference["name"].toString();
      row.fieldY = y;
      row.height = nm::fieldHeight;
      y += row.height;
    } else if (!connected && name == "code" && (kind == "text" || kind == "multiline")) {
      row.kind = NodeRowKind::Multiline;
      row.code = true;
      row.codeLanguage = type.contains(QLatin1String("python")) ? QStringLiteral("python") : QStringLiteral("javascript");
      row.value = hasValue ? value.toString() : QString();
      row.fieldY = y;
      row.height = nm::codeMinimumHeight;
      row.rect = QRectF(inset, y, cardWidth - 2 * inset, row.height);
      y += row.height;
    } else if (!connected && (kind == "text" || kind == "multiline" || kind == "choice")) {
      row.kind = kind == "multiline" ? NodeRowKind::Multiline : NodeRowKind::Field;
      row.choice = kind == "choice";
      // SelectProperty.tsx reads an unset or empty value as its "Select…" placeholder.
      const bool selectEmpty = field["optionsFromNode"].toBool() && (!hasValue || value.toString().isEmpty());
      row.placeholder = !hasValue || selectEmpty;
      row.value = selectEmpty ? tr("Select\u2026") : hasValue ? value.toString() : tr("Not set");
      row.fieldY = y;
      row.height = kind == "multiline" ? nm::multilineFieldHeight : nm::fieldHeight;
      y += row.height;
    } else if (!connected && (kind == "number" || kind == "integer")) {
      row.kind = NodeRowKind::Number;
      row.value = hasValue ? value.toString() : tr("Not set");
      if (type == QStringLiteral("nodetool.input.IntegerInput")) {
        row.kind = NodeRowKind::Field;
        row.fieldY = y;
        row.height = nm::integerFieldHeight;
        y += row.height + nm::integerFieldBottomGap;
      }
    } else if (!connected && kind == "boolean") {
      row.kind = NodeRowKind::Toggle;
      row.checked = value.toBool();
    } else if (!connected && kind == "dataframe") {
      // DataframeProperty.tsx: an Add column button, a drop zone, then the
      // columns and a table once the frame holds data.
      const auto frame = value.toMap();
      NodeRow add;
      add.kind = NodeRowKind::Action;
      add.action = QStringLiteral("addColumn");
      add.propertyName = name;
      add.label = tr("Add column");
      add.bare = true;
      QFont font(QStringLiteral("Inter"));
      font.setPixelSize(nm::fontValue);
      add.rect = QRectF(inset, y, QFontMetricsF(font).horizontalAdvance(add.label) + 2 * nm::chipPadding, nm::dataframeButtonHeight);
      add.y = y;
      add.height = add.rect.height();
      result.rows.append(add);
      y = add.rect.bottom() + nm::inlineRowGap;
      row.kind = NodeRowKind::DropZone;
      row.label.clear();
      row.typeName = QStringLiteral("dataframe");
      row.placeholder = true;
      row.value = tr("Drop CSV or Excel file").toUpper();
      row.options = {tr("Supported: CSV, XLSX, XLS")};
      row.icon = QStringLiteral("uploadFile");
      row.rect = QRectF(inset, y, cardWidth - 2 * inset, nm::dataframeDropHeight);
      row.fieldY = row.rect.y();
      row.height = row.rect.height();
      y = row.rect.bottom() + nm::inlineRowGap;
      const auto table = dataframeSummary(frame);
      if (!table.isEmpty()) {
        result.rows.append(row);
        row = NodeRow{};
        row.kind = NodeRowKind::Multiline;
        row.bare = true;
        row.value = table;
        row.rect = QRectF(inset, y, cardWidth - 2 * inset, nm::dataframeTableHeight);
        row.y = y;
        row.fieldY = y;
        row.height = row.rect.height();
        y = row.rect.bottom();
      }
    } else if (!connected && kind == "document_ref") {
      // DocumentPickerProperty.tsx: the label, then the select with the open button beside it.
      const auto documentKind = field["dataType"].toMap()["type"].toString();
      const auto reference = value.toMap();
      NodeRow caption;
      caption.kind = NodeRowKind::Label;
      caption.label = row.label;
      caption.textSize = nm::fontLabel;
      caption.y = row.y;
      caption.height = nm::rowHeight;
      caption.rect = QRectF(inset, row.y, cardWidth - 2 * inset, nm::rowHeight);
      result.rows.append(caption);
      const double buttonSize = nm::fieldHeight;
      row.kind = NodeRowKind::Field;
      row.choice = true;
      row.bare = true;
      row.rect = QRectF(inset, y, cardWidth - 2 * inset - buttonSize - nm::chipGap, nm::fieldHeight);
      row.fieldY = y;
      row.height = nm::fieldHeight;
      // The web select shows the document's name. The card knows the name only
      // once the stored reference carries it, so a chosen document reads as untitled.
      if (!reference.value("id").toString().isEmpty()) {
        row.value = !reference.value("name").toString().isEmpty() ? reference.value("name").toString()
            : documentKind == QStringLiteral("timeline") ? tr("Untitled video") : tr("Untitled %1").arg(documentKind);
      }
      NodeRow open;
      open.kind = NodeRowKind::Action;
      open.action = QStringLiteral("openDocument");
      open.propertyName = name;
      open.value = documentKind;
      open.icon = documentKind == QStringLiteral("timeline") ? QStringLiteral("movie")
          : documentKind == QStringLiteral("sketch") ? QStringLiteral("brush")
          : documentKind == QStringLiteral("storyboard") ? QStringLiteral("viewCarousel") : QStringLiteral("document");
      open.rect = QRectF(row.rect.right() + nm::chipGap, y, buttonSize, buttonSize);
      open.y = y;
      open.height = buttonSize;
      result.rows.append(open);
      y += nm::fieldHeight;
    } else if (!connected && kind == "entity") {
      // EntityProperty.tsx: the label, then a chip for the picked entity.
      const auto entity = value.toMap();
      const double chipWidth = cardWidth - 2 * inset;
      NodeRow chip;
      chip.kind = NodeRowKind::Action;
      chip.action = QStringLiteral("entityChip");
      chip.propertyName = name;
      chip.bare = true;
      chip.label = entity.value("name").toString().isEmpty() ? tr("Untitled") : entity.value("name").toString();
      QFont chipFont(QStringLiteral("Inter"));
      chipFont.setPixelSize(nm::fontValue);
      chip.rect = QRectF(inset, y, std::min(chipWidth, QFontMetricsF(chipFont).horizontalAdvance(chip.label) + 2.0 * nm::chipPadding), nm::chipHeight + nm::chipGap);
      chip.y = y;
      chip.height = chip.rect.height();
      result.rows.append(chip);
      y = chip.rect.bottom();
    } else if (!connected && kind == "image_size") {
      // ImageSizeProperty.tsx: W and H boxes 4 px under the label, then the
      // name of the preset that matches the size. The real editor, with its
      // swap, lock and preset controls, opens over the strip on a click.
      const auto size = value.toMap();
      const auto width = size.contains("width") ? size.value("width").toInt() : 1024;
      const auto height = size.contains("height") ? size.value("height").toInt() : 1024;
      row.kind = NodeRowKind::ImageSize;
      row.options = {QStringLiteral("W"), QStringLiteral("H")};
      row.optionValues = {width, height};
      row.value = imageSizePresetCaption(width, height);
      row.rect = QRectF(inset, y + 2 * nm::micro, cardWidth - 2 * inset, nm::controlHeight);
      const auto boxWidth = 70.0;
      row.parts = {QRectF(row.rect.x(), row.rect.y(), boxWidth, row.rect.height()),
                   QRectF(row.rect.x() + boxWidth + nm::chipGap * 2, row.rect.y(), boxWidth, row.rect.height())};
      row.fieldY = row.rect.y();
      row.height = row.rect.height();
      y = row.rect.bottom() + (row.value.isEmpty() ? 0 : nm::imageSizeCaptionHeight);
    } else if (!connected && kind == "model") {
      // An inline model field, such as a model constant's value, is a label
      // above the model button. The button paints its own label.
      row.kind = NodeRowKind::ModelChip;
      row.bare = false;
      row.rect = QRectF(inset, y, cardWidth - 2 * inset, nm::modelChipHeight);
      row.fieldY = y;
      row.height = nm::modelChipHeight;
      fillModelChip(row, field);
      y += row.height;
    } else if (!connected && (inlineResource(kind) || inlineStructured(field))) {
      const auto nodeType = field["nodeType"].toString();
      const bool constantTable = (nodeType == QStringLiteral("nodetool.constant.List") && kind == "list")
          || (nodeType == QStringLiteral("nodetool.constant.Dict") && kind == "dict");
      const auto summary = inlineSummary(field);
      row.kind = inlineResource(kind) ? NodeRowKind::Field : NodeRowKind::Multiline;
      row.choice = inlineResource(kind);
      // JSONProperty.tsx shows an empty editor and StringListProperty.tsx the
      // prompt "Enter values…" for an unset value.
      row.placeholder = summary.isEmpty() && kind != "json";
      row.value = !summary.isEmpty() || kind == "json" ? summary : kind == "list" && !constantTable ? tr("Enter values\u2026") : tr("Not set");
      if (constantTable) {
        // ListProperty.tsx and DictProperty.tsx: a "Data type" select above the table.
        NodeRow type;
        type.kind = NodeRowKind::Field;
        type.choice = true;
        type.label = tr("Data type");
        type.y = row.y;
        type.fieldY = y;
        type.height = nm::fieldHeight;
        type.value = constantTableType(field);
        result.rows.append(type);
        y += nm::fieldHeight + nm::inlineRowGap;
        row.bare = true;
        row.y = y;
      }
      row.fieldY = y;
      row.height = row.choice ? nm::fieldHeight : nm::multilineFieldHeight;
      y += row.height;
    } else if (!connected && ((kind == "document" && documentDropZone) || kind == "model3d")) {
      // PropertyDropzone.tsx shows the Document constant's drop zone without a label.
      // Model3DProperty.tsx keeps the label above its zone.
      const bool model3d = kind == "model3d";
      const auto reference = value.toMap();
      const auto uri = reference.value("uri").toString();
      row.kind = NodeRowKind::DropZone;
      row.typeName = model3d ? QStringLiteral("model_3d") : QStringLiteral("document");
      if (!model3d) { row.label.clear(); }
      row.placeholder = uri.isEmpty() && reference.value("asset_id").toString().isEmpty();
      row.value = !row.placeholder ? (QUrl(uri).fileName().isEmpty() ? reference.value("asset_id").toString() : QUrl(uri).fileName())
          : model3d ? tr("Drop 3D model (GLB, GLTF)").toUpper() : tr("Click or drop %1").arg(row.typeName).toUpper();
      row.icon = model3d ? QStringLiteral("none") : QStringLiteral("document");
      row.rect = QRectF(inset, y + nm::dropZoneGap, cardWidth - 2 * inset, nm::dropZoneHeight);
      row.fieldY = row.rect.y();
      row.height = row.rect.height();
      y = row.rect.bottom() + nm::inlineRowGap;
    } else if (!connected && (kind == "media" || kind == "media_list")) {
      // A media value is a drop zone that shows its media, as the web image,
      // audio and video properties and their lists.
      y = layoutCardMedia(row, {resourceId(id), type, name, field["mediaType"].toString(), value, kind == "media_list"},
                          y, inset, cardWidth, cardMedia_);
    }
    if (row.conditionalUnavailable) { y += nm::rowHeight; }
    result.rows.append(row);
    end = y;
  }
  if (!contentCard) {
      if (!chipNames.isEmpty() && !first) {
          y += nm::inlineRowGap;
      }
      addModelChips();
  }
  // NodePropertyForm on generic cards and the content card's footer strip.
  const auto addAction = [&](const QString &action, const QString &label, bool right) {
      NodeRow add;
      add.kind = NodeRowKind::Action;
      add.action = action;
      add.label = label;
      QFont font(QStringLiteral("Inter"));
      font.setPixelSize(nm::fontLabel);
      const auto buttonWidth = QFontMetricsF(font).horizontalAdvance(add.label) + nm::iconSize + 4 * nm::chipPadding;
      const auto x = !contentCard && right ? cardWidth - inset - buttonWidth : inset;
      add.rect = QRectF(x, y + nm::actionGap, buttonWidth, nm::actionHeight);
      add.y = add.rect.y();
      add.height = add.rect.height();
      result.rows.append(add);
      y = add.rect.bottom();
      end = y + nm::micro + nm::borderWidth;
  };
  // A provider node's inputs follow its schema, so the shell offers no add buttons.
  // AppNodeContent and DynamicComfySchemaContent have no NodePropertyForm either.
  const bool propertyForm = provider.label.isEmpty() && !comfy && type != QStringLiteral("nodetool.workflows.app_node.App");
  // The Compositor body adds its own image_N inputs with Add another layer.
  if (!result.unknown && meta.supports_dynamic_inputsOr() && !result.subgraph && propertyForm
      && result.body != CardBody::Compositor) {
      addAction(contentCard ? QStringLiteral("addContentInput") : QStringLiteral("addInput"), contentCard ? contentInputLabel(meta) : tr("Add input"), false);
  }
  if (!result.unknown && meta.supports_dynamic_outputsOr() && !result.subgraph && propertyForm) {
      addAction(QStringLiteral("addOutput"), tr("Add output"), true);
  }
  const bool isTriggerCard = !result.unknown && !result.subgraph && !contentCard
      && (meta.extras.value(QStringLiteral("is_trigger")).toBool()
          || type == QLatin1String("nodetool.triggers.ManualTrigger")
          || type == QLatin1String("nodetool.triggers.WebhookTrigger")
          || type == QLatin1String("nodetool.triggers.IntervalTrigger")
          || type == QLatin1String("nodetool.triggers.ScheduleTrigger")
          || type == QLatin1String("nodetool.triggers.FileWatchTrigger")
          || type == QLatin1String("lib.mail.EmailTrigger"));
  if (isTriggerCard) {
      NodeRow fire;
      fire.kind = NodeRowKind::Action;
      fire.action = QStringLiteral("fireTrigger");
      fire.label = tr("Fire");
      QFont font(QStringLiteral("Inter"));
      font.setPixelSize(nm::fontValue);
      font.setWeight(QFont::Medium);
      const auto buttonWidth = std::min(cardWidth - 2 * inset,
                                        std::ceil(QFontMetricsF(font).horizontalAdvance(fire.label))
                                            + nm::iconSize + nm::runButtonGap + 2 * nm::runButtonPadding);
      fire.rect = QRectF(inset, y + nm::actionGap, buttonWidth, nm::runButtonHeight);
      fire.y = fire.rect.y();
      fire.height = fire.rect.height();
      result.rows.append(fire);
      y = fire.rect.bottom();
      end = y + nm::micro + nm::borderWidth;
  }
  // The provider footer: a rule and the caption 2 px below the inputs, at the
  // bottom of the shell's 120 px content column.
  if (!provider.label.isEmpty()) {
      const auto height = nm::borderWidth + 2.0 * nm::schemaFooterPadding + nm::fontValue * 1.4;
      const auto top = std::max(end + nm::schemaFooterPadding, nm::borderWidth + nm::headerHeight + nm::schemaContentMinimum - height);
      NodeRow footer;
      footer.kind = NodeRowKind::Label;
      footer.label = schemaFooterTyped(provider, ui);
      footer.bare = true;
      footer.checked = true;
      footer.rect = QRectF(nm::borderWidth, top, (width > 0 ? width : double(nm::defaultWidth)) - 2 * nm::borderWidth, height);
      footer.y = top;
      footer.height = height;
      result.rows.append(footer);
      // The size below adds the card padding, and the footer meets the bottom border.
      end = footer.rect.bottom() + nm::borderWidth - nm::padding;
  }
  result.outputY.resize(outputs.size());
  // The control handle sits at the bottom center of the card, so it takes no output row.
  int slot = 0;
  double outputsEnd = 0.0;
  for (int i = 0; i < outputs.size(); ++i) {
    if (outputs[i].name == "__control__") { continue; }
    const double handleY = nm::contentTop + nm::rowHeight / 2.0 + slot++ * nm::handleRowStep;
    result.outputY[i] = handleY;
    if (portVisible(id, PortType::Out, QtNodes::PortIndex(i))) {
      outputsEnd = std::max(outputsEnd, handleY + nm::rowHeight / 2.0 + nm::borderWidth);
    }
  }
  // A card without a body row keeps the header and one empty handle row.
  const auto minimum = nm::contentTop + nm::rowHeight + nm::padding + nm::borderWidth;
  result.size = QSize(width > 0 ? int(width) : nm::defaultWidth,
                      int(std::ceil(std::max({end, double(minimum), outputsEnd}) + nm::padding)));
  if (canvasMediaNodes_.contains(resourceId(id))) {
    if (!result.resultRect.isEmpty()) {
      if (result.resultRect.height() < nm::playbackHeight) {
        const auto extra = int(std::ceil(nm::playbackHeight - result.resultRect.height()));
        resizeResultArea(result, extra);
        result.flexHeight += extra;
      }
    } else {
      result.mediaTop = result.size.height();
      result.size.rheight() += nm::playbackHeight + nm::rowHeight;
    }
  }
  else if (result.resultRect.isEmpty() && hasRuntimeOutput(id)) { result.size.rheight() += nm::previewHeight + nm::rowHeight; }
    const auto state = runtimeState(id);
    const bool hasRunningProgress = state.status == "running" && state.total.value_or(0.0) > 0;
    result.runningProgress = result.subgraph && hasRunningProgress;
    if (result.runningProgress) { result.size.rheight() += nm::handleRowStep; }
    result.progressBand = !result.subgraph && hasRunningProgress;
    if (result.progressBand) {
        result.size.rheight() += nm::progressHeight;
    }
    result.addOutput = result.subgraph && meta.supports_dynamic_outputsOr();
    if (result.addOutput) { result.size.rheight() += nm::handleRowStep; }
    if (result.subgraph) { result.size.rheight() += nm::handleRowStep; }
  result.minimumSize = QSize(150, result.size.height());
  const auto natural = result.size.height();
  if (authoredHeightApplies(id, ui)) {
    const int target = std::max(natural, qRound(ui.heightOr()));
    if (result.body == CardBody::Content && !result.resultRect.isEmpty() && target > natural) {
      resizeResultArea(result, target - natural);
      result.flexHeight += target - natural;
    } else {
      result.size.setHeight(target);
    }
  }
  stretchCodeField(result, result.size.height() - natural);
  stretchCardMedia(result, type);
  applyValidationState(nm::contentTop);
  applyRuntimeErrorBanner(nm::contentTop);
  addRenameControls();
  if (ui.collapsedOr()) { result = collapsedLayout(result, ui); }
  return *layouts_.insert(id, result);
}
std::unordered_set<NodeId> WorkflowGraphModel::allNodeIds() const {
  std::unordered_set<NodeId> result;
  for (auto i = nodes_.cbegin(); i != nodes_.cend(); ++i) {
    result.insert(i.key());
  }
  return result;
}
QVector<PortDescriptor> WorkflowGraphModel::typedPorts(NodeId id, PortType type) const {
  if (isReroute(id)) {
    schema::PropertyTypeMetadata anyType;
    anyType.omittedFields_.set();
    anyType = anyType.withType(QStringLiteral("any"));
    return {{type == PortType::In ? QStringLiteral("input_value") : QStringLiteral("output"), {}, std::move(anyType), false}};
  }
  if (isGroup(id) || isComment(id)) { return {}; }
  auto &cache = type == PortType::In ? inputs_ : outputs_;
  if (const auto found = cache.constFind(id); found != cache.cend()) {
    return *found;
  }
  const auto *rawNode = typedNode(id);
  if (!rawNode) { return {}; }
  const auto n = node_editor::withChildPorts(node_editor::withVisibleCodePorts(*rawNode), catalogMap_);
  QVector<PortDescriptor> result;
  QSet<QString> names;
  const auto append = [&result, &names](PortDescriptor port) {
    if (port.name.isEmpty() || names.contains(port.name)) { return; }
    names.insert(port.name);
    result.append(std::move(port));
  };
  if (const auto *metadata = catalogEntry(n.type)) {
    QSet<QString> connectedInputs;
    if (type == PortType::In) {
      for (const auto &edge : incident_.value(n.id)) {
        if (edge.target == n.id) { connectedInputs.insert(edge.targetHandle); }
      }
    }
    const auto ui = uiOf(n);
    const auto data = dataOf(n);
    const auto body = cardBodyForTyped(n.type, metadata);
    const bool bespoke = drawsOwnHandles(body);
    if (type == PortType::In && metadata->properties.has_value()) {
      for (const auto &prop : *metadata->properties) {
        if (n.type == QLatin1String("nodetool.workflows.subgraph.Subgraph") && prop.name == QLatin1String("graph")) { continue; }
        const bool handleOnly = (listContains(metadata->input_fields, prop.name) || vectorContains(ui.exposed_inputs, prop.name))
            && !vectorContains(ui.exposed_inputs_hidden, prop.name) && !exposedLabeledContains(ui, prop.name);
        if (bespoke && !bespokeHandleTyped(body, metadata, prop.name) && !connectedInputs.contains(prop.name)) {
          names.insert(prop.name);
          continue;
        }
        if (!bespoke && !handleOnly && !connectedInputs.contains(prop.name)
            && (!cardField(*metadata, ui, prop.name) || !node_editor::propertyConditionSatisfied(prop, data))) {
          names.insert(prop.name);
          continue;
        }
        PortDescriptor desc;
        desc.name = prop.name;
        desc.title = prop.titleOr();
        if (prop.type.type.isEmpty() && prop.extras.value(QLatin1String("type")).isString()) {
          desc.type.omittedFields_.set();
          desc.type = desc.type.withType(prop.extras.value(QLatin1String("type")).toString());
          desc.typeAsString = true;
        } else {
          desc.type = prop.type;
        }
        append(std::move(desc));
      }
    } else if (type == PortType::Out && metadata->outputs.has_value()) {
      for (const auto &outSlot : *metadata->outputs) {
        PortDescriptor desc;
        desc.name = outSlot.name;
        if (outSlot.type.type.isEmpty() && outSlot.extras.value(QLatin1String("type")).isString()) {
          desc.type.omittedFields_.set();
          desc.type = desc.type.withType(outSlot.extras.value(QLatin1String("type")).toString());
          desc.typeAsString = true;
        } else {
          desc.type = outSlot.type;
        }
        append(std::move(desc));
      }
    }
  }
  if (type == PortType::In) {
    if (const auto &dynIn = n.dynamic_inputs(); dynIn.has_value()) {
      for (const auto &[key, slot] : *dynIn) {
        PortDescriptor desc;
        desc.name = key;
        if (const auto *meta = std::get_if<schema::DynamicSlotMetadata>(&slot)) {
          desc.title = meta->extras.value(QLatin1String("title")).toString();
        }
        desc.type = node_editor::normalizedDynamicPortTypeTyped(slot);
        append(std::move(desc));
      }
    }
  } else {
    if (const auto &dynOut = n.dynamic_outputs(); dynOut.has_value()) {
      for (const auto &[key, slot] : *dynOut) {
        PortDescriptor desc;
        desc.name = key;
        desc.title = slot.extras.value(QLatin1String("title")).toString();
        desc.type = slot;
        append(std::move(desc));
      }
    }
    if (n.type == QLatin1String("nodetool.workflows.subgraph.Subgraph")) {
      if (const auto &authored = rawNode->dynamic_outputs(); authored.has_value()) {
        for (const auto &[key, slot] : *authored) {
          PortDescriptor desc;
          desc.name = key;
          desc.type = slot;
          append(std::move(desc));
        }
      }
    }
  }
  if (type == PortType::In) {
    const auto properties = dynamicPropsOf(n);
    for (auto it = properties.begin(); it != properties.end(); ++it) {
      if (n.type != QLatin1String("nodetool.code.Code") && dynamicOutputsContains(n, it.key())) { continue; }
      schema::PropertyTypeMetadata anyType;
      anyType.omittedFields_.set();
      anyType = anyType.withType(QStringLiteral("any"));
      append({it.key(), {}, std::move(anyType), true});
    }
  }
  // Unknown incident names remain available without changing the document.
  const auto resId = resourceId(id);
  for (const auto &edge : incident_.value(resId)) {
    const auto &endpoint = type == PortType::In ? edge.target : edge.source;
    const auto &handle = type == PortType::In ? edge.targetHandle : edge.sourceHandle;
    if (endpoint == resId) {
      append({handle, {}, {}, false});
    }
  }
  cache.insert(id, result);
  return result;
}
QJsonArray WorkflowGraphModel::ports(NodeId id, PortType type) const { // json-boundary: legacy JSON facade
  QJsonArray out; // json-boundary: legacy JSON facade
  for (const auto &port : typedPorts(id, type)) { out.append(port.toJson()); }
  return out;
}
QJsonObject WorkflowGraphModel::edge(ConnectionId c) const { // json-boundary: legacy JSON facade
  const auto found = typedEdge(c);
  return found.has_value() ? found->toJson() : QJsonObject{}; // json-boundary: legacy JSON facade
}
std::unordered_set<ConnectionId>
WorkflowGraphModel::allConnectionIds(NodeId id) const {
  return adjacency_.value(id);
}
std::unordered_set<ConnectionId>
WorkflowGraphModel::connections(NodeId n, PortType p, PortIndex i) const {
  auto all = allConnectionIds(n);
  std::erase_if(all, [=](auto c) {
    return p == PortType::In ? (c.inNodeId != n || c.inPortIndex != i)
                             : (c.outNodeId != n || c.outPortIndex != i);
  });
  return all;
}
bool WorkflowGraphModel::connectionExists(ConnectionId c) const {
  return allConnectionIds(c.outNodeId).contains(c);
}
bool WorkflowGraphModel::nodeExists(NodeId n) const {
  return nodes_.contains(n);
}
NodeId WorkflowGraphModel::addNode(QString const type) {
  schema::GraphNode n;
  n.omittedFields_.set();
  n = n.withId(QUuid::createUuid().toString(QUuid::Id128)).withType(type);
  schema::GraphNodePosition pos;
  pos.omittedFields_.set();
  pos = pos.withX(0.0).withY(0.0);
  schema::GraphNodeUiProperties ui;
  ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
  n.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
      schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
  QJsonObject data; // json-boundary: dynamic node default property map
  if (const auto *m = catalogEntry(type); m && m->properties.has_value()) {
    for (const auto &property : *m->properties) {
      if (property.default_.has_value()) {
        data.insert(property.name, *property.default_);
      }
    }
  }
  n.data = QJsonValue{data}; // json-boundary: dynamic node default property map
  if (commit) {
    commit({{"op", "addNode"}, {"node", n.toJson()}});
  }
  return InvalidNodeId;
}
bool WorkflowGraphModel::connectionPossible(ConnectionId c) const {
  if (validateConnection) {
    auto candidate = edge(c);
    return !candidate.isEmpty() && validateConnection(candidate);
  }
  if (!typedEdge(c).has_value() || connectionExists(c) || c.inNodeId == c.outNodeId ||
      !connections(c.inNodeId, PortType::In, c.inPortIndex).empty()) {
    return false;
  }
  auto a =
      portData(c.outNodeId, PortType::Out, c.outPortIndex, PortRole::DataType)
          .toString();
  auto b = portData(c.inNodeId, PortType::In, c.inPortIndex, PortRole::DataType)
               .toString();
  return !a.isEmpty() && !b.isEmpty() &&
         (a == b || a == "any" || b == "any");
}
void WorkflowGraphModel::addConnection(ConnectionId c) {
  if (connectionPossible(c) && commit) {
    if (auto e = typedEdge(c)) {
      e->id = schema::Nullable<QString>{QUuid::createUuid().toString(QUuid::Id128)};
      commit({{"op", "addEdge"}, {"edge", e->toJson()}});
    }
  }
}
bool WorkflowGraphModel::isGroup(NodeId id) const { return groupIds_.contains(id); }
bool WorkflowGraphModel::isReroute(NodeId id) const {
  const auto *node = typedNode(id);
  return node && node->type == QLatin1String("nodetool.control.Reroute");
}
QString WorkflowGraphModel::rerouteHandleType(NodeId id) const { return displayTypes_.rerouteHandles.value(resourceId(id),"any"); }
QString WorkflowGraphModel::effectiveSourceType(NodeId id, PortIndex port) const {
  const auto output = typedPorts(id, PortType::Out);
  if (port >= unsigned(output.size())) { return "any"; }
  return displayTypes_.sources.value(displayPortKey(resourceId(id), output[int(port)].name), "any");
}
QColor WorkflowGraphModel::wirePortColor(ConnectionId id, PortType side) const {
  const auto source = effectiveSourceType(id.outNodeId, id.outPortIndex);
  if (side == PortType::Out) { return typeColor(source); }
  const auto input = typedPorts(id.inNodeId, PortType::In);
  if (id.inPortIndex >= unsigned(input.size())) { return typeColor("any"); }
  const auto &port = input[int(id.inPortIndex)];
  const auto *inNode = typedNode(id.inNodeId);
  if (inNode && forwardDisplayInput(inNode->type, port.name)) { return typeColor(source); }
  return typeColor(port.type.type);
}
bool WorkflowGraphModel::isComment(NodeId id) const {
  const auto *node = typedNode(id);
  return node && (node->type == QLatin1String("nodetool.workflows.base_node.Comment")
                  || node->type == QLatin1String("nodetool.workflows.Comment"));
}
QVariantMap WorkflowGraphModel::inlineDescriptor(NodeId id, const QString &name) const {
  if (readOnly_ || !nodeExists(id) || inlineFieldRect(id, name).isEmpty()) { return {}; }
  if (name == QLatin1String(painterColorControl)) {
    // The Painter's color is a card value. The color editor needs room for its presets.
    return {{"name", name}, {"label", QObject::tr("Brush color")}, {"kind", QStringLiteral("color")},
            {"value", QVariantMap{{"type", QStringLiteral("color")}, {"value", painterView(id).color}}}, {"hasValue", true},
            {"editable", true}, {"connected", false}, {"minimumWidth", node_metrics::colorEditorWidth}};
  }
  if (isCropControl(name)) {
    // The Crop body's aspect select and size boxes edit card values, not properties.
    for (const auto &row : layout(id).rows) {
      if (row.propertyName != name) { continue; }
      const bool aspect = name == QLatin1String(cropAspectControl);
      QVariantList options;
      for (int i = 0; aspect && i < row.optionValues.size(); ++i) { options.append(QVariantMap{{"label", row.options.value(i)}, {"value", row.optionValues[i]}}); }
      const auto edges = cropEdges(row);
      const auto value = aspect ? QVariant(row.optionValues.value(int(row.options.indexOf(row.value)))) 
                                : QVariant(name == QLatin1String(cropWidthControl) ? edges.width() : edges.height());
      return {{"name", name}, {"label", aspect ? QObject::tr("Aspect ratio") : name == QLatin1String(cropWidthControl) ? QObject::tr("Crop width") : QObject::tr("Crop height")},
              {"kind", aspect ? QStringLiteral("choice") : QStringLiteral("integer")}, {"value", value}, {"hasValue", true}, {"editable", true},
              {"connected", false}, {"options", options}, {"min", aspect ? QVariant{} : QVariant(1.0)},
              {"max", aspect ? QVariant{} : QVariant(name == QLatin1String(cropWidthControl) ? row.minimum : row.maximum)}, {"step", 1.0}};
    }
    return {};
  }
  const auto *node = typedNode(id);
  if (!node) { return {}; }
  if (name.startsWith(QStringLiteral("@compositor:blend:"))) {
    // LayerRow's blend select edits one entry of the layers property.
    const auto index = name.section(':', 2).toInt();
    QVariantList options;
    for (const auto &[mode, label] : compositorBlendModes()) { options.append(QVariantMap{{"label", label}, {"value", mode}}); }
    return {{"name", name}, {"label", QObject::tr("Layer %1 blend mode").arg(index + 1)}, {"kind", QStringLiteral("choice")},
            {"value", compositorLayersTyped(*node).value(index).blend}, {"hasValue", true}, {"editable", true},
            {"connected", false}, {"options", options}};
  }
  const auto *metaPtr = typedMetadata(id);
  const schema::NodeMetadata emptyMeta;
  for (const auto &value : node_editor::propertyFields(*node, metaPtr ? *metaPtr : emptyMeta, edges_)) {
    const auto field = value.toMap();
    if (field["name"].toString() != name || !field["editable"].toBool() || field["connected"].toBool()) { continue; }
    // A bespoke select offers its body's choices, such as Get Variable's Set Variable names.
    for (const auto &row : layout(id).rows) {
      if (row.propertyName != name || !row.choice || row.optionValues.isEmpty() || row.kind != NodeRowKind::Field) { continue; }
      QVariantList options;
      for (int i = 0; i < row.optionValues.size(); ++i) { options.append(QVariantMap{{"label", row.options.value(i)}, {"value", row.optionValues[i]}}); }
      auto choice = field;
      choice["kind"] = QStringLiteral("choice");
      choice["options"] = options;
      return choice;
    }
    // A Workflow or App node picks its source from the server's list.
    const auto picker = childPicker(node->type);
    if (!picker.property.isEmpty() && name == picker.property) {
      auto select = field;
      select["kind"] = picker.kind;
      select["label"] = picker.label;
      select["value"] = childPickerReference(picker, dataOf(*node));
      return select;
    }
    const auto kind = field["kind"].toString();
    // A color swatch on a card opens the ColorPicker popover, which needs room for its presets.
    if (kind == "color") {
      auto color = field;
      color["minimumWidth"] = node_metrics::colorEditorWidth;
      return color;
    }
    if (!documentConstantKind(node->type, name).isEmpty()) { return {}; }
    if (kind == "text" || kind == "multiline" || kind == "number" || kind == "integer" || kind == "choice" || kind == "boolean" || kind == "model"
        || kind == "image_size" || kind == "document_ref" || inlineResource(kind) || inlineStructured(field)) { return field; }
  }
  return {};
}
void WorkflowGraphModel::setPreviewTab(NodeId id, const QString &tab) {
    const auto resource = resourceId(id);
    if (resource.isEmpty() || previewTabs_.value(resource) == tab) {
        return;
    }
    previewTabs_.insert(resource, tab);
    refreshRuntimeNode(resource);
}
void WorkflowGraphModel::toggleListItem(NodeId id, int index) {
    const auto resource = resourceId(id);
    if (resource.isEmpty() || index < 0) {
        return;
    }
    auto &expanded = expandedListItems_[resource];
    if (!expanded.remove(index)) {
        expanded.insert(index);
    }
    refreshRuntimeNode(resource);
}
void WorkflowGraphModel::setDimensionsLinked(NodeId id, bool linked) {
    const auto resource = resourceId(id);
    const auto *node = typedNode(id);
    if (!node || resource.isEmpty() || dimensionsLinked(id) == linked) {
        return;
    }
    const auto data = dataOf(*node);
    const auto *meta = typedMetadata(id);
    double width = 0;
    double height = 0;
    if (meta && meta->properties.has_value()) {
        for (const auto &property : *meta->properties) {
            if (property.name == QLatin1String("width")) {
                width = data.value(QLatin1String("width")).toDouble(property.default_.has_value() ? property.default_->toDouble() : 0.0);
            } else if (property.name == QLatin1String("height")) {
                height = data.value(QLatin1String("height")).toDouble(property.default_.has_value() ? property.default_->toDouble() : 0.0);
            }
        }
    }
    // ResizeImageBody records the ratio when the lock closes and only while both sides are set.
    if (linked) {
        dimensionLinks_.insert(resource, width > 0 && height > 0 ? width / height : 0.0);
    } else {
        dimensionLinks_.remove(resource);
    }
    refreshRuntimeNode(resource);
}
QJsonObject WorkflowGraphModel::propertyCommand(NodeId id, const QString &name, const QJsonValue &value) const { // json-boundary: document command payload
    const auto resource = resourceId(id);
    QJsonObject command{{"op", "setProperty"}, {"id", resource}, {"name", name}, {"value", value}}; // json-boundary: document command payload
    const auto aspect = dimensionLinks_.value(resource);
    const auto body = layout(id).body;
    if (aspect <= 0 || (name != "width" && name != "height") || !value.isDouble()
        || (body != CardBody::ResizeImage && body != CardBody::Resize)) {
        return command;
    }
    const auto *node = typedNode(id);
    const auto mode = node ? dataOf(*node).value(QLatin1String("mode")).toString(QStringLiteral("dimensions")) : QStringLiteral("dimensions");
    // ResizeBody keeps each side at least 1, and ResizeImageBody allows 0 in its Dimensions mode.
    const auto minimum = body == CardBody::ResizeImage && mode == QStringLiteral("dimensions") ? 0.0 : 1.0;
    const auto entered = std::max(minimum, std::round(value.toDouble()));
    const auto other = std::max(minimum, std::round(name == "width" ? entered / aspect : entered * aspect));
    const auto otherName = name == "width" ? QStringLiteral("height") : QStringLiteral("width");
    return {{"op", "batch"}, {"commands", QJsonArray{ // json-boundary: document command payload
        QJsonObject{{"op", "setProperty"}, {"id", resource}, {"name", name}, {"value", entered}}, // json-boundary: document command payload
        QJsonObject{{"op", "setProperty"}, {"id", resource}, {"name", otherName}, {"value", other}}}}}; // json-boundary: document command payload
}
QJsonObject WorkflowGraphModel::cropControlCommand(NodeId id, const QString &name, const QVariant &value) const { // json-boundary: document command payload
    for (const auto &row : layout(id).rows) {
        if (row.propertyName != QLatin1String(cropWidthControl)) { continue; }
        const auto crop = cropEdges(row);
        const auto next = cropControlled(name, value, crop, QSizeF(row.minimum, row.maximum), row.step);
        if (next == crop) { return {}; }
        const auto resource = resourceId(id);
        QJsonArray commands; // json-boundary: document command payload
        for (const auto &[edge, number] : {std::pair{"left", next.left()}, std::pair{"top", next.top()},
                                           std::pair{"right", next.right()}, std::pair{"bottom", next.bottom()}}) {
            commands.append(QJsonObject{{"op", "setProperty"}, {"id", resource}, {"name", QLatin1String(edge)}, {"value", number}}); // json-boundary: document command payload
        }
        return {{"op", "batch"}, {"commands", commands}};
    }
    return {};
}
QImage WorkflowGraphModel::paintMask(const QString &resource, const QJsonObject &data) const { // json-boundary: dynamic node data map
    const auto mask = data.value(QStringLiteral("mask_data")).toString();
    const auto cached = paintMasks_.constFind(resource);
    if (cached != paintMasks_.cend() && cached->first == mask) { return cached->second; }
    QImage image;
    if (!mask.isEmpty()) { image.loadFromData(QByteArray::fromBase64(mask.toLatin1()), "PNG"); }
    paintMasks_.insert(resource, {mask, image});
    return image;
}
PainterView WorkflowGraphModel::painterView(NodeId id) const { return painters_.value(resourceId(id)); }
void WorkflowGraphModel::writePaintMask(NodeId id, const QString &mask, const QImage &image) {
    const auto resource = resourceId(id);
    paintMasks_.insert(resource, {mask, image});
    if (commit) { commit(propertyCommand(id, QStringLiteral("mask_data"), mask)); }
}
void WorkflowGraphModel::painterAction(NodeId id, const QString &action, const QString &value) {
    const auto *node = typedNode(id);
    if (readOnly_ || !node) { return; }
    const auto resource = resourceId(id);
    auto &view = painters_[resource];
    const auto current = dataOf(*node).value(QStringLiteral("mask_data")).toString();
    const auto push = [](QStringList &stack, const QString &mask) {
        stack.append(mask);
        while (stack.size() > painterHistory) { stack.removeFirst(); }
    };
    if (action == QStringLiteral("painterTool")) {
        view.eraser = value == QStringLiteral("eraser");
        refreshRuntimeNode(resource);
    } else if (action == QStringLiteral("painterUndo") || action == QStringLiteral("painterRedo")) {
        const bool undo = action == QStringLiteral("painterUndo");
        auto &from = undo ? view.undo : view.redo;
        if (from.isEmpty()) { return; }
        const auto previous = from.takeLast();
        push(undo ? view.redo : view.undo, current);
        QImage image;
        if (!previous.isEmpty()) { image.loadFromData(QByteArray::fromBase64(previous.toLatin1()), "PNG"); }
        writePaintMask(id, previous, image);
    } else if (action == QStringLiteral("painterClear")) {
        push(view.undo, current);
        view.redo.clear();
        writePaintMask(id, {}, {});
    }
}
void WorkflowGraphModel::compositorAction(NodeId id, const QString &action, int index) {
    const auto *node = typedNode(id);
    if (readOnly_ || !node || !commit) { return; }
    const auto resource = resourceId(id);
    const auto keys = compositorLayerKeysTyped(*node);
    auto layers = compositorLayersTyped(*node);
    if (action == QStringLiteral("compositorAdd")) {
        // nextImageIndex: one past the highest image_N.
        int next = 0;
        for (const auto &key : keys) { next = std::max(next, key.section('_', 1).toInt() + 1); }
        layers.append(CompositorLayer{});
        commit({{"op", "batch"}, {"commands", QJsonArray{ // json-boundary: document command payload
            QJsonObject{{"op", "addDynamicInput"}, {"id", resource}, {"name", QStringLiteral("image_%1").arg(next)}}, // json-boundary: document command payload
            propertyCommand(id, QStringLiteral("layers"), compositorLayersJson(layers))}}});
        return;
    }
    if (index < 0 || index >= keys.size()) { return; }
    if (action == QStringLiteral("compositorVisible")) {
        layers[index].visible = !layers[index].visible;
        commit(propertyCommand(id, QStringLiteral("layers"), compositorLayersJson(layers)));
    } else if (action == QStringLiteral("compositorDelete")) {
        // The remaining states stay aligned to the remaining sorted inputs.
        layers.remove(index);
        commit({{"op", "batch"}, {"commands", QJsonArray{ // json-boundary: document command payload
            propertyCommand(id, QStringLiteral("layers"), compositorLayersJson(layers)),
            QJsonObject{{"op", "removeDynamicInput"}, {"id", resource}, {"name", keys[index]}}}}}); // json-boundary: document command payload
    }
}
void WorkflowGraphModel::finishPaintStroke(NodeId id, const QImage &stroke) {
    const auto *node = typedNode(id);
    if (readOnly_ || !node || stroke.isNull()) { return; }
    const auto resource = resourceId(id);
    auto &view = painters_[resource];
    const auto data = dataOf(*node);
    const auto current = data.value(QStringLiteral("mask_data")).toString();
    const auto image = paintedMask(paintMask(resource, data), stroke, stroke.size(), view.opacity, view.eraser);
    QByteArray bytes;
    QBuffer buffer(&bytes);
    buffer.open(QIODevice::WriteOnly);
    image.save(&buffer, "PNG");
    view.undo.append(current);
    while (view.undo.size() > painterHistory) { view.undo.removeFirst(); }
    view.redo.clear();
    writePaintMask(id, QString::fromLatin1(bytes.toBase64()), image);
}
void WorkflowGraphModel::setCardControl(NodeId id, const QString &name, const QVariant &value) {
    const auto *node = typedNode(id);
    if (readOnly_ || !node) { return; }
    if (isPainterControl(name)) {
        auto &view = painters_[resourceId(id)];
        if (name == QLatin1String(painterSizeControl)) { view.size = std::clamp(std::round(value.toDouble()), 1.0, 256.0); }
        else if (name == QLatin1String(painterOpacityControl)) { view.opacity = std::clamp(value.toDouble(), 0.0, 1.0); }
        else if (name == QLatin1String(painterFadeControl)) { view.fade = std::clamp(value.toDouble(), 0.0, 1.0); }
        else {
            // ColorPropertyEditor commits a {type: "color", value} object.
            const auto color = value.typeId() == QMetaType::QVariantMap ? value.toMap().value(QStringLiteral("value")).toString() : value.toString();
            if (QColor::isValidColorName(color)) { view.color = color; }
        }
        refreshRuntimeNode(resourceId(id));
        return;
    }
    if (isCompositorControl(name)) {
        auto layers = compositorLayersTyped(*node);
        const auto index = name.section(':', 2).toInt();
        if (index < 0 || index >= layers.size()) { return; }
        if (name.startsWith(QStringLiteral("@compositor:opacity:"))) { layers[index].opacity = std::clamp(value.toDouble(), 0.0, 1.0); }
        else { layers[index].blend = value.toString(); }
        if (commit) { commit(propertyCommand(id, QStringLiteral("layers"), compositorLayersJson(layers))); }
        return;
    }
    if (!isCropControl(name)) { return; }
    // handleAspectChange sets the aspect, then fits the crop to it.
    const auto command = cropControlCommand(id, name, value);
    if (name == QLatin1String(cropAspectControl)) { setPreviewTab(id, value.toString()); }
    if (!command.isEmpty() && commit) { commit(command); }
}
QJsonObject WorkflowGraphModel::addDataframeColumnCommand(NodeId id, const QString &name) const { // json-boundary: document command payload
    const auto *node = typedNode(id);
    const auto data = node ? dataOf(*node) : QJsonObject{}; // json-boundary: dynamic node data map
    QJsonObject frame = data.contains(name) ? data.value(name).toObject() : QJsonObject{}; // json-boundary: dynamic dataframe property payload
    if (!data.contains(name)) {
        if (const auto *meta = typedMetadata(id); meta && meta->properties.has_value()) {
            for (const auto &declared : *meta->properties) {
                if (declared.name == name && declared.default_.has_value()) { frame = declared.default_->toObject(); }
            }
        }
    }
    if (!frame.contains("type")) { frame["type"] = QStringLiteral("dataframe"); }
    auto columns = frame["columns"].toArray();
    QSet<QString> taken;
    for (const auto &column : columns) { taken.insert(column.toObject()["name"].toString()); }
    int index = 1;
    while (taken.contains(QStringLiteral("Column %1").arg(index))) { ++index; }
    columns.append(QJsonObject{{"name", QStringLiteral("Column %1").arg(index)}, {"data_type", "string"}, {"description", ""}}); // json-boundary: dynamic dataframe column entry
    frame["columns"] = columns;
    return propertyCommand(id, name, frame);
}
int WorkflowGraphModel::dropZoneAt(NodeId id, const QPointF &point) const {
    if (readOnly_ || !nodeExists(id)) {
        return -1;
    }
    const auto &rows = layout(id).rows;
    for (int i = 0; i < rows.size(); ++i) {
        // A list's zone appends files, which the canvas does not do yet. A Collection's zone does.
        if (rows[i].kind == NodeRowKind::DropZone && (!rows[i].mediaList || layout(id).body == CardBody::Collection)
            && rows[i].rect.contains(point)) {
            return i;
        }
    }
    return -1;
}
bool WorkflowGraphModel::portVisible(NodeId id, PortType side, PortIndex index) const {
  if (side == PortType::None) { return false; }
  const auto declarations = typedPorts(id, side);
  if (index >= unsigned(declarations.size())) { return false; }
  const auto &name = declarations[int(index)].name;
  if (name == "__control__" || isReroute(id)) { return true; }
  const auto *node = typedNode(id);
  if (!node) { return false; }
  const auto *meta = typedMetadata(id);
  const auto body = cardBodyForTyped(node->type, meta);
  if (side == PortType::Out) { return body != CardBody::Output; }
  if (drawsOwnHandles(body)) {
    return bespokeHandleTyped(body, meta, name)
        || (body == CardBody::Prompt && (dynamicPropsOf(*node).contains(name)
            || dynamicInputsContains(*node, name)));
  }
  if (body == CardBody::Content) {
    const auto ui = uiOf(*node);
    if (vectorContains(ui.exposed_inputs_hidden, name)) { return false; }
    return (meta && cardField(*meta, ui, name))
        || (meta && listContains(meta->input_fields, name)) || vectorContains(ui.exposed_inputs, name)
        || dynamicInputsContains(*node, name) || dynamicPropsOf(*node).contains(name);
  }
  const auto &type = node->type;
  if (compositeHiddenProperty(type, name)) { return false; }
  // AppLoader replaces the app_id field, which has no handle.
  if (type == QStringLiteral("nodetool.workflows.app_node.App") && name == QStringLiteral("app_id")) { return false; }
  // DynamicComfySchemaContent shows only the inputs the workflow derives.
  if (comfySchemaNode(type)) {
    return dynamicInputsContains(*node, name) || dynamicPropsOf(*node).contains(name);
  }
  return true;
}

bool WorkflowGraphModel::wireVisible(ConnectionId id) const {
  return (id.outNodeId == InvalidNodeId || portVisible(id.outNodeId, PortType::Out, id.outPortIndex))
      && (id.inNodeId == InvalidNodeId || portVisible(id.inNodeId, PortType::In, id.inPortIndex));
}

QRectF WorkflowGraphModel::inlineFieldRect(NodeId id, const QString &name) const {
  const auto &card = layout(id);
  const auto inset = node_metrics::borderWidth + node_metrics::padding;
  for (const auto &row : card.rows) {
    // An action button names its property but is not that property's editor.
    if (row.propertyName != name || name.isEmpty() || row.kind == NodeRowKind::Action) { continue; }
    // Bespoke controls carry their bounds. Sliders, mode switches and drop zones take pointer input on the canvas.
    if (row.kind == NodeRowKind::Slider || row.kind == NodeRowKind::Segmented || row.kind == NodeRowKind::DropZone
        || row.kind == NodeRowKind::Knob || row.kind == NodeRowKind::Waveform) { return {}; }
    if (!row.rect.isEmpty()) { return row.rect; }
    if (row.kind == NodeRowKind::Field || row.kind == NodeRowKind::Multiline) { return QRectF(inset, row.fieldY, card.size.width() - 2 * inset, row.height); }
    if (row.kind == NodeRowKind::Number) { return QRectF(card.size.width() / 2.0, row.y, card.size.width() / 2.0 - inset, node_metrics::rowHeight); }
    if (row.kind == NodeRowKind::Toggle) { return QRectF(card.size.width() - inset - 32, row.y, 32, node_metrics::rowHeight); }
  }
  return {};
}
QVector<NodeId> WorkflowGraphModel::descendants(NodeId id) const {
  QVector<NodeId> result = children_.value(id);
  QSet<NodeId> visited{id};
  for (qsizetype i = 0; i < result.size(); ++i) {
    if (visited.contains(result[i])) { continue; }
    visited.insert(result[i]);
    for (const auto child : children_.value(result[i])) {
      if (!visited.contains(child)) { result.append(child); }
    }
  }
  return result;
}
void WorkflowGraphModel::moveDescendants(const QHash<NodeId, QPointF> &before) {
  if (std::ranges::none_of(groupIds_, [&](NodeId id) {
        return before.contains(id) && before.value(id) != positions_.value(id);
      })) { return; }
  QVector<NodeId> pending;
  QSet<NodeId> visited;
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) {
    const auto parent = ids_.value(parentIdOf(it.value().get()), InvalidNodeId);
    if (!nodeExists(parent) || !isGroup(parent)) { pending.append(it.key()); }
  }
  for (qsizetype i = 0; i < pending.size(); ++i) {
    const auto id = pending[i];
    if (visited.contains(id)) { continue; }
    visited.insert(id);
    const auto *node = typedNode(id);
    const auto parent = node ? ids_.value(parentIdOf(*node), InvalidNodeId) : InvalidNodeId;
    const auto inherited = positions_.value(parent) - before.value(parent);
    // The canvas already moves selected descendants. Only inherit when this item
    // did not move itself, so a parent and child selection never doubles motion.
    if (before.contains(parent) && positions_.value(id) == before.value(id) && !inherited.isNull()) {
      positions_[id] += inherited;
      emit nodePositionUpdated(id);
    }
    pending += children_.value(id);
  }
}
QJsonValue WorkflowGraphModel::comment(NodeId id) const { // json-boundary: comment markdown or Lexical JSON payload
  const auto *node = typedNode(id);
  return node ? dataOf(*node).value(QLatin1String("comment")) : QJsonValue{}; // json-boundary: comment markdown or Lexical JSON payload
}
bool WorkflowGraphModel::bypassed(NodeId id) const {
  return typedUiProperties(id).bypassedOr();
}
bool WorkflowGraphModel::collapsed(NodeId id) const {
  return !isGroup(id) && !isComment(id) && !isReroute(id) && typedUiProperties(id).collapsedOr();
}
QVariant WorkflowGraphModel::nodeData(NodeId id, NodeRole r) const {
  const auto *n = typedNode(id);
  switch (r) {
  case NodeRole::Caption:
    return n ? layout(id).title : QString();
  case NodeRole::Type:
    return n ? n->type : QString();
  case NodeRole::CaptionVisible:
    return true;
  case NodeRole::Position: {
    return positions_.value(id);
  }
  case NodeRole::InPortCount:
    return unsigned(typedPorts(id, PortType::In).size());
  case NodeRole::OutPortCount:
    return unsigned(typedPorts(id, PortType::Out).size());
  case NodeRole::Size:
    return n ? layout(id).size : QSize();
  default:
    return {};
  }
}
bool WorkflowGraphModel::setNodeData(NodeId id, NodeRole r, QVariant v) {
  if (readOnly_ || !nodeExists(id)) { return false; }
  if (r == NodeRole::Size) {
    if (isReroute(id)) { return false; }
    const auto size = v.toSize();
    if (size.width() <= 0 || size.height() <= 0) { return false; }
    auto node = nodes_.value(id).get();
    auto ui = uiOf(node);
    ui.width = schema::Nullable<double>{double(size.width())};
    ui.height = schema::Nullable<double>{double(size.height())};
    ui.extras.remove(QLatin1String("width"));
    ui.extras.remove(QLatin1String("height"));
    markHandSizedTyped(id, ui);
    node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
        schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
    nodes_.insert(id, schema::Box<schema::GraphNode>{std::move(node)});
    layouts_.remove(id);
    emit nodeUpdated(id);
    return true;
  }
  if (r != NodeRole::Position) { return false; }
  const auto p = v.toPointF();
  const auto delta = p - positions_.value(id);
  if (delta.isNull()) { return true; }
  positions_[id] = p;
  auto node = nodes_.value(id).get();
  auto ui = uiOf(node);
  const auto parent = ids_.value(parentIdOf(node), InvalidNodeId);
  const auto local = p - positions_.value(parent);
  schema::GraphNodePosition pos;
  pos.omittedFields_.set();
  pos = pos.withX(local.x()).withY(local.y());
  ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
  ui.extras.remove(QLatin1String("position"));
  node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
      schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
  nodes_.insert(id, schema::Box<schema::GraphNode>{std::move(node)});
  emit nodePositionUpdated(id);
  return true;
}
QVariant WorkflowGraphModel::portData(NodeId id, PortType p, PortIndex i,
                                      PortRole r) const {
  const auto list = typedPorts(id, p);
  if (i >= unsigned(list.size())) {
    return {};
  }
  const auto &port = list[int(i)];
  if (r == PortRole::CaptionVisible) {
    return true;
  }
  if (r == PortRole::Caption) {
    return !port.title.isEmpty() ? port.title : displayName(port.name);
  }
  if (r == PortRole::ConnectionPolicyRole) {
    return QVariant::fromValue(p == PortType::In ? ConnectionPolicy::One
                                                 : ConnectionPolicy::Many);
  }
  if (r == PortRole::DataType) {
    return port.type.type;
  }
  return {};
}
bool WorkflowGraphModel::deleteConnection(ConnectionId c) {
  const auto wanted = typedEdgeRecord(c);
  if (!wanted.has_value()) { return false; }
  return commit && commit({{"op", "removeEdge"}, {"id", edgeIdOf(*wanted)}});
}
bool WorkflowGraphModel::deleteNode(NodeId id) {
  return commit &&
         commit({{"op", "removeNodes"}, {"ids", QJsonArray{resourceId(id)}}}); // json-boundary: document command payload
}
} // namespace nodetool
