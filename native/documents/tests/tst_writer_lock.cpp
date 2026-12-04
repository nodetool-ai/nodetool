// Cross-platform advisory writer.lock unit and cross-process contention tests.
//   tst_writer_lock basic           acquire, metadata, release, re-acquire, destructor
//   tst_writer_lock move            move constructor and move assignment transfer lock cleanly
//   tst_writer_lock contention      second in-process acquire fails with Errc::Busy
//   tst_writer_lock cross_process   child process holding writer.lock blocks parent and vice versa
//   tst_writer_lock crash_recovery  process exit without release frees OS advisory lock
// Helper modes for cross-process tests:
//   tst_writer_lock --hold <dir> <readyFile> <releaseFile> [instanceId] [appName]
//   tst_writer_lock --hold-crash <dir> <readyFile> [instanceId] [appName]
//   tst_writer_lock --hold-exit <dir> <readyFile> <triggerFile> [instanceId] [appName]
//   tst_writer_lock --try <dir>
#include <nodetool/documents/writer_lock.h>

#include "test_platform.h"

#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include <vector>

namespace {

namespace fs = std::filesystem;
namespace tp = nodetool::documents::test_platform;
using namespace nodetool;
using namespace nodetool::documents;
using Clock = std::chrono::steady_clock;

int failures = 0;
#define CHECK(cond)                                                                       \
    do {                                                                                  \
        if (!(cond)) {                                                                    \
            ++failures;                                                                   \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
        }                                                                                 \
    } while (0)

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

void testBasic(const fs::path& dir) {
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
        const auto meta = nlohmann::json::parse(readText(lock.path()), nullptr, false);
        CHECK(meta.is_object());
        CHECK(meta.value("instanceId", std::string{}) == "inst-basic");
        CHECK(meta.value("appName", std::string{}) == "nodetool-chat");
        CHECK(meta.contains("pid") && meta["pid"].is_number_integer());
        CHECK(meta.contains("acquiredAtMs") && meta["acquiredAtMs"].is_number_integer());
#endif

        lock.release();
        CHECK(!lock.isLocked());
        CHECK(!static_cast<bool>(lock));
        lock.release();  // idempotent
        // Lock file inode stays in place (never unlinked).
        CHECK(fs::exists(dir / WriterLock::kFileName));

        auto reacquired = WriterLock::acquire(dir, "inst-basic-2");
        CHECK(reacquired.has_value());
    }

    // Destructor released the lock cleanly.
    auto afterDtor = WriterLock::acquire(dir, "inst-after-dtor");
    CHECK(afterDtor.has_value());
}

void testMove(const fs::path& dir) {
    const fs::path dirA = dir / "a";
    const fs::path dirB = dir / "b";
    auto a = WriterLock::acquire(dirA, "inst-a");
    auto b = WriterLock::acquire(dirB, "inst-b");
    CHECK(a.has_value() && b.has_value());
    if (!a || !b) return;

    WriterLock lockA = std::move(a).value();
    WriterLock movedA(std::move(lockA));
    CHECK(movedA.isLocked());
    CHECK(!WriterLock::acquire(dirA).has_value());

    WriterLock lockB = std::move(b).value();
    // Move-assigning lockB into movedA must release dirA and keep dirB locked.
    movedA = std::move(lockB);
    CHECK(movedA.isLocked());
    CHECK(movedA.path() == dirB / WriterLock::kFileName);

    auto reacquiredA = WriterLock::acquire(dirA);
    CHECK(reacquiredA.has_value());
    auto busyB = WriterLock::acquire(dirB);
    CHECK(!busyB.has_value() && busyB.error().code == Errc::Busy);
}

void testContention(const fs::path& dir) {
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
    const std::string expectedWithApp = "Database is already open in another app (nodetool-chat, PID " +
                                        std::to_string(tp::currentPid()) + "). Close the other app and try again.";
    CHECK(second.error().message == expectedWithApp);
#endif

    first.value().release();

    // Without appName, error falls back to PID only.
    auto noApp = WriterLock::acquire(dir, "holder-no-app");
    CHECK(noApp.has_value());
    if (!noApp) return;

    auto blockedNoApp = WriterLock::acquire(dir, "holder-3");
    CHECK(!blockedNoApp.has_value());
    CHECK(blockedNoApp.error().code == Errc::Busy);
    CHECK(blockedNoApp.error().subject == "writer_locked");
    CHECK(!blockedNoApp.error().retryable);
#ifndef _WIN32
    const std::string expectedPidOnly = "Database is already open in another app (PID " +
                                        std::to_string(tp::currentPid()) + "). Close the other app and try again.";
    CHECK(blockedNoApp.error().message == expectedPidOnly);
#endif

    noApp.value().release();

    auto third = WriterLock::acquire(dir, "holder-3");
    CHECK(third.has_value());
}

void testCrossProcess(const fs::path& dir, const std::string& selfPath) {
    const fs::path ready = dir / "child.ready";
    const fs::path release = dir / "child.release";
    auto child = tp::spawnProcess({selfPath, "--hold", tp::pathToUtf8(dir), tp::pathToUtf8(ready),
                                   tp::pathToUtf8(release), "child-writer", "nodetool-timeline"});
    CHECK(child.has_value());
    if (!child) return;
    CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));

    auto blocked = WriterLock::acquire(dir, "parent-writer", "nodetool-chat");
    CHECK(!blocked.has_value());
    CHECK(blocked.error().code == Errc::Busy);
    CHECK(blocked.error().subject == "writer_locked");
    CHECK(!blocked.error().retryable);
    CHECK(blocked.error().message.find("Database is already open in another app") != std::string::npos);
    CHECK(blocked.error().message.find("Close the other app and try again.") != std::string::npos);
#ifndef _WIN32
    CHECK(blocked.error().message.find("nodetool-timeline, PID ") != std::string::npos);
#endif

    writeFile(release, "go");
    CHECK(child->wait() == 0);

    auto acquired = WriterLock::acquire(dir, "parent-writer");
    CHECK(acquired.has_value());
    if (!acquired) return;

    // Reverse: parent holds lock, child --try must fail with exit code 2 (Busy).
    auto tryChild = tp::spawnProcess({selfPath, "--try", tp::pathToUtf8(dir)});
    CHECK(tryChild.has_value());
    if (tryChild) CHECK(tryChild->wait() == 2);

    acquired.value().release();

    auto tryChildOk = tp::spawnProcess({selfPath, "--try", tp::pathToUtf8(dir)});
    CHECK(tryChildOk.has_value());
    if (tryChildOk) CHECK(tryChildOk->wait() == 0);
}

void testCrashRecovery(const fs::path& dir, const std::string& selfPath) {
    // 1. Abrupt exit via std::_Exit without unlocking releases OS advisory lock.
    {
        const fs::path ready = dir / "crash.ready";
        auto child = tp::spawnProcess(
            {selfPath, "--hold-crash", tp::pathToUtf8(dir), tp::pathToUtf8(ready), "crashed-writer"});
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));
        CHECK(child->wait() == 0);

        auto recovered = WriterLock::acquire(dir, "recovered-writer");
        CHECK(recovered.has_value());
    }

    // 2. Hard process termination (SIGKILL on POSIX, TerminateProcess on Windows) releases OS lock.
    {
        const fs::path ready = dir / "kill.ready";
        const fs::path release = dir / "kill.release";
        auto child = tp::spawnProcess(
            {selfPath, "--hold", tp::pathToUtf8(dir), tp::pathToUtf8(ready), tp::pathToUtf8(release), "killed-writer"});
        CHECK(child.has_value());
        if (!child) return;
        CHECK(waitForFile(ready, std::chrono::milliseconds(5000)));
        CHECK(child->terminateAndWait());

        auto recovered = WriterLock::acquire(dir, "recovered-after-kill");
        CHECK(recovered.has_value());
    }
}

void testSymlinkRefusal(const fs::path& dir) {
    const fs::path victim = dir / "victim.txt";
    const std::string sentinel = "DO-NOT-TRUNCATE-E5\n";
    writeFile(victim, sentinel);

    const fs::path lockPath = dir / WriterLock::kFileName;
    std::error_code ec;
    fs::remove(lockPath, ec);
    fs::create_symlink(victim, lockPath, ec);
    if (ec) {
        // Symlink creation may require privilege on some Windows setups; fail explicitly on POSIX.
#ifndef _WIN32
        CHECK(false);
#endif
        return;
    }

    auto refused = WriterLock::acquire(dir, "symlink-attacker");
    CHECK(!refused.has_value());
    CHECK(readText(victim) == sentinel);

    fs::remove(lockPath, ec);
    const fs::path danglingTarget = dir / "dangling-target.txt";
    fs::create_symlink(danglingTarget, lockPath, ec);
    CHECK(!ec);
    auto refusedDangling = WriterLock::acquire(dir, "dangling-attacker");
    CHECK(!refusedDangling.has_value());
    CHECK(!fs::exists(danglingTarget));
    fs::remove(lockPath, ec);

    // A directory at writer.lock must also be refused cleanly.
    fs::create_directory(lockPath, ec);
    CHECK(!ec);
    auto refusedDir = WriterLock::acquire(dir, "dir-attacker");
    CHECK(!refusedDir.has_value());
    fs::remove(lockPath, ec);
}

} // namespace

int main(int argc, char** argv) try {
    const std::string mode = argc > 1 ? argv[1] : "basic";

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
    if (mode == "--hold-exit" && argc >= 5) {
        const fs::path dir = argv[2];
        const fs::path ready = argv[3];
        const fs::path trigger = argv[4];
        const std::string inst = argc >= 6 ? argv[5] : "crash-delayed";
        const std::string appName = argc >= 7 ? argv[6] : "";
        auto lock = WriterLock::acquire(dir, inst, appName);
        if (!lock) return 1;
        writeFile(ready, "ready");
        (void)waitForFile(trigger, std::chrono::milliseconds(15000));
        std::_Exit(0);
    }
    if (mode == "--try" && argc >= 3) {
        auto lock = WriterLock::acquire(fs::path(argv[2]), "try");
        if (!lock) return lock.error().code == Errc::Busy ? 2 : 1;
        return 0;
    }

    const std::string suffix = mode + "-" + std::to_string(tp::currentPid());
    const fs::path dir = fs::temp_directory_path() / ("documents-writer-lock-" + suffix);
    fs::remove_all(dir);
    fs::create_directories(dir);

    if (mode == "basic") testBasic(dir);
    else if (mode == "move") testMove(dir);
    else if (mode == "contention") testContention(dir);
    else if (mode == "cross_process") testCrossProcess(dir, argv[0]);
    else if (mode == "crash_recovery") testCrashRecovery(dir, argv[0]);
    else if (mode == "symlink_refusal") testSymlinkRefusal(dir);
    else {
        std::fprintf(stderr, "unknown test case: %s\n", mode.c_str());
        return 1;
    }

    fs::remove_all(dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", mode.c_str(), failures);
    return failures == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::fprintf(stderr, "unhandled exception: %s\n", error.what());
    return 1;
}
