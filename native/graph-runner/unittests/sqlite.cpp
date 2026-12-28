// Tests for the `sqlite` host capability (src/host/sqlite.cpp): CRUD, BLOB
// and BigInt round trips, transactions, errors as JavaScript errors,
// sqlite-vec KNN, and the directory grant. With a bundle argument it also
// runs the better-sqlite3 wrapper tests (unittests/sqlite-wrapper.test.mjs,
// bundled with guest/host/sqlite.mjs by esbuild).
//
//   gr_sqlite_tests [sqlite-wrapper-test.js]
#include "host/capabilities.h"
#include "host/sqlite.h"
#include "js/engine.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <mutex>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

namespace fs = std::filesystem;
namespace js = gr::js;

// native-rules #14: file-scope mutable test counters
int failures = 0;
int checks = 0;

#define CHECK(cond)                                                    \
  do {                                                                 \
    ++checks;                                                          \
    if (!(cond)) {                                                     \
      ++failures;                                                      \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__,      \
                   __LINE__, #cond);                                   \
    }                                                                  \
  } while (0)

// A fresh directory under the system temp directory, removed on scope exit.
struct TempDir {
  fs::path path;
  TempDir() {
    path = fs::temp_directory_path() / ("gr-sqlite-" + std::to_string(::getpid()) + "-" +
                                        std::to_string(counter()++));
    fs::remove_all(path);
    fs::create_directories(path);
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
  static int& counter() {
    // native-rules #14: function-local static mutable counter
    static int n = 0;
    return n;
  }
};

// An engine with __host.sqlite installed the way the kernel installs it.
struct Guest {
  std::unique_ptr<js::Engine> e = js::createQuickJsEngine();
  explicit Guest(const gr::HostOptions& options,
                 std::function<void(int)> busyWaitHook = {}) {
    if (busyWaitHook) gr::host::setSqliteBusyWaitHook(*e, std::move(busyWaitHook));
    js::Value host = e->object();
    for (const auto& capability : gr::host::capabilities()) {
      js::Value object = e->object();
      capability.install(*e, object, options);
      e->set(host, capability.name, object);
    }
    e->set(e->global(), "__host", host);
    e->evaluateScript(R"JS(
      globalThis.S = __host.sqlite;
      globalThis.problems = [];
      globalThis.expect = (cond, label) => { if (!cond) problems.push(label); };
      globalThis.thrown = (fn) => { try { fn(); return ""; } catch (e) { return e.message; } };
      globalThis.f32 = (a) => new Uint8Array(new Float32Array(a).buffer);
    )JS",
                      "prelude.js");
  }
  // Runs `body` and returns the labels of the failed expectations, or the
  // exception it threw.
  std::string run(const std::string& body) {
    try {
      e->evaluateScript("problems = [];\n" + body, "test.js");
      return e->toString(e->evaluateScript("problems.join('; ')", "result.js"));
    } catch (const js::JsError& err) {
      return std::string("threw: ") + err.what();
    }
  }
};

bool pass(const std::string& result) {
  if (!result.empty()) std::fprintf(stderr, "  %s\n", result.c_str());
  return result.empty();
}

void crudInMemory() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    S.exec(db, "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, score REAL); -- comment\n;");
    const ins = S.prepare(db, "INSERT INTO t (name, score) VALUES (?, ?)", false);
    expect(ins.reader === false && ins.readonly === false, "insert is a writer");
    expect(ins.params.length === 2 && ins.params[0] === null, "anonymous params");
    let info = S.run(ins.id, ["ada", 1.5], "sd", false);
    expect(info.changes === 1 && info.lastInsertRowid === 1, "first insert");
    info = S.run(ins.id, ["bob", null], "sn", false);
    expect(info.lastInsertRowid === 2, "second insert");
    const sel = S.prepare(db, "SELECT id, name, score FROM t WHERE id >= :min ORDER BY id", false);
    expect(sel.reader && sel.readonly, "select is a reader");
    expect(sel.params[0] === ":min", "named param keeps its prefix");
    expect(sel.columns.join() === "id,name,score", "column names");
    let cells = S.query(sel.id, [1], "d", false, 0);
    expect(JSON.stringify(cells) === '[1,"ada",1.5,2,"bob",null]', "all rows " + JSON.stringify(cells));
    cells = S.query(sel.id, [1], "d", false, 1);
    expect(cells.length === 3, "limit 1 returns one row");
    const upd = S.prepare(db, "UPDATE t SET score = ? WHERE name = ?", false);
    expect(S.run(upd.id, [7, "bob"], "ds", false).changes === 1, "update");
    const del = S.prepare(db, "DELETE FROM t WHERE id = ?", false);
    expect(S.run(del.id, [1], "d", false).changes === 1, "delete");
    // A statement that changed nothing reports 0 changes.
    expect(S.run(del.id, [1], "d", false).changes === 0, "no-op delete");
    expect(JSON.stringify(S.query(sel.id, [0], "d", false, 0)) === '[2,"bob",7]', "after update/delete");
    const pragma = S.prepare(db, "PRAGMA foreign_keys", true);
    expect(S.query(pragma.id, [], "", false, 0)[0] === 1, "foreign keys default on, as in better-sqlite3");
    S.finalize(sel.id);
    expect(thrown(() => S.query(sel.id, [1], "d", false, 0)).startsWith("TypeError: "), "finalized statement");
    S.close(db);
    expect(thrown(() => S.prepare(db, "SELECT 1", false)) === "TypeError: The database connection is not open", "closed db");
  )JS")));
}

void blobAndBigIntRoundTrip() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    S.exec(db, "CREATE TABLE b (k INTEGER, v BLOB)");
    const ins = S.prepare(db, "INSERT INTO b VALUES (?, ?)", false);
    const big = 9007199254740993n;  // 2^53 + 1, not a safe double
    const view = new Uint8Array([9, 0, 1, 255, 7]).subarray(1, 4);
    let info = S.run(ins.id, [String(big), view], "ib", true);
    expect(typeof info.lastInsertRowid === "bigint" && info.lastInsertRowid === 1n, "bigint rowid in safe mode");
    S.run(ins.id, ["-9223372036854775808", new Uint8Array(0)], "ib", false);
    const sel = S.prepare(db, "SELECT k, v, typeof(v) FROM b ORDER BY rowid", false);
    let cells = S.query(sel.id, [], "", true, 0);
    expect(cells[0] === big, "bigint read back exactly");
    expect(cells[1] instanceof Uint8Array && cells[1].join() === "0,1,255", "blob bytes " + cells[1]);
    expect(cells[3] === -9223372036854775808n, "int64 min");
    expect(cells[4] instanceof Uint8Array && cells[4].length === 0 && cells[5] === "blob", "empty blob stays a blob");
    cells = S.query(sel.id, [], "", false, 0);
    expect(typeof cells[0] === "number" && cells[0] === 9007199254740992, "number mode rounds like better-sqlite3");
    expect(thrown(() => S.run(ins.id, ["9223372036854775808", null], "in", false)).startsWith("RangeError: "),
           "bigint above int64 is a RangeError");
    const real = S.prepare(db, "SELECT typeof(?), typeof(?)", false);
    expect(S.query(real.id, [3, "3"], "di", false, 0).join() === "real,integer", "numbers bind as REAL, bigints as INTEGER");
  )JS")));
}

void transactions() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    S.exec(db, "CREATE TABLE t (x)");
    const ins = S.prepare(db, "INSERT INTO t VALUES (?)", false);
    const count = S.prepare(db, "SELECT count(*) FROM t", false);
    expect(S.inTransaction(db) === false, "autocommit");
    S.exec(db, "BEGIN");
    expect(S.inTransaction(db) === true, "in transaction");
    S.run(ins.id, [1], "d", false);
    S.exec(db, "ROLLBACK");
    expect(S.query(count.id, [], "", false, 0)[0] === 0, "rollback undoes the insert");
    S.exec(db, "BEGIN; INSERT INTO t VALUES (2); SAVEPOINT s; INSERT INTO t VALUES (3); ROLLBACK TO s; RELEASE s; COMMIT");
    expect(S.query(count.id, [], "", false, 0)[0] === 1, "savepoint rollback keeps the outer insert");
  )JS")));
}

void errorsSurfaceAsJavaScriptErrors() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    S.exec(db, "CREATE TABLE u (id TEXT PRIMARY KEY, n INTEGER NOT NULL)");
    const ins = S.prepare(db, "INSERT INTO u VALUES (?, ?)", false);
    S.run(ins.id, ["a", 1], "sd", false);
    let caught = null;
    try { S.run(ins.id, ["a", 2], "sd", false); } catch (e) { caught = e; }
    expect(caught instanceof Error, "an Error");
    expect(caught?.message === "SQLITE_CONSTRAINT_PRIMARYKEY: UNIQUE constraint failed: u.id", "constraint: " + caught?.message);
    expect(thrown(() => S.run(ins.id, ["b", null], "sn", false)).startsWith("SQLITE_CONSTRAINT_NOTNULL: "), "not null");
    expect(thrown(() => S.prepare(db, "SELEC 1", false)).startsWith("SQLITE_ERROR: "), "syntax error");
    expect(thrown(() => S.prepare(db, "SELECT 1; SELECT 2", false)) ===
           "RangeError: The supplied SQL string contains more than one statement", "two statements");
    expect(thrown(() => S.prepare(db, "  -- nothing\n", false)) ===
           "RangeError: The supplied SQL string contains no statements", "no statement");
    expect(thrown(() => S.query(ins.id, ["c", 1], "sd", false, 0)).startsWith("TypeError: This statement does not return data"),
           "query on a writer");
    expect(thrown(() => S.run(ins.id, ["c", 1, 2], "sdd", false)) === "RangeError: Too many parameter values were provided",
           "too many values");
    expect(thrown(() => S.exec(db, "INSERT INTO nope VALUES (1)")).startsWith("SQLITE_ERROR: no such table"), "exec error");
    // The connection still works after errors.
    expect(S.run(ins.id, ["c", 3], "sd", false).changes === 1, "usable after errors");
    const sel = S.prepare(db, "SELECT 1", false);
    for (const bad of [NaN, Infinity, -Infinity, 2 ** 31, -(2 ** 31) - 1, 1.5]) {
      expect(thrown(() => S.close(bad)).startsWith("RangeError: "), "close id " + bad);
      expect(thrown(() => S.exec(bad, "SELECT 1")).startsWith("RangeError: "), "exec db id " + bad);
      expect(thrown(() => S.prepare(bad, "SELECT 1", false)).startsWith("RangeError: "), "prepare db id " + bad);
      expect(thrown(() => S.run(bad, [], "", false)).startsWith("RangeError: "), "run statement id " + bad);
      expect(thrown(() => S.query(bad, [], "", false, 0)).startsWith("RangeError: "), "query statement id " + bad);
      expect(thrown(() => S.query(sel.id, [], "", false, bad)).startsWith("RangeError: "), "query limit " + bad);
      expect(thrown(() => S.open(":memory:", false, false, bad)).startsWith("RangeError: "), "open timeout " + bad);
    }
  )JS")));
}

void sqliteVecKnn() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    expect(thrown(() => S.exec(db, "CREATE VIRTUAL TABLE v USING vec0(e float[3])")).startsWith("SQLITE_ERROR: no such module"),
           "vec0 needs loadExtension");
    expect(thrown(() => S.loadExtension(db, "/usr/lib/libevil.so")).startsWith("SQLITE_ERROR: only the built-in"),
           "other extensions refused");
    S.loadExtension(db, "vec0");
    const version = S.prepare(db, "SELECT vec_version()", false);
    expect(S.query(version.id, [], "", false, 0)[0] === "v0.1.9", "sqlite-vec version");
    S.exec(db, "CREATE VIRTUAL TABLE v USING vec0(e float[3])");
    const ins = S.prepare(db, "INSERT INTO v (rowid, e) VALUES (?, ?)", false);
    S.run(ins.id, ["1", f32([1, 0, 0])], "ib", false);
    S.run(ins.id, ["2", f32([0, 1, 0])], "ib", false);
    S.run(ins.id, ["3", f32([0.9, 0.1, 0])], "ib", false);
    const knn = S.prepare(db, "SELECT rowid, distance FROM v WHERE e MATCH ? AND k = ? ORDER BY distance", false);
    const cells = S.query(knn.id, [f32([1, 0, 0]), 2], "bd", false, 0);
    expect(cells.length === 4 && cells[0] === 1 && cells[2] === 3, "nearest two: " + JSON.stringify(cells));
    expect(cells[1] === 0 && Math.abs(cells[3] - Math.hypot(0.1, 0.1)) < 1e-6, "L2 distances");
    // The load-extension SQL function is compiled out.
    expect(thrown(() => S.exec(db, "SELECT load_extension('x')")).startsWith("SQLITE_ERROR: no such function"),
           "no load_extension()");
  )JS")));
}

void pathsOutsideTheGrantAreRefused() {
  TempDir root;
  TempDir outside;
  fs::create_directories(root.path / "sub");
  fs::create_symlink(outside.path, root.path / "escape");
  { std::ofstream(outside.path / "victim.db") << ""; }
  fs::create_symlink(outside.path / "victim.db", root.path / "link.db");

  // Without a grant only in-memory databases open.
  {
    Guest g({});
    CHECK(pass(g.run(R"JS(
      expect(S.directory() === null, "no directory");
      expect(thrown(() => S.open("a.db", false, false, 0)).startsWith("SQLITE_CANTOPEN: database files are not granted"),
             "file refused without a grant");
      expect(thrown(() => S.open("/tmp/x.db", false, false, 0)).startsWith("SQLITE_CANTOPEN: "), "absolute refused");
      const db = S.open(":memory:", false, false, 0);
      expect(thrown(() => S.exec(db, "ATTACH '/tmp/gr-sqlite-attach.db' AS x")) !== "", "ATTACH refused without a grant");
      const tmp = S.open("", false, false, 0);  // anonymous temporary database
      S.exec(tmp, "CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    )JS")));
  }

  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();
  Guest g(options);
  const std::string canonical = fs::canonical(root.path).string();
  const std::string out = outside.path.string();
  g.e->set(g.e->global(), "ROOT", g.e->string(canonical));
  g.e->set(g.e->global(), "OUTSIDE", g.e->string(out));
  CHECK(pass(g.run(R"JS(
    expect(S.directory() === ROOT, "directory is the canonical grant");
    const db = S.open("data.db", false, false, 5000);
    S.exec(db, "PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    S.close(db);
    const again = S.open(ROOT + "/data.db", false, true, 5000);
    const q = S.prepare(again, "SELECT count(*) FROM t", false);
    expect(S.query(q.id, [], "", false, 0)[0] === 1, "absolute path inside the grant reopens the file");
    const nested = S.open("sub/../sub/n.db", false, false, 0);
    S.exec(nested, "CREATE TABLE n (x)");
    const refused = (name) => thrown(() => S.open(name, false, false, 0));
    expect(refused("../escape.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "dot-dot");
    expect(refused("sub/../../escape.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "nested dot-dot");
    expect(refused(OUTSIDE + "/abs.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "absolute outside");
    expect(refused("escape/x.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "symlinked directory");
    expect(refused("link.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "symlinked file");
    expect(refused(ROOT).startsWith("SQLITE_CANTOPEN: database path is outside"), "the directory itself");
    expect(refused("file:x.db?mode=rwc").startsWith("SQLITE_CANTOPEN: URI filenames"), "URI filename");
    expect(refused("missing/x.db") === "TypeError: Cannot open database because the directory does not exist", "missing dir");
    expect(thrown(() => S.open("absent.db", false, true, 0)).startsWith("SQLITE_CANTOPEN: "), "fileMustExist");
    // SQL cannot reach outside either: ATTACH and VACUUM INTO go through the
    // sandbox VFS. `nested` was opened with SQLITE_OPEN_CREATE, which ATTACH
    // inherits, so only the sandbox stops these.
    const refusedSql = (sql) => thrown(() => S.exec(nested, sql));
    expect(refusedSql("ATTACH '" + OUTSIDE + "/att.db' AS a").startsWith("SQLITE_"), "ATTACH outside refused");
    expect(refusedSql("ATTACH '" + ROOT + "/escape/att.db' AS a").startsWith("SQLITE_"), "ATTACH through symlink refused");
    expect(refusedSql("ATTACH '../att.db' AS a").startsWith("SQLITE_"), "relative ATTACH outside refused");
    expect(refusedSql("VACUUM INTO '" + OUTSIDE + "/copy.db'").startsWith("SQLITE_"), "VACUUM INTO outside refused");
    S.exec(nested, "ATTACH 'inside.db' AS a; CREATE TABLE a.t (x); DETACH a");
    S.exec(nested, "VACUUM INTO 'copy.db'");
    S.exec(again, "VACUUM");
  )JS")));
  CHECK(fs::exists(root.path / "data.db"));
  CHECK(fs::exists(root.path / "sub" / "n.db"));
  CHECK(fs::exists(root.path / "copy.db"));
  CHECK(fs::exists(root.path / "inside.db"));
  CHECK(!fs::exists(root.path.parent_path() / "att.db"));
  CHECK(!fs::exists(outside.path / "abs.db"));
  CHECK(!fs::exists(outside.path / "att.db"));
  CHECK(!fs::exists(outside.path / "copy.db"));
  CHECK(!fs::exists(outside.path / "x.db"));
  CHECK(fs::file_size(outside.path / "victim.db") == 0);
}

// The grant named through a symlink, as $TMPDIR is below /var -> /private/var
// on macOS: an absolute path in the named spelling opens, and a link below the
// grant that leaves it is still refused.
void grantNamedThroughASymlink() {
  TempDir base;
  TempDir outside;
  fs::create_directories(base.path / "real");
  fs::create_directory_symlink(base.path / "real", base.path / "named");
  fs::create_symlink(outside.path, base.path / "real" / "escape");
  gr::HostOptions options;
  options.sqliteDirectory = (base.path / "named").string() + "/";
  Guest g(options);
  g.e->set(g.e->global(), "NAMED", g.e->string((base.path / "named").string()));
  CHECK(pass(g.run(R"JS(
    const db = S.open(NAMED + "/a.db", false, false, 0);
    S.exec(db, "CREATE TABLE t (x)");
    const refused = (name) => thrown(() => S.open(name, false, false, 0));
    expect(refused(NAMED + "/../a.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "dot-dot");
    expect(refused(NAMED + "/escape/x.db").startsWith("SQLITE_CANTOPEN: database path is outside"), "symlinked directory");
    expect(refused(NAMED).startsWith("SQLITE_CANTOPEN: database path is outside"), "the directory itself");
  )JS")));
  CHECK(fs::exists(base.path / "real" / "a.db"));
  CHECK(!fs::exists(outside.path / "x.db"));
}

// A database that another live process serves, named by `database` in the
// writer.lock of its folder, opens for no guest (daemon.md section 10).
void managedDatabaseIsRefused() {
  TempDir base;
  const fs::path dir = fs::canonical(base.path);
  const auto record = [&dir](long long pid, const std::string& database) {
    std::ofstream out(dir / "writer.lock", std::ios::binary | std::ios::trunc);
    out << "{\"pid\":" << pid << ",\"acquiredAtMs\":1,\"instanceId\":\"i\",\"appName\":\"nodetool-daemon\"";
    if (!database.empty()) out << ",\"database\":\"" << database << "\"";
    out << "}";
  };
  // A process id that no process has: a child that ended and was reaped.
  const pid_t ended = ::fork();
  if (ended == 0) ::_exit(0);
  int status = 0;
  CHECK(ended > 0 && ::waitpid(ended, &status, 0) == ended);

  gr::HostOptions options;
  options.sqliteDirectory = dir.string() + "/";
  Guest g(options);
  g.e->set(g.e->global(), "DIR", g.e->string(dir.string()));
  const std::string body = R"JS(
    const opens = (name) => thrown(() => S.close(S.open(DIR + "/" + name, false, false, 0)));
    const attach = (name) => thrown(() => {
      const db = S.open(DIR + "/other.db", false, false, 0);
      try { S.exec(db, "ATTACH '" + DIR + "/" + name + "' AS m; CREATE TABLE IF NOT EXISTS m.t (x)"); } finally { S.close(db); }
    });
    globalThis.probe = () => JSON.stringify({main: opens("nodetool.sqlite3"), other: opens("other.db"),
      wal: opens("nodetool.sqlite3-wal"), attach: attach("nodetool.sqlite3")});
  )JS";
  CHECK(pass(g.run(body)));
  const auto probe = [&g] { return g.e->toString(g.e->evaluateScript("probe()", "probe.js")); };
  const auto has = [](const std::string& text, const char* part) { return text.find(part) != std::string::npos; };
  const char* allFree = R"({"main":"","other":"","wal":"","attach":""})";

  // No record: every file opens.
  CHECK(probe() == allFree);

  // A live holder that is not this process: the database, its log and an ATTACH are refused.
  record(::getppid(), "nodetool.sqlite3");
  const std::string held = probe();
  std::fprintf(stderr, "  held: %s\n", held.c_str());
  CHECK(has(held, R"("main":"SQLITE_CANTOPEN: database is served by another process (nodetool-daemon, PID )"));
  CHECK(has(held, "and opens only through it"));
  CHECK(has(held, R"("other":"")"));
  CHECK(!has(held, R"("wal":"")"));
  CHECK(!has(held, R"("attach":"")"));

  // The process that holds the record is the one that serves the file.
  record(::getpid(), "nodetool.sqlite3");
  CHECK(probe() == allFree);
  // A holder that ended serves nothing.
  record(ended, "nodetool.sqlite3");
  CHECK(probe() == allFree);
  // A record without `database` (a Node server, an older app) excludes nothing.
  record(::getppid(), "");
  CHECK(probe() == allFree);
  // The record names a file of its own folder, never a path.
  record(::getppid(), "../elsewhere/other.db");
  const std::string byName = probe();
  CHECK(has(byName, R"("main":"")") && !has(byName, R"("other":"")"));
}

// If cell conversion throws mid-query, the statement must still be reset so
// it does not leak an active SQLite read lock or block subsequent DDL/queries.
void queryResetsStatementOnException() {
  Guest g({});
  CHECK(pass(g.run(R"JS(
    const db = S.open(":memory:", false, false, 5000);
    S.exec(db, "CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1), (2), (3);");
    const sel = S.prepare(db, "SELECT id FROM t ORDER BY id", false);

    // Force a JS exception inside cell() on the second row while sqlite3_step
    // holds an active read cursor on table t.
    const RealBigInt = globalThis.BigInt;
    let calls = 0;
    globalThis.BigInt = (v) => {
      if (++calls === 2) throw new Error("boom during cell");
      return RealBigInt(v);
    };
    let caught = "";
    try {
      S.query(sel.id, [], "", true, 0);
    } catch (e) {
      caught = String(e.message);
    } finally {
      globalThis.BigInt = RealBigInt;
    }
    expect(caught.includes("boom during cell"), "propagated cell exception: " + caught);

    // Statement must be cleanly reset: re-querying returns all rows from row 1.
    const rows = S.query(sel.id, [], "", false, 0);
    expect(JSON.stringify(rows) === "[1,2,3]", "statement reusable after exception: " + JSON.stringify(rows));
    expect(JSON.stringify(rows.columns) === '["id"]', "columns metadata intact");

    // SOL-GR-2: re-entrant JS inside BigInt must not be able to close the
    // database, finalize the active statement, or recursively execute it while
    // StatementResetGuard holds the handle.
    let closeErr = "";
    let finalizeErr = "";
    let reenterErr = "";
    calls = 0;
    globalThis.BigInt = (v) => {
      if (++calls === 2) {
        try { S.close(db); } catch (e) { closeErr = String(e.message); }
        try { S.finalize(sel.id); } catch (e) { finalizeErr = String(e.message); }
        try { S.query(sel.id, [], "", false, 0); } catch (e) { reenterErr = String(e.message); }
        throw new Error("boom after reentrancy attempts");
      }
      return RealBigInt(v);
    };
    caught = "";
    try {
      S.query(sel.id, [], "", true, 0);
    } catch (e) {
      caught = String(e.message);
    } finally {
      globalThis.BigInt = RealBigInt;
    }
    expect(closeErr.includes("SQLITE_BUSY"), "close rejected while statement active: " + closeErr);
    expect(finalizeErr.includes("SQLITE_BUSY"), "finalize rejected while statement active: " + finalizeErr);
    expect(reenterErr.includes("SQLITE_BUSY"), "reentrant query rejected while statement active: " + reenterErr);
    expect(caught.includes("boom after reentrancy attempts"), "propagated reentrancy exception: " + caught);

    // After unwinding, the active flag is released and statement + db remain usable.
    const rowsAfterReenter = S.query(sel.id, [], "", false, 0);
    expect(JSON.stringify(rowsAfterReenter) === "[1,2,3]", "statement still usable after reentrancy rejection");

    // Also test BigInt reentrancy during S.run() (lastInsertRowid conversion).
    const ins = S.prepare(db, "INSERT INTO t VALUES (?)", false);
    let runCloseErr = "";
    globalThis.BigInt = (v) => {
      try { S.close(db); } catch (e) { runCloseErr = String(e.message); }
      return RealBigInt(v);
    };
    try {
      S.run(ins.id, [4], "d", true);
    } finally {
      globalThis.BigInt = RealBigInt;
    }
    expect(runCloseErr.includes("SQLITE_BUSY"), "close rejected during run() BigInt: " + runCloseErr);
    S.finalize(ins.id);

    // Trigger the exception again, then immediately run DDL (DROP TABLE) on the
    // same connection: an un-reset active statement would fail with SQLITE_LOCKED.
    calls = 0;
    globalThis.BigInt = (v) => {
      if (++calls === 2) throw new Error("boom second time");
      return RealBigInt(v);
    };
    caught = "";
    try {
      S.query(sel.id, [], "", true, 0);
    } catch (e) {
      caught = String(e.message);
    } finally {
      globalThis.BigInt = RealBigInt;
    }
    expect(caught.includes("boom second time"), "second cell exception: " + caught);
    expect(thrown(() => S.exec(db, "DROP TABLE t")) === "", "no leaked read lock blocking DROP TABLE");
    S.finalize(sel.id);
    S.close(db);
    S.finalize(sel.id);
    S.close(db);
  )JS")));
}

// MIG-LOCK-6: same-directory and intra-root symlinks must be refused with
// SQLITE_CANTOPEN_SYMLINK before weakly_canonical() can dereference them.
void sameDirectorySymlinkIsRefused() {
  TempDir root;
  fs::create_directories(root.path / "sub");
  {
    std::ofstream out(root.path / "real.db", std::ios::binary);
    out << "untouched";
  }
  fs::create_symlink(root.path / "real.db", root.path / "same_dir_link.db");
  fs::create_symlink("real.db", root.path / "rel_link.db");
  fs::create_symlink(root.path / "sub", root.path / "sublink");
  fs::create_symlink("nonexistent_target.db", root.path / "dangling.db");

  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();
  Guest g(options);
  const std::string canonical = fs::canonical(root.path).string();
  g.e->set(g.e->global(), "ROOT", g.e->string(canonical));
  CHECK(pass(g.run(R"JS(
    const refused = (name) => thrown(() => S.open(name, false, false, 0));
    expect(refused("same_dir_link.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "same-dir abs symlink refused: " + refused("same_dir_link.db"));
    expect(refused("rel_link.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "same-dir rel symlink refused: " + refused("rel_link.db"));
    expect(refused(ROOT + "/same_dir_link.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "absolute same-dir symlink refused: " + refused(ROOT + "/same_dir_link.db"));
    expect(refused("sublink/inner.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "intra-root dir symlink refused: " + refused("sublink/inner.db"));
    expect(refused("sublink/../other.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "symlink with dot-dot refused: " + refused("sublink/../other.db"));
    expect(refused("dangling.db").startsWith("SQLITE_CANTOPEN_SYMLINK:"),
           "dangling intra-root symlink refused: " + refused("dangling.db"));
  )JS")));

  // Verify the real target file was never modified or overwritten.
  std::ifstream in(root.path / "real.db", std::ios::binary);
  const std::string contents((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  CHECK(contents == "untouched");
  CHECK(!fs::exists(root.path / "sub" / "inner.db"));
  CHECK(!fs::exists(root.path / "other.db"));
  CHECK(!fs::exists(root.path / "nonexistent_target.db"));
}

// MIG-LOCK-2: opening with a positive busy timeout (or setting PRAGMA
// busy_timeout BEFORE PRAGMA journal_mode = WAL) waits out a transient reader
// on a rollback-journal database instead of failing immediately with SQLITE_BUSY.
void busyTimeoutBeforeWalWaitsOutReader() {
  TempDir root;
  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();

  // Seed a rollback-journal database.
  {
    Guest seed(options);
    CHECK(pass(seed.run(R"JS(
      const db = S.open("wal_test.db", false, false, 0);
      S.exec(db, "PRAGMA journal_mode = DELETE; CREATE TABLE p (x INT); INSERT INTO p VALUES (1);");
      S.close(db);
    )JS")));
  }

  // Stack-owned release/acquire flags shared between the test thread and the
  // reader thread; `reader` is joined before function exit (ASTRA-R3-GR-20).
  std::atomic<bool> lockHeld{false};
  std::atomic<bool> releaseLock{false};
  std::thread reader([&] {
    Guest r(options);
    const std::string res = r.run(R"JS(
      const db = S.open("wal_test.db", false, true, 0);
      S.exec(db, "BEGIN DEFERRED");
      const q = S.prepare(db, "SELECT x FROM p", false);
      S.query(q.id, [], "", false, 0);
      S.finalize(q.id);
      globalThis.__db = db;
    )JS");
    if (res != "ok") std::fprintf(stderr, "reader setup failed: %s\n", res.c_str());
    lockHeld.store(true, std::memory_order_release);
    while (!releaseLock.load(std::memory_order_acquire)) {
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    (void)r.run("S.exec(globalThis.__db, 'ROLLBACK'); S.close(globalThis.__db);");
  });

  while (!lockHeld.load(std::memory_order_acquire)) {
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }

  // Zero timeout fails immediately on PRAGMA journal_mode = WAL.
  {
    Guest zero(options);
    CHECK(pass(zero.run(R"JS(
      const db = S.open("wal_test.db", false, true, 0);
      const err = thrown(() => S.exec(db, "PRAGMA journal_mode = WAL"));
      expect(err.startsWith("SQLITE_BUSY"), "zero timeout fails on locked rollback DB: " + err);
      S.close(db);
    )JS")));
  }

  // Trigger reader release in ~150 ms, then open with timeout=5000 and switch to WAL.
  releaseLock.store(true, std::memory_order_release);
  {
    Guest waiting(options);
    CHECK(pass(waiting.run(R"JS(
      const db = S.open("wal_test.db", false, true, 5000);
      S.exec(db, "PRAGMA journal_mode = WAL");
      const q = S.prepare(db, "PRAGMA journal_mode", true);
      const mode = S.query(q.id, [], "", false, 0)[0];
      expect(String(mode).toLowerCase() === "wal", "switched to WAL after waiting: " + mode);
      S.finalize(q.id);
      S.close(db);
    )JS")));
  }
  reader.join();
}

// Helper verifying that a registered connection waiting inside `busyWait`
// under a held reader lock is interrupted promptly by `interruptAll()`.
// Synchronizes strictly on confirmed entry into the registered busy handler
// (zero timing sleeps) and asserts reader setup via Guest::run()'s "" success
// convention (ASTRA-R4-GR-12).
void runRegisteredContentionCancelTest(const std::string& dbName,
                                       const std::string& setupBundleSource,
                                       const std::string& waitScript) {
  TempDir root;
  gr::HostOptions seedOpts;
  seedOpts.sqliteDirectory = root.path.string();
  {
    Guest seed(seedOpts);
    CHECK(pass(seed.run("const db = S.open(\"" + dbName +
                        "\", false, false, 0);"
                        "S.exec(db, \"PRAGMA journal_mode = DELETE; CREATE TABLE p (x INT); INSERT INTO p VALUES (1);\");"
                        "S.close(db);")));
  }

  // Stack-owned synchronization shared between test thread and reader thread;
  // `reader` is joined on every return path before these leave scope.
  std::mutex readerMu;
  std::condition_variable readerCv;
  bool readerReady = false;
  bool releaseReader = false;
  std::string readerSetupError;
  std::thread reader([&] {
    Guest r(seedOpts);
    const std::string res = r.run("const db = S.open(\"" + dbName +
                                  "\", false, true, 0);"
                                  "S.exec(db, \"BEGIN DEFERRED\");"
                                  "const q = S.prepare(db, \"SELECT x FROM p\", false);"
                                  "S.query(q.id, [], \"\", false, 0);"
                                  "S.finalize(q.id);"
                                  "globalThis.__db = db;");
    {
      std::lock_guard lock(readerMu);
      readerSetupError = res;
      readerReady = true;
    }
    readerCv.notify_all();
    {
      std::unique_lock lock(readerMu);
      readerCv.wait(lock, [&] { return releaseReader; });
    }
    if (res.empty()) {
      (void)r.run("S.exec(globalThis.__db, 'ROLLBACK'); S.close(globalThis.__db);");
    }
  });

  {
    std::unique_lock lock(readerMu);
    readerCv.wait(lock, [&] { return readerReady; });
  }
  CHECK(pass(readerSetupError));
  if (!readerSetupError.empty()) {
    {
      std::lock_guard lock(readerMu);
      releaseReader = true;
    }
    readerCv.notify_all();
    reader.join();
    return;
  }

  auto connections = std::make_shared<gr::SqliteConnections>();
  gr::HostOptions modOpts;
  modOpts.sqliteDirectory = root.path.string();
  modOpts.sqliteConnections = connections;

  // Synchronization shared between guest thread's registered busyWait hook and
  // the canceller thread; canceller waits for confirmed busy-handler entry
  // before invoking interruptAll() and is always joined before scope exit.
  std::mutex cancelMu;
  std::condition_variable cancelCv;
  bool enteredBusyWait = false;
  bool interruptDone = false;
  bool cancelAborted = false;
  std::atomic<int> busyHits{0};

  std::thread canceller([&] {
    std::unique_lock lock(cancelMu);
    cancelCv.wait(lock, [&] { return enteredBusyWait || cancelAborted; });
    if (!enteredBusyWait) return;
    lock.unlock();
    connections->interruptAll();
    lock.lock();
    interruptDone = true;
    cancelCv.notify_all();
  });

  const auto t0 = std::chrono::steady_clock::now();
  {
    Guest waiting(modOpts, [&](int count) {
      busyHits.fetch_add(1, std::memory_order_relaxed);
      if (count == 0) {
        std::unique_lock lock(cancelMu);
        enteredBusyWait = true;
        cancelCv.notify_all();
        cancelCv.wait(lock, [&] { return interruptDone || cancelAborted; });
      }
    });
    if (!setupBundleSource.empty()) {
      try {
        waiting.e->evaluateScript(setupBundleSource, "sqlite-wrapper-test.js");
      } catch (const js::JsError& err) {
        std::fprintf(stderr, "  wrapper setup threw: %s\n", err.what());
        CHECK(false);
      }
    }
    CHECK(pass(waiting.run(waitScript)));
  }
  const auto elapsedMs =
      std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
  {
    std::lock_guard lock(cancelMu);
    cancelAborted = true;
  }
  cancelCv.notify_all();
  canceller.join();
  {
    std::lock_guard lock(readerMu);
    releaseReader = true;
  }
  readerCv.notify_all();
  reader.join();

  CHECK(enteredBusyWait);
  CHECK(interruptDone);
  CHECK(busyHits.load() >= 1);
  CHECK(elapsedMs < 3000);
}

// ASTRA-R3-GR-12 / ASTRA-R4-GR-12: a registered connection opened with a 30s
// timeout uses the interruptible busyWait handler (not PRAGMA busy_timeout),
// so interruptAll() cancels a pending WAL transition promptly once busyWait
// has entered contention.
void registeredConnectionWalCancelInterruptsPromptly() {
  runRegisteredContentionCancelTest(
      "wal_cancel.db", {},
      R"JS(
        const db = S.open("wal_cancel.db", false, true, 30000);
        const err = thrown(() => S.exec(db, "PRAGMA journal_mode = WAL"));
        expect(err.startsWith("SQLITE_INTERRUPT") || err.startsWith("SQLITE_BUSY"),
               "WAL transition interrupted promptly: " + err);
        S.close(db);
      )JS");
}

// ASTRA-R4-GR-12: exercise the guest `node:sqlite` DatabaseSync migration
// adapter path (used by documents.migrate / SQLiteMigrationAdapter and
// openModelRepository) under confirmed busy-handler contention for both WAL
// setup and migration DDL execution.
void migrationAdapterWalCancelInterruptsPromptly(const std::string& bundle) {
  std::ifstream in(bundle, std::ios::binary);
  CHECK(in.good());
  if (!in.good()) return;
  std::string source((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  runRegisteredContentionCancelTest(
      "wal_cancel_adapter.db", source,
      R"JS(
        const db = new globalThis.__DatabaseSync("wal_cancel_adapter.db", { timeout: 30000 });
        let caught = null;
        try {
          db.exec("PRAGMA journal_mode = WAL");
        } catch (err) {
          caught = err;
        } finally {
          db.close();
        }
        expect(caught !== null && caught.code === "ERR_SQLITE_ERROR" &&
               (caught.errstr === "SQLITE_INTERRUPT" || caught.errstr === "SQLITE_BUSY"),
               "DatabaseSync WAL transition interrupted: " + (caught ? caught.code + ":" + caught.errstr + ":" + caught.message : "none"));
      )JS");
  runRegisteredContentionCancelTest(
      "wal_cancel_migrate_ddl.db", source,
      R"JS(
        const db = new globalThis.__DatabaseSync("wal_cancel_migrate_ddl.db", { timeout: 30000 });
        let caught = null;
        try {
          db.exec("CREATE TABLE _nodetool_migrations (version TEXT PRIMARY KEY)");
        } catch (err) {
          caught = err;
        } finally {
          db.close();
        }
        expect(caught !== null && caught.code === "ERR_SQLITE_ERROR" &&
               (caught.errstr === "SQLITE_INTERRUPT" || caught.errstr === "SQLITE_BUSY"),
               "DatabaseSync migration DDL interrupted: " + (caught ? caught.code + ":" + caught.errstr + ":" + caught.message : "none"));
      )JS");
}

// Verifies that __host.sqlite.serialize() produces a valid SQLite database
// image that reopens cleanly as a file database with identical tables and rows,
// and that registered custom functions clean up cleanly when the engine drops.
void serializeRoundTripsToFreshDatabase() {
  TempDir root;
  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();
  std::vector<uint8_t> image;
  {
    Guest g(options);
    CHECK(pass(g.run(R"JS(
      const db = S.open(":memory:", false, false, 5000);
      S.exec(db, "CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER); INSERT INTO kv VALUES ('alpha', 7), ('beta', 42);");
      S.registerFunction(db, "triple", 1, true, false, false, (x) => ["d", x * 3]);
      const q = S.prepare(db, "SELECT triple(v) FROM kv WHERE k = 'beta'", false);
      expect(S.query(q.id, [], "", false, 0)[0] === 126, "custom host function");
      globalThis.__serialized = S.serialize(db, "main");
      // Intentionally leave `db` open with registered function to verify
      // Engine::addContextCleanup tears down callbacks before JS_FreeContext.
    )JS")));
    image = g.e->toBytes(g.e->get(g.e->global(), "__serialized"));
  }
  CHECK(image.size() >= 4096);
  const fs::path dumpFile = root.path / "serialized.db";
  {
    std::ofstream out(dumpFile, std::ios::binary | std::ios::trunc);
    out.write(reinterpret_cast<const char*>(image.data()), static_cast<std::streamsize>(image.size()));
    CHECK(out.good());
  }
  Guest reopened(options);
  CHECK(pass(reopened.run(R"JS(
    const db = S.open("serialized.db", true, true, 5000);
    const q = S.prepare(db, "SELECT k, v FROM kv ORDER BY k", false);
    expect(JSON.stringify(S.query(q.id, [], "", false, 0)) === '["alpha",7,"beta",42]', "reopened serialized rows");
    S.close(db);
  )JS")));
}

// ASTRA-F-CPP-3: a Database whose scalar and aggregate callbacks close over
// the Database itself must still be collectible by GC (triggering
// FinalizationRegistry -> S.close(id)) without an explicit db.close().
void selfReferencingCallbacksDoNotPinDatabase(const std::string& bundle) {
  std::ifstream in(bundle, std::ios::binary);
  CHECK(in.good());
  if (!in.good()) return;
  std::string source((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  TempDir root;
  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();
  Guest g(options);
  try {
    g.e->evaluateScript(source, bundle);
  } catch (const js::JsError& err) {
    std::fprintf(stderr, "  bundle threw: %s\n", err.what());
    CHECK(false);
    return;
  }
  CHECK(pass(g.run(R"JS(
    const origOpen = S.open;
    let openedId = -1;
    S.open = (...args) => {
      openedId = origOpen(...args);
      return openedId;
    };
    (() => {
      const db = new globalThis.__Database(":memory:");
      db.exec("CREATE TABLE nums (v INTEGER); INSERT INTO nums VALUES (2), (3);");
      // Both callbacks intentionally close over `db` to form a cycle.
      db.function("selfAdd", (x) => (db.open ? x + 10 : -1));
      db.aggregate("selfSum", {
        start: 0,
        step: (acc, v) => (db.open ? acc + v : -1),
        result: (acc) => (db.open ? acc : -1)
      });
      expect(db.prepare("SELECT selfAdd(5)").pluck().get() === 15, "self-referencing scalar works");
      expect(db.prepare("SELECT selfSum(v) FROM nums").pluck().get() === 5, "self-referencing aggregate works");
      // Intentionally drop `db` without calling db.close().
    })();
    S.open = origOpen;
    globalThis.__leakedDbId = openedId;
    expect(openedId > 0, "captured opened db id");
  )JS")));
  // Force full GC and drain FinalizationRegistry cleanup jobs.
  for (int i = 0; i < 4; ++i) {
    g.e->collectGarbage();
    g.e->drainJobs();
  }
  CHECK(pass(g.run(R"JS(
    expect(thrown(() => S.prepare(globalThis.__leakedDbId, "SELECT 1", false)) ===
           "TypeError: The database connection is not open",
           "self-referencing db closed by FinalizationRegistry after GC");
  )JS")));
}

// The better-sqlite3 wrapper (guest/host/sqlite.mjs) and the sqlite-vec
// module, bundled with their test script.
void wrapper(const std::string& bundle) {
  std::ifstream in(bundle, std::ios::binary);
  CHECK(in.good());
  if (!in.good()) return;
  std::string source((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  TempDir root;
  gr::HostOptions options;
  options.sqliteDirectory = root.path.string();
  Guest g(options);
  try {
    g.e->evaluateScript(source, bundle);
    const std::string result = g.e->toString(g.e->evaluateScript("globalThis.wrapperResult", "result.js"));
    if (result != "ok") std::fprintf(stderr, "  %s\n", result.c_str());
    CHECK(result == "ok");
  } catch (const js::JsError& err) {
    std::fprintf(stderr, "  threw: %s\n", err.what());
    CHECK(false);
  }
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::pair<const char*, std::function<void()>>> tests = {
      {"crudInMemory", crudInMemory},
      {"blobAndBigIntRoundTrip", blobAndBigIntRoundTrip},
      {"transactions", transactions},
      {"errorsSurfaceAsJavaScriptErrors", errorsSurfaceAsJavaScriptErrors},
      {"sqliteVecKnn", sqliteVecKnn},
      {"pathsOutsideTheGrantAreRefused", pathsOutsideTheGrantAreRefused},
      {"grantNamedThroughASymlink", grantNamedThroughASymlink},
      {"managedDatabaseIsRefused", managedDatabaseIsRefused},
      {"sameDirectorySymlinkIsRefused", sameDirectorySymlinkIsRefused},
      {"busyTimeoutBeforeWalWaitsOutReader", busyTimeoutBeforeWalWaitsOutReader},
      {"registeredConnectionWalCancelInterruptsPromptly", registeredConnectionWalCancelInterruptsPromptly},
      {"queryResetsStatementOnException", queryResetsStatementOnException},
      {"serializeRoundTripsToFreshDatabase", serializeRoundTripsToFreshDatabase},
  };
  if (argc > 1) {
    tests.emplace_back("wrapper", [bundle = std::string(argv[1])] { wrapper(bundle); });
    tests.emplace_back("selfReferencingCallbacksDoNotPinDatabase",
                       [bundle = std::string(argv[1])] { selfReferencingCallbacksDoNotPinDatabase(bundle); });
    tests.emplace_back("migrationAdapterWalCancelInterruptsPromptly",
                       [bundle = std::string(argv[1])] { migrationAdapterWalCancelInterruptsPromptly(bundle); });
  }
  for (const auto& [name, fn] : tests) {
    int before = failures;
    fn();
    std::fprintf(stderr, "%s %s\n", failures == before ? "PASS" : "FAIL", name);
  }
  std::fprintf(stderr, "%d checks, %d failed\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
