#include "nodetool/host/local/reads.h"

#include "generated/documents_module.h"
#include "generated/reads_module.h"
#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cstring>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <optional>
#include <thread>

namespace nodetool::host::local {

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

std::string quote(std::string_view text) {
    std::string out = "\"";
    for (char c : text) {
        if (c == '"' || c == '\\') { out += '\\'; out += c; }
        else if (static_cast<unsigned char>(c) < 0x20) {
            static const char* hex = "0123456789abcdef";
            out += "\\u00";
            out += hex[(c >> 4) & 0xf];
            out += hex[c & 0xf];
        } else out += c;
    }
    return out + "\"";
}

std::string_view prefixOf(Kind kind) {
    switch (kind) {
    case Kind::Asset: return "assets";
    case Kind::Workflow: return "workflows";
    case Kind::Job: return "jobs";
    case Kind::Thread: return "threads";
    case Kind::Message: return "messages";
    case Kind::Script: return "scripts";
    case Kind::Storyboard: return "storyboards";
    case Kind::ImageDocument: return "imageDocuments";
    case Kind::Timeline: return "timelines";
    case Kind::Project: return "projects";
    case Kind::Entity:
    case Kind::Setting: return {};
    }
    return {};
}

std::string_view documentKindName(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "image_document";
    case DocumentKind::Timeline: return "timeline";
    }
    return {};
}

} // namespace

// Thread-safe: mutex guards every field but options, which the lane thread
// reads after open and nobody writes.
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
    // The call is answered at its end, inside pump(). A save ends at its
    // commit, and pump() returns after the work the guest runs after it.
    bool ended = false;
    const auto onEnd = [&ended, &job](gr::ModuleEnd end) {
        ended = true;
        if (end.ok) {
            job.completion.complete(bytesOf(end.json));
            return;
        }
        // A conflict names the revision stored now (Documents::save).
        std::string subject = job.procedure;
        if (end.code == "Conflict") {
            const auto error = nlohmann::json::parse(end.json, nullptr, false);
            if (error.is_object() && error.contains("data") && error["data"].is_object())
                subject = error["data"].value("currentUpdatedAt", subject);
        }
        job.completion.complete(Error{errcOf(end.code), end.message, std::move(subject)});
    };
    const auto id = runtime.start(job.procedure, {options.userId, {}}, std::move(job.input), {}, onEnd);
    if (id == 0) {
        job.completion.complete(Error{Errc::Busy, "the read instance refused the call", {}});
        return;
    }
    {
        // Runs on the cancelling thread. The canceller is thread-safe and
        // outlives the runtime, so the callback holds its own reference.
        std::stop_callback onCancel(job.completion.stopToken(), [c = runtime.canceller(), id] { c->cancel(id); });
        runtime.pump();
    }
    runtime.collectIfIdle();
    if (!ended) job.completion.complete(Error{Errc::Internal, "the read call did not end", {}});
}

void ReadLane::State::run() {
    if (options.write) {
        // The write instance starts at its first call (H:7.1).
        std::unique_lock lock(mutex);
        changed.wait(lock, [this] {
            return stopping || std::any_of(queues.begin(), queues.end(), [](auto& q) { return !q.empty(); });
        });
    }
    bool stoppedEarly = false;
    {
        std::lock_guard lock(mutex);
        stoppedEarly = stopping;
    }
    const auto started = Clock::now();
    gr::ModuleGrants grants;
    grants.db = gr::SqliteGrant{options.database, !options.write};
    grants.folders = options.folders;
    auto loaded = stoppedEarly ? gr::ModuleRuntime::Loaded(gr::ModuleLoadError{gr::ModuleLoadErrc::LoadFailed, "the Host is shutting down"})
                               : gr::ModuleRuntime::load(options.bytecode, options.manifest, grants, {options.heapBytes});
    std::unique_ptr<gr::ModuleRuntime> runtime;
    if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
        settleStart(Error{error->code == gr::ModuleLoadErrc::NeedNotGranted ? Errc::NotGranted
                          : error->code == gr::ModuleLoadErrc::LoadFailed ? Errc::Internal
                                                                          : Errc::Unsupported,
                          error->message, options.write ? "documents" : "reads"});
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
            job.completion.complete(startResult->error());
            continue;
        }
        runJob(*runtime, std::move(job));
    }
    std::array<std::deque<Job>, 3> left;
    {
        std::lock_guard lock(mutex);
        left = std::move(queues);
    }
    for (auto& queue : left)
        for (auto& job : queue) job.completion.complete(Error{Errc::Cancelled, "the Host is shutting down", {}});
    runtime.reset();
    {
        std::lock_guard lock(mutex);
        finished = true;
    }
    changed.notify_all();
}

ReadLane::ReadLane(std::shared_ptr<State> state) : m_state(std::move(state)) {}

std::unique_ptr<ReadLane> ReadLane::open(ReadOptions options) {
    // Shared with the lane thread, which may outlive the ReadLane after a
    // shutdown that timed out.
    auto state = std::make_shared<State>();
    state->options = std::move(options);
    // Detached: the thread holds the state, and a shutdown that times out
    // must not block on it. It ends when the stop flag reaches it.
    std::thread([state] { gr::runOnModuleStack([&state] { state->run(); }); }).detach();
    return std::make_unique<ReadLane>(state);
}

ReadLane::~ReadLane() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<Bytes> ReadLane::call(std::string procedure, std::string input, Priority priority) {
    Completion<Bytes> completion;
    auto op = completion.operation();
    const bool known = m_state->options.write ? modules::documents::hasProcedure(procedure)
                                              : modules::reads::hasProcedure(procedure);
    if (!known) {
        completion.complete(Error{Errc::Unsupported, "the module has no procedure " + procedure, {}});
        return op;
    }
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            completion.complete(Error{Errc::Cancelled, "the Host is shutting down", {}});
            return op;
        }
        m_state->queues[static_cast<std::size_t>(priority)].push_back({std::move(procedure), std::move(input), completion});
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
    std::unique_lock lock(m_state->mutex);
    m_state->stopping = true;
    if (m_state->canceller) m_state->canceller->shutdown();
    m_state->changed.notify_all();
    return m_state->changed.wait_until(lock, deadline, [this] { return m_state->finished; }) ? ShutdownStatus::Complete
                                                                                           : ShutdownStatus::TimedOut;
}

namespace {

Op<Bytes> notGranted(std::string_view grant) {
    Completion<Bytes> completion;
    auto op = completion.operation();
    completion.complete(Error{Errc::NotGranted, "the Host's grants do not allow this read", std::string(grant)});
    return op;
}

template<class K> bool granted(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

} // namespace

Op<Bytes> Rows::get(Kind kind, std::string_view id, Priority priority) {
    if (!granted(m_grants.rows, kind)) return notGranted("readRows");
    return m_lane.call(std::string(prefixOf(kind)) + ".get", "{\"id\":" + quote(id) + "}", priority);
}

Op<Bytes> Rows::getMany(Kind kind, std::span<const std::string> ids, Priority priority) {
    if (!granted(m_grants.rows, kind)) return notGranted("readRows");
    std::string input = "{\"ids\":[";
    for (std::size_t i = 0; i < ids.size(); ++i) input += (i ? "," : "") + quote(ids[i]);
    return m_lane.call(std::string(prefixOf(kind)) + ".getMany", input + "]}", priority);
}

Op<Bytes> Rows::list(Kind kind, std::string query, Priority priority) {
    if (!granted(m_grants.rows, kind)) return notGranted("readRows");
    return m_lane.call(std::string(prefixOf(kind)) + ".list", "{\"query\":" + (query.empty() ? "{}" : query) + "}", priority);
}

Op<Bytes> Rows::loadDocument(DocumentKind kind, std::string_view id, Priority priority) {
    if (!granted(m_grants.documents, kind)) return notGranted("readDocuments");
    return modules::reads::documentsLoad(
        m_lane, "{\"kind\":" + quote(documentKindName(kind)) + ",\"id\":" + quote(id) + "}", priority);
}

} // namespace nodetool::host::local
