// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (threads)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use threads_validators.h for strict Zod-compatible validation before decoding.): 0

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

namespace nodetool::protocol::threads {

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

struct ThreadResponse;
struct ListOutput;

enum class ThreadKind {
    Chat,
    Create,
};
std::string_view toJsonString(ThreadKind value) noexcept;
std::optional<ThreadKind> fromJsonString_ThreadKind(std::string_view value) noexcept;

struct ThreadResponse {
    std::string id{};
    std::string user_id{};
    std::optional<std::string> project_id{};
    std::optional<Nullable<std::string>> workflow_id{};
    std::optional<std::string> title{};
    std::optional<ThreadKind> kind{};
    std::string created_at{};
    std::string updated_at{};
    std::optional<Nullable<std::string>> etag{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_user_id = 1;
    static constexpr std::size_t kOmitted_title = 2;
    static constexpr std::size_t kOmitted_created_at = 3;
    static constexpr std::size_t kOmitted_updated_at = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ThreadResponse&) const = default;
};

struct ListOutput {
    std::vector<ThreadResponse> threads{};
    std::optional<std::string> next{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_threads = 0;
    static constexpr std::size_t kOmitted_next = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ListOutput&) const = default;
};

}  // namespace nodetool::protocol::threads
