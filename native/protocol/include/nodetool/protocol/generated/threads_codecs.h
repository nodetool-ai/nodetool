// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (threads)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/threads_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::threads {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

ThreadResponse fromJson_ThreadResponse(const nlohmann::json& obj);
nlohmann::json toJson(const ThreadResponse& value);
nlohmann::json toJson_ThreadResponse(const ThreadResponse& value);
ListOutput fromJson_ListOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ListOutput& value);
nlohmann::json toJson_ListOutput(const ListOutput& value);

}  // namespace nodetool::protocol::threads
