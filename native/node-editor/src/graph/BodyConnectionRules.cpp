#include "properties/CodeInference.h"
#include "BodyConnectionRules.h"
#include "WorkflowGraphModel.h"
#include "document/ConnectionTypes.h"
#include <QSet>
#include <QUuid>
#include <algorithm>

namespace nodetool {
namespace schema = node_editor::schema;
namespace {
schema::PropertyTypeMetadata propertyTypeOf(const schema::Property &prop) {
  if (!prop.type.type.isEmpty()) { return prop.type; }
  if (prop.extras.value(QLatin1String("type")).isString()) {
    schema::PropertyTypeMetadata out;
    out.omittedFields_.set();
    return out.withType(prop.extras.value(QLatin1String("type")).toString());
  }
  return {};
}
schema::PropertyTypeMetadata outputTypeOf(const schema::OutputSlot &slot) {
  if (!slot.type.type.isEmpty()) { return slot.type; }
  if (slot.extras.value(QLatin1String("type")).isString()) {
    schema::PropertyTypeMetadata out;
    out.omittedFields_.set();
    return out.withType(slot.extras.value(QLatin1String("type")).toString());
  }
  return {};
}
schema::PropertyTypeMetadata findType(const QVector<TypedBodyPort> &ports, const QString &name) {
  for (const auto &port : ports) { if (port.name == name) { return port.type; } }
  return {};
}
} // namespace

QVector<TypedBodyPort> typedBodyPorts(const schema::GraphNode &rawNode,
                                      const schema::NodeMetadata &metadata, bool output) {
  const auto node = node_editor::withVisibleCodePorts(rawNode);
  QVector<TypedBodyPort> ports;
  QSet<QString> names;
  const auto append = [&](const QString &name, const schema::PropertyTypeMetadata &type) {
    if (name.isEmpty() || names.contains(name)) { return; }
    names.insert(name);
    ports.append({name, type});
  };
  if (output) {
    if (metadata.outputs.has_value()) {
      for (const auto &slot : *metadata.outputs) { append(slot.name, outputTypeOf(slot)); }
    }
    if (const auto &dynOut = node.dynamic_outputs(); dynOut.has_value()) {
      for (const auto &[k, v] : *dynOut) { append(k, v); }
    }
  } else {
    if (metadata.properties.has_value()) {
      for (const auto &prop : *metadata.properties) { append(prop.name, propertyTypeOf(prop)); }
    }
    const auto &dynIn = node.dynamic_inputs();
    if (dynIn.has_value()) {
      for (const auto &[k, v] : *dynIn) { append(k, node_editor::normalizedDynamicPortTypeTyped(v)); }
    }
    if (const auto &dynProps = node.dynamic_properties(); dynProps.has_value() && dynProps->isObject()) {
      const auto values = dynProps->toObject();
      const auto &dynOut = node.dynamic_outputs();
      schema::PropertyTypeMetadata anyType;
      anyType.omittedFields_.set();
      anyType = anyType.withType(QStringLiteral("any"));
      for (auto it = values.constBegin(); it != values.constEnd(); ++it) {
        const bool inOutputs = dynOut.has_value() && dynOut->contains(it.key());
        const bool inInputs = dynIn.has_value() && dynIn->contains(it.key());
        if (node.type == QLatin1String("nodetool.code.Code") || !inOutputs || inInputs) {
          append(it.key(), anyType);
        }
      }
    }
  }
  return ports;
}

QVector<BodyPort> bodyPorts(const QJsonObject &rawNode, const QJsonObject &metadata, bool output) { // json-boundary: legacy JSON overload
  QVector<BodyPort> result;
  for (const auto &port : typedBodyPorts(schema::GraphNode::fromJson(rawNode), schema::NodeMetadata::fromJson(metadata), output)) {
    result.append({port.name, port.type.toJson()});
  }
  return result;
}

bool schemaOnlyInputs(const QString &type) {
  return type == QLatin1String("fal.dynamic.FalDynamic")
      || type == QLatin1String("fal.DynamicFal")
      || type == QLatin1String("kie.dynamic_schema.KieAI")
      || type == QLatin1String("kie.DynamicKie");
}

QString dynamicBodyPortName(const schema::GraphNode &origin, const schema::GraphNode &body,
                            const schema::NodeMetadata &metadata, bool output) {
  QString base;
  if (!output && origin.ui_properties.has_value() && origin.ui_properties->value.has_value()) {
    base = origin.ui_properties->value->get().titleOr();
  }
  if (base.isEmpty()) { base = origin.type.section('.', -1); }
  if (base.isEmpty()) { base = QStringLiteral("input"); }
  QSet<QString> taken;
  for (const auto &port : typedBodyPorts(body, metadata, output)) { taken.insert(port.name); }
  if (!output && body.dynamic_properties().has_value() && body.dynamic_properties()->isObject()) {
    const auto values = body.dynamic_properties()->toObject();
    for (auto it = values.constBegin(); it != values.constEnd(); ++it) { taken.insert(it.key()); }
  }
  auto name = base;
  for (int suffix = 1; taken.contains(name); ++suffix) { name = base + QStringLiteral("_") + QString::number(suffix); }
  return name;
}

QString dynamicBodyPortName(const QJsonObject &origin, const QJsonObject &body, // json-boundary: legacy JSON overload
                            const QJsonObject &metadata, bool output) { // json-boundary: legacy JSON overload
  return dynamicBodyPortName(schema::GraphNode::fromJson(origin), schema::GraphNode::fromJson(body),
                             schema::NodeMetadata::fromJson(metadata), output);
}

QJsonObject bodyConnectionCommand(const WorkflowGraphModel &model, // json-boundary: document command batch payload
    QtNodes::NodeId source, const QString &sourceHandle,
    QtNodes::NodeId target, const QString &targetHandle,
    QJsonArray prefix, // json-boundary: document command batch payload
    const std::optional<schema::PropertyTypeMetadata> &sourceTypeOverride, bool newDynamicInput) {
  const auto from = schema::GraphNode::fromJson(model.nodeSnapshot(source));
  const auto to = schema::GraphNode::fromJson(model.nodeSnapshot(target));
  const auto fromId = model.resourceId(source), toId = model.resourceId(target);
  const auto sourceMeta = schema::NodeMetadata::fromJson(model.metadata(source));
  const auto metadata = schema::NodeMetadata::fromJson(model.metadata(target));
  const bool control = sourceHandle == QLatin1String("__control__") || targetHandle == QLatin1String("__control__");
  const auto sh = control ? QStringLiteral("__control__") : sourceHandle;
  const auto th = control ? QStringLiteral("__control__") : targetHandle;
  const auto output = sourceTypeOverride.has_value()
      ? *sourceTypeOverride
      : findType(typedBodyPorts(from, sourceMeta, true), sh);
  const auto input = findType(typedBodyPorts(to, metadata, false), th);
  const bool collect = !control && input.type == QLatin1String("list")
      && input.type_args.has_value() && input.type_args->size() == 1
      && input.type_args->front().get() && input.type_args->front().get()->type != QLatin1String("any");
  if (!collect) {
    for (const auto &value : model.edgeSnapshot()) {
      const auto edge = schema::GraphEdge::fromJson(value.toObject());
      if (edge.target == toId && edge.targetHandle == th) {
        prefix.append(QJsonObject{{"op", "removeEdge"}, {"id", edge.idOr()}}); // json-boundary: document command batch payload
      }
    }
  }
  const bool dynamic = (to.dynamic_properties().has_value() && to.dynamic_properties()->toObject().contains(th))
      || newDynamicInput;
  if (!control && dynamic && !newDynamicInput && output.type != QLatin1String("any") && !output.type.isEmpty()) {
    auto declarations = to.dynamic_inputs().value_or(schema::Map<schema::GraphNodeDynamicInputsValue>{});
    schema::PropertyTypeMetadata existingType;
    if (auto it = declarations.find(th); it != declarations.end()) {
      existingType = node_editor::normalizedDynamicPortTypeTyped(it->second);
    }
    if (existingType.type.isEmpty() || existingType.type == QLatin1String("any")) {
      schema::DynamicSlotMetadata slot;
      slot.omittedFields_.set();
      slot = slot.withType(output);
      declarations.insert_or_assign(th, schema::GraphNodeDynamicInputsValue{std::move(slot)});
      QJsonObject encoded; // json-boundary: setNodeField dynamic_inputs payload
      for (const auto &[k, v] : declarations) { encoded.insert(k, schema::toJson_GraphNodeDynamicInputsValue(v)); }
      prefix.append(QJsonObject{{"op", "setNodeField"}, {"id", toId}, {"field", "dynamic_inputs"}, {"value", encoded}}); // json-boundary: document command batch payload
    }
  }
  const auto hasStr = [&](const std::optional<std::vector<QString>> &list) {
    return list.has_value() && std::find(list->begin(), list->end(), th) != list->end();
  };
  if (!control && !dynamic && !hasStr(metadata.input_fields) && !hasStr(metadata.inline_fields)) {
    auto ui = (to.ui_properties.has_value() && to.ui_properties->value.has_value())
        ? to.ui_properties->value->get() : schema::GraphNodeUiProperties{};
    std::vector<QString> exposed;
    if (ui.exposed_inputs.has_value() && ui.exposed_inputs->value.has_value()) {
      exposed = *ui.exposed_inputs->value;
    }
    if (std::find(exposed.begin(), exposed.end(), th) == exposed.end()) {
      exposed.push_back(th);
      ui.exposed_inputs = schema::Nullable<std::vector<QString>>{std::move(exposed)};
      prefix.append(QJsonObject{{"op", "setNodeField"}, {"id", toId}, {"field", "ui_properties"}, {"value", ui.toJson()}}); // json-boundary: document command batch payload
    }
  }
  schema::GraphEdge edge;
  edge.omittedFields_.set();
  edge = edge.withSource(fromId).withTarget(toId).withSourceHandle(sh).withTargetHandle(th);
  edge.id = schema::Nullable<QString>{QUuid::createUuid().toString(QUuid::Id128)};
  if (control) { edge.edge_type = QStringLiteral("control"); }
  prefix.append(QJsonObject{{"op", "addEdge"}, {"edge", edge.toJson()}}); // json-boundary: document command batch payload
  return {{"op", "batch"}, {"commands", prefix}};
}
}
