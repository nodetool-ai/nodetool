// The `sqlite` host capability. See sqlite.h for the guest-facing functions.
#include "host/sqlite.h"
#include "host/sqlite_schema_guard_internal.h"

#include <nlohmann/json.hpp>
#include <sqlite-vec.h>
#include <sqlite3.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <mutex>
#include <new>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <csignal>
#include <unistd.h>
#endif

namespace gr::host {
namespace {

namespace fs = std::filesystem;
using Args = const std::vector<js::Value>&;

// --- managed databases --------------------------------------------------------
//
// One process owns a NodeTool database: the holder of the `writer.lock` beside
// it, whose record names the database it serves
// (docs/plans/native-apps/daemon.md, D2 and section 10). No guest opens that
// database, its `-wal`, its `-shm` or its `-journal` while another process is
// the holder, whatever directory grant covers the file. A record without a
// `database` field excludes nothing. The lock itself is not probed, because a
// probe would take it for a moment and a starting owner would lose it. A
// holder is a live process other than this one that the record names. A
// crashed holder leaves its record, and its dead pid excludes nothing.

bool otherLiveProcess(long long pid) {
  if (pid <= 0) return false;
#if defined(_WIN32)
  if (static_cast<DWORD>(pid) == ::GetCurrentProcessId()) return false;
  const HANDLE process = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(pid));
  if (process == nullptr) return ::GetLastError() == ERROR_ACCESS_DENIED;
  DWORD code = 0;
  const bool alive = ::GetExitCodeProcess(process, &code) != 0 && code == STILL_ACTIVE;
  ::CloseHandle(process);
  return alive;
#else
  if (pid == static_cast<long long>(::getpid())) return false;
  return ::kill(static_cast<pid_t>(pid), 0) == 0 || errno == EPERM;
#endif
}

// Parsed holder metadata from `writer.lock`.
// Thread affinity: caller's stack frame only (value type).
struct ManagedHolder {
  long long pid = 0;
  std::string appName;
};

// The other process that serves the file at `path`, when there is one.
// `owner` is HostOptions::sqliteOwnerPid: a holder with that id counts as this
// process, because it started this process to open its database.
std::optional<ManagedHolder> managedBy(const fs::path& path, long long owner) {
  const fs::path dir = path.parent_path();
  std::ifstream in(dir / "writer.lock", std::ios::binary);
  if (!in) return std::nullopt;
  std::string text(4096, '\0');
  in.read(text.data(), static_cast<std::streamsize>(text.size()));
  text.resize(static_cast<std::size_t>(in.gcount()));
  const auto record = nlohmann::json::parse(text, nullptr, false);
  if (!record.is_object()) return std::nullopt;
  const auto database = record.find("database");
  const auto pid = record.find("pid");
  if (database == record.end() || !database->is_string() || database->get<std::string>().empty()) return std::nullopt;
  if (pid == record.end() || !pid->is_number_integer()) return std::nullopt;
  // The record names a file in the lock's folder, never a path.
  const fs::path served = dir / fs::path(database->get<std::string>()).filename();
  const auto same = [&served](const fs::path& candidate) {
    if (candidate == served) return true;
    // Another spelling on a case-insensitive volume, or a hard link.
    std::error_code ec;
    return fs::equivalent(candidate, served, ec) && !ec;
  };
  bool matches = same(path);
  for (const char* suffix : {"-wal", "-shm", "-journal"}) {
    if (matches) break;
    const std::string name = path.filename().string();
    const std::string_view tail(suffix);
    if (name.size() > tail.size() && name.ends_with(tail)) {
      matches = same(dir / name.substr(0, name.size() - tail.size()));
    }
  }
  if (owner > 0 && pid->get<long long>() == owner) return std::nullopt;
  if (!matches || !otherLiveProcess(pid->get<long long>())) return std::nullopt;
  const auto app = record.find("appName");
  return ManagedHolder{pid->get<long long>(), app != record.end() && app->is_string() ? app->get<std::string>() : ""};
}

// --- sandbox VFS ------------------------------------------------------------
//
// Wraps the platform VFS. Every named file must lie inside `root`, which is a
// canonical path, or be unnamed (SQLite's own temporary files). An empty root
// allows no named file. SQLite hands xOpen, xDelete and xAccess the path its
// xFullPathname produced, which on unix has every symbolic link resolved, so a
// link inside the directory that points out of it is refused here.

// Registered per-(root, owner) SQLite VFS instance.
// Thread affinity: immutable after registration; process-lifetime registry
// guarded by mutex in sandboxVfs().
struct SandboxVfs {
  sqlite3_vfs vfs{};
  sqlite3_vfs* base = nullptr;
  std::string root;
  std::string name;
  long long owner = 0;  // HostOptions::sqliteOwnerPid
};

sqlite3_vfs* baseOf(sqlite3_vfs* v) { return static_cast<SandboxVfs*>(v->pAppData)->base; }

std::string normalizePathForMatch(std::string s) {
#if defined(_WIN32)
  std::replace(s.begin(), s.end(), '\\', '/');
  if (s.size() >= 2 && s[1] == ':' && std::isalpha(static_cast<unsigned char>(s[0]))) {
    s[0] = static_cast<char>(std::tolower(static_cast<unsigned char>(s[0])));
  }
#endif
  return s;
}

bool isAbsoluteSqlPath(const char* name) {
  if (name == nullptr || name[0] == '\0') return false;
  if (name[0] == '/') return true;
#if defined(_WIN32)
  if (name[0] == '\\') return true;
  if (std::isalpha(static_cast<unsigned char>(name[0])) && name[1] == ':' && (name[2] == '\\' || name[2] == '/')) return true;
#endif
  return false;
}

bool inside(sqlite3_vfs* v, const char* path) {
  const std::string& rawRoot = static_cast<SandboxVfs*>(v->pAppData)->root;
  if (rawRoot.empty() || path == nullptr) return false;
  const std::string root = normalizePathForMatch(rawRoot);
  const std::string p = normalizePathForMatch(path);
  const std::string prefix = root.back() == '/' ? root : root + "/";
  return p.rfind(prefix, 0) == 0 && p.find("/../") == std::string::npos;
}

int vfsOpen(sqlite3_vfs* v, sqlite3_filename name, sqlite3_file* file, int flags, int* outFlags) {
  if (name != nullptr && !inside(v, name)) {
    file->pMethods = nullptr;
    return SQLITE_PERM;
  }
  // Every named file SQLite opens comes through here: the main database, an
  // ATTACH, the write-ahead log and the journals.
  if (name != nullptr && managedBy(fs::path(name), static_cast<SandboxVfs*>(v->pAppData)->owner)) {
    file->pMethods = nullptr;
    return SQLITE_PERM;
  }
  return baseOf(v)->xOpen(baseOf(v), name, file, flags, outFlags);
}
int vfsDelete(sqlite3_vfs* v, const char* name, int syncDir) {
  if (!inside(v, name)) return SQLITE_PERM;
  return baseOf(v)->xDelete(baseOf(v), name, syncDir);
}
int vfsAccess(sqlite3_vfs* v, const char* name, int flags, int* out) {
  if (!inside(v, name)) {
    *out = 0;
    return SQLITE_OK;
  }
  return baseOf(v)->xAccess(baseOf(v), name, flags, out);
}
// Relative names (ATTACH 'x.db') resolve inside the granted directory, as
// database paths given to open() do, not against the process's directory.
int vfsFullPathname(sqlite3_vfs* v, const char* name, int n, char* out) {
  const std::string& root = static_cast<SandboxVfs*>(v->pAppData)->root;
  if (name != nullptr && !isAbsoluteSqlPath(name) && !root.empty()) {
    const std::string joined = root + "/" + name;
    return baseOf(v)->xFullPathname(baseOf(v), joined.c_str(), n, out);
  }
  return baseOf(v)->xFullPathname(baseOf(v), name, n, out);
}
int vfsRandomness(sqlite3_vfs* v, int n, char* out) {
  return baseOf(v)->xRandomness(baseOf(v), n, out);
}
int vfsSleep(sqlite3_vfs* v, int us) { return baseOf(v)->xSleep(baseOf(v), us); }
int vfsCurrentTime(sqlite3_vfs* v, double* out) {
  return baseOf(v)->xCurrentTime(baseOf(v), out);
}
int vfsGetLastError(sqlite3_vfs* v, int n, char* out) {
  return baseOf(v)->xGetLastError ? baseOf(v)->xGetLastError(baseOf(v), n, out) : 0;
}
int vfsCurrentTimeInt64(sqlite3_vfs* v, sqlite3_int64* out) {
  return baseOf(v)->xCurrentTimeInt64(baseOf(v), out);
}

// One registered VFS per granted directory, kept for the life of the process
// (SQLite holds a pointer to it, and other runners may share it).
const char* sandboxVfs(const std::string& root, long long owner) {
  // native-rules #14: process-wide mutex for the VFS registry
  static std::mutex mutex;
  // native-rules #14: process-wide VFS registry, never destroyed
  static std::map<std::pair<std::string, long long>, std::unique_ptr<SandboxVfs>> registered;
  std::lock_guard<std::mutex> lock(mutex);
  auto it = registered.find({root, owner});
  if (it != registered.end()) return it->second->name.c_str();
  sqlite3_vfs* base = sqlite3_vfs_find(nullptr);
  if (base == nullptr || base->iVersion < 2) throw std::runtime_error("SQLITE_ERROR: no usable SQLite VFS");
  auto s = std::make_unique<SandboxVfs>();
  s->base = base;
  s->root = root;
  s->owner = owner;
  s->name = "nodetool-sandbox-" + std::to_string(registered.size());
  sqlite3_vfs& v = s->vfs;
  v.iVersion = 2;
  v.szOsFile = base->szOsFile;
  v.mxPathname = base->mxPathname;
  v.zName = s->name.c_str();
  v.pAppData = s.get();
  v.xOpen = vfsOpen;
  v.xDelete = vfsDelete;
  v.xAccess = vfsAccess;
  v.xFullPathname = vfsFullPathname;
  v.xRandomness = vfsRandomness;
  v.xSleep = vfsSleep;
  v.xCurrentTime = vfsCurrentTime;
  v.xGetLastError = vfsGetLastError;
  v.xCurrentTimeInt64 = vfsCurrentTimeInt64;
  if (int rc = sqlite3_vfs_register(&v, 0); rc != SQLITE_OK) {
    throw std::runtime_error(std::string("SQLITE_ERROR: cannot register the sandbox VFS: ") + sqlite3_errstr(rc));
  }
  const char* name = s->name.c_str();
  registered.emplace(std::pair{root, owner}, std::move(s));
  return name;
}

// --- result codes ------------------------------------------------------------

// The code names better-sqlite3 gives SqliteError#code.
std::string codeName(int code) {
  static const std::unordered_map<int, const char*> names = {
#define C(x) {x, #x}
      C(SQLITE_OK), C(SQLITE_ERROR), C(SQLITE_INTERNAL), C(SQLITE_PERM), C(SQLITE_ABORT),
      C(SQLITE_BUSY), C(SQLITE_LOCKED), C(SQLITE_NOMEM), C(SQLITE_READONLY),
      C(SQLITE_INTERRUPT), C(SQLITE_IOERR), C(SQLITE_CORRUPT), C(SQLITE_NOTFOUND),
      C(SQLITE_FULL), C(SQLITE_CANTOPEN), C(SQLITE_PROTOCOL), C(SQLITE_EMPTY),
      C(SQLITE_SCHEMA), C(SQLITE_TOOBIG), C(SQLITE_CONSTRAINT), C(SQLITE_MISMATCH),
      C(SQLITE_MISUSE), C(SQLITE_NOLFS), C(SQLITE_AUTH), C(SQLITE_FORMAT), C(SQLITE_RANGE),
      C(SQLITE_NOTADB), C(SQLITE_NOTICE), C(SQLITE_WARNING), C(SQLITE_ROW), C(SQLITE_DONE),
      C(SQLITE_ERROR_MISSING_COLLSEQ), C(SQLITE_ERROR_RETRY), C(SQLITE_ERROR_SNAPSHOT),
      C(SQLITE_IOERR_READ), C(SQLITE_IOERR_SHORT_READ), C(SQLITE_IOERR_WRITE),
      C(SQLITE_IOERR_FSYNC), C(SQLITE_IOERR_DIR_FSYNC), C(SQLITE_IOERR_TRUNCATE),
      C(SQLITE_IOERR_FSTAT), C(SQLITE_IOERR_UNLOCK), C(SQLITE_IOERR_RDLOCK),
      C(SQLITE_IOERR_DELETE), C(SQLITE_IOERR_BLOCKED), C(SQLITE_IOERR_NOMEM),
      C(SQLITE_IOERR_ACCESS), C(SQLITE_IOERR_CHECKRESERVEDLOCK), C(SQLITE_IOERR_LOCK),
      C(SQLITE_IOERR_CLOSE), C(SQLITE_IOERR_DIR_CLOSE), C(SQLITE_IOERR_SHMOPEN),
      C(SQLITE_IOERR_SHMSIZE), C(SQLITE_IOERR_SHMLOCK), C(SQLITE_IOERR_SHMMAP),
      C(SQLITE_IOERR_SEEK), C(SQLITE_IOERR_DELETE_NOENT), C(SQLITE_IOERR_MMAP),
      C(SQLITE_IOERR_GETTEMPPATH), C(SQLITE_IOERR_CONVPATH), C(SQLITE_IOERR_VNODE),
      C(SQLITE_IOERR_AUTH), C(SQLITE_IOERR_BEGIN_ATOMIC), C(SQLITE_IOERR_COMMIT_ATOMIC),
      C(SQLITE_IOERR_ROLLBACK_ATOMIC), C(SQLITE_IOERR_DATA), C(SQLITE_IOERR_CORRUPTFS),
      C(SQLITE_IOERR_IN_PAGE), C(SQLITE_LOCKED_SHAREDCACHE), C(SQLITE_LOCKED_VTAB),
      C(SQLITE_BUSY_RECOVERY), C(SQLITE_BUSY_SNAPSHOT), C(SQLITE_CANTOPEN_NOTEMPDIR),
      C(SQLITE_CANTOPEN_ISDIR), C(SQLITE_CANTOPEN_FULLPATH), C(SQLITE_CANTOPEN_CONVPATH),
      C(SQLITE_CANTOPEN_DIRTYWAL), C(SQLITE_CANTOPEN_SYMLINK), C(SQLITE_CORRUPT_VTAB),
      C(SQLITE_CORRUPT_SEQUENCE), C(SQLITE_CORRUPT_INDEX), C(SQLITE_READONLY_RECOVERY),
      C(SQLITE_READONLY_CANTLOCK), C(SQLITE_READONLY_ROLLBACK), C(SQLITE_READONLY_DBMOVED),
      C(SQLITE_READONLY_CANTINIT), C(SQLITE_READONLY_DIRECTORY), C(SQLITE_ABORT_ROLLBACK),
      C(SQLITE_CONSTRAINT_CHECK), C(SQLITE_CONSTRAINT_COMMITHOOK),
      C(SQLITE_CONSTRAINT_FOREIGNKEY), C(SQLITE_CONSTRAINT_FUNCTION),
      C(SQLITE_CONSTRAINT_NOTNULL), C(SQLITE_CONSTRAINT_PRIMARYKEY),
      C(SQLITE_CONSTRAINT_TRIGGER), C(SQLITE_CONSTRAINT_UNIQUE), C(SQLITE_CONSTRAINT_VTAB),
      C(SQLITE_CONSTRAINT_ROWID), C(SQLITE_CONSTRAINT_PINNED), C(SQLITE_CONSTRAINT_DATATYPE),
      C(SQLITE_NOTICE_RECOVER_WAL), C(SQLITE_NOTICE_RECOVER_ROLLBACK), C(SQLITE_NOTICE_RBU),
      C(SQLITE_WARNING_AUTOINDEX), C(SQLITE_OK_LOAD_PERMANENTLY), C(SQLITE_OK_SYMLINK),
#undef C
  };
  auto it = names.find(code);
  return it != names.end() ? it->second : "UNKNOWN_SQLITE_ERROR_" + std::to_string(code);
}

[[noreturn]] void fail(const std::string& kind, const std::string& message) {
  throw std::runtime_error(kind + ": " + message);
}

[[noreturn]] void dbError(sqlite3* db) {
  fail(codeName(sqlite3_extended_errcode(db)), sqlite3_errmsg(db));
}

// --- state -------------------------------------------------------------------

// RAII closer for a sqlite3 connection handle.
// Thread affinity: the guest worker thread only.
struct SqliteCloser {
  void operator()(sqlite3* handle) const noexcept {
    if (handle != nullptr) sqlite3_close_v2(handle);
  }
};
using UniqueDb = std::unique_ptr<sqlite3, SqliteCloser>;

// RAII finalizer for a sqlite3_stmt prepared statement handle.
// Thread affinity: the guest worker thread only.
struct SqliteStmtFinalizer {
  void operator()(sqlite3_stmt* stmt) const noexcept {
    if (stmt != nullptr) sqlite3_finalize(stmt);
  }
};
using UniqueStmt = std::unique_ptr<sqlite3_stmt, SqliteStmtFinalizer>;

// The busy wait of a connection that another thread may interrupt: SQLite's
// own busy timeout sleeps through sqlite3_interrupt, this one stops.
// Owned by State, destroyed after its connection closes.
// Thread affinity: the guest worker thread only (reads sqlite3_is_interrupted,
// which SQLite synchronizes against cross-thread sqlite3_interrupt).
struct BusyWait {
  sqlite3* db = nullptr;
  int timeoutMs = 0;
  std::chrono::steady_clock::time_point since;
  std::function<void(int)> onBusyWait;
};

int busyWait(void* arg, int count) {
  auto* wait = static_cast<BusyWait*>(arg);
  const auto now = std::chrono::steady_clock::now();
  if (count == 0) wait->since = now;
  if (wait->onBusyWait) wait->onBusyWait(count);
  if (sqlite3_is_interrupted(wait->db)) return 0;
  if (now - wait->since >= std::chrono::milliseconds(wait->timeoutMs)) return 0;
  sqlite3_sleep(count < 10 ? 1 : 5);
  return 1;
}

// Engine-scoped test hook state kept until installSqlite reads it.
// Thread affinity: guest worker thread only.
constexpr const char* kSqliteBusyWaitHookState = "gr.sqliteBusyWaitHook";
struct SqliteBusyWaitHookState final : js::NativePayload {
  explicit SqliteBusyWaitHookState(std::function<void(int)> fn) : onBusyWait(std::move(fn)) {}
  const std::function<void(int)> onBusyWait;
};

// Prepared statement entry owned by State.
// Thread affinity: the guest worker thread only.
struct Statement {
  UniqueStmt handle;
  int db = 0;
  bool reader = false;
  bool active = false;
};

struct State;

// Registered custom SQLite scalar function backed by a JS callback.
// Owned by State::functions; destroyed via SQLite xDestroy when overwritten
// or when its database closes (always before JS_FreeContext).
// When registered with a guest-owned callback key (`callbackKey` non-empty),
// `callback` is empty so native state never retains JS references across calls
// (ASTRA-F-CPP-3).
// Thread affinity: the guest worker thread only.
struct CustomFunction {
  State* state = nullptr;
  js::Engine* engine = nullptr;
  int dbId = 0;
  std::string callbackKey;
  js::Value callback;
  bool safeIntegers = false;
};

// Registered custom SQLite aggregate/window function backed by JS callbacks.
// Owned by State::aggregates; destroyed via SQLite xDestroy when overwritten
// or when its database closes (always before JS_FreeContext).
// When registered with a guest-owned callback key (`callbackKey` non-empty),
// the JS Value fields stay empty so native state never retains JS references
// across calls (ASTRA-F-CPP-3).
// Thread affinity: the guest worker thread only.
struct CustomAggregate {
  State* state = nullptr;
  js::Engine* engine = nullptr;
  int dbId = 0;
  std::string callbackKey;
  js::Value onStep;
  js::Value onFinal;
  js::Value onValue;
  js::Value onInverse;
  bool safeIntegers = false;
  uint64_t nextSlotId = 1;
};

// POD handle stored in sqlite3_aggregate_context (zero-initialized by SQLite,
// never destructed by SQLite; JS accumulator lives in guest/host/sqlite.mjs).
struct AggregateSlot {
  uint64_t id = 0;
};

// RAII deleter for memory allocated by SQLite (e.g. sqlite3_serialize).
struct SqliteMemDeleter {
  void operator()(unsigned char* ptr) const noexcept {
    if (ptr != nullptr) sqlite3_free(ptr);
  }
};

constexpr sqlite3_int64 kMaxSerializeBytes = sqlite3_int64{64} * 1024 * 1024;

// Everything one guest context opened. Owned by the capability's functions,
// so it closes when the engine that holds them is destroyed.
// Thread affinity: the guest worker thread only; `connections` is shared with
// the embedder for cross-thread interruptAll() and synchronized by its mutex.
struct State {
  std::string root;      // canonical granted directory, or empty
  std::string given;     // the granted directory as named, lexically normal
  std::string vfs;       // sandbox VFS name
  long long owner = 0;   // HostOptions::sqliteOwnerPid
  SqliteSchemaGuard schemaGuard;
  bool queryOnly = false;
  // Shared with the embedder, which interrupts from another thread.
  std::shared_ptr<SqliteConnections> connections;
  // Optional test observer invoked inside busyWait on the guest thread.
  std::function<void(int)> onBusyWait;
  // Declaration order ensures busyWaits/functions/aggregates outlive dbs, and
  // dbs outlives statements.
  std::unordered_map<sqlite3*, std::unique_ptr<BusyWait>> busyWaits;
  std::unordered_map<CustomFunction*, std::unique_ptr<CustomFunction>> functions;
  std::unordered_map<CustomAggregate*, std::unique_ptr<CustomAggregate>> aggregates;
  std::unordered_map<int, UniqueDb> dbs;
  std::unordered_map<int, int> activeExec;
  // Transient per-call JS callback tables passed by guest/host/sqlite.mjs during
  // prepare/exec/run/query only. Empty whenever no SQLite call is on the stack,
  // so native state never pins a JS Database across GC cycles (ASTRA-F-CPP-3).
  std::unordered_map<int, js::Value> activeCallbacks;
  std::unordered_map<int, Statement> statements;
  int next = 1;

  ~State() { closeAll(); }

  void closeAll() {
    statements.clear();
    for (auto& [id, db] : dbs) {
      (void)id;
      if (connections && db) connections->remove(db.get());
    }
    dbs.clear();
    activeCallbacks.clear();
    functions.clear();
    aggregates.clear();
    busyWaits.clear();
    activeExec.clear();
  }

  bool isBusy(int id) const {
    if (const auto execIt = activeExec.find(id); execIt != activeExec.end() && execIt->second > 0) {
      return true;
    }
    for (const auto& [stmtId, s] : statements) {
      (void)stmtId;
      if (s.db == id && s.active) return true;
    }
    return false;
  }

  sqlite3* db(int id) {
    auto it = dbs.find(id);
    if (it == dbs.end()) fail("TypeError", "The database connection is not open");
    return it->second.get();
  }
  Statement& statement(int id) {
    auto it = statements.find(id);
    if (it == statements.end()) fail("TypeError", "The database connection is not open");
    return it->second;
  }
  void close(int id) {
    auto it = dbs.find(id);
    if (it == dbs.end()) return;
    if (isBusy(id)) {
      fail("SQLITE_BUSY", "Cannot close database while a statement is executing");
    }
    for (auto s = statements.begin(); s != statements.end();) {
      if (s->second.db == id) {
        s = statements.erase(s);
      } else {
        ++s;
      }
    }
    sqlite3* raw = it->second.get();
    if (connections && raw != nullptr) connections->remove(raw);
    dbs.erase(it);
    activeExec.erase(id);
    if (raw != nullptr) busyWaits.erase(raw);
  }
};

bool memoryName(const std::string& name) { return name.empty() || name == ":memory:"; }

std::string pathToUtf8(const fs::path& path) {
  const auto u8 = path.u8string();
  return {reinterpret_cast<const char*>(u8.data()), u8.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

fs::path pathFromUtf8(std::string_view utf8) {
  return fs::path(std::u8string_view(reinterpret_cast<const char8_t*>(utf8.data()), utf8.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

// Resolves a guest database path inside the granted directory, or throws.
// Rejects any symbolic link component below the canonical root BEFORE calling
// weakly_canonical(), so same-directory symlinks cannot bypass SQLITE_OPEN_NOFOLLOW.
std::string resolvePath(const State& state, const std::string& filename) {
  if (state.root.empty()) {
    fail("SQLITE_CANTOPEN",
         "database files are not granted to this runner, only \":memory:\" (cannot open " + filename + ")");
  }
  if (filename.rfind("file:", 0) == 0) fail("SQLITE_CANTOPEN", "URI filenames are not supported: " + filename);
  const fs::path root = pathFromUtf8(state.root);
  const fs::path given = state.given.empty() ? fs::path{} : pathFromUtf8(state.given);
  const fs::path rawPath = pathFromUtf8(filename);
  fs::path p = rawPath.is_relative() ? (root / rawPath) : rawPath;
  const fs::path normalized = p.lexically_normal();
  const auto outsideOf = [](const fs::path& dir, const fs::path& candidate) {
    const fs::path rel = candidate.lexically_relative(dir);
    return rel.empty() || *rel.begin() == ".." || rel == ".";
  };
  const auto outside = [&](const fs::path& candidate) { return outsideOf(root, candidate); };
  // The directory as named can sit below a symlink, such as /var -> /private/var
  // on macOS. The component walk below still refuses any symlink beneath `root`.
  const bool outsideRoot = outside(normalized);
  const bool outsideGiven = given.empty() || outsideOf(given, normalized);
  if (outsideRoot && outsideGiven) {
    fail("SQLITE_CANTOPEN", "database path is outside the granted directory: " + filename);
  }

  // Determine the suffix below the granted directory before canonicalization.
  // If `rawPath` is relative, inspect its components directly so an intermediate
  // symlink followed by `..` is still detected. Otherwise strip the matching
  // prefix (`root` or `given`) and inspect the unnormalized remainder if possible.
  fs::path relBelowRoot;
  if (rawPath.is_relative()) {
    relBelowRoot = rawPath;
  } else {
    auto stripPrefix = [](const fs::path& base, const fs::path& full, fs::path& out) -> bool {
      auto bi = base.begin();
      auto fi = full.begin();
      while (bi != base.end() && fi != full.end()) {
        if (*bi == "." || bi->empty()) {
          ++bi;
          continue;
        }
        if (*fi == "." || fi->empty()) {
          ++fi;
          continue;
        }
        if (*bi != *fi) return false;
        ++bi;
        ++fi;
      }
      while (bi != base.end() && (*bi == "." || bi->empty())) ++bi;
      if (bi != base.end()) return false;
      fs::path suffix;
      for (; fi != full.end(); ++fi) suffix /= *fi;
      out = std::move(suffix);
      return true;
    };
    const bool hasDirectPrefix = (!outsideRoot && stripPrefix(root, p, relBelowRoot)) ||
                                 (!outsideGiven && stripPrefix(given, p, relBelowRoot));
    if (!hasDirectPrefix) {
      relBelowRoot = !outsideRoot ? normalized.lexically_relative(root) : normalized.lexically_relative(given);
    }
  }

  fs::path cur = root;
  for (const auto& comp : relBelowRoot) {
    if (comp.empty() || comp == ".") continue;
    if (comp == "..") {
      if (cur == root) {
        fail("SQLITE_CANTOPEN", "database path is outside the granted directory: " + filename);
      }
      cur = cur.parent_path();
      continue;
    }
    cur /= comp;
    std::error_code symEc;
    const fs::file_status st = fs::symlink_status(cur, symEc);
    if (!symEc && fs::is_symlink(st)) {
      std::error_code canonEc;
      const fs::path target = fs::weakly_canonical(p, canonEc);
      if (canonEc || outside(target)) {
        fail("SQLITE_CANTOPEN", "database path is outside the granted directory: " + filename);
      }
      fail("SQLITE_CANTOPEN_SYMLINK", "database path contains a symbolic link: " + filename);
    }
    if (symEc && symEc != std::errc::no_such_file_or_directory && symEc != std::errc::not_a_directory) {
      fail("SQLITE_CANTOPEN", "cannot inspect database path: " + filename);
    }
  }
  if (cur == root) {
    fail("SQLITE_CANTOPEN", "database path is outside the granted directory: " + filename);
  }

  std::error_code ec;
  const fs::path real = fs::weakly_canonical(cur, ec);
  if (ec || outside(real)) {
    fail("SQLITE_CANTOPEN", "database path is outside the granted directory: " + filename);
  }
  if (!fs::is_directory(real.parent_path(), ec)) {
    fail("TypeError", "Cannot open database because the directory does not exist");
  }
  return pathToUtf8(real);
}

// --- value conversion ----------------------------------------------------------

// Guest numbers become int only after this check. NaN, infinite and
// out-of-range values are undefined behavior in the cast.
int toInt(js::Engine& e, const js::Value& v) {
  const double d = e.toNumber(v);
  if (!(d >= INT_MIN && d <= INT_MAX) || d != std::floor(d)) fail("RangeError", "expected an integer value");
  return static_cast<int>(d);
}

// Marks a prepared statement active for the duration of a host call so
// re-entrant JavaScript (for example during parameter coercion or BigInt
// conversion) cannot recursively execute, finalize, or close its database.
// Always resets and clears bindings before releasing the active flag.
//
// Thread affinity: the guest's thread, stack-scoped to one host call.
class StatementResetGuard {
public:
  explicit StatementResetGuard(Statement& stmt) : stmt_(&stmt) {
    if (stmt_->active) fail("SQLITE_BUSY", "Cannot execute a statement while it is already active");
    stmt_->active = true;
  }
  StatementResetGuard(const StatementResetGuard&) = delete;
  StatementResetGuard& operator=(const StatementResetGuard&) = delete;
  ~StatementResetGuard() noexcept {
    if (stmt_ != nullptr) {
      if (needsReset_) {
        sqlite3_reset(stmt_->handle.get());
        sqlite3_clear_bindings(stmt_->handle.get());
      } else if (needsClearBindings_) {
        sqlite3_clear_bindings(stmt_->handle.get());
      }
      stmt_->active = false;
    }
  }

  // Resets the statement without releasing the active flag (which clears only
  // on scope exit after any trailing metadata/error reads complete). Clears
  // bindings immediately on SQLITE_OK; on error, callers read dbError before
  // clearBindingsNow() / destructor so SQLite's error state on `db` stays intact.
  int resetNow() noexcept {
    if (stmt_ == nullptr || !needsReset_) return SQLITE_OK;
    needsReset_ = false;
    const int rc = sqlite3_reset(stmt_->handle.get());
    if (rc == SQLITE_OK) {
      sqlite3_clear_bindings(stmt_->handle.get());
      needsClearBindings_ = false;
    } else {
      needsClearBindings_ = true;
    }
    return rc;
  }

  void clearBindingsNow() noexcept {
    if (stmt_ != nullptr && needsClearBindings_) {
      sqlite3_clear_bindings(stmt_->handle.get());
      needsClearBindings_ = false;
    }
  }

private:
  Statement* stmt_ = nullptr;
  bool needsReset_ = true;
  bool needsClearBindings_ = false;
};

js::Value bigInt(js::Engine& e, sqlite3_int64 v) {
  js::Value ctor = e.get(e.global(), "BigInt");
  return e.call(ctor, e.undefined(), {e.string(std::to_string(v))});
}

js::Value cell(js::Engine& e, sqlite3_stmt* s, int column, bool safe) {
  switch (sqlite3_column_type(s, column)) {
    case SQLITE_INTEGER:
      if (safe) return bigInt(e, sqlite3_column_int64(s, column));
      return e.number(static_cast<double>(sqlite3_column_int64(s, column)));
    case SQLITE_FLOAT:
      return e.number(sqlite3_column_double(s, column));
    case SQLITE_TEXT: {
      const auto* text = reinterpret_cast<const char*>(sqlite3_column_text(s, column));
      return e.string(std::string_view(text ? text : "", sqlite3_column_bytes(s, column)));
    }
    case SQLITE_BLOB: {
      const auto* data = static_cast<const uint8_t*>(sqlite3_column_blob(s, column));
      return e.bytes(data, data ? sqlite3_column_bytes(s, column) : 0);
    }
    default:
      return e.null();
  }
}

// Binds `values` (with their `kinds`, see sqlite.h) to parameters 1..n.
void bindValues(js::Engine& e, sqlite3* db, sqlite3_stmt* s, const js::Value& values, const std::string& kinds) {
  sqlite3_reset(s);
  sqlite3_clear_bindings(s);
  if (static_cast<int>(kinds.size()) > sqlite3_bind_parameter_count(s)) {
    fail("RangeError", "Too many parameter values were provided");
  }
  for (size_t i = 0; i < kinds.size(); ++i) {
    const int index = static_cast<int>(i) + 1;
    js::Value v = e.getIndex(values, i);
    int rc = SQLITE_OK;
    switch (kinds[i]) {
      case 'n':
        rc = sqlite3_bind_null(s, index);
        break;
      case 'd':
        rc = sqlite3_bind_double(s, index, e.toNumber(v));
        break;
      case 'i': {
        const std::string digits = e.toString(v);
        errno = 0;
        char* end = nullptr;
        const long long n = std::strtoll(digits.c_str(), &end, 10);
        if (errno == ERANGE || end == digits.c_str() || *end != '\0') {
          fail("RangeError", "The bound string, buffer, or bigint is too big");
        }
        rc = sqlite3_bind_int64(s, index, n);
        break;
      }
      case 's': {
        const std::string text = e.toString(v);
        rc = sqlite3_bind_text64(s, index, text.data(), text.size(), SQLITE_TRANSIENT, SQLITE_UTF8);
        break;
      }
      case 'b': {
        const std::vector<uint8_t> data = e.toBytes(v);
        rc = sqlite3_bind_blob64(s, index, data.empty() ? "" : static_cast<const void*>(data.data()),
                                 data.size(), SQLITE_TRANSIENT);
        break;
      }
      default:
        fail("TypeError", "SQLite3 can only bind numbers, strings, bigints, buffers, and null");
    }
    if (rc == SQLITE_TOOBIG) fail("RangeError", "The bound string, buffer, or bigint is too big");
    if (rc == SQLITE_RANGE) fail("RangeError", "Too many parameter values were provided");
    if (rc != SQLITE_OK) dbError(db);
  }
}

// --- functions ---------------------------------------------------------------

using Fn = js::Value (*)(State&, js::Engine&, Args);

js::Value fnDirectory(State& st, js::Engine& e, Args) {
  return st.root.empty() ? e.null() : e.string(st.root);
}

// Keeps PRAGMA query_only on: the guest may read it but not set it.
int queryOnlyAuthorizer(void*, int action, const char* name, const char* value, const char*, const char*) {
  if (action == SQLITE_PRAGMA && name != nullptr && sqlite3_stricmp(name, "query_only") == 0 && value != nullptr) {
    return SQLITE_DENY;
  }
  return SQLITE_OK;
}

js::Value fnOpen(State& st, js::Engine& e, Args a) {
  const std::string filename = e.toString(a.at(0));
  const bool readonly = e.toBoolean(a.at(1));
  const bool mustExist = e.toBoolean(a.at(2));
  const int timeout = toInt(e, a.at(3));
  const bool memory = memoryName(filename);
  const std::string path = memory ? filename : resolvePath(st, filename);
  if (!memory) {
    if (const auto holder = managedBy(pathFromUtf8(path), st.owner)) {
      fail("SQLITE_CANTOPEN", "database is served by another process (" +
                                  (holder->appName.empty() ? std::string("unknown app") : holder->appName) + ", PID " +
                                  std::to_string(holder->pid) + ") and opens only through it: " + filename);
    }
  }
  // A query-only host opens the file read-only, so no connection of it writes
  // the -wal or checkpoints into the database without the writer lock.
  const int flags = (readonly || (st.queryOnly && !memory) ? SQLITE_OPEN_READONLY
                              : mustExist ? SQLITE_OPEN_READWRITE
                                          : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE)) |
                    SQLITE_OPEN_NOMUTEX | (memory ? 0 : SQLITE_OPEN_NOFOLLOW);
  // Declared before `db` so busyWaits entry is erased AFTER sqlite3_close_v2 on rollback.
  // Thread affinity: engine worker thread only (stack-scoped RAII guard).
  struct BusyWaitGuard {
    State& state;
    sqlite3* ptr = nullptr;
    bool active = false;
    explicit BusyWaitGuard(State& s) noexcept : state(s) {}
    BusyWaitGuard(const BusyWaitGuard&) = delete;
    BusyWaitGuard& operator=(const BusyWaitGuard&) = delete;
    BusyWaitGuard(BusyWaitGuard&&) = delete;
    BusyWaitGuard& operator=(BusyWaitGuard&&) = delete;
    ~BusyWaitGuard() noexcept {
      if (active && ptr != nullptr) state.busyWaits.erase(ptr);
    }
  } busyWaitGuard(st);

  sqlite3* rawDb = nullptr;
  const int rc = sqlite3_open_v2(path.c_str(), &rawDb, flags, st.vfs.c_str());
  UniqueDb db(rawDb);
  if (rc != SQLITE_OK) {
    const std::string message = db ? sqlite3_errmsg(db.get()) : sqlite3_errstr(rc);
    const int code = db ? sqlite3_extended_errcode(db.get()) : rc;
    fail(codeName(code), message);
  }
  sqlite3* const dbPtr = db.get();
  // Declared after `db` so connections registration is removed BEFORE sqlite3_close_v2 on rollback.
  // Thread affinity: engine worker thread only (stack-scoped RAII guard).
  struct ConnectionGuard {
    State& state;
    sqlite3* ptr = nullptr;
    bool active = false;
    ConnectionGuard(State& s, sqlite3* p) noexcept : state(s), ptr(p) {}
    ConnectionGuard(const ConnectionGuard&) = delete;
    ConnectionGuard& operator=(const ConnectionGuard&) = delete;
    ConnectionGuard(ConnectionGuard&&) = delete;
    ConnectionGuard& operator=(ConnectionGuard&&) = delete;
    ~ConnectionGuard() noexcept {
      if (active && state.connections && ptr != nullptr) state.connections->remove(ptr);
    }
  } connectionGuard(st, dbPtr);

  sqlite3_extended_result_codes(dbPtr, 1);
  if (st.connections) {
    auto wait = std::make_unique<BusyWait>(BusyWait{dbPtr, timeout, {}, st.onBusyWait});
    auto [it, inserted] = st.busyWaits.try_emplace(dbPtr, std::move(wait));
    (void)inserted;
    busyWaitGuard.ptr = dbPtr;
    busyWaitGuard.active = true;
    sqlite3_busy_handler(dbPtr, busyWait, it->second.get());
  } else {
    sqlite3_busy_timeout(dbPtr, timeout);
  }
  sqlite3_db_config(dbPtr, SQLITE_DBCONFIG_DEFENSIVE, 1, nullptr);
  if (!memory && shouldGuardSqlitePath(path, st.schemaGuard)) {
    const SqliteSchemaCheckResult check = checkSqliteSchemaVersion(dbPtr, st.schemaGuard);
    if (!check.ok()) {
      fail("SQLITE_SCHEMA", check.code + ": " + check.message);
    }
  }
  if (st.queryOnly && !memory) {
    if (sqlite3_exec(dbPtr, "PRAGMA query_only = ON", nullptr, nullptr, nullptr) != SQLITE_OK) dbError(dbPtr);
    sqlite3_set_authorizer(dbPtr, queryOnlyAuthorizer, nullptr);
  }
  // Pre-allocate the map slot BEFORE publishing dbPtr to SqliteConnections, so
  // rehash allocation failure cannot destroy UniqueDb while registered (ASTRA-R3-GR-4).
  const int id = st.next;
  auto [dbSlot, slotInserted] = st.dbs.try_emplace(id);
  (void)slotInserted;
  // Thread affinity: engine worker thread only (stack-scoped RAII guard).
  struct DbSlotGuard {
    State& state;
    std::unordered_map<int, UniqueDb>::iterator it;
    bool active = true;
    DbSlotGuard(State& s, std::unordered_map<int, UniqueDb>::iterator i) noexcept : state(s), it(i) {}
    DbSlotGuard(const DbSlotGuard&) = delete;
    DbSlotGuard& operator=(const DbSlotGuard&) = delete;
    DbSlotGuard(DbSlotGuard&&) = delete;
    DbSlotGuard& operator=(DbSlotGuard&&) = delete;
    ~DbSlotGuard() noexcept {
      if (active) state.dbs.erase(it);
    }
  } dbSlotGuard(st, dbSlot);
  if (st.connections) {
    st.connections->add(dbPtr);
    connectionGuard.active = true;
  }
  // All mutations below are noexcept: UniqueDb move-assignment transfers ownership
  // into the pre-allocated slot without allocating or throwing.
  dbSlot->second = std::move(db);
  ++st.next;
  dbSlotGuard.active = false;
  connectionGuard.active = false;
  busyWaitGuard.active = false;
  return e.number(id);
}

js::Value fnClose(State& st, js::Engine& e, Args a) {
  st.close(toInt(e, a.at(0)));
  return e.undefined();
}

bool skipped(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == ';'; }

// Stack-scoped binding of the guest-owned callback table for a database during
// a single synchronous SQLite call (prepare/exec/run/query).
// Thread affinity: the guest worker thread only.
struct ActiveCallbacksGuard {
  State& state;
  int dbId = 0;
  bool active = false;
  bool hadPrevious = false;
  js::Value previous;

  ActiveCallbacksGuard(State& s, js::Engine& e, int id, const js::Value* maybeTable)
      : state(s), dbId(id) {
    if (maybeTable != nullptr && e.isObject(*maybeTable)) {
      if (auto it = state.activeCallbacks.find(dbId); it != state.activeCallbacks.end()) {
        hadPrevious = true;
        previous = std::move(it->second);
        it->second = *maybeTable;
      } else {
        state.activeCallbacks.emplace(dbId, *maybeTable);
      }
      active = true;
    }
  }
  ActiveCallbacksGuard(const ActiveCallbacksGuard&) = delete;
  ActiveCallbacksGuard& operator=(const ActiveCallbacksGuard&) = delete;
  ~ActiveCallbacksGuard() noexcept {
    if (!active) return;
    if (hadPrevious) {
      state.activeCallbacks[dbId] = std::move(previous);
    } else {
      state.activeCallbacks.erase(dbId);
    }
  }
};

js::Value fnExec(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string sql = e.toString(a.at(1));
  sqlite3* db = st.db(dbId);
  ActiveCallbacksGuard cbGuard(st, e, dbId, a.size() > 2 ? &a.at(2) : nullptr);
  struct ExecGuard {
    State& state;
    int id;
    ExecGuard(State& s, int dbIdIn) : state(s), id(dbIdIn) { ++state.activeExec[id]; }
    ExecGuard(const ExecGuard&) = delete;
    ExecGuard& operator=(const ExecGuard&) = delete;
    ~ExecGuard() noexcept {
      if (auto it = state.activeExec.find(id); it != state.activeExec.end() && --it->second <= 0) {
        state.activeExec.erase(it);
      }
    }
  } execGuard(st, dbId);
  const char* p = sql.c_str();
  for (;;) {
    while (skipped(*p)) ++p;
    sqlite3_stmt* rawStmt = nullptr;
    const char* tail = nullptr;
    if (sqlite3_prepare_v2(db, p, -1, &rawStmt, &tail) != SQLITE_OK) dbError(db);
    UniqueStmt s(rawStmt);
    p = tail;
    if (!s) break;
    int rc;
    do rc = sqlite3_step(s.get());
    while (rc == SQLITE_ROW);
    if (sqlite3_finalize(s.release()) != SQLITE_OK) dbError(db);
  }
  return e.undefined();
}

// Whether `tail`, the rest of a prepared string, holds only space and comments.
bool onlyComments(const char* tail) {
  while (char c = *tail) {
    if (skipped(c)) {
      ++tail;
    } else if (c == '/' && tail[1] == '*') {
      tail += 2;
      while (*tail && !(tail[0] == '*' && tail[1] == '/')) ++tail;
      if (*tail) tail += 2;
    } else if (c == '-' && tail[1] == '-') {
      tail += 2;
      while (*tail && *tail != '\n') ++tail;
    } else {
      return false;
    }
  }
  return true;
}

js::Value fnPrepare(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string sql = e.toString(a.at(1));
  const bool pragma = a.size() > 2 && e.toBoolean(a.at(2));
  sqlite3* db = st.db(dbId);
  ActiveCallbacksGuard cbGuard(st, e, dbId, a.size() > 3 ? &a.at(3) : nullptr);
  sqlite3_stmt* rawStmt = nullptr;
  const char* tail = nullptr;
  if (sqlite3_prepare_v3(db, sql.c_str(), static_cast<int>(sql.size()) + 1,
                         pragma ? 0 : SQLITE_PREPARE_PERSISTENT, &rawStmt, &tail) != SQLITE_OK) {
    dbError(db);
  }
  UniqueStmt s(rawStmt);
  if (!s) fail("RangeError", "The supplied SQL string contains no statements");
  if (!onlyComments(tail)) {
    fail("RangeError", "The supplied SQL string contains more than one statement");
  }
  const int id = st.next++;
  const int columnCount = sqlite3_column_count(s.get());
  const bool isReadonly = sqlite3_stmt_readonly(s.get()) != 0;
  std::vector<std::optional<std::string>> paramNames;
  for (int i = 1, n = sqlite3_bind_parameter_count(s.get()); i <= n; ++i) {
    const char* name = sqlite3_bind_parameter_name(s.get(), i);
    paramNames.emplace_back(name ? std::optional<std::string>(name) : std::nullopt);
  }
  std::vector<std::string> colNames;
  colNames.reserve(static_cast<size_t>(columnCount));
  for (int i = 0; i < columnCount; ++i) {
    const char* name = sqlite3_column_name(s.get(), i);
    colNames.emplace_back(name ? name : "");
  }
  st.statements.try_emplace(id, Statement{std::move(s), dbId, columnCount >= 1 || pragma, false});

  js::Value info = e.object();
  e.set(info, "id", e.number(id));
  e.set(info, "reader", e.boolean(columnCount >= 1 || pragma));
  e.set(info, "readonly", e.boolean(isReadonly));
  js::Value params = e.array();
  for (size_t i = 0; i < paramNames.size(); ++i) {
    if (const auto& name = paramNames[i]; name.has_value()) {
      e.setIndex(params, i, e.string(*name));
    } else {
      e.setIndex(params, i, e.null());
    }
  }
  e.set(info, "params", params);
  js::Value columns = e.array();
  for (size_t i = 0; i < colNames.size(); ++i) {
    e.setIndex(columns, i, e.string(colNames[i]));
  }
  e.set(info, "columns", columns);
  return info;
}

js::Value fnRun(State& st, js::Engine& e, Args a) {
  Statement& stmt = st.statement(toInt(e, a.at(0)));
  sqlite3* db = st.db(stmt.db);
  ActiveCallbacksGuard cbGuard(st, e, stmt.db, a.size() > 4 ? &a.at(4) : nullptr);
  StatementResetGuard guard(stmt);
  bindValues(e, db, stmt.handle.get(), a.at(1), e.toString(a.at(2)));
  const bool safe = e.toBoolean(a.at(3));
  const sqlite3_int64 before = sqlite3_total_changes64(db);
  sqlite3_step(stmt.handle.get());
  if (guard.resetNow() != SQLITE_OK) {
    const int code = sqlite3_extended_errcode(db);
    const std::string message = sqlite3_errmsg(db);
    guard.clearBindingsNow();
    fail(codeName(code), message);
  }
  const sqlite3_int64 changes = sqlite3_total_changes64(db) == before ? 0 : sqlite3_changes64(db);
  const sqlite3_int64 rowid = sqlite3_last_insert_rowid(db);
  js::Value info = e.object();
  e.set(info, "changes", e.number(static_cast<double>(static_cast<int>(changes))));
  e.set(info, "lastInsertRowid", safe ? bigInt(e, rowid) : e.number(static_cast<double>(rowid)));
  return info;
}

js::Value fnQuery(State& st, js::Engine& e, Args a) {
  Statement& stmt = st.statement(toInt(e, a.at(0)));
  sqlite3* db = st.db(stmt.db);
  if (!stmt.reader) fail("TypeError", "This statement does not return data. Use run() instead");
  ActiveCallbacksGuard cbGuard(st, e, stmt.db, a.size() > 5 ? &a.at(5) : nullptr);
  StatementResetGuard guard(stmt);
  bindValues(e, db, stmt.handle.get(), a.at(1), e.toString(a.at(2)));
  const bool safe = e.toBoolean(a.at(3));
  const int limit = toInt(e, a.at(4));
  js::Value out = e.array();
  size_t index = 0;
  int rows = 0;
  while ((limit <= 0 || rows < limit) && sqlite3_step(stmt.handle.get()) == SQLITE_ROW) {
    // sqlite3_step may automatically recompile after a schema change.
    const int columns = sqlite3_column_count(stmt.handle.get());
    for (int c = 0; c < columns; ++c) e.setIndex(out, index++, cell(e, stmt.handle.get(), c, safe));
    ++rows;
  }
  if (guard.resetNow() != SQLITE_OK) {
    const int code = sqlite3_extended_errcode(db);
    const std::string message = sqlite3_errmsg(db);
    guard.clearBindingsNow();
    fail(codeName(code), message);
  }
  js::Value columns = e.array();
  for (int c = 0, n = sqlite3_column_count(stmt.handle.get()); c < n; ++c) {
    const char* name = sqlite3_column_name(stmt.handle.get(), c);
    e.setIndex(columns, static_cast<size_t>(c), e.string(name ? name : ""));
  }
  e.set(out, "columns", columns);
  return out;
}

js::Value fnColumns(State& st, js::Engine& e, Args a) {
  Statement& stmt = st.statement(toInt(e, a.at(0)));
  if (!stmt.reader) fail("TypeError", "The columns() method is only for statements that return data");
  js::Value out = e.array();
  size_t index = 0;
  const auto text = [&](const char* s) { return s ? e.string(s) : e.null(); };
  for (int c = 0, n = sqlite3_column_count(stmt.handle.get()); c < n; ++c) {
    e.setIndex(out, index++, text(sqlite3_column_name(stmt.handle.get(), c)));
    e.setIndex(out, index++, text(sqlite3_column_origin_name(stmt.handle.get(), c)));
    e.setIndex(out, index++, text(sqlite3_column_table_name(stmt.handle.get(), c)));
    e.setIndex(out, index++, text(sqlite3_column_database_name(stmt.handle.get(), c)));
    e.setIndex(out, index++, text(sqlite3_column_decltype(stmt.handle.get(), c)));
  }
  return out;
}

js::Value fnFinalize(State& st, js::Engine& e, Args a) {
  auto it = st.statements.find(toInt(e, a.at(0)));
  if (it != st.statements.end()) {
    if (it->second.active) fail("SQLITE_BUSY", "Cannot finalize a statement while it is executing");
    st.statements.erase(it);
  }
  return e.undefined();
}

js::Value fnInTransaction(State& st, js::Engine& e, Args a) {
  auto it = st.dbs.find(toInt(e, a.at(0)));
  return e.boolean(it != st.dbs.end() && sqlite3_get_autocommit(it->second.get()) == 0);
}

js::Value fnLoadExtension(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string name = e.toString(a.at(1));
  sqlite3* db = st.db(dbId);
  if (name != "vec0") {
    fail("SQLITE_ERROR", "only the built-in sqlite-vec extension (\"vec0\") can be loaded, not " + name);
  }
  char* error = nullptr;
  if (sqlite3_vec_init(db, &error, nullptr) != SQLITE_OK) {
    const std::string message = error ? error : "sqlite-vec failed to initialize";
    sqlite3_free(error);
    fail("SQLITE_ERROR", message);
  }
  return e.undefined();
}

// --- serialize, custom functions and aggregates ------------------------------

js::Value sqliteValueToJs(js::Engine& e, sqlite3_value* val, bool safe) {
  switch (sqlite3_value_type(val)) {
    case SQLITE_INTEGER:
      if (safe) return bigInt(e, sqlite3_value_int64(val));
      return e.number(static_cast<double>(sqlite3_value_int64(val)));
    case SQLITE_FLOAT:
      return e.number(sqlite3_value_double(val));
    case SQLITE_TEXT: {
      const auto* text = reinterpret_cast<const char*>(sqlite3_value_text(val));
      return e.string(std::string_view(text ? text : "", sqlite3_value_bytes(val)));
    }
    case SQLITE_BLOB: {
      const auto* data = static_cast<const uint8_t*>(sqlite3_value_blob(val));
      return e.bytes(data, data ? sqlite3_value_bytes(val) : 0);
    }
    default:
      return e.null();
  }
}

void setSqliteResult(js::Engine& e, sqlite3_context* ctx, const js::Value& encoded) {
  if (!e.isArray(encoded) || e.arrayLength(encoded) < 2) {
    sqlite3_result_error(ctx, "TypeError: SQLite3 can only return numbers, strings, bigints, buffers, and null", -1);
    return;
  }
  const std::string kind = e.toString(e.getIndex(encoded, 0));
  const js::Value val = e.getIndex(encoded, 1);
  if (kind.empty()) {
    sqlite3_result_null(ctx);
    return;
  }
  switch (kind[0]) {
    case 'n':
      sqlite3_result_null(ctx);
      return;
    case 'd': {
      const double d = e.toNumber(val);
      if (std::isnan(d)) sqlite3_result_null(ctx);
      else sqlite3_result_double(ctx, d);
      return;
    }
    case 'i': {
      const std::string digits = e.toString(val);
      errno = 0;
      char* end = nullptr;
      const long long n = std::strtoll(digits.c_str(), &end, 10);
      if (errno == ERANGE || end == digits.c_str() || *end != '\0') {
        sqlite3_result_error(ctx, "RangeError: The returned bigint is too big", -1);
        return;
      }
      sqlite3_result_int64(ctx, n);
      return;
    }
    case 's': {
      const std::string text = e.toString(val);
      sqlite3_result_text64(ctx, text.data(), text.size(), SQLITE_TRANSIENT, SQLITE_UTF8);
      return;
    }
    case 'b': {
      const std::vector<uint8_t> data = e.toBytes(val);
      sqlite3_result_blob64(ctx, data.empty() ? "" : static_cast<const void*>(data.data()),
                            data.size(), SQLITE_TRANSIENT);
      return;
    }
    default:
      sqlite3_result_error(ctx, "TypeError: SQLite3 can only return numbers, strings, bigints, buffers, and null", -1);
      return;
  }
}

js::Value resolveScalarCallback(const CustomFunction& fn, js::Engine& e) {
  if (!fn.callbackKey.empty()) {
    const auto it = fn.state->activeCallbacks.find(fn.dbId);
    if (it == fn.state->activeCallbacks.end()) {
      throw std::runtime_error("SQLite function callback registry unavailable");
    }
    const js::Value cb = e.get(it->second, fn.callbackKey);
    if (!e.isFunction(cb)) {
      throw std::runtime_error("SQLite function callback not found");
    }
    return cb;
  }
  return fn.callback;
}

js::Value resolveAggregateCallback(const CustomAggregate& agg, js::Engine& e, const char* slotName,
                                     const js::Value& directCb) {
  if (!agg.callbackKey.empty()) {
    const auto it = agg.state->activeCallbacks.find(agg.dbId);
    if (it == agg.state->activeCallbacks.end()) {
      throw std::runtime_error("SQLite aggregate callback registry unavailable");
    }
    const js::Value entry = e.get(it->second, agg.callbackKey);
    if (!e.isObject(entry)) {
      throw std::runtime_error("SQLite aggregate callback entry not found");
    }
    const js::Value cb = e.get(entry, slotName);
    if (!e.isFunction(cb)) {
      throw std::runtime_error("SQLite aggregate callback not found");
    }
    return cb;
  }
  return directCb;
}

void scalarFuncTrampoline(sqlite3_context* ctx, int argc, sqlite3_value** argv) noexcept {
  auto* fn = static_cast<CustomFunction*>(sqlite3_user_data(ctx));
  if (fn == nullptr || fn->engine == nullptr || fn->state == nullptr) {
    sqlite3_result_error(ctx, "SQLite function context unavailable", -1);
    return;
  }
  try {
    js::Engine& e = *fn->engine;
    const js::Value cb = resolveScalarCallback(*fn, e);
    std::vector<js::Value> jsArgs;
    jsArgs.reserve(static_cast<size_t>(argc));
    for (int i = 0; i < argc; ++i) {
      jsArgs.push_back(sqliteValueToJs(e, argv[i], fn->safeIntegers));
    }
    const js::Value encoded = e.call(cb, e.undefined(), jsArgs);
    setSqliteResult(e, ctx, encoded);
  } catch (const std::bad_alloc&) {
    sqlite3_result_error_nomem(ctx);
  } catch (const std::exception& err) {
    const char* msg = err.what();
    sqlite3_result_error(ctx, msg != nullptr ? msg : "SQLite function threw an error", -1);
  } catch (...) {
    sqlite3_result_error(ctx, "SQLite function threw an unknown error", -1);
  }
}

void destroyCustomFunction(void* userData) noexcept {
  auto* fn = static_cast<CustomFunction*>(userData);
  if (fn != nullptr && fn->state != nullptr) {
    fn->state->functions.erase(fn);
  }
}

void aggStepOrInverseTrampoline(sqlite3_context* ctx, int argc, sqlite3_value** argv, bool isInverse) noexcept {
  auto* agg = static_cast<CustomAggregate*>(sqlite3_user_data(ctx));
  if (agg == nullptr || agg->engine == nullptr || agg->state == nullptr) {
    sqlite3_result_error(ctx, "SQLite aggregate context unavailable", -1);
    return;
  }
  auto* slot = static_cast<AggregateSlot*>(sqlite3_aggregate_context(ctx, static_cast<int>(sizeof(AggregateSlot))));
  if (slot == nullptr) {
    sqlite3_result_error_nomem(ctx);
    return;
  }
  if (slot->id == 0) slot->id = agg->nextSlotId++;
  try {
    js::Engine& e = *agg->engine;
    const js::Value cb =
        resolveAggregateCallback(*agg, e, isInverse ? "inverse" : "step", isInverse ? agg->onInverse : agg->onStep);
    std::vector<js::Value> jsArgs;
    jsArgs.reserve(static_cast<size_t>(argc) + 1);
    jsArgs.push_back(e.number(static_cast<double>(slot->id)));
    for (int i = 0; i < argc; ++i) {
      jsArgs.push_back(sqliteValueToJs(e, argv[i], agg->safeIntegers));
    }
    (void)e.call(cb, e.undefined(), jsArgs);
  } catch (const std::bad_alloc&) {
    sqlite3_result_error_nomem(ctx);
  } catch (const std::exception& err) {
    const char* msg = err.what();
    sqlite3_result_error(ctx, msg != nullptr ? msg : "SQLite aggregate callback threw an error", -1);
  } catch (...) {
    sqlite3_result_error(ctx, "SQLite aggregate callback threw an unknown error", -1);
  }
}

void aggStepTrampoline(sqlite3_context* ctx, int argc, sqlite3_value** argv) noexcept {
  aggStepOrInverseTrampoline(ctx, argc, argv, false);
}

void aggInverseTrampoline(sqlite3_context* ctx, int argc, sqlite3_value** argv) noexcept {
  aggStepOrInverseTrampoline(ctx, argc, argv, true);
}

void aggFinalOrValueTrampoline(sqlite3_context* ctx, bool isFinal) noexcept {
  auto* agg = static_cast<CustomAggregate*>(sqlite3_user_data(ctx));
  if (agg == nullptr || agg->engine == nullptr || agg->state == nullptr) {
    sqlite3_result_error(ctx, "SQLite aggregate context unavailable", -1);
    return;
  }
  auto* slot = static_cast<AggregateSlot*>(sqlite3_aggregate_context(ctx, 0));
  const uint64_t slotId = slot ? slot->id : 0;
  if (isFinal && slot != nullptr) slot->id = 0;
  try {
    js::Engine& e = *agg->engine;
    const js::Value cb =
        resolveAggregateCallback(*agg, e, isFinal ? "final" : "value", isFinal ? agg->onFinal : agg->onValue);
    const js::Value encoded = e.call(cb, e.undefined(), {e.number(static_cast<double>(slotId))});
    setSqliteResult(e, ctx, encoded);
  } catch (const std::bad_alloc&) {
    sqlite3_result_error_nomem(ctx);
  } catch (const std::exception& err) {
    const char* msg = err.what();
    sqlite3_result_error(ctx, msg != nullptr ? msg : "SQLite aggregate callback threw an error", -1);
  } catch (...) {
    sqlite3_result_error(ctx, "SQLite aggregate callback threw an unknown error", -1);
  }
}

void aggFinalTrampoline(sqlite3_context* ctx) noexcept {
  aggFinalOrValueTrampoline(ctx, true);
}

void aggValueTrampoline(sqlite3_context* ctx) noexcept {
  aggFinalOrValueTrampoline(ctx, false);
}

void destroyCustomAggregate(void* userData) noexcept {
  auto* agg = static_cast<CustomAggregate*>(userData);
  if (agg != nullptr && agg->state != nullptr) {
    agg->state->aggregates.erase(agg);
  }
}

std::string quoteSqliteIdentifier(const std::string& ident) {
  std::string out;
  out.reserve(ident.size() + 2);
  out.push_back('"');
  for (const char c : ident) {
    if (c == '"') out.push_back('"');
    out.push_back(c);
  }
  out.push_back('"');
  return out;
}

sqlite3_int64 readSchemaPragmaInt64(sqlite3* db, const std::string& schema, const char* pragmaName) {
  const std::string sql = "PRAGMA " + quoteSqliteIdentifier(schema) + "." + pragmaName;
  sqlite3_stmt* rawStmt = nullptr;
  if (sqlite3_prepare_v2(db, sql.c_str(), -1, &rawStmt, nullptr) != SQLITE_OK) dbError(db);
  UniqueStmt stmt(rawStmt);
  const int rc = sqlite3_step(stmt.get());
  if (rc != SQLITE_ROW) {
    if (rc != SQLITE_DONE) dbError(db);
    fail("SQLITE_ERROR", std::string("PRAGMA ") + schema + "." + pragmaName + " returned no rows");
  }
  const sqlite3_int64 value = sqlite3_column_int64(stmt.get(), 0);
  if (sqlite3_finalize(stmt.release()) != SQLITE_OK) dbError(db);
  return value;
}

js::Value fnSerialize(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string schema = (a.size() > 1 && !e.isUndefined(a.at(1)) && !e.isNull(a.at(1)))
                                 ? e.toString(a.at(1))
                                 : std::string("main");
  if (schema.empty()) fail("TypeError", "Expected the \"attached\" option to be a non-empty string");
  sqlite3* db = st.db(dbId);
  if (sqlite3_db_readonly(db, schema.c_str()) == -1) {
    fail("SQLITE_ERROR", "no such database: " + schema);
  }
  // Pin a consistent read snapshot across page_count/page_size preflight and
  // sqlite3_serialize without disturbing an existing caller transaction (ASTRA-F-CPP-9).
  // Thread affinity: the guest worker thread only.
  struct ReadSnapshotGuard {
    sqlite3* handle = nullptr;
    bool startedTx = false;
    explicit ReadSnapshotGuard(sqlite3* dbHandle) : handle(dbHandle) {
      if (sqlite3_get_autocommit(handle) != 0) {
        if (sqlite3_exec(handle, "BEGIN DEFERRED", nullptr, nullptr, nullptr) != SQLITE_OK) {
          dbError(handle);
        }
        startedTx = true;
      }
    }
    ReadSnapshotGuard(const ReadSnapshotGuard&) = delete;
    ReadSnapshotGuard& operator=(const ReadSnapshotGuard&) = delete;
    ~ReadSnapshotGuard() noexcept {
      if (startedTx && handle != nullptr && sqlite3_get_autocommit(handle) == 0) {
        (void)sqlite3_exec(handle, "ROLLBACK", nullptr, nullptr, nullptr);
      }
    }
  } snapshotGuard(db);

  // Pre-check page_count * page_size on the pinned snapshot before
  // sqlite3_serialize allocates memory.
  const sqlite3_int64 pageCount = readSchemaPragmaInt64(db, schema, "page_count");
  const sqlite3_int64 pageSize = readSchemaPragmaInt64(db, schema, "page_size");
  if (pageCount < 0 || pageSize <= 0) {
    fail("SQLITE_ERROR", "Invalid database page geometry for serialization");
  }
  if (pageCount > kMaxSerializeBytes / pageSize) {
    fail("RangeError", "Serialized database exceeds maximum memory budget");
  }
  sqlite3_int64 size = 0;
  std::unique_ptr<unsigned char, SqliteMemDeleter> serialized(
      sqlite3_serialize(db, schema.c_str(), &size, 0));
  if (!serialized) {
    if (size == 0 && sqlite3_errcode(db) == SQLITE_OK) {
      return e.bytes(nullptr, 0);
    }
    dbError(db);
  }
  if (size < 0 || size > kMaxSerializeBytes) {
    fail("RangeError", "Serialized database exceeds maximum memory budget");
  }
  return e.bytes(serialized.get(), static_cast<size_t>(size));
}

js::Value fnRegisterFunction(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string name = e.toString(a.at(1));
  const int nArg = toInt(e, a.at(2));
  const bool deterministic = e.toBoolean(a.at(3));
  const bool directOnly = e.toBoolean(a.at(4));
  const bool safeIntegers = e.toBoolean(a.at(5));
  const js::Value& callbackOrKey = a.at(6);
  if (name.empty()) fail("TypeError", "Expected first argument to be a non-empty string");
  if (nArg < -1 || nArg > 100) fail("RangeError", "Expected function argument count to be between -1 and 100");
  const bool isKey = e.isString(callbackOrKey);
  if (!isKey && !e.isFunction(callbackOrKey)) fail("TypeError", "Expected function callback");
  sqlite3* db = st.db(dbId);
  if (st.isBusy(dbId)) fail("SQLITE_BUSY", "This database connection is busy executing a query");
  const int flags = SQLITE_UTF8 | (deterministic ? SQLITE_DETERMINISTIC : 0) |
                    (directOnly ? SQLITE_DIRECTONLY : 0);
  auto fn = std::make_unique<CustomFunction>();
  fn->state = &st;
  fn->engine = &e;
  fn->dbId = dbId;
  if (isKey) {
    fn->callbackKey = e.toString(callbackOrKey);
    if (fn->callbackKey.empty()) fail("TypeError", "Expected non-empty callback key");
  } else {
    fn->callback = callbackOrKey;
  }
  fn->safeIntegers = safeIntegers;
  CustomFunction* rawPtr = fn.get();
  st.functions.emplace(rawPtr, std::move(fn));
  const int rc = sqlite3_create_function_v2(db, name.c_str(), nArg, flags, rawPtr,
                                            scalarFuncTrampoline, nullptr, nullptr, destroyCustomFunction);
  if (rc != SQLITE_OK) dbError(db);
  return e.undefined();
}

js::Value fnRegisterAggregate(State& st, js::Engine& e, Args a) {
  const int dbId = toInt(e, a.at(0));
  const std::string name = e.toString(a.at(1));
  const int nArg = toInt(e, a.at(2));
  const bool deterministic = e.toBoolean(a.at(3));
  const bool directOnly = e.toBoolean(a.at(4));
  const bool safeIntegers = e.toBoolean(a.at(5));
  const js::Value& stepOrKey = a.at(6);
  if (name.empty()) fail("TypeError", "Expected first argument to be a non-empty string");
  if (nArg < -1 || nArg > 100) fail("RangeError", "Expected aggregate argument count to be between -1 and 100");
  const bool isKey = e.isString(stepOrKey);
  bool hasWindow = false;
  if (isKey) {
    hasWindow = a.size() > 7 && e.toBoolean(a.at(7));
  } else {
    const js::Value& onFinal = a.at(7);
    if (!e.isFunction(stepOrKey) || !e.isFunction(onFinal)) {
      fail("TypeError", "Expected aggregate step and final callbacks");
    }
    hasWindow = a.size() > 9 && e.isFunction(a.at(8)) && e.isFunction(a.at(9));
  }
  sqlite3* db = st.db(dbId);
  if (st.isBusy(dbId)) fail("SQLITE_BUSY", "This database connection is busy executing a query");
  const int flags = SQLITE_UTF8 | (deterministic ? SQLITE_DETERMINISTIC : 0) |
                    (directOnly ? SQLITE_DIRECTONLY : 0);
  auto agg = std::make_unique<CustomAggregate>();
  agg->state = &st;
  agg->engine = &e;
  agg->dbId = dbId;
  if (isKey) {
    agg->callbackKey = e.toString(stepOrKey);
    if (agg->callbackKey.empty()) fail("TypeError", "Expected non-empty aggregate callback key");
  } else {
    agg->onStep = stepOrKey;
    agg->onFinal = a.at(7);
    if (hasWindow) {
      agg->onValue = a.at(8);
      agg->onInverse = a.at(9);
    }
  }
  agg->safeIntegers = safeIntegers;
  CustomAggregate* rawPtr = agg.get();
  st.aggregates.emplace(rawPtr, std::move(agg));
  int rc = SQLITE_OK;
  if (hasWindow) {
    rc = sqlite3_create_window_function(db, name.c_str(), nArg, flags, rawPtr,
                                        aggStepTrampoline, aggFinalTrampoline,
                                        aggValueTrampoline, aggInverseTrampoline,
                                        destroyCustomAggregate);
  } else {
    rc = sqlite3_create_function_v2(db, name.c_str(), nArg, flags, rawPtr,
                                    nullptr, aggStepTrampoline, aggFinalTrampoline,
                                    destroyCustomAggregate);
  }
  if (rc != SQLITE_OK) dbError(db);
  return e.undefined();
}

}  // namespace

void setSqliteBusyWaitHook(js::Engine& engine, std::function<void(int count)> onBusyWait) {
  engine.setHostState(kSqliteBusyWaitHookState,
                      std::make_shared<SqliteBusyWaitHookState>(std::move(onBusyWait)));
}

void installSqlite(js::Engine& engine, const js::Value& object, const HostOptions& options) {
  // native-rules #1: state shared by the sqlite host functions, no justification
  auto state = std::make_shared<State>();
  if (auto hook = std::dynamic_pointer_cast<SqliteBusyWaitHookState>(
          engine.hostState(kSqliteBusyWaitHookState))) {
    state->onBusyWait = hook->onBusyWait;
  }
  if (!options.sqliteDirectory.empty()) {
    std::error_code ec;
    const fs::path dirPath = pathFromUtf8(options.sqliteDirectory);
    const fs::path root = fs::canonical(dirPath, ec);
    if (!ec && fs::is_directory(root, ec)) {
      state->root = pathToUtf8(root);
      fs::path named = dirPath.lexically_normal();
      if (!named.has_filename()) named = named.parent_path();
      if (named.is_absolute()) state->given = pathToUtf8(named);
    } else {
      std::fprintf(stderr, "[sqlite] granted directory %s does not exist; in-memory only\n",
                   options.sqliteDirectory.c_str());
    }
  }
  state->owner = options.sqliteOwnerPid;
  state->vfs = sandboxVfs(state->root, state->owner);
  state->schemaGuard = options.sqliteSchemaGuard;
  state->queryOnly = options.sqliteQueryOnly;
  state->connections = options.sqliteConnections;

  // Release connections and registered JS callbacks while the JS context is
  // still alive (before JS_FreeContext) so JS values never outlive their context.
  engine.addContextCleanup([state] { state->closeAll(); });

  const auto add = [&](const char* name, unsigned arity, Fn fn) {
    engine.set(object, name, engine.function(name, arity, [state, fn](js::Engine& e, Args a) {
                 return fn(*state, e, a);
               }));
  };
  add("directory", 0, fnDirectory);
  add("open", 4, fnOpen);
  add("close", 1, fnClose);
  add("exec", 2, fnExec);
  add("prepare", 3, fnPrepare);
  add("run", 4, fnRun);
  add("query", 5, fnQuery);
  add("columns", 1, fnColumns);
  add("finalize", 1, fnFinalize);
  add("inTransaction", 1, fnInTransaction);
  add("loadExtension", 2, fnLoadExtension);
  add("serialize", 2, fnSerialize);
  add("registerFunction", 7, fnRegisterFunction);
  add("registerAggregate", 10, fnRegisterAggregate);
}

}  // namespace gr::host

namespace gr {

void SqliteConnections::add(void* db) {
  std::lock_guard lock(mutex_);
  open_.insert(db);
}

void SqliteConnections::remove(void* db) {
  std::lock_guard lock(mutex_);
  open_.erase(db);
}

void SqliteConnections::interruptAll() noexcept {
  std::lock_guard lock(mutex_);
  for (void* db : open_) sqlite3_interrupt(static_cast<sqlite3*>(db));
}

}  // namespace gr
