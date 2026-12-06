// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (application)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/application_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::application {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val) {
    return OpaqueJson{val.dump()};
}

nlohmann::json toJson(const OpaqueJson& val) {
    if (val.raw.empty()) { return nlohmann::json(nullptr); }
    return nlohmann::json::parse(val.raw);
}

namespace detail {
[[maybe_unused]] inline std::string trimString(std::string_view sv) {
    size_t start = 0;
    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;
    size_t end = sv.size();
    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;
    return std::string(sv.substr(start, end - start));
}
[[maybe_unused]] inline int64_t toInt64(const nlohmann::json& v) {
    if (v.is_number_unsigned()) {
        const auto u = v.get<uint64_t>();
        if (u > static_cast<uint64_t>(std::numeric_limits<int64_t>::max())) {
            throw std::invalid_argument("JSON unsigned integer out of int64_t range");
        }
        return static_cast<int64_t>(u);
    }
    if (v.is_number_integer()) {
        return v.get<int64_t>();
    }
    if (v.is_number_float()) {
        const double d = v.get<double>();
        if (!std::isfinite(d) || std::trunc(d) != d ||
            d < -9007199254740992.0 || d > 9007199254740992.0) {
            throw std::invalid_argument("JSON float is not a safe exact int64_t");
        }
        return static_cast<int64_t>(d);
    }
    throw std::invalid_argument("JSON value is not a valid int64_t");
}
template <typename EnumT, typename ParseFn>
[[maybe_unused]] inline EnumT requireEnum(const nlohmann::json& v, ParseFn parseFn, const char* typeName) {
    if (!v.is_string()) {
        throw std::invalid_argument(std::string("Expected string for enum ") + typeName);
    }
    const auto& s = v.get_ref<const std::string&>();
    if (const auto parsed = parseFn(s)) {
        return *parsed;
    }
    throw std::invalid_argument(std::string("Invalid enum value for ") + typeName + ": " + s);
}
}  // namespace detail

std::string_view toJsonString(OperationBindingPolicy value) noexcept {
    switch (value) {
    case OperationBindingPolicy::Parallel: return "parallel";
    case OperationBindingPolicy::Replace: return "replace";
    case OperationBindingPolicy::Queue: return "queue";
    }
    return "";
}

std::optional<OperationBindingPolicy> fromJsonString_OperationBindingPolicy(std::string_view value) noexcept {
    if (value == "parallel") return OperationBindingPolicy::Parallel;
    if (value == "replace") return OperationBindingPolicy::Replace;
    if (value == "queue") return OperationBindingPolicy::Queue;
    return std::nullopt;
}

std::string_view toJsonString(ResourceKind value) noexcept {
    switch (value) {
    case ResourceKind::Asset: return "asset";
    case ResourceKind::Timeline: return "timeline";
    case ResourceKind::Storyboard: return "storyboard";
    case ResourceKind::Sketch: return "sketch";
    }
    return "";
}

std::optional<ResourceKind> fromJsonString_ResourceKind(std::string_view value) noexcept {
    if (value == "asset") return ResourceKind::Asset;
    if (value == "timeline") return ResourceKind::Timeline;
    if (value == "storyboard") return ResourceKind::Storyboard;
    if (value == "sketch") return ResourceKind::Sketch;
    return std::nullopt;
}

std::string_view toJsonString(ResourceBindingOperationsItem value) noexcept {
    switch (value) {
    case ResourceBindingOperationsItem::Read: return "read";
    case ResourceBindingOperationsItem::Create: return "create";
    case ResourceBindingOperationsItem::Update: return "update";
    case ResourceBindingOperationsItem::Delete: return "delete";
    }
    return "";
}

std::optional<ResourceBindingOperationsItem> fromJsonString_ResourceBindingOperationsItem(std::string_view value) noexcept {
    if (value == "read") return ResourceBindingOperationsItem::Read;
    if (value == "create") return ResourceBindingOperationsItem::Create;
    if (value == "update") return ResourceBindingOperationsItem::Update;
    if (value == "delete") return ResourceBindingOperationsItem::Delete;
    return std::nullopt;
}

std::string_view toJsonString(VariableDeclarationScope value) noexcept {
    switch (value) {
    case VariableDeclarationScope::Instance: return "instance";
    case VariableDeclarationScope::User: return "user";
    }
    return "";
}

std::optional<VariableDeclarationScope> fromJsonString_VariableDeclarationScope(std::string_view value) noexcept {
    if (value == "instance") return VariableDeclarationScope::Instance;
    if (value == "user") return VariableDeclarationScope::User;
    return std::nullopt;
}

std::string_view toJsonString(ApplicationDocumentPresentation value) noexcept {
    switch (value) {
    case ApplicationDocumentPresentation::Page: return "page";
    case ApplicationDocumentPresentation::Chat: return "chat";
    }
    return "";
}

std::optional<ApplicationDocumentPresentation> fromJsonString_ApplicationDocumentPresentation(std::string_view value) noexcept {
    if (value == "page") return ApplicationDocumentPresentation::Page;
    if (value == "chat") return ApplicationDocumentPresentation::Chat;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestInputsItemKind value) noexcept {
    switch (value) {
    case RecipeManifestInputsItemKind::Text: return "text";
    case RecipeManifestInputsItemKind::Number: return "number";
    case RecipeManifestInputsItemKind::Boolean: return "boolean";
    case RecipeManifestInputsItemKind::Image: return "image";
    case RecipeManifestInputsItemKind::Video: return "video";
    case RecipeManifestInputsItemKind::Audio: return "audio";
    case RecipeManifestInputsItemKind::Color: return "color";
    case RecipeManifestInputsItemKind::Asset: return "asset";
    case RecipeManifestInputsItemKind::Entity: return "entity";
    case RecipeManifestInputsItemKind::Storyboard: return "storyboard";
    case RecipeManifestInputsItemKind::Timeline: return "timeline";
    }
    return "";
}

std::optional<RecipeManifestInputsItemKind> fromJsonString_RecipeManifestInputsItemKind(std::string_view value) noexcept {
    if (value == "text") return RecipeManifestInputsItemKind::Text;
    if (value == "number") return RecipeManifestInputsItemKind::Number;
    if (value == "boolean") return RecipeManifestInputsItemKind::Boolean;
    if (value == "image") return RecipeManifestInputsItemKind::Image;
    if (value == "video") return RecipeManifestInputsItemKind::Video;
    if (value == "audio") return RecipeManifestInputsItemKind::Audio;
    if (value == "color") return RecipeManifestInputsItemKind::Color;
    if (value == "asset") return RecipeManifestInputsItemKind::Asset;
    if (value == "entity") return RecipeManifestInputsItemKind::Entity;
    if (value == "storyboard") return RecipeManifestInputsItemKind::Storyboard;
    if (value == "timeline") return RecipeManifestInputsItemKind::Timeline;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyAspectRatio value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyAspectRatio::V_916: return "9:16";
    case RecipeManifestCreativeStrategyAspectRatio::V_45: return "4:5";
    case RecipeManifestCreativeStrategyAspectRatio::V_11: return "1:1";
    case RecipeManifestCreativeStrategyAspectRatio::V_169: return "16:9";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyAspectRatio> fromJsonString_RecipeManifestCreativeStrategyAspectRatio(std::string_view value) noexcept {
    if (value == "9:16") return RecipeManifestCreativeStrategyAspectRatio::V_916;
    if (value == "4:5") return RecipeManifestCreativeStrategyAspectRatio::V_45;
    if (value == "1:1") return RecipeManifestCreativeStrategyAspectRatio::V_11;
    if (value == "16:9") return RecipeManifestCreativeStrategyAspectRatio::V_169;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemKind value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemKind::Asset: return "asset";
    case RecipeManifestCreativeStrategyShotsItemElementsItemKind::Text: return "text";
    case RecipeManifestCreativeStrategyShotsItemElementsItemKind::Shape: return "shape";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemKind> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemKind(std::string_view value) noexcept {
    if (value == "asset") return RecipeManifestCreativeStrategyShotsItemElementsItemKind::Asset;
    if (value == "text") return RecipeManifestCreativeStrategyShotsItemElementsItemKind::Text;
    if (value == "shape") return RecipeManifestCreativeStrategyShotsItemElementsItemKind::Shape;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemRole value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Product: return "product";
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Logo: return "logo";
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Headline: return "headline";
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Price: return "price";
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Cta: return "cta";
    case RecipeManifestCreativeStrategyShotsItemElementsItemRole::Decorative: return "decorative";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemRole> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemRole(std::string_view value) noexcept {
    if (value == "product") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Product;
    if (value == "logo") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Logo;
    if (value == "headline") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Headline;
    if (value == "price") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Price;
    if (value == "cta") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Cta;
    if (value == "decorative") return RecipeManifestCreativeStrategyShotsItemElementsItemRole::Decorative;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit::Contain: return "contain";
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit::Cover: return "cover";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit(std::string_view value) noexcept {
    if (value == "contain") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit::Contain;
    if (value == "cover") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit::Cover;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::Start: return "start";
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::Center: return "center";
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::End: return "end";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX(std::string_view value) noexcept {
    if (value == "start") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::Start;
    if (value == "center") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::Center;
    if (value == "end") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX::End;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::Start: return "start";
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::Center: return "center";
    case RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::End: return "end";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY(std::string_view value) noexcept {
    if (value == "start") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::Start;
    if (value == "center") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::Center;
    if (value == "end") return RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY::End;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Left: return "left";
    case RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Center: return "center";
    case RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Right: return "right";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign(std::string_view value) noexcept {
    if (value == "left") return RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Left;
    if (value == "center") return RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Center;
    if (value == "right") return RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign::Right;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestCreativeStrategyShotsItemElementsItemLockItem value) noexcept {
    switch (value) {
    case RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Position: return "position";
    case RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Scale: return "scale";
    case RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Crop: return "crop";
    }
    return "";
}

std::optional<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem> fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemLockItem(std::string_view value) noexcept {
    if (value == "position") return RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Position;
    if (value == "scale") return RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Scale;
    if (value == "crop") return RecipeManifestCreativeStrategyShotsItemElementsItemLockItem::Crop;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestPreservationRulesItemPolicy value) noexcept {
    switch (value) {
    case RecipeManifestPreservationRulesItemPolicy::ExactAsset: return "exact_asset";
    case RecipeManifestPreservationRulesItemPolicy::ExactText: return "exact_text";
    case RecipeManifestPreservationRulesItemPolicy::ExactColor: return "exact_color";
    }
    return "";
}

std::optional<RecipeManifestPreservationRulesItemPolicy> fromJsonString_RecipeManifestPreservationRulesItemPolicy(std::string_view value) noexcept {
    if (value == "exact_asset") return RecipeManifestPreservationRulesItemPolicy::ExactAsset;
    if (value == "exact_text") return RecipeManifestPreservationRulesItemPolicy::ExactText;
    if (value == "exact_color") return RecipeManifestPreservationRulesItemPolicy::ExactColor;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestPreservationRulesItemAllowedTransformationsItem value) noexcept {
    switch (value) {
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Position: return "position";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Scale: return "scale";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Crop: return "crop";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Rotate: return "rotate";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Mask: return "mask";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Opacity: return "opacity";
    case RecipeManifestPreservationRulesItemAllowedTransformationsItem::Composite: return "composite";
    }
    return "";
}

std::optional<RecipeManifestPreservationRulesItemAllowedTransformationsItem> fromJsonString_RecipeManifestPreservationRulesItemAllowedTransformationsItem(std::string_view value) noexcept {
    if (value == "position") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Position;
    if (value == "scale") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Scale;
    if (value == "crop") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Crop;
    if (value == "rotate") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Rotate;
    if (value == "mask") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Mask;
    if (value == "opacity") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Opacity;
    if (value == "composite") return RecipeManifestPreservationRulesItemAllowedTransformationsItem::Composite;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestMediaPolicyDefaultStrategy value) noexcept {
    switch (value) {
    case RecipeManifestMediaPolicyDefaultStrategy::StillMotionGraphics: return "still_motion_graphics";
    case RecipeManifestMediaPolicyDefaultStrategy::Hybrid: return "hybrid";
    case RecipeManifestMediaPolicyDefaultStrategy::GeneratedVideo: return "generated_video";
    }
    return "";
}

std::optional<RecipeManifestMediaPolicyDefaultStrategy> fromJsonString_RecipeManifestMediaPolicyDefaultStrategy(std::string_view value) noexcept {
    if (value == "still_motion_graphics") return RecipeManifestMediaPolicyDefaultStrategy::StillMotionGraphics;
    if (value == "hybrid") return RecipeManifestMediaPolicyDefaultStrategy::Hybrid;
    if (value == "generated_video") return RecipeManifestMediaPolicyDefaultStrategy::GeneratedVideo;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestOperationsItemStrategy value) noexcept {
    switch (value) {
    case RecipeManifestOperationsItemStrategy::Deterministic: return "deterministic";
    case RecipeManifestOperationsItemStrategy::Agentic: return "agentic";
    }
    return "";
}

std::optional<RecipeManifestOperationsItemStrategy> fromJsonString_RecipeManifestOperationsItemStrategy(std::string_view value) noexcept {
    if (value == "deterministic") return RecipeManifestOperationsItemStrategy::Deterministic;
    if (value == "agentic") return RecipeManifestOperationsItemStrategy::Agentic;
    return std::nullopt;
}

std::string_view toJsonString(RecipeManifestOutputsItemKind value) noexcept {
    switch (value) {
    case RecipeManifestOutputsItemKind::Asset: return "asset";
    case RecipeManifestOutputsItemKind::Storyboard: return "storyboard";
    case RecipeManifestOutputsItemKind::Timeline: return "timeline";
    case RecipeManifestOutputsItemKind::Value: return "value";
    }
    return "";
}

std::optional<RecipeManifestOutputsItemKind> fromJsonString_RecipeManifestOutputsItemKind(std::string_view value) noexcept {
    if (value == "asset") return RecipeManifestOutputsItemKind::Asset;
    if (value == "storyboard") return RecipeManifestOutputsItemKind::Storyboard;
    if (value == "timeline") return RecipeManifestOutputsItemKind::Timeline;
    if (value == "value") return RecipeManifestOutputsItemKind::Value;
    return std::nullopt;
}

ApplicationDocumentUiRoot fromJson_ApplicationDocumentUiRoot(const nlohmann::json& obj) {
    ApplicationDocumentUiRoot out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationDocumentUiRoot(const ApplicationDocumentUiRoot& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const ApplicationDocumentUiRoot& value) { return toJson_ApplicationDocumentUiRoot(value); }

ApplicationDocumentUi fromJson_ApplicationDocumentUi(const nlohmann::json& obj) {
    ApplicationDocumentUi out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "root") {
            if (val.is_object()) {
                out.root = fromJson_ApplicationDocumentUiRoot(val);
                out.omittedFields_.reset(ApplicationDocumentUi::kOmitted_root);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "content") {
            if (val.is_array()) {
                out.content = [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }();
                out.omittedFields_.reset(ApplicationDocumentUi::kOmitted_content);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "zones") {
            if (val.is_object()) {
                out.zones = [&]() { std::map<std::string, std::vector<OpaqueJson>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, [&]() { std::vector<OpaqueJson> v; v.reserve(mv.size()); for (const auto& el : mv) { v.push_back(fromJson_OpaqueJson(el)); } return v; }()); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationDocumentUi(const ApplicationDocumentUi& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationDocumentUi::kOmitted_root)) {
        obj["root"] = toJson_ApplicationDocumentUiRoot(value.root);
    }
    if (!value.omittedFields_.test(ApplicationDocumentUi::kOmitted_content)) {
        obj["content"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.content)) { a.push_back(toJson(el)); } return a; }();
    }
    if (value.zones.has_value()) {
        obj["zones"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.zones)) { o[mk] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (mv)) { a.push_back(toJson(el)); } return a; }(); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const ApplicationDocumentUi& value) { return toJson_ApplicationDocumentUi(value); }

OperationTargetOption0 fromJson_OperationTargetOption0(const nlohmann::json& obj) {
    OperationTargetOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(OperationTargetOption0::kOmitted_kind);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
                out.omittedFields_.reset(OperationTargetOption0::kOmitted_workflowId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowVersion") {
            if (val.is_number()) {
                out.workflowVersion = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationTargetOption0(const OperationTargetOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationTargetOption0::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(OperationTargetOption0::kOmitted_workflowId)) {
        obj["workflowId"] = nlohmann::json(value.workflowId);
    }
    if (value.workflowVersion.has_value()) {
        obj["workflowVersion"] = nlohmann::json(*value.workflowVersion);
    }
    return obj;
}

nlohmann::json toJson(const OperationTargetOption0& value) { return toJson_OperationTargetOption0(value); }

OperationTargetOption1 fromJson_OperationTargetOption1(const nlohmann::json& obj) {
    OperationTargetOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(OperationTargetOption1::kOmitted_kind);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(OperationTargetOption1::kOmitted_scriptId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scriptVersion") {
            if (val.is_number()) {
                out.scriptVersion = detail::toInt64(val);
                out.omittedFields_.reset(OperationTargetOption1::kOmitted_scriptVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationTargetOption1(const OperationTargetOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationTargetOption1::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(OperationTargetOption1::kOmitted_scriptId)) {
        obj["scriptId"] = nlohmann::json(value.scriptId);
    }
    if (!value.omittedFields_.test(OperationTargetOption1::kOmitted_scriptVersion)) {
        obj["scriptVersion"] = nlohmann::json(value.scriptVersion);
    }
    return obj;
}

nlohmann::json toJson(const OperationTargetOption1& value) { return toJson_OperationTargetOption1(value); }

OperationTarget fromJson_OperationTarget(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "workflow")) {
            return fromJson_OperationTargetOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "script")) {
            return fromJson_OperationTargetOption1(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_OperationTarget(const OperationTarget& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, OperationTargetOption0>) {
            return toJson_OperationTargetOption0(item);
        }
        else if constexpr (std::is_same_v<T, OperationTargetOption1>) {
            return toJson_OperationTargetOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const OperationTarget& val) { return toJson_OperationTarget(val); }

OperationBindingInputsValueOption0 fromJson_OperationBindingInputsValueOption0(const nlohmann::json& obj) {
    OperationBindingInputsValueOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption0::kOmitted_from);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingInputsValueOption0(const OperationBindingInputsValueOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption0::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingInputsValueOption0& value) { return toJson_OperationBindingInputsValueOption0(value); }

OperationBindingInputsValueOption1 fromJson_OperationBindingInputsValueOption1(const nlohmann::json& obj) {
    OperationBindingInputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption1::kOmitted_from);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variableId") {
            if (val.is_string()) {
                out.variableId = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption1::kOmitted_variableId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingInputsValueOption1(const OperationBindingInputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption1::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption1::kOmitted_variableId)) {
        obj["variableId"] = nlohmann::json(value.variableId);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingInputsValueOption1& value) { return toJson_OperationBindingInputsValueOption1(value); }

OperationBindingInputsValueOption2 fromJson_OperationBindingInputsValueOption2(const nlohmann::json& obj) {
    OperationBindingInputsValueOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption2::kOmitted_from);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "value") {
            out.value = fromJson_OpaqueJson(val);
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingInputsValueOption2(const OperationBindingInputsValueOption2& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption2::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (value.value.has_value()) {
        obj["value"] = toJson(*value.value);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingInputsValueOption2& value) { return toJson_OperationBindingInputsValueOption2(value); }

OperationBindingInputsValueOption3 fromJson_OperationBindingInputsValueOption3(const nlohmann::json& obj) {
    OperationBindingInputsValueOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption3::kOmitted_from);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "resourceBindingId") {
            if (val.is_string()) {
                out.resourceBindingId = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingInputsValueOption3::kOmitted_resourceBindingId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingInputsValueOption3(const OperationBindingInputsValueOption3& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption3::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (!value.omittedFields_.test(OperationBindingInputsValueOption3::kOmitted_resourceBindingId)) {
        obj["resourceBindingId"] = nlohmann::json(value.resourceBindingId);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingInputsValueOption3& value) { return toJson_OperationBindingInputsValueOption3(value); }

OperationBindingInputsValue fromJson_OperationBindingInputsValue(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "widget")) {
            return fromJson_OperationBindingInputsValueOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "variable")) {
            return fromJson_OperationBindingInputsValueOption1(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "constant")) {
            return fromJson_OperationBindingInputsValueOption2(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "resource")) {
            return fromJson_OperationBindingInputsValueOption3(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_OperationBindingInputsValue(const OperationBindingInputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, OperationBindingInputsValueOption0>) {
            return toJson_OperationBindingInputsValueOption0(item);
        }
        else if constexpr (std::is_same_v<T, OperationBindingInputsValueOption1>) {
            return toJson_OperationBindingInputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, OperationBindingInputsValueOption2>) {
            return toJson_OperationBindingInputsValueOption2(item);
        }
        else if constexpr (std::is_same_v<T, OperationBindingInputsValueOption3>) {
            return toJson_OperationBindingInputsValueOption3(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const OperationBindingInputsValue& val) { return toJson_OperationBindingInputsValue(val); }

OperationBindingOutputsValueOption0 fromJson_OperationBindingOutputsValueOption0(const nlohmann::json& obj) {
    OperationBindingOutputsValueOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "to") {
            if (val.is_string()) {
                out.to = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingOutputsValueOption0::kOmitted_to);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingOutputsValueOption0(const OperationBindingOutputsValueOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingOutputsValueOption0::kOmitted_to)) {
        obj["to"] = nlohmann::json(value.to);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingOutputsValueOption0& value) { return toJson_OperationBindingOutputsValueOption0(value); }

OperationBindingOutputsValueOption1 fromJson_OperationBindingOutputsValueOption1(const nlohmann::json& obj) {
    OperationBindingOutputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "to") {
            if (val.is_string()) {
                out.to = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingOutputsValueOption1::kOmitted_to);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variableId") {
            if (val.is_string()) {
                out.variableId = val.get<std::string>();
                out.omittedFields_.reset(OperationBindingOutputsValueOption1::kOmitted_variableId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBindingOutputsValueOption1(const OperationBindingOutputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBindingOutputsValueOption1::kOmitted_to)) {
        obj["to"] = nlohmann::json(value.to);
    }
    if (!value.omittedFields_.test(OperationBindingOutputsValueOption1::kOmitted_variableId)) {
        obj["variableId"] = nlohmann::json(value.variableId);
    }
    return obj;
}

nlohmann::json toJson(const OperationBindingOutputsValueOption1& value) { return toJson_OperationBindingOutputsValueOption1(value); }

OperationBindingOutputsValue fromJson_OperationBindingOutputsValue(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("to") && val.at("to").is_string() && val.at("to").get_ref<const std::string&>() == "display")) {
            return fromJson_OperationBindingOutputsValueOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("to") && val.at("to").is_string() && val.at("to").get_ref<const std::string&>() == "variable")) {
            return fromJson_OperationBindingOutputsValueOption1(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_OperationBindingOutputsValue(const OperationBindingOutputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, OperationBindingOutputsValueOption0>) {
            return toJson_OperationBindingOutputsValueOption0(item);
        }
        else if constexpr (std::is_same_v<T, OperationBindingOutputsValueOption1>) {
            return toJson_OperationBindingOutputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const OperationBindingOutputsValue& val) { return toJson_OperationBindingOutputsValue(val); }

OperationBinding fromJson_OperationBinding(const nlohmann::json& obj) {
    OperationBinding out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(OperationBinding::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(OperationBinding::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
                out.omittedFields_.reset(OperationBinding::kOmitted_workflowId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowVersion") {
            if (val.is_number()) {
                out.workflowVersion = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "target") {
            out.target = fromJson_OperationTarget(val);
        }
        else if (key == "inputs") {
            if (val.is_object()) {
                out.inputs = [&]() { std::map<std::string, OperationBindingInputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OperationBindingInputsValue(mv)); } return m; }();
                out.omittedFields_.reset(OperationBinding::kOmitted_inputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputs") {
            if (val.is_object()) {
                out.outputs = [&]() { std::map<std::string, OperationBindingOutputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OperationBindingOutputsValue(mv)); } return m; }();
                out.omittedFields_.reset(OperationBinding::kOmitted_outputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "policy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_OperationBindingPolicy(val.get_ref<const std::string&>())) {
                    out.policy = *parsed;
                    out.omittedFields_.reset(OperationBinding::kOmitted_policy);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timeoutMs") {
            if (val.is_number()) {
                out.timeoutMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "agentTask") {
            if (val.is_string()) {
                out.agentTask = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_OperationBinding(const OperationBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_workflowId)) {
        obj["workflowId"] = nlohmann::json(value.workflowId);
    }
    if (value.workflowVersion.has_value()) {
        obj["workflowVersion"] = nlohmann::json(*value.workflowVersion);
    }
    if (value.target.has_value()) {
        obj["target"] = toJson_OperationTarget(*value.target);
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.inputs)) { o[mk] = toJson_OperationBindingInputsValue(mv); } return o; }();
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.outputs)) { o[mk] = toJson_OperationBindingOutputsValue(mv); } return o; }();
    }
    if (!value.omittedFields_.test(OperationBinding::kOmitted_policy)) {
        obj["policy"] = nlohmann::json(std::string(toJsonString(value.policy)));
    }
    if (value.timeoutMs.has_value()) {
        obj["timeoutMs"] = nlohmann::json(*value.timeoutMs);
    }
    if (value.agentTask.has_value()) {
        obj["agentTask"] = nlohmann::json(*value.agentTask);
    }
    return obj;
}

nlohmann::json toJson(const OperationBinding& value) { return toJson_OperationBinding(value); }

ResourceBindingScope fromJson_ResourceBindingScope(const nlohmann::json& obj) {
    ResourceBindingScope out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fixedId") {
            if (val.is_string()) {
                out.fixedId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ResourceBindingScope(const ResourceBindingScope& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.projectId.has_value()) {
        obj["projectId"] = nlohmann::json(*value.projectId);
    }
    if (value.fixedId.has_value()) {
        obj["fixedId"] = nlohmann::json(*value.fixedId);
    }
    return obj;
}

nlohmann::json toJson(const ResourceBindingScope& value) { return toJson_ResourceBindingScope(value); }

ResourceBinding fromJson_ResourceBinding(const nlohmann::json& obj) {
    ResourceBinding out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ResourceBinding::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ResourceBinding::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ResourceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(ResourceBinding::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scope") {
            if (val.is_object()) {
                out.scope = fromJson_ResourceBindingScope(val);
                out.omittedFields_.reset(ResourceBinding::kOmitted_scope);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<ResourceBindingOperationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<ResourceBindingOperationsItem>(el, fromJsonString_ResourceBindingOperationsItem, "ResourceBindingOperationsItem")); } return v; }();
                out.omittedFields_.reset(ResourceBinding::kOmitted_operations);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ResourceBinding(const ResourceBinding& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ResourceBinding::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ResourceBinding::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ResourceBinding::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(ResourceBinding::kOmitted_scope)) {
        obj["scope"] = toJson_ResourceBindingScope(value.scope);
    }
    if (!value.omittedFields_.test(ResourceBinding::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ResourceBinding& value) { return toJson_ResourceBinding(value); }

VariableDeclarationType fromJson_VariableDeclarationType(const nlohmann::json& obj) {
    VariableDeclarationType out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(VariableDeclarationType::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "optional") {
            if (val.is_boolean()) {
                out.optional = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_VariableDeclarationType(const VariableDeclarationType& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(VariableDeclarationType::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.optional.has_value()) {
        obj["optional"] = nlohmann::json(*value.optional);
    }
    return obj;
}

nlohmann::json toJson(const VariableDeclarationType& value) { return toJson_VariableDeclarationType(value); }

VariableDeclaration fromJson_VariableDeclaration(const nlohmann::json& obj) {
    VariableDeclaration out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(VariableDeclaration::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(VariableDeclaration::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_null()) {
                out.type = Nullable<VariableDeclarationType>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.type = Nullable<VariableDeclarationType>{fromJson_VariableDeclarationType(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "default") {
            out.default_ = fromJson_OpaqueJson(val);
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_VariableDeclarationScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(VariableDeclaration::kOmitted_scope);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "persist") {
            if (val.is_boolean()) {
                out.persist = val.get<bool>();
                out.omittedFields_.reset(VariableDeclaration::kOmitted_persist);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_VariableDeclaration(const VariableDeclaration& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(VariableDeclaration::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(VariableDeclaration::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.type.has_value()) {
        if (value.type->value.has_value()) {
            obj["type"] = toJson_VariableDeclarationType(*value.type->value);
        } else {
            obj["type"] = nullptr;
        }
    }
    if (value.default_.has_value()) {
        obj["default"] = toJson(*value.default_);
    }
    if (!value.omittedFields_.test(VariableDeclaration::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(VariableDeclaration::kOmitted_persist)) {
        obj["persist"] = nlohmann::json(value.persist);
    }
    return obj;
}

nlohmann::json toJson(const VariableDeclaration& value) { return toJson_VariableDeclaration(value); }

ApplicationDocumentTheme fromJson_ApplicationDocumentTheme(const nlohmann::json& obj) {
    ApplicationDocumentTheme out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ApplicationDocumentTheme::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationDocumentTheme(const ApplicationDocumentTheme& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationDocumentTheme::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationDocumentTheme& value) { return toJson_ApplicationDocumentTheme(value); }

RecipeManifestInputsItemChoicesItem fromJson_RecipeManifestInputsItemChoicesItem(const nlohmann::json& obj) {
    RecipeManifestInputsItemChoicesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "value") {
            if (val.is_string()) {
                out.value = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestInputsItemChoicesItem::kOmitted_value);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestInputsItemChoicesItem::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "image") {
            if (val.is_string()) {
                out.image = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestInputsItemChoicesItem(const RecipeManifestInputsItemChoicesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItemChoicesItem::kOmitted_value)) {
        obj["value"] = nlohmann::json(value.value);
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItemChoicesItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.image.has_value()) {
        obj["image"] = nlohmann::json(*value.image);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestInputsItemChoicesItem& value) { return toJson_RecipeManifestInputsItemChoicesItem(value); }

RecipeManifestInputsItem fromJson_RecipeManifestInputsItem(const nlohmann::json& obj) {
    RecipeManifestInputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestInputsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestInputsItem::kOmitted_label);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestInputsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(RecipeManifestInputsItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
                out.omittedFields_.reset(RecipeManifestInputsItem::kOmitted_required);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "choices") {
            if (val.is_array()) {
                out.choices = [&]() { std::vector<RecipeManifestInputsItemChoicesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestInputsItemChoicesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestInputsItem(const RecipeManifestInputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItem::kOmitted_label)) {
        obj["label"] = nlohmann::json(value.label);
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(RecipeManifestInputsItem::kOmitted_required)) {
        obj["required"] = nlohmann::json(value.required);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.choices.has_value()) {
        obj["choices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.choices)) { a.push_back(toJson_RecipeManifestInputsItemChoicesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestInputsItem& value) { return toJson_RecipeManifestInputsItem(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX(val.get_ref<const std::string&>())) {
                    out.x = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY(val.get_ref<const std::string&>())) {
                    out.y = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign(const RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(std::string(toJsonString(*value.x)));
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(std::string(toJsonString(*value.y)));
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemFrame fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrame(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "box") {
            if ((val.is_array() && val.size() == 4)) {
                out.box = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItemElementsItemFrame::kOmitted_box);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fit") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit(val.get_ref<const std::string&>())) {
                    out.fit = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "align") {
            if (val.is_object()) {
                out.align = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "clip") {
            if (val.is_boolean()) {
                out.clip = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrame(const RecipeManifestCreativeStrategyShotsItemElementsItemFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItemElementsItemFrame::kOmitted_box)) {
        obj["box"] = [&]() { const auto& tup = (value.box); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (value.fit.has_value()) {
        obj["fit"] = nlohmann::json(std::string(toJsonString(*value.fit)));
    }
    if (value.align.has_value()) {
        obj["align"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlign(*value.align);
    }
    if (value.clip.has_value()) {
        obj["clip"] = nlohmann::json(*value.clip);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemFrame& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrame(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight(const RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight& val) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight(val); }

RecipeManifestCreativeStrategyShotsItemElementsItemTypography fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypography(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemTypography out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "weight") {
            out.weight = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight(val);
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "maxLines") {
            if (val.is_number()) {
                out.maxLines = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypography(const RecipeManifestCreativeStrategyShotsItemElementsItemTypography& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.size.has_value()) {
        obj["size"] = nlohmann::json(*value.size);
    }
    if (value.weight.has_value()) {
        obj["weight"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyWeight(*value.weight);
    }
    if (value.align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*value.align)));
    }
    if (value.maxLines.has_value()) {
        obj["maxLines"] = nlohmann::json(*value.maxLines);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemTypography& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypography(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemLimits fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemLimits(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemLimits out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "scale") {
            if (val.is_number()) {
                out.scale = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemLimits(const RecipeManifestCreativeStrategyShotsItemElementsItemLimits& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(*value.x);
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(*value.y);
    }
    if (value.scale.has_value()) {
        obj["scale"] = nlohmann::json(*value.scale);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemLimits& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemLimits(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemStyle fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemStyle(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemStyle out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "fill") {
            if (val.is_string()) {
                out.fill = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "stroke") {
            if (val.is_string()) {
                out.stroke = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "strokeWidth") {
            if (val.is_number()) {
                out.strokeWidth = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemStyle(const RecipeManifestCreativeStrategyShotsItemElementsItemStyle& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.fill.has_value()) {
        obj["fill"] = nlohmann::json(*value.fill);
    }
    if (value.stroke.has_value()) {
        obj["stroke"] = nlohmann::json(*value.stroke);
    }
    if (value.strokeWidth.has_value()) {
        obj["strokeWidth"] = nlohmann::json(*value.strokeWidth);
    }
    if (value.cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*value.cornerRadius);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemStyle& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemStyle(value); }

RecipeManifestCreativeStrategyShotsItemElementsItemFallback fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFallback(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItemFallback out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItemElementsItemFallback::kOmitted_prompt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFallback(const RecipeManifestCreativeStrategyShotsItemElementsItemFallback& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItemElementsItemFallback::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItemFallback& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFallback(value); }

RecipeManifestCreativeStrategyShotsItemElementsItem fromJson_RecipeManifestCreativeStrategyShotsItemElementsItem(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItemElementsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "inputId") {
            if (val.is_string()) {
                out.inputId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "role") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemRole(val.get_ref<const std::string&>())) {
                    out.role = *parsed;
                    out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_role);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrame(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "typography") {
            if (val.is_object()) {
                out.typography = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypography(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lock") {
            if (val.is_array()) {
                out.lock = [&]() { std::vector<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem>(el, fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemLockItem, "RecipeManifestCreativeStrategyShotsItemElementsItemLockItem")); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "limits") {
            if (val.is_object()) {
                out.limits = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemLimits(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "style") {
            if (val.is_object()) {
                out.style = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemStyle(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "fallback") {
            if (val.is_object()) {
                out.fallback = fromJson_RecipeManifestCreativeStrategyShotsItemElementsItemFallback(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItemElementsItem(const RecipeManifestCreativeStrategyShotsItemElementsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.inputId.has_value()) {
        obj["inputId"] = nlohmann::json(*value.inputId);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItemElementsItem::kOmitted_role)) {
        obj["role"] = nlohmann::json(std::string(toJsonString(value.role)));
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFrame(*value.frame);
    }
    if (value.typography.has_value()) {
        obj["typography"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemTypography(*value.typography);
    }
    if (value.lock.has_value()) {
        obj["lock"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.lock)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    if (value.limits.has_value()) {
        obj["limits"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemLimits(*value.limits);
    }
    if (value.style.has_value()) {
        obj["style"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemStyle(*value.style);
    }
    if (value.fallback.has_value()) {
        obj["fallback"] = toJson_RecipeManifestCreativeStrategyShotsItemElementsItemFallback(*value.fallback);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItemElementsItem& value) { return toJson_RecipeManifestCreativeStrategyShotsItemElementsItem(value); }

RecipeManifestCreativeStrategyShotsItem fromJson_RecipeManifestCreativeStrategyShotsItem(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategyShotsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItem::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationSeconds") {
            if (val.is_number()) {
                out.durationSeconds = val.get<double>();
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItem::kOmitted_durationSeconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "elements") {
            if (val.is_array()) {
                out.elements = [&]() { std::vector<RecipeManifestCreativeStrategyShotsItemElementsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestCreativeStrategyShotsItemElementsItem(el)); } return v; }();
                out.omittedFields_.reset(RecipeManifestCreativeStrategyShotsItem::kOmitted_elements);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reviewRules") {
            if (val.is_array()) {
                out.reviewRules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategyShotsItem(const RecipeManifestCreativeStrategyShotsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItem::kOmitted_durationSeconds)) {
        obj["durationSeconds"] = nlohmann::json(value.durationSeconds);
    }
    if (!value.omittedFields_.test(RecipeManifestCreativeStrategyShotsItem::kOmitted_elements)) {
        obj["elements"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.elements)) { a.push_back(toJson_RecipeManifestCreativeStrategyShotsItemElementsItem(el)); } return a; }();
    }
    if (value.reviewRules.has_value()) {
        obj["reviewRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reviewRules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategyShotsItem& value) { return toJson_RecipeManifestCreativeStrategyShotsItem(value); }

RecipeManifestCreativeStrategy fromJson_RecipeManifestCreativeStrategy(const nlohmann::json& obj) {
    RecipeManifestCreativeStrategy out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "objective") {
            if (val.is_string()) {
                out.objective = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "structure") {
            if (val.is_string()) {
                out.structure = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyAspectRatio(val.get_ref<const std::string&>())) {
                    out.aspectRatio = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<RecipeManifestCreativeStrategyShotsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestCreativeStrategyShotsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "reviewRules") {
            if (val.is_array()) {
                out.reviewRules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestCreativeStrategy(const RecipeManifestCreativeStrategy& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    if (value.structure.has_value()) {
        obj["structure"] = nlohmann::json(*value.structure);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.aspectRatio.has_value()) {
        obj["aspectRatio"] = nlohmann::json(std::string(toJsonString(*value.aspectRatio)));
    }
    if (value.shots.has_value()) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.shots)) { a.push_back(toJson_RecipeManifestCreativeStrategyShotsItem(el)); } return a; }();
    }
    if (value.reviewRules.has_value()) {
        obj["reviewRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reviewRules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestCreativeStrategy& value) { return toJson_RecipeManifestCreativeStrategy(value); }

RecipeManifestPreservationRulesItem fromJson_RecipeManifestPreservationRulesItem(const nlohmann::json& obj) {
    RecipeManifestPreservationRulesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "inputId") {
            if (val.is_string()) {
                out.inputId = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestPreservationRulesItem::kOmitted_inputId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "policy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestPreservationRulesItemPolicy(val.get_ref<const std::string&>())) {
                    out.policy = *parsed;
                    out.omittedFields_.reset(RecipeManifestPreservationRulesItem::kOmitted_policy);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "allowedTransformations") {
            if (val.is_array()) {
                out.allowedTransformations = [&]() { std::vector<RecipeManifestPreservationRulesItemAllowedTransformationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<RecipeManifestPreservationRulesItemAllowedTransformationsItem>(el, fromJsonString_RecipeManifestPreservationRulesItemAllowedTransformationsItem, "RecipeManifestPreservationRulesItemAllowedTransformationsItem")); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestPreservationRulesItem(const RecipeManifestPreservationRulesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestPreservationRulesItem::kOmitted_inputId)) {
        obj["inputId"] = nlohmann::json(value.inputId);
    }
    if (!value.omittedFields_.test(RecipeManifestPreservationRulesItem::kOmitted_policy)) {
        obj["policy"] = nlohmann::json(std::string(toJsonString(value.policy)));
    }
    if (value.allowedTransformations.has_value()) {
        obj["allowedTransformations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.allowedTransformations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestPreservationRulesItem& value) { return toJson_RecipeManifestPreservationRulesItem(value); }

RecipeManifestMediaPolicy fromJson_RecipeManifestMediaPolicy(const nlohmann::json& obj) {
    RecipeManifestMediaPolicy out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "defaultStrategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestMediaPolicyDefaultStrategy(val.get_ref<const std::string&>())) {
                    out.defaultStrategy = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "allowGeneratedVideo") {
            if (val.is_boolean()) {
                out.allowGeneratedVideo = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestMediaPolicy(const RecipeManifestMediaPolicy& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.defaultStrategy.has_value()) {
        obj["defaultStrategy"] = nlohmann::json(std::string(toJsonString(*value.defaultStrategy)));
    }
    if (value.allowGeneratedVideo.has_value()) {
        obj["allowGeneratedVideo"] = nlohmann::json(*value.allowGeneratedVideo);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestMediaPolicy& value) { return toJson_RecipeManifestMediaPolicy(value); }

RecipeManifestOperationsItemModel fromJson_RecipeManifestOperationsItemModel(const nlohmann::json& obj) {
    RecipeManifestOperationsItemModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOperationsItemModel::kOmitted_provider);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOperationsItemModel::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestOperationsItemModel(const RecipeManifestOperationsItemModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestOperationsItemModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(RecipeManifestOperationsItemModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestOperationsItemModel& value) { return toJson_RecipeManifestOperationsItemModel(value); }

RecipeManifestOperationsItem fromJson_RecipeManifestOperationsItem(const nlohmann::json& obj) {
    RecipeManifestOperationsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOperationsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "bindingId") {
            if (val.is_string()) {
                out.bindingId = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOperationsItem::kOmitted_bindingId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "intent") {
            if (val.is_string()) {
                out.intent = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOperationsItem::kOmitted_intent);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "version") {
            if (val.is_number()) {
                out.version = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "strategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestOperationsItemStrategy(val.get_ref<const std::string&>())) {
                    out.strategy = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_object()) {
                out.model = fromJson_RecipeManifestOperationsItemModel(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestOperationsItem(const RecipeManifestOperationsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestOperationsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(RecipeManifestOperationsItem::kOmitted_bindingId)) {
        obj["bindingId"] = nlohmann::json(value.bindingId);
    }
    if (!value.omittedFields_.test(RecipeManifestOperationsItem::kOmitted_intent)) {
        obj["intent"] = nlohmann::json(value.intent);
    }
    if (value.version.has_value()) {
        obj["version"] = nlohmann::json(*value.version);
    }
    if (value.strategy.has_value()) {
        obj["strategy"] = nlohmann::json(std::string(toJsonString(*value.strategy)));
    }
    if (value.model.has_value()) {
        obj["model"] = toJson_RecipeManifestOperationsItemModel(*value.model);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestOperationsItem& value) { return toJson_RecipeManifestOperationsItem(value); }

RecipeManifestOutputsItem fromJson_RecipeManifestOutputsItem(const nlohmann::json& obj) {
    RecipeManifestOutputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestOutputsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestOutputsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(RecipeManifestOutputsItem::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "binding") {
            if (val.is_string()) {
                out.binding = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestOutputsItem(const RecipeManifestOutputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestOutputsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(RecipeManifestOutputsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.binding.has_value()) {
        obj["binding"] = nlohmann::json(*value.binding);
    }
    if (value.label.has_value()) {
        obj["label"] = nlohmann::json(*value.label);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestOutputsItem& value) { return toJson_RecipeManifestOutputsItem(value); }

RecipeManifestPresentationGroupsItem fromJson_RecipeManifestPresentationGroupsItem(const nlohmann::json& obj) {
    RecipeManifestPresentationGroupsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestPresentationGroupsItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(RecipeManifestPresentationGroupsItem::kOmitted_title);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "inputIds") {
            if (val.is_array()) {
                out.inputIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(RecipeManifestPresentationGroupsItem::kOmitted_inputIds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestPresentationGroupsItem(const RecipeManifestPresentationGroupsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifestPresentationGroupsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(RecipeManifestPresentationGroupsItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(RecipeManifestPresentationGroupsItem::kOmitted_inputIds)) {
        obj["inputIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestPresentationGroupsItem& value) { return toJson_RecipeManifestPresentationGroupsItem(value); }

RecipeManifestPresentation fromJson_RecipeManifestPresentation(const nlohmann::json& obj) {
    RecipeManifestPresentation out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "layout") {
            if (val.is_string()) {
                out.layout = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "groups") {
            if (val.is_array()) {
                out.groups = [&]() { std::vector<RecipeManifestPresentationGroupsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestPresentationGroupsItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "advancedInputs") {
            if (val.is_array()) {
                out.advancedInputs = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestPresentation(const RecipeManifestPresentation& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.layout.has_value()) {
        obj["layout"] = nlohmann::json(*value.layout);
    }
    if (value.groups.has_value()) {
        obj["groups"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.groups)) { a.push_back(toJson_RecipeManifestPresentationGroupsItem(el)); } return a; }();
    }
    if (value.advancedInputs.has_value()) {
        obj["advancedInputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.advancedInputs)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestPresentation& value) { return toJson_RecipeManifestPresentation(value); }

RecipeManifestMarketing fromJson_RecipeManifestMarketing(const nlohmann::json& obj) {
    RecipeManifestMarketing out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shortDescription") {
            if (val.is_string()) {
                out.shortDescription = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "thumbnailAssetId") {
            if (val.is_string()) {
                out.thumbnailAssetId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifestMarketing(const RecipeManifestMarketing& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.shortDescription.has_value()) {
        obj["shortDescription"] = nlohmann::json(*value.shortDescription);
    }
    if (value.thumbnailAssetId.has_value()) {
        obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifestMarketing& value) { return toJson_RecipeManifestMarketing(value); }

RecipeManifest fromJson_RecipeManifest(const nlohmann::json& obj) {
    RecipeManifest out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(RecipeManifest::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "slug") {
            if (val.is_string()) {
                out.slug = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(RecipeManifest::kOmitted_slug);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "category") {
            if (val.is_string()) {
                out.category = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tags") {
            if (val.is_array()) {
                out.tags = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "inputs") {
            if (val.is_array()) {
                out.inputs = [&]() { std::vector<RecipeManifestInputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestInputsItem(el)); } return v; }();
                out.omittedFields_.reset(RecipeManifest::kOmitted_inputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "defaults") {
            if (val.is_object()) {
                out.defaults = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "creativeStrategy") {
            if (val.is_object()) {
                out.creativeStrategy = fromJson_RecipeManifestCreativeStrategy(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "preservationRules") {
            if (val.is_array()) {
                out.preservationRules = [&]() { std::vector<RecipeManifestPreservationRulesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestPreservationRulesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "mediaPolicy") {
            if (val.is_object()) {
                out.mediaPolicy = fromJson_RecipeManifestMediaPolicy(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<RecipeManifestOperationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestOperationsItem(el)); } return v; }();
                out.omittedFields_.reset(RecipeManifest::kOmitted_operations);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputs") {
            if (val.is_array()) {
                out.outputs = [&]() { std::vector<RecipeManifestOutputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_RecipeManifestOutputsItem(el)); } return v; }();
                out.omittedFields_.reset(RecipeManifest::kOmitted_outputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = fromJson_RecipeManifestPresentation(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "marketing") {
            if (val.is_object()) {
                out.marketing = fromJson_RecipeManifestMarketing(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_RecipeManifest(const RecipeManifest& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(RecipeManifest::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(RecipeManifest::kOmitted_slug)) {
        obj["slug"] = nlohmann::json(value.slug);
    }
    if (value.category.has_value()) {
        obj["category"] = nlohmann::json(*value.category);
    }
    if (value.tags.has_value()) {
        obj["tags"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tags)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(RecipeManifest::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputs)) { a.push_back(toJson_RecipeManifestInputsItem(el)); } return a; }();
    }
    if (value.defaults.has_value()) {
        obj["defaults"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.defaults)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.creativeStrategy.has_value()) {
        obj["creativeStrategy"] = toJson_RecipeManifestCreativeStrategy(*value.creativeStrategy);
    }
    if (value.preservationRules.has_value()) {
        obj["preservationRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.preservationRules)) { a.push_back(toJson_RecipeManifestPreservationRulesItem(el)); } return a; }();
    }
    if (value.mediaPolicy.has_value()) {
        obj["mediaPolicy"] = toJson_RecipeManifestMediaPolicy(*value.mediaPolicy);
    }
    if (!value.omittedFields_.test(RecipeManifest::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_RecipeManifestOperationsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(RecipeManifest::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.outputs)) { a.push_back(toJson_RecipeManifestOutputsItem(el)); } return a; }();
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = toJson_RecipeManifestPresentation(*value.presentation);
    }
    if (value.marketing.has_value()) {
        obj["marketing"] = toJson_RecipeManifestMarketing(*value.marketing);
    }
    return obj;
}

nlohmann::json toJson(const RecipeManifest& value) { return toJson_RecipeManifest(value); }

ApplicationDocument fromJson_ApplicationDocument(const nlohmann::json& obj) {
    ApplicationDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(ApplicationDocument::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = fromJson_ApplicationDocumentUi(val);
                out.omittedFields_.reset(ApplicationDocument::kOmitted_ui);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<OperationBinding> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OperationBinding(el)); } return v; }();
                out.omittedFields_.reset(ApplicationDocument::kOmitted_operations);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "resources") {
            if (val.is_array()) {
                out.resources = [&]() { std::vector<ResourceBinding> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ResourceBinding(el)); } return v; }();
                out.omittedFields_.reset(ApplicationDocument::kOmitted_resources);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variables") {
            if (val.is_array()) {
                out.variables = [&]() { std::vector<VariableDeclaration> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_VariableDeclaration(el)); } return v; }();
                out.omittedFields_.reset(ApplicationDocument::kOmitted_variables);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "theme") {
            if (val.is_object()) {
                out.theme = fromJson_ApplicationDocumentTheme(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "presentation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ApplicationDocumentPresentation(val.get_ref<const std::string&>())) {
                    out.presentation = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "recipe") {
            if (val.is_object()) {
                out.recipe = fromJson_RecipeManifest(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationDocument(const ApplicationDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(ApplicationDocument::kOmitted_ui)) {
        obj["ui"] = toJson_ApplicationDocumentUi(value.ui);
    }
    if (!value.omittedFields_.test(ApplicationDocument::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_OperationBinding(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ApplicationDocument::kOmitted_resources)) {
        obj["resources"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.resources)) { a.push_back(toJson_ResourceBinding(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ApplicationDocument::kOmitted_variables)) {
        obj["variables"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.variables)) { a.push_back(toJson_VariableDeclaration(el)); } return a; }();
    }
    if (value.theme.has_value()) {
        obj["theme"] = toJson_ApplicationDocumentTheme(*value.theme);
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = nlohmann::json(std::string(toJsonString(*value.presentation)));
    }
    if (value.recipe.has_value()) {
        obj["recipe"] = toJson_RecipeManifest(*value.recipe);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationDocument& value) { return toJson_ApplicationDocument(value); }

ApplicationResponse fromJson_ApplicationResponse(const nlohmann::json& obj) {
    ApplicationResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_description);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ApplicationDocument(val);
                out.omittedFields_.reset(ApplicationResponse::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ApplicationResponse::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationResponse(const ApplicationResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_document)) {
        obj["document"] = toJson_ApplicationDocument(value.document);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ApplicationResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationResponse& value) { return toJson_ApplicationResponse(value); }

ApplicationListItem fromJson_ApplicationListItem(const nlohmann::json& obj) {
    ApplicationListItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_description);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "operationCount") {
            if (val.is_number()) {
                out.operationCount = val.get<double>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_operationCount);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "isRecipe") {
            if (val.is_boolean()) {
                out.isRecipe = val.get<bool>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_isRecipe);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "recipeSlug") {
            if (val.is_null()) {
                out.recipeSlug = std::nullopt;
                out.omittedFields_.reset(ApplicationListItem::kOmitted_recipeSlug);
            } else {
                if (val.is_string()) {
                    out.recipeSlug = val.get<std::string>();
                    out.omittedFields_.reset(ApplicationListItem::kOmitted_recipeSlug);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "recipeCategory") {
            if (val.is_null()) {
                out.recipeCategory = std::nullopt;
                out.omittedFields_.reset(ApplicationListItem::kOmitted_recipeCategory);
            } else {
                if (val.is_string()) {
                    out.recipeCategory = val.get<std::string>();
                    out.omittedFields_.reset(ApplicationListItem::kOmitted_recipeCategory);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ApplicationListItem::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationListItem(const ApplicationListItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_operationCount)) {
        obj["operationCount"] = nlohmann::json(value.operationCount);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_isRecipe)) {
        obj["isRecipe"] = nlohmann::json(value.isRecipe);
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_recipeSlug)) {
        if (value.recipeSlug.has_value()) {
            obj["recipeSlug"] = nlohmann::json(*value.recipeSlug);
        } else {
            obj["recipeSlug"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_recipeCategory)) {
        if (value.recipeCategory.has_value()) {
            obj["recipeCategory"] = nlohmann::json(*value.recipeCategory);
        } else {
            obj["recipeCategory"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ApplicationListItem::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationListItem& value) { return toJson_ApplicationListItem(value); }

PatchApplicationInputDocumentUiRoot fromJson_PatchApplicationInputDocumentUiRoot(const nlohmann::json& obj) {
    PatchApplicationInputDocumentUiRoot out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentUiRoot(const PatchApplicationInputDocumentUiRoot& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentUiRoot& value) { return toJson_PatchApplicationInputDocumentUiRoot(value); }

PatchApplicationInputDocumentUi fromJson_PatchApplicationInputDocumentUi(const nlohmann::json& obj) {
    PatchApplicationInputDocumentUi out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "root") {
            if (val.is_object()) {
                out.root = fromJson_PatchApplicationInputDocumentUiRoot(val);
                out.omittedFields_.reset(PatchApplicationInputDocumentUi::kOmitted_root);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "content") {
            if (val.is_array()) {
                out.content = [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentUi::kOmitted_content);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "zones") {
            if (val.is_object()) {
                out.zones = [&]() { std::map<std::string, std::vector<OpaqueJson>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, [&]() { std::vector<OpaqueJson> v; v.reserve(mv.size()); for (const auto& el : mv) { v.push_back(fromJson_OpaqueJson(el)); } return v; }()); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentUi(const PatchApplicationInputDocumentUi& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentUi::kOmitted_root)) {
        obj["root"] = toJson_PatchApplicationInputDocumentUiRoot(value.root);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentUi::kOmitted_content)) {
        obj["content"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.content)) { a.push_back(toJson(el)); } return a; }();
    }
    if (value.zones.has_value()) {
        obj["zones"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.zones)) { o[mk] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (mv)) { a.push_back(toJson(el)); } return a; }(); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentUi& value) { return toJson_PatchApplicationInputDocumentUi(value); }

PatchApplicationInputDocumentOperationsItemTargetOption0 fromJson_PatchApplicationInputDocumentOperationsItemTargetOption0(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemTargetOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemTargetOption0::kOmitted_kind);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemTargetOption0::kOmitted_workflowId);
            }
        }
        else if (key == "workflowVersion") {
            if (val.is_number()) {
                out.workflowVersion = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemTargetOption0(const PatchApplicationInputDocumentOperationsItemTargetOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemTargetOption0::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemTargetOption0::kOmitted_workflowId)) {
        obj["workflowId"] = nlohmann::json(value.workflowId);
    }
    if (value.workflowVersion.has_value()) {
        obj["workflowVersion"] = nlohmann::json(*value.workflowVersion);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemTargetOption0& value) { return toJson_PatchApplicationInputDocumentOperationsItemTargetOption0(value); }

PatchApplicationInputDocumentOperationsItemTargetOption1 fromJson_PatchApplicationInputDocumentOperationsItemTargetOption1(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemTargetOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_kind);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_scriptId);
            }
        }
        else if (key == "scriptVersion") {
            if (val.is_number()) {
                out.scriptVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_scriptVersion);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemTargetOption1(const PatchApplicationInputDocumentOperationsItemTargetOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_scriptId)) {
        obj["scriptId"] = nlohmann::json(value.scriptId);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemTargetOption1::kOmitted_scriptVersion)) {
        obj["scriptVersion"] = nlohmann::json(value.scriptVersion);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemTargetOption1& value) { return toJson_PatchApplicationInputDocumentOperationsItemTargetOption1(value); }

PatchApplicationInputDocumentOperationsItemTarget fromJson_PatchApplicationInputDocumentOperationsItemTarget(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "workflow")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemTargetOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "script")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemTargetOption1(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemTarget(const PatchApplicationInputDocumentOperationsItemTarget& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemTargetOption0>) {
            return toJson_PatchApplicationInputDocumentOperationsItemTargetOption0(item);
        }
        else if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemTargetOption1>) {
            return toJson_PatchApplicationInputDocumentOperationsItemTargetOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemTarget& val) { return toJson_PatchApplicationInputDocumentOperationsItemTarget(val); }

PatchApplicationInputDocumentOperationsItemInputsValueOption0 fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption0(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemInputsValueOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption0::kOmitted_from);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption0(const PatchApplicationInputDocumentOperationsItemInputsValueOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption0::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemInputsValueOption0& value) { return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption0(value); }

PatchApplicationInputDocumentOperationsItemInputsValueOption1 fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption1(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemInputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption1::kOmitted_from);
            }
        }
        else if (key == "variableId") {
            if (val.is_string()) {
                out.variableId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption1::kOmitted_variableId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption1(const PatchApplicationInputDocumentOperationsItemInputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption1::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption1::kOmitted_variableId)) {
        obj["variableId"] = nlohmann::json(value.variableId);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemInputsValueOption1& value) { return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption1(value); }

PatchApplicationInputDocumentOperationsItemInputsValueOption2 fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption2(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemInputsValueOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption2::kOmitted_from);
            }
        }
        else if (key == "value") {
            out.value = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption2(const PatchApplicationInputDocumentOperationsItemInputsValueOption2& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption2::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (value.value.has_value()) {
        obj["value"] = toJson(*value.value);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemInputsValueOption2& value) { return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption2(value); }

PatchApplicationInputDocumentOperationsItemInputsValueOption3 fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption3(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemInputsValueOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "from") {
            if (val.is_string()) {
                out.from = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption3::kOmitted_from);
            }
        }
        else if (key == "resourceBindingId") {
            if (val.is_string()) {
                out.resourceBindingId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemInputsValueOption3::kOmitted_resourceBindingId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption3(const PatchApplicationInputDocumentOperationsItemInputsValueOption3& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption3::kOmitted_from)) {
        obj["from"] = nlohmann::json(value.from);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemInputsValueOption3::kOmitted_resourceBindingId)) {
        obj["resourceBindingId"] = nlohmann::json(value.resourceBindingId);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemInputsValueOption3& value) { return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption3(value); }

PatchApplicationInputDocumentOperationsItemInputsValue fromJson_PatchApplicationInputDocumentOperationsItemInputsValue(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "widget")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "variable")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption1(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "constant")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption2(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("from") && val.at("from").is_string() && val.at("from").get_ref<const std::string&>() == "resource")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemInputsValueOption3(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemInputsValue(const PatchApplicationInputDocumentOperationsItemInputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemInputsValueOption0>) {
            return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption0(item);
        }
        else if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemInputsValueOption1>) {
            return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemInputsValueOption2>) {
            return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption2(item);
        }
        else if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemInputsValueOption3>) {
            return toJson_PatchApplicationInputDocumentOperationsItemInputsValueOption3(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemInputsValue& val) { return toJson_PatchApplicationInputDocumentOperationsItemInputsValue(val); }

PatchApplicationInputDocumentOperationsItemOutputsValueOption0 fromJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption0(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemOutputsValueOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "to") {
            if (val.is_string()) {
                out.to = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemOutputsValueOption0::kOmitted_to);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption0(const PatchApplicationInputDocumentOperationsItemOutputsValueOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemOutputsValueOption0::kOmitted_to)) {
        obj["to"] = nlohmann::json(value.to);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemOutputsValueOption0& value) { return toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption0(value); }

PatchApplicationInputDocumentOperationsItemOutputsValueOption1 fromJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption1(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItemOutputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "to") {
            if (val.is_string()) {
                out.to = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemOutputsValueOption1::kOmitted_to);
            }
        }
        else if (key == "variableId") {
            if (val.is_string()) {
                out.variableId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItemOutputsValueOption1::kOmitted_variableId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption1(const PatchApplicationInputDocumentOperationsItemOutputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemOutputsValueOption1::kOmitted_to)) {
        obj["to"] = nlohmann::json(value.to);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItemOutputsValueOption1::kOmitted_variableId)) {
        obj["variableId"] = nlohmann::json(value.variableId);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemOutputsValueOption1& value) { return toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption1(value); }

PatchApplicationInputDocumentOperationsItemOutputsValue fromJson_PatchApplicationInputDocumentOperationsItemOutputsValue(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("to") && val.at("to").is_string() && val.at("to").get_ref<const std::string&>() == "display")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("to") && val.at("to").is_string() && val.at("to").get_ref<const std::string&>() == "variable")) {
            return fromJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption1(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItemOutputsValue(const PatchApplicationInputDocumentOperationsItemOutputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemOutputsValueOption0>) {
            return toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption0(item);
        }
        else if constexpr (std::is_same_v<T, PatchApplicationInputDocumentOperationsItemOutputsValueOption1>) {
            return toJson_PatchApplicationInputDocumentOperationsItemOutputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItemOutputsValue& val) { return toJson_PatchApplicationInputDocumentOperationsItemOutputsValue(val); }

PatchApplicationInputDocumentOperationsItem fromJson_PatchApplicationInputDocumentOperationsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentOperationsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_name);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_workflowId);
            }
        }
        else if (key == "workflowVersion") {
            if (val.is_number()) {
                out.workflowVersion = val.get<double>();
            }
        }
        else if (key == "target") {
            out.target = fromJson_PatchApplicationInputDocumentOperationsItemTarget(val);
        }
        else if (key == "inputs") {
            if (val.is_object()) {
                out.inputs = [&]() { std::map<std::string, PatchApplicationInputDocumentOperationsItemInputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_PatchApplicationInputDocumentOperationsItemInputsValue(mv)); } return m; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_inputs);
            }
        }
        else if (key == "outputs") {
            if (val.is_object()) {
                out.outputs = [&]() { std::map<std::string, PatchApplicationInputDocumentOperationsItemOutputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_PatchApplicationInputDocumentOperationsItemOutputsValue(mv)); } return m; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_outputs);
            }
        }
        else if (key == "policy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_OperationBindingPolicy(val.get_ref<const std::string&>())) {
                    out.policy = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentOperationsItem::kOmitted_policy);
                }
            }
        }
        else if (key == "timeoutMs") {
            if (val.is_number()) {
                out.timeoutMs = val.get<double>();
            }
        }
        else if (key == "agentTask") {
            if (val.is_string()) {
                out.agentTask = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentOperationsItem(const PatchApplicationInputDocumentOperationsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_workflowId)) {
        obj["workflowId"] = nlohmann::json(value.workflowId);
    }
    if (value.workflowVersion.has_value()) {
        obj["workflowVersion"] = nlohmann::json(*value.workflowVersion);
    }
    if (value.target.has_value()) {
        obj["target"] = toJson_PatchApplicationInputDocumentOperationsItemTarget(*value.target);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.inputs)) { o[mk] = toJson_PatchApplicationInputDocumentOperationsItemInputsValue(mv); } return o; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.outputs)) { o[mk] = toJson_PatchApplicationInputDocumentOperationsItemOutputsValue(mv); } return o; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentOperationsItem::kOmitted_policy)) {
        obj["policy"] = nlohmann::json(std::string(toJsonString(value.policy)));
    }
    if (value.timeoutMs.has_value()) {
        obj["timeoutMs"] = nlohmann::json(*value.timeoutMs);
    }
    if (value.agentTask.has_value()) {
        obj["agentTask"] = nlohmann::json(*value.agentTask);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentOperationsItem& value) { return toJson_PatchApplicationInputDocumentOperationsItem(value); }

PatchApplicationInputDocumentResourcesItemScope fromJson_PatchApplicationInputDocumentResourcesItemScope(const nlohmann::json& obj) {
    PatchApplicationInputDocumentResourcesItemScope out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
            }
        }
        else if (key == "fixedId") {
            if (val.is_string()) {
                out.fixedId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentResourcesItemScope(const PatchApplicationInputDocumentResourcesItemScope& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.projectId.has_value()) {
        obj["projectId"] = nlohmann::json(*value.projectId);
    }
    if (value.fixedId.has_value()) {
        obj["fixedId"] = nlohmann::json(*value.fixedId);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentResourcesItemScope& value) { return toJson_PatchApplicationInputDocumentResourcesItemScope(value); }

PatchApplicationInputDocumentResourcesItem fromJson_PatchApplicationInputDocumentResourcesItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentResourcesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentResourcesItem::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentResourcesItem::kOmitted_name);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ResourceKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentResourcesItem::kOmitted_kind);
                }
            }
        }
        else if (key == "scope") {
            if (val.is_object()) {
                out.scope = fromJson_PatchApplicationInputDocumentResourcesItemScope(val);
                out.omittedFields_.reset(PatchApplicationInputDocumentResourcesItem::kOmitted_scope);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<ResourceBindingOperationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<ResourceBindingOperationsItem>(el, fromJsonString_ResourceBindingOperationsItem, "ResourceBindingOperationsItem")); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentResourcesItem::kOmitted_operations);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentResourcesItem(const PatchApplicationInputDocumentResourcesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentResourcesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentResourcesItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentResourcesItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentResourcesItem::kOmitted_scope)) {
        obj["scope"] = toJson_PatchApplicationInputDocumentResourcesItemScope(value.scope);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentResourcesItem::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentResourcesItem& value) { return toJson_PatchApplicationInputDocumentResourcesItem(value); }

PatchApplicationInputDocumentVariablesItemType fromJson_PatchApplicationInputDocumentVariablesItemType(const nlohmann::json& obj) {
    PatchApplicationInputDocumentVariablesItemType out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentVariablesItemType::kOmitted_type);
            }
        }
        else if (key == "optional") {
            if (val.is_boolean()) {
                out.optional = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentVariablesItemType(const PatchApplicationInputDocumentVariablesItemType& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentVariablesItemType::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.optional.has_value()) {
        obj["optional"] = nlohmann::json(*value.optional);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentVariablesItemType& value) { return toJson_PatchApplicationInputDocumentVariablesItemType(value); }

PatchApplicationInputDocumentVariablesItem fromJson_PatchApplicationInputDocumentVariablesItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentVariablesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentVariablesItem::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentVariablesItem::kOmitted_name);
            }
        }
        else if (key == "type") {
            if (val.is_null()) {
                out.type = Nullable<PatchApplicationInputDocumentVariablesItemType>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.type = Nullable<PatchApplicationInputDocumentVariablesItemType>{fromJson_PatchApplicationInputDocumentVariablesItemType(val)};
                }
            }
        }
        else if (key == "default") {
            out.default_ = fromJson_OpaqueJson(val);
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_VariableDeclarationScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentVariablesItem::kOmitted_scope);
                }
            }
        }
        else if (key == "persist") {
            if (val.is_boolean()) {
                out.persist = val.get<bool>();
                out.omittedFields_.reset(PatchApplicationInputDocumentVariablesItem::kOmitted_persist);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentVariablesItem(const PatchApplicationInputDocumentVariablesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentVariablesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentVariablesItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.type.has_value()) {
        if (value.type->value.has_value()) {
            obj["type"] = toJson_PatchApplicationInputDocumentVariablesItemType(*value.type->value);
        } else {
            obj["type"] = nullptr;
        }
    }
    if (value.default_.has_value()) {
        obj["default"] = toJson(*value.default_);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentVariablesItem::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentVariablesItem::kOmitted_persist)) {
        obj["persist"] = nlohmann::json(value.persist);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentVariablesItem& value) { return toJson_PatchApplicationInputDocumentVariablesItem(value); }

PatchApplicationInputDocumentTheme fromJson_PatchApplicationInputDocumentTheme(const nlohmann::json& obj) {
    PatchApplicationInputDocumentTheme out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentTheme::kOmitted_id);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentTheme(const PatchApplicationInputDocumentTheme& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentTheme::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentTheme& value) { return toJson_PatchApplicationInputDocumentTheme(value); }

PatchApplicationInputDocumentRecipeInputsItemChoicesItem fromJson_PatchApplicationInputDocumentRecipeInputsItemChoicesItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeInputsItemChoicesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "value") {
            if (val.is_string()) {
                out.value = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItemChoicesItem::kOmitted_value);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItemChoicesItem::kOmitted_title);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            }
        }
        else if (key == "image") {
            if (val.is_string()) {
                out.image = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeInputsItemChoicesItem(const PatchApplicationInputDocumentRecipeInputsItemChoicesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItemChoicesItem::kOmitted_value)) {
        obj["value"] = nlohmann::json(value.value);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItemChoicesItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.image.has_value()) {
        obj["image"] = nlohmann::json(*value.image);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeInputsItemChoicesItem& value) { return toJson_PatchApplicationInputDocumentRecipeInputsItemChoicesItem(value); }

PatchApplicationInputDocumentRecipeInputsItem fromJson_PatchApplicationInputDocumentRecipeInputsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeInputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_id);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_label);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestInputsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_kind);
                }
            }
        }
        else if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_required);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            }
        }
        else if (key == "choices") {
            if (val.is_array()) {
                out.choices = [&]() { std::vector<PatchApplicationInputDocumentRecipeInputsItemChoicesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeInputsItemChoicesItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeInputsItem(const PatchApplicationInputDocumentRecipeInputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_label)) {
        obj["label"] = nlohmann::json(value.label);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeInputsItem::kOmitted_required)) {
        obj["required"] = nlohmann::json(value.required);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.choices.has_value()) {
        obj["choices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.choices)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeInputsItemChoicesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeInputsItem& value) { return toJson_PatchApplicationInputDocumentRecipeInputsItem(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignX(val.get_ref<const std::string&>())) {
                    out.x = *parsed;
                }
            }
        }
        else if (key == "y") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameAlignY(val.get_ref<const std::string&>())) {
                    out.y = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(std::string(toJsonString(*value.x)));
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(std::string(toJsonString(*value.y)));
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "box") {
            if ((val.is_array() && val.size() == 4)) {
                out.box = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame::kOmitted_box);
            }
        }
        else if (key == "fit") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemFrameFit(val.get_ref<const std::string&>())) {
                    out.fit = *parsed;
                }
            }
        }
        else if (key == "align") {
            if (val.is_object()) {
                out.align = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign(val);
            }
        }
        else if (key == "clip") {
            if (val.is_boolean()) {
                out.clip = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame::kOmitted_box)) {
        obj["box"] = [&]() { const auto& tup = (value.box); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (value.fit.has_value()) {
        obj["fit"] = nlohmann::json(std::string(toJsonString(*value.fit)));
    }
    if (value.align.has_value()) {
        obj["align"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrameAlign(*value.align);
    }
    if (value.clip.has_value()) {
        obj["clip"] = nlohmann::json(*value.clip);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            }
        }
        else if (key == "weight") {
            out.weight = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight(val);
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemTypographyAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                }
            }
        }
        else if (key == "maxLines") {
            if (val.is_number()) {
                out.maxLines = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.size.has_value()) {
        obj["size"] = nlohmann::json(*value.size);
    }
    if (value.weight.has_value()) {
        obj["weight"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypographyWeight(*value.weight);
    }
    if (value.align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*value.align)));
    }
    if (value.maxLines.has_value()) {
        obj["maxLines"] = nlohmann::json(*value.maxLines);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
            }
        }
        else if (key == "scale") {
            if (val.is_number()) {
                out.scale = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.x.has_value()) {
        obj["x"] = nlohmann::json(*value.x);
    }
    if (value.y.has_value()) {
        obj["y"] = nlohmann::json(*value.y);
    }
    if (value.scale.has_value()) {
        obj["scale"] = nlohmann::json(*value.scale);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "fill") {
            if (val.is_string()) {
                out.fill = val.get<std::string>();
            }
        }
        else if (key == "stroke") {
            if (val.is_string()) {
                out.stroke = val.get<std::string>();
            }
        }
        else if (key == "strokeWidth") {
            if (val.is_number()) {
                out.strokeWidth = val.get<double>();
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.fill.has_value()) {
        obj["fill"] = nlohmann::json(*value.fill);
    }
    if (value.stroke.has_value()) {
        obj["stroke"] = nlohmann::json(*value.stroke);
    }
    if (value.strokeWidth.has_value()) {
        obj["strokeWidth"] = nlohmann::json(*value.strokeWidth);
    }
    if (value.cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*value.cornerRadius);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback::kOmitted_prompt);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback::kOmitted_prompt)) {
        obj["prompt"] = nlohmann::json(value.prompt);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_id);
            }
        }
        else if (key == "inputId") {
            if (val.is_string()) {
                out.inputId = val.get<std::string>();
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_kind);
                }
            }
        }
        else if (key == "role") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemRole(val.get_ref<const std::string&>())) {
                    out.role = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_role);
                }
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame(val);
            }
        }
        else if (key == "typography") {
            if (val.is_object()) {
                out.typography = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography(val);
            }
        }
        else if (key == "lock") {
            if (val.is_array()) {
                out.lock = [&]() { std::vector<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<RecipeManifestCreativeStrategyShotsItemElementsItemLockItem>(el, fromJsonString_RecipeManifestCreativeStrategyShotsItemElementsItemLockItem, "RecipeManifestCreativeStrategyShotsItemElementsItemLockItem")); } return v; }();
            }
        }
        else if (key == "limits") {
            if (val.is_object()) {
                out.limits = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits(val);
            }
        }
        else if (key == "style") {
            if (val.is_object()) {
                out.style = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle(val);
            }
        }
        else if (key == "fallback") {
            if (val.is_object()) {
                out.fallback = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.inputId.has_value()) {
        obj["inputId"] = nlohmann::json(*value.inputId);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem::kOmitted_role)) {
        obj["role"] = nlohmann::json(std::string(toJsonString(value.role)));
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFrame(*value.frame);
    }
    if (value.typography.has_value()) {
        obj["typography"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemTypography(*value.typography);
    }
    if (value.lock.has_value()) {
        obj["lock"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.lock)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    if (value.limits.has_value()) {
        obj["limits"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemLimits(*value.limits);
    }
    if (value.style.has_value()) {
        obj["style"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemStyle(*value.style);
    }
    if (value.fallback.has_value()) {
        obj["fallback"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItemFallback(*value.fallback);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem(value); }

PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_id);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_title);
            }
        }
        else if (key == "durationSeconds") {
            if (val.is_number()) {
                out.durationSeconds = val.get<double>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_durationSeconds);
            }
        }
        else if (key == "elements") {
            if (val.is_array()) {
                out.elements = [&]() { std::vector<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_elements);
            }
        }
        else if (key == "reviewRules") {
            if (val.is_array()) {
                out.reviewRules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_durationSeconds)) {
        obj["durationSeconds"] = nlohmann::json(value.durationSeconds);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem::kOmitted_elements)) {
        obj["elements"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.elements)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItemElementsItem(el)); } return a; }();
    }
    if (value.reviewRules.has_value()) {
        obj["reviewRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reviewRules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem(value); }

PatchApplicationInputDocumentRecipeCreativeStrategy fromJson_PatchApplicationInputDocumentRecipeCreativeStrategy(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeCreativeStrategy out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "objective") {
            if (val.is_string()) {
                out.objective = val.get<std::string>();
            }
        }
        else if (key == "structure") {
            if (val.is_string()) {
                out.structure = val.get<std::string>();
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                out.direction = val.get<std::string>();
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestCreativeStrategyAspectRatio(val.get_ref<const std::string&>())) {
                    out.aspectRatio = *parsed;
                }
            }
        }
        else if (key == "shots") {
            if (val.is_array()) {
                out.shots = [&]() { std::vector<PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem(el)); } return v; }();
            }
        }
        else if (key == "reviewRules") {
            if (val.is_array()) {
                out.reviewRules = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeCreativeStrategy(const PatchApplicationInputDocumentRecipeCreativeStrategy& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.objective.has_value()) {
        obj["objective"] = nlohmann::json(*value.objective);
    }
    if (value.structure.has_value()) {
        obj["structure"] = nlohmann::json(*value.structure);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(*value.direction);
    }
    if (value.aspectRatio.has_value()) {
        obj["aspectRatio"] = nlohmann::json(std::string(toJsonString(*value.aspectRatio)));
    }
    if (value.shots.has_value()) {
        obj["shots"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.shots)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeCreativeStrategyShotsItem(el)); } return a; }();
    }
    if (value.reviewRules.has_value()) {
        obj["reviewRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.reviewRules)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeCreativeStrategy& value) { return toJson_PatchApplicationInputDocumentRecipeCreativeStrategy(value); }

PatchApplicationInputDocumentRecipePreservationRulesItem fromJson_PatchApplicationInputDocumentRecipePreservationRulesItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipePreservationRulesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "inputId") {
            if (val.is_string()) {
                out.inputId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipePreservationRulesItem::kOmitted_inputId);
            }
        }
        else if (key == "policy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestPreservationRulesItemPolicy(val.get_ref<const std::string&>())) {
                    out.policy = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentRecipePreservationRulesItem::kOmitted_policy);
                }
            }
        }
        else if (key == "allowedTransformations") {
            if (val.is_array()) {
                out.allowedTransformations = [&]() { std::vector<RecipeManifestPreservationRulesItemAllowedTransformationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::requireEnum<RecipeManifestPreservationRulesItemAllowedTransformationsItem>(el, fromJsonString_RecipeManifestPreservationRulesItemAllowedTransformationsItem, "RecipeManifestPreservationRulesItemAllowedTransformationsItem")); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipePreservationRulesItem(const PatchApplicationInputDocumentRecipePreservationRulesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipePreservationRulesItem::kOmitted_inputId)) {
        obj["inputId"] = nlohmann::json(value.inputId);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipePreservationRulesItem::kOmitted_policy)) {
        obj["policy"] = nlohmann::json(std::string(toJsonString(value.policy)));
    }
    if (value.allowedTransformations.has_value()) {
        obj["allowedTransformations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.allowedTransformations)) { a.push_back(nlohmann::json(std::string(toJsonString(el)))); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipePreservationRulesItem& value) { return toJson_PatchApplicationInputDocumentRecipePreservationRulesItem(value); }

PatchApplicationInputDocumentRecipeMediaPolicy fromJson_PatchApplicationInputDocumentRecipeMediaPolicy(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeMediaPolicy out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "defaultStrategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestMediaPolicyDefaultStrategy(val.get_ref<const std::string&>())) {
                    out.defaultStrategy = *parsed;
                }
            }
        }
        else if (key == "allowGeneratedVideo") {
            if (val.is_boolean()) {
                out.allowGeneratedVideo = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeMediaPolicy(const PatchApplicationInputDocumentRecipeMediaPolicy& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.defaultStrategy.has_value()) {
        obj["defaultStrategy"] = nlohmann::json(std::string(toJsonString(*value.defaultStrategy)));
    }
    if (value.allowGeneratedVideo.has_value()) {
        obj["allowGeneratedVideo"] = nlohmann::json(*value.allowGeneratedVideo);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeMediaPolicy& value) { return toJson_PatchApplicationInputDocumentRecipeMediaPolicy(value); }

PatchApplicationInputDocumentRecipeOperationsItemModel fromJson_PatchApplicationInputDocumentRecipeOperationsItemModel(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeOperationsItemModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOperationsItemModel::kOmitted_provider);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOperationsItemModel::kOmitted_id);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeOperationsItemModel(const PatchApplicationInputDocumentRecipeOperationsItemModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOperationsItemModel::kOmitted_provider)) {
        obj["provider"] = nlohmann::json(value.provider);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOperationsItemModel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeOperationsItemModel& value) { return toJson_PatchApplicationInputDocumentRecipeOperationsItemModel(value); }

PatchApplicationInputDocumentRecipeOperationsItem fromJson_PatchApplicationInputDocumentRecipeOperationsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeOperationsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_id);
            }
        }
        else if (key == "bindingId") {
            if (val.is_string()) {
                out.bindingId = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_bindingId);
            }
        }
        else if (key == "intent") {
            if (val.is_string()) {
                out.intent = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_intent);
            }
        }
        else if (key == "version") {
            if (val.is_number()) {
                out.version = detail::toInt64(val);
            }
        }
        else if (key == "strategy") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestOperationsItemStrategy(val.get_ref<const std::string&>())) {
                    out.strategy = *parsed;
                }
            }
        }
        else if (key == "model") {
            if (val.is_object()) {
                out.model = fromJson_PatchApplicationInputDocumentRecipeOperationsItemModel(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeOperationsItem(const PatchApplicationInputDocumentRecipeOperationsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_bindingId)) {
        obj["bindingId"] = nlohmann::json(value.bindingId);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOperationsItem::kOmitted_intent)) {
        obj["intent"] = nlohmann::json(value.intent);
    }
    if (value.version.has_value()) {
        obj["version"] = nlohmann::json(*value.version);
    }
    if (value.strategy.has_value()) {
        obj["strategy"] = nlohmann::json(std::string(toJsonString(*value.strategy)));
    }
    if (value.model.has_value()) {
        obj["model"] = toJson_PatchApplicationInputDocumentRecipeOperationsItemModel(*value.model);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeOperationsItem& value) { return toJson_PatchApplicationInputDocumentRecipeOperationsItem(value); }

PatchApplicationInputDocumentRecipeOutputsItem fromJson_PatchApplicationInputDocumentRecipeOutputsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeOutputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOutputsItem::kOmitted_id);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_RecipeManifestOutputsItemKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(PatchApplicationInputDocumentRecipeOutputsItem::kOmitted_kind);
                }
            }
        }
        else if (key == "binding") {
            if (val.is_string()) {
                out.binding = val.get<std::string>();
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeOutputsItem(const PatchApplicationInputDocumentRecipeOutputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOutputsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipeOutputsItem::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (value.binding.has_value()) {
        obj["binding"] = nlohmann::json(*value.binding);
    }
    if (value.label.has_value()) {
        obj["label"] = nlohmann::json(*value.label);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeOutputsItem& value) { return toJson_PatchApplicationInputDocumentRecipeOutputsItem(value); }

PatchApplicationInputDocumentRecipePresentationGroupsItem fromJson_PatchApplicationInputDocumentRecipePresentationGroupsItem(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipePresentationGroupsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_id);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_title);
            }
        }
        else if (key == "inputIds") {
            if (val.is_array()) {
                out.inputIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_inputIds);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipePresentationGroupsItem(const PatchApplicationInputDocumentRecipePresentationGroupsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipePresentationGroupsItem::kOmitted_inputIds)) {
        obj["inputIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipePresentationGroupsItem& value) { return toJson_PatchApplicationInputDocumentRecipePresentationGroupsItem(value); }

PatchApplicationInputDocumentRecipePresentation fromJson_PatchApplicationInputDocumentRecipePresentation(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipePresentation out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "layout") {
            if (val.is_string()) {
                out.layout = val.get<std::string>();
            }
        }
        else if (key == "groups") {
            if (val.is_array()) {
                out.groups = [&]() { std::vector<PatchApplicationInputDocumentRecipePresentationGroupsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipePresentationGroupsItem(el)); } return v; }();
            }
        }
        else if (key == "advancedInputs") {
            if (val.is_array()) {
                out.advancedInputs = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipePresentation(const PatchApplicationInputDocumentRecipePresentation& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.layout.has_value()) {
        obj["layout"] = nlohmann::json(*value.layout);
    }
    if (value.groups.has_value()) {
        obj["groups"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.groups)) { a.push_back(toJson_PatchApplicationInputDocumentRecipePresentationGroupsItem(el)); } return a; }();
    }
    if (value.advancedInputs.has_value()) {
        obj["advancedInputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.advancedInputs)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipePresentation& value) { return toJson_PatchApplicationInputDocumentRecipePresentation(value); }

PatchApplicationInputDocumentRecipeMarketing fromJson_PatchApplicationInputDocumentRecipeMarketing(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipeMarketing out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shortDescription") {
            if (val.is_string()) {
                out.shortDescription = val.get<std::string>();
            }
        }
        else if (key == "thumbnailAssetId") {
            if (val.is_string()) {
                out.thumbnailAssetId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipeMarketing(const PatchApplicationInputDocumentRecipeMarketing& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.shortDescription.has_value()) {
        obj["shortDescription"] = nlohmann::json(*value.shortDescription);
    }
    if (value.thumbnailAssetId.has_value()) {
        obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipeMarketing& value) { return toJson_PatchApplicationInputDocumentRecipeMarketing(value); }

PatchApplicationInputDocumentRecipe fromJson_PatchApplicationInputDocumentRecipe(const nlohmann::json& obj) {
    PatchApplicationInputDocumentRecipe out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipe::kOmitted_schemaVersion);
            }
        }
        else if (key == "slug") {
            if (val.is_string()) {
                out.slug = detail::trimString(val.get_ref<const std::string&>());
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipe::kOmitted_slug);
            }
        }
        else if (key == "category") {
            if (val.is_string()) {
                out.category = val.get<std::string>();
            }
        }
        else if (key == "tags") {
            if (val.is_array()) {
                out.tags = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
        else if (key == "inputs") {
            if (val.is_array()) {
                out.inputs = [&]() { std::vector<PatchApplicationInputDocumentRecipeInputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeInputsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipe::kOmitted_inputs);
            }
        }
        else if (key == "defaults") {
            if (val.is_object()) {
                out.defaults = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "creativeStrategy") {
            if (val.is_object()) {
                out.creativeStrategy = fromJson_PatchApplicationInputDocumentRecipeCreativeStrategy(val);
            }
        }
        else if (key == "preservationRules") {
            if (val.is_array()) {
                out.preservationRules = [&]() { std::vector<PatchApplicationInputDocumentRecipePreservationRulesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipePreservationRulesItem(el)); } return v; }();
            }
        }
        else if (key == "mediaPolicy") {
            if (val.is_object()) {
                out.mediaPolicy = fromJson_PatchApplicationInputDocumentRecipeMediaPolicy(val);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<PatchApplicationInputDocumentRecipeOperationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeOperationsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipe::kOmitted_operations);
            }
        }
        else if (key == "outputs") {
            if (val.is_array()) {
                out.outputs = [&]() { std::vector<PatchApplicationInputDocumentRecipeOutputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentRecipeOutputsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocumentRecipe::kOmitted_outputs);
            }
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = fromJson_PatchApplicationInputDocumentRecipePresentation(val);
            }
        }
        else if (key == "marketing") {
            if (val.is_object()) {
                out.marketing = fromJson_PatchApplicationInputDocumentRecipeMarketing(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocumentRecipe(const PatchApplicationInputDocumentRecipe& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipe::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipe::kOmitted_slug)) {
        obj["slug"] = nlohmann::json(value.slug);
    }
    if (value.category.has_value()) {
        obj["category"] = nlohmann::json(*value.category);
    }
    if (value.tags.has_value()) {
        obj["tags"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tags)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipe::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputs)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeInputsItem(el)); } return a; }();
    }
    if (value.defaults.has_value()) {
        obj["defaults"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.defaults)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.creativeStrategy.has_value()) {
        obj["creativeStrategy"] = toJson_PatchApplicationInputDocumentRecipeCreativeStrategy(*value.creativeStrategy);
    }
    if (value.preservationRules.has_value()) {
        obj["preservationRules"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.preservationRules)) { a.push_back(toJson_PatchApplicationInputDocumentRecipePreservationRulesItem(el)); } return a; }();
    }
    if (value.mediaPolicy.has_value()) {
        obj["mediaPolicy"] = toJson_PatchApplicationInputDocumentRecipeMediaPolicy(*value.mediaPolicy);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipe::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeOperationsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocumentRecipe::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.outputs)) { a.push_back(toJson_PatchApplicationInputDocumentRecipeOutputsItem(el)); } return a; }();
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = toJson_PatchApplicationInputDocumentRecipePresentation(*value.presentation);
    }
    if (value.marketing.has_value()) {
        obj["marketing"] = toJson_PatchApplicationInputDocumentRecipeMarketing(*value.marketing);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocumentRecipe& value) { return toJson_PatchApplicationInputDocumentRecipe(value); }

PatchApplicationInputDocument fromJson_PatchApplicationInputDocument(const nlohmann::json& obj) {
    PatchApplicationInputDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchApplicationInputDocument::kOmitted_schemaVersion);
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = fromJson_PatchApplicationInputDocumentUi(val);
                out.omittedFields_.reset(PatchApplicationInputDocument::kOmitted_ui);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<PatchApplicationInputDocumentOperationsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentOperationsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocument::kOmitted_operations);
            }
        }
        else if (key == "resources") {
            if (val.is_array()) {
                out.resources = [&]() { std::vector<PatchApplicationInputDocumentResourcesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentResourcesItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocument::kOmitted_resources);
            }
        }
        else if (key == "variables") {
            if (val.is_array()) {
                out.variables = [&]() { std::vector<PatchApplicationInputDocumentVariablesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchApplicationInputDocumentVariablesItem(el)); } return v; }();
                out.omittedFields_.reset(PatchApplicationInputDocument::kOmitted_variables);
            }
        }
        else if (key == "theme") {
            if (val.is_object()) {
                out.theme = fromJson_PatchApplicationInputDocumentTheme(val);
            }
        }
        else if (key == "presentation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ApplicationDocumentPresentation(val.get_ref<const std::string&>())) {
                    out.presentation = *parsed;
                }
            }
        }
        else if (key == "recipe") {
            if (val.is_object()) {
                out.recipe = fromJson_PatchApplicationInputDocumentRecipe(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInputDocument(const PatchApplicationInputDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchApplicationInputDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocument::kOmitted_ui)) {
        obj["ui"] = toJson_PatchApplicationInputDocumentUi(value.ui);
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocument::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_PatchApplicationInputDocumentOperationsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocument::kOmitted_resources)) {
        obj["resources"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.resources)) { a.push_back(toJson_PatchApplicationInputDocumentResourcesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchApplicationInputDocument::kOmitted_variables)) {
        obj["variables"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.variables)) { a.push_back(toJson_PatchApplicationInputDocumentVariablesItem(el)); } return a; }();
    }
    if (value.theme.has_value()) {
        obj["theme"] = toJson_PatchApplicationInputDocumentTheme(*value.theme);
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = nlohmann::json(std::string(toJsonString(*value.presentation)));
    }
    if (value.recipe.has_value()) {
        obj["recipe"] = toJson_PatchApplicationInputDocumentRecipe(*value.recipe);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInputDocument& value) { return toJson_PatchApplicationInputDocument(value); }

PatchApplicationInput fromJson_PatchApplicationInput(const nlohmann::json& obj) {
    PatchApplicationInput out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchApplicationInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_PatchApplicationInput(const PatchApplicationInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchApplicationInputDocument(*value.document);
    }
    return obj;
}

nlohmann::json toJson(const PatchApplicationInput& value) { return toJson_PatchApplicationInput(value); }

ApplicationUpdateInput fromJson_ApplicationUpdateInput(const nlohmann::json& obj) {
    ApplicationUpdateInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchApplicationInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "baseUpdatedAt") {
            if (val.is_string()) {
                out.baseUpdatedAt = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editingInstance") {
            if (val.is_string()) {
                out.editingInstance = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "mutationId") {
            if (val.is_string()) {
                out.mutationId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationUpdateInput(const ApplicationUpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchApplicationInputDocument(*value.document);
    }
    if (!value.omittedFields_.test(ApplicationUpdateInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.baseUpdatedAt.has_value()) {
        obj["baseUpdatedAt"] = nlohmann::json(*value.baseUpdatedAt);
    }
    if (value.editingInstance.has_value()) {
        obj["editingInstance"] = nlohmann::json(*value.editingInstance);
    }
    if (value.mutationId.has_value()) {
        obj["mutationId"] = nlohmann::json(*value.mutationId);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationUpdateInput& value) { return toJson_ApplicationUpdateInput(value); }

ApplicationUpdateOutput fromJson_ApplicationUpdateOutput(const nlohmann::json& obj) {
    ApplicationUpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_description);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ApplicationDocument(val);
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ApplicationUpdateOutput::kOmitted_updatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "replayed") {
            if (val.is_boolean()) {
                out.replayed = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ApplicationUpdateOutput(const ApplicationUpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_document)) {
        obj["document"] = toJson_ApplicationDocument(value.document);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ApplicationUpdateOutput::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const ApplicationUpdateOutput& value) { return toJson_ApplicationUpdateOutput(value); }

}  // namespace nodetool::protocol::application
