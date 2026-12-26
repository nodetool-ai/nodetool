// Verify headers compile cleanly when Qt's `emit` macro is active.
#define emit
#include <nodetool/datastore/change_bus.h>
#include <nodetool/datastore/datastore.h>
#include <nodetool/datastore/writer_lock.h>
#undef emit

#include <nodetool/module_runtime.h>

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <stop_token>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <cerrno>
#include <csignal>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace {

namespace fs = std::filesystem;
using namespace nodetool;
using namespace nodetool::datastore;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

#if defined(__has_feature)
#if __has_feature(thread_sanitizer) || __has_feature(address_sanitizer)
constexpr int kSlow = 10;
#else
constexpr int kSlow = 1;
#endif
#else
constexpr int kSlow = 1;
#endif

int failures = 0;
#define CHECK(cond)                                                                       \
    do {                                                                                  \
        if (!(cond)) {                                                                    \
            ++failures;                                                                   \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
        }                                                                                 \
    } while (0)

std::int64_t currentPid() noexcept {
#ifdef _WIN32
    return static_cast<std::int64_t>(::GetCurrentProcessId());
#else
    return static_cast<std::int64_t>(::getpid());
#endif
}

std::string pathToUtf8(const fs::path& path) {
    const auto u8 = path.u8string();
    return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

std::string readText(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

void writeFile(const fs::path& path, const std::string& content) {
    std::ofstream out(path, std::ios::binary);
    out << content;
}

bool waitForFile(const fs::path& path, std::chrono::milliseconds timeout) {
    const auto deadline = Clock::now() + timeout;
    while (Clock::now() < deadline) {
        std::error_code ec;
        if (fs::exists(path, ec)) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return false;
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

Bytes bytesOf(std::string_view text) {
    const auto view = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

// Move-only RAII child process handle. Owning test thread only.
class ChildProcess {
public:
    ChildProcess() noexcept = default;
#ifdef _WIN32
    explicit ChildProcess(HANDLE handle) noexcept : m_handle(handle) {}
#else
    explicit ChildProcess(pid_t pid) noexcept : m_pid(pid) {}
#endif
    ~ChildProcess() {
        if (valid()) (void)wait();
    }
    ChildProcess(const ChildProcess&) = delete;
    ChildProcess& operator=(const ChildProcess&) = delete;
    ChildProcess(ChildProcess&& other) noexcept
#ifdef _WIN32
        : m_handle(std::exchange(other.m_handle, nullptr)) {}
#else
        : m_pid(std::exchange(other.m_pid, -1)) {}
#endif
    ChildProcess& operator=(ChildProcess&& other) noexcept {
        if (this != &other) {
            if (valid()) (void)wait();
#ifdef _WIN32
            m_handle = std::exchange(other.m_handle, nullptr);
#else
            m_pid = std::exchange(other.m_pid, -1);
#endif
        }
        return *this;
    }

    bool valid() const noexcept {
#ifdef _WIN32
        return m_handle != nullptr;
#else
        return m_pid > 0;
#endif
    }

    int wait() noexcept {
#ifdef _WIN32
        if (m_handle == nullptr) return -1;
        const HANDLE h = std::exchange(m_handle, nullptr);
        const DWORD waited = ::WaitForSingleObject(h, INFINITE);
        DWORD exitCode = 1;
        const bool ok = (waited == WAIT_OBJECT_0) && (::GetExitCodeProcess(h, &exitCode) != 0);
        (void)::CloseHandle(h);
        return ok ? static_cast<int>(exitCode) : -1;
#else
        if (m_pid <= 0) return -1;
        const pid_t pid = std::exchange(m_pid, -1);
        int status = 0;
        while (::waitpid(pid, &status, 0) < 0) {
            if (errno != EINTR) return -1;
        }
        return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
#endif
    }

    bool terminateAndWait() noexcept {
#ifdef _WIN32
        if (m_handle == nullptr) return false;
        const HANDLE h = std::exchange(m_handle, nullptr);
        const bool terminated = (::TerminateProcess(h, 1) != 0);
        (void)::WaitForSingleObject(h, INFINITE);
        (void)::CloseHandle(h);
        return terminated;
#else
        if (m_pid <= 0) return false;
        const pid_t pid = std::exchange(m_pid, -1);
        const bool killed = (::kill(pid, SIGKILL) == 0);
        int status = 0;
        while (::waitpid(pid, &status, 0) < 0) {
            if (errno != EINTR) break;
        }
        return killed;
#endif
    }

private:
#ifdef _WIN32
    HANDLE m_handle = nullptr;
#else
    pid_t m_pid = -1;
#endif
};

#ifdef _WIN32
std::wstring utf8ToWide(std::string_view text) {
    if (text.empty()) return {};
    const int needed = ::MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<std::size_t>(needed), L'\0');
    (void)::MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed);
    return out;
}

std::wstring quoteWindowsArg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) {
        return arg;
    }
    std::wstring quoted = L"\"";
    std::size_t backslashes = 0;
    for (const wchar_t ch : arg) {
        if (ch == L'\\') {
            ++backslashes;
        } else if (ch == L'"') {
            quoted.append(backslashes * 2 + 1, L'\\');
            quoted.push_back(L'"');
            backslashes = 0;
        } else {
            quoted.append(backslashes, L'\\');
            quoted.push_back(ch);
            backslashes = 0;
        }
    }
    quoted.append(backslashes * 2, L'\\');
    quoted.push_back(L'"');
    return quoted;
}
#endif

std::optional<ChildProcess> spawnProcess(const std::vector<std::string>& args) {
    if (args.empty()) return std::nullopt;
#ifdef _WIN32
    std::wstring cmdLine;
    for (std::size_t i = 0; i < args.size(); ++i) {
        if (i > 0) cmdLine.push_back(L' ');
        cmdLine += quoteWindowsArg(utf8ToWide(args[i]));
    }
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    std::vector<wchar_t> mutableCmd(cmdLine.begin(), cmdLine.end());
    mutableCmd.push_back(L'\0');
    if (!::CreateProcessW(nullptr, mutableCmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si,
                          &pi)) {
        return std::nullopt;
    }
    (void)::CloseHandle(pi.hThread);
    return ChildProcess(pi.hProcess);
#else
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (const auto& arg : args) argv.push_back(const_cast<char*>(arg.c_str()));
    argv.push_back(nullptr);
    pid_t pid = -1;
    if (::posix_spawn(&pid, argv[0], nullptr, nullptr, argv.data(), environ) != 0) return std::nullopt;
    return ChildProcess(pid);
#endif
}

// Thread-safe queue receiver driven from the test thread.
class ManualReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            m_queue.push(std::move(fn));
        }
        m_cv.notify_all();
    }
    bool waitAndDrainOne(std::chrono::milliseconds timeout) {
        std::function<void()> fn;
        {
            std::unique_lock lock(m_mutex);
            if (!m_cv.wait_for(lock, timeout, [this] { return !m_queue.empty(); })) return false;
            fn = std::move(m_queue.front());
            m_queue.pop();
        }
        fn();
        return true;
    }
    std::size_t drainAll() {
        std::size_t count = 0;
        for (;;) {
            std::function<void()> fn;
            {
                std::lock_guard lock(m_mutex);
                if (m_queue.empty()) break;
                fn = std::move(m_queue.front());
                m_queue.pop();
            }
            fn();
            ++count;
        }
        return count;
    }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::queue<std::function<void()>> m_queue;
};

// ============================================================================
// WriterLock tests
// ============================================================================

void testWriterLockBasic(const fs::path& dir) {
    CHECK(!WriterLock::acquire(fs::path{}).has_value());

    {
        auto acquired = WriterLock::acquire(dir, "inst-basic", "nodetool-chat");
        CHECK(acquired.has_value());
        if (!acquired) return;
        WriterLock lock = std::move(acquired).value();
        CHECK(lock.isLocked());
        CHECK(static_cast<bool>(lock));
        CHECK(lock.path() == dir / WriterLock::kFileName);

        const auto meta = Json::parse(readText(lock.path()), nullptr, false);
        CHECK(meta.is_object());
        CHECK(meta.value("instanceId", std::string{}) == "inst-basic");
        CHECK(meta.value("appName", std::string{}) == "nodetool-chat");
        CHECK(meta.contains("pid") && meta["pid"].is_number_integer());
        CHECK(meta.contains("acquiredAtMs") && meta["acquiredAtMs"].is_number_integer());

        lock.release();
        CHECK(!lock.isLocked());
        lock.release();  // idempotent
        CHECK(fs::exists(dir / WriterLock::kFileName));
    }

    // Move semantics transfer ownership cleanly.
    const fs::path dirA = dir / "move-a";
    const fs::path dirB = dir / "move-b";
    auto a = WriterLock::acquire(dirA, "inst-a");
    auto b = WriterLock::acquire(dirB, "inst-b");
    CHECK(a.has_value() && b.has_value());
    if (!a || !b) return;
    WriterLock lockA = std::move(a).value();
    WriterLock movedA(std::move(lockA));
    CHECK(movedA.isLocked());
    CHECK(!WriterLock::acquire(dirA).has_value());

    movedA = std::move(b).value();
    CHECK(movedA.isLocked());
    CHECK(movedA.path() == dirB / WriterLock::kFileName);
    CHECK(WriterLock::acquire(dirA).has_value());
    auto busyB = WriterLock::acquire(dirB);
    CHECK(!busyB.has_value() && busyB.error().code == Errc::Busy);
}

void testWriterLockContention(const fs::path& dir, const std::string& selfPath) {
    // 1. In-process contention with appName + PID and PID-only formatting.
    {
        auto first = WriterLock::acquire(dir, "holder-1", "nodetool-chat");
        CHECK(first.has_value());
        if (!first) return;

        auto second = WriterLock::acquire(dir, "holder-2", "nodetool-timeline");
        CHECK(!second.has_value());
        CHECK(second.error().code == Errc::Busy);
        CHECK(second.error().subject == "writer_locked");
        CHECK(!second.error().retryable);
        CHECK(second.error().message.find("Database is already open in another app") != std::string::npos);
        CHECK(second.error().message.find("Close the other app and try again.") != std::string::npos);
        const std::string expected = "Database is already open in another app (nodetool-chat, PID " +
                                     std::to_string(currentPid()) + "). Close the other app and try again.";
        CHECK(second.error().message == expected);
        first.value().release();

        auto noApp = WriterLock::acquire(dir, "holder-no-app");
        CHECK(noApp.has_value());
        auto blocked = WriterLock::acquire(dir, "holder-3");
        CHECK(!blocked.has_value() && blocked.error().code == Errc::Busy);
        const std::string expectedPidOnly = "Database is already open in another app (PID " +
                                            std::to_string(currentPid()) + "). Close the other app and try again.";
        CHECK(blocked.error().message == expectedPidOnly);
    }

    // 2. Cross-process contention.
    const fs::path ready = dir / "child.ready";
    const fs::path release = dir / "child.release";
    auto child = spawnProcess({selfPath, "--hold", pathToUtf8(dir), pathToUtf8(ready), pathToUtf8(release),
                               "child-writer", "nodetool-timeline"});
    CHECK(child.has_value());
    if (!child) return;
    CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

    auto blocked = WriterLock::acquire(dir, "parent-writer", "nodetool-chat");
    CHECK(!blocked.has_value());
    CHECK(blocked.error().code == Errc::Busy);
    CHECK(blocked.error().subject == "writer_locked");
    CHECK(!blocked.error().retryable);
    CHECK(blocked.error().message.find("nodetool-timeline, PID ") != std::string::npos);

    writeFile(release, "go");
    CHECK(child->wait() == 0);

    auto parentLock = WriterLock::acquire(dir, "parent-writer");
    CHECK(parentLock.has_value());
    auto tryChild = spawnProcess({selfPath, "--try", pathToUtf8(dir)});
    CHECK(tryChild.has_value());
    if (tryChild) CHECK(tryChild->wait() == 2);

    parentLock.value().release();
    auto tryChildOk = spawnProcess({selfPath, "--try", pathToUtf8(dir)});
    CHECK(tryChildOk.has_value());
    if (tryChildOk) CHECK(tryChildOk->wait() == 0);
}

void testWriterLockCrash(const fs::path& dir, const std::string& selfPath) {
    // 1. Abrupt _Exit releases OS advisory lock.
    {
        const fs::path ready = dir / "crash.ready";
        auto child = spawnProcess({selfPath, "--hold-crash", pathToUtf8(dir), pathToUtf8(ready), "crashed-writer"});
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));
        CHECK(child->wait() == 0);
        CHECK(WriterLock::acquire(dir, "recovered").has_value());
    }
    // 2. Hard termination (SIGKILL / TerminateProcess) releases OS advisory lock.
    {
        const fs::path ready = dir / "kill.ready";
        const fs::path release = dir / "kill.release";
        auto child = spawnProcess(
            {selfPath, "--hold", pathToUtf8(dir), pathToUtf8(ready), pathToUtf8(release), "killed-writer"});
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));
        CHECK(child->terminateAndWait());
        CHECK(WriterLock::acquire(dir, "recovered-after-kill").has_value());
    }
}

void testWriterLockSymlink(const fs::path& dir) {
    const fs::path victim = dir / "victim.txt";
    const std::string sentinel = "DO-NOT-TRUNCATE\n";
    writeFile(victim, sentinel);

    const fs::path lockPath = dir / WriterLock::kFileName;
    std::error_code ec;
    fs::remove(lockPath, ec);
    fs::create_symlink(victim, lockPath, ec);
    if (!ec) {
        auto refused = WriterLock::acquire(dir, "symlink-attacker");
        CHECK(!refused.has_value());
        CHECK(refused.error().code == Errc::Invalid);
        CHECK(readText(victim) == sentinel);

        fs::remove(lockPath, ec);
        const fs::path dangling = dir / "dangling-target.txt";
        fs::create_symlink(dangling, lockPath, ec);
        CHECK(!ec);
        auto danglingRefused = WriterLock::acquire(dir, "dangling");
        CHECK(!danglingRefused.has_value() && danglingRefused.error().code == Errc::Invalid);
        CHECK(!fs::exists(dangling));
        fs::remove(lockPath, ec);
    } else {
#ifndef _WIN32
        CHECK(false);
#endif
    }

    // Directory at writer.lock must always be classified as Errc::Invalid on
    // every platform, independent of optional Windows symlink permissions (ASTRA-R3-OTH-8).
    ec.clear();
    fs::remove(lockPath, ec);
    ec.clear();
    fs::create_directory(lockPath, ec);
    CHECK(!ec);
    {
        const auto dirAcquire = WriterLock::acquire(dir, "dir");
        CHECK(!dirAcquire.has_value() && dirAcquire.error().code == Errc::Invalid);
        const auto dirHolder = WriterLock::readHolder(dir);
        CHECK(!dirHolder.has_value() && dirHolder.error().code == Errc::Invalid);
        const auto dirActive = WriterLock::readActiveHolder(dir);
        CHECK(!dirActive.has_value() && dirActive.error().code == Errc::Invalid);
    }
    fs::remove(lockPath, ec);

#ifndef _WIN32
    // MIG-LOCK-4: FIFO at writer.lock must fail immediately with Errc::Invalid,
    // never blocking in open(O_RDONLY) without O_NONBLOCK.
    CHECK(::mkfifo(lockPath.c_str(), 0600) == 0);
    {
        const auto started = Clock::now();
        const auto fifoHolder = WriterLock::readHolder(dir);
        const auto elapsedMs =
            std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - started).count();
        CHECK(!fifoHolder.has_value() && fifoHolder.error().code == Errc::Invalid);
        CHECK(elapsedMs < 500);

        const auto fifoActive = WriterLock::readActiveHolder(dir);
        CHECK(!fifoActive.has_value() && fifoActive.error().code == Errc::Invalid);

        const auto fifoAcquire = WriterLock::acquire(dir, "fifo-contender");
        CHECK(!fifoAcquire.has_value() && fifoAcquire.error().code == Errc::Invalid);
    }
    fs::remove(lockPath, ec);
#endif

    // Stale unlocked regular writer.lock: readHolder reads JSON, readActiveHolder reports nullopt.
    writeFile(lockPath, "{\"pid\":12345,\"instanceId\":\"stale\"}\n");
    {
        const auto staleHolder = WriterLock::readHolder(dir);
        CHECK(staleHolder.has_value() && staleHolder.value().pid == 12345 && staleHolder.value().instanceId == "stale");
        const auto staleActive = WriterLock::readActiveHolder(dir);
        CHECK(staleActive.has_value() && !staleActive.value().has_value());
    }
    fs::remove(lockPath, ec);

    // Held writer.lock: readActiveHolder sees active holder metadata without disturbing the lock.
    {
        auto held = WriterLock::acquire(dir, LockRecord{"live-inst", "test-app", "nodetool.sqlite3", false});
        CHECK(held.has_value() && std::holds_alternative<WriterLock>(held.value()));
        const auto active = WriterLock::readActiveHolder(dir);
        CHECK(active.has_value() && active.value().has_value());
        if (active) {
            const auto& maybeHolder = active.value();
            if (maybeHolder.has_value()) {
                const auto& holder = *maybeHolder;
                CHECK(holder.pid == currentPid());
                CHECK(holder.instanceId == "live-inst");
                CHECK(holder.database == "nodetool.sqlite3");
            }
        }
    }
}

// ============================================================================
// ChangeBus tests
// ============================================================================

void testChangeBusBasic() {
    ChangeBus bus;
    auto rx1 = std::make_shared<ManualReceiver>();
    auto rx2 = std::make_shared<ManualReceiver>();
    std::vector<ChangeEvent> seen1;
    std::vector<ChangeEvent> seen2;

    {
        auto sub1 = bus.subscribe(rx1, [&seen1](ChangeEvent ev) { seen1.push_back(std::move(ev)); });
        auto sub2 = bus.subscribe(rx2, [&seen2](ChangeEvent ev) { seen2.push_back(std::move(ev)); });
        CHECK(bus.subscriberCount() == 2);

        bus.publish(ChangeEvent{"timeline", "tl-1", "proj-1", "updated", "2026-12-04T00:00:01Z", "inst-a", 1, "u1"});
        CHECK(rx1->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(rx2->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(seen1.size() == 1 && seen1[0].id == "tl-1" && seen1[0].revision == "2026-12-04T00:00:01Z" &&
              seen1[0].ownerId == "u1");
        CHECK(seen2.size() == 1 && seen2[0].id == "tl-1" && seen2[0].writerInstanceId == "inst-a");

        // Dropping sub1 stops delivery to rx1 while rx2 keeps receiving.
        sub1 = Subscription{};
        CHECK(bus.subscriberCount() == 1);
        bus.publish(ChangeEvent{"workflow", "wf-1", "proj-1", "created", "2026-12-04T00:00:02Z", "inst-a", 0, "u1"});
        CHECK(rx1->drainAll() == 0);
        CHECK(rx2->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(seen1.size() == 1);
        CHECK(seen2.size() == 2 && seen2[1].kind == "workflow" && seen2[1].change == "created");

        // Publish while sub2 is alive, then drop sub2 BEFORE draining rx2: queued thunk must be silenced.
        bus.publish(ChangeEvent{"timeline", "tl-2", "proj-1", "deleted", std::nullopt, "inst-a", 0, "u1"});
        sub2 = Subscription{};
        (void)rx2->drainAll();
        CHECK(seen2.size() == 2);
    }

    // Destroyed Receiver silences delivery cleanly even if Subscription still lives.
    {
        auto ephemeralRx = std::make_shared<ManualReceiver>();
        int hits = 0;
        auto sub = bus.subscribe(ephemeralRx, [&hits](ChangeEvent) { ++hits; });
        CHECK(bus.subscriberCount() == 1);
        ephemeralRx.reset();
        CHECK(bus.subscriberCount() == 0);
        bus.publish(ChangeEvent{"asset", "a-1", "proj-1", "created", std::nullopt, "inst-a", 0, "u1"});
        CHECK(hits == 0);
    }

    // Re-entrant unsubscribe inside callback must not deadlock.
    {
        auto rx = std::make_shared<ManualReceiver>();
        Subscription selfSub;
        int hits = 0;
        selfSub = bus.subscribe(rx, [&hits, &selfSub](ChangeEvent) {
            ++hits;
            selfSub = Subscription{};
        });
        bus.publish(ChangeEvent{"setting", "s-1", {}, "updated", std::nullopt, "inst-a", 0, "u1"});
        bus.publish(ChangeEvent{"setting", "s-2", {}, "updated", std::nullopt, "inst-a", 0, "u1"});
        (void)rx->drainAll();
        CHECK(hits == 1);
    }
}

void testChangeBusConcurrent() {
    ChangeBus bus;
    std::mutex readyMutex;
    std::condition_variable readyCv;
    std::shared_ptr<ManualReceiver> rxForWake;
    bool receiverReady = false;
    std::atomic<bool> stop{false};
    std::atomic<std::size_t> delivered{0};
    std::atomic<std::size_t> steadyDelivered{0};
    std::atomic<bool> wrongThread{false};

    // Single dispatch thread owns ManualReceiver construction, subscription lifecycle,
    // and callback draining (matching Receiver/Subscription thread affinity).
    std::thread receiverThread([&] {
        auto rx = std::make_shared<ManualReceiver>();
        auto steadySub = bus.subscribe(rx, [&steadyDelivered, &wrongThread, rx](ChangeEvent) {
            if (!rx->isCurrentThread()) wrongThread.store(true, std::memory_order_relaxed);
            steadyDelivered.fetch_add(1, std::memory_order_relaxed);
        });
        {
            std::lock_guard lock(readyMutex);
            rxForWake = rx;
            receiverReady = true;
        }
        readyCv.notify_all();

        std::size_t churnIter = 0;
        while (!stop.load(std::memory_order_acquire)) {
            if (churnIter < 300) {
                auto sub = bus.subscribe(rx, [&delivered, &wrongThread, rx](ChangeEvent) {
                    if (!rx->isCurrentThread()) wrongThread.store(true, std::memory_order_relaxed);
                    delivered.fetch_add(1, std::memory_order_relaxed);
                });
                (void)rx->waitAndDrainOne(std::chrono::milliseconds(1));
                ++churnIter;
            } else {
                (void)rx->waitAndDrainOne(std::chrono::milliseconds(5));
            }
        }
        (void)rx->drainAll();
        steadySub = Subscription{};
    });

    {
        std::unique_lock lock(readyMutex);
        readyCv.wait(lock, [&] { return receiverReady; });
    }

    // Multiple publisher threads hammering publish() concurrently with dispatch thread.
    std::vector<std::thread> publishers;
    for (int t = 0; t < 4; ++t) {
        publishers.emplace_back([&, t] {
            for (int i = 0; i < 200; ++i) {
                bus.publish(ChangeEvent{"timeline", "doc-" + std::to_string(t) + "-" + std::to_string(i), "p1",
                                        "updated", "rev-" + std::to_string(i), "inst-tsan", 1, "u1"});
            }
        });
    }

    for (auto& th : publishers) th.join();
    // Publish one final event after all publishers join to guarantee steadySub saw traffic.
    bus.publish(ChangeEvent{"timeline", "final", "p1", "updated", "rev-final", "inst-tsan", 1, "u1"});

    stop.store(true, std::memory_order_release);
    {
        std::lock_guard lock(readyMutex);
        if (rxForWake) rxForWake->post([] {});
        rxForWake.reset();
    }
    receiverThread.join();

    CHECK(!wrongThread.load(std::memory_order_acquire));
    CHECK(steadyDelivered.load(std::memory_order_acquire) >= 1);
}

// ============================================================================
// Datastore integration tests
// ============================================================================

void testDatastoreOpen(const fs::path& dir) {
    const fs::path dbPath = dir / "nodetool.sqlite3";
    const fs::path projectsDir = dir / "projects";
    fs::create_directories(projectsDir);

    DatastoreOptions opts;
    opts.dataDir = dir;
    opts.database = dbPath;
    opts.writeModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.readModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.userId = "u1";
    opts.projectFolders = {projectsDir};
    opts.appName = "nodetool-datastore-test";

    // Opening before migration fails with NotFound.
    auto beforeMigrate = Datastore::open(opts);
    CHECK(!beforeMigrate.has_value() && beforeMigrate.error().code == Errc::NotFound);

    // migrateDatabase creates and migrates the DB under writer.lock.
    auto migrated = Datastore::migrateDatabaseApplied(opts);
    CHECK(migrated.has_value());
    if (!migrated) {
        std::fprintf(stderr, "migrate failed: %s\n", migrated.error().message.c_str());
        return;
    }
    CHECK(migrated.value() > 0);
    CHECK(Datastore::migrateDatabase(opts).has_value());
    CHECK(hasLocalWriteSchema(dbPath));

    // Open Datastore with BOTH write and read lanes.
    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (!opened) {
        std::fprintf(stderr, "open failed: %s\n", opened.error().message.c_str());
        return;
    }
    auto store = std::move(opened).value();
    CHECK(store->holdsWriterLock());
    CHECK(store->instanceId().size() == 32);
    CHECK(store->hasWriteProcedure("save"));
    CHECK(store->hasWriteProcedure("settings.setToolRule"));
    CHECK(!store->hasWriteProcedure("nonexistent.proc"));
    CHECK(store->hasReadProcedure("projects.list"));

    // WriteLane call via callWrite(Bytes) and writeCaller() publishes ChangeEvent on commit (A3-12).
    auto settingRx = std::make_shared<ManualReceiver>();
    std::vector<ChangeEvent> settingEvents;
    auto settingSub = store->changes().subscribe(
        settingRx, [&settingEvents](ChangeEvent ev) { settingEvents.push_back(std::move(ev)); });

    auto setRule = store->callWrite("settings.setToolRule",
                                    bytesOf(R"({"name":"web_fetch","rule":"always_allow"})"), Priority::Interactive)
                       .wait();
    CHECK(setRule.has_value());
    if (setRule) {
        CHECK(Json::parse(textOf(setRule.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
    }
    CHECK(settingRx->waitAndDrainOne(std::chrono::milliseconds(500 * kSlow)));
    CHECK(settingEvents.size() == 1);
    if (settingEvents.size() == 1) {
        CHECK(settingEvents[0].kind == "setting");
        CHECK(settingEvents[0].change == "updated");
        CHECK(settingEvents[0].ownerId == "u1");
        CHECK(settingEvents[0].writerInstanceId == store->instanceId());
    }
    settingSub = Subscription{};

    auto caller = store->writeCaller();
    auto rules = caller("settings.toolRules", "{}", Priority::Interactive).wait();
    CHECK(rules.has_value());
    if (rules) {
        CHECK(Json::parse(textOf(rules.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
    }

    // ReadLane call via callRead(Bytes) on the same verified DB path.
    auto projects = store->callRead("projects.list", bytesOf(R"({"query":{}})"), Priority::Interactive).wait();
    CHECK(projects.has_value());
    if (!projects) {
        std::fprintf(stderr, "callRead failed: %s\n", projects.error().message.c_str());
    }

    // Unsupported procedure fails fast with Errc::Unsupported.
    auto badWrite = store->callWrite("no.such.proc", bytesOf("{}")).wait();
    CHECK(!badWrite.has_value() && badWrite.error().code == Errc::Unsupported);
    auto badRead = store->callRead("no.such.proc", bytesOf("{}")).wait();
    CHECK(!badRead.has_value() && badRead.error().code == Errc::Unsupported);

    // Single-app contention: second Datastore::open fails fast with Errc::Busy.
    auto secondOpts = opts;
    secondOpts.appName = "nodetool-other-app";
    auto second = Datastore::open(secondOpts);
    CHECK(!second.has_value());
    CHECK(second.error().code == Errc::Busy);
    CHECK(second.error().subject == "writer_locked");
    CHECK(!second.error().retryable);
    CHECK(second.error().message.find("Database is already open in another app") != std::string::npos);
    CHECK(second.error().message.find("Close the other app and try again.") != std::string::npos);
    CHECK(second.error().message.find("nodetool-datastore-test, PID ") != std::string::npos);

    // Clean shutdown closes SQLite and releases writer.lock.
    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
    CHECK(!store->holdsWriterLock());

    // Post-shutdown calls fail with Cancelled.
    auto afterStop = caller("settings.toolRules", "{}", Priority::Interactive).wait();
    CHECK(!afterStop.has_value() && afterStop.error().code == Errc::Cancelled);

    // A3-9: Read-only Datastore (no WriteLane) retains writer.lock for the full lifetime of ReadLane.
    {
        DatastoreOptions readOnlyOpts;
        readOnlyOpts.database = dbPath;
        readOnlyOpts.readModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
        readOnlyOpts.userId = "u1";
        readOnlyOpts.appName = "nodetool-readonly-test";

        auto readOnly = Datastore::open(readOnlyOpts);
        CHECK(readOnly.has_value());
        if (readOnly) {
            CHECK(readOnly.value()->holdsWriterLock());
            auto blockedWriter = Datastore::open(opts);
            CHECK(!blockedWriter.has_value() && blockedWriter.error().code == Errc::Busy);
            CHECK(blockedWriter.error().message.find("nodetool-readonly-test, PID ") != std::string::npos);
            auto listed = readOnly.value()->callRead("projects.list", R"({"query":{}})").wait();
            CHECK(listed.has_value());
            CHECK(readOnly.value()->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
                  ShutdownStatus::Complete);
            CHECK(!readOnly.value()->holdsWriterLock());
        }
    }

    // DatastoreOptions::readOnly opens beside the lock holder: reads work, writes fail NotGranted.
    {
        auto writer = Datastore::open(opts);
        CHECK(writer.has_value());
        auto viewerOpts = opts;
        viewerOpts.readOnly = true;
        viewerOpts.appName = "nodetool-viewer";
        auto viewer = Datastore::open(viewerOpts);
        CHECK(viewer.has_value());
        if (writer && viewer) {
            CHECK(writer.value()->holdsWriterLock());
            CHECK(!viewer.value()->holdsWriterLock());
            auto listed = viewer.value()->callRead("projects.list", R"({"query":{}})").wait();
            CHECK(listed.has_value());
            auto refused = viewer.value()->callWrite("settings.toolRules", bytesOf("{}")).wait();
            CHECK(!refused.has_value() && refused.error().code == Errc::NotGranted);
            const auto deadline = Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow);
            CHECK(viewer.value()->shutdown(deadline) == ShutdownStatus::Complete);
            CHECK(writer.value()->holdsWriterLock());
            CHECK(writer.value()->shutdown(deadline) == ShutdownStatus::Complete);
        }
    }

    // A3-3: Shared WriterLock stays held until BOTH WriteLane and ReadLane close their SQLite handles.
    {
        auto sharedLockRes = WriterLock::acquire(dir, "shared-lanes", "nodetool-shared-lanes");
        CHECK(sharedLockRes.has_value());
        if (sharedLockRes) {
            auto sharedLock = std::make_shared<WriterLock>(std::move(sharedLockRes).value());
            const std::string writeBin = readText(fs::path(NODETOOL_DATASTORE_MODULE_DIR) / "documents.bin");
            const std::string writeManifest =
                readText(fs::path(NODETOOL_DATASTORE_MODULE_DIR) / "documents.manifest.json");
            const std::string readBin = readText(fs::path(NODETOOL_DATASTORE_MODULE_DIR) / "reads.bin");
            const std::string readManifest = readText(fs::path(NODETOOL_DATASTORE_MODULE_DIR) / "reads.manifest.json");

            WriteLaneOptions wOpts;
            wOpts.bytecode.assign(writeBin.begin(), writeBin.end());
            wOpts.manifest = writeManifest;
            wOpts.database = dbPath;
            wOpts.userId = "u1";
            wOpts.folders = {projectsDir};
            auto wLaneRes = WriteLane::open(std::move(wOpts), sharedLock);
            CHECK(wLaneRes.has_value());

            ReadLaneOptions rOpts;
            rOpts.bytecode.assign(readBin.begin(), readBin.end());
            rOpts.manifest = readManifest;
            rOpts.database = dbPath;
            rOpts.userId = "u1";
            auto rLane = ReadLane::open(std::move(rOpts), sharedLock);
            sharedLock.reset();  // Only WriteLane and ReadLane worker threads hold writer.lock now.

            if (wLaneRes && rLane) {
                CHECK(wLaneRes.value()->holdsWriterLock());
                CHECK(rLane->holdsWriterLock());
                // Shut down WriteLane first; writer.lock MUST remain held until ReadLane also closes.
                CHECK(wLaneRes.value()->shutdown(Clock::now() +
                                                 std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
                      ShutdownStatus::Complete);
                wLaneRes.value().reset();
                CHECK(rLane->holdsWriterLock());
                auto stillBusy = WriterLock::acquire(dir, "contender");
                CHECK(!stillBusy.has_value() && stillBusy.error().code == Errc::Busy);
                auto readStillWorks = rLane->call("projects.list", R"({"query":{}})").wait();
                CHECK(readStillWorks.has_value());
                // Closing the last SQLite lane releases writer.lock.
                CHECK(rLane->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
                      ShutdownStatus::Complete);
                CHECK(!rLane->holdsWriterLock());
                CHECK(WriterLock::acquire(dir, "after-last-lane").has_value());
            }
        }
    }

    // Reopening succeeds and persists the written tool rule.
    auto reopened = Datastore::open(opts);
    CHECK(reopened.has_value());
    if (reopened) {
        CHECK(reopened.value()->holdsWriterLock());
        auto checkRules = reopened.value()->callWrite("settings.toolRules", "{}").wait();
        CHECK(checkRules.has_value());
        if (checkRules) {
            CHECK(Json::parse(textOf(checkRules.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
        }
        CHECK(reopened.value()->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
              ShutdownStatus::Complete);
    }
}

// The holder record of D2: `database` and `draining`, the overload that
// returns the holder, and the rewrite under the held lock.
void testWriterLockRecord(const fs::path& dir, const std::string& selfPath) {
    CHECK(!WriterLock::readHolder(dir / "no-such-folder").has_value());
    CHECK(WriterLock::readHolder(dir / "no-such-folder").error().code == Errc::NotFound);

    const LockRecord record{"daemon-instance", "nodetool-daemon", "nodetool.sqlite3", false};
    auto first = WriterLock::acquire(dir, record);
    CHECK(first.has_value());
    if (!first || !std::holds_alternative<WriterLock>(first.value())) {
        CHECK(false);
        return;
    }
    WriterLock lock = std::get<WriterLock>(std::move(first).value());
    CHECK(lock.isLocked());

    const auto written = Json::parse(readText(lock.path()), nullptr, false);
    CHECK(written.is_object());
    CHECK(written.value("instanceId", std::string{}) == "daemon-instance");
    CHECK(written.value("appName", std::string{}) == "nodetool-daemon");
    CHECK(written.value("database", std::string{}) == "nodetool.sqlite3");
    // A false `draining` is left out, so the record of a serving holder has no such key.
    CHECK(!written.contains("draining"));
    CHECK(written.value("pid", std::int64_t{0}) == currentPid());
    const auto acquiredAt = written.value("acquiredAtMs", std::int64_t{0});
    CHECK(acquiredAt > 0);

    // A contender gets the holder as a struct and no error.
    auto second = WriterLock::acquire(dir, LockRecord{"contender", "nodetool-timeline", "other.sqlite3", false});
    CHECK(second.has_value());
    if (second) {
        CHECK(std::holds_alternative<LockHolder>(second.value()));
        if (const auto* holder = std::get_if<LockHolder>(&second.value())) {
            CHECK(holder->pid == currentPid());
            CHECK(holder->instanceId == "daemon-instance");
            CHECK(holder->appName == "nodetool-daemon");
            CHECK(holder->database == "nodetool.sqlite3");
            CHECK(!holder->draining);
        }
    }
    // The contender wrote nothing into the holder's record.
    CHECK(Json::parse(readText(lock.path()), nullptr, false).value("instanceId", std::string{}) == "daemon-instance");

    // The existing overload keeps its message.
    auto prose = WriterLock::acquire(dir, "contender", "nodetool-timeline");
    CHECK(!prose.has_value() && prose.error().code == Errc::Busy);
    if (!prose) {
        CHECK(prose.error().message == "Database is already open in another app (nodetool-daemon, PID " +
                                           std::to_string(currentPid()) + "). Close the other app and try again.");
    }

    // The holder sets `draining` under the lock it holds. The pid and the acquire time stay.
    LockRecord draining = record;
    draining.draining = true;
    CHECK(lock.rewriteRecord(draining).has_value());
    CHECK(lock.isLocked());
    const auto rewritten = Json::parse(readText(lock.path()), nullptr, false);
    CHECK(rewritten.is_object());
    CHECK(rewritten.value("draining", false));
    CHECK(rewritten.value("database", std::string{}) == "nodetool.sqlite3");
    CHECK(rewritten.value("pid", std::int64_t{0}) == currentPid());
    CHECK(rewritten.value("acquiredAtMs", std::int64_t{0}) == acquiredAt);
    auto read = WriterLock::readHolder(dir);
    CHECK(read.has_value());
    if (read) {
        CHECK(read.value().draining);
        CHECK(read.value().instanceId == "daemon-instance");
        CHECK(read.value().pid == currentPid());
    }
    auto whileDraining = WriterLock::acquire(dir, LockRecord{"contender", "nodetool-timeline", {}, false});
    CHECK(whileDraining.has_value());
    if (whileDraining) {
        const auto* holder = std::get_if<LockHolder>(&whileDraining.value());
        CHECK(holder != nullptr && holder->draining && holder->database == "nodetool.sqlite3");
    }
    // A shorter record leaves no tail of the longer one behind.
    CHECK(lock.rewriteRecord(LockRecord{"d", {}, {}, false}).has_value());
    const auto shorter = Json::parse(readText(lock.path()), nullptr, false);
    CHECK(shorter.is_object() && shorter.value("instanceId", std::string{}) == "d" && !shorter.contains("database"));

    // A released lock has no record to rewrite, and its file is empty.
    lock.release();
    CHECK(!lock.rewriteRecord(record).has_value());
    CHECK(lock.rewriteRecord(record).error().code == Errc::Invalid);
    auto empty = WriterLock::readHolder(dir);
    CHECK(empty.has_value() && empty.value().pid == 0 && empty.value().database.empty());

    // A record of the form a Node server or an older app writes has neither field.
    const fs::path ready = dir / "record.ready";
    const fs::path release = dir / "record.release";
    auto child = spawnProcess({selfPath, "--hold", pathToUtf8(dir), pathToUtf8(ready), pathToUtf8(release),
                               "server-instance", "nodetool-server"});
    CHECK(child.has_value());
    if (!child) return;
    CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));
    auto other = WriterLock::acquire(dir, record);
    CHECK(other.has_value());
    if (other) {
        const auto* holder = std::get_if<LockHolder>(&other.value());
        CHECK(holder != nullptr);
        if (holder != nullptr) {
            CHECK(holder->pid > 0 && holder->pid != currentPid());
            CHECK(holder->instanceId == "server-instance");
            CHECK(holder->appName == "nodetool-server");
            CHECK(holder->database.empty());
            CHECK(!holder->draining);
        }
    }
    writeFile(release, "go");
    CHECK(child->wait() == 0);
    auto free = WriterLock::acquire(dir, record);
    CHECK(free.has_value() && std::holds_alternative<WriterLock>(free.value()));
}

// One migrated database with a project in a folder outside the data folder
// and one timeline in it.
struct WriteFixture {
    fs::path database;
    fs::path folder;
    std::string timelineId;
    std::string updatedAt;
    bool ok = false;
};

WriteFixture makeWriteFixture(const fs::path& dir) {
    WriteFixture f;
    fs::create_directories(dir / "data");
    f.database = dir / "data" / "nodetool.sqlite3";
    f.folder = dir / "project";
    const fs::path out = dir / "fixture.json";
    const fs::path script = dir / "fixture.sh";
    // spawnProcess passes no stdout file, so a shell line redirects it.
    writeFile(script, std::string("exec \"") + NODETOOL_DATASTORE_NODE + "\" \"" + NODETOOL_DATASTORE_WRITE_FIXTURE +
                          "\" \"" + pathToUtf8(f.database) + "\" \"" + pathToUtf8(f.folder) + "\" u1 > \"" +
                          pathToUtf8(out) + "\"\n");
    auto child = spawnProcess({"/bin/sh", pathToUtf8(script)});
    if (!child || child->wait() != 0) return f;
    const auto made = Json::parse(readText(out), nullptr, false);
    if (!made.is_object()) return f;
    f.timelineId = made.value("timelineId", std::string{});
    f.updatedAt = made.value("updatedAt", std::string{});
    f.ok = !f.timelineId.empty() && !f.updatedAt.empty();
    return f;
}

std::string saveInput(const WriteFixture& f, char mutation, const std::string& base, const std::string& label) {
    return Json{{"kind", "timeline"},
                {"id", f.timelineId},
                {"baseUpdatedAt", base},
                {"mutationId", std::string(32, mutation)},
                {"editingInstance", std::string(32, 'e')},
                {"document",
                 {{"tracks", Json::array()},
                  {"clips", Json::array()},
                  {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label}}})}}}}
        .dump();
}

std::string projectFileText(const fs::path& folder) {
    std::error_code ec;
    for (const auto& entry : fs::recursive_directory_iterator(folder, ec)) {
        if (entry.is_regular_file() && entry.path().string().ends_with(".timeline.json")) return readText(entry.path());
    }
    return {};
}

DatastoreOptions fixtureOptions(const WriteFixture& f, const char* appName) {
    DatastoreOptions opts;
    opts.database = f.database;
    opts.writeModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.readModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.userId = "u1";
    opts.appName = appName;
    return opts;
}

// Datastore::open and migrateDatabase on a lock the caller holds and keeps (6.2).
void testDatastoreBorrowedLock(const fs::path& dir) {
    const fs::path dbPath = dir / "nodetool.sqlite3";
    DatastoreOptions opts;
    opts.database = dbPath;
    opts.writeModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.readModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.userId = "u1";
    opts.projectFolders = {dir};
    opts.appName = "must-not-be-written";

    const LockRecord record{"daemon-instance", "nodetool-daemon", "nodetool.sqlite3", false};
    auto acquired = WriterLock::acquire(dir, record);
    CHECK(acquired.has_value() && std::holds_alternative<WriterLock>(acquired.value()));
    if (!acquired || !std::holds_alternative<WriterLock>(acquired.value())) return;
    // Shared with the lanes, which borrow it until their workers end.
    auto lock = std::make_shared<WriterLock>(std::get<WriterLock>(std::move(acquired).value()));
    const auto heldByUs = [&dir] {
        auto contender = WriterLock::acquire(dir, LockRecord{"contender", "x", {}, false});
        const auto* holder = contender ? std::get_if<LockHolder>(&contender.value()) : nullptr;
        return holder != nullptr && holder->instanceId == "daemon-instance" && holder->appName == "nodetool-daemon";
    };

    // A lock that is not held, or that guards another folder, is refused.
    {
        auto elsewhere = WriterLock::acquire(dir / "elsewhere", "other");
        CHECK(elsewhere.has_value());
        if (elsewhere) {
            auto wrong = std::make_shared<WriterLock>(std::move(elsewhere).value());
            auto migrated = Datastore::migrateDatabase(opts, wrong);
            CHECK(!migrated.has_value() && migrated.error().code == Errc::Invalid);
            wrong->release();
            auto released = Datastore::migrateDatabase(opts, wrong);
            CHECK(!released.has_value() && released.error().code == Errc::Invalid);
        }
        CHECK(!fs::exists(dbPath));
    }

    // The migration runs under the held lock and leaves it held, with its record.
    auto applied = Datastore::migrateDatabaseApplied(opts, lock);
    CHECK(applied.has_value());
    if (!applied) {
        std::fprintf(stderr, "migrate failed: %s\n", applied.error().message.c_str());
        return;
    }
    CHECK(applied.value() > 0);
    CHECK(lock->isLocked());
    CHECK(lock.use_count() == 1);  // the migrate lane's worker has ended and returned the lock
    CHECK(heldByUs());
    CHECK(hasLocalWriteSchema(dbPath));
    // No gap between the migration and the open: the same lock object serves both.
    auto again = Datastore::migrateDatabaseApplied(opts, lock);
    CHECK(again.has_value() && again.value() == 0);

    auto opened = Datastore::open(opts, lock);
    CHECK(opened.has_value());
    if (!opened) {
        std::fprintf(stderr, "open failed: %s\n", opened.error().message.c_str());
        return;
    }
    auto store = std::move(opened).value();
    CHECK(store->holdsWriterLock());
    auto set = store->callWrite("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})").wait();
    CHECK(set.has_value());
    auto listed = store->callRead("projects.list", R"({"query":{}})").wait();
    CHECK(listed.has_value());
    // The open wrote no record of its own.
    CHECK(heldByUs());

    // A second open on the same borrowed lock is refused by nothing here: the
    // lock is the caller's. A folder mismatch is.
    {
        auto elsewhere = WriterLock::acquire(dir / "elsewhere", "other");
        CHECK(elsewhere.has_value());
        if (elsewhere) {
            auto wrong = Datastore::open(opts, std::make_shared<WriterLock>(std::move(elsewhere).value()));
            CHECK(!wrong.has_value() && wrong.error().code == Errc::Invalid);
        }
    }

    // The shutdown ends the workers and returns the lock, still held.
    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
    CHECK(!store->holdsWriterLock());
    store.reset();
    CHECK(lock.use_count() == 1);
    CHECK(lock->isLocked());
    CHECK(heldByUs());
    auto blocked = Datastore::open(opts);
    CHECK(!blocked.has_value() && blocked.error().code == Errc::Busy);

    lock->release();
    auto afterRelease = Datastore::open(opts);
    CHECK(afterRelease.has_value());
    if (afterRelease) {
        (void)afterRelease.value()->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow));
    }
}

// WriteLane::callSettled (D12): the Op completes after the work that follows
// the commit, with the events and the guest's own error, and publishes nothing.
void testDatastoreSettled(const fs::path& dir) {
    const WriteFixture f = makeWriteFixture(dir);
    CHECK(f.ok);
    if (!f.ok) return;
    DatastoreOptions opts = fixtureOptions(f, "nodetool-settled-test");
    opts.projectFolders = {f.folder};
    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (!opened) return;
    auto store = std::move(opened).value();

    auto busRx = std::make_shared<ManualReceiver>();
    std::vector<ChangeEvent> busEvents;
    auto busSub = store->changes().subscribe(busRx, [&busEvents](ChangeEvent ev) { busEvents.push_back(std::move(ev)); });

    // 1. A save completes with its events, and the project file is in place by then.
    auto a = store->callWriteSettledAs("u1", "save", saveInput(f, 'a', f.updatedAt, "edit-a"), Priority::Interactive)
                 .wait();
    CHECK(a.has_value());
    if (!a) {
        std::fprintf(stderr, "settled save failed: %s\n", a.error().message.c_str());
        return;
    }
    CHECK(projectFileText(f.folder).find("edit-a") != std::string::npos);
    CHECK(a.value().end.ok);
    CHECK(a.value().settled);
    CHECK(a.value().reports.empty());
    const Json rowA = Json::parse(a.value().end.json, nullptr, false);
    const std::string r1 = rowA.is_object() ? rowA.value("updatedAt", std::string{}) : std::string{};
    CHECK(!r1.empty() && r1 != f.updatedAt);
    CHECK(rowA.is_object() && !rowA.value("replayed", false));
    CHECK(a.value().events.size() == 1);
    if (a.value().events.size() == 1) {
        const ChangeEvent& ev = a.value().events[0];
        CHECK(ev.kind == "timeline" && ev.id == f.timelineId && ev.change == "updated");
        CHECK(ev.revision == r1);
        CHECK(ev.writerInstanceId == std::string(32, 'e'));
        CHECK(ev.ownerId == "u1");
        CHECK(!ev.projectId.empty());
    }
    // The lane published nothing: the caller owns the events.
    CHECK(!busRx->waitAndDrainOne(std::chrono::milliseconds(200 * kSlow)));
    CHECK(busEvents.empty());

    // 2. A replayed save has its `updated` event again.
    auto replay = store->callWriteSettledAs("u1", "save", saveInput(f, 'a', f.updatedAt, "edit-a")).wait();
    CHECK(replay.has_value());
    if (replay) {
        const Json row = Json::parse(replay.value().end.json, nullptr, false);
        CHECK(replay.value().end.ok && row.is_object() && row.value("replayed", false));
        CHECK(replay.value().settled);
        CHECK(replay.value().events.size() == 1);
        if (replay.value().events.size() == 1) {
            CHECK(replay.value().events[0].change == "updated" && replay.value().events[0].revision == r1);
        }
    }
    // The in-process call keeps one bus event per commit: a replay publishes none.
    auto inProcessReplay = store->callWriteAs("u1", "save", saveInput(f, 'a', f.updatedAt, "edit-a")).wait();
    CHECK(inProcessReplay.has_value());
    CHECK(!busRx->waitAndDrainOne(std::chrono::milliseconds(200 * kSlow)));
    CHECK(busEvents.empty());

    // 3. A refusal is a value with the guest's code, apiCode, message and data, unchanged.
    auto conflict = store->callWriteSettledAs("u1", "save", saveInput(f, 'c', f.updatedAt, "edit-c")).wait();
    CHECK(conflict.has_value());
    if (conflict) {
        const WriteEnd& end = conflict.value().end;
        CHECK(!end.ok);
        CHECK(end.code == "Conflict");
        CHECK(!end.message.empty());
        CHECK(!end.apiCode.empty());
        const Json data = Json::parse(end.dataJson, nullptr, false);
        CHECK(data.is_object() && data.value("currentUpdatedAt", std::string{}) == r1);
        const Json whole = Json::parse(end.json, nullptr, false);
        CHECK(whole.is_object() && whole.value("code", std::string{}) == "Conflict");
        CHECK(conflict.value().events.empty());
        CHECK(conflict.value().settled);
        CHECK(conflict.value().reports.empty());
    }
    CHECK(projectFileText(f.folder).find("edit-c") == std::string::npos);

    // 4. Order: two writes queued together. The first completes with its file
    // written before the second starts, so the second sees the first.
    {
        std::mutex orderMutex;
        std::vector<std::string> order;  // guarded by orderMutex
        bool fileAtCompletion = false;   // guarded by orderMutex
        auto b = store->callWriteSettledAs("u1", "save", saveInput(f, 'b', r1, "edit-b"));
        auto rule = store->callWriteSettledAs("u1", "settings.setToolRule",
                                              R"({"name":"after_b","rule":"always_allow"})");
        auto bDone = std::move(b).forward([&](Result<SettledWrite> result) {
            // Runs on the lane's worker, at the completion.
            const bool written = projectFileText(f.folder).find("edit-b") != std::string::npos;
            std::lock_guard lock(orderMutex);
            fileAtCompletion = written && result.has_value() && result.value().end.ok;
            order.emplace_back("save");
        });
        auto ruleResult = std::move(rule).wait();
        CHECK(ruleResult.has_value() && ruleResult.value().end.ok);
        if (ruleResult) {
            CHECK(ruleResult.value().events.size() == 1);
            if (ruleResult.value().events.size() == 1) CHECK(ruleResult.value().events[0].kind == "setting");
        }
        {
            std::lock_guard lock(orderMutex);
            order.emplace_back("rule");
            CHECK(order == (std::vector<std::string>{"save", "rule"}));
            CHECK(fileAtCompletion);
        }
        (void)bDone;
    }

    // 5. A procedure the module lacks fails the Op, as call() does.
    auto unsupported = store->callWriteSettledAs("u1", "no.such.proc", "{}").wait();
    CHECK(!unsupported.has_value() && unsupported.error().code == Errc::Unsupported);

    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
    auto afterStop = store->callWriteSettledAs("u1", "settings.toolRules", "{}").wait();
    CHECK(!afterStop.has_value() && afterStop.error().code == Errc::Cancelled);
}

// The dynamicFolders option (D13): the project folder is authorized by a set
// the owner replaces, and a folder outside it gives an afterCommit report.
void testDatastoreDynamicFolders(const fs::path& dir) {
    const WriteFixture f = makeWriteFixture(dir);
    CHECK(f.ok);
    if (!f.ok) return;
    DatastoreOptions opts = fixtureOptions(f, "nodetool-dynamic-test");
    // The fixed root is the data folder, which the module needs to load. The
    // project folder is outside it.
    opts.projectFolders = {f.database.parent_path()};
    // Shared with the write lane's worker, which reads it at every file operation.
    auto roots = std::make_shared<gr::FolderRoots>();
    opts.dynamicFolders = roots;
    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (!opened) return;
    auto store = std::move(opened).value();

    // The source of the set: the workspace rows of the owner.
    auto folders = store->callReadAs("u1", "workspaces.folders", "{}").wait();
    CHECK(folders.has_value());
    std::vector<fs::path> fromRows;
    if (folders) {
        const Json answer = Json::parse(textOf(folders.value()), nullptr, false);
        CHECK(answer.is_object() && answer.contains("folders") && answer["folders"].is_array());
        if (answer.is_object() && answer.contains("folders")) {
            for (const auto& folder : answer["folders"]) fromRows.emplace_back(folder.get<std::string>());
        }
    }
    CHECK(fromRows.size() == 1);
    if (fromRows.size() == 1) CHECK(fs::equivalent(fromRows[0], f.folder));
    auto otherUser = store->callReadAs("u2", "workspaces.folders", "{}").wait();
    CHECK(otherUser.has_value());
    if (otherUser) CHECK(Json::parse(textOf(otherUser.value()))["folders"].empty());

    // 1. The set is empty: the save commits and reports the file step.
    auto a = store->callWriteSettledAs("u1", "save", saveInput(f, 'a', f.updatedAt, "edit-a")).wait();
    CHECK(a.has_value());
    if (!a) return;
    CHECK(a.value().end.ok);
    CHECK(a.value().settled);
    CHECK(a.value().events.size() == 1);
    CHECK(!a.value().reports.empty());
    if (!a.value().reports.empty()) {
        const AfterCommitReport& report = a.value().reports.front();
        CHECK(report.step == "file");
        CHECK(report.documentId == f.timelineId);
        CHECK(report.message.find("EACCES") != std::string::npos);
        for (const auto& each : a.value().reports) {
            std::fprintf(stderr, "report: %s %s: %s\n", each.step.c_str(), each.documentId.c_str(), each.message.c_str());
        }
    }
    CHECK(projectFileText(f.folder).find("edit-a") == std::string::npos);
    const std::string r1 = Json::parse(a.value().end.json).value("updatedAt", std::string{});
    CHECK(!r1.empty());

    // 2. The folder joins the set after the lane started: the next save writes the file.
    roots->replace(fromRows);
    auto b = store->callWriteSettledAs("u1", "save", saveInput(f, 'b', r1, "edit-b")).wait();
    CHECK(b.has_value());
    if (!b) return;
    CHECK(b.value().end.ok && b.value().settled);
    for (const auto& each : b.value().reports) {
        std::fprintf(stderr, "unexpected report: %s: %s\n", each.step.c_str(), each.message.c_str());
    }
    CHECK(b.value().reports.empty());
    CHECK(projectFileText(f.folder).find("edit-b") != std::string::npos);
    const std::string r2 = Json::parse(b.value().end.json).value("updatedAt", std::string{});

    // 3. The folder leaves the set: the next save reports again and the file keeps its bytes.
    roots->replace({});
    auto c = store->callWriteSettledAs("u1", "save", saveInput(f, 'c', r2, "edit-c")).wait();
    CHECK(c.has_value());
    if (c) {
        CHECK(c.value().end.ok && c.value().settled);
        CHECK(!c.value().reports.empty() && c.value().reports.front().step == "file");
    }
    CHECK(projectFileText(f.folder).find("edit-b") != std::string::npos);
    CHECK(projectFileText(f.folder).find("edit-c") == std::string::npos);

    // The in-process call takes the same roots and logs the failure, as before.
    roots->replace(fromRows);
    const std::string r3 = c ? Json::parse(c.value().end.json).value("updatedAt", std::string{}) : std::string{};
    auto d = store->callWriteAs("u1", "save", saveInput(f, 'd', r3, "edit-d")).wait();
    CHECK(d.has_value());
    // call() answers at the commit, so wait for the lane with one more job.
    CHECK(store->callWrite("settings.toolRules", "{}").wait().has_value());
    CHECK(projectFileText(f.folder).find("edit-d") != std::string::npos);

    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
}

void testDatastoreSchema(const fs::path& dir) {
    // WriteLane rejects an unlocked WriterLock.
    {
        WriteLaneOptions laneOpts;
        laneOpts.database = dir / "unused.sqlite3";
        laneOpts.userId = "u1";
        auto unlocked = WriteLane::open(std::move(laneOpts), WriterLock{});
        CHECK(!unlocked.has_value() && unlocked.error().code == Errc::Invalid);
    }

    // A3-10: WriteLane rejects a held WriterLock from folder A when the database is in folder B.
    {
        const fs::path folderA = dir / "lock-folder-a";
        const fs::path folderB = dir / "db-folder-b";
        fs::create_directories(folderA);
        fs::create_directories(folderB);
        auto lockA = WriterLock::acquire(folderA, "mismatch-test");
        CHECK(lockA.has_value());
        if (lockA) {
            WriteLaneOptions laneOpts;
            laneOpts.database = folderB / "nodetool.sqlite3";
            laneOpts.userId = "u1";
            auto mismatched = WriteLane::open(std::move(laneOpts), std::move(lockA).value());
            CHECK(!mismatched.has_value() && mismatched.error().code == Errc::Invalid);
        }
    }

    // Create a DB via migrate, verify UTF-8 path check, then drop left_file_json.
    const fs::path utf8Dir = dir / fs::path(u8"caf\u00e9-utf8");
    fs::create_directories(utf8Dir);
    const fs::path dbPath = utf8Dir / "nodetool.sqlite3";

    DatastoreOptions opts;
    opts.database = dbPath;
    opts.writeModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.projectFolders = {utf8Dir};
    opts.userId = "u1";
    auto migrated = Datastore::migrateDatabase(opts);
    if (!migrated) std::fprintf(stderr, "migrate error: %s\n", migrated.error().message.c_str());
    CHECK(migrated.has_value());
    CHECK(hasLocalWriteSchema(dbPath));
    {
        const auto checked = checkLocalWriteSchema(dbPath);
        CHECK(checked.has_value() && checked.value());
    }

    // MIG-LOCK-7: checkLocalWriteSchema configures a 5 s busy_timeout so a
    // transient exclusive writer on a rollback-mode DB succeeds instead of
    // falsely reporting SchemaMismatch.
    {
        sqlite3* locker = nullptr;
        CHECK(sqlite3_open(pathToUtf8(dbPath).c_str(), &locker) == SQLITE_OK);
        CHECK(sqlite3_exec(locker, "PRAGMA journal_mode = DELETE", nullptr, nullptr, nullptr) == SQLITE_OK);
        CHECK(sqlite3_exec(locker, "BEGIN EXCLUSIVE", nullptr, nullptr, nullptr) == SQLITE_OK);
        std::thread releaser([locker] {
            std::this_thread::sleep_for(std::chrono::milliseconds(150));
            (void)sqlite3_exec(locker, "ROLLBACK", nullptr, nullptr, nullptr);
        });
        const auto waited = checkLocalWriteSchema(dbPath);
        releaser.join();
        sqlite3_close(locker);
        CHECK(waited.has_value() && waited.value());
    }

    // MIG-LOCK-7: corrupt non-SQLite file reports Errc::Corrupt rather than
    // silently returning false / Errc::SchemaMismatch.
    {
        const fs::path corruptPath = utf8Dir / "corrupt.sqlite3";
        writeFile(corruptPath, "definitely not a sqlite database file header");
        const auto corruptCheck = checkLocalWriteSchema(corruptPath);
        CHECK(!corruptCheck.has_value() && corruptCheck.error().code == Errc::Corrupt);

        DatastoreOptions corruptOpts = opts;
        corruptOpts.database = corruptPath;
        const auto openedCorrupt = Datastore::open(corruptOpts);
        CHECK(!openedCorrupt.has_value() && openedCorrupt.error().code == Errc::Corrupt);
    }

    sqlite3* db = nullptr;
    CHECK(sqlite3_open(pathToUtf8(dbPath).c_str(), &db) == SQLITE_OK);
    CHECK(sqlite3_exec(db, "drop table document_mutations", nullptr, nullptr, nullptr) == SQLITE_OK);
    sqlite3_close(db);
    CHECK(!hasLocalWriteSchema(dbPath));
    {
        const auto missingSchema = checkLocalWriteSchema(dbPath);
        CHECK(missingSchema.has_value() && !missingSchema.value());
    }

    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (opened) {
        CHECK(!opened.value()->holdsWriterLock());
        auto refused = opened.value()->callWrite("settings.toolRules", "{}").wait();
        CHECK(!refused.has_value() && refused.error().code == Errc::SchemaMismatch);
    }
}

// Regression tests for A3-1 (CancelWithOuter UAF) and A3-2 (pre-stopped stop_token).
void testDatastoreCancel(const fs::path& dir) {
    const fs::path dbPath = dir / "nodetool.sqlite3";
    const fs::path projectsDir = dir / "projects";
    fs::create_directories(projectsDir);

    DatastoreOptions opts;
    opts.dataDir = dir;
    opts.database = dbPath;
    opts.writeModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.readModuleDir = NODETOOL_DATASTORE_MODULE_DIR;
    opts.userId = "u1";
    opts.projectFolders = {projectsDir};
    opts.appName = "nodetool-cancel-test";

    CHECK(Datastore::migrateDatabase(opts).has_value());
    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (!opened) return;
    auto store = std::move(opened).value();

    // Warm up both lanes so subsequent calls hit running workers immediately.
    CHECK(store->callWrite("settings.toolRules", "{}").wait().has_value());
    CHECK(store->callRead("projects.list", R"({"query":{}})").wait().has_value());

    // A3-2: Pre-stopped std::stop_token returns Cancelled without enqueueing or mutating SQLite.
    {
        std::stop_source preStopped;
        preStopped.request_stop();
        auto writeRes = store->callWrite("settings.setToolRule",
                                         R"({"name":"never_commit","rule":"always_allow"})", Priority::Interactive,
                                         preStopped.get_token())
                            .wait();
        CHECK(!writeRes.has_value() && writeRes.error().code == Errc::Cancelled);

        auto readRes = store->callRead("projects.list", R"({"query":{}})", Priority::Interactive,
                                       preStopped.get_token())
                           .wait();
        CHECK(!readRes.has_value() && readRes.error().code == Errc::Cancelled);

        // Drain the WriteLane with a subsequent read and verify zero DB mutation occurred.
        auto rules = store->callWrite("settings.toolRules", "{}").wait();
        CHECK(rules.has_value());
        if (rules) {
            CHECK(Json::parse(textOf(rules.value()))["alwaysAllow"].empty());
        }
    }

    // A3-1: Synchronous cancellation of a pending op via external std::stop_source
    // must never trigger a use-after-free in CancelWithOuter::operator().
    {
        sqlite3* extLock = nullptr;
        CHECK(sqlite3_open(pathToUtf8(dbPath).c_str(), &extLock) == SQLITE_OK);
        CHECK(sqlite3_exec(extLock, "begin immediate;", nullptr, nullptr, nullptr) == SQLITE_OK);

        // Block WriteLane on the SQLite write lock so the next op sits pending in the queue.
        auto blocker = store->callWrite("settings.setToolRule",
                                        R"({"name":"blocker_rule","rule":"always_allow"})", Priority::Interactive);
        std::this_thread::sleep_for(std::chrono::milliseconds(50 * kSlow));

        std::stop_source syncStop;
        auto pending = store->callWrite("settings.setToolRule",
                                        R"({"name":"cancelled_rule","rule":"always_allow"})", Priority::Interactive,
                                        syncStop.get_token());
        // Synchronously cancel the pending op on the calling thread.
        syncStop.request_stop();
        auto pendingRes = std::move(pending).wait();
        CHECK(!pendingRes.has_value() && pendingRes.error().code == Errc::Cancelled);

        CHECK(sqlite3_exec(extLock, "rollback;", nullptr, nullptr, nullptr) == SQLITE_OK);
        sqlite3_close(extLock);

        auto blockerRes = std::move(blocker).wait();
        CHECK(blockerRes.has_value());

        // Verify cancelled_rule never committed while blocker_rule did.
        auto rules = store->callWrite("settings.toolRules", "{}").wait();
        CHECK(rules.has_value());
        if (rules) {
            CHECK(Json::parse(textOf(rules.value()))["alwaysAllow"] == Json::array({"blocker_rule"}));
        }
    }

    // FB-1: Cancelling an already-started write mid-flight must not interrupt
    // SQLite mid-transaction or poison subsequent writes on the same Datastore.
    {
        sqlite3* extLock = nullptr;
        CHECK(sqlite3_open(pathToUtf8(dbPath).c_str(), &extLock) == SQLITE_OK);
        CHECK(sqlite3_exec(extLock, "begin immediate;", nullptr, nullptr, nullptr) == SQLITE_OK);

        std::stop_source inFlightStop;
        auto inFlight = store->callWrite("settings.setToolRule",
                                         R"({"name":"in_flight_cancelled","rule":"always_allow"})",
                                         Priority::Interactive, inFlightStop.get_token());
        // Let WriteLane dequeue and enter runtime.start() + SQLite lock wait.
        std::this_thread::sleep_for(std::chrono::milliseconds(50 * kSlow));

        inFlightStop.request_stop();
        auto inFlightRes = std::move(inFlight).wait();
        CHECK(!inFlightRes.has_value() && inFlightRes.error().code == Errc::Cancelled);

        CHECK(sqlite3_exec(extLock, "rollback;", nullptr, nullptr, nullptr) == SQLITE_OK);
        sqlite3_close(extLock);

        // Subsequent writes on the same Datastore must succeed without any
        // open-transaction error.
        auto after1 = store->callWrite("settings.setToolRule",
                                       R"({"name":"after_midflight_cancel_1","rule":"always_allow"})",
                                       Priority::Interactive)
                          .wait();
        CHECK(after1.has_value());
        if (!after1) {
            std::fprintf(stderr, "FB-1 after1 failed: %s\n", after1.error().message.c_str());
        }
        auto after2 = store->callWrite("settings.setToolRule",
                                       R"({"name":"after_midflight_cancel_2","rule":"always_allow"})",
                                       Priority::Interactive)
                          .wait();
        CHECK(after2.has_value());
        if (!after2) {
            std::fprintf(stderr, "FB-1 after2 failed: %s\n", after2.error().message.c_str());
        }

        auto rules = store->callWrite("settings.toolRules", "{}").wait();
        CHECK(rules.has_value());
        if (rules) {
            const auto allow = Json::parse(textOf(rules.value()))["alwaysAllow"];
            bool hasAfter1 = false;
            bool hasAfter2 = false;
            for (const auto& entry : allow) {
                if (entry == "after_midflight_cancel_1") {
                    hasAfter1 = true;
                }
                if (entry == "after_midflight_cancel_2") {
                    hasAfter2 = true;
                }
            }
            CHECK(hasAfter1);
            CHECK(hasAfter2);
        }
    }

    // FB-1 stress: rapid concurrent mid-flight cancellations on WriteLane must
    // never poison subsequent writes.
    for (int i = 0; i < 20; ++i) {
        std::stop_source stopSrc;
        auto op = store->callWrite("settings.setToolRule",
                                   R"({"name":"stress_cancel_)" + std::to_string(i) + R"(","rule":"always_allow"})",
                                   Priority::Default, stopSrc.get_token());
        std::thread canceller([&stopSrc] { stopSrc.request_stop(); });
        auto res = std::move(op).wait();
        canceller.join();
        CHECK(res.has_value() || res.error().code == Errc::Cancelled);
    }
    {
        auto finalWrite = store->callWrite("settings.setToolRule",
                                           R"({"name":"after_stress_cancel","rule":"always_allow"})",
                                           Priority::Interactive)
                              .wait();
        CHECK(finalWrite.has_value());
        if (!finalWrite) {
            std::fprintf(stderr, "FB-1 finalWrite failed: %s\n", finalWrite.error().message.c_str());
        }
    }

    // A3-1 TSan stress: rapid concurrent cancellations across threads on ReadLane.
    for (int i = 0; i < 40; ++i) {
        std::stop_source stopSrc;
        auto op = store->callRead("projects.list", R"({"query":{}})", Priority::Default, stopSrc.get_token());
        std::thread canceller([&stopSrc] { stopSrc.request_stop(); });
        auto res = std::move(op).wait();
        canceller.join();
        CHECK(res.has_value() || res.error().code == Errc::Cancelled);
    }

    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) try {
    const std::string mode = argc > 1 ? argv[1] : "writer_lock_basic";

    if (mode == "--hold" && argc >= 5) {
        const fs::path dir = argv[2];
        const fs::path ready = argv[3];
        const fs::path release = argv[4];
        const std::string inst = argc >= 6 ? argv[5] : "child";
        const std::string appName = argc >= 7 ? argv[6] : "";
        auto lock = WriterLock::acquire(dir, inst, appName);
        if (!lock) return 1;
        writeFile(ready, "ready");
        (void)waitForFile(release, std::chrono::milliseconds(15000));
        lock.value().release();
        return 0;
    }
    if (mode == "--hold-crash" && argc >= 4) {
        const fs::path dir = argv[2];
        const fs::path ready = argv[3];
        const std::string inst = argc >= 5 ? argv[4] : "crash";
        const std::string appName = argc >= 6 ? argv[5] : "";
        auto lock = WriterLock::acquire(dir, inst, appName);
        if (!lock) return 1;
        writeFile(ready, "ready");
        std::_Exit(0);
    }
    if (mode == "--try" && argc >= 3) {
        auto lock = WriterLock::acquire(fs::path(argv[2]), "try");
        if (!lock) return lock.error().code == Errc::Busy ? 2 : 1;
        return 0;
    }

    const fs::path dir =
        fs::temp_directory_path() / ("nodetool-datastore-" + mode + "-" + std::to_string(currentPid()));
    fs::remove_all(dir);
    fs::create_directories(dir);

    if (mode == "writer_lock_basic") testWriterLockBasic(dir);
    else if (mode == "writer_lock_contention") testWriterLockContention(dir, argv[0]);
    else if (mode == "writer_lock_crash") testWriterLockCrash(dir, argv[0]);
    else if (mode == "writer_lock_symlink") testWriterLockSymlink(dir);
    else if (mode == "change_bus_basic") testChangeBusBasic();
    else if (mode == "change_bus_concurrent") testChangeBusConcurrent();
    else if (mode == "datastore_open") testDatastoreOpen(dir);
    else if (mode == "datastore_schema") testDatastoreSchema(dir);
    else if (mode == "datastore_cancel") testDatastoreCancel(dir);
    else if (mode == "writer_lock_record") testWriterLockRecord(dir, argv[0]);
    else if (mode == "datastore_borrowed_lock") testDatastoreBorrowedLock(dir);
    else if (mode == "datastore_settled") testDatastoreSettled(dir);
    else if (mode == "datastore_dynamic_folders") testDatastoreDynamicFolders(dir);
    else {
        std::fprintf(stderr, "unknown test case: %s\n", mode.c_str());
        ++failures;
    }

    fs::remove_all(dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", mode.c_str(), failures);
    return failures == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::fprintf(stderr, "unhandled exception: %s\n", error.what());
    return 1;
}
