// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (sketch)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use sketch_validators.h for strict Zod-compatible validation before decoding.): 2
//   1. patchImageDocumentInput (PatchImageDocumentInput, def=object): refine#1
//   2. imageDocumentUpdateInput (ImageDocumentUpdateInput, def=object): refine#1

#pragma once

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nodetool::protocol::sketch {

// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).
// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.
struct OpaqueJson {
    std::string raw = "null";
    bool operator==(const OpaqueJson&) const = default;
    bool isNull() const noexcept { return raw.empty() || raw == "null"; }
    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }
};

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

struct SketchDocumentLikeCanvas;
struct SketchDocumentLikeViewportPan;
struct SketchDocumentLikeViewport;
struct SketchDocumentLikeHistoryItemDocumentCanvas;
struct SketchDocumentLikeHistoryItemGuidesItem;
struct SketchDocumentLikeHistoryItem;
struct SketchDocumentLikeMetadata;
struct SketchRefinedBrief;
struct SketchSetup;
struct SketchDocumentLike;
struct LayerVersion;
struct CreateLayerResponse;
struct ImageDocumentData;
struct ImageDocumentResponse;
struct ImageDocumentListItem;
struct PatchImageDocumentInputDocumentSketchCanvas;
struct PatchImageDocumentInputDocumentSketchViewportPan;
struct PatchImageDocumentInputDocumentSketchViewport;
struct PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas;
struct PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem;
struct PatchImageDocumentInputDocumentSketchHistoryItem;
struct PatchImageDocumentInputDocumentSketchMetadata;
struct PatchImageDocumentInputDocumentSketchSetupRefined;
struct PatchImageDocumentInputDocumentSketchSetup;
struct PatchImageDocumentInputDocumentSketch;
struct PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem;
struct PatchImageDocumentInputDocumentLayerBindingsItem;
struct PatchImageDocumentInputDocument;
struct PatchImageDocumentInput;
struct ImageDocumentUpdateInput;
struct ImageDocumentUpdateOutput;

enum class SketchDocumentLikeHistoryItemGuidesItemOrientation {
    Horizontal,
    Vertical,
};
std::string_view toJsonString(SketchDocumentLikeHistoryItemGuidesItemOrientation value) noexcept;
std::optional<SketchDocumentLikeHistoryItemGuidesItemOrientation> fromJsonString_SketchDocumentLikeHistoryItemGuidesItemOrientation(std::string_view value) noexcept;

enum class SketchDocumentLikeHistoryItemRestoreMode {
    Full,
    StructureOnly,
};
std::string_view toJsonString(SketchDocumentLikeHistoryItemRestoreMode value) noexcept;
std::optional<SketchDocumentLikeHistoryItemRestoreMode> fromJsonString_SketchDocumentLikeHistoryItemRestoreMode(std::string_view value) noexcept;

enum class SketchSetupStage {
    Idea,
    UseCase,
    Review,
    Look,
    Done,
};
std::string_view toJsonString(SketchSetupStage value) noexcept;
std::optional<SketchSetupStage> fromJsonString_SketchSetupStage(std::string_view value) noexcept;

enum class LayerBindingKind {
    Workflow,
    TextToImage,
    ImageToImage,
    Inpaint,
};
std::string_view toJsonString(LayerBindingKind value) noexcept;
std::optional<LayerBindingKind> fromJsonString_LayerBindingKind(std::string_view value) noexcept;

enum class CreateLayerResponseStatus {
    Draft,
    Queued,
    Generating,
    Generated,
    Stale,
    Failed,
    Locked,
    Missing,
};
std::string_view toJsonString(CreateLayerResponseStatus value) noexcept;
std::optional<CreateLayerResponseStatus> fromJsonString_CreateLayerResponseStatus(std::string_view value) noexcept;

enum class LayerVersionStatus {
    Success,
    Failed,
    Cancelled,
};
std::string_view toJsonString(LayerVersionStatus value) noexcept;
std::optional<LayerVersionStatus> fromJsonString_LayerVersionStatus(std::string_view value) noexcept;

struct SketchDocumentLikeCanvas {
    double width{};
    double height{};
    std::optional<std::string> backgroundColor{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_width = 0;
    static constexpr std::size_t kOmitted_height = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchDocumentLikeCanvas&) const = default;
};

struct SketchDocumentLikeViewportPan {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchDocumentLikeViewportPan&) const = default;
};

struct SketchDocumentLikeViewport {
    double zoom{};
    SketchDocumentLikeViewportPan pan{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_zoom = 0;
    static constexpr std::size_t kOmitted_pan = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchDocumentLikeViewport&) const = default;
};

struct SketchDocumentLikeHistoryItemDocumentCanvas {
    double width{};
    double height{};
    std::optional<std::string> backgroundColor{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_width = 0;
    static constexpr std::size_t kOmitted_height = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchDocumentLikeHistoryItemDocumentCanvas&) const = default;
};

struct SketchDocumentLikeHistoryItemGuidesItem {
    std::string id{};
    SketchDocumentLikeHistoryItemGuidesItemOrientation orientation{};
    double position{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_orientation = 1;
    static constexpr std::size_t kOmitted_position = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const SketchDocumentLikeHistoryItemGuidesItem&) const = default;
};

struct SketchDocumentLikeHistoryItem {
    std::optional<std::vector<std::string>> changedLayerIds{};
    std::map<std::string, std::optional<std::string>> layerSnapshots{};
    std::vector<std::map<std::string, OpaqueJson>> layerStructure{};
    SketchDocumentLikeHistoryItemDocumentCanvas documentCanvas{};
    std::string activeLayerId{};
    std::optional<std::string> maskLayerId{};
    std::optional<OpaqueJson> selection{};
    std::optional<std::vector<SketchDocumentLikeHistoryItemGuidesItem>> guides{};
    SketchDocumentLikeHistoryItemRestoreMode restoreMode{};
    std::string action{};
    std::optional<std::string> timing{};
    double timestamp{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_layerSnapshots = 0;
    static constexpr std::size_t kOmitted_layerStructure = 1;
    static constexpr std::size_t kOmitted_documentCanvas = 2;
    static constexpr std::size_t kOmitted_activeLayerId = 3;
    static constexpr std::size_t kOmitted_maskLayerId = 4;
    static constexpr std::size_t kOmitted_restoreMode = 5;
    static constexpr std::size_t kOmitted_action = 6;
    static constexpr std::size_t kOmitted_timestamp = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const SketchDocumentLikeHistoryItem&) const = default;
};

struct SketchDocumentLikeMetadata {
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_createdAt = 0;
    static constexpr std::size_t kOmitted_updatedAt = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchDocumentLikeMetadata&) const = default;
};

struct SketchRefinedBrief {
    std::string subject = std::string("");
    std::string composition = std::string("");
    std::string lighting = std::string("");
    std::string style_words = std::string("");
    std::string negative = std::string("");
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_subject = 0;
    static constexpr std::size_t kOmitted_composition = 1;
    static constexpr std::size_t kOmitted_lighting = 2;
    static constexpr std::size_t kOmitted_style_words = 3;
    static constexpr std::size_t kOmitted_negative = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const SketchRefinedBrief&) const = default;
};

struct SketchSetup {
    SketchSetupStage stage = SketchSetupStage::Done;
    std::string brief = std::string("");
    std::optional<std::string> use_case{};
    std::optional<SketchRefinedBrief> refined{};
    std::optional<int64_t> variations{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const SketchSetup&) const = default;
};

struct SketchDocumentLike {
    double version{};
    SketchDocumentLikeCanvas canvas{};
    std::vector<OpaqueJson> layers{};
    std::string activeLayerId{};
    std::optional<Nullable<std::string>> maskLayerId{};
    std::optional<std::map<std::string, OpaqueJson>> toolSettings{};
    std::optional<std::string> activeTool{};
    std::optional<SketchDocumentLikeViewport> viewport{};
    std::optional<std::vector<SketchDocumentLikeHistoryItem>> history{};
    std::optional<double> historyIndex{};
    std::optional<SketchDocumentLikeMetadata> metadata{};
    std::optional<SketchSetup> setup{};
    std::optional<std::vector<SketchDocumentLikeHistoryItemGuidesItem>> guides{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_canvas = 1;
    static constexpr std::size_t kOmitted_layers = 2;
    static constexpr std::size_t kOmitted_activeLayerId = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const SketchDocumentLike&) const = default;
};

struct LayerVersion {
    std::string id{};
    std::string createdAt{};
    std::string jobId{};
    std::string assetId{};
    std::string workflowUpdatedAt{};
    std::string dependencyHash{};
    std::map<std::string, OpaqueJson> paramOverridesSnapshot{};
    std::optional<double> costCredits{};
    std::optional<double> durationMs{};
    LayerVersionStatus status{};
    std::optional<bool> favorite{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_createdAt = 1;
    static constexpr std::size_t kOmitted_jobId = 2;
    static constexpr std::size_t kOmitted_assetId = 3;
    static constexpr std::size_t kOmitted_workflowUpdatedAt = 4;
    static constexpr std::size_t kOmitted_dependencyHash = 5;
    static constexpr std::size_t kOmitted_paramOverridesSnapshot = 6;
    static constexpr std::size_t kOmitted_status = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const LayerVersion&) const = default;
};

struct CreateLayerResponse {
    std::string layerId{};
    std::optional<LayerBindingKind> kind{};
    std::optional<std::string> workflowId{};
    std::optional<std::string> selectedOutputNodeId{};
    std::optional<std::map<std::string, OpaqueJson>> paramOverrides{};
    std::optional<std::string> prompt{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<Nullable<std::string>> sourceLayerId{};
    std::optional<Nullable<std::string>> sourceAssetId{};
    std::optional<Nullable<std::string>> maskAssetId{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<double> strength{};
    std::optional<double> numInferenceSteps{};
    std::optional<double> seed{};
    std::optional<std::string> dependencyHash{};
    std::optional<std::string> lastGeneratedHash{};
    std::optional<std::string> currentAssetId{};
    CreateLayerResponseStatus status{};
    std::vector<LayerVersion> versions{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_layerId = 0;
    static constexpr std::size_t kOmitted_status = 1;
    static constexpr std::size_t kOmitted_versions = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const CreateLayerResponse&) const = default;
};

struct ImageDocumentData {
    SketchDocumentLike sketch{};
    std::vector<CreateLayerResponse> layerBindings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_sketch = 0;
    static constexpr std::size_t kOmitted_layerBindings = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ImageDocumentData&) const = default;
};

struct ImageDocumentResponse {
    std::string id{};
    std::string projectId{};
    std::optional<std::string> workflowId{};
    std::string name{};
    double width{};
    double height{};
    std::string backgroundColor{};
    ImageDocumentData document{};
    std::optional<std::string> thumbnailAssetId{};
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_width = 3;
    static constexpr std::size_t kOmitted_height = 4;
    static constexpr std::size_t kOmitted_backgroundColor = 5;
    static constexpr std::size_t kOmitted_document = 6;
    static constexpr std::size_t kOmitted_createdAt = 7;
    static constexpr std::size_t kOmitted_updatedAt = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ImageDocumentResponse&) const = default;
};

struct ImageDocumentListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_updatedAt = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const ImageDocumentListItem&) const = default;
};

struct PatchImageDocumentInputDocumentSketchCanvas {
    double width{};
    double height{};
    std::optional<std::string> backgroundColor{};
    static constexpr std::size_t kOmitted_width = 0;
    static constexpr std::size_t kOmitted_height = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchCanvas&) const = default;
};

struct PatchImageDocumentInputDocumentSketchViewportPan {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchViewportPan&) const = default;
};

struct PatchImageDocumentInputDocumentSketchViewport {
    double zoom{};
    PatchImageDocumentInputDocumentSketchViewportPan pan{};
    static constexpr std::size_t kOmitted_zoom = 0;
    static constexpr std::size_t kOmitted_pan = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchViewport&) const = default;
};

struct PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas {
    double width{};
    double height{};
    std::optional<std::string> backgroundColor{};
    static constexpr std::size_t kOmitted_width = 0;
    static constexpr std::size_t kOmitted_height = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas&) const = default;
};

struct PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem {
    std::string id{};
    SketchDocumentLikeHistoryItemGuidesItemOrientation orientation{};
    double position{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_orientation = 1;
    static constexpr std::size_t kOmitted_position = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem&) const = default;
};

struct PatchImageDocumentInputDocumentSketchHistoryItem {
    std::optional<std::vector<std::string>> changedLayerIds{};
    std::map<std::string, std::optional<std::string>> layerSnapshots{};
    std::vector<std::map<std::string, OpaqueJson>> layerStructure{};
    PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas documentCanvas{};
    std::string activeLayerId{};
    std::optional<std::string> maskLayerId{};
    std::optional<OpaqueJson> selection{};
    std::optional<std::vector<PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem>> guides{};
    SketchDocumentLikeHistoryItemRestoreMode restoreMode{};
    std::string action{};
    std::optional<std::string> timing{};
    double timestamp{};
    static constexpr std::size_t kOmitted_layerSnapshots = 0;
    static constexpr std::size_t kOmitted_layerStructure = 1;
    static constexpr std::size_t kOmitted_documentCanvas = 2;
    static constexpr std::size_t kOmitted_activeLayerId = 3;
    static constexpr std::size_t kOmitted_maskLayerId = 4;
    static constexpr std::size_t kOmitted_restoreMode = 5;
    static constexpr std::size_t kOmitted_action = 6;
    static constexpr std::size_t kOmitted_timestamp = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchHistoryItem&) const = default;
};

struct PatchImageDocumentInputDocumentSketchMetadata {
    std::string createdAt{};
    std::string updatedAt{};
    static constexpr std::size_t kOmitted_createdAt = 0;
    static constexpr std::size_t kOmitted_updatedAt = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchMetadata&) const = default;
};

struct PatchImageDocumentInputDocumentSketchSetupRefined {
    std::string subject = std::string("");
    std::string composition = std::string("");
    std::string lighting = std::string("");
    std::string style_words = std::string("");
    std::string negative = std::string("");
    static constexpr std::size_t kOmitted_subject = 0;
    static constexpr std::size_t kOmitted_composition = 1;
    static constexpr std::size_t kOmitted_lighting = 2;
    static constexpr std::size_t kOmitted_style_words = 3;
    static constexpr std::size_t kOmitted_negative = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchSetupRefined&) const = default;
};

struct PatchImageDocumentInputDocumentSketchSetup {
    SketchSetupStage stage = SketchSetupStage::Done;
    std::string brief = std::string("");
    std::optional<std::string> use_case{};
    std::optional<PatchImageDocumentInputDocumentSketchSetupRefined> refined{};
    std::optional<int64_t> variations{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_stage = 0;
    static constexpr std::size_t kOmitted_brief = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketchSetup&) const = default;
};

struct PatchImageDocumentInputDocumentSketch {
    double version{};
    PatchImageDocumentInputDocumentSketchCanvas canvas{};
    std::vector<OpaqueJson> layers{};
    std::string activeLayerId{};
    std::optional<Nullable<std::string>> maskLayerId{};
    std::optional<std::map<std::string, OpaqueJson>> toolSettings{};
    std::optional<std::string> activeTool{};
    std::optional<PatchImageDocumentInputDocumentSketchViewport> viewport{};
    std::optional<std::vector<PatchImageDocumentInputDocumentSketchHistoryItem>> history{};
    std::optional<double> historyIndex{};
    std::optional<PatchImageDocumentInputDocumentSketchMetadata> metadata{};
    std::optional<PatchImageDocumentInputDocumentSketchSetup> setup{};
    std::optional<std::vector<PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem>> guides{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_canvas = 1;
    static constexpr std::size_t kOmitted_layers = 2;
    static constexpr std::size_t kOmitted_activeLayerId = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentSketch&) const = default;
};

struct PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem {
    std::string id{};
    std::string createdAt{};
    std::string jobId{};
    std::string assetId{};
    std::string workflowUpdatedAt{};
    std::string dependencyHash{};
    std::map<std::string, OpaqueJson> paramOverridesSnapshot{};
    std::optional<double> costCredits{};
    std::optional<double> durationMs{};
    LayerVersionStatus status{};
    std::optional<bool> favorite{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_createdAt = 1;
    static constexpr std::size_t kOmitted_jobId = 2;
    static constexpr std::size_t kOmitted_assetId = 3;
    static constexpr std::size_t kOmitted_workflowUpdatedAt = 4;
    static constexpr std::size_t kOmitted_dependencyHash = 5;
    static constexpr std::size_t kOmitted_paramOverridesSnapshot = 6;
    static constexpr std::size_t kOmitted_status = 7;
    std::bitset<8> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem&) const = default;
};

struct PatchImageDocumentInputDocumentLayerBindingsItem {
    std::string layerId{};
    std::optional<LayerBindingKind> kind{};
    std::optional<std::string> workflowId{};
    std::optional<std::string> selectedOutputNodeId{};
    std::optional<std::map<std::string, OpaqueJson>> paramOverrides{};
    std::optional<std::string> prompt{};
    std::optional<std::string> provider{};
    std::optional<std::string> model{};
    std::optional<Nullable<std::string>> sourceLayerId{};
    std::optional<Nullable<std::string>> sourceAssetId{};
    std::optional<Nullable<std::string>> maskAssetId{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<std::string> aspectRatio{};
    std::optional<std::string> resolution{};
    std::optional<double> strength{};
    std::optional<double> numInferenceSteps{};
    std::optional<double> seed{};
    std::optional<std::string> dependencyHash{};
    std::optional<std::string> lastGeneratedHash{};
    std::optional<std::string> currentAssetId{};
    CreateLayerResponseStatus status{};
    std::vector<PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem> versions{};
    static constexpr std::size_t kOmitted_layerId = 0;
    static constexpr std::size_t kOmitted_status = 1;
    static constexpr std::size_t kOmitted_versions = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocumentLayerBindingsItem&) const = default;
};

struct PatchImageDocumentInputDocument {
    PatchImageDocumentInputDocumentSketch sketch{};
    std::vector<PatchImageDocumentInputDocumentLayerBindingsItem> layerBindings{};
    static constexpr std::size_t kOmitted_sketch = 0;
    static constexpr std::size_t kOmitted_layerBindings = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchImageDocumentInputDocument&) const = default;
};

struct PatchImageDocumentInput {
    std::optional<std::string> name{};
    std::optional<int64_t> width{};
    std::optional<int64_t> height{};
    std::optional<std::string> backgroundColor{};
    std::optional<PatchImageDocumentInputDocument> document{};
    std::optional<std::string> thumbnailAssetId{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchImageDocumentInput&) const = default;
};

struct ImageDocumentUpdateInput {
    std::string id{};
    std::optional<std::string> name{};
    std::optional<int64_t> width{};
    std::optional<int64_t> height{};
    std::optional<std::string> backgroundColor{};
    std::optional<PatchImageDocumentInputDocument> document{};
    std::optional<Nullable<std::string>> thumbnailAssetId{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ImageDocumentUpdateInput&) const = default;
};

struct ImageDocumentUpdateOutput {
    std::string id{};
    std::string projectId{};
    std::optional<std::string> workflowId{};
    std::string name{};
    double width{};
    double height{};
    std::string backgroundColor{};
    ImageDocumentData document{};
    std::optional<std::string> thumbnailAssetId{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_width = 3;
    static constexpr std::size_t kOmitted_height = 4;
    static constexpr std::size_t kOmitted_backgroundColor = 5;
    static constexpr std::size_t kOmitted_document = 6;
    static constexpr std::size_t kOmitted_createdAt = 7;
    static constexpr std::size_t kOmitted_updatedAt = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ImageDocumentUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::sketch
