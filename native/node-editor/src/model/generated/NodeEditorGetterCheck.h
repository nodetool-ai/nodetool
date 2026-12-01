// GENERATED FILE — DO NOT EDIT. Tests only: every typed getter equals the old JSON read.
#pragma once

#include "NodeEditorSchema.h"

namespace nodetool::node_editor::schema {

// Returns the name of the first getter of GraphNodePosition that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GraphNodePosition& node, const QJsonObject& src) {
    if (!(node.xOr(1234.5) == src.value(QLatin1StringView("x")).toDouble(1234.5))) { return QStringLiteral("GraphNodePosition::xOr"); }
    if (!(node.xOr(-7.25) == src.value(QLatin1StringView("x")).toDouble(-7.25))) { return QStringLiteral("GraphNodePosition::xOr"); }
    if (!(node.yOr(1234.5) == src.value(QLatin1StringView("y")).toDouble(1234.5))) { return QStringLiteral("GraphNodePosition::yOr"); }
    if (!(node.yOr(-7.25) == src.value(QLatin1StringView("y")).toDouble(-7.25))) { return QStringLiteral("GraphNodePosition::yOr"); }
    return {};
}

// Returns the name of the first getter of GraphNodeUiProperties that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GraphNodeUiProperties& node, const QJsonObject& src) {
    if (!(node.widthOr(1234.5) == src.value(QLatin1StringView("width")).toDouble(1234.5))) { return QStringLiteral("GraphNodeUiProperties::widthOr"); }
    if (!(node.widthOr(-7.25) == src.value(QLatin1StringView("width")).toDouble(-7.25))) { return QStringLiteral("GraphNodeUiProperties::widthOr"); }
    if (!(node.heightOr(1234.5) == src.value(QLatin1StringView("height")).toDouble(1234.5))) { return QStringLiteral("GraphNodeUiProperties::heightOr"); }
    if (!(node.heightOr(-7.25) == src.value(QLatin1StringView("height")).toDouble(-7.25))) { return QStringLiteral("GraphNodeUiProperties::heightOr"); }
    if (!(node.zIndexOr(1234.5) == src.value(QLatin1StringView("zIndex")).toDouble(1234.5))) { return QStringLiteral("GraphNodeUiProperties::zIndexOr"); }
    if (!(node.zIndexOr(-7.25) == src.value(QLatin1StringView("zIndex")).toDouble(-7.25))) { return QStringLiteral("GraphNodeUiProperties::zIndexOr"); }
    if (!(node.selectableOr(true) == src.value(QLatin1StringView("selectable")).toBool(true))) { return QStringLiteral("GraphNodeUiProperties::selectableOr"); }
    if (!(node.selectableOr(false) == src.value(QLatin1StringView("selectable")).toBool(false))) { return QStringLiteral("GraphNodeUiProperties::selectableOr"); }
    if (!(node.titleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphNodeUiProperties::titleOr"); }
    if (!(node.titleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphNodeUiProperties::titleOr"); }
    if (!(node.collapsedOr(true) == src.value(QLatin1StringView("collapsed")).toBool(true))) { return QStringLiteral("GraphNodeUiProperties::collapsedOr"); }
    if (!(node.collapsedOr(false) == src.value(QLatin1StringView("collapsed")).toBool(false))) { return QStringLiteral("GraphNodeUiProperties::collapsedOr"); }
    if (!(node.bypassedOr(true) == src.value(QLatin1StringView("bypassed")).toBool(true))) { return QStringLiteral("GraphNodeUiProperties::bypassedOr"); }
    if (!(node.bypassedOr(false) == src.value(QLatin1StringView("bypassed")).toBool(false))) { return QStringLiteral("GraphNodeUiProperties::bypassedOr"); }
    if (!(node.exposed_inputs_labeledOr(true) == src.value(QLatin1StringView("exposed_inputs_labeled")).toBool(true))) { return QStringLiteral("GraphNodeUiProperties::exposed_inputs_labeledOr"); }
    if (!(node.exposed_inputs_labeledOr(false) == src.value(QLatin1StringView("exposed_inputs_labeled")).toBool(false))) { return QStringLiteral("GraphNodeUiProperties::exposed_inputs_labeledOr"); }
    if (!(node.media_fit_ratioOr(1234.5) == src.value(QLatin1StringView("media_fit_ratio")).toDouble(1234.5))) { return QStringLiteral("GraphNodeUiProperties::media_fit_ratioOr"); }
    if (!(node.media_fit_ratioOr(-7.25) == src.value(QLatin1StringView("media_fit_ratio")).toDouble(-7.25))) { return QStringLiteral("GraphNodeUiProperties::media_fit_ratioOr"); }
    return {};
}

// Returns the name of the first getter of PropertyTypeMetadata that differs from the read of `src`, or an empty string.
inline QString checkGetters(const PropertyTypeMetadata& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("PropertyTypeMetadata::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("PropertyTypeMetadata::typeOr"); }
    if (!(node.optionalOr(true) == src.value(QLatin1StringView("optional")).toBool(true))) { return QStringLiteral("PropertyTypeMetadata::optionalOr"); }
    if (!(node.optionalOr(false) == src.value(QLatin1StringView("optional")).toBool(false))) { return QStringLiteral("PropertyTypeMetadata::optionalOr"); }
    if (!(node.type_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("PropertyTypeMetadata::type_nameOr"); }
    if (!(node.type_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("PropertyTypeMetadata::type_nameOr"); }
    return {};
}

// Returns the name of the first getter of DynamicSlotMetadata that differs from the read of `src`, or an empty string.
inline QString checkGetters(const DynamicSlotMetadata& node, const QJsonObject& src) {
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("DynamicSlotMetadata::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("DynamicSlotMetadata::descriptionOr"); }
    if (!(node.requiredOr(true) == src.value(QLatin1StringView("required")).toBool(true))) { return QStringLiteral("DynamicSlotMetadata::requiredOr"); }
    if (!(node.requiredOr(false) == src.value(QLatin1StringView("required")).toBool(false))) { return QStringLiteral("DynamicSlotMetadata::requiredOr"); }
    if (!(node.minOr(1234.5) == src.value(QLatin1StringView("min")).toDouble(1234.5))) { return QStringLiteral("DynamicSlotMetadata::minOr"); }
    if (!(node.minOr(-7.25) == src.value(QLatin1StringView("min")).toDouble(-7.25))) { return QStringLiteral("DynamicSlotMetadata::minOr"); }
    if (!(node.maxOr(1234.5) == src.value(QLatin1StringView("max")).toDouble(1234.5))) { return QStringLiteral("DynamicSlotMetadata::maxOr"); }
    if (!(node.maxOr(-7.25) == src.value(QLatin1StringView("max")).toDouble(-7.25))) { return QStringLiteral("DynamicSlotMetadata::maxOr"); }
    return {};
}

// Returns the name of the first getter of OutputCorrelation that differs from the read of `src`, or an empty string.
inline QString checkGetters(const OutputCorrelation& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputCorrelation::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputCorrelation::kindOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputCorrelation::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputCorrelation::sourceOr"); }
    if (!(node.groupOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("group")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputCorrelation::groupOr"); }
    if (!(node.groupOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("group")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputCorrelation::groupOr"); }
    if (!(node.collapseOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("collapse")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputCorrelation::collapseOr"); }
    if (!(node.collapseOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("collapse")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputCorrelation::collapseOr"); }
    return {};
}

// Returns the name of the first getter of GraphNode that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GraphNode& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphNode::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphNode::idOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphNode::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphNode::typeOr"); }
    if (!(node.parent_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parent_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphNode::parent_idOr"); }
    if (!(node.parent_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parent_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphNode::parent_idOr"); }
    return {};
}

// Returns the name of the first getter of GraphEdge that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GraphEdge& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::idOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::sourceOr"); }
    if (!(node.sourceHandleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("sourceHandle")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::sourceHandleOr"); }
    if (!(node.sourceHandleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("sourceHandle")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::sourceHandleOr"); }
    if (!(node.targetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::targetOr"); }
    if (!(node.targetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::targetOr"); }
    if (!(node.targetHandleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("targetHandle")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::targetHandleOr"); }
    if (!(node.targetHandleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("targetHandle")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::targetHandleOr"); }
    if (!(node.edge_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("edge_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphEdge::edge_typeOr"); }
    if (!(node.edge_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("edge_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphEdge::edge_typeOr"); }
    return {};
}

// Returns the name of the first getter of GraphLink that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GraphLink& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphLink::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphLink::idOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphLink::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphLink::sourceOr"); }
    if (!(node.targetOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphLink::targetOr"); }
    if (!(node.targetOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("target")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphLink::targetOr"); }
    if (!(node.labelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphLink::labelOr"); }
    if (!(node.labelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphLink::labelOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GraphLink::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GraphLink::kindOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowResponse that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowResponse& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::idOr"); }
    if (!(node.project_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("project_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::project_idOr"); }
    if (!(node.project_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("project_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::project_idOr"); }
    if (!(node.accessOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("access")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::accessOr"); }
    if (!(node.accessOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("access")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::accessOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::created_atOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::created_atOr"); }
    if (!(node.updated_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("updated_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::updated_atOr"); }
    if (!(node.updated_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("updated_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::updated_atOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::nameOr"); }
    if (!(node.tool_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("tool_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::tool_nameOr"); }
    if (!(node.tool_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("tool_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::tool_nameOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::descriptionOr"); }
    if (!(node.thumbnailOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thumbnail")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::thumbnailOr"); }
    if (!(node.thumbnailOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thumbnail")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::thumbnailOr"); }
    if (!(node.thumbnail_urlOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thumbnail_url")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::thumbnail_urlOr"); }
    if (!(node.thumbnail_urlOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thumbnail_url")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::thumbnail_urlOr"); }
    if (!(node.package_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("package_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::package_nameOr"); }
    if (!(node.package_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("package_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::package_nameOr"); }
    if (!(node.pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::pathOr"); }
    if (!(node.pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::pathOr"); }
    if (!(node.run_modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("run_mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::run_modeOr"); }
    if (!(node.run_modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("run_mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::run_modeOr"); }
    if (!(node.workspace_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workspace_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::workspace_idOr"); }
    if (!(node.workspace_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workspace_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::workspace_idOr"); }
    if (!(node.html_appOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("html_app")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::html_appOr"); }
    if (!(node.html_appOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("html_app")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::html_appOr"); }
    if (!(node.etagOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("etag")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowResponse::etagOr"); }
    if (!(node.etagOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("etag")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowResponse::etagOr"); }
    if (!(node.schema_versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("WorkflowResponse::schema_versionOr"); }
    if (!(node.schema_versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("schema_version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("WorkflowResponse::schema_versionOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowInterfaceInputPin that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowInterfaceInputPin& node, const QJsonObject& src) {
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceInputPin::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceInputPin::node_idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceInputPin::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceInputPin::nameOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceInputPin::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceInputPin::descriptionOr"); }
    if (!(node.requiredOr(true) == src.value(QLatin1StringView("required")).toBool(true))) { return QStringLiteral("WorkflowInterfaceInputPin::requiredOr"); }
    if (!(node.requiredOr(false) == src.value(QLatin1StringView("required")).toBool(false))) { return QStringLiteral("WorkflowInterfaceInputPin::requiredOr"); }
    if (!(node.minOr(1234.5) == src.value(QLatin1StringView("min")).toDouble(1234.5))) { return QStringLiteral("WorkflowInterfaceInputPin::minOr"); }
    if (!(node.minOr(-7.25) == src.value(QLatin1StringView("min")).toDouble(-7.25))) { return QStringLiteral("WorkflowInterfaceInputPin::minOr"); }
    if (!(node.maxOr(1234.5) == src.value(QLatin1StringView("max")).toDouble(1234.5))) { return QStringLiteral("WorkflowInterfaceInputPin::maxOr"); }
    if (!(node.maxOr(-7.25) == src.value(QLatin1StringView("max")).toDouble(-7.25))) { return QStringLiteral("WorkflowInterfaceInputPin::maxOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowInterfaceOutputPin that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowInterfaceOutputPin& node, const QJsonObject& src) {
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceOutputPin::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceOutputPin::node_idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceOutputPin::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceOutputPin::nameOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceOutputPin::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceOutputPin::descriptionOr"); }
    if (!(node.streamOr(true) == src.value(QLatin1StringView("stream")).toBool(true))) { return QStringLiteral("WorkflowInterfaceOutputPin::streamOr"); }
    if (!(node.streamOr(false) == src.value(QLatin1StringView("stream")).toBool(false))) { return QStringLiteral("WorkflowInterfaceOutputPin::streamOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowInterfaceDiagnostic that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowInterfaceDiagnostic& node, const QJsonObject& src) {
    if (!(node.severityOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::severityOr"); }
    if (!(node.severityOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::severityOr"); }
    if (!(node.codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::codeOr"); }
    if (!(node.codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::codeOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::messageOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::node_idOr"); }
    if (!(node.pin_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("pin_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::pin_nameOr"); }
    if (!(node.pin_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("pin_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceDiagnostic::pin_nameOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowInterfaceV1 that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowInterfaceV1& node, const QJsonObject& src) {
    if (!(node.versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("WorkflowInterfaceV1::versionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("WorkflowInterfaceV1::versionOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceV1::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceV1::workflow_idOr"); }
    if (!(node.etagOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("etag")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceV1::etagOr"); }
    if (!(node.etagOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("etag")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceV1::etagOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowInterfaceV1::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowInterfaceV1::sourceOr"); }
    return {};
}

// Returns the name of the first getter of WorkflowVersionResponse that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WorkflowVersionResponse& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::workflow_idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::user_idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::user_idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::nameOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::descriptionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("WorkflowVersionResponse::versionOr"); }
    if (!(node.versionOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("version")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("WorkflowVersionResponse::versionOr"); }
    if (!(node.save_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("save_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::save_typeOr"); }
    if (!(node.save_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("save_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::save_typeOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WorkflowVersionResponse::created_atOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WorkflowVersionResponse::created_atOr"); }
    return {};
}

// Returns the name of the first getter of Property that differs from the read of `src`, or an empty string.
inline QString checkGetters(const Property& node, const QJsonObject& src) {
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Property::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Property::nameOr"); }
    if (!(node.titleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Property::titleOr"); }
    if (!(node.titleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Property::titleOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Property::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Property::descriptionOr"); }
    if (!(node.minOr(1234.5) == src.value(QLatin1StringView("min")).toDouble(1234.5))) { return QStringLiteral("Property::minOr"); }
    if (!(node.minOr(-7.25) == src.value(QLatin1StringView("min")).toDouble(-7.25))) { return QStringLiteral("Property::minOr"); }
    if (!(node.maxOr(1234.5) == src.value(QLatin1StringView("max")).toDouble(1234.5))) { return QStringLiteral("Property::maxOr"); }
    if (!(node.maxOr(-7.25) == src.value(QLatin1StringView("max")).toDouble(-7.25))) { return QStringLiteral("Property::maxOr"); }
    if (!(node.requiredOr(true) == src.value(QLatin1StringView("required")).toBool(true))) { return QStringLiteral("Property::requiredOr"); }
    if (!(node.requiredOr(false) == src.value(QLatin1StringView("required")).toBool(false))) { return QStringLiteral("Property::requiredOr"); }
    return {};
}

// Returns the name of the first getter of OutputSlot that differs from the read of `src`, or an empty string.
inline QString checkGetters(const OutputSlot& node, const QJsonObject& src) {
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputSlot::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputSlot::nameOr"); }
    if (!(node.streamOr(true) == src.value(QLatin1StringView("stream")).toBool(true))) { return QStringLiteral("OutputSlot::streamOr"); }
    if (!(node.streamOr(false) == src.value(QLatin1StringView("stream")).toBool(false))) { return QStringLiteral("OutputSlot::streamOr"); }
    return {};
}

// Returns the name of the first getter of ModelArtifactRef that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ModelArtifactRef& node, const QJsonObject& src) {
    if (!(node.sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelArtifactRef::sourceOr"); }
    if (!(node.sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelArtifactRef::sourceOr"); }
    if (!(node.repo_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("repo_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelArtifactRef::repo_idOr"); }
    if (!(node.repo_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("repo_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelArtifactRef::repo_idOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelArtifactRef::revisionOr"); }
    if (!(node.revisionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("revision")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelArtifactRef::revisionOr"); }
    if (!(node.pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelArtifactRef::pathOr"); }
    if (!(node.pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelArtifactRef::pathOr"); }
    if (!(node.model_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelArtifactRef::model_typeOr"); }
    if (!(node.model_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelArtifactRef::model_typeOr"); }
    return {};
}

// Returns the name of the first getter of ModelAdapterInfo that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ModelAdapterInfo& node, const QJsonObject& src) {
    if (!(node.stateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelAdapterInfo::stateOr"); }
    if (!(node.stateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelAdapterInfo::stateOr"); }
    if (!(node.reason_codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("reason_code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelAdapterInfo::reason_codeOr"); }
    if (!(node.reason_codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("reason_code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelAdapterInfo::reason_codeOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelAdapterInfo::reasonOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelAdapterInfo::reasonOr"); }
    if (!(node.files_presentOr(true) == src.value(QLatin1StringView("files_present")).toBool(true))) { return QStringLiteral("ModelAdapterInfo::files_presentOr"); }
    if (!(node.files_presentOr(false) == src.value(QLatin1StringView("files_present")).toBool(false))) { return QStringLiteral("ModelAdapterInfo::files_presentOr"); }
    return {};
}

// Returns the name of the first getter of ModelExecutionAvailability that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ModelExecutionAvailability& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::kindOr"); }
    if (!(node.stateOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::stateOr"); }
    if (!(node.stateOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("state")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::stateOr"); }
    if (!(node.labelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::labelOr"); }
    if (!(node.labelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("label")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::labelOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::reasonOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::reasonOr"); }
    if (!(node.execution_siteOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("execution_site")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::execution_siteOr"); }
    if (!(node.execution_siteOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("execution_site")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::execution_siteOr"); }
    if (!(node.runtime_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("runtime_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelExecutionAvailability::runtime_nameOr"); }
    if (!(node.runtime_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("runtime_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelExecutionAvailability::runtime_nameOr"); }
    return {};
}

// Returns the name of the first getter of UnifiedModel that differs from the read of `src`, or an empty string.
inline QString checkGetters(const UnifiedModel& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::nameOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::providerOr"); }
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::typeOr"); }
    if (!(node.repo_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("repo_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::repo_idOr"); }
    if (!(node.repo_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("repo_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::repo_idOr"); }
    if (!(node.pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::pathOr"); }
    if (!(node.pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::pathOr"); }
    if (!(node.artifact_familyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("artifact_family")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::artifact_familyOr"); }
    if (!(node.artifact_familyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("artifact_family")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::artifact_familyOr"); }
    if (!(node.artifact_componentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("artifact_component")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::artifact_componentOr"); }
    if (!(node.artifact_componentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("artifact_component")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::artifact_componentOr"); }
    if (!(node.artifact_confidenceOr(1234.5) == src.value(QLatin1StringView("artifact_confidence")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::artifact_confidenceOr"); }
    if (!(node.artifact_confidenceOr(-7.25) == src.value(QLatin1StringView("artifact_confidence")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::artifact_confidenceOr"); }
    if (!(node.cache_pathOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("cache_path")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::cache_pathOr"); }
    if (!(node.cache_pathOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("cache_path")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::cache_pathOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::descriptionOr"); }
    if (!(node.readmeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("readme")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::readmeOr"); }
    if (!(node.readmeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("readme")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::readmeOr"); }
    if (!(node.downloadedOr(true) == src.value(QLatin1StringView("downloaded")).toBool(true))) { return QStringLiteral("UnifiedModel::downloadedOr"); }
    if (!(node.downloadedOr(false) == src.value(QLatin1StringView("downloaded")).toBool(false))) { return QStringLiteral("UnifiedModel::downloadedOr"); }
    if (!(node.size_on_diskOr(1234.5) == src.value(QLatin1StringView("size_on_disk")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::size_on_diskOr"); }
    if (!(node.size_on_diskOr(-7.25) == src.value(QLatin1StringView("size_on_disk")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::size_on_diskOr"); }
    if (!(node.pipeline_tagOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("pipeline_tag")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::pipeline_tagOr"); }
    if (!(node.pipeline_tagOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("pipeline_tag")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::pipeline_tagOr"); }
    if (!(node.has_model_indexOr(true) == src.value(QLatin1StringView("has_model_index")).toBool(true))) { return QStringLiteral("UnifiedModel::has_model_indexOr"); }
    if (!(node.has_model_indexOr(false) == src.value(QLatin1StringView("has_model_index")).toBool(false))) { return QStringLiteral("UnifiedModel::has_model_indexOr"); }
    if (!(node.downloadsOr(1234.5) == src.value(QLatin1StringView("downloads")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::downloadsOr"); }
    if (!(node.downloadsOr(-7.25) == src.value(QLatin1StringView("downloads")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::downloadsOr"); }
    if (!(node.likesOr(1234.5) == src.value(QLatin1StringView("likes")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::likesOr"); }
    if (!(node.likesOr(-7.25) == src.value(QLatin1StringView("likes")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::likesOr"); }
    if (!(node.trending_scoreOr(1234.5) == src.value(QLatin1StringView("trending_score")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::trending_scoreOr"); }
    if (!(node.trending_scoreOr(-7.25) == src.value(QLatin1StringView("trending_score")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::trending_scoreOr"); }
    if (!(node.imageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("image")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("UnifiedModel::imageOr"); }
    if (!(node.imageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("image")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("UnifiedModel::imageOr"); }
    if (!(node.supports_toolsOr(true) == src.value(QLatin1StringView("supports_tools")).toBool(true))) { return QStringLiteral("UnifiedModel::supports_toolsOr"); }
    if (!(node.supports_toolsOr(false) == src.value(QLatin1StringView("supports_tools")).toBool(false))) { return QStringLiteral("UnifiedModel::supports_toolsOr"); }
    if (!(node.sample_rateOr(1234.5) == src.value(QLatin1StringView("sample_rate")).toDouble(1234.5))) { return QStringLiteral("UnifiedModel::sample_rateOr"); }
    if (!(node.sample_rateOr(-7.25) == src.value(QLatin1StringView("sample_rate")).toDouble(-7.25))) { return QStringLiteral("UnifiedModel::sample_rateOr"); }
    if (!(node.requires_reference_textOr(true) == src.value(QLatin1StringView("requires_reference_text")).toBool(true))) { return QStringLiteral("UnifiedModel::requires_reference_textOr"); }
    if (!(node.requires_reference_textOr(false) == src.value(QLatin1StringView("requires_reference_text")).toBool(false))) { return QStringLiteral("UnifiedModel::requires_reference_textOr"); }
    return {};
}

// Returns the name of the first getter of ModelPack that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ModelPack& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelPack::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelPack::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelPack::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelPack::nameOr"); }
    if (!(node.titleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelPack::titleOr"); }
    if (!(node.titleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelPack::titleOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelPack::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelPack::descriptionOr"); }
    if (!(node.categoryOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("category")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ModelPack::categoryOr"); }
    if (!(node.categoryOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("category")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ModelPack::categoryOr"); }
    if (!(node.total_sizeOr(1234.5) == src.value(QLatin1StringView("total_size")).toDouble(1234.5))) { return QStringLiteral("ModelPack::total_sizeOr"); }
    if (!(node.total_sizeOr(-7.25) == src.value(QLatin1StringView("total_size")).toDouble(-7.25))) { return QStringLiteral("ModelPack::total_sizeOr"); }
    return {};
}

// Returns the name of the first getter of FalUnitPricing that differs from the read of `src`, or an empty string.
inline QString checkGetters(const FalUnitPricing& node, const QJsonObject& src) {
    if (!(node.endpoint_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("endpoint_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("FalUnitPricing::endpoint_idOr"); }
    if (!(node.endpoint_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("endpoint_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("FalUnitPricing::endpoint_idOr"); }
    if (!(node.unit_priceOr(1234.5) == src.value(QLatin1StringView("unit_price")).toDouble(1234.5))) { return QStringLiteral("FalUnitPricing::unit_priceOr"); }
    if (!(node.unit_priceOr(-7.25) == src.value(QLatin1StringView("unit_price")).toDouble(-7.25))) { return QStringLiteral("FalUnitPricing::unit_priceOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("FalUnitPricing::billing_unitOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("FalUnitPricing::billing_unitOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("FalUnitPricing::currencyOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("FalUnitPricing::currencyOr"); }
    return {};
}

// Returns the name of the first getter of NodeMetadata that differs from the read of `src`, or an empty string.
inline QString checkGetters(const NodeMetadata& node, const QJsonObject& src) {
    if (!(node.audio_sinkOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("audio_sink")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::audio_sinkOr"); }
    if (!(node.audio_sinkOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("audio_sink")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::audio_sinkOr"); }
    if (!(node.titleOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::titleOr"); }
    if (!(node.titleOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("title")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::titleOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::descriptionOr"); }
    if (!(node.descriptionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("description")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::descriptionOr"); }
    if (!(node.namespace_Or(QStringLiteral("fb-a")) == src.value(QLatin1StringView("namespace")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::namespace_Or"); }
    if (!(node.namespace_Or(QStringLiteral("fb-b")) == src.value(QLatin1StringView("namespace")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::namespace_Or"); }
    if (!(node.node_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::node_typeOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::node_typeOr"); }
    if (!(node.layoutOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("layout")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::layoutOr"); }
    if (!(node.layoutOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("layout")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::layoutOr"); }
    if (!(node.bodyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("body")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::bodyOr"); }
    if (!(node.bodyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("body")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::bodyOr"); }
    if (!(node.primary_outputOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("primary_output")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::primary_outputOr"); }
    if (!(node.primary_outputOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("primary_output")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::primary_outputOr"); }
    if (!(node.auto_save_assetOr(true) == src.value(QLatin1StringView("auto_save_asset")).toBool(true))) { return QStringLiteral("NodeMetadata::auto_save_assetOr"); }
    if (!(node.auto_save_assetOr(false) == src.value(QLatin1StringView("auto_save_asset")).toBool(false))) { return QStringLiteral("NodeMetadata::auto_save_assetOr"); }
    if (!(node.supports_dynamic_inputsOr(true) == src.value(QLatin1StringView("supports_dynamic_inputs")).toBool(true))) { return QStringLiteral("NodeMetadata::supports_dynamic_inputsOr"); }
    if (!(node.supports_dynamic_inputsOr(false) == src.value(QLatin1StringView("supports_dynamic_inputs")).toBool(false))) { return QStringLiteral("NodeMetadata::supports_dynamic_inputsOr"); }
    if (!(node.is_streaming_outputOr(true) == src.value(QLatin1StringView("is_streaming_output")).toBool(true))) { return QStringLiteral("NodeMetadata::is_streaming_outputOr"); }
    if (!(node.is_streaming_outputOr(false) == src.value(QLatin1StringView("is_streaming_output")).toBool(false))) { return QStringLiteral("NodeMetadata::is_streaming_outputOr"); }
    if (!(node.input_modeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("input_mode")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::input_modeOr"); }
    if (!(node.input_modeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("input_mode")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::input_modeOr"); }
    if (!(node.supports_dynamic_outputsOr(true) == src.value(QLatin1StringView("supports_dynamic_outputs")).toBool(true))) { return QStringLiteral("NodeMetadata::supports_dynamic_outputsOr"); }
    if (!(node.supports_dynamic_outputsOr(false) == src.value(QLatin1StringView("supports_dynamic_outputs")).toBool(false))) { return QStringLiteral("NodeMetadata::supports_dynamic_outputsOr"); }
    if (!(node.effectOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("effect")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::effectOr"); }
    if (!(node.effectOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("effect")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::effectOr"); }
    if (!(node.retry_safeOr(true) == src.value(QLatin1StringView("retry_safe")).toBool(true))) { return QStringLiteral("NodeMetadata::retry_safeOr"); }
    if (!(node.retry_safeOr(false) == src.value(QLatin1StringView("retry_safe")).toBool(false))) { return QStringLiteral("NodeMetadata::retry_safeOr"); }
    if (!(node.deprecatedOr(true) == src.value(QLatin1StringView("deprecated")).toBool(true))) { return QStringLiteral("NodeMetadata::deprecatedOr"); }
    if (!(node.deprecatedOr(false) == src.value(QLatin1StringView("deprecated")).toBool(false))) { return QStringLiteral("NodeMetadata::deprecatedOr"); }
    if (!(node.hiddenOr(true) == src.value(QLatin1StringView("hidden")).toBool(true))) { return QStringLiteral("NodeMetadata::hiddenOr"); }
    if (!(node.hiddenOr(false) == src.value(QLatin1StringView("hidden")).toBool(false))) { return QStringLiteral("NodeMetadata::hiddenOr"); }
    if (!(node.replaced_byOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("replaced_by")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeMetadata::replaced_byOr"); }
    if (!(node.replaced_byOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("replaced_by")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeMetadata::replaced_byOr"); }
    return {};
}

// Returns the name of the first getter of ValidationIssue that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ValidationIssue& node, const QJsonObject& src) {
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ValidationIssue::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ValidationIssue::node_idOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ValidationIssue::node_typeOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ValidationIssue::node_typeOr"); }
    if (!(node.propertyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ValidationIssue::propertyOr"); }
    if (!(node.propertyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("property")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ValidationIssue::propertyOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ValidationIssue::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ValidationIssue::messageOr"); }
    return {};
}

// Returns the name of the first getter of MissingPackDetailsPacksItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MissingPackDetailsPacksItem& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackDetailsPacksItem::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackDetailsPacksItem::idOr"); }
    if (!(node.npmOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("npm")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackDetailsPacksItem::npmOr"); }
    if (!(node.npmOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("npm")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackDetailsPacksItem::npmOr"); }
    if (!(node.versionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("version")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackDetailsPacksItem::versionOr"); }
    if (!(node.versionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("version")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackDetailsPacksItem::versionOr"); }
    if (!(node.installBytesOr(1234.5) == src.value(QLatin1StringView("installBytes")).toDouble(1234.5))) { return QStringLiteral("MissingPackDetailsPacksItem::installBytesOr"); }
    if (!(node.installBytesOr(-7.25) == src.value(QLatin1StringView("installBytes")).toDouble(-7.25))) { return QStringLiteral("MissingPackDetailsPacksItem::installBytesOr"); }
    return {};
}

// Returns the name of the first getter of MissingPackInstallTrue that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MissingPackInstallTrue& node, const QJsonObject& src) {
    if (!(node.supportedOr(true) == src.value(QLatin1StringView("supported")).toBool(true))) { return QStringLiteral("MissingPackInstallTrue::supportedOr"); }
    if (!(node.supportedOr(false) == src.value(QLatin1StringView("supported")).toBool(false))) { return QStringLiteral("MissingPackInstallTrue::supportedOr"); }
    if (!(node.commandOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("command")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackInstallTrue::commandOr"); }
    if (!(node.commandOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("command")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackInstallTrue::commandOr"); }
    return {};
}

// Returns the name of the first getter of MissingPackInstallFalse that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MissingPackInstallFalse& node, const QJsonObject& src) {
    if (!(node.supportedOr(true) == src.value(QLatin1StringView("supported")).toBool(true))) { return QStringLiteral("MissingPackInstallFalse::supportedOr"); }
    if (!(node.supportedOr(false) == src.value(QLatin1StringView("supported")).toBool(false))) { return QStringLiteral("MissingPackInstallFalse::supportedOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackInstallFalse::reasonOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackInstallFalse::reasonOr"); }
    return {};
}

// Returns the name of the first getter of MissingPackDetails that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MissingPackDetails& node, const QJsonObject& src) {
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingPackDetails::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingPackDetails::errorOr"); }
    if (!(node.restartRequiredOr(true) == src.value(QLatin1StringView("restartRequired")).toBool(true))) { return QStringLiteral("MissingPackDetails::restartRequiredOr"); }
    if (!(node.restartRequiredOr(false) == src.value(QLatin1StringView("restartRequired")).toBool(false))) { return QStringLiteral("MissingPackDetails::restartRequiredOr"); }
    return {};
}

// Returns the name of the first getter of JobUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const JobUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::typeOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::statusOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::job_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::workflow_idOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::messageOr"); }
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::errorOr"); }
    if (!(node.tracebackOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("traceback")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::tracebackOr"); }
    if (!(node.tracebackOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("traceback")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::tracebackOr"); }
    if (!(node.durationOr(1234.5) == src.value(QLatin1StringView("duration")).toDouble(1234.5))) { return QStringLiteral("JobUpdate::durationOr"); }
    if (!(node.durationOr(-7.25) == src.value(QLatin1StringView("duration")).toDouble(-7.25))) { return QStringLiteral("JobUpdate::durationOr"); }
    if (!(node.queue_positionOr(1234.5) == src.value(QLatin1StringView("queue_position")).toDouble(1234.5))) { return QStringLiteral("JobUpdate::queue_positionOr"); }
    if (!(node.queue_positionOr(-7.25) == src.value(QLatin1StringView("queue_position")).toDouble(-7.25))) { return QStringLiteral("JobUpdate::queue_positionOr"); }
    if (!(node.error_codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error_code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("JobUpdate::error_codeOr"); }
    if (!(node.error_codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error_code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("JobUpdate::error_codeOr"); }
    return {};
}

// Returns the name of the first getter of MissingRuntimeDetails that differs from the read of `src`, or an empty string.
inline QString checkGetters(const MissingRuntimeDetails& node, const QJsonObject& src) {
    if (!(node.runtimePackageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("runtimePackage")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::runtimePackageOr"); }
    if (!(node.runtimePackageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("runtimePackage")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::runtimePackageOr"); }
    if (!(node.missingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("missing")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::missingOr"); }
    if (!(node.missingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("missing")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::missingOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::reasonOr"); }
    if (!(node.reasonOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("reason")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::reasonOr"); }
    if (!(node.managedOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("managed")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::managedOr"); }
    if (!(node.managedOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("managed")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::managedOr"); }
    if (!(node.bringYourOwnOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("bringYourOwn")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::bringYourOwnOr"); }
    if (!(node.bringYourOwnOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("bringYourOwn")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::bringYourOwnOr"); }
    if (!(node.restartOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("restart")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("MissingRuntimeDetails::restartOr"); }
    if (!(node.restartOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("restart")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("MissingRuntimeDetails::restartOr"); }
    return {};
}

// Returns the name of the first getter of NodeErrorDetail that differs from the read of `src`, or an empty string.
inline QString checkGetters(const NodeErrorDetail& node, const QJsonObject& src) {
    if (!(node.codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeErrorDetail::codeOr"); }
    if (!(node.codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeErrorDetail::codeOr"); }
    if (!(node.runtime_packageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("runtime_package")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeErrorDetail::runtime_packageOr"); }
    if (!(node.runtime_packageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("runtime_package")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeErrorDetail::runtime_packageOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeErrorDetail::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeErrorDetail::providerOr"); }
    if (!(node.secret_keyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("secret_key")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeErrorDetail::secret_keyOr"); }
    if (!(node.secret_keyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("secret_key")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeErrorDetail::secret_keyOr"); }
    return {};
}

// Returns the name of the first getter of ProviderCost that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProviderCost& node, const QJsonObject& src) {
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::providerOr"); }
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::amountOr"); }
    if (!(node.unitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("unit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::unitOr"); }
    if (!(node.unitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("unit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::unitOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::modelOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::billing_unitOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::billing_unitOr"); }
    if (!(node.quantityOr(1234.5) == src.value(QLatin1StringView("quantity")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::quantityOr"); }
    if (!(node.quantityOr(-7.25) == src.value(QLatin1StringView("quantity")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::quantityOr"); }
    if (!(node.unit_priceOr(1234.5) == src.value(QLatin1StringView("unit_price")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::unit_priceOr"); }
    if (!(node.unit_priceOr(-7.25) == src.value(QLatin1StringView("unit_price")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::unit_priceOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::currencyOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::currencyOr"); }
    if (!(node.input_tokensOr(1234.5) == src.value(QLatin1StringView("input_tokens")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::input_tokensOr"); }
    if (!(node.input_tokensOr(-7.25) == src.value(QLatin1StringView("input_tokens")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::input_tokensOr"); }
    if (!(node.output_tokensOr(1234.5) == src.value(QLatin1StringView("output_tokens")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::output_tokensOr"); }
    if (!(node.output_tokensOr(-7.25) == src.value(QLatin1StringView("output_tokens")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::output_tokensOr"); }
    if (!(node.cached_tokensOr(1234.5) == src.value(QLatin1StringView("cached_tokens")).toDouble(1234.5))) { return QStringLiteral("ProviderCost::cached_tokensOr"); }
    if (!(node.cached_tokensOr(-7.25) == src.value(QLatin1StringView("cached_tokens")).toDouble(-7.25))) { return QStringLiteral("ProviderCost::cached_tokensOr"); }
    if (!(node.provider_request_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider_request_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCost::provider_request_idOr"); }
    if (!(node.provider_request_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider_request_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCost::provider_request_idOr"); }
    return {};
}

// Returns the name of the first getter of NodeUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const NodeUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::node_idOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::node_nameOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::node_nameOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::node_typeOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::node_typeOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::statusOr"); }
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::errorOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeUpdate::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeUpdate::job_idOr"); }
    return {};
}

// Returns the name of the first getter of EdgeUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const EdgeUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EdgeUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EdgeUpdate::typeOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EdgeUpdate::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EdgeUpdate::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EdgeUpdate::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EdgeUpdate::job_idOr"); }
    if (!(node.edge_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("edge_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EdgeUpdate::edge_idOr"); }
    if (!(node.edge_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("edge_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EdgeUpdate::edge_idOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("EdgeUpdate::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("EdgeUpdate::statusOr"); }
    if (!(node.counterOr(1234.5) == src.value(QLatin1StringView("counter")).toDouble(1234.5))) { return QStringLiteral("EdgeUpdate::counterOr"); }
    if (!(node.counterOr(-7.25) == src.value(QLatin1StringView("counter")).toDouble(-7.25))) { return QStringLiteral("EdgeUpdate::counterOr"); }
    return {};
}

// Returns the name of the first getter of NodeProgress that differs from the read of `src`, or an empty string.
inline QString checkGetters(const NodeProgress& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeProgress::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeProgress::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeProgress::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeProgress::node_idOr"); }
    if (!(node.progressOr(1234.5) == src.value(QLatin1StringView("progress")).toDouble(1234.5))) { return QStringLiteral("NodeProgress::progressOr"); }
    if (!(node.progressOr(-7.25) == src.value(QLatin1StringView("progress")).toDouble(-7.25))) { return QStringLiteral("NodeProgress::progressOr"); }
    if (!(node.totalOr(1234.5) == src.value(QLatin1StringView("total")).toDouble(1234.5))) { return QStringLiteral("NodeProgress::totalOr"); }
    if (!(node.totalOr(-7.25) == src.value(QLatin1StringView("total")).toDouble(-7.25))) { return QStringLiteral("NodeProgress::totalOr"); }
    if (!(node.chunkOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("chunk")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeProgress::chunkOr"); }
    if (!(node.chunkOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("chunk")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeProgress::chunkOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeProgress::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeProgress::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("NodeProgress::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("NodeProgress::job_idOr"); }
    return {};
}

// Returns the name of the first getter of OutputUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const OutputUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::node_idOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::node_nameOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::node_nameOr"); }
    if (!(node.output_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("output_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::output_nameOr"); }
    if (!(node.output_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("output_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::output_nameOr"); }
    if (!(node.output_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("output_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::output_typeOr"); }
    if (!(node.output_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("output_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::output_typeOr"); }
    if (!(node.dispositionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("disposition")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::dispositionOr"); }
    if (!(node.dispositionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("disposition")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::dispositionOr"); }
    if (!(node.doneOr(true) == src.value(QLatin1StringView("done")).toBool(true))) { return QStringLiteral("OutputUpdate::doneOr"); }
    if (!(node.doneOr(false) == src.value(QLatin1StringView("done")).toBool(false))) { return QStringLiteral("OutputUpdate::doneOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("OutputUpdate::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("OutputUpdate::job_idOr"); }
    return {};
}

// Returns the name of the first getter of SaveUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const SaveUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SaveUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SaveUpdate::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SaveUpdate::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SaveUpdate::node_idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SaveUpdate::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SaveUpdate::nameOr"); }
    if (!(node.output_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("output_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("SaveUpdate::output_typeOr"); }
    if (!(node.output_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("output_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("SaveUpdate::output_typeOr"); }
    return {};
}

// Returns the name of the first getter of GenerationComplete that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GenerationComplete& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::node_idOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::node_nameOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::node_nameOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::node_typeOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::node_typeOr"); }
    if (!(node.indexOr(1234.5) == src.value(QLatin1StringView("index")).toDouble(1234.5))) { return QStringLiteral("GenerationComplete::indexOr"); }
    if (!(node.indexOr(-7.25) == src.value(QLatin1StringView("index")).toDouble(-7.25))) { return QStringLiteral("GenerationComplete::indexOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::job_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationComplete::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationComplete::workflow_idOr"); }
    return {};
}

// Returns the name of the first getter of LogUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const LogUpdate& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::node_idOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::node_nameOr"); }
    if (!(node.node_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::node_nameOr"); }
    if (!(node.contentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::contentOr"); }
    if (!(node.contentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::contentOr"); }
    if (!(node.severityOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::severityOr"); }
    if (!(node.severityOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::severityOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("LogUpdate::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("LogUpdate::workflow_idOr"); }
    return {};
}

// Returns the name of the first getter of Notification that differs from the read of `src`, or an empty string.
inline QString checkGetters(const Notification& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Notification::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Notification::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Notification::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Notification::node_idOr"); }
    if (!(node.contentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Notification::contentOr"); }
    if (!(node.contentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Notification::contentOr"); }
    if (!(node.severityOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Notification::severityOr"); }
    if (!(node.severityOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("severity")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Notification::severityOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Notification::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Notification::workflow_idOr"); }
    return {};
}

// Returns the name of the first getter of ErrorMessage that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ErrorMessage& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ErrorMessage::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ErrorMessage::typeOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ErrorMessage::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ErrorMessage::messageOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ErrorMessage::thread_idOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ErrorMessage::thread_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ErrorMessage::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ErrorMessage::workflow_idOr"); }
    return {};
}

// Returns the name of the first getter of WireChunkContentMetadata that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WireChunkContentMetadata& node, const QJsonObject& src) {
    if (!(node.sample_rateOr(1234.5) == src.value(QLatin1StringView("sample_rate")).toDouble(1234.5))) { return QStringLiteral("WireChunkContentMetadata::sample_rateOr"); }
    if (!(node.sample_rateOr(-7.25) == src.value(QLatin1StringView("sample_rate")).toDouble(-7.25))) { return QStringLiteral("WireChunkContentMetadata::sample_rateOr"); }
    if (!(node.channelsOr(1234.5) == src.value(QLatin1StringView("channels")).toDouble(1234.5))) { return QStringLiteral("WireChunkContentMetadata::channelsOr"); }
    if (!(node.channelsOr(-7.25) == src.value(QLatin1StringView("channels")).toDouble(-7.25))) { return QStringLiteral("WireChunkContentMetadata::channelsOr"); }
    if (!(node.encodingOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("encoding")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunkContentMetadata::encodingOr"); }
    if (!(node.encodingOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("encoding")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunkContentMetadata::encodingOr"); }
    return {};
}

// Returns the name of the first getter of WireChunk that differs from the read of `src`, or an empty string.
inline QString checkGetters(const WireChunk& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::typeOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::node_idOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::thread_idOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::thread_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::job_idOr"); }
    if (!(node.content_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("content_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::content_typeOr"); }
    if (!(node.content_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("content_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::content_typeOr"); }
    if (!(node.contentOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::contentOr"); }
    if (!(node.contentOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("content")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::contentOr"); }
    if (!(node.doneOr(true) == src.value(QLatin1StringView("done")).toBool(true))) { return QStringLiteral("WireChunk::doneOr"); }
    if (!(node.doneOr(false) == src.value(QLatin1StringView("done")).toBool(false))) { return QStringLiteral("WireChunk::doneOr"); }
    if (!(node.thinkingOr(true) == src.value(QLatin1StringView("thinking")).toBool(true))) { return QStringLiteral("WireChunk::thinkingOr"); }
    if (!(node.thinkingOr(false) == src.value(QLatin1StringView("thinking")).toBool(false))) { return QStringLiteral("WireChunk::thinkingOr"); }
    if (!(node.parent_tool_call_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parent_tool_call_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("WireChunk::parent_tool_call_idOr"); }
    if (!(node.parent_tool_call_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parent_tool_call_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("WireChunk::parent_tool_call_idOr"); }
    if (!(node.subtask_depthOr(1234.5) == src.value(QLatin1StringView("subtask_depth")).toDouble(1234.5))) { return QStringLiteral("WireChunk::subtask_depthOr"); }
    if (!(node.subtask_depthOr(-7.25) == src.value(QLatin1StringView("subtask_depth")).toDouble(-7.25))) { return QStringLiteral("WireChunk::subtask_depthOr"); }
    return {};
}

// Returns the name of the first getter of GenerationOrigin that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GenerationOrigin& node, const QJsonObject& src) {
    if (!(node.surfaceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("surface")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::surfaceOr"); }
    if (!(node.surfaceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("surface")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::surfaceOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::thread_idOr"); }
    if (!(node.thread_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("thread_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::thread_idOr"); }
    if (!(node.tool_call_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("tool_call_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::tool_call_idOr"); }
    if (!(node.tool_call_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("tool_call_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::tool_call_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::job_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::node_idOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationOrigin::request_idOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationOrigin::request_idOr"); }
    return {};
}

// Returns the name of the first getter of GenerationReceiptCost that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GenerationReceiptCost& node, const QJsonObject& src) {
    if (!(node.amountOr(1234.5) == src.value(QLatin1StringView("amount")).toDouble(1234.5))) { return QStringLiteral("GenerationReceiptCost::amountOr"); }
    if (!(node.amountOr(-7.25) == src.value(QLatin1StringView("amount")).toDouble(-7.25))) { return QStringLiteral("GenerationReceiptCost::amountOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationReceiptCost::currencyOr"); }
    if (!(node.currencyOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("currency")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationReceiptCost::currencyOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationReceiptCost::billing_unitOr"); }
    if (!(node.billing_unitOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("billing_unit")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationReceiptCost::billing_unitOr"); }
    if (!(node.quantityOr(1234.5) == src.value(QLatin1StringView("quantity")).toDouble(1234.5))) { return QStringLiteral("GenerationReceiptCost::quantityOr"); }
    if (!(node.quantityOr(-7.25) == src.value(QLatin1StringView("quantity")).toDouble(-7.25))) { return QStringLiteral("GenerationReceiptCost::quantityOr"); }
    if (!(node.unit_priceOr(1234.5) == src.value(QLatin1StringView("unit_price")).toDouble(1234.5))) { return QStringLiteral("GenerationReceiptCost::unit_priceOr"); }
    if (!(node.unit_priceOr(-7.25) == src.value(QLatin1StringView("unit_price")).toDouble(-7.25))) { return QStringLiteral("GenerationReceiptCost::unit_priceOr"); }
    return {};
}

// Returns the name of the first getter of GenerationReceipt that differs from the read of `src`, or an empty string.
inline QString checkGetters(const GenerationReceipt& node, const QJsonObject& src) {
    if (!(node.provider_request_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider_request_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("GenerationReceipt::provider_request_idOr"); }
    if (!(node.provider_request_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider_request_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("GenerationReceipt::provider_request_idOr"); }
    return {};
}

// Returns the name of the first getter of Prediction that differs from the read of `src`, or an empty string.
inline QString checkGetters(const Prediction& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::typeOr"); }
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::user_idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::user_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::node_idOr"); }
    if (!(node.node_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::node_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::workflow_idOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::modelOr"); }
    if (!(node.capabilityOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("capability")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::capabilityOr"); }
    if (!(node.capabilityOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("capability")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::capabilityOr"); }
    if (!(node.versionOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("version")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::versionOr"); }
    if (!(node.versionOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("version")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::versionOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::node_typeOr"); }
    if (!(node.node_typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("node_type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::node_typeOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::statusOr"); }
    if (!(node.submission_statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("submission_status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::submission_statusOr"); }
    if (!(node.submission_statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("submission_status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::submission_statusOr"); }
    if (!(node.provider_statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider_status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::provider_statusOr"); }
    if (!(node.provider_statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider_status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::provider_statusOr"); }
    if (!(node.output_statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("output_status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::output_statusOr"); }
    if (!(node.output_statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("output_status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::output_statusOr"); }
    if (!(node.attachment_statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("attachment_status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::attachment_statusOr"); }
    if (!(node.attachment_statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("attachment_status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::attachment_statusOr"); }
    if (!(node.costOr(1234.5) == src.value(QLatin1StringView("cost")).toDouble(1234.5))) { return QStringLiteral("Prediction::costOr"); }
    if (!(node.costOr(-7.25) == src.value(QLatin1StringView("cost")).toDouble(-7.25))) { return QStringLiteral("Prediction::costOr"); }
    if (!(node.logsOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("logs")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::logsOr"); }
    if (!(node.logsOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("logs")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::logsOr"); }
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::errorOr"); }
    if (!(node.durationOr(1234.5) == src.value(QLatin1StringView("duration")).toDouble(1234.5))) { return QStringLiteral("Prediction::durationOr"); }
    if (!(node.durationOr(-7.25) == src.value(QLatin1StringView("duration")).toDouble(-7.25))) { return QStringLiteral("Prediction::durationOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::created_atOr"); }
    if (!(node.created_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("created_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::created_atOr"); }
    if (!(node.started_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("started_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::started_atOr"); }
    if (!(node.started_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("started_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::started_atOr"); }
    if (!(node.completed_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("completed_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("Prediction::completed_atOr"); }
    if (!(node.completed_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("completed_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("Prediction::completed_atOr"); }
    return {};
}

// Returns the name of the first getter of ProviderCallFailed that differs from the read of `src`, or an empty string.
inline QString checkGetters(const ProviderCallFailed& node, const QJsonObject& src) {
    if (!(node.typeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::typeOr"); }
    if (!(node.typeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("type")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::typeOr"); }
    if (!(node.providerOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::providerOr"); }
    if (!(node.providerOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("provider")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::providerOr"); }
    if (!(node.modelOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::modelOr"); }
    if (!(node.modelOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("model")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::modelOr"); }
    if (!(node.operationOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("operation")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::operationOr"); }
    if (!(node.operationOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("operation")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::operationOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::kindOr"); }
    if (!(node.statusOr(1234.5) == src.value(QLatin1StringView("status")).toDouble(1234.5))) { return QStringLiteral("ProviderCallFailed::statusOr"); }
    if (!(node.statusOr(-7.25) == src.value(QLatin1StringView("status")).toDouble(-7.25))) { return QStringLiteral("ProviderCallFailed::statusOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::messageOr"); }
    if (!(node.error_nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error_name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::error_nameOr"); }
    if (!(node.error_nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error_name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::error_nameOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::request_idOr"); }
    if (!(node.request_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("request_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::request_idOr"); }
    if (!(node.duration_msOr(1234.5) == src.value(QLatin1StringView("duration_ms")).toDouble(1234.5))) { return QStringLiteral("ProviderCallFailed::duration_msOr"); }
    if (!(node.duration_msOr(-7.25) == src.value(QLatin1StringView("duration_ms")).toDouble(-7.25))) { return QStringLiteral("ProviderCallFailed::duration_msOr"); }
    if (!(node.request_sourceOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("request_source")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::request_sourceOr"); }
    if (!(node.request_sourceOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("request_source")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::request_sourceOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::workflow_idOr"); }
    if (!(node.workflow_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("workflow_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::workflow_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::job_idOr"); }
    if (!(node.job_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("job_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::job_idOr"); }
    if (!(node.timestampOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("timestamp")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("ProviderCallFailed::timestampOr"); }
    if (!(node.timestampOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("timestamp")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("ProviderCallFailed::timestampOr"); }
    return {};
}

// Returns the name of the first getter of TraceRecordStatus that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TraceRecordStatus& node, const QJsonObject& src) {
    if (!(node.codeOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecordStatus::codeOr"); }
    if (!(node.codeOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("code")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecordStatus::codeOr"); }
    if (!(node.messageOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecordStatus::messageOr"); }
    if (!(node.messageOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("message")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecordStatus::messageOr"); }
    return {};
}

// Returns the name of the first getter of TraceRecordEventsItem that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TraceRecordEventsItem& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecordEventsItem::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecordEventsItem::idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecordEventsItem::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecordEventsItem::nameOr"); }
    if (!(node.time_msOr(1234.5) == src.value(QLatin1StringView("time_ms")).toDouble(1234.5))) { return QStringLiteral("TraceRecordEventsItem::time_msOr"); }
    if (!(node.time_msOr(-7.25) == src.value(QLatin1StringView("time_ms")).toDouble(-7.25))) { return QStringLiteral("TraceRecordEventsItem::time_msOr"); }
    return {};
}

// Returns the name of the first getter of TraceRecord that differs from the read of `src`, or an empty string.
inline QString checkGetters(const TraceRecord& node, const QJsonObject& src) {
    if (!(node.trace_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trace_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecord::trace_idOr"); }
    if (!(node.trace_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trace_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecord::trace_idOr"); }
    if (!(node.span_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("span_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecord::span_idOr"); }
    if (!(node.span_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("span_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecord::span_idOr"); }
    if (!(node.parent_span_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parent_span_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecord::parent_span_idOr"); }
    if (!(node.parent_span_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parent_span_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecord::parent_span_idOr"); }
    if (!(node.nameOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecord::nameOr"); }
    if (!(node.nameOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("name")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecord::nameOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("TraceRecord::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("TraceRecord::kindOr"); }
    if (!(node.start_time_msOr(1234.5) == src.value(QLatin1StringView("start_time_ms")).toDouble(1234.5))) { return QStringLiteral("TraceRecord::start_time_msOr"); }
    if (!(node.start_time_msOr(-7.25) == src.value(QLatin1StringView("start_time_ms")).toDouble(-7.25))) { return QStringLiteral("TraceRecord::start_time_msOr"); }
    if (!(node.end_time_msOr(1234.5) == src.value(QLatin1StringView("end_time_ms")).toDouble(1234.5))) { return QStringLiteral("TraceRecord::end_time_msOr"); }
    if (!(node.end_time_msOr(-7.25) == src.value(QLatin1StringView("end_time_ms")).toDouble(-7.25))) { return QStringLiteral("TraceRecord::end_time_msOr"); }
    if (!(node.duration_msOr(1234.5) == src.value(QLatin1StringView("duration_ms")).toDouble(1234.5))) { return QStringLiteral("TraceRecord::duration_msOr"); }
    if (!(node.duration_msOr(-7.25) == src.value(QLatin1StringView("duration_ms")).toDouble(-7.25))) { return QStringLiteral("TraceRecord::duration_msOr"); }
    return {};
}

// Returns the name of the first getter of RunTraceParent that differs from the read of `src`, or an empty string.
inline QString checkGetters(const RunTraceParent& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceParent::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceParent::kindOr"); }
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceParent::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceParent::idOr"); }
    return {};
}

// Returns the name of the first getter of RunTraceRegistration that differs from the read of `src`, or an empty string.
inline QString checkGetters(const RunTraceRegistration& node, const QJsonObject& src) {
    if (!(node.idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::idOr"); }
    if (!(node.idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::user_idOr"); }
    if (!(node.user_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("user_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::user_idOr"); }
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::kindOr"); }
    if (!(node.source_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("source_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::source_idOr"); }
    if (!(node.source_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("source_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::source_idOr"); }
    if (!(node.parent_run_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("parent_run_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::parent_run_idOr"); }
    if (!(node.parent_run_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("parent_run_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::parent_run_idOr"); }
    if (!(node.trace_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("trace_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::trace_idOr"); }
    if (!(node.trace_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("trace_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::trace_idOr"); }
    if (!(node.root_span_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("root_span_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::root_span_idOr"); }
    if (!(node.root_span_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("root_span_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::root_span_idOr"); }
    if (!(node.originOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("origin")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::originOr"); }
    if (!(node.originOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("origin")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::originOr"); }
    if (!(node.statusOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::statusOr"); }
    if (!(node.statusOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("status")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::statusOr"); }
    if (!(node.started_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("started_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::started_atOr"); }
    if (!(node.started_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("started_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::started_atOr"); }
    if (!(node.ended_atOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("ended_at")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::ended_atOr"); }
    if (!(node.ended_atOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("ended_at")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::ended_atOr"); }
    if (!(node.cost_usdOr(1234.5) == src.value(QLatin1StringView("cost_usd")).toDouble(1234.5))) { return QStringLiteral("RunTraceRegistration::cost_usdOr"); }
    if (!(node.cost_usdOr(-7.25) == src.value(QLatin1StringView("cost_usd")).toDouble(-7.25))) { return QStringLiteral("RunTraceRegistration::cost_usdOr"); }
    if (!(node.errorOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("RunTraceRegistration::errorOr"); }
    if (!(node.errorOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("error")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("RunTraceRegistration::errorOr"); }
    if (!(node.content_expiredOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("content_expired")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("RunTraceRegistration::content_expiredOr"); }
    if (!(node.content_expiredOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("content_expired")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("RunTraceRegistration::content_expiredOr"); }
    if (!(node.truncatedOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("truncated")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("RunTraceRegistration::truncatedOr"); }
    if (!(node.truncatedOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("truncated")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("RunTraceRegistration::truncatedOr"); }
    if (!(node.incompleteOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("incomplete")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("RunTraceRegistration::incompleteOr"); }
    if (!(node.incompleteOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("incomplete")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("RunTraceRegistration::incompleteOr"); }
    return {};
}

// Returns the name of the first getter of StoredRunTraceUpdate that differs from the read of `src`, or an empty string.
inline QString checkGetters(const StoredRunTraceUpdate& node, const QJsonObject& src) {
    if (!(node.kindOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StoredRunTraceUpdate::kindOr"); }
    if (!(node.kindOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("kind")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StoredRunTraceUpdate::kindOr"); }
    if (!(node.run_idOr(QStringLiteral("fb-a")) == src.value(QLatin1StringView("run_id")).toString(QStringLiteral("fb-a")))) { return QStringLiteral("StoredRunTraceUpdate::run_idOr"); }
    if (!(node.run_idOr(QStringLiteral("fb-b")) == src.value(QLatin1StringView("run_id")).toString(QStringLiteral("fb-b")))) { return QStringLiteral("StoredRunTraceUpdate::run_idOr"); }
    if (!(node.cursorOr(static_cast<int64_t>(31337)) == static_cast<int64_t>(src.value(QLatin1StringView("cursor")).toInteger(static_cast<int64_t>(31337))))) { return QStringLiteral("StoredRunTraceUpdate::cursorOr"); }
    if (!(node.cursorOr(static_cast<int64_t>(-9)) == static_cast<int64_t>(src.value(QLatin1StringView("cursor")).toInteger(static_cast<int64_t>(-9))))) { return QStringLiteral("StoredRunTraceUpdate::cursorOr"); }
    if (!(node.content_expiredOr(true) == src.value(QLatin1StringView("content_expired")).toBool(true))) { return QStringLiteral("StoredRunTraceUpdate::content_expiredOr"); }
    if (!(node.content_expiredOr(false) == src.value(QLatin1StringView("content_expired")).toBool(false))) { return QStringLiteral("StoredRunTraceUpdate::content_expiredOr"); }
    if (!(node.truncatedOr(true) == src.value(QLatin1StringView("truncated")).toBool(true))) { return QStringLiteral("StoredRunTraceUpdate::truncatedOr"); }
    if (!(node.truncatedOr(false) == src.value(QLatin1StringView("truncated")).toBool(false))) { return QStringLiteral("StoredRunTraceUpdate::truncatedOr"); }
    if (!(node.incompleteOr(true) == src.value(QLatin1StringView("incomplete")).toBool(true))) { return QStringLiteral("StoredRunTraceUpdate::incompleteOr"); }
    if (!(node.incompleteOr(false) == src.value(QLatin1StringView("incomplete")).toBool(false))) { return QStringLiteral("StoredRunTraceUpdate::incompleteOr"); }
    return {};
}

// Returns a failure when a source key is in both `extras` and the typed fields, in neither, or in `extras` with another value.
template <typename T>
QString checkExtras(const T& node, const QJsonObject& src, const QString& where) {
    T typed = node;
    typed.extras = {};
    const QJsonObject written = typed.toJson();
    for (auto it = src.constBegin(); it != src.constEnd(); ++it) {
        const bool inExtras = node.extras.contains(it.key());
        if (inExtras == written.contains(it.key())) { return where + QStringLiteral("::extras ") + it.key(); }
        if (inExtras && node.extras.value(it.key()) != it.value()) { return where + QStringLiteral("::extras value ") + it.key(); }
    }
    for (auto it = node.extras.constBegin(); it != node.extras.constEnd(); ++it) {
        if (!src.contains(it.key())) { return where + QStringLiteral("::extras extra key ") + it.key(); }
    }
    return {};
}

QString checkTree(const GraphNodePosition& node, const QJsonObject& src);
QString checkTree(const GraphNodeUiProperties& node, const QJsonObject& src);
QString checkTree(const PropertyTypeMetadata& node, const QJsonObject& src);
QString checkTree(const DynamicSlotMetadata& node, const QJsonObject& src);
QString checkTree(const OutputCorrelation& node, const QJsonObject& src);
QString checkTree(const GraphNode& node, const QJsonObject& src);
QString checkTree(const GraphEdge& node, const QJsonObject& src);
QString checkTree(const GraphLink& node, const QJsonObject& src);
QString checkTree(const Graph& node, const QJsonObject& src);
QString checkTree(const ExampleNeeds& node, const QJsonObject& src);
QString checkTree(const WorkflowResponse& node, const QJsonObject& src);
QString checkTree(const WorkflowInterfaceInputPin& node, const QJsonObject& src);
QString checkTree(const WorkflowInterfaceOutputPin& node, const QJsonObject& src);
QString checkTree(const WorkflowInterfaceDiagnostic& node, const QJsonObject& src);
QString checkTree(const WorkflowInterfaceV1& node, const QJsonObject& src);
QString checkTree(const WorkflowVersionResponse& node, const QJsonObject& src);
QString checkTree(const Property& node, const QJsonObject& src);
QString checkTree(const OutputSlot& node, const QJsonObject& src);
QString checkTree(const ModelArtifactRef& node, const QJsonObject& src);
QString checkTree(const ModelAdapterInfo& node, const QJsonObject& src);
QString checkTree(const ModelExecutionAvailability& node, const QJsonObject& src);
QString checkTree(const UnifiedModel& node, const QJsonObject& src);
QString checkTree(const ModelPack& node, const QJsonObject& src);
QString checkTree(const FalUnitPricing& node, const QJsonObject& src);
QString checkTree(const NodeMetadata& node, const QJsonObject& src);
QString checkTree(const ValidationIssue& node, const QJsonObject& src);
QString checkTree(const MissingPackDetailsPacksItem& node, const QJsonObject& src);
QString checkTree(const MissingPackInstallTrue& node, const QJsonObject& src);
QString checkTree(const MissingPackInstallFalse& node, const QJsonObject& src);
QString checkTree(const MissingPackDetails& node, const QJsonObject& src);
QString checkTree(const JobUpdate& node, const QJsonObject& src);
QString checkTree(const MissingRuntimeDetails& node, const QJsonObject& src);
QString checkTree(const NodeErrorDetail& node, const QJsonObject& src);
QString checkTree(const ProviderCost& node, const QJsonObject& src);
QString checkTree(const NodeUpdate& node, const QJsonObject& src);
QString checkTree(const EdgeUpdate& node, const QJsonObject& src);
QString checkTree(const NodeProgress& node, const QJsonObject& src);
QString checkTree(const OutputUpdate& node, const QJsonObject& src);
QString checkTree(const SaveUpdate& node, const QJsonObject& src);
QString checkTree(const GenerationComplete& node, const QJsonObject& src);
QString checkTree(const LogUpdate& node, const QJsonObject& src);
QString checkTree(const Notification& node, const QJsonObject& src);
QString checkTree(const ErrorMessage& node, const QJsonObject& src);
QString checkTree(const WireChunkContentMetadata& node, const QJsonObject& src);
QString checkTree(const WireChunk& node, const QJsonObject& src);
QString checkTree(const GenerationOrigin& node, const QJsonObject& src);
QString checkTree(const GenerationReceiptCost& node, const QJsonObject& src);
QString checkTree(const GenerationReceipt& node, const QJsonObject& src);
QString checkTree(const Prediction& node, const QJsonObject& src);
QString checkTree(const ProviderCallFailed& node, const QJsonObject& src);
QString checkTree(const TraceRecordStatus& node, const QJsonObject& src);
QString checkTree(const TraceRecordEventsItem& node, const QJsonObject& src);
QString checkTree(const TraceRecord& node, const QJsonObject& src);
QString checkTree(const RunTraceParent& node, const QJsonObject& src);
QString checkTree(const RunTraceRegistration& node, const QJsonObject& src);
QString checkTree(const StoredRunTraceUpdate& node, const QJsonObject& src);
QString checkTree(const PropertyTypeMetadataValuesItem& node, const QJsonValue& src);
QString checkTree(const GraphNodeDynamicInputsValue& node, const QJsonValue& src);
QString checkTree(const NodeMetadataCacheTtl& node, const QJsonValue& src);
QString checkTree(const MissingPackInstall& node, const QJsonValue& src);

// Checks GraphNodePosition and each struct inside it against `src`.
inline QString checkTree(const GraphNodePosition& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GraphNodePosition")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GraphNodeUiProperties and each struct inside it against `src`.
inline QString checkTree(const GraphNodeUiProperties& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GraphNodeUiProperties")); !e.isEmpty()) { return e; }
    if (node.position.has_value()) { if (const QString e = checkTree(node.position->get(), src.value(QStringLiteral("position")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks PropertyTypeMetadata and each struct inside it against `src`.
inline QString checkTree(const PropertyTypeMetadata& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("PropertyTypeMetadata")); !e.isEmpty()) { return e; }
    if (node.values.has_value() && node.values->value.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("values")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.values->value)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.type_args.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("type_args")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.type_args)) { if (el0) { if (const QString e = checkTree(*el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } } ++i0; } } }
    return {};
}

// Checks DynamicSlotMetadata and each struct inside it against `src`.
inline QString checkTree(const DynamicSlotMetadata& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("DynamicSlotMetadata")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::DynamicSlotMetadata::Field::Type)) { if (const QString e = checkTree(node.type, src.value(QStringLiteral("type")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks OutputCorrelation and each struct inside it against `src`.
inline QString checkTree(const OutputCorrelation& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("OutputCorrelation")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GraphNode and each struct inside it against `src`.
inline QString checkTree(const GraphNode& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GraphNode")); !e.isEmpty()) { return e; }
    if (node.ui_properties.has_value() && node.ui_properties->value.has_value()) { if (const QString e = checkTree(node.ui_properties->value->get(), src.value(QStringLiteral("ui_properties")).toObject()); !e.isEmpty()) { return e; } }
    if (node.dynamic_inputs().has_value()) { { const QJsonObject o0 = src.value(QStringLiteral("dynamic_inputs")).toObject(); for (const auto& kv0 : (*node.dynamic_inputs())) { if (const QString e = checkTree(kv0.second, o0.value(kv0.first)); !e.isEmpty()) { return e; } } } }
    if (node.dynamic_outputs().has_value()) { { const QJsonObject o0 = src.value(QStringLiteral("dynamic_outputs")).toObject(); for (const auto& kv0 : (*node.dynamic_outputs())) { if (const QString e = checkTree(kv0.second, o0.value(kv0.first).toObject()); !e.isEmpty()) { return e; } } } }
    if (node.dynamic_output_correlation().has_value()) { { const QJsonObject o0 = src.value(QStringLiteral("dynamic_output_correlation")).toObject(); for (const auto& kv0 : (*node.dynamic_output_correlation())) { if (const QString e = checkTree(kv0.second, o0.value(kv0.first).toObject()); !e.isEmpty()) { return e; } } } }
    return {};
}

// Checks GraphEdge and each struct inside it against `src`.
inline QString checkTree(const GraphEdge& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GraphEdge")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GraphLink and each struct inside it against `src`.
inline QString checkTree(const GraphLink& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GraphLink")); !e.isEmpty()) { return e; }
    return {};
}

// Checks Graph and each struct inside it against `src`.
inline QString checkTree(const Graph& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("Graph")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::Graph::Field::Nodes)) { { const QJsonArray a0 = src.value(QStringLiteral("nodes")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.nodes) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nodetool::node_editor::schema::Graph::Field::Edges)) { { const QJsonArray a0 = src.value(QStringLiteral("edges")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.edges) { if (const QString e = checkTree(el0.get(), a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.links.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("links")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.links)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ExampleNeeds and each struct inside it against `src`.
inline QString checkTree(const ExampleNeeds& node, const QJsonObject& src) {
    if (const QString e = checkExtras(node, src, QStringLiteral("ExampleNeeds")); !e.isEmpty()) { return e; }
    return {};
}

// Checks WorkflowResponse and each struct inside it against `src`.
inline QString checkTree(const WorkflowResponse& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowResponse")); !e.isEmpty()) { return e; }
    if (node.graph.has_value() && node.graph->value.has_value()) { if (const QString e = checkTree(node.graph->value->get(), src.value(QStringLiteral("graph")).toObject()); !e.isEmpty()) { return e; } }
    if (node.needs().has_value() && node.needs()->value.has_value()) { if (const QString e = checkTree(node.needs()->value->get(), src.value(QStringLiteral("needs")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks WorkflowInterfaceInputPin and each struct inside it against `src`.
inline QString checkTree(const WorkflowInterfaceInputPin& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowInterfaceInputPin")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::WorkflowInterfaceInputPin::Field::Type)) { if (const QString e = checkTree(node.type, src.value(QStringLiteral("type")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks WorkflowInterfaceOutputPin and each struct inside it against `src`.
inline QString checkTree(const WorkflowInterfaceOutputPin& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowInterfaceOutputPin")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::WorkflowInterfaceOutputPin::Field::Type)) { if (const QString e = checkTree(node.type, src.value(QStringLiteral("type")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks WorkflowInterfaceDiagnostic and each struct inside it against `src`.
inline QString checkTree(const WorkflowInterfaceDiagnostic& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowInterfaceDiagnostic")); !e.isEmpty()) { return e; }
    return {};
}

// Checks WorkflowInterfaceV1 and each struct inside it against `src`.
inline QString checkTree(const WorkflowInterfaceV1& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowInterfaceV1")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::WorkflowInterfaceV1::Field::Inputs)) { { const QJsonArray a0 = src.value(QStringLiteral("inputs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.inputs) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nodetool::node_editor::schema::WorkflowInterfaceV1::Field::Outputs)) { { const QJsonArray a0 = src.value(QStringLiteral("outputs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.outputs) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nodetool::node_editor::schema::WorkflowInterfaceV1::Field::Diagnostics)) { { const QJsonArray a0 = src.value(QStringLiteral("diagnostics")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.diagnostics) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks WorkflowVersionResponse and each struct inside it against `src`.
inline QString checkTree(const WorkflowVersionResponse& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WorkflowVersionResponse")); !e.isEmpty()) { return e; }
    return {};
}

// Checks Property and each struct inside it against `src`.
inline QString checkTree(const Property& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("Property")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::Property::Field::Type)) { if (const QString e = checkTree(node.type, src.value(QStringLiteral("type")).toObject()); !e.isEmpty()) { return e; } }
    if (node.values.has_value() && node.values->value.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("values")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.values->value)) { if (const QString e = checkTree(el0, a0.at(i0)); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks OutputSlot and each struct inside it against `src`.
inline QString checkTree(const OutputSlot& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("OutputSlot")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::OutputSlot::Field::Type)) { if (const QString e = checkTree(node.type, src.value(QStringLiteral("type")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ModelArtifactRef and each struct inside it against `src`.
inline QString checkTree(const ModelArtifactRef& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ModelArtifactRef")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ModelAdapterInfo and each struct inside it against `src`.
inline QString checkTree(const ModelAdapterInfo& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ModelAdapterInfo")); !e.isEmpty()) { return e; }
    if (node.artifact_ref.has_value() && node.artifact_ref->value.has_value()) { if (const QString e = checkTree(node.artifact_ref->value->get(), src.value(QStringLiteral("artifact_ref")).toObject()); !e.isEmpty()) { return e; } }
    if (node.extra_artifact_refs.has_value() && node.extra_artifact_refs->value.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("extra_artifact_refs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.extra_artifact_refs->value)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks ModelExecutionAvailability and each struct inside it against `src`.
inline QString checkTree(const ModelExecutionAvailability& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ModelExecutionAvailability")); !e.isEmpty()) { return e; }
    return {};
}

// Checks UnifiedModel and each struct inside it against `src`.
inline QString checkTree(const UnifiedModel& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("UnifiedModel")); !e.isEmpty()) { return e; }
    if (node.adapter.has_value() && node.adapter->value.has_value()) { if (const QString e = checkTree(node.adapter->value->get(), src.value(QStringLiteral("adapter")).toObject()); !e.isEmpty()) { return e; } }
    if (node.execution.has_value() && node.execution->value.has_value()) { if (const QString e = checkTree(node.execution->value->get(), src.value(QStringLiteral("execution")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ModelPack and each struct inside it against `src`.
inline QString checkTree(const ModelPack& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ModelPack")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::ModelPack::Field::Models)) { { const QJsonArray a0 = src.value(QStringLiteral("models")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.models) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks FalUnitPricing and each struct inside it against `src`.
inline QString checkTree(const FalUnitPricing& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("FalUnitPricing")); !e.isEmpty()) { return e; }
    return {};
}

// Checks NodeMetadata and each struct inside it against `src`.
inline QString checkTree(const NodeMetadata& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("NodeMetadata")); !e.isEmpty()) { return e; }
    if (node.properties.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("properties")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.properties)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.outputs.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("outputs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.outputs)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.recommended_models.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("recommended_models")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.recommended_models)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.output_correlation.has_value()) { { const QJsonObject o0 = src.value(QStringLiteral("output_correlation")).toObject(); for (const auto& kv0 : (*node.output_correlation)) { if (const QString e = checkTree(kv0.second, o0.value(kv0.first).toObject()); !e.isEmpty()) { return e; } } } }
    if (node.allowed_dynamic_slot_types.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("allowed_dynamic_slot_types")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.allowed_dynamic_slot_types)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.cache_ttl.has_value()) { if (const QString e = checkTree(node.cache_ttl->get(), src.value(QStringLiteral("cache_ttl"))); !e.isEmpty()) { return e; } }
    if (node.model_packs.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("model_packs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.model_packs)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.fal_unit_pricing.has_value() && node.fal_unit_pricing->value.has_value()) { if (const QString e = checkTree(node.fal_unit_pricing->value->get(), src.value(QStringLiteral("fal_unit_pricing")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ValidationIssue and each struct inside it against `src`.
inline QString checkTree(const ValidationIssue& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ValidationIssue")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MissingPackDetailsPacksItem and each struct inside it against `src`.
inline QString checkTree(const MissingPackDetailsPacksItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MissingPackDetailsPacksItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MissingPackInstallTrue and each struct inside it against `src`.
inline QString checkTree(const MissingPackInstallTrue& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MissingPackInstallTrue")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MissingPackInstallFalse and each struct inside it against `src`.
inline QString checkTree(const MissingPackInstallFalse& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MissingPackInstallFalse")); !e.isEmpty()) { return e; }
    return {};
}

// Checks MissingPackDetails and each struct inside it against `src`.
inline QString checkTree(const MissingPackDetails& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MissingPackDetails")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::MissingPackDetails::Field::Packs)) { { const QJsonArray a0 = src.value(QStringLiteral("packs")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.packs) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.has(nodetool::node_editor::schema::MissingPackDetails::Field::Install)) { if (const QString e = checkTree(node.install, src.value(QStringLiteral("install"))); !e.isEmpty()) { return e; } }
    return {};
}

// Checks JobUpdate and each struct inside it against `src`.
inline QString checkTree(const JobUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("JobUpdate")); !e.isEmpty()) { return e; }
    if (node.validation_issues.has_value() && node.validation_issues->value.has_value()) { { const QJsonArray a0 = src.value(QStringLiteral("validation_issues")).toArray(); qsizetype i0 = 0; for (const auto& el0 : (*node.validation_issues->value)) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    if (node.missing_pack.has_value() && node.missing_pack->value.has_value()) { if (const QString e = checkTree(node.missing_pack->value->get(), src.value(QStringLiteral("missing_pack")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks MissingRuntimeDetails and each struct inside it against `src`.
inline QString checkTree(const MissingRuntimeDetails& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("MissingRuntimeDetails")); !e.isEmpty()) { return e; }
    return {};
}

// Checks NodeErrorDetail and each struct inside it against `src`.
inline QString checkTree(const NodeErrorDetail& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("NodeErrorDetail")); !e.isEmpty()) { return e; }
    if (node.missing_runtime.has_value() && node.missing_runtime->value.has_value()) { if (const QString e = checkTree(node.missing_runtime->value->get(), src.value(QStringLiteral("missing_runtime")).toObject()); !e.isEmpty()) { return e; } }
    if (node.missing_pack.has_value() && node.missing_pack->value.has_value()) { if (const QString e = checkTree(node.missing_pack->value->get(), src.value(QStringLiteral("missing_pack")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ProviderCost and each struct inside it against `src`.
inline QString checkTree(const ProviderCost& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProviderCost")); !e.isEmpty()) { return e; }
    return {};
}

// Checks NodeUpdate and each struct inside it against `src`.
inline QString checkTree(const NodeUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("NodeUpdate")); !e.isEmpty()) { return e; }
    if (node.error_detail.has_value() && node.error_detail->value.has_value()) { if (const QString e = checkTree(node.error_detail->value->get(), src.value(QStringLiteral("error_detail")).toObject()); !e.isEmpty()) { return e; } }
    if (node.provider_cost.has_value() && node.provider_cost->value.has_value()) { if (const QString e = checkTree(node.provider_cost->value->get(), src.value(QStringLiteral("provider_cost")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks EdgeUpdate and each struct inside it against `src`.
inline QString checkTree(const EdgeUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("EdgeUpdate")); !e.isEmpty()) { return e; }
    return {};
}

// Checks NodeProgress and each struct inside it against `src`.
inline QString checkTree(const NodeProgress& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("NodeProgress")); !e.isEmpty()) { return e; }
    return {};
}

// Checks OutputUpdate and each struct inside it against `src`.
inline QString checkTree(const OutputUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("OutputUpdate")); !e.isEmpty()) { return e; }
    return {};
}

// Checks SaveUpdate and each struct inside it against `src`.
inline QString checkTree(const SaveUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("SaveUpdate")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GenerationComplete and each struct inside it against `src`.
inline QString checkTree(const GenerationComplete& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GenerationComplete")); !e.isEmpty()) { return e; }
    return {};
}

// Checks LogUpdate and each struct inside it against `src`.
inline QString checkTree(const LogUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("LogUpdate")); !e.isEmpty()) { return e; }
    return {};
}

// Checks Notification and each struct inside it against `src`.
inline QString checkTree(const Notification& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("Notification")); !e.isEmpty()) { return e; }
    return {};
}

// Checks ErrorMessage and each struct inside it against `src`.
inline QString checkTree(const ErrorMessage& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ErrorMessage")); !e.isEmpty()) { return e; }
    return {};
}

// Checks WireChunkContentMetadata and each struct inside it against `src`.
inline QString checkTree(const WireChunkContentMetadata& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WireChunkContentMetadata")); !e.isEmpty()) { return e; }
    return {};
}

// Checks WireChunk and each struct inside it against `src`.
inline QString checkTree(const WireChunk& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("WireChunk")); !e.isEmpty()) { return e; }
    if (node.content_metadata.has_value()) { if (const QString e = checkTree(node.content_metadata->get(), src.value(QStringLiteral("content_metadata")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks GenerationOrigin and each struct inside it against `src`.
inline QString checkTree(const GenerationOrigin& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GenerationOrigin")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GenerationReceiptCost and each struct inside it against `src`.
inline QString checkTree(const GenerationReceiptCost& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GenerationReceiptCost")); !e.isEmpty()) { return e; }
    return {};
}

// Checks GenerationReceipt and each struct inside it against `src`.
inline QString checkTree(const GenerationReceipt& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("GenerationReceipt")); !e.isEmpty()) { return e; }
    if (node.cost.has_value() && node.cost->value.has_value()) { if (const QString e = checkTree(node.cost->value->get(), src.value(QStringLiteral("cost")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks Prediction and each struct inside it against `src`.
inline QString checkTree(const Prediction& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("Prediction")); !e.isEmpty()) { return e; }
    if (node.origin.has_value()) { if (const QString e = checkTree(node.origin->get(), src.value(QStringLiteral("origin")).toObject()); !e.isEmpty()) { return e; } }
    if (node.receipt.has_value() && node.receipt->value.has_value()) { if (const QString e = checkTree(node.receipt->value->get(), src.value(QStringLiteral("receipt")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

// Checks ProviderCallFailed and each struct inside it against `src`.
inline QString checkTree(const ProviderCallFailed& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("ProviderCallFailed")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TraceRecordStatus and each struct inside it against `src`.
inline QString checkTree(const TraceRecordStatus& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TraceRecordStatus")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TraceRecordEventsItem and each struct inside it against `src`.
inline QString checkTree(const TraceRecordEventsItem& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TraceRecordEventsItem")); !e.isEmpty()) { return e; }
    return {};
}

// Checks TraceRecord and each struct inside it against `src`.
inline QString checkTree(const TraceRecord& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("TraceRecord")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::TraceRecord::Field::Status)) { if (const QString e = checkTree(node.status, src.value(QStringLiteral("status")).toObject()); !e.isEmpty()) { return e; } }
    if (node.has(nodetool::node_editor::schema::TraceRecord::Field::Events)) { { const QJsonArray a0 = src.value(QStringLiteral("events")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.events) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks RunTraceParent and each struct inside it against `src`.
inline QString checkTree(const RunTraceParent& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("RunTraceParent")); !e.isEmpty()) { return e; }
    return {};
}

// Checks RunTraceRegistration and each struct inside it against `src`.
inline QString checkTree(const RunTraceRegistration& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("RunTraceRegistration")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::RunTraceRegistration::Field::Parents)) { { const QJsonArray a0 = src.value(QStringLiteral("parents")).toArray(); qsizetype i0 = 0; for (const auto& el0 : node.parents) { if (const QString e = checkTree(el0, a0.at(i0).toObject()); !e.isEmpty()) { return e; } ++i0; } } }
    return {};
}

// Checks StoredRunTraceUpdate and each struct inside it against `src`.
inline QString checkTree(const StoredRunTraceUpdate& node, const QJsonObject& src) {
    if (const QString e = checkGetters(node, src); !e.isEmpty()) { return e; }
    if (const QString e = checkExtras(node, src, QStringLiteral("StoredRunTraceUpdate")); !e.isEmpty()) { return e; }
    if (node.has(nodetool::node_editor::schema::StoredRunTraceUpdate::Field::Record)) { if (const QString e = checkTree(node.record, src.value(QStringLiteral("record")).toObject()); !e.isEmpty()) { return e; } }
    return {};
}

inline QString checkTree(const PropertyTypeMetadataValuesItem& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const GraphNodeDynamicInputsValue& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const NodeMetadataCacheTtl& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

inline QString checkTree(const MissingPackInstall& node, const QJsonValue& src) {
    return std::visit([&src](const auto& alt) -> QString {
        if constexpr (requires { checkTree(alt, src.toObject()); }) {
            return checkTree(alt, src.toObject());
        } else if constexpr (requires { checkTree(alt, src); }) {
            return checkTree(alt, src);
        } else {
            return {};
        }
    }, node);
}

}  // namespace nodetool::node_editor::schema
