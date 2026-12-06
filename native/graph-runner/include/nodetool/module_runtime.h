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

// A set of project folders that the embedder can replace while a module runs
// (docs/plans/native-apps/daemon.md, D13). The `files` and `folders`
// capabilities read it at every operation, so a replaced set takes effect at
// the next one. The guest has no host function that changes it.
//
// Thread-safe: mutex_ guards folders_ and generation_. The list behind a
// snapshot is immutable, so a reader keeps it without the mutex.
class FolderRoots {
public:
  // Shared: the set and every snapshot hold the same immutable list.
  using List = std::shared_ptr<const std::vector<std::filesystem::path>>;
  struct Snapshot {
    List folders;
    std::uint64_t generation = 0;
  };

  FolderRoots() : folders_(std::make_shared<const std::vector<std::filesystem::path>>()) {}
  explicit FolderRoots(std::vector<std::filesystem::path> folders)
      : folders_(std::make_shared<const std::vector<std::filesystem::path>>(std::move(folders))) {}
  FolderRoots(const FolderRoots&) = delete;
  FolderRoots& operator=(const FolderRoots&) = delete;
  ~FolderRoots() = default;

  // Swaps the list and raises the generation. Returns the new generation.
  std::uint64_t replace(std::vector<std::filesystem::path> folders) {
    auto next = std::make_shared<const std::vector<std::filesystem::path>>(std::move(folders));
    std::lock_guard lock(mutex_);
    folders_ = std::move(next);
    return ++generation_;
  }
  // The current list and its generation. `folders` is never null.
  Snapshot snapshot() const {
    std::lock_guard lock(mutex_);
    return {folders_, generation_};
  }
  std::uint64_t generation() const {
    std::lock_guard lock(mutex_);
    return generation_;
  }

private:
  mutable std::mutex mutex_;
  List folders_;
  std::uint64_t generation_ = 0;
};

// Built by the embedder from the manifest's needs. A need without a grant
// fails the load. Only granted APIs are installed.
struct ModuleGrants {
  std::optional<SqliteGrant> db;
  // The project folders a folders need may reach. Writable for a folders
  // write need, with the database's directory for the folder lock files.
  std::vector<std::filesystem::path> folders;
  // Optional folders beside `folders` that the embedder replaces while the
  // module runs (D13). Granted as `folders` are: writable for a folders write
  // need. When set, `__host.grants.folderSource` is "rows" and the C++
  // confinement of the capabilities is the one folder check. Shared: the
  // embedder replaces the set, the capabilities read it.
  std::shared_ptr<FolderRoots> dynamicFolders;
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

// One failure of the work a call left for after its reply, as the guest
// reported it through `__host.report` (D12).
struct ModuleReport {
  std::string step;
  std::string documentId;
  std::string message;
  bool operator==(const ModuleReport&) const = default;
};

// The end of the work after a call's reply. `settled` is false when that work
// stopped or could make no more progress. `reports` holds every report of the
// call, in order, those made before its end included.
struct ModuleSettled {
  bool settled = true;
  std::vector<ModuleReport> reports;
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
  using SettledSink = std::function<void(ModuleSettled settled)>;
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
  // `onSettled` runs once for a call that started, after `onEnd`: at once for
  // a call with no work after its reply, otherwise when the guest settles that
  // work or pump() finds that it cannot settle. The runtime's destructor
  // drops a pending `onSettled` without a call.
  ModuleCallId start(std::string_view procedure, const ModuleCaller& caller, std::string payload,
                     ItemSink onItem, EndSink onEnd, SettledSink onSettled = {});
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
