#pragma once

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

namespace nodetool::game {

/**
 * Stateless fork-join worker pool for parallel headless work chunks.
 *
 * Thread affinity: Thread-safe for concurrent top-level parallelFor() and
 * parallelForIndexed() dispatches (all external dispatches, including
 * single-batch and single-threaded dispatches, are serialized by callMutex_ so
 * worker index 0 never executes concurrently). Job publication, completion,
 * shutdown, and exception capture are synchronized by stateMutex_, workCv_,
 * and doneCv_; batch claiming uses atomic nextBatch_ and hasException_.
 * Re-entrant calls from an active pool worker (including ancestor pools across
 * nested cross-pool dispatches) execute inline on that pool's worker index
 * without deadlocking. Nested cross-pool dispatches acquire callMutex_
 * nonblockingly and fall back to inline execution on contention so concurrent
 * cross-pool callbacks cannot AB/BA deadlock. Destruction must occur after all
 * external callers have returned from parallelFor().
 *
 * Ownership: WorkerPool exclusively owns its background std::jthread instances
 * and joins all of them in ~WorkerPool() (and on partial construction failure
 * before unwinding) before any member is destroyed.
 */
class WorkerPool {
public:
  static constexpr std::size_t kMaxDefaultWorkers = 8;
  static constexpr std::size_t kMaxWorkers = 64;

  static std::size_t defaultWorkerCount() noexcept;

  explicit WorkerPool(std::size_t workerCount = defaultWorkerCount());
  ~WorkerPool();

  WorkerPool(const WorkerPool &) = delete;
  WorkerPool &operator=(const WorkerPool &) = delete;
  WorkerPool(WorkerPool &&) = delete;
  WorkerPool &operator=(WorkerPool &&) = delete;

  /** Total participating threads including the calling thread (>= 1). */
  [[nodiscard]] std::size_t workerCount() const noexcept {
    return workerCount_;
  }

  /**
   * Fork-join parallel loop over [0, count) in chunks of batchSize.
   * The calling thread participates as worker 0, waits for all batches to
   * finish before returning, and rethrows the first exception (if any) after
   * all in-flight batches complete.
   */
  void parallelFor(
      std::size_t count, std::size_t batchSize,
      const std::function<void(std::size_t begin, std::size_t end)> &fn);

  /**
   * Zero-allocation fork-join parallel loop providing a unique workerIndex in
   * [0, workerCount()) to each participating thread (0 for the calling thread).
   */
  template <typename Fn>
  void parallelForIndexed(std::size_t count, std::size_t batchSize, Fn &&fn) {
    auto &callable = fn;
    using Callable = std::remove_reference_t<decltype(callable)>;
    const auto trampoline = [](void *context, std::size_t workerIndex,
                               std::size_t begin, std::size_t end) {
      (*static_cast<Callable *>(context))(workerIndex, begin, end);
    };
    dispatch(count, batchSize, &callable, trampoline);
  }

private:
  friend struct WorkerPoolTestAccess;

  using BatchFn = void (*)(void *context, std::size_t workerIndex,
                           std::size_t begin, std::size_t end);
  using SpawnHook = void (*)(void *context, std::size_t workerIndex);

  struct Job {
    void *context = nullptr;
    BatchFn invoke = nullptr;
    std::size_t count = 0;
    std::size_t batchSize = 1;
    std::size_t numBatches = 0;
  };

  WorkerPool(std::size_t workerCount, SpawnHook beforeSpawn, void *hookContext);
  void shutdownWorkers() noexcept;
  void dispatch(std::size_t count, std::size_t batchSize, void *context,
                BatchFn invoke);
  void workerLoop(std::size_t workerIndex);
  void runBatches(std::size_t workerIndex, const Job &job);
  void recordException(std::exception_ptr error) noexcept;

  std::size_t workerCount_ = 1;

  // Serializes top-level external dispatch() calls.
  std::mutex callMutex_;

  // Guards generation_, pendingWorkers_, shutdown_, activeJob_, and
  // firstException_.
  std::mutex stateMutex_;
  std::condition_variable workCv_;
  std::condition_variable doneCv_;

  Job activeJob_{};
  std::atomic<std::size_t> nextBatch_{0};
  std::atomic<bool> hasException_{false};
  std::exception_ptr firstException_;
  std::uint64_t generation_ = 0;
  std::size_t pendingWorkers_ = 0;
  bool shutdown_ = false;

  // Declared last so threads are stopped and joined before state is destroyed.
  std::vector<std::jthread> threads_;
};

} // namespace nodetool::game
