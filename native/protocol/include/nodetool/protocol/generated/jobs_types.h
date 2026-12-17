// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (jobs)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use jobs_validators.h for strict Zod-compatible validation before decoding.): 0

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

namespace nodetool::protocol::jobs {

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

struct JobResponse;
struct ListOutput;

struct JobResponse {
    std::string id{};
    std::string user_id{};
    std::optional<std::string> project_id{};
    std::string job_type{};
    std::string status{};
    std::optional<std::string> name{};
    std::string workflow_id{};
    std::optional<std::string> started_at{};
    std::optional<std::string> finished_at{};
    std::optional<std::string> error{};
    std::optional<double> cost{};
    std::optional<std::map<std::string, OpaqueJson>> outputs{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_user_id = 1;
    static constexpr std::size_t kOmitted_job_type = 2;
    static constexpr std::size_t kOmitted_status = 3;
    static constexpr std::size_t kOmitted_name = 4;
    static constexpr std::size_t kOmitted_workflow_id = 5;
    static constexpr std::size_t kOmitted_started_at = 6;
    static constexpr std::size_t kOmitted_finished_at = 7;
    static constexpr std::size_t kOmitted_error = 8;
    static constexpr std::size_t kOmitted_cost = 9;
    static constexpr std::size_t kOmitted_outputs = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const JobResponse&) const = default;
};

struct ListOutput {
    std::vector<JobResponse> jobs{};
    std::optional<std::string> next_start_key{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_jobs = 0;
    static constexpr std::size_t kOmitted_next_start_key = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ListOutput&) const = default;
};

}  // namespace nodetool::protocol::jobs
