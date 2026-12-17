// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (messages)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/messages_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::messages {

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

MessageResponseContent fromJson_MessageResponseContent(const nlohmann::json& val) {
    if (val.is_string()) { return val.get<std::string>(); }
    if (val.is_array()) { return [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }(); }
    if (val.is_object()) { return [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }(); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_MessageResponseContent(const MessageResponseContent& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::string>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, std::vector<OpaqueJson>>) {
            return [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (item)) { a.push_back(toJson(el)); } return a; }();
        }
        else if constexpr (std::is_same_v<T, std::map<std::string, OpaqueJson>>) {
            return [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (item)) { o[mk] = toJson(mv); } return o; }();
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const MessageResponseContent& val) { return toJson_MessageResponseContent(val); }

MessageResponse fromJson_MessageResponse(const nlohmann::json& obj) {
    MessageResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                out.type = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "user_id") {
            if (val.is_string()) {
                out.user_id = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_user_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "thread_id") {
            if (val.is_string()) {
                out.thread_id = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_thread_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "role") {
            if (val.is_string()) {
                out.role = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_role);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_null()) {
                out.name = std::nullopt;
                out.omittedFields_.reset(MessageResponse::kOmitted_name);
            } else {
                if (val.is_string()) {
                    out.name = val.get<std::string>();
                    out.omittedFields_.reset(MessageResponse::kOmitted_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "content") {
            out.content = val.is_null() ? std::nullopt : std::optional<MessageResponseContent>(fromJson_MessageResponseContent(val));
            out.omittedFields_.reset(MessageResponse::kOmitted_content);
        }
        else if (key == "tool_calls") {
            if (val.is_null()) {
                out.tool_calls = std::nullopt;
                out.omittedFields_.reset(MessageResponse::kOmitted_tool_calls);
            } else {
                if (val.is_array()) {
                    out.tool_calls = [&]() { std::vector<OpaqueJson> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_OpaqueJson(el)); } return v; }();
                    out.omittedFields_.reset(MessageResponse::kOmitted_tool_calls);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "tool_call_id") {
            if (val.is_null()) {
                out.tool_call_id = std::nullopt;
                out.omittedFields_.reset(MessageResponse::kOmitted_tool_call_id);
            } else {
                if (val.is_string()) {
                    out.tool_call_id = val.get<std::string>();
                    out.omittedFields_.reset(MessageResponse::kOmitted_tool_call_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "provider") {
            if (val.is_null()) {
                out.provider = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.provider = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "model") {
            if (val.is_null()) {
                out.model = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.model = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "cost") {
            if (val.is_null()) {
                out.cost = Nullable<double>{std::nullopt};
            } else {
                if (val.is_number()) {
                    out.cost = Nullable<double>{val.get<double>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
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
        else if (key == "agent_execution_id") {
            if (val.is_null()) {
                out.agent_execution_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.agent_execution_id = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "execution_event_type") {
            if (val.is_null()) {
                out.execution_event_type = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.execution_event_type = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "workflow_target") {
            if (val.is_null()) {
                out.workflow_target = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.workflow_target = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "media_generation") {
            if (val.is_null()) {
                out.media_generation = Nullable<std::map<std::string, OpaqueJson>>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.media_generation = Nullable<std::map<std::string, OpaqueJson>>{[&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "created_at") {
            if (val.is_string()) {
                out.created_at = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_created_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updated_at") {
            if (val.is_string()) {
                out.updated_at = val.get<std::string>();
                out.omittedFields_.reset(MessageResponse::kOmitted_updated_at);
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

nlohmann::json toJson_MessageResponse(const MessageResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_type)) {
        obj["type"] = nlohmann::json(value.type);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_user_id)) {
        obj["user_id"] = nlohmann::json(value.user_id);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_thread_id)) {
        obj["thread_id"] = nlohmann::json(value.thread_id);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_role)) {
        obj["role"] = nlohmann::json(value.role);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_name)) {
        if (value.name.has_value()) {
            obj["name"] = nlohmann::json(*value.name);
        } else {
            obj["name"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_content)) {
        obj["content"] = [&]() { const auto& opt = (value.content); return opt.has_value() ? toJson_MessageResponseContent(*opt) : nlohmann::json(nullptr); }();
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_tool_calls)) {
        if (value.tool_calls.has_value()) {
            obj["tool_calls"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.tool_calls)) { a.push_back(toJson(el)); } return a; }();
        } else {
            obj["tool_calls"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_tool_call_id)) {
        if (value.tool_call_id.has_value()) {
            obj["tool_call_id"] = nlohmann::json(*value.tool_call_id);
        } else {
            obj["tool_call_id"] = nullptr;
        }
    }
    if (value.provider.has_value()) {
        if (value.provider->value.has_value()) {
            obj["provider"] = nlohmann::json(*value.provider->value);
        } else {
            obj["provider"] = nullptr;
        }
    }
    if (value.model.has_value()) {
        if (value.model->value.has_value()) {
            obj["model"] = nlohmann::json(*value.model->value);
        } else {
            obj["model"] = nullptr;
        }
    }
    if (value.cost.has_value()) {
        if (value.cost->value.has_value()) {
            obj["cost"] = nlohmann::json(*value.cost->value);
        } else {
            obj["cost"] = nullptr;
        }
    }
    if (value.workflow_id.has_value()) {
        if (value.workflow_id->value.has_value()) {
            obj["workflow_id"] = nlohmann::json(*value.workflow_id->value);
        } else {
            obj["workflow_id"] = nullptr;
        }
    }
    if (value.agent_execution_id.has_value()) {
        if (value.agent_execution_id->value.has_value()) {
            obj["agent_execution_id"] = nlohmann::json(*value.agent_execution_id->value);
        } else {
            obj["agent_execution_id"] = nullptr;
        }
    }
    if (value.execution_event_type.has_value()) {
        if (value.execution_event_type->value.has_value()) {
            obj["execution_event_type"] = nlohmann::json(*value.execution_event_type->value);
        } else {
            obj["execution_event_type"] = nullptr;
        }
    }
    if (value.workflow_target.has_value()) {
        if (value.workflow_target->value.has_value()) {
            obj["workflow_target"] = nlohmann::json(*value.workflow_target->value);
        } else {
            obj["workflow_target"] = nullptr;
        }
    }
    if (value.media_generation.has_value()) {
        if (value.media_generation->value.has_value()) {
            obj["media_generation"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.media_generation->value)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["media_generation"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_created_at)) {
        obj["created_at"] = nlohmann::json(value.created_at);
    }
    if (!value.omittedFields_.test(MessageResponse::kOmitted_updated_at)) {
        obj["updated_at"] = nlohmann::json(value.updated_at);
    }
    return obj;
}

nlohmann::json toJson(const MessageResponse& value) { return toJson_MessageResponse(value); }

ListOutput fromJson_ListOutput(const nlohmann::json& obj) {
    ListOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "messages") {
            if (val.is_array()) {
                out.messages = [&]() { std::vector<MessageResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_MessageResponse(el)); } return v; }();
                out.omittedFields_.reset(ListOutput::kOmitted_messages);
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
    if (!value.omittedFields_.test(ListOutput::kOmitted_messages)) {
        obj["messages"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.messages)) { a.push_back(toJson_MessageResponse(el)); } return a; }();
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

}  // namespace nodetool::protocol::messages
