// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (workflows)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/workflows_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::workflows {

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

std::string_view toJsonString(OutputKindSchema value) noexcept {
    switch (value) {
    case OutputKindSchema::Single: return "single";
    case OutputKindSchema::Iteration: return "iteration";
    case OutputKindSchema::Chunk: return "chunk";
    case OutputKindSchema::Forward: return "forward";
    case OutputKindSchema::Aggregate: return "aggregate";
    }
    return "";
}

std::optional<OutputKindSchema> fromJsonString_OutputKindSchema(std::string_view value) noexcept {
    if (value == "single") return OutputKindSchema::Single;
    if (value == "iteration") return OutputKindSchema::Iteration;
    if (value == "chunk") return OutputKindSchema::Chunk;
    if (value == "forward") return OutputKindSchema::Forward;
    if (value == "aggregate") return OutputKindSchema::Aggregate;
    return std::nullopt;
}

GraphNodePosition fromJson_GraphNodePosition(const nlohmann::json& obj) {
    GraphNodePosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(GraphNodePosition::kOmitted_x);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(GraphNodePosition::kOmitted_y);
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

nlohmann::json toJson_GraphNodePosition(const GraphNodePosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(GraphNodePosition::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(GraphNodePosition::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const GraphNodePosition& value) { return toJson_GraphNodePosition(value); }

GraphNodeUiProperties fromJson_GraphNodeUiProperties(const nlohmann::json& obj) {
    GraphNodeUiProperties out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_GraphNodePosition(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_null()) {
                out.width = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.width = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "height") {
            if (val.is_null()) {
                out.height = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.height = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "zIndex") {
            if (val.is_null()) {
                out.zIndex = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.zIndex = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "selectable") {
            if (val.is_null()) {
                out.selectable = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.selectable = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "title") {
            if (val.is_null()) {
                out.title = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.title = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "collapsed") {
            if (val.is_null()) {
                out.collapsed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.collapsed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "bypassed") {
            if (val.is_null()) {
                out.bypassed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.bypassed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs") {
            if (val.is_null()) {
                out.exposed_inputs = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_hidden") {
            if (val.is_null()) {
                out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_labeled") {
            if (val.is_null()) {
                out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "media_fit_ratio") {
            if (val.is_null()) {
                out.media_fit_ratio = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.media_fit_ratio = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphNodeUiProperties(const GraphNodeUiProperties& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_GraphNodePosition(*value.position);
    }
    if (value.width.has_value()) {
        if (value.width->value.has_value()) {
            obj["width"] = nlohmann::json(*value.width->value);
        } else {
            obj["width"] = nullptr;
        }
    }
    if (value.height.has_value()) {
        if (value.height->value.has_value()) {
            obj["height"] = nlohmann::json(*value.height->value);
        } else {
            obj["height"] = nullptr;
        }
    }
    if (value.zIndex.has_value()) {
        if (value.zIndex->value.has_value()) {
            obj["zIndex"] = nlohmann::json(*value.zIndex->value);
        } else {
            obj["zIndex"] = nullptr;
        }
    }
    if (value.selectable.has_value()) {
        if (value.selectable->value.has_value()) {
            obj["selectable"] = nlohmann::json(*value.selectable->value);
        } else {
            obj["selectable"] = nullptr;
        }
    }
    if (value.title.has_value()) {
        if (value.title->value.has_value()) {
            obj["title"] = nlohmann::json(*value.title->value);
        } else {
            obj["title"] = nullptr;
        }
    }
    if (value.collapsed.has_value()) {
        if (value.collapsed->value.has_value()) {
            obj["collapsed"] = nlohmann::json(*value.collapsed->value);
        } else {
            obj["collapsed"] = nullptr;
        }
    }
    if (value.bypassed.has_value()) {
        if (value.bypassed->value.has_value()) {
            obj["bypassed"] = nlohmann::json(*value.bypassed->value);
        } else {
            obj["bypassed"] = nullptr;
        }
    }
    if (value.exposed_inputs.has_value()) {
        if (value.exposed_inputs->value.has_value()) {
            obj["exposed_inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs"] = nullptr;
        }
    }
    if (value.exposed_inputs_hidden.has_value()) {
        if (value.exposed_inputs_hidden->value.has_value()) {
            obj["exposed_inputs_hidden"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_hidden->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_hidden"] = nullptr;
        }
    }
    if (value.exposed_inputs_labeled.has_value()) {
        if (value.exposed_inputs_labeled->value.has_value()) {
            obj["exposed_inputs_labeled"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_labeled->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_labeled"] = nullptr;
        }
    }
    if (value.media_fit_ratio.has_value()) {
        if (value.media_fit_ratio->value.has_value()) {
            obj["media_fit_ratio"] = nlohmann::json(*value.media_fit_ratio->value);
        } else {
            obj["media_fit_ratio"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const GraphNodeUiProperties& value) { return toJson_GraphNodeUiProperties(value); }

DynamicOutputTypeMetadataValuesItem fromJson_DynamicOutputTypeMetadataValuesItem(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_number()) { return val.get<double>(); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_DynamicOutputTypeMetadataValuesItem(const DynamicOutputTypeMetadataValuesItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const DynamicOutputTypeMetadataValuesItem& val) { return toJson_DynamicOutputTypeMetadataValuesItem(val); }

DynamicOutputTypeMetadata fromJson_DynamicOutputTypeMetadata(const nlohmann::json& obj) {
    DynamicOutputTypeMetadata out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(DynamicOutputTypeMetadata::kOmitted_type);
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
        else if (key == "values") {
            if (val.is_null()) {
                out.values = Nullable<std::vector<DynamicOutputTypeMetadataValuesItem>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.values = Nullable<std::vector<DynamicOutputTypeMetadataValuesItem>>{[&]() { std::vector<DynamicOutputTypeMetadataValuesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_DynamicOutputTypeMetadataValuesItem(el)); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "type_args") {
            if (val.is_array()) {
                out.type_args = [&]() { std::vector<DynamicOutputTypeMetadata> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_DynamicOutputTypeMetadata(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type_name") {
            if (val.is_null()) {
                out.type_name = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.type_name = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_DynamicOutputTypeMetadata(const DynamicOutputTypeMetadata& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(DynamicOutputTypeMetadata::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.optional.has_value()) {
        obj["optional"] = nlohmann::json(*value.optional);
    }
    if (value.values.has_value()) {
        if (value.values->value.has_value()) {
            obj["values"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.values->value)) { a.push_back(toJson_DynamicOutputTypeMetadataValuesItem(el)); } return a; }();
        } else {
            obj["values"] = nullptr;
        }
    }
    if (value.type_args.has_value()) {
        obj["type_args"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.type_args)) { a.push_back(toJson_DynamicOutputTypeMetadata(el)); } return a; }();
    }
    if (value.type_name.has_value()) {
        if (value.type_name->value.has_value()) {
            obj["type_name"] = nlohmann::json(*value.type_name->value);
        } else {
            obj["type_name"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const DynamicOutputTypeMetadata& value) { return toJson_DynamicOutputTypeMetadata(value); }

DynamicSlotMetadataSchema fromJson_DynamicSlotMetadataSchema(const nlohmann::json& obj) {
    DynamicSlotMetadataSchema out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_object()) {
                out.type = fromJson_DynamicOutputTypeMetadata(val);
                out.omittedFields_.reset(DynamicSlotMetadataSchema::kOmitted_type);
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
        else if (key == "default") {
            out.default_ = fromJson_OpaqueJson(val);
        }
        else if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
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

nlohmann::json toJson_DynamicSlotMetadataSchema(const DynamicSlotMetadataSchema& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(DynamicSlotMetadataSchema::kOmitted_type)) {
        obj["type"] = toJson_DynamicOutputTypeMetadata(value.type);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.default_.has_value()) {
        obj["default"] = toJson(*value.default_);
    }
    if (value.required.has_value()) {
        obj["required"] = nlohmann::json(*value.required);
    }
    if (value.min.has_value()) {
        obj["min"] = nlohmann::json(*value.min);
    }
    if (value.max.has_value()) {
        obj["max"] = nlohmann::json(*value.max);
    }
    return obj;
}

nlohmann::json toJson(const DynamicSlotMetadataSchema& value) { return toJson_DynamicSlotMetadataSchema(value); }

GraphNodeDynamicInputsValue fromJson_GraphNodeDynamicInputsValue(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_object()) { return fromJson_DynamicSlotMetadataSchema(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_GraphNodeDynamicInputsValue(const GraphNodeDynamicInputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, DynamicSlotMetadataSchema>) {
            return toJson_DynamicSlotMetadataSchema(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const GraphNodeDynamicInputsValue& val) { return toJson_GraphNodeDynamicInputsValue(val); }

OutputCorrelationSchema fromJson_OutputCorrelationSchema(const nlohmann::json& obj) {
    OutputCorrelationSchema out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_OutputKindSchema(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(OutputCorrelationSchema::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(OutputCorrelationSchema::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "group") {
            if (val.is_string()) {
                out.group = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "collapse") {
            if (val.is_string()) {
                out.collapse = val.get<std::string>();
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

nlohmann::json toJson_OutputCorrelationSchema(const OutputCorrelationSchema& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(OutputCorrelationSchema::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(OutputCorrelationSchema::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (value.group.has_value()) {
        obj["group"] = nlohmann::json(*value.group);
    }
    if (value.collapse.has_value()) {
        obj["collapse"] = nlohmann::json(*value.collapse);
    }
    return obj;
}

nlohmann::json toJson(const OutputCorrelationSchema& value) { return toJson_OutputCorrelationSchema(value); }

GraphNode fromJson_GraphNode(const nlohmann::json& obj) {
    GraphNode out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(GraphNode::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(GraphNode::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parent_id") {
            if (val.is_null()) {
                out.parent_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.parent_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "data") {
            out.data = fromJson_OpaqueJson(val);
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<GraphNodeUiProperties>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<GraphNodeUiProperties>{fromJson_GraphNodeUiProperties(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "dynamic_properties") {
            if (val.is_object()) {
                out.dynamic_properties = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_inputs") {
            if (val.is_object()) {
                out.dynamic_inputs = [&]() { std::map<std::string, GraphNodeDynamicInputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_GraphNodeDynamicInputsValue(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_outputs") {
            if (val.is_object()) {
                out.dynamic_outputs = [&]() { std::map<std::string, DynamicOutputTypeMetadata> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_DynamicOutputTypeMetadata(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_output_correlation") {
            if (val.is_object()) {
                out.dynamic_output_correlation = [&]() { std::map<std::string, OutputCorrelationSchema> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OutputCorrelationSchema(mv)); } return m; }();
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

nlohmann::json toJson_GraphNode(const GraphNode& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(GraphNode::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(GraphNode::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.parent_id.has_value()) {
        if (value.parent_id->value.has_value()) {
            obj["parent_id"] = nlohmann::json(*value.parent_id->value);
        } else {
            obj["parent_id"] = nullptr;
        }
    }
    if (value.data.has_value()) {
        obj["data"] = toJson(*value.data);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = toJson_GraphNodeUiProperties(*value.ui_properties->value);
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.dynamic_properties.has_value()) {
        obj["dynamic_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_properties)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.dynamic_inputs.has_value()) {
        obj["dynamic_inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_inputs)) { o[mk] = toJson_GraphNodeDynamicInputsValue(mv); } return o; }();
    }
    if (value.dynamic_outputs.has_value()) {
        obj["dynamic_outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_outputs)) { o[mk] = toJson_DynamicOutputTypeMetadata(mv); } return o; }();
    }
    if (value.dynamic_output_correlation.has_value()) {
        obj["dynamic_output_correlation"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_output_correlation)) { o[mk] = toJson_OutputCorrelationSchema(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const GraphNode& value) { return toJson_GraphNode(value); }

GraphEdge fromJson_GraphEdge(const nlohmann::json& obj) {
    GraphEdge out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_null()) {
                out.id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(GraphEdge::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceHandle") {
            if (val.is_string()) {
                out.sourceHandle = val.get<std::string>();
                out.omittedFields_.reset(GraphEdge::kOmitted_sourceHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(GraphEdge::kOmitted_target);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetHandle") {
            if (val.is_string()) {
                out.targetHandle = val.get<std::string>();
                out.omittedFields_.reset(GraphEdge::kOmitted_targetHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<std::map<std::string, std::string>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<std::map<std::string, std::string>>{[&]() { std::map<std::string, std::string> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.get<std::string>()); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "edge_type") {
            if (val.is_string()) {
                out.edge_type = val.get<std::string>();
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

nlohmann::json toJson_GraphEdge(const GraphEdge& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.id.has_value()) {
        if (value.id->value.has_value()) {
            obj["id"] = nlohmann::json(*value.id->value);
        } else {
            obj["id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(GraphEdge::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(GraphEdge::kOmitted_sourceHandle)) {
        obj["sourceHandle"] = nlohmann::json(value.sourceHandle);
    }
    if (!value.omittedFields_.test(GraphEdge::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (!value.omittedFields_.test(GraphEdge::kOmitted_targetHandle)) {
        obj["targetHandle"] = nlohmann::json(value.targetHandle);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.ui_properties->value)) { o[mk] = nlohmann::json(mv); } return o; }();
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.edge_type.has_value()) {
        obj["edge_type"] = nlohmann::json(*value.edge_type);
    }
    return obj;
}

nlohmann::json toJson(const GraphEdge& value) { return toJson_GraphEdge(value); }

GraphLink fromJson_GraphLink(const nlohmann::json& obj) {
    GraphLink out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(GraphLink::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(GraphLink::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(GraphLink::kOmitted_target);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "label") {
            if (val.is_null()) {
                out.label = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.label = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "kind") {
            if (val.is_null()) {
                out.kind = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.kind = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_GraphLink(const GraphLink& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(GraphLink::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(GraphLink::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(GraphLink::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (value.label.has_value()) {
        if (value.label->value.has_value()) {
            obj["label"] = nlohmann::json(*value.label->value);
        } else {
            obj["label"] = nullptr;
        }
    }
    if (value.kind.has_value()) {
        if (value.kind->value.has_value()) {
            obj["kind"] = nlohmann::json(*value.kind->value);
        } else {
            obj["kind"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const GraphLink& value) { return toJson_GraphLink(value); }

Graph fromJson_Graph(const nlohmann::json& obj) {
    Graph out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<GraphNode> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_GraphNode(el)); } return v; }();
                out.omittedFields_.reset(Graph::kOmitted_nodes);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "edges") {
            if (val.is_array()) {
                out.edges = [&]() { std::vector<GraphEdge> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_GraphEdge(el)); } return v; }();
                out.omittedFields_.reset(Graph::kOmitted_edges);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "links") {
            if (val.is_array()) {
                out.links = [&]() { std::vector<GraphLink> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_GraphLink(el)); } return v; }();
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

nlohmann::json toJson_Graph(const Graph& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(Graph::kOmitted_nodes)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.nodes)) { a.push_back(toJson_GraphNode(el)); } return a; }();
    }
    if (!value.omittedFields_.test(Graph::kOmitted_edges)) {
        obj["edges"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.edges)) { a.push_back(toJson_GraphEdge(el)); } return a; }();
    }
    if (value.links.has_value()) {
        obj["links"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.links)) { a.push_back(toJson_GraphLink(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const Graph& value) { return toJson_Graph(value); }

WorkflowResponseNeeds fromJson_WorkflowResponseNeeds(const nlohmann::json& obj) {
    WorkflowResponseNeeds out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "modelKinds") {
            if (val.is_array()) {
                out.modelKinds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(WorkflowResponseNeeds::kOmitted_modelKinds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "requiredSettings") {
            if (val.is_array()) {
                out.requiredSettings = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(WorkflowResponseNeeds::kOmitted_requiredSettings);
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

nlohmann::json toJson_WorkflowResponseNeeds(const WorkflowResponseNeeds& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(WorkflowResponseNeeds::kOmitted_modelKinds)) {
        obj["modelKinds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.modelKinds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(WorkflowResponseNeeds::kOmitted_requiredSettings)) {
        obj["requiredSettings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.requiredSettings)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const WorkflowResponseNeeds& value) { return toJson_WorkflowResponseNeeds(value); }

WorkflowResponse fromJson_WorkflowResponse(const nlohmann::json& obj) {
    WorkflowResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(WorkflowResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "project_id") {
            if (val.is_string()) {
                out.project_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "access") {
            if (val.is_string()) {
                out.access = val.get<std::string>();
                out.omittedFields_.reset(WorkflowResponse::kOmitted_access);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_at") {
            if (val.is_null()) {
                out.created_at = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.created_at = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "updated_at") {
            if (val.is_null()) {
                out.updated_at = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.updated_at = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(WorkflowResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tool_name") {
            if (val.is_null()) {
                out.tool_name = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_tool_name);
            } else {
                if (val.is_string()) {
                    out.tool_name = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_tool_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "description") {
            if (val.is_null()) {
                out.description = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.description = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "tags") {
            if (val.is_null()) {
                out.tags = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.tags = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail") {
            if (val.is_null()) {
                out.thumbnail = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_thumbnail);
            } else {
                if (val.is_string()) {
                    out.thumbnail = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_thumbnail);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail_url") {
            if (val.is_null()) {
                out.thumbnail_url = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_thumbnail_url);
            } else {
                if (val.is_string()) {
                    out.thumbnail_url = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_thumbnail_url);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "graph") {
            if (val.is_null()) {
                out.graph = Nullable<Graph>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.graph = Nullable<Graph>{fromJson_Graph(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "input_schema") {
            if (val.is_null()) {
                out.input_schema = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_input_schema);
            } else {
                out.input_schema = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(WorkflowResponse::kOmitted_input_schema);
            }
        }
        else if (key == "output_schema") {
            if (val.is_null()) {
                out.output_schema = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_output_schema);
            } else {
                out.output_schema = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(WorkflowResponse::kOmitted_output_schema);
            }
        }
        else if (key == "settings") {
            if (val.is_null()) {
                out.settings = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.settings = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "package_name") {
            if (val.is_null()) {
                out.package_name = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_package_name);
            } else {
                if (val.is_string()) {
                    out.package_name = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_package_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "path") {
            if (val.is_null()) {
                out.path = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_path);
            } else {
                if (val.is_string()) {
                    out.path = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_path);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "run_mode") {
            if (val.is_null()) {
                out.run_mode = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_run_mode);
            } else {
                if (val.is_string()) {
                    out.run_mode = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_run_mode);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "workspace_id") {
            if (val.is_null()) {
                out.workspace_id = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_workspace_id);
            } else {
                if (val.is_string()) {
                    out.workspace_id = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_workspace_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "required_providers") {
            if (val.is_null()) {
                out.required_providers = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_required_providers);
            } else {
                out.required_providers = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(WorkflowResponse::kOmitted_required_providers);
            }
        }
        else if (key == "required_models") {
            if (val.is_null()) {
                out.required_models = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_required_models);
            } else {
                out.required_models = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(WorkflowResponse::kOmitted_required_models);
            }
        }
        else if (key == "needs") {
            if (val.is_null()) {
                out.needs = Nullable<WorkflowResponseNeeds>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.needs = Nullable<WorkflowResponseNeeds>{fromJson_WorkflowResponseNeeds(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "html_app") {
            if (val.is_null()) {
                out.html_app = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_html_app);
            } else {
                if (val.is_string()) {
                    out.html_app = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_html_app);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "app_doc") {
            if (val.is_null()) {
                out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "etag") {
            if (val.is_null()) {
                out.etag = std::nullopt;
                out.omittedFields_.reset(WorkflowResponse::kOmitted_etag);
            } else {
                if (val.is_string()) {
                    out.etag = val.get<std::string>();
                    out.omittedFields_.reset(WorkflowResponse::kOmitted_etag);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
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

nlohmann::json toJson_WorkflowResponse(const WorkflowResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_access)) {
        obj["access"] = nlohmann::json(value.access);
    }
    if (value.created_at.has_value()) {
        if (value.created_at->value.has_value()) {
            obj["created_at"] = nlohmann::json(*value.created_at->value);
        } else {
            obj["created_at"] = nullptr;
        }
    }
    if (value.updated_at.has_value()) {
        if (value.updated_at->value.has_value()) {
            obj["updated_at"] = nlohmann::json(*value.updated_at->value);
        } else {
            obj["updated_at"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_tool_name)) {
        if (value.tool_name.has_value()) {
            obj["tool_name"] = nlohmann::json(*value.tool_name);
        } else {
            obj["tool_name"] = nullptr;
        }
    }
    if (value.description.has_value()) {
        if (value.description->value.has_value()) {
            obj["description"] = nlohmann::json(*value.description->value);
        } else {
            obj["description"] = nullptr;
        }
    }
    if (value.tags.has_value()) {
        if (value.tags->value.has_value()) {
            obj["tags"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tags->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["tags"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_thumbnail)) {
        if (value.thumbnail.has_value()) {
            obj["thumbnail"] = nlohmann::json(*value.thumbnail);
        } else {
            obj["thumbnail"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_thumbnail_url)) {
        if (value.thumbnail_url.has_value()) {
            obj["thumbnail_url"] = nlohmann::json(*value.thumbnail_url);
        } else {
            obj["thumbnail_url"] = nullptr;
        }
    }
    if (value.graph.has_value()) {
        if (value.graph->value.has_value()) {
            obj["graph"] = toJson_Graph(*value.graph->value);
        } else {
            obj["graph"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_input_schema)) {
        if (value.input_schema.has_value()) {
            obj["input_schema"] = toJson(*value.input_schema);
        } else {
            obj["input_schema"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_output_schema)) {
        if (value.output_schema.has_value()) {
            obj["output_schema"] = toJson(*value.output_schema);
        } else {
            obj["output_schema"] = nullptr;
        }
    }
    if (value.settings.has_value()) {
        if (value.settings->value.has_value()) {
            obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["settings"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_package_name)) {
        if (value.package_name.has_value()) {
            obj["package_name"] = nlohmann::json(*value.package_name);
        } else {
            obj["package_name"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_path)) {
        if (value.path.has_value()) {
            obj["path"] = nlohmann::json(*value.path);
        } else {
            obj["path"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_run_mode)) {
        if (value.run_mode.has_value()) {
            obj["run_mode"] = nlohmann::json(*value.run_mode);
        } else {
            obj["run_mode"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_workspace_id)) {
        if (value.workspace_id.has_value()) {
            obj["workspace_id"] = nlohmann::json(*value.workspace_id);
        } else {
            obj["workspace_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_required_providers)) {
        if (value.required_providers.has_value()) {
            obj["required_providers"] = toJson(*value.required_providers);
        } else {
            obj["required_providers"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_required_models)) {
        if (value.required_models.has_value()) {
            obj["required_models"] = toJson(*value.required_models);
        } else {
            obj["required_models"] = nullptr;
        }
    }
    if (value.needs.has_value()) {
        if (value.needs->value.has_value()) {
            obj["needs"] = toJson_WorkflowResponseNeeds(*value.needs->value);
        } else {
            obj["needs"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_html_app)) {
        if (value.html_app.has_value()) {
            obj["html_app"] = nlohmann::json(*value.html_app);
        } else {
            obj["html_app"] = nullptr;
        }
    }
    if (value.app_doc.has_value()) {
        if (value.app_doc->value.has_value()) {
            obj["app_doc"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.app_doc->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["app_doc"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(WorkflowResponse::kOmitted_etag)) {
        if (value.etag.has_value()) {
            obj["etag"] = nlohmann::json(*value.etag);
        } else {
            obj["etag"] = nullptr;
        }
    }
    if (value.schema_version.has_value()) {
        obj["schema_version"] = nlohmann::json(*value.schema_version);
    }
    return obj;
}

nlohmann::json toJson(const WorkflowResponse& value) { return toJson_WorkflowResponse(value); }

UpdateInputGraphNodesItemUiPropertiesPosition fromJson_UpdateInputGraphNodesItemUiPropertiesPosition(const nlohmann::json& obj) {
    UpdateInputGraphNodesItemUiPropertiesPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(UpdateInputGraphNodesItemUiPropertiesPosition::kOmitted_x);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(UpdateInputGraphNodesItemUiPropertiesPosition::kOmitted_y);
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

nlohmann::json toJson_UpdateInputGraphNodesItemUiPropertiesPosition(const UpdateInputGraphNodesItemUiPropertiesPosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemUiPropertiesPosition::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemUiPropertiesPosition::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItemUiPropertiesPosition& value) { return toJson_UpdateInputGraphNodesItemUiPropertiesPosition(value); }

UpdateInputGraphNodesItemUiProperties fromJson_UpdateInputGraphNodesItemUiProperties(const nlohmann::json& obj) {
    UpdateInputGraphNodesItemUiProperties out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_UpdateInputGraphNodesItemUiPropertiesPosition(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_null()) {
                out.width = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.width = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "height") {
            if (val.is_null()) {
                out.height = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.height = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "zIndex") {
            if (val.is_null()) {
                out.zIndex = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.zIndex = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "selectable") {
            if (val.is_null()) {
                out.selectable = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.selectable = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "title") {
            if (val.is_null()) {
                out.title = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.title = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "collapsed") {
            if (val.is_null()) {
                out.collapsed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.collapsed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "bypassed") {
            if (val.is_null()) {
                out.bypassed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.bypassed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs") {
            if (val.is_null()) {
                out.exposed_inputs = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_hidden") {
            if (val.is_null()) {
                out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_labeled") {
            if (val.is_null()) {
                out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "media_fit_ratio") {
            if (val.is_null()) {
                out.media_fit_ratio = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.media_fit_ratio = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_UpdateInputGraphNodesItemUiProperties(const UpdateInputGraphNodesItemUiProperties& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_UpdateInputGraphNodesItemUiPropertiesPosition(*value.position);
    }
    if (value.width.has_value()) {
        if (value.width->value.has_value()) {
            obj["width"] = nlohmann::json(*value.width->value);
        } else {
            obj["width"] = nullptr;
        }
    }
    if (value.height.has_value()) {
        if (value.height->value.has_value()) {
            obj["height"] = nlohmann::json(*value.height->value);
        } else {
            obj["height"] = nullptr;
        }
    }
    if (value.zIndex.has_value()) {
        if (value.zIndex->value.has_value()) {
            obj["zIndex"] = nlohmann::json(*value.zIndex->value);
        } else {
            obj["zIndex"] = nullptr;
        }
    }
    if (value.selectable.has_value()) {
        if (value.selectable->value.has_value()) {
            obj["selectable"] = nlohmann::json(*value.selectable->value);
        } else {
            obj["selectable"] = nullptr;
        }
    }
    if (value.title.has_value()) {
        if (value.title->value.has_value()) {
            obj["title"] = nlohmann::json(*value.title->value);
        } else {
            obj["title"] = nullptr;
        }
    }
    if (value.collapsed.has_value()) {
        if (value.collapsed->value.has_value()) {
            obj["collapsed"] = nlohmann::json(*value.collapsed->value);
        } else {
            obj["collapsed"] = nullptr;
        }
    }
    if (value.bypassed.has_value()) {
        if (value.bypassed->value.has_value()) {
            obj["bypassed"] = nlohmann::json(*value.bypassed->value);
        } else {
            obj["bypassed"] = nullptr;
        }
    }
    if (value.exposed_inputs.has_value()) {
        if (value.exposed_inputs->value.has_value()) {
            obj["exposed_inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs"] = nullptr;
        }
    }
    if (value.exposed_inputs_hidden.has_value()) {
        if (value.exposed_inputs_hidden->value.has_value()) {
            obj["exposed_inputs_hidden"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_hidden->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_hidden"] = nullptr;
        }
    }
    if (value.exposed_inputs_labeled.has_value()) {
        if (value.exposed_inputs_labeled->value.has_value()) {
            obj["exposed_inputs_labeled"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_labeled->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_labeled"] = nullptr;
        }
    }
    if (value.media_fit_ratio.has_value()) {
        if (value.media_fit_ratio->value.has_value()) {
            obj["media_fit_ratio"] = nlohmann::json(*value.media_fit_ratio->value);
        } else {
            obj["media_fit_ratio"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItemUiProperties& value) { return toJson_UpdateInputGraphNodesItemUiProperties(value); }

UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_number()) { return val.get<double>(); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

UpdateInputGraphNodesItemDynamicInputsValueOption1Type fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(const nlohmann::json& obj) {
    UpdateInputGraphNodesItemDynamicInputsValueOption1Type out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphNodesItemDynamicInputsValueOption1Type::kOmitted_type);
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
        else if (key == "values") {
            if (val.is_null()) {
                out.values = Nullable<std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.values = Nullable<std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>{[&]() { std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(el)); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "type_args") {
            if (val.is_array()) {
                out.type_args = [&]() { std::vector<UpdateInputGraphNodesItemDynamicInputsValueOption1Type> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type_name") {
            if (val.is_null()) {
                out.type_name = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.type_name = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(const UpdateInputGraphNodesItemDynamicInputsValueOption1Type& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemDynamicInputsValueOption1Type::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.optional.has_value()) {
        obj["optional"] = nlohmann::json(*value.optional);
    }
    if (value.values.has_value()) {
        if (value.values->value.has_value()) {
            obj["values"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.values->value)) { a.push_back(toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(el)); } return a; }();
        } else {
            obj["values"] = nullptr;
        }
    }
    if (value.type_args.has_value()) {
        obj["type_args"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.type_args)) { a.push_back(toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(el)); } return a; }();
    }
    if (value.type_name.has_value()) {
        if (value.type_name->value.has_value()) {
            obj["type_name"] = nlohmann::json(*value.type_name->value);
        } else {
            obj["type_name"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValueOption1Type& value) { return toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(value); }

UpdateInputGraphNodesItemDynamicInputsValueOption1 fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(const nlohmann::json& obj) {
    UpdateInputGraphNodesItemDynamicInputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_object()) {
                out.type = fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(val);
                out.omittedFields_.reset(UpdateInputGraphNodesItemDynamicInputsValueOption1::kOmitted_type);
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
        else if (key == "default") {
            out.default_ = fromJson_OpaqueJson(val);
        }
        else if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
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

nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(const UpdateInputGraphNodesItemDynamicInputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemDynamicInputsValueOption1::kOmitted_type)) {
        obj["type"] = toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(value.type);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.default_.has_value()) {
        obj["default"] = toJson(*value.default_);
    }
    if (value.required.has_value()) {
        obj["required"] = nlohmann::json(*value.required);
    }
    if (value.min.has_value()) {
        obj["min"] = nlohmann::json(*value.min);
    }
    if (value.max.has_value()) {
        obj["max"] = nlohmann::json(*value.max);
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValueOption1& value) { return toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(value); }

UpdateInputGraphNodesItemDynamicInputsValue fromJson_UpdateInputGraphNodesItemDynamicInputsValue(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_object()) { return fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_UpdateInputGraphNodesItemDynamicInputsValue(const UpdateInputGraphNodesItemDynamicInputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, UpdateInputGraphNodesItemDynamicInputsValueOption1>) {
            return toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicInputsValue& val) { return toJson_UpdateInputGraphNodesItemDynamicInputsValue(val); }

UpdateInputGraphNodesItemDynamicOutputCorrelationValue fromJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(const nlohmann::json& obj) {
    UpdateInputGraphNodesItemDynamicOutputCorrelationValue out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_OutputKindSchema(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(UpdateInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "group") {
            if (val.is_string()) {
                out.group = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "collapse") {
            if (val.is_string()) {
                out.collapse = val.get<std::string>();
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

nlohmann::json toJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(const UpdateInputGraphNodesItemDynamicOutputCorrelationValue& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (value.group.has_value()) {
        obj["group"] = nlohmann::json(*value.group);
    }
    if (value.collapse.has_value()) {
        obj["collapse"] = nlohmann::json(*value.collapse);
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItemDynamicOutputCorrelationValue& value) { return toJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(value); }

UpdateInputGraphNodesItem fromJson_UpdateInputGraphNodesItem(const nlohmann::json& obj) {
    UpdateInputGraphNodesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphNodesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphNodesItem::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parent_id") {
            if (val.is_null()) {
                out.parent_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.parent_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "data") {
            out.data = fromJson_OpaqueJson(val);
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<UpdateInputGraphNodesItemUiProperties>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<UpdateInputGraphNodesItemUiProperties>{fromJson_UpdateInputGraphNodesItemUiProperties(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "dynamic_properties") {
            if (val.is_object()) {
                out.dynamic_properties = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_inputs") {
            if (val.is_object()) {
                out.dynamic_inputs = [&]() { std::map<std::string, UpdateInputGraphNodesItemDynamicInputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_UpdateInputGraphNodesItemDynamicInputsValue(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_outputs") {
            if (val.is_object()) {
                out.dynamic_outputs = [&]() { std::map<std::string, UpdateInputGraphNodesItemDynamicInputsValueOption1Type> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_output_correlation") {
            if (val.is_object()) {
                out.dynamic_output_correlation = [&]() { std::map<std::string, UpdateInputGraphNodesItemDynamicOutputCorrelationValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(mv)); } return m; }();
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

nlohmann::json toJson_UpdateInputGraphNodesItem(const UpdateInputGraphNodesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(UpdateInputGraphNodesItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.parent_id.has_value()) {
        if (value.parent_id->value.has_value()) {
            obj["parent_id"] = nlohmann::json(*value.parent_id->value);
        } else {
            obj["parent_id"] = nullptr;
        }
    }
    if (value.data.has_value()) {
        obj["data"] = toJson(*value.data);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = toJson_UpdateInputGraphNodesItemUiProperties(*value.ui_properties->value);
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.dynamic_properties.has_value()) {
        obj["dynamic_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_properties)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.dynamic_inputs.has_value()) {
        obj["dynamic_inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_inputs)) { o[mk] = toJson_UpdateInputGraphNodesItemDynamicInputsValue(mv); } return o; }();
    }
    if (value.dynamic_outputs.has_value()) {
        obj["dynamic_outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_outputs)) { o[mk] = toJson_UpdateInputGraphNodesItemDynamicInputsValueOption1Type(mv); } return o; }();
    }
    if (value.dynamic_output_correlation.has_value()) {
        obj["dynamic_output_correlation"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_output_correlation)) { o[mk] = toJson_UpdateInputGraphNodesItemDynamicOutputCorrelationValue(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphNodesItem& value) { return toJson_UpdateInputGraphNodesItem(value); }

UpdateInputGraphEdgesItem fromJson_UpdateInputGraphEdgesItem(const nlohmann::json& obj) {
    UpdateInputGraphEdgesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_null()) {
                out.id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphEdgesItem::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceHandle") {
            if (val.is_string()) {
                out.sourceHandle = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphEdgesItem::kOmitted_sourceHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphEdgesItem::kOmitted_target);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetHandle") {
            if (val.is_string()) {
                out.targetHandle = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphEdgesItem::kOmitted_targetHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<std::map<std::string, std::string>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<std::map<std::string, std::string>>{[&]() { std::map<std::string, std::string> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.get<std::string>()); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "edge_type") {
            if (val.is_string()) {
                out.edge_type = val.get<std::string>();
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

nlohmann::json toJson_UpdateInputGraphEdgesItem(const UpdateInputGraphEdgesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.id.has_value()) {
        if (value.id->value.has_value()) {
            obj["id"] = nlohmann::json(*value.id->value);
        } else {
            obj["id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateInputGraphEdgesItem::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(UpdateInputGraphEdgesItem::kOmitted_sourceHandle)) {
        obj["sourceHandle"] = nlohmann::json(value.sourceHandle);
    }
    if (!value.omittedFields_.test(UpdateInputGraphEdgesItem::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (!value.omittedFields_.test(UpdateInputGraphEdgesItem::kOmitted_targetHandle)) {
        obj["targetHandle"] = nlohmann::json(value.targetHandle);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.ui_properties->value)) { o[mk] = nlohmann::json(mv); } return o; }();
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.edge_type.has_value()) {
        obj["edge_type"] = nlohmann::json(*value.edge_type);
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphEdgesItem& value) { return toJson_UpdateInputGraphEdgesItem(value); }

UpdateInputGraphLinksItem fromJson_UpdateInputGraphLinksItem(const nlohmann::json& obj) {
    UpdateInputGraphLinksItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphLinksItem::kOmitted_id);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphLinksItem::kOmitted_source);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(UpdateInputGraphLinksItem::kOmitted_target);
            }
        }
        else if (key == "label") {
            if (val.is_null()) {
                out.label = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.label = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "kind") {
            if (val.is_null()) {
                out.kind = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.kind = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_UpdateInputGraphLinksItem(const UpdateInputGraphLinksItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(UpdateInputGraphLinksItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(UpdateInputGraphLinksItem::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(UpdateInputGraphLinksItem::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (value.label.has_value()) {
        if (value.label->value.has_value()) {
            obj["label"] = nlohmann::json(*value.label->value);
        } else {
            obj["label"] = nullptr;
        }
    }
    if (value.kind.has_value()) {
        if (value.kind->value.has_value()) {
            obj["kind"] = nlohmann::json(*value.kind->value);
        } else {
            obj["kind"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraphLinksItem& value) { return toJson_UpdateInputGraphLinksItem(value); }

UpdateInputGraph fromJson_UpdateInputGraph(const nlohmann::json& obj) {
    UpdateInputGraph out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<UpdateInputGraphNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_UpdateInputGraphNodesItem(el)); } return v; }();
                out.omittedFields_.reset(UpdateInputGraph::kOmitted_nodes);
            }
        }
        else if (key == "edges") {
            if (val.is_array()) {
                out.edges = [&]() { std::vector<UpdateInputGraphEdgesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_UpdateInputGraphEdgesItem(el)); } return v; }();
                out.omittedFields_.reset(UpdateInputGraph::kOmitted_edges);
            }
        }
        else if (key == "links") {
            if (val.is_array()) {
                out.links = [&]() { std::vector<UpdateInputGraphLinksItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_UpdateInputGraphLinksItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_UpdateInputGraph(const UpdateInputGraph& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(UpdateInputGraph::kOmitted_nodes)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.nodes)) { a.push_back(toJson_UpdateInputGraphNodesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(UpdateInputGraph::kOmitted_edges)) {
        obj["edges"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.edges)) { a.push_back(toJson_UpdateInputGraphEdgesItem(el)); } return a; }();
    }
    if (value.links.has_value()) {
        obj["links"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.links)) { a.push_back(toJson_UpdateInputGraphLinksItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const UpdateInputGraph& value) { return toJson_UpdateInputGraph(value); }

UpdateInput fromJson_UpdateInput(const nlohmann::json& obj) {
    UpdateInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(UpdateInput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "project_id") {
            if (val.is_string()) {
                out.project_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tool_name") {
            if (val.is_null()) {
                out.tool_name = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.tool_name = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "package_name") {
            if (val.is_null()) {
                out.package_name = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.package_name = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "path") {
            if (val.is_null()) {
                out.path = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.path = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "tags") {
            if (val.is_null()) {
                out.tags = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.tags = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "description") {
            if (val.is_null()) {
                out.description = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.description = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail") {
            if (val.is_null()) {
                out.thumbnail = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.thumbnail = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail_url") {
            if (val.is_null()) {
                out.thumbnail_url = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.thumbnail_url = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "access") {
            if (val.is_string()) {
                out.access = val.get<std::string>();
                out.omittedFields_.reset(UpdateInput::kOmitted_access);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "graph") {
            if (val.is_null()) {
                out.graph = Nullable<UpdateInputGraph>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.graph = Nullable<UpdateInputGraph>{fromJson_UpdateInputGraph(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "settings") {
            if (val.is_null()) {
                out.settings = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.settings = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "run_mode") {
            if (val.is_null()) {
                out.run_mode = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.run_mode = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "workspace_id") {
            if (val.is_null()) {
                out.workspace_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.workspace_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "html_app") {
            if (val.is_null()) {
                out.html_app = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.html_app = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "app_doc") {
            if (val.is_null()) {
                out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(UpdateInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "expected_updated_at") {
            if (val.is_string()) {
                out.expected_updated_at = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editing_instance") {
            if (val.is_string()) {
                out.editing_instance = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "mutation_id") {
            if (val.is_string()) {
                out.mutation_id = val.get<std::string>();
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

nlohmann::json toJson_UpdateInput(const UpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateInput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (value.tool_name.has_value()) {
        if (value.tool_name->value.has_value()) {
            obj["tool_name"] = nlohmann::json(*value.tool_name->value);
        } else {
            obj["tool_name"] = nullptr;
        }
    }
    if (value.package_name.has_value()) {
        if (value.package_name->value.has_value()) {
            obj["package_name"] = nlohmann::json(*value.package_name->value);
        } else {
            obj["package_name"] = nullptr;
        }
    }
    if (value.path.has_value()) {
        if (value.path->value.has_value()) {
            obj["path"] = nlohmann::json(*value.path->value);
        } else {
            obj["path"] = nullptr;
        }
    }
    if (value.tags.has_value()) {
        if (value.tags->value.has_value()) {
            obj["tags"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tags->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["tags"] = nullptr;
        }
    }
    if (value.description.has_value()) {
        if (value.description->value.has_value()) {
            obj["description"] = nlohmann::json(*value.description->value);
        } else {
            obj["description"] = nullptr;
        }
    }
    if (value.thumbnail.has_value()) {
        if (value.thumbnail->value.has_value()) {
            obj["thumbnail"] = nlohmann::json(*value.thumbnail->value);
        } else {
            obj["thumbnail"] = nullptr;
        }
    }
    if (value.thumbnail_url.has_value()) {
        if (value.thumbnail_url->value.has_value()) {
            obj["thumbnail_url"] = nlohmann::json(*value.thumbnail_url->value);
        } else {
            obj["thumbnail_url"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateInput::kOmitted_access)) {
        obj["access"] = nlohmann::json(value.access);
    }
    if (value.graph.has_value()) {
        if (value.graph->value.has_value()) {
            obj["graph"] = toJson_UpdateInputGraph(*value.graph->value);
        } else {
            obj["graph"] = nullptr;
        }
    }
    if (value.settings.has_value()) {
        if (value.settings->value.has_value()) {
            obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["settings"] = nullptr;
        }
    }
    if (value.run_mode.has_value()) {
        if (value.run_mode->value.has_value()) {
            obj["run_mode"] = nlohmann::json(*value.run_mode->value);
        } else {
            obj["run_mode"] = nullptr;
        }
    }
    if (value.workspace_id.has_value()) {
        if (value.workspace_id->value.has_value()) {
            obj["workspace_id"] = nlohmann::json(*value.workspace_id->value);
        } else {
            obj["workspace_id"] = nullptr;
        }
    }
    if (value.html_app.has_value()) {
        if (value.html_app->value.has_value()) {
            obj["html_app"] = nlohmann::json(*value.html_app->value);
        } else {
            obj["html_app"] = nullptr;
        }
    }
    if (value.app_doc.has_value()) {
        if (value.app_doc->value.has_value()) {
            obj["app_doc"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.app_doc->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["app_doc"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.expected_updated_at.has_value()) {
        obj["expected_updated_at"] = nlohmann::json(*value.expected_updated_at);
    }
    if (value.editing_instance.has_value()) {
        obj["editing_instance"] = nlohmann::json(*value.editing_instance);
    }
    if (value.schema_version.has_value()) {
        obj["schema_version"] = nlohmann::json(*value.schema_version);
    }
    if (value.mutation_id.has_value()) {
        obj["mutation_id"] = nlohmann::json(*value.mutation_id);
    }
    return obj;
}

nlohmann::json toJson(const UpdateInput& value) { return toJson_UpdateInput(value); }

UpdateOutput fromJson_UpdateOutput(const nlohmann::json& obj) {
    UpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(UpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "project_id") {
            if (val.is_string()) {
                out.project_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "access") {
            if (val.is_string()) {
                out.access = val.get<std::string>();
                out.omittedFields_.reset(UpdateOutput::kOmitted_access);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_at") {
            if (val.is_null()) {
                out.created_at = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.created_at = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "updated_at") {
            if (val.is_null()) {
                out.updated_at = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.updated_at = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(UpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tool_name") {
            if (val.is_null()) {
                out.tool_name = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_tool_name);
            } else {
                if (val.is_string()) {
                    out.tool_name = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_tool_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "description") {
            if (val.is_null()) {
                out.description = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.description = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "tags") {
            if (val.is_null()) {
                out.tags = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.tags = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail") {
            if (val.is_null()) {
                out.thumbnail = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_thumbnail);
            } else {
                if (val.is_string()) {
                    out.thumbnail = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_thumbnail);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumbnail_url") {
            if (val.is_null()) {
                out.thumbnail_url = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_thumbnail_url);
            } else {
                if (val.is_string()) {
                    out.thumbnail_url = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_thumbnail_url);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "graph") {
            if (val.is_null()) {
                out.graph = Nullable<Graph>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.graph = Nullable<Graph>{fromJson_Graph(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "input_schema") {
            if (val.is_null()) {
                out.input_schema = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_input_schema);
            } else {
                out.input_schema = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(UpdateOutput::kOmitted_input_schema);
            }
        }
        else if (key == "output_schema") {
            if (val.is_null()) {
                out.output_schema = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_output_schema);
            } else {
                out.output_schema = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(UpdateOutput::kOmitted_output_schema);
            }
        }
        else if (key == "settings") {
            if (val.is_null()) {
                out.settings = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.settings = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "package_name") {
            if (val.is_null()) {
                out.package_name = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_package_name);
            } else {
                if (val.is_string()) {
                    out.package_name = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_package_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "path") {
            if (val.is_null()) {
                out.path = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_path);
            } else {
                if (val.is_string()) {
                    out.path = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_path);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "run_mode") {
            if (val.is_null()) {
                out.run_mode = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_run_mode);
            } else {
                if (val.is_string()) {
                    out.run_mode = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_run_mode);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "workspace_id") {
            if (val.is_null()) {
                out.workspace_id = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_workspace_id);
            } else {
                if (val.is_string()) {
                    out.workspace_id = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_workspace_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "required_providers") {
            if (val.is_null()) {
                out.required_providers = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_required_providers);
            } else {
                out.required_providers = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(UpdateOutput::kOmitted_required_providers);
            }
        }
        else if (key == "required_models") {
            if (val.is_null()) {
                out.required_models = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_required_models);
            } else {
                out.required_models = fromJson_OpaqueJson(val);
                out.omittedFields_.reset(UpdateOutput::kOmitted_required_models);
            }
        }
        else if (key == "needs") {
            if (val.is_null()) {
                out.needs = Nullable<WorkflowResponseNeeds>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.needs = Nullable<WorkflowResponseNeeds>{fromJson_WorkflowResponseNeeds(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "html_app") {
            if (val.is_null()) {
                out.html_app = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_html_app);
            } else {
                if (val.is_string()) {
                    out.html_app = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_html_app);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "app_doc") {
            if (val.is_null()) {
                out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.app_doc = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "etag") {
            if (val.is_null()) {
                out.etag = std::nullopt;
                out.omittedFields_.reset(UpdateOutput::kOmitted_etag);
            } else {
                if (val.is_string()) {
                    out.etag = val.get<std::string>();
                    out.omittedFields_.reset(UpdateOutput::kOmitted_etag);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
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

nlohmann::json toJson_UpdateOutput(const UpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_access)) {
        obj["access"] = nlohmann::json(value.access);
    }
    if (value.created_at.has_value()) {
        if (value.created_at->value.has_value()) {
            obj["created_at"] = nlohmann::json(*value.created_at->value);
        } else {
            obj["created_at"] = nullptr;
        }
    }
    if (value.updated_at.has_value()) {
        if (value.updated_at->value.has_value()) {
            obj["updated_at"] = nlohmann::json(*value.updated_at->value);
        } else {
            obj["updated_at"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_tool_name)) {
        if (value.tool_name.has_value()) {
            obj["tool_name"] = nlohmann::json(*value.tool_name);
        } else {
            obj["tool_name"] = nullptr;
        }
    }
    if (value.description.has_value()) {
        if (value.description->value.has_value()) {
            obj["description"] = nlohmann::json(*value.description->value);
        } else {
            obj["description"] = nullptr;
        }
    }
    if (value.tags.has_value()) {
        if (value.tags->value.has_value()) {
            obj["tags"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tags->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["tags"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_thumbnail)) {
        if (value.thumbnail.has_value()) {
            obj["thumbnail"] = nlohmann::json(*value.thumbnail);
        } else {
            obj["thumbnail"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_thumbnail_url)) {
        if (value.thumbnail_url.has_value()) {
            obj["thumbnail_url"] = nlohmann::json(*value.thumbnail_url);
        } else {
            obj["thumbnail_url"] = nullptr;
        }
    }
    if (value.graph.has_value()) {
        if (value.graph->value.has_value()) {
            obj["graph"] = toJson_Graph(*value.graph->value);
        } else {
            obj["graph"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_input_schema)) {
        if (value.input_schema.has_value()) {
            obj["input_schema"] = toJson(*value.input_schema);
        } else {
            obj["input_schema"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_output_schema)) {
        if (value.output_schema.has_value()) {
            obj["output_schema"] = toJson(*value.output_schema);
        } else {
            obj["output_schema"] = nullptr;
        }
    }
    if (value.settings.has_value()) {
        if (value.settings->value.has_value()) {
            obj["settings"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.settings->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["settings"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_package_name)) {
        if (value.package_name.has_value()) {
            obj["package_name"] = nlohmann::json(*value.package_name);
        } else {
            obj["package_name"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_path)) {
        if (value.path.has_value()) {
            obj["path"] = nlohmann::json(*value.path);
        } else {
            obj["path"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_run_mode)) {
        if (value.run_mode.has_value()) {
            obj["run_mode"] = nlohmann::json(*value.run_mode);
        } else {
            obj["run_mode"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_workspace_id)) {
        if (value.workspace_id.has_value()) {
            obj["workspace_id"] = nlohmann::json(*value.workspace_id);
        } else {
            obj["workspace_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_required_providers)) {
        if (value.required_providers.has_value()) {
            obj["required_providers"] = toJson(*value.required_providers);
        } else {
            obj["required_providers"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_required_models)) {
        if (value.required_models.has_value()) {
            obj["required_models"] = toJson(*value.required_models);
        } else {
            obj["required_models"] = nullptr;
        }
    }
    if (value.needs.has_value()) {
        if (value.needs->value.has_value()) {
            obj["needs"] = toJson_WorkflowResponseNeeds(*value.needs->value);
        } else {
            obj["needs"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_html_app)) {
        if (value.html_app.has_value()) {
            obj["html_app"] = nlohmann::json(*value.html_app);
        } else {
            obj["html_app"] = nullptr;
        }
    }
    if (value.app_doc.has_value()) {
        if (value.app_doc->value.has_value()) {
            obj["app_doc"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.app_doc->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["app_doc"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(UpdateOutput::kOmitted_etag)) {
        if (value.etag.has_value()) {
            obj["etag"] = nlohmann::json(*value.etag);
        } else {
            obj["etag"] = nullptr;
        }
    }
    if (value.schema_version.has_value()) {
        obj["schema_version"] = nlohmann::json(*value.schema_version);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const UpdateOutput& value) { return toJson_UpdateOutput(value); }

AutosaveInputGraphNodesItemUiPropertiesPosition fromJson_AutosaveInputGraphNodesItemUiPropertiesPosition(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItemUiPropertiesPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItemUiPropertiesPosition::kOmitted_x);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItemUiPropertiesPosition::kOmitted_y);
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

nlohmann::json toJson_AutosaveInputGraphNodesItemUiPropertiesPosition(const AutosaveInputGraphNodesItemUiPropertiesPosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemUiPropertiesPosition::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemUiPropertiesPosition::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemUiPropertiesPosition& value) { return toJson_AutosaveInputGraphNodesItemUiPropertiesPosition(value); }

AutosaveInputGraphNodesItemUiProperties fromJson_AutosaveInputGraphNodesItemUiProperties(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItemUiProperties out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_AutosaveInputGraphNodesItemUiPropertiesPosition(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "width") {
            if (val.is_null()) {
                out.width = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.width = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "height") {
            if (val.is_null()) {
                out.height = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.height = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "zIndex") {
            if (val.is_null()) {
                out.zIndex = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.zIndex = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "selectable") {
            if (val.is_null()) {
                out.selectable = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.selectable = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "title") {
            if (val.is_null()) {
                out.title = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.title = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "collapsed") {
            if (val.is_null()) {
                out.collapsed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.collapsed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "bypassed") {
            if (val.is_null()) {
                out.bypassed = Nullable<bool>{std::nullopt};
            } else {
                if (val.is_boolean()) {
                    out.bypassed = Nullable<bool>{val.get<bool>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs") {
            if (val.is_null()) {
                out.exposed_inputs = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_hidden") {
            if (val.is_null()) {
                out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_hidden = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "exposed_inputs_labeled") {
            if (val.is_null()) {
                out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.exposed_inputs_labeled = Nullable<std::vector<std::string>>{[&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "media_fit_ratio") {
            if (val.is_null()) {
                out.media_fit_ratio = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.media_fit_ratio = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_AutosaveInputGraphNodesItemUiProperties(const AutosaveInputGraphNodesItemUiProperties& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_AutosaveInputGraphNodesItemUiPropertiesPosition(*value.position);
    }
    if (value.width.has_value()) {
        if (value.width->value.has_value()) {
            obj["width"] = nlohmann::json(*value.width->value);
        } else {
            obj["width"] = nullptr;
        }
    }
    if (value.height.has_value()) {
        if (value.height->value.has_value()) {
            obj["height"] = nlohmann::json(*value.height->value);
        } else {
            obj["height"] = nullptr;
        }
    }
    if (value.zIndex.has_value()) {
        if (value.zIndex->value.has_value()) {
            obj["zIndex"] = nlohmann::json(*value.zIndex->value);
        } else {
            obj["zIndex"] = nullptr;
        }
    }
    if (value.selectable.has_value()) {
        if (value.selectable->value.has_value()) {
            obj["selectable"] = nlohmann::json(*value.selectable->value);
        } else {
            obj["selectable"] = nullptr;
        }
    }
    if (value.title.has_value()) {
        if (value.title->value.has_value()) {
            obj["title"] = nlohmann::json(*value.title->value);
        } else {
            obj["title"] = nullptr;
        }
    }
    if (value.collapsed.has_value()) {
        if (value.collapsed->value.has_value()) {
            obj["collapsed"] = nlohmann::json(*value.collapsed->value);
        } else {
            obj["collapsed"] = nullptr;
        }
    }
    if (value.bypassed.has_value()) {
        if (value.bypassed->value.has_value()) {
            obj["bypassed"] = nlohmann::json(*value.bypassed->value);
        } else {
            obj["bypassed"] = nullptr;
        }
    }
    if (value.exposed_inputs.has_value()) {
        if (value.exposed_inputs->value.has_value()) {
            obj["exposed_inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs"] = nullptr;
        }
    }
    if (value.exposed_inputs_hidden.has_value()) {
        if (value.exposed_inputs_hidden->value.has_value()) {
            obj["exposed_inputs_hidden"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_hidden->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_hidden"] = nullptr;
        }
    }
    if (value.exposed_inputs_labeled.has_value()) {
        if (value.exposed_inputs_labeled->value.has_value()) {
            obj["exposed_inputs_labeled"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.exposed_inputs_labeled->value)) { a.push_back(nlohmann::json(el)); } return a; }();
        } else {
            obj["exposed_inputs_labeled"] = nullptr;
        }
    }
    if (value.media_fit_ratio.has_value()) {
        if (value.media_fit_ratio->value.has_value()) {
            obj["media_fit_ratio"] = nlohmann::json(*value.media_fit_ratio->value);
        } else {
            obj["media_fit_ratio"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemUiProperties& value) { return toJson_AutosaveInputGraphNodesItemUiProperties(value); }

AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_number()) { return val.get<double>(); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(const AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

AutosaveInputGraphNodesItemDynamicInputsValueOption1Type fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItemDynamicInputsValueOption1Type out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItemDynamicInputsValueOption1Type::kOmitted_type);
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
        else if (key == "values") {
            if (val.is_null()) {
                out.values = Nullable<std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>{std::nullopt};
            } else {
                if (val.is_array()) {
                    out.values = Nullable<std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem>>{[&]() { std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(el)); } return v; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "type_args") {
            if (val.is_array()) {
                out.type_args = [&]() { std::vector<AutosaveInputGraphNodesItemDynamicInputsValueOption1Type> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(el)); } return v; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type_name") {
            if (val.is_null()) {
                out.type_name = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.type_name = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(const AutosaveInputGraphNodesItemDynamicInputsValueOption1Type& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemDynamicInputsValueOption1Type::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.optional.has_value()) {
        obj["optional"] = nlohmann::json(*value.optional);
    }
    if (value.values.has_value()) {
        if (value.values->value.has_value()) {
            obj["values"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.values->value)) { a.push_back(toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1TypeValuesItem(el)); } return a; }();
        } else {
            obj["values"] = nullptr;
        }
    }
    if (value.type_args.has_value()) {
        obj["type_args"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.type_args)) { a.push_back(toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(el)); } return a; }();
    }
    if (value.type_name.has_value()) {
        if (value.type_name->value.has_value()) {
            obj["type_name"] = nlohmann::json(*value.type_name->value);
        } else {
            obj["type_name"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValueOption1Type& value) { return toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(value); }

AutosaveInputGraphNodesItemDynamicInputsValueOption1 fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItemDynamicInputsValueOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_object()) {
                out.type = fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(val);
                out.omittedFields_.reset(AutosaveInputGraphNodesItemDynamicInputsValueOption1::kOmitted_type);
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
        else if (key == "default") {
            out.default_ = fromJson_OpaqueJson(val);
        }
        else if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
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

nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(const AutosaveInputGraphNodesItemDynamicInputsValueOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemDynamicInputsValueOption1::kOmitted_type)) {
        obj["type"] = toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(value.type);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.default_.has_value()) {
        obj["default"] = toJson(*value.default_);
    }
    if (value.required.has_value()) {
        obj["required"] = nlohmann::json(*value.required);
    }
    if (value.min.has_value()) {
        obj["min"] = nlohmann::json(*value.min);
    }
    if (value.max.has_value()) {
        obj["max"] = nlohmann::json(*value.max);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValueOption1& value) { return toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(value); }

AutosaveInputGraphNodesItemDynamicInputsValue fromJson_AutosaveInputGraphNodesItemDynamicInputsValue(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_object()) { return fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicInputsValue(const AutosaveInputGraphNodesItemDynamicInputsValue& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, AutosaveInputGraphNodesItemDynamicInputsValueOption1>) {
            return toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicInputsValue& val) { return toJson_AutosaveInputGraphNodesItemDynamicInputsValue(val); }

AutosaveInputGraphNodesItemDynamicOutputCorrelationValue fromJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItemDynamicOutputCorrelationValue out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_OutputKindSchema(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(AutosaveInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_kind);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "group") {
            if (val.is_string()) {
                out.group = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "collapse") {
            if (val.is_string()) {
                out.collapse = val.get<std::string>();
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

nlohmann::json toJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(const AutosaveInputGraphNodesItemDynamicOutputCorrelationValue& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItemDynamicOutputCorrelationValue::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (value.group.has_value()) {
        obj["group"] = nlohmann::json(*value.group);
    }
    if (value.collapse.has_value()) {
        obj["collapse"] = nlohmann::json(*value.collapse);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItemDynamicOutputCorrelationValue& value) { return toJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(value); }

AutosaveInputGraphNodesItem fromJson_AutosaveInputGraphNodesItem(const nlohmann::json& obj) {
    AutosaveInputGraphNodesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphNodesItem::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "parent_id") {
            if (val.is_null()) {
                out.parent_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.parent_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "data") {
            out.data = fromJson_OpaqueJson(val);
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<AutosaveInputGraphNodesItemUiProperties>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<AutosaveInputGraphNodesItemUiProperties>{fromJson_AutosaveInputGraphNodesItemUiProperties(val)};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "dynamic_properties") {
            if (val.is_object()) {
                out.dynamic_properties = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_inputs") {
            if (val.is_object()) {
                out.dynamic_inputs = [&]() { std::map<std::string, AutosaveInputGraphNodesItemDynamicInputsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_AutosaveInputGraphNodesItemDynamicInputsValue(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_outputs") {
            if (val.is_object()) {
                out.dynamic_outputs = [&]() { std::map<std::string, AutosaveInputGraphNodesItemDynamicInputsValueOption1Type> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(mv)); } return m; }();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "dynamic_output_correlation") {
            if (val.is_object()) {
                out.dynamic_output_correlation = [&]() { std::map<std::string, AutosaveInputGraphNodesItemDynamicOutputCorrelationValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(mv)); } return m; }();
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

nlohmann::json toJson_AutosaveInputGraphNodesItem(const AutosaveInputGraphNodesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphNodesItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (value.parent_id.has_value()) {
        if (value.parent_id->value.has_value()) {
            obj["parent_id"] = nlohmann::json(*value.parent_id->value);
        } else {
            obj["parent_id"] = nullptr;
        }
    }
    if (value.data.has_value()) {
        obj["data"] = toJson(*value.data);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = toJson_AutosaveInputGraphNodesItemUiProperties(*value.ui_properties->value);
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.dynamic_properties.has_value()) {
        obj["dynamic_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_properties)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.dynamic_inputs.has_value()) {
        obj["dynamic_inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_inputs)) { o[mk] = toJson_AutosaveInputGraphNodesItemDynamicInputsValue(mv); } return o; }();
    }
    if (value.dynamic_outputs.has_value()) {
        obj["dynamic_outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_outputs)) { o[mk] = toJson_AutosaveInputGraphNodesItemDynamicInputsValueOption1Type(mv); } return o; }();
    }
    if (value.dynamic_output_correlation.has_value()) {
        obj["dynamic_output_correlation"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.dynamic_output_correlation)) { o[mk] = toJson_AutosaveInputGraphNodesItemDynamicOutputCorrelationValue(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphNodesItem& value) { return toJson_AutosaveInputGraphNodesItem(value); }

AutosaveInputGraphEdgesItem fromJson_AutosaveInputGraphEdgesItem(const nlohmann::json& obj) {
    AutosaveInputGraphEdgesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_null()) {
                out.id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphEdgesItem::kOmitted_source);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "sourceHandle") {
            if (val.is_string()) {
                out.sourceHandle = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphEdgesItem::kOmitted_sourceHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphEdgesItem::kOmitted_target);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "targetHandle") {
            if (val.is_string()) {
                out.targetHandle = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphEdgesItem::kOmitted_targetHandle);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "ui_properties") {
            if (val.is_null()) {
                out.ui_properties = Nullable<std::map<std::string, std::string>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.ui_properties = Nullable<std::map<std::string, std::string>>{[&]() { std::map<std::string, std::string> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.get<std::string>()); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "edge_type") {
            if (val.is_string()) {
                out.edge_type = val.get<std::string>();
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

nlohmann::json toJson_AutosaveInputGraphEdgesItem(const AutosaveInputGraphEdgesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.id.has_value()) {
        if (value.id->value.has_value()) {
            obj["id"] = nlohmann::json(*value.id->value);
        } else {
            obj["id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AutosaveInputGraphEdgesItem::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphEdgesItem::kOmitted_sourceHandle)) {
        obj["sourceHandle"] = nlohmann::json(value.sourceHandle);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphEdgesItem::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphEdgesItem::kOmitted_targetHandle)) {
        obj["targetHandle"] = nlohmann::json(value.targetHandle);
    }
    if (value.ui_properties.has_value()) {
        if (value.ui_properties->value.has_value()) {
            obj["ui_properties"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.ui_properties->value)) { o[mk] = nlohmann::json(mv); } return o; }();
        } else {
            obj["ui_properties"] = nullptr;
        }
    }
    if (value.edge_type.has_value()) {
        obj["edge_type"] = nlohmann::json(*value.edge_type);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphEdgesItem& value) { return toJson_AutosaveInputGraphEdgesItem(value); }

AutosaveInputGraphLinksItem fromJson_AutosaveInputGraphLinksItem(const nlohmann::json& obj) {
    AutosaveInputGraphLinksItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphLinksItem::kOmitted_id);
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphLinksItem::kOmitted_source);
            }
        }
        else if (key == "target") {
            if (val.is_string()) {
                out.target = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInputGraphLinksItem::kOmitted_target);
            }
        }
        else if (key == "label") {
            if (val.is_null()) {
                out.label = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.label = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
        else if (key == "kind") {
            if (val.is_null()) {
                out.kind = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.kind = Nullable<std::string>{val.get<std::string>()};
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_AutosaveInputGraphLinksItem(const AutosaveInputGraphLinksItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(AutosaveInputGraphLinksItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphLinksItem::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(AutosaveInputGraphLinksItem::kOmitted_target)) {
        obj["target"] = nlohmann::json(value.target);
    }
    if (value.label.has_value()) {
        if (value.label->value.has_value()) {
            obj["label"] = nlohmann::json(*value.label->value);
        } else {
            obj["label"] = nullptr;
        }
    }
    if (value.kind.has_value()) {
        if (value.kind->value.has_value()) {
            obj["kind"] = nlohmann::json(*value.kind->value);
        } else {
            obj["kind"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraphLinksItem& value) { return toJson_AutosaveInputGraphLinksItem(value); }

AutosaveInputGraph fromJson_AutosaveInputGraph(const nlohmann::json& obj) {
    AutosaveInputGraph out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<AutosaveInputGraphNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AutosaveInputGraphNodesItem(el)); } return v; }();
                out.omittedFields_.reset(AutosaveInputGraph::kOmitted_nodes);
            }
        }
        else if (key == "edges") {
            if (val.is_array()) {
                out.edges = [&]() { std::vector<AutosaveInputGraphEdgesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AutosaveInputGraphEdgesItem(el)); } return v; }();
                out.omittedFields_.reset(AutosaveInputGraph::kOmitted_edges);
            }
        }
        else if (key == "links") {
            if (val.is_array()) {
                out.links = [&]() { std::vector<AutosaveInputGraphLinksItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AutosaveInputGraphLinksItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_AutosaveInputGraph(const AutosaveInputGraph& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(AutosaveInputGraph::kOmitted_nodes)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.nodes)) { a.push_back(toJson_AutosaveInputGraphNodesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(AutosaveInputGraph::kOmitted_edges)) {
        obj["edges"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.edges)) { a.push_back(toJson_AutosaveInputGraphEdgesItem(el)); } return a; }();
    }
    if (value.links.has_value()) {
        obj["links"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.links)) { a.push_back(toJson_AutosaveInputGraphLinksItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInputGraph& value) { return toJson_AutosaveInputGraph(value); }

AutosaveInput fromJson_AutosaveInput(const nlohmann::json& obj) {
    AutosaveInput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(AutosaveInput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "graph") {
            if (val.is_object()) {
                out.graph = fromJson_AutosaveInputGraph(val);
                out.omittedFields_.reset(AutosaveInput::kOmitted_graph);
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
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "access") {
            if (val.is_string()) {
                out.access = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "save_type") {
            if (val.is_string()) {
                out.save_type = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "client_id") {
            if (val.is_string()) {
                out.client_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "force") {
            if (val.is_boolean()) {
                out.force = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "max_versions") {
            if (val.is_number()) {
                out.max_versions = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "expected_updated_at") {
            if (val.is_string()) {
                out.expected_updated_at = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "editing_instance") {
            if (val.is_string()) {
                out.editing_instance = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "mutation_id") {
            if (val.is_string()) {
                out.mutation_id = val.get<std::string>();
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

nlohmann::json toJson_AutosaveInput(const AutosaveInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveInput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(AutosaveInput::kOmitted_graph)) {
        obj["graph"] = toJson_AutosaveInputGraph(value.graph);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.description.has_value()) {
        obj["description"] = nlohmann::json(*value.description);
    }
    if (value.access.has_value()) {
        obj["access"] = nlohmann::json(*value.access);
    }
    if (value.save_type.has_value()) {
        obj["save_type"] = nlohmann::json(*value.save_type);
    }
    if (value.client_id.has_value()) {
        obj["client_id"] = nlohmann::json(*value.client_id);
    }
    if (value.force.has_value()) {
        obj["force"] = nlohmann::json(*value.force);
    }
    if (value.max_versions.has_value()) {
        obj["max_versions"] = nlohmann::json(*value.max_versions);
    }
    if (value.expected_updated_at.has_value()) {
        obj["expected_updated_at"] = nlohmann::json(*value.expected_updated_at);
    }
    if (value.editing_instance.has_value()) {
        obj["editing_instance"] = nlohmann::json(*value.editing_instance);
    }
    if (value.schema_version.has_value()) {
        obj["schema_version"] = nlohmann::json(*value.schema_version);
    }
    if (value.mutation_id.has_value()) {
        obj["mutation_id"] = nlohmann::json(*value.mutation_id);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveInput& value) { return toJson_AutosaveInput(value); }

AutosaveOutputVersion fromJson_AutosaveOutputVersion(const nlohmann::json& obj) {
    AutosaveOutputVersion out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(AutosaveOutputVersion::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "version") {
            if (val.is_number()) {
                out.version = detail::toInt64(val);
                out.omittedFields_.reset(AutosaveOutputVersion::kOmitted_version);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflow_id") {
            if (val.is_string()) {
                out.workflow_id = val.get<std::string>();
                out.omittedFields_.reset(AutosaveOutputVersion::kOmitted_workflow_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "save_type") {
            if (val.is_string()) {
                out.save_type = val.get<std::string>();
                out.omittedFields_.reset(AutosaveOutputVersion::kOmitted_save_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_at") {
            if (val.is_null()) {
                out.created_at = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.created_at = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_AutosaveOutputVersion(const AutosaveOutputVersion& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveOutputVersion::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(AutosaveOutputVersion::kOmitted_version)) {
        obj["version"] = nlohmann::json(value.version);
    }
    if (!value.omittedFields_.test(AutosaveOutputVersion::kOmitted_workflow_id)) {
        obj["workflow_id"] = nlohmann::json(value.workflow_id);
    }
    if (!value.omittedFields_.test(AutosaveOutputVersion::kOmitted_save_type)) {
        obj["save_type"] = nlohmann::json(value.save_type);
    }
    if (value.created_at.has_value()) {
        if (value.created_at->value.has_value()) {
            obj["created_at"] = nlohmann::json(*value.created_at->value);
        } else {
            obj["created_at"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const AutosaveOutputVersion& value) { return toJson_AutosaveOutputVersion(value); }

AutosaveOutput fromJson_AutosaveOutput(const nlohmann::json& obj) {
    AutosaveOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "version") {
            if (val.is_null()) {
                out.version = std::nullopt;
                out.omittedFields_.reset(AutosaveOutput::kOmitted_version);
            } else {
                if (val.is_object()) {
                    out.version = fromJson_AutosaveOutputVersion(val);
                    out.omittedFields_.reset(AutosaveOutput::kOmitted_version);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "message") {
            if (val.is_string()) {
                out.message = val.get<std::string>();
                out.omittedFields_.reset(AutosaveOutput::kOmitted_message);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "skipped") {
            if (val.is_boolean()) {
                out.skipped = val.get<bool>();
                out.omittedFields_.reset(AutosaveOutput::kOmitted_skipped);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updated_at") {
            if (val.is_null()) {
                out.updated_at = std::nullopt;
                out.omittedFields_.reset(AutosaveOutput::kOmitted_updated_at);
            } else {
                if (val.is_string()) {
                    out.updated_at = val.get<std::string>();
                    out.omittedFields_.reset(AutosaveOutput::kOmitted_updated_at);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "etag") {
            if (val.is_null()) {
                out.etag = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.etag = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "project_id") {
            if (val.is_string()) {
                out.project_id = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "schema_version") {
            if (val.is_number()) {
                out.schema_version = detail::toInt64(val);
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

nlohmann::json toJson_AutosaveOutput(const AutosaveOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AutosaveOutput::kOmitted_version)) {
        if (value.version.has_value()) {
            obj["version"] = toJson_AutosaveOutputVersion(*value.version);
        } else {
            obj["version"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AutosaveOutput::kOmitted_message)) {
        obj["message"] = nlohmann::json(value.message);
    }
    if (!value.omittedFields_.test(AutosaveOutput::kOmitted_skipped)) {
        obj["skipped"] = nlohmann::json(value.skipped);
    }
    if (!value.omittedFields_.test(AutosaveOutput::kOmitted_updated_at)) {
        if (value.updated_at.has_value()) {
            obj["updated_at"] = nlohmann::json(*value.updated_at);
        } else {
            obj["updated_at"] = nullptr;
        }
    }
    if (value.etag.has_value()) {
        if (value.etag->value.has_value()) {
            obj["etag"] = nlohmann::json(*value.etag->value);
        } else {
            obj["etag"] = nullptr;
        }
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (value.schema_version.has_value()) {
        obj["schema_version"] = nlohmann::json(*value.schema_version);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const AutosaveOutput& value) { return toJson_AutosaveOutput(value); }

ListOutput fromJson_ListOutput(const nlohmann::json& obj) {
    ListOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "workflows") {
            if (val.is_array()) {
                out.workflows = [&]() { std::vector<WorkflowResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_WorkflowResponse(el)); } return v; }();
                out.omittedFields_.reset(ListOutput::kOmitted_workflows);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "next") {
            if (val.is_null()) {
                out.next = std::nullopt;
                out.omittedFields_.reset(ListOutput::kOmitted_next);
            } else {
                if (val.is_string()) {
                    out.next = val.get<std::string>();
                    out.omittedFields_.reset(ListOutput::kOmitted_next);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ListOutput(const ListOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ListOutput::kOmitted_workflows)) {
        obj["workflows"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.workflows)) { a.push_back(toJson_WorkflowResponse(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ListOutput::kOmitted_next)) {
        if (value.next.has_value()) {
            obj["next"] = nlohmann::json(*value.next);
        } else {
            obj["next"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const ListOutput& value) { return toJson_ListOutput(value); }

}  // namespace nodetool::protocol::workflows
