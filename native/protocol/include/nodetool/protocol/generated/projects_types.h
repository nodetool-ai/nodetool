// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/scripts/generate-protocol-cpp.ts (projects)
// Regenerate with: npx tsx packages/protocol/scripts/generate-protocol-cpp.ts

// Skipped refinements (Use projects_validators.h for strict Zod-compatible validation before decoding.): 0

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

namespace nodetool::protocol::projects {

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

struct ProjectFolderMoving;
struct ProjectFolder;
struct ProjectResponse;

enum class ProjectFolderOrigin {
    Created,
    Adopted,
};
std::string_view toJsonString(ProjectFolderOrigin value) noexcept;
std::optional<ProjectFolderOrigin> fromJsonString_ProjectFolderOrigin(std::string_view value) noexcept;

enum class ProjectFolderDeletePlan {
    Trash,
    Remove,
    Keep,
};
std::string_view toJsonString(ProjectFolderDeletePlan value) noexcept;
std::optional<ProjectFolderDeletePlan> fromJsonString_ProjectFolderDeletePlan(std::string_view value) noexcept;

struct ProjectFolderMoving {
    int64_t done{};
    int64_t total{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_done = 0;
    static constexpr std::size_t kOmitted_total = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const ProjectFolderMoving&) const = default;
};

struct ProjectFolder {
    std::string workspace_id{};
    std::optional<std::string> path{};
    ProjectFolderOrigin origin{};
    bool is_accessible{};
    ProjectFolderDeletePlan on_delete{};
    std::optional<Nullable<ProjectFolderMoving>> moving{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_workspace_id = 0;
    static constexpr std::size_t kOmitted_path = 1;
    static constexpr std::size_t kOmitted_origin = 2;
    static constexpr std::size_t kOmitted_is_accessible = 3;
    static constexpr std::size_t kOmitted_on_delete = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const ProjectFolder&) const = default;
};

struct ProjectResponse {
    std::string id{};
    std::string name{};
    std::string kind{};
    bool isPersonal = false;
    std::optional<std::string> archivedAt{};
    std::optional<std::string> threadId{};
    std::optional<ProjectFolder> folder{};
    std::string createdAt{};
    std::string updatedAt{};
    std::map<std::string, OpaqueJson> extras{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_kind = 2;
    static constexpr std::size_t kOmitted_isPersonal = 3;
    static constexpr std::size_t kOmitted_archivedAt = 4;
    static constexpr std::size_t kOmitted_threadId = 5;
    static constexpr std::size_t kOmitted_folder = 6;
    static constexpr std::size_t kOmitted_createdAt = 7;
    static constexpr std::size_t kOmitted_updatedAt = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const ProjectResponse&) const = default;
};

}  // namespace nodetool::protocol::projects
