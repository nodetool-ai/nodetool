#include <nodetool/datastore/datastore.h>

#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <fstream>
#include <initializer_list>
#include <iterator>
#include <mutex>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::datastore {

namespace {

using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

std::string pathToUtf8(const std::filesystem::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

std::filesystem::path canonicalDatabasePath(const std::filesystem::path& database) {
    if (database.empty()) return {};
    std::error_code ec;
    auto canonical = std::filesystem::weakly_canonical(database, ec);
    if (!ec && !canonical.empty()) return canonical;
    ec.clear();
    auto abs = std::filesystem::absolute(database, ec);
    if (!ec && !abs.empty()) return abs.lexically_normal();
    return database.lexically_normal();
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char kHex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(kHex[random() & 0xfU]);
    return id;
}

std::optional<std::string> readFileText(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    return std::string(std::istreambuf_iterator<char>(in), {});
}

Errc errcOf(std::string_view code) {
    if (code == "Cancelled") return Errc::Cancelled;
    if (code == "Invalid") return Errc::Invalid;
    if (code == "NotFound") return Errc::NotFound;
    if (code == "NotGranted") return Errc::NotGranted;
    if (code == "Conflict") return Errc::Conflict;
    if (code == "Unauthorized") return Errc::Unauthorized;
    if (code == "Unsupported") return Errc::Unsupported;
    return Errc::Internal;
}

bool containsAsciiCaseInsensitive(std::string_view haystack, std::string_view needle) noexcept {
    if (needle.empty() || haystack.size() < needle.size()) {
        return false;
    }
    for (std::size_t i = 0; i + needle.size() <= haystack.size(); ++i) {
        bool match = true;
        for (std::size_t j = 0; j < needle.size(); ++j) {
            const auto a = static_cast<unsigned char>(haystack[i + j]);
            const auto b = static_cast<unsigned char>(needle[j]);
            const auto la = (a >= 'A' && a <= 'Z') ? static_cast<unsigned char>(a - 'A' + 'a') : a;
            const auto lb = (b >= 'A' && b <= 'Z') ? static_cast<unsigned char>(b - 'A' + 'a') : b;
            if (la != lb) {
                match = false;
                break;
            }
        }
        if (match) {
            return true;
        }
    }
    return false;
}

bool isWriteRuntimePoisonError(Errc code, std::string_view message) noexcept {
    return code == Errc::Cancelled || containsAsciiCaseInsensitive(message, "interrupt");
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) {
        std::memcpy(out.data(), text.data(), text.size());
    }
    return Bytes(std::move(out));
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

std::optional<std::unordered_set<std::string>> parseManifestProcedures(std::string_view manifestJson) {
    if (manifestJson.empty()) return std::nullopt;
    try {
        const auto parsed = gr::ModuleManifest::parse(manifestJson);
        std::unordered_set<std::string> names;
        names.reserve(parsed.procedures.size());
        for (const auto& proc : parsed.procedures) {
            names.insert(proc.name);
        }
        return names;
    } catch (...) {
        return std::nullopt;
    }
}

// Thread-safe stop callback functor invoked on whichever thread requests stop on `out`.
// Does not touch `this` after `inner.lock()`, so synchronous destruction of StopGuards
// during `cancel(false)` cannot access freed storage.
struct CancelTaskState {
    std::weak_ptr<nodetool::detail::TaskState> inner;
    void operator()() const {
        if (auto state = inner.lock()) state->cancel(false);
    }
};

// Thread-safe stop callback functor invoked on whichever thread requests stop on `externalStop`.
// Copies `out` to a stack local before calling cancel() because cancel() synchronously triggers
// `opStop` -> `inner->cancel(false)` -> forward lambda drop -> destruction of StopGuards and `*this`.
struct CancelWithOuter {
    Completion<Bytes> out;
    void operator()() const {
        const Completion<Bytes> target = out;
        target.cancel();
    }
};

Op<Bytes> attachExternalStop(Op<Bytes> innerOp, std::stop_token externalStop) {
    if (!externalStop.stop_possible()) return innerOp;
    if (externalStop.stop_requested()) {
        return failed<Bytes>(nodetool::detail::cancelled());
    }
    // Lifetime: shared between this stack frame and `innerOp`'s forward lambda.
    // Both stop callbacks are emplaced on the calling thread before returning;
    // destruction happens when the last reference drops on completion or cancellation.
    struct StopGuards {
        std::optional<std::stop_callback<CancelTaskState>> opStop;
        std::optional<std::stop_callback<CancelWithOuter>> extStop;
    };
    Completion<Bytes> out;
    auto op = out.operation();
    // Shared between the calling frame and the forward lambda so the stop callbacks
    // outlive emplace() and destroy cleanly after completion without races.
    auto guards = std::make_shared<StopGuards>();
    auto inner = std::move(innerOp).forward([out, guards](Result<Bytes> value) mutable {
        out.complete(std::move(value));
    });
    guards->opStop.emplace(out.stopToken(), CancelTaskState{std::move(inner)});
    guards->extStop.emplace(externalStop, CancelWithOuter{out});
    return op;
}

Result<std::filesystem::path> resolveDatabasePath(const DatastoreOptions& options) {
    std::filesystem::path db = options.database;
    if (db.empty() && !options.dataDir.empty()) {
        db = options.dataDir / "nodetool.sqlite3";
    }
    if (db.empty()) {
        return Error{Errc::Invalid, "Datastore requires database or dataDir", "database"};
    }
    return db;
}

// Value type owned by the calling thread during Datastore::open / migrateDatabase.
struct LoadedBundle {
    std::vector<std::uint8_t> bytecode;
    std::string manifest;
};

std::string stringField(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it != obj.end() && it->is_string()) return it->get<std::string>();
    return {};
}

std::string firstStringField(const Json& obj, std::initializer_list<std::string_view> keys) {
    if (!obj.is_object()) return {};
    for (const auto key : keys) {
        if (auto value = stringField(obj, key); !value.empty()) return value;
    }
    if (const auto rowIt = obj.find("row"); rowIt != obj.end() && rowIt->is_object()) {
        for (const auto key : keys) {
            if (auto value = stringField(*rowIt, key); !value.empty()) return value;
        }
    }
    return {};
}

int firstIntField(const Json& obj, std::initializer_list<std::string_view> keys) {
    if (!obj.is_object()) return 0;
    for (const auto key : keys) {
        if (const auto it = obj.find(key); it != obj.end() && it->is_number_integer()) {
            return it->get<int>();
        }
    }
    if (const auto rowIt = obj.find("row"); rowIt != obj.end() && rowIt->is_object()) {
        for (const auto key : keys) {
            if (const auto it = rowIt->find(key); it != rowIt->end() && it->is_number_integer()) {
                return it->get<int>();
            }
        }
    }
    return 0;
}

std::string_view procedureKindPrefix(std::string_view procedure, std::string_view suffix) {
    if (!procedure.ends_with(suffix)) return {};
    const std::string_view prefix = procedure.substr(0, procedure.size() - suffix.size());
    if (prefix.empty() || prefix == "documents") return {};
    return prefix;
}

bool isRemoveProcedure(std::string_view procedure) noexcept {
    return procedure == "remove" || procedure == "delete" || procedure.ends_with(".remove") ||
           procedure.ends_with(".delete");
}

std::string_view normalizeLoadKind(std::string_view kind) noexcept {
    if (kind == "workflow" || kind == "script" || kind == "storyboard" || kind == "image_document" ||
        kind == "timeline") {
        return kind;
    }
    if (kind == "sketch") return "image_document";
    return {};
}

std::string lookupProjectIdBeforeRemove(gr::ModuleRuntime& runtime, const std::string& callerUser,
                                        std::string_view procedure, const std::string& requestInput) {
    const Json input = Json::parse(requestInput, nullptr, false);
    if (!input.is_object()) return {};
    std::string kind = stringField(input, "kind");
    if (kind.empty()) {
        kind = std::string(procedureKindPrefix(procedure, ".remove"));
        if (kind.empty()) kind = std::string(procedureKindPrefix(procedure, ".delete"));
    }
    const std::string_view loadKind = normalizeLoadKind(kind);
    const std::string id = stringField(input, "id");
    if (loadKind.empty() || id.empty()) return {};

    std::string foundProjectId;
    const auto onLoadEnd = [&foundProjectId](gr::ModuleEnd end) {
        if (!end.ok) return;
        const Json row = Json::parse(end.json, nullptr, false);
        foundProjectId = firstStringField(row, {"projectId", "project_id"});
    };
    const std::string loadInput = Json{{"kind", loadKind}, {"id", id}}.dump();
    const auto idCall = runtime.start("load", {callerUser, {}}, loadInput, {}, onLoadEnd);
    if (idCall != 0) {
        runtime.pump();
    }
    return foundProjectId;
}

std::vector<ChangeEvent> buildCommittedChangeEvents(std::string_view procedure, const std::string& callerUser,
                                                    const std::string& instanceId, const std::string& requestInput,
                                                    const std::string& outputJson,
                                                    const std::string& preDeleteProjectId, bool replayEvents) {
    if (procedure == "settings.setToolRule") {
        return {ChangeEvent{"setting", "tool_permissions.always_allow", {}, "updated", std::nullopt, instanceId, 0,
                            callerUser}};
    }
    if (procedure == "settings.update") {
        const Json input = Json::parse(requestInput, nullptr, false);
        if (input.is_object()) {
            if (const auto it = input.find("settings"); it != input.end() && it->is_object()) {
                std::vector<ChangeEvent> events;
                events.reserve(it->size());
                for (const auto& [key, _] : it->items()) {
                    events.push_back(ChangeEvent{"setting", key, {}, "updated", std::nullopt, instanceId, 0,
                                                 callerUser});
                }
                return events;
            }
        }
        return {ChangeEvent{"setting", {}, {}, "resync", std::nullopt, instanceId, 0, callerUser}};
    }

    const bool isSave = (procedure == "save" || procedure.ends_with(".save"));
    const bool isCreate = (procedure == "create" || procedure.ends_with(".create"));
    const bool isRemove = isRemoveProcedure(procedure);
    if (!isSave && !isCreate && !isRemove) return {};

    const Json input = Json::parse(requestInput, nullptr, false);
    const Json output = Json::parse(outputJson, nullptr, false);
    std::string writerInstance = stringField(input, "editingInstance");
    if (writerInstance.empty()) writerInstance = instanceId;

    if (isSave) {
        if (!output.is_object()) return {};
        // A replayed save has its `updated` event again for a settled call, as
        // on the server (daemon.md 7.1). A watcher that holds the revision
        // ignores the repeat. The in-process bus keeps one event per commit.
        if (!replayEvents && output.value("replayed", false)) return {};
        std::string kind = stringField(input, "kind");
        if (kind.empty()) kind = stringField(output, "kind");
        if (kind.empty()) kind = std::string(procedureKindPrefix(procedure, ".save"));
        if (kind.empty()) return {};

        std::string id = stringField(input, "id");
        if (id.empty()) id = firstStringField(output, {"id"});
        std::string projectId = firstStringField(output, {"projectId", "project_id"});
        if (kind == "project" && projectId.empty() && !id.empty()) projectId = id;
        if (projectId.empty() && kind != "setting") {
            return {ChangeEvent{std::move(kind), {}, {}, "resync", std::nullopt, std::move(writerInstance), 0,
                                callerUser}};
        }
        const std::string updatedAt = firstStringField(output, {"updatedAt", "updated_at"});
        const int schemaVersion = firstIntField(output, {"schemaVersion", "schema_version"});
        return {ChangeEvent{std::move(kind), std::move(id), std::move(projectId), "updated",
                            updatedAt.empty() ? std::nullopt : std::optional<std::string>(updatedAt),
                            std::move(writerInstance), schemaVersion, callerUser}};
    }

    if (isCreate) {
        if (!output.is_object()) return {};
        std::string kind = stringField(input, "kind");
        if (kind.empty()) kind = stringField(output, "kind");
        if (kind.empty()) kind = std::string(procedureKindPrefix(procedure, ".create"));
        if (kind.empty()) return {};

        std::string id = firstStringField(output, {"id"});
        std::string projectId = firstStringField(output, {"projectId", "project_id"});
        if (projectId.empty()) projectId = firstStringField(input, {"projectId", "project_id"});
        if (kind == "project" && projectId.empty() && !id.empty()) projectId = id;
        if (projectId.empty() && kind != "setting") {
            return {ChangeEvent{std::move(kind), {}, {}, "resync", std::nullopt, std::move(writerInstance), 0,
                                callerUser}};
        }
        const std::string updatedAt = firstStringField(output, {"updatedAt", "updated_at"});
        const int schemaVersion = firstIntField(output, {"schemaVersion", "schema_version"});
        return {ChangeEvent{std::move(kind), std::move(id), std::move(projectId), "created",
                            updatedAt.empty() ? std::nullopt : std::optional<std::string>(updatedAt),
                            std::move(writerInstance), schemaVersion, callerUser}};
    }

    // Remove / delete mutation.
    std::string kind = stringField(input, "kind");
    if (kind.empty()) kind = stringField(output, "kind");
    if (kind.empty()) kind = std::string(procedureKindPrefix(procedure, ".remove"));
    if (kind.empty()) kind = std::string(procedureKindPrefix(procedure, ".delete"));
    if (kind.empty()) return {};

    std::string id = stringField(input, "id");
    if (id.empty()) id = firstStringField(output, {"id"});
    std::string projectId = firstStringField(output, {"projectId", "project_id"});
    if (projectId.empty()) projectId = preDeleteProjectId;
    if (kind == "project" && projectId.empty() && !id.empty()) projectId = id;
    if (projectId.empty() && kind != "setting") {
        return {ChangeEvent{std::move(kind), {}, {}, "resync", std::nullopt, std::move(writerInstance), 0,
                            callerUser}};
    }
    return {ChangeEvent{std::move(kind), std::move(id), std::move(projectId), "deleted", std::nullopt,
                        std::move(writerInstance), 0, callerUser}};
}

Result<std::optional<LoadedBundle>> loadBundle(const std::vector<std::uint8_t>& inlineBytecode,
                                               const std::string& inlineManifest,
                                               const std::filesystem::path& moduleDir, const char* binName,
                                               const char* manifestName) {
    if (!inlineBytecode.empty()) {
        return std::optional<LoadedBundle>(LoadedBundle{inlineBytecode, inlineManifest});
    }
    if (moduleDir.empty()) {
        return std::optional<LoadedBundle>(std::nullopt);
    }
    const auto binPath = moduleDir / binName;
    const auto binText = readFileText(binPath);
    if (!binText) {
        return Error{Errc::NotFound, "no service module file " + pathToUtf8(binPath), binName};
    }
    const auto manifestPath = moduleDir / manifestName;
    const auto manifestText = readFileText(manifestPath);
    if (!manifestText) {
        return Error{Errc::NotFound, "no service module file " + pathToUtf8(manifestPath), manifestName};
    }
    std::vector<std::uint8_t> bytes(binText->begin(), binText->end());
    return std::optional<LoadedBundle>(LoadedBundle{std::move(bytes), *manifestText});
}

} // namespace

namespace {

Error classifySqliteSchemaError(int code, const std::string& action, const std::string& detail) {
    const int primary = static_cast<int>(static_cast<unsigned>(code) & 0xFFU);
    if (primary == SQLITE_BUSY || primary == SQLITE_LOCKED) {
        return Error{Errc::Busy, "database is busy while " + action + ": " + detail, "database", true};
    }
    if (primary == SQLITE_NOTADB || primary == SQLITE_CORRUPT) {
        return Error{Errc::Corrupt, "database is corrupt while " + action + ": " + detail, "database", false};
    }
    return Error{Errc::Internal, "failed while " + action + ": " + detail, "database", false};
}

} // namespace

Result<bool> checkLocalWriteSchema(const std::filesystem::path& database) {
    sqlite3* raw = nullptr;
    const std::string utf8Path = pathToUtf8(database);
    const int opened = sqlite3_open_v2(utf8Path.c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    if (opened != SQLITE_OK) {
        const int errCode = db ? sqlite3_extended_errcode(db.get()) : opened;
        const std::string detail = db ? sqlite3_errmsg(db.get()) : sqlite3_errstr(opened);
        return classifySqliteSchemaError(errCode, "opening database for schema check", detail);
    }
    sqlite3_busy_timeout(db.get(), 5000);

    static constexpr std::array<std::string_view, 9> kRequiredColumns = {
        "id",
        "kind",
        "document_id",
        "mutation_id",
        "result_updated_at",
        "schema_version",
        "stripped_json",
        "left_file_json",
        "created_at",
    };
    std::array<bool, kRequiredColumns.size()> found{};

    sqlite3_stmt* stmt = nullptr;
    const int prepRc = sqlite3_prepare_v2(db.get(), "PRAGMA table_info(document_mutations)", -1, &stmt, nullptr);
    if (prepRc != SQLITE_OK) {
        return classifySqliteSchemaError(sqlite3_extended_errcode(db.get()), "preparing schema check",
                                         sqlite3_errmsg(db.get()));
    }
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    int stepRc = SQLITE_OK;
    while ((stepRc = sqlite3_step(stmt)) == SQLITE_ROW) {
        const auto* rawName = sqlite3_column_text(stmt, 1);
        if (rawName == nullptr) continue;
        const std::string_view colName(
            reinterpret_cast<const char*>(rawName));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite UTF-8 text
        for (std::size_t i = 0; i < kRequiredColumns.size(); ++i) {
            if (colName == kRequiredColumns[i]) {
                found[i] = true;
                break;
            }
        }
    }
    if (stepRc != SQLITE_DONE) {
        return classifySqliteSchemaError(sqlite3_extended_errcode(db.get()), "reading schema check",
                                         sqlite3_errmsg(db.get()));
    }
    return std::ranges::all_of(found, [](bool present) { return present; });
}

bool hasLocalWriteSchema(const std::filesystem::path& database) {
    const auto checked = checkLocalWriteSchema(database);
    return checked.has_value() && checked.value();
}

// ============================================================================
// WriteLane
// ============================================================================

// Thread-safe: mutex guards every mutable field except options/knownProcedures
// (immutable after open) and holdsLock (atomic).
struct WriteLane::State {
    // Value handed off across threads via WriteLane::State::queues under mutex.
    struct Job {
        std::string procedure;
        std::string input;
        std::string userId;
        // call() completes at the guest's end, callSettled() after the work that follows it.
        std::variant<Completion<Bytes>, Completion<SettledWrite>> completion;

        bool stopRequested() const {
            return std::visit([](const auto& c) { return c.stopToken().stop_requested(); }, completion);
        }
        void fail(const Error& error) const {
            std::visit([&error](const auto& c) { c.complete(error); }, completion);
        }
    };

    WriteLaneOptions options;
    std::optional<std::unordered_set<std::string>> knownProcedures;
    // Shared across WriteLane and ReadLane worker threads so writer.lock is released
    // strictly after every SQLite handle closes; this thread drops its copy strictly
    // after runtime.reset().
    std::shared_ptr<WriterLock> writerLock;
    std::atomic<bool> holdsLock{false};
    std::mutex mutex;
    std::condition_variable changed;
    std::array<std::deque<Job>, 3> queues;            // by Priority; guarded by mutex
    std::vector<Completion<LaneStats>> waitingStart;  // guarded by mutex
    std::optional<Result<LaneStats>> startResult;     // guarded by mutex
    // Shared with shutdown() and cancel callbacks; thread-safe.
    std::shared_ptr<gr::ModuleCancel> canceller;      // guarded by mutex; set once loaded
    std::thread thread;                               // guarded by mutex
    bool stopping = false;                            // guarded by mutex
    bool finished = false;                            // guarded by mutex

    bool hasQueuedLocked() const noexcept {
        return std::any_of(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
    }

    void run();
    // Returns true if the runtime may have been interrupted mid-transaction and
    // must be discarded so SQLite rolls back any uncommitted state.
    bool runJob(gr::ModuleRuntime& runtime, Job job);

    void settleStart(Result<LaneStats> result) {
        std::vector<Completion<LaneStats>> waiting;
        {
            std::lock_guard lock(mutex);
            startResult = result;
            waiting = std::move(waitingStart);
        }
        for (auto& c : waiting) c.complete(result);
    }
};

bool WriteLane::State::runJob(gr::ModuleRuntime& runtime, Job job) {
    if (job.stopRequested()) {
        return false;
    }
    const std::string& callerUser = job.userId.empty() ? options.userId : job.userId;
    const std::string requestInput = job.input;
    std::string preDeleteProjectId;
    if (isRemoveProcedure(job.procedure) && knownProcedures && knownProcedures->contains("load")) {
        preDeleteProjectId = lookupProjectIdBeforeRemove(runtime, callerUser, job.procedure, requestInput);
    }
    if (job.stopRequested()) {
        return false;
    }
    // A settled call keeps its end and its events until the work after the
    // commit has ended. It publishes nothing (D12).
    const Completion<SettledWrite>* settledOut = std::get_if<Completion<SettledWrite>>(&job.completion);
    SettledWrite settledWrite;
    bool ended = false;
    bool discardRuntime = false;
    const auto onEnd = [this, &ended, &discardRuntime, &job, &callerUser, &requestInput, &preDeleteProjectId,
                        settledOut, &settledWrite](gr::ModuleEnd end) {
        ended = true;
        if (!end.ok && isWriteRuntimePoisonError(errcOf(end.code), end.message)) {
            discardRuntime = true;
        }
        if (settledOut != nullptr) {
            WriteEnd& out = settledWrite.end;
            out.ok = end.ok;
            if (end.ok) {
                settledWrite.events = buildCommittedChangeEvents(job.procedure, callerUser, options.instanceId,
                                                                 requestInput, end.json, preDeleteProjectId, true);
            } else {
                const auto error = Json::parse(end.json, nullptr, false);
                if (error.is_object()) {
                    out.apiCode = stringField(error, "apiCode");
                    if (const auto it = error.find("data"); it != error.end() && it->is_object()) {
                        out.dataJson = it->dump();
                    }
                }
            }
            out.json = std::move(end.json);
            out.code = std::move(end.code);
            out.message = std::move(end.message);
            return;
        }
        const auto& completion = std::get<Completion<Bytes>>(job.completion);
        if (end.ok) {
            if (auto bus = options.changeBus.lock()) {
                for (auto& event : buildCommittedChangeEvents(job.procedure, callerUser, options.instanceId,
                                                              requestInput, end.json, preDeleteProjectId, false)) {
                    bus->publish(std::move(event));
                }
            }
            completion.complete(bytesOf(end.json));
            return;
        }
        std::string subject = job.procedure;
        if (end.code == "Conflict") {
            const auto error = Json::parse(end.json, nullptr, false);
            if (error.is_object() && error.contains("data") && error["data"].is_object()) {
                subject = error["data"].value("currentUpdatedAt", subject);
            }
        }
        completion.complete(Error{errcOf(end.code), end.message, std::move(subject)});
    };
    bool reported = false;
    gr::ModuleRuntime::SettledSink onSettled;
    if (settledOut != nullptr) {
        onSettled = [&reported, &settledWrite, &requestInput](gr::ModuleSettled settled) {
            reported = true;
            settledWrite.settled = settled.settled;
            settledWrite.reports.reserve(settled.reports.size());
            // A report that names no document is about the document of the call.
            const Json input = Json::parse(requestInput, nullptr, false);
            for (auto& report : settled.reports) {
                if (report.documentId.empty()) report.documentId = stringField(input, "id");
                settledWrite.reports.push_back(
                    {std::move(report.step), std::move(report.documentId), std::move(report.message)});
            }
        };
    }
    const auto id = runtime.start(job.procedure, {callerUser, {}}, std::move(job.input), {}, onEnd, std::move(onSettled));
    if (id == 0) {
        job.fail(Error{Errc::Busy, "the write instance refused the call", {}});
        return false;
    }
    // Never interrupt an already-started write via a per-call stop_callback:
    // interrupting QuickJS mid-transaction can leave SQLite inside an open
    // transaction. Queued jobs still cancel before start(), and shutdown()
    // still cancels via canceller->shutdown().
    // pump() returns when the call has ended and the guest has settled the
    // work after its reply, so the next job never starts inside that work.
    runtime.pump();
    if (!ended) {
        discardRuntime = true;
        job.fail(Error{Errc::Internal, "the write call did not end", {}});
    } else if (settledOut != nullptr) {
        if (!reported) settledWrite.settled = false;
        if (!settledWrite.settled) {
            // The work after the commit stopped. Discard the runtime, as for a
            // call that did not end: a replay of the call repeats that work.
            discardRuntime = true;
            const Json input = Json::parse(requestInput, nullptr, false);
            settledWrite.reports.push_back(
                {"unsettled", stringField(input, "id"), "the work after the commit did not settle"});
        }
        settledOut->complete(std::move(settledWrite));
    }
    if (!discardRuntime) {
        runtime.collectIfIdle();
    }
    return discardRuntime;
}

void WriteLane::State::run() {
    setThreadRole(ThreadRole::HostLane);
    bool skipLoad = false;
    {
        // The write instance starts lazily at its first call.
        std::unique_lock lock(mutex);
        changed.wait(lock, [this] { return stopping || hasQueuedLocked(); });
        skipLoad = stopping;
    }
    gr::ModuleGrants grants;
    grants.db = gr::SqliteGrant{options.database, false};
    grants.folders = options.folders;
    grants.dynamicFolders = options.dynamicFolders;
    std::unique_ptr<gr::ModuleRuntime> runtime;
    bool runtimeDiscarded = false;
    auto loadRuntime = [&]() -> Result<LaneStats> {
        const auto started = Clock::now();
        auto loaded = gr::ModuleRuntime::load(options.bytecode, options.manifest, grants, {options.heapBytes});
        if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
            return Error{error->code == gr::ModuleLoadErrc::NeedNotGranted ? Errc::NotGranted
                         : error->code == gr::ModuleLoadErrc::LoadFailed   ? Errc::Internal
                                                                           : Errc::Unsupported,
                         error->message, "documents"};
        }
        runtime = std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
        runtime->collectIfIdle();
        LaneStats stats{std::chrono::duration<double, std::milli>(Clock::now() - started).count(),
                        runtime->heapBytes()};
        {
            std::lock_guard lock(mutex);
            canceller = runtime->canceller();
            if (stopping) {
                canceller->shutdown();
            }
        }
        return stats;
    };
    if (skipLoad) {
        settleStart(Error{Errc::Internal, "Datastore is shutting down", "documents"});
    } else {
        settleStart(loadRuntime());
    }
    if (!skipLoad) {
        for (;;) {
            Job job;
            {
                std::unique_lock lock(mutex);
                changed.wait(lock, [this] { return stopping || hasQueuedLocked(); });
                if (stopping) {
                    break;
                }
                const auto it = std::find_if(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
                if (it == queues.end()) {
                    continue;
                }
                job = std::move(it->front());
                it->pop_front();
            }
            if (!runtime && runtimeDiscarded) {
                if (job.stopRequested()) {
                    continue;
                }
                auto reloaded = loadRuntime();
                if (!reloaded) {
                    job.fail(reloaded.error());
                    continue;
                }
                runtimeDiscarded = false;
                bool nowStopping = false;
                {
                    std::lock_guard lock(mutex);
                    nowStopping = stopping;
                }
                if (nowStopping) {
                    job.fail(Error{Errc::Cancelled, "Datastore is shutting down", {}});
                    break;
                }
            }
            if (!runtime) {
                job.fail(startResult ? startResult->error()
                                     : Error{Errc::Internal, "write runtime failed to start", {}});
                continue;
            }
            if (runJob(*runtime, std::move(job))) {
                {
                    std::lock_guard lock(mutex);
                    canceller.reset();
                }
                // Closing the runtime closes SQLite and rolls back any uncommitted
                // transaction; the next non-shutdown job lazily reloads it.
                runtime.reset();
                runtimeDiscarded = true;
            }
        }
    }
    std::array<std::deque<Job>, 3> left;
    {
        std::lock_guard lock(mutex);
        left = std::move(queues);
    }
    const Error cancelled{Errc::Cancelled, "Datastore is shutting down", {}};
    for (auto& queue : left) {
        for (auto& job : queue) job.fail(cancelled);
    }
    // Close SQLite strictly before dropping our shared reference to writer.lock.
    {
        std::lock_guard lock(mutex);
        canceller.reset();
    }
    runtime.reset();
    writerLock.reset();
    holdsLock.store(false, std::memory_order_release);
    {
        std::lock_guard lock(mutex);
        finished = true;
    }
    changed.notify_all();
}

WriteLane::WriteLane(std::shared_ptr<State> state) : m_state(std::move(state)) {}

Result<std::unique_ptr<WriteLane>> WriteLane::open(WriteLaneOptions options, WriterLock lock) {
    if (!lock.isLocked()) {
        return Error{Errc::Invalid, "WriteLane requires a held WriterLock", "writer_locked"};
    }
    // Shared with WriteLane::open(std::shared_ptr<WriterLock>) to keep one lock lifecycle path.
    auto sharedLock = std::make_shared<WriterLock>(std::move(lock));
    return open(std::move(options), std::move(sharedLock));
}

Result<std::unique_ptr<WriteLane>> WriteLane::open(WriteLaneOptions options, std::shared_ptr<WriterLock> lock) {
    if (!lock || !lock->isLocked()) {
        return Error{Errc::Invalid, "WriteLane requires a held WriterLock", "writer_locked"};
    }
    if (options.database.empty()) {
        return Error{Errc::Invalid, "WriteLane requires a non-empty database path", "database"};
    }
    const auto lockDir = canonicalDatabasePath(lock->path()).parent_path();
    const auto dbDir = canonicalDatabasePath(options.database).parent_path();
    if (lockDir.empty() || dbDir.empty() || lockDir != dbDir) {
        return Error{Errc::Invalid, "WriterLock folder does not match WriteLane database folder", "writer_locked"};
    }
    auto state = std::make_shared<State>();
    state->knownProcedures = parseManifestProcedures(options.manifest);
    state->options = std::move(options);
    state->holdsLock.store(true, std::memory_order_release);
    state->writerLock = std::move(lock);
    {
        std::lock_guard guard(state->mutex);
        state->thread = std::thread([state] { gr::runOnModuleStack([&state] { state->run(); }); });
    }
    return std::make_unique<WriteLane>(std::move(state));
}

WriteLane::~WriteLane() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

namespace {

// Queues one job on the write lane, or fails `completion` when the lane has no
// such procedure or is stopping.
template<class T>
Op<T> postWrite(WriteLane::State& state, std::string procedure, std::string input, Priority priority,
                std::string userIdOverride) {
    Completion<T> completion;
    auto op = completion.operation();
    if (state.knownProcedures && !state.knownProcedures->contains(procedure)) {
        completion.complete(Error{Errc::Unsupported, "the write module has no procedure " + procedure, {}});
        return op;
    }
    bool rejected = false;
    {
        std::lock_guard lock(state.mutex);
        if (state.stopping) {
            rejected = true;
        } else {
            state.queues[static_cast<std::size_t>(priority)].push_back(
                {std::move(procedure), std::move(input), std::move(userIdOverride), completion});
        }
    }
    if (rejected) {
        completion.complete(Error{Errc::Cancelled, "Datastore is shutting down", {}});
        return op;
    }
    state.changed.notify_all();
    return op;
}

} // namespace

Op<Bytes> WriteLane::call(std::string procedure, std::string input, Priority priority, std::string userIdOverride) {
    return postWrite<Bytes>(*m_state, std::move(procedure), std::move(input), priority, std::move(userIdOverride));
}

Op<SettledWrite> WriteLane::callSettled(std::string procedure, std::string input, Priority priority,
                                        std::string userIdOverride) {
    return postWrite<SettledWrite>(*m_state, std::move(procedure), std::move(input), priority,
                                   std::move(userIdOverride));
}

Op<LaneStats> WriteLane::started() {
    Completion<LaneStats> completion;
    auto op = completion.operation();
    std::optional<Result<LaneStats>> ready;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->startResult) ready = m_state->startResult;
        else m_state->waitingStart.push_back(completion);
    }
    if (ready) completion.complete(std::move(*ready));
    return op;
}

bool WriteLane::hasProcedure(std::string_view procedure) const {
    const auto& known = m_state->knownProcedures;
    return known && known->contains(std::string(procedure));
}

bool WriteLane::holdsWriterLock() const noexcept { return m_state->holdsLock.load(std::memory_order_acquire); }

ShutdownStatus WriteLane::shutdown(Clock::time_point deadline) {
    std::thread toJoin;
    bool ended = false;
    {
        std::unique_lock lock(m_state->mutex);
        m_state->stopping = true;
        auto canceller = m_state->canceller;
        lock.unlock();
        if (canceller) canceller->shutdown();
        m_state->changed.notify_all();
        lock.lock();
        ended = m_state->changed.wait_until(lock, deadline, [this] { return m_state->finished; });
        if (ended && m_state->thread.joinable()) {
            toJoin = std::move(m_state->thread);
        } else if (!ended && m_state->thread.joinable()) {
            // The thread's lambda owns a shared_ptr<State>, so detaching keeps State alive until exit.
            m_state->thread.detach();
        }
    }
    if (toJoin.joinable()) toJoin.join();
    return ended ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
}

// ============================================================================
// ReadLane
// ============================================================================

// Thread-safe: mutex guards every mutable field except options/knownProcedures
// (immutable after open) and holdsLock (atomic).
struct ReadLane::State {
    // Value handed off across threads via ReadLane::State::queues under mutex.
    struct Job {
        std::string procedure;
        std::string input;
        std::string userId;
        Completion<Bytes> completion;
    };

    ReadLaneOptions options;
    std::optional<std::unordered_set<std::string>> knownProcedures;
    // Shared across WriteLane and ReadLane worker threads so writer.lock is released
    // strictly after every SQLite handle closes; this thread drops its copy strictly
    // after runtime.reset().
    std::shared_ptr<WriterLock> writerLock;
    std::atomic<bool> holdsLock{false};
    std::mutex mutex;
    std::condition_variable changed;
    std::array<std::deque<Job>, 3> queues;            // by Priority; guarded by mutex
    std::vector<Completion<LaneStats>> waitingStart;  // guarded by mutex
    std::optional<Result<LaneStats>> startResult;     // guarded by mutex
    // Shared with shutdown() and cancel callbacks; thread-safe.
    std::shared_ptr<gr::ModuleCancel> canceller;      // guarded by mutex; set once loaded
    std::thread thread;                               // guarded by mutex
    bool stopping = false;                            // guarded by mutex
    bool finished = false;                            // guarded by mutex

    bool hasQueuedLocked() const noexcept {
        return std::any_of(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
    }

    void run();
    void runJob(gr::ModuleRuntime& runtime, Job job);

    void settleStart(Result<LaneStats> result) {
        std::vector<Completion<LaneStats>> waiting;
        {
            std::lock_guard lock(mutex);
            startResult = result;
            waiting = std::move(waitingStart);
        }
        for (auto& c : waiting) c.complete(result);
    }
};

void ReadLane::State::runJob(gr::ModuleRuntime& runtime, Job job) {
    if (job.completion.stopToken().stop_requested()) return;
    bool ended = false;
    const auto onEnd = [&ended, &job](gr::ModuleEnd end) {
        ended = true;
        if (end.ok) {
            job.completion.complete(bytesOf(end.json));
            return;
        }
        job.completion.complete(Error{errcOf(end.code), end.message, job.procedure});
    };
    const std::string& callerUser = job.userId.empty() ? options.userId : job.userId;
    const auto id = runtime.start(job.procedure, {callerUser, {}}, std::move(job.input), {}, onEnd);
    if (id == 0) {
        job.completion.complete(Error{Errc::Busy, "the read instance refused the call", {}});
        return;
    }
    {
        std::stop_callback onCancel(job.completion.stopToken(), [c = runtime.canceller(), id] { c->cancel(id); });
        runtime.pump();
    }
    runtime.collectIfIdle();
    if (!ended) job.completion.complete(Error{Errc::Internal, "the read call did not end", {}});
}

void ReadLane::State::run() {
    setThreadRole(ThreadRole::HostLane);
    bool stoppedEarly = false;
    {
        std::lock_guard lock(mutex);
        stoppedEarly = stopping;
    }
    const auto started = Clock::now();
    gr::ModuleGrants grants;
    grants.db = gr::SqliteGrant{options.database, true};
    auto loaded = stoppedEarly
                      ? gr::ModuleRuntime::Loaded(gr::ModuleLoadError{gr::ModuleLoadErrc::LoadFailed, "Datastore is shutting down"})
                      : gr::ModuleRuntime::load(options.bytecode, options.manifest, grants, {options.heapBytes});
    std::unique_ptr<gr::ModuleRuntime> runtime;
    if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
        settleStart(Error{error->code == gr::ModuleLoadErrc::NeedNotGranted ? Errc::NotGranted
                          : error->code == gr::ModuleLoadErrc::LoadFailed   ? Errc::Internal
                                                                            : Errc::Unsupported,
                          error->message, "reads"});
    } else {
        runtime = std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
        runtime->collectIfIdle();
        LaneStats stats{std::chrono::duration<double, std::milli>(Clock::now() - started).count(), runtime->heapBytes()};
        {
            std::lock_guard lock(mutex);
            canceller = runtime->canceller();
            if (stopping) canceller->shutdown();
        }
        settleStart(stats);
    }
    for (;;) {
        Job job;
        {
            std::unique_lock lock(mutex);
            changed.wait(lock, [this] { return stopping || hasQueuedLocked(); });
            if (stopping) break;
            const auto it = std::find_if(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
            if (it == queues.end()) continue;
            job = std::move(it->front());
            it->pop_front();
        }
        if (!runtime) {
            job.completion.complete(startResult ? startResult->error()
                                                : Error{Errc::Internal, "read runtime failed to start", {}});
            continue;
        }
        runJob(*runtime, std::move(job));
    }
    std::array<std::deque<Job>, 3> left;
    {
        std::lock_guard lock(mutex);
        left = std::move(queues);
    }
    const Error cancelled{Errc::Cancelled, "Datastore is shutting down", {}};
    for (auto& queue : left) {
        for (auto& job : queue) job.completion.complete(cancelled);
    }
    // Close SQLite strictly before dropping our shared reference to writer.lock.
    runtime.reset();
    writerLock.reset();
    holdsLock.store(false, std::memory_order_release);
    {
        std::lock_guard lock(mutex);
        finished = true;
    }
    changed.notify_all();
}

ReadLane::ReadLane(std::shared_ptr<State> state) : m_state(std::move(state)) {}

std::unique_ptr<ReadLane> ReadLane::open(ReadLaneOptions options, std::shared_ptr<WriterLock> writerLock) {
    auto state = std::make_shared<State>();
    state->knownProcedures = parseManifestProcedures(options.manifest);
    state->options = std::move(options);
    state->holdsLock.store(writerLock && writerLock->isLocked(), std::memory_order_release);
    state->writerLock = std::move(writerLock);
    {
        std::lock_guard lock(state->mutex);
        state->thread = std::thread([state] { gr::runOnModuleStack([&state] { state->run(); }); });
    }
    return std::make_unique<ReadLane>(std::move(state));
}

ReadLane::~ReadLane() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<Bytes> ReadLane::call(std::string procedure, std::string input, Priority priority, std::string userIdOverride) {
    Completion<Bytes> completion;
    auto op = completion.operation();
    if (const auto& known = m_state->knownProcedures; known && !known->contains(procedure)) {
        completion.complete(Error{Errc::Unsupported, "the read module has no procedure " + procedure, {}});
        return op;
    }
    bool rejected = false;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            rejected = true;
        } else {
            m_state->queues[static_cast<std::size_t>(priority)].push_back(
                {std::move(procedure), std::move(input), std::move(userIdOverride), completion});
        }
    }
    if (rejected) {
        completion.complete(Error{Errc::Cancelled, "Datastore is shutting down", {}});
        return op;
    }
    m_state->changed.notify_all();
    return op;
}

Op<LaneStats> ReadLane::started() {
    Completion<LaneStats> completion;
    auto op = completion.operation();
    std::optional<Result<LaneStats>> ready;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->startResult) ready = m_state->startResult;
        else m_state->waitingStart.push_back(completion);
    }
    if (ready) completion.complete(std::move(*ready));
    return op;
}

bool ReadLane::hasProcedure(std::string_view procedure) const {
    const auto& known = m_state->knownProcedures;
    return known && known->contains(std::string(procedure));
}

bool ReadLane::holdsWriterLock() const noexcept { return m_state->holdsLock.load(std::memory_order_acquire); }

ShutdownStatus ReadLane::shutdown(Clock::time_point deadline) {
    std::thread toJoin;
    bool ended = false;
    {
        std::unique_lock lock(m_state->mutex);
        m_state->stopping = true;
        auto canceller = m_state->canceller;
        lock.unlock();
        if (canceller) canceller->shutdown();
        m_state->changed.notify_all();
        lock.lock();
        ended = m_state->changed.wait_until(lock, deadline, [this] { return m_state->finished; });
        if (ended && m_state->thread.joinable()) {
            toJoin = std::move(m_state->thread);
        } else if (!ended && m_state->thread.joinable()) {
            // The thread's lambda owns a shared_ptr<State>, so detaching keeps State alive until exit.
            m_state->thread.detach();
        }
    }
    if (toJoin.joinable()) toJoin.join();
    return ended ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
}

// ============================================================================
// Datastore
// ============================================================================

// Thread-safe state shared between Datastore and writeCaller() closures that may
// outlive the Datastore facade.
struct Datastore::Shared {
    Shared(std::unique_ptr<WriteLane> writeLane, Error writeErr, std::unique_ptr<ReadLane> readLane, Error readErr,
           std::shared_ptr<ChangeBus> changeBus, std::string instId, std::filesystem::path dbPath)
        : writes(std::move(writeLane)), writeRefusal(std::move(writeErr)), reads(std::move(readLane)),
          readRefusal(std::move(readErr)), changes(std::move(changeBus)), instanceId(std::move(instId)),
          databasePath(std::move(dbPath)) {}

    std::unique_ptr<WriteLane> writes;
    const Error writeRefusal;
    std::unique_ptr<ReadLane> reads;
    const Error readRefusal;
    // Shared weakly with WriteLane so commit-path publication after a timed-out shutdown
    // never accesses a destroyed ChangeBus.
    const std::shared_ptr<ChangeBus> changes;
    const std::string instanceId;
    const std::filesystem::path databasePath;

    mutable std::mutex mutex;
    bool shuttingDown = false;  // guarded by mutex
};

namespace {

// Errc::Invalid unless `lock` is held for the folder of `canonicalDb`.
Result<void> requireHeldLockFor(const std::shared_ptr<WriterLock>& lock, const std::filesystem::path& canonicalDb) {
    if (!lock || !lock->isLocked()) {
        return Error{Errc::Invalid, "the caller's WriterLock is not held", "writer_locked"};
    }
    const auto lockDir = canonicalDatabasePath(lock->path()).parent_path();
    const auto dbDir = canonicalDb.parent_path();
    if (lockDir.empty() || dbDir.empty() || lockDir != dbDir) {
        return Error{Errc::Invalid, "WriterLock folder does not match the database folder", "writer_locked"};
    }
    return {};
}

} // namespace

Result<std::shared_ptr<Datastore>> Datastore::open(DatastoreOptions options) {
    // The lock is acquired inside, before SQLite is touched.
    return open(std::move(options), nullptr);
}

Result<std::shared_ptr<Datastore>> Datastore::open(DatastoreOptions options, std::shared_ptr<WriterLock> lock) {
    const bool borrowed = lock != nullptr;
    auto resolvedDb = resolveDatabasePath(options);
    if (!resolvedDb) return resolvedDb.error();
    const std::filesystem::path dbPath = std::move(resolvedDb).value();

    std::error_code fsError;
    if (!std::filesystem::is_regular_file(dbPath, fsError)) {
        return Error{Errc::NotFound, "no NodeTool database at " + pathToUtf8(dbPath), "database"};
    }

    const std::string instanceId = options.instanceId.empty() ? newInstanceId() : std::move(options.instanceId);
    const std::filesystem::path canonicalDb = canonicalDatabasePath(dbPath);
    const std::filesystem::path lockDir = canonicalDb.parent_path();

    // Shared across WriteLane and ReadLane worker threads so writer.lock stays held
    // until every SQLite handle (including a read-only ReadLane or a detached lane) closes.
    // A read-only open takes no lock: its only SQLite handle is read-only.
    std::shared_ptr<WriterLock> sharedLock;
    if (borrowed) {
        // The caller holds the lock and keeps it: nothing is acquired or released here.
        if (auto held = requireHeldLockFor(lock, canonicalDb); !held) return held.error();
        sharedLock = std::move(lock);
    } else if (!options.readOnly) {
        // Acquire `<dbDir>/writer.lock` non-blocking BEFORE touching SQLite.
        auto acquired = WriterLock::acquire(lockDir, instanceId, options.appName);
        if (!acquired) return acquired.error();
        sharedLock = std::make_shared<WriterLock>(std::move(acquired).value());
    }

    auto writeBundle = options.readOnly
        ? Result<std::optional<LoadedBundle>>(std::optional<LoadedBundle>{})
        : loadBundle(options.writeBytecode, options.writeManifest, options.writeModuleDir, "documents.bin",
                     "documents.manifest.json");
    if (!writeBundle) return writeBundle.error();

    auto readBundle = loadBundle(options.readBytecode, options.readManifest, options.readModuleDir, "reads.bin",
                                 "reads.manifest.json");
    if (!readBundle) return readBundle.error();

    auto changeBus = std::make_shared<ChangeBus>();

    Error writeRefusal = options.readOnly
        ? Error{Errc::NotGranted, "the datastore is open read-only", "documents"}
        : Error{Errc::Unsupported, "local document writes are not configured", "documents"};
    std::unique_ptr<WriteLane> writeLane;
    if (auto& maybeWrite = writeBundle.value(); maybeWrite.has_value()) {
        auto schemaCheck = checkLocalWriteSchema(canonicalDb);
        if (!schemaCheck) {
            return schemaCheck.error();
        }
        if (!schemaCheck.value()) {
            writeRefusal = Error{Errc::SchemaMismatch, "the database has no compatible document_mutations schema",
                                 "database"};
        } else {
            auto bundle = std::move(*maybeWrite);
            WriteLaneOptions laneOpts{std::move(bundle.bytecode),        std::move(bundle.manifest),
                                      canonicalDb,                       options.userId,
                                      options.writeHeapBytes,            std::move(options.projectFolders),
                                      changeBus,                         instanceId,
                                      std::move(options.dynamicFolders)};
            auto opened = WriteLane::open(std::move(laneOpts), sharedLock);
            if (!opened) return opened.error();
            writeLane = std::move(opened).value();
        }
    }

    Error readRefusal{Errc::Unsupported, "local reads are not configured", "reads"};
    std::unique_ptr<ReadLane> readLane;
    if (auto& maybeRead = readBundle.value(); maybeRead.has_value()) {
        auto bundle = std::move(*maybeRead);
        ReadLaneOptions laneOpts{std::move(bundle.bytecode), std::move(bundle.manifest), canonicalDb, options.userId,
                                 options.readHeapBytes};
        readLane = ReadLane::open(std::move(laneOpts), sharedLock);
    }

    auto shared = std::make_shared<Shared>(std::move(writeLane), std::move(writeRefusal), std::move(readLane),
                                           std::move(readRefusal), std::move(changeBus), instanceId, canonicalDb);
    return std::make_shared<Datastore>(std::move(shared));
}

Result<std::size_t> Datastore::migrateDatabaseApplied(const DatastoreOptions& options) {
    return migrateDatabaseApplied(options, nullptr);
}

Result<std::size_t> Datastore::migrateDatabaseApplied(const DatastoreOptions& options,
                                                      std::shared_ptr<WriterLock> lock) {
    const bool borrowed = lock != nullptr;
    auto resolvedDb = resolveDatabasePath(options);
    if (!resolvedDb) return resolvedDb.error();
    const std::filesystem::path dbPath = std::move(resolvedDb).value();

    auto writeBundle = loadBundle(options.writeBytecode, options.writeManifest, options.writeModuleDir, "documents.bin",
                                  "documents.manifest.json");
    if (!writeBundle) return writeBundle.error();
    auto& maybeWrite = writeBundle.value();
    if (!maybeWrite.has_value()) {
        return Error{Errc::Invalid, "migrateDatabase needs the write module", "writeBytecode"};
    }

    std::error_code error;
    if (!dbPath.parent_path().empty()) {
        std::filesystem::create_directories(dbPath.parent_path(), error);
        if (error) return Error{Errc::Internal, "cannot make the data folder: " + error.message(), "database"};
    }

    const std::filesystem::path canonicalDb = canonicalDatabasePath(dbPath);
    const std::filesystem::path lockDir = canonicalDb.parent_path();
    if (borrowed) {
        if (auto held = requireHeldLockFor(lock, canonicalDb); !held) return held.error();
    } else {
        auto acquired = WriterLock::acquire(lockDir, "migrate", options.appName);
        if (!acquired) return acquired.error();
        // Shared with the migrate lane's worker, which holds it until SQLite is closed.
        lock = std::make_shared<WriterLock>(std::move(acquired).value());
    }

    auto bundle = std::move(*maybeWrite);
    WriteLaneOptions migrateOpts;
    migrateOpts.bytecode = std::move(bundle.bytecode);
    migrateOpts.manifest = std::move(bundle.manifest);
    migrateOpts.database = canonicalDb;
    migrateOpts.userId = "migrate";
    migrateOpts.heapBytes = options.writeHeapBytes;
    migrateOpts.folders = options.projectFolders;
    auto laneRes = WriteLane::open(std::move(migrateOpts), std::move(lock));
    if (!laneRes) return laneRes.error();
    auto lane = std::move(laneRes).value();
    auto answer = lane->call("migrate", "{}", Priority::Interactive).wait();
    const auto ended = lane->shutdown(Clock::now() + std::chrono::seconds(5));
    if (borrowed && ended != ShutdownStatus::Complete) {
        // The worker is detached and can still hold SQLite open. The caller
        // keeps the lock and must end the process without a release (6.2).
        return Error{Errc::Internal, "the migrate lane did not end", "migration_failed"};
    }
    if (!answer) return answer.error();

    try {
        const auto parsed = Json::parse(textOf(answer.value()));
        return parsed.at("applied").size();
    } catch (const Json::exception& e) {
        return Error{Errc::Internal, std::string("the migrate answer is not valid: ") + e.what(), "migrate"};
    }
}

Result<void> Datastore::migrateDatabase(const DatastoreOptions& options) {
    auto applied = migrateDatabaseApplied(options);
    if (!applied) return applied.error();
    return {};
}

Result<void> Datastore::migrateDatabase(const DatastoreOptions& options, std::shared_ptr<WriterLock> lock) {
    auto applied = migrateDatabaseApplied(options, std::move(lock));
    if (!applied) return applied.error();
    return {};
}

Datastore::Datastore(std::shared_ptr<Shared> shared) : m_shared(std::move(shared)) {}

Datastore::~Datastore() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<Bytes> Datastore::callWrite(std::string procedure, Bytes paramsJson, Priority priority, std::stop_token stop) {
    return callWriteAs({}, std::move(procedure), textOf(paramsJson), priority, std::move(stop));
}

Op<Bytes> Datastore::callWrite(std::string procedure, std::string paramsJson, Priority priority, std::stop_token stop) {
    return callWriteAs({}, std::move(procedure), std::move(paramsJson), priority, std::move(stop));
}

Op<Bytes> Datastore::callWriteAs(std::string userId, std::string procedure, std::string paramsJson, Priority priority,
                                 std::stop_token stop) {
    if (stop.stop_requested()) {
        return failed<Bytes>(nodetool::detail::cancelled());
    }
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<Bytes>(Error{Errc::Cancelled, "Datastore is shutting down", {}});
        }
    }
    if (!m_shared->writes) return failed<Bytes>(m_shared->writeRefusal);
    return attachExternalStop(
        m_shared->writes->call(std::move(procedure), std::move(paramsJson), priority, std::move(userId)),
        std::move(stop));
}

Op<SettledWrite> Datastore::callWriteSettledAs(std::string userId, std::string procedure, std::string paramsJson,
                                               Priority priority) {
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<SettledWrite>(Error{Errc::Cancelled, "Datastore is shutting down", {}});
        }
    }
    if (!m_shared->writes) return failed<SettledWrite>(m_shared->writeRefusal);
    return m_shared->writes->callSettled(std::move(procedure), std::move(paramsJson), priority, std::move(userId));
}

Op<Bytes> Datastore::callRead(std::string procedure, Bytes paramsJson, Priority priority, std::stop_token stop) {
    return callReadAs({}, std::move(procedure), textOf(paramsJson), priority, std::move(stop));
}

Op<Bytes> Datastore::callRead(std::string procedure, std::string paramsJson, Priority priority, std::stop_token stop) {
    return callReadAs({}, std::move(procedure), std::move(paramsJson), priority, std::move(stop));
}

Op<Bytes> Datastore::callReadAs(std::string userId, std::string procedure, std::string paramsJson, Priority priority,
                                std::stop_token stop) {
    if (stop.stop_requested()) {
        return failed<Bytes>(nodetool::detail::cancelled());
    }
    {
        std::lock_guard lock(m_shared->mutex);
        if (m_shared->shuttingDown) {
            return failed<Bytes>(Error{Errc::Cancelled, "Datastore is shutting down", {}});
        }
    }
    if (!m_shared->reads) return failed<Bytes>(m_shared->readRefusal);
    return attachExternalStop(
        m_shared->reads->call(std::move(procedure), std::move(paramsJson), priority, std::move(userId)),
        std::move(stop));
}

std::function<Op<Bytes>(std::string, std::string, Priority)> Datastore::writeCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, Priority priority) {
        {
            std::lock_guard lock(shared->mutex);
            if (shared->shuttingDown) {
                return failed<Bytes>(Error{Errc::Cancelled, "Datastore is shutting down", {}});
            }
        }
        if (!shared->writes) return failed<Bytes>(shared->writeRefusal);
        return shared->writes->call(std::move(procedure), std::move(input), priority);
    };
}

Op<LaneStats> Datastore::writeStarted() {
    if (!m_shared->writes) return failed<LaneStats>(m_shared->writeRefusal);
    return m_shared->writes->started();
}

Op<LaneStats> Datastore::readStarted() {
    if (!m_shared->reads) return failed<LaneStats>(m_shared->readRefusal);
    return m_shared->reads->started();
}

bool Datastore::hasWriteProcedure(std::string_view procedure) const {
    return m_shared->writes && m_shared->writes->hasProcedure(procedure);
}

bool Datastore::hasReadProcedure(std::string_view procedure) const {
    return m_shared->reads && m_shared->reads->hasProcedure(procedure);
}

ChangeBus& Datastore::changes() noexcept { return *m_shared->changes; }
const ChangeBus& Datastore::changes() const noexcept { return *m_shared->changes; }

std::string_view Datastore::instanceId() const noexcept { return m_shared->instanceId; }
const std::filesystem::path& Datastore::databasePath() const noexcept { return m_shared->databasePath; }
bool Datastore::holdsWriterLock() const noexcept {
    return (m_shared->writes && m_shared->writes->holdsWriterLock()) ||
           (m_shared->reads && m_shared->reads->holdsWriterLock());
}

ShutdownStatus Datastore::shutdown(Clock::time_point deadline) {
    {
        std::lock_guard lock(m_shared->mutex);
        m_shared->shuttingDown = true;
    }
    // Shut down ReadLane first, then WriteLane (closing SQLite strictly before releasing writer.lock).
    const auto readStatus = m_shared->reads ? m_shared->reads->shutdown(deadline) : ShutdownStatus::Complete;
    const auto writeStatus = m_shared->writes ? m_shared->writes->shutdown(deadline) : ShutdownStatus::Complete;
    return readStatus == ShutdownStatus::Complete ? writeStatus : readStatus;
}

} // namespace nodetool::datastore
