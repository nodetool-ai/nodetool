#include "daemon.h"

#include "feed.h"
#include "gap_store.h"
#include "lifecycle_store.h"
#include "read_store.h"
#include "save_store.h"
#include "grants.h"
#include "rows_write.h"
#include "scheduler.h"
#include "schema_check.h"
#include "secrets_service.h"
#include "text_versions.h"
#include "start.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/frame.h"

#include <nodetool/datastore/datastore.h>
#include <nodetool/module_runtime.h>

#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <csignal>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

// _exit.
#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

namespace nodetool::daemon::server {
namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;
using wire::ErrorCode;
using wire::WireError;

class Daemon;

// The handoff from the lane workers to the IO thread (11.1): a mutex-guarded
// queue plus a wake-up. A reply names a connection by id, never by pointer.
// Thread-safe: `mutex` guards `items`. Shared by the IO thread and the
// completions of lane operations, which can outlive the loop.
struct Mailbox {
    std::mutex mutex;
    std::vector<std::function<void(Daemon&)>> items;  // guarded by mutex
    transport::WakePipe pipe;

    void post(std::function<void(Daemon&)> fn) {
        {
            std::lock_guard lock(mutex);
            items.push_back(std::move(fn));
        }
        transport::wake(pipe.write.get());
    }
    std::vector<std::function<void(Daemon&)>> take() {
        transport::drainWake(pipe.read.get());
        std::lock_guard lock(mutex);
        return std::exchange(items, {});
    }
};

// The fault hooks of 9.3 that act on the write lane's worker. Thread-safe:
// `mutex` guards both fields. The IO thread arms them, the worker reads them.
struct LaneHooks {
    std::mutex mutex;
    std::string crashAfterCommit;      // a mutationId
    std::uint32_t holdAfterCommitMs = 0;  // for the next save
};

// WriteJob::procedure of a job the C++ store runs. No lane procedure has this name.
constexpr std::string_view kGapProcedure = "\x01gap";
// WriteJob::procedure of a documents.save the C++ save store runs (Q25).
constexpr std::string_view kSaveProcedure = "\x01save";
// The procedure name of a documents.create or documents.remove the C++ lifecycle store runs (Q25).
constexpr std::string_view kLifecycleProcedure = "\x01lifecycle";
// The procedure name of a request the C++ text version store runs (7.8).
constexpr std::string_view kTextVersionProcedure = "\x01text";

std::string_view saveKindOf(std::string_view kind) noexcept { return kind == "image_document" ? "sketch" : kind; }
std::string_view wireKindOf(std::string_view kind) noexcept { return kind == "sketch" ? "image_document" : kind; }

bool isDocumentKind(std::string_view kind) noexcept {
    return kind == "workflow" || kind == "script" || kind == "storyboard" || kind == "image_document" || kind == "timeline" ||
           kind == "jsscript" || kind == "application";
}

// The read module's prefix of a row kind (native/rows/src/rows.cpp). Empty: no procedure.
std::string_view rowPrefix(std::string_view kind) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 10> kPrefixes{{
        {"asset", "assets"}, {"workflow", "workflows"}, {"job", "jobs"}, {"thread", "threads"},
        {"message", "messages"}, {"script", "scripts"}, {"storyboard", "storyboards"},
        {"image_document", "imageDocuments"}, {"timeline", "timelines"}, {"project", "projects"}}};
    for (const auto& [name, prefix] : kPrefixes) if (name == kind) return prefix;
    return {};
}

bool isRowKind(std::string_view kind) noexcept { return !rowPrefix(kind).empty() || kind == "entity" || kind == "setting"; }

bool hex32(std::string_view text) noexcept {
    return text.size() == 32 && std::all_of(text.begin(), text.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

std::string stringOf(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

std::span<const std::byte> bytesOf(std::string_view text) noexcept {
    return std::as_bytes(std::span(text.data(), text.size()));
}

std::string_view textOf(std::span<const std::byte> bytes) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

// A row's revision, camelCase or, for a workflow row, snake_case. `schemaVersion` may be null (Q11).
Json revisionOf(const Json& row) {
    std::string updatedAt = stringOf(row, "updatedAt");
    if (updatedAt.empty()) updatedAt = stringOf(row, "updated_at");
    Json version = nullptr;
    if (row.is_object()) {
        const auto it = row.contains("schemaVersion") ? row.find("schemaVersion") : row.find("schema_version");
        if (it != row.end() && it->is_number_integer()) version = *it;
    }
    return {{"updatedAt", std::move(updatedAt)}, {"schemaVersion", std::move(version)}};
}

// The map of 4.5 from the guest's `code` and `apiCode` to a wire code.
WireError wireErrorOf(const datastore::WriteEnd& end) {
    ErrorCode code = ErrorCode::Internal;
    if (end.code == "Conflict") code = end.apiCode == "SCHEMA_DOWNGRADE" ? ErrorCode::SchemaDowngrade : ErrorCode::Conflict;
    else if (end.code == "Unauthorized") code = end.apiCode == "FILE_NOT_READABLE" ? ErrorCode::AttachDenied : ErrorCode::Unauthorized;
    else if (end.code == "Invalid") code = ErrorCode::Validation;
    else if (end.code == "NotFound") code = ErrorCode::NotFound;
    else if (end.code == "Cancelled") code = ErrorCode::Cancelled;
    else if (end.code == "Unsupported") code = ErrorCode::Unsupported;
    else if (end.code == "NotGranted") code = ErrorCode::GrantDenied;
    Json data = end.dataJson.empty() ? Json(nullptr) : Json::parse(end.dataJson, nullptr, false);
    if (data.is_discarded()) data = nullptr;
    return WireError::make(code, end.message, std::move(data));
}

// A lane failure that is not a refusal of the guest: the lane's own Errc.
WireError wireErrorOf(const Error& error) {
    ErrorCode code = ErrorCode::Internal;
    switch (error.code) {
    case Errc::NotFound: code = ErrorCode::NotFound; break;
    case Errc::Invalid: code = ErrorCode::Validation; break;
    case Errc::NotGranted: code = ErrorCode::GrantDenied; break;
    case Errc::Cancelled: code = ErrorCode::Cancelled; break;
    case Errc::Unsupported: code = ErrorCode::Unsupported; break;
    case Errc::Busy: code = ErrorCode::Busy; break;
    case Errc::Corrupt: code = ErrorCode::Corrupt; break;
    case Errc::Conflict: code = ErrorCode::Conflict; break;
    case Errc::Unauthorized: code = ErrorCode::Unauthorized; break;
    default: break;
    }
    return WireError::make(code, error.message);
}

wire::ChangeEvent wireEventOf(const datastore::ChangeEvent& event, const std::string& writerInstance) {
    wire::ChangeEvent out;
    out.kind = std::string(wireKindOf(event.kind));
    out.id = event.id;
    if (!event.projectId.empty()) out.projectId = event.projectId;
    if (event.change == "created") out.change = wire::Change::Created;
    else if (event.change == "deleted") out.change = wire::Change::Deleted;
    else if (event.change == "resync") out.change = wire::Change::Resync;
    else out.change = wire::Change::Updated;
    if (event.revision && !event.revision->empty()) {
        out.revision = wire::Revision{*event.revision, event.schemaVersion != 0
                                                          ? std::optional<std::int64_t>(event.schemaVersion)
                                                          : std::nullopt};
    }
    // The stamp rule of 4.6: the write's editingInstance, otherwise hello.instance.
    out.writerInstance = writerInstance;
    out.ownerId = event.ownerId;
    return out;
}

// The key of rows.list's next page, per kind (native/rows/src/rows.cpp, listNextCursorKey).
std::string nextCursorOf(std::string_view kind, const Json& page) {
    if (!page.is_object()) return {};
    for (const char* key : {kind == "job" ? "next_start_key" : "next", "next_cursor", "nextCursor"}) {
        if (std::string value = stringOf(page, key); !value.empty()) return value;
    }
    return {};
}

void checkpointWal(const fs::path& database) {
    sqlite3* raw = nullptr;
    if (sqlite3_open_v2(wire::pathUtf8(database).c_str(), &raw, SQLITE_OPEN_READWRITE, nullptr) == SQLITE_OK) {
        (void)sqlite3_busy_timeout(raw, 2000);
        (void)sqlite3_wal_checkpoint_v2(raw, nullptr, SQLITE_CHECKPOINT_TRUNCATE, nullptr, nullptr);
    }
    (void)sqlite3_close(raw);
}

// Everything `serve` hands to the loop.
struct Parts {
    ServeOptions options;
    transport::Endpoint endpoint;
    std::string instanceId;
    std::string schemaVersion;
    // Shared with the lanes, which borrow it until their workers have ended (6.2).
    std::shared_ptr<datastore::WriterLock> lock;
    // Shared with LocalDocuments-style closures of the datastore.
    std::shared_ptr<datastore::Datastore> store;
    // Shared with the write lane's worker, which reads it at every file operation (D13).
    std::shared_ptr<gr::FolderRoots> roots;
    // Shared with the completions of lane operations.
    std::shared_ptr<Mailbox> mailbox;
    // Shared with the write lane's observer.
    std::shared_ptr<LaneHooks> hooks;
    transport::Fd listener;
    // The C++ store of secrets.v1 (11.1). The daemon's SecretsService owns it.
    std::unique_ptr<SecretStore> secrets = nullptr;
    // The C++ store of the gap operations (S5). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<GapStore> gap = nullptr;
    // The C++ save of documents.save (Q25). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<SaveStore> save = nullptr;
    // The C++ reads, and the C++ create and remove (Q25). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<ReadStore> reads = nullptr;
    std::unique_ptr<LifecycleStore> lifecycle = nullptr;
    // The C++ store of Markdown document versions (7.8). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<TextVersionStore> textVersions = nullptr;
};

// One encoded frame in a connection's outbound queue.
struct Outbound {
    std::vector<std::byte> bytes;
    std::uint64_t sub = 0;  // of an event frame
    bool event = false;
    bool baseline = false;  // the resync after an overflow of `sub`
    // Of an event frame, for the grant check after a manifest or project change (5.5). Nullopt: a mark.
    std::optional<wire::ChangeEvent> change = std::nullopt;
};

// The daemon's IO thread state (11.1). IO thread only: every member is touched
// by the thread that runs run(). Lane workers reach it only through Mailbox.
class Daemon {
public:
    Daemon(Parts parts, Log& log)
        : m_options(std::move(parts.options)), m_endpoint(std::move(parts.endpoint)), m_instanceId(std::move(parts.instanceId)),
          m_schemaVersion(std::move(parts.schemaVersion)), m_lock(std::move(parts.lock)), m_store(std::move(parts.store)),
          m_roots(std::move(parts.roots)), m_mailbox(std::move(parts.mailbox)), m_hooks(std::move(parts.hooks)),
          m_listener(std::move(parts.listener)), m_log(log), m_feed(m_instanceId) {
        m_readStore = std::move(parts.reads);
        m_lifecycle = std::move(parts.lifecycle);
        m_textVersions = std::move(parts.textVersions);
        if (m_textVersions) m_capabilities.emplace_back(wire::capability::kAssetsText);
        if (m_store->hasWriteProcedure("save") && hasRead("documents.load")) {
            m_capabilities.emplace_back(wire::capability::kDocumentsCore);
        }
        if (hasRead("versions.list")) m_capabilities.emplace_back(wire::capability::kDocumentsVersions);
        if (hasRead("assets.get")) m_capabilities.emplace_back(wire::capability::kRowsRead);
        if (m_store->hasWriteProcedure("settings.list")) m_capabilities.emplace_back(wire::capability::kSettings);
        m_capabilities.emplace_back(wire::capability::kChanges);
        m_gap = std::move(parts.gap);
        m_save = std::move(parts.save);
        if (m_gap) {
            m_capabilities.emplace_back(wire::capability::kAssetsWrite);
            m_capabilities.emplace_back(wire::capability::kProjectsWrite);
            // documents.rename is the lane's `save`. Create and remove are lane procedures of their own.
            if (m_store->hasWriteProcedure("save") && hasLifecycle(true) && hasLifecycle(false)) {
                m_capabilities.emplace_back(wire::capability::kDocumentsLifecycle);
            }
        }
        if (parts.secrets) startSecrets(std::move(parts.secrets));
        if (m_store->hasWriteProcedure("messages.create") && m_store->hasWriteProcedure("entities.upsert")) {
            m_capabilities.emplace_back(wire::capability::kRowsWrite);
        }
    }

    int run();

private:
    struct OpenRequest {
        std::uint64_t payloadBytes = 0;
        std::string method;
        // What the grant check read, kept so a manifest or project change can
        // check a request that still waits (5.5). `rule` points into the
        // static table of grants.cpp.
        const MethodRule* rule = nullptr;
        Json params;
        std::string grantPayload;  // the payload of a SettingsWriteKeys request
        Scope scope;               // the scope the request was accepted with (5.4)
        // The grants a filtered reply is cut to: those of the accept.
        std::optional<GrantSet> filter;
    };
    struct Connection {
        std::uint64_t id = 0;
        transport::Fd fd;
        wire::FrameDecoder decoder;
        bool welcomed = false;
        bool closing = false;
        wire::Hello hello;
        // The effective grants (5.1). Swapped by session.updateManifest.
        GrantSet grants = GrantSet::trusted();
        std::deque<Outbound> out;
        std::size_t outOffset = 0;
        std::uint64_t queuedBytes = 0;
        std::size_t queuedEvents = 0;
        Clock::time_point lastProgress = Clock::now();
        Clock::time_point since = Clock::now();
        std::map<std::uint64_t, OpenRequest> open;
        std::uint64_t inboundBytes = 0;
        std::uint64_t lastRequestId = 0;
        long pid = 0;
        std::string dropReplyMethod;  // fault hook
    };
    struct ReadJob {
        std::uint64_t seq = 0;
        std::uint64_t connection = 0;
        std::uint64_t requestId = 0;
        Priority priority = Priority::Default;
        std::string method;
        std::string procedure;
        std::string userId;
        std::string input;
        std::string kind;
        wire::Cursor cursor;
    };
    struct AfterCommitRecord {
        std::string kind;
        std::string id;
        std::string step;
        std::string message;
        std::int64_t timeMs = 0;
    };

    void acceptClients();
    void readConnection(Connection& conn);
    void handleFrame(Connection& conn, wire::Frame frame);
    void handleHello(Connection& conn, const wire::Frame& frame);
    void handleRequest(Connection& conn, wire::Frame frame);
    void dispatch(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void acceptSave(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void acceptRead(Connection& conn, const wire::Request& request);
    void acceptRowWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    // The gap operations of S5 (7.1, 7.5, 7.6).
    void acceptLifecycle(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void acceptGap(Connection& conn, const wire::Request& request);
    // Markdown documents and their versions (7.8).
    void acceptTextVersion(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void onTextVersionDone(TextVersionOutcome outcome);
    void releaseRunning();
    void onGapDone(GapOutcome outcome);
    void onSaveDone(SaveOutcome outcome);
    void onLifecycleDone(LifecycleOutcome outcome);
    // Whether the C++ read store or the read lane serves `procedure`.
    [[nodiscard]] bool hasRead(std::string_view procedure) const {
        return (m_readStore && ReadStore::serves(procedure)) || m_store->hasReadProcedure(std::string(procedure));
    }
    [[nodiscard]] bool hasLifecycle(bool create) const { return m_lifecycle || m_store->hasWriteProcedure(create ? "create" : "remove"); }
    // Runs a read as `userId` and posts its body, or its error, to this thread:
    // done(Daemon&, std::optional<WireError>, std::string).
    template<class Done>
    void readAs(const std::string& userId, const std::string& procedure, std::string input, Priority priority, Done done);
    void finishGap(GapOutcome outcome, std::span<const std::byte> payload);
    bool handleHook(Connection& conn, const wire::Request& request);
    // The scope of a request accepted now (5.4). Operations take it as input.
    Scope scopeOf(const Connection& conn) const { return conn.grants.scope(conn.hello.userId, conn.hello.projectId.value_or(std::string())); }
    Json grantsJson(const Connection& conn) const { return conn.grants.toJson(conn.hello.projectId.value_or(std::string())); }
    // The grant check of every event before it is queued (5.4).
    Feed::Allowed eventGate() const;
    void publish(const wire::ChangeEvent& event);
    // The four steps of 5.5 after the session's grants or project changed.
    void applyGrantChange(Connection& conn, std::uint64_t exceptRequest);
    void updateManifest(Connection& conn, const wire::Request& request);

    void queue(Connection& conn, wire::FrameType type, Json header, std::span<const std::byte> payload = {},
               Outbound meta = {});
    void queueEvent(Connection& conn, const wire::EventFrame& frame);
    void respond(std::uint64_t connection, std::uint64_t requestId, Json result, std::span<const std::byte> payload = {});
    void refuse(std::uint64_t connection, std::uint64_t requestId, WireError error);
    void sendResponse(std::uint64_t connection, wire::Response response, std::span<const std::byte> payload);
    void violation(Connection& conn, const std::string& what);
    void closeWith(Connection& conn, wire::Goodbye goodbye);
    void flush(Connection& conn);
    void reap();

    bool canStartPayload(std::uint64_t connection) const;
    void pumpWrites();
    void startWrite();
    void onWriteSettled(Result<datastore::SettledWrite> settled);
    void pumpReads();
    void onReadDone(ReadJob job, std::optional<WireError> error, std::string text);

    void beginDrain(const std::string& reason);
    int finish(bool writeSettled);
    Json status() const;

    const ServeOptions m_options;
    const transport::Endpoint m_endpoint;
    const std::string m_instanceId;
    const std::string m_schemaVersion;
    std::shared_ptr<datastore::WriterLock> m_lock;
    std::shared_ptr<datastore::Datastore> m_store;
    const std::shared_ptr<gr::FolderRoots> m_roots;
    const std::shared_ptr<Mailbox> m_mailbox;
    const std::shared_ptr<LaneHooks> m_hooks;
    // IO thread only. Its worker reaches this object only through Mailbox.
    std::unique_ptr<GapStore> m_gap;
    // The C++ save store (Q25). Owned here, shut down in finish() before the lock is released.
    std::unique_ptr<SaveStore> m_save;
    // Owned here. Ended in finish(), before the lanes and the checkpoint.
    std::unique_ptr<ReadStore> m_readStore;
    std::unique_ptr<LifecycleStore> m_lifecycle;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<TextVersionStore> m_textVersions;
    // secrets.v1 (7.4). The daemon does not start without its store (Q24).
    void startSecrets(std::unique_ptr<SecretStore> store);
    std::unique_ptr<SecretsService> m_secrets;
    transport::Fd m_listener;
    Log& m_log;
    std::vector<std::string> m_capabilities;

    std::map<std::uint64_t, std::unique_ptr<Connection>> m_connections;
    std::uint64_t m_nextConnection = 1;
    std::uint64_t m_totalQueued = 0;
    std::uint64_t m_maxQueued = 0;
    bool m_globalHold = false;

    Feed m_feed;
    WriteScheduler m_scheduler;
    std::optional<WriteJob> m_running;
    Clock::time_point m_foldersStart;
    double m_foldersMs = 0;
    std::uint64_t m_foldersReads = 0;
    std::vector<ReadJob> m_reads;
    std::uint64_t m_nextRead = 1;
    bool m_readBusy = false;

    std::uint64_t m_afterCommitFailures = 0;
    std::deque<AfterCommitRecord> m_afterCommit;
    std::string m_crashBeforeCommit;  // fault hook: a mutationId
    std::string m_crashAtGap;         // fault hook: a method of the C++ store

    const Clock::time_point m_started = Clock::now();
    std::optional<Clock::time_point> m_idleSince = Clock::now();
    bool m_draining = false;
    std::string m_drainReason;
    Clock::time_point m_drainStarted;
};

// ---- frames out ------------------------------------------------------------

void Daemon::queue(Connection& conn, wire::FrameType type, Json header, std::span<const std::byte> payload, Outbound meta) {
    if (conn.closing) return;
    wire::Frame frame{type, std::move(header), std::vector<std::byte>(payload.begin(), payload.end())};
    auto encoded = wire::encodeFrame(frame, wire::FrameBounds::afterWelcome(m_options.limits.maxPayloadBytes));
    if (!encoded) {
        m_log.line("error", "cannot encode a frame: " + encoded.error().message);
        return;
    }
    meta.bytes = std::move(encoded).value();
    if (conn.out.empty()) conn.lastProgress = Clock::now();
    conn.queuedBytes += meta.bytes.size();
    m_totalQueued += meta.bytes.size();
    m_maxQueued = std::max(m_maxQueued, m_totalQueued);
    if (m_totalQueued > m_options.globalCapBytes) m_globalHold = true;
    if (meta.event) ++conn.queuedEvents;
    conn.out.push_back(std::move(meta));
}

// One event frame, inside the bound of limits.eventQueue (4.6, 4.7).
void Daemon::queueEvent(Connection& conn, const wire::EventFrame& frame) {
    if (conn.closing) return;
    if (conn.queuedEvents < m_options.limits.eventQueue) {
        queue(conn, wire::FrameType::Event, wire::toJson(frame), {}, {{}, frame.sub, true, false, frame.event});
        return;
    }
    // Overflow: drop this subscription's queued events and send one baseline
    // at head. A frame the kernel already has part of stays.
    for (std::size_t i = conn.out.size(); i-- > 0;) {
        const Outbound& item = conn.out[i];
        if (!item.event || item.sub != frame.sub || (i == 0 && conn.outOffset > 0)) continue;
        conn.queuedBytes -= item.bytes.size();
        m_totalQueued -= item.bytes.size();
        --conn.queuedEvents;
        conn.out.erase(conn.out.begin() + static_cast<std::ptrdiff_t>(i));
    }
    if (auto baseline = m_feed.baseline(conn.id, frame.sub)) {
        queue(conn, wire::FrameType::Event, wire::toJson(*baseline), {}, {{}, frame.sub, true, true, baseline->event});
    }
}

void Daemon::sendResponse(std::uint64_t connection, wire::Response response, std::span<const std::byte> payload) {
    const auto it = m_connections.find(connection);
    if (it == m_connections.end()) return;  // The connection is gone: the reply is dropped (rule 12).
    Connection& conn = *it->second;
    const auto open = conn.open.find(response.id);
    if (open == conn.open.end()) return;
    const std::string method = std::move(open->second.method);
    conn.inboundBytes -= std::min(conn.inboundBytes, open->second.payloadBytes);
    // A reply that lists settings or secrets shows only what the grants of the accept cover (5.1).
    std::string filtered;
    if (open->second.filter && open->second.rule != nullptr && response.ok()) {
        filtered = std::string(textOf(payload));
        filterReply(*open->second.filter, *open->second.rule, response.result, filtered);
        payload = bytesOf(filtered);
    }
    conn.open.erase(open);
    if (!conn.dropReplyMethod.empty() && conn.dropReplyMethod == method) {
        // Fault hook: the reply is lost with its connection.
        conn.dropReplyMethod.clear();
        conn.closing = true;
        return;
    }
    if (payload.size() > m_options.limits.maxPayloadBytes) {
        response.result = nullptr;
        response.error = WireError::make(ErrorCode::TooLarge, "the result is above the payload limit",
                                         {{"limit", m_options.limits.maxPayloadBytes}});
        payload = {};
    }
    queue(conn, wire::FrameType::Response, wire::toJson(response), payload);
}

void Daemon::respond(std::uint64_t connection, std::uint64_t requestId, Json result, std::span<const std::byte> payload) {
    sendResponse(connection, wire::Response{requestId, std::move(result), std::nullopt}, payload);
}

void Daemon::refuse(std::uint64_t connection, std::uint64_t requestId, WireError error) {
    sendResponse(connection, wire::Response{requestId, nullptr, std::move(error)}, {});
}

void Daemon::closeWith(Connection& conn, wire::Goodbye goodbye) {
    if (conn.closing) return;
    queue(conn, wire::FrameType::Goodbye, wire::toJson(goodbye));
    flush(conn);
    conn.closing = true;
}

void Daemon::violation(Connection& conn, const std::string& what) {
    m_log.line("warn", "session " + std::to_string(conn.id) + ": transport violation: " + what);
    closeWith(conn, wire::Goodbye{std::nullopt, WireError::make(ErrorCode::Protocol, what)});
}

void Daemon::flush(Connection& conn) {
    while (!conn.out.empty() && conn.fd.valid()) {
        const auto& front = conn.out.front().bytes;
        const std::ptrdiff_t n = transport::sendSome(conn.fd.get(), std::span(front).subspan(conn.outOffset));
        if (n < 0) {
            if (n == transport::kIoBroken) conn.closing = true;
            return;
        }
        conn.lastProgress = Clock::now();
        conn.outOffset += static_cast<std::size_t>(n);
        conn.queuedBytes -= std::min<std::uint64_t>(conn.queuedBytes, static_cast<std::uint64_t>(n));
        m_totalQueued -= std::min<std::uint64_t>(m_totalQueued, static_cast<std::uint64_t>(n));
        if (conn.outOffset == front.size()) {
            if (conn.out.front().event) --conn.queuedEvents;
            conn.out.pop_front();
            conn.outOffset = 0;
        }
    }
    if (m_totalQueued < m_options.globalResumeBytes) m_globalHold = false;
}

// Destroys the connections that are closing, with their queued work (6.4, client crash).
void Daemon::reap() {
    for (auto it = m_connections.begin(); it != m_connections.end();) {
        Connection& conn = *it->second;
        if (!conn.closing) {
            ++it;
            continue;
        }
        m_totalQueued -= std::min(m_totalQueued, conn.queuedBytes);
        (void)m_scheduler.dropConnection(conn.id);
        std::erase_if(m_reads, [&conn](const ReadJob& job) { return job.connection == conn.id; });
        m_feed.dropConnection(conn.id);
        if (m_secrets) m_secrets->dropConnection(conn.id);
        if (m_gap) m_gap->connectionClosed(conn.id);
        m_log.line("info", "session " + std::to_string(conn.id) + " closed");
        it = m_connections.erase(it);
    }
    if (m_totalQueued < m_options.globalResumeBytes) m_globalHold = false;
    if (m_connections.empty() && !m_idleSince) m_idleSince = Clock::now();
}

// ---- frames in -------------------------------------------------------------

void Daemon::acceptClients() {
    while (m_listener.valid()) {
        transport::Fd fd = transport::acceptStream(m_listener.get());
        if (!fd.valid()) return;
        // Owned by the IO thread's map until reap().
        auto conn = std::make_unique<Connection>();
        conn->id = m_nextConnection++;
        conn->pid = transport::peerPid(fd.get());
        conn->fd = std::move(fd);
        m_idleSince.reset();
        m_connections.emplace(conn->id, std::move(conn));
    }
}

void Daemon::readConnection(Connection& conn) {
    std::array<std::byte, 65536> buffer{};
    // The daemon never stops reading a connection (4.7), so control frames always arrive.
    for (int round = 0; round < 16 && !conn.closing; ++round) {
        const std::ptrdiff_t n = transport::recvSome(conn.fd.get(), buffer);
        if (n < 0) {
            if (n == transport::kIoBroken) conn.closing = true;
            return;
        }
        if (n == 0) {
            // EOF. Inside a frame it is a transport violation (4.2).
            if (auto ended = conn.decoder.finish(); !ended) m_log.line("warn", "session " + std::to_string(conn.id) + ": " + ended.error().message);
            conn.closing = true;
            return;
        }
        auto frames = conn.decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        if (!frames) {
            // Q12: valid frames before a bad one in the same read are not handled.
            violation(conn, frames.error().message);
            return;
        }
        for (auto& frame : frames.value()) {
            if (conn.closing) break;
            handleFrame(conn, std::move(frame));
        }
    }
}

void Daemon::handleFrame(Connection& conn, wire::Frame frame) {
    if (!conn.welcomed) {
        if (frame.type == wire::FrameType::Hello) {
            handleHello(conn, frame);
        } else if (frame.type == wire::FrameType::Retire) {
            // The retire frame ships in S6. Until then no client can stop this daemon with it.
            closeWith(conn, wire::Goodbye{std::nullopt, WireError::make(ErrorCode::Unsupported, "this daemon does not retire")});
        } else {
            violation(conn, "the first frame must be hello");
        }
        return;
    }
    switch (frame.type) {
    case wire::FrameType::Request: handleRequest(conn, std::move(frame)); break;
    case wire::FrameType::Cancel: {
        auto cancel = wire::parseCancel(frame.header);
        if (!cancel) {
            violation(conn, "bad cancel header");
            return;
        }
        // A request still queued leaves the queue and answers `cancelled`. One that runs is not interrupted.
        // It waits in the scheduler, in the read queue, or for the master key.
        bool waited = m_scheduler.cancel(conn.id, cancel.value().id).has_value();
        if (!waited) {
            const auto it = std::find_if(m_reads.begin(), m_reads.end(), [&](const ReadJob& job) {
                return job.connection == conn.id && job.requestId == cancel.value().id;
            });
            if (it != m_reads.end()) {
                m_reads.erase(it);
                waited = true;
            }
        }
        if (!waited && m_secrets) waited = m_secrets->cancelWaiting(conn.id, cancel.value().id);
        if (waited) refuse(conn.id, cancel.value().id, WireError::make(ErrorCode::Cancelled, "cancelled before it started"));
        break;
    }
    case wire::FrameType::Goodbye: conn.closing = true; break;
    case wire::FrameType::Retire:
        closeWith(conn, wire::Goodbye{std::nullopt, WireError::make(ErrorCode::Unsupported, "this daemon does not retire")});
        break;
    default: violation(conn, "unexpected frame type after welcome"); break;
    }
}

void Daemon::handleHello(Connection& conn, const wire::Frame& frame) {
    const auto goodbye = [&](ErrorCode code, std::string message, Json data = nullptr) {
        // The frame bound is still the one before welcome.
        wire::Frame out{wire::FrameType::Goodbye, wire::toJson(wire::Goodbye{std::nullopt, WireError::make(code, std::move(message), std::move(data))}), {}};
        if (auto encoded = wire::encodeFrame(out, wire::FrameBounds::beforeWelcome())) {
            (void)transport::sendSome(conn.fd.get(), encoded.value());
        }
        conn.closing = true;
    };
    auto hello = wire::parseHello(frame.header);
    if (!hello) {
        violation(conn, "bad hello: " + hello.error().message);
        return;
    }
    if (m_draining) {
        goodbye(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", m_drainReason}});
        return;
    }
    const auto version = wire::negotiate(hello.value().protocol, wire::ProtocolRange{});
    if (!version) {
        goodbye(ErrorCode::Incompatible, "no common protocol version",
                {{"daemon", {{"min", wire::kWireVersion}, {"max", wire::kWireVersion}}}});
        return;
    }
    if (!transport::namesDatabase(m_endpoint, wire::pathFromUtf8(hello.value().database))) {
        goodbye(ErrorCode::WrongDatabase, "this daemon serves another database", {{"database", wire::pathUtf8(m_endpoint.database)}});
        return;
    }
    GrantSet grants = GrantSet::trusted();
    if (hello.value().app.kind == wire::AppIdentity::Kind::Mini) {
        // 5.3: the grants come from the file, not from the client's message.
        auto manifest = readManifest(hello.value().app.manifestPath);
        if (!manifest) {
            goodbye(ErrorCode::Validation, manifest.error().message);
            return;
        }
        if (manifest.value().sha256 != hello.value().app.manifestHash) {
            goodbye(ErrorCode::ManifestMismatch, "the app manifest does not have the hash of hello.app.manifestHash",
                    {{"daemonHash", manifest.value().sha256}});
            return;
        }
        auto parsed = GrantSet::fromManifest(manifest.value().text);
        if (!parsed) {
            goodbye(ErrorCode::Validation, parsed.error().message);
            return;
        }
        grants = std::move(parsed).value();
        if (!grants.allowsSessionProject(hello.value().projectId.value_or(std::string()))) {
            goodbye(ErrorCode::GrantDenied, "the app manifest does not grant the project of hello.projectId");
            return;
        }
    }
    if (!hex32(hello.value().instance) || hello.value().userId.empty()) {
        goodbye(ErrorCode::Validation, "hello needs a 32 hex instance and a userId");
        return;
    }
    for (const auto& want : hello.value().want) {
        if (std::find(m_capabilities.begin(), m_capabilities.end(), want) == m_capabilities.end()) {
            goodbye(ErrorCode::Unsupported, "this daemon lacks " + want, {{"capability", want}});
            return;
        }
    }
    conn.hello = std::move(hello).value();
    conn.grants = std::move(grants);
    conn.welcomed = true;
    conn.decoder.setBounds(wire::FrameBounds::afterWelcome(m_options.limits.maxPayloadBytes));
    wire::Welcome welcome;
    welcome.protocol = *version;
    welcome.daemon = {std::string(kDaemonVersion), static_cast<std::int64_t>(transport::selfPid()), m_instanceId};
    welcome.database = wire::pathUtf8(m_endpoint.database);
    welcome.dataDir = wire::pathUtf8(m_endpoint.dbDir);
    welcome.session = conn.id;
    welcome.schemaVersion = m_schemaVersion;
    welcome.capabilities = m_capabilities;
    welcome.grants = grantsJson(conn);
    welcome.limits = m_options.limits;
    welcome.idleTimeoutMs = static_cast<std::uint64_t>(m_options.idleTimeout.count());
    queue(conn, wire::FrameType::Welcome, wire::toJson(welcome));
    m_log.line("info", "session " + std::to_string(conn.id) + " opened by " + (conn.hello.app.name.empty() ? conn.hello.app.id : conn.hello.app.name) + " pid " + std::to_string(conn.pid));
}

void Daemon::handleRequest(Connection& conn, wire::Frame frame) {
    auto request = wire::parseRequest(frame.header);
    if (!request) {
        violation(conn, "bad request header: " + request.error().message);
        return;
    }
    const std::uint64_t id = request.value().id;
    // A client that exceeds its credits commits a transport violation (4.7).
    if (id <= conn.lastRequestId) {
        violation(conn, "request ids must increase");
        return;
    }
    if (conn.open.size() >= m_options.limits.maxRequests) {
        violation(conn, "more open requests than limits.maxRequests");
        return;
    }
    if (!conn.open.empty() && conn.inboundBytes + frame.payload.size() > m_options.limits.maxInboundBytes) {
        violation(conn, "more open payload bytes than limits.maxInboundBytes");
        return;
    }
    conn.lastRequestId = id;
    OpenRequest opened;
    opened.payloadBytes = frame.payload.size();
    opened.method = request.value().method;
    conn.open.emplace(id, std::move(opened));
    conn.inboundBytes += frame.payload.size();
    if (m_draining) {
        refuse(conn.id, id, WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", m_drainReason}}));
        return;
    }
    dispatch(conn, request.value(), std::move(frame.payload));
}

void Daemon::dispatch(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const std::string& method = request.method;
    const Json& params = request.params;
    // 5.4, first row: method, verb, kind, setting key and secret name, before
    // the request enters the scheduler. A method with no rule is refused, so a
    // new method cannot be served before it has a grant rule and a class.
    const MethodRule* rule = findMethodRule(method);
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    const bool hook = method.starts_with("test.");
#else
    const bool hook = false;
#endif
    if (rule == nullptr && !hook) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Unsupported, "unknown method " + method, {{"capability", nullptr}}));
        return;
    }
    if (rule != nullptr) {
        const Scope scope = scopeOf(conn);
        if (auto denied = authorize(conn.grants, scope, *rule, params, textOf(payload))) {
            refuse(conn.id, request.id, std::move(*denied));
            return;
        }
        if (const auto open = conn.open.find(request.id); open != conn.open.end()) {
            open->second.rule = rule;
            open->second.params = params;
            if (rule->grant == GrantRule::SettingsWriteKeys) open->second.grantPayload = std::string(textOf(payload));
            open->second.scope = scope;
            if (rule->grant == GrantRule::SettingsReadAny || rule->grant == GrantRule::SecretsReadAny) open->second.filter = conn.grants;
        }
    }
    const bool takesPayload = method == "documents.save" || method.starts_with("settings.") || isRowWriteMethod(method) ||
                              method == "documents.create" || textversions::takesPayload(method);
    if (!takesPayload && !payload.empty()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::TooLarge, method + " takes no payload", {{"limit", 0}}));
        return;
    }
    if (method == "documents.save") {
        acceptSave(conn, request, std::move(payload));
    } else if (method == "documents.load" || method == "documents.versions" || method.starts_with("rows.")) {
        acceptRead(conn, request);
    } else if (method == "settings.list" || method == "settings.toolRules" || method == "settings.update" ||
               method == "settings.setToolRule") {
        // All four run under the scheduler with the key `setting` (D12). The
        // body passes through to the lane unchanged (7.3).
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = "setting";
        job.priority = request.priority;
        job.payloadOperation = true;
        job.method = method;
        job.procedure = method;
        job.userId = conn.hello.userId;
        job.input = payload.empty() ? std::string("{}") : std::string(textOf(payload));
        job.writerInstance = conn.hello.instance;
        (void)m_scheduler.enqueue(std::move(job));
    } else if (method == "documents.create" || method == "documents.remove") {
        acceptLifecycle(conn, request, std::move(payload));
    } else if (m_textVersions && textversions::serves(method)) {
        acceptTextVersion(conn, request, std::move(payload));
    } else if (m_gap && GapStore::serves(method)) {
        acceptGap(conn, request);
    } else if (isRowWriteMethod(method)) {
        acceptRowWrite(conn, request, std::move(payload));
    } else if (method.starts_with("secrets.") && m_secrets) {
        m_secrets->accept(conn.id, conn.hello.userId, conn.hello.instance, request);
    } else if (method == "changes.subscribe") {
        auto subscribe = wire::parseSubscribeParams(params);
        if (!subscribe || subscribe.value().kinds.empty()) {
            refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "changes.subscribe needs kinds"));
            return;
        }
        for (const auto& kind : subscribe.value().kinds) {
            if (!isRowKind(kind)) {
                refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "unknown kind " + kind));
                return;
            }
        }
        auto subscribed = m_feed.subscribe(conn.id, conn.hello.userId, subscribe.value(), eventGate());
        // The response is queued before the replay, so the client knows the id of every frame.
        respond(conn.id, request.id, wire::toJson(subscribed.result));
        for (const auto& frame : subscribed.frames) queueEvent(conn, frame);
    } else if (method == "changes.unsubscribe") {
        auto unsubscribe = wire::parseUnsubscribeParams(params);
        if (!unsubscribe) {
            refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "changes.unsubscribe needs sub"));
            return;
        }
        (void)m_feed.unsubscribe(conn.id, unsubscribe.value().sub);
        respond(conn.id, request.id, Json::object());
    } else if (method == "session.setProject") {
        const std::string projectId = stringOf(params, "projectId");
        if (projectId.empty()) conn.hello.projectId.reset();
        else conn.hello.projectId = projectId;
        applyGrantChange(conn, request.id);
        respond(conn.id, request.id, {{"grants", grantsJson(conn)}});
    } else if (method == "session.updateManifest") {
        updateManifest(conn, request);
    } else if (method == "daemon.status") {
        respond(conn.id, request.id, status());
    } else if (method == "daemon.stop") {
        // The exit of 6.3 on request, for the `stop` subcommand and for tests.
        respond(conn.id, request.id, Json::object());
        beginDrain("stop");
    } else if (!handleHook(conn, request)) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Unsupported, "unknown method " + method, {{"capability", nullptr}}));
    }
}

bool Daemon::handleHook(Connection& conn, const wire::Request& request) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    const Json& params = request.params;
    if (request.method == "test.crashBeforeCommit") {
        m_crashBeforeCommit = stringOf(params, "mutationId");
    } else if (request.method == "test.crashAfterCommit") {
        if (m_save) m_save->crashAfterCommit(stringOf(params, "mutationId"));
        std::lock_guard lock(m_hooks->mutex);
        m_hooks->crashAfterCommit = stringOf(params, "mutationId");
    } else if (request.method == "test.holdAfterCommit") {
        if (m_save) {
            m_save->holdAfterCommit(params.value("ms", 0U));
        } else {
            std::lock_guard lock(m_hooks->mutex);
            m_hooks->holdAfterCommitMs = params.value("ms", 0U);
        }
    } else if (request.method == "test.dropNextReply") {
        conn.dropReplyMethod = stringOf(params, "method");
    } else if (request.method == "test.crashAtGap") {
        m_crashAtGap = stringOf(params, "method");
    } else if (request.method == "test.refuseExclusiveRename") {
        if (m_gap) m_gap->refuseExclusiveRename(params.value("refuse", true));
    } else if (request.method == "test.crashImport") {
        const std::string point = stringOf(params, "point");
        if (m_gap) {
            m_gap->crashImportAt(point == "beforePublish" ? ImportCrash::BeforePublish
                                 : point == "beforeCopyTarget" ? ImportCrash::BeforeCopyTarget
                                 : point == "afterCopyTarget" ? ImportCrash::AfterCopyTarget
                                 : point == "afterPublish" ? ImportCrash::AfterPublish
                                 : point == "afterRow" ? ImportCrash::AfterRow : ImportCrash::None);
        }
    } else if (request.method == "test.breakChain") {
        m_feed.breakChainForTest(conn.id);
    } else if (request.method == "test.publish") {
        // One event as an operation would publish it, for the grant checks of events.
        auto event = wire::parseChangeEvent(params.is_object() && params.contains("event") ? params["event"] : Json(nullptr));
        if (!event) {
            refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "test.publish needs an event"));
            return true;
        }
        respond(conn.id, request.id, Json::object());
        publish(event.value());
        return true;
    } else {
        return false;
    }
    respond(conn.id, request.id, Json::object());
    return true;
#else
    (void)conn;
    (void)request;
    return false;
#endif
}

void Daemon::acceptSave(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const Json& params = request.params;
    const auto invalid = [&](std::string message) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, std::move(message)));
    };
    const std::string kind = stringOf(params, "kind");
    const std::string id = stringOf(params, "id");
    const std::string mutationId = stringOf(params, "mutationId");
    const Json base = params.is_object() && params.contains("base") ? params["base"] : Json(nullptr);
    std::string editingInstance = stringOf(params, "editingInstance");
    const bool native = m_save && SaveStore::serves(kind);
    if (!isDocumentKind(kind) && !native) return invalid("unknown document kind " + kind);
    if (id.empty()) return invalid("documents.save needs an id");
    if (!hex32(mutationId)) return invalid("mutationId must be 32 lowercase hex characters");
    if (stringOf(base, "updatedAt").empty()) return invalid("documents.save needs base.updatedAt");
    if (!editingInstance.empty() && !hex32(editingInstance)) return invalid("editingInstance must be 32 lowercase hex characters");
    if (editingInstance.empty()) editingInstance = conn.hello.instance;

    // The save input of the lane's `save` procedure, as LocalDocuments builds it.
    Json body = Json::parse(textOf(payload), nullptr, false);
    if (!body.is_object()) return invalid("the save input is not a JSON object");
    Json input = kind == "workflow" ? Json{{"body", std::move(body)}} : std::move(body);
    input["kind"] = saveKindOf(kind);
    input["id"] = id;
    input["baseUpdatedAt"] = stringOf(base, "updatedAt");
    input["mutationId"] = mutationId;
    input["editingInstance"] = editingInstance;
    // The operation checks the stored project and a target project against it, in its transaction (5.4).
    if (const Scope scope = scopeOf(conn); !scope.all) input["scope"] = scope.toJson();

    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = kind + ":" + id;
    job.priority = request.priority;
    job.method = request.method;
    job.procedure = "save";
    job.userId = conn.hello.userId;
    job.input = input.dump();
    if (native) {
        // The C++ save store reads the body as it was sent, and checks it itself (Q25).
        job.procedure = std::string(kSaveProcedure);
        Json save{{"kind", kind}, {"id", id}, {"baseUpdatedAt", stringOf(base, "updatedAt")}, {"payload", textOf(payload)}};
        // The scope is the session's. A `scope` in the body is a field of the document input, never a grant.
        if (const Scope scope = scopeOf(conn); !scope.all) save["scope"] = scope.toJson();
        job.input = save.dump();
    }
    job.writerInstance = std::move(editingInstance);
    job.mutationId = mutationId;
    job.refreshRoots = true;
    (void)m_scheduler.enqueue(std::move(job));
}

// rows.write.v1 (7.6). The row input is the payload, or `params` when the
// request has no payload. The stored row is the response payload.
void Daemon::acceptRowWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const std::string& method = request.method;
    if (!m_store->hasWriteProcedure(rowWriteProcedure(method))) {
        refuse(conn.id, request.id,
               WireError::make(ErrorCode::Unsupported, "the write module lacks " + std::string(rowWriteProcedure(method)),
                               {{"capability", wire::capability::kRowsWrite}}));
        return;
    }
    Json body = payload.empty() ? request.params : Json::parse(textOf(payload), nullptr, false);
    if (!body.is_object()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the row input of " + method + " is not a JSON object"));
        return;
    }
    auto plan = planRowWrite(method, body);
    if (!plan) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Unsupported, method + " is not a row write"));
        return;
    }
    // The operation checks the project of the row it loads (5.4). A scope the
    // caller sent is replaced, so a request never widens its session.
    body.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) body["scope"] = scope.toJson();
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = std::move(plan->key);
    job.priority = request.priority;
    job.payloadOperation = true;
    job.method = method;
    job.procedure = std::move(plan->procedure);
    job.userId = conn.hello.userId;
    job.input = body.dump();
    job.writerInstance = conn.hello.instance;
    job.refreshRoots = plan->refreshRoots;
    (void)m_scheduler.enqueue(std::move(job));
}

void Daemon::acceptRead(Connection& conn, const wire::Request& request) {
    const Json& params = request.params;
    const std::string& method = request.method;
    const auto refuseWith = [&](ErrorCode code, std::string message, Json data = nullptr) {
        refuse(conn.id, request.id, WireError::make(code, std::move(message), std::move(data)));
    };
    ReadJob job;
    job.kind = stringOf(params, "kind");
    const std::string id = stringOf(params, "id");
    if (method == "documents.load" || method == "rows.loadDocument" || method == "documents.versions") {
        if (!isDocumentKind(job.kind)) return refuseWith(ErrorCode::Validation, "unknown document kind " + job.kind);
        if (id.empty()) return refuseWith(ErrorCode::Validation, method + " needs an id");
        job.procedure = method == "documents.versions" ? "versions.list" : "documents.load";
        job.input = Json{{"kind", job.kind}, {"id", id}}.dump();
    } else {
        if (!isRowKind(job.kind)) return refuseWith(ErrorCode::Validation, "unknown row kind " + job.kind);
        const std::string_view prefix = rowPrefix(job.kind);
        if (prefix.empty()) return refuseWith(ErrorCode::Unsupported, "no backend serves " + job.kind + " rows yet", {{"capability", nullptr}});
        if (method == "rows.get") {
            if (id.empty()) return refuseWith(ErrorCode::Validation, "rows.get needs an id");
            job.procedure = std::string(prefix) + ".get";
            job.input = Json{{"id", id}}.dump();
        } else if (method == "rows.getMany") {
            const auto ids = params.find("ids");
            if (ids == params.end() || !ids->is_array()) return refuseWith(ErrorCode::Validation, "rows.getMany needs ids");
            job.procedure = std::string(prefix) + ".getMany";
            job.input = Json{{"ids", *ids}}.dump();
        } else if (method == "rows.list") {
            const auto query = params.find("query");
            job.procedure = std::string(prefix) + ".list";
            job.input = Json{{"query", query != params.end() && query->is_object() ? *query : Json::object()}}.dump();
        } else {
            return refuseWith(ErrorCode::Unsupported, "unknown method " + method, {{"capability", nullptr}});
        }
    }
    if (!hasRead(job.procedure)) {
        return refuseWith(ErrorCode::Unsupported, "the read module lacks " + job.procedure, {{"capability", nullptr}});
    }
    // The operation checks the project of the row it loads, and a list filters by it before the page limit (5.4).
    if (const Scope scope = scopeOf(conn); !scope.all) {
        Json input = Json::parse(job.input, nullptr, false);
        input["scope"] = scope.toJson();
        job.input = input.dump();
    }
    job.seq = m_nextRead++;
    job.connection = conn.id;
    job.requestId = request.id;
    job.priority = request.priority;
    job.method = method;
    job.userId = conn.hello.userId;
    // The head is read before the read is dispatched, so the cursor is never ahead of the data (4.6).
    job.cursor = m_feed.cursor();
    m_reads.push_back(std::move(job));
}

// ---- gap operations (S5) ---------------------------------------------------

// documents.create and documents.remove: the lane procedures `create` and
// `remove`, which run createDocument and removeDocument of document-services.
void Daemon::acceptLifecycle(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const Json& params = request.params;
    const bool create = request.method == "documents.create";
    const auto refuseWith = [&](ErrorCode code, std::string message, Json data = nullptr) {
        refuse(conn.id, request.id, WireError::make(code, std::move(message), std::move(data)));
    };
    const std::string kind = stringOf(params, "kind");
    if (!isDocumentKind(kind)) return refuseWith(ErrorCode::Validation, "unknown document kind " + kind);
    if (!hasLifecycle(create)) {
        return refuseWith(ErrorCode::Unsupported, std::string("the write module lacks ") + (create ? "create" : "remove"),
                          {{"capability", wire::capability::kDocumentsLifecycle}});
    }
    Json input = Json::object();
    std::string id = stringOf(params, "id");
    if (create) {
        input = payload.empty() ? Json::object() : Json::parse(textOf(payload), nullptr, false);
        if (!input.is_object()) return refuseWith(ErrorCode::Validation, "the create input is not a JSON object");
        const std::string projectId = stringOf(params, "projectId");
        if (!projectId.empty() && !input.contains("projectId") && !input.contains("project_id")) input["projectId"] = projectId;
        id = stringOf(input, "id");
        if (id.empty()) id = transport::randomHex32();
    } else if (id.empty()) {
        return refuseWith(ErrorCode::Validation, "documents.remove needs an id");
    }
    input["kind"] = saveKindOf(kind);
    input["id"] = id;
    input["editingInstance"] = conn.hello.instance;
    // The procedure checks the project of the new document, or of the stored one, against the scope (5.4).
    input.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) input["scope"] = scope.toJson();
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = kind + ":" + id;
    job.priority = request.priority;
    job.payloadOperation = create;
    job.method = request.method;
    job.procedure = m_lifecycle ? std::string(kLifecycleProcedure) : std::string(create ? "create" : "remove");
    job.userId = conn.hello.userId;
    job.input = input.dump();
    job.writerInstance = conn.hello.instance;
    job.refreshRoots = true;
    (void)m_scheduler.enqueue(std::move(job));
}

// The methods of the C++ store. They run under the scheduler, so the store
// and the write lane never write at once (D11, D12).
void Daemon::acceptGap(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const std::string renameKind = stringOf(request.params, "kind");
    if (method == "documents.rename" && ((!isDocumentKind(renameKind) && !(m_save && SaveStore::serves(renameKind))) || stringOf(request.params, "id").empty() ||
                                         stringOf(request.params, "name").empty())) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "documents.rename needs kind, id and name"));
        return;
    }
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = GapStore::keyOf(method, request.params);
    job.priority = request.priority;
    job.payloadOperation = method == "assets.updateMetadata" || method == "assets.import" || method == "assets.replaceBytes" ||
                           method == "projects.create";
    job.method = method;
    job.procedure = std::string(kGapProcedure);
    job.userId = conn.hello.userId;
    // The operation checks the project of the row it loads against the scope (5.4).
    Json input = request.params;
    input.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) input["scope"] = scope.toJson();
    job.input = input.dump();
    job.writerInstance = conn.hello.instance;
    (void)m_scheduler.enqueue(std::move(job));
}

// Every method of 7.8 runs in the write scheduler under the key of its asset,
// so a list is ordered after the writes of the document accepted before it.
void Daemon::acceptTextVersion(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const std::string_view markdown = textOf(payload);
    // The Markdown travels in the job as JSON text, which holds UTF-8 only.
    if (!textversions::isUtf8(markdown)) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the Markdown is not valid UTF-8"));
        return;
    }
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = TextVersionStore::keyOf(request.params);
    job.priority = request.priority;
    job.payloadOperation = textversions::answersPayload(request.method);
    job.method = request.method;
    job.procedure = std::string(kTextVersionProcedure);
    job.userId = conn.hello.userId;
    // The scope is the session's. The operation checks the project of the asset it loads against it (5.4).
    Json params = request.params.is_object() ? request.params : Json::object();
    params.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) params["scope"] = scope.toJson();
    job.input = Json{{"params", std::move(params)}, {"payload", markdown}}.dump();
    job.writerInstance = conn.hello.instance;
    job.refreshRoots = true;
    (void)m_scheduler.enqueue(std::move(job));
}

// The store's worker ended the operation. The response is queued before the events of the write.
void Daemon::onTextVersionDone(TextVersionOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        respond(job.connection, job.requestId, std::move(outcome.result), bytesOf(outcome.payload));
        for (auto& event : outcome.events) {
            event.writerInstance = job.writerInstance;
            publish(event);
        }
    }
    m_scheduler.settled();
}

// The store's worker ended the operation. The job keeps the token until its response and events are queued.
void Daemon::onGapDone(GapOutcome outcome) {
    if (!m_running) return;
    if (outcome.error) {
        const WriteJob job = std::move(*m_running);
        m_running.reset();
        refuse(job.connection, job.requestId, std::move(*outcome.error));
        m_scheduler.settled();
        return;
    }
    if (m_running->method == "documents.rename") {
        // The rename is a save with only the name, as timeline.update of the
        // server is. The save writes the project file and gives the one
        // `updated` event (7.1).
        const Json params = Json::parse(m_running->input, nullptr, false);
        const std::string kind = stringOf(params, "kind");
        const Json body = {{"name", stringOf(params, "name")}};
        if (m_save && SaveStore::serves(kind)) {
            // The C++ save store (Q25). It checks the stored project against the scope, in its transaction.
            Json save{{"kind", kind}, {"id", stringOf(params, "id")}, {"baseUpdatedAt", outcome.baseUpdatedAt}, {"payload", body.dump()}};
            if (params.contains("scope")) save["scope"] = params["scope"];
            m_running->procedure = std::string(kSaveProcedure);
            m_running->mutationId = transport::randomHex32();
            m_running->input = save.dump();
        } else {
            Json input = kind == "workflow" ? Json{{"body", body}} : body;
            input["kind"] = saveKindOf(kind);
            input["id"] = stringOf(params, "id");
            input["baseUpdatedAt"] = outcome.baseUpdatedAt;
            input["mutationId"] = transport::randomHex32();
            input["editingInstance"] = m_running->writerInstance;
            if (params.contains("scope")) input["scope"] = params["scope"];
            m_running->procedure = "save";
            m_running->input = input.dump();
        }
        m_running->refreshRoots = true;
        releaseRunning();
        return;
    }
    if (outcome.payloadProcedure.empty()) {
        finishGap(std::move(outcome), {});
        return;
    }
    // The response payload is the row as rows.get returns it.
    const std::string procedure = outcome.payloadProcedure;
    const std::string input = outcome.payloadInput;
    readAs(m_running->userId, procedure, input, Priority::Interactive,
           [outcome = std::move(outcome)](Daemon& self, std::optional<WireError> error, std::string body) mutable {
               if (error) self.m_log.line("warn", "the row of a committed write was not read: " + error->message);
               self.finishGap(std::move(outcome), std::as_bytes(std::span<const char>(body.data(), error ? 0 : body.size())));
           });
}

template<class Done>
void Daemon::readAs(const std::string& userId, const std::string& procedure, std::string input, Priority priority, Done done) {
    if (m_readStore && ReadStore::serves(procedure)) {
        // The read thread posts the outcome to this thread.
        m_readStore->submit(ReadRequest{userId, procedure, std::move(input)}, [mailbox = m_mailbox, done = std::move(done)](ReadOutcome outcome) mutable {
            mailbox->post([done = std::move(done), outcome = std::move(outcome)](Daemon& self) mutable {
                done(self, std::move(outcome.error), std::move(outcome.body));
            });
        });
        return;
    }
    (void)m_store->callReadAs(userId, procedure, std::move(input), priority)
        .forward([mailbox = m_mailbox, done = std::move(done)](Result<Bytes> reply) mutable {
            mailbox->post([done = std::move(done), reply = std::move(reply)](Daemon& self) mutable {
                if (!reply) return done(self, wireErrorOf(reply.error()), {});
                done(self, std::nullopt, std::string(textOf(reply.value().view())));
            });
        });
}

void Daemon::finishGap(GapOutcome outcome, std::span<const std::byte> payload) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    respond(job.connection, job.requestId, std::move(outcome.result), payload);
    // The response is queued before the events of the write, on every connection.
    for (auto& event : outcome.events) {
        event.writerInstance = job.writerInstance;
        publish(event);
    }
    m_scheduler.settled();
}

// ---- grants ----------------------------------------------------------------

Feed::Allowed Daemon::eventGate() const {
    // Runs inside the Feed call that this function's caller makes, on the IO thread.
    return [this](std::uint64_t connection, const wire::ChangeEvent& event) {
        const auto it = m_connections.find(connection);
        return it != m_connections.end() && coversEvent(it->second->grants, scopeOf(*it->second), event);
    };
}

void Daemon::publish(const wire::ChangeEvent& event) {
    for (const auto& out : m_feed.publish(event, eventGate())) {
        if (const auto it = m_connections.find(out.connection); it != m_connections.end()) queueEvent(*it->second, out.frame);
    }
}

// 5.5: the grant set or the project of `conn` changed. Runs between two
// requests, on the IO thread. `exceptRequest` is the request that made the change.
void Daemon::applyGrantChange(Connection& conn, std::uint64_t exceptRequest) {
    const Scope scope = scopeOf(conn);
    // Removes the queued event frames of one subscription. A frame the kernel already has part of stays.
    const auto dropQueued = [&](std::uint64_t sub) {
        for (std::size_t i = conn.out.size(); i-- > 0;) {
            const Outbound& item = conn.out[i];
            if (!item.event || item.sub != sub || (i == 0 && conn.outOffset > 0)) continue;
            conn.queuedBytes -= item.bytes.size();
            m_totalQueued -= item.bytes.size();
            --conn.queuedEvents;
            conn.out.erase(conn.out.begin() + static_cast<std::ptrdiff_t>(i));
        }
    };
    for (const auto& [sub, filter] : m_feed.filtersOf(conn.id)) {
        if (!coversSubscription(conn.grants, scope, filter)) {
            // 2 and 3: its queued events go, and one `revoked` frame closes it.
            dropQueued(sub);
            if (auto revoked = m_feed.revoke(conn.id, sub)) {
                queue(conn, wire::FrameType::Event, wire::toJson(*revoked), {}, {{}, sub, true, false, revoked->event});
            }
            continue;
        }
        // 2: a queued event the new set does not cover. The `prev` chain can
        // not skip a frame, so the subscription's queue is replaced by one
        // baseline at head, as after an overflow (4.6).
        const bool stale = std::any_of(conn.out.begin(), conn.out.end(), [&](const Outbound& item) {
            return item.event && item.sub == sub && item.change && !coversEvent(conn.grants, scope, *item.change);
        });
        if (!stale) continue;
        dropQueued(sub);
        if (auto baseline = m_feed.baseline(conn.id, sub)) {
            queue(conn, wire::FrameType::Event, wire::toJson(*baseline), {}, {{}, sub, true, true, baseline->event});
        }
    }
    // 4: each request still in the scheduler is checked against the new set. A
    // request that already runs finishes under the scope it was accepted with.
    std::vector<std::pair<std::uint64_t, WireError>> denied;
    for (const auto& [id, open] : conn.open) {
        if (id == exceptRequest || open.rule == nullptr) continue;
        auto refusal = authorize(conn.grants, scope, *open.rule, open.params, open.grantPayload);
        if (!refusal && open.rule->cls == MethodClass::ProjectScoped && !(open.scope == scope)) {
            refusal = WireError::make(ErrorCode::GrantDenied, "the project scope changed before " + open.method + " started");
        }
        if (refusal) denied.emplace_back(id, std::move(*refusal));
    }
    for (auto& [id, refusal] : denied) {
        bool waiting = m_scheduler.cancel(conn.id, id).has_value();
        if (const auto it = std::find_if(m_reads.begin(), m_reads.end(), [&](const ReadJob& job) {
                return job.connection == conn.id && job.requestId == id;
            }); it != m_reads.end()) {
            m_reads.erase(it);
            waiting = true;
        }
        // A secret request that waits for the master key is not in the scheduler yet.
        if (m_secrets && m_secrets->cancelWaiting(conn.id, id)) waiting = true;
        if (waiting) refuse(conn.id, id, std::move(refusal));
    }
}

// session.updateManifest (5.5): the app host reloaded the app.
void Daemon::updateManifest(Connection& conn, const wire::Request& request) {
    auto manifest = readManifest(conn.hello.app.manifestPath);
    if (!manifest) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, manifest.error().message));
        return;
    }
    if (manifest.value().sha256 != stringOf(request.params, "manifestHash")) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::ManifestMismatch, "the app manifest does not have the hash of manifestHash",
                                                    {{"daemonHash", manifest.value().sha256}}));
        return;
    }
    auto parsed = GrantSet::fromManifest(manifest.value().text);
    if (!parsed) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, parsed.error().message));
        return;
    }
    // 1: swap the session's grant set. A session project the new set does not grant is dropped.
    conn.grants = std::move(parsed).value();
    conn.hello.app.manifestHash = manifest.value().sha256;
    if (!conn.grants.allowsSessionProject(conn.hello.projectId.value_or(std::string()))) conn.hello.projectId.reset();
    applyGrantChange(conn, request.id);
    respond(conn.id, request.id, {{"grants", grantsJson(conn)}});
}

// ---- backends --------------------------------------------------------------

bool Daemon::canStartPayload(std::uint64_t connection) const {
    const auto it = m_connections.find(connection);
    if (it == m_connections.end()) return true;  // The reply will be dropped.
    const std::uint64_t queued = it->second->queuedBytes;
    if (queued >= m_options.limits.maxOutboundBytes) return false;
    return !m_globalHold || queued < m_options.globalSmallBytes;
}

void Daemon::pumpWrites() {
    if (m_running) return;
    auto job = m_scheduler.take([this](const WriteJob& candidate) {
        return !candidate.payloadOperation || canStartPayload(candidate.connection);
    });
    if (!job) return;
    m_running = std::move(job);
    releaseRunning();
}

// Hands the job that holds the token to its backend: the C++ store, or the write lane.
void Daemon::releaseRunning() {
    if (!m_running) return;
    if (m_gap && m_running->procedure == kGapProcedure) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (!m_crashAtGap.empty() && m_running->method == m_crashAtGap) ::_exit(70);
#endif
        m_gap->submit(GapRequest{m_running->connection, m_running->method, m_running->userId, Json::parse(m_running->input, nullptr, false)},
                      [mailbox = m_mailbox](GapOutcome outcome) {
                          mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onGapDone(std::move(outcome)); });
                      });
        return;
    }
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    if (!m_crashBeforeCommit.empty() && m_running->mutationId == m_crashBeforeCommit) ::_exit(70);
#endif
    if (!m_running->refreshRoots) {
        startWrite();
        return;
    }
    // D12 step 1 and D13: the folders of the owner's workspace rows become the
    // root set before the write is released.
    m_foldersStart = Clock::now();
    readAs(m_running->userId, "workspaces.folders", "{}", Priority::Interactive,
           [](Daemon& self, std::optional<WireError> error, std::string body) {
            {
                self.m_foldersMs = std::chrono::duration<double, std::milli>(Clock::now() - self.m_foldersStart).count();
                ++self.m_foldersReads;
                if (!error) {
                    const Json answer = Json::parse(body, nullptr, false);
                    std::vector<fs::path> folders;
                    if (answer.is_object() && answer.contains("folders") && answer["folders"].is_array()) {
                        for (const auto& folder : answer["folders"]) {
                            if (folder.is_string()) folders.emplace_back(folder.get<std::string>());
                        }
                    }
                    // The IO thread is the one writer of the set.
                    (void)self.m_roots->replace(std::move(folders));
                } else {
                    self.m_log.line("warn", "workspaces.folders failed: " + error->message);
                }
                self.startWrite();
            }
           });
}

// The service's side of the daemon (secrets_service.h). Every function but
// `post` runs on this thread, inside a call the loop made, so `this` is alive.
// `post` holds the mailbox only.
void Daemon::startSecrets(std::unique_ptr<SecretStore> store) {
    SecretsService::Host host;
    host.respond = [this](std::uint64_t connection, std::uint64_t requestId, Json result) { respond(connection, requestId, std::move(result)); };
    host.refuse = [this](std::uint64_t connection, std::uint64_t requestId, WireError error) { refuse(connection, requestId, std::move(error)); };
    host.enqueue = [this](WriteJob job) { return m_scheduler.enqueue(std::move(job)) != 0; };
    host.writeSettled = [this] {
        m_running.reset();
        m_scheduler.settled();
    };
    host.post = [mailbox = m_mailbox](std::function<void(SecretsService&)> fn) {
        mailbox->post([fn = std::move(fn)](Daemon& self) {
            if (self.m_secrets) fn(*self.m_secrets);
        });
    };
    host.log = [this](std::string_view level, std::string_view text) { m_log.line(level, text); };
    m_secrets = std::make_unique<SecretsService>(std::move(store), std::move(host), hostConfiguredSecretKeys());
    m_capabilities.emplace_back(wire::capability::kSecrets);
}

void Daemon::startWrite() {
    if (!m_running) return;
    if (m_save && m_running->procedure == kSaveProcedure) {
        const Json input = Json::parse(m_running->input, nullptr, false);
        SaveRequest request;
        request.userId = m_running->userId;
        request.kind = stringOf(input, "kind");
        request.id = stringOf(input, "id");
        request.baseUpdatedAt = stringOf(input, "baseUpdatedAt");
        request.mutationId = m_running->mutationId;
        request.editingInstance = m_running->writerInstance;
        request.payload = stringOf(input, "payload");
        // The one checked reader of a scope. A malformed one grants nothing.
        const store::Scope scope = store::Scope::of(input);
        request.scopeAll = scope.all && scope.valid;
        if (scope.valid) request.scopeProjects = scope.projects;
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        m_save->submit(std::move(request), [mailbox = m_mailbox](SaveOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSaveDone(std::move(outcome)); });
        });
        return;
    }
    if (m_textVersions && m_running->procedure == kTextVersionProcedure) {
        Json input = Json::parse(m_running->input, nullptr, false);
        TextVersionRequest request;
        request.method = m_running->method;
        request.userId = m_running->userId;
        request.params = input.is_object() && input.contains("params") ? std::move(input["params"]) : Json::object();
        request.payload = stringOf(input, "payload");
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        m_textVersions->submit(std::move(request), [mailbox = m_mailbox](TextVersionOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onTextVersionDone(std::move(outcome)); });
        });
        return;
    }
    if (m_lifecycle && m_running->procedure == kLifecycleProcedure) {
        LifecycleRequest request;
        request.create = m_running->method == "documents.create";
        request.userId = m_running->userId;
        request.kind = std::string(wireKindOf(stringOf(Json::parse(m_running->input, nullptr, false), "kind")));
        request.input = m_running->input;
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        m_lifecycle->submit(std::move(request), [mailbox = m_mailbox](LifecycleOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onLifecycleDone(std::move(outcome)); });
        });
        return;
    }
    if (m_secrets && m_running->method.starts_with("secrets.")) {
        // The C++ store's write thread runs it while the job holds the token (D12).
        m_secrets->startWrite(*m_running);
        return;
    }
    (void)m_store->callWriteSettledAs(m_running->userId, m_running->procedure, m_running->input, m_running->priority)
        .forward([mailbox = m_mailbox](Result<datastore::SettledWrite> settled) {
            mailbox->post([settled = std::move(settled)](Daemon& self) mutable { self.onWriteSettled(std::move(settled)); });
        });
}

// A documents.save of the C++ save store ended: the same answer and events as the lane's save.
void Daemon::onSaveDone(SaveOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        const Json input = Json::parse(job.input, nullptr, false);
        Json afterCommit = Json::array();
        for (const auto& report : outcome.afterCommit) {
            afterCommit.push_back({{"step", report.step}, {"message", report.message}});
            ++m_afterCommitFailures;
            m_afterCommit.push_back({stringOf(input, "kind"), stringOf(input, "id"), report.step, report.message, transport::nowMs()});
            while (m_afterCommit.size() > 16) m_afterCommit.pop_front();
            m_log.line("warn", "save " + stringOf(input, "id") + ": " + report.step + " failed after the commit: " + report.message);
        }
        // 0 for a kind that records no schema version, as the write lane answered it.
        Json revision = {{"updatedAt", outcome.updatedAt}, {"schemaVersion", outcome.schemaVersion}};
        if (job.method == "documents.rename") {
            respond(job.connection, job.requestId, {{"revision", std::move(revision)}});
        } else {
            respond(job.connection, job.requestId,
                    {{"revision", std::move(revision)},
                     {"projectId", outcome.projectId},
                     {"replayed", outcome.replayed},
                     {"afterCommit", std::move(afterCommit)}});
        }
        // The response is queued before the events of the write, on every connection.
        for (auto& event : outcome.events) {
            event.writerInstance = job.writerInstance;
            for (const auto& out : m_feed.publish(event, eventGate())) {
                if (const auto it = m_connections.find(out.connection); it != m_connections.end()) queueEvent(*it->second, out.frame);
            }
        }
    }
    m_scheduler.settled();
}

// D12 step 5: stamp, queue the response, number and queue the events, take the token back.
void Daemon::onWriteSettled(Result<datastore::SettledWrite> settled) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (!settled) {
        refuse(job.connection, job.requestId, wireErrorOf(settled.error()));
    } else if (!settled.value().end.ok) {
        refuse(job.connection, job.requestId, wireErrorOf(settled.value().end));
    } else {
        const datastore::SettledWrite& write = settled.value();
        if (job.method == "documents.save") {
            const Json row = Json::parse(write.end.json, nullptr, false);
            const Json input = Json::parse(job.input, nullptr, false);
            Json afterCommit = Json::array();
            for (const auto& report : write.reports) {
                afterCommit.push_back({{"step", report.step}, {"message", report.message}});
                ++m_afterCommitFailures;
                m_afterCommit.push_back({std::string(wireKindOf(stringOf(input, "kind"))),
                                         report.documentId.empty() ? stringOf(input, "id") : report.documentId, report.step,
                                         report.message, transport::nowMs()});
                while (m_afterCommit.size() > 16) m_afterCommit.pop_front();
                m_log.line("warn", "save " + report.documentId + ": " + report.step + " failed after the commit: " + report.message);
            }
            std::string projectId = stringOf(row, "projectId");
            if (projectId.empty()) projectId = stringOf(row, "project_id");
            respond(job.connection, job.requestId,
                    {{"revision", revisionOf(row)},
                     {"projectId", std::move(projectId)},
                     {"replayed", row.is_object() && row.value("replayed", false)},
                     {"afterCommit", std::move(afterCommit)}});
        } else if (job.method == "documents.rename") {
            respond(job.connection, job.requestId, {{"revision", revisionOf(Json::parse(write.end.json, nullptr, false))}});
        } else if (job.method == "documents.create") {
            const Json row = Json::parse(write.end.json, nullptr, false);
            respond(job.connection, job.requestId, {{"id", stringOf(row, "id")}, {"revision", revisionOf(row)}}, bytesOf(write.end.json));
        } else if (job.method == "documents.remove") {
            respond(job.connection, job.requestId, Json::object());
        } else {
            respond(job.connection, job.requestId, Json::object(), bytesOf(write.end.json));
        }
        // The response is queued before the events of the write, on every connection.
        std::vector<wire::ChangeEvent> events;
        if (isRowWriteMethod(job.method)) {
            events = rowWriteEvents(job.method, Json::parse(job.input, nullptr, false), Json::parse(write.end.json, nullptr, false),
                                    job.writerInstance, job.userId);
        } else {
            for (const auto& event : write.events) events.push_back(wireEventOf(event, job.writerInstance));
        }
        for (const auto& event : events) {
            for (const auto& out : m_feed.publish(event, eventGate())) {
                if (const auto it = m_connections.find(out.connection); it != m_connections.end()) queueEvent(*it->second, out.frame);
            }
        }
    }
    m_scheduler.settled();
}

// A documents.create or documents.remove of the C++ lifecycle store ended.
void Daemon::onLifecycleDone(LifecycleOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        if (!outcome.fileFailure.empty()) m_log.line("warn", job.method + " " + job.key + ": the project file: " + outcome.fileFailure);
        if (job.method == "documents.create") {
            const Json document = Json::parse(outcome.payload, nullptr, false);
            respond(job.connection, job.requestId, {{"id", stringOf(document, "id")}, {"revision", revisionOf(document)}},
                    std::as_bytes(std::span<const char>(outcome.payload)));
        } else {
            respond(job.connection, job.requestId, Json::object());
        }
        // The response is queued before the events of the write, on every connection.
        for (auto& event : outcome.events) {
            event.writerInstance = job.writerInstance;
            publish(event);
        }
    }
    m_scheduler.settled();
}

void Daemon::pumpReads() {
    while (!m_readBusy && !m_reads.empty()) {
        auto best = m_reads.end();
        for (auto it = m_reads.begin(); it != m_reads.end(); ++it) {
            if (!canStartPayload(it->connection)) continue;
            if (best == m_reads.end() || it->priority < best->priority || (it->priority == best->priority && it->seq < best->seq)) best = it;
        }
        if (best == m_reads.end()) return;
        ReadJob job = std::move(*best);
        m_reads.erase(best);
        m_readBusy = true;
        const std::string userId = job.userId;
        const std::string procedure = job.procedure;
        std::string input = std::move(job.input);
        const Priority priority = job.priority;
        readAs(userId, procedure, std::move(input), priority,
               [job = std::move(job)](Daemon& self, std::optional<WireError> error, std::string body) mutable {
                   self.m_readBusy = false;
                   self.onReadDone(std::move(job), std::move(error), std::move(body));
               });
    }
}

void Daemon::onReadDone(ReadJob job, std::optional<WireError> error, std::string text) {
    if (error) {
        refuse(job.connection, job.requestId, std::move(*error));
        return;
    }
    Json result = {{"cursor", wire::toJson(job.cursor)}};
    const auto body = std::as_bytes(std::span<const char>(text));
    if (job.method == "documents.load") {
        result["revision"] = revisionOf(Json::parse(textOf(body), nullptr, false));
    } else if (job.method == "rows.list") {
        const std::string next = nextCursorOf(job.kind, Json::parse(textOf(body), nullptr, false));
        result["hasMore"] = !next.empty();
        result["nextCursor"] = next;
    }
    respond(job.connection, job.requestId, std::move(result), body);
}

// ---- lifecycle -------------------------------------------------------------

Json Daemon::status() const {
    Json connections = Json::array();
    const auto now = Clock::now();
    for (const auto& [id, conn] : m_connections) {
        connections.push_back({{"session", id},
                               {"app", conn->hello.app.name.empty() ? conn->hello.app.id : conn->hello.app.name},
                               {"pid", conn->pid},
                               {"sinceMs", std::chrono::duration_cast<std::chrono::milliseconds>(now - conn->since).count()},
                               {"subscriptions", m_feed.subscriptionsOf(id)},
                               {"queuedBytes", conn->queuedBytes},
                               {"openRequests", conn->open.size()}});
    }
    Json afterCommit = Json::array();
    for (const auto& record : m_afterCommit) {
        afterCommit.push_back({{"kind", record.kind}, {"id", record.id}, {"step", record.step}, {"message", record.message}, {"timeMs", record.timeMs}});
    }
    return {{"version", kDaemonVersion},
            {"pid", static_cast<std::int64_t>(transport::selfPid())},
            {"instanceId", m_instanceId},
            {"database", wire::pathUtf8(m_endpoint.database)},
            {"uptimeMs", std::chrono::duration_cast<std::chrono::milliseconds>(now - m_started).count()},
            {"schemaVersion", m_schemaVersion},
            {"head", m_feed.head()},
            {"queuedBytes", m_totalQueued},
            {"maxQueuedBytes", m_maxQueued},
            {"afterCommitFailures", m_afterCommitFailures},
            {"afterCommit", std::move(afterCommit)},
            {"connections", std::move(connections)},
            {"subscriptions", m_feed.subscriptions()},
            {"writesWaiting", m_scheduler.waiting()},
            {"readsWaiting", m_reads.size()},
            {"foldersReads", m_foldersReads},
            {"foldersReadMs", m_foldersMs},
            {"draining", m_draining}};
}

// Steps 1 to 3 of the exit (6.3).
void Daemon::beginDrain(const std::string& reason) {
    if (m_draining) return;
    m_draining = true;
    m_drainReason = reason;
    m_drainStarted = Clock::now();
    m_log.line("info", "draining: " + reason);
    // 1. Close the listener. A client in the backlog sees EOF before welcome.
    m_listener.reset();
    transport::removeEndpoint(m_endpoint);
    if (auto marked = m_lock->rewriteRecord({m_instanceId, std::string(wire::kDaemonLockAppName), m_endpoint.fileName, true}); !marked) {
        m_log.line("warn", "cannot mark the holder record as draining: " + marked.error().message);
    }
    // 2. Delete daemon.json.
    removeDaemonRecord(m_endpoint.dbDir);
    // 3. Stop the scheduler. It accepts no write, and the waiting ones are refused.
    const WireError shutting = WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", reason}});
    for (const auto& job : m_scheduler.stop()) refuse(job.connection, job.requestId, shutting);
    for (const auto& job : std::exchange(m_reads, {})) refuse(job.connection, job.requestId, shutting);
    if (m_secrets) m_secrets->beginDrain(shutting);
}

int Daemon::run() {
    std::vector<transport::PollItem> fds;
    std::vector<std::uint64_t> ids;
    bool writeSettled = true;
    while (true) {
        if (m_draining) {
            // 4. Wait until the job that holds the token has settled, with no cancel request.
            // A read in flight ends too, so its client gets the answer before goodbye.
            writeSettled = !m_running;
            const bool secretRead = m_secrets && m_secrets->busy();
            if ((writeSettled && !m_readBusy && !secretRead) || Clock::now() - m_drainStarted > m_options.writeWait) break;
        }
        fds.clear();
        ids.clear();
        fds.push_back({m_mailbox->pipe.read.get(), transport::kPollIn, 0});
        fds.push_back({m_listener.get(), transport::kPollIn, 0});
        for (const auto& [id, conn] : m_connections) {
            fds.push_back({conn->fd.get(), conn->out.empty() ? transport::kPollIn : transport::pollWith(transport::kPollIn, transport::kPollOut), 0});
            ids.push_back(id);
        }
        int waitMs = 500;
        if (m_idleSince && m_options.idleTimeout.count() > 0 && !m_draining) {
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(*m_idleSince + m_options.idleTimeout - Clock::now()).count();
            waitMs = static_cast<int>(std::clamp<long long>(left, 0, waitMs));
        }
        if (m_draining) waitMs = std::min(waitMs, 50);
        const int ready = transport::pollStreams(fds, waitMs);
        if (ready < 0) {
            m_log.line("error", "poll failed");
            beginDrain("poll_failed");
            continue;
        }

        for (auto& fn : m_mailbox->take()) fn(*this);
        if (ready > 0) {
            if (transport::pollHas(fds[1].revents, transport::kPollIn)) acceptClients();
            for (std::size_t i = 0; i < ids.size(); ++i) {
                const auto it = m_connections.find(ids[i]);
                if (it == m_connections.end()) continue;
                const short events = fds[i + 2].revents;
                if (transport::pollHas(events, transport::kPollIn)) readConnection(*it->second);
                else if (transport::pollHas(events, transport::kPollHup) || transport::pollHas(events, transport::kPollErr) ||
                         transport::pollHas(events, transport::kPollInvalid)) {
                    it->second->closing = true;
                }
            }
        }
        if (!m_draining) {
            pumpWrites();
            pumpReads();
        }
        const auto now = Clock::now();
        for (const auto& [id, conn] : m_connections) {
            if (conn->closing) continue;
            flush(*conn);
            // A connection that accepts no byte for stallTimeout with data queued is closed (4.7).
            if (!conn->out.empty() && now - conn->lastProgress > m_options.stallTimeout) {
                m_log.line("warn", "session " + std::to_string(id) + " stalled and was closed");
                conn->closing = true;
            }
        }
        reap();
        // A start of a payload operation can become possible when a queue drained or a connection left.
        if (!m_draining) {
            pumpWrites();
            pumpReads();
        }
        if (!m_draining && m_idleSince && m_options.idleTimeout.count() > 0 && m_connections.empty() &&
            Clock::now() - *m_idleSince >= m_options.idleTimeout) {
            beginDrain("idle");
        }
    }
    return finish(writeSettled);
}

// Steps 5 to 9 of the exit (6.3).
int Daemon::finish(bool writeSettled) {
    // 5. Close every connection: goodbye, a short time to send it, then the close.
    const wire::Goodbye bye{m_drainReason, WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", m_drainReason}})};
    for (const auto& [id, conn] : m_connections) {
        if (!conn->closing) queue(*conn, wire::FrameType::Goodbye, wire::toJson(bye));
    }
    // A connection gets time while it takes bytes: 500 ms with no progress, 10 s in all.
    const auto limit = Clock::now() + std::chrono::seconds(10);
    while (Clock::now() < limit) {
        bool pending = false;
        const auto now = Clock::now();
        for (const auto& [id, conn] : m_connections) {
            if (conn->closing || conn->out.empty()) continue;
            flush(*conn);
            pending = pending || (!conn->out.empty() && !conn->closing && now - conn->lastProgress < std::chrono::milliseconds(500));
        }
        if (!pending) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    m_connections.clear();
    if (!writeSettled) {
        // 8. The write did not settle in time: no checkpoint. The OS frees the
        // lock with the process, and SQLite replays the WAL on the next open.
        m_log.line("error", "a write did not settle before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    // 6. Shut the C++ store's threads down (11.1). A key loader that still
    // blocks in the OS store cannot be cancelled: the process ends as in step 8.
    if (m_secrets && m_secrets->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the secrets store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_secrets.reset();
    // The C++ store of the gap operations ends first: its worker holds a SQLite connection.
    if (m_gap && m_gap->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the gap store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_gap.reset();
    // The C++ save store ends for the same reason.
    if (m_save && m_save->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the save store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_save.reset();
    // The C++ read and lifecycle stores end for the same reason.
    if ((m_readStore && m_readStore->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) ||
        (m_lifecycle && m_lifecycle->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete)) {
        m_log.line("error", "the read or lifecycle store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_readStore.reset();
    m_lifecycle.reset();
    if (m_textVersions && m_textVersions->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the text version store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_textVersions.reset();
    // 6. Shut both lanes down. Complete means each worker is joined.
    if (m_store->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "a lane did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_store.reset();
    checkpointWal(m_endpoint.database);
    // 9. Release writer.lock, after every SQLite handle is closed and every worker has ended.
    m_log.line("info", "exit");
    m_lock->release();
    return kExitOk;
}

std::optional<std::uint64_t> parseNumber(const std::string& text) {
    std::uint64_t value = 0;
    const auto [end, ec] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (ec != std::errc() || end != text.data() + text.size()) return std::nullopt;
    return value;
}

} // namespace

Result<ServeOptions> parseServeArgs(std::span<const std::string> args) {
    ServeOptions options;
    for (std::size_t i = 0; i < args.size(); ++i) {
        const std::string& flag = args[i];
        if (i + 1 >= args.size()) return Error{Errc::Invalid, flag + " needs a value", {}};
        const std::string& value = args[++i];
        if (flag == "--database") {
            options.database = wire::pathFromUtf8(value);
            continue;
        }
        if (flag == "--status") {
            auto channel = openStatusChannel(value);
            if (!channel) return channel.error();
            options.statusFd = channel.value();
            continue;
        }
        if (flag == "--module-dir") {
            options.moduleDir = wire::pathFromUtf8(value);
            continue;
        }
        const auto number = parseNumber(value);
        if (!number) return Error{Errc::Invalid, flag + " needs a number, not " + value, {}};
        if (flag == "--idle-timeout-ms") options.idleTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--max-payload-bytes") options.limits.maxPayloadBytes = *number;
        else if (flag == "--max-requests") options.limits.maxRequests = *number;
        else if (flag == "--max-inbound-bytes") options.limits.maxInboundBytes = *number;
        else if (flag == "--max-outbound-bytes") options.limits.maxOutboundBytes = *number;
        else if (flag == "--event-queue") options.limits.eventQueue = *number;
        else if (flag == "--global-cap-bytes") options.globalCapBytes = *number;
        else if (flag == "--global-resume-bytes") options.globalResumeBytes = *number;
        else if (flag == "--global-small-bytes") options.globalSmallBytes = *number;
        else if (flag == "--stall-timeout-ms") options.stallTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--write-wait-ms") options.writeWait = std::chrono::milliseconds(*number);
        else return Error{Errc::Invalid, "unknown flag " + flag, {}};
    }
    if (options.database.empty()) return Error{Errc::Invalid, "serve needs --database <path>", {}};
    return options;
}

int serve(ServeOptions options) {
    transport::ignoreBrokenPipeSignal();
    const int statusFd = options.statusFd;
    const auto failed = [statusFd](const std::string& message, int exitCode = kExitStartFailed) {
        sendLaunchResult(statusFd, {{"result", "failed"}, {"message", message}});
        return exitCode;
    };
    // The daemon refuses to start with maxInboundBytes below maxPayloadBytes (4.7).
    if (auto limits = wire::validate(options.limits); !limits) return failed(limits.error().message, kExitUsage);
    if (options.limits.maxRequests == 0 || options.limits.eventQueue == 0) return failed("limits must be above zero", kExitUsage);

    auto endpoint = transport::endpointFor(options.database);
    if (!endpoint) return failed(endpoint.error().message);
    const std::string instanceId = transport::randomHex32();

    // 1. Acquire writer.lock with the holder record of D2.
    const datastore::LockRecord lockRecord{instanceId, std::string(wire::kDaemonLockAppName), endpoint.value().fileName, false};
    auto acquired = datastore::WriterLock::acquire(endpoint.value().dbDir, lockRecord);
    // A holder with no readable record wrote none yet, or left between the two
    // steps of the acquire. It names no owner, so the daemon asks again (Q20).
    const auto unreadable = [&acquired] {
        if (!acquired) return acquired.error().subject == "writer_locked";
        const auto* holder = std::get_if<datastore::LockHolder>(&acquired.value());
        return holder != nullptr && holder->pid <= 0 && holder->appName.empty();
    };
    for (int attempt = 0; attempt < 20 && unreadable(); ++attempt) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        acquired = datastore::WriterLock::acquire(endpoint.value().dbDir, lockRecord);
    }
    if (!acquired) return failed(acquired.error().message);
    if (const auto* holder = std::get_if<datastore::LockHolder>(&acquired.value())) {
        sendLaunchResult(statusFd, launchResultForHolder(*holder, endpoint.value()));
        return kExitNotOwner;
    }
    // 2. One lock object until the last step of the exit. Shared with the
    // migration lane and the backends, which borrow it.
    auto lock = std::make_shared<datastore::WriterLock>(std::get<datastore::WriterLock>(std::move(acquired).value()));

    Log log(endpoint.value().dbDir);
    const fs::path moduleDir = options.moduleDir.empty() ? findModuleDir() : options.moduleDir;
    if (moduleDir.empty()) {
        lock->release();
        return failed("the service modules were not found: set NODETOOL_MODULE_DIR");
    }

    // Shared with the write lane's worker and its observer.
    auto roots = std::make_shared<gr::FolderRoots>();
    auto hooks = std::make_shared<LaneHooks>();
    datastore::DatastoreOptions storeOptions;
    storeOptions.database = endpoint.value().database;
    storeOptions.writeModuleDir = moduleDir;
    storeOptions.readModuleDir = moduleDir;
    // The module needs one fixed folder grant to load: the data folder (D13).
    storeOptions.projectFolders = {endpoint.value().dbDir};
    storeOptions.instanceId = instanceId;
    storeOptions.appName = std::string(wire::kDaemonLockAppName);
    storeOptions.dynamicFolders = roots;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    storeOptions.settledEndObserver = [hooks](std::string_view procedure, std::string_view input, bool ok) {
        if (procedure != "save" || !ok) return;
        std::string crash;
        std::uint32_t holdMs = 0;
        {
            std::lock_guard guard(hooks->mutex);
            crash = hooks->crashAfterCommit;
            holdMs = std::exchange(hooks->holdAfterCommitMs, 0U);
        }
        // After the guest ended the call, before the work that follows the commit (9.3).
        if (!crash.empty() && input.find("\"mutationId\":\"" + crash + "\"") != std::string_view::npos) ::_exit(71);
        if (holdMs != 0) std::this_thread::sleep_for(std::chrono::milliseconds(holdMs));
    };
#endif

    // 3. Check the schema under the lock (D10). Behind: migrate with the held lock, then check again.
    SchemaReport schema = checkSchema(endpoint.value().database);
    if (schema.state == SchemaState::Behind) {
        log.line("info", "migrating: " + schema.message);
        if (auto migrated = datastore::Datastore::migrateDatabase(storeOptions, lock); !migrated) {
            log.line("error", "migration failed: " + migrated.error().message);
            sendLaunchResult(statusFd, {{"result", "migration_failed"}, {"message", migrated.error().message}});
            // A migrate worker that did not end can still hold SQLite: end
            // without a release, so the OS frees the lock with the worker.
            if (migrated.error().subject == "migration_failed") ::_exit(kExitStartFailed);
            lock->release();
            return kExitStartFailed;
        }
        schema = checkSchema(endpoint.value().database);
    }
    if (schema.state == SchemaState::TooNew) {
        log.line("error", schema.message);
        sendLaunchResult(statusFd, {{"result", "schema_too_new"}, {"database", schema.newestApplied}, {"daemon", schema.newestKnown},
                                    {"message", schema.message}});
        lock->release();
        return kExitSchemaTooNew;
    }
    if (schema.state != SchemaState::Equal) {
        log.line("error", "schema check failed: " + schema.message);
        sendLaunchResult(statusFd, {{"result", "migration_failed"}, {"message", schema.message}});
        lock->release();
        return kExitStartFailed;
    }

    // 5. Start the backends with the held lock.
    auto opened = datastore::Datastore::open(storeOptions, lock);
    if (!opened) {
        lock->release();
        return failed("cannot open the datastore: " + opened.error().message);
    }
    auto store = std::move(opened).value();
    const auto stopStore = [&store, &lock] {
        if (store->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) ::_exit(kExitStartFailed);
        store.reset();
        lock->release();
    };
    // Shared with the completions of lane operations.
    auto mailbox = std::make_shared<Mailbox>();
    auto pipe = transport::makeWakePipe();
    if (!pipe) {
        stopStore();
        return failed(pipe.error().message);
    }
    mailbox->pipe = std::move(pipe).value();

    // The C++ store of secrets.v1 on its own connections (11.1), a backend of
    // step 5: it opens before the daemon listens. The master key loads at the
    // first secret operation (D9). No daemon runs without secrets.v1 (Q24).
    auto userDir = wire::userRuntimeDir();
    if (!userDir) {
        stopStore();
        return failed("no folder for master-key.lock: " + userDir.error().message);
    }
    auto secrets = SecretStore::open(secretStoreOptionsFor(endpoint.value().database, userDir.value()));
    if (!secrets) {
        stopStore();
        return failed("cannot open the secret store: " + secrets.error().message);
    }

    // 6 and 7. Remove a leftover socket file and listen.
    auto listener = transport::listenEndpoint(endpoint.value());
    if (!listener) {
        // No key loader runs yet, so the store's threads join at once. Its connections close before the lock goes.
        secrets.value().reset();
        stopStore();
        return failed(listener.error().message);
    }

    // The C++ store of the gap operations. Its open runs the import recovery of 4.8, before any client connects.
    auto gap = GapStore::open({endpoint.value().database, instanceId});
    if (!gap) {
        secrets.value().reset();
        stopStore();
        return failed(gap.error().message);
    }

    // The C++ save of documents.save (Q25), with the folder set the daemon replaces (D13).
    auto save = SaveStore::open({endpoint.value().database, roots});
    if (!save) {
        secrets.value().reset();
        gap.value().reset();
        stopStore();
        return failed(save.error().message);
    }

    // The C++ reads and the C++ create and remove (Q25). A failure closes what is open, before the lock goes.
    auto nativeReads = ReadStore::open(endpoint.value().database);
    auto nativeLifecycle = LifecycleStore::open(endpoint.value().database);
    if (!nativeReads || !nativeLifecycle) {
        const std::string message = !nativeReads ? nativeReads.error().message : nativeLifecycle.error().message;
        if (nativeReads) nativeReads.value().reset();
        if (nativeLifecycle) nativeLifecycle.value().reset();
        secrets.value().reset();
        gap.value().reset();
        save.value().reset();
        stopStore();
        return failed(message);
    }

    // The C++ store of Markdown document versions (7.8), with the folder set the daemon replaces (D13).
    auto textVersions = TextVersionStore::open({endpoint.value().database, roots});
    if (!textVersions) {
        nativeReads.value().reset();
        nativeLifecycle.value().reset();
        secrets.value().reset();
        gap.value().reset();
        save.value().reset();
        stopStore();
        return failed(textVersions.error().message);
    }

    // 8. Write daemon.json and report `serving`.
    wire::DaemonRecord record;
    record.pid = static_cast<std::int64_t>(transport::selfPid());
    record.startedAtMs = transport::nowMs();
    record.instanceId = instanceId;
    record.endpoint = wire::pathUtf8(endpoint.value().socket);
    record.daemonVersion = std::string(kDaemonVersion);
    record.dataDir = wire::pathUtf8(endpoint.value().dbDir);
    record.database = wire::pathUtf8(endpoint.value().database);
    if (auto written = writeDaemonRecord(endpoint.value().dbDir, record); !written) log.line("warn", written.error().message);
    log.line("info", "serving " + wire::pathUtf8(endpoint.value().database) + " at " + wire::pathUtf8(endpoint.value().socket) + " as " + instanceId);
    sendLaunchResult(statusFd, {{"result", "serving"}, {"instanceId", instanceId}, {"pid", record.pid}});

    Parts parts{std::move(options), std::move(endpoint).value(), instanceId, schema.newestKnown, std::move(lock), std::move(store),
                std::move(roots), std::move(mailbox), std::move(hooks), std::move(listener).value()};
    parts.gap = std::move(gap).value();
    parts.save = std::move(save).value();
    parts.reads = std::move(nativeReads).value();
    parts.lifecycle = std::move(nativeLifecycle).value();
    parts.textVersions = std::move(textVersions).value();
    parts.secrets = std::move(secrets).value();
    // 9. The idle timer starts with the loop.
    Daemon daemon(std::move(parts), log);
    return daemon.run();
}

} // namespace nodetool::daemon::server
