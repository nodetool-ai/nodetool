// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (assets)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/assets_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::assets {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

AssetResponse fromJson_AssetResponse(const nlohmann::json& obj);
nlohmann::json toJson(const AssetResponse& value);
nlohmann::json toJson_AssetResponse(const AssetResponse& value);
ListOutput fromJson_ListOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ListOutput& value);
nlohmann::json toJson_ListOutput(const ListOutput& value);

}  // namespace nodetool::protocol::assets
