// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (projects)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/projects_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::projects {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

ProjectFolderMoving fromJson_ProjectFolderMoving(const nlohmann::json& obj);
nlohmann::json toJson(const ProjectFolderMoving& value);
nlohmann::json toJson_ProjectFolderMoving(const ProjectFolderMoving& value);
ProjectFolder fromJson_ProjectFolder(const nlohmann::json& obj);
nlohmann::json toJson(const ProjectFolder& value);
nlohmann::json toJson_ProjectFolder(const ProjectFolder& value);
ProjectResponse fromJson_ProjectResponse(const nlohmann::json& obj);
nlohmann::json toJson(const ProjectResponse& value);
nlohmann::json toJson_ProjectResponse(const ProjectResponse& value);

}  // namespace nodetool::protocol::projects
