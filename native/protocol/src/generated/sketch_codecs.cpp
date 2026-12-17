// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (sketch)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/sketch_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::sketch {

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

std::string_view toJsonString(SketchDocumentLikeHistoryItemGuidesItemOrientation value) noexcept {
    switch (value) {
    case SketchDocumentLikeHistoryItemGuidesItemOrientation::Horizontal: return "horizontal";
    case SketchDocumentLikeHistoryItemGuidesItemOrientation::Vertical: return "vertical";
    }
    return "";
}

std::optional<SketchDocumentLikeHistoryItemGuidesItemOrientation> fromJsonString_SketchDocumentLikeHistoryItemGuidesItemOrientation(std::string_view value) noexcept {
    if (value == "horizontal") return SketchDocumentLikeHistoryItemGuidesItemOrientation::Horizontal;
    if (value == "vertical") return SketchDocumentLikeHistoryItemGuidesItemOrientation::Vertical;
    return std::nullopt;
}

std::string_view toJsonString(SketchDocumentLikeHistoryItemRestoreMode value) noexcept {
    switch (value) {
    case SketchDocumentLikeHistoryItemRestoreMode::Full: return "full";
    case SketchDocumentLikeHistoryItemRestoreMode::StructureOnly: return "structure-only";
    }
    return "";
}

std::optional<SketchDocumentLikeHistoryItemRestoreMode> fromJsonString_SketchDocumentLikeHistoryItemRestoreMode(std::string_view value) noexcept {
    if (value == "full") return SketchDocumentLikeHistoryItemRestoreMode::Full;
    if (value == "structure-only") return SketchDocumentLikeHistoryItemRestoreMode::StructureOnly;
    return std::nullopt;
}

std::string_view toJsonString(SketchSetupStage value) noexcept {
    switch (value) {
    case SketchSetupStage::Idea: return "idea";
    case SketchSetupStage::UseCase: return "useCase";
    case SketchSetupStage::Review: return "review";
    case SketchSetupStage::Look: return "look";
    case SketchSetupStage::Done: return "done";
    }
    return "";
}

std::optional<SketchSetupStage> fromJsonString_SketchSetupStage(std::string_view value) noexcept {
    if (value == "idea") return SketchSetupStage::Idea;
    if (value == "useCase") return SketchSetupStage::UseCase;
    if (value == "review") return SketchSetupStage::Review;
    if (value == "look") return SketchSetupStage::Look;
    if (value == "done") return SketchSetupStage::Done;
    return std::nullopt;
}

std::string_view toJsonString(LayerBindingKind value) noexcept {
    switch (value) {
    case LayerBindingKind::Workflow: return "workflow";
    case LayerBindingKind::TextToImage: return "text-to-image";
    case LayerBindingKind::ImageToImage: return "image-to-image";
    case LayerBindingKind::Inpaint: return "inpaint";
    }
    return "";
}

std::optional<LayerBindingKind> fromJsonString_LayerBindingKind(std::string_view value) noexcept {
    if (value == "workflow") return LayerBindingKind::Workflow;
    if (value == "text-to-image") return LayerBindingKind::TextToImage;
    if (value == "image-to-image") return LayerBindingKind::ImageToImage;
    if (value == "inpaint") return LayerBindingKind::Inpaint;
    return std::nullopt;
}

std::string_view toJsonString(CreateLayerResponseStatus value) noexcept {
    switch (value) {
    case CreateLayerResponseStatus::Draft: return "draft";
    case CreateLayerResponseStatus::Queued: return "queued";
    case CreateLayerResponseStatus::Generating: return "generating";
    case CreateLayerResponseStatus::Generated: return "generated";
    case CreateLayerResponseStatus::Stale: return "stale";
    case CreateLayerResponseStatus::Failed: return "failed";
    case CreateLayerResponseStatus::Locked: return "locked";
    case CreateLayerResponseStatus::Missing: return "missing";
    }
    return "";
}

std::optional<CreateLayerResponseStatus> fromJsonString_CreateLayerResponseStatus(std::string_view value) noexcept {
    if (value == "draft") return CreateLayerResponseStatus::Draft;
    if (value == "queued") return CreateLayerResponseStatus::Queued;
    if (value == "generating") return CreateLayerResponseStatus::Generating;
    if (value == "generated") return CreateLayerResponseStatus::Generated;
    if (value == "stale") return CreateLayerResponseStatus::Stale;
    if (value == "failed") return CreateLayerResponseStatus::Failed;
    if (value == "locked") return CreateLayerResponseStatus::Locked;
    if (value == "missing") return CreateLayerResponseStatus::Missing;
    return std::nullopt;
}

std::string_view toJsonString(LayerVersionStatus value) noexcept {
    switch (value) {
    case LayerVersionStatus::Success: return "success";
    case LayerVersionStatus::Failed: return "failed";
    case LayerVersionStatus::Cancelled: return "cancelled";
    }
    return "";
}

std::optional<LayerVersionStatus> fromJsonString_LayerVersionStatus(std::string_view value) noexcept {
    if (value == "success") return LayerVersionStatus::Success;
    if (value == "failed") return LayerVersionStatus::Failed;
    if (value == "cancelled") return LayerVersionStatus::Cancelled;
    return std::nullopt;
}

SketchDocumentLikeCanvas fromJson_SketchDocumentLikeCanvas(const nlohmann::json& obj) {
    SketchDocumentLikeCanvas out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeCanvas::kOmitted_width);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeCanvas::kOmitted_height);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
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

nlohmann::json toJson_SketchDocumentLikeCanvas(const SketchDocumentLikeCanvas& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeCanvas::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeCanvas::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeCanvas& value) { return toJson_SketchDocumentLikeCanvas(value); }

SketchDocumentLikeViewportPan fromJson_SketchDocumentLikeViewportPan(const nlohmann::json& obj) {
    SketchDocumentLikeViewportPan out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeViewportPan::kOmitted_x);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeViewportPan::kOmitted_y);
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

nlohmann::json toJson_SketchDocumentLikeViewportPan(const SketchDocumentLikeViewportPan& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeViewportPan::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeViewportPan::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeViewportPan& value) { return toJson_SketchDocumentLikeViewportPan(value); }

SketchDocumentLikeViewport fromJson_SketchDocumentLikeViewport(const nlohmann::json& obj) {
    SketchDocumentLikeViewport out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeViewport::kOmitted_zoom);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "pan") {
            if (val.is_object()) {
                out.pan = fromJson_SketchDocumentLikeViewportPan(val);
                out.omittedFields_.reset(SketchDocumentLikeViewport::kOmitted_pan);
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

nlohmann::json toJson_SketchDocumentLikeViewport(const SketchDocumentLikeViewport& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeViewport::kOmitted_zoom)) {
        obj["zoom"] = nlohmann::json(value.zoom);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeViewport::kOmitted_pan)) {
        obj["pan"] = toJson_SketchDocumentLikeViewportPan(value.pan);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeViewport& value) { return toJson_SketchDocumentLikeViewport(value); }

SketchDocumentLikeHistoryItemDocumentCanvas fromJson_SketchDocumentLikeHistoryItemDocumentCanvas(const nlohmann::json& obj) {
    SketchDocumentLikeHistoryItemDocumentCanvas out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItemDocumentCanvas::kOmitted_width);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItemDocumentCanvas::kOmitted_height);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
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

nlohmann::json toJson_SketchDocumentLikeHistoryItemDocumentCanvas(const SketchDocumentLikeHistoryItemDocumentCanvas& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItemDocumentCanvas::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItemDocumentCanvas::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeHistoryItemDocumentCanvas& value) { return toJson_SketchDocumentLikeHistoryItemDocumentCanvas(value); }

SketchDocumentLikeHistoryItemGuidesItem fromJson_SketchDocumentLikeHistoryItemGuidesItem(const nlohmann::json& obj) {
    SketchDocumentLikeHistoryItemGuidesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "orientation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchDocumentLikeHistoryItemGuidesItemOrientation(val.get_ref<const std::string&>())) {
                    out.orientation = *parsed;
                    out.omittedFields_.reset(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_orientation);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "position") {
            if (val.is_number()) {
                out.position = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_position);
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

nlohmann::json toJson_SketchDocumentLikeHistoryItemGuidesItem(const SketchDocumentLikeHistoryItemGuidesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_orientation)) {
        obj["orientation"] = nlohmann::json(std::string(toJsonString(value.orientation)));
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItemGuidesItem::kOmitted_position)) {
        obj["position"] = nlohmann::json(value.position);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeHistoryItemGuidesItem& value) { return toJson_SketchDocumentLikeHistoryItemGuidesItem(value); }

SketchDocumentLikeHistoryItem fromJson_SketchDocumentLikeHistoryItem(const nlohmann::json& obj) {
    SketchDocumentLikeHistoryItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "changedLayerIds") {
            if (val.is_array()) {
                out.changedLayerIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "layerSnapshots") {
            if (val.is_object()) {
                out.layerSnapshots = [&]() { std::map<std::string, std::optional<std::string>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.is_null() ? std::nullopt : std::optional<std::string>(mv.get<std::string>())); } return m; }();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_layerSnapshots);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "layerStructure") {
            if (val.is_array()) {
                out.layerStructure = [&]() { std::vector<std::map<std::string, OpaqueJson>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back([&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : el.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()); } return v; }();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_layerStructure);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "documentCanvas") {
            if (val.is_object()) {
                out.documentCanvas = fromJson_SketchDocumentLikeHistoryItemDocumentCanvas(val);
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_documentCanvas);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "activeLayerId") {
            if (val.is_string()) {
                out.activeLayerId = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_activeLayerId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "maskLayerId") {
            if (val.is_null()) {
                out.maskLayerId = std::nullopt;
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_maskLayerId);
            } else {
                if (val.is_string()) {
                    out.maskLayerId = val.get<std::string>();
                    out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_maskLayerId);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "selection") {
            out.selection = fromJson_OpaqueJson(val);
        }
        else if (key == "guides") {
            if (val.is_array()) {
                out.guides = [&]() { std::vector<SketchDocumentLikeHistoryItemGuidesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_SketchDocumentLikeHistoryItemGuidesItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "restoreMode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchDocumentLikeHistoryItemRestoreMode(val.get_ref<const std::string&>())) {
                    out.restoreMode = *parsed;
                    out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_restoreMode);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_action);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timing") {
            if (val.is_string()) {
                out.timing = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timestamp") {
            if (val.is_number()) {
                out.timestamp = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLikeHistoryItem::kOmitted_timestamp);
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

nlohmann::json toJson_SketchDocumentLikeHistoryItem(const SketchDocumentLikeHistoryItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.changedLayerIds.has_value()) {
        obj["changedLayerIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.changedLayerIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_layerSnapshots)) {
        obj["layerSnapshots"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.layerSnapshots)) { o[mk] = [&]() { const auto& opt = (mv); return opt.has_value() ? nlohmann::json(*opt) : nlohmann::json(nullptr); }(); } return o; }();
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_layerStructure)) {
        obj["layerStructure"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layerStructure)) { a.push_back([&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (el)) { o[mk] = toJson(mv); } return o; }()); } return a; }();
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_documentCanvas)) {
        obj["documentCanvas"] = toJson_SketchDocumentLikeHistoryItemDocumentCanvas(value.documentCanvas);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_activeLayerId)) {
        obj["activeLayerId"] = nlohmann::json(value.activeLayerId);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_maskLayerId)) {
        if (value.maskLayerId.has_value()) {
            obj["maskLayerId"] = nlohmann::json(*value.maskLayerId);
        } else {
            obj["maskLayerId"] = nullptr;
        }
    }
    if (value.selection.has_value()) {
        obj["selection"] = toJson(*value.selection);
    }
    if (value.guides.has_value()) {
        obj["guides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.guides)) { a.push_back(toJson_SketchDocumentLikeHistoryItemGuidesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_restoreMode)) {
        obj["restoreMode"] = nlohmann::json(std::string(toJsonString(value.restoreMode)));
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    if (value.timing.has_value()) {
        obj["timing"] = nlohmann::json(*value.timing);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeHistoryItem::kOmitted_timestamp)) {
        obj["timestamp"] = nlohmann::json(value.timestamp);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeHistoryItem& value) { return toJson_SketchDocumentLikeHistoryItem(value); }

SketchDocumentLikeMetadata fromJson_SketchDocumentLikeMetadata(const nlohmann::json& obj) {
    SketchDocumentLikeMetadata out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLikeMetadata::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLikeMetadata::kOmitted_updatedAt);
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

nlohmann::json toJson_SketchDocumentLikeMetadata(const SketchDocumentLikeMetadata& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeMetadata::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(SketchDocumentLikeMetadata::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLikeMetadata& value) { return toJson_SketchDocumentLikeMetadata(value); }

SketchRefinedBrief fromJson_SketchRefinedBrief(const nlohmann::json& obj) {
    SketchRefinedBrief out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "subject") {
            if (val.is_string()) {
                out.subject = val.get<std::string>();
                out.omittedFields_.reset(SketchRefinedBrief::kOmitted_subject);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "composition") {
            if (val.is_string()) {
                out.composition = val.get<std::string>();
                out.omittedFields_.reset(SketchRefinedBrief::kOmitted_composition);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lighting") {
            if (val.is_string()) {
                out.lighting = val.get<std::string>();
                out.omittedFields_.reset(SketchRefinedBrief::kOmitted_lighting);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "style_words") {
            if (val.is_string()) {
                out.style_words = val.get<std::string>();
                out.omittedFields_.reset(SketchRefinedBrief::kOmitted_style_words);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "negative") {
            if (val.is_string()) {
                out.negative = val.get<std::string>();
                out.omittedFields_.reset(SketchRefinedBrief::kOmitted_negative);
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

nlohmann::json toJson_SketchRefinedBrief(const SketchRefinedBrief& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchRefinedBrief::kOmitted_subject)) {
        obj["subject"] = nlohmann::json(value.subject);
    }
    if (!value.omittedFields_.test(SketchRefinedBrief::kOmitted_composition)) {
        obj["composition"] = nlohmann::json(value.composition);
    }
    if (!value.omittedFields_.test(SketchRefinedBrief::kOmitted_lighting)) {
        obj["lighting"] = nlohmann::json(value.lighting);
    }
    if (!value.omittedFields_.test(SketchRefinedBrief::kOmitted_style_words)) {
        obj["style_words"] = nlohmann::json(value.style_words);
    }
    if (!value.omittedFields_.test(SketchRefinedBrief::kOmitted_negative)) {
        obj["negative"] = nlohmann::json(value.negative);
    }
    return obj;
}

nlohmann::json toJson(const SketchRefinedBrief& value) { return toJson_SketchRefinedBrief(value); }

SketchSetup fromJson_SketchSetup(const nlohmann::json& obj) {
    SketchSetup out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "stage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchSetupStage(val.get_ref<const std::string&>())) {
                    out.stage = *parsed;
                    out.omittedFields_.reset(SketchSetup::kOmitted_stage);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(SketchSetup::kOmitted_brief);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "use_case") {
            if (val.is_string()) {
                out.use_case = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "refined") {
            if (val.is_object()) {
                out.refined = fromJson_SketchRefinedBrief(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variations") {
            if (val.is_number()) {
                out.variations = detail::toInt64(val);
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

nlohmann::json toJson_SketchSetup(const SketchSetup& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchSetup::kOmitted_stage)) {
        obj["stage"] = nlohmann::json(std::string(toJsonString(value.stage)));
    }
    if (!value.omittedFields_.test(SketchSetup::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (value.use_case.has_value()) {
        obj["use_case"] = nlohmann::json(*value.use_case);
    }
    if (value.refined.has_value()) {
        obj["refined"] = toJson_SketchRefinedBrief(*value.refined);
    }
    if (value.variations.has_value()) {
        obj["variations"] = nlohmann::json(*value.variations);
    }
    return obj;
}

nlohmann::json toJson(const SketchSetup& value) { return toJson_SketchSetup(value); }

SketchDocumentLike fromJson_SketchDocumentLike(const nlohmann::json& obj) {
    SketchDocumentLike out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "version") {
            if (val.is_number()) {
                out.version = val.get<double>();
                out.omittedFields_.reset(SketchDocumentLike::kOmitted_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "canvas") {
            if (val.is_object()) {
                out.canvas = fromJson_SketchDocumentLikeCanvas(val);
                out.omittedFields_.reset(SketchDocumentLike::kOmitted_canvas);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "layers") {
            if (val.is_array()) {
                out.layers = [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }();
                out.omittedFields_.reset(SketchDocumentLike::kOmitted_layers);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "activeLayerId") {
            if (val.is_string()) {
                out.activeLayerId = val.get<std::string>();
                out.omittedFields_.reset(SketchDocumentLike::kOmitted_activeLayerId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "maskLayerId") {
            if (val.is_null()) {
                out.maskLayerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.maskLayerId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "toolSettings") {
            if (val.is_object()) {
                out.toolSettings = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "activeTool") {
            if (val.is_string()) {
                out.activeTool = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "viewport") {
            if (val.is_object()) {
                out.viewport = fromJson_SketchDocumentLikeViewport(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "history") {
            if (val.is_array()) {
                out.history = [&]() { std::vector<SketchDocumentLikeHistoryItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_SketchDocumentLikeHistoryItem(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "historyIndex") {
            if (val.is_number()) {
                out.historyIndex = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "metadata") {
            if (val.is_object()) {
                out.metadata = fromJson_SketchDocumentLikeMetadata(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "setup") {
            if (val.is_object()) {
                out.setup = fromJson_SketchSetup(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "guides") {
            if (val.is_array()) {
                out.guides = [&]() { std::vector<SketchDocumentLikeHistoryItemGuidesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_SketchDocumentLikeHistoryItemGuidesItem(el)); } return v; }();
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

nlohmann::json toJson_SketchDocumentLike(const SketchDocumentLike& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(SketchDocumentLike::kOmitted_version)) {
        obj["version"] = nlohmann::json(value.version);
    }
    if (!value.omittedFields_.test(SketchDocumentLike::kOmitted_canvas)) {
        obj["canvas"] = toJson_SketchDocumentLikeCanvas(value.canvas);
    }
    if (!value.omittedFields_.test(SketchDocumentLike::kOmitted_layers)) {
        obj["layers"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layers)) { a.push_back(toJson(el)); } return a; }();
    }
    if (!value.omittedFields_.test(SketchDocumentLike::kOmitted_activeLayerId)) {
        obj["activeLayerId"] = nlohmann::json(value.activeLayerId);
    }
    if (value.maskLayerId.has_value()) {
        if (value.maskLayerId->value.has_value()) {
            obj["maskLayerId"] = nlohmann::json(*value.maskLayerId->value);
        } else {
            obj["maskLayerId"] = nullptr;
        }
    }
    if (value.toolSettings.has_value()) {
        obj["toolSettings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.toolSettings)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.activeTool.has_value()) {
        obj["activeTool"] = nlohmann::json(*value.activeTool);
    }
    if (value.viewport.has_value()) {
        obj["viewport"] = toJson_SketchDocumentLikeViewport(*value.viewport);
    }
    if (value.history.has_value()) {
        obj["history"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.history)) { a.push_back(toJson_SketchDocumentLikeHistoryItem(el)); } return a; }();
    }
    if (value.historyIndex.has_value()) {
        obj["historyIndex"] = nlohmann::json(*value.historyIndex);
    }
    if (value.metadata.has_value()) {
        obj["metadata"] = toJson_SketchDocumentLikeMetadata(*value.metadata);
    }
    if (value.setup.has_value()) {
        obj["setup"] = toJson_SketchSetup(*value.setup);
    }
    if (value.guides.has_value()) {
        obj["guides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.guides)) { a.push_back(toJson_SketchDocumentLikeHistoryItemGuidesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const SketchDocumentLike& value) { return toJson_SketchDocumentLike(value); }

LayerVersion fromJson_LayerVersion(const nlohmann::json& obj) {
    LayerVersion out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "jobId") {
            if (val.is_string()) {
                out.jobId = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_jobId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_assetId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowUpdatedAt") {
            if (val.is_string()) {
                out.workflowUpdatedAt = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_workflowUpdatedAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dependencyHash") {
            if (val.is_string()) {
                out.dependencyHash = val.get<std::string>();
                out.omittedFields_.reset(LayerVersion::kOmitted_dependencyHash);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "paramOverridesSnapshot") {
            if (val.is_object()) {
                out.paramOverridesSnapshot = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(LayerVersion::kOmitted_paramOverridesSnapshot);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "costCredits") {
            if (val.is_number()) {
                out.costCredits = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_LayerVersionStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(LayerVersion::kOmitted_status);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "favorite") {
            if (val.is_boolean()) {
                out.favorite = val.get<bool>();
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

nlohmann::json toJson_LayerVersion(const LayerVersion& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_jobId)) {
        obj["jobId"] = nlohmann::json(value.jobId);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_workflowUpdatedAt)) {
        obj["workflowUpdatedAt"] = nlohmann::json(value.workflowUpdatedAt);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_dependencyHash)) {
        obj["dependencyHash"] = nlohmann::json(value.dependencyHash);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_paramOverridesSnapshot)) {
        obj["paramOverridesSnapshot"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.paramOverridesSnapshot)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.costCredits.has_value()) {
        obj["costCredits"] = nlohmann::json(*value.costCredits);
    }
    if (value.durationMs.has_value()) {
        obj["durationMs"] = nlohmann::json(*value.durationMs);
    }
    if (!value.omittedFields_.test(LayerVersion::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (value.favorite.has_value()) {
        obj["favorite"] = nlohmann::json(*value.favorite);
    }
    return obj;
}

nlohmann::json toJson(const LayerVersion& value) { return toJson_LayerVersion(value); }

CreateLayerResponse fromJson_CreateLayerResponse(const nlohmann::json& obj) {
    CreateLayerResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "layerId") {
            if (val.is_string()) {
                out.layerId = val.get<std::string>();
                out.omittedFields_.reset(CreateLayerResponse::kOmitted_layerId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_LayerBindingKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "selectedOutputNodeId") {
            if (val.is_string()) {
                out.selectedOutputNodeId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "paramOverrides") {
            if (val.is_object()) {
                out.paramOverrides = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceLayerId") {
            if (val.is_null()) {
                out.sourceLayerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.sourceLayerId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "sourceAssetId") {
            if (val.is_null()) {
                out.sourceAssetId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.sourceAssetId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "maskAssetId") {
            if (val.is_null()) {
                out.maskAssetId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.maskAssetId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                out.aspectRatio = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "resolution") {
            if (val.is_string()) {
                out.resolution = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "strength") {
            if (val.is_number()) {
                out.strength = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "numInferenceSteps") {
            if (val.is_number()) {
                out.numInferenceSteps = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "seed") {
            if (val.is_number()) {
                out.seed = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dependencyHash") {
            if (val.is_string()) {
                out.dependencyHash = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "lastGeneratedHash") {
            if (val.is_string()) {
                out.lastGeneratedHash = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "currentAssetId") {
            if (val.is_string()) {
                out.currentAssetId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_CreateLayerResponseStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(CreateLayerResponse::kOmitted_status);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "versions") {
            if (val.is_array()) {
                out.versions = [&]() { std::vector<LayerVersion> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_LayerVersion(el)); } return v; }();
                out.omittedFields_.reset(CreateLayerResponse::kOmitted_versions);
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

nlohmann::json toJson_CreateLayerResponse(const CreateLayerResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(CreateLayerResponse::kOmitted_layerId)) {
        obj["layerId"] = nlohmann::json(value.layerId);
    }
    if (value.kind.has_value()) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(*value.kind)));
    }
    if (value.workflowId.has_value()) {
        obj["workflowId"] = nlohmann::json(*value.workflowId);
    }
    if (value.selectedOutputNodeId.has_value()) {
        obj["selectedOutputNodeId"] = nlohmann::json(*value.selectedOutputNodeId);
    }
    if (value.paramOverrides.has_value()) {
        obj["paramOverrides"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.paramOverrides)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.prompt.has_value()) {
        obj["prompt"] = nlohmann::json(*value.prompt);
    }
    if (value.provider.has_value()) {
        obj["provider"] = nlohmann::json(*value.provider);
    }
    if (value.model.has_value()) {
        obj["model"] = nlohmann::json(*value.model);
    }
    if (value.sourceLayerId.has_value()) {
        if (value.sourceLayerId->value.has_value()) {
            obj["sourceLayerId"] = nlohmann::json(*value.sourceLayerId->value);
        } else {
            obj["sourceLayerId"] = nullptr;
        }
    }
    if (value.sourceAssetId.has_value()) {
        if (value.sourceAssetId->value.has_value()) {
            obj["sourceAssetId"] = nlohmann::json(*value.sourceAssetId->value);
        } else {
            obj["sourceAssetId"] = nullptr;
        }
    }
    if (value.maskAssetId.has_value()) {
        if (value.maskAssetId->value.has_value()) {
            obj["maskAssetId"] = nlohmann::json(*value.maskAssetId->value);
        } else {
            obj["maskAssetId"] = nullptr;
        }
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.aspectRatio.has_value()) {
        obj["aspectRatio"] = nlohmann::json(*value.aspectRatio);
    }
    if (value.resolution.has_value()) {
        obj["resolution"] = nlohmann::json(*value.resolution);
    }
    if (value.strength.has_value()) {
        obj["strength"] = nlohmann::json(*value.strength);
    }
    if (value.numInferenceSteps.has_value()) {
        obj["numInferenceSteps"] = nlohmann::json(*value.numInferenceSteps);
    }
    if (value.seed.has_value()) {
        obj["seed"] = nlohmann::json(*value.seed);
    }
    if (value.dependencyHash.has_value()) {
        obj["dependencyHash"] = nlohmann::json(*value.dependencyHash);
    }
    if (value.lastGeneratedHash.has_value()) {
        obj["lastGeneratedHash"] = nlohmann::json(*value.lastGeneratedHash);
    }
    if (value.currentAssetId.has_value()) {
        obj["currentAssetId"] = nlohmann::json(*value.currentAssetId);
    }
    if (!value.omittedFields_.test(CreateLayerResponse::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (!value.omittedFields_.test(CreateLayerResponse::kOmitted_versions)) {
        obj["versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.versions)) { a.push_back(toJson_LayerVersion(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const CreateLayerResponse& value) { return toJson_CreateLayerResponse(value); }

ImageDocumentData fromJson_ImageDocumentData(const nlohmann::json& obj) {
    ImageDocumentData out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sketch") {
            if (val.is_object()) {
                out.sketch = fromJson_SketchDocumentLike(val);
                out.omittedFields_.reset(ImageDocumentData::kOmitted_sketch);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "layerBindings") {
            if (val.is_array()) {
                out.layerBindings = [&]() { std::vector<CreateLayerResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_CreateLayerResponse(el)); } return v; }();
                out.omittedFields_.reset(ImageDocumentData::kOmitted_layerBindings);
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

nlohmann::json toJson_ImageDocumentData(const ImageDocumentData& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ImageDocumentData::kOmitted_sketch)) {
        obj["sketch"] = toJson_SketchDocumentLike(value.sketch);
    }
    if (!value.omittedFields_.test(ImageDocumentData::kOmitted_layerBindings)) {
        obj["layerBindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layerBindings)) { a.push_back(toJson_CreateLayerResponse(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const ImageDocumentData& value) { return toJson_ImageDocumentData(value); }

ImageDocumentResponse fromJson_ImageDocumentResponse(const nlohmann::json& obj) {
    ImageDocumentResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_width);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_height);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_backgroundColor);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ImageDocumentData(val);
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_document);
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
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentResponse::kOmitted_updatedAt);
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

nlohmann::json toJson_ImageDocumentResponse(const ImageDocumentResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (value.workflowId.has_value()) {
        obj["workflowId"] = nlohmann::json(*value.workflowId);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_backgroundColor)) {
        obj["backgroundColor"] = nlohmann::json(value.backgroundColor);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_document)) {
        obj["document"] = toJson_ImageDocumentData(value.document);
    }
    if (value.thumbnailAssetId.has_value()) {
        obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ImageDocumentResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ImageDocumentResponse& value) { return toJson_ImageDocumentResponse(value); }

ImageDocumentListItem fromJson_ImageDocumentListItem(const nlohmann::json& obj) {
    ImageDocumentListItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentListItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentListItem::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentListItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentListItem::kOmitted_updatedAt);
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

nlohmann::json toJson_ImageDocumentListItem(const ImageDocumentListItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ImageDocumentListItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ImageDocumentListItem::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(ImageDocumentListItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ImageDocumentListItem::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ImageDocumentListItem& value) { return toJson_ImageDocumentListItem(value); }

PatchImageDocumentInputDocumentSketchCanvas fromJson_PatchImageDocumentInputDocumentSketchCanvas(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchCanvas out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchCanvas::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchCanvas::kOmitted_height);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchCanvas(const PatchImageDocumentInputDocumentSketchCanvas& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchCanvas::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchCanvas::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchCanvas& value) { return toJson_PatchImageDocumentInputDocumentSketchCanvas(value); }

PatchImageDocumentInputDocumentSketchViewportPan fromJson_PatchImageDocumentInputDocumentSketchViewportPan(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchViewportPan out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchViewportPan::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchViewportPan::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchViewportPan(const PatchImageDocumentInputDocumentSketchViewportPan& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchViewportPan::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchViewportPan::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchViewportPan& value) { return toJson_PatchImageDocumentInputDocumentSketchViewportPan(value); }

PatchImageDocumentInputDocumentSketchViewport fromJson_PatchImageDocumentInputDocumentSketchViewport(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchViewport out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchViewport::kOmitted_zoom);
            }
        }
        else if (key == "pan") {
            if (val.is_object()) {
                out.pan = fromJson_PatchImageDocumentInputDocumentSketchViewportPan(val);
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchViewport::kOmitted_pan);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchViewport(const PatchImageDocumentInputDocumentSketchViewport& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchViewport::kOmitted_zoom)) {
        obj["zoom"] = nlohmann::json(value.zoom);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchViewport::kOmitted_pan)) {
        obj["pan"] = toJson_PatchImageDocumentInputDocumentSketchViewportPan(value.pan);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchViewport& value) { return toJson_PatchImageDocumentInputDocumentSketchViewport(value); }

PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas fromJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas::kOmitted_height);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(const PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas& value) { return toJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(value); }

PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem fromJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_id);
            }
        }
        else if (key == "orientation") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchDocumentLikeHistoryItemGuidesItemOrientation(val.get_ref<const std::string&>())) {
                    out.orientation = *parsed;
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_orientation);
                }
            }
        }
        else if (key == "position") {
            if (val.is_number()) {
                out.position = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_position);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(const PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_orientation)) {
        obj["orientation"] = nlohmann::json(std::string(toJsonString(value.orientation)));
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem::kOmitted_position)) {
        obj["position"] = nlohmann::json(value.position);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem& value) { return toJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(value); }

PatchImageDocumentInputDocumentSketchHistoryItem fromJson_PatchImageDocumentInputDocumentSketchHistoryItem(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchHistoryItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "changedLayerIds") {
            if (val.is_array()) {
                out.changedLayerIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
        else if (key == "layerSnapshots") {
            if (val.is_object()) {
                out.layerSnapshots = [&]() { std::map<std::string, std::optional<std::string>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.is_null() ? std::nullopt : std::optional<std::string>(mv.get<std::string>())); } return m; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_layerSnapshots);
            }
        }
        else if (key == "layerStructure") {
            if (val.is_array()) {
                out.layerStructure = [&]() { std::vector<std::map<std::string, OpaqueJson>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back([&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : el.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()); } return v; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_layerStructure);
            }
        }
        else if (key == "documentCanvas") {
            if (val.is_object()) {
                out.documentCanvas = fromJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(val);
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_documentCanvas);
            }
        }
        else if (key == "activeLayerId") {
            if (val.is_string()) {
                out.activeLayerId = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_activeLayerId);
            }
        }
        else if (key == "maskLayerId") {
            if (val.is_null()) {
                out.maskLayerId = std::nullopt;
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_maskLayerId);
            } else {
                if (val.is_string()) {
                    out.maskLayerId = val.get<std::string>();
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_maskLayerId);
                }
            }
        }
        else if (key == "selection") {
            out.selection = fromJson_OpaqueJson(val);
        }
        else if (key == "guides") {
            if (val.is_array()) {
                out.guides = [&]() { std::vector<PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(el)); } return v; }();
            }
        }
        else if (key == "restoreMode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchDocumentLikeHistoryItemRestoreMode(val.get_ref<const std::string&>())) {
                    out.restoreMode = *parsed;
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_restoreMode);
                }
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_action);
            }
        }
        else if (key == "timing") {
            if (val.is_string()) {
                out.timing = val.get<std::string>();
            }
        }
        else if (key == "timestamp") {
            if (val.is_number()) {
                out.timestamp = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_timestamp);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchHistoryItem(const PatchImageDocumentInputDocumentSketchHistoryItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.changedLayerIds.has_value()) {
        obj["changedLayerIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.changedLayerIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_layerSnapshots)) {
        obj["layerSnapshots"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.layerSnapshots)) { o[mk] = [&]() { const auto& opt = (mv); return opt.has_value() ? nlohmann::json(*opt) : nlohmann::json(nullptr); }(); } return o; }();
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_layerStructure)) {
        obj["layerStructure"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layerStructure)) { a.push_back([&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (el)) { o[mk] = toJson(mv); } return o; }()); } return a; }();
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_documentCanvas)) {
        obj["documentCanvas"] = toJson_PatchImageDocumentInputDocumentSketchHistoryItemDocumentCanvas(value.documentCanvas);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_activeLayerId)) {
        obj["activeLayerId"] = nlohmann::json(value.activeLayerId);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_maskLayerId)) {
        if (value.maskLayerId.has_value()) {
            obj["maskLayerId"] = nlohmann::json(*value.maskLayerId);
        } else {
            obj["maskLayerId"] = nullptr;
        }
    }
    if (value.selection.has_value()) {
        obj["selection"] = toJson(*value.selection);
    }
    if (value.guides.has_value()) {
        obj["guides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.guides)) { a.push_back(toJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_restoreMode)) {
        obj["restoreMode"] = nlohmann::json(std::string(toJsonString(value.restoreMode)));
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    if (value.timing.has_value()) {
        obj["timing"] = nlohmann::json(*value.timing);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchHistoryItem::kOmitted_timestamp)) {
        obj["timestamp"] = nlohmann::json(value.timestamp);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchHistoryItem& value) { return toJson_PatchImageDocumentInputDocumentSketchHistoryItem(value); }

PatchImageDocumentInputDocumentSketchMetadata fromJson_PatchImageDocumentInputDocumentSketchMetadata(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchMetadata out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchMetadata::kOmitted_createdAt);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchMetadata::kOmitted_updatedAt);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchMetadata(const PatchImageDocumentInputDocumentSketchMetadata& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchMetadata::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchMetadata::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchMetadata& value) { return toJson_PatchImageDocumentInputDocumentSketchMetadata(value); }

PatchImageDocumentInputDocumentSketchSetupRefined fromJson_PatchImageDocumentInputDocumentSketchSetupRefined(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchSetupRefined out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "subject") {
            if (val.is_string()) {
                out.subject = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_subject);
            }
        }
        else if (key == "composition") {
            if (val.is_string()) {
                out.composition = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_composition);
            }
        }
        else if (key == "lighting") {
            if (val.is_string()) {
                out.lighting = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_lighting);
            }
        }
        else if (key == "style_words") {
            if (val.is_string()) {
                out.style_words = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_style_words);
            }
        }
        else if (key == "negative") {
            if (val.is_string()) {
                out.negative = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_negative);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchSetupRefined(const PatchImageDocumentInputDocumentSketchSetupRefined& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_subject)) {
        obj["subject"] = nlohmann::json(value.subject);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_composition)) {
        obj["composition"] = nlohmann::json(value.composition);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_lighting)) {
        obj["lighting"] = nlohmann::json(value.lighting);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_style_words)) {
        obj["style_words"] = nlohmann::json(value.style_words);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetupRefined::kOmitted_negative)) {
        obj["negative"] = nlohmann::json(value.negative);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchSetupRefined& value) { return toJson_PatchImageDocumentInputDocumentSketchSetupRefined(value); }

PatchImageDocumentInputDocumentSketchSetup fromJson_PatchImageDocumentInputDocumentSketchSetup(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketchSetup out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "stage") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_SketchSetupStage(val.get_ref<const std::string&>())) {
                    out.stage = *parsed;
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetup::kOmitted_stage);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "brief") {
            if (val.is_string()) {
                out.brief = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketchSetup::kOmitted_brief);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "use_case") {
            if (val.is_string()) {
                out.use_case = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "refined") {
            if (val.is_object()) {
                out.refined = fromJson_PatchImageDocumentInputDocumentSketchSetupRefined(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "variations") {
            if (val.is_number()) {
                out.variations = detail::toInt64(val);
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

nlohmann::json toJson_PatchImageDocumentInputDocumentSketchSetup(const PatchImageDocumentInputDocumentSketchSetup& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetup::kOmitted_stage)) {
        obj["stage"] = nlohmann::json(std::string(toJsonString(value.stage)));
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketchSetup::kOmitted_brief)) {
        obj["brief"] = nlohmann::json(value.brief);
    }
    if (value.use_case.has_value()) {
        obj["use_case"] = nlohmann::json(*value.use_case);
    }
    if (value.refined.has_value()) {
        obj["refined"] = toJson_PatchImageDocumentInputDocumentSketchSetupRefined(*value.refined);
    }
    if (value.variations.has_value()) {
        obj["variations"] = nlohmann::json(*value.variations);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketchSetup& value) { return toJson_PatchImageDocumentInputDocumentSketchSetup(value); }

PatchImageDocumentInputDocumentSketch fromJson_PatchImageDocumentInputDocumentSketch(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentSketch out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "version") {
            if (val.is_number()) {
                out.version = val.get<double>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketch::kOmitted_version);
            }
        }
        else if (key == "canvas") {
            if (val.is_object()) {
                out.canvas = fromJson_PatchImageDocumentInputDocumentSketchCanvas(val);
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketch::kOmitted_canvas);
            }
        }
        else if (key == "layers") {
            if (val.is_array()) {
                out.layers = [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketch::kOmitted_layers);
            }
        }
        else if (key == "activeLayerId") {
            if (val.is_string()) {
                out.activeLayerId = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentSketch::kOmitted_activeLayerId);
            }
        }
        else if (key == "maskLayerId") {
            if (val.is_null()) {
                out.maskLayerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.maskLayerId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "toolSettings") {
            if (val.is_object()) {
                out.toolSettings = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "activeTool") {
            if (val.is_string()) {
                out.activeTool = val.get<std::string>();
            }
        }
        else if (key == "viewport") {
            if (val.is_object()) {
                out.viewport = fromJson_PatchImageDocumentInputDocumentSketchViewport(val);
            }
        }
        else if (key == "history") {
            if (val.is_array()) {
                out.history = [&]() { std::vector<PatchImageDocumentInputDocumentSketchHistoryItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchImageDocumentInputDocumentSketchHistoryItem(el)); } return v; }();
            }
        }
        else if (key == "historyIndex") {
            if (val.is_number()) {
                out.historyIndex = val.get<double>();
            }
        }
        else if (key == "metadata") {
            if (val.is_object()) {
                out.metadata = fromJson_PatchImageDocumentInputDocumentSketchMetadata(val);
            }
        }
        else if (key == "setup") {
            if (val.is_object()) {
                out.setup = fromJson_PatchImageDocumentInputDocumentSketchSetup(val);
            }
        }
        else if (key == "guides") {
            if (val.is_array()) {
                out.guides = [&]() { std::vector<PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentSketch(const PatchImageDocumentInputDocumentSketch& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketch::kOmitted_version)) {
        obj["version"] = nlohmann::json(value.version);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketch::kOmitted_canvas)) {
        obj["canvas"] = toJson_PatchImageDocumentInputDocumentSketchCanvas(value.canvas);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketch::kOmitted_layers)) {
        obj["layers"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layers)) { a.push_back(toJson(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentSketch::kOmitted_activeLayerId)) {
        obj["activeLayerId"] = nlohmann::json(value.activeLayerId);
    }
    if (value.maskLayerId.has_value()) {
        if (value.maskLayerId->value.has_value()) {
            obj["maskLayerId"] = nlohmann::json(*value.maskLayerId->value);
        } else {
            obj["maskLayerId"] = nullptr;
        }
    }
    if (value.toolSettings.has_value()) {
        obj["toolSettings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.toolSettings)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.activeTool.has_value()) {
        obj["activeTool"] = nlohmann::json(*value.activeTool);
    }
    if (value.viewport.has_value()) {
        obj["viewport"] = toJson_PatchImageDocumentInputDocumentSketchViewport(*value.viewport);
    }
    if (value.history.has_value()) {
        obj["history"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.history)) { a.push_back(toJson_PatchImageDocumentInputDocumentSketchHistoryItem(el)); } return a; }();
    }
    if (value.historyIndex.has_value()) {
        obj["historyIndex"] = nlohmann::json(*value.historyIndex);
    }
    if (value.metadata.has_value()) {
        obj["metadata"] = toJson_PatchImageDocumentInputDocumentSketchMetadata(*value.metadata);
    }
    if (value.setup.has_value()) {
        obj["setup"] = toJson_PatchImageDocumentInputDocumentSketchSetup(*value.setup);
    }
    if (value.guides.has_value()) {
        obj["guides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.guides)) { a.push_back(toJson_PatchImageDocumentInputDocumentSketchHistoryItemGuidesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentSketch& value) { return toJson_PatchImageDocumentInputDocumentSketch(value); }

PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem fromJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_id);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_createdAt);
            }
        }
        else if (key == "jobId") {
            if (val.is_string()) {
                out.jobId = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_jobId);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_assetId);
            }
        }
        else if (key == "workflowUpdatedAt") {
            if (val.is_string()) {
                out.workflowUpdatedAt = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_workflowUpdatedAt);
            }
        }
        else if (key == "dependencyHash") {
            if (val.is_string()) {
                out.dependencyHash = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_dependencyHash);
            }
        }
        else if (key == "paramOverridesSnapshot") {
            if (val.is_object()) {
                out.paramOverridesSnapshot = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_paramOverridesSnapshot);
            }
        }
        else if (key == "costCredits") {
            if (val.is_number()) {
                out.costCredits = val.get<double>();
            }
        }
        else if (key == "durationMs") {
            if (val.is_number()) {
                out.durationMs = val.get<double>();
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_LayerVersionStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_status);
                }
            }
        }
        else if (key == "favorite") {
            if (val.is_boolean()) {
                out.favorite = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(const PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_jobId)) {
        obj["jobId"] = nlohmann::json(value.jobId);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_workflowUpdatedAt)) {
        obj["workflowUpdatedAt"] = nlohmann::json(value.workflowUpdatedAt);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_dependencyHash)) {
        obj["dependencyHash"] = nlohmann::json(value.dependencyHash);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_paramOverridesSnapshot)) {
        obj["paramOverridesSnapshot"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.paramOverridesSnapshot)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.costCredits.has_value()) {
        obj["costCredits"] = nlohmann::json(*value.costCredits);
    }
    if (value.durationMs.has_value()) {
        obj["durationMs"] = nlohmann::json(*value.durationMs);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (value.favorite.has_value()) {
        obj["favorite"] = nlohmann::json(*value.favorite);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem& value) { return toJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(value); }

PatchImageDocumentInputDocumentLayerBindingsItem fromJson_PatchImageDocumentInputDocumentLayerBindingsItem(const nlohmann::json& obj) {
    PatchImageDocumentInputDocumentLayerBindingsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "layerId") {
            if (val.is_string()) {
                out.layerId = val.get<std::string>();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_layerId);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_LayerBindingKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                }
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
            }
        }
        else if (key == "selectedOutputNodeId") {
            if (val.is_string()) {
                out.selectedOutputNodeId = val.get<std::string>();
            }
        }
        else if (key == "paramOverrides") {
            if (val.is_object()) {
                out.paramOverrides = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "prompt") {
            if (val.is_string()) {
                out.prompt = val.get<std::string>();
            }
        }
        else if (key == "provider") {
            if (val.is_string()) {
                out.provider = val.get<std::string>();
            }
        }
        else if (key == "model") {
            if (val.is_string()) {
                out.model = val.get<std::string>();
            }
        }
        else if (key == "sourceLayerId") {
            if (val.is_null()) {
                out.sourceLayerId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.sourceLayerId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "sourceAssetId") {
            if (val.is_null()) {
                out.sourceAssetId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.sourceAssetId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "maskAssetId") {
            if (val.is_null()) {
                out.maskAssetId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.maskAssetId = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            }
        }
        else if (key == "aspectRatio") {
            if (val.is_string()) {
                out.aspectRatio = val.get<std::string>();
            }
        }
        else if (key == "resolution") {
            if (val.is_string()) {
                out.resolution = val.get<std::string>();
            }
        }
        else if (key == "strength") {
            if (val.is_number()) {
                out.strength = val.get<double>();
            }
        }
        else if (key == "numInferenceSteps") {
            if (val.is_number()) {
                out.numInferenceSteps = val.get<double>();
            }
        }
        else if (key == "seed") {
            if (val.is_number()) {
                out.seed = val.get<double>();
            }
        }
        else if (key == "dependencyHash") {
            if (val.is_string()) {
                out.dependencyHash = val.get<std::string>();
            }
        }
        else if (key == "lastGeneratedHash") {
            if (val.is_string()) {
                out.lastGeneratedHash = val.get<std::string>();
            }
        }
        else if (key == "currentAssetId") {
            if (val.is_string()) {
                out.currentAssetId = val.get<std::string>();
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_CreateLayerResponseStatus(val.get_ref<const std::string&>())) {
                    out.status = *parsed;
                    out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_status);
                }
            }
        }
        else if (key == "versions") {
            if (val.is_array()) {
                out.versions = [&]() { std::vector<PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_versions);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocumentLayerBindingsItem(const PatchImageDocumentInputDocumentLayerBindingsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_layerId)) {
        obj["layerId"] = nlohmann::json(value.layerId);
    }
    if (value.kind.has_value()) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(*value.kind)));
    }
    if (value.workflowId.has_value()) {
        obj["workflowId"] = nlohmann::json(*value.workflowId);
    }
    if (value.selectedOutputNodeId.has_value()) {
        obj["selectedOutputNodeId"] = nlohmann::json(*value.selectedOutputNodeId);
    }
    if (value.paramOverrides.has_value()) {
        obj["paramOverrides"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.paramOverrides)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.prompt.has_value()) {
        obj["prompt"] = nlohmann::json(*value.prompt);
    }
    if (value.provider.has_value()) {
        obj["provider"] = nlohmann::json(*value.provider);
    }
    if (value.model.has_value()) {
        obj["model"] = nlohmann::json(*value.model);
    }
    if (value.sourceLayerId.has_value()) {
        if (value.sourceLayerId->value.has_value()) {
            obj["sourceLayerId"] = nlohmann::json(*value.sourceLayerId->value);
        } else {
            obj["sourceLayerId"] = nullptr;
        }
    }
    if (value.sourceAssetId.has_value()) {
        if (value.sourceAssetId->value.has_value()) {
            obj["sourceAssetId"] = nlohmann::json(*value.sourceAssetId->value);
        } else {
            obj["sourceAssetId"] = nullptr;
        }
    }
    if (value.maskAssetId.has_value()) {
        if (value.maskAssetId->value.has_value()) {
            obj["maskAssetId"] = nlohmann::json(*value.maskAssetId->value);
        } else {
            obj["maskAssetId"] = nullptr;
        }
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.aspectRatio.has_value()) {
        obj["aspectRatio"] = nlohmann::json(*value.aspectRatio);
    }
    if (value.resolution.has_value()) {
        obj["resolution"] = nlohmann::json(*value.resolution);
    }
    if (value.strength.has_value()) {
        obj["strength"] = nlohmann::json(*value.strength);
    }
    if (value.numInferenceSteps.has_value()) {
        obj["numInferenceSteps"] = nlohmann::json(*value.numInferenceSteps);
    }
    if (value.seed.has_value()) {
        obj["seed"] = nlohmann::json(*value.seed);
    }
    if (value.dependencyHash.has_value()) {
        obj["dependencyHash"] = nlohmann::json(*value.dependencyHash);
    }
    if (value.lastGeneratedHash.has_value()) {
        obj["lastGeneratedHash"] = nlohmann::json(*value.lastGeneratedHash);
    }
    if (value.currentAssetId.has_value()) {
        obj["currentAssetId"] = nlohmann::json(*value.currentAssetId);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_status)) {
        obj["status"] = nlohmann::json(std::string(toJsonString(value.status)));
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocumentLayerBindingsItem::kOmitted_versions)) {
        obj["versions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.versions)) { a.push_back(toJson_PatchImageDocumentInputDocumentLayerBindingsItemVersionsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocumentLayerBindingsItem& value) { return toJson_PatchImageDocumentInputDocumentLayerBindingsItem(value); }

PatchImageDocumentInputDocument fromJson_PatchImageDocumentInputDocument(const nlohmann::json& obj) {
    PatchImageDocumentInputDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sketch") {
            if (val.is_object()) {
                out.sketch = fromJson_PatchImageDocumentInputDocumentSketch(val);
                out.omittedFields_.reset(PatchImageDocumentInputDocument::kOmitted_sketch);
            }
        }
        else if (key == "layerBindings") {
            if (val.is_array()) {
                out.layerBindings = [&]() { std::vector<PatchImageDocumentInputDocumentLayerBindingsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchImageDocumentInputDocumentLayerBindingsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchImageDocumentInputDocument::kOmitted_layerBindings);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchImageDocumentInputDocument(const PatchImageDocumentInputDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchImageDocumentInputDocument::kOmitted_sketch)) {
        obj["sketch"] = toJson_PatchImageDocumentInputDocumentSketch(value.sketch);
    }
    if (!value.omittedFields_.test(PatchImageDocumentInputDocument::kOmitted_layerBindings)) {
        obj["layerBindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.layerBindings)) { a.push_back(toJson_PatchImageDocumentInputDocumentLayerBindingsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInputDocument& value) { return toJson_PatchImageDocumentInputDocument(value); }

PatchImageDocumentInput fromJson_PatchImageDocumentInput(const nlohmann::json& obj) {
    PatchImageDocumentInput out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchImageDocumentInputDocument(val);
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

nlohmann::json toJson_PatchImageDocumentInput(const PatchImageDocumentInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchImageDocumentInputDocument(*value.document);
    }
    if (value.thumbnailAssetId.has_value()) {
        obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId);
    }
    return obj;
}

nlohmann::json toJson(const PatchImageDocumentInput& value) { return toJson_PatchImageDocumentInput(value); }

ImageDocumentUpdateInput fromJson_ImageDocumentUpdateInput(const nlohmann::json& obj) {
    ImageDocumentUpdateInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchImageDocumentInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "thumbnailAssetId") {
            if (val.is_null()) {
                out.thumbnailAssetId = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.thumbnailAssetId = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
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

nlohmann::json toJson_ImageDocumentUpdateInput(const ImageDocumentUpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.backgroundColor.has_value()) {
        obj["backgroundColor"] = nlohmann::json(*value.backgroundColor);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchImageDocumentInputDocument(*value.document);
    }
    if (value.thumbnailAssetId.has_value()) {
        if (value.thumbnailAssetId->value.has_value()) {
            obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId->value);
        } else {
            obj["thumbnailAssetId"] = nullptr;
        }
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

nlohmann::json toJson(const ImageDocumentUpdateInput& value) { return toJson_ImageDocumentUpdateInput(value); }

ImageDocumentUpdateOutput fromJson_ImageDocumentUpdateOutput(const nlohmann::json& obj) {
    ImageDocumentUpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflowId") {
            if (val.is_string()) {
                out.workflowId = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_width);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_height);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "backgroundColor") {
            if (val.is_string()) {
                out.backgroundColor = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_backgroundColor);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_ImageDocumentData(val);
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_document);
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
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ImageDocumentUpdateOutput::kOmitted_updatedAt);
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

nlohmann::json toJson_ImageDocumentUpdateOutput(const ImageDocumentUpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (value.workflowId.has_value()) {
        obj["workflowId"] = nlohmann::json(*value.workflowId);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_backgroundColor)) {
        obj["backgroundColor"] = nlohmann::json(value.backgroundColor);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_document)) {
        obj["document"] = toJson_ImageDocumentData(value.document);
    }
    if (value.thumbnailAssetId.has_value()) {
        obj["thumbnailAssetId"] = nlohmann::json(*value.thumbnailAssetId);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ImageDocumentUpdateOutput::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const ImageDocumentUpdateOutput& value) { return toJson_ImageDocumentUpdateOutput(value); }

}  // namespace nodetool::protocol::sketch
