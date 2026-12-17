// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (workflows)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use workflows_validators.h for strict Zod-compatible validation before decoding.): 0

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

namespace nodetool::protocol::workflows {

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

struct GraphNodePosition;
struct GraphNodeUiProperties;
struct DynamicOutputTypeMetadata;
struct DynamicSlotMetadataSchema;
struct OutputCorrelationSchema;
struct GraphNode;
struct GraphEdge;
struct GraphLink;
struct Graph;
struct WorkflowResponseNeeds;
struct WorkflowResponse;
struct UpdateInputGraphNodesItemUiPropertiesPosition;
struct UpdateInputGraphNodesItemUiProperties;
struct UpdateInputGraphNodesItemDynamicInputsValueOption1Type;
struct UpdateInputGraphNodesItemDynamicInputsValueOption1;
struct UpdateInputGraphNodesItemDynamicOutputCorrelationValue;
struct UpdateInputGraphNodesItem;
struct UpdateInputGraphEdgesItem;
struct UpdateInputGraphLinksItem;
struct UpdateInputGraph;
struct UpdateInput;
struct UpdateOutput;
struct AutosaveInputGraphNodesItemUiPropertiesPosition;
struct AutosaveInputGraphNodesItemUiProperties;
struct AutosaveInputGraphNodesItemDynamicInputsValueOption1Type;
struct AutosaveInputGraphNodesItemDynamicInputsValueOption1;
struct AutosaveInputGraphNodesItemDynamicOutputCorrelationValue;
struct AutosaveInputGraphNodesItem;
struct AutosaveInputGraphEdgesItem;
struct AutosaveInputGraphLinksItem;
struct AutosaveInputGraph;
struct AutosaveInput;
struct AutosaveOutputVersion;
struct AutosaveOutput;
struct ListOutput;

enum class OutputKindSchema {
    Single,
    Iteration,
    Chunk,
    Forward,
    Aggregate,
};
std::string_view toJsonString(OutputKindSchema value) noexcept;
std::optional<OutputKindSchema> fromJsonString_OutputKindSchema(std::string_view value) noexcept;

struct GraphNodePosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const GraphNodePosition&) const = default;
};

struct GraphNodeUiProperties {
    std::optional<GraphNodePosition> position{};
    std::optional<Nullable<double>> width{};
    std::optional<Nullable<double>> height{};
    std::optional<Nullable<double>> zIndex{};
    std::optional<Nullable<bool>> selectable{};
    std::optional<Nullable<std::string>> title{};
    std::optional<Nullable<bool>> collapsed{};
    std::optional<Nullable<bool>> bypassed{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_hidden{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_labeled{};
    std::optional<Nullable<double>> media_fit_ratio{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const GraphNodeUiProperties&) const = default;
};

using DynamicOutputTypeMetadataValuesItem = std::variant<std::string, double, OpaqueJson>;

struct DynamicOutputTypeMetadata {
    std::string type{};
    std::optional<bool> optional{};
    std::optional<Nullable<std::vector<DynamicOutputTypeMetadataValuesItem>>> values{};
    std::optional<std::vector<DynamicOutputTypeMetadata>> type_args{};
    std::optional<Nullable<std::string>> type_name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const DynamicOutputTypeMetadata&) const = default;
};

struct DynamicSlotMetadataSchema {
    DynamicOutputTypeMetadata type{};
    std::optional<std::string> description{};
    std::optional<OpaqueJson> default_{};
    std::optional<bool> required{};
    std::optional<double> min{};
    std::optional<double> max{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const DynamicSlotMetadataSchema&) const = default;
};

using GraphNodeDynamicInputsValue = std::variant<std::string, DynamicSlotMetadataSchema, OpaqueJson>;

struct OutputCorrelationSchema {
    OutputKindSchema kind{};
    std::string source{};
    std::optional<std::string> group{};
    std::optional<std::string> collapse{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_source = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OutputCorrelationSchema&) const = default;
};

struct GraphNode {
    std::string id{};
    std::string type{};
    std::optional<Nullable<std::string>> parent_id{};
    std::optional<OpaqueJson> data{};
    std::optional<Nullable<GraphNodeUiProperties>> ui_properties{};
    std::optional<std::map<std::string, OpaqueJson>> dynamic_properties{};
    std::optional<std::map<std::string, GraphNodeDynamicInputsValue>> dynamic_inputs{};
    std::optional<std::map<std::string, DynamicOutputTypeMetadata>> dynamic_outputs{};
    std::optional<std::map<std::string, OutputCorrelationSchema>> dynamic_output_correlation{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const GraphNode&) const = default;
};

struct GraphEdge {
    std::optional<Nullable<std::string>> id{};
    std::string source{};
    std::string sourceHandle{};
    std::string target{};
    std::string targetHandle{};
    std::optional<Nullable<std::map<std::string, std::string>>> ui_properties{};
    std::optional<std::string> edge_type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_source = 0;
    static constexpr std::size_t kOmitted_sourceHandle = 1;
    static constexpr std::size_t kOmitted_target = 2;
    static constexpr std::size_t kOmitted_targetHandle = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const GraphEdge&) const = default;
};

struct GraphLink {
    std::string id{};
    std::string source{};
    std::string target{};
    std::optional<Nullable<std::string>> label{};
    std::optional<Nullable<std::string>> kind{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_source = 1;
    static constexpr std::size_t kOmitted_target = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const GraphLink&) const = default;
};

struct Graph {
    std::vector<GraphNode> nodes{};
    std::vector<GraphEdge> edges{};
    std::optional<std::vector<GraphLink>> links{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_nodes = 0;
    static constexpr std::size_t kOmitted_edges = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const Graph&) const = default;
};

struct WorkflowResponseNeeds {
    std::vector<std::string> modelKinds{};
    std::vector<std::string> requiredSettings{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_modelKinds = 0;
    static constexpr std::size_t kOmitted_requiredSettings = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const WorkflowResponseNeeds&) const = default;
};

struct WorkflowResponse {
    std::string id{};
    std::optional<std::string> project_id{};
    std::string access{};
    std::optional<Nullable<std::string>> created_at{};
    std::optional<Nullable<std::string>> updated_at{};
    std::string name{};
    std::optional<std::string> tool_name{};
    std::optional<Nullable<std::string>> description{};
    std::optional<Nullable<std::vector<std::string>>> tags{};
    std::optional<std::string> thumbnail{};
    std::optional<std::string> thumbnail_url{};
    std::optional<Nullable<Graph>> graph{};
    std::optional<OpaqueJson> input_schema{};
    std::optional<OpaqueJson> output_schema{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> settings{};
    std::optional<std::string> package_name{};
    std::optional<std::string> path{};
    std::optional<std::string> run_mode{};
    std::optional<std::string> workspace_id{};
    std::optional<OpaqueJson> required_providers{};
    std::optional<OpaqueJson> required_models{};
    std::optional<Nullable<WorkflowResponseNeeds>> needs{};
    std::optional<std::string> html_app{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> app_doc{};
    std::optional<std::string> etag{};
    std::optional<int64_t> schema_version{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_access = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_tool_name = 3;
    static constexpr std::size_t kOmitted_thumbnail = 4;
    static constexpr std::size_t kOmitted_thumbnail_url = 5;
    static constexpr std::size_t kOmitted_input_schema = 6;
    static constexpr std::size_t kOmitted_output_schema = 7;
    static constexpr std::size_t kOmitted_package_name = 8;
    static constexpr std::size_t kOmitted_path = 9;
    static constexpr std::size_t kOmitted_run_mode = 10;
    static constexpr std::size_t kOmitted_workspace_id = 11;
    static constexpr std::size_t kOmitted_required_providers = 12;
    static constexpr std::size_t kOmitted_required_models = 13;
    static constexpr std::size_t kOmitted_html_app = 14;
    static constexpr std::size_t kOmitted_etag = 15;
    std::bitset<16> omittedFields_{};

    bool operator==(const WorkflowResponse&) const = default;
};

struct UpdateInputGraphNodesItemUiPropertiesPosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const UpdateInputGraphNodesItemUiPropertiesPosition&) const = default;
};

struct UpdateInputGraphNodesItemUiProperties {
    std::optional<UpdateInputGraphNodesItemUiPropertiesPosition> position{};
    std::optional<Nullable<double>> width{};
    std::optional<Nullable<double>> height{};
    std::optional<Nullable<double>> zIndex{};
    std::optional<Nullable<bool>> selectable{};
    std::optional<Nullable<std::string>> title{};
    std::optional<Nullable<bool>> collapsed{};
    std::optional<Nullable<bool>> bypassed{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_hidden{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_labeled{};
    std::optional<Nullable<double>> media_fit_ratio{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const UpdateInputGraphNodesItemUiProperties&) const = default;
};

using UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem = std::variant<std::string, double, OpaqueJson>;

struct UpdateInputGraphNodesItemDynamicInputsValueOption1Type {
    std::string type{};
    std::optional<bool> optional{};
    std::optional<Nullable<std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>> values{};
    std::optional<std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1Type>> type_args{};
    std::optional<Nullable<std::string>> type_name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const UpdateInputGraphNodesItemDynamicInputsValueOption1Type&) const = default;
};

struct UpdateInputGraphNodesItemDynamicInputsValueOption1 {
    UpdateInputGraphNodesItemDynamicInputsValueOption1Type type{};
    std::optional<std::string> description{};
    std::optional<OpaqueJson> default_{};
    std::optional<bool> required{};
    std::optional<double> min{};
    std::optional<double> max{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const UpdateInputGraphNodesItemDynamicInputsValueOption1&) const = default;
};

using UpdateInputGraphNodesItemDynamicInputsValue = std::variant<std::string, UpdateInputGraphNodesItemDynamicInputsValueOption1, OpaqueJson>;

struct UpdateInputGraphNodesItemDynamicOutputCorrelationValue {
    OutputKindSchema kind{};
    std::string source{};
    std::optional<std::string> group{};
    std::optional<std::string> collapse{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_source = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const UpdateInputGraphNodesItemDynamicOutputCorrelationValue&) const = default;
};

struct UpdateInputGraphNodesItem {
    std::string id{};
    std::string type{};
    std::optional<Nullable<std::string>> parent_id{};
    std::optional<OpaqueJson> data{};
    std::optional<Nullable<UpdateInputGraphNodesItemUiProperties>> ui_properties{};
    std::optional<std::map<std::string, OpaqueJson>> dynamic_properties{};
    std::optional<std::map<std::string, UpdateInputGraphNodesItemDynamicInputsValue>> dynamic_inputs{};
    std::optional<std::map<std::string, UpdateInputGraphNodesItemDynamicInputsValueOption1Type>> dynamic_outputs{};
    std::optional<std::map<std::string, UpdateInputGraphNodesItemDynamicOutputCorrelationValue>> dynamic_output_correlation{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const UpdateInputGraphNodesItem&) const = default;
};

struct UpdateInputGraphEdgesItem {
    std::optional<Nullable<std::string>> id{};
    std::string source{};
    std::string sourceHandle{};
    std::string target{};
    std::string targetHandle{};
    std::optional<Nullable<std::map<std::string, std::string>>> ui_properties{};
    std::optional<std::string> edge_type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_source = 0;
    static constexpr std::size_t kOmitted_sourceHandle = 1;
    static constexpr std::size_t kOmitted_target = 2;
    static constexpr std::size_t kOmitted_targetHandle = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const UpdateInputGraphEdgesItem&) const = default;
};

struct UpdateInputGraphLinksItem {
    std::string id{};
    std::string source{};
    std::string target{};
    std::optional<Nullable<std::string>> label{};
    std::optional<Nullable<std::string>> kind{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_source = 1;
    static constexpr std::size_t kOmitted_target = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const UpdateInputGraphLinksItem&) const = default;
};

struct UpdateInputGraph {
    std::vector<UpdateInputGraphNodesItem> nodes{};
    std::vector<UpdateInputGraphEdgesItem> edges{};
    std::optional<std::vector<UpdateInputGraphLinksItem>> links{};
    static constexpr std::size_t kOmitted_nodes = 0;
    static constexpr std::size_t kOmitted_edges = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const UpdateInputGraph&) const = default;
};

struct UpdateInput {
    std::string name{};
    std::optional<std::string> project_id{};
    std::optional<Nullable<std::string>> tool_name{};
    std::optional<Nullable<std::string>> package_name{};
    std::optional<Nullable<std::string>> path{};
    std::optional<Nullable<std::vector<std::string>>> tags{};
    std::optional<Nullable<std::string>> description{};
    std::optional<Nullable<std::string>> thumbnail{};
    std::optional<Nullable<std::string>> thumbnail_url{};
    std::string access = std::string("private");
    std::optional<Nullable<UpdateInputGraph>> graph{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> settings{};
    std::optional<Nullable<std::string>> run_mode{};
    std::optional<Nullable<std::string>> workspace_id{};
    std::optional<Nullable<std::string>> html_app{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> app_doc{};
    std::string id{};
    std::optional<std::string> expected_updated_at{};
    std::optional<std::string> editing_instance{};
    std::optional<int64_t> schema_version{};
    std::optional<std::string> mutation_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_name = 0;
    static constexpr std::size_t kOmitted_access = 1;
    static constexpr std::size_t kOmitted_id = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const UpdateInput&) const = default;
};

struct UpdateOutput {
    std::string id{};
    std::optional<std::string> project_id{};
    std::string access{};
    std::optional<Nullable<std::string>> created_at{};
    std::optional<Nullable<std::string>> updated_at{};
    std::string name{};
    std::optional<std::string> tool_name{};
    std::optional<Nullable<std::string>> description{};
    std::optional<Nullable<std::vector<std::string>>> tags{};
    std::optional<std::string> thumbnail{};
    std::optional<std::string> thumbnail_url{};
    std::optional<Nullable<Graph>> graph{};
    std::optional<OpaqueJson> input_schema{};
    std::optional<OpaqueJson> output_schema{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> settings{};
    std::optional<std::string> package_name{};
    std::optional<std::string> path{};
    std::optional<std::string> run_mode{};
    std::optional<std::string> workspace_id{};
    std::optional<OpaqueJson> required_providers{};
    std::optional<OpaqueJson> required_models{};
    std::optional<Nullable<WorkflowResponseNeeds>> needs{};
    std::optional<std::string> html_app{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> app_doc{};
    std::optional<std::string> etag{};
    std::optional<int64_t> schema_version{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_access = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_tool_name = 3;
    static constexpr std::size_t kOmitted_thumbnail = 4;
    static constexpr std::size_t kOmitted_thumbnail_url = 5;
    static constexpr std::size_t kOmitted_input_schema = 6;
    static constexpr std::size_t kOmitted_output_schema = 7;
    static constexpr std::size_t kOmitted_package_name = 8;
    static constexpr std::size_t kOmitted_path = 9;
    static constexpr std::size_t kOmitted_run_mode = 10;
    static constexpr std::size_t kOmitted_workspace_id = 11;
    static constexpr std::size_t kOmitted_required_providers = 12;
    static constexpr std::size_t kOmitted_required_models = 13;
    static constexpr std::size_t kOmitted_html_app = 14;
    static constexpr std::size_t kOmitted_etag = 15;
    std::bitset<16> omittedFields_{};

    bool operator==(const UpdateOutput&) const = default;
};

struct AutosaveInputGraphNodesItemUiPropertiesPosition {
    double x{};
    double y{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutosaveInputGraphNodesItemUiPropertiesPosition&) const = default;
};

struct AutosaveInputGraphNodesItemUiProperties {
    std::optional<AutosaveInputGraphNodesItemUiPropertiesPosition> position{};
    std::optional<Nullable<double>> width{};
    std::optional<Nullable<double>> height{};
    std::optional<Nullable<double>> zIndex{};
    std::optional<Nullable<bool>> selectable{};
    std::optional<Nullable<std::string>> title{};
    std::optional<Nullable<bool>> collapsed{};
    std::optional<Nullable<bool>> bypassed{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_hidden{};
    std::optional<Nullable<std::vector<std::string>>> exposed_inputs_labeled{};
    std::optional<Nullable<double>> media_fit_ratio{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const AutosaveInputGraphNodesItemUiProperties&) const = default;
};

using AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem = std::variant<std::string, double, OpaqueJson>;

struct AutosaveInputGraphNodesItemDynamicInputsValueOption1Type {
    std::string type{};
    std::optional<bool> optional{};
    std::optional<Nullable<std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>> values{};
    std::optional<std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1Type>> type_args{};
    std::optional<Nullable<std::string>> type_name{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const AutosaveInputGraphNodesItemDynamicInputsValueOption1Type&) const = default;
};

struct AutosaveInputGraphNodesItemDynamicInputsValueOption1 {
    AutosaveInputGraphNodesItemDynamicInputsValueOption1Type type{};
    std::optional<std::string> description{};
    std::optional<OpaqueJson> default_{};
    std::optional<bool> required{};
    std::optional<double> min{};
    std::optional<double> max{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const AutosaveInputGraphNodesItemDynamicInputsValueOption1&) const = default;
};

using AutosaveInputGraphNodesItemDynamicInputsValue = std::variant<std::string, AutosaveInputGraphNodesItemDynamicInputsValueOption1, OpaqueJson>;

struct AutosaveInputGraphNodesItemDynamicOutputCorrelationValue {
    OutputKindSchema kind{};
    std::string source{};
    std::optional<std::string> group{};
    std::optional<std::string> collapse{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_source = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutosaveInputGraphNodesItemDynamicOutputCorrelationValue&) const = default;
};

struct AutosaveInputGraphNodesItem {
    std::string id{};
    std::string type{};
    std::optional<Nullable<std::string>> parent_id{};
    std::optional<OpaqueJson> data{};
    std::optional<Nullable<AutosaveInputGraphNodesItemUiProperties>> ui_properties{};
    std::optional<std::map<std::string, OpaqueJson>> dynamic_properties{};
    std::optional<std::map<std::string, AutosaveInputGraphNodesItemDynamicInputsValue>> dynamic_inputs{};
    std::optional<std::map<std::string, AutosaveInputGraphNodesItemDynamicInputsValueOption1Type>> dynamic_outputs{};
    std::optional<std::map<std::string, AutosaveInputGraphNodesItemDynamicOutputCorrelationValue>> dynamic_output_correlation{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_type = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutosaveInputGraphNodesItem&) const = default;
};

struct AutosaveInputGraphEdgesItem {
    std::optional<Nullable<std::string>> id{};
    std::string source{};
    std::string sourceHandle{};
    std::string target{};
    std::string targetHandle{};
    std::optional<Nullable<std::map<std::string, std::string>>> ui_properties{};
    std::optional<std::string> edge_type{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_source = 0;
    static constexpr std::size_t kOmitted_sourceHandle = 1;
    static constexpr std::size_t kOmitted_target = 2;
    static constexpr std::size_t kOmitted_targetHandle = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const AutosaveInputGraphEdgesItem&) const = default;
};

struct AutosaveInputGraphLinksItem {
    std::string id{};
    std::string source{};
    std::string target{};
    std::optional<Nullable<std::string>> label{};
    std::optional<Nullable<std::string>> kind{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_source = 1;
    static constexpr std::size_t kOmitted_target = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const AutosaveInputGraphLinksItem&) const = default;
};

struct AutosaveInputGraph {
    std::vector<AutosaveInputGraphNodesItem> nodes{};
    std::vector<AutosaveInputGraphEdgesItem> edges{};
    std::optional<std::vector<AutosaveInputGraphLinksItem>> links{};
    static constexpr std::size_t kOmitted_nodes = 0;
    static constexpr std::size_t kOmitted_edges = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutosaveInputGraph&) const = default;
};

struct AutosaveInput {
    std::string id{};
    AutosaveInputGraph graph{};
    std::optional<std::string> name{};
    std::optional<std::string> description{};
    std::optional<std::string> access{};
    std::optional<std::string> save_type{};
    std::optional<std::string> client_id{};
    std::optional<bool> force{};
    std::optional<int64_t> max_versions{};
    std::optional<std::string> expected_updated_at{};
    std::optional<std::string> editing_instance{};
    std::optional<int64_t> schema_version{};
    std::optional<std::string> mutation_id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_graph = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const AutosaveInput&) const = default;
};

struct AutosaveOutputVersion {
    std::string id{};
    int64_t version{};
    std::string workflow_id{};
    std::string save_type{};
    std::optional<Nullable<std::string>> created_at{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_version = 1;
    static constexpr std::size_t kOmitted_workflow_id = 2;
    static constexpr std::size_t kOmitted_save_type = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const AutosaveOutputVersion&) const = default;
};

struct AutosaveOutput {
    std::optional<AutosaveOutputVersion> version{};
    std::string message{};
    bool skipped{};
    std::optional<std::string> updated_at{};
    std::optional<Nullable<std::string>> etag{};
    std::optional<std::string> project_id{};
    std::optional<int64_t> schema_version{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_version = 0;
    static constexpr std::size_t kOmitted_message = 1;
    static constexpr std::size_t kOmitted_skipped = 2;
    static constexpr std::size_t kOmitted_updated_at = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const AutosaveOutput&) const = default;
};

struct ListOutput {
    std::vector<WorkflowResponse> workflows{};
    std::optional<std::string> next{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_workflows = 0;
    static constexpr std::size_t kOmitted_next = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ListOutput&) const = default;
};

}  // namespace nodetool::protocol::workflows
