#pragma once

#include <nodetool/protocol/generated/assets_types.h>
#include <nodetool/protocol/generated/jobs_types.h>
#include <nodetool/protocol/generated/messages_types.h>
#include <nodetool/protocol/generated/projects_types.h>
#include <nodetool/protocol/generated/threads_types.h>
#include <nodetool/protocol/generated/workflows_types.h>
#include <nodetool/rows/rows.h>

#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::rows {

// Generated protocol row DTOs (immutable value types, safe to move across threads).
using Asset = protocol::assets::AssetResponse;
using AssetPage = protocol::assets::ListOutput;
using Project = protocol::projects::ProjectResponse;
using Job = protocol::jobs::JobResponse;
using JobPage = protocol::jobs::ListOutput;
using Thread = protocol::threads::ThreadResponse;
using ThreadPage = protocol::threads::ListOutput;
using Message = protocol::messages::MessageResponse;
using MessagePage = protocol::messages::ListOutput;
using Workflow = protocol::workflows::WorkflowResponse;
using WorkflowPage = protocol::workflows::ListOutput;

// Decoded project list page. Mirrors the generated ListOutput shape while
// accepting raw JSON arrays (LocalRows / ServerRows) and FakeRows {"items":[...]}.
struct ProjectPage {
    std::vector<Project> projects{};
    std::optional<std::string> next{};

    bool operator==(const ProjectPage&) const = default;
};

// Typed JSON decoders backed by nodetool_protocol_rows codecs.
// Stateless and thread-safe. Existing Bytes APIs on Rows remain unchanged.
//
// Error mapping:
// - JSON literal "null" (absent row from Rows::get or foreign-thread message list) -> Errc::NotFound
// - Malformed JSON, unexpected root type, or codec parse failure -> Errc::Corrupt

Result<Asset> decodeAsset(std::span<const std::byte> json);
Result<Asset> decodeAsset(const Bytes& bytes);
Result<Asset> decodeAsset(std::string_view json);

Result<AssetPage> decodeAssetPage(std::span<const std::byte> json);
Result<AssetPage> decodeAssetPage(const Bytes& bytes);
Result<AssetPage> decodeAssetPage(std::string_view json);
Result<AssetPage> decodeAssetPage(const RowPage& page);

Result<Project> decodeProject(std::span<const std::byte> json);
Result<Project> decodeProject(const Bytes& bytes);
Result<Project> decodeProject(std::string_view json);

Result<ProjectPage> decodeProjectPage(std::span<const std::byte> json);
Result<ProjectPage> decodeProjectPage(const Bytes& bytes);
Result<ProjectPage> decodeProjectPage(std::string_view json);
Result<ProjectPage> decodeProjectPage(const RowPage& page);

Result<Job> decodeJob(std::span<const std::byte> json);
Result<Job> decodeJob(const Bytes& bytes);
Result<Job> decodeJob(std::string_view json);

Result<JobPage> decodeJobPage(std::span<const std::byte> json);
Result<JobPage> decodeJobPage(const Bytes& bytes);
Result<JobPage> decodeJobPage(std::string_view json);
Result<JobPage> decodeJobPage(const RowPage& page);

Result<Thread> decodeThread(std::span<const std::byte> json);
Result<Thread> decodeThread(const Bytes& bytes);
Result<Thread> decodeThread(std::string_view json);

Result<ThreadPage> decodeThreadPage(std::span<const std::byte> json);
Result<ThreadPage> decodeThreadPage(const Bytes& bytes);
Result<ThreadPage> decodeThreadPage(std::string_view json);
Result<ThreadPage> decodeThreadPage(const RowPage& page);

Result<Message> decodeMessage(std::span<const std::byte> json);
Result<Message> decodeMessage(const Bytes& bytes);
Result<Message> decodeMessage(std::string_view json);

Result<MessagePage> decodeMessagePage(std::span<const std::byte> json);
Result<MessagePage> decodeMessagePage(const Bytes& bytes);
Result<MessagePage> decodeMessagePage(std::string_view json);
Result<MessagePage> decodeMessagePage(const RowPage& page);

Result<Workflow> decodeWorkflow(std::span<const std::byte> json);
Result<Workflow> decodeWorkflow(const Bytes& bytes);
Result<Workflow> decodeWorkflow(std::string_view json);

Result<WorkflowPage> decodeWorkflowPage(std::span<const std::byte> json);
Result<WorkflowPage> decodeWorkflowPage(const Bytes& bytes);
Result<WorkflowPage> decodeWorkflowPage(std::string_view json);
Result<WorkflowPage> decodeWorkflowPage(const RowPage& page);

} // namespace nodetool::rows
