#pragma once

#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/errors.h"

#include <nlohmann/json.hpp>

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Frame headers of daemon.md 4.3 to 4.7. Every struct is an immutable value.
// parse*() never throws: a header of the wrong shape is Errc::Invalid.
namespace nodetool::daemon::wire {

inline constexpr std::uint32_t kWireVersion = 2;

namespace capability {
inline constexpr std::string_view kDocumentsCore = "documents.core.v1";
inline constexpr std::string_view kDocumentsVersions = "documents.versions.v1";
// One version of a document: get, create, rename, delete and restore (7.1).
inline constexpr std::string_view kDocumentsVersionsWrite = "documents.versions.v2";
inline constexpr std::string_view kRowsRead = "rows.read.v1";
inline constexpr std::string_view kSettings = "settings.v1";
inline constexpr std::string_view kChanges = "changes.v1";
inline constexpr std::string_view kSecrets = "secrets.v1";
// Atomic insert-if-absent support on secrets.set (`ifAbsent: true` returning `{ created: boolean }`, TSB7).
inline constexpr std::string_view kSecretsIfAbsent = "secrets.if_absent.v1";
inline constexpr std::string_view kDocumentsLifecycle = "documents.lifecycle.v1";
// The one `updated` event of a timeline save carries the ops of the save (G2).
inline constexpr std::string_view kDocumentsOps = "documents.ops.v1";
// Live document operations, shared undo/redo, revision deltas, and write-free UI hints (D2 §4).
inline constexpr std::string_view kDocumentsLive = "documents.live.v1";
inline constexpr std::string_view kProjectsWrite = "projects.write.v1";
// Folder-creating projects.create RPC (stays in gap_store in v2 after legacy projects.write.v1 removal).
inline constexpr std::string_view kProjectsCreate = "projects.create.v1";
inline constexpr std::string_view kAssetsWrite = "assets.write.v1";
// assets.discard: the staging file of a handle that reached no import leaves (G1).
inline constexpr std::string_view kAssetsDiscard = "assets.discard.v1";
// assets.localPath: the absolute path of the file of an owned asset, for a trusted host (G5).
inline constexpr std::string_view kAssetsLocalPath = "assets.localPath.v1";
// The Library writes of the server's assets router (gap C1): assets.createFolder,
// assets.delete, assets.relinkExternal, and the name, parentId and favorite of
// assets.updateMetadata, also on a directory id.
inline constexpr std::string_view kAssetsManage = "assets.manage.v1";
// Unified asset operations (O1): extended stage/import/replaceBytes/updateMetadata/
// relinkExternal/localPath/rescan, createExternal/copyToProject/moveToProject/collectLinked,
// and paginated/recursive project directory listings.
inline constexpr std::string_view kAssetsUnified = "assets.unified.v1";
inline constexpr std::string_view kRowsWrite = "rows.write.v1";
// rows.put, rows.patch, rows.batch, and where and order of rows.list (7.2, gap C14).
inline constexpr std::string_view kRowsGeneric = "rows.generic.v1";
// Shipped workflow examples, graphs and thumbnails (workflows.examples, workflows.example, workflows.exampleThumbnail).
inline constexpr std::string_view kWorkflowExamples = "workflows.examples.v1";
// Run traces and span logs (runs.list, runs.get, runs.trace, runs.logs).
inline constexpr std::string_view kRunTraces = "runs.traces.v1";
// Daemon-owned trigger scheduling, file-watching, and job dispatch.
inline constexpr std::string_view kTriggers = "triggers.v1";
// Generic write engine (rows.write); advertised once T2 ships rows.write.
inline constexpr std::string_view kStoreGeneric = "store.generic.v1";
// Bounded/chunkable replaceRefs op inside rows.write (P2-NEW5, N23), trusted sessions only.
inline constexpr std::string_view kRowsReplaceRefs = "rows.replace_refs.v1";
// Guarded SQL escape hatch (sql.v1, sql.vectors.v1), trusted sessions only.
inline constexpr std::string_view kSql = "sql.v1";
inline constexpr std::string_view kSqlVectors = "sql.vectors.v1";
// Guarded document_mutations RPCs (mutations.find/record/removeDocument/prune), trusted sessions only (NEW1).
inline constexpr std::string_view kMutations = "mutations.v1";
} // namespace capability

struct ProtocolRange {
    std::uint32_t min = kWireVersion;
    std::uint32_t max = kWireVersion;
};
// The highest version in both ranges, or nullopt when they do not overlap.
std::optional<std::uint32_t> negotiate(ProtocolRange a, ProtocolRange b) noexcept;

struct ClientInfo {
    std::string name;
    std::string version;
    std::int64_t pid = 0;
    std::string daemonVersion;
};

struct AppIdentity {
    enum class Kind : std::uint8_t { Trusted, Mini };
    Kind kind = Kind::Trusted;
    std::string name;          // trusted
    std::string id;            // mini
    std::string manifestPath;  // mini
    std::string manifestHash;  // mini
};

struct Hello {
    ProtocolRange protocol;
    ClientInfo client;
    std::string database;
    std::string instance;  // 32 lowercase hex
    std::string userId;
    AppIdentity app;
    std::optional<std::string> projectId;
    std::vector<std::string> want;
};

struct DaemonInfo {
    std::string version;
    std::int64_t pid = 0;
    std::string instanceId;  // the feed epoch
};

struct Limits {
    std::uint64_t maxPayloadBytes = 64ULL * 1024U * 1024U;
    std::uint64_t maxRequests = 64;
    std::uint64_t maxInboundBytes = 96ULL * 1024U * 1024U;
    std::uint64_t maxOutboundBytes = 96ULL * 1024U * 1024U;
    std::uint64_t eventQueue = 1024;
};
// maxInboundBytes is never below maxPayloadBytes (4.7), and maxPayloadBytes fits the frame bound.
Result<void> validate(const Limits& limits);

struct Welcome {
    std::uint32_t protocol = kWireVersion;
    DaemonInfo daemon;
    std::string database;
    std::string dataDir;
    // Canonical UTF-8 path of the served vector database when `sql.vectors.v1` is advertised (Q6 / W2-15).
    std::optional<std::string> vectorDatabase;
    std::uint64_t session = 0;
    // Null before the first migration is recorded (Q11).
    std::optional<std::string> schemaVersion;
    std::vector<std::string> capabilities;
    nlohmann::json grants = nlohmann::json::object();
    Limits limits;
    std::uint64_t idleTimeoutMs = 0;
};

struct Request {
    std::uint64_t id = 0;
    std::string method;
    Priority priority = Priority::Default;
    nlohmann::json params = nlohmann::json::object();
};

// {id, ok: true, result} or {id, ok: false, error}.
struct Response {
    std::uint64_t id = 0;
    nlohmann::json result = nullptr;
    std::optional<WireError> error;
    bool ok() const noexcept { return !error.has_value(); }
};

struct Cancel {
    std::uint64_t id = 0;
};

// Every field is optional on the wire. `reason` names a clean close ("client_exit",
// "upgrade"). `error` names a refusal or a transport violation (4.2, 4.5).
// `successorVersion` is set on upgrade goodbyes triggered by a `retire` handoff (6.5).
struct Goodbye {
    std::optional<std::string> reason = std::nullopt;
    std::optional<WireError> error = std::nullopt;
    std::optional<std::string> successorVersion = std::nullopt;
};

struct Retire {
    std::string reason = "upgrade";
    std::string successorVersion;
};

struct Cursor {
    std::string epoch;
    std::uint64_t seq = 0;
};

struct SubscribeParams {
    std::vector<std::string> kinds;
    std::optional<std::string> projectId;
    std::optional<std::string> id;
    std::optional<Cursor> since;
};

struct SubscribeResult {
    std::uint64_t sub = 0;
    std::string epoch;
    std::uint64_t head = 0;
    bool resync = false;
};

struct UnsubscribeParams {
    std::uint64_t sub = 0;
};

enum class Change : std::uint8_t { Created, Updated, Deleted, Resync, Revoked, UiHint };
std::string_view toString(Change change) noexcept;

struct Revision {
    std::string updatedAt;
    std::optional<std::int64_t> schemaVersion = std::nullopt;
    std::optional<std::int64_t> rev = std::nullopt;
};

// The fields of datastore::ChangeEvent.
struct ChangeEvent {
    std::string kind;
    std::string id;
    std::optional<std::string> projectId;
    Change change = Change::Updated;
    std::optional<Revision> revision;
    std::string writerInstance;
    std::string ownerId;
    // The ops of the write, a list of {tool, input}, when the writer sent
    // them (G2). Absent: the change replaces the whole document.
    std::optional<nlohmann::json> ops;
    // Live document transition metadata (documents.live.v1, D2 §5).
    std::optional<std::int64_t> baseRev;
    std::string mutationId;
    // Pre-serialized UTF-8 delta JSON stored directly in Feed::m_ring (capped at 256 KiB per event / 16 MiB ring budget).
    std::optional<std::string> deltaJson;
    // Live transition kind ("apply" | "undo" | "redo" | "legacy_save" | "checkpoint") (BE-42).
    std::string transitionType;
    nlohmann::json history;
    bool deltaOmitted = false;
    nlohmann::json uiHint;
};

// event == nullopt is a mark: no change, it moves the applied cursor to seq.
struct EventFrame {
    std::uint64_t sub = 0;
    std::uint64_t seq = 0;
    std::uint64_t prev = 0;
    std::optional<ChangeEvent> event;
};

nlohmann::json toJson(const Hello& value);
nlohmann::json toJson(const Welcome& value);
nlohmann::json toJson(const Limits& value);
nlohmann::json toJson(const Request& value);
nlohmann::json toJson(const Response& value);
nlohmann::json toJson(const WireError& value);
nlohmann::json toJson(const Cancel& value);
nlohmann::json toJson(const Goodbye& value);
nlohmann::json toJson(const Retire& value);
nlohmann::json toJson(const Cursor& value);
nlohmann::json toJson(const SubscribeParams& value);
nlohmann::json toJson(const SubscribeResult& value);
nlohmann::json toJson(const UnsubscribeParams& value);
nlohmann::json toJson(const ChangeEvent& value);
nlohmann::json toJson(const EventFrame& value);

Result<Hello> parseHello(const nlohmann::json& header);
Result<Welcome> parseWelcome(const nlohmann::json& header);
Result<Limits> parseLimits(const nlohmann::json& value);
Result<Request> parseRequest(const nlohmann::json& header);
Result<Response> parseResponse(const nlohmann::json& header);
Result<WireError> parseWireError(const nlohmann::json& value);
Result<Cancel> parseCancel(const nlohmann::json& header);
Result<Goodbye> parseGoodbye(const nlohmann::json& header);
Result<Retire> parseRetire(const nlohmann::json& header);
Result<Cursor> parseCursor(const nlohmann::json& value);
Result<SubscribeParams> parseSubscribeParams(const nlohmann::json& params);
Result<SubscribeResult> parseSubscribeResult(const nlohmann::json& result);
Result<UnsubscribeParams> parseUnsubscribeParams(const nlohmann::json& params);
Result<ChangeEvent> parseChangeEvent(const nlohmann::json& value);
// Shared write-event envelope (T1): validates client-supplied change events
// before a write commits (`kind` non-empty, `id`, `change`, optional `projectId`,
// `revision`, array `ops`). Daemon stamps `ownerId` and `writerInstance`.
Result<ChangeEvent> parseWriteEvent(const nlohmann::json& value);
Result<std::vector<ChangeEvent>> parseWriteEvents(const nlohmann::json& value);
Result<EventFrame> parseEventFrame(const nlohmann::json& header);

} // namespace nodetool::daemon::wire
