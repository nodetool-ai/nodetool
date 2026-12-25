#include "nodetool/realtime/offline.h"
#ifdef NT_REALTIME_LIVE_BENCH
#include "nodetool/realtime/live_bench.h"
#endif
#include <atomic>
#include <iostream>
#include <vector>
#ifndef _WIN32
#include <csignal>
#include <signal.h>
#endif

namespace {
#ifndef _WIN32
// Async-signal-safe cancellation flags set only by POSIX SIGTERM/SIGINT handler.
// POSIX signal handlers carry no user pointer, so lock-free process atomics are
// the only portable signal-safe channel back to offlineMain().
std::atomic<bool> gOfflineCancelRequested{false};
std::atomic<int> gOfflineCancelSignal{0};
static_assert(std::atomic<bool>::is_always_lock_free);
static_assert(std::atomic<int>::is_always_lock_free);

void handleOfflineTerminationSignal(int sig) noexcept {
    gOfflineCancelSignal.store(sig, std::memory_order_relaxed);
    gOfflineCancelRequested.store(true, std::memory_order_release);
}

// Main thread only. Installs POSIX SIGTERM/SIGINT handlers for offline exports
// and restores prior dispositions on scope exit.
class ScopedOfflineSignalGuard {
public:
    ScopedOfflineSignalGuard() noexcept {
        gOfflineCancelRequested.store(false, std::memory_order_relaxed);
        gOfflineCancelSignal.store(0, std::memory_order_relaxed);
        struct sigaction action {};
        action.sa_handler = &handleOfflineTerminationSignal;
        sigemptyset(&action.sa_mask);
        action.sa_flags = SA_RESETHAND | SA_RESTART;
        m_termInstalled = (::sigaction(SIGTERM, &action, &m_oldTerm) == 0);
        m_intInstalled = (::sigaction(SIGINT, &action, &m_oldInt) == 0);
    }
    ~ScopedOfflineSignalGuard() {
        if (m_termInstalled) { (void)::sigaction(SIGTERM, &m_oldTerm, nullptr); }
        if (m_intInstalled) { (void)::sigaction(SIGINT, &m_oldInt, nullptr); }
    }
    ScopedOfflineSignalGuard(const ScopedOfflineSignalGuard&) = delete;
    ScopedOfflineSignalGuard& operator=(const ScopedOfflineSignalGuard&) = delete;

private:
    struct sigaction m_oldTerm {};
    struct sigaction m_oldInt {};
    bool m_termInstalled = false;
    bool m_intInstalled = false;
};
#endif

template<class Character>
int entry(int argc, Character** arguments) {
    try {
        if (argc < 2 || std::filesystem::path(arguments[1]) != "live") { return nt::realtime::offlineMain({}); }
        std::vector<std::string> argv;
        argv.reserve(static_cast<std::size_t>(argc - 2));
        for (int i = 2; i < argc; ++i) {
            const auto utf8 = std::filesystem::path(arguments[i]).u8string();
            argv.emplace_back(utf8.begin(), utf8.end());
        }
#ifdef NT_REALTIME_LIVE_BENCH
        // The browser candidate build compiles this file without the live session.
        if (!argv.empty() && argv[0] == "bench") { return nt::realtime::liveBenchMain(std::span<const std::string>(argv).subspan(1)); }
#endif
#ifndef _WIN32
        ScopedOfflineSignalGuard signalGuard;
        const int rc = nt::realtime::offlineMain(argv, &gOfflineCancelRequested);
        const int sig = gOfflineCancelSignal.load(std::memory_order_acquire);
        if (sig > 0) { return 128 + sig; }
        return rc;
#else
        return nt::realtime::offlineMain(argv);
#endif
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 2;
    }
}
}
#ifdef _WIN32
int wmain(int argc, wchar_t** argv) { return entry(argc, argv); }
#else
int main(int argc, char** argv) { return entry(argc, argv); }
#endif
