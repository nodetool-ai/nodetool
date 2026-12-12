#include "core/WorkerPool.h"

#include <algorithm>
#include <utility>

namespace nodetool::game {
namespace {

// Function-local thread_local avoids namespace-scope thread_local construction
// on unrelated threads (see native/game/AGENTS.md rule 5).
struct WorkerThreadContext {
  const WorkerPool *pool = nullptr;
  std::size_t workerIndex = 0;
};

WorkerThreadContext &currentWorkerContext() noexcept {
  static thread_local WorkerThreadContext ctx{};
  return ctx;
}

class ActivePoolGuard {
public:
  ActivePoolGuard(const WorkerPool *pool, std::size_t workerIndex) noexcept
      : previous_(currentWorkerContext()) {
    currentWorkerContext() = WorkerThreadContext{pool, workerIndex};
  }
  ~ActivePoolGuard() { currentWorkerContext() = previous_; }

  ActivePoolGuard(const ActivePoolGuard &) = delete;
  ActivePoolGuard &operator=(const ActivePoolGuard &) = delete;

private:
  WorkerThreadContext previous_;
};

} // namespace

std::size_t WorkerPool::defaultWorkerCount() noexcept {
  const auto hw = static_cast<std::size_t>(std::thread::hardware_concurrency());
  return std::clamp<std::size_t>(hw, 1, kMaxDefaultWorkers);
}

WorkerPool::WorkerPool(std::size_t workerCount)
    : WorkerPool(workerCount, nullptr, nullptr) {}

WorkerPool::WorkerPool(std::size_t workerCount, SpawnHook beforeSpawn,
                       void *hookContext)
    : workerCount_(std::clamp<std::size_t>(workerCount, 1, kMaxWorkers)) {
  const std::size_t backgroundCount = workerCount_ - 1;
  try {
    threads_.reserve(backgroundCount);
    for (std::size_t i = 0; i < backgroundCount; ++i) {
      const std::size_t workerIndex = i + 1;
      if (beforeSpawn != nullptr) {
        beforeSpawn(hookContext, workerIndex);
      }
      threads_.emplace_back(&WorkerPool::workerLoop, this, workerIndex);
    }
  } catch (...) {
    shutdownWorkers();
    throw;
  }
}

WorkerPool::~WorkerPool() { shutdownWorkers(); }

void WorkerPool::shutdownWorkers() noexcept {
  {
    std::scoped_lock lock(stateMutex_);
    shutdown_ = true;
  }
  workCv_.notify_all();
  threads_.clear();
}

void WorkerPool::parallelFor(
    std::size_t count, std::size_t batchSize,
    const std::function<void(std::size_t begin, std::size_t end)> &fn) {
  if (count == 0 || !fn) {
    return;
  }
  const auto trampoline = [](void *context, std::size_t /*workerIndex*/,
                             std::size_t begin, std::size_t end) {
    const auto *callable = static_cast<
        const std::function<void(std::size_t begin, std::size_t end)> *>(
        context);
    (*callable)(begin, end);
  };
  dispatch(count, batchSize, const_cast<void *>(static_cast<const void *>(&fn)),
           trampoline);
}

void WorkerPool::dispatch(std::size_t count, std::size_t batchSize,
                          void *context, BatchFn invoke) {
  if (count == 0 || invoke == nullptr) {
    return;
  }
  if (batchSize == 0) {
    batchSize = 1;
  }

  auto runInline = [&](std::size_t workerIndex) {
    const std::size_t numBatches = (count - 1) / batchSize + 1;
    for (std::size_t batch = 0; batch < numBatches; ++batch) {
      const std::size_t begin = batch * batchSize;
      const std::size_t remaining = count - begin;
      const std::size_t end =
          remaining < batchSize ? count : begin + batchSize;
      invoke(context, workerIndex, begin, end);
    }
  };

  // Re-entrant calls from inside an active worker of this pool (including
  // worker 0 during an inline or parallel top-level dispatch) execute inline
  // on that worker's index without re-acquiring callMutex_.
  const WorkerThreadContext tls = currentWorkerContext();
  if (tls.pool == this) {
    runInline(tls.workerIndex);
    return;
  }

  // Serialize all top-level external dispatches (including single-batch and
  // single-threaded paths) and install worker 0's active guard before taking
  // the inline path so nested re-entrant calls do not deadlock on callMutex_.
  std::scoped_lock callLock(callMutex_);
  ActivePoolGuard guard(this, 0);

  if (threads_.empty() || count <= batchSize) {
    runInline(0);
    return;
  }

  const std::size_t numBatches = (count - 1) / batchSize + 1;
  const Job job{context, invoke, count, batchSize, numBatches};

  nextBatch_.store(0, std::memory_order_relaxed);
  hasException_.store(false, std::memory_order_relaxed);

  {
    std::scoped_lock lock(stateMutex_);
    activeJob_ = job;
    firstException_ = nullptr;
    pendingWorkers_ = threads_.size();
    ++generation_;
  }
  workCv_.notify_all();

  // Calling thread participates as worker 0 so fork-join never stalls.
  runBatches(0, job);

  std::exception_ptr thrown;
  {
    std::unique_lock lock(stateMutex_);
    doneCv_.wait(lock, [this] { return pendingWorkers_ == 0; });
    activeJob_ = {};
    thrown = firstException_;
    firstException_ = nullptr;
  }

  if (thrown) {
    std::rethrow_exception(thrown);
  }
}

void WorkerPool::workerLoop(std::size_t workerIndex) {
  ActivePoolGuard guard(this, workerIndex);
  std::uint64_t seenGeneration = 0;
  for (;;) {
    Job job{};
    {
      std::unique_lock lock(stateMutex_);
      workCv_.wait(lock, [this, seenGeneration] {
        return shutdown_ || generation_ != seenGeneration;
      });
      if (shutdown_ && generation_ == seenGeneration) {
        return;
      }
      seenGeneration = generation_;
      job = activeJob_;
    }

    runBatches(workerIndex, job);

    {
      std::scoped_lock lock(stateMutex_);
      if (--pendingWorkers_ == 0) {
        doneCv_.notify_one();
      }
    }
  }
}

void WorkerPool::runBatches(std::size_t workerIndex, const Job &job) {
  for (;;) {
    if (hasException_.load(std::memory_order_acquire)) {
      return;
    }
    const std::size_t batch =
        nextBatch_.fetch_add(1, std::memory_order_relaxed);
    if (batch >= job.numBatches) {
      return;
    }
    const std::size_t begin = batch * job.batchSize;
    const std::size_t remaining = job.count - begin;
    const std::size_t end =
        remaining < job.batchSize ? job.count : begin + job.batchSize;
    try {
      job.invoke(job.context, workerIndex, begin, end);
    } catch (...) {
      recordException(std::current_exception());
      return;
    }
  }
}

void WorkerPool::recordException(std::exception_ptr error) noexcept {
  hasException_.store(true, std::memory_order_release);
  std::scoped_lock lock(stateMutex_);
  if (!firstException_) {
    firstException_ = std::move(error);
  }
}

} // namespace nodetool::game
