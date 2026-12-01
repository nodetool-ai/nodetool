#include "PartialRunPlanner.h"
#include "document/ConnectionTypes.h"
#include <QJsonDocument> // json-boundary: canonical dynamic value hashing and size accounting
#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <immer/flex_vector_transient.hpp>
namespace nodetool::node_editor {
namespace {
bool groupNode(const schema::GraphNode &node) {
  const auto &type = node.type;
  return type == QLatin1String("group") || type == QLatin1String("nodetool.workflows.base_node.Group")
      || type == QLatin1String("nodetool.workflows.Group");
}
bool editorNode(const schema::GraphNode &node) {
  const auto &type = node.type;
  return groupNode(node) || type == QLatin1String("comment")
      || type == QLatin1String("nodetool.workflows.base_node.Comment")
      || type == QLatin1String("nodetool.workflows.Comment");
}
bool isBypassed(const schema::GraphNode &node) {
  return node.ui_properties.has_value() && node.ui_properties->value.has_value()
      && node.ui_properties->value->get().bypassedOr(false);
}
QString uiTitle(const schema::GraphNode &node, const QString &fallback) {
  if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) {
    return node.ui_properties->value->get().titleOr(fallback);
  }
  return fallback;
}
std::optional<QString> pinnedGeneration(const schema::GraphNode &node) {
  if (!node.ui_properties.has_value() || !node.ui_properties->value.has_value()) { return std::nullopt; }
  const auto pinned = node.ui_properties->value->get().extras.value(QLatin1String("selected_generation"));
  return pinned.isString() ? std::optional<QString>{pinned.toString()} : std::nullopt;
}
QStringList selectedGenerations(const schema::GraphNode &node) {
  QStringList result;
  if (!node.ui_properties.has_value() || !node.ui_properties->value.has_value()) { return result; }
  const auto arr = node.ui_properties->value->get().extras.value(QLatin1String("selected_generations")).toArray();
  for (const auto &value : arr) {
    if (value.isString()) { result.append(value.toString()); }
  }
  return result;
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
QString hash(const QString &text) {
  std::uint32_t first = 0xdeadbeef, second = 0x41c6ce57;
  for (const auto character : text) {
    first = (first ^ character.unicode()) * 2654435761u;
    second = (second ^ character.unicode()) * 1597334677u;
  }
  first = (first ^ (first >> 16)) * 2246822507u;
  first ^= (second ^ (second >> 13)) * 3266489909u;
  second = (second ^ (second >> 16)) * 2246822507u;
  second ^= (first ^ (first >> 13)) * 3266489909u;
  return QStringLiteral("%1%2").arg(second, 8, 16, QLatin1Char('0')).arg(first, 8, 16, QLatin1Char('0'));
}
QString primitive(const QJsonValue &value) { // json-boundary: canonical dynamic property value hash
  if (!value.isDouble()) {
    const auto bytes = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact); // json-boundary: canonical primitive encode
    return QString::fromUtf8(bytes.mid(1, bytes.size() - 2));
  }
  const auto number = value.toDouble();
  std::array<char, 64> buffer{};
  const auto converted = std::to_chars(buffer.data(), buffer.data() + buffer.size(), number, std::chars_format::general);
  auto text = QString::fromLatin1(buffer.data(), converted.ptr - buffer.data());
  if (number == 0) { return QStringLiteral("0"); }
  const auto separator = text.indexOf('e');
  if (separator < 0) { return text; }
  const auto exponent = text.mid(separator + 1).toInt();
  const auto mantissa = text.left(separator);
  if (std::abs(number) >= 1e-6 && std::abs(number) < 1e21) {
    auto digits = mantissa; const bool negative = digits.startsWith('-');
    if (negative) { digits.remove(0, 1); }
    auto point = digits.indexOf('.'); if (point < 0) { point = digits.size(); } else { digits.remove(point, 1); }
    point += exponent;
    if (point <= 0) { digits = "0." + QString(-point, '0') + digits; }
    else if (point >= digits.size()) { digits += QString(point - digits.size(), '0'); }
    else { digits.insert(point, '.'); }
    return negative ? '-' + digits : digits;
  }
  return mantissa + 'e' + (exponent >= 0 ? QStringLiteral("+") : QString{}) + QString::number(exponent);
}
QString canonical(const QJsonValue &value) { // json-boundary: canonical dynamic property value hash
  if (value.isUndefined() || value.isNull()) { return QStringLiteral("null"); }
  if (value.isArray()) {
    QStringList parts;
    for (const auto &item : value.toArray()) { parts.append(canonical(item)); }
    return '[' + parts.join(',') + ']';
  }
  if (value.isObject()) {
    const auto object = value.toObject();
    auto asset = object["asset_id"];
    if (asset.isNull() || asset.isUndefined()) { asset = object["assetId"]; }
    if (asset.isNull() || asset.isUndefined()) { asset = object["uri"]; }
    if (asset.isString() && !asset.toString().isEmpty()) { return QStringLiteral("asset:") + asset.toString(); }
    auto keys = object.keys(); std::sort(keys.begin(), keys.end());
    QStringList parts;
    for (const auto &key : keys) { parts.append(primitive(key) + ':' + canonical(object[key])); }
    return '{' + parts.join(',') + '}';
  }
  return primitive(value);
}
QString config(const schema::GraphNode &node, const QSet<QString> &fed = {}) {
  auto properties = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: opaque node property map
  auto dynamic = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: opaque dynamic property map
  for (const auto &key : fed) { properties.remove(key); dynamic.remove(key); }
  return canonical(QJsonObject{{"p", properties}, {"d", dynamic}}); // json-boundary: canonical config hash
}
QString joined(const QStringList &parts) { return parts.join(QChar(0)); }
QJsonValue liveValue(const schema::GraphNode &node, const QString &handle) { // json-boundary: opaque node property value
  const auto dynamic = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: opaque dynamic property map
  const auto properties = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: opaque node property map
  if (!handle.isEmpty() && dynamic.contains(handle)) { return dynamic[handle]; }
  if (dynamic.contains("value")) { return dynamic["value"]; }
  if (!handle.isEmpty() && properties.contains(handle)) { return properties[handle]; }
  return properties.contains("value") ? properties["value"] : QJsonValue(QJsonValue::Undefined); // json-boundary: opaque node property value
}
schema::PropertyTypeMetadata inputPortType(const schema::GraphNode &node,
                                           const QHash<QString, schema::NodeMetadata> &metadata,
                                           const QString &handle) {
  const auto foundMeta = metadata.constFind(node.type);
  if (foundMeta != metadata.cend() && foundMeta->properties.has_value()) {
    for (const auto &prop : *foundMeta->properties) {
      if (prop.name == handle) {
        return prop.has(schema::Property::Field::Type)
            ? prop.type
            : normalizedDynamicPortTypeFromJson(prop.extras.value(QLatin1String("type")));
      }
    }
  }
  if (const auto &dyn = node.dynamic_inputs(); dyn.has_value()) {
    const auto foundDyn = dyn->find(handle);
    if (foundDyn != dyn->end()) { return normalizedDynamicPortTypeTyped(foundDyn->second); }
  }
  return {};
}
bool cacheTtlFresh(const schema::GraphNode &node,
                   const QHash<QString, schema::NodeMetadata> &metadata,
                   qint64 now,
                   qint64 createdAt) {
  if (node.type == QLatin1String("nodetool.control.Reroute")) { return true; }
  const auto foundMeta = metadata.constFind(node.type);
  if (foundMeta == metadata.cend() || !foundMeta->cache_ttl.has_value()) { return false; }
  const auto &ttl = foundMeta->cache_ttl->get();
  if (const auto *text = std::get_if<QString>(&ttl)) { return *text == QLatin1String("forever"); }
  if (const auto *seconds = std::get_if<double>(&ttl)) {
    return *seconds > 0 && now >= createdAt && now - createdAt < *seconds * 1000;
  }
  return false;
}
} // namespace

PartialRunPlanner::PartialRunPlanner(schema::WorkflowResponse snapshot,
                                     QHash<QString, schema::NodeMetadata> metadata,
                                     ExecutionGenerations generations,
                                     qint64 now)
    : snapshot_(std::move(snapshot)), metadata_(std::move(metadata)), generations_(std::move(generations)), now_(now) {
  if (!snapshot_.graph.has_value() || !snapshot_.graph->value.has_value()) {
    error_ = QStringLiteral("Workflow requires graph nodes and edges");
    return;
  }
  indexGraph();
}

PartialRunPlanner::PartialRunPlanner(QJsonObject snapshot, QJsonArray metadata, // json-boundary: legacy JSON planner bridge
                                     ExecutionGenerations generations, qint64 now)
    : generations_(std::move(generations)), now_(now) {
  const auto graph = snapshot[QLatin1String("graph")].toObject();
  if (!graph[QLatin1String("nodes")].isArray() || !graph[QLatin1String("edges")].isArray()) {
    error_ = QStringLiteral("Workflow requires graph nodes and edges");
    return;
  }
  snapshot_ = schema::WorkflowResponse::fromJson(snapshot);
  metadata_ = decodeMetadataMap(metadata);
  indexGraph();
}

void PartialRunPlanner::indexGraph() {
  const auto &graph = snapshot_.graph->value->get();
  for (const auto &box : graph.nodes) {
    const auto &node = box.get();
    if (node.id.isEmpty() || nodes_.contains(node.id)) {
      error_ = QStringLiteral("Invalid or duplicate node ID");
      return;
    }
    nodes_.insert(node.id, box);
  }
  QHash<QString, QString> parents;
  for (auto it = nodes_.cbegin(); it != nodes_.cend(); ++it) {
    const auto &node = it.value().get();
    if (node.extras.contains(QLatin1String("parent_id"))) {
      const auto rawParent = node.extras.value(QLatin1String("parent_id"));
      if (!rawParent.isUndefined() && !rawParent.isNull() && !rawParent.isString()) {
        error_ = QStringLiteral("Run selected requires string parent IDs");
        return;
      }
    }
    const auto parent = node.parent_idOr();
    if (!parent.isEmpty() && (!nodes_.contains(parent) || !groupNode(nodes_.value(parent).get()))) {
      error_ = QStringLiteral("Run selected requires existing group parents");
      return;
    }
    parents.insert(it.key(), parent);
    children_[parent].append(it.key());
  }
  QSet<QString> complete;
  for (auto it = parents.cbegin(); it != parents.cend(); ++it) {
    QSet<QString> path; auto current = it.key();
    while (!current.isEmpty() && !complete.contains(current)) {
      if (path.contains(current)) { error_ = QStringLiteral("Run selected refuses cyclic group parents"); return; }
      path.insert(current); current = parents.value(current);
    }
    complete.unite(path);
  }
  for (const auto &box : graph.edges) {
    const auto &edge = box.get();
    if (!nodes_.contains(edge.source) || !nodes_.contains(edge.target)) {
      error_ = QStringLiteral("Run selected requires edges with existing endpoints");
      return;
    }
    const auto &srcNode = nodes_.value(edge.source).get();
    const auto &dstNode = nodes_.value(edge.target).get();
    if (editorNode(srcNode) || editorNode(dstNode)) { continue; }
    signatureInbound_[edge.target].append(box);
    if (isBypassed(srcNode) || isBypassed(dstNode)) { continue; }
    inbound_[edge.target].append(box);
  }
}

void PartialRunPlanner::preferJob(const QString &jobId) { preferredJob_ = jobId; signatures_.clear(); decisions_.clear(); }
PartialRunPlanner::Kind PartialRunPlanner::kind(const QString &id) const {
  const auto found = nodes_.constFind(id);
  if (found == nodes_.cend()) { return Kind::Computed; }
  const auto &node = found->get();
  if (isBypassed(node)) { return Kind::Computed; }
  if (node.type.startsWith(QLatin1String("nodetool.constant.")) || node.type.startsWith(QLatin1String("nodetool.input."))) {
    return Kind::Constant;
  }
  const auto meta = metadata_.constFind(node.type);
  return meta != metadata_.cend() && meta->auto_save_assetOr(false) ? Kind::Generative : Kind::Computed;
}
const ExecutionGeneration *PartialRunPlanner::generation(const QString &id, bool matching) {
  const auto found = generations_.constFind(id);
  if (found == generations_.cend()) { return nullptr; }
  const auto &history = *found;
  const auto pinned = nodes_.contains(id) ? pinnedGeneration(nodes_.value(id).get()) : std::nullopt;
  const auto signature = matching ? inputSignature(id) : QString{};
  if (!matching && !preferredJob_.isEmpty()) {
    for (auto entry = history.crbegin(); entry != history.crend(); ++entry) { if (entry->jobId == preferredJob_) { return &*entry; } }
  }
  if (!matching && pinned.has_value()) {
    for (const auto &entry : history) { if (entry.id == *pinned) { return &entry; } }
    return nullptr;
  }
  for (auto entry = history.crbegin(); entry != history.crend(); ++entry) {
    if (!matching || entry->inputSignature == signature) { return &*entry; }
  }
  return nullptr;
}
QString PartialRunPlanner::identity(const QString &id) {
  const auto found = nodes_.constFind(id);
  if (found == nodes_.cend()) { return hash(joined({"missing", id})); }
  const auto &node = found->get();
  if (kind(id) == Kind::Constant) { return hash(joined({"const", node.type, config(node)})); }
  if (kind(id) == Kind::Generative) {
    const auto current = generation(id);
    if (!preferredJob_.isEmpty() && current && current->jobId == preferredJob_) { return current->id; }
    const auto pins = selectedGenerations(node);
    if (pins.size() >= 2) { return hash(joined(QStringList{"multiselect"} + pins)); }
    return current ? current->id : QString::fromUtf8("∅");
  }
  return inputSignature(id);
}
QString PartialRunPlanner::inputSignature(const QString &id) {
  if (signatures_.contains(id)) { return signatures_.value(id); }
  if (hashing_.contains(id)) { return QStringLiteral("cycle:") + id; }
  const auto found = nodes_.constFind(id);
  if (found == nodes_.cend()) { return hash(joined({"missing", id})); }
  hashing_.insert(id);
  QStringList upstream; QSet<QString> fed;
  for (const auto &box : signatureInbound_.value(id)) {
    const auto &edge = box.get();
    if (edge.targetHandle.isEmpty()) { continue; }
    fed.insert(edge.targetHandle);
    upstream.append(edge.targetHandle + QLatin1Char('=') + identity(edge.source) + QLatin1Char('@') + edge.sourceHandle);
  }
  std::sort(upstream.begin(), upstream.end());
  const auto &node = found->get();
  const auto signature = hash(joined({QStringLiteral("v1"), node.type, config(node, fed),
                                      isBypassed(node) ? QStringLiteral("true") : QStringLiteral("false"),
                                      upstream.join(QLatin1Char('|'))}));
  hashing_.remove(id); signatures_.insert(id, signature); return signature;
}
PartialRunPlanner::Decision PartialRunPlanner::decide(const QString &id) {
  if (forced_.contains(id)) { return Decision::Run; }
  if (decisions_.contains(id)) { return decisions_.value(id); }
  if (deciding_.contains(id)) { return Decision::Run; }
  deciding_.insert(id);
  const auto compute = [&] {
    if (kind(id) == Kind::Constant) { return Decision::Reuse; }
    if (kind(id) == Kind::Generative) {
      const auto pins = nodes_.contains(id) ? selectedGenerations(nodes_.value(id).get()) : QStringList{};
      if (pins.size() >= 2) {
        for (const auto &entry : generations_.value(id)) { if (pins.contains(entry.id)) { return Decision::Replay; } }
        return Decision::Block;
      }
      return generation(id) ? Decision::Reuse : Decision::Block;
    }
    if (preview_ && generation(id)) { return Decision::Reuse; }
    bool upstreamRuns = false;
    for (const auto &box : signatureInbound_.value(id)) {
      const auto decision = decide(box.get().source);
      if (decision == Decision::Block) { return Decision::Block; }
      upstreamRuns = upstreamRuns || decision == Decision::Run || decision == Decision::Replay;
    }
    const auto cached = generation(id, true);
    const bool fresh = cached && nodes_.contains(id) && cacheTtlFresh(nodes_.value(id).get(), metadata_, now_, cached->createdAt);
    return !upstreamRuns && fresh ? Decision::Reuse : Decision::Run;
  };
  const auto decision = compute(); deciding_.remove(id); decisions_.insert(id, decision); return decision;
}
QJsonValue PartialRunPlanner::output(const ExecutionGeneration &entry, const QString &handle) const { // json-boundary: dynamic node output value
  if (!handle.isEmpty() && entry.outputs.contains(handle)) { return entry.outputs[handle]; }
  if (entry.outputs.size() == 1) { return entry.outputs.begin().value(); }
  return entry.outputs.isEmpty() ? QJsonValue(QJsonValue::Undefined) : QJsonValue(entry.outputs); // json-boundary: dynamic node output value
}
QString PartialRunPlanner::title(const QString &id) const {
  const auto found = nodes_.constFind(id);
  if (found == nodes_.cend()) { return id; }
  const auto &node = found->get();
  const auto meta = metadata_.constFind(node.type);
  const auto fallback = meta != metadata_.cend() ? meta->titleOr(id) : id;
  return uiTitle(node, fallback);
}
PartialRunPlan PartialRunPlanner::plan(const QStringList &targets) {
  PartialRunPlan result;
  const auto fail = [&](const QString &error) { result.error = error; return result; };
  if (!error_.isEmpty()) { return fail(error_); }
  if (targets.isEmpty()) { return fail("Select nodes to run"); }
  QSet<QString> included, expanded; QStringList pending;
  QStringList expand = targets;
  while (!expand.isEmpty()) {
    const auto id = expand.takeLast();
    if (!nodes_.contains(id)) { return fail("Unknown selected node ID: " + id); }
    if (expanded.contains(id)) { continue; }
    expanded.insert(id);
    const auto &node = nodes_.value(id).get();
    if (groupNode(node)) { expand.append(children_.value(id)); continue; }
    if (editorNode(node)) { continue; }
    if (!isBypassed(node)) { included.insert(id); pending.append(id); }
  }
  if (included.isEmpty()) { return fail("Selection contains no enabled runnable nodes. Select runnable nodes or a group containing them."); }
  forced_ = included; decisions_.clear();
  struct Inlined { schema::Box<schema::GraphEdge> edge; QJsonValue value; }; // json-boundary: opaque inlined output value
  QList<Inlined> inlined;
  QList<schema::Box<schema::GraphNode>> replayNodes;
  QList<schema::Box<schema::GraphEdge>> replayEdges;
  QSet<QString> replayIds;
  while (!pending.isEmpty()) {
    const auto target = pending.takeLast();
    for (const auto &box : inbound_.value(target)) {
      const auto &edge = box.get();
      const auto &source = edge.source;
      if (included.contains(source)) { continue; }
      const auto &handle = edge.targetHandle;
      const auto &srcNode = nodes_.value(source).get();
      const auto edgeType = edge.edge_typeOr();
      const bool data = edgeType.isEmpty() || edgeType == QLatin1String("data");
      const auto decision = decide(source);
      if (decision == Decision::Block && kind(source) == Kind::Generative) {
        if (!result.blocked.contains(source)) { result.blocked.append(source); } continue;
      }
      if (data && !handle.isEmpty() && decision == Decision::Replay) {
        QJsonArray values; // json-boundary: opaque replay input_list payload
        const auto pins = selectedGenerations(srcNode);
        for (const auto &pin : pins) {
          for (const auto &entry : generations_.value(source)) {
            if (entry.id != pin) { continue; }
            if (!entry.inputSignature.isEmpty() && entry.inputSignature != inputSignature(source) && !result.stale.contains(source)) { result.stale.append(source); }
            const auto value = output(entry, edge.sourceHandle);
            if (value.isArray()) { for (const auto &item : value.toArray()) { if (!item.isNull()) { values.append(item); } } }
            else if (!value.isUndefined() && !value.isNull()) { values.append(value); }
            break;
          }
        }
        if (values.isEmpty()) { if (!result.blocked.contains(source)) { result.blocked.append(source); } continue; }
        const auto replayId = QStringLiteral("replay:") + source + QLatin1Char(':') + edge.sourceHandle + QStringLiteral("->") + target + QLatin1Char(':') + handle;
        if (!replayIds.contains(replayId)) {
          if (nodes_.contains(replayId)) { return fail("Replay node ID collides with an existing node"); }
          replayIds.insert(replayId);
          schema::GraphNode rn;
          rn.omittedFields_.set();
          rn = rn.withId(replayId).withType(QStringLiteral("nodetool.control.ForEach"));
          rn.data = QJsonValue{QJsonObject{{"input_list", values}, {"limit", -1}}}; // json-boundary: opaque ForEach node data
          replayNodes.append(schema::Box<schema::GraphNode>{std::move(rn)});

          schema::GraphEdge re;
          re.omittedFields_.set();
          re.id = schema::Nullable<QString>{replayId + QStringLiteral("->") + target + QLatin1Char(':') + handle};
          re = re.withSource(replayId).withSourceHandle(QStringLiteral("output")).withTarget(target).withTargetHandle(handle);
          replayEdges.append(schema::Box<schema::GraphEdge>{std::move(re)});
        }
        if (!result.reused.contains(source)) { result.reused.append(source); }
        continue;
      }
      if (data && !handle.isEmpty() && decision == Decision::Reuse) {
        QJsonValue value(QJsonValue::Undefined); // json-boundary: opaque inlined output value
        if (kind(source) == Kind::Constant) { value = liveValue(srcNode, edge.sourceHandle); }
        else if (const auto cached = generation(source, kind(source) == Kind::Computed)) { value = output(*cached, edge.sourceHandle); }
        else if (const auto current = preview_ ? generation(source) : nullptr) {
          value = output(*current, edge.sourceHandle);
          if (!result.stale.contains(source)) { result.stale.append(source); }
        }
        if (!value.isUndefined()) {
          inlined.append({box, value});
          if (!result.reused.contains(source)) { result.reused.append(source); }
          if (kind(source) == Kind::Generative) {
            const auto cached = generation(source);
            if (cached && !cached->inputSignature.isEmpty() && cached->inputSignature != inputSignature(source) && !result.stale.contains(source)) { result.stale.append(source); }
          }
          continue;
        }
        if (kind(source) == Kind::Generative) { if (!result.blocked.contains(source)) { result.blocked.append(source); } continue; }
      }
      // Missing/replay values on a control dependency cannot execute an
      // unselected generator as a side effect.
      if (kind(source) == Kind::Generative) { if (!result.blocked.contains(source)) { result.blocked.append(source); } continue; }
      if (!metadata_.contains(srcNode.type) && kind(source) != Kind::Constant) { return fail("Load metadata for upstream node " + source); }
      included.insert(source); pending.append(source);
    }
  }
  if (!result.blocked.isEmpty()) {
    QStringList names; for (const auto &id : result.blocked) { names.append(title(id)); }
    return fail("Missing usable generation for generative upstream " + names.join(", ") + ". Select a completed generation or explicitly include these nodes to run them.");
  }
  const auto &graph = snapshot_.graph->value->get();
  QSet<QString> liveHandles;
  for (const auto &box : graph.edges) {
    const auto &edge = box.get();
    if (included.contains(edge.source) && included.contains(edge.target)) { liveHandles.insert(joined({edge.target, edge.targetHandle})); }
  }
  // A connected live input replaces authored property defaults in the kernel.
  // Preserve cached list contributors as ordinary constant edges instead of
  // putting their values in a default that would be silently discarded.
  QSet<QString> replayHandles;
  for (const auto &box : replayEdges) {
    const auto &edge = box.get();
    replayHandles.insert(joined({edge.target, edge.targetHandle}));
  }
  QHash<QString, QList<schema::Box<schema::GraphNode>>> cachedFeeders;
  QHash<QString, schema::Box<schema::GraphEdge>> cachedEdges;
  QSet<QString> feederIds;
  for (const auto &entry : inlined) {
    const auto &edge = entry.edge.get();
    if (included.contains(edge.source)) { continue; }
    if (replayHandles.contains(joined({edge.target, edge.targetHandle}))) { return fail("Cached and replay values feed the same input. Select all contributing upstream nodes explicitly."); }
    if (!liveHandles.contains(joined({edge.target, edge.targetHandle}))) { continue; }
    const auto &dstNode = nodes_.value(edge.target).get();
    const auto portType = inputPortType(dstNode, metadata_, edge.targetHandle);
    if (portType.type != QLatin1String("list")) {
      return fail("Cached and live values feed the same input. Explicitly select all contributing upstream nodes before running this selection.");
    }
    const auto edgeKey = canonical(edge.toJson()); // json-boundary: deterministic edge key hash
    const auto feederId = QStringLiteral("cached:") + hash(edgeKey);
    if (nodes_.contains(feederId) || feederIds.contains(feederId)) { return fail("Cached feeder node ID collides with an existing node"); }
    feederIds.insert(feederId);
    schema::GraphNode fn;
    fn.omittedFields_.set();
    fn = fn.withId(feederId).withType(QStringLiteral("nodetool.input.ValueInput"));
    fn.data = QJsonValue{QJsonObject{{"value", entry.value}}}; // json-boundary: opaque ValueInput node data
    cachedFeeders[edge.source].append(schema::Box<schema::GraphNode>{std::move(fn)});
    auto rewritten = edge.withSource(feederId).withSourceHandle(QStringLiteral("output"));
    cachedEdges.insert(edgeKey, schema::Box<schema::GraphEdge>{std::move(rewritten)});
  }
  QHash<QString, QHash<QString, QJsonArray>> overrides; // json-boundary: opaque overridden property values
  for (const auto &entry : inlined) {
    const auto &edge = entry.edge.get();
    if (!included.contains(edge.source) && !cachedEdges.contains(canonical(edge.toJson()))) {
      overrides[edge.target][edge.targetHandle].append(entry.value);
    }
  }
  schema::Rows<schema::GraphNode> plannedNodes;
  {
    auto t = plannedNodes.transient();
    for (const auto &box : graph.nodes) {
      const auto &orig = box.get();
      for (const auto &feeder : cachedFeeders.value(orig.id)) { t.push_back(feeder); }
      if (!included.contains(orig.id)) { continue; }
      const auto changes = overrides.value(orig.id);
      if (changes.isEmpty()) {
        t.push_back(box);
      } else {
        auto node = orig;
        auto properties = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: opaque node property map
        auto dynamic = node.dynamic_properties().has_value() ? node.dynamic_properties()->toObject() : QJsonObject{}; // json-boundary: opaque dynamic property map
        for (auto entry = changes.cbegin(); entry != changes.cend(); ++entry) {
          const auto &values = entry.value();
          QJsonValue value = values.last(); // json-boundary: opaque overridden property value
          if (values.size() > 1) {
            const auto portType = inputPortType(node, metadata_, entry.key());
            if (portType.type == QLatin1String("list") && portType.type_args.has_value()
                && portType.type_args->size() == 1 && portType.type_args->front()
                && portType.type_args->front()->type != QLatin1String("any")) {
              value = values;
            }
          }
          if (dynamic.contains(entry.key())) { dynamic[entry.key()] = value; } else { properties[entry.key()] = value; }
        }
        node.data = QJsonValue{properties}; // json-boundary: opaque node property map
        if (node.dynamic_properties().has_value()) {
          node.editCold([&](auto &cold) { cold.dynamic_properties = QJsonValue{dynamic}; }); // json-boundary: opaque dynamic property map
        }
        t.push_back(schema::Box<schema::GraphNode>{std::move(node)});
      }
      result.executed.append(orig.id);
      result.signatures.insert(orig.id, inputSignature(orig.id));
    }
    for (const auto &rn : replayNodes) { t.push_back(rn); }
    plannedNodes = t.persistent();
  }
  schema::Rows<schema::GraphEdge> plannedEdges;
  {
    auto t = plannedEdges.transient();
    for (const auto &box : graph.edges) {
      const auto &edge = box.get();
      const auto feeder = cachedEdges.constFind(canonical(edge.toJson()));
      if (feeder != cachedEdges.cend()) { t.push_back(*feeder); }
      else if (included.contains(edge.source) && included.contains(edge.target)) { t.push_back(box); }
    }
    for (const auto &re : replayEdges) { t.push_back(re); }
    plannedEdges = t.persistent();
  }
  result.reused.removeIf([&](const auto &id) { return included.contains(id); });
  result.stale.removeIf([&](const auto &id) { return included.contains(id); });
  schema::Graph plannedGraph = graph;
  plannedGraph.nodes = std::move(plannedNodes);
  plannedGraph.edges = std::move(plannedEdges);
  if (plannedGraph.extras.value(QLatin1String("links")).isArray()) {
    QJsonArray links; // json-boundary: legacy graph.links passthrough filter
    for (const auto &value : plannedGraph.extras.value(QLatin1String("links")).toArray()) {
      const auto edge = value.toObject();
      if (included.contains(edge[QLatin1String("source")].toString()) && included.contains(edge[QLatin1String("target")].toString())) {
        links.append(edge);
      }
    }
    plannedGraph.extras.insert(QStringLiteral("links"), links);
  }
  result.typedSnapshot = snapshot_;
  result.typedSnapshot.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(plannedGraph)}};
  result.snapshot = result.typedSnapshot.toJson();
  result.ok = true;
  return result;
}
void ExecutionGenerationStore::clear() { submissions_.clear(); workflows_.clear(); persisted_.clear(); order_.clear(); bytes_ = 0; }
void ExecutionGenerationStore::replacePersisted(const QString &workflowId, const ExecutionGenerations &generations) {
  if (generations.isEmpty()) { persisted_.remove(workflowId); } else { persisted_.insert(workflowId, generations); }
}
ExecutionGenerations ExecutionGenerationStore::generations(const QString &workflowId) const {
  auto result = persisted_.value(workflowId);
  const auto live = workflows_.value(workflowId);
  for (auto node = live.cbegin(); node != live.cend(); ++node) {
    QHash<QString, int> persistedSlots;
    for (const auto &entry : result.value(node.key())) { if (!entry.jobId.isEmpty()) { ++persistedSlots[entry.jobId]; } }
    for (const auto &entry : node.value()) {
      const auto index = entry.id == entry.jobId ? 0 : entry.id.mid(entry.jobId.size()+1).toInt();
      if (entry.jobId.isEmpty() || index >= persistedSlots.value(entry.jobId)) { result[node.key()].append(entry); }
    }
  }
  return result;
}
void ExecutionGenerationStore::submitted(const QString &jobId,
                                         const schema::WorkflowResponse &snapshot,
                                         const QHash<QString, schema::NodeMetadata> &metadata,
                                         const QStringList &executed) {
  Submission submission;
  submission.snapshot = snapshot;
  submission.metadata = metadata;
  for (const auto &id : executed) { submission.executed.insert(id); }
  submissions_.insert(jobId, std::move(submission));
}
void ExecutionGenerationStore::submitted(const QString &jobId, const QJsonObject &snapshot, // json-boundary: legacy JSON submission bridge
                                         const QJsonArray &metadata, const QStringList &executed) { // json-boundary: legacy JSON submission bridge
  submitted(jobId, schema::WorkflowResponse::fromJson(snapshot), decodeMetadataMap(metadata), executed);
}
void ExecutionGenerationStore::ingest(const QString &jobId, const QJsonObject &event, qint64 now) { // json-boundary: wire run event decode
  auto submission = submissions_.find(jobId);
  if (submission == submissions_.end()) { return; }
  if (event["type"] == "job_update" || event["type"] == "job_resumed") {
    const auto status = event["status"].toString();
    if (status == "completed" || status == "finished" || status == "failed" || status == "cancelled") { submissions_.erase(submission); }
    return;
  }
  const auto nodeId = event["node_id"].toString(); if (!submission->executed.contains(nodeId)) { return; }
  if (event["type"] == "node_update") {
    const auto status = event["status"].toString();
    if (status == "running" || status == "starting" || status == "booting") { submission->activeAt[nodeId] = now; }
    return;
  }
  if (event["type"] != "generation_complete" || !event["outputs"].isObject()) { return; }
  const auto outputs = event["outputs"].toObject();
  // An execution cache is lossless. Oversized values cause a cache miss, never
  // preview truncation masquerading as the real output.
  const auto outputBytes = QJsonDocument(outputs).toJson(QJsonDocument::Compact).size(); // json-boundary: dynamic output byte accounting
  if (outputBytes > 8 * 1024 * 1024) { return; }
  const auto &workflowId = submission->snapshot.id;
  auto &workflow = workflows_[workflowId];
  const auto indexValue = event["index"];
  if (!indexValue.isUndefined() && (!indexValue.isDouble() || indexValue.toDouble() < 0 || std::floor(indexValue.toDouble()) != indexValue.toDouble() || indexValue.toDouble() > 1000000)) { return; }
  const auto index = indexValue.isUndefined() ? submission->indices.value(nodeId) : indexValue.toInt();
  submission->indices[nodeId] = std::max(submission->indices.value(nodeId), index + 1);
  const auto generationId = index == 0 ? jobId : jobId + '#' + QString::number(index);
  auto &history = workflow[nodeId];
  if (std::any_of(history.cbegin(), history.cend(), [&](const auto &entry) { return entry.id == generationId; })) { return; }
  PartialRunPlanner planner(submission->snapshot, submission->metadata, workflow, now);
  planner.preferJob(jobId);
  history.append({generationId, jobId, index == 0 ? submission->activeAt.value(nodeId, now) : now, outputs, planner.inputSignature(nodeId)});
  // Eviction invalidates reuse, without destroying the active submission stamp.
  bytes_ += outputBytes;
  order_.append({workflowId, nodeId, generationId});
  while (bytes_ > 64 * 1024 * 1024 || order_.size() > 512) {
    const auto old = order_.takeFirst(); auto &entries = workflows_[old.workflow][old.node];
    for (auto entry = entries.begin(); entry != entries.end(); ++entry) {
      if (entry->id == old.generation) {
        bytes_ -= QJsonDocument(entry->outputs).toJson(QJsonDocument::Compact).size(); // json-boundary: dynamic output byte accounting
        entries.erase(entry);
        break;
      }
    }
  }
}
}
