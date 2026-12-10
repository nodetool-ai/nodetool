// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (messages)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

#pragma once

#include <nodetool/protocol/generated/messages_types.h>
#include <nlohmann/json.hpp>

namespace nodetool::protocol::messages {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val);
nlohmann::json toJson(const OpaqueJson& val);

MessageResponseContent fromJson_MessageResponseContent(const nlohmann::json& val);
nlohmann::json toJson_MessageResponseContent(const MessageResponseContent& val);
nlohmann::json toJson(const MessageResponseContent& val);
MessageResponse fromJson_MessageResponse(const nlohmann::json& obj);
nlohmann::json toJson(const MessageResponse& value);
nlohmann::json toJson_MessageResponse(const MessageResponse& value);
ListOutput fromJson_ListOutput(const nlohmann::json& obj);
nlohmann::json toJson(const ListOutput& value);
nlohmann::json toJson_ListOutput(const ListOutput& value);

}  // namespace nodetool::protocol::messages
