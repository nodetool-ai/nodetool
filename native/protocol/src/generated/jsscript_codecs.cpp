// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jsscript)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/jsscript_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::jsscript {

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

JsScriptPort fromJson_JsScriptPort(const nlohmann::json& obj) {
    JsScriptPort out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptPort::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(JsScriptPort::kOmitted_type);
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

nlohmann::json toJson_JsScriptPort(const JsScriptPort& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptPort::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptPort::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptPort& value) { return toJson_JsScriptPort(value); }

JsScriptTestCaseExpectedStreamedItem fromJson_JsScriptTestCaseExpectedStreamedItem(const nlohmann::json& obj) {
    JsScriptTestCaseExpectedStreamedItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptTestCaseExpectedStreamedItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "value") {
            out.value = fromJson_OpaqueJson(val);
            out.omittedFields_.reset(JsScriptTestCaseExpectedStreamedItem::kOmitted_value);
        }
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_JsScriptTestCaseExpectedStreamedItem(const JsScriptTestCaseExpectedStreamedItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptTestCaseExpectedStreamedItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptTestCaseExpectedStreamedItem::kOmitted_value)) {
        obj["value"] = toJson(value.value);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptTestCaseExpectedStreamedItem& value) { return toJson_JsScriptTestCaseExpectedStreamedItem(value); }

JsScriptTestCase fromJson_JsScriptTestCase(const nlohmann::json& obj) {
    JsScriptTestCase out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptTestCase::kOmitted_name);
            }
        }
        else if (key == "inputs") {
            if (val.is_object()) {
                out.inputs = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(JsScriptTestCase::kOmitted_inputs);
            }
        }
        else if (key == "inputStreams") {
            if (val.is_object()) {
                out.inputStreams = [&]() { std::map<std::string, std::vector<OpaqueJson>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, [&]() { std::vector<OpaqueJson> v; v.reserve(mv.size()); for (const auto& el : mv) { v.push_back(fromJson_OpaqueJson(el)); } return v; }()); } return m; }();
            }
        }
        else if (key == "expect") {
            if (val.is_object()) {
                out.expect = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "expectedStreamed") {
            if (val.is_array()) {
                out.expectedStreamed = [&]() { std::vector<JsScriptTestCaseExpectedStreamedItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptTestCaseExpectedStreamedItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_JsScriptTestCase(const JsScriptTestCase& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(JsScriptTestCase::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptTestCase::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.inputs)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.inputStreams.has_value()) {
        obj["inputStreams"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.inputStreams)) { o[mk] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (mv)) { a.push_back(toJson(el)); } return a; }(); } return o; }();
    }
    if (value.expect.has_value()) {
        obj["expect"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.expect)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.expectedStreamed.has_value()) {
        obj["expectedStreamed"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.expectedStreamed)) { a.push_back(toJson_JsScriptTestCaseExpectedStreamedItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const JsScriptTestCase& value) { return toJson_JsScriptTestCase(value); }

JsScriptPalette fromJson_JsScriptPalette(const nlohmann::json& obj) {
    JsScriptPalette out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "category") {
            if (val.is_string()) {
                out.category = val.get<std::string>();
                out.omittedFields_.reset(JsScriptPalette::kOmitted_category);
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

nlohmann::json toJson_JsScriptPalette(const JsScriptPalette& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptPalette::kOmitted_category)) {
        obj["category"] = nlohmann::json(value.category);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptPalette& value) { return toJson_JsScriptPalette(value); }

JsScriptDocument fromJson_JsScriptDocument(const nlohmann::json& obj) {
    JsScriptDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(JsScriptDocument::kOmitted_schemaVersion);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_description);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "code") {
            if (val.is_string()) {
                out.code = val.get<std::string>();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_code);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "inputs") {
            if (val.is_array()) {
                out.inputs = [&]() { std::vector<JsScriptPort> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptPort(el)); } return v; }();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_inputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputs") {
            if (val.is_array()) {
                out.outputs = [&]() { std::vector<JsScriptPort> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptPort(el)); } return v; }();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_outputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "secrets") {
            if (val.is_array()) {
                out.secrets = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_secrets);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "timeoutSeconds") {
            if (val.is_number()) {
                out.timeoutSeconds = val.get<double>();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_timeoutSeconds);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "tests") {
            if (val.is_array()) {
                out.tests = [&]() { std::vector<JsScriptTestCase> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptTestCase(el)); } return v; }();
                out.omittedFields_.reset(JsScriptDocument::kOmitted_tests);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "palette") {
            if (val.is_object()) {
                out.palette = fromJson_JsScriptPalette(val);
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

nlohmann::json toJson_JsScriptDocument(const JsScriptDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_code)) {
        obj["code"] = nlohmann::json(value.code);
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputs)) { a.push_back(toJson_JsScriptPort(el)); } return a; }();
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.outputs)) { a.push_back(toJson_JsScriptPort(el)); } return a; }();
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_secrets)) {
        obj["secrets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.secrets)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_timeoutSeconds)) {
        obj["timeoutSeconds"] = nlohmann::json(value.timeoutSeconds);
    }
    if (!value.omittedFields_.test(JsScriptDocument::kOmitted_tests)) {
        obj["tests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.tests)) { a.push_back(toJson_JsScriptTestCase(el)); } return a; }();
    }
    if (value.palette.has_value()) {
        obj["palette"] = toJson_JsScriptPalette(*value.palette);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptDocument& value) { return toJson_JsScriptDocument(value); }

JsScriptResponse fromJson_JsScriptResponse(const nlohmann::json& obj) {
    JsScriptResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(JsScriptResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(JsScriptResponse::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_JsScriptDocument(val);
                out.omittedFields_.reset(JsScriptResponse::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(JsScriptResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(JsScriptResponse::kOmitted_updatedAt);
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

nlohmann::json toJson_JsScriptResponse(const JsScriptResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_document)) {
        obj["document"] = toJson_JsScriptDocument(value.document);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(JsScriptResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptResponse& value) { return toJson_JsScriptResponse(value); }

JsScriptListItem fromJson_JsScriptListItem(const nlohmann::json& obj) {
    JsScriptListItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_description);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "inputs") {
            if (val.is_array()) {
                out.inputs = [&]() { std::vector<JsScriptPort> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptPort(el)); } return v; }();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_inputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "outputs") {
            if (val.is_array()) {
                out.outputs = [&]() { std::vector<JsScriptPort> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JsScriptPort(el)); } return v; }();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_outputs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(JsScriptListItem::kOmitted_updatedAt);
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

nlohmann::json toJson_JsScriptListItem(const JsScriptListItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputs)) { a.push_back(toJson_JsScriptPort(el)); } return a; }();
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.outputs)) { a.push_back(toJson_JsScriptPort(el)); } return a; }();
    }
    if (!value.omittedFields_.test(JsScriptListItem::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptListItem& value) { return toJson_JsScriptListItem(value); }

PatchJsScriptInputDocumentInputsItem fromJson_PatchJsScriptInputDocumentInputsItem(const nlohmann::json& obj) {
    PatchJsScriptInputDocumentInputsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocumentInputsItem::kOmitted_name);
            }
        }
        else if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocumentInputsItem::kOmitted_type);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchJsScriptInputDocumentInputsItem(const PatchJsScriptInputDocumentInputsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentInputsItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentInputsItem::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInputDocumentInputsItem& value) { return toJson_PatchJsScriptInputDocumentInputsItem(value); }

PatchJsScriptInputDocumentTestsItemExpectedStreamedItem fromJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(const nlohmann::json& obj) {
    PatchJsScriptInputDocumentTestsItemExpectedStreamedItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocumentTestsItemExpectedStreamedItem::kOmitted_name);
            }
        }
        else if (key == "value") {
            out.value = fromJson_OpaqueJson(val);
            out.omittedFields_.reset(PatchJsScriptInputDocumentTestsItemExpectedStreamedItem::kOmitted_value);
        }
    }
    return out;
}

nlohmann::json toJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(const PatchJsScriptInputDocumentTestsItemExpectedStreamedItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentTestsItemExpectedStreamedItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentTestsItemExpectedStreamedItem::kOmitted_value)) {
        obj["value"] = toJson(value.value);
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInputDocumentTestsItemExpectedStreamedItem& value) { return toJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(value); }

PatchJsScriptInputDocumentTestsItem fromJson_PatchJsScriptInputDocumentTestsItem(const nlohmann::json& obj) {
    PatchJsScriptInputDocumentTestsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocumentTestsItem::kOmitted_name);
            }
        }
        else if (key == "inputs") {
            if (val.is_object()) {
                out.inputs = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(PatchJsScriptInputDocumentTestsItem::kOmitted_inputs);
            }
        }
        else if (key == "inputStreams") {
            if (val.is_object()) {
                out.inputStreams = [&]() { std::map<std::string, std::vector<OpaqueJson>> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, [&]() { std::vector<OpaqueJson> v; v.reserve(mv.size()); for (const auto& el : mv) { v.push_back(fromJson_OpaqueJson(el)); } return v; }()); } return m; }();
            }
        }
        else if (key == "expect") {
            if (val.is_object()) {
                out.expect = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "expectedStreamed") {
            if (val.is_array()) {
                out.expectedStreamed = [&]() { std::vector<PatchJsScriptInputDocumentTestsItemExpectedStreamedItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchJsScriptInputDocumentTestsItem(const PatchJsScriptInputDocumentTestsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentTestsItem::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentTestsItem::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.inputs)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.inputStreams.has_value()) {
        obj["inputStreams"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.inputStreams)) { o[mk] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (mv)) { a.push_back(toJson(el)); } return a; }(); } return o; }();
    }
    if (value.expect.has_value()) {
        obj["expect"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.expect)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.expectedStreamed.has_value()) {
        obj["expectedStreamed"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.expectedStreamed)) { a.push_back(toJson_PatchJsScriptInputDocumentTestsItemExpectedStreamedItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInputDocumentTestsItem& value) { return toJson_PatchJsScriptInputDocumentTestsItem(value); }

PatchJsScriptInputDocumentPalette fromJson_PatchJsScriptInputDocumentPalette(const nlohmann::json& obj) {
    PatchJsScriptInputDocumentPalette out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "category") {
            if (val.is_string()) {
                out.category = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocumentPalette::kOmitted_category);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchJsScriptInputDocumentPalette(const PatchJsScriptInputDocumentPalette& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchJsScriptInputDocumentPalette::kOmitted_category)) {
        obj["category"] = nlohmann::json(value.category);
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInputDocumentPalette& value) { return toJson_PatchJsScriptInputDocumentPalette(value); }

PatchJsScriptInputDocument fromJson_PatchJsScriptInputDocument(const nlohmann::json& obj) {
    PatchJsScriptInputDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_schemaVersion);
            }
        }
        else if (key == "description") {
            if (val.is_string()) {
                out.description = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_description);
            }
        }
        else if (key == "code") {
            if (val.is_string()) {
                out.code = val.get<std::string>();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_code);
            }
        }
        else if (key == "inputs") {
            if (val.is_array()) {
                out.inputs = [&]() { std::vector<PatchJsScriptInputDocumentInputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchJsScriptInputDocumentInputsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_inputs);
            }
        }
        else if (key == "outputs") {
            if (val.is_array()) {
                out.outputs = [&]() { std::vector<PatchJsScriptInputDocumentInputsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchJsScriptInputDocumentInputsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_outputs);
            }
        }
        else if (key == "secrets") {
            if (val.is_array()) {
                out.secrets = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_secrets);
            }
        }
        else if (key == "timeoutSeconds") {
            if (val.is_number()) {
                out.timeoutSeconds = val.get<double>();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_timeoutSeconds);
            }
        }
        else if (key == "tests") {
            if (val.is_array()) {
                out.tests = [&]() { std::vector<PatchJsScriptInputDocumentTestsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_PatchJsScriptInputDocumentTestsItem(el)); } return v; }();
                out.omittedFields_.reset(PatchJsScriptInputDocument::kOmitted_tests);
            }
        }
        else if (key == "palette") {
            if (val.is_object()) {
                out.palette = fromJson_PatchJsScriptInputDocumentPalette(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_PatchJsScriptInputDocument(const PatchJsScriptInputDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_description)) {
        obj["description"] = nlohmann::json(value.description);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_code)) {
        obj["code"] = nlohmann::json(value.code);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_inputs)) {
        obj["inputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputs)) { a.push_back(toJson_PatchJsScriptInputDocumentInputsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_outputs)) {
        obj["outputs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.outputs)) { a.push_back(toJson_PatchJsScriptInputDocumentInputsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_secrets)) {
        obj["secrets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.secrets)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_timeoutSeconds)) {
        obj["timeoutSeconds"] = nlohmann::json(value.timeoutSeconds);
    }
    if (!value.omittedFields_.test(PatchJsScriptInputDocument::kOmitted_tests)) {
        obj["tests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.tests)) { a.push_back(toJson_PatchJsScriptInputDocumentTestsItem(el)); } return a; }();
    }
    if (value.palette.has_value()) {
        obj["palette"] = toJson_PatchJsScriptInputDocumentPalette(*value.palette);
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInputDocument& value) { return toJson_PatchJsScriptInputDocument(value); }

PatchJsScriptInput fromJson_PatchJsScriptInput(const nlohmann::json& obj) {
    PatchJsScriptInput out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchJsScriptInputDocument(val);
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

nlohmann::json toJson_PatchJsScriptInput(const PatchJsScriptInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchJsScriptInputDocument(*value.document);
    }
    return obj;
}

nlohmann::json toJson(const PatchJsScriptInput& value) { return toJson_PatchJsScriptInput(value); }

JsScriptUpdateInput fromJson_JsScriptUpdateInput(const nlohmann::json& obj) {
    JsScriptUpdateInput out;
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
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_PatchJsScriptInputDocument(val);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateInput::kOmitted_id);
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

nlohmann::json toJson_JsScriptUpdateInput(const JsScriptUpdateInput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.document.has_value()) {
        obj["document"] = toJson_PatchJsScriptInputDocument(*value.document);
    }
    if (!value.omittedFields_.test(JsScriptUpdateInput::kOmitted_id)) {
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

nlohmann::json toJson(const JsScriptUpdateInput& value) { return toJson_JsScriptUpdateInput(value); }

JsScriptUpdateOutput fromJson_JsScriptUpdateOutput(const nlohmann::json& obj) {
    JsScriptUpdateOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "projectId") {
            if (val.is_string()) {
                out.projectId = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_projectId);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_JsScriptDocument(val);
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_document);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(JsScriptUpdateOutput::kOmitted_updatedAt);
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

nlohmann::json toJson_JsScriptUpdateOutput(const JsScriptUpdateOutput& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_projectId)) {
        obj["projectId"] = nlohmann::json(value.projectId);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_document)) {
        obj["document"] = toJson_JsScriptDocument(value.document);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(JsScriptUpdateOutput::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    if (value.replayed.has_value()) {
        obj["replayed"] = nlohmann::json(*value.replayed);
    }
    return obj;
}

nlohmann::json toJson(const JsScriptUpdateOutput& value) { return toJson_JsScriptUpdateOutput(value); }

}  // namespace nodetool::protocol::jsscript
