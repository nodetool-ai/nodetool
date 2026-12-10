// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (application)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use application_validators.h for strict Zod-compatible validation before decoding.): 6
//   1. applicationDocument (ApplicationDocument, def=object): superRefine#1
//   2. applicationDocument.recipe (RecipeManifest, def=object): superRefine#1
//   3. patchApplicationInput (PatchApplicationInput, def=object): refine#1
//   4. patchApplicationInput.document ((anon), def=object): superRefine#1
//   5. patchApplicationInput.document.recipe ((anon), def=object): superRefine#1
//   6. applicationUpdateInput (ApplicationUpdateInput, def=object): refine#1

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

namespace nodetool::protocol::application {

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

struct ApplicationDocumentUiRoot;
struct ApplicationDocumentUi;
struct OperationTargetOption0;
struct OperationTargetOption1;
struct OperationBindingInputsValueOption0;
struct OperationBindingInputsValueOption1;
struct OperationBindingInputsValueOption2;
struct OperationBindingInputsValueOption3;
struct OperationBindingOutputsValueOption0;
struct OperationBindingOutputsValueOption1;
struct OperationBinding;
struct ResourceBindingScope;
struct ResourceBinding;
struct VariableDeclarationType;
struct VariableDeclaration;
struct ApplicationDocumentTheme;
struct RecipeManifestInputsItemChoicesItem;
struct RecipeManifestInputsItem;
struct RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign;
struct RecipeManifestCreativeStrategyShotsItemElementsItemFrame;
struct RecipeManifestCreativeStrategyShotsItemElementsItemTypography;
struct RecipeManifestCreativeStrategyShotsItemElementsItemLimits;
struct RecipeManifestCreativeStrategyShotsItemElementsItemStyle;
struct RecipeManifestCreativeStrategyShotsItemElementsItemFallback;
struct RecipeManifestCreativeStrategyShotsItemElementsItem;
struct RecipeManifestCreativeStrategyShotsItem;
struct RecipeManifestCreativeStrategy;
struct RecipeManifestPreservationRulesItem;
struct RecipeManifestMediaPolicy;
struct RecipeManifestOperationsItemModel;
struct RecipeManifestOperationsItem;
struct RecipeManifestOutputsItem;
struct RecipeManifestPresentationGroupsItem;
struct RecipeManifestPresentation;
struct RecipeManifestMarketing;
struct RecipeManifest;
struct ApplicationDocument;
struct ApplicationResponse;
struct ApplicationListItem;
struct PatchApplicationInputDocumentUiRoot;
struct PatchApplicationInputDocumentUi;
struct PatchApplicationInputDocumentOperationsItemTargetOption0;
struct PatchApplicationInputDocumentOperationsItemTargetOption1;
struct PatchApplicationInputDocumentOperationsItemInputsValueOption0;
struct PatchApplicationInputDocumentOperationsItemInputsValueOption1;
struct PatchApplicationInputDocumentOperationsItemInputsValueOption2;
struct PatchApplicationInputDocumentOperationsItemInputsValueOption3;
struct PatchApplicationInputDocumentOperationsItemOutputsValueOption0;
struct PatchApplicationInputDocumentOperationsItemOutputsValueOption1;
struct PatchApplicationInputDocumentOperationsItem;
struct PatchApplicationInputDocumentResourcesItemScope;
struct PatchApplicationInputDocumentResourcesItem;
struct PatchApplicationInputDocumentVariablesItemType;
struct PatchApplicationInputDocumentVariablesItem;
struct PatchApplicationInputDocumentTheme;
struct PatchApplicationInputDocumentRecipeInputsItemChoicesItem;
struct PatchApplicationInputDocumentRecipeInputsItem;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem;
struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem;
struct PatchApplicationInputDocumentRecipeCreativeStrategy;
struct PatchApplicationInputDocumentRecipePreservationRulesItem;
struct PatchApplicationInputDocumentRecipeMediaPolicy;
struct PatchApplicationInputDocumentRecipeOperationsItemModel;
struct PatchApplicationInputDocumentRecipeOperationsItem;
struct PatchApplicationInputDocumentRecipeOutputsItem;
struct PatchApplicationInputDocumentRecipePresentationGroupsItem;
struct PatchApplicationInputDocumentRecipePresentation;
struct PatchApplicationInputDocumentRecipeMarketing;
struct PatchApplicationInputDocumentRecipe;
struct PatchApplicationInputDocument;
struct PatchApplicationInput;
struct ApplicationUpdateInput;
struct ApplicationUpdateOutput;

enum class OperationBindingPolicy {
    Parallel,
    Replace,
    Queue,
};
std::string_view toJsonString(OperationBindingPolicy value) noexcept;
std::optional<OperationBindingPolicy> fromJsonString_OperationBindingPolicy(std::string_view value) noexcept;

enum class ResourceKind {
    Asset,
    Timeline,
    Storyboard,
    Sketch,
};
std::string_view toJsonString(ResourceKind value) noexcept;
std::optional<ResourceKind> fromJsonString_ResourceKind(std::string_view value) noexcept;

enum class ResourceBindingOperationsItem {
    Read,
    Create,
    Update,
    Delete,
};
std::string_view toJsonString(ResourceBindingOperationsItem value) noexcept;
std::optional<ResourceBindingOperationsItem> fromJsonString_ResourceBindingOperationsItem(std::string_view value) noexcept;

enum class VariableDeclarationScope {
    Instance,
    User,
};
std::string_view toJsonString(VariableDeclarationScope value) noexcept;
std::optional<VariableDeclarationScope> fromJsonString_VariableDeclarationScope(std::string_view value) noexcept;

enum class ApplicationDocumentPresentation {
    Page,
    Chat,
};
std::string_view toJsonString(ApplicationDocumentPresentation value) noexcept;
std::optional<ApplicationDocumentPresentation> fromJsonString_ApplicationDocumentPresentation(std::string_view value) noexcept;

enum class RecipeManifestInputsItemKind {
    Text,
    Number,
    Boolean,
    Image,
    Video,
    Audio,
    Color,
    Asset,
    Entity,
    Storyboard,
    Timeline,
};
std::string_view toJsonString(RecipeManifestInputsItemKind value) noexcept;
std::optional<RecipeManifestInputsItemKind> fromJsonString_RecipeManifestInputsItemKind(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyAspectRatio {
    V_916,
    V_45,
    V_11,
    V_169,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyAspectRatio value) noexcept;
std::optional<RecipeManifestCreativeStrategyAspectRatio> fromJsonString_RecipeManifestCreativeStrategyAspectRatio(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemKind {
    Asset,
    Text,
    Shape,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemKind value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemKind> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemKind(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemRole {
    Product,
    Logo,
    Headline,
    Price,
    Cta,
    Decorative,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemRole value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemRole> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemRole(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit {
    Contain,
    Cover,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX {
    Start,
    Center,
    End,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY {
    Start,
    Center,
    End,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign {
    Left,
    Center,
    Right,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign(std::string_view value) noexcept;

enum class RecipeManifestCreativeStrategyShotsItemElementsItemLockItem {
    Position,
    Scale,
    Crop,
};
std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemLockItem value) noexcept;
std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemLockItem(std::string_view value) noexcept;

enum class RecipeManifestPreservationRulesItemPolicy {
    ExactAsset,
    ExactText,
    ExactColor,
};
std::string_view toJsonString(RecipeManifestPreservationRulesItemPolicy value) noexcept;
std::optional<RecipeManifestPreservationRulesItemPolicy> fromJsonString_RecipeManifestPreservationRulesItemPolicy(std::string_view value) noexcept;

enum class RecipeManifestPreservationRulesItemAllowedTransformationsItem {
    Position,
    Scale,
    Crop,
    Rotate,
    Mask,
    Opacity,
    Composite,
};
std::string_view toJsonString(RecipeManifestPreservationRulesItemAllowedTransformationsItem value) noexcept;
std::optional<RecipeManifestPreservationRulesItemAllowedTransformationsItem> fromJsonString_RecipeManifestPreservationRulesItemAllowedTransformationsItem(std::string_view value) noexcept;

enum class RecipeManifestMediaPolicyDefaultStrategy {
    StillMotionGraphics,
    Hybrid,
    GeneratedVideo,
};
std::string_view toJsonString(RecipeManifestMediaPolicyDefaultStrategy value) noexcept;
std::optional<RecipeManifestMediaPolicyDefaultStrategy> fromJsonString_RecipeManifestMediaPolicyDefaultStrategy(std::string_view value) noexcept;

enum class RecipeManifestOperationsItemStrategy {
    Deterministic,
    Agentic,
};
std::string_view toJsonString(RecipeManifestOperationsItemStrategy value) noexcept;
std::optional<RecipeManifestOperationsItemStrategy> fromJsonString_RecipeManifestOperationsItemStrategy(std::string_view value) noexcept;

enum class RecipeManifestOutputsItemKind {
    Asset,
    Storyboard,
    Timeline,
    Value,
};
std::string_view toJsonString(RecipeManifestOutputsItemKind value) noexcept;
std::optional<RecipeManifestOutputsItemKind> fromJsonString_RecipeManifestOutputsItemKind(std::string_view value) noexcept;

struct ApplicationDocumentUiRoot {
    std::optional<std::map<std::string, OpaqueJson>> props{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ApplicationDocumentUiRoot&) const = default;
};

struct ApplicationDocumentUi {
    ApplicationDocumentUiRoot root{};
    std::vector<OpaqueJson> content{};
    std::optional<std::map<std::string, std::vector<OpaqueJson>>> zones{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_root = 0;
    static constexpr std::size_t kOmitted_content = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ApplicationDocumentUi&) const = default;
};

struct OperationTargetOption0 {
    std::string kind{};
    std::string workflowId{};
    std::optional<double> workflowVersion{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_workflowId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OperationTargetOption0&) const = default;
};

struct OperationTargetOption1 {
    std::string kind{};
    std::string scriptId{};
    int64_t scriptVersion{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scriptId = 1;
    static constexpr std::size_t kOmitted_scriptVersion = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const OperationTargetOption1&) const = default;
};

using OperationTarget = std::variant<OperationTargetOption0, OperationTargetOption1, OpaqueJson>;

struct OperationBindingInputsValueOption0 {
    std::string from{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const OperationBindingInputsValueOption0&) const = default;
};

struct OperationBindingInputsValueOption1 {
    std::string from{};
    std::string variableId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from = 0;
    static constexpr std::size_t kOmitted_variableId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OperationBindingInputsValueOption1&) const = default;
};

struct OperationBindingInputsValueOption2 {
    std::string from{};
    std::optional<OpaqueJson> value{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const OperationBindingInputsValueOption2&) const = default;
};

struct OperationBindingInputsValueOption3 {
    std::string from{};
    std::string resourceBindingId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_from = 0;
    static constexpr std::size_t kOmitted_resourceBindingId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OperationBindingInputsValueOption3&) const = default;
};

using OperationBindingInputsValue = std::variant<OperationBindingInputsValueOption0, OperationBindingInputsValueOption1, OperationBindingInputsValueOption2, OperationBindingInputsValueOption3, OpaqueJson>;

struct OperationBindingOutputsValueOption0 {
    std::string to{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_to = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const OperationBindingOutputsValueOption0&) const = default;
};

struct OperationBindingOutputsValueOption1 {
    std::string to{};
    std::string variableId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_to = 0;
    static constexpr std::size_t kOmitted_variableId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const OperationBindingOutputsValueOption1&) const = default;
};

using OperationBindingOutputsValue = std::variant<OperationBindingOutputsValueOption0, OperationBindingOutputsValueOption1, OpaqueJson>;

struct OperationBinding {
    std::string id{};
    std::string name{};
    std::string workflowId{};
    std::optional<double> workflowVersion{};
    std::optional<OperationTarget> target{};
    std::map<std::string, OperationBindingInputsValue> inputs = {};
    std::map<std::string, OperationBindingOutputsValue> outputs = {};
    OperationBindingPolicy policy = OperationBindingPolicy::Replace;
    std::optional<double> timeoutMs{};
    std::optional<std::string> agentTask{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_workflowId = 2;
    static constexpr std::size_t kOmitted_inputs = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    static constexpr std::size_t kOmitted_policy = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const OperationBinding&) const = default;
};

struct ResourceBindingScope {
    std::optional<std::string> projectId{};
    std::optional<std::string> fixedId{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const ResourceBindingScope&) const = default;
};

struct ResourceBinding {
    std::string id{};
    std::string name{};
    ResourceKind kind{};
    ResourceBindingScope scope{};
    std::vector<ResourceBindingOperationsItem> operations{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    static constexpr std::size_t kOmitted_scope = 3;
    static constexpr std::size_t kOmitted_operations = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ResourceBinding&) const = default;
};

struct VariableDeclarationType {
    std::string type{};
    std::optional<bool> optional{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const VariableDeclarationType&) const = default;
};

struct VariableDeclaration {
    std::string id{};
    std::string name{};
    std::optional<Nullable<VariableDeclarationType>> type{};
    std::optional<OpaqueJson> default_{};
    VariableDeclarationScope scope{};
    bool persist{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_scope = 2;
    static constexpr std::size_t kOmitted_persist = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const VariableDeclaration&) const = default;
};

struct ApplicationDocumentTheme {
    std::string id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ApplicationDocumentTheme&) const = default;
};

struct RecipeManifestInputsItemChoicesItem {
    std::string value{};
    std::string title{};
    std::optional<std::string> description{};
    std::optional<std::string> image{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_value = 0;
    static constexpr std::size_t kOmitted_title = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const RecipeManifestInputsItemChoicesItem&) const = default;
};

struct RecipeManifestInputsItem {
    std::string id{};
    std::string label{};
    RecipeManifestInputsItemKind kind{};
    bool required{};
    std::optional<std::string> description{};
    std::optional<std::vector<RecipeManifestInputsItemChoicesItem>> choices{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_label = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    static constexpr std::size_t kOmitted_required = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const RecipeManifestInputsItem&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign {
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX> x{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY> y{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItemFrame {
    std::array<double, 4> box{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit> fit{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign> align{};
    std::optional<bool> clip{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_box = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemFrame&) const = default;
};

using RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight = std::variant<int64_t, OpaqueJson>;

struct RecipeManifestCreativeStrategyShotsItemElementsItemTypography {
    std::optional<double> size{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight> weight{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign> align{};
    std::optional<int64_t> maxLines{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemTypography&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItemLimits {
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> scale{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemLimits&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItemStyle {
    std::optional<std::string> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidth{};
    std::optional<double> cornerRadius{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemStyle&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItemFallback {
    std::string prompt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_prompt = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItemFallback&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItemElementsItem {
    std::string id{};
    std::optional<std::string> inputId{};
    RecipeManifestCreativeStrategyShotsItemElementsItemKind kind{};
    RecipeManifestCreativeStrategyShotsItemElementsItemRole role{};
    std::optional<std::string> direction{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrame> frame{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypography> typography{};
    std::optional<std::vector<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem>> lock{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemLimits> limits{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemStyle> style{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFallback> fallback{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_role = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItemElementsItem&) const = default;
};

struct RecipeManifestCreativeStrategyShotsItem {
    std::string id{};
    std::string title{};
    double durationSeconds{};
    std::vector<RecipeManifestCreativeStrategyShotsItemElementsItem> elements{};
    std::optional<std::vector<std::string>> reviewRules{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_title = 1;
    static constexpr std::size_t kOmitted_durationSeconds = 2;
    static constexpr std::size_t kOmitted_elements = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const RecipeManifestCreativeStrategyShotsItem&) const = default;
};

struct RecipeManifestCreativeStrategy {
    std::optional<std::string> objective{};
    std::optional<std::string> structure{};
    std::optional<std::string> direction{};
    std::optional<RecipeManifestCreativeStrategyAspectRatio> aspectRatio{};
    std::optional<std::vector<RecipeManifestCreativeStrategyShotsItem>> shots{};
    std::optional<std::vector<std::string>> reviewRules{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestCreativeStrategy&) const = default;
};

struct RecipeManifestPreservationRulesItem {
    std::string inputId{};
    RecipeManifestPreservationRulesItemPolicy policy{};
    std::optional<std::vector<RecipeManifestPreservationRulesItemAllowedTransformationsItem>> allowedTransformations{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_inputId = 0;
    static constexpr std::size_t kOmitted_policy = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const RecipeManifestPreservationRulesItem&) const = default;
};

struct RecipeManifestMediaPolicy {
    std::optional<RecipeManifestMediaPolicyDefaultStrategy> defaultStrategy{};
    std::optional<bool> allowGeneratedVideo{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestMediaPolicy&) const = default;
};

struct RecipeManifestOperationsItemModel {
    std::string provider{};
    std::string id{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const RecipeManifestOperationsItemModel&) const = default;
};

struct RecipeManifestOperationsItem {
    std::string id{};
    std::string bindingId{};
    std::string intent{};
    std::optional<int64_t> version{};
    std::optional<RecipeManifestOperationsItemStrategy> strategy{};
    std::optional<RecipeManifestOperationsItemModel> model{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_bindingId = 1;
    static constexpr std::size_t kOmitted_intent = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const RecipeManifestOperationsItem&) const = default;
};

struct RecipeManifestOutputsItem {
    std::string id{};
    RecipeManifestOutputsItemKind kind{};
    std::optional<std::string> binding{};
    std::optional<std::string> label{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const RecipeManifestOutputsItem&) const = default;
};

struct RecipeManifestPresentationGroupsItem {
    std::string id{};
    std::string title{};
    std::vector<std::string> inputIds{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_title = 1;
    static constexpr std::size_t kOmitted_inputIds = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const RecipeManifestPresentationGroupsItem&) const = default;
};

struct RecipeManifestPresentation {
    std::optional<std::string> layout{};
    std::optional<std::vector<RecipeManifestPresentationGroupsItem>> groups{};
    std::optional<std::vector<std::string>> advancedInputs{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestPresentation&) const = default;
};

struct RecipeManifestMarketing {
    std::optional<std::string> shortDescription{};
    std::optional<std::string> thumbnailAssetId{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const RecipeManifestMarketing&) const = default;
};

struct RecipeManifest {
    int64_t schemaVersion{};
    std::string slug{};
    std::optional<std::string> category{};
    std::optional<std::vector<std::string>> tags{};
    std::vector<RecipeManifestInputsItem> inputs{};
    std::optional<std::map<std::string, OpaqueJson>> defaults{};
    std::optional<RecipeManifestCreativeStrategy> creativeStrategy{};
    std::optional<std::vector<RecipeManifestPreservationRulesItem>> preservationRules{};
    std::optional<RecipeManifestMediaPolicy> mediaPolicy{};
    std::vector<RecipeManifestOperationsItem> operations{};
    std::vector<RecipeManifestOutputsItem> outputs{};
    std::optional<RecipeManifestPresentation> presentation{};
    std::optional<RecipeManifestMarketing> marketing{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_slug = 1;
    static constexpr std::size_t kOmitted_inputs = 2;
    static constexpr std::size_t kOmitted_operations = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const RecipeManifest&) const = default;
};

struct ApplicationDocument {
    int64_t schemaVersion{};
    ApplicationDocumentUi ui{};
    std::vector<OperationBinding> operations = {};
    std::vector<ResourceBinding> resources = {};
    std::vector<VariableDeclaration> variables = {};
    std::optional<ApplicationDocumentTheme> theme{};
    std::optional<ApplicationDocumentPresentation> presentation{};
    std::optional<RecipeManifest> recipe{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_ui = 1;
    static constexpr std::size_t kOmitted_operations = 2;
    static constexpr std::size_t kOmitted_resources = 3;
    static constexpr std::size_t kOmitted_variables = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ApplicationDocument&) const = default;
};

struct ApplicationResponse {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string description{};
    ApplicationDocument document{};
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_description = 3;
    static constexpr std::size_t kOmitted_document = 4;
    static constexpr std::size_t kOmitted_createdAt = 5;
    static constexpr std::size_t kOmitted_updatedAt = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const ApplicationResponse&) const = default;
};

struct ApplicationListItem {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string description{};
    double operationCount{};
    bool isRecipe = false;
    std::optional<std::string> recipeSlug = std::nullopt;
    std::optional<std::string> recipeCategory = std::nullopt;
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_description = 3;
    static constexpr std::size_t kOmitted_operationCount = 4;
    static constexpr std::size_t kOmitted_isRecipe = 5;
    static constexpr std::size_t kOmitted_recipeSlug = 6;
    static constexpr std::size_t kOmitted_recipeCategory = 7;
    static constexpr std::size_t kOmitted_updatedAt = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ApplicationListItem&) const = default;
};

struct PatchApplicationInputDocumentUiRoot {
    std::optional<std::map<std::string, OpaqueJson>> props{};

    bool operator==(const PatchApplicationInputDocumentUiRoot&) const = default;
};

struct PatchApplicationInputDocumentUi {
    PatchApplicationInputDocumentUiRoot root{};
    std::vector<OpaqueJson> content{};
    std::optional<std::map<std::string, std::vector<OpaqueJson>>> zones{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_root = 0;
    static constexpr std::size_t kOmitted_content = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentUi&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemTargetOption0 {
    std::string kind{};
    std::string workflowId{};
    std::optional<double> workflowVersion{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_workflowId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemTargetOption0&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemTargetOption1 {
    std::string kind{};
    std::string scriptId{};
    int64_t scriptVersion{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scriptId = 1;
    static constexpr std::size_t kOmitted_scriptVersion = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemTargetOption1&) const = default;
};

using PatchApplicationInputDocumentOperationsItemTarget = std::variant<PatchApplicationInputDocumentOperationsItemTargetOption0, PatchApplicationInputDocumentOperationsItemTargetOption1, OpaqueJson>;

struct PatchApplicationInputDocumentOperationsItemInputsValueOption0 {
    std::string from{};
    static constexpr std::size_t kOmitted_from = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemInputsValueOption0&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemInputsValueOption1 {
    std::string from{};
    std::string variableId{};
    static constexpr std::size_t kOmitted_from = 0;
    static constexpr std::size_t kOmitted_variableId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemInputsValueOption1&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemInputsValueOption2 {
    std::string from{};
    std::optional<OpaqueJson> value{};
    static constexpr std::size_t kOmitted_from = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemInputsValueOption2&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemInputsValueOption3 {
    std::string from{};
    std::string resourceBindingId{};
    static constexpr std::size_t kOmitted_from = 0;
    static constexpr std::size_t kOmitted_resourceBindingId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemInputsValueOption3&) const = default;
};

using PatchApplicationInputDocumentOperationsItemInputsValue = std::variant<PatchApplicationInputDocumentOperationsItemInputsValueOption0, PatchApplicationInputDocumentOperationsItemInputsValueOption1, PatchApplicationInputDocumentOperationsItemInputsValueOption2, PatchApplicationInputDocumentOperationsItemInputsValueOption3, OpaqueJson>;

struct PatchApplicationInputDocumentOperationsItemOutputsValueOption0 {
    std::string to{};
    static constexpr std::size_t kOmitted_to = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemOutputsValueOption0&) const = default;
};

struct PatchApplicationInputDocumentOperationsItemOutputsValueOption1 {
    std::string to{};
    std::string variableId{};
    static constexpr std::size_t kOmitted_to = 0;
    static constexpr std::size_t kOmitted_variableId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItemOutputsValueOption1&) const = default;
};

using PatchApplicationInputDocumentOperationsItemOutputsValue = std::variant<PatchApplicationInputDocumentOperationsItemOutputsValueOption0, PatchApplicationInputDocumentOperationsItemOutputsValueOption1, OpaqueJson>;

struct PatchApplicationInputDocumentOperationsItem {
    std::string id{};
    std::string name{};
    std::string workflowId{};
    std::optional<double> workflowVersion{};
    std::optional<PatchApplicationInputDocumentOperationsItemTarget> target{};
    std::map<std::string, PatchApplicationInputDocumentOperationsItemInputsValue> inputs = {};
    std::map<std::string, PatchApplicationInputDocumentOperationsItemOutputsValue> outputs = {};
    OperationBindingPolicy policy = OperationBindingPolicy::Replace;
    std::optional<double> timeoutMs{};
    std::optional<std::string> agentTask{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_workflowId = 2;
    static constexpr std::size_t kOmitted_inputs = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    static constexpr std::size_t kOmitted_policy = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentOperationsItem&) const = default;
};

struct PatchApplicationInputDocumentResourcesItemScope {
    std::optional<std::string> projectId{};
    std::optional<std::string> fixedId{};

    bool operator==(const PatchApplicationInputDocumentResourcesItemScope&) const = default;
};

struct PatchApplicationInputDocumentResourcesItem {
    std::string id{};
    std::string name{};
    ResourceKind kind{};
    PatchApplicationInputDocumentResourcesItemScope scope{};
    std::vector<ResourceBindingOperationsItem> operations{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    static constexpr std::size_t kOmitted_scope = 3;
    static constexpr std::size_t kOmitted_operations = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentResourcesItem&) const = default;
};

struct PatchApplicationInputDocumentVariablesItemType {
    std::string type{};
    std::optional<bool> optional{};
    static constexpr std::size_t kOmitted_type = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentVariablesItemType&) const = default;
};

struct PatchApplicationInputDocumentVariablesItem {
    std::string id{};
    std::string name{};
    std::optional<Nullable<PatchApplicationInputDocumentVariablesItemType>> type{};
    std::optional<OpaqueJson> default_{};
    VariableDeclarationScope scope{};
    bool persist{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_scope = 2;
    static constexpr std::size_t kOmitted_persist = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentVariablesItem&) const = default;
};

struct PatchApplicationInputDocumentTheme {
    std::string id{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentTheme&) const = default;
};

struct PatchApplicationInputDocumentRecipeInputsItemChoicesItem {
    std::string value{};
    std::string title{};
    std::optional<std::string> description{};
    std::optional<std::string> image{};
    static constexpr std::size_t kOmitted_value = 0;
    static constexpr std::size_t kOmitted_title = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeInputsItemChoicesItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeInputsItem {
    std::string id{};
    std::string label{};
    RecipeManifestInputsItemKind kind{};
    bool required{};
    std::optional<std::string> description{};
    std::optional<std::vector<PatchApplicationInputDocumentRecipeInputsItemChoicesItem>> choices{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_label = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    static constexpr std::size_t kOmitted_required = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeInputsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign {
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX> x{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY> y{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame {
    std::array<double, 4> box{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit> fit{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign> align{};
    std::optional<bool> clip{};
    static constexpr std::size_t kOmitted_box = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame&) const = default;
};

using PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight = std::variant<int64_t, OpaqueJson>;

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography {
    std::optional<double> size{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight> weight{};
    std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign> align{};
    std::optional<int64_t> maxLines{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits {
    std::optional<double> x{};
    std::optional<double> y{};
    std::optional<double> scale{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle {
    std::optional<std::string> fill{};
    std::optional<std::string> stroke{};
    std::optional<double> strokeWidth{};
    std::optional<double> cornerRadius{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback {
    std::string prompt{};
    static constexpr std::size_t kOmitted_prompt = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem {
    std::string id{};
    std::optional<std::string> inputId{};
    RecipeManifestCreativeStrategyShotsItemElementsItemKind kind{};
    RecipeManifestCreativeStrategyShotsItemElementsItemRole role{};
    std::optional<std::string> direction{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame> frame{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography> typography{};
    std::optional<std::vector<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem>> lock{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits> limits{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle> style{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback> fallback{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_role = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem {
    std::string id{};
    std::string title{};
    double durationSeconds{};
    std::vector<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem> elements{};
    std::optional<std::vector<std::string>> reviewRules{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_title = 1;
    static constexpr std::size_t kOmitted_durationSeconds = 2;
    static constexpr std::size_t kOmitted_elements = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeCreativeStrategy {
    std::optional<std::string> objective{};
    std::optional<std::string> structure{};
    std::optional<std::string> direction{};
    std::optional<RecipeManifestCreativeStrategyAspectRatio> aspectRatio{};
    std::optional<std::vector<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem>> shots{};
    std::optional<std::vector<std::string>> reviewRules{};

    bool operator==(const PatchApplicationInputDocumentRecipeCreativeStrategy&) const = default;
};

struct PatchApplicationInputDocumentRecipePreservationRulesItem {
    std::string inputId{};
    RecipeManifestPreservationRulesItemPolicy policy{};
    std::optional<std::vector<RecipeManifestPreservationRulesItemAllowedTransformationsItem>> allowedTransformations{};
    static constexpr std::size_t kOmitted_inputId = 0;
    static constexpr std::size_t kOmitted_policy = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipePreservationRulesItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeMediaPolicy {
    std::optional<RecipeManifestMediaPolicyDefaultStrategy> defaultStrategy{};
    std::optional<bool> allowGeneratedVideo{};

    bool operator==(const PatchApplicationInputDocumentRecipeMediaPolicy&) const = default;
};

struct PatchApplicationInputDocumentRecipeOperationsItemModel {
    std::string provider{};
    std::string id{};
    static constexpr std::size_t kOmitted_provider = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeOperationsItemModel&) const = default;
};

struct PatchApplicationInputDocumentRecipeOperationsItem {
    std::string id{};
    std::string bindingId{};
    std::string intent{};
    std::optional<int64_t> version{};
    std::optional<RecipeManifestOperationsItemStrategy> strategy{};
    std::optional<PatchApplicationInputDocumentRecipeOperationsItemModel> model{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_bindingId = 1;
    static constexpr std::size_t kOmitted_intent = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeOperationsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipeOutputsItem {
    std::string id{};
    RecipeManifestOutputsItemKind kind{};
    std::optional<std::string> binding{};
    std::optional<std::string> label{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipeOutputsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipePresentationGroupsItem {
    std::string id{};
    std::string title{};
    std::vector<std::string> inputIds{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_title = 1;
    static constexpr std::size_t kOmitted_inputIds = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipePresentationGroupsItem&) const = default;
};

struct PatchApplicationInputDocumentRecipePresentation {
    std::optional<std::string> layout{};
    std::optional<std::vector<PatchApplicationInputDocumentRecipePresentationGroupsItem>> groups{};
    std::optional<std::vector<std::string>> advancedInputs{};

    bool operator==(const PatchApplicationInputDocumentRecipePresentation&) const = default;
};

struct PatchApplicationInputDocumentRecipeMarketing {
    std::optional<std::string> shortDescription{};
    std::optional<std::string> thumbnailAssetId{};

    bool operator==(const PatchApplicationInputDocumentRecipeMarketing&) const = default;
};

struct PatchApplicationInputDocumentRecipe {
    int64_t schemaVersion{};
    std::string slug{};
    std::optional<std::string> category{};
    std::optional<std::vector<std::string>> tags{};
    std::vector<PatchApplicationInputDocumentRecipeInputsItem> inputs{};
    std::optional<std::map<std::string, OpaqueJson>> defaults{};
    std::optional<PatchApplicationInputDocumentRecipeCreativeStrategy> creativeStrategy{};
    std::optional<std::vector<PatchApplicationInputDocumentRecipePreservationRulesItem>> preservationRules{};
    std::optional<PatchApplicationInputDocumentRecipeMediaPolicy> mediaPolicy{};
    std::vector<PatchApplicationInputDocumentRecipeOperationsItem> operations{};
    std::vector<PatchApplicationInputDocumentRecipeOutputsItem> outputs{};
    std::optional<PatchApplicationInputDocumentRecipePresentation> presentation{};
    std::optional<PatchApplicationInputDocumentRecipeMarketing> marketing{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_slug = 1;
    static constexpr std::size_t kOmitted_inputs = 2;
    static constexpr std::size_t kOmitted_operations = 3;
    static constexpr std::size_t kOmitted_outputs = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchApplicationInputDocumentRecipe&) const = default;
};

struct PatchApplicationInputDocument {
    int64_t schemaVersion{};
    PatchApplicationInputDocumentUi ui{};
    std::vector<PatchApplicationInputDocumentOperationsItem> operations = {};
    std::vector<PatchApplicationInputDocumentResourcesItem> resources = {};
    std::vector<PatchApplicationInputDocumentVariablesItem> variables = {};
    std::optional<PatchApplicationInputDocumentTheme> theme{};
    std::optional<ApplicationDocumentPresentation> presentation{};
    std::optional<PatchApplicationInputDocumentRecipe> recipe{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_ui = 1;
    static constexpr std::size_t kOmitted_operations = 2;
    static constexpr std::size_t kOmitted_resources = 3;
    static constexpr std::size_t kOmitted_variables = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const PatchApplicationInputDocument&) const = default;
};

struct PatchApplicationInput {
    std::optional<std::string> name{};
    std::optional<std::string> description{};
    std::optional<PatchApplicationInputDocument> document{};
    std::map<std::string, OpaqueJson> extras{};

    bool operator==(const PatchApplicationInput&) const = default;
};

struct ApplicationUpdateInput {
    std::optional<std::string> name{};
    std::optional<std::string> description{};
    std::optional<PatchApplicationInputDocument> document{};
    std::string id{};
    std::optional<std::string> baseUpdatedAt{};
    std::optional<std::string> editingInstance{};
    std::optional<std::string> mutationId{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const ApplicationUpdateInput&) const = default;
};

struct ApplicationUpdateOutput {
    std::string id{};
    std::string projectId{};
    std::string name{};
    std::string description{};
    ApplicationDocument document{};
    std::string createdAt{};
    std::string updatedAt{};
    std::optional<bool> replayed{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_projectId = 1;
    static constexpr std::size_t kOmitted_name = 2;
    static constexpr std::size_t kOmitted_description = 3;
    static constexpr std::size_t kOmitted_document = 4;
    static constexpr std::size_t kOmitted_createdAt = 5;
    static constexpr std::size_t kOmitted_updatedAt = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const ApplicationUpdateOutput&) const = default;
};

}  // namespace nodetool::protocol::application
