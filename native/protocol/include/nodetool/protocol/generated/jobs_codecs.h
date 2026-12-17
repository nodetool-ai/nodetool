// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jobs)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/jobs_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::jobs {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

JobResponse fromJson_JobResponse(const nlohmann::json& obj);
nlohmann::json toJson(const JobResponse& value);
nlohmann::json toJson_JobResponse(const JobResponse& value);
ListOutput fromJson_ListOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ListOutput& value);
nlohmann::json toJson_ListOutput(const ListOutput& value);

}  // namespace nodetool::protocol::jobs
