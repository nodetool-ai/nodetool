#pragma once

#include <quickjs.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_set>
#include <vector>

namespace exp_qjs {

struct HostProcessConfig {
  // Exact executable paths or basenames allowed for __hostProcess.spawn().
  // Empty set denies all spawns (fail-closed).
  std::unordered_set<std::string> allowedExecutables;
};

enum class ProcessEventKind {
  StdoutChunk,
  StdoutEnd,
  StderrChunk,
  StderrEnd,
  Exit,
};

struct ProcessEvent {
  uint64_t procId = 0;
  ProcessEventKind kind = ProcessEventKind::Exit;
  std::vector<uint8_t> bytes;
  std::optional<int> exitCode;
  std::optional<std::string> exitSignal;
};

// Allowlist-gated C++ subprocess host exposing narrow Option B primitives:
//   __hostProcess.spawn(cmd, args, opts) -> { pid, stdout, stderr, write, end, kill, exit }
//   __hostProcess.readLines(readableStream) -> AsyncIterable<string>
//   __hostProcess.freeLoopbackPort() -> number
//
// Thread affinity:
// - Public methods install/handleEvent/hasActiveProcesses/clearAll run on the
//   QuickJS main thread only.
// - Child stdout/stderr pipe polling and reaping run on one dedicated I/O
//   thread (ioThread_), synchronized via mutex_ and a wakeup pipe.
class ProcessHost {
public:
  using EventCallback = std::function<void(ProcessEvent)>;

  ProcessHost(HostProcessConfig config, EventCallback onEvent);
  ~ProcessHost();

  ProcessHost(const ProcessHost&) = delete;
  ProcessHost& operator=(const ProcessHost&) = delete;

  void install(JSContext* ctx);
  void handleEvent(JSContext* ctx, ProcessEvent ev);
  bool hasActiveProcesses() const;
  void shutdown();
  void clearAll(JSRuntime* rt);

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace exp_qjs
