#pragma once

// Test-only probe of the bytes that the process heap holds. A leak test
// allocates a payload far larger than the noise of other allocations, drops
// its last owner, and checks that about that many bytes return.

#include <cstddef>

#ifdef __APPLE__
#include <malloc/malloc.h>
#elif defined(__GLIBC__)
#include <malloc.h>
#elif defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

namespace nt::test {

// The bytes in use on the default heap, or 0 where the platform has no probe.
inline std::size_t heapBytesInUse() {
#ifdef __APPLE__
    malloc_statistics_t stats{};
    malloc_zone_statistics(nullptr, &stats);
    return stats.size_in_use;
#elif defined(__GLIBC__)
    const auto info = mallinfo2();
    return info.uordblks + info.hblkhd;
#elif defined(_WIN32)
    // The UCRT allocates from the process heap.
    HEAP_SUMMARY summary{};
    summary.cb = sizeof(summary);
    return HeapSummary(GetProcessHeap(), 0, &summary) ? summary.cbAllocated : 0;
#else
    return 0;
#endif
}

// True when the platform has a heap probe.
inline bool heapProbeAvailable() { return heapBytesInUse() != 0; }

}  // namespace nt::test
