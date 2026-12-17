// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (projects)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/projects_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::projects {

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

std::string_view toJsonString(ProjectFolderOrigin value) noexcept {
    switch (value) {
    case ProjectFolderOrigin::Created: return "created";
    case ProjectFolderOrigin::Adopted: return "adopted";
    }
    return "";
}

std::optional<ProjectFolderOrigin> fromJsonString_ProjectFolderOrigin(std::string_view value) noexcept {
    if (value == "created") return ProjectFolderOrigin::Created;
    if (value == "adopted") return ProjectFolderOrigin::Adopted;
    return std::nullopt;
}

std::string_view toJsonString(ProjectFolderDeletePlan value) noexcept {
    switch (value) {
    case ProjectFolderDeletePlan::Trash: return "trash";
    case ProjectFolderDeletePlan::Remove: return "remove";
    case ProjectFolderDeletePlan::Keep: return "keep";
    }
    return "";
}

std::optional<ProjectFolderDeletePlan> fromJsonString_ProjectFolderDeletePlan(std::string_view value) noexcept {
    if (value == "trash") return ProjectFolderDeletePlan::Trash;
    if (value == "remove") return ProjectFolderDeletePlan::Remove;
    if (value == "keep") return ProjectFolderDeletePlan::Keep;
    return std::nullopt;
}

ProjectFolderMoving fromJson_ProjectFolderMoving(const nlohmann::json& obj) {
    ProjectFolderMoving out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "done") {
            if (val.is_number()) {
                out.done = detail::toInt64(val);
                out.omittedFields_.reset(ProjectFolderMoving::kOmitted_done);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "total") {
            if (val.is_number()) {
                out.total = detail::toInt64(val);
                out.omittedFields_.reset(ProjectFolderMoving::kOmitted_total);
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

nlohmann::json toJson_ProjectFolderMoving(const ProjectFolderMoving& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProjectFolderMoving::kOmitted_done)) {
        obj["done"] = nlohmann::json(value.done);
    }
    if (!value.omittedFields_.test(ProjectFolderMoving::kOmitted_total)) {
        obj["total"] = nlohmann::json(value.total);
    }
    return obj;
}

nlohmann::json toJson(const ProjectFolderMoving& value) { return toJson_ProjectFolderMoving(value); }

ProjectFolder fromJson_ProjectFolder(const nlohmann::json& obj) {
    ProjectFolder out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "workspace_id") {
            if (val.is_string()) {
                out.workspace_id = val.get<std::string>();
                out.omittedFields_.reset(ProjectFolder::kOmitted_workspace_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "path") {
            if (val.is_null()) {
                out.path = std::nullopt;
                out.omittedFields_.reset(ProjectFolder::kOmitted_path);
            } else {
                if (val.is_string()) {
                    out.path = val.get<std::string>();
                    out.omittedFields_.reset(ProjectFolder::kOmitted_path);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "origin") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProjectFolderOrigin(val.get_ref<const std::string&>())) {
                    out.origin = *parsed;
                    out.omittedFields_.reset(ProjectFolder::kOmitted_origin);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "is_accessible") {
            if (val.is_boolean()) {
                out.is_accessible = val.get<bool>();
                out.omittedFields_.reset(ProjectFolder::kOmitted_is_accessible);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "on_delete") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_ProjectFolderDeletePlan(val.get_ref<const std::string&>())) {
                    out.on_delete = *parsed;
                    out.omittedFields_.reset(ProjectFolder::kOmitted_on_delete);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "moving") {
            if (val.is_null()) {
                out.moving = Nullable<ProjectFolderMoving>{std::nullopt};
            } else {
                if (val.is_object()) {
                    out.moving = Nullable<ProjectFolderMoving>{fromJson_ProjectFolderMoving(val)};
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

nlohmann::json toJson_ProjectFolder(const ProjectFolder& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProjectFolder::kOmitted_workspace_id)) {
        obj["workspace_id"] = nlohmann::json(value.workspace_id);
    }
    if (!value.omittedFields_.test(ProjectFolder::kOmitted_path)) {
        if (value.path.has_value()) {
            obj["path"] = nlohmann::json(*value.path);
        } else {
            obj["path"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ProjectFolder::kOmitted_origin)) {
        obj["origin"] = nlohmann::json(std::string(toJsonString(value.origin)));
    }
    if (!value.omittedFields_.test(ProjectFolder::kOmitted_is_accessible)) {
        obj["is_accessible"] = nlohmann::json(value.is_accessible);
    }
    if (!value.omittedFields_.test(ProjectFolder::kOmitted_on_delete)) {
        obj["on_delete"] = nlohmann::json(std::string(toJsonString(value.on_delete)));
    }
    if (value.moving.has_value()) {
        if (value.moving->value.has_value()) {
            obj["moving"] = toJson_ProjectFolderMoving(*value.moving->value);
        } else {
            obj["moving"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const ProjectFolder& value) { return toJson_ProjectFolder(value); }

ProjectResponse fromJson_ProjectResponse(const nlohmann::json& obj) {
    ProjectResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_name);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_kind);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "isPersonal") {
            if (val.is_boolean()) {
                out.isPersonal = val.get<bool>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_isPersonal);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "archivedAt") {
            if (val.is_null()) {
                out.archivedAt = std::nullopt;
                out.omittedFields_.reset(ProjectResponse::kOmitted_archivedAt);
            } else {
                if (val.is_string()) {
                    out.archivedAt = val.get<std::string>();
                    out.omittedFields_.reset(ProjectResponse::kOmitted_archivedAt);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "threadId") {
            if (val.is_null()) {
                out.threadId = std::nullopt;
                out.omittedFields_.reset(ProjectResponse::kOmitted_threadId);
            } else {
                if (val.is_string()) {
                    out.threadId = val.get<std::string>();
                    out.omittedFields_.reset(ProjectResponse::kOmitted_threadId);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "folder") {
            if (val.is_null()) {
                out.folder = std::nullopt;
                out.omittedFields_.reset(ProjectResponse::kOmitted_folder);
            } else {
                if (val.is_object()) {
                    out.folder = fromJson_ProjectFolder(val);
                    out.omittedFields_.reset(ProjectResponse::kOmitted_folder);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "createdAt") {
            if (val.is_string()) {
                out.createdAt = val.get<std::string>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_createdAt);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "updatedAt") {
            if (val.is_string()) {
                out.updatedAt = val.get<std::string>();
                out.omittedFields_.reset(ProjectResponse::kOmitted_updatedAt);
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

nlohmann::json toJson_ProjectResponse(const ProjectResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_isPersonal)) {
        obj["isPersonal"] = nlohmann::json(value.isPersonal);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_archivedAt)) {
        if (value.archivedAt.has_value()) {
            obj["archivedAt"] = nlohmann::json(*value.archivedAt);
        } else {
            obj["archivedAt"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_threadId)) {
        if (value.threadId.has_value()) {
            obj["threadId"] = nlohmann::json(*value.threadId);
        } else {
            obj["threadId"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_folder)) {
        if (value.folder.has_value()) {
            obj["folder"] = toJson_ProjectFolder(*value.folder);
        } else {
            obj["folder"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_createdAt)) {
        obj["createdAt"] = nlohmann::json(value.createdAt);
    }
    if (!value.omittedFields_.test(ProjectResponse::kOmitted_updatedAt)) {
        obj["updatedAt"] = nlohmann::json(value.updatedAt);
    }
    return obj;
}

nlohmann::json toJson(const ProjectResponse& value) { return toJson_ProjectResponse(value); }

}  // namespace nodetool::protocol::projects
