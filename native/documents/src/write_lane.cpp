#include "write_lane.h"

#include "generated/documents_module.h"
#include "nodetool/module_runtime.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <optional>
#include <thread>

namespace nodetool::documents::local {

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

} // namespace

// Thread-safe: mutex guards every field except options, which is immutable after open.
struct WriteLane::State {
    struct Job {
        std::string procedure;
        std::string input;
        Completion<Bytes> completion;
    };

    WriteLaneOptions options;
    // Owned exclusively by the lane thread after spawn; released after runtime.reset().
    WriterLock writerLock;
    std::atomic<bool> holdsLock{false};
    std::atomic<bool> finishedAtomic{false};
    std::mutex mutex;
    std::condition_variable_any changed;
    std::array<std::deque<Job>, 3> queues;  // by Priority
    std::vector<Completion<WriteStats>> waitingStart;
    std::optional<Result<WriteStats>> startResult;
    std::shared_ptr<gr::ModuleCancel> canceller;  // set once loaded
    std::stop_source abortStop;
    std::function<void(std::string_view, std::stop_token)> beforeJobHook;  // guarded by mutex
    std::function<void()> onFinished;                                      // guarded by mutex
    std::thread thread;
    bool draining = false;
    bool drainRequeueQueued = false;
    bool stopping = false;
    bool finished = false;

    bool hasQueuedLocked() const noexcept {
        return std::any_of(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
    }

    void run();
    void runJob(gr::ModuleRuntime& runtime, Job job);

    void settleStart(Result<WriteStats> result) {
        std::vector<Completion<WriteStats>> waiting;
        {
            std::lock_guard lock(mutex);
            startResult = result;
            waiting = std::move(waitingStart);
        }
        for (auto& c : waiting) c.complete(result);
    }
};

void WriteLane::State::runJob(gr::ModuleRuntime& runtime, Job job) {
    if (job.completion.stopToken().stop_requested()) return;
    std::function<void(std::string_view, std::stop_token)> hook;
    {
        std::lock_guard lock(mutex);
        hook = beforeJobHook;
    }
    if (hook) {
        hook(job.procedure, abortStop.get_token());
        if (job.completion.stopToken().stop_requested()) return;
    }
    bool ended = false;
    const auto onEnd = [&ended, &job](gr::ModuleEnd end) {
        ended = true;
        if (end.ok) {
            job.completion.complete(bytesOf(end.json));
            return;
        }
        std::string subject = job.procedure;
        if (end.code == "Conflict") {
            const auto error = nlohmann::json::parse(end.json, nullptr, false);
            if (error.is_object() && error.contains("data") && error["data"].is_object()) {
                subject = error["data"].value("currentUpdatedAt", subject);
            }
        }
        job.completion.complete(Error{errcOf(end.code), end.message, std::move(subject)});
    };
    const auto id = runtime.start(job.procedure, {options.userId, {}}, std::move(job.input), {}, onEnd);
    if (id == 0) {
        job.completion.complete(Error{Errc::Busy, "the write instance refused the call", {}});
        return;
    }
    {
        // Runs on the cancelling thread. The canceller is thread-safe and outlives the runtime.
        std::stop_callback onCancel(job.completion.stopToken(), [c = runtime.canceller(), id] { c->cancel(id); });
        runtime.pump();
    }
    runtime.collectIfIdle();
    if (!ended) job.completion.complete(Error{Errc::Internal, "the write call did not end", {}});
}

void WriteLane::State::run() {
    setThreadRole(ThreadRole::HostLane);
    bool skipLoad = false;
    {
        // The write instance starts at its first call.
        std::unique_lock lock(mutex);
        changed.wait(lock, [this] { return stopping || draining || hasQueuedLocked(); });
        skipLoad = stopping || (draining && !hasQueuedLocked());
    }
    const auto started = Clock::now();
    gr::ModuleGrants grants;
    grants.db = gr::SqliteGrant{options.database, false};
    grants.folders = options.folders;
    auto loaded = skipLoad
                      ? gr::ModuleRuntime::Loaded(gr::ModuleLoadError{gr::ModuleLoadErrc::LoadFailed, "Documents is shutting down"})
                      : gr::ModuleRuntime::load(options.bytecode, options.manifest, grants, {options.heapBytes});
    std::unique_ptr<gr::ModuleRuntime> runtime;
    if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
        settleStart(Error{error->code == gr::ModuleLoadErrc::NeedNotGranted ? Errc::NotGranted
                          : error->code == gr::ModuleLoadErrc::LoadFailed   ? Errc::Internal
                                                                            : Errc::Unsupported,
                          error->message, "documents"});
    } else {
        runtime = std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
        runtime->collectIfIdle();
        WriteStats stats{std::chrono::duration<double, std::milli>(Clock::now() - started).count(), runtime->heapBytes()};
        {
            std::lock_guard lock(mutex);
            canceller = runtime->canceller();
            if (stopping) canceller->shutdown();
        }
        settleStart(stats);
    }
    if (!skipLoad) {
        for (;;) {
            Job job;
            {
                std::unique_lock lock(mutex);
                changed.wait(lock, [this] { return stopping || draining || hasQueuedLocked(); });
                if (stopping || drainRequeueQueued) break;
                const auto it = std::find_if(queues.begin(), queues.end(), [](const auto& q) { return !q.empty(); });
                if (it == queues.end()) {
                    if (draining) break;
                    continue;
                }
                job = std::move(it->front());
                it->pop_front();
            }
            if (!runtime) {
                job.completion.complete(startResult ? startResult->error()
                                                    : Error{Errc::Internal, "write runtime failed to start", {}});
                continue;
            }
            runJob(*runtime, std::move(job));
        }
    }
    std::array<std::deque<Job>, 3> left;
    bool wasStopping = false;
    {
        std::lock_guard lock(mutex);
        left = std::move(queues);
        wasStopping = stopping;
    }
    const Error leftoverErr = wasStopping
                                  ? Error{Errc::Cancelled, "Documents is shutting down", {}}
                                  : Error{Errc::Cancelled, "requeue on ownership transition",
                                          WriteLane::kDrainRequeueSubject, true};
    for (auto& queue : left) {
        for (auto& job : queue) job.completion.complete(leftoverErr);
    }
    runtime.reset();
    writerLock.release();
    holdsLock.store(false, std::memory_order_release);
    std::function<void()> finishedCb;
    {
        std::lock_guard lock(mutex);
        finished = true;
        finishedAtomic.store(true, std::memory_order_release);
        finishedCb = std::exchange(onFinished, {});
    }
    changed.notify_all();
    if (finishedCb) {
        try {
            finishedCb();
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::documents::local: WriteLane onFinished threw: %s\n", error.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::documents::local: WriteLane onFinished threw an unknown exception\n");
        }
    }
}

WriteLane::WriteLane(std::shared_ptr<State> state) : m_state(std::move(state)) {}

Result<std::unique_ptr<WriteLane>> WriteLane::open(WriteLaneOptions options, WriterLock lock) {
    if (!lock.isLocked()) {
        return Error{Errc::Invalid, "WriteLane requires a held WriterLock", "writer_locked"};
    }
    // Shared with the lane thread, which may outlive WriteLane after a timed-out shutdown.
    auto state = std::make_shared<State>();
    state->options = std::move(options);
    state->beforeJobHook = state->options.beforeJobHook;
    state->holdsLock.store(true, std::memory_order_release);
    state->writerLock = std::move(lock);
    {
        std::lock_guard guard(state->mutex);
        state->thread = std::thread([state] { gr::runOnModuleStack([&state] { state->run(); }); });
    }
    return std::make_unique<WriteLane>(std::move(state));
}

bool WriteLane::holdsWriterLock() const noexcept { return m_state->holdsLock.load(std::memory_order_acquire); }

bool WriteLane::isFinished() const noexcept { return m_state->finishedAtomic.load(std::memory_order_acquire); }

void WriteLane::setOnFinished(std::function<void()> callback) {
    std::function<void()> immediate;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->finished) {
            immediate = std::move(callback);
        } else {
            m_state->onFinished = std::move(callback);
        }
    }
    if (immediate) {
        try {
            immediate();
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::documents::local: WriteLane onFinished threw: %s\n", error.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::documents::local: WriteLane onFinished threw an unknown exception\n");
        }
    }
}

void WriteLane::joinIfFinished() {
    std::thread toJoin;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->finished && m_state->thread.joinable()) {
            toJoin = std::move(m_state->thread);
        }
    }
    if (toJoin.joinable()) toJoin.join();
}

void WriteLane::setBeforeJobHookForTesting(std::function<void(std::string_view, std::stop_token)> hook) {
    std::lock_guard lock(m_state->mutex);
    m_state->beforeJobHook = std::move(hook);
}

WriteLane::~WriteLane() { (void)shutdown(Clock::now() + std::chrono::seconds(2)); }

Op<Bytes> WriteLane::call(std::string procedure, std::string input, Priority priority) {
    Completion<Bytes> completion;
    auto op = completion.operation();
    if (!modules::documents::hasProcedure(procedure)) {
        completion.complete(Error{Errc::Unsupported, "the documents module has no procedure " + procedure, {}});
        return op;
    }
    bool rejected = false;
    bool requeue = false;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) {
            rejected = true;
        } else if (m_state->draining) {
            rejected = true;
            requeue = true;
        } else {
            m_state->queues[static_cast<std::size_t>(priority)].push_back(
                {std::move(procedure), std::move(input), completion});
        }
    }
    if (rejected) {
        completion.complete(requeue ? Error{Errc::Cancelled, "requeue on ownership transition",
                                            WriteLane::kDrainRequeueSubject, true}
                                    : Error{Errc::Cancelled, "Documents is shutting down", {}});
        return op;
    }
    m_state->changed.notify_all();
    return op;
}

Op<WriteStats> WriteLane::started() {
    Completion<WriteStats> completion;
    auto op = completion.operation();
    std::optional<Result<WriteStats>> ready;
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->startResult) ready = m_state->startResult;
        else m_state->waitingStart.push_back(completion);
    }
    if (ready) completion.complete(std::move(*ready));
    return op;
}

void WriteLane::requestAbort() noexcept {
    std::shared_ptr<gr::ModuleCancel> canceller;
    {
        std::lock_guard lock(m_state->mutex);
        m_state->stopping = true;
        canceller = m_state->canceller;
    }
    if (canceller) canceller->shutdown();
    m_state->abortStop.request_stop();
    m_state->changed.notify_all();
}

DrainStatus WriteLane::drainAndShutdown(Clock::time_point deadline, std::stop_token stop) {
    std::thread toJoin;
    DrainStatus status = DrainStatus::Complete;
    {
        std::unique_lock lock(m_state->mutex);
        m_state->draining = true;
        m_state->changed.notify_all();
        const bool drained = m_state->changed.wait_until(lock, stop, deadline, [this] { return m_state->finished; });
        if (drained && !m_state->stopping) {
            status = DrainStatus::Complete;
        } else if (stop.stop_requested() || m_state->stopping) {
            status = DrainStatus::Cancelled;
            if (!m_state->finished) {
                m_state->stopping = true;
                auto canceller = m_state->canceller;
                lock.unlock();
                if (canceller) canceller->shutdown();
                m_state->abortStop.request_stop();
                m_state->changed.notify_all();
                lock.lock();
                const auto now = Clock::now();
                const auto abortDeadline = std::max(now + std::chrono::milliseconds(500),
                                                    std::min(deadline, now + std::chrono::seconds(2)));
                (void)m_state->changed.wait_until(lock, abortDeadline, [this] { return m_state->finished; });
            }
        } else {
            // Healthy drain exceeded the caller/transition deadline without a shutdown stop.
            // Keep any in-flight job running cleanly to SQLite commit so accepted saves are
            // never aborted or dropped; unstarted queued jobs will requeue via kDrainRequeueSubject
            // as soon as the active job finishes.
            status = DrainStatus::TimedOut;
            m_state->drainRequeueQueued = true;
            m_state->changed.notify_all();
        }
        if (m_state->finished && m_state->thread.joinable()) {
            toJoin = std::move(m_state->thread);
        }
    }
    if (toJoin.joinable()) toJoin.join();
    return status;
}

ShutdownStatus WriteLane::shutdown(Clock::time_point deadline) {
    std::thread toJoin;
    bool ended = false;
    {
        std::unique_lock lock(m_state->mutex);
        m_state->stopping = true;
        auto canceller = m_state->canceller;
        lock.unlock();
        if (canceller) canceller->shutdown();
        m_state->abortStop.request_stop();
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

} // namespace nodetool::documents::local
