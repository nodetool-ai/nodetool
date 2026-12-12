#include "core/WorkerPool.h"
#include "presentation/AnimationSystem.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <new>
#include <numeric>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#if defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer)
#define GAME_TEST_SANITIZER_ACTIVE 1
#endif
#endif
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
#define GAME_TEST_SANITIZER_ACTIVE 1
#endif

using namespace nodetool::game;

namespace {

std::atomic<bool> gTrackAllocations{false};
std::atomic<std::size_t> gAllocationCount{0};

} // namespace

#if !defined(GAME_TEST_SANITIZER_ACTIVE)
void *operator new(std::size_t size) {
  if (gTrackAllocations.load(std::memory_order_relaxed)) {
    gAllocationCount.fetch_add(1, std::memory_order_relaxed);
  }
  if (void *memory = std::malloc(size == 0 ? 1 : size)) {
    return memory;
  }
  throw std::bad_alloc();
}

void *operator new(std::size_t size, std::align_val_t alignment) {
  if (gTrackAllocations.load(std::memory_order_relaxed)) {
    gAllocationCount.fetch_add(1, std::memory_order_relaxed);
  }
  const std::size_t align =
      std::max<std::size_t>(static_cast<std::size_t>(alignment), sizeof(void *));
  const std::size_t allocSize =
      ((std::max<std::size_t>(size, 1) + align - 1) / align) * align;
  void *memory = nullptr;
#if defined(_WIN32)
  memory = _aligned_malloc(allocSize, align);
#else
  if (posix_memalign(&memory, align, allocSize) != 0) {
    memory = nullptr;
  }
#endif
  if (memory != nullptr) {
    return memory;
  }
  throw std::bad_alloc();
}

void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
void operator delete(void *memory, std::align_val_t) noexcept {
#if defined(_WIN32)
  _aligned_free(memory);
#else
  std::free(memory);
#endif
}
void operator delete(void *memory, std::size_t, std::align_val_t) noexcept {
#if defined(_WIN32)
  _aligned_free(memory);
#else
  std::free(memory);
#endif
}
#endif

namespace nodetool::game {

struct WorkerPoolTestAccess {
  template <typename HookFn, typename BodyFn>
  static void withSpawnHook(std::size_t workerCount, HookFn &&hook,
                            BodyFn &&body) {
    auto &callable = hook;
    using Callable = std::remove_reference_t<decltype(callable)>;
    const auto trampoline = [](void *context, std::size_t workerIndex) {
      (*static_cast<Callable *>(context))(workerIndex);
    };
    WorkerPool pool(workerCount, trampoline, &callable);
    body(pool);
  }
};

} // namespace nodetool::game

namespace {

constexpr float kPi = 3.14159265358979323846f;

// Thread affinity: thread-safe (synchronized by mutex_ and cv_).
class ReusableBarrier {
public:
  explicit ReusableBarrier(std::size_t participantCount)
      : participantCount_(participantCount) {}

  void arriveAndWait() {
    std::unique_lock lock(mutex_);
    const std::uint64_t gen = generation_;
    if (++arrived_ == participantCount_) {
      arrived_ = 0;
      ++generation_;
      cv_.notify_all();
    } else {
      cv_.wait(lock, [this, gen] { return generation_ != gen; });
    }
  }

private:
  std::size_t participantCount_ = 1;
  std::size_t arrived_ = 0;
  std::uint64_t generation_ = 0;
  std::mutex mutex_;
  std::condition_variable cv_;
};

// Thread affinity: thread-safe (synchronized by mutex_ and cv_).
class ResettableEvent {
public:
  void reset() {
    std::scoped_lock lock(mutex_);
    signaled_ = false;
  }

  void signal() {
    {
      std::scoped_lock lock(mutex_);
      signaled_ = true;
    }
    cv_.notify_all();
  }

  void wait() {
    std::unique_lock lock(mutex_);
    cv_.wait(lock, [this] { return signaled_; });
  }

private:
  bool signaled_ = false;
  std::mutex mutex_;
  std::condition_variable cv_;
};

void check(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error("FAILED: " + message);
  }
}

std::array<float, 4> axisAngleQuat(float ax, float ay, float az,
                                   float radians) {
  const float len = std::sqrt(ax * ax + ay * ay + az * az);
  const float half = 0.5f * radians;
  const float s = std::sin(half) / len;
  return {ax * s, ay * s, az * s, std::cos(half)};
}

Matrix4 trsToColumnMajor(const std::array<float, 3> &t,
                         const std::array<float, 4> &q,
                         const std::array<float, 3> &s) {
  const auto [x, y, z, w] = q;
  return {
      (1.0f - 2.0f * y * y - 2.0f * z * z) * s[0],
      (2.0f * x * y + 2.0f * w * z) * s[0],
      (2.0f * x * z - 2.0f * w * y) * s[0],
      0.0f,
      (2.0f * x * y - 2.0f * w * z) * s[1],
      (1.0f - 2.0f * x * x - 2.0f * z * z) * s[1],
      (2.0f * y * z + 2.0f * w * x) * s[1],
      0.0f,
      (2.0f * x * z + 2.0f * w * y) * s[2],
      (2.0f * y * z - 2.0f * w * x) * s[2],
      (1.0f - 2.0f * x * x - 2.0f * y * y) * s[2],
      0.0f,
      t[0],
      t[1],
      t[2],
      1.0f,
  };
}

Matrix4 translationMatrix4(float tx, float ty, float tz) {
  return {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1};
}

float maxAbsDiff(const Affine3x4 &a, const Affine3x4 &b) {
  float worst = 0.0f;
  for (std::size_t i = 0; i < 12; ++i) {
    worst = std::max(worst, std::abs(a.m[i] - b.m[i]));
  }
  return worst;
}

float maxAbsDiffMatrix4(const Affine3x4 &affine, const Matrix4 &colMajor) {
  return maxAbsDiff(affine, affineFromMatrix4(colMajor));
}

// Build a rigged PreparedModel with matching node TRS defaults so
// sampleModel() can evaluate it directly for parity testing.
PreparedModel buildRiggedModel(std::size_t jointCount,
                               std::size_t keyframesPerChannel,
                               bool includeStepAndScale) {
  PreparedModel model;
  model.nodes.resize(jointCount);
  model.roots = {0};

  for (std::size_t i = 0; i < jointCount; ++i) {
    const std::array<float, 3> t =
        (i == 0) ? std::array<float, 3>{0.1f, 0.2f, -0.3f}
                 : std::array<float, 3>{0.0f, 0.35f,
                                        (i % 2 == 0) ? 0.08f : -0.05f};
    const auto q =
        axisAngleQuat(0.2f + 0.1f * static_cast<float>(i % 3), 1.0f, 0.0f,
                      0.05f * static_cast<float>(i % 5));
    const std::array<float, 3> s =
        (i == 2) ? std::array<float, 3>{1.1f, 0.95f, 1.05f}
                 : std::array<float, 3>{1.0f, 1.0f, 1.0f};

    model.nodes[i].local = trsToColumnMajor(t, q, s);
    model.nodes[i].translation = t;
    model.nodes[i].rotation = q;
    model.nodes[i].scale = s;
    model.nodes[i].hasMatrix = false;
    if (i > 0) {
      // Branching humanoid-like tree: spine 0->1->2->3, branches off 2 and 3.
      std::size_t parent = i - 1;
      if (jointCount >= 8 && i == 4) {
        parent = 2;
      } else if (jointCount >= 12 && i == 8) {
        parent = 2;
      } else if (jointCount >= 16 && i == 12) {
        parent = 0;
      } else if (jointCount >= 20 && i == 16) {
        parent = 0;
      }
      model.nodes[parent].children.push_back(static_cast<int>(i));
    }
  }

  // Skin with non-trivial inverseBind matrices.
  ModelSkin skin;
  skin.joints.resize(jointCount);
  skin.inverseBind.resize(jointCount);
  for (std::size_t i = 0; i < jointCount; ++i) {
    skin.joints[i] = static_cast<int>(i);
    skin.inverseBind[i] = translationMatrix4(
        -0.05f * static_cast<float>(i), -0.25f * static_cast<float>(i), 0.02f);
  }
  model.skins.push_back(std::move(skin));

  // Clip 0 ("walk"): root translation + per-joint rotation (+ optional STEP & scale).
  ModelAnimation walk;
  walk.name = "walk";
  const float duration = 1.0f;
  walk.duration = duration;

  auto makeTimes = [&]() {
    std::vector<float> times(keyframesPerChannel);
    for (std::size_t k = 0; k < keyframesPerChannel; ++k) {
      times[k] = duration * static_cast<float>(k) /
                 static_cast<float>(std::max<std::size_t>(1, keyframesPerChannel - 1));
    }
    return times;
  };
  const auto times = makeTimes();

  // Root translation channel.
  {
    AnimationChannel ch;
    ch.node = 0;
    ch.path = "translation";
    ch.interpolation = "LINEAR";
    ch.times = times;
    ch.values.resize(keyframesPerChannel);
    for (std::size_t k = 0; k < keyframesPerChannel; ++k) {
      const float phase = 2.0f * kPi * times[k] / duration;
      ch.values[k] = {0.2f * std::sin(phase), 0.1f * std::cos(phase),
                      -0.3f + 0.5f * times[k], 0.0f};
    }
    walk.channels.push_back(std::move(ch));
  }

  // Per-joint rotation channels (realistic <= 12 deg delta between adjacent keys).
  for (std::size_t i = 0; i < jointCount; ++i) {
    AnimationChannel ch;
    ch.node = static_cast<int>(i);
    ch.path = "rotation";
    ch.interpolation =
        (includeStepAndScale && i == 1) ? "STEP" : "LINEAR";
    ch.times = times;
    ch.values.resize(keyframesPerChannel);
    for (std::size_t k = 0; k < keyframesPerChannel; ++k) {
      const float phase = 2.0f * kPi * times[k] / duration;
      const float angle = 0.18f * std::sin(phase + 0.3f * static_cast<float>(i));
      ch.values[k] =
          axisAngleQuat(1.0f, 0.25f * static_cast<float>(i % 3), 0.1f, angle);
    }
    walk.channels.push_back(std::move(ch));
  }

  if (includeStepAndScale && jointCount > 3) {
    AnimationChannel scaleCh;
    scaleCh.node = 3;
    scaleCh.path = "scale";
    scaleCh.interpolation = "LINEAR";
    scaleCh.times = times;
    scaleCh.values.resize(keyframesPerChannel);
    for (std::size_t k = 0; k < keyframesPerChannel; ++k) {
      const float f = 1.0f + 0.15f * std::sin(2.0f * kPi * times[k]);
      scaleCh.values[k] = {f, 1.0f / f, 1.0f, 0.0f};
    }
    walk.channels.push_back(std::move(scaleCh));
  }
  model.animations.push_back(std::move(walk));

  // Clip 1 ("run"): distinct pose for cross-fade and clip-switch tests.
  ModelAnimation run;
  run.name = "run";
  run.duration = 0.8f;
  {
    AnimationChannel ch;
    ch.node = 0;
    ch.path = "translation";
    ch.interpolation = "LINEAR";
    ch.times = {0.0f, 0.4f, 0.8f};
    ch.values = {{1.0f, 0.5f, 0.0f, 0.0f},
                 {2.0f, 0.8f, 0.2f, 0.0f},
                 {1.0f, 0.5f, 0.0f, 0.0f}};
    run.channels.push_back(std::move(ch));
  }
  if (jointCount > 1) {
    AnimationChannel ch;
    ch.node = 1;
    ch.path = "rotation";
    ch.interpolation = "LINEAR";
    ch.times = {0.0f, 0.4f, 0.8f};
    ch.values = {axisAngleQuat(0.0f, 1.0f, 0.0f, 0.4f),
                 axisAngleQuat(0.0f, 1.0f, 0.0f, -0.4f),
                 axisAngleQuat(0.0f, 1.0f, 0.0f, 0.4f)};
    run.channels.push_back(std::move(ch));
  }
  model.animations.push_back(std::move(run));

  return model;
}

void testWorkerPool() {
  // 1. Single-threaded deterministic mode (zero deadlock).
  {
    WorkerPool pool(1);
    check(pool.workerCount() == 1, "WorkerPool(1) count");
    std::vector<int> values(100, 0);
    pool.parallelFor(values.size(), 16, [&](std::size_t begin, std::size_t end) {
      for (std::size_t i = begin; i < end; ++i) {
        values[i] = static_cast<int>(i * 3 + 1);
      }
    });
    for (std::size_t i = 0; i < values.size(); ++i) {
      check(values[i] == static_cast<int>(i * 3 + 1),
            "WorkerPool(1) parallelFor output mismatch");
    }
  }

  // 2. Multi-threaded fork-join with non-multiple batch sizes and empty/zero no-ops.
  {
    WorkerPool pool(4);
    check(pool.workerCount() == 4, "WorkerPool(4) count");
    pool.parallelFor(0, 16, [](std::size_t, std::size_t) {
      throw std::runtime_error("should not run for count == 0");
    });
    pool.parallelFor(10, 16, {});

    constexpr std::size_t kCount = 500;
    std::vector<std::atomic<int>> hits(kCount);
    for (auto &h : hits) {
      h.store(0, std::memory_order_relaxed);
    }
    pool.parallelFor(kCount, 16, [&](std::size_t begin, std::size_t end) {
      for (std::size_t i = begin; i < end; ++i) {
        hits[i].fetch_add(1, std::memory_order_relaxed);
      }
    });
    for (std::size_t i = 0; i < kCount; ++i) {
      check(hits[i].load(std::memory_order_relaxed) == 1,
            "WorkerPool(4) each element visited exactly once");
    }

    // 3. Re-entrant parallelFor does not deadlock.
    std::atomic<int> nestedSum{0};
    pool.parallelFor(32, 8, [&](std::size_t begin, std::size_t end) {
      pool.parallelFor(end - begin, 2, [&](std::size_t nb, std::size_t ne) {
        for (std::size_t k = nb; k < ne; ++k) {
          nestedSum.fetch_add(1, std::memory_order_relaxed);
        }
      });
    });
    check(nestedSum.load() == 32, "WorkerPool re-entrant call completed");

    // 4. Exception propagation joins all in-flight batches and leaves pool reusable.
    std::atomic<int> completedBeforeThrow{0};
    bool caught = false;
    try {
      pool.parallelFor(128, 8, [&](std::size_t begin, std::size_t end) {
        if (begin == 32) {
          throw std::runtime_error("intentional worker error");
        }
        completedBeforeThrow.fetch_add(static_cast<int>(end - begin),
                                       std::memory_order_relaxed);
      });
    } catch (const std::runtime_error &err) {
      caught = (std::string(err.what()) == "intentional worker error");
    }
    check(caught, "WorkerPool propagated worker exception");

    int afterRecovery = 0;
    pool.parallelFor(16, 4, [&](std::size_t begin, std::size_t end) {
      (void)begin;
      (void)end;
    });
    std::atomic<int> recoveryCount{0};
    pool.parallelFor(64, 8, [&](std::size_t begin, std::size_t end) {
      recoveryCount.fetch_add(static_cast<int>(end - begin),
                              std::memory_order_relaxed);
    });
    afterRecovery = recoveryCount.load();
    check(afterRecovery == 64, "WorkerPool reusable after exception");
  }
}

void testWorkerPoolConcurrentExternalSerialization() {
  auto runConcurrentPair = [](WorkerPool &pool, std::size_t countA,
                              std::size_t batchA, std::size_t countB,
                              std::size_t batchB, bool expectOnlyWorker0,
                              const std::string &label) {
    constexpr std::size_t kRounds = 64;
    ReusableBarrier roundStart(2);
    ReusableBarrier roundEnd(2);
    ResettableEvent worker0Entered;

    std::atomic<int> worker0Active{0};
    std::atomic<bool> overlapDetected{false};
    std::atomic<bool> unexpectedWorkerIndex{false};
    std::atomic<std::size_t> worker0Entries{0};

    // Non-atomic per-worker scratch storage: any concurrent entry on worker 0
    // corrupts counts and triggers a ThreadSanitizer data race.
    std::uint64_t worker0Scratch = 0;
    std::vector<std::uint64_t> perWorkerItems(pool.workerCount(), 0);

    auto exerciseWorker0 = [&]() {
      const int prev = worker0Active.fetch_add(1, std::memory_order_acq_rel);
      if (prev != 0) {
        overlapDetected.store(true, std::memory_order_relaxed);
      }
      worker0Entries.fetch_add(1, std::memory_order_relaxed);
      std::uint64_t acc = worker0Scratch;
      for (int step = 0; step < 512; ++step) {
        acc += 1;
        if (worker0Active.load(std::memory_order_acquire) != 1) {
          overlapDetected.store(true, std::memory_order_relaxed);
        }
      }
      worker0Scratch = acc;
      const int beforeSub =
          worker0Active.fetch_sub(1, std::memory_order_acq_rel);
      if (beforeSub != 1) {
        overlapDetected.store(true, std::memory_order_relaxed);
      }
    };

    auto runCaller = [&](bool isCallerA) {
      const std::size_t myCount = isCallerA ? countA : countB;
      const std::size_t myBatch = isCallerA ? batchA : batchB;
      for (std::size_t round = 0; round < kRounds; ++round) {
        const bool iSignalFirst = ((round % 2 == 0) == isCallerA);
        if (isCallerA) {
          worker0Entered.reset();
        }
        roundStart.arriveAndWait();

        if (!iSignalFirst) {
          worker0Entered.wait();
        }

        std::atomic<bool> signaledThisRound{false};
        pool.parallelForIndexed(
            myCount, myBatch,
            [&](std::size_t workerIndex, std::size_t begin, std::size_t end) {
              if (workerIndex >= perWorkerItems.size() ||
                  (expectOnlyWorker0 && workerIndex != 0)) {
                unexpectedWorkerIndex.store(true, std::memory_order_relaxed);
                return;
              }
              if (workerIndex == 0) {
                if (iSignalFirst &&
                    !signaledThisRound.exchange(true,
                                                 std::memory_order_acq_rel)) {
                  // Enter worker 0, wake the peer while holding callMutex_,
                  // then complete bounded non-atomic scratch work.
                  const int prev =
                      worker0Active.fetch_add(1, std::memory_order_acq_rel);
                  if (prev != 0) {
                    overlapDetected.store(true, std::memory_order_relaxed);
                  }
                  worker0Entries.fetch_add(1, std::memory_order_relaxed);
                  worker0Entered.signal();
                  std::uint64_t acc = worker0Scratch;
                  for (int step = 0; step < 512; ++step) {
                    acc += 1;
                    if (worker0Active.load(std::memory_order_acquire) != 1) {
                      overlapDetected.store(true, std::memory_order_relaxed);
                    }
                  }
                  worker0Scratch = acc;
                  const int beforeSub =
                      worker0Active.fetch_sub(1, std::memory_order_acq_rel);
                  if (beforeSub != 1) {
                    overlapDetected.store(true, std::memory_order_relaxed);
                  }
                } else {
                  exerciseWorker0();
                }
              }
              perWorkerItems[workerIndex] += static_cast<std::uint64_t>(end - begin);
            });

        // Guarantee the peer wakes even if background workers consumed every
        // batch of a multi-batch dispatch before worker 0 claimed one.
        if (iSignalFirst) {
          worker0Entered.signal();
        }
        roundEnd.arriveAndWait();
      }
    };

    {
      std::jthread threadA([&] { runCaller(true); });
      std::jthread threadB([&] { runCaller(false); });
    }

    check(!overlapDetected.load(std::memory_order_acquire),
          label + ": worker 0 overlapped between concurrent external callers");
    check(!unexpectedWorkerIndex.load(std::memory_order_acquire),
          label + ": unexpected worker index observed");
    const std::size_t entries = worker0Entries.load(std::memory_order_acquire);
    check(entries > 0, label + ": worker 0 executed at least once");
    check(worker0Scratch == static_cast<std::uint64_t>(entries) * 512u,
          label + ": non-atomic worker 0 scratch count mismatch");
    const std::uint64_t totalItems = std::accumulate(
        perWorkerItems.begin(), perWorkerItems.end(), std::uint64_t{0});
    check(totalItems == static_cast<std::uint64_t>(kRounds) *
                            static_cast<std::uint64_t>(countA + countB),
          label + ": total processed items mismatch");
  };

  // (a1) Multi-batch + single-batch concurrent external dispatches on WorkerPool(4).
  {
    WorkerPool pool(4);
    runConcurrentPair(pool, 128, 4, 8, 16, false,
                      "WorkerPool(4) multi-batch + single-batch");
  }

  // (a2) Single-batch + single-batch concurrent external dispatches on WorkerPool(4).
  {
    WorkerPool pool(4);
    runConcurrentPair(pool, 8, 16, 12, 16, true,
                      "WorkerPool(4) single-batch + single-batch");
  }

  // (a3) Concurrent external dispatches on WorkerPool(1).
  {
    WorkerPool pool(1);
    runConcurrentPair(pool, 64, 8, 8, 16, true,
                      "WorkerPool(1) multi-batch + single-batch");
    runConcurrentPair(pool, 8, 16, 12, 16, true,
                      "WorkerPool(1) single-batch + single-batch");
  }

  // (a4) 4-thread mixed stress on WorkerPool(4) and WorkerPool(1).
  for (const std::size_t poolWorkers : {std::size_t{4}, std::size_t{1}}) {
    WorkerPool pool(poolWorkers);
    constexpr std::size_t kCallers = 4;
    constexpr std::size_t kRounds = 48;
    ReusableBarrier barrier(kCallers);
    std::atomic<int> worker0Active{0};
    std::atomic<bool> overlapDetected{false};
    std::uint64_t worker0Scratch = 0;
    std::vector<std::uint64_t> perWorkerItems(pool.workerCount(), 0);
    std::atomic<std::size_t> worker0Entries{0};

    {
      std::vector<std::jthread> callers;
      callers.reserve(kCallers);
      for (std::size_t tid = 0; tid < kCallers; ++tid) {
        callers.emplace_back([&, tid] {
          const bool singleBatch = (tid % 2 == 1);
          const std::size_t count = singleBatch ? 8 : 64;
          const std::size_t batch = singleBatch ? 16 : 8;
          for (std::size_t round = 0; round < kRounds; ++round) {
            barrier.arriveAndWait();
            pool.parallelForIndexed(
                count, batch,
                [&](std::size_t workerIndex, std::size_t begin,
                    std::size_t end) {
                  if (workerIndex == 0) {
                    const int prev =
                        worker0Active.fetch_add(1, std::memory_order_acq_rel);
                    if (prev != 0) {
                      overlapDetected.store(true, std::memory_order_relaxed);
                    }
                    worker0Entries.fetch_add(1, std::memory_order_relaxed);
                    for (int step = 0; step < 128; ++step) {
                      worker0Scratch += 1;
                    }
                    const int beforeSub =
                        worker0Active.fetch_sub(1, std::memory_order_acq_rel);
                    if (beforeSub != 1) {
                      overlapDetected.store(true, std::memory_order_relaxed);
                    }
                  }
                  perWorkerItems[workerIndex] +=
                      static_cast<std::uint64_t>(end - begin);
                });
          }
        });
      }
    }

    check(!overlapDetected.load(std::memory_order_acquire),
          "4-thread mixed stress worker 0 overlap on WorkerPool(" +
              std::to_string(poolWorkers) + ")");
    check(worker0Scratch ==
              static_cast<std::uint64_t>(
                  worker0Entries.load(std::memory_order_acquire)) *
                  128u,
          "4-thread mixed stress worker 0 scratch mismatch on WorkerPool(" +
              std::to_string(poolWorkers) + ")");
    const std::uint64_t totalItems = std::accumulate(
        perWorkerItems.begin(), perWorkerItems.end(), std::uint64_t{0});
    check(totalItems == static_cast<std::uint64_t>(kRounds) * (64u * 2u + 8u * 2u),
          "4-thread mixed stress total items mismatch on WorkerPool(" +
              std::to_string(poolWorkers) + ")");
  }
}

void testWorkerPoolReentrantInlineAndRecovery() {
  // (b1) Re-entrant multi-batch and single-batch from inside single-batch on WorkerPool(4).
  {
    WorkerPool pool(4);
    std::vector<int> nestedMultiHits(32, 0);
    std::vector<int> nestedSingleHits(4, 0);
    std::size_t nestedParallelForTotal = 0;
    bool allIndicesPreserved = true;

    pool.parallelForIndexed(
        4, 16, [&](std::size_t outerIdx, std::size_t ob, std::size_t oe) {
          allIndicesPreserved = allIndicesPreserved && (outerIdx == 0);
          (void)ob;
          (void)oe;

          // Nested multi-batch dispatch: would deadlock on callMutex_ if
          // ActivePoolGuard(this, 0) were not installed before the inline path.
          pool.parallelForIndexed(
              nestedMultiHits.size(), 4,
              [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                allIndicesPreserved =
                    allIndicesPreserved && (innerIdx == outerIdx);
                for (std::size_t i = ib; i < ie; ++i) {
                  nestedMultiHits[i] += 1;
                }
              });

          // Nested single-batch dispatch.
          pool.parallelForIndexed(
              nestedSingleHits.size(), 16,
              [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                allIndicesPreserved =
                    allIndicesPreserved && (innerIdx == outerIdx);
                for (std::size_t i = ib; i < ie; ++i) {
                  nestedSingleHits[i] += 1;
                }
              });

          // Nested parallelFor.
          pool.parallelFor(16, 4, [&](std::size_t ib, std::size_t ie) {
            nestedParallelForTotal += (ie - ib);
          });
        });

    check(allIndicesPreserved,
          "WorkerPool(4) single-batch re-entrant calls preserved worker index 0");
    for (const int h : nestedMultiHits) {
      check(h == 1, "WorkerPool(4) single-batch nested multi-batch hit once");
    }
    for (const int h : nestedSingleHits) {
      check(h == 1, "WorkerPool(4) single-batch nested single-batch hit once");
    }
    check(nestedParallelForTotal == 16,
          "WorkerPool(4) single-batch nested parallelFor completed");
  }

  // (b2) Re-entrant dispatches from inside WorkerPool(1) (both multi-batch and single-batch).
  {
    WorkerPool pool(1);
    bool allIndicesPreserved = true;
    std::vector<int> outerHits(16, 0);
    std::size_t nestedMultiTotal = 0;
    std::size_t nestedSingleTotal = 0;

    pool.parallelForIndexed(
        outerHits.size(), 4,
        [&](std::size_t outerIdx, std::size_t ob, std::size_t oe) {
          allIndicesPreserved = allIndicesPreserved && (outerIdx == 0);
          for (std::size_t i = ob; i < oe; ++i) {
            outerHits[i] += 1;
          }
          pool.parallelForIndexed(
              24, 4, [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                allIndicesPreserved =
                    allIndicesPreserved && (innerIdx == outerIdx);
                nestedMultiTotal += (ie - ib);
              });
          pool.parallelForIndexed(
              4, 16, [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                allIndicesPreserved =
                    allIndicesPreserved && (innerIdx == outerIdx);
                nestedSingleTotal += (ie - ib);
              });
        });

    check(allIndicesPreserved,
          "WorkerPool(1) multi-batch re-entrant calls preserved worker index 0");
    for (const int h : outerHits) {
      check(h == 1, "WorkerPool(1) outer element visited once");
    }
    check(nestedMultiTotal == std::size_t{4} * std::size_t{24},
          "WorkerPool(1) nested multi-batch item count");
    check(nestedSingleTotal == std::size_t{4} * std::size_t{4},
          "WorkerPool(1) nested single-batch item count");

    // Outer single-batch on WorkerPool(1) -> nested multi-batch.
    std::size_t singleOuterNestedTotal = 0;
    pool.parallelForIndexed(
        4, 16, [&](std::size_t outerIdx, std::size_t, std::size_t) {
          allIndicesPreserved = allIndicesPreserved && (outerIdx == 0);
          pool.parallelForIndexed(
              20, 5, [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                allIndicesPreserved =
                    allIndicesPreserved && (innerIdx == outerIdx);
                singleOuterNestedTotal += (ie - ib);
              });
        });
    check(allIndicesPreserved && singleOuterNestedTotal == 20,
          "WorkerPool(1) single-batch re-entrant multi-batch succeeded");
  }

  // (b3) Re-entrant dispatches from inside multi-batch on WorkerPool(4) preserve each worker's index,
  // and nested dispatch onto a second WorkerPool restores the outer pool's worker index.
  {
    WorkerPool poolA(4);
    WorkerPool poolB(2);
    std::atomic<bool> mismatch{false};
    std::atomic<std::size_t> totalNested{0};

    poolA.parallelForIndexed(
        128, 4, [&](std::size_t outerIdx, std::size_t ob, std::size_t oe) {
          (void)ob;
          (void)oe;
          poolA.parallelForIndexed(
              16, 4, [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                if (innerIdx != outerIdx) {
                  mismatch.store(true, std::memory_order_relaxed);
                }
                totalNested.fetch_add(ie - ib, std::memory_order_relaxed);
              });
          poolA.parallelForIndexed(
              3, 8, [&](std::size_t innerIdx, std::size_t ib, std::size_t ie) {
                if (innerIdx != outerIdx) {
                  mismatch.store(true, std::memory_order_relaxed);
                }
                totalNested.fetch_add(ie - ib, std::memory_order_relaxed);
              });
          // Cross-pool dispatch into poolB must get worker index 0 on poolB
          // and restore poolA's active worker context on return.
          poolB.parallelForIndexed(
              4, 16, [&](std::size_t bIdx, std::size_t, std::size_t) {
                if (bIdx != 0) {
                  mismatch.store(true, std::memory_order_relaxed);
                }
              });
          poolA.parallelForIndexed(
              4, 16, [&](std::size_t restoredIdx, std::size_t, std::size_t) {
                if (restoredIdx != outerIdx) {
                  mismatch.store(true, std::memory_order_relaxed);
                }
              });
        });

    check(!mismatch.load(std::memory_order_acquire),
          "WorkerPool(4) multi-batch and cross-pool re-entrancy preserved worker index");
    check(totalNested.load(std::memory_order_acquire) ==
              std::size_t{32} * std::size_t{16 + 3},
          "WorkerPool(4) multi-batch nested item count");
  }

  // (b4) Exception from inline external dispatch releases callMutex_ and restores TLS guard.
  for (const std::size_t workers : {std::size_t{4}, std::size_t{1}}) {
    WorkerPool pool(workers);
    bool caught = false;
    try {
      pool.parallelForIndexed(
          4, 16, [&](std::size_t, std::size_t, std::size_t) {
            throw std::runtime_error("inline dispatch failure");
          });
    } catch (const std::runtime_error &err) {
      caught = (std::string(err.what()) == "inline dispatch failure");
    }
    check(caught, "Inline external dispatch propagated exception");

    // Verify another thread can acquire callMutex_ and dispatch without deadlock.
    std::atomic<std::size_t> otherThreadCount{0};
    {
      std::jthread other([&] {
        pool.parallelForIndexed(
            32, 4, [&](std::size_t, std::size_t begin, std::size_t end) {
              otherThreadCount.fetch_add(end - begin, std::memory_order_relaxed);
            });
      });
    }
    check(otherThreadCount.load() == 32,
          "WorkerPool remained usable from another thread after inline exception");

    // Verify same thread can dispatch cleanly too.
    std::atomic<std::size_t> sameThreadCount{0};
    pool.parallelForIndexed(
        32, 4, [&](std::size_t, std::size_t begin, std::size_t end) {
          sameThreadCount.fetch_add(end - begin, std::memory_order_relaxed);
        });
    check(sameThreadCount.load() == 32,
          "WorkerPool remained usable from same thread after inline exception");
  }

  // (b5) A2-F6: Nested cross-pool A -> B -> A re-entry preserves pool A's worker index
  // without deadlocking on single-worker and multi-worker pools.
  for (const std::size_t workers : {std::size_t{1}, std::size_t{4}}) {
    WorkerPool poolA(workers);
    WorkerPool poolB(1);
    std::atomic<bool> idxMismatch{false};
    std::atomic<std::size_t> deepCount{0};

    poolA.parallelForIndexed(
        16, 4, [&](std::size_t idxA, std::size_t, std::size_t) {
          poolB.parallelForIndexed(
              4, 4, [&](std::size_t, std::size_t, std::size_t) {
                poolA.parallelForIndexed(
                    8, 4, [&](std::size_t reenteredIdxA, std::size_t b, std::size_t e) {
                      if (reenteredIdxA != idxA) {
                        idxMismatch.store(true, std::memory_order_relaxed);
                      }
                      deepCount.fetch_add(e - b, std::memory_order_relaxed);
                    });
              });
        });
    check(!idxMismatch.load(std::memory_order_acquire),
          "A2-F6: A -> B -> A nested dispatch preserved pool A worker index");
    check(deepCount.load(std::memory_order_acquire) == 4 * 8,
          "A2-F6: A -> B -> A nested dispatch completed all inner work");
  }

  // (b6) A2-F6: Concurrent cross-pool AB / BA callbacks do not AB/BA deadlock.
  {
    WorkerPool poolA(2);
    WorkerPool poolB(2);
    std::atomic<std::size_t> completed{0};
    for (int iter = 0; iter < 40; ++iter) {
      std::atomic<int> arrived{0};
      std::jthread t1([&] {
        poolA.parallelForIndexed(
            4, 4, [&](std::size_t, std::size_t, std::size_t) {
              arrived.fetch_add(1, std::memory_order_acq_rel);
              while (arrived.load(std::memory_order_acquire) < 2) {
                std::this_thread::yield();
              }
              poolB.parallelForIndexed(
                  8, 4, [&](std::size_t, std::size_t b, std::size_t e) {
                    completed.fetch_add(e - b, std::memory_order_relaxed);
                  });
            });
      });
      std::jthread t2([&] {
        poolB.parallelForIndexed(
            4, 4, [&](std::size_t, std::size_t, std::size_t) {
              arrived.fetch_add(1, std::memory_order_acq_rel);
              while (arrived.load(std::memory_order_acquire) < 2) {
                std::this_thread::yield();
              }
              poolA.parallelForIndexed(
                  8, 4, [&](std::size_t, std::size_t b, std::size_t e) {
                    completed.fetch_add(e - b, std::memory_order_relaxed);
                  });
            });
      });
    }
    check(completed.load(std::memory_order_acquire) == 40 * 16,
          "A2-F6: concurrent cross-pool AB/BA dispatches completed without deadlock");
  }
}

void testWorkerPoolPartialConstructionFailure() {
  // (c1) Failure at worker 1 (0 background threads started), 2, 3, and 4
  // across repeated iterations to exercise workers both before and after
  // entering workCv_.wait().
  for (std::size_t failAt = 1; failAt <= 4; ++failAt) {
    const std::size_t iterations = (failAt == 1) ? 2 : 16;
    for (std::size_t iter = 0; iter < iterations; ++iter) {
      bool bodyRan = false;
      bool caughtExpected = false;
      std::size_t hookCalls = 0;

      try {
        WorkerPoolTestAccess::withSpawnHook(
            5,
            [&](std::size_t workerIndex) {
              ++hookCalls;
              if (workerIndex == failAt) {
                throw std::system_error(
                    std::make_error_code(
                        std::errc::resource_unavailable_try_again),
                    "simulated worker thread spawn failure");
              }
            },
            [&](WorkerPool &) { bodyRan = true; });
      } catch (const std::system_error &err) {
        caughtExpected =
            (err.code() == std::errc::resource_unavailable_try_again);
      }

      check(caughtExpected,
            "Partial worker creation propagated std::system_error at worker " +
                std::to_string(failAt));
      check(!bodyRan,
            "Partial worker creation did not enter pool body on failure");
      check(hookCalls == failAt,
            "Partial worker creation invoked hook expected number of times");
    }
  }

  // (c2) Arbitrary non-system_error exception also cleans up started workers cleanly.
  {
    bool caught = false;
    try {
      WorkerPoolTestAccess::withSpawnHook(
          4,
          [](std::size_t workerIndex) {
            if (workerIndex == 3) {
              throw std::runtime_error("simulated non-system_error failure");
            }
          },
          [](WorkerPool &) {});
    } catch (const std::runtime_error &err) {
      caught = (std::string(err.what()) ==
                "simulated non-system_error failure");
    }
    check(caught, "Partial worker creation propagated std::runtime_error");
  }

  // (c3) Sanity check: non-throwing hook produces a healthy pool.
  {
    std::size_t spawned = 0;
    std::atomic<std::size_t> total{0};
    WorkerPoolTestAccess::withSpawnHook(
        4, [&](std::size_t) { ++spawned; },
        [&](WorkerPool &pool) {
          check(pool.workerCount() == 4, "Hooked WorkerPool(4) count");
          pool.parallelFor(64, 8, [&](std::size_t begin, std::size_t end) {
            total.fetch_add(end - begin, std::memory_order_relaxed);
          });
        });
    check(spawned == 3, "Hook observed all 3 background worker spawns");
    check(total.load() == 64, "Hooked WorkerPool executed all items");
  }
}

void testSampleModelParity() {
  const PreparedModel model = buildRiggedModel(8, 16, true);
  AnimationWorkspace ws;
  std::vector<Affine3x4> palette(model.skins[0].joints.size());

  const std::array<double, 7> sampleTimes = {0.0, 0.08, 0.25, 0.5, 0.73, 1.37,
                                             2.62};
  for (const bool loop : {true, false}) {
    for (const double t : sampleTimes) {
      const ModelPose ref = sampleModel(model, 0, t, loop);

      AnimationEvalRequest req{};
      req.model = &model;
      req.skinIndex = 0;
      req.clipIndex = 0;
      req.time = t;
      req.loop = loop;
      AnimationSystem::evaluateSkinPalette(model, req, palette, ws);

      for (std::size_t j = 0; j < palette.size(); ++j) {
        const float err = maxAbsDiffMatrix4(palette[j], ref.joints[0][j]);
        check(err < 1e-4f, "sampleModel parity joint " + std::to_string(j) +
                               " at t=" + std::to_string(t) +
                               " loop=" + std::to_string(loop) +
                               " err=" + std::to_string(err));
      }

      // Also verify clipName lookup matches clipIndex == 0 bit-for-bit.
      std::vector<Affine3x4> byNamePalette(palette.size());
      AnimationEvalRequest byNameReq = req;
      byNameReq.clipIndex = AnimationEvalRequest::kInvalidClip;
      byNameReq.clipName = "walk";
      AnimationSystem::evaluateSkinPalette(model, byNameReq, byNamePalette, ws);
      check(byNamePalette == palette, "clipName lookup matches clipIndex");

      // Also verify evaluateJointWorld parity with sampleModel().world.
      for (std::size_t n = 0; n < model.nodes.size(); ++n) {
        const Affine3x4 world = AnimationSystem::evaluateJointWorld(
            model, req, static_cast<int>(n), ws);
        const float err = maxAbsDiffMatrix4(world, ref.world[n]);
        check(err < 1e-4f, "evaluateJointWorld parity node " +
                               std::to_string(n) + " err=" +
                               std::to_string(err));
      }
    }
  }
}

void testInterpolationAndAntipodalNlerp() {
  PreparedModel model;
  model.nodes.resize(3);
  model.roots = {0, 1, 2};
  for (auto &n : model.nodes) {
    n.local = identityMatrix();
  }

  // Node 0: STEP translation.
  // Node 1: LINEAR antipodal quaternion nlerp (0 deg -> -rotZ(90 deg), dot < 0).
  // Node 2: CUBICSPLINE translation & rotation.
  ModelAnimation clip;
  clip.name = "interp";
  clip.duration = 2.0f;

  // STEP channel.
  {
    AnimationChannel ch;
    ch.node = 0;
    ch.path = "translation";
    ch.interpolation = "STEP";
    ch.times = {0.0f, 1.0f, 2.0f};
    ch.values = {{1.0f, 2.0f, 3.0f, 0.0f},
                 {10.0f, 20.0f, 30.0f, 0.0f},
                 {50.0f, 60.0f, 70.0f, 0.0f}};
    clip.channels.push_back(std::move(ch));
  }

  // Antipodal LINEAR rotation channel: q0 = identity, q1 = -rotZ(pi/2).
  const auto q0 = std::array<float, 4>{0.0f, 0.0f, 0.0f, 1.0f};
  const auto qPos = axisAngleQuat(0.0f, 0.0f, 1.0f, kPi * 0.5f);
  const auto qNeg =
      std::array<float, 4>{-qPos[0], -qPos[1], -qPos[2], -qPos[3]};
  {
    AnimationChannel ch;
    ch.node = 1;
    ch.path = "rotation";
    ch.interpolation = "LINEAR";
    ch.times = {0.0f, 1.0f, 2.0f};
    // 0 -> 1: antipodal 90 deg; 1 -> 2: exact opposite -qNeg (same orientation).
    ch.values = {q0, qNeg, qPos};
    clip.channels.push_back(std::move(ch));
  }

  // CUBICSPLINE translation & rotation on node 2 (glTF 2.0 [in, val, out] layout).
  const std::array<float, 4> tIn0{0, 0, 0, 0}, tV0{1, 0, 0, 0}, tOut0{2, 1, 0, 0};
  const std::array<float, 4> tIn1{-1, 2, 0, 0}, tV1{5, 4, 2, 0}, tOut1{0, 0, 0, 0};
  {
    AnimationChannel ch;
    ch.node = 2;
    ch.path = "translation";
    ch.interpolation = "CUBICSPLINE";
    ch.times = {0.0f, 2.0f};
    ch.values = {tIn0, tV0, tOut0, tIn1, tV1, tOut1};
    clip.channels.push_back(std::move(ch));
  }
  const auto rV0 = std::array<float, 4>{0.0f, 0.0f, 0.0f, 1.0f};
  const auto rOut0 = std::array<float, 4>{0.0f, 0.5f, 0.0f, 0.0f};
  const auto rIn1 = std::array<float, 4>{0.0f, 0.25f, 0.0f, 0.0f};
  const auto rV1 = axisAngleQuat(0.0f, 1.0f, 0.0f, kPi * 0.5f);
  {
    AnimationChannel ch;
    ch.node = 2;
    ch.path = "rotation";
    ch.interpolation = "CUBICSPLINE";
    ch.times = {0.0f, 2.0f};
    ch.values = {{0, 0, 0, 0}, rV0, rOut0, rIn1, rV1, {0, 0, 0, 0}};
    clip.channels.push_back(std::move(ch));
  }
  model.animations.push_back(std::move(clip));

  AnimationWorkspace ws;
  AnimationEvalRequest req{};
  req.model = &model;
  req.clipIndex = 0;
  req.loop = false;

  // Verify STEP holds key 0 at t=0.999 and jumps to key 1 at t=1.0.
  req.time = 0.999;
  const Affine3x4 stepBefore = AnimationSystem::evaluateJointWorld(model, req, 0, ws);
  check(std::abs(stepBefore.m[3] - 1.0f) < 1e-6f &&
            std::abs(stepBefore.m[7] - 2.0f) < 1e-6f &&
            std::abs(stepBefore.m[11] - 3.0f) < 1e-6f,
        "STEP holds left keyframe before boundary");

  req.time = 1.0;
  const Affine3x4 stepAt = AnimationSystem::evaluateJointWorld(model, req, 0, ws);
  check(std::abs(stepAt.m[3] - 10.0f) < 1e-6f &&
            std::abs(stepAt.m[7] - 20.0f) < 1e-6f &&
            std::abs(stepAt.m[11] - 30.0f) < 1e-6f,
        "STEP switches at boundary");

  // Verify shortest-arc antipodal nlerp at t=0.5 (should be +45 deg around Z, NOT -135 deg!).
  req.time = 0.5;
  const Affine3x4 rotHalf = AnimationSystem::evaluateJointWorld(model, req, 1, ws);
  const float c45 = std::cos(kPi * 0.25f);
  const float s45 = std::sin(kPi * 0.25f);
  // Row 0 of rotZ(+45): [cos, -sin, 0, 0]; Row 1: [sin, cos, 0, 0]
  check(std::abs(rotHalf.m[0] - c45) < 1e-5f &&
            std::abs(rotHalf.m[1] - (-s45)) < 1e-5f &&
            std::abs(rotHalf.m[4] - s45) < 1e-5f &&
            std::abs(rotHalf.m[5] - c45) < 1e-5f,
        "Antipodal nlerp takes shortest arc (+45 deg)");

  // Verify exact opposite quaternions qNeg -> qPos at t=1.5 remain +90 deg (no zero-norm NaN!).
  req.time = 1.5;
  const Affine3x4 rotSame = AnimationSystem::evaluateJointWorld(model, req, 1, ws);
  check(std::abs(rotSame.m[0] - 0.0f) < 1e-5f &&
            std::abs(rotSame.m[1] - (-1.0f)) < 1e-5f &&
            std::abs(rotSame.m[4] - 1.0f) < 1e-5f &&
            std::abs(rotSame.m[5] - 0.0f) < 1e-5f,
        "Exact opposite quaternions nlerp safely without cancellation");

  // Verify CUBICSPLINE at t=0.5 (dt = 2.0, s = 0.25).
  req.time = 0.5;
  const Affine3x4 cubic = AnimationSystem::evaluateJointWorld(model, req, 2, ws);
  const float dt = 2.0f;
  const float s = 0.25f;
  const float s2 = s * s;
  const float s3 = s2 * s;
  const float h00 = 2.0f * s3 - 3.0f * s2 + 1.0f;
  const float h10 = (s3 - 2.0f * s2 + s) * dt;
  const float h01 = -2.0f * s3 + 3.0f * s2;
  const float h11 = (s3 - s2) * dt;
  const float expTx = h00 * tV0[0] + h10 * tOut0[0] + h01 * tV1[0] + h11 * tIn1[0];
  const float expTy = h00 * tV0[1] + h10 * tOut0[1] + h01 * tV1[1] + h11 * tIn1[1];
  const float expTz = h00 * tV0[2] + h10 * tOut0[2] + h01 * tV1[2] + h11 * tIn1[2];
  check(std::abs(cubic.m[3] - expTx) < 1e-5f &&
            std::abs(cubic.m[7] - expTy) < 1e-5f &&
            std::abs(cubic.m[11] - expTz) < 1e-5f,
        "CUBICSPLINE translation matches glTF 2.0 Hermite formula");

  std::array<float, 4> expQ{};
  for (int k = 0; k < 4; ++k) {
    expQ[k] = h00 * rV0[k] + h10 * rOut0[k] + h01 * rV1[k] + h11 * rIn1[k];
  }
  const float qNorm = std::sqrt(expQ[0] * expQ[0] + expQ[1] * expQ[1] +
                                expQ[2] * expQ[2] + expQ[3] * expQ[3]);
  for (float &c : expQ) {
    c /= qNorm;
  }
  const Affine3x4 expectedCubic =
      affineFromMatrix4(trsToColumnMajor({expTx, expTy, expTz}, expQ, {1, 1, 1}));
  check(maxAbsDiff(cubic, expectedCubic) < 1e-5f,
        "CUBICSPLINE rotation matches glTF 2.0 normalized Hermite quaternion");
}

void testCursorCacheBitIdentical() {
  const PreparedModel model = buildRiggedModel(12, 20, true);
  AnimationWorkspace ws;
  AnimationCursorState cursor;

  // Steady forward, loop wrap, large forward jump, backward seeks, clip switch.
  struct SampleStep {
    std::size_t clip;
    double time;
    bool loop;
  };
  const std::vector<SampleStep> sequence = {
      {0, 0.00, true},  {0, 0.03, true},  {0, 0.06, true},  {0, 0.12, true},
      {0, 0.18, true},  {0, 0.45, true},  {0, 0.72, true},  {0, 0.99, true},
      {0, 1.02, true},  // loop wrap to ~0.02
      {0, 1.07, true},  {0, 0.85, true},  // backward seek
      {0, 0.31, true},  // another backward seek
      {0, 0.00, true},  // seek to start
      {0, 1.50, false}, // clamped past end
      {1, 0.25, true},  // switch to clip 1
      {1, 0.65, true},  {0, 0.55, true},  // switch back to clip 0
  };

  std::vector<Affine3x4> cachedOut(model.skins[0].joints.size());
  std::vector<Affine3x4> freshOut(model.skins[0].joints.size());

  for (std::size_t stepIdx = 0; stepIdx < sequence.size(); ++stepIdx) {
    const auto &s = sequence[stepIdx];
    AnimationEvalRequest reqCached{};
    reqCached.model = &model;
    reqCached.skinIndex = 0;
    reqCached.clipIndex = s.clip;
    reqCached.time = s.time;
    reqCached.loop = s.loop;
    reqCached.cursor = &cursor;

    AnimationEvalRequest reqFresh = reqCached;
    reqFresh.cursor = nullptr;

    AnimationSystem::evaluateSkinPalette(model, reqCached, cachedOut, ws);
    AnimationSystem::evaluateSkinPalette(model, reqFresh, freshOut, ws);

    check(cachedOut == freshOut,
          "Cursor cache bit-identical at step " + std::to_string(stepIdx));
  }
}

void testClipCrossFade() {
  PreparedModel model;
  model.nodes.resize(2);
  model.roots = {0};
  model.nodes[0].local = identityMatrix();
  model.nodes[0].children = {1};
  model.nodes[1].local = translationMatrix4(0.0f, 1.0f, 0.0f);

  ModelSkin skin;
  skin.joints = {0, 1};
  skin.inverseBind = {identityMatrix(), identityMatrix()};
  model.skins.push_back(std::move(skin));

  // Clip 0: root translates to (0, 0, 0), rotates 0 deg, scales (1, 1, 1);
  //         child translates to (0, 2, 0).
  ModelAnimation clipA;
  clipA.name = "A";
  clipA.duration = 1.0f;
  clipA.channels.push_back(AnimationChannel{
      0, "translation", "LINEAR", {0.0f, 1.0f}, {{0, 0, 0, 0}, {0, 0, 0, 0}}});
  clipA.channels.push_back(AnimationChannel{
      0, "rotation", "LINEAR", {0.0f, 1.0f}, {{0, 0, 0, 1}, {0, 0, 0, 1}}});
  clipA.channels.push_back(AnimationChannel{
      0, "scale", "LINEAR", {0.0f, 1.0f}, {{1, 1, 1, 0}, {1, 1, 1, 0}}});
  clipA.channels.push_back(AnimationChannel{
      1, "translation", "LINEAR", {0.0f, 1.0f}, {{0, 2, 0, 0}, {0, 2, 0, 0}}});
  model.animations.push_back(std::move(clipA));

  // Clip 1: root translates to (4, 2, -2), rotates +90 deg Z (antipodal sign!),
  //         scales (3, 5, 1); child NOT animated (stays at rest (0, 1, 0)).
  const auto q90 = axisAngleQuat(0.0f, 0.0f, 1.0f, kPi * 0.5f);
  const std::array<float, 4> q90Neg{-q90[0], -q90[1], -q90[2], -q90[3]};
  ModelAnimation clipB;
  clipB.name = "B";
  clipB.duration = 1.0f;
  clipB.channels.push_back(AnimationChannel{
      0, "translation", "LINEAR", {0.0f, 1.0f}, {{4, 2, -2, 0}, {4, 2, -2, 0}}});
  clipB.channels.push_back(
      AnimationChannel{0, "rotation", "LINEAR", {0.0f, 1.0f}, {q90Neg, q90Neg}});
  clipB.channels.push_back(AnimationChannel{
      0, "scale", "LINEAR", {0.0f, 1.0f}, {{3, 5, 1, 0}, {3, 5, 1, 0}}});
  model.animations.push_back(std::move(clipB));

  AnimationWorkspace ws;
  std::vector<Affine3x4> onlyA(2), onlyB(2), fade0(2), fadeHalf(2), fade1(2);

  AnimationEvalRequest reqA{};
  reqA.model = &model;
  reqA.clipIndex = 0;
  reqA.time = 0.5;
  AnimationSystem::evaluateSkinPalette(model, reqA, onlyA, ws);

  AnimationEvalRequest reqB{};
  reqB.model = &model;
  reqB.clipIndex = 1;
  reqB.time = 0.5;
  AnimationSystem::evaluateSkinPalette(model, reqB, onlyB, ws);

  AnimationEvalRequest fadeReq = reqA;
  fadeReq.crossFadeClipIndex = 1;
  fadeReq.crossFadeTime = 0.5;

  fadeReq.crossFadeWeight = 0.0f;
  AnimationSystem::evaluateSkinPalette(model, fadeReq, fade0, ws);
  check(fade0 == onlyA, "Cross-fade weight 0.0 matches clip A bit-for-bit");

  fadeReq.crossFadeWeight = 1.0f;
  AnimationSystem::evaluateSkinPalette(model, fadeReq, fade1, ws);
  check(fade1 == onlyB, "Cross-fade weight 1.0 matches clip B bit-for-bit");

  fadeReq.crossFadeWeight = 0.5f;
  AnimationSystem::evaluateSkinPalette(model, fadeReq, fadeHalf, ws);

  // Expected root at w=0.5: t=(2, 1, -1), rot=+45 deg Z, s=(2, 3, 1).
  const auto q45 = axisAngleQuat(0.0f, 0.0f, 1.0f, kPi * 0.25f);
  const Affine3x4 expectedRoot = affineFromMatrix4(
      trsToColumnMajor({2.0f, 1.0f, -1.0f}, q45, {2.0f, 3.0f, 1.0f}));
  // Expected child local at w=0.5: blended between clip A (0,2,0) and rest (0,1,0) -> (0,1.5,0).
  const Affine3x4 expectedChildLocal =
      affineFromMatrix4(translationMatrix4(0.0f, 1.5f, 0.0f));
  const Affine3x4 expectedChildWorld =
      multiplyAffine(expectedRoot, expectedChildLocal);

  check(maxAbsDiff(fadeHalf[0], expectedRoot) < 1e-5f,
        "Cross-fade weight 0.5 root TRS blend matches expected");
  check(maxAbsDiff(fadeHalf[1], expectedChildWorld) < 1e-5f,
        "Cross-fade weight 0.5 child blends toward rest pose when absent in clip B");

  // Verify evaluateJointWorld matches full-skeleton cross-fade bit-for-bit.
  const Affine3x4 lazyChild =
      AnimationSystem::evaluateJointWorld(model, fadeReq, 1, ws);
  check(maxAbsDiff(lazyChild, fadeHalf[1]) < 1e-6f,
        "evaluateJointWorld matches cross-fade full skeleton");
}

void testOffscreenCulling() {
  const PreparedModel model = buildRiggedModel(4, 8, false);
  const std::size_t joints = model.skins[0].joints.size();

  Affine3x4 sentinel{};
  sentinel.m.fill(999.0f);
  std::vector<Affine3x4> palette(3 * joints, sentinel);

  AnimationCursorState cursor0, cursor1, cursor2;
  std::vector<AnimationEvalRequest> requests(3);
  for (std::size_t i = 0; i < 3; ++i) {
    requests[i].model = &model;
    requests[i].skinIndex = 0;
    requests[i].clipIndex = 0;
    requests[i].time = 0.35;
    requests[i].paletteOffset = i * joints;
    requests[i].paletteCount = joints;
  }
  requests[0].visible = true;
  requests[0].updateWhenOffscreen = false;
  requests[0].cursor = &cursor0;

  requests[1].visible = false;
  requests[1].updateWhenOffscreen = false;
  requests[1].cursor = &cursor1;

  requests[2].visible = false;
  requests[2].updateWhenOffscreen = true;
  requests[2].cursor = &cursor2;

  std::vector<AnimationWorkspace> workspaces;
  const AnimationBatchResult stats =
      AnimationSystem::evaluateBatch(requests, palette, workspaces, nullptr);

  check(stats.evaluated == 2 && stats.culled == 1,
        "Offscreen culling reports 2 evaluated and 1 culled");

  for (std::size_t j = 0; j < joints; ++j) {
    check(!(palette[j] == sentinel), "Visible item was evaluated");
    check(palette[joints + j] == sentinel,
          "Culled offscreen item left palette untouched");
    check(!(palette[2 * joints + j] == sentinel),
          "Offscreen item with updateWhenOffscreen=true was evaluated");
  }
  check(cursor1.channelCursors.empty(),
        "Culled offscreen item did not touch cursor cache");
  check(std::equal(palette.begin(), palette.begin() + static_cast<std::ptrdiff_t>(joints),
                   palette.begin() + static_cast<std::ptrdiff_t>(2 * joints)),
        "updateWhenOffscreen item matches visible item bit-for-bit");
}

void testZeroAllocAndThreadDeterminism() {
  const PreparedModel model = buildRiggedModel(24, 16, true);
  constexpr std::size_t kChars = 128;
  const std::size_t joints = model.skins[0].joints.size();

  std::vector<AnimationCursorState> cursors1(kChars);
  std::vector<AnimationCursorState> cursors4(kChars);
  std::vector<AnimationEvalRequest> reqs1(kChars);
  std::vector<AnimationEvalRequest> reqs4(kChars);

  for (std::size_t i = 0; i < kChars; ++i) {
    auto &r = reqs1[i];
    r.model = &model;
    r.skinIndex = 0;
    r.clipIndex = 0;
    r.time = 0.01 * static_cast<double>(i);
    r.loop = true;
    r.crossFadeClipIndex = (i % 4 == 0) ? 1 : AnimationEvalRequest::kInvalidClip;
    r.crossFadeTime = 0.02 * static_cast<double>(i);
    r.crossFadeWeight = (i % 4 == 0) ? 0.35f : 0.0f;
    r.paletteOffset = i * joints;
    r.paletteCount = joints;
    r.visible = (i % 10 != 0);
    r.updateWhenOffscreen = (i % 20 == 0);
    r.cursor = &cursors1[i];

    reqs4[i] = r;
    reqs4[i].cursor = &cursors4[i];
  }

  std::vector<Affine3x4> palette1(kChars * joints);
  std::vector<Affine3x4> palette4(kChars * joints);
  std::vector<AnimationWorkspace> ws1;
  std::vector<AnimationWorkspace> ws4;

  WorkerPool pool1(1);
  WorkerPool pool4(4);

  // Warmup frame: allocates workspaces and cursor vectors once.
  const auto res1 = AnimationSystem::evaluateBatch(reqs1, palette1, ws1, &pool1);
  const auto res4 = AnimationSystem::evaluateBatch(reqs4, palette4, ws4, &pool4);
  check(res1 == res4, "1-thread and 4-thread batch stats match");
  check(palette1 == palette4,
        "1-thread and 4-thread palettes are bit-for-bit identical");

  // Record workspace capacities after warmup.
  const std::size_t wsCountBefore = ws4.size();
  std::vector<std::size_t> worldCapsBefore;
  worldCapsBefore.reserve(ws4.size());
  for (const auto &ws : ws4) {
    worldCapsBefore.push_back(ws.worldMatrices.capacity());
  }

  // Steady-state frames: must perform ZERO heap allocations!
  gAllocationCount.store(0, std::memory_order_relaxed);
  gTrackAllocations.store(true, std::memory_order_release);
  try {
    for (int frame = 0; frame < 20; ++frame) {
      for (std::size_t i = 0; i < kChars; ++i) {
        reqs4[i].time += 1.0 / 60.0;
        reqs4[i].crossFadeTime += 1.0 / 60.0;
      }
      AnimationSystem::evaluateBatch(reqs4, palette4, ws4, &pool4);
    }
  } catch (...) {
    gTrackAllocations.store(false, std::memory_order_release);
    throw;
  }
  gTrackAllocations.store(false, std::memory_order_release);
  const std::size_t steadyAllocs =
      gAllocationCount.load(std::memory_order_acquire);

  check(ws4.size() == wsCountBefore, "Workspace count stayed constant");
  for (std::size_t i = 0; i < ws4.size(); ++i) {
    check(ws4[i].worldMatrices.capacity() == worldCapsBefore[i],
          "Workspace capacity stayed constant in steady state");
  }
#if !defined(GAME_TEST_SANITIZER_ACTIVE)
  check(steadyAllocs == 0, "Steady-state evaluateBatch performed " +
                               std::to_string(steadyAllocs) +
                               " heap allocations (expected 0)");
#else
  (void)steadyAllocs;
#endif

  // Advance reqs1 by the exact same 20 frames and verify bit-identical parity!
  for (int frame = 0; frame < 20; ++frame) {
    for (std::size_t i = 0; i < kChars; ++i) {
      reqs1[i].time += 1.0 / 60.0;
      reqs1[i].crossFadeTime += 1.0 / 60.0;
    }
    AnimationSystem::evaluateBatch(reqs1, palette1, ws1, &pool1);
  }
  check(palette1 == palette4,
        "1-thread and 4-thread palettes remain bit-identical after 20 frames");
}

void testJointWorldMatchesFullSkeleton24() {
  const PreparedModel model = buildRiggedModel(24, 16, true);
  AnimationWorkspace ws;

  AnimationEvalRequest req{};
  req.model = &model;
  req.skinIndex = 0;
  req.clipIndex = 0;
  req.time = 0.42;
  req.loop = true;

  const ModelPose ref = sampleModel(model, 0, req.time, req.loop);
  for (std::size_t i = 0; i < model.nodes.size(); ++i) {
    const Affine3x4 world = AnimationSystem::evaluateJointWorld(
        model, req, static_cast<int>(i), ws);
    const float err = maxAbsDiffMatrix4(world, ref.world[i]);
    check(err < 1e-4f, "24-joint evaluateJointWorld matches sampleModel node " +
                           std::to_string(i) + " err=" + std::to_string(err));
  }

  // Invalid nodeIndex must throw std::out_of_range.
  bool threw = false;
  try {
    (void)AnimationSystem::evaluateJointWorld(model, req, -1, ws);
  } catch (const std::out_of_range &) {
    threw = true;
  }
  check(threw, "evaluateJointWorld throws on negative nodeIndex");

  threw = false;
  try {
    (void)AnimationSystem::evaluateJointWorld(
        model, req, static_cast<int>(model.nodes.size()), ws);
  } catch (const std::out_of_range &) {
    threw = true;
  }
  check(threw, "evaluateJointWorld throws on out-of-range nodeIndex");
}

void testBenchmark1000Characters24Joints() {
  const PreparedModel model = buildRiggedModel(24, 16, false);
  constexpr std::size_t kCharacters = 1000;
  constexpr std::size_t kJoints = 24;

  std::vector<AnimationCursorState> cursors(kCharacters);
  std::vector<AnimationEvalRequest> requests(kCharacters);
  for (std::size_t i = 0; i < kCharacters; ++i) {
    auto &r = requests[i];
    r.model = &model;
    r.skinIndex = 0;
    r.clipIndex = 0;
    r.time = 0.001 * static_cast<double>(i);
    r.loop = true;
    r.paletteOffset = i * kJoints;
    r.paletteCount = kJoints;
    r.cursor = &cursors[i];
    r.visible = true;
  }

  std::vector<Affine3x4> palette(kCharacters * kJoints);
  std::vector<AnimationWorkspace> workspaces;
  WorkerPool pool; // default bounded worker count: clamp(hw, 1, 8)

  // Warmup frames.
  for (int i = 0; i < 3; ++i) {
    for (auto &r : requests) {
      r.time += 1.0 / 60.0;
    }
    AnimationSystem::evaluateBatch(requests, palette, workspaces, &pool);
  }

  constexpr int kMeasuredFrames = 30;
  std::vector<double> frameMs;
  frameMs.reserve(kMeasuredFrames);
  for (int f = 0; f < kMeasuredFrames; ++f) {
    for (auto &r : requests) {
      r.time += 1.0 / 60.0;
    }
    const auto t0 = std::chrono::steady_clock::now();
    const auto stats =
        AnimationSystem::evaluateBatch(requests, palette, workspaces, &pool);
    const auto t1 = std::chrono::steady_clock::now();
    check(stats.evaluated == kCharacters && stats.culled == 0,
          "Benchmark evaluated all 1000 characters");
    const double ms =
        std::chrono::duration<double, std::milli>(t1 - t0).count();
    frameMs.push_back(ms);
  }

  std::sort(frameMs.begin(), frameMs.end());
  const double medianMs = frameMs[frameMs.size() / 2];
  const double minMs = frameMs.front();
  const double meanMs =
      std::accumulate(frameMs.begin(), frameMs.end(), 0.0) /
      static_cast<double>(frameMs.size());

  std::cout << "[Benchmark] 1,000 x 24-joint characters on WorkerPool("
            << pool.workerCount() << "): median=" << medianMs
            << " ms, min=" << minMs << " ms, mean=" << meanMs << " ms\n";

  // Verify finite output.
  for (const auto &mat : palette) {
    for (const float v : mat.m) {
      check(std::isfinite(v), "Benchmark produced non-finite joint matrix");
    }
  }

#if defined(GAME_TEST_SANITIZER_ACTIVE) || !defined(NDEBUG)
  // Sanitizer instrumentation and unoptimized Debug (-O0) builds run
  // significantly slower than Release on shared CI runners.
  constexpr double kMaxMedianMs = 25.0;
#else
  constexpr double kMaxMedianMs = 2.0;
#endif
  check(medianMs < kMaxMedianMs,
        "1,000-character median evaluation exceeded " +
            std::to_string(kMaxMedianMs) + " ms budget: " +
            std::to_string(medianMs) + " ms");
}

} // namespace

int main() {
  try {
    testWorkerPool();
    testWorkerPoolConcurrentExternalSerialization();
    testWorkerPoolReentrantInlineAndRecovery();
    testWorkerPoolPartialConstructionFailure();
    testSampleModelParity();
    testInterpolationAndAntipodalNlerp();
    testCursorCacheBitIdentical();
    testClipCrossFade();
    testOffscreenCulling();
    testZeroAllocAndThreadDeterminism();
    testJointWorldMatchesFullSkeleton24();
    testBenchmark1000Characters24Joints();
    std::cout << "AnimationSystemTest: ALL PASSED\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
