// nodetool-migrate: the database migrations of a data folder, in a process of
// their own (docs/plans/native-apps/daemon.md, section 8). The owner of the
// folder keeps `writer.lock` and starts this helper. The helper takes no lock.
// It runs the TypeScript MigrationRunner from the migrate-only bundle
// (migrate/entry.mjs) in QuickJS on the built-in SQLite, and ends.
//
//   nodetool-migrate --database <path> --parent-locked <instanceId> [--bundle <migrate.bin>]
//   nodetool-migrate compile --bundle <migrate.js> --out <migrate.bin>
//
// Exit status: 0 the schema is current, 1 the migration failed, 2 usage,
// 3 refused: the holder record of writer.lock does not name the parent process
// and <instanceId>, 4 the parent ended while the migration ran.
// stdout: one line {"applied": <count>}. stderr: the failure and the log.
#include "host/sqlite.h"
#include "js/engine.h"

#include <nodetool/datastore/writer_lock.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <span>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <tlhelp32.h>
#else
#include <pthread.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
#endif

namespace {

namespace fs = std::filesystem;
namespace js = gr::js;
using Clock = std::chrono::steady_clock;
using Args = const std::vector<js::Value>&;

constexpr int kExitOk = 0;
constexpr int kExitFailed = 1;
constexpr int kExitUsage = 2;
constexpr int kExitRefused = 3;
constexpr int kExitParentGone = 4;

// The file format of migrate.bin: this magic, the FNV-1a hash of the payload
// in 8 little-endian bytes, then the engine's module bytecode. The bytecode
// is valid only for the QuickJS build of the helper that wrote it, and the
// engine refuses another version.
constexpr std::array<std::uint8_t, 8> kMagic{'N', 'T', 'M', 'I', 'G', 'R', '0', '1'};
constexpr std::size_t kHeaderSize = kMagic.size() + 8;
constexpr std::size_t kHeapBytes = std::size_t(512) << 20U;
constexpr std::size_t kMaxTimers = 1000;

std::uint64_t fnv1a(std::span<const std::uint8_t> bytes) noexcept {
    std::uint64_t hash = 14695981039346656037ULL;
    for (const std::uint8_t byte : bytes) {
        hash ^= byte;
        hash *= 1099511628211ULL;
    }
    return hash;
}

std::string utf8(const fs::path& path) {
    const auto text = path.u8string();
    return {text.begin(), text.end()};
}

fs::path pathOf(std::string_view text) { return fs::path(std::u8string(text.begin(), text.end())); }

std::optional<std::vector<std::uint8_t>> readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    std::vector<std::uint8_t> out{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    if (in.bad()) return std::nullopt;
    return out;
}

// --- The process: its own file, its parent ---------------------------------

fs::path selfExecutable() {
#if defined(_WIN32)
    std::wstring buffer(32768, L'\0');
    const DWORD size = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
    if (size == 0 || size >= buffer.size()) return {};
    buffer.resize(size);
    return fs::path(buffer);
#elif defined(__APPLE__)
    std::uint32_t size = 0;
    (void)_NSGetExecutablePath(nullptr, &size);
    std::string buffer(size, '\0');
    if (_NSGetExecutablePath(buffer.data(), &size) != 0) return {};
    std::error_code ec;
    const fs::path resolved = fs::canonical(fs::path(buffer.c_str()), ec);
    return ec ? fs::path(buffer.c_str()) : resolved;
#else
    std::error_code ec;
    const fs::path resolved = fs::read_symlink("/proc/self/exe", ec);
    return ec ? fs::path() : resolved;
#endif
}

// The id of the process that started this one. 0: not known.
std::int64_t parentPid() noexcept {
#if defined(_WIN32)
    const DWORD self = GetCurrentProcessId();
    const HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return 0;
    std::int64_t parent = 0;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot, &entry) != 0) {
        do {
            if (entry.th32ProcessID == self) {
                parent = static_cast<std::int64_t>(entry.th32ParentProcessID);
                break;
            }
        } while (Process32NextW(snapshot, &entry) != 0);
    }
    (void)CloseHandle(snapshot);
    return parent;
#else
    return static_cast<std::int64_t>(::getppid());
#endif
}

// Ends this process when the parent ends, because the parent's writer.lock is
// the only thing that keeps another owner away from the database. A kill in
// the middle of a statement is safe: SQLite's journal keeps the file whole,
// and the next helper takes over the migration lock row.
//
// Thread affinity: the constructor and the destructor run on the main thread.
// The watch thread reads only its own copies of the parent's id and handle,
// and the stop token. The destructor asks it to stop and joins it.
class ParentWatch {
public:
    explicit ParentWatch(std::int64_t parent) {
#if defined(_WIN32)
        // The watch thread owns the handle of the parent, and its end closes it.
        struct CloseHandleDeleter {
            void operator()(void* handle) const noexcept {
                if (handle != nullptr) (void)CloseHandle(handle);
            }
        };
        std::unique_ptr<void, CloseHandleDeleter> process(OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(parent)));
        m_thread = std::jthread([process = std::move(process)](const std::stop_token& stop) {
            while (!stop.stop_requested()) {
                if (!process || WaitForSingleObject(process.get(), 100) != WAIT_TIMEOUT) std::_Exit(kExitParentGone);
            }
        });
#else
        m_thread = std::jthread([parent](const std::stop_token& stop) {
            std::mutex mutex;
            std::condition_variable_any wake;
            while (!stop.stop_requested()) {
                // An orphan gets a new parent, so the id changes when the parent ends.
                if (static_cast<std::int64_t>(::getppid()) != parent) std::_Exit(kExitParentGone);
                std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::milliseconds(100), [] { return false; });
            }
        });
#endif
    }

private:
    std::jthread m_thread;
};

// Runs `body` on a new thread with the stack the engine's limit assumes
// (js::kWorkerStackBytes), and waits. Windows sets that stack at link time.
void runOnEngineStack(const std::function<void()>& body) {
#if defined(_WIN32)
    body();
#else
    pthread_attr_t attr;
    if (pthread_attr_init(&attr) != 0) {
        body();
        return;
    }
    (void)pthread_attr_setstacksize(&attr, js::kWorkerStackBytes);
    pthread_t thread{};
    const auto entry = [](void* arg) -> void* {
        (*static_cast<const std::function<void()>*>(arg))();
        return nullptr;
    };
    // `body` outlives the thread: this function joins it before it returns.
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-const-cast): the pthread entry takes void*
    const bool started = pthread_create(&thread, &attr, entry, const_cast<std::function<void()>*>(&body)) == 0;
    (void)pthread_attr_destroy(&attr);
    if (started) (void)pthread_join(thread, nullptr);
    else body();
#endif
}

std::string hostName() {
#if defined(_WIN32)
    std::array<char, 256> buffer{};
    DWORD size = static_cast<DWORD>(buffer.size());
    if (GetComputerNameA(buffer.data(), &size) != 0) return std::string(buffer.data(), size);
    return "localhost";
#else
    std::array<char, 256> buffer{};
    if (::gethostname(buffer.data(), buffer.size() - 1) == 0) return buffer.data();
    return "localhost";
#endif
}

// --- The bundle --------------------------------------------------------------

// migrate.bin: beside the helper, then in Contents/Resources/modules of a
// macOS bundle, then in `modules` beside the helper.
fs::path findBundle() {
    const fs::path self = selfExecutable();
    if (self.empty()) return {};
    std::error_code ec;
    const fs::path dir = self.parent_path();
    for (const fs::path& candidate : {dir / "migrate.bin",
#if defined(__APPLE__)
                                      dir.parent_path() / "Resources" / "modules" / "migrate.bin",
#endif
                                      dir / "modules" / "migrate.bin"}) {
        if (fs::is_regular_file(candidate, ec)) return candidate;
    }
    return {};
}

std::span<const std::uint8_t> bundlePayload(const std::vector<std::uint8_t>& file) {
    if (file.size() <= kHeaderSize || !std::equal(kMagic.begin(), kMagic.end(), file.begin())) {
        throw std::runtime_error("the bundle is not a migrate.bin of this helper");
    }
    std::uint64_t stored = 0;
    for (std::size_t i = 0; i < 8; ++i) stored |= std::uint64_t(file[kMagic.size() + i]) << (8 * i);
    const std::span<const std::uint8_t> payload(file.data() + kHeaderSize, file.size() - kHeaderSize);
    if (stored != fnv1a(payload)) throw std::runtime_error("the bundle is damaged: its hash differs");
    return payload;
}

int compile(const fs::path& source, const fs::path& out) {
    const auto text = readFile(source);
    if (!text) {
        std::fprintf(stderr, "nodetool-migrate: cannot read %s\n", utf8(source).c_str());
        return kExitFailed;
    }
    std::vector<std::uint8_t> bytecode;
    std::string error;
    runOnEngineStack([&] {
        try {
            const auto engine = js::createQuickJsEngine();
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the file's bytes are the source text
            bytecode = engine->compileModule(std::string_view(reinterpret_cast<const char*>(text->data()), text->size()),
                                             utf8(source.filename()));
        } catch (const std::exception& e) {
            error = e.what();
        }
    });
    if (!error.empty() || bytecode.empty()) {
        std::fprintf(stderr, "nodetool-migrate: cannot compile %s: %s\n", utf8(source).c_str(), error.c_str());
        return kExitFailed;
    }
    std::vector<std::uint8_t> file(kMagic.begin(), kMagic.end());
    const std::uint64_t hash = fnv1a(bytecode);
    for (std::size_t i = 0; i < 8; ++i) file.push_back(static_cast<std::uint8_t>(hash >> (8 * i)));
    file.insert(file.end(), bytecode.begin(), bytecode.end());
    std::ofstream stream(out, std::ios::binary | std::ios::trunc);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): binary write
    stream.write(reinterpret_cast<const char*>(file.data()), static_cast<std::streamsize>(file.size()));
    stream.close();
    if (!stream) {
        std::fprintf(stderr, "nodetool-migrate: cannot write %s\n", utf8(out).c_str());
        return kExitFailed;
    }
    return kExitOk;
}

// --- The run ---------------------------------------------------------------

// What the host functions and the completion of the bundle share with run().
// Engine thread only. It holds engine values, so run() clears it before the
// engine goes.
struct RunState {
    struct Timer {
        Clock::time_point due;
        js::Value callback;
    };
    std::vector<Timer> timers;
    bool done = false;
    std::string error;
};

struct Outcome {
    bool ok = false;
    std::size_t applied = 0;
    std::string error;
};

// Loads the bundle and runs it to its end. `parent` holds writer.lock. Engine thread: the thread of
// runOnEngineStack owns the engine and everything here.
Outcome run(const std::vector<std::uint8_t>& bundle, const fs::path& database, std::int64_t parent) {
    Outcome outcome;
    // Shared: the host functions and the completion callbacks, which the
    // engine keeps until it is destroyed, hold it beside this function.
    const auto state = std::make_shared<RunState>();
    std::unique_ptr<js::Engine> engine = js::createQuickJsEngine();
    try {
        js::Engine& e = *engine;
        e.setMemoryLimit(kHeapBytes);
        gr::HostOptions options;
        options.sqliteDirectory = utf8(database.parent_path());
        // The parent serves this database and started this process to migrate it (refusal() checked both).
        options.sqliteOwnerPid = parent;

        js::Value host = e.object();
        js::Value sqlite = e.object();
        gr::host::installSqlite(e, sqlite, options);
        e.set(host, "sqlite", sqlite);

        js::Value migrate = e.object();
        e.set(migrate, "database", e.string(utf8(database)));
        e.set(migrate, "log", e.function("log", 2, [](js::Engine& en, Args a) {
            const std::string level = !a.empty() ? en.toString(a[0]) : "info";
            const std::string message = a.size() > 1 ? en.toString(a[1]) : "";
            std::fprintf(stderr, "[migrate %s] %s\n", level.c_str(), message.c_str());
            return en.undefined();
        }));
        e.set(migrate, "hostname", e.function("hostname", 0, [](js::Engine& en, Args) { return en.string(hostName()); }));
        // randomHex(count): `count` random bytes as lowercase hex, for row ids and the lock row's owner.
        e.set(migrate, "randomHex", e.function("randomHex", 1, [](js::Engine& en, Args a) {
            const double count = a.empty() ? 0 : en.toNumber(a[0]);
            if (!(count >= 1 && count <= 64)) throw std::runtime_error("randomHex: the count must be between 1 and 64");
            static constexpr std::string_view kDigits = "0123456789abcdef";
            std::random_device device;
            std::string out;
            for (int i = 0; i < static_cast<int>(count); ++i) {
                const unsigned byte = device() & 0xFFU;
                out.push_back(kDigits[byte >> 4U]);
                out.push_back(kDigits[byte & 0xFU]);
            }
            return en.string(out);
        }));
        // setTimer(callback, ms): the callback runs once, after every pending job.
        e.set(migrate, "setTimer", e.function("setTimer", 2, [state](js::Engine& en, Args a) {
            if (a.empty() || !en.isFunction(a[0])) throw std::runtime_error("setTimer: the callback must be a function");
            const double ms = a.size() > 1 ? en.toNumber(a[1]) : 0;
            if (!(ms >= 0 && ms <= 3600000)) throw std::runtime_error("setTimer: the delay must be between 0 and 3600000 ms");
            if (state->timers.size() >= kMaxTimers) throw std::runtime_error("setTimer: too many pending timers");
            state->timers.push_back({Clock::now() + std::chrono::milliseconds(static_cast<std::int64_t>(ms)), a[0]});
            return en.undefined();
        }));
        e.set(host, "migrate", migrate);
        e.set(e.global(), "__host", host);

        const js::Value evaluation = e.evaluateBytecode(bundlePayload(bundle));
        if (e.isPromise(evaluation)) {
            js::then(
                e, evaluation, [state](js::Engine&, const js::Value&) { state->done = true; },
                [state](js::Engine& en, const js::Value& reason) {
                    state->done = true;
                    state->error = en.toString(reason);
                    if (state->error.empty()) state->error = "the migration failed with no message";
                });
        } else {
            state->done = true;
        }
        while (true) {
            (void)e.drainJobs();
            if (state->done) break;
            if (state->timers.empty()) throw std::runtime_error("the migration stopped with no result");
            const auto next = std::min_element(state->timers.begin(), state->timers.end(),
                                               [](const RunState::Timer& a, const RunState::Timer& b) { return a.due < b.due; });
            std::this_thread::sleep_until(next->due);
            const js::Value callback = next->callback;
            state->timers.erase(next);
            (void)e.call(callback, e.undefined(), {});
        }
        if (!state->error.empty()) {
            outcome.error = state->error;
        } else {
            const double applied = e.toNumber(e.get(e.global(), "__migrated"));
            if (applied >= 0) {
                outcome.ok = true;
                outcome.applied = static_cast<std::size_t>(applied);
            } else {
                outcome.error = "the bundle ended with no count of applied migrations";
            }
        }
    } catch (const std::exception& e) {
        outcome.ok = false;
        outcome.error = e.what();
    }
    // Every engine value goes before the engine.
    state->timers.clear();
    engine->releaseRunResources();
    engine->releaseContextResources();
    engine.reset();
    return outcome;
}

// Whether the holder record of <dbDir>/writer.lock names this process's
// parent, `instanceId` and this database. Empty: it does. Otherwise the reason.
std::string refusal(const fs::path& database, const std::string& instanceId, std::int64_t parent) {
    if (instanceId.empty()) return "--parent-locked names no instance";
    if (parent <= 0) return "the parent process is not known";
    const auto holder = nodetool::datastore::WriterLock::readHolder(database.parent_path());
    if (!holder) return "writer.lock has no holder record: " + holder.error().message;
    if (holder.value().pid != parent) {
        return "writer.lock names process " + std::to_string(holder.value().pid) + ", and the parent is " + std::to_string(parent);
    }
    if (holder.value().instanceId != instanceId) return "writer.lock names another instance than --parent-locked";
    if (!holder.value().database.empty() && holder.value().database != utf8(database.filename())) {
        return "writer.lock names the database " + holder.value().database;
    }
    return {};
}

int usage() {
    std::fprintf(stderr, "usage: nodetool-migrate --database <path> --parent-locked <instanceId> [--bundle <migrate.bin>]\n"
                         "       nodetool-migrate compile --bundle <migrate.js> --out <migrate.bin>\n");
    return kExitUsage;
}

int migrate(const std::vector<std::string>& args) {
    fs::path database;
    fs::path bundlePath;
    std::string instanceId;
    for (std::size_t i = 0; i < args.size(); ++i) {
        if (i + 1 >= args.size()) return usage();
        const std::string& flag = args[i];
        const std::string& value = args[++i];
        if (flag == "--database") database = pathOf(value);
        else if (flag == "--parent-locked") instanceId = value;
        else if (flag == "--bundle") bundlePath = pathOf(value);
        else return usage();
    }
    if (database.empty() || !database.is_absolute() || instanceId.empty()) return usage();

    const std::int64_t parent = parentPid();
    if (const std::string reason = refusal(database, instanceId, parent); !reason.empty()) {
        std::fprintf(stderr, "nodetool-migrate: refused: %s\n", reason.c_str());
        return kExitRefused;
    }
    const ParentWatch watch(parent);

    if (bundlePath.empty()) bundlePath = findBundle();
    const auto bundle = bundlePath.empty() ? std::nullopt : readFile(bundlePath);
    if (!bundle) {
        std::fprintf(stderr, "nodetool-migrate: migrate.bin was not found beside the helper\n");
        return kExitFailed;
    }
    Outcome outcome;
    runOnEngineStack([&] { outcome = run(*bundle, database, parent); });
    if (!outcome.ok) {
        std::fprintf(stderr, "nodetool-migrate: %s\n", outcome.error.c_str());
        return kExitFailed;
    }
    std::printf("{\"applied\": %zu}\n", outcome.applied);
    return kExitOk;
}

int runMain(const std::vector<std::string>& args) {
    if (args.empty()) return usage();
    if (args.front() == "compile") {
        if (args.size() != 5 || args[1] != "--bundle" || args[3] != "--out") return usage();
        return compile(pathOf(args[2]), pathOf(args[4]));
    }
    return migrate(args);
}

} // namespace

#if defined(_WIN32)
// The wide command line: `argv` of main is in the ANSI code page.
int wmain(int argc, wchar_t** argv) try {
    std::vector<std::string> args;
    for (int i = 1; i < argc; ++i) {
        const auto text = fs::path(argv[i]).u8string();
        args.emplace_back(text.begin(), text.end());
    }
    return runMain(args);
} catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-migrate: %s\n", e.what());
    return kExitFailed;
}
#else
int main(int argc, char** argv) try {
    return runMain(std::vector<std::string>(argv + std::min(argc, 1), argv + argc));
} catch (const std::exception& e) {
    std::fprintf(stderr, "nodetool-migrate: %s\n", e.what());
    return kExitFailed;
} catch (...) {
    std::fprintf(stderr, "nodetool-migrate: unknown exception\n");
    return kExitFailed;
}
#endif
