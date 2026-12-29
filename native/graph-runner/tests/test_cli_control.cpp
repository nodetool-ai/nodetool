// Tests for nodetool-graph-runner CLI F1 hooks:
//   - --check-only / `can-run` JSON eligibility reporting
//   - --control-stdin `update_node_properties` live property updates
//   - --control-stdin `cancel` command
//   - --control-stdin + --exit-on-stdin-close EOF cancellation
#include <nlohmann/json.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

#if !defined(_WIN32)
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace {

using Json = nlohmann::json;
namespace fs = std::filesystem;

int gChecks = 0;
int gFailures = 0;

#define CHECK(cond)                                                          \
  do {                                                                       \
    ++gChecks;                                                               \
    if (!(cond)) {                                                           \
      ++gFailures;                                                           \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__,  \
                   #cond);                                                   \
    }                                                                        \
  } while (0)

#ifndef _WIN32
struct TempDir {
  fs::path path;
  TempDir() {
    static int counter = 0;
    path = fs::temp_directory_path() /
           ("gr-cli-control-" + std::to_string(::getpid()) + "-" + std::to_string(counter++));
    fs::remove_all(path);
    fs::create_directories(path);
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
};

struct ChildProcess {
  pid_t pid = -1;
  int stdinFd = -1;
  int stdoutFd = -1;

  ChildProcess() = default;
  ~ChildProcess() { closeAll(); }
  ChildProcess(const ChildProcess&) = delete;
  ChildProcess& operator=(const ChildProcess&) = delete;

  void closeStdin() {
    if (stdinFd >= 0) {
      (void)::close(stdinFd);
      stdinFd = -1;
    }
  }
  void closeStdout() {
    if (stdoutFd >= 0) {
      (void)::close(stdoutFd);
      stdoutFd = -1;
    }
  }
  int waitExit(int timeoutMs = 15000) {
    if (pid <= 0) return -1;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    int status = 0;
    for (;;) {
      const pid_t r = ::waitpid(pid, &status, WNOHANG);
      if (r == pid) {
        pid = -1;
        return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
      }
      if (r < 0) {
        pid = -1;
        return -1;
      }
      if (std::chrono::steady_clock::now() >= deadline) {
        (void)::kill(pid, SIGKILL);
        (void)::waitpid(pid, &status, 0);
        pid = -1;
        return -1;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  }
  void closeAll() {
    closeStdin();
    closeStdout();
    if (pid > 0) {
      (void)::kill(pid, SIGKILL);
      int status = 0;
      (void)::waitpid(pid, &status, 0);
      pid = -1;
    }
  }
};

bool spawnCli(const std::vector<std::string>& args, ChildProcess& out) {
  int inPipe[2] = {-1, -1};
  int outPipe[2] = {-1, -1};
  if (::pipe(inPipe) != 0) return false;
  if (::pipe(outPipe) != 0) {
    (void)::close(inPipe[0]);
    (void)::close(inPipe[1]);
    return false;
  }
  const pid_t pid = ::fork();
  if (pid < 0) {
    (void)::close(inPipe[0]);
    (void)::close(inPipe[1]);
    (void)::close(outPipe[0]);
    (void)::close(outPipe[1]);
    return false;
  }
  if (pid == 0) {
    (void)::dup2(inPipe[0], STDIN_FILENO);
    (void)::dup2(outPipe[1], STDOUT_FILENO);
    (void)::close(inPipe[0]);
    (void)::close(inPipe[1]);
    (void)::close(outPipe[0]);
    (void)::close(outPipe[1]);
    std::vector<char*> argv;
    argv.reserve(args.size() + 1);
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);
    ::execv(args[0].c_str(), argv.data());
    ::_exit(127);
  }
  (void)::close(inPipe[0]);
  (void)::close(outPipe[1]);
  out.pid = pid;
  out.stdinFd = inPipe[1];
  out.stdoutFd = outPipe[0];
  return true;
}

bool readLineWithTimeout(int fd, std::string& buffer, std::string& line, int timeoutMs) {
  auto takeLine = [&]() -> bool {
    const size_t nl = buffer.find('\n');
    if (nl == std::string::npos) return false;
    line = buffer.substr(0, nl);
    buffer.erase(0, nl + 1);
    return true;
  };
  if (takeLine()) return true;
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  char chunk[4096];
  for (;;) {
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) return false;
    const int rem = static_cast<int>(
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count());
    struct pollfd pfd {
      fd, POLLIN, 0
    };
    const int pr = ::poll(&pfd, 1, std::max(1, rem));
    if (pr < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (pr == 0) return false;
    const ssize_t n = ::read(fd, chunk, sizeof(chunk));
    if (n > 0) {
      buffer.append(chunk, static_cast<size_t>(n));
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
}

bool writeAll(int fd, const std::string& data) {
  size_t off = 0;
  while (off < data.size()) {
    const ssize_t n = ::write(fd, data.data() + off, data.size() - off);
    if (n > 0) {
      off += static_cast<size_t>(n);
      continue;
    }
    if (n < 0 && errno == EINTR) continue;
    return false;
  }
  return true;
}

// Minimal self-contained guest bundle with:
//   - test.LiveFactor: streaming node emitting its live `factor` property until
//     `factor === 42`, then completing.
//   - test.WaitCancel: async node waiting on a 60s timer until cancelled.
//   - test.Unsupported: declared in types() with `requires` so canRun rejects it.
const char* kTestGuestBundle = R"JS(
const instances = new Map();
let nextId = 1;

const TYPES = {
  "test.LiveFactor": {
    nodeType: "test.LiveFactor",
    propertyTypes: { factor: "int" },
    outputs: { output: "int" },
    supportsDynamicInputs: false,
    descriptorDefaults: {
      name: "LiveFactor",
      is_streaming_input: true,
      is_streaming_output: true,
      is_controlled: false,
      is_join_node: false,
      is_trigger: false,
      retry_safe: false,
      input_mode: "streaming",
      output_correlation: { output: { kind: "iteration", source: "__execution__", group: "stream" } }
    }
  },
  "test.OneShotFactor": {
    nodeType: "test.OneShotFactor",
    propertyTypes: { factor: "int" },
    outputs: { output: "int" },
    supportsDynamicInputs: false,
    descriptorDefaults: {
      name: "OneShotFactor",
      is_streaming_input: false,
      is_streaming_output: false,
      is_controlled: false,
      is_join_node: false,
      is_trigger: false,
      retry_safe: false,
      input_mode: "buffered",
      output_correlation: {}
    }
  },
  "test.WaitCancel": {
    nodeType: "test.WaitCancel",
    propertyTypes: {},
    outputs: { output: "int" },
    supportsDynamicInputs: false,
    descriptorDefaults: {
      name: "WaitCancel",
      is_streaming_input: false,
      is_streaming_output: false,
      is_controlled: false,
      is_join_node: false,
      is_trigger: false,
      retry_safe: false,
      input_mode: "buffered",
      output_correlation: {}
    }
  },
  "test.Unsupported": {
    nodeType: "test.Unsupported",
    propertyTypes: {},
    outputs: { output: "int" },
    supportsDynamicInputs: false,
    descriptorDefaults: {
      name: "Unsupported",
      is_streaming_input: false,
      is_streaming_output: false,
      is_controlled: false,
      is_join_node: false,
      is_trigger: false,
      retry_safe: false,
      input_mode: "buffered",
      output_correlation: {}
    }
  }
};

function sleep(ms) {
  return new Promise((resolve) => __host.timers.set(resolve, ms, false));
}

globalThis.__nodetool = {
  begin() {},
  async types() { return JSON.stringify(TYPES); },
  describe(nodeJson) {
    const n = JSON.parse(nodeJson);
    if (n.type === "test.Unsupported") {
      return JSON.stringify({
        requires: [{ spec: "node:fs", name: "watch", reason: "server-only", note: "host watcher" }],
        is_streaming_input: false,
        is_streaming_output: false,
        has_run: false
      });
    }
    if (n.type === "test.LiveFactor") {
      return JSON.stringify({
        is_streaming_input: true,
        is_streaming_output: true,
        input_mode: "streaming",
        output_correlation: { output: { kind: "iteration", source: "__execution__", group: "stream" } },
        has_run: true
      });
    }
    if (n.type === "test.OneShotFactor") {
      return JSON.stringify({
        is_streaming_input: false,
        is_streaming_output: false,
        input_mode: "buffered",
        output_correlation: {},
        has_run: false
      });
    }
    if (n.type === "test.WaitCancel") {
      return JSON.stringify({
        is_streaming_input: false,
        is_streaming_output: false,
        input_mode: "buffered",
        output_correlation: {},
        has_run: false
      });
    }
    return "null";
  },
  validate() { return "[]"; },
  create(nodeJson) {
    const n = JSON.parse(nodeJson);
    const id = nextId++;
    instances.set(id, { type: n.type, props: { ...(n.properties || {}) } });
    return id;
  },
  release(id) { instances.delete(id); },
  apply(id, propsJson) {
    const inst = instances.get(id);
    if (!inst) return false;
    Object.assign(inst.props, JSON.parse(propsJson));
    return true;
  },
  call(id, method) {
    const inst = instances.get(id);
    if (!inst) return Promise.resolve(JSON.stringify({ ok: false, error: "missing instance" }));
    if (method === "initialize" || method === "finalize") {
      return Promise.resolve(JSON.stringify({ ok: true, value: null }));
    }
    if (method === "process" && inst.type === "test.WaitCancel") {
      return new Promise((resolve) => {
        const timer = __host.timers.set(() => resolve(JSON.stringify({ ok: true, value: { output: 1 } })), 60000, false);
        const signal = globalThis.__hostAbort?.signal?.();
        signal?.addEventListener?.("abort", () => {
          __host.timers.clear(timer);
          resolve(JSON.stringify({ ok: true, value: { output: 0 } }));
        });
      });
    }
    return Promise.resolve(JSON.stringify({ ok: true, value: { output: inst.props.factor ?? 0 } }));
  },
  run(id, ioId) {
    const inst = instances.get(id);
    return (async () => {
      try {
        for (let step = 0; step < 300; step++) {
          const val = inst.props.factor ?? 1;
          await __host.emit(ioId, "output", JSON.stringify(val));
          if (val === 42) break;
          await sleep(15);
        }
        return JSON.stringify({ ok: true, value: {} });
      } catch (err) {
        return JSON.stringify({ ok: false, error: String(err) });
      }
    })();
  }
};
)JS";

void writeTextFile(const fs::path& p, const std::string& content) {
  std::ofstream out(p, std::ios::binary | std::ios::trunc);
  out << content;
}

void testCheckOnlyAndCanRun(const std::string& cliPath, const TempDir& dir, const fs::path& bundle) {
  const fs::path okGraph = dir.path / "ok.json";
  writeTextFile(okGraph, Json{
      {"nodes", {{{"id", "n"}, {"type", "test.WaitCancel"}, {"properties", Json::object()}},
                 {{"id", "out"}, {"type", "nodetool.output.Output"}, {"properties", {{"name", "o"}}}}}},
      {"edges", {{{"id", "e1"}, {"source", "n"}, {"sourceHandle", "output"}, {"target", "out"}, {"targetHandle", "value"}}}}
  }.dump());

  const fs::path badGraph = dir.path / "bad.json";
  writeTextFile(badGraph, Json{
      {"nodes", {{{"id", "n"}, {"type", "test.Unsupported"}, {"properties", Json::object()}}}},
      {"edges", Json::array()}
  }.dump());

  const fs::path pyGraph = dir.path / "py.json";
  writeTextFile(pyGraph, Json{
      {"nodes", {{{"id", "p"}, {"type", "huggingface.image.Flux"}, {"properties", Json::object()}}}},
      {"edges", Json::array()}
  }.dump());

  auto runCheck = [&](const std::vector<std::string>& args) -> std::pair<int, Json> {
    ChildProcess proc;
    CHECK(spawnCli(args, proc));
    proc.closeStdin();
    std::string buf, line;
    CHECK(readLineWithTimeout(proc.stdoutFd, buf, line, 15000));
    const int rc = proc.waitExit(15000);
    return {rc, Json::parse(line, nullptr, false)};
  };

  // 1. run --check-only on supported graph -> exit 0, can_run: true
  {
    const auto [rc, res] = runCheck({
        cliPath, "run", "--check-only", "--no-daemon", "--no-gpu", "--no-media",
        "--bundle", bundle.string(), "--graph", okGraph.string()
    });
    CHECK(rc == 0);
    CHECK(res.is_object() && res.value("can_run", false) == true && res.value("reason", std::string("x")).empty());
  }

  // 2. can-run subcommand on unsupported graph -> exit 0, can_run: false + reason
  {
    const auto [rc, res] = runCheck({
        cliPath, "can-run", "--no-daemon", "--no-gpu", "--no-media",
        "--bundle", bundle.string(), "--graph", badGraph.string()
    });
    CHECK(rc == 0);
    CHECK(res.is_object() && res.value("can_run", true) == false &&
          res.value("reason", std::string()).find("test.Unsupported") != std::string::npos);
  }

  // 3. Python node eligibility: allowed when python bridge installed (default), rejected with --fake-providers
  {
    const auto [rc, res] = runCheck({
        cliPath, "can-run", "--no-daemon", "--no-gpu", "--no-media",
        "--bundle", bundle.string(), "--graph", pyGraph.string()
    });
    CHECK(rc == 0);
    CHECK(res.is_object() && res.value("can_run", false) == true);
  }
  {
    const auto [rc, res] = runCheck({
        cliPath, "can-run", "--no-daemon", "--no-gpu", "--no-media", "--fake-providers",
        "--bundle", bundle.string(), "--graph", pyGraph.string()
    });
    CHECK(rc == 0);
    CHECK(res.is_object() && res.value("can_run", true) == false &&
          res.value("reason", std::string()).find("huggingface.image.Flux") != std::string::npos);
  }

  // ASTRA-F-CPP-1: an admitted Python node whose type is not discovered by the
  // worker MUST fail execution instead of being silently omitted by normalizeGraph.
  {
    ChildProcess proc;
    CHECK(spawnCli({
        cliPath, "run", "--no-daemon", "--no-gpu", "--no-media",
        "--bundle", bundle.string(), "--graph", pyGraph.string()
    }, proc));
    proc.closeStdin();
    std::string buf, line;
    bool sawFailed = false;
    std::string failErr;
    while (readLineWithTimeout(proc.stdoutFd, buf, line, 15000)) {
      const Json msg = Json::parse(line, nullptr, false);
      if (!msg.is_object()) continue;
      if (msg.value("type", std::string()) == "job_update" &&
          msg.value("status", std::string()) == "failed") {
        sawFailed = true;
        failErr = msg.value("error", std::string());
        break;
      }
    }
    const int rc = proc.waitExit(15000);
    CHECK(sawFailed);
    CHECK(failErr.find("huggingface.image.Flux") != std::string::npos);
    CHECK(rc == 1);
  }
}

// ASTRA-F-CPP-4: update_node_properties sent immediately after launch (before
// bundle load and before job activation) must be buffered and applied to even a
// fast one-shot node.
void testStartupPropertyUpdateBeforeActivation(const std::string& cliPath, const TempDir& dir, const fs::path& bundle) {
  const fs::path graphFile = dir.path / "oneshot.json";
  writeTextFile(graphFile, Json{
      {"nodes", {{{"id", "n1"}, {"type", "test.OneShotFactor"}, {"properties", {{"factor", 3}}}},
                 {{"id", "out"}, {"type", "nodetool.output.Output"}, {"properties", {{"name", "val"}}}}}},
      {"edges", {{{"id", "e1"}, {"source", "n1"}, {"sourceHandle", "output"}, {"target", "out"}, {"targetHandle", "value"}}}}
  }.dump());

  ChildProcess proc;
  CHECK(spawnCli({
      cliPath, "run", "--control-stdin", "--no-daemon", "--no-gpu", "--no-media",
      "--bundle", bundle.string(), "--graph", graphFile.string()
  }, proc));
  // Send the update immediately after fork/exec, before waiting for any stdout.
  CHECK(writeAll(proc.stdinFd, "{\"type\":\"update_node_properties\",\"node_id\":\"n1\",\"properties\":{\"factor\":42}}\n"));
  proc.closeStdin();

  std::string buf, line;
  bool saw42 = false;
  bool sawCompleted = false;
  while (readLineWithTimeout(proc.stdoutFd, buf, line, 15000)) {
    const Json msg = Json::parse(line, nullptr, false);
    if (!msg.is_object()) continue;
    if (msg.value("type", std::string()) == "output_update" && msg.value("node_id", std::string()) == "out") {
      if (msg.contains("value") && msg["value"] == 42) saw42 = true;
    }
    if (msg.value("type", std::string()) == "job_update" && msg.value("status", std::string()) == "completed") {
      sawCompleted = true;
      break;
    }
  }
  const int rc = proc.waitExit(15000);
  CHECK(saw42);
  CHECK(sawCompleted);
  CHECK(rc == 0);
}

void testControlStdinUpdateNodeProperties(const std::string& cliPath, const TempDir& dir, const fs::path& bundle) {
  const fs::path graphFile = dir.path / "live.json";
  writeTextFile(graphFile, Json{
      {"nodes", {{{"id", "ctrl"}, {"type", "test.LiveFactor"}, {"properties", {{"factor", 1}}}},
                 {{"id", "out"}, {"type", "nodetool.output.Output"}, {"properties", {{"name", "factor"}}}}}},
      {"edges", {{{"id", "e1"}, {"source", "ctrl"}, {"sourceHandle", "output"}, {"target", "out"}, {"targetHandle", "value"}}}}
  }.dump());

  ChildProcess proc;
  CHECK(spawnCli({
      cliPath, "run", "--control-stdin", "--no-daemon", "--no-gpu", "--no-media",
      "--bundle", bundle.string(), "--graph", graphFile.string()
  }, proc));

  std::string buf, line;
  bool sentUpdate = false;
  bool sawUpdatedValue = false;
  bool sawCompleted = false;
  while (readLineWithTimeout(proc.stdoutFd, buf, line, 15000)) {
    const Json msg = Json::parse(line, nullptr, false);
    if (!msg.is_object()) continue;
    if (msg.value("type", std::string()) == "output_update" && msg.value("node_id", std::string()) == "out") {
      if (!sentUpdate) {
        sentUpdate = true;
        // Also send a malformed line first to verify it's ignored gracefully.
        CHECK(writeAll(proc.stdinFd, "not-json\n{\"type\":\"update_node_properties\",\"node_id\":\"ctrl\",\"properties\":{\"factor\":42}}\n"));
      }
      if (msg.contains("value") && msg["value"] == 42) {
        sawUpdatedValue = true;
      }
    }
    if (msg.value("type", std::string()) == "job_update" && msg.value("status", std::string()) == "completed") {
      sawCompleted = true;
      break;
    }
  }
  proc.closeStdin();
  const int rc = proc.waitExit(15000);
  CHECK(sentUpdate);
  CHECK(sawUpdatedValue);
  CHECK(sawCompleted);
  CHECK(rc == 0);
}

void testControlStdinCancelCommand(const std::string& cliPath, const TempDir& dir, const fs::path& bundle) {
  const fs::path graphFile = dir.path / "cancel.json";
  writeTextFile(graphFile, Json{
      {"nodes", {{{"id", "w"}, {"type", "test.WaitCancel"}, {"properties", Json::object()}}}},
      {"edges", Json::array()}
  }.dump());

  ChildProcess proc;
  CHECK(spawnCli({
      cliPath, "run", "--control-stdin", "--no-daemon", "--no-gpu", "--no-media",
      "--bundle", bundle.string(), "--graph", graphFile.string()
  }, proc));

  std::string buf, line;
  bool sentCancel = false;
  bool sawCancelled = false;
  while (readLineWithTimeout(proc.stdoutFd, buf, line, 15000)) {
    const Json msg = Json::parse(line, nullptr, false);
    if (!msg.is_object()) continue;
    if (!sentCancel && msg.value("type", std::string()) == "node_update" &&
        msg.value("status", std::string()) == "running") {
      sentCancel = true;
      CHECK(writeAll(proc.stdinFd, "{\"type\":\"cancel\"}\n"));
    }
    if (msg.value("type", std::string()) == "job_update" && msg.value("status", std::string()) == "cancelled") {
      sawCancelled = true;
      break;
    }
  }
  const int rc = proc.waitExit(15000);
  CHECK(sentCancel);
  CHECK(sawCancelled);
  CHECK(rc == 1);
}

void testControlStdinExitOnStdinClose(const std::string& cliPath, const TempDir& dir, const fs::path& bundle) {
  const fs::path graphFile = dir.path / "eof.json";
  writeTextFile(graphFile, Json{
      {"nodes", {{{"id", "w"}, {"type", "test.WaitCancel"}, {"properties", Json::object()}}}},
      {"edges", Json::array()}
  }.dump());

  ChildProcess proc;
  CHECK(spawnCli({
      cliPath, "run", "--control-stdin", "--exit-on-stdin-close", "--no-daemon", "--no-gpu", "--no-media",
      "--bundle", bundle.string(), "--graph", graphFile.string()
  }, proc));

  std::string buf, line;
  bool closedStdin = false;
  bool sawCancelled = false;
  while (readLineWithTimeout(proc.stdoutFd, buf, line, 15000)) {
    const Json msg = Json::parse(line, nullptr, false);
    if (!msg.is_object()) continue;
    if (!closedStdin && msg.value("type", std::string()) == "node_update" &&
        msg.value("status", std::string()) == "running") {
      closedStdin = true;
      proc.closeStdin();
    }
    if (msg.value("type", std::string()) == "job_update" && msg.value("status", std::string()) == "cancelled") {
      sawCancelled = true;
      break;
    }
  }
  const int rc = proc.waitExit(15000);
  CHECK(closedStdin);
  CHECK(sawCancelled);
  CHECK(rc == 1);
}
#endif

}  // namespace

int main() {
#ifdef _WIN32
  std::printf("SKIP: test_cli_control requires POSIX subprocess harness\n");
  return 77;
#else
  const std::string cliPath = GR_RUNNER_CLI_PATH;
  TempDir dir;
  const fs::path bundle = dir.path / "guest.js";
  writeTextFile(bundle, kTestGuestBundle);

  testCheckOnlyAndCanRun(cliPath, dir, bundle);
  testStartupPropertyUpdateBeforeActivation(cliPath, dir, bundle);
  testControlStdinUpdateNodeProperties(cliPath, dir, bundle);
  testControlStdinCancelCommand(cliPath, dir, bundle);
  testControlStdinExitOnStdinClose(cliPath, dir, bundle);
  std::printf("%d checks, %d failures\n", gChecks, gFailures);
  return (gChecks > 0 && gFailures == 0) ? 0 : 1;
#endif
}
