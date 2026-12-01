#include "ChildPorts.h"
#include <QHash>
#include <QPointF>
#include <QQueue>
#include <QRegularExpression>
#include <QSet>
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {
namespace {
// The Comfy graph helpers of packages/protocol/src/comfy-graph.ts.
bool isComfyNodeType(const QString &type) { return type.startsWith(QStringLiteral("comfy.")); }
bool isComfyBoundaryNodeType(const QString &type) {
  return type.startsWith(QStringLiteral("nodetool.input.")) || type.startsWith(QStringLiteral("nodetool.output."));
}
bool isComfyNodeList(const schema::Rows<schema::GraphNode> &nodes) {
  static const QSet<QString> editorOnly{
      QStringLiteral("nodetool.workflows.base_node.Comment"), QStringLiteral("nodetool.workflows.base_node.Group"),
      QStringLiteral("nodetool.workflows.base_node.Preview"), QStringLiteral("nodetool.control.Reroute")};
  int comfy = 0;
  for (const auto &box : nodes) {
    const auto &type = box.get().type;
    if (editorOnly.contains(type) || isComfyBoundaryNodeType(type)) { continue; }
    if (!isComfyNodeType(type)) { return false; }
    ++comfy;
  }
  return comfy > 0;
}
QJsonObject comfyNodeValues(const schema::GraphNode &node) { // json-boundary: opaque node property map
  const auto props = node.extras.value(QLatin1String("properties"));
  if (props.isObject()) { return props.toObject(); }
  return node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: opaque node property map
}
QString comfyPromptField(const schema::GraphNode &node) {
  const auto values = comfyNodeValues(node);
  if (node.type.startsWith(QStringLiteral("comfy.PrimitiveString")) && values["value"].isString()) {
    return QStringLiteral("value");
  }
  for (const auto *field : {"text", "prompt", "tags", "caption"}) {
    if (values[QLatin1String(field)].isString()) { return QLatin1String(field); }
  }
  return {};
}
// The node that holds the positive prompt: upstream from the `positive`
// socket, or the only text encoder of a graph without one.
std::optional<schema::Box<schema::GraphNode>> comfyPositivePrompt(const schema::Rows<schema::GraphNode> &nodes,
                                                                  const schema::Rows<schema::GraphEdge> &edges,
                                                                  QString &field) {
  QHash<QString, schema::Box<schema::GraphNode>> byId;
  for (const auto &box : nodes) { byId.insert(box.get().id, box); }
  QQueue<QString> pending;
  for (const auto &box : edges) {
    const auto &edge = box.get();
    if (edge.targetHandle == QLatin1String("positive")) { pending.enqueue(edge.source); }
  }
  QSet<QString> seen;
  while (!pending.isEmpty()) {
    const auto id = pending.dequeue();
    if (seen.contains(id)) { continue; }
    seen.insert(id);
    const auto found = byId.constFind(id);
    if (found == byId.cend()) { continue; }
    field = comfyPromptField(found->get());
    if (!field.isEmpty()) { return *found; }
    for (const auto &box : edges) {
      const auto &edge = box.get();
      if (edge.target == id) { pending.enqueue(edge.source); }
    }
  }
  std::optional<schema::Box<schema::GraphNode>> only;
  int encoders = 0;
  for (const auto &box : nodes) {
    const auto &node = box.get();
    if (isComfyNodeType(node.type) && node.type.contains(QStringLiteral("TextEncode")) && !comfyPromptField(node).isEmpty()) {
      only = box;
      ++encoders;
    }
  }
  field = encoders == 1 && only ? comfyPromptField(only->get()) : QString();
  return encoders == 1 ? only : std::nullopt;
}
QString comfySaveKind(const QString &classType) {
  static const QRegularExpression save(QStringLiteral("^(Save|VHS_VideoCombine)"));
  static const QRegularExpression image(QStringLiteral("Image|WEBP|PNG"));
  if (!save.match(classType).hasMatch()) { return {}; }
  if (classType.contains(QStringLiteral("Video"))) { return QStringLiteral("video"); }
  if (classType.contains(QStringLiteral("Audio"))) { return QStringLiteral("audio"); }
  return image.match(classType).hasMatch() ? QStringLiteral("image") : QString();
}
QPointF comfyNodePosition(const schema::GraphNode &node) {
  if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
    const auto &ui = node.ui_properties->value->get();
    if (ui.position.has_value()) {
      const auto &pos = ui.position->get();
      if (pos.has(schema::GraphNodePosition::Field::X) && pos.has(schema::GraphNodePosition::Field::Y)) {
        return {pos.x, pos.y};
      }
    }
  }
  return {0.0, 0.0};
}
QHash<QString, schema::NodeMetadata> decodeMetadataMap(const QJsonArray &metadata) { // json-boundary: decode wire metadata array
  QHash<QString, schema::NodeMetadata> out;
  for (const auto &value : metadata) {
    auto entry = schema::NodeMetadata::fromJson(value.toObject());
    const auto key = entry.node_typeOr(entry.extras.value(QLatin1String("type")).toString());
    out.insert(key, std::move(entry));
  }
  return out;
}
} // namespace

bool isComfyGraph(const schema::Graph &graph) { return isComfyNodeList(graph.nodes); }

schema::Graph exposeComfyInterface(const schema::Graph &graph) {
  if (!isComfyNodeList(graph.nodes)) { return graph; }
  for (const auto &box : graph.nodes) {
    if (isComfyBoundaryNodeType(box.get().type)) { return graph; }
  }
  QList<schema::Box<schema::GraphNode>> added;
  QList<schema::Box<schema::GraphEdge>> addedEdges;
  QHash<QString, int> counts;
  const auto uniqueName = [&counts](const QString &base) {
    const auto count = ++counts[base];
    return count == 1 ? base : QStringLiteral("%1_%2").arg(base).arg(count);
  };
  const auto boundary = [](const QString &id, const QString &type, const QJsonObject &values, const schema::GraphNode &target, // json-boundary: dynamic boundary node data
                           double dx) {
    const auto position = comfyNodePosition(target);
    schema::GraphNodePosition pos;
    pos.x = position.x() + dx;
    pos.y = position.y();
    schema::GraphNodeUiProperties ui;
    ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
    ui.width = schema::Nullable<double>{280.0};
    schema::GraphNode n;
    n.omittedFields_.set();
    n = n.withId(id).withType(type);
    n.data = QJsonValue{values}; // json-boundary: dynamic boundary node data
    n.extras.insert(QStringLiteral("properties"), values);
    n.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
        schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
    n.editCold([](auto &cold) {
      cold.dynamic_properties = QJsonValue{QJsonObject{}}; // json-boundary: empty dynamic properties map
      cold.dynamic_outputs = schema::Map<schema::PropertyTypeMetadata>{};
    });
    return schema::Box<schema::GraphNode>{std::move(n)};
  };
  const auto makeBoundaryEdge = [](const QString &id, const QString &source, const QString &sourceHandle,
                                   const QString &target, const QString &targetHandle) {
    schema::GraphEdge e;
    e.omittedFields_.set();
    e.id = schema::Nullable<QString>{id};
    e = e.withSource(source).withSourceHandle(sourceHandle).withTarget(target).withTargetHandle(targetHandle);
    e.ui_properties = schema::Nullable<schema::Map<QString>>{std::nullopt};
    return schema::Box<schema::GraphEdge>{std::move(e)};
  };
  const auto addInput = [&](const schema::GraphNode &target, const QString &field, const QString &type, const QString &name,
                            const QJsonValue &value) { // json-boundary: dynamic input seed value
    const auto id = QStringLiteral("input_%1_%2").arg(target.id, field);
    added.append(boundary(id, type, QJsonObject{{"name", name}, {"description", ""}, {"value", value}}, target, -340)); // json-boundary: dynamic boundary node data
    addedEdges.append(makeBoundaryEdge(QStringLiteral("%1-%2").arg(id, target.id), id, QStringLiteral("output"), target.id, field));
  };
  QString promptField;
  if (const auto prompt = comfyPositivePrompt(graph.nodes, graph.edges, promptField)) {
    addInput(prompt->get(), promptField, QStringLiteral("nodetool.input.StringInput"), uniqueName(QStringLiteral("prompt")),
             comfyNodeValues(prompt->get())[promptField]);
  }
  struct Load {
    const char *kind;
    const char *type;
    const char *field;
  };
  static const QHash<QString, Load> loads{{QStringLiteral("LoadImage"), {"image", "nodetool.input.ImageInput", "image"}},
                                          {QStringLiteral("LoadAudio"), {"audio", "nodetool.input.AudioInput", "audio"}},
                                          {QStringLiteral("LoadVideo"), {"video", "nodetool.input.VideoInput", "file"}}};
  schema::Rows<schema::GraphNode> outNodes;
  {
    auto t = outNodes.transient();
    for (const auto &box : graph.nodes) {
      const auto &orig = box.get();
      if (!isComfyNodeType(orig.type)) {
        t.push_back(box);
        continue;
      }
      const auto classType = orig.type.mid(int(qstrlen("comfy.")));
      if (loads.contains(classType)) {
        const auto load = loads.value(classType);
        const auto kind = QLatin1String(load.kind);
        addInput(orig, QLatin1String(load.field), QLatin1String(load.type), uniqueName(kind),
                 QJsonObject{{"type", kind}, {"uri", ""}}); // json-boundary: dynamic media ref default
        t.push_back(box);
        continue;
      }
      const auto kind = comfySaveKind(classType);
      if (kind.isEmpty()) {
        t.push_back(box);
        continue;
      }
      const auto id = QStringLiteral("output_%1").arg(orig.id);
      added.append(boundary(id, QStringLiteral("nodetool.output.Output"),
                            QJsonObject{{"name", uniqueName(QStringLiteral("output"))}, {"description", ""}}, orig, 340)); // json-boundary: dynamic boundary node data
      addedEdges.append(makeBoundaryEdge(QStringLiteral("%1-%2").arg(orig.id, id), orig.id, QStringLiteral("output"), id, QStringLiteral("value")));
      auto node = orig;
      schema::PropertyTypeMetadata outType;
      outType = outType.withType(kind);
      outType.optional = true;
      outType.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
      node.editCold([&](auto &cold) {
        if (!cold.dynamic_outputs.has_value()) { cold.dynamic_outputs = schema::Map<schema::PropertyTypeMetadata>{}; }
        cold.dynamic_outputs->insert_or_assign(QStringLiteral("output"), std::move(outType));
      });
      t.push_back(schema::Box<schema::GraphNode>{std::move(node)});
    }
    for (const auto &box : added) { t.push_back(box); }
    outNodes = t.persistent();
  }
  schema::Rows<schema::GraphEdge> allEdges = graph.edges;
  if (!addedEdges.isEmpty()) {
    auto t = allEdges.transient();
    for (const auto &box : addedEdges) { t.push_back(box); }
    allEdges = t.persistent();
  }
  schema::Graph result = graph;
  result.nodes = std::move(outNodes);
  result.edges = std::move(allEdges);
  return result;
}

QString childGraphKey(const schema::GraphNode &n) {
  if (n.type == QLatin1String("nodetool.workflows.subgraph.Subgraph")) {
    return QStringLiteral("graph");
  }
  if (n.type == QLatin1String("nodetool.workflows.workflow_node.Workflow")) {
    return QStringLiteral("workflow_json");
  }
  if (n.type == QLatin1String("nodetool.workflows.app_node.App")) {
    return QStringLiteral("app_json");
  }
  return {};
}
bool isChildNode(const schema::GraphNode &n) { return !childGraphKey(n).isEmpty(); }
schema::Graph childGraph(const schema::GraphNode &n) {
  auto data = n.data.has_value() ? n.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
  if (data[QLatin1String("properties")].isObject()) {
    data = data[QLatin1String("properties")].toObject();
  }
  const auto key = childGraphKey(n);
  auto rawGraph = key == QLatin1String("graph")
      ? data[key].toObject()
      : data[key].toObject()[QLatin1String("graph")].toObject();
  if (key == QLatin1String("workflow_json") && rawGraph[QLatin1String("nodes")].isObject()) {
    QJsonArray nodes; // json-boundary: legacy object-keyed workflow_json.graph.nodes normalization
    const auto object = rawGraph[QLatin1String("nodes")].toObject();
    for (auto it = object.begin(); it != object.end(); ++it) { nodes.append(it.value()); }
    rawGraph.insert(QStringLiteral("nodes"), nodes);
  }
  return schema::Graph::fromJson(rawGraph);
}

schema::GraphNode withChildPorts(const schema::GraphNode &raw, const QHash<QString, schema::NodeMetadata> &metadata) {
  if (!isChildNode(raw)) {
    return raw;
  }
  auto n = raw;
  const auto key = childGraphKey(n);
  const bool app = key == QLatin1String("app_json");
  schema::Map<schema::GraphNodeDynamicInputsValue> inputs;
  schema::Map<schema::PropertyTypeMetadata> outputs;
  QJsonObject values; // json-boundary: dynamic property values map
  static const QHash<QString, QString> types{{"String", "str"},   {"Text", "str"},
                                             {"Integer", "int"},  {"Float", "float"},
                                             {"Boolean", "bool"}, {"Image", "image"},
                                             {"Audio", "audio"},  {"Video", "video"}};
  // A stored Comfy graph has no Input or Output nodes. extractDynamicIO
  // derives its ports the way the server runs it.
  const auto graph = exposeComfyInterface(childGraph(n));
  const auto data = n.data.has_value() ? n.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
  auto snapshot = data[QLatin1String("app_json")].toObject();
  const auto bindings = snapshot[QLatin1String("input_bindings")].toObject();
  auto constants = bindings.isEmpty() ? snapshot[QLatin1String("constants")].toObject() : QJsonObject{}; // json-boundary: app_json constants map
  QHash<QString, schema::Box<schema::GraphNode>> byId;
  for (const auto &box : graph.nodes) { byId.insert(box.get().id, box); }
  QHash<QString, QStringList> downstream;
  QSet<QString> streaming;
  QQueue<QString> pending;
  for (const auto &box : graph.edges) {
    const auto &e = box.get();
    if (e.edge_typeOr() == QLatin1String("control") || e.extras.value(QLatin1String("type")) == QLatin1String("control")) {
      continue;
    }
    const auto srcFound = byId.constFind(e.source);
    QString kind;
    if (srcFound != byId.cend()) {
      const auto &source = srcFound->get();
      const auto metaFound = metadata.constFind(source.type);
      if (metaFound != metadata.cend() && metaFound->output_correlation.has_value()) {
        const auto corrIt = metaFound->output_correlation->find(e.sourceHandle);
        if (corrIt != metaFound->output_correlation->end()) { kind = corrIt->second.kindOr(); }
      }
      if (kind.isEmpty() && source.dynamic_output_correlation().has_value()) {
        const auto corrIt = source.dynamic_output_correlation()->find(e.sourceHandle);
        if (corrIt != source.dynamic_output_correlation()->end()) { kind = corrIt->second.kindOr(); }
      }
    }
    if (kind == QLatin1String("iteration") || kind == QLatin1String("chunk")) {
      if (!streaming.contains(e.target)) {
        streaming.insert(e.target);
        pending.enqueue(e.target);
      }
    } else if (kind != QLatin1String("aggregate")) {
      downstream[e.source].append(e.target);
    }
  }
  while (!pending.isEmpty()) {
    for (const auto &target : downstream.value(pending.dequeue())) {
      if (!streaming.contains(target)) {
        streaming.insert(target);
        pending.enqueue(target);
      }
    }
  }
  schema::Map<schema::OutputCorrelation> outputCorrelation;
  const auto previous = n.dynamic_properties().has_value() ? n.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: dynamic property values map
  for (const auto &box : graph.nodes) {
    const auto &node = box.get();
    const bool input = node.type.startsWith(QLatin1String("nodetool.input."));
    const bool output = node.type.startsWith(QLatin1String("nodetool.output."));
    if (!input && !output) {
      continue;
    }
    const auto d = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
    const auto p = d[QLatin1String("properties")].isObject() ? d[QLatin1String("properties")].toObject() : d;
    const auto suffix = node.type.section('.', -1);
    auto name = p[QLatin1String("name")].toString(d[QLatin1String("title")].toString(suffix));
    const auto mapped = types.value(suffix.chopped(input ? 5 : 6));
    if (app) {
      name = name.trimmed();
      if (name.isEmpty()) {
        name = d[QLatin1String("title")].toString().trimmed();
        if (name.isEmpty()) { name = suffix; }
      }
    }
    if (input && (name.isEmpty() || (!app && mapped.isEmpty() && !p[QLatin1String("name")].isString()))) {
      continue;
    }
    if (output && !app && mapped.isEmpty() && suffix != QLatin1String("Output")) {
      continue;
    }
    const auto binding = bindings[node.id].toObject();
    if (input && app && binding[QLatin1String("from")] == QLatin1String("constant")) {
      constants[name] = binding[QLatin1String("value")];
      continue;
    }
    if (input && app && constants.contains(name)) {
      continue;
    }
    schema::PropertyTypeMetadata port;
    port = port.withType(mapped.isEmpty() ? QStringLiteral("any") : mapped);
    port.optional = input;
    port.type_args = schema::List<schema::Indirect<schema::PropertyTypeMetadata>>{};
    if (input) {
      if (!app) {
        port.values = schema::Nullable<schema::List<schema::PropertyTypeMetadataValuesItem>>{std::nullopt};
        port.type_name = schema::Nullable<QString>{std::nullopt};
      }
      const auto metaFound = metadata.constFind(node.type);
      if (metaFound != metadata.cend() && metaFound->outputs.has_value() && !metaFound->outputs->empty()) {
        port = metaFound->outputs->front().type;
        port.optional = true;
      }
      schema::DynamicSlotMetadata slot;
      slot = slot.withType(std::move(port));
      slot.description = p[QLatin1String("description")].toString();
      inputs.insert_or_assign(name, schema::GraphNodeDynamicInputsValue{std::move(slot)});
      QJsonValue seed = p[QLatin1String("value")]; // json-boundary: dynamic input default value
      if (app && binding[QLatin1String("from")] == QLatin1String("variable")) {
        for (const auto &v : snapshot[QLatin1String("variables")].toArray()) {
          const auto variable = v.toObject();
          if (variable[QLatin1String("id")] == binding[QLatin1String("variableId")]
              && !variable[QLatin1String("default")].isUndefined() && !variable[QLatin1String("default")].isNull()) {
            seed = variable[QLatin1String("default")];
          }
        }
      }
      values[name] =
          previous.contains(name) && key != QLatin1String("workflow_json")
              ? previous[name]
          : !seed.isUndefined() && !seed.isNull()
              ? seed
              : (app ? QJsonValue(QJsonValue::Null) : QJsonValue(QStringLiteral(""))); // json-boundary: dynamic property seed value
    } else {
      outputs.insert_or_assign(name, std::move(port));
      if (app && streaming.contains(node.id)) {
        schema::OutputCorrelation corr;
        corr = corr.withKind(schema::OutputKind::Chunk).withSource(QStringLiteral("__execution__"));
        outputCorrelation.insert_or_assign(name, std::move(corr));
      }
    }
  }
  if (app) {
    snapshot[QLatin1String("constants")] = constants;
    auto d = data;
    d[QLatin1String("app_json")] = snapshot;
    n.data = QJsonValue{d}; // json-boundary: dynamic node data map
  }
  n.editCold([&](auto &cold) {
    if (app) { cold.dynamic_output_correlation = std::move(outputCorrelation); }
    cold.dynamic_inputs = std::move(inputs);
    cold.dynamic_outputs = std::move(outputs);
    cold.dynamic_properties = QJsonValue{values}; // json-boundary: dynamic property values map
  });
  return n;
}

void removeStaleChildEdges(const schema::GraphNode &old, const schema::GraphNode &next,
                           schema::Rows<schema::GraphEdge> &edges) {
  // AppLoader uses updateNodeData rather than replaceDynamicSlots. Its saved
  // incident edges remain available as fallback handles on the next projection.
  if (childGraphKey(old) == QLatin1String("app_json")) {
    return;
  }
  const auto hasOldInput = [&](const QString &name) {
    if (const auto &dyn = old.dynamic_inputs(); dyn.has_value() && dyn->contains(name)) { return true; }
    if (const auto &props = old.dynamic_properties(); props.has_value() && props->toObject().contains(name)) { return true; }
    return false;
  };
  const auto hasNextInput = [&](const QString &name) {
    return next.dynamic_inputs().has_value() && next.dynamic_inputs()->contains(name);
  };
  const auto hasOldOutput = [&](const QString &name) {
    return old.dynamic_outputs().has_value() && old.dynamic_outputs()->contains(name);
  };
  const auto hasNextOutput = [&](const QString &name) {
    return next.dynamic_outputs().has_value() && next.dynamic_outputs()->contains(name);
  };
  schema::Rows<schema::GraphEdge> kept;
  auto t = kept.transient();
  for (const auto &box : edges) {
    const auto &e = box.get();
    if (e.target == old.id && hasOldInput(e.targetHandle) && !hasNextInput(e.targetHandle)) {
      continue;
    }
    if (e.source == old.id && hasOldOutput(e.sourceHandle) && !hasNextOutput(e.sourceHandle)) {
      continue;
    }
    t.push_back(box);
  }
  edges = t.persistent();
}

// Legacy JSON bridges delegating to the typed core.
QString childGraphKey(const QJsonObject &n) { // json-boundary: legacy JSON overload
  return childGraphKey(schema::GraphNode::fromJson(n));
}
bool isChildNode(const QJsonObject &n) { // json-boundary: legacy JSON overload
  return isChildNode(schema::GraphNode::fromJson(n));
}
QJsonObject childGraph(const QJsonObject &n) { // json-boundary: legacy JSON overload
  auto data = n[QLatin1String("data")].toObject();
  if (data[QLatin1String("properties")].isObject()) { data = data[QLatin1String("properties")].toObject(); }
  const auto key = childGraphKey(n);
  return key == QLatin1String("graph") ? data[key].toObject() : data[key].toObject()[QLatin1String("graph")].toObject();
}
bool isComfyGraph(const QJsonObject &graph) { // json-boundary: legacy JSON overload
  return isComfyGraph(schema::Graph::fromJson(graph));
}
QJsonObject exposeComfyInterface(const QJsonObject &graph) { // json-boundary: legacy JSON overload
  const auto typed = schema::Graph::fromJson(graph);
  if (!isComfyNodeList(typed.nodes)) { return graph; }
  for (const auto &box : typed.nodes) {
    if (isComfyBoundaryNodeType(box.get().type)) { return graph; }
  }
  return exposeComfyInterface(typed).toJson();
}
QJsonObject withChildPorts(const QJsonObject &raw, const QJsonArray &metadata) { // json-boundary: legacy JSON overload
  const auto typed = schema::GraphNode::fromJson(raw);
  if (!isChildNode(typed)) { return raw; }
  return withChildPorts(typed, decodeMetadataMap(metadata)).toJson();
}
void removeStaleChildEdges(const QJsonObject &old, const QJsonObject &next, QJsonArray &edges) { // json-boundary: legacy JSON overload
  const auto oldTyped = schema::GraphNode::fromJson(old);
  if (childGraphKey(oldTyped) == QLatin1String("app_json")) { return; }
  const auto nextTyped = schema::GraphNode::fromJson(next);
  schema::Rows<schema::GraphEdge> typedEdges;
  {
    auto t = typedEdges.transient();
    for (const auto &v : edges) { t.push_back(schema::Box<schema::GraphEdge>{schema::GraphEdge::fromJson(v.toObject())}); }
    typedEdges = t.persistent();
  }
  removeStaleChildEdges(oldTyped, nextTyped, typedEdges);
  QJsonArray out; // json-boundary: legacy JSON overload
  for (const auto &box : typedEdges) { out.append(box.get().toJson()); }
  edges = out;
}
} // namespace nodetool::node_editor
