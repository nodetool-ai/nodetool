// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (threads)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/threads_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::threads {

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

std::string_view toJsonString(ThreadKind value) noexcept {
    switch (value) {
    case ThreadKind::Chat: return "chat";
    case ThreadKind::Create: return "create";
    }
    return "";
}

std::optional<ThreadKind> fromJsonString_ThreadKind(std::string_view value) noexcept {
    if (value == "chat") return ThreadKind::Chat;
    if (value == "create") return ThreadKind::Create;
    return std::nullopt;
}

ThreadResponse fromJson_ThreadResponse(const nlohmann::json& obj) {
    ThreadResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ThreadResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "user_id") {
            if (val.is_string()) {
                out.user_id = val.get<std::string>();
                out.omittedFields_.reset(ThreadResponse::kOmitted_user_id);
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
        else if (key == "workflow_id") {
            if (val.is_null()) {
                out.workflow_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.workflow_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "title") {
            if (val.is_null()) {
                out.title = std::nullopt;
                out.omittedFields_.reset(ThreadResponse::kOmitted_title);
            } else {
                if (val.is_string()) {
                    out.title = val.get<std::string>();
                    out.omittedFields_.reset(ThreadResponse::kOmitted_title);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ThreadKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "created_at") {
            if (val.is_string()) {
                out.created_at = val.get<std::string>();
                out.omittedFields_.reset(ThreadResponse::kOmitted_created_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updated_at") {
            if (val.is_string()) {
                out.updated_at = val.get<std::string>();
                out.omittedFields_.reset(ThreadResponse::kOmitted_updated_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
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
        else {
            out.extras[key] = fromJson_OpaqueJson(val);
        }
    }
    return out;
}

nlohmann::json toJson_ThreadResponse(const ThreadResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ThreadResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ThreadResponse::kOmitted_user_id)) {
        obj["user_id"] = nlohmann::json(value.user_id);
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (value.workflow_id.has_value()) {
        if (value.workflow_id->value.has_value()) {
            obj["workflow_id"] = nlohmann::json(*value.workflow_id->value);
        } else {
            obj["workflow_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ThreadResponse::kOmitted_title)) {
        if (value.title.has_value()) {
            obj["title"] = nlohmann::json(*value.title);
        } else {
            obj["title"] = nullptr;
        }
    }
    if (value.kind.has_value()) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(*value.kind)));
    }
    if (!value.omittedFields_.test(ThreadResponse::kOmitted_created_at)) {
        obj["created_at"] = nlohmann::json(value.created_at);
    }
    if (!value.omittedFields_.test(ThreadResponse::kOmitted_updated_at)) {
        obj["updated_at"] = nlohmann::json(value.updated_at);
    }
    if (value.etag.has_value()) {
        if (value.etag->value.has_value()) {
            obj["etag"] = nlohmann::json(*value.etag->value);
        } else {
            obj["etag"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const ThreadResponse& value) { return toJson_ThreadResponse(value); }

ListOutput fromJson_ListOutput(const nlohmann::json& obj) {
    ListOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "threads") {
            if (val.is_array()) {
                out.threads = [&]() { std::vector<ThreadResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_ThreadResponse(el)); } return v; }();
                out.omittedFields_.reset(ListOutput::kOmitted_threads);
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
    if (!value.omittedFields_.test(ListOutput::kOmitted_threads)) {
        obj["threads"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.threads)) { a.push_back(toJson_ThreadResponse(el)); } return a; }();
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

}  // namespace nodetool::protocol::threads
