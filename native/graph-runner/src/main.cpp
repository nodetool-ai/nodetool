// nodetool-graph-runner: runs a NodeTool graph with the C++ kernel and the
// TypeScript node bodies in an embedded JavaScript engine.
//
//   nodetool-graph-runner run [--bundle <guest.js|guest.bin>] --graph <graph.json> [--params '<json>'] [--trigger-event '<json>']
//                             [--job-id <id>] [--workflow-id <id>] [--project-id <id>] [--repeat <n>] [--job-summary]
//                             [--data-dir <dir>] [--user <id>] [--no-daemon] [--no-daemon-start]
//                             [--sqlite-dir <dir> [--models-db <file>]]
//                             [--workspace <dir>] [--read-root <dir>]... [--asset-dir <dir>]
//                             [--secrets <file.json>] [--allow-http] [--allow-media | --no-media]
//                             [--media-encoder <name>]...
//                             [--package-assets <dir>] [--fake-providers] [--host-threads <n>]
//   nodetool-graph-runner compile --bundle <guest.js> --out <guest.bin>
//
// By default `run` matches the desktop app's local defaults:
// - bundle: --bundle, NODETOOL_GUEST_BUNDLE, or guest.bin / guest.js beside this executable
// - data dir: --data-dir, NODETOOL_DATA_DIR, or the OS default NodeTool data folder
// - daemon: connects to the daemon of <data-dir>/nodetool.sqlite3 as --user ("1" by default),
//   starting nodetool-daemon when none runs (NODETOOL_DAEMON_PATH, beside this executable, or
//   ../Helpers/nodetool-daemon). Pass --no-daemon, set NODETOOL_DAEMON=0, or pass --models-db
//   to run without the daemon. Pass --no-daemon-start or set NODETOOL_DAEMON_NO_START=1 to
//   connect only to an already-running daemon without cold-starting one.
// - workspace: --workspace, NODETOOL_WORKSPACES_DIR/<user>, or <data-dir>/workspaces/<user>
// - asset dir: --asset-dir, ASSET_FOLDER, STORAGE_PATH, or <data-dir>/assets
// - GPU enabled (--no-gpu disables), media enabled (--no-media disables) with default encoders
//   libx264, libx265, h264_videotoolbox, h264_mf, h264_vaapi, libvpx, libvpx-vp9, aac, aac_at,
//   libmp3lame, libopus, libvorbis, flac, pcm_s16le, pcm_f32le (pass --media-encoder to override).
//
// `run` prints every kernel ProcessingMessage as one JSON line on stdout.
// The job summary the library sends after the terminal job_update is
// printed only with --job-summary, so the default output stays comparable
// with the TypeScript kernel's stream. Exit status: 0 completed, 1 failed
// or cancelled, 2 usage error. It runs through gr::GraphRunner, the same
// library API the node editor uses. --sqlite-dir grants node code a directory
// for SQLite database files (HostOptions::sqliteDirectory). Without it, node
// code gets in-memory databases only. --models-db names the model database
// inside that directory (ContextOptions::modelOptionsJson databasePath), so
// context.createAsset can save media outputs into --asset-dir.
//
// In daemon mode every model method of the run is a daemon request
// (HostOptions::modelCall) as --user ("1" by default), and assets.localPath
// resolves stored asset files through the daemon when supported. No model
// database opens in this process, so --data-dir and --models-db exclude each
// other. Needs a build with NODETOOL_GRAPH_RUNNER_DAEMON.
//
// --host-threads sets the thread count of each process lane that runs native
// host jobs (HostOptions::cpuThreads, ioThreads and networkThreads). 0 runs
// them inline on the runner thread (HostOptions::inlineHostJobs). Without the
// flag the lanes have their default sizes. After the last run the CLI destroys
// the runner and gives the lanes kLaneShutdownGrace to finish. If a lane thread
// is still running a job then, it prints a warning and ends the process with
// std::quick_exit and the run's exit status, so static destructors never run
// under a live job.
#include "graph_runner_internal.h"
#include "kernel/json_fast.h"
#include "nodetool/graph_runner.h"
#include "nodetool/host_lanes.h"
#include "nodetool/module_runtime.h"
#include "nodetool/provider_bridge.h"
#include "nodetool/python_bridge.h"
#ifdef NODETOOL_GRAPH_RUNNER_REALTIME
#include "nodetool/realtime/live_bench.h"
#include "nodetool/realtime/offline.h"
#endif

#ifdef NODETOOL_GRAPH_RUNNER_DAEMON
#include "nodetool/daemon/model_call.h"
#endif
#ifdef NODETOOL_GRAPH_RUNNER_SIDECAR
#include "sidecar_supervisor.h"
#endif

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <climits>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <psapi.h>
#include <shellapi.h>
#else
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#include <mach/mach.h>
#endif
#endif

#if !defined(GR_CLI_SANITIZER_BUILD)
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__) || defined(__SANITIZE_LEAK__) || \
    defined(__SANITIZE_UNDEFINED__)
#define GR_CLI_SANITIZER_BUILD 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer) || \
    __has_feature(leak_sanitizer) || __has_feature(memory_sanitizer) || \
    __has_feature(undefined_behavior_sanitizer)
#define GR_CLI_SANITIZER_BUILD 1
#endif
#endif
#endif

namespace {

// How long the lanes get to finish their jobs before the CLI exits.
constexpr auto kLaneShutdownGrace = std::chrono::seconds(2);
// Thresholds gating post-flush idle GC in `module-serve`.
constexpr size_t kModuleGcGrowthBytes = size_t{32} * 1024U * 1024U;
constexpr size_t kModuleGcCallInterval = 64;

int usage(const char* message) {
  if (message) std::fprintf(stderr, "error: %s\n", message);
  std::fprintf(stderr,
               "usage:\n"
               "  nodetool-graph-runner live <plan.json> --duration <seconds> --fps <rate> --out <new-dir> [--slot <id=file>]...\n"
               "  nodetool-graph-runner live bench <plan.json> --profile <idle|busy|stall|swap> --seconds <s> [--null-audio] [--budget <file>] [--json <file>]\n"
               "      (both require NODETOOL_GRAPH_RUNNER_REALTIME=ON)\n"
               "  nodetool-graph-runner run [--bundle <guest.js|guest.bin>] --graph "
               "<graph.json> [--params '<json>'] [--trigger-event '<json>']\n"
               "      [--job-id <id>] [--workflow-id <id>] [--project-id <id>] [--repeat <n>] [--job-summary]\n"
               "      [--data-dir <dir>] [--user <id>] [--no-daemon] [--no-daemon-start]\n"
               "      [--sqlite-dir <dir> [--models-db <file>]]\n"
               "      [--workspace <dir>] [--read-root <dir>]... [--asset-dir <dir>]\n"
               "      [--secrets <file.json>] [--allow-http] [--allow-media | --no-media]\n"
               "      [--media-encoder <name>]...\n"
               "      [--package-assets <dir>] [--package-media-cache-dir <dir>]\n"
               "      [--fake-providers] [--host-threads <n>]\n"
               "      [--python-worker-url <url>] [--python-worker-token <token>] [--python-worker-cmd <cmd>]\n"
               "      [--no-gpu] [--gpu-readback-intermediate] [--exit-on-stdin-close]\n"
               "      [--control-stdin] [--check-only]\n"
               "  nodetool-graph-runner can-run [--bundle <guest.js|guest.bin>] --graph <graph.json> [run options]\n"
               "  nodetool-graph-runner compile --bundle <guest.js> --out <guest.bin>\n");
  return 2;
}

#if defined(_WIN32)
std::string wideToUtf8(std::wstring_view input) {
  if (input.empty()) return {};
  const int needed =
      WideCharToMultiByte(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), nullptr, 0, nullptr, nullptr);
  if (needed <= 0) return {};
  std::string out(static_cast<std::size_t>(needed), '\0');
  (void)WideCharToMultiByte(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), out.data(), needed, nullptr,
                            nullptr);
  return out;
}

std::wstring utf8ToWide(std::string_view input) {
  if (input.empty()) return {};
  const int needed =
      MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), nullptr, 0);
  if (needed <= 0) return {};
  std::wstring out(static_cast<std::size_t>(needed), L'\0');
  (void)MultiByteToWideChar(CP_UTF8, 0, input.data(), static_cast<int>(input.size()), out.data(), needed);
  return out;
}

std::filesystem::path utf8Path(const std::string& utf8) {
  return utf8.empty() ? std::filesystem::path{} : std::filesystem::path(utf8ToWide(utf8));
}

std::string pathToUtf8(const std::filesystem::path& path) {
  return wideToUtf8(path.wstring());
}
#else
std::filesystem::path utf8Path(const std::string& utf8) {
  return std::filesystem::path(utf8);
}

std::string pathToUtf8(const std::filesystem::path& path) {
  return path.string();
}
#endif

bool isReadableFile(const std::string& path) {
#ifndef _WIN32
  // Non-blocking open + fstat S_ISREG avoids hanging on FIFOs and rejects
  // non-regular bundle inputs before worker startup (ASTRA-R2-GR-18).
  const int fd = ::open(path.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) return false;
  struct stat st {};
  const bool ok = ::fstat(fd, &st) == 0 && S_ISREG(st.st_mode);
  (void)::close(fd);
  return ok;
#else
  std::error_code ec;
  const auto fsPath = utf8Path(path);
  if (!std::filesystem::is_regular_file(fsPath, ec) || ec) return false;
  std::ifstream in(fsPath, std::ios::binary);
  return in.good();
#endif
}

bool readFile(const std::string& path, std::string& out) {
  std::error_code ec;
  const auto fsPath = utf8Path(path);
  if (std::filesystem::is_directory(fsPath, ec)) return false;
  std::ifstream in(fsPath, std::ios::binary);
  if (!in) return false;
  if (std::filesystem::is_regular_file(fsPath, ec) && !ec) {
    const auto fileSize = std::filesystem::file_size(fsPath, ec);
    if (!ec) {
      out.resize(static_cast<size_t>(fileSize));
      if (fileSize > 0 && !in.read(out.data(), static_cast<std::streamsize>(fileSize))) {
        out.clear();
        return false;
      }
      return true;
    }
  }
  out.clear();
  std::array<char, 65536> buf{};
  while (in) {
    in.read(buf.data(), static_cast<std::streamsize>(buf.size()));
    const std::streamsize got = in.gcount();
    if (got > 0) out.append(buf.data(), static_cast<size_t>(got));
  }
  return in.eof();
}

bool writeStdoutLine(std::string_view line) {
  const bool ok =
      (line.empty() || std::fwrite(line.data(), 1, line.size(), stdout) == line.size()) &&
      std::fputc('\n', stdout) != EOF &&
      std::fflush(stdout) == 0 &&
      std::ferror(stdout) == 0;
  if (!ok) std::clearerr(stdout);
  return ok;
}

#ifndef _WIN32
// Raw POSIX pipe descriptor pair.
// Thread affinity: value type; when owned by signalPipe(), immutable after
// first initialization and written from the async-signal-safe handler while
// read by TerminationMonitor's watcher thread.
struct SignalPipe {
  int readEnd = -1;
  int writeEnd = -1;
};

SignalPipe openNonBlockingPipe() {
  std::array<int, 2> fds{-1, -1};
  if (::pipe(fds.data()) != 0) return {};
  auto closeBoth = [&fds]() noexcept {
    if (fds[0] >= 0) (void)::close(fds[0]);
    if (fds[1] >= 0) (void)::close(fds[1]);
  };
  for (const int fd : fds) {
    if (::fcntl(fd, F_SETFD, FD_CLOEXEC) != 0) {
      closeBoth();
      return {};
    }
    const int flags = ::fcntl(fd, F_GETFL, 0);
    if (flags < 0 ||
        ::fcntl(fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK))) != 0) {
      closeBoth();
      return {};
    }
  }
  return {fds[0], fds[1]};
}

// Self-pipe written by the async-signal-safe SIGTERM/SIGINT handler.
// Process-lifetime immutable static object: initialized once before POSIX
// sigaction installation and intentionally never closed or destroyed (ASTRA-R3-GR-20).
// Thread affinity: read end polled by TerminationMonitor's watcher thread;
// write end written only from the async-signal-safe POSIX signal handler.
const SignalPipe& signalPipe() {
  static const SignalPipe pipe = openNonBlockingPipe();
  return pipe;
}

// RAII owner for an internal non-blocking wake pipe.
// Thread affinity: read/write ends may be used across threads while open;
// destroyed only after all threads touching the pipe have joined.
class UniquePipe {
public:
  UniquePipe() : pipe_(openNonBlockingPipe()) {}
  ~UniquePipe() {
    if (pipe_.readEnd >= 0) (void)::close(pipe_.readEnd);
    if (pipe_.writeEnd >= 0) (void)::close(pipe_.writeEnd);
  }
  UniquePipe(const UniquePipe&) = delete;
  UniquePipe& operator=(const UniquePipe&) = delete;

  int readFd() const noexcept { return pipe_.readEnd; }
  int writeFd() const noexcept { return pipe_.writeEnd; }
  bool valid() const noexcept { return pipe_.readEnd >= 0 && pipe_.writeEnd >= 0; }
  void notify() const noexcept {
    if (pipe_.writeEnd < 0) return;
    const char byte = 1;
    (void)::write(pipe_.writeEnd, &byte, 1);
  }

private:
  SignalPipe pipe_;
};

// Reads one newline-delimited line from STDIN_FILENO, returning false when
// EOF arrives or termination is requested. Falls back to bounded polling when
// `stopNotifyFd` could not be allocated (FD exhaustion).
bool readLineInterruptible(std::string& buffer, std::string& line, int stopNotifyFd,
                           const std::function<bool()>& stopRequested) {
  auto takeLine = [&]() -> bool {
    const size_t nl = buffer.find('\n');
    if (nl == std::string::npos) return false;
    line.assign(buffer.data(), nl);
    buffer.erase(0, nl + 1);
    return true;
  };
  if (takeLine()) return true;
  std::array<char, 65536> chunk{};
  for (;;) {
    if (stopRequested && stopRequested()) return false;
    std::array<struct pollfd, 2> fds{};
    nfds_t nfds = 0;
    fds[nfds++] = {STDIN_FILENO, POLLIN, 0};
    int stopIdx = -1;
    if (stopNotifyFd >= 0) {
      stopIdx = static_cast<int>(nfds);
      fds[nfds++] = {stopNotifyFd, POLLIN, 0};
    }
    const int pollTimeoutMs = stopNotifyFd >= 0 ? -1 : 50;
    const int pr = ::poll(fds.data(), nfds, pollTimeoutMs);
    if (pr < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (pr == 0) continue;
    if (stopIdx >= 0 && (static_cast<unsigned>(fds[stopIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
      return false;
    }
    const unsigned inEv = static_cast<unsigned>(fds[0].revents);
    if ((inEv & static_cast<unsigned>(POLLIN)) != 0u) {
      const ssize_t n = ::read(STDIN_FILENO, chunk.data(), chunk.size());
      if (n > 0) {
        buffer.append(chunk.data(), static_cast<size_t>(n));
        if (takeLine()) return true;
        continue;
      }
      if (n < 0 && errno == EINTR) continue;
      if (!buffer.empty()) {
        line = std::move(buffer);
        buffer.clear();
        return true;
      }
      return false;
    }
    if ((inEv & (static_cast<unsigned>(POLLHUP) | static_cast<unsigned>(POLLERR) | static_cast<unsigned>(POLLNVAL))) !=
        0u) {
      if (!buffer.empty()) {
        line = std::move(buffer);
        buffer.clear();
        return true;
      }
      return false;
    }
  }
}
#endif

// Watches POSIX SIGTERM/SIGINT (via the async-signal-safe self-pipe) and,
// optionally, stdin EOF (--exit-on-stdin-close), invoking the active
// cancellation hook as soon as termination is requested.
//
// Thread affinity: thread-safe. `State::mutex` guards `onStop`; atomics guard
// `stopRequested`, `receivedSignal`, `shutdownWatcher`, and `exited`.
class TerminationMonitor {
public:
  explicit TerminationMonitor(bool watchStdin, int notifyWriteFd = -1)
      : state_(std::make_shared<State>(notifyWriteFd)) {
#ifndef _WIN32
    const int sigReadFd = signalPipe().readEnd;
    if (sigReadFd < 0 && !watchStdin) return;
    const auto state = state_;
    watcher_ = std::thread([state, sigReadFd, watchStdin] {
      bool pollStdin = false;
      bool throttleStdinReads = false;
      bool nonPollableStdin = false;
      if (watchStdin) {
        struct stat st {};
        if (::fstat(STDIN_FILENO, &st) != 0) {
          state->triggerStop(0);
        } else {
          // Always monitor stdin inside the interruptible poll loop with
          // bounded reads per iteration so devices like /dev/zero never trap
          // shutdown in an uninterruptible drain loop (ASTRA-R2-GR-19).
          pollStdin = true;
          throttleStdinReads = !S_ISFIFO(st.st_mode) && !S_ISSOCK(st.st_mode) && !S_ISREG(st.st_mode) &&
                               ::isatty(STDIN_FILENO) == 0;
        }
      }
      auto pauseAfterContinuousStdin = [&]() -> bool {
        // Wait briefly on wakePipe + sigReadFd only so a never-ending device
        // such as /dev/zero stays near 0% CPU while remaining immediately
        // interruptible by stop() or SIGTERM/SIGINT.
        std::array<struct pollfd, 2> waitFds{};
        nfds_t nwait = 0;
        int wIdx = -1;
        int sIdx = -1;
        if (state->wakePipe.valid()) {
          wIdx = static_cast<int>(nwait);
          waitFds[nwait++] = {state->wakePipe.readFd(), POLLIN, 0};
        }
        if (sigReadFd >= 0) {
          sIdx = static_cast<int>(nwait);
          waitFds[nwait++] = {sigReadFd, POLLIN, 0};
        }
        if (nwait == 0) {
          std::this_thread::sleep_for(std::chrono::milliseconds(20));
          return !state->shutdownWatcher.load(std::memory_order_acquire);
        }
        const int pr = ::poll(waitFds.data(), nwait, 20);
        if (pr > 0) {
          if (wIdx >= 0 && (static_cast<unsigned>(waitFds[wIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
            return false;
          }
          if (sIdx >= 0 && (static_cast<unsigned>(waitFds[sIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
            std::array<uint8_t, 64> bytes{};
            int firstSig = 0;
            for (;;) {
              const ssize_t n = ::read(sigReadFd, bytes.data(), bytes.size());
              if (n > 0) {
                if (firstSig == 0) firstSig = static_cast<int>(bytes[0]);
                continue;
              }
              break;
            }
            state->triggerStop(firstSig != 0 ? firstSig : SIGTERM);
          }
        }
        return !state->shutdownWatcher.load(std::memory_order_acquire);
      };
      while (!state->shutdownWatcher.load(std::memory_order_acquire)) {
        if (nonPollableStdin) {
          // On macOS, poll() reports POLLNVAL for character devices such as
          // /dev/zero. Probe one bounded chunk per 20 ms while keeping wake
          // pipe and signal pipe immediately interruptible (ASTRA-R2-GR-19).
          std::array<char, 4096> buf{};
          const ssize_t n = ::read(STDIN_FILENO, buf.data(), buf.size());
          if (n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
            nonPollableStdin = false;
            state->triggerStop(0);
            continue;
          }
          if (!pauseAfterContinuousStdin()) break;
          continue;
        }
        std::array<struct pollfd, 3> fds{};
        nfds_t nfds = 0;
        int wakeIdx = -1;
        int sigIdx = -1;
        int stdinIdx = -1;
        if (state->wakePipe.valid()) {
          wakeIdx = static_cast<int>(nfds);
          fds[nfds++] = {state->wakePipe.readFd(), POLLIN, 0};
        }
        if (sigReadFd >= 0) {
          sigIdx = static_cast<int>(nfds);
          fds[nfds++] = {sigReadFd, POLLIN, 0};
        }
        if (pollStdin) {
          stdinIdx = static_cast<int>(nfds);
          fds[nfds++] = {STDIN_FILENO, POLLIN, 0};
        }
        if (nfds == 0) break;
        // Only poll indefinitely when the internal wake pipe is valid; under
        // FD exhaustion, fall back to bounded polling so stop() never hangs.
        const int pollTimeoutMs = wakeIdx >= 0 ? -1 : 50;
        const int pr = ::poll(fds.data(), nfds, pollTimeoutMs);
        if (pr < 0) {
          if (errno == EINTR) continue;
          break;
        }
        if (pr == 0) continue;
        if (wakeIdx >= 0 && (static_cast<unsigned>(fds[wakeIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
          break;
        }
        if (sigIdx >= 0 && (static_cast<unsigned>(fds[sigIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
          std::array<uint8_t, 64> bytes{};
          int firstSig = 0;
          for (;;) {
            const ssize_t n = ::read(sigReadFd, bytes.data(), bytes.size());
            if (n > 0) {
              if (firstSig == 0) firstSig = static_cast<int>(bytes[0]);
              continue;
            }
            break;
          }
          state->triggerStop(firstSig != 0 ? firstSig : SIGTERM);
        }
        if (stdinIdx >= 0 && fds[stdinIdx].revents != 0) {
          const unsigned ev = static_cast<unsigned>(fds[stdinIdx].revents);
          if ((ev & static_cast<unsigned>(POLLIN)) != 0u) {
            std::array<char, 4096> buf{};
            const ssize_t n = ::read(STDIN_FILENO, buf.data(), buf.size());
            if (n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
              pollStdin = false;
              state->triggerStop(0);
            } else if (n > 0 && throttleStdinReads) {
              if (!pauseAfterContinuousStdin()) break;
            }
          } else if ((ev & static_cast<unsigned>(POLLNVAL)) != 0u && throttleStdinReads) {
            // macOS poll() returns POLLNVAL for non-TTY character devices such
            // as /dev/null and /dev/zero. Distinguish EOF (/dev/null) from a
            // continuous byte source (/dev/zero) with one bounded read.
            std::array<char, 4096> buf{};
            const ssize_t n = ::read(STDIN_FILENO, buf.data(), buf.size());
            pollStdin = false;
            if (n > 0) {
              nonPollableStdin = true;
              if (!pauseAfterContinuousStdin()) break;
            } else if (n == 0 || (errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
              state->triggerStop(0);
            }
          } else if ((ev & (static_cast<unsigned>(POLLHUP) | static_cast<unsigned>(POLLERR) |
                            static_cast<unsigned>(POLLNVAL))) != 0u) {
            pollStdin = false;
            state->triggerStop(0);
          }
        }
      }
    });
#else
    (void)notifyWriteFd;
    if (!watchStdin) return;
    const auto state = state_;
    watcher_ = std::thread([state] {
      const auto markExited = [&state] { state->exited.store(true, std::memory_order_release); };
      const HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
      if (handle == INVALID_HANDLE_VALUE || handle == nullptr) {
        if (!state->shutdownWatcher.load(std::memory_order_acquire)) state->triggerStop(0);
        markExited();
        return;
      }
      std::array<char, 256> buffer{};
      DWORD bytesRead = 0;
      while (!state->shutdownWatcher.load(std::memory_order_acquire)) {
        const BOOL ok = ReadFile(handle, buffer.data(), static_cast<DWORD>(buffer.size()), &bytesRead, nullptr);
        if (state->shutdownWatcher.load(std::memory_order_acquire)) {
          markExited();
          return;
        }
        if (!ok || bytesRead == 0) {
          state->triggerStop(0);
          markExited();
          return;
        }
      }
      markExited();
    });
#endif
  }

  ~TerminationMonitor() { stop(); }
  TerminationMonitor(const TerminationMonitor&) = delete;
  TerminationMonitor& operator=(const TerminationMonitor&) = delete;

  void setCancelHook(std::function<void()> hook) {
    std::function<void()> immediate;
    {
      std::lock_guard lock(state_->mutex);
      state_->onStop = std::move(hook);
      if (state_->stopRequested.load(std::memory_order_acquire)) {
        immediate = state_->onStop;
      }
    }
    if (immediate) immediate();
  }

  void clearCancelHook() {
    std::unique_lock lock(state_->mutex);
    state_->onStop = nullptr;
    state_->hookDone.wait(lock, [&] { return state_->activeHooks == 0; });
  }

  void triggerStop(int sig = 0) { state_->triggerStop(sig); }
  bool stopRequested() const noexcept { return state_->stopRequested.load(std::memory_order_acquire); }
  int receivedSignal() const noexcept { return state_->receivedSignal.load(std::memory_order_acquire); }

  void stop() {
    clearCancelHook();
    state_->shutdownWatcher.store(true, std::memory_order_release);
#ifndef _WIN32
    state_->wakePipe.notify();
    if (watcher_.joinable()) watcher_.join();
#else
    if (watcher_.joinable()) {
      const HANDLE threadHandle = static_cast<HANDLE>(watcher_.native_handle());
      while (!state_->exited.load(std::memory_order_acquire)) {
        CancelSynchronousIo(threadHandle);
        WaitForSingleObject(threadHandle, 10);
      }
      watcher_.join();
    }
#endif
  }

private:
  // Shared between TerminationMonitor and its watcher thread so the thread
  // never captures a raw `this` pointer.
  // Thread affinity: thread-safe. `mutex` guards `onStop` and `activeHooks`;
  // atomics guard `stopRequested`, `receivedSignal`, `shutdownWatcher`, and
  // (on Windows) `exited`.
  struct State {
    explicit State(int notifyFd) : notifyWriteFd(notifyFd) {}
    void triggerStop(int sig) {
      if (sig != 0) {
        int expected = 0;
        receivedSignal.compare_exchange_strong(expected, sig, std::memory_order_acq_rel);
      }
      stopRequested.store(true, std::memory_order_release);
#ifndef _WIN32
      if (notifyWriteFd >= 0) {
        const char byte = 1;
        (void)::write(notifyWriteFd, &byte, 1);
      }
#endif
      std::function<void()> hook;
      {
        std::lock_guard lock(mutex);
        hook = onStop;
        if (hook) ++activeHooks;
      }
      if (hook) {
        // RAII decrement for activeHooks so clearCancelHook() waits until
        // every in-flight hook returns. Thread affinity: stack-local to the
        // thread running triggerStop(); synchronizes via `st.mutex`.
        struct ActiveHookGuard {
          State& st;
          explicit ActiveHookGuard(State& s) noexcept : st(s) {}
          ActiveHookGuard(const ActiveHookGuard&) = delete;
          ActiveHookGuard& operator=(const ActiveHookGuard&) = delete;
          ~ActiveHookGuard() {
            std::lock_guard lock(st.mutex);
            if (--st.activeHooks == 0) st.hookDone.notify_all();
          }
        } activeGuard{*this};
        hook();
      }
    }

    std::atomic<bool> stopRequested{false};
    std::atomic<int> receivedSignal{0};
    std::atomic<bool> shutdownWatcher{false};
    std::mutex mutex;
    std::condition_variable hookDone;  // notified when activeHooks reaches 0
    int activeHooks = 0;               // guarded by mutex
    std::function<void()> onStop;      // guarded by mutex
    int notifyWriteFd = -1;
#ifndef _WIN32
    UniquePipe wakePipe;
#else
    std::atomic<bool> exited{false};
#endif
  };

  std::shared_ptr<State> state_;
  std::thread watcher_;
};

// RAII scope guard clearing a TerminationMonitor's cancel hook on scope exit.
// Thread affinity: calling thread only.
class ClearHookGuard {
public:
  explicit ClearHookGuard(TerminationMonitor& monitor) noexcept : monitor_(monitor) {}
  ~ClearHookGuard() { monitor_.clearCancelHook(); }
  ClearHookGuard(const ClearHookGuard&) = delete;
  ClearHookGuard& operator=(const ClearHookGuard&) = delete;

private:
  TerminationMonitor& monitor_;
};

// Reads newline-delimited JSON control commands from stdin (--control-stdin)
// on a dedicated thread while a job runs:
//   {"type":"update_node_properties","node_id":"<id>","properties":{...}}
//   {"type":"cancel"}
// When `exitOnEof` is true, EOF on stdin also invokes `onCancel` (preserving
// --exit-on-stdin-close semantics without racing TerminationMonitor on stdin).
//
// Thread affinity: thread-safe. `State::mutex` guards `onUpdate`, `onCancel`,
// and `activeHooks`; atomics guard `shutdown` and (on Windows) `exited`.
class ControlStdinReader {
public:
  using UpdateHandler = std::function<void(const std::string& nodeId, const std::string& propertiesJson)>;
  using CancelHandler = std::function<void()>;

  ControlStdinReader(bool exitOnEof, CancelHandler onCancel)
      : state_(std::make_shared<State>(exitOnEof, std::move(onCancel))) {
    const auto state = state_;
    reader_ = std::thread([state] { run(state); });
  }

  ~ControlStdinReader() { stop(); }
  ControlStdinReader(const ControlStdinReader&) = delete;
  ControlStdinReader& operator=(const ControlStdinReader&) = delete;

  void setUpdateHandler(UpdateHandler handler) {
    std::lock_guard lock(state_->mutex);
    state_->onUpdate = std::move(handler);
  }

  void clearUpdateHandler() {
    std::unique_lock lock(state_->mutex);
    state_->onUpdate = nullptr;
    state_->hookDone.wait(lock, [&] { return state_->activeHooks == 0; });
  }

  // Drains any `update_node_properties` commands received before an update
  // handler was installed (ASTRA-F-CPP-4).
  std::deque<std::pair<std::string, std::string>> takePendingUpdates() {
    std::lock_guard lock(state_->mutex);
    std::deque<std::pair<std::string, std::string>> out;
    out.swap(state_->pendingUpdates);
    return out;
  }

  void stop() {
    clearUpdateHandler();
    {
      std::unique_lock lock(state_->mutex);
      state_->onCancel = nullptr;
      state_->hookDone.wait(lock, [&] { return state_->activeHooks == 0; });
    }
    state_->shutdown.store(true, std::memory_order_release);
#ifndef _WIN32
    state_->wakePipe.notify();
    if (reader_.joinable()) reader_.join();
#else
    if (reader_.joinable()) {
      const HANDLE threadHandle = static_cast<HANDLE>(reader_.native_handle());
      while (!state_->exited.load(std::memory_order_acquire)) {
        CancelSynchronousIo(threadHandle);
        WaitForSingleObject(threadHandle, 10);
      }
      reader_.join();
    }
#endif
  }

private:
  static constexpr size_t kMaxControlLineBytes = size_t{16} * 1024U * 1024U;
  static constexpr size_t kMaxPendingUpdates = 4096;

  // Shared between ControlStdinReader and its reader thread so the thread
  // never captures a raw `this` pointer.
  // Thread affinity: thread-safe. `mutex` guards `onUpdate`, `onCancel`, and
  // `activeHooks`; atomics guard `shutdown` and (on Windows) `exited`.
  struct State {
    State(bool exitOnEofIn, CancelHandler cancelHandler)
        : exitOnEof(exitOnEofIn), onCancel(std::move(cancelHandler)) {}

    void invokeCancel() {
      CancelHandler hook;
      {
        std::lock_guard lock(mutex);
        hook = onCancel;
        if (hook) ++activeHooks;
      }
      if (!hook) return;
      struct ActiveGuard {
        State& st;
        ~ActiveGuard() {
          std::lock_guard lock(st.mutex);
          if (--st.activeHooks == 0) st.hookDone.notify_all();
        }
      } guard{*this};
      hook();
    }

    void invokeUpdate(const std::string& nodeId, const std::string& propertiesJson) {
      UpdateHandler hook;
      {
        std::lock_guard lock(mutex);
        hook = onUpdate;
        if (!hook) {
          if (pendingUpdates.size() < kMaxPendingUpdates) {
            pendingUpdates.emplace_back(nodeId, propertiesJson);
          } else {
            std::fprintf(stderr, "WARN  | graph-runner | startup update buffer full, dropping update for %s\n",
                         nodeId.c_str());
          }
          return;
        }
        ++activeHooks;
      }
      struct ActiveGuard {
        State& st;
        ~ActiveGuard() {
          std::lock_guard lock(st.mutex);
          if (--st.activeHooks == 0) st.hookDone.notify_all();
        }
      } guard{*this};
      hook(nodeId, propertiesJson);
    }

    const bool exitOnEof;
    std::atomic<bool> shutdown{false};
    std::mutex mutex;
    std::condition_variable hookDone;  // notified when activeHooks reaches 0
    int activeHooks = 0;               // guarded by mutex
    UpdateHandler onUpdate;            // guarded by mutex
    CancelHandler onCancel;            // guarded by mutex
    // Startup property updates buffered before runOnce installs onUpdate (ASTRA-F-CPP-4).
    std::deque<std::pair<std::string, std::string>> pendingUpdates;  // guarded by mutex
#ifndef _WIN32
    UniquePipe wakePipe;
#else
    std::atomic<bool> exited{false};
#endif
  };

  static void processLine(const std::shared_ptr<State>& state, std::string_view raw) {
    while (!raw.empty() && (raw.back() == '\r' || raw.back() == ' ' || raw.back() == '\t')) raw.remove_suffix(1);
    while (!raw.empty() && (raw.front() == ' ' || raw.front() == '\t')) raw.remove_prefix(1);
    if (raw.empty()) return;
    const auto msg = nlohmann::json::parse(raw, nullptr, /*allow_exceptions=*/false);
    if (!msg.is_object() || !msg.contains("type") || !msg["type"].is_string()) {
      std::fprintf(stderr, "WARN  | graph-runner | ignoring malformed control-stdin command\n");
      return;
    }
    const std::string type = msg["type"].get<std::string>();
    if (type == "cancel") {
      state->invokeCancel();
      return;
    }
    if (type == "update_node_properties") {
      if (!msg.contains("node_id") || !msg["node_id"].is_string() ||
          msg["node_id"].get<std::string>().empty() || !msg.contains("properties") ||
          !msg["properties"].is_object()) {
        std::fprintf(stderr, "WARN  | graph-runner | ignoring invalid update_node_properties command\n");
        return;
      }
      state->invokeUpdate(msg["node_id"].get<std::string>(), msg["properties"].dump());
      return;
    }
    std::fprintf(stderr, "WARN  | graph-runner | ignoring unknown control-stdin command type: %s\n", type.c_str());
  }

  static void consumeChunk(const std::shared_ptr<State>& state, std::string& buffer, bool& droppingOverlong,
                           std::string_view chunk) {
    size_t pos = 0;
    while (pos < chunk.size()) {
      const size_t nl = chunk.find('\n', pos);
      const std::string_view part =
          nl == std::string_view::npos ? chunk.substr(pos) : chunk.substr(pos, nl - pos);
      if (droppingOverlong) {
        if (nl != std::string_view::npos) droppingOverlong = false;
      } else if (buffer.size() + part.size() > kMaxControlLineBytes) {
        std::fprintf(stderr, "WARN  | graph-runner | control-stdin line exceeds %zu bytes, dropping\n",
                     kMaxControlLineBytes);
        buffer.clear();
        droppingOverlong = (nl == std::string_view::npos);
      } else {
        buffer.append(part);
        if (nl != std::string_view::npos) {
          processLine(state, buffer);
          buffer.clear();
        }
      }
      if (nl == std::string_view::npos) break;
      pos = nl + 1;
    }
  }

  static void run(const std::shared_ptr<State>& state) {
    std::string buffer;
    bool droppingOverlong = false;
    auto finishEof = [&] {
      if (!droppingOverlong && !buffer.empty()) {
        processLine(state, buffer);
        buffer.clear();
      }
      if (state->exitOnEof && !state->shutdown.load(std::memory_order_acquire)) {
        state->invokeCancel();
      }
    };
#ifndef _WIN32
    std::array<char, 8192> chunk{};
    while (!state->shutdown.load(std::memory_order_acquire)) {
      std::array<struct pollfd, 2> fds{};
      nfds_t nfds = 0;
      int wakeIdx = -1;
      if (state->wakePipe.valid()) {
        wakeIdx = static_cast<int>(nfds);
        fds[nfds++] = {state->wakePipe.readFd(), POLLIN, 0};
      }
      const int stdinIdx = static_cast<int>(nfds);
      fds[nfds++] = {STDIN_FILENO, POLLIN, 0};
      const int timeoutMs = wakeIdx >= 0 ? -1 : 50;
      const int pr = ::poll(fds.data(), nfds, timeoutMs);
      if (pr < 0) {
        if (errno == EINTR) continue;
        finishEof();
        return;
      }
      if (pr == 0) continue;
      if (wakeIdx >= 0 && (static_cast<unsigned>(fds[wakeIdx].revents) & static_cast<unsigned>(POLLIN)) != 0u) {
        return;
      }
      const unsigned ev = static_cast<unsigned>(fds[stdinIdx].revents);
      if ((ev & (static_cast<unsigned>(POLLIN) | static_cast<unsigned>(POLLNVAL))) != 0u) {
        const ssize_t n = ::read(STDIN_FILENO, chunk.data(), chunk.size());
        if (n > 0) {
          consumeChunk(state, buffer, droppingOverlong, std::string_view(chunk.data(), static_cast<size_t>(n)));
          continue;
        }
        if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
        finishEof();
        return;
      }
      if ((ev & (static_cast<unsigned>(POLLHUP) | static_cast<unsigned>(POLLERR))) != 0u) {
        finishEof();
        return;
      }
    }
#else
    const auto markExited = [&state] { state->exited.store(true, std::memory_order_release); };
    const HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
    if (handle == INVALID_HANDLE_VALUE || handle == nullptr) {
      finishEof();
      markExited();
      return;
    }
    std::array<char, 4096> chunk{};
    DWORD bytesRead = 0;
    while (!state->shutdown.load(std::memory_order_acquire)) {
      const BOOL ok = ReadFile(handle, chunk.data(), static_cast<DWORD>(chunk.size()), &bytesRead, nullptr);
      if (state->shutdown.load(std::memory_order_acquire)) {
        markExited();
        return;
      }
      if (!ok || bytesRead == 0) {
        finishEof();
        markExited();
        return;
      }
      consumeChunk(state, buffer, droppingOverlong, std::string_view(chunk.data(), static_cast<size_t>(bytesRead)));
    }
    markExited();
#endif
  }

  std::shared_ptr<State> state_;
  std::thread reader_;
};

// RAII scope guard clearing a ControlStdinReader's update handler on scope exit.
// Thread affinity: calling thread only.
class ClearControlUpdateGuard {
public:
  explicit ClearControlUpdateGuard(ControlStdinReader* reader) noexcept : reader_(reader) {}
  ~ClearControlUpdateGuard() {
    if (reader_) reader_->clearUpdateHandler();
  }
  ClearControlUpdateGuard(const ClearControlUpdateGuard&) = delete;
  ClearControlUpdateGuard& operator=(const ClearControlUpdateGuard&) = delete;

private:
  ControlStdinReader* reader_ = nullptr;
};

std::string absolute(const std::string& path) {
  std::error_code ec;
  auto p = std::filesystem::absolute(utf8Path(path), ec);
  return ec ? path : pathToUtf8(p.lexically_normal());
}

std::string trimAscii(std::string value) {
  auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
  value.erase(value.begin(), std::find_if_not(value.begin(), value.end(), isSpace));
  value.erase(std::find_if_not(value.rbegin(), value.rend(), isSpace).base(), value.end());
  return value;
}

std::string envVar(const char* name) {
#if defined(_WIN32)
  const std::wstring wideName = utf8ToWide(name);
  const DWORD needed = GetEnvironmentVariableW(wideName.c_str(), nullptr, 0);
  if (needed == 0) return {};
  std::wstring buf(needed, L'\0');
  const DWORD got = GetEnvironmentVariableW(wideName.c_str(), buf.data(), needed);
  if (got == 0 || got >= needed) return {};
  buf.resize(got);
  return trimAscii(wideToUtf8(buf));
#else
  const char* raw = std::getenv(name);
  return raw ? trimAscii(std::string(raw)) : std::string();
#endif
}

void unsetEnvVar(const char* name) {
#if defined(_WIN32)
  (void)::_putenv_s(name, "");
  (void)::SetEnvironmentVariableW(utf8ToWide(name).c_str(), nullptr);
#else
  (void)::unsetenv(name);
#endif
}

std::filesystem::path selfExecutableDir() {
  std::error_code ec;
#if defined(_WIN32)
  std::wstring buf(32768, L'\0');
  const DWORD n = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
  if (n == 0 || n >= buf.size()) return {};
  buf.resize(n);
  return std::filesystem::path(buf).parent_path();
#elif defined(__APPLE__)
  uint32_t size = 0;
  (void)_NSGetExecutablePath(nullptr, &size);
  if (size == 0) return {};
  std::string buf(size, '\0');
  if (_NSGetExecutablePath(buf.data(), &size) != 0) return {};
  return std::filesystem::path(buf.c_str()).parent_path();
#else
  const auto exe = std::filesystem::read_symlink("/proc/self/exe", ec);
  return ec ? std::filesystem::path{} : exe.parent_path();
#endif
}

// Mirrors nodetool::runs::local::findGuestBundle: NODETOOL_GUEST_BUNDLE, then
// guest.bin or guest.js beside this executable.
std::string findDefaultBundle() {
  std::error_code ec;
  if (const std::string fromEnv = envVar("NODETOOL_GUEST_BUNDLE"); !fromEnv.empty()) {
    if (std::filesystem::exists(utf8Path(fromEnv), ec)) return fromEnv;
    return {};
  }
  const auto dir = selfExecutableDir();
  if (dir.empty()) return {};
  for (const char* name : {"guest.bin", "guest.js"}) {
    const auto candidate = dir / name;
    if (std::filesystem::exists(candidate, ec)) return pathToUtf8(candidate);
  }
  return {};
}

// Mirrors getNodetoolDataDir in packages/config and nodetoolDataDir in RunController.cpp.
std::filesystem::path defaultDataDir() {
  if (const std::string fromEnv = envVar("NODETOOL_DATA_DIR"); !fromEnv.empty()) {
    return utf8Path(fromEnv);
  }
#if defined(_WIN32)
  std::string base = envVar("APPDATA");
  if (base.empty()) {
    std::string home = envVar("USERPROFILE");
    if (home.empty()) home = envVar("HOME");
    if (!home.empty()) base = pathToUtf8(utf8Path(home) / "AppData" / "Roaming");
  }
#else
  std::string base = envVar("XDG_DATA_HOME");
  if (base.empty()) {
    if (const std::string home = envVar("HOME"); !home.empty()) {
      base = pathToUtf8(utf8Path(home) / ".local" / "share");
    }
  }
#endif
  if (base.empty()) return {};
  return utf8Path(base) / "nodetool";
}

// Mirrors localWorkspaceDir in RunController.cpp.
std::filesystem::path defaultWorkspaceDir(const std::filesystem::path& dataDir, const std::string& userId) {
  if (const std::string root = envVar("NODETOOL_WORKSPACES_DIR"); !root.empty()) {
    return utf8Path(root) / utf8Path(userId);
  }
  if (dataDir.empty()) return {};
  return dataDir / "workspaces" / utf8Path(userId);
}

// Mirrors localAssetDir in RunController.cpp and getDefaultAssetsPath in packages/config.
std::filesystem::path defaultAssetDir(const std::filesystem::path& dataDir) {
  for (const char* name : {"ASSET_FOLDER", "STORAGE_PATH"}) {
    if (const std::string value = envVar(name); !value.empty()) {
      return utf8Path(value);
    }
  }
  if (dataDir.empty()) return {};
  return dataDir / "assets";
}

std::string verifiedExecutable(const std::filesystem::path& candidate) {
  if (candidate.empty()) return {};
  std::error_code ec;
  const std::filesystem::path abs = std::filesystem::absolute(candidate, ec);
  if (ec) return {};
  const std::filesystem::path norm = abs.lexically_normal();
  if (!std::filesystem::is_regular_file(norm, ec) || ec) return {};
#ifndef _WIN32
  if (::access(norm.c_str(), X_OK) != 0) return {};
#endif
  return norm.string();
}

std::string findExecutableOnPath(const std::string& name) {
  const std::string pathEnv = envVar("PATH");
  if (pathEnv.empty()) return {};
#if defined(_WIN32)
  constexpr char kPathSep = ';';
#else
  constexpr char kPathSep = ':';
#endif
  size_t start = 0;
  while (start <= pathEnv.size()) {
    const size_t sep = pathEnv.find(kPathSep, start);
    const std::string entry = trimAscii(
        sep == std::string::npos ? pathEnv.substr(start) : pathEnv.substr(start, sep - start));
    if (!entry.empty()) {
      const std::filesystem::path dir(entry);
      if (std::string found = verifiedExecutable(dir / name); !found.empty()) return found;
#if defined(_WIN32)
      if (!name.ends_with(".exe")) {
        if (std::string found = verifiedExecutable(dir / (name + ".exe")); !found.empty()) return found;
      }
#endif
    }
    if (sep == std::string::npos) break;
    start = sep + 1;
  }
  return {};
}

std::string discoverBlenderBinary(const std::filesystem::path& dataDir) {
  if (const std::string fromEnv = envVar("BLENDER_PATH"); !fromEnv.empty()) {
    if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
  }
  if (!dataDir.empty()) {
#if defined(__APPLE__)
    const auto managed = dataDir / "blender" / "Blender.app" / "Contents" / "MacOS" / "Blender";
#elif defined(_WIN32)
    const auto managed = dataDir / "blender" / "blender.exe";
#else
    const auto managed = dataDir / "blender" / "blender";
#endif
    if (std::string found = verifiedExecutable(managed); !found.empty()) return found;
  }
  if (std::string found = findExecutableOnPath("blender"); !found.empty()) return found;
#if defined(__APPLE__)
  for (const char* p : {"/Applications/Blender.app/Contents/MacOS/Blender",
                        "/opt/homebrew/bin/blender",
                        "/usr/local/bin/blender"}) {
    if (std::string found = verifiedExecutable(p); !found.empty()) return found;
  }
  if (const std::string home = envVar("HOME"); !home.empty()) {
    const auto userApp =
        std::filesystem::path(home) / "Applications" / "Blender.app" / "Contents" / "MacOS" / "Blender";
    if (std::string found = verifiedExecutable(userApp); !found.empty()) return found;
  }
#elif defined(_WIN32)
  for (const char* rootVar : {"ProgramFiles", "ProgramFiles(x86)"}) {
    const std::string root = envVar(rootVar);
    if (root.empty()) continue;
    const std::filesystem::path base = std::filesystem::path(root) / "Blender Foundation";
    std::error_code ec;
    if (!std::filesystem::is_directory(base, ec) || ec) continue;
    std::vector<std::string> dirs;
    for (std::filesystem::directory_iterator it(base, ec), end; !ec && it != end; it.increment(ec)) {
      const std::string name = it->path().filename().string();
      if (name.starts_with("Blender")) dirs.push_back(name);
    }
    std::sort(dirs.rbegin(), dirs.rend());
    for (const auto& name : dirs) {
      if (std::string found = verifiedExecutable(base / name / "blender.exe"); !found.empty()) return found;
    }
  }
#else
  for (const char* p : {"/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender"}) {
    if (std::string found = verifiedExecutable(p); !found.empty()) return found;
  }
#endif
  return {};
}

std::string discoverYtDlpBinary(const std::filesystem::path& dataDir) {
  if (const std::string fromEnv = envVar("YT_DLP_PATH"); !fromEnv.empty()) {
    if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
  }
  if (!dataDir.empty()) {
#if defined(_WIN32)
    const auto managed = dataDir / "yt-dlp" / "yt-dlp.exe";
#else
    const auto managed = dataDir / "yt-dlp" / "yt-dlp";
#endif
    if (std::string found = verifiedExecutable(managed); !found.empty()) return found;
  }
  if (std::string found = findExecutableOnPath("yt-dlp"); !found.empty()) return found;
#if defined(__APPLE__)
  for (const char* p : {"/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp", "/usr/bin/yt-dlp"}) {
    if (std::string found = verifiedExecutable(p); !found.empty()) return found;
  }
#elif defined(_WIN32)
  if (const std::string localAppData = envVar("LOCALAPPDATA"); !localAppData.empty()) {
    const auto winget = std::filesystem::path(localAppData) / "Microsoft" / "WinGet" / "Links" / "yt-dlp.exe";
    if (std::string found = verifiedExecutable(winget); !found.empty()) return found;
  }
#else
  for (const char* p : {"/usr/local/bin/yt-dlp", "/usr/bin/yt-dlp", "/snap/bin/yt-dlp"}) {
    if (std::string found = verifiedExecutable(p); !found.empty()) return found;
  }
#endif
  return {};
}

std::string discoverTimelineBinary(const std::filesystem::path& exeDir) {
  if (const std::string fromEnv = envVar("NODETOOL_TIMELINE_BIN"); !fromEnv.empty()) {
    if (std::string found = verifiedExecutable(fromEnv); !found.empty()) return found;
  }
  if (!exeDir.empty()) {
#if defined(_WIN32)
    if (std::string found = verifiedExecutable(exeDir / "nodetool-timeline.exe"); !found.empty()) return found;
#elif defined(__APPLE__)
    for (const auto& candidate :
         {exeDir / "nodetool-timeline",
          exeDir / ".." / "Helpers" / "nodetool-timeline",
          exeDir / "nodetool-timeline.app" / "Contents" / "MacOS" / "nodetool-timeline"}) {
      if (std::string found = verifiedExecutable(candidate); !found.empty()) return found;
    }
#else
    if (std::string found = verifiedExecutable(exeDir / "nodetool-timeline"); !found.empty()) return found;
#endif
  }
  return findExecutableOnPath("nodetool-timeline");
}

std::string discoverTessdataDir(const std::filesystem::path& dataDir, const std::filesystem::path& exeDir) {
  auto hasTrainedData = [](const std::filesystem::path& dir) -> std::string {
    if (dir.empty()) return {};
    std::error_code ec;
    if (!std::filesystem::is_directory(dir, ec) || ec) return {};
    for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
      if (ec) break;
      if (entry.is_regular_file(ec) && entry.path().extension() == ".traineddata") {
        const auto canon = std::filesystem::weakly_canonical(dir, ec);
        return (ec || canon.empty()) ? dir.lexically_normal().string() : canon.string();
      }
    }
    return {};
  };
  if (const std::string env = envVar("TESSDATA_PREFIX"); !env.empty()) {
    if (auto found = hasTrainedData(env); !found.empty()) return found;
    if (auto found = hasTrainedData(std::filesystem::path(env) / "tessdata"); !found.empty()) return found;
  }
  const std::vector<std::filesystem::path> candidates = {
      dataDir.empty() ? std::filesystem::path{} : dataDir / "tessdata",
      exeDir.empty() ? std::filesystem::path{} : exeDir / "tessdata",
      exeDir.empty() ? std::filesystem::path{} : exeDir / "guest.assets" / "tessdata",
#if defined(__APPLE__)
      std::filesystem::path("/opt/homebrew/share/tessdata"),
      std::filesystem::path("/usr/local/share/tessdata"),
#elif !defined(_WIN32)
      std::filesystem::path("/usr/share/tesseract-ocr/5/tessdata"),
      std::filesystem::path("/usr/share/tesseract-ocr/4.00/tessdata"),
      std::filesystem::path("/usr/share/tessdata"),
#endif
  };
  for (const auto& candidate : candidates) {
    if (auto found = hasTrainedData(candidate); !found.empty()) return found;
  }
  return {};
}

std::string discoverPackageAssetsDir(const std::filesystem::path& bundleDir, const std::filesystem::path& exeDir) {
  auto hasPackageAssets = [](const std::filesystem::path& dir) -> std::string {
    if (dir.empty()) return {};
    std::error_code ec;
    if (!std::filesystem::is_directory(dir, ec) || ec) return {};
    if ((std::filesystem::is_directory(dir / "nodetool-base", ec) && !ec) ||
        (std::filesystem::is_regular_file(dir / "nodetool-base.media.json", ec) && !ec)) {
      const auto canon = std::filesystem::weakly_canonical(dir, ec);
      return (ec || canon.empty()) ? dir.lexically_normal().string() : canon.string();
    }
    return {};
  };
  if (const std::string env = envVar("NODETOOL_PACKAGE_ASSETS_DIR"); !env.empty()) {
    if (auto found = hasPackageAssets(env); !found.empty()) return found;
  }
  for (const auto& base : {bundleDir, exeDir}) {
    if (base.empty()) continue;
    for (const auto& rel : {std::filesystem::path("package-media"),
                            std::filesystem::path("..") / "Resources" / "package-media"}) {
      if (auto found = hasPackageAssets(base / rel); !found.empty()) return found;
    }
    auto cur = base;
    for (int depth = 0; depth < 6 && !cur.empty(); ++depth) {
      if (auto found = hasPackageAssets(cur / "packages" / "node-catalog" / "data" / "package-media"); !found.empty()) {
        return found;
      }
      const auto parent = cur.parent_path();
      if (parent == cur) break;
      cur = parent;
    }
  }
  return {};
}

void populateExecHostOptions(gr::HostOptions& host, const std::filesystem::path& dataDir) {
  if (host.context.ocrDataDirectory.empty()) {
    if (std::string tessdata = discoverTessdataDir(dataDir, selfExecutableDir()); !tessdata.empty()) {
      host.context.ocrDataDirectory = std::move(tessdata);
    }
  }
  if (std::string blender = discoverBlenderBinary(dataDir); !blender.empty()) {
    host.execPrograms.emplace("blender", std::move(blender));
  }
  if (std::string ytdlp = discoverYtDlpBinary(dataDir); !ytdlp.empty()) {
    host.execPrograms.emplace("yt-dlp", std::move(ytdlp));
  }
  if (std::string timeline = discoverTimelineBinary(selfExecutableDir()); !timeline.empty()) {
    host.execPrograms.emplace("nodetool-timeline", std::move(timeline));
  }
  if (host.execScratchDir.empty()) {
    std::error_code ec;
    std::filesystem::path scratch = !dataDir.empty() ? (dataDir / "scratch") : std::filesystem::path{};
    if (!scratch.empty() &&
        (std::filesystem::create_directories(scratch, ec), !ec || std::filesystem::is_directory(scratch, ec))) {
      host.execScratchDir = scratch.lexically_normal().string();
    } else {
      const auto tmp = std::filesystem::temp_directory_path(ec);
      if (!ec && !tmp.empty()) {
        const auto fallback = tmp / "nodetool-exec-scratch";
        if (std::filesystem::create_directories(fallback, ec), !ec || std::filesystem::is_directory(fallback, ec)) {
          host.execScratchDir = fallback.lexically_normal().string();
        }
      }
    }
  }
}

#ifdef NODETOOL_GRAPH_RUNNER_DAEMON
std::string assetIdFromUri(std::string_view uri) {
  if (uri.starts_with("asset://")) uri.remove_prefix(8);
  const auto cut = uri.find_first_of("/?#");
  if (cut != std::string_view::npos) uri = uri.substr(0, cut);
  const auto dot = uri.find('.');
  if (dot != std::string_view::npos) uri = uri.substr(0, dot);
  return std::string(uri);
}

gr::HostOptions::AssetLocalPath daemonAssetLocalPath(const std::shared_ptr<nodetool::daemon::Client>& client) {
  return [weak = std::weak_ptr<nodetool::daemon::Client>(client)](std::string uri,
                                                                  std::function<void(std::string)> done) {
    if (!done) return;
    const auto self = weak.lock();
    const std::string id = assetIdFromUri(uri);
    if (!self || id.empty()) {
      done({});
      return;
    }
    (void)self->call("assets.localPath", nlohmann::json{{"id", id}})
        .forward([done = std::move(done)](nodetool::Result<nodetool::daemon::Reply> reply) {
          if (!reply || !reply.value().result.is_object()) {
            done({});
            return;
          }
          const auto found = reply.value().result.find("path");
          done(found != reply.value().result.end() && found->is_string() ? found->get<std::string>() : std::string());
        });
  };
}
#endif

gr::SidecarEndpointResolver staticEndpointResolver(std::string url, std::string token) {
  return [url = std::move(url), token = std::move(token)](
             std::stop_token, std::function<void(bool, gr::SidecarEndpoint, std::string)> done) {
    done(true, gr::SidecarEndpoint{url, token}, {});
  };
}

double msSince(std::chrono::steady_clock::time_point start) {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() -
                                                   start)
      .count();
}

#if defined(_WIN32)
size_t residentBytes() {
  PROCESS_MEMORY_COUNTERS counters{};
  return GetProcessMemoryInfo(GetCurrentProcess(), &counters, sizeof(counters)) ? counters.WorkingSetSize : 0;
}
size_t peakResidentBytes() {
  PROCESS_MEMORY_COUNTERS counters{};
  return GetProcessMemoryInfo(GetCurrentProcess(), &counters, sizeof(counters)) ? counters.PeakWorkingSetSize : 0;
}
#elif defined(__APPLE__)
size_t residentBytes() {
  mach_task_basic_info info{};
  mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
  if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO, reinterpret_cast<task_info_t>(&info), &count) != KERN_SUCCESS) return 0;
  return info.resident_size;
}
size_t peakResidentBytes() {
  rusage usage{};
  getrusage(RUSAGE_SELF, &usage);
  return static_cast<size_t>(usage.ru_maxrss);
}
#else
size_t residentBytes() {
  std::ifstream in("/proc/self/statm");
  size_t total = 0, resident = 0;
  in >> total >> resident;
  return resident * static_cast<size_t>(sysconf(_SC_PAGESIZE));
}
size_t peakResidentBytes() {
  rusage usage{};
  getrusage(RUSAGE_SELF, &usage);
  return static_cast<size_t>(usage.ru_maxrss) * 1024;
}
#endif

// Applies buffered startup `update_node_properties` patches to the serialized
// graph JSON before submission so even single-shot nodes receive them (ASTRA-F-CPP-4).
std::string applyStartupUpdatesToGraph(const std::string& graphJson,
                                       const std::deque<std::pair<std::string, std::string>>& updates) {
  if (updates.empty()) return graphJson;
  nlohmann::json parsed = nlohmann::json::parse(graphJson, nullptr, /*allow_exceptions=*/false);
  if (!parsed.is_object() || !parsed.contains("nodes") || !parsed["nodes"].is_array()) return graphJson;
  bool modified = false;
  for (const auto& [nodeId, propsJson] : updates) {
    nlohmann::json patch = nlohmann::json::parse(propsJson, nullptr, /*allow_exceptions=*/false);
    if (!patch.is_object()) continue;
    for (auto& node : parsed["nodes"]) {
      if (!node.is_object() || node.value("id", std::string()) != nodeId) continue;
      nlohmann::json& target = (node.contains("properties") && node["properties"].is_object())
                                   ? node["properties"]
                                   : (node.contains("data") && node["data"].is_object())
                                         ? node["data"]
                                         : (node["properties"] = nlohmann::json::object());
      for (const auto& [k, v] : patch.items()) {
        target[k] = v;
      }
      modified = true;
    }
  }
  return modified ? parsed.dump() : graphJson;
}

// Runs one job and waits for its last message. Returns the status of its
// first terminal job_update. Messages after that one are the job summary.
std::string runOnce(gr::GraphRunner& runner, TerminationMonitor& monitor, ControlStdinReader* controlReader,
                    const std::string& jobId, const std::string& workflowId, const std::string& graph,
                    const std::string& params, const std::string& triggerEvent, bool print, bool printSummary,
                    bool& stdoutBroken) {
  if (monitor.stopRequested()) return "cancelled";
  std::mutex mutex;
  std::condition_variable done;
  std::string status;
  bool finished = false;
  ClearHookGuard clearHook{monitor};
  monitor.setCancelHook([&runner, &jobId] { (void)runner.cancel(jobId); });

  // Buffer any update_node_properties arriving during the submit() handoff window
  // so no startup update can be dropped before the job enters the runner queue (ASTRA-F-CPP-4).
  struct SubmitHandoff {
    std::mutex mu;
    bool submitted = false;
    std::deque<std::pair<std::string, std::string>> queued;
  } handoff;
  std::string graphForRun = graph;
  ClearControlUpdateGuard clearControlUpdate{controlReader};
  if (controlReader) {
    // Install the handler first, then drain anything that arrived before it was installed.
    controlReader->setUpdateHandler(
        [&runner, &jobId, &handoff](const std::string& nodeId, const std::string& propertiesJson) {
          {
            std::lock_guard lock(handoff.mu);
            if (!handoff.submitted) {
              handoff.queued.emplace_back(nodeId, propertiesJson);
              return;
            }
          }
          if (!runner.updateNodeProperties(jobId, nodeId, propertiesJson)) {
            std::fprintf(stderr, "WARN  | graph-runner | update_node_properties for node %s rejected (job not active)\n",
                         nodeId.c_str());
          }
        });
    std::deque<std::pair<std::string, std::string>> preUpdates = controlReader->takePendingUpdates();
    {
      std::lock_guard lock(handoff.mu);
      while (!handoff.queued.empty()) {
        preUpdates.push_back(std::move(handoff.queued.front()));
        handoff.queued.pop_front();
      }
    }
    graphForRun = applyStartupUpdatesToGraph(graph, preUpdates);
  }
  runner.submit(jobId, workflowId, graphForRun, params, [&](const std::string& message, bool last) {
    bool cancelNow = false;
    {
      std::lock_guard lock(mutex);
      if (print && (status.empty() || printSummary) && !stdoutBroken) {
        if (!writeStdoutLine(message)) {
          stdoutBroken = true;
          cancelNow = !last;
        }
      }
      // Quick-filter before parsing: only terminal job_update frames carry the
      // run's status, avoiding nlohmann::json::parse on multi-MiB data messages.
      if (status.empty() && message.find("\"type\":\"job_update\"") != std::string::npos) {
        const auto msg = nlohmann::json::parse(message, nullptr, /*allow_exceptions=*/false);
        if (msg.is_object() && msg.value("type", std::string()) == "job_update") {
          const std::string s = msg.value("status", std::string());
          if (s == "completed" || s == "failed" || s == "cancelled") {
            status = s;
          }
        }
      }
      if (last) {
        finished = true;
        done.notify_all();
      }
    }
    if (cancelNow) {
      monitor.triggerStop(0);
      (void)runner.cancel(jobId);
    }
  }, triggerEvent);
  if (controlReader) {
    std::deque<std::pair<std::string, std::string>> inFlight;
    {
      std::lock_guard lock(handoff.mu);
      handoff.submitted = true;
      inFlight.swap(handoff.queued);
    }
    for (const auto& [nodeId, propertiesJson] : inFlight) {
      if (!runner.updateNodeProperties(jobId, nodeId, propertiesJson)) {
        std::fprintf(stderr, "WARN  | graph-runner | update_node_properties for node %s rejected (job not active)\n",
                     nodeId.c_str());
      }
    }
  }
  if (monitor.stopRequested()) (void)runner.cancel(jobId);
  std::unique_lock lock(mutex);
  done.wait(lock, [&] { return finished; });
  return status;
}

}  // namespace

#ifndef _WIN32
extern "C" {
// Async-signal-safe SIGTERM/SIGINT handler: writes one signal byte to the
// pre-opened non-blocking self-pipe and preserves errno.
static void grTerminationSignal(int sig) {
  const int saved = errno;
  const uint8_t byte = static_cast<uint8_t>(sig > 0 && sig < 128 ? sig : SIGTERM);
  (void)::write(signalPipe().writeEnd, &byte, 1);
  errno = saved;
}
}
#endif

namespace {

void installPosixTerminationSignals() {
#ifndef _WIN32
  (void)std::signal(SIGPIPE, SIG_IGN);
  const SignalPipe& pipe = signalPipe();
  if (pipe.readEnd < 0 || pipe.writeEnd < 0) return;
  struct sigaction action {};
  action.sa_handler = grTerminationSignal;
  sigemptyset(&action.sa_mask);
  action.sa_flags = SA_RESETHAND | SA_RESTART;
  (void)::sigaction(SIGTERM, &action, nullptr);
  (void)::sigaction(SIGINT, &action, nullptr);
#endif
}

void reRaiseSignalIfAny(int sig) {
#ifndef _WIN32
  if (sig == 0) return;
  std::fflush(stdout);
  std::fflush(stderr);
  (void)std::signal(sig, SIG_DFL);
  (void)::raise(sig);
  std::_Exit(128 + sig);
#else
  (void)sig;
#endif
}

}  // namespace

int main(int argc, char** argv) {
  // Capture sidecar config at startup and strip it from the process environment
  // before connecting to or launching a detached daemon or spawning __host.exec
  // child processes.
  const std::string envSidecarUrl = envVar("NODETOOL_SIDECAR_URL");
  const std::string envSidecarToken = envVar("NODETOOL_SIDECAR_TOKEN");
  std::string envPythonWorkerUrl = envVar("NODETOOL_PYTHON_WORKER_URL");
  if (envPythonWorkerUrl.empty()) envPythonWorkerUrl = envVar("NODETOOL_WORKER_URL");
  std::string envPythonWorkerToken = envVar("NODETOOL_PYTHON_WORKER_TOKEN");
  if (envPythonWorkerToken.empty()) envPythonWorkerToken = envVar("NODETOOL_WORKER_TOKEN");
  const std::string envPythonBridgeCmd = envVar("NODETOOL_PYTHON_BRIDGE_CMD");
  unsetEnvVar("NODETOOL_SIDECAR_TOKEN");
  unsetEnvVar("NODETOOL_SIDECAR_URL");
  unsetEnvVar("NODETOOL_PYTHON_WORKER_TOKEN");
  unsetEnvVar("NODETOOL_WORKER_TOKEN");

  std::vector<std::string> cliArgs;
#if defined(_WIN32)
  (void)argc;
  (void)argv;
  int wargc = 0;
  LPWSTR* wargv = CommandLineToArgvW(GetCommandLineW(), &wargc);
  struct LocalFreeGuard {
    LPWSTR* ptr = nullptr;
    ~LocalFreeGuard() {
      if (ptr != nullptr) LocalFree(ptr);
    }
  } wargvGuard{wargv};
  if (wargv == nullptr || wargc < 2) return usage(nullptr);
  cliArgs.reserve(static_cast<std::size_t>(wargc));
  for (int i = 0; i < wargc; ++i) {
    cliArgs.push_back(wideToUtf8(wargv[i] != nullptr ? std::wstring_view(wargv[i]) : std::wstring_view()));
  }
#else
  if (argc < 2) return usage(nullptr);
  cliArgs.reserve(static_cast<std::size_t>(argc));
  for (int i = 0; i < argc; ++i) {
    cliArgs.emplace_back(argv[i] != nullptr ? argv[i] : "");
  }
#endif
  const std::string& command = cliArgs[1];
  if (command == "live") {
#ifdef NODETOOL_GRAPH_RUNNER_REALTIME
    const std::vector<std::string> arguments(cliArgs.begin() + 2, cliArgs.end());
    if (!arguments.empty() && arguments[0] == "bench") {
      return nt::realtime::liveBenchMain(std::span<const std::string>(arguments).subspan(1));
    }
    return nt::realtime::offlineMain(arguments);
#else
    std::cerr << "Offline live exports require NODETOOL_GRAPH_RUNNER_REALTIME=ON\n";
    return 2;
#endif
  }
  std::map<std::string, std::string> flags;
  gr::HostOptions host;
  bool printSummary = false;
  bool benchLoad = false;
  bool noDaemon = false;
  bool noDaemonStart = false;
  bool explicitMedia = false;
  bool explicitMediaEncoders = false;
  bool exitOnStdinClose = false;
  bool controlStdin = false;
  bool checkOnly = (command == "can-run");

  host.gpu.enabled = true;
  // One process runs one bundle load's worth of jobs: a spare context would
  // only delay the exit.
  host.spareContext = false;
  // The CLI's one runner owns the process's admission limits.
  host.admissionLedger = gr::newAdmissionLedger();
  const std::size_t argCount = cliArgs.size();
  for (std::size_t i = 2; i < argCount; ++i) {
    const std::string& a = cliArgs[i];
    if (a == "--job-summary") {
      printSummary = true;
      continue;
    }
    if (a == "--bench-load") { benchLoad = true; continue; }
    if (a == "--no-daemon") { noDaemon = true; continue; }
    if (a == "--no-daemon-start") { noDaemonStart = true; continue; }
    if (a == "--no-gpu") { host.gpu.enabled = false; continue; }
    if (a == "--gpu-readback-intermediate") { host.gpu.readbackIntermediate = true; continue; }
    if (a == "--exit-on-stdin-close") { exitOnStdinClose = true; continue; }
    if (a == "--control-stdin") { controlStdin = true; continue; }
    if (a == "--check-only") { checkOnly = true; continue; }
    if (a == "--allow-http") {
      host.allowHttpFetch = true;
      continue;
    }
    if (a == "--allow-media") {
      host.allowMedia = true;
      explicitMedia = true;
      continue;
    }
    if (a == "--no-media") {
      host.allowMedia = false;
      explicitMedia = true;
      continue;
    }
    if (a == "--media-encoder" && i + 1 < argCount) {
      // Grants one libav encoder to the media host; repeat for more.
      host.mediaEncoders.push_back(cliArgs[++i]);
      explicitMediaEncoders = true;
      continue;
    }
    if (a == "--fake-providers") {
      host.fakeProviders = true;
      continue;
    }
    if (a == "--read-root" && i + 1 < argCount) {
      host.readRoots.push_back(absolute(cliArgs[++i]));
      continue;
    }
    if (a.rfind("--", 0) != 0 || i + 1 >= argCount) return usage(("bad argument " + a).c_str());
    flags[a.substr(2)] = cliArgs[++i];
  }
  if (command == "module-serve") {
    // One module instance for tests and benchmarks: each stdin line is
    // {"procedure", "input", "user"?}, each stdout line its end with the
    // call's time and the heap after it. Grants follow the manifest's needs:
    // --database, and --folder for a folders need. `ms` ends at the call's
    // end, `settledMs` when the work after it is done, which the line waits
    // for. --exit-after-reply 1 prints the first end and exits at once, as a
    // crash after the reply would.
    std::string manifestText, bundle;
    if (!readFile(flags["manifest"], manifestText)) return usage("cannot read --manifest");
    if (!readFile(flags["bytecode"], bundle)) return usage("cannot read --bytecode");
    const std::vector<uint8_t> bytecode(bundle.begin(), bundle.end());
    // Keep default SIGTERM/SIGINT disposition during blocking startup file
    // reads; install custom handlers only right before TerminationMonitor starts.
    installPosixTerminationSignals();
    int status = 0;
#ifndef _WIN32
    UniquePipe stopNotifyPipe;
    TerminationMonitor monitor(/*watchStdin=*/false, stopNotifyPipe.writeFd());
#else
    TerminationMonitor monitor(/*watchStdin=*/false);
#endif
    const bool exitAfterReply = flags["exit-after-reply"] == "1";
    gr::runOnModuleStack([&] {
      const auto manifest = gr::ModuleManifest::parse(manifestText);
      gr::ModuleGrants grants;
      if (!manifest.db.empty()) grants.db = gr::SqliteGrant{flags["database"], manifest.db == "read"};
      if (!manifest.folders.empty() && flags.count("folder")) grants.folders.emplace_back(flags["folder"]);
      const auto start = std::chrono::steady_clock::now();
      auto loaded = gr::ModuleRuntime::load(bytecode, manifestText, grants);
      if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
        std::fprintf(stderr, "module-serve: load: %s\n", error->message.c_str());
        status = 1;
        return;
      }
      auto runtime = std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
      ClearHookGuard clearHook{monitor};
      monitor.setCancelHook([cancel = runtime->canceller()] { cancel->shutdown(); });
      const double startMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
      runtime->collectIfIdle();
      size_t collectedHeapBytes = runtime->heapBytes();
      size_t callsSinceCollect = 0;
      if (!writeStdoutLine(nlohmann::json{{"startMs", startMs}, {"heapBytes", collectedHeapBytes}}.dump())) {
        return;
      }
      std::string line;
#ifndef _WIN32
      std::string readBuffer;
      const auto nextLine = [&]() {
        return readLineInterruptible(readBuffer, line, stopNotifyPipe.readFd(),
                                     [&monitor] { return monitor.stopRequested(); });
      };
#else
      const auto nextLine = [&]() { return static_cast<bool>(std::getline(std::cin, line)); };
#endif
      while (!monitor.stopRequested() && nextLine()) {
        if (line.empty()) continue;
        std::string procedure;
        std::string user;
        std::string inputJson;
        if (!gr::json_fast::parseModuleServeRequestFast(line, procedure, user, inputJson)) {
          try {
            if (gr::json_fast::hasRawNul(line)) {
              throw std::runtime_error("request contains unexpected NUL byte");
            }
            const auto request = nlohmann::json::parse(line);
            if (!request.is_object()) throw std::runtime_error("request must be a JSON object");
            procedure = request.at("procedure").get<std::string>();
            if (request.contains("user")) {
              user = request.at("user").get<std::string>();
            } else {
              user = "u1";
            }
            inputJson = request.at("input").dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
          } catch (const std::exception& err) {
            gr::ModuleEnd invalidEnd{false, "null", "InvalidRequest", err.what()};
            if (!writeStdoutLine(gr::json_fast::formatModuleReply(invalidEnd, 0.0, 0.0, runtime->heapBytes()))) {
              break;
            }
            continue;
          }
        }
        std::optional<gr::ModuleEnd> end;
        double ms = 0;
        const auto t0 = std::chrono::steady_clock::now();
        const auto since = [&t0] {
          return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        };
        runtime->start(procedure, {user, {}}, std::move(inputJson), {}, [&](gr::ModuleEnd e) {
          ms = since();
          end = std::move(e);
          if (!exitAfterReply) return;
          (void)writeStdoutLine(gr::json_fast::formatModuleReply(end, ms, std::nullopt, std::nullopt));
          std::_Exit(0);
        });
        runtime->pump();
        const double settledMs = since();
        const size_t heapAfter = runtime->heapBytes();
        if (!writeStdoutLine(gr::json_fast::formatModuleReply(end, ms, settledMs, heapAfter))) {
          break;
        }
        if (monitor.stopRequested()) break;
        ++callsSinceCollect;
        const size_t growthLimit = std::min(collectedHeapBytes / 4, kModuleGcGrowthBytes);
        if (heapAfter > collectedHeapBytes + growthLimit || callsSinceCollect >= kModuleGcCallInterval) {
          runtime->collectIfIdle();
          collectedHeapBytes = runtime->heapBytes();
          callsSinceCollect = 0;
        }
      }
    });
    monitor.stop();
    reRaiseSignalIfAny(monitor.receivedSignal());
    return status;
  }
  if (command == "module-check") {
    // The CI check of a service module (service-modules.md, "The CI check"):
    // load with grants that match the needs, call each procedure with its
    // fixture, and load again with the db need removed. Prints one JSON line.
    std::string manifestText, fixturesText, bundle;
    if (!readFile(flags["manifest"], manifestText)) return usage("cannot read --manifest");
    if (!readFile(flags["fixtures"], fixturesText)) return usage("cannot read --fixtures");
    if (!readFile(flags["bytecode"], bundle)) return usage("cannot read --bytecode");
    const std::vector<uint8_t> bytecode(bundle.begin(), bundle.end());
    int status = 0;
    gr::runOnModuleStack([&] {
      const auto fail = [&](const std::string& message) {
        std::fprintf(stderr, "module-check: %s\n", message.c_str());
        status = 1;
      };
      gr::ModuleGrants grants;
      // --folder: a write module, with a writable database and the folder.
      const bool write = flags.count("folder") > 0;
      grants.db = gr::SqliteGrant{flags["database"], !write};
      if (write) grants.folders = {flags["folder"]};
      const auto start = std::chrono::steady_clock::now();
      auto loaded = gr::ModuleRuntime::load(bytecode, manifestText, grants);
      if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) return fail("load: " + error->message);
      auto runtime = std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
      const double startMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
      runtime->collectIfIdle();
      const size_t heap = runtime->heapBytes();
      const auto fixtures = nlohmann::json::parse(fixturesText);
      size_t ran = 0;
      for (const auto& procedure : runtime->manifest().procedures) {
        if (!fixtures.contains(procedure.name)) { fail("no fixture for " + procedure.name); continue; }
        std::optional<gr::ModuleEnd> end;
        runtime->start(procedure.name, {fixtures.value("$user", std::string("u1")), {}},
                       fixtures[procedure.name].dump(), {}, [&end](gr::ModuleEnd e) { end = std::move(e); });
        runtime->pump();
        if (!end || !end->ok) fail(procedure.name + ": " + (end ? end->code + " " + end->message : "no end"));
        ++ran;
      }
      if (ran == 0) fail("ran no procedure");
      runtime.reset();
      auto without = gr::ModuleRuntime::load(bytecode, manifestText, {});
      const auto* refused = std::get_if<gr::ModuleLoadError>(&without);
      if (!refused || refused->code != gr::ModuleLoadErrc::NeedNotGranted) fail("a load without the db grant was not refused");
      std::printf("{\"module\":\"%s\",\"procedures\":%zu,\"startMs\":%.0f,\"heapBytes\":%zu}\n",
                  manifestText.empty() ? "" : nlohmann::json::parse(manifestText).value("name", std::string()).c_str(),
                  ran, startMs, heap);
    });
    return status;
  }
  if (command == "compile") {
    if (!flags.count("bundle")) return usage("--bundle is required");
    if (!flags.count("out")) return usage("--out is required");
    std::string source;
    if (!readFile(flags["bundle"], source)) return usage("cannot read --bundle");
    std::vector<uint8_t> bytecode;
    try {
      bytecode = gr::compileBundle(source, flags["bundle"]);
    } catch (const std::exception& e) {
      std::fprintf(stderr, "compile failed: %s\n", e.what());
      return 1;
    }
    std::ofstream out(utf8Path(flags["out"]), std::ios::binary);
    out.write(reinterpret_cast<const char*>(bytecode.data()), std::streamsize(bytecode.size()));
    if (!out) return usage("cannot write --out");
    std::fprintf(stderr, "wrote %zu bytes to %s\n", bytecode.size(), flags["out"].c_str());
    // The node type snapshot that lets later loads of this build evaluate
    // node modules on first use. It sits in <stem>.assets, which the source
    // bundle and the bytecode share. The load that makes it evaluates every
    // module, so the old snapshot goes first.
    const std::filesystem::path bundleFsPath = utf8Path(flags["bundle"]);
#if defined(_WIN32)
    const std::filesystem::path assetsPath = bundleFsPath.parent_path() / (bundleFsPath.stem().wstring() + L".assets");
#else
    const std::filesystem::path assetsPath = bundleFsPath.parent_path() / (bundleFsPath.stem().string() + ".assets");
#endif
    const std::string assets = pathToUtf8(assetsPath);
    std::error_code ec;
    if (std::filesystem::is_directory(assetsPath, ec)) {
      std::filesystem::remove(assetsPath / "types.json", ec);
      gr::HostOptions snapshotHost = host;
      snapshotHost.writeTypeSnapshot = true;
      gr::GraphRunner runner(flags["bundle"], snapshotHost);
      if (!runner.waitUntilLoaded(600000)) {
        std::fprintf(stderr, "type snapshot failed: %s\n", runner.loadError().c_str());
        return 1;
      }
      if (std::filesystem::exists(assetsPath / "types.json", ec)) {
        std::fprintf(stderr, "wrote the node type snapshot to %s/types.json\n", assets.c_str());
      }
    }
    return 0;
  }

  if (command != "run" && command != "can-run") return usage(("unknown command " + command).c_str());
  if (checkOnly && benchLoad) return usage("--check-only and --bench-load cannot be used together");
  const std::string bundlePath = flags.count("bundle") ? flags["bundle"] : findDefaultBundle();
  if (bundlePath.empty()) {
    return usage("--bundle is required (or set NODETOOL_GUEST_BUNDLE, or place guest.bin/guest.js beside nodetool-graph-runner)");
  }
  if (!flags.count("graph") && !benchLoad) return usage("--graph is required");

  std::string graph;
  std::string params = flags.count("params") ? flags["params"] : "{}";
  std::string triggerEvent = flags.count("trigger-event") ? flags["trigger-event"] : std::string();
  const std::string jobId = flags.count("job-id") && !flags["job-id"].empty() ? flags["job-id"] : std::string("job");
  const std::string workflowId =
      flags.count("workflow-id") && !flags["workflow-id"].empty() ? flags["workflow-id"] : std::string("wf");
  if (!benchLoad && !readFile(flags["graph"], graph)) return usage("cannot read --graph");
  if (!benchLoad && !nlohmann::json::accept(graph)) return usage("invalid JSON in --graph");
  if (!nlohmann::json::accept(params)) return usage("invalid JSON in --params");
  if (!triggerEvent.empty() && !nlohmann::json::accept(triggerEvent)) return usage("invalid JSON in --trigger-event");
  if (!isReadableFile(bundlePath)) return usage("cannot read --bundle");

  // Match the app's local defaults (native/runs/src/local.cpp): media enabled
  // with its encoder allowlist unless turned off or explicitly overridden.
  if (!explicitMedia) host.allowMedia = true;
  if (host.allowMedia && !explicitMediaEncoders) {
    host.mediaEncoders = {
        "libx264", "libx265", "h264_videotoolbox", "h264_mf", "h264_vaapi", "libvpx", "libvpx-vp9",
        "aac", "aac_at", "libmp3lame", "libopus", "libvorbis", "flac", "pcm_s16le", "pcm_f32le",
    };
  }

  const std::string userId = flags.count("user") ? flags["user"] : std::string("1");
  host.context.userId = userId;
  const std::string projectId = flags.count("project-id") ? flags["project-id"] : std::string();

  if (flags.count("sqlite-dir")) host.sqliteDirectory = absolute(flags["sqlite-dir"]);
  const bool hasModelsDb = flags.count("models-db") > 0;
  if (hasModelsDb) {
    if (host.sqliteDirectory.empty()) return usage("--models-db needs --sqlite-dir");
    host.context.modelOptionsJson = nlohmann::json{{"databasePath", flags["models-db"]}}.dump();
  }
  const bool explicitDataDir = flags.count("data-dir") > 0;
  if (explicitDataDir && hasModelsDb) {
    return usage("--data-dir and --models-db name two owners of the model database");
  }
  if (explicitDataDir && noDaemon) {
    return usage("--data-dir and --no-daemon cannot be used together");
  }
  const std::filesystem::path dataDir =
      explicitDataDir ? utf8Path(absolute(flags["data-dir"])) : defaultDataDir();
  const bool useDaemon = explicitDataDir ||
      (!benchLoad && !noDaemon && !hasModelsDb && envVar("NODETOOL_DAEMON") != "0");

#ifdef NODETOOL_GRAPH_RUNNER_DAEMON
  // Declared before the runner, which borrows the connection for its runs.
  // Shared with the model call and assetLocalPath, which hold it weakly.
  std::shared_ptr<nodetool::daemon::Client> daemon;
#endif
#ifdef NODETOOL_GRAPH_RUNNER_SIDECAR
  // Declared before the runner: its resolver holds a weak reference, and the
  // supervisor shuts down after the runner has stopped.
  std::unique_ptr<gr::cli::SidecarSupervisor> sidecar;
#endif
  if (useDaemon) {
#ifdef NODETOOL_GRAPH_RUNNER_DAEMON
    if (dataDir.empty()) {
      return usage("cannot determine default data directory; pass --data-dir or --no-daemon");
    }
    std::error_code dirEc;
    std::filesystem::create_directories(dataDir, dirEc);
    if (dirEc && !std::filesystem::is_directory(dataDir, dirEc)) {
      std::fprintf(stderr, "error: cannot create data directory %s: %s\n", dataDir.string().c_str(),
                   dirEc.message().c_str());
      return 1;
    }
    const std::string daemonNoStartEnv = envVar("NODETOOL_DAEMON_NO_START");
    const bool disableDaemonStart =
        noDaemonStart ||
        daemonNoStartEnv == "1" ||
        daemonNoStartEnv == "true" ||
        daemonNoStartEnv == "TRUE";
    nodetool::daemon::ConnectOptions connect;
    connect.database = dataDir / "nodetool.sqlite3";
    connect.userId = userId;
    if (!projectId.empty()) connect.projectId = projectId;
    connect.appName = "nodetool-graph-runner";
    connect.want = {"rows.read.v1", "store.generic.v1"};
    connect.startOnDemand = !disableDaemonStart;
    auto connected = nodetool::daemon::Client::connect(std::move(connect));
    if (!connected) {
      std::fprintf(stderr, "error: cannot reach the daemon of %s: %s\n", dataDir.string().c_str(),
                   connected.error().message.c_str());
      return 1;
    }
    daemon = std::move(connected).value();
    host.context.userId = std::string(daemon->userId());
    host.modelCall = nodetool::daemon::modelCall(daemon);
    if (host.sqliteDirectory.empty()) {
      const std::filesystem::path sqliteDir = dataDir / "sqlite";
      std::error_code sqliteEc;
      std::filesystem::create_directories(sqliteDir, sqliteEc);
      if (!sqliteEc || std::filesystem::is_directory(sqliteDir, sqliteEc)) {
        host.sqliteDirectory = pathToUtf8(sqliteDir);
      }
    }
    if (daemon->supports("assets.localPath.v1")) {
      host.assetLocalPath = daemonAssetLocalPath(daemon);
    }
#ifdef NODETOOL_GRAPH_RUNNER_SIDECAR
    if (!host.fakeProviders) {
      gr::cli::SidecarSupervisorOptions sidecarOpts;
      sidecarOpts.dataDir = dataDir;
      if (flags.count("sidecar-url")) {
        sidecarOpts.endpointUrl = flags["sidecar-url"];
      } else if (!envSidecarUrl.empty()) {
        sidecarOpts.endpointUrl = envSidecarUrl;
      }
      if (flags.count("sidecar-token")) {
        sidecarOpts.token = flags["sidecar-token"];
      } else if (!envSidecarToken.empty()) {
        sidecarOpts.token = envSidecarToken;
      }
      sidecar = std::make_unique<gr::cli::SidecarSupervisor>(std::move(sidecarOpts));
      (void)gr::installSidecarProviderBridge(host, sidecar->resolver());
    }
#endif
#else
    (void)noDaemonStart;
    if (explicitDataDir) return usage("--data-dir needs a build with NODETOOL_GRAPH_RUNNER_DAEMON");
#endif
  } else if (!host.fakeProviders) {
    const std::string url = flags.count("sidecar-url") ? flags["sidecar-url"] : envSidecarUrl;
    if (!url.empty()) {
      const std::string token = flags.count("sidecar-token") ? flags["sidecar-token"] : envSidecarToken;
      (void)gr::installSidecarProviderBridge(host, staticEndpointResolver(url, token));
    }
  }
  if (flags.count("workspace")) {
    host.workspaceDir = absolute(flags["workspace"]);
    std::error_code ec;
    std::filesystem::create_directories(utf8Path(host.workspaceDir), ec);
    if (ec) return usage("cannot create --workspace");
  } else if (!benchLoad) {
    const auto ws = defaultWorkspaceDir(dataDir, host.context.userId);
    std::error_code ec;
    if (!ws.empty() && (std::filesystem::create_directories(ws, ec), !ec || std::filesystem::is_directory(ws, ec))) {
      host.workspaceDir = pathToUtf8(ws.lexically_normal());
    }
  }
  if (flags.count("asset-dir")) {
    host.assetDir = absolute(flags["asset-dir"]);
  } else if (!benchLoad) {
    const auto assets = defaultAssetDir(dataDir);
    std::error_code ec;
    if (!assets.empty() &&
        (std::filesystem::create_directories(assets, ec), !ec || std::filesystem::is_directory(assets, ec))) {
      host.assetDir = pathToUtf8(assets.lexically_normal());
    }
  }
  if (!benchLoad) {
    populateExecHostOptions(host, dataDir);
  }
  if (flags.count("package-assets")) {
    host.packageAssetsDir = absolute(flags["package-assets"]);
    std::error_code ec;
    if (!std::filesystem::is_directory(utf8Path(host.packageAssetsDir), ec)) return usage("--package-assets must name a directory");
  } else if (!benchLoad) {
    if (auto found = discoverPackageAssetsDir(utf8Path(bundlePath).parent_path(), selfExecutableDir());
        !found.empty()) {
      host.packageAssetsDir = std::move(found);
    }
  }
  if (flags.count("package-media-cache-dir")) {
    host.packageMediaCacheDir = absolute(flags["package-media-cache-dir"]);
    std::error_code ec;
    if (!std::filesystem::is_directory(utf8Path(host.packageMediaCacheDir), ec)) {
      return usage("--package-media-cache-dir must name a directory");
    }
  } else if (!benchLoad) {
    std::string envCache = envVar("NODETOOL_PACKAGE_MEDIA_CACHE");
    const auto first = envCache.find_first_not_of(" \t\r\n");
    if (first != std::string::npos) {
      const auto last = envCache.find_last_not_of(" \t\r\n");
      envCache = envCache.substr(first, last - first + 1);
      const std::string resolved = absolute(envCache);
      std::error_code ec;
      if (std::filesystem::is_directory(utf8Path(resolved), ec) && !ec) {
        host.packageMediaCacheDir = resolved;
      }
    }
  }
  if (host.allowHttpFetch) {
    (void)gr::installSafeHttpRequest(host);
  }
  if (flags.count("secrets")) {
    std::string text;
    if (!readFile(flags["secrets"], text) || !nlohmann::json::accept(text)) {
      return usage("--secrets must name a JSON object file");
    }
    auto secrets = nlohmann::json::parse(text);
    if (!secrets.is_object()) return usage("--secrets must name a JSON object file");
    for (const auto& [key, value] : secrets.items()) {
      if (value.is_string()) host.secrets[key] = value.get<std::string>();
    }
  }

  std::function<void()> shutdownPythonBridge;
  if (!host.fakeProviders && !benchLoad) {
    gr::PythonBridgeOptions pyOpts;
    if (flags.count("python-worker-url")) {
      pyOpts.wsUrl = flags["python-worker-url"];
    } else if (!envPythonWorkerUrl.empty()) {
      pyOpts.wsUrl = envPythonWorkerUrl;
    }
    if (flags.count("python-worker-token")) {
      pyOpts.workerToken = flags["python-worker-token"];
    } else if (!envPythonWorkerToken.empty()) {
      pyOpts.workerToken = envPythonWorkerToken;
    }
    if (flags.count("python-worker-cmd")) {
      pyOpts.command = flags["python-worker-cmd"];
    } else if (!envPythonBridgeCmd.empty()) {
      pyOpts.command = envPythonBridgeCmd;
    }
    (void)gr::installPythonBridge(host, std::move(pyOpts), &shutdownPythonBridge);
  }

  if (flags.count("host-threads")) {
    long threads = -1;
    try {
      threads = std::stol(flags["host-threads"]);
    } catch (const std::exception&) {
    }
    if (threads < 0 || threads > 256) return usage("--host-threads must be a number from 0 to 256");
    if (threads == 0) {
      host.inlineHostJobs = true;
    } else {
      host.cpuThreads = host.ioThreads = host.networkThreads = static_cast<size_t>(threads);
    }
  }

  // Keep default SIGTERM/SIGINT disposition during blocking startup file reads
  // (--graph, --bundle, --secrets); install handlers only right before the
  // TerminationMonitor starts watching the self-pipe.
  installPosixTerminationSignals();
  // When --control-stdin is active, ControlStdinReader owns STDIN_FILENO and
  // forwards EOF to monitor.triggerStop(0) when --exit-on-stdin-close is set,
  // avoiding a competing stdin reader thread in TerminationMonitor.
  const bool useControlStdin = controlStdin && !checkOnly && !benchLoad;
  TerminationMonitor monitor(exitOnStdinClose && !useControlStdin);
  std::optional<ControlStdinReader> controlReader;
  if (useControlStdin) {
    controlReader.emplace(exitOnStdinClose, [&monitor] { monitor.triggerStop(0); });
  }

  std::string status;
  bool stdoutBroken = false;
  bool loadReachedReady = false;
  std::optional<gr::GraphRunner> runner;
  if (!monitor.stopRequested()) {
    runner.emplace(bundlePath, host);
    while (!monitor.stopRequested()) {
      if (runner->waitUntilLoaded(50)) {
        loadReachedReady = true;
        break;
      }
      if (!runner->loadError().empty()) break;
    }
    if (!monitor.stopRequested()) {
      if (!loadReachedReady) {
        std::fprintf(stderr, "bundle load failed: %s\n", runner->loadError().c_str());
      } else if (checkOnly) {
        const std::string reason = runner->unsupportedReason(graph);
        const bool canRun = reason.empty();
        if (!writeStdoutLine(nlohmann::json{{"can_run", canRun}, {"reason", reason}}.dump())) {
          stdoutBroken = true;
        }
        status = "completed";
      } else if (benchLoad) {
        // Resident size after load. The phase times are in the "load phases"
        // log line on stderr, which parity/bench-load.mjs reads.
        std::printf("{\"resident_bytes\":%zu,\"peak_resident_bytes\":%zu}\n", residentBytes(), peakResidentBytes());
        if (std::fflush(stdout) != 0 || std::ferror(stdout) != 0) {
          stdoutBroken = true;
          std::clearerr(stdout);
        }
        status = "completed";
      } else {
        // --repeat runs the graph again in the same loaded context. Only the last
        // run's messages are printed, so a reused context can be checked against
        // the reference.
        const int repeat = flags.count("repeat") ? std::max(1, std::stoi(flags["repeat"])) : 1;
        for (int i = 0; i < repeat; ++i) {
          if (monitor.stopRequested()) {
            status = "cancelled";
            break;
          }
          auto start = std::chrono::steady_clock::now();
          status = runOnce(*runner, monitor, controlReader ? &*controlReader : nullptr, jobId, workflowId, graph,
                           params, triggerEvent, i == repeat - 1, printSummary, stdoutBroken);
          std::fprintf(stderr, "INFO  | graph-runner | run %d %s in %.1f ms\n", i + 1, status.c_str(),
                       msSince(start));
          if (stdoutBroken || monitor.stopRequested()) break;
        }
        if (runner->contextLoads() != 1) {
          std::fprintf(stderr, "WARN  | graph-runner | the context was loaded %d times\n",
                       runner->contextLoads());
        }
      }
    }
  }
  const int exitStatus = (status == "completed" && !stdoutBroken) ? 0 : 1;
#if defined(GR_CLI_SANITIZER_BUILD)
  const bool fastExit = false;
#else
  const bool fastExit = runner.has_value() && loadReachedReady && runner->ready() && !hasModelsDb;
#endif
  // Stop and join the control-stdin and termination watcher threads strictly
  // BEFORE touching or destroying `runner` so no callback can reference a
  // destroyed GraphRunner.
  if (controlReader) controlReader->stop();
  monitor.stop();
  auto shutdownProcessResources = [&]() -> gr::HostShutdownStatus {
    if (shutdownPythonBridge) shutdownPythonBridge();
#ifdef NODETOOL_GRAPH_RUNNER_SIDECAR
    if (sidecar) sidecar->shutdown();
#endif
#ifdef NODETOOL_GRAPH_RUNNER_DAEMON
    // After the runner: no run holds a model call now.
    if (daemon) (void)daemon->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
#endif
    const gr::HostShutdown lanes =
        gr::shutdownHostLanes(std::chrono::steady_clock::now() + kLaneShutdownGrace);
    if (lanes.status == gr::HostShutdownStatus::TimedOut) {
      std::fprintf(stderr,
                   "WARN  | graph-runner | %zu host lane threads still running a job, exiting without "
                   "static teardown\n",
                   lanes.supervisor->liveThreads());
    }
    std::fflush(stdout);
    std::fflush(stderr);
    reRaiseSignalIfAny(monitor.receivedSignal());
    return lanes.status;
  };
  if (fastExit) {
    // Quiesce and join the worker after all run teardown completes, run host
    // cleanup hooks without walking the QuickJS heap, shut down external
    // resources, and call std::_Exit(exitStatus) without ever returning to
    // ~GraphRunner() on the main thread (ASTRA-R2-GR-2).
    gr::detail::stopAndProcessExit(*runner, [&] { (void)shutdownProcessResources(); }, exitStatus);
  }
  runner.reset();
  const gr::HostShutdownStatus laneStatus = shutdownProcessResources();
  if (laneStatus == gr::HostShutdownStatus::TimedOut) {
    std::quick_exit(exitStatus);
  }
  return exitStatus;
}
