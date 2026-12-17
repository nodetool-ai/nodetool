#include "scheduler_service.h"

#include "nodetool/daemon/client.h"
#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <charconv>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <filesystem>
#include <iostream>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#if !defined(_WIN32)
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <sys/file.h>
#include <unistd.h>
#else
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <io.h>
#include <windows.h>
#include <shellapi.h>
#endif

// `nodetool-scheduler` executable (docs/plans/native-apps/daemon-generic-store.md section 4, T7).
// Supervises trigger schedules, file watches, and job dispatch over nodetool::daemon::Client.
// Speaks line-delimited JSON control frames over stdin/stdout with nodetool-daemon.
namespace {

namespace fs = std::filesystem;
namespace sched = nodetool::daemon::scheduler;
namespace wire = nodetool::daemon::wire;
namespace transport = nodetool::daemon::transport;
using Json = nlohmann::json;

struct Args {
    fs::path database;
    fs::path graphRunner;
    std::string userId = "1";
    std::chrono::milliseconds sweepInterval{5000};
    std::chrono::milliseconds idleExitGrace{300};
    bool backgroundSweeps = true;
};

int usage() {
    std::cerr << "usage: nodetool-scheduler --database <path> [--user <id>] [--sweep-ms <ms>] "
                 "[--graph-runner <path>] [--idle-exit-ms <ms>] [--no-background-sweeps]\n";
    return 2;
}

std::optional<std::uint64_t> parseNumber(const std::string& text) {
    std::uint64_t value = 0;
    const auto [end, ec] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (ec != std::errc() || end != text.data() + text.size()) return std::nullopt;
    return value;
}

// Single-instance advisory lock per data folder (<dataDir>/scheduler.lock).
// Guarantees two active schedulers can never run simultaneously against one data folder.
class SchedulerLock {
public:
    SchedulerLock() = default;
    SchedulerLock(const SchedulerLock&) = delete;
    SchedulerLock& operator=(const SchedulerLock&) = delete;
    ~SchedulerLock() { release(); }

    bool acquire(const fs::path& lockPath) {
        std::error_code ec;
        if (!lockPath.parent_path().empty()) {
            fs::create_directories(lockPath.parent_path(), ec);
        }
#if !defined(_WIN32)
        const int fd = ::open(lockPath.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        if (fd < 0) return false;
        if (::flock(fd, LOCK_EX | LOCK_NB) != 0) {
            ::close(fd);
            return false;
        }
        (void)::ftruncate(fd, 0);
        const std::string pidStr = std::to_string(static_cast<long long>(::getpid())) + "\n";
        (void)::write(fd, pidStr.data(), pidStr.size());
        m_fd = fd;
        return true;
#else
        const HANDLE h = CreateFileW(lockPath.c_str(), GENERIC_READ | GENERIC_WRITE,
                                     FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS,
                                     FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return false;
        OVERLAPPED ov{};
        if (LockFileEx(h, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, MAXDWORD, MAXDWORD, &ov) == 0) {
            CloseHandle(h);
            return false;
        }
        m_handle = h;
        return true;
#endif
    }

    void release() noexcept {
#if !defined(_WIN32)
        if (m_fd >= 0) {
            (void)::flock(m_fd, LOCK_UN);
            ::close(m_fd);
            m_fd = -1;
        }
#else
        if (m_handle != INVALID_HANDLE_VALUE) {
            OVERLAPPED ov{};
            (void)UnlockFileEx(m_handle, 0, MAXDWORD, MAXDWORD, &ov);
            CloseHandle(m_handle);
            m_handle = INVALID_HANDLE_VALUE;
        }
#endif
    }

private:
#if !defined(_WIN32)
    int m_fd = -1;
#else
    HANDLE m_handle = INVALID_HANDLE_VALUE;
#endif
};

class ControlWriter {
public:
    void send(const Json& msg) {
        const std::string line = msg.dump(-1, ' ', false, Json::error_handler_t::replace) + "\n";
        const std::lock_guard lock(m_mutex);
        std::fwrite(line.data(), 1, line.size(), stdout);
        std::fflush(stdout);
    }

private:
    std::mutex m_mutex;
};

class ClientPool {
public:
    ClientPool(nodetool::daemon::ConnectOptions baseOpts, std::string primaryUserId,
               std::shared_ptr<nodetool::daemon::Client> primary)
        : m_baseOpts(std::move(baseOpts)) {
        m_clients.emplace(std::move(primaryUserId), std::move(primary));
    }

    std::shared_ptr<nodetool::daemon::Client> get(const std::string& userId) {
        const std::string effective = userId.empty() ? m_baseOpts.userId : userId;
        {
            const std::lock_guard lock(m_mutex);
            if (const auto it = m_clients.find(effective); it != m_clients.end()) {
                return it->second;
            }
        }
        auto opts = m_baseOpts;
        opts.userId = effective;
        auto res = nodetool::daemon::Client::connect(opts);
        if (!res) {
            std::cerr << "nodetool-scheduler: failed to connect daemon client for user " << effective
                      << ": " << res.error().message << '\n';
            return nullptr;
        }
        std::shared_ptr<nodetool::daemon::Client> opened(std::move(res).value());
        std::shared_ptr<nodetool::daemon::Client> duplicate;
        std::shared_ptr<nodetool::daemon::Client> winner;
        {
            const std::lock_guard lock(m_mutex);
            auto [it, inserted] = m_clients.emplace(effective, opened);
            if (inserted) {
                winner = opened;
            } else {
                winner = it->second;
                duplicate = std::move(opened);
            }
        }
        if (duplicate) {
            (void)duplicate->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        }
        return winner;
    }

    void shutdownAll(std::chrono::steady_clock::time_point deadline) {
        std::vector<std::shared_ptr<nodetool::daemon::Client>> list;
        {
            const std::lock_guard lock(m_mutex);
            list.reserve(m_clients.size());
            for (auto& [uid, client] : m_clients) {
                list.push_back(std::move(client));
            }
            m_clients.clear();
        }
        for (auto& client : list) {
            if (client) (void)client->shutdown(deadline);
        }
    }

private:
    nodetool::daemon::ConnectOptions m_baseOpts;
    std::mutex m_mutex;
    std::unordered_map<std::string, std::shared_ptr<nodetool::daemon::Client>> m_clients;
};

#if defined(_WIN32)
std::string wideToUtf8(const wchar_t* input) {
    if (input == nullptr || input[0] == L'\0') return {};
    const int needed = WideCharToMultiByte(CP_UTF8, 0, input, -1, nullptr, 0, nullptr, nullptr);
    if (needed <= 1) return {};
    std::string out(static_cast<std::size_t>(needed - 1), '\0');
    (void)WideCharToMultiByte(CP_UTF8, 0, input, -1, out.data(), needed, nullptr, nullptr);
    return out;
}
#endif

} // namespace

int main(int argc, char** argv) {
    transport::ignoreBrokenPipeSignal();

    Args args;
#if defined(_WIN32)
    int wargc = 0;
    LPWSTR* wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
    struct LocalFreeGuard {
        LPWSTR* ptr = nullptr;
        ~LocalFreeGuard() {
            if (ptr != nullptr) LocalFree(ptr);
        }
    } wargvGuard{wargv};
    if (wargv == nullptr || wargc <= 1) return usage();
    for (int i = 1; i < wargc; ++i) {
        const std::string flag = wideToUtf8(wargv[i]);
        if (flag == "--help" || flag == "-h") return usage();
        if (flag == "--no-background-sweeps") {
            args.backgroundSweeps = false;
            continue;
        }
        if (i + 1 >= wargc) {
            std::cerr << "nodetool-scheduler: " << flag << " needs a value\n";
            return 2;
        }
        const wchar_t* rawVal = wargv[++i];
        if (flag == "--database") {
            args.database = fs::path(rawVal);
        } else if (flag == "--graph-runner") {
            args.graphRunner = fs::path(rawVal);
        } else {
            const std::string value = wideToUtf8(rawVal);
            if (flag == "--user") {
                args.userId = value;
            } else if (flag == "--sweep-ms") {
                const auto n = parseNumber(value);
                if (!n) return usage();
                args.sweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*n, 50));
            } else if (flag == "--idle-exit-ms") {
                const auto n = parseNumber(value);
                if (!n) return usage();
                args.idleExitGrace = std::chrono::milliseconds(*n);
            } else {
                std::cerr << "nodetool-scheduler: unknown flag " << flag << '\n';
                return 2;
            }
        }
    }
#else
    if (argc <= 1) return usage();
    for (int i = 1; i < argc; ++i) {
        const std::string flag(argv[i]);
        if (flag == "--help" || flag == "-h") return usage();
        if (flag == "--no-background-sweeps") {
            args.backgroundSweeps = false;
            continue;
        }
        if (i + 1 >= argc) {
            std::cerr << "nodetool-scheduler: " << flag << " needs a value\n";
            return 2;
        }
        const std::string value(argv[++i]);
        if (flag == "--database") {
            args.database = wire::pathFromUtf8(value);
        } else if (flag == "--user") {
            args.userId = value;
        } else if (flag == "--graph-runner") {
            args.graphRunner = wire::pathFromUtf8(value);
        } else if (flag == "--sweep-ms") {
            const auto n = parseNumber(value);
            if (!n) return usage();
            args.sweepInterval = std::chrono::milliseconds(std::max<std::uint64_t>(*n, 50));
        } else if (flag == "--idle-exit-ms") {
            const auto n = parseNumber(value);
            if (!n) return usage();
            args.idleExitGrace = std::chrono::milliseconds(*n);
        } else {
            std::cerr << "nodetool-scheduler: unknown flag " << flag << '\n';
            return 2;
        }
    }
#endif
    if (args.database.empty()) return usage();

    const fs::path dataDir = args.database.parent_path();
    SchedulerLock lock;
    // Brief retry in case a previous scheduler is mid-exit during supervised restart.
    bool locked = false;
    for (int i = 0; i < 40; ++i) {
        if (lock.acquire(dataDir / "scheduler.lock")) {
            locked = true;
            break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(25));
    }
    if (!locked) {
        std::cerr << "nodetool-scheduler: another scheduler already holds scheduler.lock for " << dataDir.string() << '\n';
        return 1;
    }

    nodetool::daemon::ConnectOptions connectOpts;
    connectOpts.database = args.database;
    connectOpts.userId = args.userId;
    connectOpts.appName = "nodetool-scheduler";
    connectOpts.startOnDemand = false;
    connectOpts.startTimeout = std::chrono::milliseconds(10000);

    auto clientRes = nodetool::daemon::Client::connect(connectOpts);
    if (!clientRes) {
        std::cerr << "nodetool-scheduler: failed to connect to daemon: " << clientRes.error().message << '\n';
        return 1;
    }
    std::shared_ptr<nodetool::daemon::Client> primaryClient(std::move(clientRes).value());
    auto clientPool = std::make_shared<ClientPool>(connectOpts, args.userId, primaryClient);

    auto writer = std::make_shared<ControlWriter>();
    auto inFlightRpcs = std::make_shared<std::atomic<int>>(0);

    sched::SchedulerService::Options svcOpts;
    svcOpts.client = primaryClient.get();
    svcOpts.clientForUser = [clientPool](const std::string& uid) { return clientPool->get(uid); };
    svcOpts.dataDir = dataDir;
    svcOpts.graphRunner = args.graphRunner;
    svcOpts.sweepInterval = args.sweepInterval;
    svcOpts.backgroundSweeps = args.backgroundSweeps;
    svcOpts.onActiveChanged = [writer](bool active) {
        writer->send(Json{{"type", "state"}, {"active", active}});
    };

    auto svcRes = sched::SchedulerService::open(std::move(svcOpts));
    if (!svcRes) {
        std::cerr << "nodetool-scheduler: failed to open service: " << svcRes.error().message << '\n';
        clientPool->shutdownAll(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        return 1;
    }
    auto service = std::move(svcRes).value();

    writer->send(Json{
        {"type", "ready"},
        {"pid", static_cast<std::int64_t>(transport::selfPid())},
        {"active", service->hasActiveWork()},
    });

    using Clock = std::chrono::steady_clock;
    std::optional<Clock::time_point> idleSince;
    bool shutdownRequested = false;
    std::string readBuf;

    auto processLine = [&](const std::string& line) {
        if (line.empty()) return;
        const Json msg = Json::parse(line, nullptr, false);
        if (!msg.is_object()) return;
        const std::string type = msg.value("type", std::string());
        if (type == "shutdown") {
            shutdownRequested = true;
            return;
        }
        if (type == "notify") {
            service->notify();
            return;
        }
        if (type == "rpc") {
            if (!msg.contains("id") || !msg["id"].is_number_unsigned()) return;
            const std::uint64_t id = msg["id"].get<std::uint64_t>();
            const std::string method = msg.value("method", std::string());
            const std::string userId = msg.value("userId", args.userId);
            const Json params = (msg.contains("params") && msg["params"].is_object()) ? msg["params"] : Json::object();
            idleSince.reset();
            inFlightRpcs->fetch_add(1, std::memory_order_relaxed);
            service->handleRpc(method, userId, params, [writer, inFlightRpcs, id](sched::TriggerRpcOutcome outcome) {
                Json reply{
                    {"type", "reply"},
                    {"id", id},
                    {"active", outcome.active},
                };
                if (outcome.error) {
                    reply["ok"] = false;
                    reply["error"] = wire::toJson(*outcome.error);
                } else {
                    reply["ok"] = true;
                    reply["result"] = std::move(outcome.result);
                }
                writer->send(reply);
                inFlightRpcs->fetch_sub(1, std::memory_order_relaxed);
            });
        }
    };

#if !defined(_WIN32)
    (void)::fcntl(STDIN_FILENO, F_SETFL, O_NONBLOCK);
#endif

    while (!shutdownRequested) {
#if !defined(_WIN32)
        pollfd pfd{STDIN_FILENO, POLLIN, 0};
        const int pr = ::poll(&pfd, 1, 50);
        if (pr > 0) {
            if ((pfd.revents & POLLIN) != 0) {
                char chunk[4096];
                for (;;) {
                    const ssize_t n = ::read(STDIN_FILENO, chunk, sizeof(chunk));
                    if (n > 0) {
                        readBuf.append(chunk, static_cast<std::size_t>(n));
                    } else if (n == 0) {
                        shutdownRequested = true;
                        break;
                    } else {
                        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
                        shutdownRequested = true;
                        break;
                    }
                }
                std::size_t nl = std::string::npos;
                while ((nl = readBuf.find('\n')) != std::string::npos) {
                    std::string line = readBuf.substr(0, nl);
                    if (!line.empty() && line.back() == '\r') line.pop_back();
                    readBuf.erase(0, nl + 1);
                    processLine(line);
                }
            } else if ((pfd.revents & (POLLHUP | POLLERR | POLLNVAL)) != 0) {
                shutdownRequested = true;
            }
        }
#else
        const HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
        DWORD avail = 0;
        if (hIn == INVALID_HANDLE_VALUE || hIn == nullptr || PeekNamedPipe(hIn, nullptr, 0, nullptr, &avail, nullptr) == 0) {
            const DWORD err = GetLastError();
            if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) {
                shutdownRequested = true;
            } else {
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
        } else if (avail > 0) {
            char chunk[4096];
            DWORD readBytes = 0;
            if (ReadFile(hIn, chunk, std::min<DWORD>(avail, sizeof(chunk)), &readBytes, nullptr) == 0 || readBytes == 0) {
                shutdownRequested = true;
            } else {
                readBuf.append(chunk, readBytes);
                std::size_t nl = std::string::npos;
                while ((nl = readBuf.find('\n')) != std::string::npos) {
                    std::string line = readBuf.substr(0, nl);
                    if (!line.empty() && line.back() == '\r') line.pop_back();
                    readBuf.erase(0, nl + 1);
                    processLine(line);
                }
            }
        } else {
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
#endif

        if (shutdownRequested) break;

        const bool busy = service->hasActiveWork() || inFlightRpcs->load(std::memory_order_relaxed) > 0;
        if (busy) {
            idleSince.reset();
        } else if (args.idleExitGrace.count() > 0) {
            const auto now = Clock::now();
            if (!idleSince) {
                idleSince = now;
            } else if (now - *idleSince >= args.idleExitGrace) {
                writer->send(Json{{"type", "idle_exit"}});
                break;
            }
        }
    }

    (void)service->shutdown(Clock::now() + std::chrono::seconds(5));
    service.reset();
    clientPool->shutdownAll(Clock::now() + std::chrono::seconds(2));
    primaryClient.reset();
    lock.release();
    return 0;
}
