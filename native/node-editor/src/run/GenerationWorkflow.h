#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonObject> // json-boundary: opaque provider parameters and legacy workflow snapshot
#include <QString>
#include <optional>

namespace nodetool::node_editor {

// The editable graph a recorded media generation opens as: prompt input,
// template, generator and output nodes. Port of renderedWorkflow in
// packages/presets/src/eject.ts, which the web Generations panel's Open as
// workflow action uses for a workflow run's prediction.
//
// Pure functions, callable from any thread.
struct RecordedGeneration {
  QString provider;
  QString model;
  // The prediction's capability, such as text_to_image.
  QString capability;
  QString prompt;
  // The provider parameters the generation sent, merged into the generator.
  QJsonObject params; // json-boundary: opaque provider parameter payload
};

// The preset mode a prediction capability renders as, or an empty string
// when the web has no generator for it.
QString generationMode(const QString &capability);

// A typed workflow document for the generation, or std::nullopt when it lacks
// a provider, model, prompt or known mode.
[[nodiscard]] std::optional<schema::WorkflowResponse> recordedGenerationWorkflowTyped(const RecordedGeneration &generation,
                                                                                      const QString &name);

// A workflow document ({name, graph: {nodes, edges}}) for the generation, or
// an empty object when it lacks a provider, model, prompt or known mode.
QJsonObject recordedGenerationWorkflow(const RecordedGeneration &generation, const QString &name); // json-boundary: legacy workflow JSON snapshot

}  // namespace nodetool::node_editor
