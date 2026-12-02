#include "web_process.h"
#include "qjs_util.h"
#include "web_streams.h"

#include <arpa/inet.h>
#include <cerrno>
#include <csignal>
#include <cstring>
#include <deque>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <spawn.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#if defined(__APPLE__)
#include <Availability.h>
#endif
#include <thread>
#include <unistd.h>
#include <unordered_map>
#include <utility>
#include <vector>

extern char** environ;

namespace exp_qjs {
namespace {

JSClassID g_procClassId = 0;
JSClassID g_procHostBoxClassId = 0;
JSClassID g_lineIterClassId = 0;

// RAII owner for a POSIX file descriptor.
class UniqueFd {
public:
  UniqueFd() = default;
  explicit UniqueFd(int fd) noexcept : fd_(fd) {}
  ~UniqueFd() { reset(); }

  UniqueFd(const UniqueFd&) = delete;
  UniqueFd& operator=(const UniqueFd&) = delete;
  UniqueFd(UniqueFd&& other) noexcept : fd_(other.fd_) { other.fd_ = -1; }
  UniqueFd& operator=(UniqueFd&& other) noexcept {
    if (this != &other) {
      reset();
      fd_ = other.fd_;
      other.fd_ = -1;
    }
    return *this;
  }

  void reset(int next = -1) noexcept {
    if (fd_ >= 0) ::close(fd_);
    fd_ = next;
  }
  int get() const noexcept { return fd_; }
  int release() noexcept {
    int out = fd_;
    fd_ = -1;
    return out;
  }
  bool valid() const noexcept { return fd_ >= 0; }

private:
  int fd_ = -1;
};

void setNonBlockingCloexec(int fd) {
  int flags = fcntl(fd, F_GETFL, 0);
  if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
  int fdFlags = fcntl(fd, F_GETFD, 0);
  if (fdFlags >= 0) fcntl(fd, F_SETFD, fdFlags | FD_CLOEXEC);
}

std::string signalNameFromNum(int sig) {
  switch (sig) {
    case SIGTERM: return "SIGTERM";
    case SIGKILL: return "SIGKILL";
    case SIGINT: return "SIGINT";
    case SIGHUP: return "SIGHUP";
    case SIGABRT: return "SIGABRT";
    default: return "SIG" + std::to_string(sig);
  }
}

int signalNumFromName(std::string_view name) {
  if (name.empty() || name == "SIGTERM") return SIGTERM;
  if (name == "SIGKILL") return SIGKILL;
  if (name == "SIGINT") return SIGINT;
  if (name == "SIGHUP") return SIGHUP;
  return SIGTERM;
}

std::string basenameOf(std::string_view path) {
  size_t pos = path.rfind('/');
  return pos == std::string_view::npos ? std::string(path) : std::string(path.substr(pos + 1));
}

// --- C++ readLines(ReadableStream<Uint8Array>) async iterator ---

struct LineIterState {
  JSValue readerObj = JS_UNDEFINED;
  std::string buffer;
  std::deque<std::string> readyLines;
  bool streamDone = false;
  bool released = false;
};

struct LineIterStepBox {
  JSValue iterObj = JS_UNDEFINED;
  JSValue resolve = JS_UNDEFINED;
  JSValue reject = JS_UNDEFINED;
};

JSClassID g_lineStepClassId = 0;

void lineIterFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<LineIterState*>(JS_GetOpaque(val, g_lineIterClassId));
  std::unique_ptr<LineIterState> owned(raw);
  if (owned) JS_FreeValueRT(rt, owned->readerObj);
}

void lineIterGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
  if (auto* st = static_cast<LineIterState*>(JS_GetOpaque(val, g_lineIterClassId))) {
    JS_MarkValue(rt, st->readerObj, markFunc);
  }
}

void lineStepFinalizer(JSRuntime* rt, JSValue val) {
  auto* raw = static_cast<LineIterStepBox*>(JS_GetOpaque(val, g_lineStepClassId));
  std::unique_ptr<LineIterStepBox> owned(raw);
  if (owned) {
    JS_FreeValueRT(rt, owned->iterObj);
    JS_FreeValueRT(rt, owned->resolve);
    JS_FreeValueRT(rt, owned->reject);
  }
}

JSValue makeLineResult(JSContext* ctx, std::optional<std::string_view> line) {
  ScopedValue obj(ctx, JS_NewObject(ctx));
  if (line) {
    JS_SetPropertyStr(ctx, obj.get(), "value", JS_NewStringLen(ctx, line->data(), line->size()));
    JS_SetPropertyStr(ctx, obj.get(), "done", JS_FALSE);
  } else {
    JS_SetPropertyStr(ctx, obj.get(), "value", JS_UNDEFINED);
    JS_SetPropertyStr(ctx, obj.get(), "done", JS_TRUE);
  }
  return obj.release();
}

void extractLinesFromBuffer(LineIterState& st, bool flushTail) {
  for (;;) {
    size_t nl = st.buffer.find('\n');
    if (nl == std::string::npos) break;
    std::string line = st.buffer.substr(0, nl);
    if (!line.empty() && line.back() == '\r') line.pop_back();
    st.readyLines.push_back(std::move(line));
    st.buffer.erase(0, nl + 1);
  }
  if (flushTail && !st.buffer.empty()) {
    std::string line = std::move(st.buffer);
    st.buffer.clear();
    if (!line.empty() && line.back() == '\r') line.pop_back();
    st.readyLines.push_back(std::move(line));
  }
}

void pumpLineRead(JSContext* ctx, JSValueConst stepHolder);

JSValue onLineChunkResolved(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                            int, JSValueConst* data) {
  auto* box = static_cast<LineIterStepBox*>(JS_GetOpaque(data[0], g_lineStepClassId));
  if (!box) return JS_UNDEFINED;
  auto* st = static_cast<LineIterState*>(JS_GetOpaque(box->iterObj, g_lineIterClassId));
  if (!st) return JS_UNDEFINED;

  bool done = true;
  ScopedValue val(ctx, JS_UNDEFINED);
  if (argc >= 1 && JS_IsObject(argv[0])) {
    ScopedValue d(ctx, JS_GetPropertyStr(ctx, argv[0], "done"));
    done = JS_ToBool(ctx, d.get()) > 0;
    val = ScopedValue(ctx, JS_GetPropertyStr(ctx, argv[0], "value"));
  }

  if (done) {
    st->streamDone = true;
    extractLinesFromBuffer(*st, true);
    if (!st->released && !JS_IsUndefined(st->readerObj)) {
      st->released = true;
      ScopedValue relFn(ctx, JS_GetPropertyStr(ctx, st->readerObj, "releaseLock"));
      if (JS_IsFunction(ctx, relFn.get())) {
        ScopedValue r(ctx, JS_Call(ctx, relFn.get(), st->readerObj, 0, nullptr));
      }
    }
    if (!st->readyLines.empty()) {
      std::string line = std::move(st->readyLines.front());
      st->readyLines.pop_front();
      ScopedValue res(ctx, makeLineResult(ctx, line));
      JSValue arg = res.get();
      ScopedValue r(ctx, JS_Call(ctx, box->resolve, JS_UNDEFINED, 1, &arg));
    } else {
      ScopedValue res(ctx, makeLineResult(ctx, std::nullopt));
      JSValue arg = res.get();
      ScopedValue r(ctx, JS_Call(ctx, box->resolve, JS_UNDEFINED, 1, &arg));
    }
    return JS_UNDEFINED;
  }

  if (JS_IsString(val.get())) {
    st->buffer += jsToString(ctx, val.get());
  } else {
    std::vector<uint8_t> bytes;
    if (extractBytes(ctx, val.get(), bytes) && !bytes.empty()) {
      st->buffer.append(reinterpret_cast<const char*>(bytes.data()), bytes.size());
    }
  }
  extractLinesFromBuffer(*st, false);

  if (!st->readyLines.empty()) {
    std::string line = std::move(st->readyLines.front());
    st->readyLines.pop_front();
    ScopedValue res(ctx, makeLineResult(ctx, line));
    JSValue arg = res.get();
    ScopedValue r(ctx, JS_Call(ctx, box->resolve, JS_UNDEFINED, 1, &arg));
    return JS_UNDEFINED;
  }

  pumpLineRead(ctx, data[0]);
  return JS_UNDEFINED;
}

JSValue onLineChunkRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                            int, JSValueConst* data) {
  auto* box = static_cast<LineIterStepBox*>(JS_GetOpaque(data[0], g_lineStepClassId));
  if (!box) return JS_UNDEFINED;
  JSValue err = argc >= 1 ? argv[0] : JS_UNDEFINED;
  ScopedValue r(ctx, JS_Call(ctx, box->reject, JS_UNDEFINED, 1, &err));
  return JS_UNDEFINED;
}

void pumpLineRead(JSContext* ctx, JSValueConst stepHolder) {
  auto* box = static_cast<LineIterStepBox*>(JS_GetOpaque(stepHolder, g_lineStepClassId));
  if (!box) return;
  auto* st = static_cast<LineIterState*>(JS_GetOpaque(box->iterObj, g_lineIterClassId));
  if (!st) return;

  ScopedValue readFn(ctx, JS_GetPropertyStr(ctx, st->readerObj, "read"));
  ScopedValue p(ctx, JS_Call(ctx, readFn.get(), st->readerObj, 0, nullptr));
  ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, p.get(), "then"));
  JSValue hv = stepHolder;
  ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onLineChunkResolved, 1, 0, 1, &hv));
  ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onLineChunkRejected, 1, 0, 1, &hv));
  JSValue args[2] = {onOk.get(), onErr.get()};
  ScopedValue r(ctx, JS_Call(ctx, thenFn.get(), p.get(), 2, args));
}

JSValue lineIterNext(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = static_cast<LineIterState*>(JS_GetOpaque2(ctx, self, g_lineIterClassId));
  if (!st) return JS_EXCEPTION;
  if (!st->readyLines.empty()) {
    std::string line = std::move(st->readyLines.front());
    st->readyLines.pop_front();
    return resolvedPromise(ctx, makeLineResult(ctx, line));
  }
  if (st->streamDone || st->released) {
    return resolvedPromise(ctx, makeLineResult(ctx, std::nullopt));
  }

  PromiseCap cap = PromiseCap::create(ctx);
  ScopedValue holder(ctx, JS_NewObjectClass(ctx, g_lineStepClassId));
  auto box = std::make_unique<LineIterStepBox>();
  box->iterObj = JS_DupValue(ctx, self);
  box->resolve = cap.resolve.release();
  box->reject = cap.reject.release();
  JS_SetOpaque(holder.get(), box.release());

  pumpLineRead(ctx, holder.get());
  return cap.promise.release();
}

JSValue lineIterReturn(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  auto* st = static_cast<LineIterState*>(JS_GetOpaque2(ctx, self, g_lineIterClassId));
  if (!st) return JS_EXCEPTION;
  if (!st->released && !JS_IsUndefined(st->readerObj)) {
    st->released = true;
    ScopedValue cancelFn(ctx, JS_GetPropertyStr(ctx, st->readerObj, "cancel"));
    if (JS_IsFunction(ctx, cancelFn.get())) {
      ScopedValue r(ctx, JS_Call(ctx, cancelFn.get(), st->readerObj, 0, nullptr));
    }
    ScopedValue relFn(ctx, JS_GetPropertyStr(ctx, st->readerObj, "releaseLock"));
    if (JS_IsFunction(ctx, relFn.get())) {
      ScopedValue r(ctx, JS_Call(ctx, relFn.get(), st->readerObj, 0, nullptr));
    }
  }
  return resolvedPromise(ctx, makeLineResult(ctx, std::nullopt));
}

JSValue lineIterSelf(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
  return JS_DupValue(ctx, self);
}

JSValue jsReadLines(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 1 || !JS_IsObject(argv[0])) {
    return JS_ThrowTypeError(ctx, "readLines expects a ReadableStream");
  }
  ScopedValue getReaderFn(ctx, JS_GetPropertyStr(ctx, argv[0], "getReader"));
  if (!JS_IsFunction(ctx, getReaderFn.get())) {
    return JS_ThrowTypeError(ctx, "readLines argument has no getReader()");
  }
  ScopedValue reader(ctx, JS_Call(ctx, getReaderFn.get(), argv[0], 0, nullptr));
  if (JS_IsException(reader.get())) return JS_EXCEPTION;

  ScopedValue proto(ctx, JS_GetClassProto(ctx, g_lineIterClassId));
  JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_lineIterClassId);
  auto st = std::make_unique<LineIterState>();
  st->readerObj = reader.release();
  JS_SetOpaque(obj, st.release());
  return obj;
}

// --- C++ freeLoopbackPort() ---

JSValue jsFreeLoopbackPort(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  UniqueFd fd(::socket(AF_INET, SOCK_STREAM, 0));
  if (!fd.valid()) {
    return JS_ThrowInternalError(ctx, "socket() failed: %s", std::strerror(errno));
  }
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  if (::bind(fd.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
    return JS_ThrowInternalError(ctx, "bind() failed: %s", std::strerror(errno));
  }
  socklen_t len = sizeof(addr);
  if (::getsockname(fd.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
    return JS_ThrowInternalError(ctx, "getsockname() failed: %s", std::strerror(errno));
  }
  return JS_NewUint32(ctx, ntohs(addr.sin_port));
}

// --- Native child process state ---

struct ChildIoEntry {
  uint64_t id = 0;
  pid_t pid = -1;
  UniqueFd stdoutFd;
  UniqueFd stderrFd;
  bool exited = false;
  bool stdoutEof = false;
  bool stderrEof = false;
};

struct GuestProcess {
  uint64_t id = 0;
  pid_t pid = -1;
  UniqueFd stdinFd;
  NativeStreamController stdoutCtrl;
  NativeStreamController stderrCtrl;
  std::optional<PromiseCap> exitCap;
  bool exited = false;
};

}  // namespace

struct ProcessHost::Impl {
  HostProcessConfig config;
  EventCallback onEvent;

  std::mutex ioMutex;
  UniqueFd wakeReadFd;
  UniqueFd wakeWriteFd;
  bool stopping = false;
  uint64_t nextProcId = 1;
  std::deque<std::unique_ptr<ChildIoEntry>> pendingAdds;
  std::thread ioThread;

  // Main-thread-only map of live guest processes.
  // Shared ownership justification (native-rules #1): JS HostProcess handles
  // and activeProcess map both reference GuestProcess so GC of the JS handle
  // before process exit (or exit before GC) never dangles.
  std::unordered_map<uint64_t, std::shared_ptr<GuestProcess>> active;

  struct HostBox {
    Impl* impl = nullptr;  // Non-owning; HostApp outlives JSContext.
  };

  struct ProcObjBox {
    std::shared_ptr<GuestProcess> proc;
    JSValue stdoutObj = JS_UNDEFINED;
    JSValue stderrObj = JS_UNDEFINED;
    JSValue exitPromise = JS_UNDEFINED;
  };

  Impl(HostProcessConfig cfg, EventCallback cb)
      : config(std::move(cfg)), onEvent(std::move(cb)) {
    int fds[2] = {-1, -1};
    if (::pipe(fds) != 0) throw std::runtime_error("wakeup pipe() failed");
    wakeReadFd.reset(fds[0]);
    wakeWriteFd.reset(fds[1]);
    setNonBlockingCloexec(wakeReadFd.get());
    setNonBlockingCloexec(wakeWriteFd.get());
    ioThread = std::thread([this] { runIoLoop(); });
  }

  ~Impl() { stopAndJoin(); }

  void wakeIo() {
    uint8_t byte = 1;
    if (wakeWriteFd.valid()) {
      [[maybe_unused]] ssize_t ignored = ::write(wakeWriteFd.get(), &byte, 1);
    }
  }

  void stopAndJoin() {
    {
      std::lock_guard<std::mutex> lock(ioMutex);
      if (stopping && !ioThread.joinable()) return;
      stopping = true;
    }
    wakeIo();
    if (ioThread.joinable()) ioThread.join();
  }

  void runIoLoop() {
    std::unordered_map<uint64_t, std::unique_ptr<ChildIoEntry>> children;

    auto drainWake = [&]() {
      uint8_t buf[64];
      while (::read(wakeReadFd.get(), buf, sizeof(buf)) > 0) {}
    };

    for (;;) {
      bool stopNow = false;
      {
        std::lock_guard<std::mutex> lock(ioMutex);
        while (!pendingAdds.empty()) {
          auto entry = std::move(pendingAdds.front());
          pendingAdds.pop_front();
          children.emplace(entry->id, std::move(entry));
        }
        stopNow = stopping;
      }
      if (stopNow) break;

      std::vector<pollfd> pfds;
      std::vector<std::pair<uint64_t, bool>> fdMeta;  // (procId, isStdout)
      pfds.push_back(pollfd{wakeReadFd.get(), POLLIN, 0});
      fdMeta.emplace_back(0, false);

      for (const auto& [id, c] : children) {
        if (c->stdoutFd.valid()) {
          pfds.push_back(pollfd{c->stdoutFd.get(), POLLIN, 0});
          fdMeta.emplace_back(id, true);
        }
        if (c->stderrFd.valid()) {
          pfds.push_back(pollfd{c->stderrFd.get(), POLLIN, 0});
          fdMeta.emplace_back(id, false);
        }
      }

      int timeoutMs = children.empty() ? 250 : 25;
      int rc = ::poll(pfds.data(), static_cast<nfds_t>(pfds.size()), timeoutMs);
      if (rc > 0) {
        if (pfds[0].revents & POLLIN) drainWake();
        uint8_t buf[16384];
        for (size_t i = 1; i < pfds.size(); ++i) {
          if (pfds[i].revents == 0) continue;
          auto [id, isStdout] = fdMeta[i];
          auto it = children.find(id);
          if (it == children.end()) continue;
          auto& c = it->second;
          UniqueFd& fd = isStdout ? c->stdoutFd : c->stderrFd;
          if (!fd.valid()) continue;

          for (;;) {
            ssize_t n = ::read(fd.get(), buf, sizeof(buf));
            if (n > 0) {
              ProcessEvent ev;
              ev.procId = id;
              ev.kind = isStdout ? ProcessEventKind::StdoutChunk : ProcessEventKind::StderrChunk;
              ev.bytes.assign(buf, buf + n);
              onEvent(std::move(ev));
            } else if (n == 0) {
              fd.reset();
              if (isStdout) c->stdoutEof = true;
              else c->stderrEof = true;
              ProcessEvent ev;
              ev.procId = id;
              ev.kind = isStdout ? ProcessEventKind::StdoutEnd : ProcessEventKind::StderrEnd;
              onEvent(std::move(ev));
              break;
            } else {
              if (errno == EAGAIN || errno == EWOULDBLOCK) break;
              if (errno == EINTR) continue;
              fd.reset();
              if (isStdout) c->stdoutEof = true;
              else c->stderrEof = true;
              ProcessEvent ev;
              ev.procId = id;
              ev.kind = isStdout ? ProcessEventKind::StdoutEnd : ProcessEventKind::StderrEnd;
              onEvent(std::move(ev));
              break;
            }
          }
        }
      }

      // Non-blocking reap of exited children.
      std::vector<uint64_t> finished;
      for (auto& [id, c] : children) {
        if (!c->exited) {
          int status = 0;
          pid_t w = ::waitpid(c->pid, &status, WNOHANG);
          if (w == c->pid) {
            c->exited = true;
            ProcessEvent ev;
            ev.procId = id;
            ev.kind = ProcessEventKind::Exit;
            if (WIFEXITED(status)) {
              ev.exitCode = WEXITSTATUS(status);
            } else if (WIFSIGNALED(status)) {
              ev.exitSignal = signalNameFromNum(WTERMSIG(status));
            }
            onEvent(std::move(ev));
          }
        }
        if (c->exited && c->stdoutEof && c->stderrEof) {
          finished.push_back(id);
        }
      }
      for (uint64_t id : finished) children.erase(id);
    }

    // Kill and reap any remaining children on shutdown.
    for (auto& [_, c] : children) {
      if (!c->exited && c->pid > 0) {
        ::kill(c->pid, SIGKILL);
        int status = 0;
        ::waitpid(c->pid, &status, 0);
      }
    }
    children.clear();
  }

  bool isAllowedExecutable(const std::string& cmd) const {
    if (config.allowedExecutables.contains(cmd)) return true;
    return config.allowedExecutables.contains(basenameOf(cmd));
  }

  bool isAllowedAndExecutableOnDisk(const std::string& path) const {
    if (!isAllowedExecutable(path)) return false;
    struct stat st{};
    if (::stat(path.c_str(), &st) != 0) return false;
    if (!S_ISREG(st.st_mode)) return false;
    return ::access(path.c_str(), X_OK) == 0;
  }

  JSValue spawnFromJs(JSContext* ctx, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_ThrowTypeError(ctx, "spawn requires a command string");
    std::string cmd = jsToString(ctx, argv[0]);
    if (!isAllowedExecutable(cmd)) {
      return JS_ThrowTypeError(ctx, "Executable not allowed by host grant: %s", cmd.c_str());
    }

    std::vector<std::string> args;
    args.push_back(cmd);
    if (argc >= 2 && JS_IsArray(argv[1])) {
      ScopedValue lenVal(ctx, JS_GetPropertyStr(ctx, argv[1], "length"));
      uint32_t len = 0;
      JS_ToUint32(ctx, &len, lenVal.get());
      for (uint32_t i = 0; i < len; ++i) {
        ScopedValue item(ctx, JS_GetPropertyUint32(ctx, argv[1], i));
        args.push_back(jsToString(ctx, item.get()));
      }
    }

    // Start from the host environment (minus nested-session/Node leak vars)
    // and overlay guest-provided env keys so allowlisted CLIs keep HOME/PATH
    // without ever exposing host process.env to guest JavaScript.
    std::unordered_map<std::string, std::string> envMap;
    if (environ) {
      for (char** p = environ; *p; ++p) {
        std::string_view entry(*p);
        size_t eq = entry.find('=');
        if (eq == std::string_view::npos) continue;
        std::string key(entry.substr(0, eq));
        if (key == "NODE_OPTIONS" || key == "CLAUDECODE") continue;
        envMap.emplace(std::move(key), std::string(entry.substr(eq + 1)));
      }
    }

    std::string cwd;
    if (argc >= 3 && JS_IsObject(argv[2])) {
      ScopedValue cwdVal(ctx, JS_GetPropertyStr(ctx, argv[2], "cwd"));
      if (JS_IsString(cwdVal.get())) {
        cwd = jsToString(ctx, cwdVal.get());
      }
      ScopedValue envVal(ctx, JS_GetPropertyStr(ctx, argv[2], "env"));
      if (JS_IsObject(envVal.get())) {
        JSPropertyEnum* props = nullptr;
        uint32_t count = 0;
        if (JS_GetOwnPropertyNames(ctx, &props, &count, envVal.get(),
                                   JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
          for (uint32_t i = 0; i < count; ++i) {
            ScopedValue k(ctx, JS_AtomToString(ctx, props[i].atom));
            ScopedValue v(ctx, JS_GetProperty(ctx, envVal.get(), props[i].atom));
            std::string key = jsToString(ctx, k.get());
            if (JS_IsNull(v.get()) || JS_IsUndefined(v.get())) {
              envMap.erase(key);
            } else {
              envMap[key] = jsToString(ctx, v.get());
            }
            JS_FreeAtom(ctx, props[i].atom);
          }
          js_free(ctx, props);
        }
      }
    }

    std::vector<std::string> envStrings;
    envStrings.reserve(envMap.size());
    for (const auto& [k, v] : envMap) {
      envStrings.push_back(k + "=" + v);
    }

    int inPipe[2] = {-1, -1};
    int outPipe[2] = {-1, -1};
    int errPipe[2] = {-1, -1};
    if (::pipe(inPipe) != 0 || ::pipe(outPipe) != 0 || ::pipe(errPipe) != 0) {
      for (int fd : {inPipe[0], inPipe[1], outPipe[0], outPipe[1], errPipe[0], errPipe[1]}) {
        if (fd >= 0) ::close(fd);
      }
      return JS_ThrowInternalError(ctx, "pipe() failed");
    }

    UniqueFd childIn(inPipe[0]), parentIn(inPipe[1]);
    UniqueFd parentOut(outPipe[0]), childOut(outPipe[1]);
    UniqueFd parentErr(errPipe[0]), childErr(errPipe[1]);

    setNonBlockingCloexec(parentIn.get());
    setNonBlockingCloexec(parentOut.get());
    setNonBlockingCloexec(parentErr.get());

    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
#if defined(__APPLE__) && defined(__MAC_26_0) && __MAC_OS_X_VERSION_MIN_REQUIRED >= __MAC_26_0
    if (!cwd.empty()) {
      posix_spawn_file_actions_addchdir(&actions, cwd.c_str());
    }
#elif defined(__APPLE__)
    if (!cwd.empty()) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
      posix_spawn_file_actions_addchdir_np(&actions, cwd.c_str());
#pragma clang diagnostic pop
    }
#elif defined(__linux__)
    if (!cwd.empty()) {
      posix_spawn_file_actions_addchdir_np(&actions, cwd.c_str());
    }
#endif
    posix_spawn_file_actions_adddup2(&actions, childIn.get(), STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&actions, childOut.get(), STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&actions, childErr.get(), STDERR_FILENO);
    posix_spawn_file_actions_addclose(&actions, childIn.get());
    posix_spawn_file_actions_addclose(&actions, childOut.get());
    posix_spawn_file_actions_addclose(&actions, childErr.get());
    posix_spawn_file_actions_addclose(&actions, parentIn.get());
    posix_spawn_file_actions_addclose(&actions, parentOut.get());
    posix_spawn_file_actions_addclose(&actions, parentErr.get());

    std::vector<char*> cArgs;
    cArgs.reserve(args.size() + 1);
    for (auto& s : args) cArgs.push_back(s.data());
    cArgs.push_back(nullptr);

    std::vector<char*> cEnv;
    cEnv.reserve(envStrings.size() + 1);
    for (auto& s : envStrings) cEnv.push_back(s.data());
    cEnv.push_back(nullptr);

    pid_t pid = -1;
    int spRc = ::posix_spawnp(&pid, cmd.c_str(), &actions, nullptr, cArgs.data(), cEnv.data());
    posix_spawn_file_actions_destroy(&actions);

    if (spRc != 0) {
      return JS_ThrowInternalError(ctx, "posix_spawnp(%s) failed: %s",
                                   cmd.c_str(), std::strerror(spRc));
    }

    // Close child ends in parent.
    childIn.reset();
    childOut.reset();
    childErr.reset();

    uint64_t procId = 0;
    {
      std::lock_guard<std::mutex> lock(ioMutex);
      procId = nextProcId++;
    }

    auto gp = std::make_shared<GuestProcess>();
    gp->id = procId;
    gp->pid = pid;
    gp->stdinFd = std::move(parentIn);
    gp->exitCap = PromiseCap::create(ctx);

    ScopedValue stdoutStream(ctx, createNativeReadableStream(ctx, NativeStreamSource{}, &gp->stdoutCtrl));
    ScopedValue stderrStream(ctx, createNativeReadableStream(ctx, NativeStreamSource{}, &gp->stderrCtrl));
    JSValue exitP = gp->exitCap->promise.dup();

    active.emplace(procId, gp);

    auto ioEntry = std::make_unique<ChildIoEntry>();
    ioEntry->id = procId;
    ioEntry->pid = pid;
    ioEntry->stdoutFd = std::move(parentOut);
    ioEntry->stderrFd = std::move(parentErr);
    {
      std::lock_guard<std::mutex> lock(ioMutex);
      pendingAdds.push_back(std::move(ioEntry));
    }
    wakeIo();

    ScopedValue proto(ctx, JS_GetClassProto(ctx, g_procClassId));
    JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_procClassId);
    auto box = std::make_unique<ProcObjBox>();
    box->proc = std::move(gp);
    box->stdoutObj = stdoutStream.release();
    box->stderrObj = stderrStream.release();
    box->exitPromise = exitP;
    JS_SetOpaque(obj, box.release());
    return obj;
  }

  void handleEvent(JSContext* ctx, ProcessEvent ev) {
    auto it = active.find(ev.procId);
    if (it == active.end()) return;
    auto gp = it->second;

    switch (ev.kind) {
      case ProcessEventKind::StdoutChunk:
        if (!ev.bytes.empty()) gp->stdoutCtrl.enqueueBytes(ctx, ev.bytes.data(), ev.bytes.size());
        break;
      case ProcessEventKind::StdoutEnd:
        gp->stdoutCtrl.close(ctx);
        break;
      case ProcessEventKind::StderrChunk:
        if (!ev.bytes.empty()) gp->stderrCtrl.enqueueBytes(ctx, ev.bytes.data(), ev.bytes.size());
        break;
      case ProcessEventKind::StderrEnd:
        gp->stderrCtrl.close(ctx);
        break;
      case ProcessEventKind::Exit: {
        gp->exited = true;
        gp->stdinFd.reset();
        if (gp->exitCap) {
          auto cap = std::move(*gp->exitCap);
          gp->exitCap.reset();
          ScopedValue res(ctx, JS_NewObject(ctx));
          JS_SetPropertyStr(ctx, res.get(), "code",
                            ev.exitCode ? JS_NewInt32(ctx, *ev.exitCode) : JS_NULL);
          JS_SetPropertyStr(ctx, res.get(), "signal",
                            ev.exitSignal ? JS_NewString(ctx, ev.exitSignal->c_str()) : JS_NULL);
          settlePromise(ctx, cap.resolve, res.release());
        }
        break;
      }
    }

    if (gp->exited && gp->stdoutCtrl.isClosedOrErrored() && gp->stderrCtrl.isClosedOrErrored()) {
      active.erase(it);
    }
  }

  static void hostBoxFinalizer(JSRuntime*, JSValue val) {
    auto* raw = static_cast<HostBox*>(JS_GetOpaque(val, g_procHostBoxClassId));
    std::unique_ptr<HostBox> owned(raw);
  }

  static void procFinalizer(JSRuntime* rt, JSValue val) {
    auto* raw = static_cast<ProcObjBox*>(JS_GetOpaque(val, g_procClassId));
    std::unique_ptr<ProcObjBox> owned(raw);
    if (owned) {
      JS_FreeValueRT(rt, owned->stdoutObj);
      JS_FreeValueRT(rt, owned->stderrObj);
      JS_FreeValueRT(rt, owned->exitPromise);
    }
  }

  static void procGcMark(JSRuntime* rt, JSValueConst val, JS_MarkFunc* markFunc) {
    if (auto* box = static_cast<ProcObjBox*>(JS_GetOpaque(val, g_procClassId))) {
      JS_MarkValue(rt, box->stdoutObj, markFunc);
      JS_MarkValue(rt, box->stderrObj, markFunc);
      JS_MarkValue(rt, box->exitPromise, markFunc);
    }
  }

  static JSValue jsSpawn(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                         int, JSValueConst* data) {
    auto* box = static_cast<HostBox*>(JS_GetOpaque(data[0], g_procHostBoxClassId));
    if (!box || !box->impl) return JS_ThrowInternalError(ctx, "ProcessHost unavailable");
    return box->impl->spawnFromJs(ctx, argc, argv);
  }

  static JSValue jsIsAllowedExecutable(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                                       int, JSValueConst* data) {
    auto* box = static_cast<HostBox*>(JS_GetOpaque(data[0], g_procHostBoxClassId));
    if (!box || !box->impl || argc < 1) return JS_FALSE;
    return JS_NewBool(ctx, box->impl->isAllowedAndExecutableOnDisk(jsToString(ctx, argv[0])));
  }

  static JSValue procGetPid(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    return box ? JS_NewInt32(ctx, static_cast<int32_t>(box->proc->pid)) : JS_EXCEPTION;
  }
  static JSValue procGetStdout(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    return box ? JS_DupValue(ctx, box->stdoutObj) : JS_EXCEPTION;
  }
  static JSValue procGetStderr(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    return box ? JS_DupValue(ctx, box->stderrObj) : JS_EXCEPTION;
  }
  static JSValue procGetExit(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    return box ? JS_DupValue(ctx, box->exitPromise) : JS_EXCEPTION;
  }

  static JSValue procWrite(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    if (!box || argc < 1) return JS_FALSE;
    if (!box->proc->stdinFd.valid() || box->proc->exited) return JS_FALSE;

    std::vector<uint8_t> bytes;
    if (JS_IsString(argv[0])) {
      std::string s = jsToString(ctx, argv[0]);
      bytes.assign(reinterpret_cast<const uint8_t*>(s.data()),
                   reinterpret_cast<const uint8_t*>(s.data()) + s.size());
    } else if (!extractBytes(ctx, argv[0], bytes)) {
      return JS_ThrowTypeError(ctx, "write() expects string or Uint8Array");
    }

    size_t written = 0;
    while (written < bytes.size()) {
      ssize_t n = ::write(box->proc->stdinFd.get(), bytes.data() + written, bytes.size() - written);
      if (n > 0) {
        written += static_cast<size_t>(n);
      } else if (errno == EINTR) {
        continue;
      } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
        pollfd pfd{box->proc->stdinFd.get(), POLLOUT, 0};
        ::poll(&pfd, 1, 50);
      } else {
        return JS_FALSE;
      }
    }
    return JS_TRUE;
  }

  static JSValue procEnd(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    if (!box) return JS_EXCEPTION;
    box->proc->stdinFd.reset();
    return JS_UNDEFINED;
  }

  static JSValue procKill(JSContext* ctx, JSValueConst self, int argc, JSValueConst* argv) {
    auto* box = static_cast<ProcObjBox*>(JS_GetOpaque2(ctx, self, g_procClassId));
    if (!box) return JS_EXCEPTION;
    if (box->proc->exited || box->proc->pid <= 0) return JS_FALSE;
    std::string sigName = argc >= 1 && !JS_IsUndefined(argv[0]) ? jsToString(ctx, argv[0]) : "SIGTERM";
    int sig = signalNumFromName(sigName);
    return JS_NewBool(ctx, ::kill(box->proc->pid, sig) == 0);
  }
};

ProcessHost::ProcessHost(HostProcessConfig config, EventCallback onEvent)
    : impl_(std::make_unique<Impl>(std::move(config), std::move(onEvent))) {}

ProcessHost::~ProcessHost() { shutdown(); }

void ProcessHost::install(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_procClassId == 0) JS_NewClassID(rt, &g_procClassId);
  if (g_procHostBoxClassId == 0) JS_NewClassID(rt, &g_procHostBoxClassId);
  if (g_lineIterClassId == 0) JS_NewClassID(rt, &g_lineIterClassId);
  if (g_lineStepClassId == 0) JS_NewClassID(rt, &g_lineStepClassId);

  JSClassDef pDef{};
  pDef.class_name = "HostProcess";
  pDef.finalizer = &Impl::procFinalizer;
  pDef.gc_mark = &Impl::procGcMark;
  JS_NewClass(rt, g_procClassId, &pDef);

  JSClassDef hbDef{};
  hbDef.class_name = "ProcessHostBox";
  hbDef.finalizer = &Impl::hostBoxFinalizer;
  JS_NewClass(rt, g_procHostBoxClassId, &hbDef);

  JSClassDef liDef{};
  liDef.class_name = "LineAsyncIterator";
  liDef.finalizer = lineIterFinalizer;
  liDef.gc_mark = lineIterGcMark;
  JS_NewClass(rt, g_lineIterClassId, &liDef);

  JSClassDef lsDef{};
  lsDef.class_name = "LineIterStep";
  lsDef.finalizer = lineStepFinalizer;
  JS_NewClass(rt, g_lineStepClassId, &lsDef);

  // HostProcess prototype
  ScopedValue pProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, pProto.get(), "pid", &Impl::procGetPid);
  defineGetter(ctx, pProto.get(), "stdout", &Impl::procGetStdout);
  defineGetter(ctx, pProto.get(), "stderr", &Impl::procGetStderr);
  defineGetter(ctx, pProto.get(), "exit", &Impl::procGetExit);
  JS_SetPropertyStr(ctx, pProto.get(), "write", JS_NewCFunction(ctx, &Impl::procWrite, "write", 1));
  JS_SetPropertyStr(ctx, pProto.get(), "end", JS_NewCFunction(ctx, &Impl::procEnd, "end", 0));
  JS_SetPropertyStr(ctx, pProto.get(), "kill", JS_NewCFunction(ctx, &Impl::procKill, "kill", 1));
  JS_SetClassProto(ctx, g_procClassId, pProto.release());

  // LineAsyncIterator prototype
  ScopedValue liProto(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, liProto.get(), "next", JS_NewCFunction(ctx, lineIterNext, "next", 0));
  JS_SetPropertyStr(ctx, liProto.get(), "return", JS_NewCFunction(ctx, lineIterReturn, "return", 0));
  JSAtom asyncIterAtom = symbolAtom(ctx, "asyncIterator");
  JS_SetProperty(ctx, liProto.get(), asyncIterAtom,
                 JS_NewCFunction(ctx, lineIterSelf, "[Symbol.asyncIterator]", 0));
  JS_FreeAtom(ctx, asyncIterAtom);
  JS_SetClassProto(ctx, g_lineIterClassId, liProto.release());

  // globalThis.__hostProcess
  ScopedValue boxObj(ctx, JS_NewObjectClass(ctx, g_procHostBoxClassId));
  auto box = std::make_unique<Impl::HostBox>();
  box->impl = impl_.get();
  JS_SetOpaque(boxObj.get(), box.release());
  JSValue boxVal = boxObj.get();

  ScopedValue hp(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, hp.get(), "spawn",
                    JS_NewCFunctionData(ctx, &Impl::jsSpawn, 3, 0, 1, &boxVal));
  JS_SetPropertyStr(ctx, hp.get(), "isAllowedExecutable",
                    JS_NewCFunctionData(ctx, &Impl::jsIsAllowedExecutable, 1, 0, 1, &boxVal));
  JS_SetPropertyStr(ctx, hp.get(), "readLines",
                    JS_NewCFunction(ctx, jsReadLines, "readLines", 1));
  JS_SetPropertyStr(ctx, hp.get(), "freeLoopbackPort",
                    JS_NewCFunction(ctx, jsFreeLoopbackPort, "freeLoopbackPort", 0));

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JS_SetPropertyStr(ctx, global.get(), "__hostProcess", hp.release());
}

void ProcessHost::handleEvent(JSContext* ctx, ProcessEvent ev) {
  impl_->handleEvent(ctx, std::move(ev));
}

bool ProcessHost::hasActiveProcesses() const {
  return !impl_->active.empty();
}

void ProcessHost::shutdown() {
  if (impl_) impl_->stopAndJoin();
}

void ProcessHost::clearAll(JSRuntime*) {
  impl_->active.clear();
}

}  // namespace exp_qjs
