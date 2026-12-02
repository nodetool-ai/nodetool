#pragma once

#include <cstddef>

#ifdef __cplusplus
extern "C" {
#endif

// Per-thread lock observation for audio-callback regression tests.
// Thread-safe: each thread owns its own thread-local counters.
void nt_mutex_probe_reset(void);
void nt_mutex_probe_set_active(int active);
void nt_mutex_probe_read(std::size_t* pthreadLocks, std::size_t* unfairLocks, double* maxLockUs);

#ifdef __cplusplus
}
#endif
