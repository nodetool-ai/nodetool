#include "run/GenerationWorkflow.h"
#include <immer/flex_vector_transient.hpp>

namespace nodetool::node_editor {
namespace {
// GENERATORS in packages/presets/src/eject.ts.
QString generatorType(const QString &mode) {
  if (mode == "video") { return QStringLiteral("nodetool.video.TextToVideo"); }
  if (mode == "image_to_video") { return QStringLiteral("nodetool.video.ImageToVideo"); }
  if (mode == "reference_to_video") { return QStringLiteral("nodetool.video.ReferenceToVideo"); }
  if (mode == "image") { return QStringLiteral("nodetool.image.TextToImage"); }
  if (mode == "image_edit") { return QStringLiteral("nodetool.image.ImageToImage"); }
  if (mode == "video_edit") { return QStringLiteral("nodetool.video.VideoToVideo"); }
  return {};
}

schema::GraphNode makeNode(const QString &id, const QString &type, const QJsonObject &data, double x, double y) { // json-boundary: dynamic node property payload
  schema::GraphNodePosition pos;
  pos.x = x;
  pos.y = y;
  schema::GraphNodeUiProperties ui;
  ui.position = schema::Box<schema::GraphNodePosition>{std::move(pos)};
  schema::GraphNode n;
  n.omittedFields_.set();
  n = n.withId(id).withType(type);
  n.data = QJsonValue{data}; // json-boundary: dynamic node property payload
  n.ui_properties = schema::Nullable<schema::Box<schema::GraphNodeUiProperties>>{schema::Box<schema::GraphNodeUiProperties>{std::move(ui)}};
  return n;
}

schema::GraphEdge makeEdge(const QString &source, const QString &target, const QString &targetHandle) {
  schema::GraphEdge e;
  e.omittedFields_.set();
  e.id = schema::Nullable<QString>{source + QLatin1Char('-') + target};
  return e.withSource(source)
      .withSourceHandle(QStringLiteral("output"))
      .withTarget(target)
      .withTargetHandle(targetHandle);
}
}  // namespace

QString generationMode(const QString &capability) {
  // The capability-to-mode table in web/src/hooks/useGenerationActivityTracking.ts.
  if (capability == "text_to_image") { return QStringLiteral("image"); }
  if (capability == "image_to_image") { return QStringLiteral("image_edit"); }
  if (capability == "text_to_video") { return QStringLiteral("video"); }
  if (capability == "image_to_video") { return QStringLiteral("image_to_video"); }
  if (capability == "reference_to_video") { return QStringLiteral("reference_to_video"); }
  if (capability == "video_to_video") { return QStringLiteral("video_edit"); }
  return {};
}

std::optional<schema::WorkflowResponse> recordedGenerationWorkflowTyped(const RecordedGeneration &generation,
                                                                        const QString &name) {
  const auto mode = generationMode(generation.capability);
  if (mode.isEmpty() || generation.provider.isEmpty() || generation.model.isEmpty() || generation.prompt.isNull()) {
    return std::nullopt;
  }
  const bool imageMode = mode == "image" || mode == "image_edit";
  QJsonObject generator{{"model", QJsonObject{{"type", imageMode ? "image_model" : "video_model"}, // json-boundary: dynamic node property payload
                                              {"provider", generation.provider},
                                              {"id", generation.model},
                                              {"name", generation.model}}}};
  // renderedWorkflow spreads the recorded params over the compiled ones.
  for (auto it = generation.params.begin(); it != generation.params.end(); ++it) {
    generator.insert(it.key(), it.value());
  }
  // The recorded render keeps neither the image nor the video input, so only
  // prompt, template, generator and output remain.
  schema::Rows<schema::GraphNode> nodes;
  {
    auto t = nodes.transient();
    t.push_back(schema::Box<schema::GraphNode>{makeNode(QStringLiteral("prompt"), QStringLiteral("nodetool.input.StringInput"),
                                                        {{"name", "prompt"}, {"value", generation.prompt}}, 80, 80)});
    t.push_back(schema::Box<schema::GraphNode>{makeNode(QStringLiteral("template"), QStringLiteral("nodetool.text.Template"),
                                                        {{"string", "{{ prompt }}"}}, 380, 80)});
    t.push_back(schema::Box<schema::GraphNode>{makeNode(QStringLiteral("generate"), generatorType(mode), generator, 680, 80)});
    t.push_back(schema::Box<schema::GraphNode>{makeNode(QStringLiteral("output"), QStringLiteral("nodetool.output.Output"),
                                                        {{"name", "result"}}, 980, 80)});
    nodes = t.persistent();
  }
  schema::Rows<schema::GraphEdge> edges;
  {
    auto t = edges.transient();
    t.push_back(schema::Box<schema::GraphEdge>{makeEdge(QStringLiteral("prompt"), QStringLiteral("template"), QStringLiteral("prompt"))});
    t.push_back(schema::Box<schema::GraphEdge>{makeEdge(QStringLiteral("template"), QStringLiteral("generate"), QStringLiteral("prompt"))});
    t.push_back(schema::Box<schema::GraphEdge>{makeEdge(QStringLiteral("generate"), QStringLiteral("output"), QStringLiteral("value"))});
    edges = t.persistent();
  }
  schema::Graph graph;
  graph.nodes = std::move(nodes);
  graph.edges = std::move(edges);
  schema::WorkflowResponse workflow;
  workflow.omittedFields_.set();
  workflow = workflow.withName(name);
  workflow.graph = schema::Nullable<schema::Box<schema::Graph>>{schema::Box<schema::Graph>{std::move(graph)}};
  return workflow;
}

QJsonObject recordedGenerationWorkflow(const RecordedGeneration &generation, const QString &name) { // json-boundary: legacy workflow JSON snapshot
  const auto workflow = recordedGenerationWorkflowTyped(generation, name);
  return workflow ? workflow->toJson() : QJsonObject{}; // json-boundary: legacy workflow JSON snapshot
}

}  // namespace nodetool::node_editor
