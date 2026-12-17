// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (sketch)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/sketch_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::sketch {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

SketchDocumentLikeCanvas fromJson_SketchDocumentLikeCanvas(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeCanvas& value);
nlohmann::json toJson_SketchDocumentLikeCanvas(const SketchDocumentLikeCanvas& value);
SketchDocumentLikeViewportPan fromJson_SketchDocumentLikeViewportPan(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeViewportPan& value);
nlohmann::json toJson_SketchDocumentLikeViewportPan(const SketchDocumentLikeViewportPan& value);
SketchDocumentLikeViewport fromJson_SketchDocumentLikeViewport(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeViewport& value);
nlohmann::json toJson_SketchDocumentLikeViewport(const SketchDocumentLikeViewport& value);
SketchDocumentLikeHistoryItemDocumentCanvas fromJson_SketchDocumentLikeHistoryItemDocumentCanvas(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeHistoryItemDocumentCanvas& value);
nlohmann::json toJson_SketchDocumentLikeHistoryItemDocumentCanvas(const SketchDocumentLikeHistoryItemDocumentCanvas& value);
SketchDocumentLikeHistoryItemGuidesItem fromJson_SketchDocumentLikeHistoryItemGuidesItem(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeHistoryItemGuidesItem& value);
nlohmann::json toJson_SketchDocumentLikeHistoryItemGuidesItem(const SketchDocumentLikeHistoryItemGuidesItem& value);
SketchDocumentLikeHistoryItem fromJson_SketchDocumentLikeHistoryItem(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeHistoryItem& value);
nlohmann::json toJson_SketchDocumentLikeHistoryItem(const SketchDocumentLikeHistoryItem& value);
SketchDocumentLikeMetadata fromJson_SketchDocumentLikeMetadata(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLikeMetadata& value);
nlohmann::json toJson_SketchDocumentLikeMetadata(const SketchDocumentLikeMetadata& value);
SketchRefinedBrief fromJson_SketchRefinedBrief(const nlohmann::json& obj);
nlohmann::json toJson(const SketchRefinedBrief& value);
nlohmann::json toJson_SketchRefinedBrief(const SketchRefinedBrief& value);
SketchSetup fromJson_SketchSetup(const nlohmann::json& obj);
nlohmann::json toJson(const SketchSetup& value);
nlohmann::json toJson_SketchSetup(const SketchSetup& value);
SketchDocumentLike fromJson_SketchDocumentLike(const nlohmann::json& obj);
nlohmann::json toJson(const SketchDocumentLike& value);
nlohmann::json toJson_SketchDocumentLike(const SketchDocumentLike& value);
LayerVersion fromJson_LayerVersion(const nlohmann::json& obj);
nlohmann::json toJson(const LayerVersion& value);
nlohmann::json toJson_LayerVersion(const LayerVersion& value);
CreateLayerResponse fromJson_CreateLayerResponse(const nlohmann::json& obj);
nlohmann::json toJson(const CreateLayerResponse& value);
nlohmann::json toJson_CreateLayerResponse(const CreateLayerResponse& value);
ImageDocumentData fromJson_ImageDocumentData(const nlohmann::json& obj);
nlohmann::json toJson(const ImageDocumentData& value);
nlohmann::json toJson_ImageDocumentData(const ImageDocumentData& value);
ImageDocumentResponse fromJson_ImageDocumentResponse(const nlohmann::json& obj);
nlohmann::json toJson(const ImageDocumentResponse& value);
nlohmann::json toJson_ImageDocumentResponse(const ImageDocumentResponse& value);
ImageDocumentListItem fromJson_ImageDocumentListItem(const nlohmann::json& obj);
nlohmann::json toJson(const ImageDocumentListItem& value);
nlohmann::json toJson_ImageDocumentListItem(const ImageDocumentListItem& value);
PatchImageDocumentInputDocumentSketchCanvas fromJson_PatchImageDocumentInputDocumentSketchCanvas(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchCanvas& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchCanvas(const PatchImageDocumentInputDocumentSketchCanvas& value);
PatchImageDocumentInputDocumentSketchViewportPan fromJson_PatchImageDocumentInputDocumentSketchViewportPan(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchViewportPan& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchViewportPan(const PatchImageDocumentInputDocumentSketchViewportPan& value);
PatchImageDocumentInputDocumentSketchViewport fromJson_PatchImageDocumentInputDocumentSketchViewport(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchViewport& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchViewport(const PatchImageDocumentInputDocumentSketchViewport& value);
PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas fromJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(const PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas& value);
PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem fromJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(const PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem& value);
PatchImageDocumentInputDocumentSketchHistoryItem fromJson_PatchImageDocumentInputDocumentSketchHistoryItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItem& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItem(const PatchImageDocumentInputDocumentSketchHistoryItem& value);
PatchImageDocumentInputDocumentSketchMetadata fromJson_PatchImageDocumentInputDocumentSketchMetadata(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchMetadata& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchMetadata(const PatchImageDocumentInputDocumentSketchMetadata& value);
PatchImageDocumentInputDocumentSketchSetupRefined fromJson_PatchImageDocumentInputDocumentSketchSetupRefined(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchSetupRefined& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchSetupRefined(const PatchImageDocumentInputDocumentSketchSetupRefined& value);
PatchImageDocumentInputDocumentSketchSetup fromJson_PatchImageDocumentInputDocumentSketchSetup(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchSetup& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketchSetup(const PatchImageDocumentInputDocumentSketchSetup& value);
PatchImageDocumentInputDocumentSketch fromJson_PatchImageDocumentInputDocumentSketch(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentSketch& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentSketch(const PatchImageDocumentInputDocumentSketch& value);
PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem fromJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(const PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem& value);
PatchImageDocumentInputDocumentLayerBindingsItem fromJson_PatchImageDocumentInputDocumentLayerBindingsItem(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocumentLayerBindingsItem& value);
nlohmann::json toJson_PatchImageDocumentInputDocumentLayerBindingsItem(const PatchImageDocumentInputDocumentLayerBindingsItem& value);
PatchImageDocumentInputDocument fromJson_PatchImageDocumentInputDocument(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInputDocument& value);
nlohmann::json toJson_PatchImageDocumentInputDocument(const PatchImageDocumentInputDocument& value);
PatchImageDocumentInput fromJson_PatchImageDocumentInput(const nlohmann::json& obj);
nlohmann::json toJson(const PatchImageDocumentInput& value);
nlohmann::json toJson_PatchImageDocumentInput(const PatchImageDocumentInput& value);
ImageDocumentUpdateInput fromJson_ImageDocumentUpdateInput(const nlohmann::json& obj);
nlohmann::json toJson(const ImageDocumentUpdateInput& value);
nlohmann::json toJson_ImageDocumentUpdateInput(const ImageDocumentUpdateInput& value);
ImageDocumentUpdateOutput fromJson_ImageDocumentUpdateOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ImageDocumentUpdateOutput& value);
nlohmann::json toJson_ImageDocumentUpdateOutput(const ImageDocumentUpdateOutput& value);

}  // namespace nodetool::protocol::sketch
