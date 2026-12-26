// gr::ModuleRuntime: manifest checks, the bytecode hash, grants, query_only,
// cancel and shutdown of a running SQLite statement, and the serial scheduler.
//   tst_module_runtime [case]   cases: mismatch hash grant queryonly cancel shutdown serial folders jobguest
//                                      passthrough afterreply settled
#include "nodetool/graph_runner.h"
#include "nodetool/module_runtime.h"
#include "../src/kernel/json_fast.h"

#include <sqlite3.h>

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <optional>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#ifndef _WIN32
#include <array>
#include <cerrno>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <crt_externs.h>
#else
extern char** environ;
#endif
#endif

namespace {

namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

int failures = 0;
#define CHECK(cond)                                                              \
  do {                                                                           \
    if (!(cond)) {                                                               \
      ++failures;                                                                \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
    }                                                                            \
  } while (0)

const char* kManifest = R"({"name":"probe","version":1,"hostApi":1,"concurrency":"serial","needs":{"db":"read"},
  "procedures":{"count":{"shape":"call","effect":"read"},"spin":{"shape":"call","effect":"read"},
  "write":{"shape":"call","effect":"read"},"hang":{"shape":"call","effect":"read"},
  "raw":{"shape":"call","effect":"read"},"spoofedOk":{"shape":"call","effect":"read"},
  "multilineOk":{"shape":"call","effect":"read"},"badRawOk":{"shape":"call","effect":"read"},
  "extraFieldOk":{"shape":"call","effect":"read"},"missingValueOk":{"shape":"call","effect":"read"},
  "dupValueOk":{"shape":"call","effect":"read"},"nulTrailOk":{"shape":"call","effect":"read"},
  "overflowNumOk":{"shape":"call","effect":"read"},"reportSync":{"shape":"call","effect":"read"},
  "endThenThrow":{"shape":"call","effect":"read"},"asyncB":{"shape":"call","effect":"read"},
  "later":{"shape":"call","effect":"read"},
  "laterDone":{"shape":"call","effect":"read"},"reports":{"shape":"call","effect":"read"},
  "stuck":{"shape":"call","effect":"read"}}})";

// A module on the raw sqlite capability, without the guest shims.
const char* kModule = R"JS(
const manifest = {name:"probe",version:1,hostApi:1,concurrency:"serial",needs:{db:"read"},
  procedures:{count:{shape:"call",effect:"read"},spin:{shape:"call",effect:"read"},
  write:{shape:"call",effect:"read"},hang:{shape:"call",effect:"read"},
  raw:{shape:"call",effect:"read"},spoofedOk:{shape:"call",effect:"read"},
  multilineOk:{shape:"call",effect:"read"},badRawOk:{shape:"call",effect:"read"},
  extraFieldOk:{shape:"call",effect:"read"},missingValueOk:{shape:"call",effect:"read"},
  dupValueOk:{shape:"call",effect:"read"},nulTrailOk:{shape:"call",effect:"read"},
  overflowNumOk:{shape:"call",effect:"read"},reportSync:{shape:"call",effect:"read"},
  endThenThrow:{shape:"call",effect:"read"},asyncB:{shape:"call",effect:"read"},
  later:{shape:"call",effect:"read"},
  laterDone:{shape:"call",effect:"read"},reports:{shape:"call",effect:"read"},
  stuck:{shape:"call",effect:"read"}}};
let laterDone = false;
const sql = globalThis.__host.sqlite;
let db = 0;
const open = () => db || (db = sql.open(globalThis.__host.grants.db, false, true, 5000));
const one = (text) => { const s = sql.prepare(open(), text, false); const r = sql.query(s.id, [], "", false, 1); sql.finalize(s.id); return r[0]; };
const procedures = {
  count: () => one("select count(*) from items"),
  spin: () => one("with recursive c(x) as (select 1 union all select x + 1 from c where x < 2000000000) select count(*) from c"),
  write: () => {
    const errors = [];
    try { sql.exec(open(), "insert into items values (99)"); } catch (e) { errors.push(String(e.message)); }
    try { sql.exec(open(), "pragma query_only = off"); } catch (e) { errors.push(String(e.message)); }
    try { sql.exec(open(), "insert into items values (98)"); } catch (e) { errors.push(String(e.message)); }
    return errors;
  },
  hang: () => new Promise(() => {}),
  laterDone: () => laterDone,
};
globalThis.__module = {
  manifest: () => JSON.stringify(manifest),
  start(id, name, caller, payload) {
    // A value text that a parse and dump would change.
    if (name === "raw") return globalThis.__host.end(id, '{"ok":true,"value":{"a" : 1.0,"s":"\\u00e9"}}');
    if (name === "spoofedOk") return globalThis.__host.end(id, '{"ok":true,"value":1,"ok":false}');
    if (name === "multilineOk") return globalThis.__host.end(id, '{"ok":true,"value":{"a":1,\n"b":2}}');
    if (name === "badRawOk") return globalThis.__host.end(id, '{"ok":true,"value":invalid}');
    if (name === "extraFieldOk") return globalThis.__host.end(id, '{"ok":true,"value":1,"extra":2}');
    if (name === "missingValueOk") return globalThis.__host.end(id, '{"ok":true}');
    if (name === "dupValueOk") return globalThis.__host.end(id, '{"ok":true,"value":1,"value":2}');
    if (name === "nulTrailOk") return globalThis.__host.end(id, '{"ok":true,"value":1}\x00trailing');
    if (name === "overflowNumOk") return globalThis.__host.end(id, '{"ok":true,"value":1e999}');
    if (name === "reportSync") {
      globalThis.__host.report(id, "sync", "docA", "report-for-A");
      return globalThis.__host.end(id, JSON.stringify({ok: true, value: "syncA"}));
    }
    if (name === "endThenThrow") {
      globalThis.__host.end(id, JSON.stringify({ok: true, value: "fromA"}));
      throw new Error("post-end boom from A");
    }
    if (name === "asyncB") {
      globalThis.__host.timers.set(() => {
        globalThis.__host.end(id, JSON.stringify({ok: true, value: "fromB"}));
      }, 15);
      return;
    }
    if (name === "later") {
      laterDone = false;
      globalThis.__host.end(id, JSON.stringify({ok: true, value: 1}), true);
      globalThis.__host.timers.set(() => { laterDone = true; globalThis.__host.settled(id); }, 50);
      return;
    }
    if (name === "reports") {
      const host = globalThis.__host;
      host.report(id, "early", "d0", "before the end");
      host.end(id, JSON.stringify({ok: true, value: 2}), true);
      host.report("", "file", "d1", "boom");
      host.report("", "file", "d1", "boom");
      host.report(id, "refs", "d2", "second");
      host.report("987654", "other", "d3", "a call that is not open");
      host.timers.set(() => { host.report("", "late", "d4", "from a timer"); host.settled(id); }, 20);
      return;
    }
    // Work after the reply that never says it settled.
    if (name === "stuck") return globalThis.__host.end(id, JSON.stringify({ok: true, value: 3}), true);
    Promise.resolve().then(() => procedures[name]()).then(
      (value) => globalThis.__host.end(id, JSON.stringify({ok: true, value})),
      (e) => globalThis.__host.end(id, JSON.stringify({ok: false, error: {code: "Internal", message: String(e.message)}})));
  },
  cancel() {},
};
)JS";

// kManifest with the bundle hash of the bytecode, as module-build.mjs writes it.
std::string hashedManifest;

std::string withHash(std::string_view manifest, std::string_view hash) {
  std::string out(manifest);
  out.insert(out.rfind('}'), std::string(",\"bundle\":{\"bytecodeSha256\":\"") + std::string(hash) + "\"}");
  return out;
}

fs::path makeDatabase() {
  const fs::path dir = fs::temp_directory_path() / ("module-runtime-" + std::to_string(::getpid()));
  fs::create_directories(dir);
  const fs::path file = dir / "nodetool.sqlite3";
  fs::remove(file);
  sqlite3* db = nullptr;
  sqlite3_open(file.c_str(), &db);
  sqlite3_exec(db, "create table items(x); insert into items values (1), (2), (3);", nullptr, nullptr, nullptr);
  sqlite3_close(db);
  return file;
}

int countRows(const fs::path& file) {
  sqlite3* db = nullptr;
  sqlite3_open(file.c_str(), &db);
  sqlite3_stmt* s = nullptr;
  sqlite3_prepare_v2(db, "select count(*) from items", -1, &s, nullptr);
  sqlite3_step(s);
  const int n = sqlite3_column_int(s, 0);
  sqlite3_finalize(s);
  sqlite3_close(db);
  return n;
}

std::unique_ptr<gr::ModuleRuntime> load(const std::vector<uint8_t>& bytecode, const fs::path& db,
                                        std::string_view manifest = hashedManifest) {
  gr::ModuleGrants grants;
  grants.db = gr::SqliteGrant{db, true};
  auto loaded = gr::ModuleRuntime::load(bytecode, manifest, grants);
  if (auto* error = std::get_if<gr::ModuleLoadError>(&loaded)) {
    std::fprintf(stderr, "load failed: %s\n", error->message.c_str());
    return nullptr;
  }
  return std::move(std::get<std::unique_ptr<gr::ModuleRuntime>>(loaded));
}

gr::ModuleEnd call(gr::ModuleRuntime& runtime, const char* procedure) {
  std::optional<gr::ModuleEnd> end;
  const auto id = runtime.start(procedure, {"user", ""}, "{}", {}, [&](gr::ModuleEnd e) { end = std::move(e); });
  CHECK(id != 0);
  runtime.pump();
  CHECK(end.has_value());
  return end.value_or(gr::ModuleEnd{});
}

void mismatch(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  std::string other = hashedManifest;
  other.replace(other.find("\"version\":1"), 11, "\"version\":2");
  gr::ModuleGrants grants;
  grants.db = gr::SqliteGrant{db, true};
  auto loaded = gr::ModuleRuntime::load(bytecode, other, grants);
  const auto* error = std::get_if<gr::ModuleLoadError>(&loaded);
  CHECK(error && error->code == gr::ModuleLoadErrc::ManifestMismatch);
  auto ok = load(bytecode, db);
  CHECK(ok != nullptr);
}

void grant(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto loaded = gr::ModuleRuntime::load(bytecode, hashedManifest, {});
  const auto* error = std::get_if<gr::ModuleLoadError>(&loaded);
  CHECK(error && error->code == gr::ModuleLoadErrc::NeedNotGranted);
  gr::ModuleGrants writable;
  writable.db = gr::SqliteGrant{db, false};
  auto refused = gr::ModuleRuntime::load(bytecode, hashedManifest, writable);
  CHECK(std::holds_alternative<gr::ModuleLoadError>(refused));
}

// The loader refuses bytecode whose hash the manifest does not name.
void hash(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  const std::string_view abc = "abc";
  CHECK(gr::moduleBytecodeHash({reinterpret_cast<const uint8_t*>(abc.data()), abc.size()}) ==
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  gr::ModuleGrants grants;
  grants.db = gr::SqliteGrant{db, true};
  for (const std::string& manifest : {std::string(kManifest), withHash(kManifest, std::string(64, '0'))}) {
    auto loaded = gr::ModuleRuntime::load(bytecode, manifest, grants);
    const auto* error = std::get_if<gr::ModuleLoadError>(&loaded);
    CHECK(error && error->code == gr::ModuleLoadErrc::ManifestMismatch);
    if (error) std::fprintf(stderr, "refused: %s\n", error->message.c_str());
  }
  std::vector<uint8_t> changed = bytecode;
  changed.back() ^= 1;
  auto loaded = gr::ModuleRuntime::load(changed, hashedManifest, grants);
  const auto* error = std::get_if<gr::ModuleLoadError>(&loaded);
  CHECK(error && error->code == gr::ModuleLoadErrc::ManifestMismatch);
  CHECK(load(bytecode, db) != nullptr);
}

void queryOnly(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) { ++failures; return; }
  const auto count = call(*runtime, "count");
  CHECK(count.ok && count.json == "3");
  const auto write = call(*runtime, "write");
  std::fprintf(stderr, "write: %s\n", write.json.c_str());
  CHECK(write.ok);
  CHECK(write.json.find("SQLITE_READONLY") != std::string::npos);
  CHECK(write.json.find("SQLITE_AUTH") != std::string::npos);
  CHECK(countRows(db) == 3);
}

// The canceller runs on another thread while the statement runs.
void cancel(const std::vector<uint8_t>& bytecode, const fs::path& db, bool shutdown) {
  auto runtime = load(bytecode, db);
  if (!runtime) { ++failures; return; }
  std::optional<gr::ModuleEnd> end;
  const auto canceller = runtime->canceller();
  gr::ModuleCallId id = 0;
  Clock::time_point cancelledAt;
  std::thread other([&, canceller] {
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    cancelledAt = Clock::now();
    if (shutdown) canceller->shutdown();
    else canceller->cancel(1);
  });
  id = runtime->start("spin", {"user", ""}, "{}", {}, [&](gr::ModuleEnd e) { end = std::move(e); });
  runtime->pump();
  const auto ended = Clock::now();
  other.join();
  CHECK(id == 1);
  CHECK(end && !end->ok && end->code == "Cancelled");
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(ended - cancelledAt).count();
  std::fprintf(stderr, "%s ended %lld ms after the request\n", shutdown ? "shutdown" : "cancel", static_cast<long long>(ms));
  CHECK(ms < 500);
  if (shutdown) {
    CHECK(runtime->start("count", {"user", ""}, "{}", {}, {}) == 0);
  } else {
    const auto again = call(*runtime, "count");
    CHECK(again.ok && again.json == "3");
  }
}

void serial(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) { ++failures; return; }
  std::optional<gr::ModuleEnd> end;
  const auto id = runtime->start("hang", {"user", ""}, "{}", {}, [&](gr::ModuleEnd e) { end = std::move(e); });
  CHECK(id != 0);
  CHECK(runtime->start("count", {"user", ""}, "{}", {}, {}) == 0);
  runtime->cancel(id);
  runtime->pump();
  CHECK(end && end->code == "Cancelled");
  const auto after = call(*runtime, "count");
  CHECK(after.ok);
}

// A folders write need: refused without a grant. With one, the lock file
// operations reach the granted folder and the database's directory, and
// nothing outside them.
const char* kFoldersManifest = R"({"name":"files","version":1,"hostApi":1,"concurrency":"serial","needs":{"db":"write","folders":"write"},
  "procedures":{"run":{"shape":"call","effect":"write"},"leak":{"shape":"call","effect":"write"},
  "leakAfterReply":{"shape":"call","effect":"write"}}})";
const char* kFoldersModule = R"JS(
const manifest = {name:"files",version:1,hostApi:1,concurrency:"serial",needs:{db:"write",folders:"write"},
  procedures:{run:{shape:"call",effect:"write"},leak:{shape:"call",effect:"write"},
  leakAfterReply:{shape:"call",effect:"write"}}};
const f = globalThis.__host.folders;
const attempt = (fn) => { try { return String(fn()); } catch (e) { return "error " + String(e.message).slice(0, 6); } };
globalThis.__module = {
  manifest: () => JSON.stringify(manifest),
  start(id, name, caller, payload) {
    if (name === "leak") {
      try {
        const { file } = JSON.parse(payload);
        // Intentionally leave the handle open; ModuleRuntime must release it when the call settles.
        const h = f.openExclusive(file);
        f.write(h, "leaked");
        globalThis.__host.end(id, JSON.stringify({ok: true, value: "leaked"}));
      } catch (e) {
        globalThis.__host.end(id, JSON.stringify({ok: false, error: {code: "Internal", message: String(e.message)}}));
      }
      return;
    }
    if (name === "leakAfterReply") {
      try {
        const { before, after } = JSON.parse(payload);
        const h1 = f.openExclusive(before);
        globalThis.__host.end(id, JSON.stringify({ok: true, value: "pending"}), true);
        globalThis.__host.timers.set(() => {
          try {
            // h1 must stay open while after-reply work runs, then both handles are released on settled().
            f.write(h1, "after-reply");
            const h2 = f.openExclusive(after);
            f.write(h2, "leaked-after");
          } catch (e) {
            globalThis.__host.report(id, "after", "", String(e.message));
          }
          globalThis.__host.settled(id);
        }, 10);
      } catch (e) {
        globalThis.__host.end(id, JSON.stringify({ok: false, error: {code: "Internal", message: String(e.message)}}));
      }
      return;
    }
    const { inside, outside, beside } = JSON.parse(payload);
    const out = {};
    const h = f.openExclusive(inside + "/lock");
    f.write(h, "owner"); f.fsync(h); f.touch(h); f.close(h);
    out.again = attempt(() => f.openExclusive(inside + "/lock"));
    out.outside = attempt(() => f.openExclusive(outside + "/lock"));
    out.beside = attempt(() => { const b = f.openExclusive(beside + "/x.lock"); f.close(b); return "ok"; });
    out.link = attempt(() => { f.link(inside + "/lock", inside + "/lock2"); return "ok"; });
    out.linkOut = attempt(() => { f.link(inside + "/lock", outside + "/lock2"); return "ok"; });
    out.dir = f.isDirectory(inside);
    out.dirOut = f.isDirectory(outside);
    out.uuid = f.randomUUID().length;
    out.sha = f.sha256("abc");
    out.grants = globalThis.__host.grants.folders.length;
    out.files = typeof globalThis.__host.files;
    // F50: non-finite / out-of-range PIDs and handle ids must not UB or crash,
    // and opening past the 64-handle cap must throw EMFILE.
    out.aliveBad = [f.alive(NaN), f.alive(Infinity), f.alive(-1), f.alive(1.5), f.alive(1e20)].every((v) => v === false);
    out.badHandle = attempt(() => f.close(NaN));
    out.badHandleInf = attempt(() => f.write(Infinity, "x"));
    const opened = [];
    let capErr = "";
    for (let i = 0; i < 70; ++i) {
      try { opened.push(f.openExclusive(inside + "/cap-" + i)); }
      catch (e) { capErr = String(e.message).slice(0, 6); break; }
    }
    out.capCount = opened.length;
    out.capErr = capErr;
    for (const id of opened) f.close(id);
    globalThis.__host.end(id, JSON.stringify({ok: true, value: out}));
  },
  cancel() {},
};
)JS";

void folders(const fs::path& db) {
  const auto bytecode = gr::compileBundle(kFoldersModule, "files.js");
  const std::string manifest = withHash(kFoldersManifest, gr::moduleBytecodeHash(bytecode));
  const fs::path inside = db.parent_path() / "project";
  const fs::path outside = fs::temp_directory_path() / ("module-runtime-out-" + std::to_string(::getpid()));
  fs::create_directories(inside);
  fs::create_directories(outside);
  {
    auto refused = gr::ModuleRuntime::load(bytecode, manifest, {gr::SqliteGrant{db, false}, {}});
    const auto* error = std::get_if<gr::ModuleLoadError>(&refused);
    CHECK(error && error->code == gr::ModuleLoadErrc::NeedNotGranted);
  }
  auto loaded = gr::ModuleRuntime::load(bytecode, manifest, {gr::SqliteGrant{db, false}, {inside}});
  auto* runtime = std::get_if<std::unique_ptr<gr::ModuleRuntime>>(&loaded);
  CHECK(runtime != nullptr);
  if (!runtime) return;
  std::optional<gr::ModuleEnd> end;
  const std::string payload = std::string(R"({"inside":")") + fs::canonical(inside).string() + R"(","outside":")" +
                              fs::canonical(outside).string() + R"(","beside":")" + fs::canonical(db.parent_path()).string() + "\"}";
  (*runtime)->start("run", {"user", ""}, payload, {}, [&](gr::ModuleEnd e) { end = std::move(e); });
  (*runtime)->pump();
  CHECK(end && end->ok);
  if (end) std::fprintf(stderr, "folders: %s\n", end->json.c_str());
  const std::string j = end ? end->json : "";
  CHECK(j.find(R"("again":"error EEXIST")") != std::string::npos);
  CHECK(j.find(R"("outside":"error EACCES")") != std::string::npos);
  CHECK(j.find(R"("beside":"ok")") != std::string::npos);
  CHECK(j.find(R"("link":"ok")") != std::string::npos);
  CHECK(j.find(R"("linkOut":"error EACCES")") != std::string::npos);
  CHECK(j.find(R"("dir":true)") != std::string::npos);
  CHECK(j.find(R"("dirOut":false)") != std::string::npos);
  CHECK(j.find(R"("uuid":36)") != std::string::npos);
  CHECK(j.find("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") != std::string::npos);
  CHECK(j.find(R"("grants":1)") != std::string::npos);
  CHECK(j.find(R"("files":"object")") != std::string::npos);
  CHECK(j.find(R"("aliveBad":true)") != std::string::npos);
  CHECK(j.find(R"("badHandle":"error EBADF:")") != std::string::npos);
  CHECK(j.find(R"("badHandleInf":"error EBADF:")") != std::string::npos);
  CHECK(j.find(R"("capCount":64)") != std::string::npos);
  CHECK(j.find(R"("capErr":"EMFILE")") != std::string::npos);
  CHECK(!fs::exists(outside / "lock"));

  // Sequential calls that leak folder handles must not accumulate past
  // kMaxOpenHandles=64 and hit EMFILE: releaseRunResources() runs on settle.
  const std::string insideCanon = fs::canonical(inside).string();
  int leakOk = 0;
  for (int i = 0; i < 75; ++i) {
    std::optional<gr::ModuleEnd> leakEnd;
    const std::string p = std::string(R"({"file":")") + insideCanon + "/leak-" + std::to_string(i) + R"("})";
    const auto callId = (*runtime)->start("leak", {"user", ""}, p, {}, [&](gr::ModuleEnd e) { leakEnd = std::move(e); });
    CHECK(callId != 0);
    (*runtime)->pump();
    if (leakEnd && leakEnd->ok) ++leakOk;
  }
  CHECK(leakOk == 75);

  // Handles opened before end(..., true) stay usable during after-reply work
  // and are released once settled() completes.
  for (int i = 0; i < 5; ++i) {
    std::optional<gr::ModuleEnd> replyEnd;
    std::optional<gr::ModuleSettled> replySettled;
    const std::string p = std::string(R"({"before":")") + insideCanon + "/after-b-" + std::to_string(i) +
                          R"(","after":")" + insideCanon + "/after-a-" + std::to_string(i) + R"("})";
    const auto callId = (*runtime)->start(
        "leakAfterReply", {"user", ""}, p, {}, [&](gr::ModuleEnd e) { replyEnd = std::move(e); },
        [&](gr::ModuleSettled s) { replySettled = std::move(s); });
    CHECK(callId != 0);
    (*runtime)->pump();
    CHECK(replyEnd && replyEnd->ok);
    CHECK(replySettled && replySettled->settled && replySettled->reports.empty());
  }

  // 70 more leaking calls after after-reply calls still never hit EMFILE.
  int postAfterOk = 0;
  for (int i = 0; i < 70; ++i) {
    std::optional<gr::ModuleEnd> leakEnd;
    const std::string p = std::string(R"({"file":")") + insideCanon + "/post-leak-" + std::to_string(i) + R"("})";
    const auto callId = (*runtime)->start("leak", {"user", ""}, p, {}, [&](gr::ModuleEnd e) { leakEnd = std::move(e); });
    CHECK(callId != 0);
    (*runtime)->pump();
    if (leakEnd && leakEnd->ok) ++postAfterOk;
  }
  CHECK(postAfterOk == 70);

  fs::remove_all(outside);
}

// The folders capability belongs to modules that declare the need. A job
// guest keeps its files capability and has no folders object.
void jobGuest() {
  const fs::path dir = fs::temp_directory_path() / ("gr-module-jobguest-" + std::to_string(getpid()));
  fs::create_directories(dir);
  std::ofstream(dir / "guest.mjs") << R"JS(
globalThis.__nodetool = {
  types() { return Promise.resolve("{}"); },
  callService() { return JSON.stringify({ folders: typeof __host.folders, files: typeof __host.files }); }
};
)JS";
  {
    gr::HostOptions options;
    options.spareContext = false;
    gr::GraphRunner runner((dir / "guest.mjs").string(), std::move(options));
    CHECK(runner.waitUntilLoaded(10000));
    const auto result = runner.call("probe", "{}");
    CHECK(result.ok());
    std::fprintf(stderr, "job guest: %s\n", result.json.c_str());
    CHECK(result.json == R"({"folders":"undefined","files":"object"})");
  }
  fs::remove_all(dir);
}

// The value text of an ok end reaches the embedder as the guest wrote it,
// while malicious/multiline/invalid raw envelopes and malformed module-serve
// request JSON lines are validated strictly (ASTRA-GR-15..16, SOL-GR-10,19).
void passthrough(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) return ++failures, void();
  const auto end = call(*runtime, "raw");
  CHECK(end.ok);
  std::fprintf(stderr, "passthrough: %s\n", end.json.c_str());
  CHECK(end.json == R"({"a" : 1.0,"s":"\u00e9"})");

  // SOL-GR-10 / ASTRA-GR-16: duplicate-member ok spoof, multiline NDJSON break,
  // and malformed raw value must never bypass validation.
  const auto spoofed = call(*runtime, "spoofedOk");
  CHECK(!spoofed.ok);
  const std::string spoofedReply = gr::json_fast::formatModuleReply(spoofed, 1.0, 1.0, 1024);
  CHECK(spoofedReply.find('\n') == std::string::npos);
  const auto parsedSpoofed = nlohmann::json::parse(spoofedReply, nullptr, false);
  CHECK(parsedSpoofed.is_object() && parsedSpoofed.value("ok", true) == false);

  const auto multiline = call(*runtime, "multilineOk");
  CHECK(multiline.ok);
  CHECK(multiline.json.find('\n') == std::string::npos);
  const std::string multiReply = gr::json_fast::formatModuleReply(multiline, 1.0, 1.0, 1024);
  CHECK(multiReply.find('\n') == std::string::npos && multiReply.find('\r') == std::string::npos);
  const auto parsedMulti = nlohmann::json::parse(multiReply, nullptr, false);
  CHECK(parsedMulti.is_object() && parsedMulti["ok"] == true && parsedMulti["value"]["b"] == 2);

  const auto badRaw = call(*runtime, "badRawOk");
  CHECK(!badRaw.ok && badRaw.code == "Internal");
  const std::string badReply = gr::json_fast::formatModuleReply(badRaw, 1.0, 1.0, 1024);
  CHECK(nlohmann::json::accept(badReply));

  // Direct formatModuleReply defense against uncompacted or malformed ModuleEnd.
  gr::ModuleEnd manualMultiline{true, "{\n  \"x\": 1\n}", {}, {}};
  const std::string compacted = gr::json_fast::formatModuleReply(manualMultiline, 0.5, std::nullopt, std::nullopt);
  CHECK(compacted.find('\n') == std::string::npos && nlohmann::json::accept(compacted));
  gr::ModuleEnd manualBroken{true, "1,\"ok\":false", {}, {}};
  const std::string brokenReply = gr::json_fast::formatModuleReply(manualBroken, 0.5, std::nullopt, std::nullopt);
  const auto parsedBroken = nlohmann::json::parse(brokenReply, nullptr, false);
  CHECK(parsedBroken.is_object() && parsedBroken["ok"] == false && parsedBroken["code"] == "Internal");

  // ASTRA-R2-GR-3: invalid UTF-8 in code and message must serialize safely with
  // replacement characters rather than throwing out of formatModuleReply().
  gr::ModuleEnd badUtf8End{false, "null", std::string("Bad\xFF" "Code"), std::string("bad\xFE" "utf8\xFF" "msg")};
  const std::string badUtf8Reply = gr::json_fast::formatModuleReply(badUtf8End, 0.25, 0.5, 512);
  CHECK(badUtf8Reply.find('\n') == std::string::npos);
  const auto parsedBadUtf8 = nlohmann::json::parse(badUtf8Reply, nullptr, false);
  CHECK(parsedBadUtf8.is_object() && parsedBadUtf8["ok"] == false);
  CHECK(parsedBadUtf8["code"].is_string() && parsedBadUtf8["message"].is_string());

  // ASTRA-R2-GR-17: malformed success envelopes and invalid non-empty error
  // payloads must be rejected as Internal on BOTH fast and fallback paths.
  for (const char* badProc : {"extraFieldOk", "missingValueOk", "dupValueOk", "nulTrailOk", "overflowNumOk"}) {
    const auto r = call(*runtime, badProc);
    CHECK(!r.ok && r.code == "Internal");
  }
  gr::ModuleEnd badErrJson{false, "{invalid", "NotFound", "missing"};
  const std::string badErrReply = gr::json_fast::formatModuleReply(badErrJson, 0.1, std::nullopt, std::nullopt);
  const auto parsedBadErr = nlohmann::json::parse(badErrReply, nullptr, false);
  CHECK(parsedBadErr.is_object() && parsedBadErr["ok"] == false && parsedBadErr["code"] == "Internal");

  // ASTRA-R3-GR-9: trailing comma followed by EOF, whitespace, or closing brace
  // must be rejected as Internal for both ok and error envelopes.
  const std::vector<std::string> trailingCommaEnvelopes = {
      R"({"ok":true,"value":1,)",
      R"({"ok":true,"value":1,   )",
      R"({"ok":true,"value":1,})",
      R"({"ok":false,"error":{"code":"NotFound","message":"missing"},)",
      R"({"ok":false,"error":{"code":"NotFound","message":"missing"},   )",
      R"({"ok":false,"error":{"code":"NotFound","message":"missing"},})",
  };
  for (const auto& badEnv : trailingCommaEnvelopes) {
    const gr::ModuleEnd parsed = gr::json_fast::parseModuleEndEnvelope(badEnv);
    CHECK(!parsed.ok && parsed.code == "Internal");
  }

  // ASTRA-GR-15 / SOL-GR-19 / ASTRA-R2-GR-16: strict RFC 8259 differential
  // checks on parseModuleServeRequestFast, including 1e999 overflow and raw NUL.
  const std::vector<std::string> invalidLines = {
      R"({"procedure":"read","input":{},"extra":invalid})",
      R"({"procedure":"read","input":1,"extra":bogus})",
      R"({"procedure":"read","input":{},"extra":1e999})",
      R"({"procedure":"read","input":1e999})",
      std::string("{\"procedure\":\"read\",\"input\":{}}\0trailing", 39),
      std::string("{\"procedure\":\"read\",\"input\":\"\0\"}", 32),
      R"({"procedure":"read","input":"bad\xescape"})",
      R"({"procedure":"read","input":"\u123"})",
      R"({"procedure":"read","input":"\uD800"})",
      R"({"procedure":"read","input":"\uDC00"})",
      std::string("{\"procedure\":\"read\",\"input\":\"raw\x01ctrl\"}"),
      std::string("{\"procedure\":\"read\",\"input\":\"bad\xFFutf8\"}"),
      R"({"procedure":"read","input":[1,,2]})",
      R"({"procedure":"read","input":{"a":1,}})",
      R"({"procedure":"read","input":01})",
      R"({"procedure":"read","input":--1})",
      R"({"procedure":"read","input":1.})",
      R"({"procedure":"read","input":{}} trailing)",
      R"({"procedure":123,"input":{}})",
      R"({"procedure":"read","user":42,"input":{}})",
      R"({"procedure":"read"})",
  };
  for (const auto& bad : invalidLines) {
    std::string proc, usr, in;
    CHECK(!gr::json_fast::parseModuleServeRequestFast(bad, proc, usr, in));
  }
  const std::vector<std::string> validLines = {
      R"({"procedure":"read","input":{"a":[1,-2.5e+3,true,false,null,"caf\u00e9 \uD83D\uDE00","\u0000"]}})",
      R"({"user":"u9","extra":[{},[]],"procedure":"write","input":0})",
  };
  for (const auto& good : validLines) {
    std::string proc, usr, in;
    CHECK(gr::json_fast::parseModuleServeRequestFast(good, proc, usr, in));
    const auto dom = nlohmann::json::parse(good);
    CHECK(proc == dom.at("procedure").get<std::string>());
    CHECK(usr == dom.value("user", std::string("u1")));
    CHECK(nlohmann::json::parse(in) == dom.at("input"));
  }
}

// An end with work after the reply reaches the embedder at once. pump()
// returns after the guest settles, and no call starts before.
void afterReply(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) return ++failures, void();
  std::optional<Clock::time_point> endedAt;
  gr::ModuleCallId refused = 1;
  const auto t0 = Clock::now();
  const auto id = runtime->start("later", {"user", ""}, "{}", {}, [&](gr::ModuleEnd e) {
    CHECK(e.ok);
    endedAt = Clock::now();
    refused = runtime->start("count", {"user", ""}, "{}", {}, [](gr::ModuleEnd) {});
  });
  CHECK(id != 0);
  runtime->pump();
  const auto pumped = Clock::now();
  CHECK(endedAt.has_value());
  CHECK(refused == 0);
  if (endedAt) {
    const auto endMs = std::chrono::duration_cast<std::chrono::milliseconds>(*endedAt - t0).count();
    const auto pumpMs = std::chrono::duration_cast<std::chrono::milliseconds>(pumped - t0).count();
    std::fprintf(stderr, "after reply: end at %lld ms, pump returned at %lld ms\n", static_cast<long long>(endMs),
                 static_cast<long long>(pumpMs));
    CHECK(endMs < 40);
    CHECK(pumpMs >= 45);
  }
  const auto done = call(*runtime, "laterDone");
  CHECK(done.ok && done.json == "true");
}

// The settled callback (daemon.md D12): after the end and after the work
// that follows it, once per call, with the reports of that call.
void settled(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) return ++failures, void();
  struct Seen {
    std::vector<std::string> order;
    std::optional<gr::ModuleSettled> settled;
    int settledCalls = 0;
  };
  const auto run = [&](const char* procedure) {
    Seen seen;
    const auto id = runtime->start(
        procedure, {"user", ""}, "{}", {}, [&](gr::ModuleEnd e) { seen.order.emplace_back(e.ok ? "end" : "fail"); },
        [&](gr::ModuleSettled s) {
          seen.order.emplace_back("settled");
          ++seen.settledCalls;
          seen.settled = std::move(s);
        });
    CHECK(id != 0);
    runtime->pump();
    return seen;
  };
  const std::vector<std::string> endThenSettled{"end", "settled"};

  // A call with no work after its reply settles with it.
  auto plain = run("count");
  CHECK(plain.order == endThenSettled && plain.settledCalls == 1);
  CHECK(plain.settled && plain.settled->settled && plain.settled->reports.empty());

  // The work after the reply ends before the callback.
  auto later = run("later");
  CHECK(later.order == endThenSettled && later.settledCalls == 1);
  CHECK(later.settled && later.settled->settled && later.settled->reports.empty());
  CHECK(call(*runtime, "laterDone").json == "true");

  // Reports arrive in order, the same one once, and none of another call.
  auto reports = run("reports");
  CHECK(reports.order == endThenSettled && reports.settledCalls == 1);
  CHECK(reports.settled && reports.settled->settled);
  if (reports.settled) {
    const std::vector<gr::ModuleReport> expected{{"early", "d0", "before the end"},
                                                 {"file", "d1", "boom"},
                                                 {"refs", "d2", "second"},
                                                 {"late", "d4", "from a timer"}};
    CHECK(reports.settled->reports == expected);
    for (const auto& r : reports.settled->reports) {
      std::fprintf(stderr, "report: %s %s: %s\n", r.step.c_str(), r.documentId.c_str(), r.message.c_str());
    }
  }
  // The reports of one call do not reach the next.
  auto after = run("count");
  CHECK(after.settled && after.settled->reports.empty());

  // Work that makes no more progress is reported as not settled.
  auto stuck = run("stuck");
  CHECK(stuck.order == endThenSettled && stuck.settledCalls == 1);
  CHECK(stuck.settled && !stuck.settled->settled);

  // A failed call settles once too.
  auto hang = run("hang");
  CHECK(hang.order == (std::vector<std::string>{"fail", "settled"}) && hang.settledCalls == 1);

  // Without the callback a report is dropped and the call runs as before.
  CHECK(call(*runtime, "reports").ok);
}

// ASTRA-R2-GR-4: starting call B synchronously from inside call A's onEnd
// callback (for immediate settlement) must preserve A's own settlement
// callback and reports AND deliver B's own settlement callback after B ends.
void reentrantStartFromOnEnd(const std::vector<uint8_t>& bytecode, const fs::path& db) {
  auto runtime = load(bytecode, db);
  if (!runtime) return ++failures, void();

  std::vector<std::string> events;
  std::optional<gr::ModuleSettled> settledA;
  std::optional<gr::ModuleSettled> settledB;
  std::optional<gr::ModuleEnd> endB;
  gr::ModuleCallId idB = 0;

  const auto idA = runtime->start(
      "reportSync", {"user", ""}, "{}", {},
      [&](gr::ModuleEnd eA) {
        CHECK(eA.ok && eA.json == "\"syncA\"");
        events.push_back("endA");
        // Start call B reentrantly while A's immediate settlement is pending.
        idB = runtime->start(
            "later", {"user", ""}, "{}", {},
            [&](gr::ModuleEnd eB) {
              events.push_back("endB");
              endB = std::move(eB);
            },
            [&](gr::ModuleSettled sB) {
              events.push_back("settledB");
              settledB = std::move(sB);
            });
      },
      [&](gr::ModuleSettled sA) {
        events.push_back("settledA");
        settledA = std::move(sA);
      });
  CHECK(idA != 0);
  CHECK(idB != 0);
  // Before pump(), call A already ended and settled, and call B has started
  // (its deferred work has NOT settled yet!).
  CHECK(settledA.has_value() && settledA->settled);
  CHECK(settledA && settledA->reports.size() == 1 && settledA->reports[0].documentId == "docA");
  CHECK(!settledB.has_value());

  runtime->pump();
  CHECK(endB.has_value() && endB->ok && endB->json == "1");
  CHECK(settledB.has_value() && settledB->settled && settledB->reports.empty());
  const std::vector<std::string> expected{"endA", "endB", "settledA", "settledB"};
  CHECK(events == expected);

  // ASTRA-R3-GR-8: call A ends synchronously, its onEnd starts pending async
  // call B, and call A then throws a JS exception. A's exception must NOT
  // terminate B; B must later deliver its legitimate reply cleanly.
  std::optional<gr::ModuleEnd> endThrowA;
  std::optional<gr::ModuleEnd> endAsyncB;
  std::optional<gr::ModuleSettled> settledAsyncB;
  gr::ModuleCallId asyncBId = 0;
  const auto throwAId = runtime->start(
      "endThenThrow", {"user", ""}, "{}", {},
      [&](gr::ModuleEnd eA) {
        endThrowA = std::move(eA);
        asyncBId = runtime->start(
            "asyncB", {"user", ""}, "{}", {},
            [&](gr::ModuleEnd eB) { endAsyncB = std::move(eB); },
            [&](gr::ModuleSettled sB) { settledAsyncB = std::move(sB); });
      });
  CHECK(throwAId != 0);
  CHECK(asyncBId != 0);
  CHECK(endThrowA.has_value() && endThrowA->ok && endThrowA->json == "\"fromA\"");
  // B is still pending — A's post-end exception must not have finished B.
  CHECK(!endAsyncB.has_value());
  CHECK(!settledAsyncB.has_value());
  runtime->pump();
  CHECK(endAsyncB.has_value() && endAsyncB->ok && endAsyncB->json == "\"fromB\"");
  CHECK(settledAsyncB.has_value() && settledAsyncB->settled);
}

// ASTRA-R2-GR-3, ASTRA-R2-GR-16, ASTRA-R2-GR-18, ASTRA-R2-GR-19:
// End-to-end CLI integration against nodetool-graph-runner:
// 1) module-serve survives malformed UTF-8, overflowing 1e999, and raw NUL
//    request lines and replies with valid NDJSON for every line including a
//    subsequent valid request.
// 2) run --bundle <fifo> fails immediately without hanging on FIFO open.
// 3) run --exit-on-stdin-close with stdin=/dev/zero exits cleanly without hang.
void moduleServeAndCliIntegration(const std::vector<uint8_t>& bytecode, const fs::path& db) {
#if !defined(_WIN32) && defined(GR_RUNNER_CLI_PATH)
  const fs::path workDir = db.parent_path() / "cli-int";
  fs::create_directories(workDir);
  const fs::path manifestPath = workDir / "probe.manifest.json";
  const fs::path bytecodePath = workDir / "probe.bin";
  {
    std::ofstream m(manifestPath, std::ios::binary | std::ios::trunc);
    m << hashedManifest;
  }
  {
    std::ofstream b(bytecodePath, std::ios::binary | std::ios::trunc);
    b.write(reinterpret_cast<const char*>(bytecode.data()), static_cast<std::streamsize>(bytecode.size()));
  }

  auto runCli = [](const std::vector<std::string>& args, std::string_view stdinBytes,
                   const char* stdinFilePath, int timeoutMs, std::string& stdoutOut) -> int {
    int inPipe[2] = {-1, -1};
    int outPipe[2] = {-1, -1};
    if (stdinFilePath == nullptr && ::pipe(inPipe) != 0) return -1;
    if (::pipe(outPipe) != 0) {
      if (inPipe[0] >= 0) { (void)::close(inPipe[0]); (void)::close(inPipe[1]); }
      return -1;
    }
    int stdinFileFd = -1;
    if (stdinFilePath != nullptr) {
      stdinFileFd = ::open(stdinFilePath, O_RDONLY);
      if (stdinFileFd < 0) {
        (void)::close(outPipe[0]);
        (void)::close(outPipe[1]);
        return -1;
      }
    }
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, stdinFileFd >= 0 ? stdinFileFd : inPipe[0], STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&actions, outPipe[1], STDOUT_FILENO);
    if (inPipe[0] >= 0) posix_spawn_file_actions_addclose(&actions, inPipe[0]);
    if (inPipe[1] >= 0) posix_spawn_file_actions_addclose(&actions, inPipe[1]);
    if (stdinFileFd >= 0) posix_spawn_file_actions_addclose(&actions, stdinFileFd);
    posix_spawn_file_actions_addclose(&actions, outPipe[0]);
    posix_spawn_file_actions_addclose(&actions, outPipe[1]);

    std::vector<std::string> storage;
    storage.push_back(GR_RUNNER_CLI_PATH);
    for (const auto& a : args) storage.push_back(a);
    std::vector<char*> argv;
    for (auto& s : storage) argv.push_back(s.data());
    argv.push_back(nullptr);
#ifdef __APPLE__
    char** envp = *_NSGetEnviron();
#else
    char** envp = environ;
#endif
    pid_t pid = -1;
    const int spawnRc = ::posix_spawn(&pid, GR_RUNNER_CLI_PATH, &actions, nullptr, argv.data(), envp);
    posix_spawn_file_actions_destroy(&actions);
    if (inPipe[0] >= 0) (void)::close(inPipe[0]);
    if (stdinFileFd >= 0) (void)::close(stdinFileFd);
    (void)::close(outPipe[1]);
    if (spawnRc != 0 || pid <= 0) {
      if (inPipe[1] >= 0) (void)::close(inPipe[1]);
      (void)::close(outPipe[0]);
      return -1;
    }

    if (inPipe[1] >= 0) {
      size_t off = 0;
      while (off < stdinBytes.size()) {
        const ssize_t n = ::write(inPipe[1], stdinBytes.data() + off, stdinBytes.size() - off);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        off += static_cast<size_t>(n);
      }
      (void)::close(inPipe[1]);
    }

    const int flags = ::fcntl(outPipe[0], F_GETFL, 0);
    if (flags >= 0) {
      (void)::fcntl(outPipe[0], F_SETFL,
                    static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK)));
    }
    const auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
    bool childExited = false;
    int waitStatus = 0;
    std::array<char, 4096> buf{};
    for (;;) {
      struct pollfd pfd{outPipe[0], POLLIN, 0};
      const auto now = Clock::now();
      if (now >= deadline) {
        (void)::kill(pid, SIGKILL);
        (void)::waitpid(pid, &waitStatus, 0);
        (void)::close(outPipe[0]);
        return -2;
      }
      const int rem = static_cast<int>(std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count());
      (void)::poll(&pfd, 1, std::min(rem, 50));
      for (;;) {
        const ssize_t n = ::read(outPipe[0], buf.data(), buf.size());
        if (n > 0) {
          stdoutOut.append(buf.data(), static_cast<size_t>(n));
          continue;
        }
        break;
      }
      if (!childExited) {
        const pid_t w = ::waitpid(pid, &waitStatus, WNOHANG);
        if (w == pid) childExited = true;
      }
      if (childExited) {
        // Drain any remaining stdout bytes.
        for (;;) {
          const ssize_t n = ::read(outPipe[0], buf.data(), buf.size());
          if (n > 0) stdoutOut.append(buf.data(), static_cast<size_t>(n));
          else break;
        }
        break;
      }
    }
    (void)::close(outPipe[0]);
    return WIFEXITED(waitStatus) ? WEXITSTATUS(waitStatus) : -3;
  };

  // 1) ASTRA-R2-GR-3 & ASTRA-R2-GR-16: malformed UTF-8 + 1e999 + raw NUL + valid request.
  {
    std::string input;
    input += std::string("{\"procedure\":\"count\",\"input\":\"bad\xFFutf8\"}\n");
    input += "{\"procedure\":\"count\",\"input\":{},\"extra\":1e999}\n";
    static constexpr char kNulReq[] = "{\"procedure\":\"count\",\"input\":{}}\0trailing\n";
    input.append(kNulReq, sizeof(kNulReq) - 1);
    input += "{\"procedure\":\"count\",\"input\":{\"ok\":\"\\u0000\"}}\n";
    std::string out;
    const int rc = runCli({"module-serve", "--manifest", manifestPath.string(), "--bytecode", bytecodePath.string(),
                           "--database", db.string()},
                          input, nullptr, 15000, out);
    CHECK(rc == 0);
    std::vector<std::string> lines;
    size_t start = 0;
    while (start < out.size()) {
      const size_t nl = out.find('\n', start);
      if (nl == std::string::npos) {
        if (start < out.size()) lines.push_back(out.substr(start));
        break;
      }
      lines.push_back(out.substr(start, nl - start));
      start = nl + 1;
    }
    // Line 0: start banner; Lines 1..3: InvalidRequest replies; Line 4: valid ok=true reply.
    CHECK(lines.size() == 5);
    if (lines.size() == 5) {
      for (size_t i = 0; i < lines.size(); ++i) {
        CHECK(nlohmann::json::accept(lines[i]));
      }
      const auto r1 = nlohmann::json::parse(lines[1], nullptr, false);
      const auto r2 = nlohmann::json::parse(lines[2], nullptr, false);
      const auto r3 = nlohmann::json::parse(lines[3], nullptr, false);
      const auto r4 = nlohmann::json::parse(lines[4], nullptr, false);
      CHECK(r1.is_object() && r1["ok"] == false && r1["code"] == "InvalidRequest");
      CHECK(r2.is_object() && r2["ok"] == false && r2["code"] == "InvalidRequest");
      CHECK(r3.is_object() && r3["ok"] == false && r3["code"] == "InvalidRequest");
      CHECK(r4.is_object() && r4["ok"] == true && r4["value"] == 3);
    }
  }

  // 2) ASTRA-R2-GR-18: FIFO passed as --bundle is rejected immediately without blocking.
  {
    const fs::path fifoPath = workDir / "bundle.fifo";
    ::unlink(fifoPath.c_str());
    CHECK(::mkfifo(fifoPath.c_str(), 0600) == 0);
    std::string out;
    const int rc = runCli({"run", "--bundle", fifoPath.string(), "--bench-load", "--no-daemon", "--no-gpu",
                           "--no-media"},
                          "", nullptr, 5000, out);
    CHECK(rc == 2);
    ::unlink(fifoPath.c_str());
  }

  // 3) ASTRA-R2-GR-19: --exit-on-stdin-close with stdin=/dev/zero exits cleanly without hang.
  {
    const fs::path miniBundle = workDir / "mini.mjs";
    {
      std::ofstream f(miniBundle, std::ios::binary | std::ios::trunc);
      f << "globalThis.__nodetool = { types() { return Promise.resolve('{}'); } };\n";
    }
    std::string out;
    const int rc = runCli({"run", "--bundle", miniBundle.string(), "--bench-load", "--no-daemon", "--no-gpu",
                           "--no-media", "--exit-on-stdin-close"},
                          "", "/dev/zero", 10000, out);
    CHECK(rc == 0);
  }
#else
  (void)bytecode;
  (void)db;
#endif
}

}  // namespace

int main(int argc, char** argv) {
  const std::string which = argc > 1 ? argv[1] : "all";
  gr::runOnModuleStack([&] {
    const auto bytecode = gr::compileBundle(kModule, "probe.js");
    hashedManifest = withHash(kManifest, gr::moduleBytecodeHash(bytecode));
    const fs::path db = makeDatabase();
    if (which == "all" || which == "mismatch") mismatch(bytecode, db);
    if (which == "all" || which == "hash") hash(bytecode, db);
    if (which == "all" || which == "grant") grant(bytecode, db);
    if (which == "all" || which == "queryonly") queryOnly(bytecode, db);
    if (which == "all" || which == "cancel") cancel(bytecode, db, false);
    if (which == "all" || which == "shutdown") cancel(bytecode, db, true);
    if (which == "all" || which == "serial") serial(bytecode, db);
    if (which == "all" || which == "folders") folders(db);
    if (which == "all" || which == "jobguest") jobGuest();
    if (which == "all" || which == "passthrough") passthrough(bytecode, db);
    if (which == "all" || which == "afterreply") afterReply(bytecode, db);
    if (which == "all" || which == "settled") settled(bytecode, db);
    if (which == "all" || which == "reentrant") reentrantStartFromOnEnd(bytecode, db);
    if (which == "all" || which == "moduleserve") moduleServeAndCliIntegration(bytecode, db);
    fs::remove_all(db.parent_path());
  });
  std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
  return failures == 0 ? 0 : 1;
}
