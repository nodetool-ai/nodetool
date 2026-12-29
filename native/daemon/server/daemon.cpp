#include "daemon.h"

#include "descriptor_registry.h"
#include "document_live_store.h"
#include "feed.h"
#include "file_batch.h"
#include "gap_store.h"
#include "generic_write_store.h"
#include "grants.h"
#include "migrate_helper.h"
#include "read_store.h"
#include "row_generic.h"
#include "scheduler.h"
#include "scheduler_supervisor.h"
#include "schema_check.h"
#include "secrets_service.h"
#include "sql_store.h"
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
// The procedure name of a generic row write (`rows.write`, `rows.put`, `rows.patch`, `rows.batch`).
constexpr std::string_view kGenericWriteProcedure = "\x01generic";
// The procedure name of a project list that first makes the owner's Personal
// project on the generic write worker, then reads (genericstore::kEnsurePersonal).
constexpr std::string_view kPersonalProcedure = "\x01personal";
// The procedure name of a debounced dirty column-backed JSON row flush.
constexpr std::string_view kFlushDirtyJsonProcedure = "\x01flushdirty";
constexpr std::string_view kLiveSnapshotProcedure = "\x01livesnapshot";
// The procedure names of sql.v1 and mutations.v1 write-lane jobs (T8, NEW1).
constexpr std::string_view kSqlExecProcedure = "\x01sqlexec";
constexpr std::string_view kSqlBatchProcedure = "\x01sqlbatch";
constexpr std::string_view kSqlTxBeginProcedure = "\x01sqltxbegin";
constexpr std::string_view kMutationsWriteProcedure = "\x01mutations";

// Strict SemVer 2.0.0 comparison for section 6.5 upgrade handoff (`retire` frame, ASTRA2-17):
// requires valid 3-part MAJOR.MINOR.PATCH cores without leading zeroes, ignores valid +build
// metadata, and compares numeric prerelease identifiers numerically.
// Returns true iff both inputs are valid and `candidate` is strictly newer than `current`.
bool isVersionNewer(std::string_view candidate, std::string_view current) {
    struct PrereleaseId {
        std::string_view text;
        bool numeric = false;
    };
    struct ParsedVersion {
        std::array<std::uint64_t, 3> core{0, 0, 0};
        std::vector<PrereleaseId> prerelease;
        bool valid = false;
    };
    const auto isAsciiDigit = [](char c) noexcept { return c >= '0' && c <= '9'; };
    const auto isIdentChar = [](char c) noexcept {
        return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-';
    };
    const auto isAsciiSpace = [](char c) noexcept {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
    };
    const auto parse = [&](std::string_view text) -> ParsedVersion {
        ParsedVersion out;
        if (text.empty() || isAsciiSpace(text.front()) || isAsciiSpace(text.back())) return out;
        // Validate and strip optional build metadata (+...).
        if (const std::size_t plus = text.find('+'); plus != std::string_view::npos) {
            const std::string_view build = text.substr(plus + 1);
            if (build.empty()) return out;
            std::size_t pos = 0;
            while (true) {
                const std::size_t dot = std::min(build.find('.', pos), build.size());
                const std::string_view seg = build.substr(pos, dot - pos);
                if (seg.empty()) return out;
                for (char c : seg) {
                    if (!isIdentChar(c)) return out;
                }
                if (dot == build.size()) break;
                pos = dot + 1;
            }
            text = text.substr(0, plus);
        }
        std::string_view corePart = text;
        if (const std::size_t dash = text.find('-'); dash != std::string_view::npos) {
            corePart = text.substr(0, dash);
            const std::string_view prePart = text.substr(dash + 1);
            if (prePart.empty()) return out;
            std::size_t pos = 0;
            while (true) {
                const std::size_t dot = std::min(prePart.find('.', pos), prePart.size());
                const std::string_view seg = prePart.substr(pos, dot - pos);
                if (seg.empty()) return out;
                bool allDigits = true;
                for (char c : seg) {
                    if (!isIdentChar(c)) return out;
                    if (!isAsciiDigit(c)) allDigits = false;
                }
                if (allDigits && seg.size() > 1 && seg.front() == '0') return out;
                out.prerelease.push_back(PrereleaseId{seg, allDigits});
                if (dot == prePart.size()) break;
                pos = dot + 1;
            }
        }
        if (corePart.empty()) return out;
        std::size_t segIndex = 0;
        std::size_t pos = 0;
        while (true) {
            if (segIndex >= 3) return out;
            const std::size_t dot = std::min(corePart.find('.', pos), corePart.size());
            const std::string_view seg = corePart.substr(pos, dot - pos);
            if (seg.empty() || (seg.size() > 1 && seg.front() == '0')) return out;
            for (char c : seg) {
                if (!isAsciiDigit(c)) return out;
            }
            std::uint64_t num = 0;
            const auto [end, ec] = std::from_chars(seg.data(), seg.data() + seg.size(), num);
            if (ec != std::errc() || end != seg.data() + seg.size()) return out;
            out.core[segIndex++] = num;
            if (dot == corePart.size()) break;
            pos = dot + 1;
        }
        out.valid = (segIndex == 3);
        return out;
    };
    const ParsedVersion a = parse(candidate);
    const ParsedVersion b = parse(current);
    if (!a.valid || !b.valid) return false;
    for (std::size_t i = 0; i < 3; ++i) {
        if (a.core[i] != b.core[i]) return a.core[i] > b.core[i];
    }
    // Equal core: release (no prerelease) is newer than any prerelease.
    if (a.prerelease.empty() && b.prerelease.empty()) return false;
    if (a.prerelease.empty()) return true;
    if (b.prerelease.empty()) return false;
    const std::size_t shared = std::min(a.prerelease.size(), b.prerelease.size());
    for (std::size_t i = 0; i < shared; ++i) {
        const auto& ai = a.prerelease[i];
        const auto& bi = b.prerelease[i];
        if (ai.text == bi.text) continue;
        if (ai.numeric && bi.numeric) {
            if (ai.text.size() != bi.text.size()) return ai.text.size() > bi.text.size();
            return ai.text > bi.text;
        }
        if (ai.numeric != bi.numeric) return !ai.numeric;
        return ai.text > bi.text;
    }
    return a.prerelease.size() > b.prerelease.size();
}

bool isDocumentKind(std::string_view kind) noexcept {
    return documentlive::isLiveDocumentKind(kind);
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

bool isRowKind(std::string_view kind) noexcept { return !rowPrefix(kind).empty() || isDocumentKind(kind) || kind == "entity" || kind == "setting"; }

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

// Lightweight zero-allocation scanner for top-level metadata of a `rows.write` JSON body.
// Avoids parsing and re-dumping multi-MiB document payloads on the IO thread (D-PERF-3).
struct RowsWriteMeta {
    bool ok = false;
    bool isObject = false;
    bool hasFiles = false;
    std::string mutationId;
    std::string key = "generic";
};

void skipJsonWs(std::string_view sv, std::size_t& pos) noexcept {
    while (pos < sv.size()) {
        const char c = sv[pos];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') ++pos;
        else break;
    }
}

bool skipJsonString(std::string_view sv, std::size_t& pos, std::string_view& out, bool& hasEscape) noexcept {
    if (pos >= sv.size() || sv[pos] != '"') return false;
    ++pos;
    const std::size_t start = pos;
    hasEscape = false;
    while (pos < sv.size()) {
        const std::size_t hit = sv.find_first_of("\"\\", pos);
        if (hit == std::string_view::npos) return false;
        if (sv[hit] == '\\') {
            hasEscape = true;
            if (hit + 1 >= sv.size()) return false;
            pos = hit + 2;
            continue;
        }
        out = std::string_view(sv.data() + start, hit - start);
        pos = hit + 1;
        return true;
    }
    return false;
}

bool skipJsonValue(std::string_view sv, std::size_t& pos) noexcept {
    skipJsonWs(sv, pos);
    if (pos >= sv.size()) return false;
    const char first = sv[pos];
    if (first == '"') {
        std::string_view dummy;
        bool esc = false;
        return skipJsonString(sv, pos, dummy, esc);
    }
    if (first != '{' && first != '[') {
        const std::size_t start = pos;
        while (pos < sv.size()) {
            const char c = sv[pos];
            if (c == ',' || c == '}' || c == ']' || c == ' ' || c == '\t' || c == '\r' || c == '\n') break;
            ++pos;
        }
        return pos > start;
    }
    std::size_t depth = 0;
    while (pos < sv.size()) {
        const char c = sv[pos];
        if (c == '"') {
            std::string_view dummy;
            bool esc = false;
            if (!skipJsonString(sv, pos, dummy, esc)) return false;
            continue;
        }
        if (c == '{' || c == '[') {
            ++depth;
        } else if (c == '}' || c == ']') {
            if (depth == 0) return false;
            --depth;
            if (depth == 0) {
                ++pos;
                return true;
            }
        }
        ++pos;
    }
    return false;
}

RowsWriteMeta scanRowsWriteMeta(std::string_view sv) {
    RowsWriteMeta meta;
    std::size_t pos = 0;
    skipJsonWs(sv, pos);
    if (pos >= sv.size() || sv[pos] != '{') {
        meta.ok = true;
        meta.isObject = false;
        return meta;
    }
    ++pos;
    while (true) {
        skipJsonWs(sv, pos);
        if (pos >= sv.size()) return {};
        if (sv[pos] == '}') {
            ++pos;
            skipJsonWs(sv, pos);
            if (pos != sv.size()) return {};
            meta.ok = true;
            meta.isObject = true;
            return meta;
        }
        std::string_view field;
        bool fieldEsc = false;
        if (!skipJsonString(sv, pos, field, fieldEsc) || fieldEsc) return {};
        skipJsonWs(sv, pos);
        if (pos >= sv.size() || sv[pos] != ':') return {};
        ++pos;
        skipJsonWs(sv, pos);
        if (pos >= sv.size()) return {};

        if (field == "mutationId") {
            if (sv[pos] == '"') {
                std::string_view val;
                bool valEsc = false;
                if (!skipJsonString(sv, pos, val, valEsc) || valEsc) return {};
                meta.mutationId = std::string(val);
            } else if (!skipJsonValue(sv, pos)) {
                return {};
            }
        } else if (field == "files") {
            if (sv[pos] == '[') {
                std::size_t peek = pos + 1;
                skipJsonWs(sv, peek);
                if (peek < sv.size() && sv[peek] != ']') meta.hasFiles = true;
            }
            if (!skipJsonValue(sv, pos)) return {};
        } else if (field == "ops" && sv[pos] == '[') {
            ++pos;
            skipJsonWs(sv, pos);
            if (pos >= sv.size()) return {};
            if (sv[pos] == ']') {
                ++pos;
            } else {
                std::string opVerbKind;
                std::string opId;
                if (sv[pos] == '{') {
                    ++pos;
                    while (true) {
                        skipJsonWs(sv, pos);
                        if (pos >= sv.size()) return {};
                        if (sv[pos] == '}') {
                            ++pos;
                            break;
                        }
                        std::string_view opKey;
                        bool opKeyEsc = false;
                        if (!skipJsonString(sv, pos, opKey, opKeyEsc) || opKeyEsc) return {};
                        skipJsonWs(sv, pos);
                        if (pos >= sv.size() || sv[pos] != ':') return {};
                        ++pos;
                        skipJsonWs(sv, pos);
                        if (pos >= sv.size()) return {};
                        if ((opKey == "id" || opKey == "patch" || opKey == "delete" || opKey == "put") && sv[pos] == '"') {
                            std::string_view val;
                            bool valEsc = false;
                            if (!skipJsonString(sv, pos, val, valEsc) || valEsc) return {};
                            if (opKey == "id") opId = std::string(val);
                            else if (opVerbKind.empty() && !val.empty()) opVerbKind = std::string(val);
                        } else if (!skipJsonValue(sv, pos)) {
                            return {};
                        }
                        skipJsonWs(sv, pos);
                        if (pos >= sv.size()) return {};
                        if (sv[pos] == ',') ++pos;
                        else if (sv[pos] != '}') return {};
                    }
                } else if (!skipJsonValue(sv, pos)) {
                    return {};
                }
                skipJsonWs(sv, pos);
                if (pos >= sv.size()) return {};
                if (sv[pos] == ']') {
                    ++pos;
                    if (!opVerbKind.empty() && !opId.empty()) meta.key = opVerbKind + ":" + opId;
                } else if (sv[pos] == ',') {
                    while (pos < sv.size() && sv[pos] == ',') {
                        ++pos;
                        if (!skipJsonValue(sv, pos)) return {};
                        skipJsonWs(sv, pos);
                    }
                    if (pos >= sv.size() || sv[pos] != ']') return {};
                    ++pos;
                } else {
                    return {};
                }
            }
        } else if (!skipJsonValue(sv, pos)) {
            return {};
        }

        skipJsonWs(sv, pos);
        if (pos >= sv.size()) return {};
        if (sv[pos] == ',') ++pos;
        else if (sv[pos] != '}') return {};
    }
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
    // The C++ store of the asset/project-folder gap operations (S5). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<GapStore> gap = nullptr;
    // The C++ reads (Q25 / T13). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<ReadStore> reads = nullptr;
    // The shared generic write worker (rows.write, rows.generic.v1, kEnsurePersonal; T2/T3/T13).
    std::unique_ptr<GenericWriteStore> genericWrites = nullptr;
    // Supervised nodetool-scheduler process and RPC forwarder (triggers.v1, T7).
    std::unique_ptr<SchedulerSupervisor> triggers = nullptr;
    // Immutable runtime table descriptors loaded from modules/descriptors.json (T1).
    std::shared_ptr<const DescriptorRegistry> descriptors = nullptr;
    // Guarded SQL write store (sql.v1, T8). Owned by the daemon until step 6 of the exit.
    std::unique_ptr<SqlStore> sql = nullptr;
    // Optional vector database stores (sql.vectors.v1, Q6). Owned by the daemon until step 6 of the exit.
    std::filesystem::path vectorDatabase = {};
    std::unique_ptr<ReadStore> vectorReads = nullptr;
    std::unique_ptr<SqlStore> vectorSql = nullptr;
    // Shared file-batch durability trace & test fault hooks (T3).
    std::shared_ptr<filebatch::Hooks> fileHooks = nullptr;
    // Thread-safe pinned directory identities for adopted workspace roots (N3).
    std::shared_ptr<filebatch::PinnedRoots> pinnedRoots = nullptr;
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
        m_capabilities.emplace_back(wire::capability::kRowsRead);
        m_capabilities.emplace_back(wire::capability::kChanges);
        m_capabilities.emplace_back(wire::capability::kDocumentsLive);
        m_gap = std::move(parts.gap);
        if (m_gap) {
            m_capabilities.emplace_back(wire::capability::kAssetsWrite);
            m_capabilities.emplace_back(wire::capability::kAssetsDiscard);
            m_capabilities.emplace_back(wire::capability::kAssetsLocalPath);
            m_capabilities.emplace_back(wire::capability::kAssetsManage);
            m_capabilities.emplace_back(wire::capability::kAssetsUnified);
            m_capabilities.emplace_back(wire::capability::kProjectsCreate);
        }
        if (parts.secrets) startSecrets(std::move(parts.secrets));
        m_genericWrites = std::move(parts.genericWrites);
        m_capabilities.emplace_back(wire::capability::kRowsGeneric);
        m_triggers = std::move(parts.triggers);
        if (m_triggers) m_capabilities.emplace_back(wire::capability::kTriggers);
        m_descriptors = std::move(parts.descriptors);
        m_sql = std::move(parts.sql);
        m_vectorDatabase = std::move(parts.vectorDatabase);
        m_vectorReadStore = std::move(parts.vectorReads);
        m_vectorSql = std::move(parts.vectorSql);
        m_fileHooks = std::move(parts.fileHooks);
        m_pinnedRoots = std::move(parts.pinnedRoots);
    }
    ~Daemon() {
        if (m_fileHooks) m_fileHooks->setOnWarn({});
    }

    int run();
    void publishEvent(const wire::ChangeEvent& event) { publish(event); }
    void logFileBatchWarn(std::string_view msg) { m_log.line("warn", "file batch conflict: " + std::string(msg)); }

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
        std::size_t readsInFlight = 0;
        bool needsFlush = false;
        Clock::time_point lastProgress = Clock::now();
        Clock::time_point lastInboundProgress = Clock::now();
        Clock::time_point since = Clock::now();
        std::map<std::uint64_t, OpenRequest> open;
        std::uint64_t inboundBytes = 0;          // open requests' payload bytes (4.7)
        std::uint64_t decoderBufferedBytes = 0;  // incomplete inbound frame bytes buffered in decoder (D-PERF-1)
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
        std::string database = "main";
        wire::Cursor cursor;
        std::string writerInstance;
        bool heavy = false;  // true if dispatched while connection already had >= globalSmallBytes queued
    };
    struct AfterCommitRecord {
        std::string kind;
        std::string id;
        std::string step;
        std::string message;
        std::int64_t timeMs = 0;
    };
    struct SqlTxRequest {
        std::uint64_t connection = 0;
        std::uint64_t requestId = 0;
        std::string method;
        std::string userId;
        std::string writerInstance;
        Json params;
        std::vector<wire::ChangeEvent> events;
        std::vector<filebatch::FileOp> files;
    };
    struct ActiveSqlTx {
        std::uint64_t connectionId = 0;
        std::string txId;
        std::uint64_t generation = 0;
        std::string database = "main";
        Clock::time_point openedAt;
        Clock::time_point lastActivity;
        bool starting = false;
        bool inFlight = false;
        bool cancelling = false;
        std::optional<WireError> cancelError;
        std::optional<SqlTxRequest> current;
        std::deque<SqlTxRequest> queue;
    };

    void acceptClients();
    void readConnection(Connection& conn);
    void handleFrame(Connection& conn, wire::Frame frame);
    void handleHello(Connection& conn, const wire::Frame& frame);
    void handleRetire(Connection& conn, const wire::Frame& frame);
    void handleRequest(Connection& conn, wire::Frame frame);
    void dispatch(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void acceptRead(Connection& conn, const wire::Request& request);
    void acceptDocumentLiveRead(Connection& conn, const wire::Request& request);
    void acceptDocumentLiveWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    void enqueueDueDirtyFlushes();
    // rows.put, rows.patch and rows.batch (7.2, gap C14).
    void acceptGenericWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    // rows.write (store.generic.v1, T2 + T3).
    void acceptRowsWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload);
    // The asset/project-folder gap operations of S5 (7.5, 7.6).
    void acceptGap(Connection& conn, const wire::Request& request, std::string_view payload);
    void acceptTrigger(Connection& conn, const wire::Request& request);
    // sql.v1 (T8) & mutations.v1 (NEW1).
    void acceptSql(Connection& conn, const wire::Request& request);
    void acceptMutations(Connection& conn, const wire::Request& request);
    ActiveSqlTx* findActiveSqlTx(std::uint64_t connectionId, std::string_view txId, bool* isVector = nullptr) noexcept;
    WriteScheduler& schedulerFor(bool vectorLane) noexcept { return vectorLane ? m_vectorScheduler : m_scheduler; }
    std::optional<WriteJob>& runningFor(bool vectorLane) noexcept { return vectorLane ? m_vectorRunning : m_running; }
    std::optional<ActiveSqlTx>& activeSqlTxFor(bool vectorLane) noexcept {
        return vectorLane ? m_vectorActiveSqlTx : m_activeSqlTx;
    }
    void onSqlStandaloneDone(bool vectorLane, SqlOutcome outcome);
    void onSqlTxBeginDone(bool vectorLane, std::uint64_t generation, SqlOutcome outcome);
    void onSqlTxStepDone(bool vectorLane, std::uint64_t generation, SqlOutcome outcome);
    void onSqlTxAborted(bool vectorLane, std::uint64_t generation);
    void pumpSqlTx(bool vectorLane);
    void cancelActiveSqlTx(bool vectorLane, WireError reason);
    void checkSqlTxTimeout();
    void releaseRunning();
    void onGapDone(GapOutcome outcome);
    // rows.write and rows.generic.v1 (T2/T3/T13).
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

    void queue(Connection& conn, wire::FrameType type, const Json& header, std::span<const std::byte> payload = {},
               Outbound meta = {});
    void queueEncoded(Connection& conn, std::vector<std::byte> encoded, Outbound meta = {});
    void queueEvent(Connection& conn, const wire::EventFrame& frame);
    void respond(std::uint64_t connection, std::uint64_t requestId, Json result, std::span<const std::byte> payload = {});
    void refuse(std::uint64_t connection, std::uint64_t requestId, WireError error);
    void sendResponse(std::uint64_t connection, wire::Response response, std::span<const std::byte> payload);
    void violation(Connection& conn, const std::string& what);
    void closeWith(Connection& conn, wire::Goodbye goodbye);
    void flush(Connection& conn);
    void updateInboundBuffered(Connection& conn) noexcept;
    void reap();

    bool canStartPayload(std::uint64_t connection, bool forWrite = false) const;
    void pumpWrites();
    void startWrite();
    void startVectorWrite();
    void pumpReads();
    // Puts an accepted read in the read queue, with the cursor of now.
    void queueRead(ReadJob job);
    void onReadDone(ReadJob job, std::optional<WireError> error, std::string text, std::string contentType = {},
                    std::string resultJson = {});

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
    // Owned here. Ended in finish(), before the checkpoint.
    std::unique_ptr<ReadStore> m_readStore;
    // Owned here. Ended in finish() with the other C++ stores.
    std::unique_ptr<GenericWriteStore> m_genericWrites;
    // secrets.v1 (7.4). The daemon does not start without its store (Q24).
    void startSecrets(std::unique_ptr<SecretStore> store);
    std::unique_ptr<SecretsService> m_secrets;
    // triggers.v1 (T7): supervised nodetool-scheduler child process and RPC forwarder.
    std::unique_ptr<SchedulerSupervisor> m_triggers;
    // Immutable runtime table descriptors shared read-only with read/write stores (T1).
    std::shared_ptr<const DescriptorRegistry> m_descriptors;
    // Guarded SQL write store (sql.v1, T8).
    std::unique_ptr<SqlStore> m_sql;
    // Optional vector database stores (sql.vectors.v1, Q6).
    std::filesystem::path m_vectorDatabase;
    std::unique_ptr<ReadStore> m_vectorReadStore;
    std::unique_ptr<SqlStore> m_vectorSql;
    [[nodiscard]] bool vectorsAvailable() const noexcept { return m_vectorSql != nullptr && m_vectorReadStore != nullptr; }
    [[nodiscard]] SqlStore* sqlStoreFor(std::string_view database) const noexcept {
        return database == "vectors" ? m_vectorSql.get() : m_sql.get();
    }
    // Shared file-batch durability trace & test fault hooks (T3).
    std::shared_ptr<filebatch::Hooks> m_fileHooks;
    // Pinned live directory identities for adopted workspace roots (N3).
    std::shared_ptr<filebatch::PinnedRoots> m_pinnedRoots;
    transport::Fd m_listener;
    Log& m_log;
    std::vector<std::string> m_capabilities;

    std::map<std::uint64_t, std::unique_ptr<Connection>> m_connections;
    std::uint64_t m_nextConnection = 1;
    std::uint64_t m_totalQueued = 0;
    std::uint64_t m_maxQueued = 0;
    std::uint64_t m_totalInboundBuffered = 0;
    bool m_globalHold = false;

    Feed m_feed;
    WriteScheduler m_scheduler;
    std::optional<WriteJob> m_running;
    // Dedicated write lane for independent vectorstore.db so main writes or leases
    // never stall vectorstore.db writes (D-LOCK-2). IO thread only.
    WriteScheduler m_vectorScheduler;
    std::optional<WriteJob> m_vectorRunning;
    std::optional<ActiveSqlTx> m_vectorActiveSqlTx;
    Clock::time_point m_foldersStart;
    double m_foldersMs = 0;
    std::uint64_t m_foldersReads = 0;
    std::vector<ReadJob> m_reads;
    std::uint64_t m_nextRead = 1;
    std::size_t m_readsInFlight = 0;
    std::size_t m_heavyReadsInFlight = 0;
    std::optional<ActiveSqlTx> m_activeSqlTx;
    std::uint64_t m_sqlTxGen = 0;
    // The owners whose Personal project exists. No daemon write removes it, and
    // the daemon is the only writer while it holds writer.lock.
    std::set<std::string> m_personalReady;

    std::uint64_t m_afterCommitFailures = 0;
    std::deque<AfterCommitRecord> m_afterCommit;
    std::string m_crashBeforeCommit;  // fault hook: a mutationId
    std::string m_crashAtGap;         // fault hook: a method of the C++ store

    // Pending 500 ms debounced project-folder flushes for dirty column-backed JSON rows (IO thread only).
    struct DirtyJsonPending {
        std::string userId;
        Clock::time_point due;
        std::uint64_t generation = 0;
        std::uint32_t attempts = 0;
        bool inFlight = false;
    };
    std::map<std::pair<std::string, std::string>, DirtyJsonPending> m_dirtyJsonDocs;

    const Clock::time_point m_started = Clock::now();
    std::optional<Clock::time_point> m_idleSince = Clock::now();
    bool m_draining = false;
    std::string m_drainReason;
    Clock::time_point m_drainStarted;
    // Upgrade handoff (section 6.5): connections that sent a valid newer `retire` frame
    // stay open until after step 6 + lock release so EOF signals the successor to start.
    std::set<std::uint64_t> m_retiringConnections;
    std::string m_successorVersion;
};

// ---- frames out ------------------------------------------------------------

void Daemon::queueEncoded(Connection& conn, std::vector<std::byte> encoded, Outbound meta) {
    if (conn.closing) return;
    meta.bytes = std::move(encoded);
    if (conn.out.empty()) conn.lastProgress = Clock::now();
    conn.queuedBytes += meta.bytes.size();
    m_totalQueued += meta.bytes.size();
    m_maxQueued = std::max(m_maxQueued, m_totalQueued);
    if (m_totalQueued > m_options.globalCapBytes) m_globalHold = true;
    if (meta.event) ++conn.queuedEvents;
    conn.out.push_back(std::move(meta));
    conn.needsFlush = true;
}

void Daemon::queue(Connection& conn, wire::FrameType type, const Json& header, std::span<const std::byte> payload, Outbound meta) {
    if (conn.closing) return;
    auto encoded = wire::encodeFrame(type, header, payload, wire::FrameBounds::afterWelcome(m_options.limits.maxPayloadBytes));
    if (!encoded) {
        m_log.line("error", "cannot encode a frame: " + encoded.error().message);
        return;
    }
    queueEncoded(conn, std::move(encoded).value(), std::move(meta));
}

// N25: verify every stamped change event fits inside the event frame header bound before committing.
std::optional<WireError> validateEventFrames(const std::vector<wire::ChangeEvent>& events,
                                             const std::string& ownerId,
                                             const std::string& writerInstance,
                                             std::uint64_t maxPayloadBytes) {
    const auto bounds = wire::FrameBounds::afterWelcome(maxPayloadBytes);
    for (std::size_t i = 0; i < events.size(); ++i) {
        wire::ChangeEvent stamped = events[i];
        stamped.ownerId = ownerId;
        stamped.writerInstance = writerInstance;
        wire::EventFrame probe{std::numeric_limits<std::uint64_t>::max(),
                               std::numeric_limits<std::uint64_t>::max(),
                               std::numeric_limits<std::uint64_t>::max(),
                               std::move(stamped)};
        auto encoded = wire::encodeFrame(wire::FrameType::Event, wire::toJson(probe), {}, bounds);
        if (!encoded) {
            return WireError::make(
                ErrorCode::TooLarge,
                "events[" + std::to_string(i) + "] cannot fit in an event frame: " + encoded.error().message,
                {{"index", i}, {"limit", wire::kMaxHeaderBytes}});
        }
    }
    return std::nullopt;
}

// One event frame, inside the bound of limits.eventQueue (4.6, 4.7).
void Daemon::queueEvent(Connection& conn, const wire::EventFrame& frame) {
    if (conn.closing) return;
    if (conn.queuedEvents < m_options.limits.eventQueue) {
        const Json header = wire::toJson(frame);
        if (auto encoded = wire::encodeFrame(wire::FrameType::Event, header, {},
                                             wire::FrameBounds::afterWelcome(m_options.limits.maxPayloadBytes))) {
            queueEncoded(conn, std::move(encoded).value(), {{}, frame.sub, true, false, frame.event});
            return;
        }
        // Defense in depth: if an event ever cannot be encoded, emit a bounded baseline resync
        // instead of silently dropping the update.
        m_log.line("warn", "oversized event frame fell back to baseline resync");
        if (auto baseline = m_feed.baseline(conn.id, frame.sub)) {
            queue(conn, wire::FrameType::Event, wire::toJson(*baseline), {}, {{}, frame.sub, true, true, baseline->event});
        }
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
    const auto bounds = wire::FrameBounds::afterWelcome(m_options.limits.maxPayloadBytes);
    if (payload.size() > m_options.limits.maxPayloadBytes) {
        response.result = nullptr;
        response.error = WireError::make(ErrorCode::TooLarge, "the result is above the payload limit",
                                         {{"limit", m_options.limits.maxPayloadBytes}});
        payload = {};
    }
    auto encoded = wire::encodeFrame(wire::FrameType::Response, wire::toJson(response), payload, bounds);
    if (!encoded) {
        m_log.line("warn", "response frame encoding failed (" + encoded.error().message + "); sending bounded too_large error");
        wire::Response fallback{response.id, nullptr,
                                WireError::make(ErrorCode::TooLarge, "the response exceeds the wire frame limit",
                                                {{"limit", m_options.limits.maxPayloadBytes}})};
        encoded = wire::encodeFrame(wire::FrameType::Response, wire::toJson(fallback), {}, bounds);
        if (!encoded) {
            m_log.line("error", "cannot encode bounded fallback response: " + encoded.error().message);
            return;
        }
    }
    queueEncoded(conn, std::move(encoded).value());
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
    conn.needsFlush = false;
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

void Daemon::updateInboundBuffered(Connection& conn) noexcept {
    const std::uint64_t nowBuffered = conn.decoder.buffered();
    if (nowBuffered >= conn.decoderBufferedBytes) {
        m_totalInboundBuffered += nowBuffered - conn.decoderBufferedBytes;
    } else {
        const std::uint64_t delta = conn.decoderBufferedBytes - nowBuffered;
        m_totalInboundBuffered -= std::min(m_totalInboundBuffered, delta);
    }
    conn.decoderBufferedBytes = nowBuffered;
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
        m_totalInboundBuffered -= std::min(m_totalInboundBuffered, conn.decoderBufferedBytes);
        conn.decoderBufferedBytes = 0;
        (void)m_scheduler.dropConnection(conn.id);
        (void)m_vectorScheduler.dropConnection(conn.id);
        std::erase_if(m_reads, [&conn](const ReadJob& job) { return job.connection == conn.id; });
        m_feed.dropConnection(conn.id);
        if (m_secrets) m_secrets->dropConnection(conn.id);
        if (m_gap) m_gap->connectionClosed(conn.id);
        if (m_activeSqlTx && m_activeSqlTx->connectionId == conn.id && !m_activeSqlTx->cancelling) {
            cancelActiveSqlTx(false, WireError::make(ErrorCode::Cancelled, "SQL transaction connection closed"));
        }
        if (m_vectorActiveSqlTx && m_vectorActiveSqlTx->connectionId == conn.id && !m_vectorActiveSqlTx->cancelling) {
            cancelActiveSqlTx(true, WireError::make(ErrorCode::Cancelled, "SQL transaction connection closed"));
        }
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
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // Test-only hook to exercise the peerPid == 0 fallback path on POSIX (ASTRA-R3-CORE-14).
        // NOLINTNEXTLINE(concurrency-mt-unsafe): test-only env hook set before daemon startup
        if (const char* zeroPid = std::getenv("NODETOOL_DAEMON_TEST_ZERO_PEER_PID");
            zeroPid != nullptr && std::string_view(zeroPid) == "1") {
            conn->pid = 0;
        }
#endif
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
            updateInboundBuffered(conn);
            conn.closing = true;
            return;
        }
        conn.lastInboundProgress = Clock::now();
        auto frames = conn.decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
        updateInboundBuffered(conn);
        if (!frames) {
            // Q12: valid frames before a bad one in the same read are not handled.
            violation(conn, frames.error().message);
            return;
        }
        for (auto& frame : frames.value()) {
            if (conn.closing) break;
            handleFrame(conn, std::move(frame));
        }
        if (!conn.closing && conn.decoderBufferedBytes > 0) {
            if (!conn.open.empty() && conn.inboundBytes + conn.decoder.bufferedPayloadBytes() > m_options.limits.maxInboundBytes) {
                violation(conn, "more buffered inbound payload bytes than limits.maxInboundBytes");
                return;
            }
            if (m_options.globalInboundCapBytes > 0 && m_totalInboundBuffered > m_options.globalInboundCapBytes) {
                m_log.line("warn", "session " + std::to_string(conn.id) + ": global inbound buffer cap exceeded");
                closeWith(conn, wire::Goodbye{std::nullopt, WireError::make(ErrorCode::TooLarge, "global inbound buffer cap exceeded")});
                return;
            }
        }
    }
}

void Daemon::handleFrame(Connection& conn, wire::Frame frame) {
    if (!conn.welcomed) {
        if (frame.type == wire::FrameType::Hello) {
            handleHello(conn, frame);
        } else if (frame.type == wire::FrameType::Retire) {
            handleRetire(conn, frame);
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
        bool waited = m_scheduler.cancel(conn.id, cancel.value().id).has_value() ||
                      m_vectorScheduler.cancel(conn.id, cancel.value().id).has_value();
        if (!waited) {
            const auto it = std::find_if(m_reads.begin(), m_reads.end(), [&](const ReadJob& job) {
                return job.connection == conn.id && job.requestId == cancel.value().id;
            });
            if (it != m_reads.end()) {
                m_reads.erase(it);
                waited = true;
            }
        }
        if (m_secrets && m_secrets->cancelWaiting(conn.id, cancel.value().id)) waited = true;
        if (waited) refuse(conn.id, cancel.value().id, WireError::make(ErrorCode::Cancelled, "cancelled before it started"));
        break;
    }
    case wire::FrameType::Goodbye: conn.closing = true; break;
    case wire::FrameType::Retire:
        handleRetire(conn, frame);
        break;
    default: violation(conn, "unexpected frame type after welcome"); break;
    }
}

void Daemon::handleRetire(Connection& conn, const wire::Frame& frame) {
    auto retire = wire::parseRetire(frame.header);
    if (!retire) {
        violation(conn, "bad retire header: " + retire.error().message);
        return;
    }
    if (!isVersionNewer(retire.value().successorVersion, kDaemonVersion)) {
        const wire::Goodbye bye{
            std::nullopt,
            WireError::make(ErrorCode::Incompatible,
                            "successorVersion " + retire.value().successorVersion + " is not newer than daemon " + std::string(kDaemonVersion),
                            {{"daemonVersion", std::string(kDaemonVersion)}})};
        if (!conn.welcomed) {
            wire::Frame out{wire::FrameType::Goodbye, wire::toJson(bye), {}};
            if (auto encoded = wire::encodeFrame(out, wire::FrameBounds::beforeWelcome())) {
                (void)transport::sendSome(conn.fd.get(), encoded.value());
            }
            conn.closing = true;
        } else {
            closeWith(conn, bye);
        }
        return;
    }
    m_retiringConnections.insert(conn.id);
    m_successorVersion = retire.value().successorVersion;
    beginDrain(retire.value().reason.empty() ? std::string("upgrade") : retire.value().reason);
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
                {{"daemon", {{"min", wire::kWireVersion}, {"max", wire::kWireVersion}}},
                 {"daemonVersion", std::string(kDaemonVersion)}});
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
    std::vector<std::string> sessionCapabilities = m_capabilities;
    if (grants.isTrusted()) {
        sessionCapabilities.emplace_back(wire::capability::kStoreGeneric);
        sessionCapabilities.emplace_back(wire::capability::kRowsReplaceRefs);
        if (m_sql) {
            sessionCapabilities.emplace_back(wire::capability::kSql);
            sessionCapabilities.emplace_back(wire::capability::kMutations);
            if (vectorsAvailable()) {
                sessionCapabilities.emplace_back(wire::capability::kSqlVectors);
            }
        }
    }
    for (const auto& want : hello.value().want) {
        if (std::find(sessionCapabilities.begin(), sessionCapabilities.end(), want) == sessionCapabilities.end()) {
            goodbye(ErrorCode::Unsupported, "this daemon lacks " + want, {{"capability", want}});
            return;
        }
    }
    if (hello.value().app.name == "nodetool-scheduler") {
        // SCH-LOCK-8: enforce a singleton nodetool-scheduler process lease inside the daemon
        // even if scheduler.lock is unlinked externally, while still allowing multi-user
        // ClientPool connections from the same scheduler process.
        for (const auto& [otherId, other] : m_connections) {
            if (otherId == conn.id || !other->welcomed || other->closing) continue;
            if (other->hello.app.name != "nodetool-scheduler") continue;
            const bool sameProcess = (conn.pid > 0 && other->pid > 0)
                ? (conn.pid == other->pid)
                : (hello.value().instance == other->hello.instance);
            if (!sameProcess) {
                goodbye(ErrorCode::Conflict, "another nodetool-scheduler process is already connected");
                return;
            }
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
    if (grants.isTrusted() && vectorsAvailable() && !m_vectorDatabase.empty()) {
        welcome.vectorDatabase = wire::pathUtf8(m_vectorDatabase);
    }
    welcome.session = conn.id;
    welcome.schemaVersion = m_schemaVersion;
    welcome.capabilities = std::move(sessionCapabilities);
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
    const bool takesPayload = rowgeneric::serves(method) || method == "rows.write" ||
                              method == "documents.applyOp" || method == "documents.applyBatch" ||
                              method == "documents.commitPatch" || method == "documents.checkpoint";
    if (!takesPayload && !payload.empty()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::TooLarge, method + " takes no payload", {{"limit", 0}}));
        return;
    }
    if (documentlive::servesRead(method)) {
        acceptDocumentLiveRead(conn, request);
    } else if (documentlive::servesWrite(method)) {
        acceptDocumentLiveWrite(conn, request, std::move(payload));
    } else if (method == "rows.write") {
        acceptRowsWrite(conn, request, std::move(payload));
    } else if (rowgeneric::serves(method)) {
        acceptGenericWrite(conn, request, std::move(payload));
    } else if (method == "documents.load" || method == "projects.documentByFile" || method.starts_with("rows.")) {
        acceptRead(conn, request);
    } else if (m_gap && GapStore::serves(method)) {
        acceptGap(conn, request, textOf(payload));
    } else if (method.starts_with("secrets.") && m_secrets) {
        m_secrets->accept(conn.id, conn.hello.userId, conn.hello.instance, request);
    } else if (method.starts_with("sql.") && m_sql) {
        acceptSql(conn, request);
    } else if (method.starts_with("mutations.") && m_sql) {
        acceptMutations(conn, request);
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
        for (auto& kind : subscribe.value().kinds) {
            if (!isRowKind(kind)) {
                refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "unknown kind " + kind));
                return;
            }
            if (kind == "sketch") kind = "image_document";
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
        // ASTRA2-1: when expectedInstanceId and/or expectedPid are supplied, bind
        // shutdown strictly to this running instance so a replacement daemon on
        // the same endpoint cannot be stopped by mistake.
        if (params.is_object()) {
            std::optional<std::string> expectedInstanceId;
            std::optional<std::int64_t> expectedPid;
            if (const auto it = params.find("expectedInstanceId"); it != params.end() && !it->is_null()) {
                if (!it->is_string() || it->get<std::string>().empty()) {
                    refuse(conn.id, request.id,
                           WireError::make(ErrorCode::Validation,
                                           "daemon.stop expectedInstanceId must be a non-empty string"));
                    return;
                }
                expectedInstanceId = it->get<std::string>();
            }
            if (const auto it = params.find("expectedPid"); it != params.end() && !it->is_null()) {
                if (!it->is_number_integer() || it->get<std::int64_t>() <= 0) {
                    refuse(conn.id, request.id,
                           WireError::make(ErrorCode::Validation, "daemon.stop expectedPid must be a positive integer"));
                    return;
                }
                expectedPid = it->get<std::int64_t>();
            }
            const std::int64_t actualPid = static_cast<std::int64_t>(transport::selfPid());
            if (expectedInstanceId.has_value() && *expectedInstanceId != m_instanceId) {
                refuse(conn.id, request.id,
                       WireError::make(ErrorCode::Conflict,
                                       "daemon.stop refused: expectedInstanceId " + *expectedInstanceId +
                                           " does not match running instance " + m_instanceId,
                                       {{"subject", "instance_mismatch"},
                                        {"expectedInstanceId", *expectedInstanceId},
                                        {"actualInstanceId", m_instanceId},
                                        {"actualPid", actualPid}}));
                return;
            }
            if (expectedPid.has_value() && *expectedPid != actualPid) {
                refuse(conn.id, request.id,
                       WireError::make(ErrorCode::Conflict,
                                       "daemon.stop refused: expectedPid " + std::to_string(*expectedPid) +
                                           " does not match running pid " + std::to_string(actualPid),
                                       {{"subject", "instance_mismatch"},
                                        {"expectedPid", *expectedPid},
                                        {"actualPid", actualPid},
                                        {"actualInstanceId", m_instanceId}}));
                return;
            }
        }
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
        if (m_genericWrites) m_genericWrites->crashAfterCommit(stringOf(params, "mutationId"));
    } else if (request.method == "test.holdAfterCommit") {
        if (m_genericWrites) m_genericWrites->holdAfterCommit(params.value("ms", 0U));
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
    } else if (request.method == "test.crashFileBatch") {
        if (m_fileHooks) m_fileHooks->setCrashPoint(stringOf(params, "point"));
    } else if (request.method == "test.failFileBatchOp") {
        if (m_fileHooks) m_fileHooks->setFailOp(stringOf(params, "op"));
    } else if (request.method == "test.fileBatchTrace") {
        Json trace = Json::array();
        Json conflicts = Json::array();
        if (m_fileHooks) {
            trace = m_fileHooks->traceCopy();
            conflicts = m_fileHooks->conflictsCopy();
        }
        respond(conn.id, request.id, {{"trace", std::move(trace)}, {"conflicts", std::move(conflicts)}});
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

// rows.put, rows.patch and rows.batch (7.2, gap C14). The body is the payload,
// or `params` when the request has no payload. They run on the generic write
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
    // When a single-op batch targets one row by id, key it by `<kind>:<id>` so
    // same-row writes preserve accept order while interactive writes to another
    // row can pass them (D12).
    if (const auto opsIt = body.find("ops"); opsIt != body.end() && opsIt->is_array() && opsIt->size() == 1 && opsIt->at(0).is_object()) {
        const auto& op = opsIt->at(0);
        if (const auto idIt = op.find("id"); idIt != op.end() && idIt->is_string() && !idIt->get_ref<const std::string&>().empty()) {
            for (const char* verb : {"patch", "delete", "put"}) {
                if (const auto kIt = op.find(verb); kIt != op.end() && kIt->is_string() && !kIt->get_ref<const std::string&>().empty()) {
                    job.key = kIt->get<std::string>() + ":" + idIt->get<std::string>();
                    break;
                }
            }
        }
    }
    job.priority = request.priority;
    job.payloadOperation = true;
    job.method = request.method;
    job.procedure = std::string(kGenericWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = body.dump();
    job.writerInstance = conn.hello.instance;
    (void)m_scheduler.enqueue(std::move(job));
}

// rows.write (store.generic.v1, T2 + T3): atomic ops, staged file batch, and pre-validated events.
// Lightweight metadata scan avoids parsing and re-dumping multi-MiB payloads on the IO thread (D-PERF-3);
// full ordered_json parsing plus events/files validation runs on the generic write worker before committing.
void Daemon::acceptRowsWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    std::string rawInput;
    std::string jobKey = "generic";
    std::string mutationId;
    bool hasFiles = false;

    if (payload.empty()) {
        if (!request.params.is_object()) {
            refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the input of rows.write is not a JSON object"));
            return;
        }
        if (const auto fIt = request.params.find("files"); fIt != request.params.end() && fIt->is_array() && !fIt->empty()) {
            hasFiles = true;
        }
        if (const auto opsIt = request.params.find("ops");
            opsIt != request.params.end() && opsIt->is_array() && opsIt->size() == 1 && opsIt->at(0).is_object()) {
            const auto& op = opsIt->at(0);
            if (const auto idIt = op.find("id"); idIt != op.end() && idIt->is_string() && !idIt->get_ref<const std::string&>().empty()) {
                for (const char* verb : {"patch", "delete", "put"}) {
                    if (const auto kIt = op.find(verb); kIt != op.end() && kIt->is_string() && !kIt->get_ref<const std::string&>().empty()) {
                        jobKey = kIt->get<std::string>() + ":" + idIt->get<std::string>();
                        break;
                    }
                }
            }
        }
        if (const auto mutIt = request.params.find("mutationId"); mutIt != request.params.end() && mutIt->is_string()) {
            mutationId = mutIt->get<std::string>();
        }
        rawInput = request.params.dump();
    } else {
        const std::string_view rawView = textOf(payload);
        const RowsWriteMeta scanned = scanRowsWriteMeta(rawView);
        if (scanned.ok) {
            if (!scanned.isObject) {
                refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the input of rows.write is not a JSON object"));
                return;
            }
            hasFiles = scanned.hasFiles;
            mutationId = scanned.mutationId;
            jobKey = scanned.key;
            rawInput.assign(rawView.data(), rawView.size());
        } else {
            // Fallback for escaped metadata strings or malformed JSON.
            nlohmann::ordered_json body = nlohmann::ordered_json::parse(rawView, nullptr, false);
            if (!body.is_object()) {
                refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, "the input of rows.write is not a JSON object"));
                return;
            }
            if (const auto fIt = body.find("files"); fIt != body.end() && fIt->is_array() && !fIt->empty()) {
                hasFiles = true;
            }
            if (const auto opsIt = body.find("ops"); opsIt != body.end() && opsIt->is_array() && opsIt->size() == 1 && opsIt->at(0).is_object()) {
                const auto& op = opsIt->at(0);
                if (const auto idIt = op.find("id"); idIt != op.end() && idIt->is_string() && !idIt->get_ref<const std::string&>().empty()) {
                    for (const char* verb : {"patch", "delete", "put"}) {
                        if (const auto kIt = op.find(verb); kIt != op.end() && kIt->is_string() && !kIt->get_ref<const std::string&>().empty()) {
                            jobKey = kIt->get<std::string>() + ":" + idIt->get<std::string>();
                            break;
                        }
                    }
                }
            }
            if (const auto mutIt = body.find("mutationId"); mutIt != body.end() && mutIt->is_string()) {
                mutationId = mutIt->get<std::string>();
            }
            rawInput.assign(rawView.data(), rawView.size());
        }
    }

    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = std::move(jobKey);
    job.priority = request.priority;
    job.payloadOperation = true;
    job.method = request.method;
    job.procedure = std::string(kGenericWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = std::move(rawInput);
    job.writerInstance = conn.hello.instance;
    job.mutationId = std::move(mutationId);
    job.refreshRoots = hasFiles;
    (void)m_scheduler.enqueue(std::move(job));
}

void applyEffectiveLiveScope(const Scope& sessionScope, const Json& requestParams, Json& targetInput) {
    targetInput.erase("scope");
    if (!sessionScope.all) {
        if (requestParams.is_object() && requestParams.contains("scope") && !requestParams["scope"].is_null()) {
            const store::Scope requested = store::Scope::of(requestParams);
            if (!requested.valid) {
                targetInput["scope"] = requestParams["scope"];
                return;
            }
            if (!requested.all) {
                Json narrowed = Json::array();
                for (const auto& pid : requested.projects) {
                    if (sessionScope.covers(pid)) narrowed.push_back(pid);
                }
                targetInput["scope"] = {{"projects", std::move(narrowed)}};
                return;
            }
        }
        targetInput["scope"] = sessionScope.toJson();
        return;
    }
    if (requestParams.is_object() && requestParams.contains("scope") && !requestParams["scope"].is_null()) {
        targetInput["scope"] = requestParams["scope"];
    }
}

void Daemon::acceptDocumentLiveRead(Connection& conn, const wire::Request& request) {
    if (!request.params.is_object()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, request.method + " params must be a JSON object"));
        return;
    }
    Json input = request.params;
    applyEffectiveLiveScope(scopeOf(conn), request.params, input);
    const wire::Cursor cursor = m_feed.cursor();
    if (request.method == "documents.getSnapshot") {
        input["__cursor"] = wire::toJson(cursor);
    }
    const std::string rawKind = stringOf(request.params, "kind");
    const auto canonical = documentlive::normalizeKind(rawKind);
    // CPP-56: serialize file-authoritative snapshots through the write lane so file bytes and SQLite row
    // always reflect the same committed revision.
    if (request.method == "documents.getSnapshot" && canonical && documentlive::isFileAuthoritativeKind(*canonical)) {
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = std::string(*canonical) + ":" + stringOf(request.params, "id");
        job.priority = request.priority;
        job.payloadOperation = true;
        job.method = request.method;
        job.procedure = std::string(kLiveSnapshotProcedure);
        job.userId = conn.hello.userId;
        job.input = input.dump();
        job.writerInstance = conn.hello.instance;
        job.refreshRoots = true;
        (void)m_scheduler.enqueue(std::move(job));
        return;
    }
    ReadJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.priority = request.priority;
    job.method = request.method;
    job.procedure = request.method;
    job.userId = conn.hello.userId;
    job.kind = stringOf(request.params, "kind");
    job.writerInstance = conn.hello.instance;
    job.input = input.dump();
    job.seq = m_nextRead++;
    job.cursor = cursor;
    m_reads.push_back(std::move(job));
}

void Daemon::acceptDocumentLiveWrite(Connection& conn, const wire::Request& request, std::vector<std::byte> payload) {
    if (!request.params.is_object()) {
        refuse(conn.id, request.id, WireError::make(ErrorCode::Validation, request.method + " params must be a JSON object"));
        return;
    }
    nlohmann::ordered_json body = nlohmann::ordered_json::parse(request.params.dump());
    Json scopedCarrier = Json::object();
    applyEffectiveLiveScope(scopeOf(conn), request.params, scopedCarrier);
    body.erase("scope");
    if (scopedCarrier.contains("scope")) {
        body["scope"] = nlohmann::ordered_json::parse(scopedCarrier["scope"].dump());
    }
    const std::string rawKind = stringOf(request.params, "kind");
    const std::string canonicalKind(documentlive::normalizeKind(rawKind).value_or(rawKind));
    const std::string id = stringOf(request.params, "id");
    const std::string editingInstance = stringOf(request.params, "editingInstance");

    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = (!canonicalKind.empty() && !id.empty()) ? (canonicalKind + ":" + id) : std::string("doclive");
    job.priority = request.priority;
    job.payloadOperation = true;
    job.method = request.method;
    job.procedure = std::string(kGenericWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = body.dump();
    job.writerInstance = editingInstance.empty() ? conn.hello.instance : editingInstance;
    job.mutationId = stringOf(request.params, "mutationId");
    job.refreshRoots = request.method == "documents.checkpoint" || documentlive::isFileAuthoritativeKind(canonicalKind) ||
                       !payload.empty();
    if (!payload.empty()) {
        const std::string_view view = textOf(payload);
        job.payload.assign(view.data(), view.size());
    }
    (void)m_scheduler.enqueue(std::move(job));
}

void Daemon::enqueueDueDirtyFlushes() {
    if (m_draining || m_dirtyJsonDocs.empty()) return;
    const auto now = Clock::now();
    for (auto& [docKey, pending] : m_dirtyJsonDocs) {
        if (pending.inFlight || now < pending.due) continue;
        pending.inFlight = true;
        WriteJob job;
        job.connection = 0;
        job.requestId = 0;
        job.key = "flush:" + docKey.first + ":" + docKey.second;
        job.priority = Priority::Background;
        job.payloadOperation = false;
        job.method = std::string(genericstore::kFlushDirtyJson);
        job.procedure = std::string(kFlushDirtyJsonProcedure);
        job.userId = pending.userId;
        job.input = Json{{"kind", docKey.first}, {"id", docKey.second}, {"generation", pending.generation}}.dump();
        job.refreshRoots = true;
        (void)m_scheduler.enqueue(std::move(job));
    }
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
    if (method == "documents.load" || method == "rows.loadDocument") {
        if (!isDocumentKind(job.kind)) return refuseWith(ErrorCode::Validation, "unknown document kind " + job.kind);
        if (id.empty()) return refuseWith(ErrorCode::Validation, method + " needs an id");
        job.procedure = "documents.load";
        job.input = Json{{"kind", job.kind}, {"id", id}}.dump();
    } else if (method == "projects.documentByFile") {
        const std::string path = stringOf(params, "path");
        if (id.empty()) return refuseWith(ErrorCode::Validation, "projects.documentByFile needs an id");
        if (path.empty()) return refuseWith(ErrorCode::Validation, "projects.documentByFile needs a path");
        job.procedure = "projects.documentByFile";
        job.input = Json{{"id", id}, {"path", path}}.dump();
    } else {
        // N19: enforce the descriptor operation allowlist before routing to generic or legacy read handlers.
        const TableDescriptor* rt = m_descriptors ? m_descriptors->findByKind(job.kind) : nullptr;
        if (rt != nullptr) {
            if ((method == "rows.get" || method == "rows.getMany") && !rt->allows(RowOperation::Get)) {
                return refuseWith(ErrorCode::GrantDenied, "descriptors.json does not permit get on " + job.kind);
            }
            if (method == "rows.list" && !rt->allows(RowOperation::List)) {
                return refuseWith(ErrorCode::GrantDenied, "descriptors.json does not permit list on " + job.kind);
            }
        }
        const bool hasGenericListParams =
            params.is_object() && !params.contains("query") &&
            (params.contains("where") || params.contains("order") || params.contains("columns") ||
             params.contains("limit") || params.contains("cursor"));
        if (method == "rows.list" &&
            (rowgeneric::descriptor(job.kind) != nullptr ||
             (rt != nullptr && (rowPrefix(job.kind).empty() || hasGenericListParams)))) {
            // The read store checks kind, where, order, limit, cursor and columns (gap C14 / T1 / N20).
            job.procedure = std::string(rowgeneric::kListProcedure);
            Json input = params;
            // The scope is the session's, added below. A `scope` the caller sent is no grant.
            input.erase("scope");
            job.input = input.dump();
        } else if (method == "rows.get" &&
                   (rowgeneric::descriptor(job.kind) != nullptr ||
                    ((params.contains("columns") || rowPrefix(job.kind).empty()) && rt != nullptr))) {
            if (id.empty()) return refuseWith(ErrorCode::Validation, "rows.get needs an id");
            job.procedure = std::string(rowgeneric::kGetProcedure);
            Json getInput = {{"kind", job.kind}, {"id", id}};
            if (params.contains("columns")) getInput["columns"] = params["columns"];
            job.input = getInput.dump();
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
                Json queryObj = query != params.end() && query->is_object() ? *query : Json::object();
                if (params.contains("recursive") && params["recursive"].is_boolean() && !queryObj.contains("recursive")) {
                    queryObj["recursive"] = params["recursive"];
                }
                job.procedure = std::string(prefix) + ".list";
                job.input = Json{{"query", std::move(queryObj)}}.dump();
            } else {
                return refuseWith(ErrorCode::Unsupported, "unknown method " + method, {{"capability", nullptr}});
            }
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

// The methods of the C++ gap store. They run under the scheduler, so no two
// stores write at once (D11, D12).
void Daemon::acceptGap(Connection& conn, const wire::Request& request, std::string_view payload) {
    const std::string& method = request.method;
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = GapStore::keyOf(method, request.params);
    (void)payload;
    job.priority = request.priority;
    job.payloadOperation = method == "assets.updateMetadata" || method == "assets.import" || method == "assets.replaceBytes" ||
                           method == "assets.createFolder" || method == "assets.relinkExternal" ||
                           method == "assets.createExternal" || method == "assets.copyToProject" ||
                           method == "assets.moveToProject" || method == "assets.collectLinked" ||
                           method == "assets.rescan" || method == "projects.create";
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
    job.canWriteBytes = conn.grants.writesAsset("bytes");
    job.canWriteMetadata = conn.grants.writesAsset("metadata");
    (void)m_scheduler.enqueue(std::move(job));
}

void Daemon::acceptTrigger(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const Json& params = request.params;
    const std::uint64_t connId = conn.id;
    const std::uint64_t reqId = request.id;
    const std::string userId = conn.hello.userId;

    if (method != "triggers.listByWorkflow" && method != "triggers.running" && method != "triggers.start" &&
        method != "triggers.stop" && method != "triggers.fire" && method != "jobs.triggersRunning" &&
        method != "jobs.triggerStart" && method != "jobs.triggerStop" && method != "jobs.cancel") {
        refuse(connId, reqId, WireError::make(ErrorCode::Unsupported, "unknown trigger method " + method));
        return;
    }

    auto onDone = [mailbox = m_mailbox, connId, reqId](TriggerRpcOutcome outcome) mutable {
        mailbox->post([connId, reqId, outcome = std::move(outcome)](Daemon& self) mutable {
            if (outcome.error) {
                self.refuse(connId, reqId, std::move(*outcome.error));
                return;
            }
            self.respond(connId, reqId, std::move(outcome.result));
        });
    };

    m_triggers->forwardRpc(method, userId, params.is_object() ? params : Json::object(), std::move(onDone));
}

// ---- sql.v1 (T8) -----------------------------------------------------------

Daemon::ActiveSqlTx* Daemon::findActiveSqlTx(std::uint64_t connectionId, std::string_view txId, bool* isVector) noexcept {
    if (m_activeSqlTx && m_activeSqlTx->connectionId == connectionId && m_activeSqlTx->txId == txId) {
        if (isVector != nullptr) *isVector = false;
        return &*m_activeSqlTx;
    }
    if (m_vectorActiveSqlTx && m_vectorActiveSqlTx->connectionId == connectionId && m_vectorActiveSqlTx->txId == txId) {
        if (isVector != nullptr) *isVector = true;
        return &*m_vectorActiveSqlTx;
    }
    return nullptr;
}

void Daemon::acceptSql(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const Json& params = request.params;
    const auto refuseWith = [&](ErrorCode code, std::string message, Json data = nullptr) {
        refuse(conn.id, request.id, WireError::make(code, std::move(message), std::move(data)));
    };

    if (auto dbErr = sqlstore::validateDatabaseSelector(params, vectorsAvailable())) {
        refuse(conn.id, request.id, std::move(*dbErr));
        return;
    }
    const std::string targetDb = stringOf(params, "database").empty() ? std::string("main") : stringOf(params, "database");
    const bool vectorLane = targetDb == "vectors";

    const auto hasNonNull = [&params](const char* key) {
        if (!params.is_object()) return false;
        const auto it = params.find(key);
        return it != params.end() && !it->is_null();
    };

    const auto parseEventsField = [&]() -> std::optional<std::vector<wire::ChangeEvent>> {
        if (!hasNonNull("events")) return std::vector<wire::ChangeEvent>{};
        auto parsed = wire::parseWriteEvents(params["events"]);
        if (!parsed) {
            refuseWith(ErrorCode::Validation, parsed.error().message);
            return std::nullopt;
        }
        if (auto sizeErr = validateEventFrames(parsed.value(), conn.hello.userId, conn.hello.instance,
                                               m_options.limits.maxPayloadBytes)) {
            refuse(conn.id, request.id, std::move(*sizeErr));
            return std::nullopt;
        }
        return std::move(parsed).value();
    };

    const auto parseFilesField = [&]() -> std::optional<std::vector<filebatch::FileOp>> {
        if (!hasNonNull("files")) return std::vector<filebatch::FileOp>{};
        auto parsed = filebatch::parseFileOps(params["files"]);
        if (!parsed) {
            refuseWith(ErrorCode::Validation, parsed.error().message);
            return std::nullopt;
        }
        return std::move(parsed).value();
    };

    if (method == "sql.query") {
        const auto sqlIt = params.find("sql");
        if (sqlIt == params.end() || !sqlIt->is_string() || sqlIt->get_ref<const std::string&>().empty()) {
            return refuseWith(ErrorCode::Validation, "sql.query requires a non-empty sql string");
        }
        if (hasNonNull("params") && !params["params"].is_array()) {
            return refuseWith(ErrorCode::Validation, "sql.query params must be an array");
        }
        if (hasNonNull("txId")) {
            if (!params["txId"].is_string() || params["txId"].get_ref<const std::string&>().empty()) {
                return refuseWith(ErrorCode::Validation, "txId must be a non-empty string");
            }
            const std::string txId = params["txId"].get<std::string>();
            bool txIsVector = false;
            ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
            if (tx == nullptr || tx->starting || tx->cancelling) {
                return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
            }
            if (hasNonNull("database") && params["database"].get<std::string>() != tx->database) {
                return refuseWith(ErrorCode::Validation, "database does not match active SQL transaction");
            }
            tx->queue.push_back(SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, {}, {}});
            pumpSqlTx(txIsVector);
            return;
        }
        ReadJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.priority = request.priority;
        job.method = method;
        job.procedure = std::string(sqlstore::kReadQueryProcedure);
        job.userId = conn.hello.userId;
        job.input = params.dump();
        job.database = targetDb;
        queueRead(std::move(job));
        return;
    }

    if (method == "sql.exec") {
        if (hasNonNull("files")) {
            return refuseWith(ErrorCode::Validation, "files are supported on sql.batch and sql.tx.commit, not sql.exec");
        }
        const auto sqlIt = params.find("sql");
        if (sqlIt == params.end() || !sqlIt->is_string() || sqlIt->get_ref<const std::string&>().empty()) {
            return refuseWith(ErrorCode::Validation, "sql.exec requires a non-empty sql string");
        }
        if (hasNonNull("params") && !params["params"].is_array()) {
            return refuseWith(ErrorCode::Validation, "sql.exec params must be an array");
        }
        if (hasNonNull("txId")) {
            if (!params["txId"].is_string() || params["txId"].get_ref<const std::string&>().empty()) {
                return refuseWith(ErrorCode::Validation, "txId must be a non-empty string");
            }
            if (hasNonNull("events")) {
                return refuseWith(ErrorCode::Validation, "sql.exec with txId cannot include events; pass events to sql.tx.commit");
            }
            const std::string txId = params["txId"].get<std::string>();
            bool txIsVector = false;
            ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
            if (tx == nullptr || tx->starting || tx->cancelling) {
                return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
            }
            if (hasNonNull("database") && params["database"].get<std::string>() != tx->database) {
                return refuseWith(ErrorCode::Validation, "database does not match active SQL transaction");
            }
            tx->queue.push_back(SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, {}, {}});
            pumpSqlTx(txIsVector);
            return;
        }
        auto events = parseEventsField();
        if (!events) return;
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = "sql";
        job.priority = request.priority;
        job.payloadOperation = true;
        job.method = method;
        job.procedure = std::string(kSqlExecProcedure);
        job.userId = conn.hello.userId;
        job.input = params.dump();
        job.writerInstance = conn.hello.instance;
        job.database = targetDb;
        job.events = std::move(*events);
        (void)schedulerFor(vectorLane).enqueue(std::move(job));
        return;
    }

    if (method == "sql.batch") {
        const auto stmtsIt = params.find("statements");
        if (stmtsIt == params.end() || !stmtsIt->is_array()) {
            return refuseWith(ErrorCode::Validation, "sql.batch requires a statements array");
        }
        auto files = parseFilesField();
        if (!files) return;
        if (vectorLane && !files->empty()) {
            return refuseWith(ErrorCode::Validation, "project-file operations are only supported on the main database");
        }
        auto events = parseEventsField();
        if (!events) return;
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = "sql";
        job.priority = request.priority;
        job.payloadOperation = true;
        job.method = method;
        job.procedure = std::string(kSqlBatchProcedure);
        job.userId = conn.hello.userId;
        job.input = params.dump();
        job.writerInstance = conn.hello.instance;
        job.refreshRoots = !files->empty();
        job.database = targetDb;
        job.events = std::move(*events);
        job.files = std::move(*files);
        (void)schedulerFor(vectorLane).enqueue(std::move(job));
        return;
    }

    if (method == "sql.tx.begin") {
        WriteJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.key = "sql";
        job.priority = request.priority;
        job.payloadOperation = false;
        job.method = method;
        job.procedure = std::string(kSqlTxBeginProcedure);
        job.userId = conn.hello.userId;
        job.input = params.dump();
        job.writerInstance = conn.hello.instance;
        job.database = targetDb;
        (void)schedulerFor(vectorLane).enqueue(std::move(job));
        return;
    }

    if (method == "sql.tx.savepoint") {
        const std::string txId = stringOf(params, "txId");
        const std::string action = stringOf(params, "action");
        const std::string name = stringOf(params, "name");
        if (txId.empty()) return refuseWith(ErrorCode::Validation, "sql.tx.savepoint requires txId");
        if (action != "create" && action != "release" && action != "rollback") {
            return refuseWith(ErrorCode::Validation, "sql.tx.savepoint action must be create, release, or rollback");
        }
        if (!sqlstore::isValidSavepointName(name)) {
            return refuseWith(ErrorCode::Validation, "sql.tx.savepoint name must match ^[A-Za-z_][A-Za-z0-9_]*$");
        }
        bool txIsVector = false;
        ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
        if (tx == nullptr || tx->starting || tx->cancelling) {
            return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
        }
        if (hasNonNull("database") && targetDb != tx->database) {
            return refuseWith(ErrorCode::Validation, "database does not match active SQL transaction");
        }
        tx->queue.push_back(SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, {}, {}});
        pumpSqlTx(txIsVector);
        return;
    }

    if (method == "sql.tx.commit") {
        const std::string txId = stringOf(params, "txId");
        if (txId.empty()) return refuseWith(ErrorCode::Validation, "sql.tx.commit requires txId");
        auto files = parseFilesField();
        if (!files) return;
        auto events = parseEventsField();
        if (!events) return;
        bool txIsVector = false;
        ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
        if (tx == nullptr || tx->starting || tx->cancelling) {
            return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
        }
        if (hasNonNull("database") && targetDb != tx->database) {
            return refuseWith(ErrorCode::Validation, "database does not match active SQL transaction");
        }
        if (tx->database == "vectors" && !files->empty()) {
            return refuseWith(ErrorCode::Validation, "project-file operations are only supported on the main database");
        }
        tx->queue.push_back(
            SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, std::move(*events), std::move(*files)});
        pumpSqlTx(txIsVector);
        return;
    }

    if (method == "sql.tx.rollback") {
        const std::string txId = stringOf(params, "txId");
        if (txId.empty()) return refuseWith(ErrorCode::Validation, "sql.tx.rollback requires txId");
        bool txIsVector = false;
        ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
        if (tx == nullptr || tx->starting || tx->cancelling) {
            return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
        }
        if (hasNonNull("database") && targetDb != tx->database) {
            return refuseWith(ErrorCode::Validation, "database does not match active SQL transaction");
        }
        tx->queue.push_back(SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, {}, {}});
        pumpSqlTx(txIsVector);
        return;
    }

    refuseWith(ErrorCode::Unsupported, "unknown SQL method " + method);
}

void Daemon::acceptMutations(Connection& conn, const wire::Request& request) {
    const std::string& method = request.method;
    const Json& params = request.params;
    const auto refuseWith = [&](ErrorCode code, std::string message, Json data = nullptr) {
        refuse(conn.id, request.id, WireError::make(code, std::move(message), std::move(data)));
    };
    if (method != "mutations.find" && method != "mutations.record" &&
        method != "mutations.removeDocument" && method != "mutations.prune") {
        return refuseWith(ErrorCode::Unsupported, "unknown mutations method " + method);
    }
    if (!params.is_object()) {
        return refuseWith(ErrorCode::Validation, method + " params must be a JSON object");
    }
    if (const auto dbIt = params.find("database"); dbIt != params.end() && !dbIt->is_null()) {
        if (!dbIt->is_string() || dbIt->get_ref<const std::string&>() != "main") {
            return refuseWith(ErrorCode::Validation, "mutations.* is only supported on the main database");
        }
    }
    if (const auto txIt = params.find("txId"); txIt != params.end() && !txIt->is_null()) {
        if (!txIt->is_string() || txIt->get_ref<const std::string&>().empty()) {
            return refuseWith(ErrorCode::Validation, "txId must be a non-empty string");
        }
        const std::string txId = txIt->get<std::string>();
        bool txIsVector = false;
        ActiveSqlTx* tx = findActiveSqlTx(conn.id, txId, &txIsVector);
        if (tx == nullptr || tx->starting || tx->cancelling) {
            return refuseWith(ErrorCode::NotFound, "SQL transaction is not active");
        }
        if (tx->database != "main") {
            return refuseWith(ErrorCode::Validation, "mutations.* is only supported on the main database");
        }
        tx->queue.push_back(
            SqlTxRequest{conn.id, request.id, method, conn.hello.userId, conn.hello.instance, params, {}, {}});
        pumpSqlTx(txIsVector);
        return;
    }
    if (method == "mutations.find") {
        ReadJob job;
        job.connection = conn.id;
        job.requestId = request.id;
        job.priority = request.priority;
        job.method = method;
        job.procedure = std::string(sqlstore::kMutationsFindProcedure);
        job.userId = conn.hello.userId;
        job.input = params.dump();
        queueRead(std::move(job));
        return;
    }
    WriteJob job;
    job.connection = conn.id;
    job.requestId = request.id;
    job.key = "sql";
    job.priority = request.priority;
    job.payloadOperation = false;
    job.method = method;
    job.procedure = std::string(kMutationsWriteProcedure);
    job.userId = conn.hello.userId;
    job.input = params.dump();
    job.writerInstance = conn.hello.instance;
    (void)m_scheduler.enqueue(std::move(job));
}

void Daemon::onSqlStandaloneDone(bool vectorLane, SqlOutcome outcome) {
    auto& running = runningFor(vectorLane);
    if (!running) return;
    WriteJob job = std::move(*running);
    running.reset();
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        respond(job.connection, job.requestId, std::move(outcome.result), bytesOf(outcome.payload));
        for (auto& event : job.events) {
            event.ownerId = job.userId;
            event.writerInstance = job.writerInstance;
            publish(event);
        }
        if (m_triggers) m_triggers->notify();
    }
    schedulerFor(vectorLane).settled();
}

void Daemon::onSqlTxBeginDone(bool vectorLane, std::uint64_t generation, SqlOutcome outcome) {
    auto& running = runningFor(vectorLane);
    auto& activeTx = activeSqlTxFor(vectorLane);
    if (!running || !activeTx || activeTx->generation != generation) return;
    const std::uint64_t connId = running->connection;
    const std::uint64_t reqId = running->requestId;
    activeTx->starting = false;
    activeTx->inFlight = false;

    if (activeTx->cancelling || outcome.cancelled) {
        refuse(connId, reqId, activeTx->cancelError.value_or(WireError::make(ErrorCode::Cancelled, "SQL transaction cancelled")));
        // onSqlTxAborted releases activeTx, running, and scheduler once worker cleanup completes.
        return;
    }
    if (outcome.error) {
        activeTx.reset();
        running.reset();
        refuse(connId, reqId, std::move(*outcome.error));
        schedulerFor(vectorLane).settled();
        return;
    }
    if (m_connections.find(connId) == m_connections.end()) {
        cancelActiveSqlTx(vectorLane, WireError::make(ErrorCode::Cancelled, "SQL transaction connection closed"));
        return;
    }
    activeTx->lastActivity = Clock::now();
    respond(connId, reqId,
            {{"txId", activeTx->txId},
             {"idleTimeoutMs", static_cast<std::uint64_t>(m_options.sqlTxIdleTimeout.count())},
             {"maxDurationMs", static_cast<std::uint64_t>(m_options.sqlTxMaxDuration.count())}});
}

void Daemon::pumpSqlTx(bool vectorLane) {
    auto& activeTx = activeSqlTxFor(vectorLane);
    if (!activeTx || activeTx->starting || activeTx->inFlight || activeTx->cancelling) return;
    if (activeTx->queue.empty()) return;
    SqlTxRequest req = std::move(activeTx->queue.front());
    activeTx->queue.pop_front();
    activeTx->inFlight = true;
    const std::uint64_t gen = activeTx->generation;
    const std::string method = req.method;
    Json params = req.params;
    activeTx->current = std::move(req);

    auto onDone = [mailbox = m_mailbox, vectorLane, gen](SqlOutcome outcome) {
        mailbox->post([vectorLane, gen, outcome = std::move(outcome)](Daemon& self) mutable {
            self.onSqlTxStepDone(vectorLane, gen, std::move(outcome));
        });
    };

    SqlStore* targetSql = sqlStoreFor(activeTx->database);
    if (method == "sql.query") {
        targetSql->queryInTx(gen, std::move(params), m_options.limits.maxPayloadBytes, std::move(onDone));
    } else if (method == "sql.exec") {
        targetSql->execInTx(gen, std::move(params), m_options.limits.maxPayloadBytes, std::move(onDone));
    } else if (method == "sql.tx.savepoint") {
        targetSql->savepointInTx(gen, stringOf(params, "action"), stringOf(params, "name"), std::move(onDone));
    } else if (method == "sql.tx.commit") {
        std::vector<filebatch::FileOp> files = std::move(activeTx->current->files);
        const std::string userId = activeTx->current->userId;
        if (files.empty()) {
            targetSql->commitTx(gen, {}, userId, std::move(onDone));
        } else {
            readAs(userId, "workspaces.folders", "{}",
                   [vectorLane, gen, uid = userId, files = std::move(files), onDone = std::move(onDone)](Daemon& self, std::optional<WireError> error,
                                                                                                         std::string body) mutable {
                       if (!error) {
                           const Json answer = Json::parse(body, nullptr, false);
                           std::vector<fs::path> folders;
                           if (answer.is_object() && answer.contains("folders") && answer["folders"].is_array()) {
                               for (const auto& folder : answer["folders"]) {
                                   if (folder.is_string()) folders.emplace_back(folder.get<std::string>());
                               }
                           }
                           if (self.m_pinnedRoots) {
                               if (answer.is_object() && answer.contains("allRegistered") && answer["allRegistered"].is_array()) {
                                   std::vector<filebatch::RegisteredWorkspace> registered;
                                   for (const auto& item : answer["allRegistered"]) {
                                       if (item.is_object() && item.contains("id") && item["id"].is_string() &&
                                           item.contains("path") && item["path"].is_string()) {
                                           registered.push_back({item["id"].get<std::string>(),
                                                                 wire::pathFromUtf8(item["path"].get<std::string>())});
                                       }
                                   }
                                   self.m_pinnedRoots->reconcileRegistered(registered);
                               } else {
                                   self.m_pinnedRoots->adopt(folders);
                               }
                           }
                           (void)self.m_roots->replace(std::move(folders));
                       }
                       auto& txOpt = self.activeSqlTxFor(vectorLane);
                       if (!txOpt || txOpt->generation != gen || txOpt->cancelling) {
                           return;
                       }
                       self.sqlStoreFor(txOpt->database)->commitTx(gen, std::move(files), uid, std::move(onDone));
                   });
        }
    } else if (method == "sql.tx.rollback") {
        targetSql->rollbackTx(gen, std::move(onDone));
    } else if (method.starts_with("mutations.")) {
        m_sql->mutationsInTx(gen, method, std::move(params), std::move(onDone));
    }
}

void Daemon::onSqlTxStepDone(bool vectorLane, std::uint64_t generation, SqlOutcome outcome) {
    auto& activeTx = activeSqlTxFor(vectorLane);
    auto& running = runningFor(vectorLane);
    auto& scheduler = schedulerFor(vectorLane);
    if (!activeTx || activeTx->generation != generation || !activeTx->current) return;
    SqlTxRequest req = std::move(*activeTx->current);
    activeTx->current.reset();
    activeTx->inFlight = false;

    if (req.method == "sql.tx.commit" && outcome.committed) {
        // N5: commit won the synchronized commit point; reply if connected and ALWAYS publish events.
        respond(req.connection, req.requestId, Json::object());
        for (auto& event : req.events) {
            event.ownerId = req.userId;
            event.writerInstance = req.writerInstance;
            publish(event);
        }
        if (m_triggers) m_triggers->notify();
        if (!activeTx->cancelling) {
            while (!activeTx->queue.empty()) {
                const SqlTxRequest queued = std::move(activeTx->queue.front());
                activeTx->queue.pop_front();
                refuse(queued.connection, queued.requestId,
                       WireError::make(ErrorCode::NotFound, "SQL transaction already closed"));
            }
            activeTx.reset();
            running.reset();
            scheduler.settled();
        }
        return;
    }

    if (activeTx->cancelling) {
        refuse(req.connection, req.requestId,
               activeTx->cancelError.value_or(WireError::make(ErrorCode::Cancelled, "SQL transaction cancelled")));
        return;
    }

    const auto refuseQueuedClosed = [&](const WireError& err) {
        while (!activeTx->queue.empty()) {
            const SqlTxRequest queued = std::move(activeTx->queue.front());
            activeTx->queue.pop_front();
            refuse(queued.connection, queued.requestId, err);
        }
    };

    if (req.method == "sql.tx.commit") {
        if (outcome.error) {
            refuse(req.connection, req.requestId, std::move(*outcome.error));
        } else {
            respond(req.connection, req.requestId, Json::object());
            for (auto& event : req.events) {
                event.ownerId = req.userId;
                event.writerInstance = req.writerInstance;
                publish(event);
            }
            if (m_triggers) m_triggers->notify();
        }
        refuseQueuedClosed(WireError::make(ErrorCode::NotFound, "SQL transaction already closed"));
        activeTx.reset();
        running.reset();
        scheduler.settled();
        return;
    }

    if (req.method == "sql.tx.rollback") {
        respond(req.connection, req.requestId, Json::object());
        refuseQueuedClosed(WireError::make(ErrorCode::NotFound, "SQL transaction already closed"));
        activeTx.reset();
        running.reset();
        scheduler.settled();
        return;
    }

    if (outcome.error) {
        refuse(req.connection, req.requestId, std::move(*outcome.error));
        if (outcome.transactionClosed) {
            refuseQueuedClosed(WireError::make(ErrorCode::NotFound, "SQL transaction was rolled back and closed"));
            activeTx.reset();
            running.reset();
            scheduler.settled();
            return;
        }
    } else {
        respond(req.connection, req.requestId, std::move(outcome.result), bytesOf(outcome.payload));
    }
    activeTx->lastActivity = Clock::now();
    pumpSqlTx(vectorLane);
}

void Daemon::cancelActiveSqlTx(bool vectorLane, WireError reason) {
    auto& activeTx = activeSqlTxFor(vectorLane);
    if (!activeTx || activeTx->cancelling) return;
    activeTx->cancelling = true;
    activeTx->cancelError = reason;
    while (!activeTx->queue.empty()) {
        const SqlTxRequest queued = std::move(activeTx->queue.front());
        activeTx->queue.pop_front();
        refuse(queued.connection, queued.requestId, reason);
    }
    const std::uint64_t gen = activeTx->generation;
    sqlStoreFor(activeTx->database)->cancelLease(gen, [mailbox = m_mailbox, vectorLane, gen] {
        mailbox->post([vectorLane, gen](Daemon& self) { self.onSqlTxAborted(vectorLane, gen); });
    });
}

void Daemon::onSqlTxAborted(bool vectorLane, std::uint64_t generation) {
    auto& activeTx = activeSqlTxFor(vectorLane);
    if (!activeTx || activeTx->generation != generation) return;
    if (activeTx->current) {
        const SqlTxRequest req = std::move(*activeTx->current);
        activeTx->current.reset();
        refuse(req.connection, req.requestId,
               activeTx->cancelError.value_or(WireError::make(ErrorCode::Cancelled, "SQL transaction cancelled")));
    }
    activeTx.reset();
    runningFor(vectorLane).reset();
    schedulerFor(vectorLane).settled();
}

void Daemon::checkSqlTxTimeout() {
    const auto now = Clock::now();
    for (const bool vectorLane : {false, true}) {
        auto& activeTx = activeSqlTxFor(vectorLane);
        if (!activeTx || activeTx->cancelling) continue;
        if (m_options.sqlTxMaxDuration.count() > 0 && now >= activeTx->openedAt + m_options.sqlTxMaxDuration) {
            cancelActiveSqlTx(vectorLane, WireError::make(ErrorCode::Cancelled, "SQL transaction exceeded maximum duration"));
            continue;
        }
        if (!activeTx->starting && !activeTx->inFlight && m_options.sqlTxIdleTimeout.count() > 0 &&
            now >= activeTx->lastActivity + m_options.sqlTxIdleTimeout) {
            cancelActiveSqlTx(vectorLane, WireError::make(ErrorCode::Cancelled, "SQL transaction exceeded idle timeout"));
        }
    }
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
    if (outcome.payloadProcedure.empty()) {
        const std::string body = std::move(outcome.responsePayload);
        finishGap(std::move(outcome), std::as_bytes(std::span<const char>(body.data(), body.size())));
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
    m_readStore->submit(ReadRequest{userId, procedure, std::move(input), m_options.limits.maxPayloadBytes, {}},
                        [mailbox = m_mailbox, done = std::move(done)](ReadOutcome outcome) mutable {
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
        bool waiting = m_scheduler.cancel(conn.id, id).has_value() || m_vectorScheduler.cancel(conn.id, id).has_value();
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

bool Daemon::canStartPayload(std::uint64_t connection, bool forWrite) const {
    const auto it = m_connections.find(connection);
    if (it == m_connections.end()) return true;  // The reply will be dropped.
    const Connection& conn = *it->second;
    const std::uint64_t queued = conn.queuedBytes;
    if (queued >= m_options.limits.maxOutboundBytes) return false;
    if (m_globalHold) {
        if (queued >= m_options.globalSmallBytes) return false;
        // Under global pressure, allow one payload write or one read for a healthy (< small limit) connection.
        return forWrite || conn.readsInFlight == 0;
    }
    // Outside global hold, never let another connection's outbound backlog throttle a healthy connection (D-LOCK-1).
    if (forWrite) return true;
    // Cap a single connection's concurrent reads to 4 so one bursty reader cannot dominate all
    // read workers. Once global queued bytes reach 25% of globalCapBytes (128 MiB at the default
    // 512 MiB cap), step per-connection read concurrency down to 1 so multi-thread ReadStore
    // cannot overshoot globalCapBytes by more than one payload per unbacked connection.
    if (conn.readsInFlight >= 4) return false;
    if (m_totalQueued >= m_options.globalCapBytes / 4 && conn.readsInFlight > 0) return false;
    if (queued >= m_options.globalSmallBytes) {
        if (conn.readsInFlight > 0 || m_heavyReadsInFlight > 0) return false;
        // Once global queued bytes reach half of globalCapBytes, let in-flight reads settle before
        // starting another read for an already-backed-up connection so multi-thread ReadStore stays
        // strictly within the global cap plus one payload per unbacked connection.
        if (m_totalQueued >= m_options.globalCapBytes / 2 && m_readsInFlight > 0) return false;
    }
    return true;
}

void Daemon::pumpWrites() {
    if (!m_running) {
        if (auto job = m_scheduler.take([this](const WriteJob& candidate) {
                return !candidate.payloadOperation || canStartPayload(candidate.connection, true);
            })) {
            m_running = std::move(job);
            releaseRunning();
        }
    }
    if (!m_vectorRunning) {
        if (auto job = m_vectorScheduler.take([this](const WriteJob& candidate) {
                return !candidate.payloadOperation || canStartPayload(candidate.connection, true);
            })) {
            m_vectorRunning = std::move(job);
            startVectorWrite();
        }
    }
}

// Hands the job that holds the token to its backend, one of the C++ stores.
void Daemon::releaseRunning() {
    if (!m_running) return;
    if (m_gap && m_running->procedure == kGapProcedure) {
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        if (!m_crashAtGap.empty() && m_running->method == m_crashAtGap) ::_exit(70);
#endif
        m_gap->submit(GapRequest{m_running->connection, m_running->method, m_running->userId, Json::parse(m_running->input, nullptr, false),
                                 m_running->trusted, std::move(m_running->payload), m_running->canWriteBytes, m_running->canWriteMetadata},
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
                    if (self.m_pinnedRoots) {
                        if (answer.is_object() && answer.contains("allRegistered") && answer["allRegistered"].is_array()) {
                            std::vector<filebatch::RegisteredWorkspace> registered;
                            for (const auto& item : answer["allRegistered"]) {
                                if (item.is_object() && item.contains("id") && item["id"].is_string() &&
                                    item.contains("path") && item["path"].is_string()) {
                                    registered.push_back({item["id"].get<std::string>(),
                                                          wire::pathFromUtf8(item["path"].get<std::string>())});
                                }
                            }
                            self.m_pinnedRoots->reconcileRegistered(registered);
                        } else {
                            self.m_pinnedRoots->adopt(folders);
                        }
                    }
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
    host.enqueue = [this](WriteJob job) { return m_scheduler.enqueue(std::move(job)); };
    host.markWriteReady = [this](std::uint64_t writeSeq) { return m_scheduler.markReady(writeSeq); };
    host.cancelWrite = [this](std::uint64_t writeSeq) { return m_scheduler.remove(writeSeq).has_value(); };
    host.writeSettled = [this] {
        m_running.reset();
        m_scheduler.settled();
    };
    host.post = [mailbox = m_mailbox](std::function<void(SecretsService&)> fn) {
        mailbox->post([fn = std::move(fn)](Daemon& self) {
            if (self.m_secrets) fn(*self.m_secrets);
        });
    };
    host.log = [this](std::string_view level, std::string_view text) { m_log.line(level, text, true); };
    m_secrets = std::make_unique<SecretsService>(std::move(store), std::move(host), hostConfiguredSecretKeys());
    m_capabilities.emplace_back(wire::capability::kSecrets);
    m_capabilities.emplace_back(wire::capability::kSecretsIfAbsent);
}

void Daemon::startWrite() {
    if (!m_running) return;
    if (m_secrets && m_running->method.starts_with("secrets.")) {
        // The C++ store's write thread runs it while the job holds the token (D12).
        m_secrets->startWrite(*m_running);
        return;
    }
    if (m_running->procedure == kPersonalProcedure) {
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        RowWriteRequest request{std::string(genericstore::kEnsurePersonal), m_running->userId, "{}", m_options.limits.maxPayloadBytes,
                                m_running->writerInstance, {}};
        m_genericWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onPersonalDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kLiveSnapshotProcedure) {
        RowWriteRequest request{std::string(genericstore::kLiveSnapshotSerialized), m_running->userId, m_running->input,
                                m_options.limits.maxPayloadBytes, m_running->writerInstance, {}};
        m_genericWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onRowWriteDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kFlushDirtyJsonProcedure) {
        RowWriteRequest request{std::string(genericstore::kFlushDirtyJson), m_running->userId, m_running->input,
                                m_options.limits.maxPayloadBytes, m_running->writerInstance, {}};
        m_genericWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onRowWriteDone(std::move(outcome)); });
        });
        return;
    }
    if (m_running->procedure == kGenericWriteProcedure) {
        // The worker posts the outcome to this thread. The job keeps the token until then (D12).
        RowWriteRequest request{m_running->method, m_running->userId, m_running->input, m_options.limits.maxPayloadBytes,
                                m_running->writerInstance, m_running->payload};
        m_genericWrites->submit(std::move(request), [mailbox = m_mailbox](RowWriteOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onRowWriteDone(std::move(outcome)); });
        });
        return;
    }
    if (m_sql && m_running->procedure == kSqlExecProcedure) {
        Json params = Json::parse(m_running->input, nullptr, false);
        m_sql->execStandalone(std::move(params), m_options.limits.maxPayloadBytes, [mailbox = m_mailbox](SqlOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSqlStandaloneDone(false, std::move(outcome)); });
        });
        return;
    }
    if (m_sql && m_running->procedure == kMutationsWriteProcedure) {
        Json params = Json::parse(m_running->input, nullptr, false);
        m_sql->mutationsStandalone(m_running->method, std::move(params), [mailbox = m_mailbox](SqlOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSqlStandaloneDone(false, std::move(outcome)); });
        });
        return;
    }
    if (m_sql && m_running->procedure == kSqlBatchProcedure) {
        Json params = Json::parse(m_running->input, nullptr, false);
        m_sql->batch(std::move(params), std::move(m_running->files), m_running->userId, m_options.limits.maxPayloadBytes,
                     [mailbox = m_mailbox](SqlOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSqlStandaloneDone(false, std::move(outcome)); });
        });
        return;
    }
    if (m_sql && m_running->procedure == kSqlTxBeginProcedure) {
        const std::uint64_t gen = ++m_sqlTxGen;
        ActiveSqlTx tx;
        tx.connectionId = m_running->connection;
        tx.txId = transport::randomHex32();
        tx.generation = gen;
        tx.database = "main";
        tx.openedAt = Clock::now();
        tx.lastActivity = tx.openedAt;
        tx.starting = true;
        tx.inFlight = true;
        m_activeSqlTx = std::move(tx);
        m_sql->beginTx(gen, [mailbox = m_mailbox, gen](SqlOutcome outcome) {
            mailbox->post([gen, outcome = std::move(outcome)](Daemon& self) mutable {
                self.onSqlTxBeginDone(false, gen, std::move(outcome));
            });
        });
        return;
    }
    // Every method has one backend (Q24). A job with no store is a fault of the dispatch.
    const WriteJob job = std::move(*m_running);
    m_running.reset();
    refuse(job.connection, job.requestId, WireError::make(ErrorCode::Internal, job.method + " has no backend"));
    m_scheduler.settled();
}

void Daemon::startVectorWrite() {
    if (!m_vectorRunning) return;
    if (m_vectorSql && m_vectorRunning->procedure == kSqlExecProcedure) {
        Json params = Json::parse(m_vectorRunning->input, nullptr, false);
        m_vectorSql->execStandalone(std::move(params), m_options.limits.maxPayloadBytes, [mailbox = m_mailbox](SqlOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSqlStandaloneDone(true, std::move(outcome)); });
        });
        return;
    }
    if (m_vectorSql && m_vectorRunning->procedure == kSqlBatchProcedure) {
        Json params = Json::parse(m_vectorRunning->input, nullptr, false);
        m_vectorSql->batch(std::move(params), {}, m_vectorRunning->userId, m_options.limits.maxPayloadBytes,
                           [mailbox = m_mailbox](SqlOutcome outcome) {
            mailbox->post([outcome = std::move(outcome)](Daemon& self) mutable { self.onSqlStandaloneDone(true, std::move(outcome)); });
        });
        return;
    }
    if (m_vectorSql && m_vectorRunning->procedure == kSqlTxBeginProcedure) {
        const std::uint64_t gen = ++m_sqlTxGen;
        ActiveSqlTx tx;
        tx.connectionId = m_vectorRunning->connection;
        tx.txId = transport::randomHex32();
        tx.generation = gen;
        tx.database = "vectors";
        tx.openedAt = Clock::now();
        tx.lastActivity = tx.openedAt;
        tx.starting = true;
        tx.inFlight = true;
        m_vectorActiveSqlTx = std::move(tx);
        m_vectorSql->beginTx(gen, [mailbox = m_mailbox, gen](SqlOutcome outcome) {
            mailbox->post([gen, outcome = std::move(outcome)](Daemon& self) mutable {
                self.onSqlTxBeginDone(true, gen, std::move(outcome));
            });
        });
        return;
    }
    const WriteJob job = std::move(*m_vectorRunning);
    m_vectorRunning.reset();
    refuse(job.connection, job.requestId, WireError::make(ErrorCode::Internal, job.method + " has no vector backend"));
    m_vectorScheduler.settled();
}

// The generic write store's worker ended the write (`rows.write`, `rows.put`,
// `rows.patch`, `rows.batch`, `documents.*` live ops, or internal dirty flush).
// The response is queued before the events of the write.
void Daemon::onRowWriteDone(RowWriteOutcome outcome) {
    if (!m_running) return;
    WriteJob job = std::move(*m_running);
    m_running.reset();
    if (job.procedure == kFlushDirtyJsonProcedure) {
        const Json parsed = Json::parse(job.input, nullptr, false);
        const std::string kind = store::stringOf(parsed, "kind");
        const std::string id = store::stringOf(parsed, "id");
        const std::uint64_t flushedGen = parsed.value("generation", std::uint64_t{0});
        const auto it = m_dirtyJsonDocs.find({kind, id});
        if (!outcome.fileFailure.empty()) {
            m_log.line("warn", "debounced dirty row flush " + job.key + ": " + outcome.fileFailure);
            if (it != m_dirtyJsonDocs.end()) {
                it->second.inFlight = false;
                if (it->second.generation == flushedGen) {
                    ++it->second.attempts;
                    constexpr std::uint32_t kMaxFlushAttempts = 12;
                    if (it->second.attempts < kMaxFlushAttempts) {
                        const std::uint32_t shift = std::min<std::uint32_t>(it->second.attempts, 6U);
                        const auto delay = std::min(std::chrono::milliseconds(30000),
                                                    std::chrono::milliseconds(500LL << shift));
                        it->second.due = Clock::now() + delay;
                    } else {
                        // Stop active retry loop; row stays dirty in SQLite for next edit or drain flush.
                        m_dirtyJsonDocs.erase(it);
                    }
                }
            }
        } else if (it != m_dirtyJsonDocs.end()) {
            it->second.inFlight = false;
            if (it->second.generation == flushedGen) {
                m_dirtyJsonDocs.erase(it);
            }
        }
        m_scheduler.settled();
        return;
    }
    if (outcome.error) {
        refuse(job.connection, job.requestId, std::move(*outcome.error));
    } else {
        if (!outcome.fileFailure.empty()) m_log.line("warn", job.method + " " + job.key + ": the project file: " + outcome.fileFailure);
        Json result = outcome.result.empty() ? Json::object() : Json::parse(outcome.result, nullptr, false);
        respond(job.connection, job.requestId, std::move(result), bytesOf(outcome.payload));
        if (!outcome.replayed) {
            for (auto& event : outcome.events) {
                if (job.method == "rows.write" || documentlive::servesWrite(job.method)) {
                    if (event.ownerId.empty()) event.ownerId = job.userId;
                }
                if (event.writerInstance.empty()) event.writerInstance = job.writerInstance;
                publish(event);
            }
            if (outcome.dirtyJsonDoc && !m_draining) {
                auto& pending = m_dirtyJsonDocs[*outcome.dirtyJsonDoc];
                pending.userId = job.userId;
                pending.due = Clock::now() + std::chrono::milliseconds(500);
                ++pending.generation;
                pending.attempts = 0;
            }
        }
        if (outcome.flushedJsonDoc) {
            m_dirtyJsonDocs.erase(*outcome.flushedJsonDoc);
        }
        if (m_triggers && !outcome.replayed) m_triggers->notify();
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
            Json readInput = Json::parse(job.input, nullptr, false);
            if (!readInput.is_object()) readInput = Json::object();
            const bool isGenericProjectList =
                !readInput.contains("query") &&
                (readInput.contains("where") || readInput.contains("order") || readInput.contains("columns") ||
                 readInput.contains("limit") || readInput.contains("cursor"));
            read.procedure = isGenericProjectList ? std::string(rowgeneric::kListProcedure)
                                                  : std::string(rowPrefix("project")) + ".list";
            read.userId = job.userId;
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

void Daemon::pumpReads() {
    const std::size_t maxReads = m_readStore ? m_readStore->concurrency() : 1;
    const auto inflightOf = [this](std::uint64_t connId) -> std::size_t {
        const auto it = m_connections.find(connId);
        return it == m_connections.end() ? 0 : it->second->readsInFlight;
    };
    while (m_readsInFlight < maxReads && !m_reads.empty()) {
        auto best = m_reads.end();
        std::size_t bestInflight = 0;
        for (auto it = m_reads.begin(); it != m_reads.end(); ++it) {
            if (!canStartPayload(it->connection, false)) continue;
            const std::size_t curInflight = inflightOf(it->connection);
            if (best == m_reads.end() || it->priority < best->priority ||
                (it->priority == best->priority &&
                 (curInflight < bestInflight || (curInflight == bestInflight && it->seq < best->seq)))) {
                best = it;
                bestInflight = curInflight;
            }
        }
        if (best == m_reads.end()) return;
        ReadJob job = std::move(*best);
        m_reads.erase(best);
        ++m_readsInFlight;
        if (const auto connIt = m_connections.find(job.connection); connIt != m_connections.end()) {
            ++connIt->second->readsInFlight;
            if (connIt->second->queuedBytes >= m_options.globalSmallBytes) {
                job.heavy = true;
                ++m_heavyReadsInFlight;
            }
        }
        const std::string userId = job.userId;
        const std::string procedure = job.procedure;
        std::string input = std::move(job.input);
        const std::string kind = job.kind;
        ReadStore* targetReads = (job.database == "vectors" && m_vectorReadStore) ? m_vectorReadStore.get() : m_readStore.get();
        targetReads->submit(ReadRequest{userId, procedure, std::move(input), m_options.limits.maxPayloadBytes, kind},
                            [mailbox = m_mailbox, job = std::move(job)](ReadOutcome outcome) mutable {
                                mailbox->post([job = std::move(job), outcome = std::move(outcome)](Daemon& self) mutable {
                                    if (self.m_readsInFlight > 0) --self.m_readsInFlight;
                                    if (job.heavy && self.m_heavyReadsInFlight > 0) --self.m_heavyReadsInFlight;
                                    if (const auto connIt = self.m_connections.find(job.connection);
                                        connIt != self.m_connections.end() && connIt->second->readsInFlight > 0) {
                                        --connIt->second->readsInFlight;
                                    }
                                    self.onReadDone(std::move(job), std::move(outcome.error), std::move(outcome.body),
                                                    std::move(outcome.contentType), std::move(outcome.resultJson));
                                });
                            });
    }
}

void Daemon::onReadDone(ReadJob job, std::optional<WireError> error, std::string text, std::string contentType, std::string resultJson) {
    if (error) {
        refuse(job.connection, job.requestId, std::move(*error));
        return;
    }
    const auto body = std::as_bytes(std::span<const char>(text));
    if (job.method == "documents.getSnapshot" || job.method == "documents.getDeltasSince") {
        respond(job.connection, job.requestId, Json::object(), body);
        return;
    }
    if (job.method == "documents.uiHint") {
        respond(job.connection, job.requestId, Json::object());
        const Json meta = resultJson.empty() ? Json() : Json::parse(resultJson, nullptr, false);
        if (meta.is_object()) {
            wire::ChangeEvent ev;
            ev.kind = stringOf(meta, "kind");
            ev.id = stringOf(meta, "id");
            if (const std::string proj = stringOf(meta, "projectId"); !proj.empty()) ev.projectId = proj;
            ev.change = wire::Change::UiHint;
            const std::string inst = stringOf(meta, "editingInstance");
            ev.writerInstance = inst.empty() ? job.writerInstance : inst;
            ev.ownerId = job.userId;
            ev.uiHint = {{"hintType", stringOf(meta, "hintType")},
                         {"payload", meta.contains("payload") && meta["payload"].is_object() ? meta["payload"] : Json::object()}};
            publish(ev);
        }
        return;
    }
    if (job.method == "sql.query") {
        Json result = resultJson.empty() ? Json{{"columns", Json::array()}} : Json::parse(resultJson, nullptr, false);
        respond(job.connection, job.requestId, std::move(result), body);
        return;
    }
    if (job.method == "mutations.find") {
        Json result = resultJson.empty() ? Json{{"found", false}} : Json::parse(resultJson, nullptr, false);
        respond(job.connection, job.requestId, std::move(result), body);
        return;
    }
    Json result{{"cursor", wire::toJson(job.cursor)}};
    if (!contentType.empty()) {
        result["content_type"] = std::move(contentType);
    }
    if (job.method == "documents.load") {
        Json workerMeta = resultJson.empty() ? Json() : Json::parse(resultJson, nullptr, false);
        if (workerMeta.is_object() && workerMeta.contains("revision")) {
            result["revision"] = std::move(workerMeta["revision"]);
        } else {
            result["revision"] = revisionOf(Json::parse(textOf(body), nullptr, false));
        }
    } else if (job.method == "rows.list") {
        Json workerMeta = resultJson.empty() ? Json() : Json::parse(resultJson, nullptr, false);
        if (workerMeta.is_object() && workerMeta.contains("hasMore") && workerMeta.contains("nextCursor")) {
            result["hasMore"] = std::move(workerMeta["hasMore"]);
            result["nextCursor"] = std::move(workerMeta["nextCursor"]);
        } else {
            const std::string next = nextCursorOf(job.kind, Json::parse(textOf(body), nullptr, false));
            result["hasMore"] = !next.empty();
            result["nextCursor"] = next;
        }
    }
    respond(job.connection, job.requestId, std::move(result), body);
}

// ---- lifecycle -------------------------------------------------------------

Json Daemon::status() const {
    Json connections = Json::array();
    const auto now = Clock::now();
    const std::int64_t schedPid = m_triggers ? m_triggers->schedulerPid() : 0;
    for (const auto& [id, conn] : m_connections) {
        if (conn->hello.app.name == "nodetool-scheduler") {
            continue;
        }
        connections.push_back({{"session", id},
                               {"app", conn->hello.app.name.empty() ? conn->hello.app.id : conn->hello.app.name},
                               {"pid", conn->pid},
                               {"sinceMs", std::chrono::duration_cast<std::chrono::milliseconds>(now - conn->since).count()},
                               {"subscriptions", m_feed.subscriptionsOf(id)},
                               {"queuedBytes", conn->queuedBytes},
                               {"inboundBufferedBytes", conn->decoderBufferedBytes},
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
            {"inboundBufferedBytes", m_totalInboundBuffered},
            {"afterCommitFailures", m_afterCommitFailures},
            {"afterCommit", std::move(afterCommit)},
            {"connections", std::move(connections)},
            {"subscriptions", m_feed.subscriptions()},
            {"writesWaiting", m_scheduler.waiting() + m_vectorScheduler.waiting()},
            {"writeRunning", m_running.has_value()},
            {"readsWaiting", m_reads.size()},
            {"foldersReads", m_foldersReads},
            {"foldersReadMs", m_foldersMs},
            {"triggersActive", m_triggers && m_triggers->hasActiveWork()},
            {"schedulerPid", schedPid},
            {"vectorsAvailable", vectorsAvailable()},
            {"draining", m_draining}};
}

// Steps 1 to 3 of the exit (6.3).
void Daemon::beginDrain(const std::string& reason) {
    if (m_draining) return;
    m_draining = true;
    m_drainReason = reason;
    m_drainStarted = Clock::now();
    m_log.line("info", "draining: " + reason, true);
    // 1. Close the listener. A client in the backlog sees EOF before welcome.
    m_listener.reset();
    transport::removeEndpoint(m_endpoint);
    if (auto marked = m_lock->rewriteRecord({m_instanceId, std::string(wire::kDaemonLockAppName), m_endpoint.fileName, true}); !marked) {
        m_log.line("warn", "cannot mark the holder record as draining: " + marked.error().message);
    }
    // 2. Delete daemon.json.
    removeDaemonRecord(m_endpoint.dbDir);
    // 3. Stop the schedulers. They accept no write, and the waiting ones are refused.
    m_dirtyJsonDocs.clear();
    const WireError shutting = WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", reason}});
    for (const auto& job : m_scheduler.stop()) {
        if (job.connection != 0) refuse(job.connection, job.requestId, shutting);
    }
    for (const auto& job : m_vectorScheduler.stop()) refuse(job.connection, job.requestId, shutting);
    for (const auto& job : std::exchange(m_reads, {})) refuse(job.connection, job.requestId, shutting);
    if (m_activeSqlTx && !m_activeSqlTx->cancelling) cancelActiveSqlTx(false, shutting);
    if (m_vectorActiveSqlTx && !m_vectorActiveSqlTx->cancelling) cancelActiveSqlTx(true, shutting);
    if (m_triggers) m_triggers->beginDrain();
    if (m_secrets) m_secrets->beginDrain(shutting);
}

int Daemon::run() {
    if (m_triggers) m_triggers->startInitial();
    std::vector<transport::PollItem> fds;
    std::vector<std::uint64_t> ids;
    bool writeSettled = true;
    while (true) {
        if (m_draining) {
            // 4. Wait until the job that holds each write token has settled, with no cancel request.
            // A read in flight ends too, so its client gets the answer before goodbye.
            writeSettled = !m_running && !m_activeSqlTx && !m_vectorRunning && !m_vectorActiveSqlTx;
            const bool secretRead = m_secrets && m_secrets->busy();
            if ((writeSettled && m_readsInFlight == 0 && !secretRead) || Clock::now() - m_drainStarted > m_options.writeWait) break;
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
        for (const auto* activeTx : {m_activeSqlTx ? &*m_activeSqlTx : nullptr,
                                     m_vectorActiveSqlTx ? &*m_vectorActiveSqlTx : nullptr}) {
            if (activeTx == nullptr || activeTx->cancelling) continue;
            const auto now = Clock::now();
            auto deadline = m_options.sqlTxMaxDuration.count() > 0 ? activeTx->openedAt + m_options.sqlTxMaxDuration
                                                                   : now + std::chrono::milliseconds(waitMs);
            if (!activeTx->starting && !activeTx->inFlight && m_options.sqlTxIdleTimeout.count() > 0) {
                deadline = std::min(deadline, activeTx->lastActivity + m_options.sqlTxIdleTimeout);
            }
            const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
            waitMs = static_cast<int>(std::clamp<long long>(left, 0, waitMs));
        }
        if (!m_draining && !m_dirtyJsonDocs.empty()) {
            const auto now = Clock::now();
            for (const auto& [_, entry] : m_dirtyJsonDocs) {
                if (entry.inFlight) continue;
                const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(entry.due - now).count();
                waitMs = static_cast<int>(std::clamp<long long>(left, 0, waitMs));
            }
        }
        if (m_draining) waitMs = std::min(waitMs, 50);
        const int ready = transport::pollStreams(fds, waitMs);
        if (ready < 0) {
            m_log.line("error", "poll failed");
            beginDrain("poll_failed");
            continue;
        }

        for (auto& fn : m_mailbox->take()) fn(*this);
        checkSqlTxTimeout();
        if (ready > 0) {
            if (transport::pollHas(fds[1].revents, transport::kPollIn)) acceptClients();
            for (std::size_t i = 0; i < ids.size(); ++i) {
                const auto it = m_connections.find(ids[i]);
                if (it == m_connections.end()) continue;
                const short events = fds[i + 2].revents;
                if (transport::pollHas(events, transport::kPollOut)) it->second->needsFlush = true;
                if (transport::pollHas(events, transport::kPollIn)) readConnection(*it->second);
                else if (transport::pollHas(events, transport::kPollHup) || transport::pollHas(events, transport::kPollErr) ||
                         transport::pollHas(events, transport::kPollInvalid)) {
                    it->second->closing = true;
                }
            }
        }
        if (!m_draining) {
            enqueueDueDirtyFlushes();
            pumpWrites();
            pumpReads();
        }
        const auto now = Clock::now();
        for (const auto& [id, conn] : m_connections) {
            if (conn->closing) continue;
            if (conn->needsFlush && !conn->out.empty()) flush(*conn);
            // A connection that accepts no byte for stallTimeout with data queued is closed (4.7).
            if (!conn->out.empty() && now - conn->lastProgress > m_options.stallTimeout) {
                m_log.line("warn", "session " + std::to_string(id) + " stalled and was closed");
                conn->closing = true;
            } else if (conn->decoderBufferedBytes > 0 && now - conn->lastInboundProgress > m_options.stallTimeout) {
                m_log.line("warn", "session " + std::to_string(id) + " stalled inbound partial frame and was closed");
                conn->closing = true;
            }
        }
        reap();
        m_log.flushIfDue(now);
        // A start of a payload operation can become possible when a queue drained or a connection left.
        if (!m_draining) {
            enqueueDueDirtyFlushes();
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

// Steps 5 to 9 of the exit (6.3, 6.5).
int Daemon::finish(bool writeSettled) {
    // 5. Close every non-retiring connection: goodbye, bounded flush using pollStreams
    // (hard 500 ms cap not reset by trickle progress, D-LOCK-3), then half-close
    // (SHUT_WR) and brief incoming drain (up to 50 ms or peer EOF, D-LOCK-4) so active
    // clients receive Goodbye cleanly instead of BrokenPipeError/ECONNRESET.
    // Retiring connections (section 6.5 upgrade handoff) stay open until after step 6 +
    // lock release so EOF signals the upgrading successor that writer.lock is free.
    const wire::Goodbye bye =
        m_drainReason == "upgrade"
            ? wire::Goodbye{std::string("upgrade"), std::nullopt,
                            m_successorVersion.empty() ? std::nullopt : std::optional<std::string>(m_successorVersion)}
            : wire::Goodbye{m_drainReason, WireError::make(ErrorCode::ShuttingDown, "the daemon is shutting down", {{"reason", m_drainReason}})};
    std::set<std::uint64_t> halfClosed;
    std::set<std::uint64_t> drained;
    std::map<std::uint64_t, std::size_t> drainedBytes;
    std::map<std::uint64_t, std::uint64_t> flushedBytes;
    constexpr std::size_t kMaxDrainDiscardBytes = std::size_t{256} * 1024U;
    std::array<std::byte, 4096> drainBuf{};

    const auto flushTracked = [&](std::uint64_t id, Connection& conn) {
        const std::uint64_t before = conn.queuedBytes;
        flush(conn);
        if (before > conn.queuedBytes) flushedBytes[id] += before - conn.queuedBytes;
    };
    const auto tryHalfClose = [&](std::uint64_t id, Connection& conn) {
        if (m_retiringConnections.contains(id) || conn.closing || !conn.fd.valid() || !conn.out.empty()) return;
        if (halfClosed.insert(id).second) {
            transport::shutdownWrite(conn.fd.get());
        }
    };
    const auto drainIncoming = [&](std::uint64_t id, Connection& conn) {
        if (!conn.fd.valid() || drained.contains(id)) return;
        while (true) {
            const std::ptrdiff_t n = transport::recvSome(conn.fd.get(), drainBuf);
            if (n == transport::kIoWouldBlock) return;
            if (n <= 0) {
                drained.insert(id);
                return;
            }
            drainedBytes[id] += static_cast<std::size_t>(n);
            if (drainedBytes[id] >= kMaxDrainDiscardBytes) {
                drained.insert(id);
                return;
            }
        }
    };

    for (const auto& [id, conn] : m_connections) {
        if (m_retiringConnections.contains(id)) continue;
        if (!conn->closing) queue(*conn, wire::FrameType::Goodbye, wire::toJson(bye));
    }
    for (const auto& [id, conn] : m_connections) {
        if (conn->closing || !conn->fd.valid()) continue;
        if (!conn->out.empty()) flushTracked(id, *conn);
        tryHalfClose(id, *conn);
    }

    // D-LOCK-3: wait up to 500 ms grace for every connection using pollStreams(). Past 500 ms,
    // only continue flushing connections actively draining at >= 256 KiB/s (with recent progress
    // < 500 ms), bounded by a hard 8 s ceiling. Trickle/stalled readers stop at 500 ms instead
    // of hanging shutdown for 10 s, while healthy active readers finish draining large queues.
    const auto finishStart = Clock::now();
    const auto flushGrace = finishStart + std::chrono::milliseconds(500);
    const auto flushHardDeadline = finishStart + std::chrono::milliseconds(8000);
    std::vector<transport::PollItem> pollItems;
    std::vector<std::uint64_t> pollIds;
    while (true) {
        const auto now = Clock::now();
        if (now >= flushHardDeadline) break;
        const auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(now - finishStart).count();
        pollItems.clear();
        pollIds.clear();
        bool anyFlushing = false;
        for (const auto& [id, conn] : m_connections) {
            if (conn->closing || !conn->fd.valid()) continue;
            if (!conn->out.empty()) {
                if (now >= flushGrace) {
                    const std::uint64_t minBytes = static_cast<std::uint64_t>(std::max<long long>(elapsedMs, 1)) * 256ULL;
                    if (now - conn->lastProgress >= std::chrono::milliseconds(500) || flushedBytes[id] < minBytes) {
                        continue;
                    }
                }
                anyFlushing = true;
                pollItems.push_back({conn->fd.get(), transport::kPollOut, 0});
                pollIds.push_back(id);
            } else if (halfClosed.contains(id) && !drained.contains(id)) {
                pollItems.push_back({conn->fd.get(), transport::kPollIn, 0});
                pollIds.push_back(id);
            }
        }
        if (!anyFlushing) break;
        const auto nextLimit = now < flushGrace ? flushGrace : flushHardDeadline;
        const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(nextLimit - now).count();
        if (leftMs <= 0) continue;
        const int sliceMs = static_cast<int>(std::clamp<long long>(leftMs, 1, 50));
        const int ready = transport::pollStreams(pollItems, sliceMs);
        if (ready < 0) break;
        if (ready == 0) continue;
        for (std::size_t i = 0; i < pollIds.size(); ++i) {
            const auto it = m_connections.find(pollIds[i]);
            if (it == m_connections.end()) continue;
            Connection& conn = *it->second;
            const short rev = pollItems[i].revents;
            if (transport::pollHas(rev, transport::kPollOut) && !conn.out.empty()) {
                flushTracked(pollIds[i], conn);
                tryHalfClose(pollIds[i], conn);
            }
            if (halfClosed.contains(pollIds[i]) && !drained.contains(pollIds[i]) &&
                (transport::pollHas(rev, transport::kPollIn) || transport::pollHas(rev, transport::kPollHup) ||
                 transport::pollHas(rev, transport::kPollErr))) {
                drainIncoming(pollIds[i], conn);
            }
        }
    }

    const auto drainDeadline = Clock::now() + std::chrono::milliseconds(50);
    while (Clock::now() < drainDeadline) {
        pollItems.clear();
        pollIds.clear();
        for (const std::uint64_t id : halfClosed) {
            if (drained.contains(id)) continue;
            const auto it = m_connections.find(id);
            if (it == m_connections.end() || it->second->closing || !it->second->fd.valid()) continue;
            drainIncoming(id, *it->second);
            if (!drained.contains(id)) {
                pollItems.push_back({it->second->fd.get(), transport::kPollIn, 0});
                pollIds.push_back(id);
            }
        }
        if (pollItems.empty()) break;
        const auto leftMs = std::chrono::duration_cast<std::chrono::milliseconds>(drainDeadline - Clock::now()).count();
        if (leftMs <= 0) break;
        const int sliceMs = static_cast<int>(std::clamp<long long>(leftMs, 1, 20));
        const int ready = transport::pollStreams(pollItems, sliceMs);
        if (ready < 0) break;
        if (ready == 0) continue;
        for (std::size_t i = 0; i < pollIds.size(); ++i) {
            const auto it = m_connections.find(pollIds[i]);
            if (it == m_connections.end()) continue;
            const short rev = pollItems[i].revents;
            if (transport::pollHas(rev, transport::kPollIn) || transport::pollHas(rev, transport::kPollHup) ||
                transport::pollHas(rev, transport::kPollErr)) {
                drainIncoming(pollIds[i], *it->second);
            }
        }
    }

    std::vector<transport::Fd> retiringFds;
    for (auto& [id, conn] : m_connections) {
        if (m_retiringConnections.contains(id) && !conn->closing && conn->fd.valid()) {
            retiringFds.push_back(std::move(conn->fd));
        }
    }
    m_connections.clear();
    if (!writeSettled) {
        // 8. The write did not settle in time: no checkpoint. The OS frees the
        // lock with the process, and SQLite replays the WAL on the next open.
        m_log.line("error", "a write did not settle before the exit deadline");
        m_log.flush();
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
    if (m_readStore && m_readStore->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the read store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_readStore.reset();
    // Flush any pending 500 ms debounced dirty JSON rows (`file_path IS NOT NULL AND file_hash IS NULL`)
    // synchronously under FolderLock BEFORE shutting down GenericWriteStore (D2 §4, Testing Decisions §6).
    if (m_genericWrites) {
        {
            std::string rootErr;
            if (store::Db rootDb = store::openDb(m_endpoint.database, true, &rootErr)) {
                std::vector<fs::path> folders;
                std::vector<filebatch::RegisteredWorkspace> registered;
                savesql::Statement q(rootDb.get(), "SELECT id, path FROM nodetool_workspaces WHERE path IS NOT NULL AND path != ''");
                while (q.row()) {
                    const auto row = q.all();
                    const std::string id = savesql::textOf(row, "id");
                    const std::string p = savesql::textOf(row, "path");
                    if (!p.empty()) {
                        folders.push_back(wire::pathFromUtf8(p));
                        if (!id.empty()) registered.push_back({id, wire::pathFromUtf8(p)});
                    }
                }
                if (m_pinnedRoots) m_pinnedRoots->reconcileRegistered(registered);
                if (m_roots) (void)m_roots->replace(std::move(folders));
            }
        }
        std::vector<std::string> flushWarnings;
        if (!m_genericWrites->flushAllDirtyJsonRows(Clock::now() + std::chrono::seconds(10), &flushWarnings)) {
            m_log.line("warn", "drain dirty JSON row flush timed out");
        }
        for (const auto& w : flushWarnings) {
            m_log.line("warn", "drain dirty JSON row flush: " + w);
        }
    }
    if (m_genericWrites && m_genericWrites->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the generic write store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_genericWrites.reset();
    if (m_sql && m_sql->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the SQL store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_sql.reset();
    if (m_vectorReadStore && m_vectorReadStore->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the vector read store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_vectorReadStore.reset();
    if (m_vectorSql && m_vectorSql->shutdown(Clock::now() + std::chrono::seconds(10)) != ShutdownStatus::Complete) {
        m_log.line("error", "the vector SQL store did not stop before the exit deadline");
        ::_exit(kExitDrainTimedOut);
    }
    m_vectorSql.reset();
    checkpointWal(m_endpoint.database);
    if (!m_vectorDatabase.empty()) {
        checkpointWal(m_vectorDatabase);
    }
    // 9. Release writer.lock, after every SQLite handle is closed and every worker has ended.
    m_log.line("info", "exit", true);
    m_lock->release();
    // Section 6.5: close retiring connections last, after writer.lock is free, so EOF
    // lets the upgrading client immediately acquire the lock for the successor daemon.
    retiringFds.clear();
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
        if (flag == "--python-worker-url") {
            options.pythonWorkerUrl = value;
            continue;
        }
        if (flag == "--python-worker-token") {
            options.pythonWorkerToken = value;
            continue;
        }
        if (flag == "--python-worker-cmd") {
            options.pythonWorkerCmd = value;
            continue;
        }
        if (flag == "--scheduler") {
            options.schedulerPath = wire::pathFromUtf8(value);
            continue;
        }
        if (flag == "--descriptors") {
            options.descriptorsPath = wire::pathFromUtf8(value);
            continue;
        }
        if (flag == "--vector-db") {
            options.vectorDatabase = wire::pathFromUtf8(value);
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
        else if (flag == "--global-inbound-cap-bytes") options.globalInboundCapBytes = *number;
        else if (flag == "--stall-timeout-ms") options.stallTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--write-wait-ms") options.writeWait = std::chrono::milliseconds(*number);
        else if (flag == "--migrate-timeout-ms") options.migrateTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--trigger-sweep-ms") options.triggerSweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*number, 50));
        else if (flag == "--sql-tx-idle-ms") options.sqlTxIdleTimeout = std::chrono::milliseconds(*number);
        else if (flag == "--sql-tx-max-ms") options.sqlTxMaxDuration = std::chrono::milliseconds(*number);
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
    // Fail immediately on permanent errors such as Errc::Invalid (symlink/ELOOP, D-PERF-4).
    const auto unreadable = [&acquired] {
        if (!acquired) return acquired.error().code == Errc::Busy;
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

    // 2b. Load runtime table descriptors and expected migrations (T1).
    const fs::path descriptorsPath = DescriptorRegistry::findDescriptorsFile(options.descriptorsPath);
    if (descriptorsPath.empty()) {
        log.line("error", "descriptors.json was not found in the modules directory");
        lock->release();
        return failed("descriptors.json was not found in the modules directory");
    }
    auto loadedDescriptors = DescriptorRegistry::loadFromFile(descriptorsPath);
    if (!loadedDescriptors) {
        log.line("error", "invalid descriptors.json: " + loadedDescriptors.error().message);
        lock->release();
        return failed("invalid descriptors.json: " + loadedDescriptors.error().message);
    }
    auto descriptors = std::make_shared<const DescriptorRegistry>(std::move(loadedDescriptors).value());

    // 3. Check the schema under the lock (D10). Behind: nodetool-migrate runs the
    // migration as a child while this process keeps the lock, then the check
    // runs again (8). No SQLite connection is open here: checkSchema closed its
    // own, and the backends start in step 5. Nothing else migrates the
    // database (Q24).
    SchemaReport schema = checkSchema(endpoint.value().database, descriptors->migrations());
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
        schema = checkSchema(endpoint.value().database, descriptors->migrations());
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

    // 4. Recover any uncommitted or half-cleaned file batch journals before serving clients (section 3.5).
    auto fileHooks = std::make_shared<filebatch::Hooks>();
    const auto recovery = filebatch::recoverAll(endpoint.value().database, endpoint.value().dbDir, fileHooks);
    for (const auto& conflict : recovery.conflicts) {
        log.line("warn", "file batch recovery conflict: " + conflict);
    }
    if (recovery.fatalError) {
        log.line("error", "file batch recovery failed: " + *recovery.fatalError);
        sendLaunchResult(statusFd, {{"result", "failed"}, {"message", *recovery.fatalError}});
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

    // The C++ store of the asset/project-folder gap operations. Its open runs the import recovery of 4.8, before any client connects.
    auto gap = GapStore::open({endpoint.value().database, instanceId});
    if (!gap) {
        secrets.value().reset();
        stopStore();
        return failed(gap.error().message);
    }

    // The C++ read store (Q25 / T13), scaled to clamp(hardware_concurrency()/2, 4, 8) with a shared queue (D-PERF-3).
    auto nativeReads = ReadStore::open(endpoint.value().database, ReadStore::defaultConcurrency(), descriptors);
    if (!nativeReads) {
        secrets.value().reset();
        gap.value().reset();
        stopStore();
        return failed(nativeReads.error().message);
    }

    // N29: under test hooks, register a per-daemon VFS wrapper to observe real SQLite WAL xSync calls.
    // Declared before GenericWriteStore and SqlStore so it outlives every connection opened against it.
    const char* writeVfsName = nullptr;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    filebatch::SyncTraceVfs syncTraceVfs("nt_sync_trace_" + instanceId, fileHooks);
    writeVfsName = syncTraceVfs.name();
#endif
    auto pinnedRoots = std::make_shared<filebatch::PinnedRoots>();
    {
        // N3: pre-seed pinned workspace root identities and FolderRoots at daemon startup so any
        // replacement/redirection of a registered workspace directory is detected and startup
        // dirty JSON row recovery can publish files under FolderLock.
        std::string seedErr;
        if (store::Db seedDb = store::openDb(endpoint.value().database, true, &seedErr)) {
            std::vector<filebatch::RegisteredWorkspace> initialRegistered;
            std::vector<fs::path> initialFolders;
            savesql::Statement q(seedDb.get(), "SELECT id, path FROM nodetool_workspaces WHERE path IS NOT NULL AND path != ''");
            while (q.row()) {
                const auto row = q.all();
                const std::string id = savesql::textOf(row, "id");
                const std::string p = savesql::textOf(row, "path");
                if (!id.empty() && !p.empty()) {
                    const fs::path folderPath = wire::pathFromUtf8(p);
                    initialRegistered.push_back({id, folderPath});
                    initialFolders.push_back(folderPath);
                }
            }
            pinnedRoots->reconcileRegistered(initialRegistered);
            (void)roots->replace(std::move(initialFolders));
        }
    }
    filebatch::StagedRegistry stagedRegistry = gap.value()->stagedRegistry();
    stagedRegistry.rootIdentity = [pinnedRoots](const fs::path& folder) {
        return pinnedRoots->lookup(folder);
    };

    // Startup recovery: repair any dirty column-backed JSON rows (`file_path IS NOT NULL AND file_hash IS NULL`)
    // left behind by a crash before the 500 ms debounced folder flush completed (D2 §4, Testing Decisions §6).
    {
        std::vector<std::string> dirtyWarnings;
        const std::size_t repaired = documentlive::recoverDirtyJsonRowsOnStartup(
            endpoint.value().database, *roots, stagedRegistry, fileHooks, &dirtyWarnings);
        if (repaired > 0) {
            log.line("info", "startup recovered " + std::to_string(repaired) + " dirty JSON project file(s)");
        }
        for (const auto& w : dirtyWarnings) {
            log.line("warn", "startup dirty JSON row recovery: " + w);
        }
    }

    // The shared generic write worker (`rows.write`, `rows.generic.v1`, `kEnsurePersonal`; T2/T3/T13).
    auto genericWrites = GenericWriteStore::open(endpoint.value().database, descriptors, roots, stagedRegistry, fileHooks, writeVfsName);
    if (!genericWrites) {
        nativeReads.value().reset();
        secrets.value().reset();
        gap.value().reset();
        stopStore();
        return failed(genericWrites.error().message);
    }

    // Guarded SQL escape hatch write store (sql.v1, T8 + T3 file commits).
    auto sqlStore = SqlStore::open(endpoint.value().database, roots, stagedRegistry, fileHooks, writeVfsName);
    if (!sqlStore) {
        genericWrites.value().reset();
        nativeReads.value().reset();
        secrets.value().reset();
        gap.value().reset();
        stopStore();
        return failed(sqlStore.error().message);
    }

    // Optional local vector database (sql.vectors.v1, Q6):
    // Precedence matches getDefaultVectorstoreDbPath(): --vector-db -> VECTORSTORE_DB_PATH -> <dataDir>/vectorstore.db.
    fs::path vectorDbPath = options.vectorDatabase;
    if (vectorDbPath.empty()) {
        // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read before worker threads
        if (const char* envVec = std::getenv("VECTORSTORE_DB_PATH"); envVec != nullptr && envVec[0] != '\0') {
            vectorDbPath = wire::pathFromUtf8(envVec);
        } else {
            vectorDbPath = endpoint.value().dbDir / "vectorstore.db";
        }
    }
    std::unique_ptr<SqlStore> vectorSqlStore;
    std::unique_ptr<ReadStore> vectorReadStore;
    {
        std::error_code vecDirEc;
        if (!vectorDbPath.parent_path().empty()) {
            fs::create_directories(vectorDbPath.parent_path(), vecDirEc);
        }
        if (vecDirEc) {
            log.line("warn", "vector database directory unavailable (" + wire::pathUtf8(vectorDbPath) + "): " + vecDirEc.message());
            vectorDbPath.clear();
        } else {
            auto openedVecSql = SqlStore::open(vectorDbPath, nullptr, {}, nullptr, nullptr, true, true);
            if (!openedVecSql) {
                log.line("warn", "vector SQL store unavailable: " + openedVecSql.error().message);
                vectorDbPath.clear();
            } else {
                auto openedVecReads = ReadStore::open(vectorDbPath, std::min<std::size_t>(ReadStore::defaultConcurrency(), 4U), nullptr, true);
                if (!openedVecReads) {
                    log.line("warn", "vector read store unavailable: " + openedVecReads.error().message);
                    (void)openedVecSql.value()->shutdown(Clock::now() + std::chrono::seconds(5));
                    vectorDbPath.clear();
                } else {
                    std::error_code canonEc;
                    const fs::path canonVec = fs::weakly_canonical(vectorDbPath, canonEc);
                    if (!canonEc && !canonVec.empty()) vectorDbPath = canonVec;
                    vectorSqlStore = std::move(openedVecSql).value();
                    vectorReadStore = std::move(openedVecReads).value();
                }
            }
        }
    }

    // Supervised standalone nodetool-scheduler (triggers.v1, T7).
    // Advertise triggers.v1 only when triggers are enabled and nodetool-scheduler can be launched.
    // NOLINTNEXTLINE(concurrency-mt-unsafe): startup-only env read
    const char* envDisableTriggers = std::getenv("NODETOOL_DISABLE_TRIGGERS");
    const bool triggersDisabled = options.disableTriggers ||
                                  (envDisableTriggers != nullptr && std::string_view(envDisableTriggers) == "1");
    std::unique_ptr<SchedulerSupervisor> triggerService;
    if (!triggersDisabled) {
        SchedulerSupervisor::Options schedOpts;
        schedOpts.database = endpoint.value().database;
        schedOpts.schedulerPath = options.schedulerPath;
        schedOpts.graphRunner = options.graphRunner;
        schedOpts.pythonWorkerUrl = options.pythonWorkerUrl;
        schedOpts.pythonWorkerToken = options.pythonWorkerToken;
        schedOpts.pythonWorkerCmd = options.pythonWorkerCmd;
        schedOpts.sweepInterval = options.triggerSweepInterval;
        schedOpts.backgroundSweeps = true;
        auto created = SchedulerSupervisor::create(std::move(schedOpts));
        if (created) {
            triggerService = std::move(created).value();
        } else {
            log.line("warn", created.error().message);
        }
    }

    // 6 and 7. Remove a leftover socket file and listen ONLY after all stores are open (D-PERF-5).
    auto listener = transport::listenEndpoint(endpoint.value());
    if (!listener) {
        triggerService.reset();
        vectorReadStore.reset();
        vectorSqlStore.reset();
        sqlStore.value().reset();
        genericWrites.value().reset();
        nativeReads.value().reset();
        gap.value().reset();
        secrets.value().reset();
        stopStore();
        return failed(listener.error().message);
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
    log.line("info", "serving " + wire::pathUtf8(endpoint.value().database) + " at " + wire::pathUtf8(endpoint.value().socket) + " as " + instanceId, true);
    sendLaunchResult(statusFd, {{"result", "serving"}, {"instanceId", instanceId}, {"pid", record.pid}});

    // W3P6-6: route live file-batch rollback/commit conflicts to the IO-thread daemon log sink.
    if (fileHooks) {
        std::weak_ptr<Mailbox> weakMailbox = mailbox;
        fileHooks->setOnWarn([weakMailbox](std::string msg) {
            if (auto box = weakMailbox.lock()) {
                box->post([msg = std::move(msg)](Daemon& self) { self.logFileBatchWarn(msg); });
            }
        });
    }
    Parts parts{std::move(options), std::move(endpoint).value(), instanceId, schema.newestKnown, std::move(lock),
                std::move(roots), std::move(mailbox), std::move(listener).value()};
    parts.gap = std::move(gap).value();
    parts.reads = std::move(nativeReads).value();
    parts.genericWrites = std::move(genericWrites).value();
    parts.secrets = std::move(secrets).value();
    if (triggerService) parts.triggers = std::move(triggerService);
    parts.descriptors = std::move(descriptors);
    parts.sql = std::move(sqlStore).value();
    if (vectorSqlStore && vectorReadStore) {
        parts.vectorDatabase = std::move(vectorDbPath);
        parts.vectorSql = std::move(vectorSqlStore);
        parts.vectorReads = std::move(vectorReadStore);
    }
    parts.fileHooks = std::move(fileHooks);
    parts.pinnedRoots = std::move(pinnedRoots);
    // 9. The idle timer starts with the loop.
    Daemon daemon(std::move(parts), log);
    const int rc = daemon.run();
    return rc;
}

} // namespace nodetool::daemon::server
