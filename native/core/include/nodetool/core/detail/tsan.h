// Happens-before annotations for ThreadSanitizer at handoffs that Qt makes:
// a queued call or QThread::finished. Qt is not built with TSan, so its event
// queue lock is invisible. Call NT_TSAN_RELEASE(p) on the sending thread after
// its last write to the handed-off data, and NT_TSAN_ACQUIRE(p) on the receiving
// thread before its first read, with the same address. Both are empty without TSan.
#pragma once

#if defined(__has_feature)
#if __has_feature(thread_sanitizer)
#define NT_TSAN_ENABLED 1
#endif
#endif
#if !defined(NT_TSAN_ENABLED) && defined(__SANITIZE_THREAD__)
#define NT_TSAN_ENABLED 1
#endif

#ifdef NT_TSAN_ENABLED
extern "C" void __tsan_acquire(void* addr);
extern "C" void __tsan_release(void* addr);
#define NT_TSAN_ACQUIRE(addr) __tsan_acquire(const_cast<void*>(static_cast<const volatile void*>(addr)))
#define NT_TSAN_RELEASE(addr) __tsan_release(const_cast<void*>(static_cast<const volatile void*>(addr)))
#else
#define NT_TSAN_ACQUIRE(addr) static_cast<void>(0)
#define NT_TSAN_RELEASE(addr) static_cast<void>(0)
#endif
