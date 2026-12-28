#pragma once

// Bounded worker pool for NodeToolVstHost offline render and process jobs.
// Separated into its own header so unit tests can directly exercise exception-safe
// partial worker startup unwind and throwing worker tasks (ASTRA-R3-OTH-21).

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

namespace vsthost {

// Bounded worker pool owned by Host (or a test fixture) for offline render and process jobs.
// Thread affinity: construction, submit(), and shutdown() run on the owning thread (JUCE message
// thread in production); `workers_` execute queued tasks concurrently. Shared queue/shutdown state
// lives in `State` synchronized by `State::mutex`, `State::cv`, and `State::shuttingDown`.
class RenderPool {
public:
    using ThreadFactory = std::function<std::thread(std::function<void()>)>;

    static constexpr std::size_t kDefaultMaxQueueTasks = 512u;

    static unsigned defaultWorkerCount() noexcept {
        const unsigned hw = std::thread::hardware_concurrency();
        return std::clamp(hw > 0u ? hw / 2u : 2u, 2u, 8u);
    }

    explicit RenderPool(unsigned workerCount = defaultWorkerCount(),
                        std::size_t maxQueueTasks = kDefaultMaxQueueTasks,
                        ThreadFactory threadFactory = {})
        : maxQueueTasks_(maxQueueTasks) {
        const unsigned count = std::max(1u, workerCount);
        workers_.reserve(count);
        try {
            for (unsigned i = 0; i < count; ++i) {
                std::shared_ptr<State> workerState = state_;
                auto entry = [state = std::move(workerState)] { workerLoop(state); };
                if (threadFactory) {
                    workers_.push_back(threadFactory(std::move(entry)));
                } else {
                    workers_.emplace_back(std::move(entry));
                }
            }
        } catch (...) {
            // Unwind cleanly: cancel, wake, and join every already-started worker
            // before propagating the exception so no joinable std::thread triggers std::terminate.
            shutdown();
            throw;
        }
    }

    ~RenderPool() { shutdown(); }
    RenderPool(const RenderPool&) = delete;
    RenderPool& operator=(const RenderPool&) = delete;
    RenderPool(RenderPool&&) = delete;
    RenderPool& operator=(RenderPool&&) = delete;

    [[nodiscard]] bool submit(std::function<void()> task) {
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            if (state_->shuttingDown.load(std::memory_order_acquire) ||
                state_->queue.size() >= maxQueueTasks_) {
                return false;
            }
            state_->queue.push_back(std::move(task));
        }
        state_->cv.notify_one();
        return true;
    }

    // Aliasing shared_ptr to State::shuttingDown so queued lambdas never capture a raw pointer
    // (native/AGENTS.md Rule 12).
    [[nodiscard]] std::shared_ptr<const std::atomic<bool>> cancelFlag() const noexcept {
        return std::shared_ptr<const std::atomic<bool>>(state_, &state_->shuttingDown);
    }

    [[nodiscard]] std::size_t workerCount() const noexcept { return workers_.size(); }

    void shutdown() noexcept {
        std::deque<std::function<void()>> dropped;
        std::vector<std::thread> toJoin;
        {
            std::lock_guard<std::mutex> lock(state_->mutex);
            state_->shuttingDown.store(true, std::memory_order_release);
            dropped.swap(state_->queue);
            toJoin.swap(workers_);
        }
        state_->cv.notify_all();
        for (auto& worker : toJoin) {
            if (worker.joinable()) {
                worker.join();
            }
        }
        // Dropped tasks are destroyed on the caller's thread (JUCE message thread in production)
        // strictly after every worker thread has exited.
        dropped.clear();
    }

private:
    // Thread-safe queue and shutdown state shared between RenderPool and its worker threads.
    // Shared via std::shared_ptr so worker threads and queued task cancellation tokens never
    // capture raw `this` or raw pointers (native/AGENTS.md Rules 1 and 12).
    struct State {
        std::mutex mutex;
        std::condition_variable cv;
        std::deque<std::function<void()>> queue;
        std::atomic<bool> shuttingDown{false};
    };

    static void workerLoop(const std::shared_ptr<State>& state) noexcept {
        try {
            for (;;) {
                std::function<void()> task;
                {
                    std::unique_lock<std::mutex> lock(state->mutex);
                    state->cv.wait(lock, [&state] {
                        return state->shuttingDown.load(std::memory_order_acquire) || !state->queue.empty();
                    });
                    if (state->shuttingDown.load(std::memory_order_acquire)) {
                        break;
                    }
                    if (state->queue.empty()) {
                        continue;
                    }
                    task = std::move(state->queue.front());
                    state->queue.pop_front();
                }
                if (task) {
                    try {
                        task();
                    } catch (const std::exception& e) {
                        (void)std::fprintf(stderr, "NodeToolVstHost: unhandled render worker exception: %s\n", e.what());
                    } catch (...) {
                        (void)std::fprintf(stderr, "NodeToolVstHost: unhandled unknown render worker exception\n");
                    }
                }
            }
        } catch (const std::exception& e) {
            (void)std::fprintf(stderr, "NodeToolVstHost: fatal render worker loop exception: %s\n", e.what());
        } catch (...) {
            (void)std::fputs("NodeToolVstHost: fatal unknown render worker loop exception\n", stderr);
        }
    }

    // Shared between RenderPool, worker threads, and task cancelFlag() aliases (Rules 1 and 12).
    std::shared_ptr<State> state_ = std::make_shared<State>();
    std::size_t maxQueueTasks_ = kDefaultMaxQueueTasks;
    std::vector<std::thread> workers_;
};

} // namespace vsthost
