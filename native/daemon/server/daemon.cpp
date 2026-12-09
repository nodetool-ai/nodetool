#include "daemon.h"

#include "examples_store.h"
#include "feed.h"
#include "gap_store.h"
#include "lifecycle_store.h"
#include "migrate_helper.h"
#include "read_store.h"
#include "run_trace_reads.h"
#include "save_store.h"
#include "grants.h"
#include "row_generic.h"
#include "row_write_store.h"
#include "rows_write.h"
#include "scheduler.h"
#include "schema_check.h"
#include "secrets_service.h"
#include "settings_store.h"
#include "text_versions.h"
#include "trigger_service.h"
#include "version_store.h"
#include "start.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/errors.h"
#include "nodetool/daemon/wire/frame.h"

#include <nodetool/core/folder_roots.h>
#include <nodetool/datastore/writer_lock.h>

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
#include <set>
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

// The handoff from the store workers to the IO thread (11.1): a mutex-guarded
// queue plus a wake-up. A reply names a connection by id, never by pointer.
// Thread-safe: `mutex` guards `items`. Shared by the IO thread and the
// completions of store operations, which can outlive the loop.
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

// WriteJob::procedure of a job the C++ gap store runs. No read procedure has this name.
constexpr std::string_view kGapProcedure = "\x01gap";
// WriteJob::procedure of a documents.save the C++ save store runs (Q25).
constexpr std::string_view kSaveProcedure = "\x01save";
// The procedure name of a documents.create or documents.remove the C++ lifecycle store runs (Q25).
constexpr std::string_view kLifecycleProcedure = "\x01lifecycle";
// The procedure name of a row write or a project write the C++ row write store runs (7.6).
constexpr std::string_view kRowWriteProcedure = "\x01rows";
// The procedure name of a request the C++ text version store runs (7.8).
constexpr std::string_view kTextVersionProcedure = "\x01text";
// The procedure name of a request the C++ document version store runs (7.1, gap C4).
constexpr std::string_view kVersionProcedure = "\x01version";
// The procedure name of a settings.* request the C++ settings store runs (7.3).
constexpr std::string_view kSettingsProcedure = "\x01settings";
// The procedure name of a project list that first makes the owner's Personal
// project on the C++ row write store, then reads (rowwrites::kEnsurePersonal).
constexpr std::string_view kPersonalProcedure = "\x01personal";

std::string_view saveKindOf(std::string_view kind) noexcept { return kind == "image_document" ? "sketch" : kind; }
std::string_view wireKindOf(std::string_view kind) noexcept { return kind == "sketch" ? "image_document" : kind; }

bool isDocumentKind(std::string_view kind) noexcept {
    return kind == "workflow" || kind == "script" || kind == "storyboard" || kind == "image_document" || kind == "timeline" ||
           kind == "jsscript" || kind == "application";
}

// The read module's prefix of a row kind (native/rows/src/rows.cpp, then jsscript, application, entity and
// workspace, the folder of a project, which only a trusted host reads). Empty: no procedure.
std::string_view rowPrefix(std::string_view kind) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 14> kPrefixes{{
        {"asset", "assets"}, {"workflow", "workflows"}, {"job", "jobs"}, {"thread", "threads"},
        {"message", "messages"}, {"script", "scripts"}, {"storyboard", "storyboards"},
        {"image_document", "imageDocuments"}, {"timeline", "timelines"}, {"project", "projects"},
        {"jsscript", "jsScripts"}, {"application", "applications"}, {"entity", "entities"},
        {"workspace", "workspaces"}}};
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

// A row's revision, camelCase or, for a workflow row (wrapped in {role, workflow}), snake_case. `schemaVersion` may be null (Q11).
Json revisionOf(const Json& row) {
    const Json& target = (row.is_object() && row.contains("workflow") && row["workflow"].is_object()) ? row["workflow"] : row;
    std::string updatedAt = stringOf(target, "updatedAt");
    if (updatedAt.empty()) updatedAt = stringOf(target, "updated_at");
    Json version = nullptr;
    if (target.is_object()) {
        const auto it = target.contains("schemaVersion") ? target.find("schemaVersion") : target.find("schema_version");
        if (it != target.end() && it->is_number_integer()) version = *it;
    }
    return {{"updatedAt", std::move(updatedAt)}, {"schemaVersion", std::move(version)}};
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
    // Owned by the daemon, which releases it in the last step of the exit (6.3).
    std::unique_ptr<datastore::WriterLock> lock;
    // Shared with the C++ save and text version stores, which read it at every
    // file operation on their worker threads (D13).
    std::shared_ptr<FolderRoots> roots;
    // Shared with the completions of store operations.
    std::shared_ptr<Mailbox> mailbox;
    transport::Fd listener;
    // The C++ store of secrets.v1 (11.1). The daemon's SecretsService owns it.
    std::unique_ptr<SecretStore> secrets = nullptr;
    // The C++ store of the gap operations (S5). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<GapStore> gap = nullptr;
    // The C++ save of documents.save (Q25). Owned by the daemon until step 6 of the exit.
    // Required: serve() does not start without it, nor without the two stores below (Q24).
    std::unique_ptr<SaveStore> save = nullptr;
    // The C++ reads, and the C++ create and remove (Q25). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<ReadStore> reads = nullptr;
    std::unique_ptr<LifecycleStore> lifecycle = nullptr;
    // The C++ store of Markdown document versions (7.8). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<TextVersionStore> textVersions = nullptr;
    // The C++ store of one document version (7.1, gap C4). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<VersionStore> versions = nullptr;
    // The C++ store of settings.v1 (7.3). Owned by the daemon until step 6 of the exit.
    // Required: serve() does not start without it (Q24).
    std::unique_ptr<SettingsStore> settings = nullptr;
    // The C++ store of rows.write.v1, projects.update and projects.remove (7.6). Owned by the daemon until step 6 of the exit.
    // Required: serve() does not start without it (Q24).
    std::unique_ptr<RowWriteStore> rowWrites = nullptr;
    // The C++ trigger scheduler, file-watcher, and runner manager (triggers.v1).
    std::unique_ptr<TriggerService> triggers = nullptr;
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
// by the thread that runs run(). Store workers reach it only through Mailbox.
class Daemon {
public:
    Daemon(Parts parts, Log& log)
        : m_options(std::move(parts.options)), m_endpoint(std::move(parts.endpoint)), m_instanceId(std::move(parts.instanceId)),
          m_schemaVersion(std::move(parts.schemaVersion)), m_lock(std::move(parts.lock)),
          m_roots(std::move(parts.roots)), m_mailbox(std::move(parts.mailbox)), m_listener(std::move(parts.listener)), m_log(log),
          m_feed(m_instanceId) {
        m_readStore = std::move(parts.reads);
        m_lifecycle = std::move(parts.lifecycle);
        m_textVersions = std::move(parts.textVersions);
        if (m_textVersions) m_capabilities.emplace_back(wire::capability::kAssetsText);
        m_versions = std::move(parts.versions);
        if (m_versions) m_capabilities.emplace_back(wire::capability::kDocumentsVersionsWrite);
        // The C++ save and read stores serve these, with no lane (Q25).
        m_capabilities.emplace_back(wire::capability::kDocumentsCore);
        m_capabilities.emplace_back(wire::capability::kDocumentsOps);
        m_capabilities.emplace_back(wire::capability::kDocumentsVersions);
        m_capabilities.emplace_back(wire::capability::kRowsRead);
        // The C++ settings store serves settings.v1, with no lane (Q24).
        m_settings = std::move(parts.settings);
        m_capabilities.emplace_back(wire::capability::kSettings);
        m_capabilities.emplace_back(wire::capability::kChanges);
        m_gap = std::move(parts.gap);
        m_save = std::move(parts.save);
        if (m_gap) {
            m_capabilities.emplace_back(wire::capability::kAssetsWrite);
            m_capabilities.emplace_back(wire::capability::kAssetsDiscard);
            m_capabilities.emplace_back(wire::capability::kAssetsLocalPath);
            m_capabilities.emplace_back(wire::capability::kAssetsManage);
            m_capabilities.emplace_back(wire::capability::kProjectsWrite);
            // documents.rename runs on this store and the C++ save store. Create and remove run on the C++ lifecycle store.
            m_capabilities.emplace_back(wire::capability::kDocumentsLifecycle);
        }
        if (parts.secrets) startSecrets(std::move(parts.secrets));
        // The C++ row write store serves rows.write.v1, with no lane (Q24).
        m_rowWrites = std::move(parts.rowWrites);
        m_capabilities.emplace_back(wire::capability::kRowsWrite);
        // The row write store also runs the generic row writes, and the read store their lists (gap C14).
        m_capabilities.emplace_back(wire::capability::kRowsGeneric);
        m_capabilities.emplace_back(wire::capability::kWorkflowExamples);
        m_capabilities.emplace_back(wire::capability::kRunTraces);
        m_triggers = std::move(parts.triggers);
        if (m_triggers) m_capabilities.emplace_back(wire::capability::kTriggers);
    }

    int run();
    void publishEvent(const wire::ChangeEvent& event) { publish(event); }

private:
    struct OpenRequest {
        std::uint64_t payloadBytes = 0;
        std::string method;
        // What the grant check read, kept so a manifest or project change can
        // check a request that still waits (5.5). `rule` points into the
        // static table of grants.cpp.
        const MethodRule* rule = nullptr;
        Json params;
        std::string grantPayload;  // the payload of a request whose grant rule reads the settings keys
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
    // rows.put, rows.patch and rows.batch (7.2, gap C14).
    void acceptGenericWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    // The gap operations of S5 (7.1, 7.5, 7.6).
    void acceptLifecycle(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void acceptGap(Connection& conn, const wire::Request& request);
    // Markdown documents and their versions (7.8).
    void acceptTextVersion(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void onTextVersionDone(TextVersionOutcome outcome);
    void acceptVersion(Connection& conn, const wire::Request& request);
    void onVersionDone(VersionOutcome outcome);
    void acceptTrigger(Connection& conn, const wire::Request& request);
    // settings.v1 (7.3).
    void onSettingsDone(SettingsOutcome outcome);
    void releaseRunning();
    void onGapDone(GapOutcome outcome);
    void onSaveDone(SaveOutcome outcome);
    void onLifecycleDone(LifecycleOutcome outcome);
    // rows.write.v1, projects.update and projects.remove (7.6).
    void onRowWriteDone(RowWriteOutcome outcome);
    // The Personal project of a project list's owner exists: the list reads now.
    void onPersonalDone(RowWriteOutcome outcome);
    // Runs a read as `userId` on the C++ read store and posts its body, or its
    // error, to this thread: done(Daemon&, std::optional<WireError>, std::string).
    template<class Done>
    void readAs(const std::string& userId, const std::string& procedure, std::string input, Done done);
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
    void pumpReads();
    // Puts an accepted read in the read queue, with the cursor of now.
    void queueRead(ReadJob job);
    void onReadDone(ReadJob job, std::optional<WireError> error, std::string text, std::string contentType = {});

    void beginDrain(const std::string& reason);
    int finish(bool writeSettled);
    Json status() const;

    const ServeOptions m_options;
    const transport::Endpoint m_endpoint;
    const std::string m_instanceId;
    const std::string m_schemaVersion;
    // Owned here. Released in the last step of finish().
    std::unique_ptr<datastore::WriterLock> m_lock;
    const std::shared_ptr<FolderRoots> m_roots;
    const std::shared_ptr<Mailbox> m_mailbox;
    // IO thread only. Its worker reaches this object only through Mailbox.
    std::unique_ptr<GapStore> m_gap;
    // The C++ save store (Q25). Owned here, shut down in finish() before the lock is released.
    std::unique_ptr<SaveStore> m_save;
    // Owned here. Ended in finish(), before the checkpoint.
    std::unique_ptr<ReadStore> m_readStore;
    std::unique_ptr<LifecycleStore> m_lifecycle;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<TextVersionStore> m_textVersions;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<VersionStore> m_versions;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<SettingsStore> m_settings;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<RowWriteStore> m_rowWrites;
    // secrets.v1 (7.4). The daemon does not start without its store (Q24).
    void startSecrets(std::unique_ptr<SecretStore> store);
    std::unique_ptr<SecretsService> m_secrets;
    // triggers.v1: daemon-owned trigger scheduler, file-watcher, and job runner.
    std::unique_ptr<TriggerService> m_triggers;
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
    // The owners whose Personal project exists. No daemon write removes it, and
    // the daemon is the only writer while it holds writer.lock.
    std::set<std::string> m_personalReady;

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
            if (rule->grant == GrantRule::SettingsWriteKeys || rule->grant == GrantRule::SettingsReadKeys || rule->grant == GrantRule::SettingsDeleteKeys) {
                open->second.grantPayload = std::string(textOf(payload));
            }
            open->second.scope = scope;
            if (rule->grant == GrantRule::SettingsReadAny || rule->grant == GrantRule::SecretsReadAny) open->second.filter = conn.grants;
        }
    }
    const bool takesPayload = method == "documents.save" || method.starts_with("settings.") || isRowWriteMethod(method) ||
                              rowwrites::serves(method) || rowgeneric::serves(method) || method == "documents.create" ||
                              textversions::takesPayload(method);
    if (!takesPayload && !payload.empty()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::TooLarge, method + " takes no payload", {{"limit", 0}}));
        return;
    }
    if (method == "documents.save") {
        acceptSave(conn, request, std::move(payload));
    } else if (rowgeneric::serves(method)) {
        acceptGenericWrite(conn, request, std::move(payload));
    } else if (method == "documents.load" || method == "documents.versions" || method == "projects.documentByFile" || method.starts_with("rows.") ||
               runtraces::serves(method) || examples::serves(method)) {
        acceptRead(conn, request);
    } else if (settingsstore::serves(method)) {
        // All four run under the scheduler with the key `setting` (D12). The
        // C++ settings store reads the body as it was sent (7.3).
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = "setting";
        job.priority = request.priority;
        job.payloadOperation = true;
        job.method = method;
        job.procedure = std::string(kSettingsProcedure);
        job.userId = conn.hello.userId;
        job.input = payload.empty() ? std::string("{}") : std::string(textOf(payload));
        job.writerInstance = conn.hello.instance;
        (void)m_scheduler.enqueue(std::move(job));
    } else if (method == "documents.create" || method == "documents.remove") {
        acceptLifecycle(conn, request, std::move(payload));
    } else if (m_textVersions && textversions::serves(method)) {
        acceptTextVersion(conn, request, std::move(payload));
    } else if (m_versions && versions::serves(method)) {
        acceptVersion(conn, request);
    } else if (m_gap && GapStore::serves(method)) {
        acceptGap(conn, request);
    } else if (rowwrites::serves(method)) {
        acceptRowWrite(conn, request, std::move(payload));
    } else if (method.starts_with("secrets.") && m_secrets) {
        m_secrets->accept(conn.id, conn.hello.userId, conn.hello.instance, request);
    } else if (m_triggers &&
               (method == "triggers.listByWorkflow" || method == "triggers.running" || method == "triggers.start" || method == "triggers.stop" ||
                method == "triggers.fire" || method == "jobs.triggersRunning" || method == "jobs.triggerStart" || method == "jobs.triggerStop" ||
                method == "jobs.cancel")) {
        acceptTrigger(conn, request);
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
        m_save->crashAfterCommit(stringOf(params, "mutationId"));
    } else if (request.method == "test.holdAfterCommit") {
        m_save->holdAfterCommit(params.value("ms", 0U));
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
    if (!SaveStore::serves(kind)) return invalid("unknown document kind " + kind);
    if (id.empty()) return invalid("documents.save needs an id");
    if (!hex32(mutationId)) return invalid("mutationId must be 32 lowercase hex characters");
    if (stringOf(base, "updatedAt").empty()) return invalid("documents.save needs base.updatedAt");
    if (!editingInstance.empty() && !hex32(editingInstance)) return invalid("editingInstance must be 32 lowercase hex characters");
    if (editingInstance.empty()) editingInstance = conn.hello.instance;

    // The C++ save store reads the body as it was sent, and checks it itself (Q25).
    Json save{{"kind", kind}, {"id", id}, {"baseUpdatedAt", stringOf(base, "updatedAt")}, {"payload", textOf(payload)}};
    // The scope is the session's. A `scope` in the body is a field of the document input, never a grant.
    // The store checks the stored project and a target project against it, in its transaction (5.4).
    if (const Scope scope = scopeOf(conn); !scope.all) save["scope"] = scope.toJson();

    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = kind + ":" + id;
    job.priority = request.priority;
    job.method = request.method;
    job.procedure = std::string(kSaveProcedure);
    job.userId = conn.hello.userId;
    job.input = save.dump();
    job.writerInstance = std::move(editingInstance);
    job.mutationId = mutationId;
    job.refreshRoots = true;
    (void)m_scheduler.enqueue(std::move(job));
}

// rows.write.v1 (7.6). The row input is the payload, or `params` when the
// request has no payload. The stored row is the response payload.
void Daemon::acceptRowWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const std::string& method = request.method;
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
    job.procedure = std::string(kRowWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = body.dump();
    job.writerInstance = conn.hello.instance;
    job.refreshRoots = plan->refreshRoots;
    (void)m_scheduler.enqueue(std::move(job));
}

// rows.put, rows.patch and rows.batch (7.2, gap C14). The body is the payload,
// or `params` when the request has no payload. They run on the row write
// store's connection under the one key `generic`, so they keep the order in
// which they arrived. The answered row, or `{rows}` of a batch, is the payload.
void Daemon::acceptGenericWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    // The store reads the body with its key order, which a JSON column keeps.
    nlohmann::ordered_json body = payload.empty() ? nlohmann::ordered_json::parse(request.params.dump())
                                                  : nlohmann::ordered_json::parse(textOf(payload), nullptr, false);
    if (!body.is_object()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the input of " + request.method + " is not a JSON object"));
        return;
    }
    // The store checks the project of every row it writes or checks (5.4). A
    // scope the caller sent is replaced, so a request never widens its session.
    body.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) body["scope"] = nlohmann::ordered_json::parse(scope.toJson().dump());
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = "generic";
    job.priority = request.priority;
    job.payloadOperation = true;
    job.method = request.method;
    job.procedure = std::string(kRowWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = body.dump();
    job.writerInstance = conn.hello.instance;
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
        Json readInput{{"kind", job.kind}, {"id", id}};
        if (method == "documents.versions") {
            if (const auto it = params.find("includeGraph"); it != params.end() && it->is_boolean()) {
                readInput["includeGraph"] = *it;
            }
            if (const auto it = params.find("limit"); it != params.end() && it->is_number_integer()) {
                readInput["limit"] = *it;
            }
        }
        job.input = readInput.dump();
    } else if (method == "projects.documentByFile") {
        const std::string path = stringOf(params, "path");
        if (id.empty()) return refuseWith(ErrorCode::Validation, "projects.documentByFile needs an id");
        if (path.empty()) return refuseWith(ErrorCode::Validation, "projects.documentByFile needs a path");
        job.procedure = "projects.documentByFile";
        job.input = Json{{"id", id}, {"path", path}}.dump();
    } else if (runtraces::serves(method) || examples::serves(method)) {
        job.procedure = method;
        job.input = params.is_object() ? params.dump() : std::string("{}");
    } else if (method == "rows.list" && rowgeneric::descriptor(job.kind) != nullptr) {
        // The read store checks kind, where, order, limit, cursor and columns (gap C14).
        job.procedure = std::string(rowgeneric::kListProcedure);
        Json input = params;
        // The scope is the session's, added below. A `scope` the caller sent is no grant.
        input.erase("scope");
        job.input = input.dump();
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
            if (params.contains("where") || params.contains("order") || params.contains("columns")) {
                return refuseWith(ErrorCode::Validation, "where, order and columns need a kind of rows.generic.v1, not " + job.kind);
            }
            const auto query = params.find("query");
            job.procedure = std::string(prefix) + ".list";
            job.input = Json{{"query", query != params.end() && query->is_object() ? *query : Json::object()}}.dump();
        } else {
            return refuseWith(ErrorCode::Unsupported, "unknown method " + method, {{"capability", nullptr}});
        }
    }
    // The operation checks the project of the row it loads, and a list filters by it before the page limit (5.4).
    if (const Scope scope = scopeOf(conn); !scope.all) {
        Json input = Json::parse(job.input, nullptr, false);
        input["scope"] = scope.toJson();
        job.input = input.dump();
    }
    job.connection = conn.id;
    job.requestId = request.id;
    job.priority = request.priority;
    job.method = method;
    job.userId = conn.hello.userId;
    if (method == "rows.list" && job.kind == "project" && !m_personalReady.contains(job.userId)) {
        // A project list also makes the owner's Personal project, as projects.list
        // of the server does. The read connections are read-only, so the list
        // takes the write token, and onPersonalDone queues its read.
        WriteJob write;
        write.connection = conn.id;
        write.requestId = request.id;
        write.key = "project:personal:" + job.userId;
        write.priority = request.priority;
        write.payloadOperation = true;
        write.method = method;
        write.procedure = std::string(kPersonalProcedure);
        write.userId = job.userId;
        write.input = std::move(job.input);
        write.writerInstance = conn.hello.instance;
        (void)m_scheduler.enqueue(std::move(write));
        return;
    }
    queueRead(std::move(job));
}

void Daemon::queueRead(ReadJob job) {
    job.seq = m_nextRead++;
    // The head is read before the read is dispatched, so the cursor is never ahead of the data (4.6).
    job.cursor = m_feed.cursor();
    m_reads.push_back(std::move(job));
}

// ---- gap operations (S5) ---------------------------------------------------

// documents.create and documents.remove on the C++ lifecycle store (Q25).
void Daemon::acceptLifecycle(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    const Json& params = request.params;
    const bool create = request.method == "documents.create";
    const auto refuseWith = [&](ErrorCode code, std::string message) {
        refuse(conn.id, request.id, WireError::make(code, std::move(message)));
    };
    const std::string kind = stringOf(params, "kind");
    if (!isDocumentKind(kind)) return refuseWith(ErrorCode::Validation, "unknown document kind " + kind);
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
    job.procedure = std::string(kLifecycleProcedure);
    job.userId = conn.hello.userId;
    job.input = input.dump();
    job.writerInstance = conn.hello.instance;
    job.refreshRoots = true;
    (void)m_scheduler.enqueue(std::move(job));
}

// The methods of the C++ gap store. They run under the scheduler, so no two
// stores write at once (D11, D12).
void Daemon::acceptGap(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const std::string renameKind = stringOf(request.params, "kind");
    if (method == "documents.rename" && (!SaveStore::serves(renameKind) || stringOf(request.params, "id").empty() ||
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
                           method == "assets.createFolder" || method == "assets.relinkExternal" || method == "projects.create";
    job.method = method;
    job.procedure = std::string(kGapProcedure);
    job.userId = conn.hello.userId;
    // The operation checks the project of the row it loads against the scope (5.4).
    Json input = request.params;
    input.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) input["scope"] = scope.toJson();
    job.input = input.dump();
    job.writerInstance = conn.hello.instance;
    job.trusted = conn.grants.isTrusted();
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

// The five methods of one document version (7.1, gap C4) run in the write
// scheduler under the key of the saves of the document, so a restore and a
// save of one document never interleave.
void Daemon::acceptVersion(Connection& conn, const wire::Request& request) {
    Json params = request.params.is_object() ? request.params : Json::object();
    if (!isDocumentKind(stringOf(params, "kind")) || stringOf(params, "id").empty()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, request.method + " needs a document kind and an id"));
        return;
    }
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = VersionStore::keyOf(params);
    job.priority = request.priority;
    job.payloadOperation = versions::answersPayload(request.method);
    job.method = request.method;
    job.procedure = std::string(kVersionProcedure);
    job.userId = conn.hello.userId;
    // The scope is the session's. The operation checks the project of the document it loads against it (5.4).
    params.erase("scope");
    if (const Scope scope = scopeOf(conn); !scope.all) params["scope"] = scope.toJson();
    // The writer of a restore, as of a save: the editing instance of the request, or the one of the connection.
    std::string editingInstance = stringOf(params, "editingInstance");
    if (!editingInstance.empty() && !hex32(editingInstance)) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "editingInstance must be 32 lowercase hex characters"));
        return;
    }
    job.input = params.dump();
    job.writerInstance = editingInstance.empty() ? conn.hello.instance : std::move(editingInstance);
    job.refreshRoots = request.method == "documents.restoreVersion";
    (void)m_scheduler.enqueue(std::move(job));
}

// The version store's worker ended the operation. The response is queued before the event of a restore.
void Daemon::onVersionDone(VersionOutcome outcome) {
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
        if (m_triggers) m_triggers->notify();
    }
    m_scheduler.settled();
}

void Daemon::acceptTrigger(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const Json& params = request.params;
    const std::uint64_t connId = conn.id;
    const std::uint64_t reqId = request.id;
    const std::string userId = conn.hello.userId;
    const std::string writerInstance = conn.hello.instance;

    auto onDone = [mailbox = m_mailbox, connId, reqId, writerInstance](TriggerRpcOutcome outcome) mutable {
        mailbox->post([connId, reqId, writerInstance, outcome = std::move(outcome)](Daemon& self) mutable {
            if (outcome.error) {
                self.refuse(connId, reqId, std::move(*outcome.error));
                return;
            }
            Json result = outcome.payload.empty() ? Json::object() : Json::parse(outcome.payload, nullptr, false);
            if (result.is_discarded()) result = Json::object();
            self.respond(connId, reqId, std::move(result));
            for (auto& event : outcome.events) {
                event.writerInstance = writerInstance;
                self.publish(event);
            }
        });
    };

    if (method == "triggers.listByWorkflow") {
        std::string workflowId = stringOf(params, "workflowId");
        if (workflowId.empty()) workflowId = stringOf(params, "workflow_id");
        if (workflowId.empty()) {
            refuse(connId, reqId, WireError::make(ErrorCode::Validation, "workflowId is required"));
            return;
        }
        m_triggers->listByWorkflow(userId, std::move(workflowId), std::move(onDone));
        return;
    }
    if (method == "triggers.running" || method == "jobs.triggersRunning") {
        m_triggers->listRunning(userId, std::move(onDone));
        return;
    }
    if (method == "triggers.start" || method == "jobs.triggerStart") {
        const std::string id = stringOf(params, "id");
        if (id.empty()) {
            refuse(connId, reqId, WireError::make(ErrorCode::Validation, "id is required"));
            return;
        }
        m_triggers->startTrigger(userId, id, std::move(onDone));
        return;
    }
    if (method == "triggers.stop" || method == "jobs.triggerStop") {
        const std::string id = stringOf(params, "id");
        if (id.empty()) {
            refuse(connId, reqId, WireError::make(ErrorCode::Validation, "id is required"));
            return;
        }
        m_triggers->stopTrigger(userId, id, std::move(onDone));
        return;
    }
    if (method == "triggers.fire") {
        std::string regId = stringOf(params, "registrationId");
        if (regId.empty()) regId = stringOf(params, "registration_id");
        if (regId.empty()) regId = stringOf(params, "id");
        if (regId.empty()) {
            refuse(connId, reqId, WireError::make(ErrorCode::Validation, "registrationId is required"));
            return;
        }
        Json payload = Json::object();
        if (params.is_object() && params.contains("payload") && !params["payload"].is_null()) {
            payload = params["payload"];
        }
        std::optional<std::string> idemKey;
        if (params.is_object()) {
            if (const auto it = params.find("idempotencyKey"); it != params.end() && it->is_string()) {
                idemKey = it->get<std::string>();
            } else if (const auto it2 = params.find("idempotency_key"); it2 != params.end() && it2->is_string()) {
                idemKey = it2->get<std::string>();
            }
        }
        m_triggers->fireTrigger(userId, std::move(regId), std::move(payload), std::move(idemKey), std::move(onDone));
        return;
    }
    if (method == "jobs.cancel") {
        std::string jobId = stringOf(params, "id");
        if (jobId.empty()) jobId = stringOf(params, "jobId");
        if (jobId.empty()) jobId = stringOf(params, "job_id");
        if (jobId.empty()) {
            refuse(connId, reqId, WireError::make(ErrorCode::Validation, "id is required"));
            return;
        }
        m_triggers->cancelJob(userId, std::move(jobId), std::move(onDone));
        return;
    }
    refuse(connId, reqId, WireError::make(ErrorCode::Unsupported, "unknown trigger method " + method));
}

// The settings store's worker ended the operation. The body is the response
// payload, and the response is queued before the events of the write (7.3).
void Daemon::onSettingsDone(SettingsOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        respond(job.connection, job.requestId, Json::object(), bytesOf(outcome.payload));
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
        // server is, on the C++ save store (Q25). The save writes the project
        // file and gives the one `updated` event (7.1). It checks the stored
        // project against the scope, in its transaction.
        const Json params = Json::parse(m_running->input, nullptr, false);
        const Json body = {{"name", stringOf(params, "name")}};
        Json save{{"kind", stringOf(params, "kind")}, {"id", stringOf(params, "id")}, {"baseUpdatedAt", outcome.baseUpdatedAt},
                  {"payload", body.dump()}};
        if (params.contains("scope")) save["scope"] = params["scope"];
        m_running->procedure = std::string(kSaveProcedure);
        m_running->mutationId = transport::randomHex32();
        m_running->input = save.dump();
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
    readAs(m_running->userId, procedure, input,
           [outcome = std::move(outcome)](Daemon& self, std::optional<WireError> error, std::string body) mutable {
               if (error) self.m_log.line("warn", "the row of a committed write was not read: " + error->message);
               self.finishGap(std::move(outcome), std::as_bytes(std::span<const char>(body.data(), error ? 0 : body.size())));
           });
}

template<class Done>
void Daemon::readAs(const std::string& userId, const std::string& procedure, std::string input, Done done) {
    // The read thread posts the outcome to this thread.
    m_readStore->submit(ReadRequest{userId, procedure, std::move(input)}, [mailbox = m_mailbox, done = std::move(done)](ReadOutcome outcome) mutable {
        mailbox->post([done = std::move(done), outcome = std::move(outcome)](Daemon& self) mutable {
            done(self, std::move(outcome.error), std::move(outcome.body));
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

// Hands the job that holds the token to its backend, one of the C++ stores.
void Daemon::releaseRunning() {
    if (!m_running) return;
    if (m_gap && m_running->procedure == kGapProcedure) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (!m_crashAtGap.empty() && m_running->method == m_crashAtGap) ::_exit(70);
#endif
        m_gap->submit(GapRequest{m_running->connection, m_running->method, m_running->userId, Json::parse(m_running->input, nullptr, false),
                                 m_running->trusted},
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
    readAs(m_running->userId, "workspaces.folders", "{}",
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
    if (m_running->procedure == kSaveProcedure) {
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
    if (m_versions && m_running->procedure == kVersionProcedure) {
        VersionRequest request;
        request.method = m_running->method;
        request.userId = m_running->userId;
        request.editingInstance = m_running->writerInstance;
        request.params = Json::parse(m_running->input, nullptr, false);
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        m_versions->submit(std::move(request), [mailbox = m_mailbox](VersionOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onVersionDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kSettingsProcedure) {
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        m_settings->submit(SettingsRequest{m_running->method, m_running->userId, m_running->input}, [mailbox = m_mailbox](SettingsOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSettingsDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kLifecycleProcedure) {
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
    if (m_running->procedure == kPersonalProcedure) {
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        RowWriteRequest request{std::string(rowwrites::kEnsurePersonal), m_running->userId, "{}", m_options.limits.maxPayloadBytes};
        m_rowWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onPersonalDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kRowWriteProcedure) {
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        RowWriteRequest request{m_running->method, m_running->userId, m_running->input, m_options.limits.maxPayloadBytes};
        m_rowWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onRowWriteDone(std::move(outcome)); });
        });
        return;
    }
    // Every method has one backend (Q24). A job with no store is a fault of the dispatch.
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    refuse(job.connection, job.requestId, WireError::make(ErrorCode::Internal, job.method + " has no backend"));
    m_scheduler.settled();
}

// A documents.save or documents.rename of the C++ save store ended.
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
        if (m_triggers) m_triggers->notify();
    }
    m_scheduler.settled();
}

// The row write store's worker ended the write. A row write answers its row
// as the payload, and projects.remove answers a JSON result. The response is
// queued before the events of the write, on every connection.
void Daemon::onRowWriteDone(RowWriteOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        if (!outcome.fileFailure.empty()) m_log.line("warn", job.method + " " + job.key + ": the project file: " + outcome.fileFailure);
        Json result = outcome.result.empty() ? Json::object() : Json::parse(outcome.result, nullptr, false);
        respond(job.connection, job.requestId, std::move(result), bytesOf(outcome.payload));
        if (isRowWriteMethod(job.method)) {
            outcome.events = rowWriteEvents(job.method, Json::parse(job.input, nullptr, false), Json::parse(outcome.payload, nullptr, false),
                                            job.writerInstance, job.userId);
        }
        for (auto& event : outcome.events) {
            event.writerInstance = job.writerInstance;
            publish(event);
        }
        if (m_triggers) m_triggers->notify();
    }
    m_scheduler.settled();
}

// The Personal project write of a project list ended. Its event is published
// before the read is queued, so the cursor of the list includes the new row.
void Daemon::onPersonalDone(RowWriteOutcome outcome) {
    if (!m_running) return;
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        m_personalReady.insert(job.userId);
        for (auto& event : outcome.events) {
            event.writerInstance = job.writerInstance;
            publish(event);
        }
        if (m_draining) {
            // The drain refused the queued reads and runs no other read.
            refuse(job.connection, job.requestId,
                   WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", m_drainReason}}));
        } else if (const auto connIt = m_connections.find(job.connection); connIt != m_connections.end()) {
            ReadJob read;
            read.connection = job.connection;
            read.requestId = job.requestId;
            read.priority = job.priority;
            read.method = job.method;
            read.procedure = std::string(rowPrefix("project")) + ".list";
            read.userId = job.userId;
            Json readInput = Json::parse(job.input, nullptr, false);
            if (!readInput.is_object()) readInput = Json::object();
            readInput.erase("scope");
            if (const Scope scope = scopeOf(*connIt->second); !scope.all) {
                readInput["scope"] = scope.toJson();
            }
            read.input = readInput.dump();
            read.kind = "project";
            queueRead(std::move(read));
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
        if (m_triggers) m_triggers->notify();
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
        m_readStore->submit(ReadRequest{userId, procedure, std::move(input)},
                            [mailbox = m_mailbox, job = std::move(job)](ReadOutcome outcome) mutable {
                                mailbox->post([job = std::move(job), outcome = std::move(outcome)](Daemon& self) mutable {
                                    self.m_readBusy = false;
                                    self.onReadDone(std::move(job), std::move(outcome.error), std::move(outcome.body),
                                                    std::move(outcome.contentType));
                                });
                            });
    }
}

void Daemon::onReadDone(ReadJob job, std::optional<WireError> error, std::string text, std::string contentType) {
    if (error) {
        refuse(job.connection, job.requestId, std::move(*error));
        return;
    }
    Json result = examples::serves(job.method) ? Json::object() : Json{{"cursor", wire::toJson(job.cursor)}};
    if (!contentType.empty()) {
        result["content_type"] = std::move(contentType);
    }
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
            {"triggersActive", m_triggers && m_triggers->hasActiveWork()},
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
        if (m_triggers && m_triggers->hasActiveWork()) {
            m_idleSince.reset();
        } else if (m_connections.empty() && !m_idleSince) {
            m_idleSince = Clock::now();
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
    if (m_triggers && m_triggers->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the trigger service did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_triggers.reset();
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
    if (m_versions && m_versions->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the version store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_versions.reset();
    if (m_settings && m_settings->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the settings store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_settings.reset();
    if (m_rowWrites && m_rowWrites->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the row write store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_rowWrites.reset();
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
        if (flag == "--disable-triggers") {
            options.disableTriggers = true;
            continue;
        }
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
        if (flag == "--migrate-helper") {
            options.migrateHelper = wire::pathFromUtf8(value);
            continue;
        }
        if (flag == "--graph-runner") {
            options.graphRunner = wire::pathFromUtf8(value);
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
        else if (flag == "--migrate-timeout-ms") options.migrateTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--trigger-sweep-ms") options.triggerSweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*number, 50));
        else return Error{Errc::Invalid, "unknown flag " + flag, {}};
    }
    if (options.database.empty()) return Error{Errc::Invalid, "serve needs --database <path>", {}};
    return options;
}

int serve(ServeOptions options) {
    // First: a descriptor that the starter did not mark FD_CLOEXEC is not the daemon's.
    closeInheritedDescriptors(options.statusFd);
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
    // 2. One lock object until the last step of the exit. The daemon alone owns
    // it: no backend takes or borrows the lock.
    auto lock = std::make_unique<datastore::WriterLock>(std::get<datastore::WriterLock>(std::move(acquired).value()));

    Log log(endpoint.value().dbDir);

    // Shared with the C++ save and text version stores.
    auto roots = std::make_shared<FolderRoots>();

    // 3. Check the schema under the lock (D10). Behind: nodetool-migrate runs the
    // migration as a child while this process keeps the lock, then the check
    // runs again (8). No SQLite connection is open here: checkSchema closed its
    // own, and the backends start in step 5. Nothing else migrates the
    // database (Q24).
    SchemaReport schema = checkSchema(endpoint.value().database);
    if (schema.state == SchemaState::Behind) {
        log.line("info", "migrating: " + schema.message);
        const MigrateRun run{options.migrateHelper, endpoint.value().database, instanceId, options.migrateTimeout};
        if (auto migrated = runMigrateHelper(run); !migrated) {
            log.line("error", "migration failed: " + migrated.error().message);
            sendLaunchResult(statusFd, {{"result", "migration_failed"}, {"message", migrated.error().message}});
            // The helper has ended, or was killed and reaped: no process holds the database.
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

    // 5. Start the backends under the held lock: the C++ stores, each on its own connection.
    // A failed start closes the stores that are open, then releases the lock.
    const auto stopStore = [&lock] { lock->release(); };
    // Shared with the completions of store operations.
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
    const auto cleanupListener = [&] {
        listener.value() = transport::Fd{};
        transport::removeEndpoint(endpoint.value());
    };

    // The C++ store of the gap operations. Its open runs the import recovery of 4.8, before any client connects.
    auto gap = GapStore::open({endpoint.value().database, instanceId});
    if (!gap) {
        cleanupListener();
        secrets.value().reset();
        stopStore();
        return failed(gap.error().message);
    }

    // The C++ save of documents.save (Q25), with the folder set the daemon replaces (D13).
    auto save = SaveStore::open({endpoint.value().database, roots});
    if (!save) {
        cleanupListener();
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
        cleanupListener();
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
        cleanupListener();
        nativeReads.value().reset();
        nativeLifecycle.value().reset();
        secrets.value().reset();
        gap.value().reset();
        save.value().reset();
        stopStore();
        return failed(textVersions.error().message);
    }

    // The C++ store of settings.v1 (7.3). The host keys are empty but in a test build (7.4).
    auto settings = SettingsStore::open({endpoint.value().database, hostConfiguredSecretKeys()});
    if (!settings) {
        cleanupListener();
        textVersions.value().reset();
        nativeReads.value().reset();
        nativeLifecycle.value().reset();
        secrets.value().reset();
        gap.value().reset();
        save.value().reset();
        stopStore();
        return failed(settings.error().message);
    }

    // The C++ store of rows.write.v1 and of the project writes (7.6).
    auto rowWrites = RowWriteStore::open(endpoint.value().database);
    if (!rowWrites) {
        cleanupListener();
        settings.value().reset();
        textVersions.value().reset();
        nativeReads.value().reset();
        nativeLifecycle.value().reset();
        secrets.value().reset();
        gap.value().reset();
        save.value().reset();
        stopStore();
        return failed(rowWrites.error().message);
    }

    // The C++ store of one document version (7.1, gap C4). Without it the daemon serves with no documents.versions.v2.
    auto versionStore = VersionStore::open({endpoint.value().database, roots});
    if (!versionStore) log.line("warn", versionStore.error().message);

    // The C++ trigger scheduler, file-watcher, and job runner manager (triggers.v1).
    const char* envDisableTriggers = std::getenv("NODETOOL_DISABLE_TRIGGERS");
    const bool triggersDisabled = options.disableTriggers ||
                                  (envDisableTriggers != nullptr && std::string_view(envDisableTriggers) == "1");
    TriggerService::Options triggerOpts;
    triggerOpts.database = endpoint.value().database;
    triggerOpts.dataDir = endpoint.value().dbDir;
    triggerOpts.graphRunner = options.graphRunner;
    triggerOpts.sweepInterval = options.triggerSweepInterval;
    triggerOpts.backgroundSweeps = !triggersDisabled;
    triggerOpts.onEvent = [mailbox](wire::ChangeEvent ev) {
        mailbox->post([ev = std::move(ev)](Daemon& self) mutable { self.publishEvent(ev); });
    };
    auto triggerService = TriggerService::open(std::move(triggerOpts));
    if (!triggerService) log.line("warn", triggerService.error().message);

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

    Parts parts{std::move(options), std::move(endpoint).value(), instanceId, schema.newestKnown, std::move(lock),
                std::move(roots), std::move(mailbox), std::move(listener).value()};
    parts.gap = std::move(gap).value();
    parts.save = std::move(save).value();
    parts.reads = std::move(nativeReads).value();
    parts.lifecycle = std::move(nativeLifecycle).value();
    parts.textVersions = std::move(textVersions).value();
    if (versionStore) parts.versions = std::move(versionStore).value();
    parts.settings = std::move(settings).value();
    parts.rowWrites = std::move(rowWrites).value();
    parts.secrets = std::move(secrets).value();
    if (triggerService) parts.triggers = std::move(triggerService).value();
    // 9. The idle timer starts with the loop.
    Daemon daemon(std::move(parts), log);
    return daemon.run();
}

} // namespace nodetool::daemon::server
