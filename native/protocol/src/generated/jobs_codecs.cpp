// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jobs)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#include <nodetool/protocol/generated/jobs_codecs.h>

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::protocol::jobs {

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

JobResponse fromJson_JobResponse(const nlohmann::json& obj) {
    JobResponse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(JobResponse::kOmitted_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "user_id") {
            if (val.is_string()) {
                out.user_id = val.get<std::string>();
                out.omittedFields_.reset(JobResponse::kOmitted_user_id);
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
        else if (key == "job_type") {
            if (val.is_string()) {
                out.job_type = val.get<std::string>();
                out.omittedFields_.reset(JobResponse::kOmitted_job_type);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "status") {
            if (val.is_string()) {
                out.status = val.get<std::string>();
                out.omittedFields_.reset(JobResponse::kOmitted_status);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "name") {
            if (val.is_null()) {
                out.name = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_name);
            } else {
                if (val.is_string()) {
                    out.name = val.get<std::string>();
                    out.omittedFields_.reset(JobResponse::kOmitted_name);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "workflow_id") {
            if (val.is_string()) {
                out.workflow_id = val.get<std::string>();
                out.omittedFields_.reset(JobResponse::kOmitted_workflow_id);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "started_at") {
            if (val.is_null()) {
                out.started_at = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_started_at);
            } else {
                if (val.is_string()) {
                    out.started_at = val.get<std::string>();
                    out.omittedFields_.reset(JobResponse::kOmitted_started_at);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "finished_at") {
            if (val.is_null()) {
                out.finished_at = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_finished_at);
            } else {
                if (val.is_string()) {
                    out.finished_at = val.get<std::string>();
                    out.omittedFields_.reset(JobResponse::kOmitted_finished_at);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "error") {
            if (val.is_null()) {
                out.error = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_error);
            } else {
                if (val.is_string()) {
                    out.error = val.get<std::string>();
                    out.omittedFields_.reset(JobResponse::kOmitted_error);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "cost") {
            if (val.is_null()) {
                out.cost = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_cost);
            } else {
                if (val.is_number()) {
                    out.cost = val.get<double>();
                    out.omittedFields_.reset(JobResponse::kOmitted_cost);
                } else {
                    out.extras[key] = fromJson_OpaqueJson(val);
                }
            }
        }
        else if (key == "outputs") {
            if (val.is_null()) {
                out.outputs = std::nullopt;
                out.omittedFields_.reset(JobResponse::kOmitted_outputs);
            } else {
                if (val.is_object()) {
                    out.outputs = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                    out.omittedFields_.reset(JobResponse::kOmitted_outputs);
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

nlohmann::json toJson_JobResponse(const JobResponse& value) {
    nlohmann::json obj = nlohmann::json::object();
    for (const auto& [ek, ev] : value.extras) {
        obj[ek] = toJson(ev);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_user_id)) {
        obj["user_id"] = nlohmann::json(value.user_id);
    }
    if (value.project_id.has_value()) {
        obj["project_id"] = nlohmann::json(*value.project_id);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_job_type)) {
        obj["job_type"] = nlohmann::json(value.job_type);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_status)) {
        obj["status"] = nlohmann::json(value.status);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_name)) {
        if (value.name.has_value()) {
            obj["name"] = nlohmann::json(*value.name);
        } else {
            obj["name"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_workflow_id)) {
        obj["workflow_id"] = nlohmann::json(value.workflow_id);
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_started_at)) {
        if (value.started_at.has_value()) {
            obj["started_at"] = nlohmann::json(*value.started_at);
        } else {
            obj["started_at"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_finished_at)) {
        if (value.finished_at.has_value()) {
            obj["finished_at"] = nlohmann::json(*value.finished_at);
        } else {
            obj["finished_at"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_error)) {
        if (value.error.has_value()) {
            obj["error"] = nlohmann::json(*value.error);
        } else {
            obj["error"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_cost)) {
        if (value.cost.has_value()) {
            obj["cost"] = nlohmann::json(*value.cost);
        } else {
            obj["cost"] = nullptr;
        }
    }
    if (!value.omittedFields_.test(JobResponse::kOmitted_outputs)) {
        if (value.outputs.has_value()) {
            obj["outputs"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.outputs)) { o[mk] = toJson(mv); } return o; }();
        } else {
            obj["outputs"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const JobResponse& value) { return toJson_JobResponse(value); }

ListOutput fromJson_ListOutput(const nlohmann::json& obj) {
    ListOutput out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "jobs") {
            if (val.is_array()) {
                out.jobs = [&]() { std::vector<JobResponse> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_JobResponse(el)); } return v; }();
                out.omittedFields_.reset(ListOutput::kOmitted_jobs);
            } else {
                out.extras[key] = fromJson_OpaqueJson(val);
            }
        }
        else if (key == "next_start_key") {
            if (val.is_null()) {
                out.next_start_key = std::nullopt;
                out.omittedFields_.reset(ListOutput::kOmitted_next_start_key);
            } else {
                if (val.is_string()) {
                    out.next_start_key = val.get<std::string>();
                    out.omittedFields_.reset(ListOutput::kOmitted_next_start_key);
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
    if (!value.omittedFields_.test(ListOutput::kOmitted_jobs)) {
        obj["jobs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.jobs)) { a.push_back(toJson_JobResponse(el)); } return a; }();
    }
    if (!value.omittedFields_.test(ListOutput::kOmitted_next_start_key)) {
        if (value.next_start_key.has_value()) {
            obj["next_start_key"] = nlohmann::json(*value.next_start_key);
        } else {
            obj["next_start_key"] = nullptr;
        }
    }
    return obj;
}

nlohmann::json toJson(const ListOutput& value) { return toJson_ListOutput(value); }

}  // namespace nodetool::protocol::jobs
