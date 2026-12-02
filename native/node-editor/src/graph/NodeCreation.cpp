#include "NodeCreation.h"
#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <QUuid>
#include <immer/flex_vector_transient.hpp>

namespace nodetool {
namespace schema = node_editor::schema;
namespace {
bool truthy(const QJsonValue &v) { // json-boundary: dynamic property value check
  return !v.isNull() && !v.isUndefined() && !(v.isBool() && !v.toBool())
    && !(v.isString() && v.toString().isEmpty()) && !(v.isDouble() && v.toDouble() == 0);
}
QString uniqueInputName(const QString &type, const schema::Rows<schema::GraphNode> &nodes) {
  const auto match = QRegularExpression(QStringLiteral("nodetool\\.input\\.(\\w+)Input$")).match(type);
  const auto fallback = QRegularExpression(QStringLiteral("nodetool\\.input\\.(\\w+)$")).match(type);
  const auto base = match.hasMatch() ? match.captured(1).toLower() + QStringLiteral("_input")
    : fallback.hasMatch() ? fallback.captured(1).toLower() : QStringLiteral("input");
  QSet<QString> used;
  for (const auto &box : nodes) {
    const auto &node = box.get();
    if (!node.data.has_value()) { continue; }
    const auto name = node.data->toObject().value(QLatin1String("name"));
    if (name.isString()) { used.insert(name.toString()); }
  }
  int suffix = 1;
  while (used.contains(base + QStringLiteral("_") + QString::number(suffix))) { ++suffix; }
  return base + QStringLiteral("_") + QString::number(suffix);
}
schema::PropertyTypeMetadata primaryType(const schema::NodeMetadata &metadata) {
  if (!metadata.outputs.has_value() || metadata.outputs->empty()) { return {}; }
  const schema::OutputSlot *selected = &metadata.outputs->front();
  if (metadata.primary_output.has_value()) {
    for (const auto &slot : *metadata.outputs) {
      if (slot.name == *metadata.primary_output) { selected = &slot; break; }
    }
  }
  return selected->type;
}
int bespokeHeight(const QString &type) {
  // Creation sizes from web bespokeNodeSizes; ExtractFrame's loading width override
  // is intentionally absent because NodeStore.createNode uses the standard width.
  static const QHash<QString, int> heights{
    {"nodetool.control.Collection", 320}, {"nodetool.constant.Sketch", 300},
    {"nodetool.constant.Timeline", 300}, {"lib.image.color_grading.Curves", 520},
    {"nodetool.video.ExtractFrame", 380}, {"nodetool.generators.ListGenerator", 340},
    {"lib.image.draw.LinearGradient", 460}, {"lib.image.draw.RadialGradient", 460},
    {"lib.image.draw.AngularGradient", 460}, {"lib.image.draw.DiamondGradient", 460},
    {"lib.image.draw.Checkerboard", 460}, {"lib.image.draw.GaussianNoise", 460},
    {"lib.image.color_grading.LiftGammaGain", 580}, {"lib.image.color_grading.SplitToning", 380},
    {"nodetool.audio.realtime.AudioOutput", 220},
    {"nodetool.audio.synth.Oscillator", 290}, {"nodetool.audio.synth.LFO", 206},
    {"nodetool.audio.synth.ADSR", 306}, {"nodetool.audio.synth.Gate", 180},
    {"nodetool.audio.synth.VCA", 180}, {"nodetool.audio.synth.VCF", 208},
    {"nodetool.audio.synth.Attenuverter", 180}, {"nodetool.audio.synth.SampleHold", 96},
    {"nodetool.audio.synth.Mixer", 264}, {"nodetool.audio.realtime.StreamingGain", 180},
    {"nodetool.audio.realtime.StreamingLowShelf", 220}, {"nodetool.audio.realtime.StreamingHighShelf", 220}, {"nodetool.audio.realtime.StreamingPeak", 220}, {"nodetool.audio.realtime.StreamingBitcrush", 240}, {"nodetool.audio.realtime.StreamingCompress", 240}, {"nodetool.audio.realtime.StreamingDistortion", 180}, {"nodetool.audio.realtime.StreamingLimiter", 220}, {"nodetool.audio.realtime.StreamingNoiseGate", 220}, {"nodetool.audio.realtime.StreamingReverb", 240}, {"nodetool.audio.realtime.StreamingPhaser", 264}, {"nodetool.audio.realtime.StreamingDelay", 220},
    {"nodetool.audio.realtime.StreamingLowPass", 180}, {"nodetool.audio.realtime.StreamingHighPass", 180},
    {"lib.audio.Gain", 180}, {"lib.audio.Delay", 180}, {"lib.audio.HighPassFilter", 180},
    {"lib.audio.LowPassFilter", 180}, {"lib.audio.HighShelfFilter", 180}, {"lib.audio.LowShelfFilter", 180},
    {"lib.audio.PeakFilter", 180}, {"lib.audio.Bitcrush", 180}, {"lib.audio.Compress", 292},
    {"lib.audio.Distortion", 180}, {"lib.audio.Limiter", 208}, {"lib.audio.Reverb", 264},
    {"lib.audio.PitchShift", 180}, {"lib.audio.TimeStretch", 180}, {"lib.audio.NoiseGate", 180},
    {"lib.audio.Phaser", 264}};
  return heights.value(type);
}
void applyModels(QJsonObject &data, const std::optional<schema::List<schema::Property>> &properties, // json-boundary: dynamic node property map
                 const QString &nodeType, const QJsonObject &defaults) { // json-boundary: dynamic default model map
  if (!properties.has_value()) { return; }
  static const QSet<QString> modelTypes{"language_model", "image_model", "embedding_model", "tts_model", "asr_model", "video_model"};
  static const QHash<QString, QStringList> tasks{
    {"nodetool.image.TextToImage", {"text_to_image"}}, {"nodetool.image.ImageToImage", {"image_to_image"}},
    {"nodetool.image.Upscale", {"upscale"}}, {"nodetool.image.RemoveBackground", {"remove_background"}},
    {"nodetool.image.EstimateDepth", {"estimate_depth"}}, {"nodetool.image.Segment", {"segment"}},
    {"nodetool.image.Relight", {"image_to_image", "relight"}}, {"nodetool.image.Vectorize", {"vectorize"}},
    {"nodetool.video.TextToVideo", {"text_to_video"}}, {"nodetool.video.ImageToVideo", {"image_to_video"}},
    {"nodetool.video.ReferenceToVideo", {"reference_to_video"}}, {"nodetool.video.VideoToVideo", {"video_to_video"}},
    {"nodetool.video.LipSync", {"lip_sync"}}};
  static const QSet<QString> basicTasks{"text_to_image", "image_to_image", "text_to_video", "image_to_video"};
  for (const auto &prop : *properties) {
    const auto type = prop.type.type.isEmpty() ? prop.extras.value(QLatin1String("type")).toString() : prop.type.type;
    if (!modelTypes.contains(type)) { continue; }
    const auto &name = prop.name;
    const auto current = data.value(name);
    const auto object = current.toObject();
    if (truthy(current) && object["provider"] != "empty" && object["provider"] != "" && object["id"] != "") { continue; }
    auto key = type;
    if (type == "image_model" && nodeType == "nodetool.image.Upscale") { key += ":upscale"; }
    if (type == "image_model" && nodeType == "nodetool.image.RemoveBackground") { key += ":remove_background"; }
    const auto pinned = defaults.value(key);
    const auto candidate = pinned.isUndefined() || pinned.isNull() ? defaults.value(type) : pinned;
    if (!truthy(candidate)) { continue; }
    const auto model = candidate.toObject();
    const auto required = (type == "image_model" && nodeType.startsWith("nodetool.image."))
      || (type == "video_model" && nodeType.startsWith("nodetool.video.")) ? tasks.value(nodeType) : QStringList{};
    bool supported = required.isEmpty() || !model.contains("supported_tasks");
    const auto declared = model["supported_tasks"].toArray();
    for (const auto &task : required) { supported |= declared.isEmpty() ? basicTasks.contains(task) : declared.contains(task); }
    if (!supported) { continue; }
    QJsonObject selected{{"type", type}}; // json-boundary: dynamic model property value
    for (const auto &field : {"provider", "id", "name"}) { if (model.contains(field)) { selected[field] = model[field]; } }
    data[name] = selected;
  }
}
} // namespace

schema::GraphNode createNativeNodeTyped(const schema::NodeMetadata &metadata, QPointF position,
                                        const schema::Rows<schema::GraphNode> &existingNodes,
                                        const QJsonObject &overrides, // json-boundary: dynamic property overrides
                                        const NodeCreationOptions &options) {
  // A code snippet is a virtual menu type. It creates a Code node with the
  // snippet's code, title and dynamic IO (instantiatePaletteNode.ts).
  if (const auto snippet = metadata.extras.value(QLatin1String("code_snippet")).toObject(); !snippet.isEmpty()) {
    auto node = createNativeNodeTyped(schema::NodeMetadata::fromJson(snippet["code_node"].toObject()), position, existingNodes, {}, options);
    auto data = node.data.has_value() ? node.data->toObject() : QJsonObject{}; // json-boundary: dynamic node data map
    data["code"] = snippet["code"];
    node.data = QJsonValue{data}; // json-boundary: dynamic node data map
    auto ui = (node.ui_properties.has_value() && node.ui_properties->value.has_value())
        ? node.ui_properties->value->get() : schema::GraphNodeUiProperties{};
    ui.title = schema::Nullable<QString>{snippet["title"].toString()};
    node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
        schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
    const auto io = snippet["data"].toObject();
    if (io.contains(QLatin1String("dynamic_properties")) || io.contains(QLatin1String("dynamic_inputs")) || io.contains(QLatin1String("dynamic_outputs"))) {
      auto raw = node.toJson(); // json-boundary: code snippet dynamic IO merge
      for (const auto *key : {"dynamic_properties", "dynamic_inputs", "dynamic_outputs"}) {
        if (io.contains(QLatin1String(key))) { raw[QLatin1String(key)] = io[QLatin1String(key)]; }
      }
      node = schema::GraphNode::fromJson(raw);
    }
    return node;
  }
  const auto type = !metadata.node_type.isEmpty() ? metadata.node_type : metadata.extras.value(QLatin1String("type")).toString();
  QJsonObject data; // json-boundary: dynamic node data map
  bool declaresName = false;
  if (metadata.properties.has_value()) {
    for (const auto &property : *metadata.properties) {
      declaresName |= property.name == QLatin1String("name");
      if (!property.name.isEmpty() && property.default_.has_value()) { data[property.name] = *property.default_; }
    }
  }
  for (auto it = overrides.begin(); it != overrides.end(); ++it) { data[it.key()] = it.value(); }
  applyModels(data, metadata.properties, type, options.defaultModels);
  if (type.startsWith(QLatin1String("nodetool.input.")) && (declaresName || data.contains(QLatin1String("name"))) && !truthy(data[QLatin1String("name")])) {
    data[QLatin1String("name")] = uniqueInputName(type, existingNodes);
  }
  if (!options.receivingName.isEmpty() && data.contains(QLatin1String("name"))) { data[QLatin1String("name")] = options.receivingName; }

  schema::GraphNodePosition pos;
  pos.omittedFields_.set();
  pos = pos.withX(position.x()).withY(position.y());
  schema::GraphNodeUiProperties ui;
  ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
  ui.width = schema::Nullable<double>{280.0};
  ui.selectable = schema::Nullable<bool>{true};
  ui.bypassed = schema::Nullable<bool>{false};
  ui.zIndex = schema::Nullable<double>{0.0};

  if (type == QLatin1String("nodetool.workflows.base_node.Preview")) {
    ui.width = schema::Nullable<double>{400.0};
    ui.height = schema::Nullable<double>{300.0};
  } else if (type == QLatin1String("nodetool.compare.CompareImages")) {
    ui.width = schema::Nullable<double>{450.0};
    ui.height = schema::Nullable<double>{350.0};
  } else if (type == QLatin1String("nodetool.constant.Model3D")) {
    ui.width = schema::Nullable<double>{320.0};
    ui.height = schema::Nullable<double>{320.0};
  } else if (type != QLatin1String("nodetool.agents.Agent")
             && type != QLatin1String("openai.agents.RealtimeAgent")
             && type != QLatin1String("openai.agents.LiveAgent")) {
    if (const auto height = bespokeHeight(type); height > 0) {
      ui.height = schema::Nullable<double>{double(height)};
    } else {
      const auto output = primaryType(metadata);
      auto kind = output.type;
      if (kind == QLatin1String("list") && output.type_args.has_value() && !output.type_args->empty()
          && output.type_args->front().get() && output.type_args->front().get()->type == QLatin1String("image")) {
        kind = QStringLiteral("image");
      }
      const QSet<QString> media{"image", "image_mask", "mask", "video", "audio", "model_3d", "asset_3d"};
      if (metadata.bodyOr() == QLatin1String("content_card")
          || (!type.startsWith(QLatin1String("nodetool.constant."))
              && !type.startsWith(QLatin1String("nodetool.input.")) && media.contains(kind))) {
        const bool wide = kind == QLatin1String("video") || kind == QLatin1String("audio")
            || kind == QLatin1String("str") || kind == QLatin1String("text");
        ui.width = schema::Nullable<double>{wide ? 320.0 : 280.0};
        ui.height = schema::Nullable<double>{kind == QLatin1String("audio") ? 160.0 : wide ? 220.0 : 280.0};
      }
    }
  }
  if (options.useMetadataStyle && metadata.extras.value(QLatin1String("style")).isObject()) {
    const auto style = metadata.extras.value(QLatin1String("style")).toObject();
    ui.width = schema::Nullable<double>{style["width"].isDouble() ? style["width"].toDouble() : 280.0};
    ui.height.reset();
    if (style["height"].isDouble()) { ui.height = schema::Nullable<double>{style["height"].toDouble()}; }
  }
  if (type == QLatin1String("nodetool.group.Loop")) { ui.selectable = schema::Nullable<bool>{false}; }
  if (type == QLatin1String("nodetool.workflows.base_node.Group")) {
    ui.title = schema::Nullable<QString>{metadata.title.isEmpty() ? QStringLiteral("Group") : metadata.title};
  }

  QJsonObject dynamic; // json-boundary: dynamic property values map
  if (options.paletteStarters && type == QLatin1String("nodetool.text.Concat")) {
    dynamic = {{"input_1", ""}, {"input_2", ""}};
  }
  schema::GraphNode node;
  node.omittedFields_.set();
  node = node.withId(options.id.isEmpty() ? QUuid::createUuid().toString(QUuid::Id128) : options.id).withType(type);
  node.data = QJsonValue{data}; // json-boundary: dynamic node data map
  node.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{
      schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
  node.editCold([&](auto &cold) {
    cold.dynamic_properties = QJsonValue{dynamic}; // json-boundary: dynamic property values map
    cold.dynamic_outputs = schema::Map<schema::PropertyTypeMetadata>{};
  });
  return node;
}

QJsonObject createNativeNode(const QJsonObject &metadata, QPointF position, const QJsonArray &existingNodes, // json-boundary: legacy JSON overload
                             const QJsonObject &overrides, const NodeCreationOptions &options) { // json-boundary: legacy JSON overload
  schema::Rows<schema::GraphNode> typedNodes;
  {
    auto t = typedNodes.transient();
    for (const auto &v : existingNodes) {
      t.push_back(schema::Box<schema::GraphNode>{schema::GraphNode::fromJson(v.toObject())});
    }
    typedNodes = t.persistent();
  }
  return createNativeNodeTyped(schema::NodeMetadata::fromJson(metadata), position, typedNodes, overrides, options).toJson();
}
}
