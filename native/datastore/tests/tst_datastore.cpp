// Verify headers compile cleanly when Qt's `emit` macro is active.
#define emit
#include <nodetool/datastore/change_bus.h>
#include <nodetool/datastore/datastore.h>
#include <nodetool/datastore/writer_lock.h>
#undef emit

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
#endif
#endif
#if !defined(__has_feature) || !(__has_feature(thread_sanitizer) || __has_feature(address_sanitizer))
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

std::optional<ChildProcess> spawnProcess(const std::vector<std::string>& args) {
    if (args.empty()) return std::nullopt;
#ifdef _WIN32
    std::string cmdLine;
    for (std::size_t i = 0; i < args.size(); ++i) {
        if (i > 0) cmdLine.push_back(' ');
        cmdLine += "\"" + args[i] + "\"";
    }
    STARTUPINFOA si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    std::vector<char> mutableCmd(cmdLine.begin(), cmdLine.end());
    mutableCmd.push_back('\0');
    if (!::CreateProcessA(nullptr, mutableCmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si,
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

#ifndef _WIN32
        const auto meta = Json::parse(readText(lock.path()), nullptr, false);
        CHECK(meta.is_object());
        CHECK(meta.value("instanceId", std::string{}) == "inst-basic");
        CHECK(meta.value("appName", std::string{}) == "nodetool-chat");
        CHECK(meta.contains("pid") && meta["pid"].is_number_integer());
        CHECK(meta.contains("acquiredAtMs") && meta["acquiredAtMs"].is_number_integer());
#endif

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
#ifndef _WIN32
        const std::string expected = "Database is already open in another app (nodetool-chat, PID " +
                                     std::to_string(currentPid()) + "). Close the other app and try again.";
        CHECK(second.error().message == expected);
#endif
        first.value().release();

        auto noApp = WriterLock::acquire(dir, "holder-no-app");
        CHECK(noApp.has_value());
        auto blocked = WriterLock::acquire(dir, "holder-3");
        CHECK(!blocked.has_value() && blocked.error().code == Errc::Busy);
#ifndef _WIN32
        const std::string expectedPidOnly = "Database is already open in another app (PID " +
                                            std::to_string(currentPid()) + "). Close the other app and try again.";
        CHECK(blocked.error().message == expectedPidOnly);
#endif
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
#ifndef _WIN32
    CHECK(blocked.error().message.find("nodetool-timeline, PID ") != std::string::npos);
#endif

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
    if (ec) {
#ifndef _WIN32
        CHECK(false);
#endif
        return;
    }

    auto refused = WriterLock::acquire(dir, "symlink-attacker");
    CHECK(!refused.has_value());
    CHECK(readText(victim) == sentinel);

    fs::remove(lockPath, ec);
    const fs::path dangling = dir / "dangling-target.txt";
    fs::create_symlink(dangling, lockPath, ec);
    CHECK(!ec);
    CHECK(!WriterLock::acquire(dir, "dangling").has_value());
    CHECK(!fs::exists(dangling));
    fs::remove(lockPath, ec);

    fs::create_directory(lockPath, ec);
    CHECK(!ec);
    CHECK(!WriterLock::acquire(dir, "dir").has_value());
    fs::remove(lockPath, ec);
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

        bus.publish(ChangeEvent{"timeline", "tl-1", "proj-1", "updated", "2026-12-04T00:00:01Z", "inst-a", 1});
        CHECK(rx1->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(rx2->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(seen1.size() == 1 && seen1[0].id == "tl-1" && seen1[0].revision == "2026-12-04T00:00:01Z");
        CHECK(seen2.size() == 1 && seen2[0].id == "tl-1" && seen2[0].writerInstanceId == "inst-a");

        // Dropping sub1 stops delivery to rx1 while rx2 keeps receiving.
        sub1 = Subscription{};
        CHECK(bus.subscriberCount() == 1);
        bus.publish(ChangeEvent{"workflow", "wf-1", "proj-1", "created", "2026-12-04T00:00:02Z", "inst-a", 0});
        CHECK(rx1->drainAll() == 0);
        CHECK(rx2->waitAndDrainOne(std::chrono::milliseconds(500)));
        CHECK(seen1.size() == 1);
        CHECK(seen2.size() == 2 && seen2[1].kind == "workflow" && seen2[1].change == "created");

        // Publish while sub2 is alive, then drop sub2 BEFORE draining rx2: queued thunk must be silenced.
        bus.publish(ChangeEvent{"timeline", "tl-2", "proj-1", "deleted", std::nullopt, "inst-a", 0});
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
        bus.publish(ChangeEvent{"asset", "a-1", "proj-1", "created", std::nullopt, "inst-a", 0});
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
        bus.publish(ChangeEvent{"setting", "s-1", {}, "updated", std::nullopt, "inst-a", 0});
        bus.publish(ChangeEvent{"setting", "s-2", {}, "updated", std::nullopt, "inst-a", 0});
        (void)rx->drainAll();
        CHECK(hits == 1);
    }
}

void testChangeBusConcurrent() {
    ChangeBus bus;
    auto rx = std::make_shared<ManualReceiver>();
    std::atomic<bool> stop{false};
    std::atomic<std::size_t> delivered{0};

    // Dedicated receiver thread draining posted callbacks.
    std::thread receiverThread([&] {
        while (!stop.load(std::memory_order_acquire)) {
            (void)rx->waitAndDrainOne(std::chrono::milliseconds(5));
        }
        (void)rx->drainAll();
    });

    // Multiple publisher threads hammering publish().
    std::vector<std::thread> publishers;
    for (int t = 0; t < 4; ++t) {
        publishers.emplace_back([&, t] {
            for (int i = 0; i < 200; ++i) {
                bus.publish(ChangeEvent{"timeline", "doc-" + std::to_string(t) + "-" + std::to_string(i), "p1",
                                        "updated", "rev-" + std::to_string(i), "inst-tsan", 1});
            }
        });
    }

    // Concurrent subscribe + unsubscribe churn across threads.
    std::vector<std::thread> churners;
    for (int t = 0; t < 3; ++t) {
        churners.emplace_back([&] {
            for (int i = 0; i < 150; ++i) {
                auto sub = bus.subscribe(rx, [&delivered](ChangeEvent) {
                    delivered.fetch_add(1, std::memory_order_relaxed);
                });
                if ((i % 7) == 0) std::this_thread::yield();
            }
        });
    }

    // Long-lived subscriber that stays alive through the entire storm.
    std::atomic<std::size_t> steadyDelivered{0};
    auto steadySub = bus.subscribe(rx, [&steadyDelivered](ChangeEvent) {
        steadyDelivered.fetch_add(1, std::memory_order_relaxed);
    });

    for (auto& th : publishers) th.join();
    for (auto& th : churners) th.join();
    // Publish one final event after all publishers join to guarantee steadySub saw traffic.
    bus.publish(ChangeEvent{"timeline", "final", "p1", "updated", "rev-final", "inst-tsan", 1});

    stop.store(true, std::memory_order_release);
    rx->post([] {});  // wake receiver thread
    receiverThread.join();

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

    // WriteLane call via callWrite(Bytes) and writeCaller().
    auto setRule = store->callWrite("settings.setToolRule",
                                    bytesOf(R"({"name":"web_fetch","rule":"always_allow"})"), Priority::Interactive)
                       .wait();
    CHECK(setRule.has_value());
    if (setRule) {
        CHECK(Json::parse(textOf(setRule.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
    }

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
#ifndef _WIN32
    CHECK(second.error().message.find("nodetool-datastore-test, PID ") != std::string::npos);
#endif

    // Clean shutdown closes SQLite and releases writer.lock.
    CHECK(store->shutdown(Clock::now() + std::chrono::seconds(static_cast<long long>(5) * kSlow)) ==
          ShutdownStatus::Complete);
    CHECK(!store->holdsWriterLock());

    // Post-shutdown calls fail with Cancelled.
    auto afterStop = caller("settings.toolRules", "{}", Priority::Interactive).wait();
    CHECK(!afterStop.has_value() && afterStop.error().code == Errc::Cancelled);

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

void testDatastoreSchema(const fs::path& dir) {
    // WriteLane rejects an unlocked WriterLock.
    {
        WriteLaneOptions laneOpts;
        laneOpts.database = dir / "unused.sqlite3";
        laneOpts.userId = "u1";
        auto unlocked = WriteLane::open(std::move(laneOpts), WriterLock{});
        CHECK(!unlocked.has_value() && unlocked.error().code == Errc::Invalid);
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

    sqlite3* db = nullptr;
    CHECK(sqlite3_open(pathToUtf8(dbPath).c_str(), &db) == SQLITE_OK);
    CHECK(sqlite3_exec(db, "drop table document_mutations", nullptr, nullptr, nullptr) == SQLITE_OK);
    sqlite3_close(db);
    CHECK(!hasLocalWriteSchema(dbPath));

    auto opened = Datastore::open(opts);
    CHECK(opened.has_value());
    if (opened) {
        CHECK(!opened.value()->holdsWriterLock());
        auto refused = opened.value()->callWrite("settings.toolRules", "{}").wait();
        CHECK(!refused.has_value() && refused.error().code == Errc::SchemaMismatch);
    }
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
