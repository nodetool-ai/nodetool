// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (assets)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/assets_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::assets {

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

std::string_view toJsonString(VideoProxyStatus value) noexcept {
    switch (value) {
    case VideoProxyStatus::None: return "none";
    case VideoProxyStatus::Queued: return "queued";
    case VideoProxyStatus::Running: return "running";
    case VideoProxyStatus::Ready: return "ready";
    case VideoProxyStatus::Failed: return "failed";
    }
    return "";
}

std::optional<VideoProxyStatus> fromJsonString_VideoProxyStatus(std::string_view value) noexcept {
    if (value == "none") return VideoProxyStatus::None;
    if (value == "queued") return VideoProxyStatus::Queued;
    if (value == "running") return VideoProxyStatus::Running;
    if (value == "ready") return VideoProxyStatus::Ready;
    if (value == "failed") return VideoProxyStatus::Failed;
    return std::nullopt;
}

AssetResponse fromJson_AssetResponse(const nlohmann::json& obj) {
    AssetResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(AssetResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "user_id") {
            if (val.is_string()) {
                out.user_id = val.get<std::string>();
                out.omittedFields_.reset(AssetResponse::kOmitted_user_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workflow_id") {
            if (val.is_null()) {
                out.workflow_id = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_workflow_id);
            } else {
                if (val.is_string()) {
                    out.workflow_id = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_workflow_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "parent_id") {
            if (val.is_null()) {
                out.parent_id = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_parent_id);
            } else {
                if (val.is_string()) {
                    out.parent_id = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_parent_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(AssetResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "content_type") {
            if (val.is_string()) {
                out.content_type = val.get<std::string>();
                out.omittedFields_.reset(AssetResponse::kOmitted_content_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "size") {
            if (val.is_null()) {
                out.size = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_size);
            } else {
                if (val.is_number()) {
                    out.size = val.get<double>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_size);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "metadata") {
            if (val.is_null()) {
                out.metadata = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_metadata);
            } else {
                if (val.is_object()) {
                    out.metadata = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                    out.omittedFields_.reset(AssetResponse::kOmitted_metadata);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "sketch_document_id") {
            if (val.is_null()) {
                out.sketch_document_id = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_sketch_document_id);
            } else {
                if (val.is_string()) {
                    out.sketch_document_id = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_sketch_document_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "created_at") {
            if (val.is_string()) {
                out.created_at = val.get<std::string>();
                out.omittedFields_.reset(AssetResponse::kOmitted_created_at);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updated_at") {
            if (val.is_string()) {
                out.updated_at = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "get_url") {
            if (val.is_null()) {
                out.get_url = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_get_url);
            } else {
                if (val.is_string()) {
                    out.get_url = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_get_url);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "thumb_url") {
            if (val.is_null()) {
                out.thumb_url = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_thumb_url);
            } else {
                if (val.is_string()) {
                    out.thumb_url = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_thumb_url);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "duration") {
            if (val.is_null()) {
                out.duration = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_duration);
            } else {
                if (val.is_number()) {
                    out.duration = val.get<double>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_duration);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "node_id") {
            if (val.is_null()) {
                out.node_id = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_node_id);
            } else {
                if (val.is_string()) {
                    out.node_id = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_node_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "job_id") {
            if (val.is_null()) {
                out.job_id = std::nullopt;
                out.omittedFields_.reset(AssetResponse::kOmitted_job_id);
            } else {
                if (val.is_string()) {
                    out.job_id = val.get<std::string>();
                    out.omittedFields_.reset(AssetResponse::kOmitted_job_id);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "timeline_id") {
            if (val.is_null()) {
                out.timeline_id = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.timeline_id = Nullable<std::string>{val.get<std::string>()};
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
        else if (key == "favorite") {
            if (val.is_boolean()) {
                out.favorite = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "offline") {
            if (val.is_boolean()) {
                out.offline = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "linked") {
            if (val.is_boolean()) {
                out.linked = val.get<bool>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "workspace_path") {
            if (val.is_string()) {
                out.workspace_path = val.get<std::string>();
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "proxy_status") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_VideoProxyStatus(val.get_ref<const std::string&>())) {
                    out.proxy_status = *parsed;
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "proxy_url") {
            if (val.is_null()) {
                out.proxy_url = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.proxy_url = Nullable<std::string>{val.get<std::string>()};
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "local_path") {
            if (val.is_null()) {
                out.local_path = Nullable<std::string>{std::nullopt};
            } else {
                if (val.is_string()) {
                    out.local_path = Nullable<std::string>{val.get<std::string>()};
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

nlohmann::json toJson_AssetResponse(const AssetResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_user_id)) {
        obj["user_id"] = nlohmann::json(value.user_id);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_workflow_id)) {
        if (value.workflow_id.has_value()) {
            obj["workflow_id"] = nlohmann::json(*value.workflow_id);
        } else {
            obj["workflow_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_parent_id)) {
        if (value.parent_id.has_value()) {
            obj["parent_id"] = nlohmann::json(*value.parent_id);
        } else {
            obj["parent_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_content_type)) {
        obj["content_type"] = nlohmann::json(value.content_type);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_size)) {
        if (value.size.has_value()) {
            obj["size"] = nlohmann::json(*value.size);
        } else {
            obj["size"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_metadata)) {
        if (value.metadata.has_value()) {
            obj["metadata"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.metadata)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["metadata"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_sketch_document_id)) {
        if (value.sketch_document_id.has_value()) {
            obj["sketch_document_id"] = nlohmann::json(*value.sketch_document_id);
        } else {
            obj["sketch_document_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_created_at)) {
        obj["created_at"] = nlohmann::json(value.created_at);
    }
    if (value.updated_at.has_value()) {
        obj["updated_at"] = nlohmann::json(*value.updated_at);
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_get_url)) {
        if (value.get_url.has_value()) {
            obj["get_url"] = nlohmann::json(*value.get_url);
        } else {
            obj["get_url"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_thumb_url)) {
        if (value.thumb_url.has_value()) {
            obj["thumb_url"] = nlohmann::json(*value.thumb_url);
        } else {
            obj["thumb_url"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_duration)) {
        if (value.duration.has_value()) {
            obj["duration"] = nlohmann::json(*value.duration);
        } else {
            obj["duration"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_node_id)) {
        if (value.node_id.has_value()) {
            obj["node_id"] = nlohmann::json(*value.node_id);
        } else {
            obj["node_id"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(AssetResponse::kOmitted_job_id)) {
        if (value.job_id.has_value()) {
            obj["job_id"] = nlohmann::json(*value.job_id);
        } else {
            obj["job_id"] = nullptr;
        }
    }
    if (value.timeline_id.has_value()) {
        if (value.timeline_id->value.has_value()) {
            obj["timeline_id"] = nlohmann::json(*value.timeline_id->value);
        } else {
            obj["timeline_id"] = nullptr;
        }
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (value.favorite.has_value()) {
        obj["favorite"] = nlohmann::json(*value.favorite);
    }
    if (value.offline.has_value()) {
        obj["offline"] = nlohmann::json(*value.offline);
    }
    if (value.linked.has_value()) {
        obj["linked"] = nlohmann::json(*value.linked);
    }
    if (value.workspace_path.has_value()) {
        obj["workspace_path"] = nlohmann::json(*value.workspace_path);
    }
    if (value.proxy_status.has_value()) {
        obj["proxy_status"] = nlohmann::json(std::string(toJsonString(*value.proxy_status)));
    }
    if (value.proxy_url.has_value()) {
        if (value.proxy_url->value.has_value()) {
            obj["proxy_url"] = nlohmann::json(*value.proxy_url->value);
        } else {
            obj["proxy_url"] = nullptr;
        }
    }
    if (value.local_path.has_value()) {
        if (value.local_path->value.has_value()) {
            obj["local_path"] = nlohmann::json(*value.local_path->value);
        } else {
            obj["local_path"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const AssetResponse& value) { return toJson_AssetResponse(value); }

ListOutput fromJson_ListOutput(const nlohmann::json& obj) {
    ListOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assets") {
            if (val.is_array()) {
                out.assets = [&]() { std::vector<AssetResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_AssetResponse(el)); } return v; }();
                out.omittedFields_.reset(ListOutput::kOmitted_assets);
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
    if (!value.omittedFields_.test(ListOutput::kOmitted_assets)) {
        obj["assets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assets)) { a.push_back(toJson_AssetResponse(el)); } return a; }();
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

}  // namespace nodetool::protocol::assets
