#pragma once

#include "result.h"
#include <chrono>

namespace nodetool {

// Immutable shutdown outcome.
enum class ShutdownStatus : std::uint8_t { Complete, TimedOut };

class Lane;

namespace detail {
// Thread-safe cancellation. Only one lane worker calls run.
class LaneJob {
public:
    virtual ~LaneJob() = default;
    virtual void run() = 0;
    virtual void cancel() = 0;
};

// Test seam: constructs a Lane using a custom worker spawner and optional cleanup-thread spawner
// so partial worker spawn failure and cleanup-thread creation failure can be tested deterministically.
std::unique_ptr<Lane> makeLaneWithSpawner(
    unsigned threads,
    std::function<std::jthread(std::function<void()>)> spawner,
    std::function<void(std::function<void()>)> cleanupSpawner = {});
} // namespace detail

// Thread-safe. Queue, running jobs and shutdown are guarded by State's mutex.
class Lane {
public:
    explicit Lane(unsigned threads);
    // Passkey for test seam construction via std::make_unique without exposing a public spawner overload.
    struct SpawnerKey {
    private:
        friend class Lane;
        friend std::unique_ptr<Lane> detail::makeLaneWithSpawner(
            unsigned threads,
            std::function<std::jthread(std::function<void()>)> spawner,
            std::function<void(std::function<void()>)> cleanupSpawner);
        SpawnerKey() = default;
    };
    Lane(SpawnerKey, unsigned threads,
         std::function<std::jthread(std::function<void()>)> spawner,
         std::function<void(std::function<void()>)> cleanupSpawner = {});
    ~Lane();
    Lane(const Lane&) = delete;
    Lane& operator=(const Lane&) = delete;
    static unsigned workThreads(unsigned cores = std::thread::hardware_concurrency()) noexcept;
    template<class T, class F> Op<T> submit(Priority priority, F work) {
        // One lane worker owns the callable. Completion synchronizes cancellation.
        class OperationJob final : public detail::LaneJob {
        public:
            OperationJob(Completion<T> endpoint, F function) : completion(std::move(endpoint)), work(std::move(function)) {}
            void run() override {
                if (completion.stopToken().stop_requested()) return;
                try { completion.complete(work(completion.stopToken())); }
                catch (const std::exception& e) { completion.complete(Error{Errc::Internal, e.what(), {}}); }
                catch (...) { completion.complete(Error{Errc::Internal, "lane job threw", {}}); }
            }
            void cancel() override { completion.cancel(); }
        private:
            Completion<T> completion;
            F work;
        };
        Completion<T> completion;
        auto op = completion.operation();
        auto error = enqueue(priority, std::make_unique<OperationJob>(completion, std::move(work)));
        if (error) completion.complete(std::move(*error));
        return op;
    }
    Result<void> post(Priority priority, std::function<void(std::stop_token)> work);
    void stop();
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline);
    unsigned liveThreads() const;
private:
    struct State;
    struct Handles;
    std::optional<Error> enqueue(Priority, std::unique_ptr<detail::LaneJob> job);
    // Workers share execution state independently of the facade.
    std::shared_ptr<State> m_state;
    // Owned by this Lane until destruction; transferred to a cleanup thread if
    // final-owner shutdown times out so threads are still joined without a cycle.
    std::unique_ptr<Handles> m_handles;
    // Optional test seam replacing std::thread(...).detach() in ~Lane() timeout cleanup.
    std::function<void(std::function<void()>)> m_cleanupSpawner;
};

} // namespace nodetool
