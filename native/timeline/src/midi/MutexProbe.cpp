#include "MutexProbe.h"

#include <atomic>
#include <cstdint>
#include <cstdlib>

#if defined(__APPLE__) && !defined(NT_SANITIZED)
#include <os/lock.h>
#include <pthread.h>
#include <time.h>

namespace {
struct ThreadProbeState {
    bool active = false;
    std::size_t pthreadLocks = 0;
    std::size_t unfairLocks = 0;
    double maxLockUs = 0.0;
};

// native-rules #14: test interposer TLS key initialized once at load time.
std::atomic<bool> g_keyReady{false};
pthread_key_t g_key{};

void freeState(void* p) {
    std::free(p);  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): C TLS destructor inside lock interposer
}

__attribute__((constructor))
void initProbeKey() {
    if (pthread_key_create(&g_key, freeState) == 0) {
        g_keyReady.store(true, std::memory_order_release);
    }
}

ThreadProbeState* getStateOrNull() noexcept {
    if (!g_keyReady.load(std::memory_order_acquire)) {
        return nullptr;
    }
    return static_cast<ThreadProbeState*>(pthread_getspecific(g_key));
}

ThreadProbeState* ensureState() noexcept {
    if (!g_keyReady.load(std::memory_order_acquire)) {
        return nullptr;
    }
    if (auto* existing = static_cast<ThreadProbeState*>(pthread_getspecific(g_key))) {
        return existing;
    }
    auto* created = static_cast<ThreadProbeState*>(std::calloc(1, sizeof(ThreadProbeState)));  // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): avoids C++ operator new inside interposer
    if (created) {
        pthread_setspecific(g_key, created);
    }
    return created;
}

int observedPthreadMutexLock(pthread_mutex_t* mutex) {
    auto* st = getStateOrNull();
    if (!st || !st->active) {
        return pthread_mutex_lock(mutex);
    }
    const std::uint64_t t0 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    const int rc = pthread_mutex_lock(mutex);
    const std::uint64_t t1 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    ++st->pthreadLocks;
    const double us = static_cast<double>(t1 - t0) / 1000.0;
    if (us > st->maxLockUs) { st->maxLockUs = us; }
    return rc;
}

int observedPthreadMutexTrylock(pthread_mutex_t* mutex) {
    auto* st = getStateOrNull();
    if (!st || !st->active) {
        return pthread_mutex_trylock(mutex);
    }
    const std::uint64_t t0 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    const int rc = pthread_mutex_trylock(mutex);
    const std::uint64_t t1 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    ++st->pthreadLocks;
    const double us = static_cast<double>(t1 - t0) / 1000.0;
    if (us > st->maxLockUs) { st->maxLockUs = us; }
    return rc;
}

void observedOsUnfairLockLock(os_unfair_lock_t lock) {
    auto* st = getStateOrNull();
    if (!st || !st->active) {
        os_unfair_lock_lock(lock);
        return;
    }
    const std::uint64_t t0 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    os_unfair_lock_lock(lock);
    const std::uint64_t t1 = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    ++st->unfairLocks;
    const double us = static_cast<double>(t1 - t0) / 1000.0;
    if (us > st->maxLockUs) { st->maxLockUs = us; }
}

struct InterposeEntry {
    const void* replacement;
    const void* original;
};

__attribute__((used, section("__DATA,__interpose")))
const InterposeEntry kInterposeEntries[] = {
    {reinterpret_cast<const void*>(&observedPthreadMutexLock), reinterpret_cast<const void*>(&pthread_mutex_lock)},
    {reinterpret_cast<const void*>(&observedPthreadMutexTrylock), reinterpret_cast<const void*>(&pthread_mutex_trylock)},
    {reinterpret_cast<const void*>(&observedOsUnfairLockLock), reinterpret_cast<const void*>(&os_unfair_lock_lock)},
};
}  // namespace

extern "C" {
void nt_mutex_probe_reset(void) {
    if (auto* st = ensureState()) {
        st->active = false;
        st->pthreadLocks = 0;
        st->unfairLocks = 0;
        st->maxLockUs = 0.0;
    }
}

void nt_mutex_probe_set_active(int active) {
    if (auto* st = ensureState()) {
        st->active = active != 0;
    }
}

void nt_mutex_probe_read(std::size_t* pthreadLocks, std::size_t* unfairLocks, double* maxLockUs) {
    auto* st = getStateOrNull();
    if (pthreadLocks) { *pthreadLocks = st ? st->pthreadLocks : 0; }
    if (unfairLocks) { *unfairLocks = st ? st->unfairLocks : 0; }
    if (maxLockUs) { *maxLockUs = st ? st->maxLockUs : 0.0; }
}
}
#else
extern "C" {
void nt_mutex_probe_reset(void) {}
void nt_mutex_probe_set_active(int) {}
void nt_mutex_probe_read(std::size_t* pthreadLocks, std::size_t* unfairLocks, double* maxLockUs) {
    if (pthreadLocks) { *pthreadLocks = 0; }
    if (unfairLocks) { *unfairLocks = 0; }
    if (maxLockUs) { *maxLockUs = 0.0; }
}
}
#endif
