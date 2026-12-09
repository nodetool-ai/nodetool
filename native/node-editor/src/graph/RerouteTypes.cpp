#include "RerouteTypes.h"
#include "document/ConnectionTypes.h"
#include <QSet>
#include <QVector>

namespace nodetool {
namespace schema = node_editor::schema;
QString displayPortKey(const QString &node, const QString &handle) { return node + QChar(0) + handle; }
namespace {
QString forwardInput(const QString &type, const QString &handle) {
  if (type == "nodetool.control.Reroute" && handle == "output") { return "input_value"; }
  if (type == "nodetool.control.If" && (handle == "if_true" || handle == "if_false")) { return "value"; }
  if (type == "nodetool.control.Switch" && (handle == "matched" || handle == "default")) { return "input"; }
  return {};
}
QString displayType(const QString &value) {
  // DATA_TYPES values from web/src/config/data_types.ts. Unknown schema types
  // use Any in reroute inference rather than the generic file-reference color.
  static const QSet<QString> known{
    "any","notype","asset","audio","video","sketch","timeline","script","storyboard","entity","keyframe","video_element","shot","game_slot","slot_fill","bool","chunk","cv","dataframe","document","dict","enum","file","float","folder","image","int","list","str","tensor","text","union","language_model","embedding_model","asr_model","rerank_model","bytes","collection","font","image_size","llama_cpp_model","llama_model","message","mistral_model","model_3d_model","none","task","thread","model_ref","image_model","tjs.cached","torch_tensor","tts_model","music_model","audio_to_audio_model","video_model","workflow","datetime","date","object","json","model_3d","np_array"};
  if (value == "cached" || value == "tjs_cached") { return "tjs.cached"; }
  return known.contains(value) ? value : QStringLiteral("any");
}
QString outputSlotTypeName(const schema::OutputSlot &slot) {
  if (slot.has(schema::OutputSlot::Field::Type)) { return slot.type.type; }
  return node_editor::normalizedDynamicPortTypeFromJson(slot.extras.value(QLatin1String("type"))).type;
}
}
bool forwardDisplayInput(const QString &type, const QString &handle) {
  return (type == "nodetool.control.Reroute" && handle == "input_value")
    || (type == "nodetool.control.If" && handle == "value")
    || (type == "nodetool.control.Switch" && handle == "input");
}
ForwardDisplayTypes resolveForwardDisplayTypes(
    const schema::Rows<schema::GraphNode> &nodes,
    const schema::Rows<schema::GraphEdge> &edges,
    const QHash<QString, schema::NodeMetadata> &definitions) {
  QHash<QString, QString> nodeTypes;
  QHash<QString, schema::Box<schema::GraphEdge>> incoming;
  QHash<QString, QString> declared, dependencies;
  for (const auto &box : nodes) {
    const auto &n = box.get();
    nodeTypes.insert(n.id, n.type);
    const auto foundMeta = definitions.constFind(n.type);
    if (foundMeta == definitions.cend()) { continue; }
    const auto &meta = *foundMeta;
    if (meta.outputs.has_value()) {
      for (const auto &slot : *meta.outputs) {
        declared[displayPortKey(n.id, slot.name)] = displayType(outputSlotTypeName(slot));
      }
    }
    if (const auto &dyn = n.dynamic_outputs(); dyn.has_value()) {
      for (const auto &[name, typeMeta] : *dyn) {
        const auto key = displayPortKey(n.id, name);
        if (!declared.contains(key)) { declared[key] = displayType(typeMeta.type); }
      }
    } else if (n.extras.contains(QLatin1String("dynamic_outputs"))) {
      // Legacy non-object dynamic_outputs values preserved in extras.
      const auto rawDyn = n.extras.value(QLatin1String("dynamic_outputs")).toObject();
      for (auto it = rawDyn.constBegin(); it != rawDyn.constEnd(); ++it) {
        const auto key = displayPortKey(n.id, it.key());
        if (!declared.contains(key)) {
          declared[key] = displayType(node_editor::normalizedDynamicPortTypeFromJson(it.value()).type);
        }
      }
    }
  }
  for (const auto &box : edges) {
    const auto &e = box.get();
    const auto key = displayPortKey(e.target, e.targetHandle);
    if (!incoming.contains(key)) { incoming.insert(key, box); }
  }
  for (auto it = declared.begin(); it != declared.end(); ++it) {
    const auto split = it.key().indexOf(QChar(0));
    const auto id = it.key().left(split), handle = it.key().mid(split + 1);
    const auto input = forwardInput(nodeTypes.value(id), handle);
    if (input.isEmpty()) { continue; }
    const auto found = incoming.constFind(displayPortKey(id, input));
    if (found != incoming.cend()) {
      const auto &edge = found->get();
      dependencies[it.key()] = displayPortKey(edge.source, edge.sourceHandle);
    }
  }
  ForwardDisplayTypes result;
  // Iterative path compression resolves shared paths once, including reversed
  // document order. Every key entering a malformed cycle resolves to Any.
  for (auto it = declared.cbegin(); it != declared.cend(); ++it) {
    if (result.sources.contains(it.key())) { continue; }
    QString current = it.key(), resolved;
    QVector<QString> path;
    QSet<QString> visited;
    while (true) {
      if (result.sources.contains(current)) { resolved = result.sources.value(current); break; }
      if (visited.contains(current)) { resolved = QStringLiteral("any"); break; }
      visited.insert(current);
      path.append(current);
      if (!dependencies.contains(current)) { resolved = declared.value(current, QStringLiteral("any")); break; }
      current = dependencies.value(current);
    }
    for (const auto &key : path) { result.sources[key] = resolved; }
  }
  for (auto it = nodeTypes.cbegin(); it != nodeTypes.cend(); ++it) {
    if (it.value() != QLatin1String("nodetool.control.Reroute")) { continue; }
    const auto found = incoming.constFind(displayPortKey(it.key(), QStringLiteral("input_value")));
    if (found != incoming.cend()) {
      const auto &edge = found->get();
      const auto sourceKey = displayPortKey(edge.source, edge.sourceHandle);
      result.rerouteHandles[it.key()] = result.sources.value(sourceKey, declared.value(sourceKey, QStringLiteral("any")));
    } else {
      result.rerouteHandles[it.key()] = QStringLiteral("any");
    }
  }
  return result;
}
ForwardDisplayTypes resolveForwardDisplayTypes(const QJsonArray &nodes, // json-boundary: legacy JSON overload
                                               const QJsonArray &edges, // json-boundary: legacy JSON overload
                                               const QJsonArray &catalog) { // json-boundary: legacy JSON overload
  QHash<QString, schema::NodeMetadata> definitions;
  for (const auto &value : catalog) {
    auto m = schema::NodeMetadata::fromJson(value.toObject());
    const auto key = m.node_typeOr(m.extras.value(QLatin1String("type")).toString());
    definitions.insert(key, std::move(m));
  }
  std::vector<schema::Box<schema::GraphNode>> typedNodes;
  typedNodes.reserve(static_cast<std::size_t>(nodes.size()));
  for (const auto &value : nodes) {
    typedNodes.push_back(schema::Box<schema::GraphNode>(schema::GraphNode::fromJson(value.toObject())));
  }
  std::vector<schema::Box<schema::GraphEdge>> typedEdges;
  typedEdges.reserve(static_cast<std::size_t>(edges.size()));
  for (const auto &value : edges) {
    typedEdges.push_back(schema::Box<schema::GraphEdge>(schema::GraphEdge::fromJson(value.toObject())));
  }
  return resolveForwardDisplayTypes(
      schema::Rows<schema::GraphNode>(typedNodes.begin(), typedNodes.end()),
      schema::Rows<schema::GraphEdge>(typedEdges.begin(), typedEdges.end()),
      definitions);
}
}
