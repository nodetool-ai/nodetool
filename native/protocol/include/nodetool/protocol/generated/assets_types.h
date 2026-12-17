// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (assets)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use assets_validators.h for strict Zod-compatible validation before decoding.): 0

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

namespace nodetool::protocol::assets {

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

struct AssetResponse;
struct ListOutput;

enum class VideoProxyStatus {
    None,
    Queued,
    Running,
    Ready,
    Failed,
};
std::string_view toJsonString(VideoProxyStatus value) noexcept;
std::optional<VideoProxyStatus> fromJsonString_VideoProxyStatus(std::string_view value) noexcept;

struct AssetResponse {
    std::string id{};
    std::string user_id{};
    std::optional<std::string> workflow_id{};
    std::optional<std::string> parent_id{};
    std::string name{};
    std::string content_type{};
    std::optional<double> size{};
    std::optional<std::map<std::string, OpaqueJson>> metadata{};
    std::optional<std::string> sketch_document_id{};
    std::string created_at{};
    std::optional<std::string> updated_at{};
    std::optional<std::string> get_url{};
    std::optional<std::string> thumb_url{};
    std::optional<double> duration{};
    std::optional<std::string> node_id{};
    std::optional<std::string> job_id{};
    std::optional<Nullable<std::string>> timeline_id{};
    std::optional<std::string> project_id{};
    std::optional<bool> favorite{};
    std::optional<bool> offline{};
    std::optional<bool> linked{};
    std::optional<std::string> workspace_path{};
    std::optional<VideoProxyStatus> proxy_status{};
    std::optional<Nullable<std::string>> proxy_url{};
    std::optional<Nullable<std::string>> local_path{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_user_id = 1;
    static constexpr std::size_t kOmitted_workflow_id = 2;
    static constexpr std::size_t kOmitted_parent_id = 3;
    static constexpr std::size_t kOmitted_name = 4;
    static constexpr std::size_t kOmitted_content_type = 5;
    static constexpr std::size_t kOmitted_size = 6;
    static constexpr std::size_t kOmitted_metadata = 7;
    static constexpr std::size_t kOmitted_sketch_document_id = 8;
    static constexpr std::size_t kOmitted_created_at = 9;
    static constexpr std::size_t kOmitted_get_url = 10;
    static constexpr std::size_t kOmitted_thumb_url = 11;
    static constexpr std::size_t kOmitted_duration = 12;
    static constexpr std::size_t kOmitted_node_id = 13;
    static constexpr std::size_t kOmitted_job_id = 14;
    std::bitset<15> omittedFields_{};

    bool operator==(const AssetResponse&) const = default;
};

struct ListOutput {
    std::vector<AssetResponse> assets{};
    std::optional<std::string> next{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_assets = 0;
    static constexpr std::size_t kOmitted_next = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ListOutput&) const = default;
};

}  // namespace nodetool::protocol::assets
