// The loader of service modules (docs/plans/native-apps/service-modules.md,
// D10): one QuickJS instance of one module bundle, with the APIs its grants
// allow, and the serial scheduler. The header holds no engine or JSON type.
#pragma once

#include "nodetool/sqlite_connections.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace gr {

// The NodeTool database. queryOnly turns on PRAGMA query_only on every
// connection the guest opens, and the guest cannot turn it off.
struct SqliteGrant {
  std::filesystem::path database;
  bool queryOnly = true;
};

// Built by the embedder from the manifest's needs. A need without a grant
// fails the load. Only granted APIs are installed.
struct ModuleGrants {
  std::optional<SqliteGrant> db;
  // The project folders a folders need may reach. Writable for a folders
  // write need, with the database's directory for the folder lock files.
  std::vector<std::filesystem::path> folders;
};

struct ModuleLimits {
  std::size_t heapBytes = std::size_t(256) << 20;
};

struct ModuleProcedure {
  std::string name;
  std::string shape;   // "call" or "stream"
  std::string effect;  // "read" or "write"
  bool operator==(const ModuleProcedure&) const = default;
};

// The SHA-256 of a module's bytecode as lowercase hex: the manifest file's
// bundle.bytecodeSha256, which load() checks.
std::string moduleBytecodeHash(std::span<const std::uint8_t> bytecode);

// The manifest file of a module, without the bundle hash.
struct ModuleManifest {
  std::string name;
  int version = 0;
  int hostApi = 0;
  std::string concurrency;  // "serial" or "concurrent"
  std::string db;           // the db need: "", "read" or "write"
  std::string folders;      // the folders need: "", "read" or "write"
  std::vector<ModuleProcedure> procedures;
  bool operator==(const ModuleManifest&) const = default;
  // Throws std::invalid_argument when the text is not a manifest.
  static ModuleManifest parse(std::string_view json);
};

// The host API version this loader implements.
inline constexpr int kModuleHostApi = 1;

enum class ModuleLoadErrc : std::uint8_t { ManifestMismatch, NeedNotGranted, Unsupported, LoadFailed };

struct ModuleLoadError {
  ModuleLoadErrc code;
  std::string message;
};

struct ModuleCaller {
  std::string userId;
  std::string projectId;
};

// The end of one call. ok: `json` is the value. Otherwise `code` is one of
// the Host's Result codes ("Cancelled", "Invalid", "NotFound", "Internal",
// ...) and `json` is the guest's error object, or empty.
struct ModuleEnd {
  bool ok = false;
  std::string json;
  std::string code;
  std::string message;
};

using ModuleCallId = std::uint64_t;

// Cancellation of one runtime from any thread. It outlives the runtime, so a
// canceller kept by another thread never touches a destroyed runtime.
// Thread-safe: atomics, and mutex_ guards wake_.
class ModuleCancel {
public:
  // Cancels the call if it is open: interrupts its SQLite statements and
  // aborts its signal at the runtime's next pump step.
  void cancel(ModuleCallId id) noexcept;
  // Cancels every call and stops the JavaScript that runs, for shutdown.
  void shutdown() noexcept;
  bool shuttingDown() const noexcept { return shutdown_.load(); }

private:
  friend class ModuleRuntime;
  std::atomic<ModuleCallId> open_{0};
  std::atomic<ModuleCallId> cancelled_{0};
  std::atomic<bool> shutdown_{false};
  SqliteConnections connections_;
  std::mutex mutex_;
  std::function<void()> wake_;
};

// One module instance. Thread affinity: the thread that called load owns it,
// and every method runs there, except cancel(), which is thread-safe. That
// thread needs the stack of runOnModuleStack.
class ModuleRuntime {
public:
  using ItemSink = std::function<void(std::string json)>;
  using EndSink = std::function<void(ModuleEnd end)>;
  using Loaded = std::variant<std::unique_ptr<ModuleRuntime>, ModuleLoadError>;

  // Loads a bundle that compileBundle wrote. `expectedManifest` is the
  // manifest file's text. Fails with ManifestMismatch when the bytecode's
  // hash is not the manifest's bundle.bytecodeSha256 or the bundle's own
  // manifest differs, NeedNotGranted when a need has no grant.
  static Loaded load(const std::vector<std::uint8_t>& bytecode, std::string_view expectedManifest,
                     ModuleGrants grants, ModuleLimits limits = {});
  ~ModuleRuntime();
  ModuleRuntime(const ModuleRuntime&) = delete;
  ModuleRuntime& operator=(const ModuleRuntime&) = delete;

  // Starts a call. Returns 0 while a serial instance has an open call: the
  // embedder queues calls, so this is a refusal and not a queue. `payload`
  // is the JSON input. The sinks run on the owning thread during pump().
  ModuleCallId start(std::string_view procedure, const ModuleCaller& caller, std::string payload,
                     ItemSink onItem, EndSink onEnd);
  // Runs jobs, timers and completions until no call is open or `stop` is
  // requested. A call that can make no more progress ends with Internal.
  // A guest may end a call with work after the reply: onEnd runs at the
  // end, and pump() returns once the guest settles that work. start()
  // refuses until then.
  void pump(std::stop_token stop = {});
  void cancel(ModuleCallId id) noexcept { cancel_->cancel(id); }
  // Shared with the embedder, which cancels from other threads.
  std::shared_ptr<ModuleCancel> canceller() const { return cancel_; }
  void collectIfIdle();
  std::size_t heapBytes() const;
  const ModuleManifest& manifest() const { return manifest_; }

  struct Impl;
  // Only load() can make the key, so only load() constructs a runtime.
  class Key {
    friend class ModuleRuntime;
    Key() = default;
  };
  ModuleRuntime(Key, std::unique_ptr<Impl> impl, ModuleManifest manifest, std::shared_ptr<ModuleCancel> cancel);

private:
  std::unique_ptr<Impl> impl_;
  ModuleManifest manifest_;
  // Shared with the embedder's threads, which keep it after the runtime ends.
  std::shared_ptr<ModuleCancel> cancel_;
};

// Runs `body` on a new thread with the stack the engine needs, and waits.
void runOnModuleStack(const std::function<void()>& body);

}  // namespace gr
