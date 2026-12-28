#include "nodetool/core/lane.h"
#include "nodetool/core/detail/thread_role.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <deque>
#include <exception>

namespace nodetool {
namespace {
thread_local ThreadRole role = ThreadRole::Worker;
} // namespace

void setThreadRole(ThreadRole value) noexcept { role = value; }
ThreadRole detail::threadRole() noexcept { return role; }

// Thread-safe. mutex guards queues, active jobs, stopping, exited and shuttingDown.
// shutdownDone serializes joining without std::timed_mutex (whose pthread_mutex_clocklock
// is unintercepted by TSan on glibc/libstdc++). Workers own State independently of the facade;
// joinable thread handles live in Lane::Handles so no ownership cycle exists.
struct Lane::State {
    std::mutex mutex;
    std::condition_variable changed;
    std::condition_variable ended;
    std::condition_variable shutdownDone;
    // The executing worker and stop() independently retain each active job.
    std::array<std::deque<std::shared_ptr<detail::LaneJob>>, 3> queues;
    std::vector<std::shared_ptr<detail::LaneJob>> active;
    std::size_t depth = 0;
    unsigned threadCount = 0;
    unsigned busy = 0;
    unsigned exited = 0;
    bool stopping = false;
    bool shuttingDown = false;
    bool cancelPending = false;
    // Constructed as the first thread_local on each lane worker / cancel thread before any user
    // code runs, so C++ reverse-order thread_local destruction invokes ~ExitNotifier() only
    // after every user thread_local destructor on that thread has finished, without holding
    // state->mutex across blocking thread_local destructors.
    // Thread-local to a single worker or cancel thread; accesses shared State under state->mutex.
    struct ExitNotifier {
        // Shared with Lane and other workers because the thread may outlive the Lane facade.
        std::shared_ptr<State> state;
        bool isCancelThread = false;

        ExitNotifier() = default;
        ExitNotifier(const ExitNotifier&) = delete;
        ExitNotifier& operator=(const ExitNotifier&) = delete;
        ExitNotifier(ExitNotifier&&) = delete;
        ExitNotifier& operator=(ExitNotifier&&) = delete;

        void arm(std::shared_ptr<State> s, bool cancel) noexcept {
            state = std::move(s);
            isCancelThread = cancel;
        }

        ~ExitNotifier() {
            if (!state) return;
            auto s = std::move(state);
            {
                std::lock_guard lock(s->mutex);
                if (isCancelThread) {
                    s->cancelPending = false;
                } else {
                    ++s->exited;
                }
            }
            s->ended.notify_all();
        }
    };
};

// Owned exclusively by Lane (or transferred to the final-timeout cleanup thread).
// Touched only by construction, serialized shutdown(), or final destruction.
struct Lane::Handles {
    std::vector<std::jthread> threads;
    // Off-caller cancellation thread used by shutdown() so blocking stop_callbacks cannot defeat deadline.
    std::jthread cancelThread;
};

namespace {

std::vector<std::shared_ptr<detail::LaneJob>> collectJobsForStopLocked(
    std::array<std::deque<std::shared_ptr<detail::LaneJob>>, 3>& queues,
    std::vector<std::shared_ptr<detail::LaneJob>>& active,
    std::size_t& depth,
    bool& stopping) {
    std::vector<std::shared_ptr<detail::LaneJob>> jobs;
    if (stopping) return jobs;
    stopping = true;
    for (auto& queue : queues) {
        for (auto& job : queue) jobs.push_back(std::move(job));
        queue.clear();
    }
    depth = 0;
    for (auto& job : active) if (job) jobs.push_back(job);
    return jobs;
}

void cancelJobsNoThrow(std::vector<std::shared_ptr<detail::LaneJob>>& jobs) noexcept {
    for (const auto& job : jobs) {
        try {
            job->cancel();
        } catch (const std::exception& e) {
            std::fprintf(stderr, "nodetool::Lane: job cancel threw: %s\n", e.what());
        } catch (...) {
            std::fprintf(stderr, "nodetool::Lane: job cancel threw an unknown exception\n");
        }
    }
}
} // namespace

Lane::Lane(unsigned threads) : Lane(SpawnerKey{}, threads, {}, {}) {}

Lane::Lane(SpawnerKey, unsigned threads,
           std::function<std::jthread(std::function<void()>)> spawner,
           std::function<void(std::function<void()>)> cleanupSpawner)
    : m_state(std::make_shared<State>()),
      m_handles(std::make_unique<Handles>()),
      m_cleanupSpawner(std::move(cleanupSpawner)) {
    threads = std::max(1U, threads);
    m_state->threadCount = threads;
    m_state->active.resize(threads);
    m_handles->threads.reserve(threads);
    try {
        for (unsigned index = 0; index < threads; ++index) {
            auto worker = [state = m_state, index, threads] {
                thread_local State::ExitNotifier exitNotifier;
                exitNotifier.arm(state, false);
                setThreadRole(ThreadRole::HostLane);
                std::unique_lock lock(state->mutex);
                for (;;) {
                    auto ready = [&] {
                        return state->stopping || !state->queues[0].empty() || !state->queues[1].empty() ||
                            (!state->queues[2].empty() && (threads == 1 || state->busy < threads - 1));
                    };
                    state->changed.wait(lock, ready);
                    if (state->stopping) break;
                    std::size_t priority = 0;
                    while (state->queues[priority].empty()) ++priority;
                    auto job = std::move(state->queues[priority].front());
                    state->queues[priority].pop_front();
                    --state->depth;
                    ++state->busy;
                    state->active[index] = job;
                    lock.unlock();
                    try {
                        job->run();
                    } catch (const std::exception& e) {
                        std::fprintf(stderr, "nodetool::Lane: worker job threw: %s\n", e.what());
                    } catch (...) {
                        std::fprintf(stderr, "nodetool::Lane: worker job threw an unknown exception\n");
                    }
                    lock.lock();
                    state->active[index].reset();
                    --state->busy;
                    // Destroy user captures outside the queue lock.
                    lock.unlock();
                    job.reset();
                    state->changed.notify_all();
                    lock.lock();
                }
                // Release lock before returning; exitNotifier increments state->exited and
                // notifies state->ended after all user thread_local destructors complete.
            };
            if (spawner) {
                m_handles->threads.push_back(spawner(std::move(worker)));
            } else {
                m_handles->threads.emplace_back(std::move(worker));
            }
        }
    } catch (...) {
        {
            std::lock_guard lock(m_state->mutex);
            m_state->stopping = true;
        }
        m_state->changed.notify_all();
        for (auto& thread : m_handles->threads) {
            if (thread.joinable()) thread.join();
        }
        m_handles->threads.clear();
        throw;
    }
}

std::unique_ptr<Lane> detail::makeLaneWithSpawner(
    unsigned threads,
    std::function<std::jthread(std::function<void()>)> spawner,
    std::function<void(std::function<void()>)> cleanupSpawner) {
    return std::make_unique<Lane>(Lane::SpawnerKey{}, threads, std::move(spawner), std::move(cleanupSpawner));
}

Lane::~Lane() {
    // Idle workers exit at once. If any worker or cancelThread is still running after
    // the T10 bound, transfer the thread handles and state to a cleanup thread that
    // joins them once execution ends so no ownership cycle retains lane resources.
    ShutdownStatus status = ShutdownStatus::TimedOut;
    try {
        status = shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(20));
    } catch (...) {
        status = ShutdownStatus::TimedOut;
    }
    if (status == ShutdownStatus::Complete || !m_handles) return;

    bool anyJoinable = m_handles->cancelThread.joinable();
    for (const auto& thread : m_handles->threads) {
        if (thread.joinable()) {
            anyJoinable = true;
            break;
        }
    }
    if (!anyJoinable) return;

    // Shared between ~Lane() and the prospective cleanup thread solely until thread
    // construction succeeds, so the catch block still owns Handles and can detach all
    // joinable threads without blocking if std::thread construction throws.
    struct CleanupPayload {
        std::shared_ptr<State> state;
        std::unique_ptr<Handles> handles;
    };
    std::shared_ptr<CleanupPayload> payload;
    try {
        payload = std::make_shared<CleanupPayload>(CleanupPayload{m_state, std::move(m_handles)});
        auto cleanupBody = [payload]() mutable {
            {
                std::unique_lock lock(payload->state->mutex);
                payload->state->ended.wait(lock, [&] {
                    return payload->state->exited == payload->state->threadCount && !payload->state->cancelPending;
                });
            }
            for (auto& thread : payload->handles->threads) {
                if (thread.joinable()) thread.join();
            }
            if (payload->handles->cancelThread.joinable()) payload->handles->cancelThread.join();
            // Handles and State destroy here once every worker and cancel thread has joined.
            payload.reset();
        };
        if (m_cleanupSpawner) {
            m_cleanupSpawner(std::move(cleanupBody));
        } else {
            std::thread(std::move(cleanupBody)).detach();
        }
        payload.reset();
        m_state.reset();
    } catch (...) {
        // Last-resort fallback if the OS cannot spawn the cleanup thread (or payload
        // allocation failed): detach joinable threads before releasing Handles so ~jthread
        // never blocks past the destructor bound or self-joins; each running thread retains
        // its own shared_ptr<State> in ThreadExitNotifier until exit.
        Handles* handlesToDetach = payload ? payload->handles.get() : m_handles.get();
        if (handlesToDetach) {
            for (auto& thread : handlesToDetach->threads) {
                if (thread.joinable()) thread.detach();
            }
            if (handlesToDetach->cancelThread.joinable()) handlesToDetach->cancelThread.detach();
        }
        payload.reset();
        m_handles.reset();
        m_state.reset();
    }
}

unsigned Lane::workThreads(unsigned cores) noexcept { return std::clamp(cores / 2, 2U, 4U); }

std::optional<Error> Lane::enqueue(Priority priority, std::unique_ptr<detail::LaneJob> job) {
    {
        std::lock_guard lock(m_state->mutex);
        if (m_state->stopping) return detail::cancelled();
        if (m_state->depth >= 1024 || (priority == Priority::Background && m_state->depth >= 256)) {
            return Error{Errc::Busy, "lane queue is full", {}, true};
        }
        m_state->queues[static_cast<std::size_t>(priority)].push_back(
            std::move(job));
        ++m_state->depth;
    }
    m_state->changed.notify_one();
    return {};
}

Result<void> Lane::post(Priority priority, std::function<void(std::stop_token)> work) {
    // Thread-safe stop source, run is called only by its lane worker.
    class PostedJob final : public detail::LaneJob {
    public:
        explicit PostedJob(std::function<void(std::stop_token)> function) : work(std::move(function)) {}
        void run() override {
            if (stop.stop_requested()) return;
            try {
                work(stop.get_token());
            } catch (const std::exception& e) {
                std::fprintf(stderr, "nodetool::Lane: posted job threw: %s\n", e.what());
            } catch (...) {
                std::fprintf(stderr, "nodetool::Lane: posted job threw an unknown exception\n");
            }
        }
        void cancel() override { stop.request_stop(); }
    private:
        std::stop_source stop;
        std::function<void(std::stop_token)> work;
    };
    auto error = enqueue(priority, std::make_unique<PostedJob>(std::move(work)));
    if (error) return *error;
    return {};
}

void Lane::stop() {
    std::vector<std::shared_ptr<detail::LaneJob>> jobs;
    {
        std::lock_guard lock(m_state->mutex);
        jobs = collectJobsForStopLocked(m_state->queues, m_state->active, m_state->depth, m_state->stopping);
    }
    if (jobs.empty()) {
        m_state->changed.notify_all();
        return;
    }
    m_state->changed.notify_all();
    cancelJobsNoThrow(jobs);
}

ShutdownStatus Lane::shutdown(std::chrono::steady_clock::time_point deadline) {
    using Clock = std::chrono::steady_clock;
    const auto remaining = std::max(deadline - Clock::now(), Clock::duration::zero());
    // Reserve timer wakeup and join time within the caller's budget.
    const auto reserve = std::min(remaining / 2, std::chrono::duration_cast<Clock::duration>(std::chrono::milliseconds(2)));
    const auto waitDeadline = deadline - reserve;
    std::unique_lock lock(m_state->mutex);
    if (!m_state->shutdownDone.wait_until(lock, waitDeadline, [&] { return !m_state->shuttingDown; })) {
        return ShutdownStatus::TimedOut;
    }
    m_state->shuttingDown = true;
    struct ShutdownGuard {
        State* state;
        std::unique_lock<std::mutex>* lock;
        ShutdownGuard(State* s, std::unique_lock<std::mutex>* l) noexcept : state(s), lock(l) {}
        ShutdownGuard(const ShutdownGuard&) = delete;
        ShutdownGuard& operator=(const ShutdownGuard&) = delete;
        ShutdownGuard(ShutdownGuard&&) = delete;
        ShutdownGuard& operator=(ShutdownGuard&&) = delete;
        ~ShutdownGuard() {
            if (!lock->owns_lock()) lock->lock();
            state->shuttingDown = false;
            lock->unlock();
            state->shutdownDone.notify_all();
        }
    } guard(m_state.get(), &lock);
    auto jobs = collectJobsForStopLocked(m_state->queues, m_state->active, m_state->depth, m_state->stopping);
    if (!jobs.empty()) {
        m_state->cancelPending = true;
        lock.unlock();
        m_state->changed.notify_all();
        // Shared with the cancel thread so the catch fallback still owns the full job list
        // if std::jthread construction throws after lambda capture.
        std::shared_ptr<std::vector<std::shared_ptr<detail::LaneJob>>> sharedJobs;
        try {
            sharedJobs = std::make_shared<std::vector<std::shared_ptr<detail::LaneJob>>>();
            *sharedJobs = std::move(jobs);
            m_handles->cancelThread = std::jthread([state = m_state, sharedJobs]() mutable {
                thread_local State::ExitNotifier exitNotifier;
                exitNotifier.arm(state, true);
                cancelJobsNoThrow(*sharedJobs);
                sharedJobs->clear();
                sharedJobs.reset();
            });
            sharedJobs.reset();
        } catch (...) {
            if (sharedJobs) {
                cancelJobsNoThrow(*sharedJobs);
                sharedJobs->clear();
                sharedJobs.reset();
            } else {
                cancelJobsNoThrow(jobs);
                jobs.clear();
            }
            lock.lock();
            m_state->cancelPending = false;
            lock.unlock();
        }
        lock.lock();
    } else {
        lock.unlock();
        m_state->changed.notify_all();
        lock.lock();
    }
    if (!m_state->ended.wait_until(
            lock, waitDeadline, [&] { return m_state->exited == m_state->threadCount && !m_state->cancelPending; })) {
        return ShutdownStatus::TimedOut;
    }
    lock.unlock();
    for (auto& thread : m_handles->threads) if (thread.joinable()) thread.join();
    if (m_handles->cancelThread.joinable()) m_handles->cancelThread.join();
    lock.lock();
    return ShutdownStatus::Complete;
}

unsigned Lane::liveThreads() const {
    std::lock_guard lock(m_state->mutex);
    return m_state->threadCount - m_state->exited;
}

} // namespace nodetool
