// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (messages)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use messages_validators.h for strict Zod-compatible validation before decoding.): 0

#pragma once

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nodetool::protocol::messages {

// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).
// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.
struct OpaqueJson {
    std::string raw = "null";
    bool operator==(const OpaqueJson&) const = default;
    bool isNull() const noexcept { return raw.empty() || raw == "null"; }
    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }
};

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

struct MessageResponse;
struct ListOutput;

using MessageResponseContent = std::variant<std::string, std::vector<OpaqueJson>, std::map<std::string, OpaqueJson>, OpaqueJson>;

struct MessageResponse {
    std::string type{};
    std::string id{};
    std::string user_id{};
    std::string thread_id{};
    std::string role{};
    std::optional<std::string> name{};
    std::optional<MessageResponseContent> content{};
    std::optional<std::vector<OpaqueJson>> tool_calls{};
    std::optional<std::string> tool_call_id{};
    std::optional<Nullable<std::string>> provider{};
    std::optional<Nullable<std::string>> model{};
    std::optional<Nullable<double>> cost{};
    std::optional<Nullable<std::string>> workflow_id{};
    std::optional<Nullable<std::string>> agent_execution_id{};
    std::optional<Nullable<std::string>> execution_event_type{};
    std::optional<Nullable<std::string>> workflow_target{};
    std::optional<Nullable<std::map<std::string, OpaqueJson>>> media_generation{};
    std::string created_at{};
    std::string updated_at{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_user_id = 2;
    static constexpr std::size_t kOmitted_thread_id = 3;
    static constexpr std::size_t kOmitted_role = 4;
    static constexpr std::size_t kOmitted_name = 5;
    static constexpr std::size_t kOmitted_content = 6;
    static constexpr std::size_t kOmitted_tool_calls = 7;
    static constexpr std::size_t kOmitted_tool_call_id = 8;
    static constexpr std::size_t kOmitted_created_at = 9;
    static constexpr std::size_t kOmitted_updated_at = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const MessageResponse&) const = default;
};

struct ListOutput {
    std::vector<MessageResponse> messages{};
    std::optional<std::string> next{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_messages = 0;
    static constexpr std::size_t kOmitted_next = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ListOutput&) const = default;
};

}  // namespace nodetool::protocol::messages
