#include <nodetool/rows/local.h>

#include "generated/reads_module.h"
#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <optional>
#include <random>
#include <thread>

namespace nodetool::rows::local {

namespace {

using Clock = std::chrono::steady_clock;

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

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

std::string quote(std::string_view text) {
    std::string out = "\"";
    for (const char c : text) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += c;
        } else if (static_cast<unsigned char>(c) < 0x20U) {
            static constexpr char hex[] = "0123456789abcdef";
            const unsigned int byte = static_cast<unsigned char>(c);
            out += "\\u00";
            out += hex[(byte >> 4U) & 0xfU];
            out += hex[byte & 0xfU];
        } else {
            out += c;
        }
    }
    return out + "\"";
}

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

template<class T> Op<T> notGranted(std::string_view grant) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(Error{Errc::NotGranted, "the Rows grants do not allow this read", std::string(grant)});
    return op;
}

template<class K> bool granted(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

// Delivers `op` to `out`, mapped by `map` on the completing thread. A stop of `out` cancels `op`.
template<class A, class B, class F> void link(Op<A> op, Completion<B> out, F map) {
    using Callback = std::stop_callback<std::function<void()>>;
    auto holder = std::make_shared<std::unique_ptr<Callback>>();
    auto inner = std::move(op).forward([out, holder, map = std::move(map)](Result<A> value) mutable {
        map(std::move(value), out);
    });
    *holder = std::make_unique<Callback>(out.stopToken(), std::function<void()>([inner] {
        if (auto state = inner.lock()) state->cancel(false);
    }));
}

} // namespace

// Thread-safe: mutex guards every field except options, which is immutable after open.
struct ReadLane::State {
    struct Job {
        std::string procedure;
        std::string input;
        Completion<Bytes> completion;
    };

    ReadOptions options;
    std::mutex mutex;
    std::condition_variable changed;
    std::array<std::deque<Job>, 3> queues;  // by Priority
    std::vector<Completion<ReadStats>> waitingStart;
    std::optional<Result<ReadStats>> startResult;
    std::shared_ptr<gr::ModuleCancel> canceller;  // set once loaded
    std::thread thread;
    bool stopping = false;
    bool finished = false;

    void run();
    void runJob(gr::ModuleRuntime& runtime, Job job);

    void settleStart(Result<ReadStats> result) {
        std::vector<Completion<ReadStats>> waiting;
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
    const auto id = runtime.start(job.procedure, {options.userId, {}}, std::move(job.input), {}, onEnd);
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
                      ? gr::ModuleRuntime::Loaded(gr::ModuleLoadError{gr::ModuleLoadErrc::LoadFailed, "Rows is shutting down"})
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
        ReadStats stats{std::chrono::duration<double, std::milli>(Clock::now() - started).count(), runtime->heapBytes()};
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
            changed.wait(lock, [this] {
                return stopping || std::any_of(queues.begin(), queues.end(), [](auto& q) { return !q.empty(); });
            });
            if (stopping) break;
            auto& queue = *std::find_if(queues.begin(), queues.end(), [](auto& q) { return !q.empty(); });
            job = std::move(queue.front());
            queue.pop_front();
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
    for (auto& queue : left) {
        for (auto& job : queue) job.completion.complete(Error{Errc::Cancelled, "Rows is shutting down", {}});
    }
    runtime.reset();
    {
        std::lock_guard lock(mutex);
        finished = true;
    }
    changed.notify_all();
}

ReadLane::ReadLane(std::shared_ptr<State> state) : m_state(std::move(state)) {}

std::unique_ptr<ReadLane> ReadLane::open(ReadOptions options) {
    auto state = std::make_shared<State>();
    state->options = std::move(options);
    {
        std::lock_guard lock(state->mutex);
        state->thread = std::thread([state] { gr::runOnModuleStack([&state] { state->run(); }); });
    }
    return std::make_unique<ReadLane>(std::move(state));
}

ReadLane::~ReadLane() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<Bytes> ReadLane::call(std::string procedure, std::string input, Priority priority) {
    Completion<Bytes> completion;
    auto op = completion.operation();
    if (!modules::reads::hasProcedure(procedure)) {
        completion.complete(Error{Errc::Unsupported, "the reads module has no procedure " + procedure, {}});
        return op;
    }
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            completion.complete(Error{Errc::Cancelled, "Rows is shutting down", {}});
            return op;
        }
        m_state->queues[static_cast<std::size_t>(priority)].push_back(
            {std::move(procedure), std::move(input), completion});
    }
    m_state->changed.notify_all();
    return op;
}

Op<ReadStats> ReadLane::started() {
    Completion<ReadStats> completion;
    auto op = completion.operation();
    std::optional<Result<ReadStats>> ready;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->startResult) ready = m_state->startResult;
        else m_state->waitingStart.push_back(completion);
    }
    if (ready) completion.complete(std::move(*ready));
    return op;
}

ShutdownStatus ReadLane::shutdown(Clock::time_point deadline) {
    std::thread toJoin;
    bool ended = false;
    {
        std::unique_lock lock(m_state->mutex);
        m_state->stopping = true;
        if (m_state->canceller) m_state->canceller->shutdown();
        m_state->changed.notify_all();
        ended = m_state->changed.wait_until(lock, deadline, [this] { return m_state->finished; });
        if (ended && m_state->thread.joinable()) {
            toJoin = std::move(m_state->thread);
        } else if (!ended && m_state->thread.joinable()) {
            m_state->thread.detach();
        }
    }
    if (toJoin.joinable()) toJoin.join();
    return ended ? ShutdownStatus::Complete : ShutdownStatus::TimedOut;
}

Result<std::unique_ptr<LocalRows>> LocalRows::open(LocalOptions options, RowGrants grants) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Rows needs RowGrants::ownerId", "ownerId"};
    }
    std::error_code error;
    if (!std::filesystem::is_regular_file(options.database, error)) {
        return Error{Errc::NotFound, "no NodeTool database at " + options.database.string(), "database"};
    }
    auto lane = ReadLane::open({std::move(options.readBytecode), std::move(options.readManifest),
                                std::move(options.database), grants.ownerId, options.readHeapBytes});
    return std::make_unique<LocalRows>(std::move(lane), std::move(grants), newInstanceId());
}

LocalRows::LocalRows(std::unique_ptr<ReadLane> lane, RowGrants grants, std::string instanceId)
    : m_grants(std::move(grants)), m_instanceId(std::move(instanceId)), m_lane(std::move(lane)) {}

LocalRows::~LocalRows() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<ReadStats> LocalRows::started() { return m_lane->started(); }

Op<Bytes> LocalRows::get(Kind kind, std::string_view id, Priority priority) {
    {
        std::lock_guard lock(m_grantsMutex);
        if (!granted(m_grants.readRows, kind)) return notGranted<Bytes>("readRows");
    }
    return m_lane->call(std::string(kindProcedurePrefix(kind)) + ".get", "{\"id\":" + quote(id) + "}", priority);
}

Op<Bytes> LocalRows::getMany(Kind kind, std::span<const std::string> ids, Priority priority) {
    {
        std::lock_guard lock(m_grantsMutex);
        if (!granted(m_grants.readRows, kind)) return notGranted<Bytes>("readRows");
    }
    std::string input = "{\"ids\":[";
    for (std::size_t i = 0; i < ids.size(); ++i) input += (i ? "," : "") + quote(ids[i]);
    return m_lane->call(std::string(kindProcedurePrefix(kind)) + ".getMany", input + "]}", priority);
}

Op<Bytes> LocalRows::list(Kind kind, std::string query, Priority priority) {
    {
        std::lock_guard lock(m_grantsMutex);
        if (!granted(m_grants.readRows, kind)) return notGranted<Bytes>("readRows");
    }
    return m_lane->call(std::string(kindProcedurePrefix(kind)) + ".list",
                        "{\"query\":" + (query.empty() ? "{}" : query) + "}", priority);
}

Op<RowPage> LocalRows::listPage(Kind kind, ListOptions options, Priority priority) {
    {
        std::lock_guard lock(m_grantsMutex);
        if (!granted(m_grants.readRows, kind)) return notGranted<RowPage>("readRows");
    }
    Completion<RowPage> out;
    auto op = out.operation();
    const auto cursorKey = listNextCursorKey(kind);
    link(list(kind, serializeListOptions(kind, options), priority), out,
         [cursorKey](Result<Bytes> reply, Completion<RowPage> done) {
             if (!reply) {
                 done.complete(reply.error());
                 return;
             }
             std::string nextCursor;
             const auto parsed = nlohmann::json::parse(textOf(reply.value()), nullptr, false);
             if (parsed.is_object()) {
                 if (!cursorKey.empty()) {
                     const auto it = parsed.find(cursorKey);
                     if (it != parsed.end() && it->is_string()) {
                         nextCursor = it->get<std::string>();
                     }
                 }
                 if (nextCursor.empty() && parsed.contains("next_cursor") && parsed["next_cursor"].is_string()) {
                     nextCursor = parsed["next_cursor"].get<std::string>();
                 } else if (nextCursor.empty() && parsed.contains("nextCursor") && parsed["nextCursor"].is_string()) {
                     nextCursor = parsed["nextCursor"].get<std::string>();
                 }
             }
             const bool hasMore = !nextCursor.empty();
             done.complete(RowPage{std::move(reply).value(), std::move(nextCursor), hasMore});
         });
    return op;
}

Op<Bytes> LocalRows::loadDocument(DocumentKind kind, std::string_view id, Priority priority) {
    {
        std::lock_guard lock(m_grantsMutex);
        if (!granted(m_grants.readDocuments, kind)) return notGranted<Bytes>("readDocuments");
    }
    return modules::reads::documentsLoad(
        *m_lane, "{\"kind\":" + quote(documentKindName(kind)) + ",\"id\":" + quote(id) + "}", priority);
}

RowGrants LocalRows::grants() const {
    std::lock_guard lock(m_grantsMutex);
    return m_grants;
}

void LocalRows::setProject(std::string projectId) {
    std::lock_guard lock(m_grantsMutex);
    m_grants.projectId = std::move(projectId);
}

ShutdownStatus LocalRows::shutdown(Clock::time_point deadline) { return m_lane->shutdown(deadline); }

} // namespace nodetool::rows::local
