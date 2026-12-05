// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (workflows)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/workflows_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::workflows {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

GraphNodePosition fromJson_GraphNodePosition(const nlohmann::json& obj);
nlohmann::json toJson(const GraphNodePosition& value);
nlohmann::json toJson_GraphNodePosition(const GraphNodePosition& value);
GraphNodeUiProperties fromJson_GraphNodeUiProperties(const nlohmann::json& obj);
nlohmann::json toJson(const GraphNodeUiProperties& value);
nlohmann::json toJson_GraphNodeUiProperties(const GraphNodeUiProperties& value);
DynamicOutputTypeMetadataValuesItem fromJson_DynamicOutputTypeMetadataValuesItem(const nlohmann::json& val);
nlohmann::json toJson_DynamicOutputTypeMetadataValuesItem(const DynamicOutputTypeMetadataValuesItem& val);
nlohmann::json toJson(const DynamicOutputTypeMetadataValuesItem& val);
DynamicOutputTypeMetadata fromJson_DynamicOutputTypeMetadata(const nlohmann::json& obj);
nlohmann::json toJson(const DynamicOutputTypeMetadata& value);
nlohmann::json toJson_DynamicOutputTypeMetadata(const DynamicOutputTypeMetadata& value);
DynamicSlotMetadataSchema fromJson_DynamicSlotMetadataSchema(const nlohmann::json& obj);
nlohmann::json toJson(const DynamicSlotMetadataSchema& value);
nlohmann::json toJson_DynamicSlotMetadataSchema(const DynamicSlotMetadataSchema& value);
GraphNodeDynamicInputsValue fromJson_GraphNodeDynamicInputsValue(const nlohmann::json& val);
nlohmann::json toJson_GraphNodeDynamicInputsValue(const GraphNodeDynamicInputsValue& val);
nlohmann::json toJson(const GraphNodeDynamicInputsValue& val);
OutputCorrelationSchema fromJson_OutputCorrelationSchema(const nlohmann::json& obj);
nlohmann::json toJson(const OutputCorrelationSchema& value);
nlohmann::json toJson_OutputCorrelationSchema(const OutputCorrelationSchema& value);
GraphNode fromJson_GraphNode(const nlohmann::json& obj);
nlohmann::json toJson(const GraphNode& value);
nlohmann::json toJson_GraphNode(const GraphNode& value);
GraphEdge fromJson_GraphEdge(const nlohmann::json& obj);
nlohmann::json toJson(const GraphEdge& value);
nlohmann::json toJson_GraphEdge(const GraphEdge& value);
GraphLink fromJson_GraphLink(const nlohmann::json& obj);
nlohmann::json toJson(const GraphLink& value);
nlohmann::json toJson_GraphLink(const GraphLink& value);
Graph fromJson_Graph(const nlohmann::json& obj);
nlohmann::json toJson(const Graph& value);
nlohmann::json toJson_Graph(const Graph& value);
WorkflowResponseNeeds fromJson_WorkflowResponseNeeds(const nlohmann::json& obj);
nlohmann::json toJson(const WorkflowResponseNeeds& value);
nlohmann::json toJson_WorkflowResponseNeeds(const WorkflowResponseNeeds& value);
WorkflowResponse fromJson_WorkflowResponse(const nlohmann::json& obj);
nlohmann::json toJson(const WorkflowResponse& value);
nlohmann::json toJson_WorkflowResponse(const WorkflowResponse& value);
UpdateInputGraphNodesItemUiPropertiesPosition fromJson_UpdateInputGraphNodesItemUiPropertiesPosition(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItemUiPropertiesPosition& value);
nlohmann::json toJson_UpdateInputGraphNodesItemUiPropertiesPosition(const UpdateInputGraphNodesItemUiPropertiesPosition& value);
UpdateInputGraphNodesItemUiProperties fromJson_UpdateInputGraphNodesItemUiProperties(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItemUiProperties& value);
nlohmann::json toJson_UpdateInputGraphNodesItemUiProperties(const UpdateInputGraphNodesItemUiProperties& value);
UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const nlohmann::json& val);
nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem& val);
UpdateInputGraphNodesItemDynamicInputsValueOption1Type fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValueOption1Type& value);
nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(const UpdateInputGraphNodesItemDynamicInputsValueOption1Type& value);
UpdateInputGraphNodesItemDynamicInputsValueOption1 fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValueOption1& value);
nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(const UpdateInputGraphNodesItemDynamicInputsValueOption1& value);
UpdateInputGraphNodesItemDynamicInputsValue fromJson_UpdateInputGraphNodesItemDynamicInputsValue(const nlohmann::json& val);
nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValue(const UpdateInputGraphNodesItemDynamicInputsValue& val);
nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValue& val);
UpdateInputGraphNodesItemDynamicOutputCorrelationValue fromJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicOutputCorrelationValue& value);
nlohmann::json toJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(const UpdateInputGraphNodesItemDynamicOutputCorrelationValue& value);
UpdateInputGraphNodesItem fromJson_UpdateInputGraphNodesItem(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphNodesItem& value);
nlohmann::json toJson_UpdateInputGraphNodesItem(const UpdateInputGraphNodesItem& value);
UpdateInputGraphEdgesItem fromJson_UpdateInputGraphEdgesItem(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphEdgesItem& value);
nlohmann::json toJson_UpdateInputGraphEdgesItem(const UpdateInputGraphEdgesItem& value);
UpdateInputGraphLinksItem fromJson_UpdateInputGraphLinksItem(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraphLinksItem& value);
nlohmann::json toJson_UpdateInputGraphLinksItem(const UpdateInputGraphLinksItem& value);
UpdateInputGraph fromJson_UpdateInputGraph(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInputGraph& value);
nlohmann::json toJson_UpdateInputGraph(const UpdateInputGraph& value);
UpdateInput fromJson_UpdateInput(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateInput& value);
nlohmann::json toJson_UpdateInput(const UpdateInput& value);
UpdateOutput fromJson_UpdateOutput(const nlohmann::json& obj);
nlohmann::json toJson(const UpdateOutput& value);
nlohmann::json toJson_UpdateOutput(const UpdateOutput& value);
AutosaveInputGraphNodesItemUiPropertiesPosition fromJson_AutosaveInputGraphNodesItemUiPropertiesPosition(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItemUiPropertiesPosition& value);
nlohmann::json toJson_AutosaveInputGraphNodesItemUiPropertiesPosition(const AutosaveInputGraphNodesItemUiPropertiesPosition& value);
AutosaveInputGraphNodesItemUiProperties fromJson_AutosaveInputGraphNodesItemUiProperties(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItemUiProperties& value);
nlohmann::json toJson_AutosaveInputGraphNodesItemUiProperties(const AutosaveInputGraphNodesItemUiProperties& value);
AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const nlohmann::json& val);
nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem& val);
AutosaveInputGraphNodesItemDynamicInputsValueOption1Type fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValueOption1Type& value);
nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(const AutosaveInputGraphNodesItemDynamicInputsValueOption1Type& value);
AutosaveInputGraphNodesItemDynamicInputsValueOption1 fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValueOption1& value);
nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(const AutosaveInputGraphNodesItemDynamicInputsValueOption1& value);
AutosaveInputGraphNodesItemDynamicInputsValue fromJson_AutosaveInputGraphNodesItemDynamicInputsValue(const nlohmann::json& val);
nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValue(const AutosaveInputGraphNodesItemDynamicInputsValue& val);
nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValue& val);
AutosaveInputGraphNodesItemDynamicOutputCorrelationValue fromJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicOutputCorrelationValue& value);
nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(const AutosaveInputGraphNodesItemDynamicOutputCorrelationValue& value);
AutosaveInputGraphNodesItem fromJson_AutosaveInputGraphNodesItem(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphNodesItem& value);
nlohmann::json toJson_AutosaveInputGraphNodesItem(const AutosaveInputGraphNodesItem& value);
AutosaveInputGraphEdgesItem fromJson_AutosaveInputGraphEdgesItem(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphEdgesItem& value);
nlohmann::json toJson_AutosaveInputGraphEdgesItem(const AutosaveInputGraphEdgesItem& value);
AutosaveInputGraphLinksItem fromJson_AutosaveInputGraphLinksItem(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraphLinksItem& value);
nlohmann::json toJson_AutosaveInputGraphLinksItem(const AutosaveInputGraphLinksItem& value);
AutosaveInputGraph fromJson_AutosaveInputGraph(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInputGraph& value);
nlohmann::json toJson_AutosaveInputGraph(const AutosaveInputGraph& value);
AutosaveInput fromJson_AutosaveInput(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveInput& value);
nlohmann::json toJson_AutosaveInput(const AutosaveInput& value);
AutosaveOutputVersion fromJson_AutosaveOutputVersion(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveOutputVersion& value);
nlohmann::json toJson_AutosaveOutputVersion(const AutosaveOutputVersion& value);
AutosaveOutput fromJson_AutosaveOutput(const nlohmann::json& obj);
nlohmann::json toJson(const AutosaveOutput& value);
nlohmann::json toJson_AutosaveOutput(const AutosaveOutput& value);
ListOutput fromJson_ListOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ListOutput& value);
nlohmann::json toJson_ListOutput(const ListOutput& value);

}  // namespace nodetool::protocol::workflows
