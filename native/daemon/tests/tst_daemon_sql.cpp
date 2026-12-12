// tst_daemon_sql (daemon-generic-store.md T8 & section 7.2):
// Guarded sql.v1 capability: read-lane concurrency & query_only check,
// sql.exec with RETURNING and events, sql.batch rollback on error, sql.tx.*
// commit/rollback/savepoint, forced rollback on disconnect, idle timeout and
// max duration timeout with sqlite3_interrupt, automatic SQLite rollback on
// constraint failure, BLOB round-trip, SQLite error code fidelity, and
// authorizer + untrusted session refusals.
#include "daemon_test.h"

#include "nodetool/daemon/wire/frame.h"
#include "save_sql.h"
#include "sql_store.h"
#include "store_common.h"

#include <sqlite3.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <fstream>
#include <future>
#include <string>
#include <thread>
#include <vector>

using namespace dt;
using wire::ErrorCode;

namespace {

wire::Response ask(Raw& raw, const std::string& method, Json params = Json::object(), std::string* payload = nullptr) {
    return raw.response(raw.request(method, std::move(params)), nullptr, payload);
}

std::string why(const wire::Response& reply) { return reply.error ? reply.error->message : std::string("ok"); }

std::string base64OfBytes(const std::vector<std::uint8_t>& bytes) {
    static constexpr char kAlpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    for (std::size_t i = 0; i < bytes.size(); i += 3) {
        const std::uint32_t a = bytes[i];
        const std::uint32_t b = (i + 1 < bytes.size()) ? bytes[i + 1] : 0;
        const std::uint32_t c = (i + 2 < bytes.size()) ? bytes[i + 2] : 0;
        const std::uint32_t t = (a << 16U) | (b << 8U) | c;
        out.push_back(kAlpha[(t >> 18U) & 0x3FU]);
        out.push_back(kAlpha[(t >> 12U) & 0x3FU]);
        out.push_back(i + 1 < bytes.size() ? kAlpha[(t >> 6U) & 0x3FU] : '=');
        out.push_back(i + 2 < bytes.size() ? kAlpha[t & 0x3FU] : '=');
    }
    return out;
}

void capabilityAndGrants() {
    const Fixture f = makeFixture("sql-cap", 1);
    auto keeper = connect(f.database);

    // Trusted session sees both sql.v1 and store.generic.v1.
    Raw trusted = Raw::open(f.database);
    const auto& caps = trusted.welcome.capabilities;
    require(std::find(caps.begin(), caps.end(), "sql.v1") != caps.end(), "trusted welcome advertises sql.v1");
    require(std::find(caps.begin(), caps.end(), "store.generic.v1") != caps.end(), "trusted welcome advertises store.generic.v1");

    // Untrusted mini session does NOT see sql.v1, cannot request want:["sql.v1"], and gets GrantDenied on all sql.*.
    const fs::path manifest = f.work / "mini.manifest.json";
    {
        std::ofstream out(manifest, std::ios::binary);
        out << Json{{"id", "mini-sql"}, {"capabilities", {{"data", {{"projects", "*"}}}}}}.dump(2);
    }
    auto makeMiniHello = [&] {
        wire::Hello hello;
        hello.client = {"tst-mini", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
        hello.database = f.database.string();
        hello.instance = hex32();
        hello.userId = "1";
        hello.app.kind = wire::AppIdentity::Kind::Mini;
        hello.app.id = "mini-sql";
        hello.app.manifestPath = manifest.string();
        hello.app.manifestHash = wire::sha256Hex(readFile(manifest));
        return hello;
    };
    {
        auto h = makeMiniHello();
        h.want = {"sql.v1"};
        auto [raw, first] = Raw::openWith(f.database, h);
        require(first.type == wire::FrameType::Goodbye, "mini session requesting sql.v1 is refused");
        const auto bye = okValue(wire::parseGoodbye(first.header), "goodbye");
        require(bye.error && bye.error->code == ErrorCode::Unsupported, "mini want sql.v1 returns unsupported");
    }
    {
        auto [mini, first] = Raw::openWith(f.database, makeMiniHello());
        require(first.type == wire::FrameType::Welcome, "mini session welcomed");
        const auto& mCaps = mini.welcome.capabilities;
        require(std::find(mCaps.begin(), mCaps.end(), "sql.v1") == mCaps.end(), "mini welcome hides sql.v1");
        require(std::find(mCaps.begin(), mCaps.end(), "sql.vectors.v1") == mCaps.end(), "mini welcome hides sql.vectors.v1");
        require(!mini.welcome.vectorDatabase.has_value(), "W2-15: mini welcome omits vectorDatabase");
        require(std::find(mCaps.begin(), mCaps.end(), "store.generic.v1") == mCaps.end(), "mini welcome hides store.generic.v1");
        require(refusedWith(ask(mini, "sql.query", {{"sql", "SELECT 1"}}), ErrorCode::GrantDenied), "mini sql.query denied");
        require(refusedWith(ask(mini, "sql.exec", {{"sql", "CREATE TABLE x(id INT)"}}), ErrorCode::GrantDenied), "mini sql.exec denied");
        require(refusedWith(ask(mini, "sql.batch", {{"statements", Json::array()}}), ErrorCode::GrantDenied), "mini sql.batch denied");
        require(refusedWith(ask(mini, "sql.tx.begin", Json::object()), ErrorCode::GrantDenied), "mini sql.tx.begin denied");
        require(refusedWith(ask(mini, "sql.tx.savepoint", {{"txId", "a"}, {"action", "create"}, {"name", "s1"}}), ErrorCode::GrantDenied),
                "mini sql.tx.savepoint denied");
        require(refusedWith(ask(mini, "sql.tx.commit", {{"txId", "a"}}), ErrorCode::GrantDenied), "mini sql.tx.commit denied");
        require(refusedWith(ask(mini, "sql.tx.rollback", {{"txId", "a"}}), ErrorCode::GrantDenied), "mini sql.tx.rollback denied");
    }

    // Trusted welcome advertises sql.vectors.v1; invalid database selector & sql.exec files rejected with Validation.
    require(std::find(trusted.welcome.capabilities.begin(), trusted.welcome.capabilities.end(), "sql.vectors.v1") !=
                trusted.welcome.capabilities.end(),
            "trusted welcome advertises sql.vectors.v1");
    require(refusedWith(ask(trusted, "sql.query", {{"sql", "SELECT 1"}, {"database", "bogus"}}), ErrorCode::Validation),
            "unknown database selector refused with validation");
    require(refusedWith(ask(trusted, "sql.exec", {{"sql", "SELECT 1"}, {"files", Json::array()}}), ErrorCode::Validation),
            "sql.exec rejects files with validation");

    close(keeper);
    finish(f);
}

void readLaneConcurrencyAndQueryOnly() {
    const Fixture f = makeFixture("sql-read-lane", 1);
    sql(f.database, "CREATE TABLE sql_test_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    sql(f.database, "INSERT INTO sql_test_items (id, name) VALUES (1, 'alpha')");

    auto keeper = connect(f.database);
    Raw writer = Raw::open(f.database);
    Raw reader = Raw::open(f.database);

    // query_only check on read lane.
    const auto writeOnRead = ask(reader, "sql.query", {{"sql", "INSERT INTO sql_test_items (id, name) VALUES (2, 'bad')"}});
    require(refusedWith(writeOnRead, ErrorCode::SqlError) && writeOnRead.error->data.at("errcode") == SQLITE_READONLY,
            "sql.query refuses writes with SQLITE_READONLY: " + why(writeOnRead));

    // Hold the write lane open in an interactive transaction while read-lane sql.query runs concurrently.
    const auto began = ask(writer, "sql.tx.begin");
    require(began.ok(), "begin tx: " + why(began));
    const std::string txId = began.result.at("txId").get<std::string>();
    require(ask(writer, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_test_items (id, name) VALUES (2, 'uncommitted')"}}).ok(),
            "insert inside tx");

    // Read-lane query runs immediately without blocking on the open write tx, and sees WAL snapshot (only 'alpha').
    std::string readPayload;
    const auto q1 = ask(reader, "sql.query", {{"sql", "SELECT id, name FROM sql_test_items ORDER BY id"}}, &readPayload);
    require(q1.ok() && q1.result.at("columns") == Json::array({"id", "name"}), "read-lane query succeeds while write tx is open");
    require(Json::parse(readPayload) == Json::array({{1, "alpha"}}), "WAL snapshot hides uncommitted write: " + readPayload);

    // Inside the tx, sql.query with txId sees both rows.
    readPayload.clear();
    const auto qTx = ask(writer, "sql.query", {{"txId", txId}, {"sql", "SELECT id, name FROM sql_test_items ORDER BY id"}}, &readPayload);
    require(qTx.ok() && Json::parse(readPayload) == Json::array({{1, "alpha"}, {2, "uncommitted"}}), "tx query sees uncommitted row");

    // Inside the tx, sql.query still refuses writes.
    const auto writeInTxQuery = ask(writer, "sql.query", {{"txId", txId}, {"sql", "DELETE FROM sql_test_items"}});
    require(refusedWith(writeInTxQuery, ErrorCode::SqlError) && writeInTxQuery.error->data.at("errcode") == SQLITE_READONLY,
            "sql.query with txId refuses writes");

    require(ask(writer, "sql.tx.commit", {{"txId", txId}}).ok(), "commit tx");

    // After commit, read lane sees both rows.
    readPayload.clear();
    const auto qAfter = ask(reader, "sql.query", {{"sql", "SELECT id, name FROM sql_test_items ORDER BY id"}}, &readPayload);
    require(qAfter.ok() && Json::parse(readPayload).size() == 2, "read lane sees committed write");

    close(keeper);
    finish(f);
}

void execReturningEventsAndBatch() {
    const Fixture f = makeFixture("sql-exec-batch", 1);
    sql(f.database, "CREATE TABLE sql_kv (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT UNIQUE NOT NULL, v TEXT)");

    auto watcherClient = connect(f.database);
    Watch watch;
    watch.attach(*watcherClient, "script", "");
    require(watch.waitCount(1), "watcher received initial Resync");
    const std::size_t before = watch.events->size();

    const std::string writerInst = hex32();
    Raw raw = Raw::open(f.database, "1", writerInst);

    // sql.exec with RETURNING and events.
    std::string payload;
    const Json ev1 = {{"kind", "script"}, {"id", "s1"}, {"projectId", "p1"}, {"change", "created"}};
    const Json ev2 = {{"kind", "script"}, {"id", "s2"}, {"projectId", "p1"}, {"change", "updated"},
                      {"revision", {{"updatedAt", "2026-12-10T12:00:00.000Z"}, {"schemaVersion", 3}}},
                      {"ops", Json::array({{{"tool", "edit"}}})}};
    const auto execReply = ask(raw, "sql.exec",
                               {{"sql", "INSERT INTO sql_kv (k, v) VALUES (?, ?) RETURNING id, k, v"},
                                {"params", {"k1", "v1"}},
                                {"events", {ev1, ev2}}},
                               &payload);
    require(execReply.ok(), "sql.exec RETURNING: " + why(execReply));
    require(execReply.result.at("changes") == 1 && execReply.result.at("lastInsertRowid") == 1 &&
                execReply.result.at("columns") == Json::array({"id", "k", "v"}),
            "sql.exec header: " + execReply.result.dump());
    require(Json::parse(payload) == Json::array({{1, "k1", "v1"}}), "sql.exec RETURNING payload: " + payload);

    require(watch.waitCount(before + 2), "watcher receives both events in order");
    require(watch.events->at(before).id == "s1" && watch.events->at(before).ownerId == "1" &&
                watch.events->at(before).writerInstance == writerInst,
            "first event stamped with ownerId & writerInstance: " + watch.dump());
    require(watch.events->at(before + 1).id == "s2" && watch.events->at(before + 1).ops.has_value() &&
                watch.events->at(before + 1).ops->is_array(),
            "second event preserves ops in request order");

    // Invalid events rejected BEFORE executing SQL.
    const auto badEv = ask(raw, "sql.exec",
                           {{"sql", "INSERT INTO sql_kv (k, v) VALUES ('should_not_exist', 'x')"},
                            {"events", {{{"kind", ""}, {"id", "bad"}, {"change", "created"}}}}});
    require(refusedWith(badEv, ErrorCode::Validation), "invalid events refused before write");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_kv WHERE k = 'should_not_exist'") == "0", "rejected event wrote nothing");

    // sql.batch with RETURNING + non-RETURNING statements.
    payload.clear();
    const auto batchOk = ask(raw, "sql.batch",
                             {{"statements", {{{"sql", "INSERT INTO sql_kv (k, v) VALUES (?, ?)"}, {"params", {"k2", "v2"}}},
                                              {{"sql", "INSERT INTO sql_kv (k, v) VALUES (?, ?) RETURNING k, v"}, {"params", {"k3", "v3"}}}}},
                              {"events", {{{"kind", "script"}, {"id", "s3"}, {"change", "created"}}}}},
                             &payload);
    require(batchOk.ok(), "sql.batch ok: " + why(batchOk));
    require(batchOk.result.at("results").size() == 2 && !batchOk.result.at("results")[0].contains("columns") &&
                batchOk.result.at("results")[1].at("columns") == Json::array({"k", "v"}),
            "sql.batch header results");
    require(Json::parse(payload) == Json::array({nullptr, Json::array({{"k3", "v3"}})}), "sql.batch payload: " + payload);
    require(watch.waitCount(before + 3) && watch.events->at(before + 2).id == "s3", "sql.batch published event");

    // sql.batch failure on statement 2 rolls back statement 1 and publishes NO events.
    const auto batchFail = ask(raw, "sql.batch",
                               {{"statements", {{{"sql", "INSERT INTO sql_kv (k, v) VALUES ('k4', 'v4')"}},
                                                {{"sql", "INSERT INTO sql_kv (k, v) VALUES ('k1', 'dup')"}}}},
                                {"events", {{{"kind", "script"}, {"id", "s4"}, {"change", "created"}}}}});
    require(refusedWith(batchFail, ErrorCode::SqlError), "sql.batch unique violation returns sql_error");
    require(batchFail.error->data.at("errcode") == SQLITE_CONSTRAINT && batchFail.error->data.at("index") == 1,
            "sql.batch error carries errcode and statement index: " + batchFail.error->data.dump());
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_kv WHERE k = 'k4'") == "0", "sql.batch rolled back statement 1");
    require(watch.settle(milliseconds(200)) == before + 3, "failed sql.batch published no events");

    close(watcherClient);
    finish(f);
}

void valueCodecAndBlobRoundTrip() {
    const Fixture f = makeFixture("sql-codec", 1);
    sql(f.database, "CREATE TABLE sql_vals (id INTEGER PRIMARY KEY, n INTEGER, r REAL, t TEXT, b BLOB, e BLOB, nil TEXT)");
    auto keeper = connect(f.database);
    Raw raw = Raw::open(f.database);

    std::vector<std::uint8_t> allBytes(256);
    for (int i = 0; i < 256; ++i) allBytes[static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(i);
    const std::string b64All = base64OfBytes(allBytes);

    const std::int64_t bigInt = 9007199254740991LL;
    const auto ins = ask(raw, "sql.exec",
                         {{"sql", "INSERT INTO sql_vals (id, n, r, t, b, e, nil) VALUES (?, ?, ?, ?, ?, ?, ?)"},
                          {"params", {true, bigInt, 3.25, "hello \xE6\x97\xA5\xE6\x9C\xAC", {{"$blob", b64All}}, {{"$blob", ""}}, nullptr}}});
    require(ins.ok(), "insert all types: " + why(ins));

    std::string payload;
    const auto q = ask(raw, "sql.query",
                       {{"sql", "SELECT id, n, r, t, b, typeof(e), e, nil FROM sql_vals WHERE id = 1"}}, &payload);
    require(q.ok(), "select all types: " + why(q));
    const Json rows = Json::parse(payload);
    require(rows.size() == 1, "one row");
    const Json& r = rows[0];
    require(r[0] == 1 && r[1] == bigInt && r[2] == 3.25 && r[3] == "hello \xE6\x97\xA5\xE6\x9C\xAC", "scalar round-trip: " + r.dump());
    require(r[4] == Json{{"$blob", b64All}}, "256-byte blob round-trip");
    require(r[5] == "blob" && r[6] == Json{{"$blob", ""}}, "empty blob preserves BLOB type (not NULL): " + r.dump());
    require(r[7].is_null(), "NULL round-trip");

    // Invalid base64 / invalid param shape rejected with Validation.
    require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT ?"}, {"params", {{{"$blob", "!!!"}}}}}), ErrorCode::Validation),
            "invalid base64 refused");
    require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT ?"}, {"params", {{{"foo", "bar"}}}}}), ErrorCode::Validation),
            "arbitrary object param refused");

    close(keeper);
    finish(f);
}

void errorCodeFidelityAndAuthorizer() {
    const Fixture f = makeFixture("sql-auth", 1);
    sql(f.database, "CREATE TABLE sql_uniq (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL)");
    sql(f.database, "INSERT INTO sql_uniq (id, code) VALUES (1, 'dup')");

    auto keeper = connect(f.database);
    Raw raw = Raw::open(f.database);

    // Syntax error -> SQLITE_ERROR.
    const auto syntaxErr = ask(raw, "sql.query", {{"sql", "SELEC 1"}});
    require(refusedWith(syntaxErr, ErrorCode::SqlError) && syntaxErr.error->data.at("errcode") == SQLITE_ERROR,
            "syntax error preserves SQLITE_ERROR");

    // UNIQUE constraint -> SQLITE_CONSTRAINT / SQLITE_CONSTRAINT_UNIQUE.
    const auto uniqErr = ask(raw, "sql.exec", {{"sql", "INSERT INTO sql_uniq (id, code) VALUES (2, 'dup')"}});
    require(refusedWith(uniqErr, ErrorCode::SqlError) && uniqErr.error->data.at("errcode") == SQLITE_CONSTRAINT &&
                uniqErr.error->data.at("extendedErrcode") == SQLITE_CONSTRAINT_UNIQUE,
            "unique constraint preserves extendedErrcode: " + uniqErr.error->data.dump());

    // Reading _nodetool_migrations IS allowed.
    require(ask(raw, "sql.query", {{"sql", "SELECT COUNT(*) FROM _nodetool_migrations"}}).ok(),
            "reading _nodetool_migrations is permitted");

    // Authorizer refusals (SQLITE_AUTH = 23).
    const std::vector<std::pair<std::string, std::string>> denied = {
        {"sql.query", "SELECT * FROM nodetool_secrets"},
        {"sql.query", "SELECT * FROM NODETOOL_SECRETS"},
        {"sql.exec", "INSERT INTO nodetool_secrets (id, user_id, name, value) VALUES ('a','1','k','v')"},
        {"sql.exec", "DELETE FROM nodetool_secrets"},
        {"sql.exec", "INSERT INTO _nodetool_migrations (version, applied_at) VALUES ('99990101_000001', '2026-01-01')"},
        {"sql.exec", "DELETE FROM _nodetool_migrations"},
        {"sql.exec", "DROP TABLE _nodetool_migrations"},
        {"sql.exec", "DELETE FROM _nodetool_migration_lock"},
        {"sql.exec", "ATTACH DATABASE ':memory:' AS extra"},
        {"sql.exec", "DETACH DATABASE main"},
        {"sql.query", "PRAGMA user_version"},
        {"sql.exec", "PRAGMA foreign_keys = OFF"},
        {"sql.exec", "PRAGMA data_version = 1"},
        {"sql.exec", "BEGIN IMMEDIATE"},
        {"sql.exec", "COMMIT"},
        {"sql.exec", "SAVEPOINT s1"},
        {"sql.exec", "VACUUM"},
        {"sql.exec", "/* comment */ vacuum"},
        // N16: daemon-owned retry/recovery tables are denied for both reads and writes.
        {"sql.query", "SELECT * FROM document_mutations"},
        {"sql.exec", "DELETE FROM document_mutations"},
        {"sql.query", "SELECT * FROM recovery_copies"},
        {"sql.exec", "DELETE FROM recovery_copies"},
        // N17: REINDEX is denied unconditionally (cannot bypass table check via index name).
        {"sql.exec", "REINDEX"},
        {"sql.exec", "REINDEX idx_secrets_user_key"},
    };
    for (const auto& [method, stmt] : denied) {
        const auto reply = ask(raw, method, {{"sql", stmt}});
        require(refusedWith(reply, ErrorCode::SqlError) && reply.error->data.at("errcode") == SQLITE_AUTH,
                "authorizer must deny (" + method + "): " + stmt + " -> " + why(reply));
    }
    // load_extension is compiled out (SQLITE_OMIT_LOAD_EXTENSION) and denied by authorizer + db_config.
    const auto loadExtReply = ask(raw, "sql.query", {{"sql", "SELECT load_extension('evil')"}});
    require(refusedWith(loadExtReply, ErrorCode::SqlError) &&
                (loadExtReply.error->data.at("errcode") == SQLITE_AUTH || loadExtReply.error->data.at("errcode") == SQLITE_ERROR),
            "load_extension must fail: " + why(loadExtReply));

    // FTS5 virtual table reads and trigger writes call PRAGMA "main".data_version internally.
    const auto ftsItem = ask(
        raw, "sql.exec",
        {{"sql",
          "INSERT INTO nodetool_search_items (id, user_id, project_id, resource_type, resource_id, kind, title, state, "
          "source_version, extractor_version, created_at, updated_at) "
          "VALUES ('i1','1','personal:1','workflow','w1','workflow','Aurora Fox','ready','v1',1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')"}});
    require(ftsItem.ok(), "insert search item: " + why(ftsItem));
    const auto ftsInsert = ask(
        raw, "sql.exec",
        {{"sql", "INSERT INTO nodetool_search_chunks (id, item_id, field, ordinal, text) VALUES ('c1','i1','title',0,'Aurora Fox')"}});
    require(ftsInsert.ok(), "insert search chunk (FTS5 trigger): " + why(ftsInsert));
    std::string ftsPayload;
    const auto ftsQuery = ask(
        raw, "sql.query",
        {{"sql", "SELECT c.id FROM nodetool_search_chunks_fts JOIN nodetool_search_chunks c ON c.rowid = nodetool_search_chunks_fts.rowid WHERE nodetool_search_chunks_fts MATCH 'Aurora'"}},
        &ftsPayload);
    require(ftsQuery.ok() && Json::parse(ftsPayload).is_array() && Json::parse(ftsPayload).size() == 1,
            "query FTS5 MATCH: " + why(ftsQuery));
    const auto ftsUpdate = ask(
        raw, "sql.exec",
        {{"sql", "UPDATE nodetool_search_chunks SET text = 'Winter Wolf' WHERE id = 'c1'"}});
    require(ftsUpdate.ok(), "update search chunk (FTS5 trigger): " + why(ftsUpdate));
    const auto ftsDelete = ask(
        raw, "sql.exec",
        {{"sql", "DELETE FROM nodetool_search_chunks WHERE id = 'c1'"}});
    require(ftsDelete.ok(), "delete search chunk (FTS5 trigger): " + why(ftsDelete));

    close(keeper);
    finish(f);
}

void txCommitRollbackSavepointAndEvents() {
    const Fixture f = makeFixture("sql-tx-sp", 1);
    sql(f.database, "CREATE TABLE sql_sp (id INTEGER PRIMARY KEY, label TEXT)");

    auto watcherClient = connect(f.database);
    Watch watch;
    watch.attach(*watcherClient, "script", "");
    require(watch.waitCount(1), "watcher received initial Resync");
    const std::size_t before = watch.events->size();

    Raw raw = Raw::open(f.database);
    const auto began = ask(raw, "sql.tx.begin");
    require(began.ok(), "begin tx");
    const std::string txId = began.result.at("txId").get<std::string>();

    // sql.exec with txId MUST reject events.
    const auto badEv = ask(raw, "sql.exec",
                           {{"txId", txId}, {"sql", "INSERT INTO sql_sp VALUES (1, 'a')"},
                            {"events", {{{"kind", "script"}, {"id", "bad"}, {"change", "created"}}}}});
    require(refusedWith(badEv, ErrorCode::Validation), "sql.exec with txId rejects events");

    // Outer write + savepoint + inner write + rollback savepoint -> inner write disappears, no event for it.
    require(ask(raw, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_sp VALUES (1, 'outer')"}}).ok(), "outer insert");
    require(refusedWith(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "create"}, {"name", "bad-name!"}}), ErrorCode::Validation),
            "invalid savepoint name refused");
    require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "create"}, {"name", "sp_inner"}}).ok(), "create savepoint");
    require(ask(raw, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_sp VALUES (2, 'rolled_back')"}}).ok(), "inner insert");
    require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "rollback"}, {"name", "sp_inner"}}).ok(), "rollback savepoint");
    require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "release"}, {"name", "sp_inner"}}).ok(), "release savepoint");

    // Commit with only the outer event (caller dropped rolled-back savepoint's event).
    require(ask(raw, "sql.tx.commit",
                {{"txId", txId}, {"events", {{{"kind", "script"}, {"id", "outer-ev"}, {"change", "created"}}}}})
                .ok(),
            "commit tx");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_sp") == "1" &&
                sqlText(f.database, "SELECT label FROM sql_sp WHERE id = 1") == "outer",
            "only outer row committed after savepoint rollback");
    require(watch.waitCount(before + 1) && watch.settle(milliseconds(200)) == before + 1 && watch.events->at(before).id == "outer-ev",
            "rolled-back savepoint produced no event");

    // Explicit rollback discards writes and releases WriteScheduler.
    const auto began2 = ask(raw, "sql.tx.begin");
    require(began2.ok(), "begin tx 2");
    const std::string txId2 = began2.result.at("txId").get<std::string>();
    require(ask(raw, "sql.exec", {{"txId", txId2}, {"sql", "INSERT INTO sql_sp VALUES (3, 'discarded')"}}).ok(), "insert before rollback");
    require(ask(raw, "sql.tx.rollback", {{"txId", txId2}}).ok(), "rollback tx 2");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_sp WHERE id = 3") == "0", "rollback discarded write");
    require(refusedWith(ask(raw, "sql.exec", {{"txId", txId2}, {"sql", "INSERT INTO sql_sp VALUES (4, 'late')"}}), ErrorCode::NotFound),
            "closed txId refused");

    close(watcherClient);
    finish(f);
}

void txDisconnectAndIdleTimeout() {
    // 1. Forced rollback on disconnect releases WriteScheduler.
    {
        const Fixture f = makeFixture("sql-tx-disc", 1);
        sql(f.database, "CREATE TABLE sql_disc (id INTEGER PRIMARY KEY, label TEXT)");
        auto keeper = connect(f.database);
        Raw holder = Raw::open(f.database);
        Raw waiter = Raw::open(f.database);

        const auto began = ask(holder, "sql.tx.begin");
        require(began.ok(), "begin tx");
        const std::string txId = began.result.at("txId").get<std::string>();
        require(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_disc VALUES (1, 'lost')"}}).ok(), "insert before drop");

        // Queue a write on waiter while holder holds the lease.
        const auto queuedId = waiter.request("sql.exec", {{"sql", "INSERT INTO sql_disc VALUES (2, 'waiter')"}});
        // Drop holder's connection abruptly.
        holder.closeNow();

        // Waiter commits once holder's tx rolls back and releases WriteScheduler.
        const auto waiterReply = waiter.response(queuedId);
        require(waiterReply.ok(), "queued writer commits after disconnect rollback: " + why(waiterReply));
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql_disc WHERE id = 1") == "0", "disconnected tx rolled back");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql_disc WHERE id = 2") == "1", "waiting writer committed");

        close(keeper);
        finish(f);
    }

    // 2. Idle timeout expires lease, rolls back write, refuses expired txId, and lets queued writer commit.
    {
        const Fixture f = makeFixture("sql-tx-idle", 1);
        sql(f.database, "CREATE TABLE sql_idle (id INTEGER PRIMARY KEY, label TEXT)");
        auto keeper = connect(f.database, "1", {"--sql-tx-idle-ms", "200", "--sql-tx-max-ms", "5000"});
        Raw holder = Raw::open(f.database);
        Raw waiter = Raw::open(f.database);

        const auto began = ask(holder, "sql.tx.begin");
        require(began.ok() && began.result.at("idleTimeoutMs") == 200, "begin tx with 200ms idle timeout");
        const std::string txId = began.result.at("txId").get<std::string>();
        require(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_idle VALUES (1, 'idle_lost')"}}).ok(), "insert");

        const auto queuedId = waiter.request("sql.exec", {{"sql", "INSERT INTO sql_idle VALUES (2, 'after_idle')"}});
        const auto waiterReply = waiter.response(queuedId);
        require(waiterReply.ok(), "waiting writer commits after idle expiry: " + why(waiterReply));

        require(refusedWith(ask(holder, "sql.tx.commit", {{"txId", txId}}), ErrorCode::NotFound), "expired txId commit refused");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql_idle WHERE id = 1") == "0", "idle expired write rolled back");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql_idle WHERE id = 2") == "1", "queued writer committed");

        close(keeper);
        finish(f);
    }
}

void txMaxDurationInterruptsRunningQuery() {
    const Fixture f = makeFixture("sql-tx-max", 1);
    sql(f.database, "CREATE TABLE sql_max (id INTEGER PRIMARY KEY, label TEXT)");
    auto keeper = connect(f.database, "1", {"--sql-tx-idle-ms", "5000", "--sql-tx-max-ms", "300"});
    Raw holder = Raw::open(f.database);
    Raw waiter = Raw::open(f.database);

    const auto began = ask(holder, "sql.tx.begin");
    require(began.ok() && began.result.at("maxDurationMs") == 300, "begin tx with 300ms max duration");
    const std::string txId = began.result.at("txId").get<std::string>();
    require(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_max VALUES (1, 'should_rollback')"}}).ok(), "earlier write");

    // Start a long-running recursive CTE inside the tx while queuing another writer.
    const auto slowId = holder.request("sql.query",
                                       {{"txId", txId},
                                        {"sql", "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r WHERE x < 50000000) "
                                                "SELECT COUNT(*) FROM r"}});
    const auto queuedId = waiter.request("sql.exec", {{"sql", "INSERT INTO sql_max VALUES (2, 'queued_ok')"}});

    const auto slowReply = holder.response(slowId);
    require(!slowReply.ok(), "slow query interrupted when total lease expired");
    const auto waiterReply = waiter.response(queuedId);
    require(waiterReply.ok(), "queued writer commits after interrupted lease cleanup: " + why(waiterReply));
    require(refusedWith(ask(holder, "sql.tx.commit", {{"txId", txId}}), ErrorCode::NotFound), "expired txId refused");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_max WHERE id = 1") == "0", "earlier write rolled back");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_max WHERE id = 2") == "1", "queued writer committed");

    close(keeper);
    finish(f);
}

void txAutocommitRollbackOnConstraint() {
    const Fixture f = makeFixture("sql-tx-auto", 1);
    sql(f.database, "CREATE TABLE sql_auto (id INTEGER PRIMARY KEY, label TEXT)");
    sql(f.database, "INSERT INTO sql_auto VALUES (1, 'existing')");

    auto keeper = connect(f.database);
    Raw holder = Raw::open(f.database);
    Raw waiter = Raw::open(f.database);

    const auto began = ask(holder, "sql.tx.begin");
    require(began.ok(), "begin tx");
    const std::string txId = began.result.at("txId").get<std::string>();
    require(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_auto VALUES (2, 'before_fail')"}}).ok(), "write before fail");

    // Queue a waiter behind this tx.
    const auto waiterId = waiter.request("sql.exec", {{"sql", "INSERT INTO sql_auto VALUES (99, 'waiter_ok')"}});

    // Pipeline: (1) INSERT OR ROLLBACK triggers SQLite automatic rollback, (2) another write that MUST NOT autocommit, (3) commit.
    const auto ids = holder.burst({
        {"sql.exec", {{"txId", txId}, {"sql", "INSERT OR ROLLBACK INTO sql_auto VALUES (1, 'boom')"}}, ""},
        {"sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_auto VALUES (3, 'must_not_autocommit')"}}, ""},
        {"sql.tx.commit", {{"txId", txId}}, ""},
    });

    const auto failReply = holder.response(ids[0]);
    require(refusedWith(failReply, ErrorCode::SqlError) && failReply.error->data.at("errcode") == SQLITE_CONSTRAINT &&
                failReply.error->data.value("transactionClosed", false),
            "OR ROLLBACK constraint failure reports sql_error with transactionClosed=true: " +
                (failReply.error ? failReply.error->data.dump() : "ok"));
    const auto secondReply = holder.response(ids[1]);
    require(refusedWith(secondReply, ErrorCode::NotFound), "pipelined statement after auto-rollback is refused: " + why(secondReply));
    const auto commitReply = holder.response(ids[2]);
    require(refusedWith(commitReply, ErrorCode::NotFound), "pipelined commit after auto-rollback is refused: " + why(commitReply));

    // Subsequent statement on the same txId also refused.
    require(refusedWith(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "INSERT INTO sql_auto VALUES (4, 'late')"}}), ErrorCode::NotFound),
            "later statement on closed txId refused");

    // Waiting writer commits cleanly.
    const auto waiterReply = waiter.response(waiterId);
    require(waiterReply.ok(), "waiting writer commits after auto-rollback cleanup: " + why(waiterReply));

    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_auto WHERE id = 2") == "0", "earlier write rolled back by SQLite");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_auto WHERE id = 3") == "0", "queued statement did NOT autocommit");
    require(sqlText(f.database, "SELECT COUNT(*) FROM sql_auto WHERE id = 99") == "1", "waiting writer committed");

    close(keeper);
    finish(f);
}

// Regression tests for N5, N6, N18, N25, and N26.
void sqlCancelInvalidUtf8AndCommitErrorFidelity() {
    // N26: Transaction::commit() captures the original COMMIT error before ROLLBACK overwrites sqlite3_errcode().
    {
        sqlite3* raw = nullptr;
        require(sqlite3_open(":memory:", &raw) == SQLITE_OK, "open in-memory db");
        server::savesql::Db db(raw);
        require(server::savesql::exec(db.get(), "PRAGMA foreign_keys = ON"), "enable foreign keys");
        require(server::savesql::exec(db.get(), "CREATE TABLE p(id INTEGER PRIMARY KEY)"), "create parent");
        require(server::savesql::exec(db.get(), "CREATE TABLE c(pid INTEGER REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED)"),
                "create child");
        server::savesql::Transaction tx(db.get());
        require(tx.open(), "open tx");
        require(server::savesql::exec(db.get(), "INSERT INTO c VALUES (999)"), "deferred FK insert succeeds inside tx");
        require(!tx.commit(), "N26: COMMIT fails on deferred FK violation");
        require(sqlite3_errcode(db.get()) == SQLITE_OK, "N26: ROLLBACK reset connection errcode to SQLITE_OK");
        require(tx.commitError().errcode == SQLITE_CONSTRAINT &&
                    tx.commitError().extendedErrcode == SQLITE_CONSTRAINT_FOREIGNKEY,
                "N26: Transaction::commitError() preserved SQLITE_CONSTRAINT_FOREIGNKEY");
    }

    // N6 + N25: invalid UTF-8 TEXT on read & write lanes never strands scheduler/read slots; oversized sql.exec events rejected before write.
    {
        const Fixture f = makeFixture("sql-n6-n25", 1);
        sql(f.database, "CREATE TABLE sql_utf8 (id INTEGER PRIMARY KEY, val TEXT)");
        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);

        std::string payload;
        const auto badRead = ask(raw, "sql.query", {{"sql", "SELECT CAST(X'fffe' AS TEXT) AS bad"}}, &payload);
        require(badRead.ok(), "N6: invalid UTF-8 TEXT on read lane settles cleanly: " + why(badRead));
        require(Json::parse(payload)[0][0].is_string(), "N6: invalid UTF-8 replaced cleanly in JSON payload");

        payload.clear();
        const auto badWrite = ask(raw, "sql.exec",
                                  {{"sql", "INSERT INTO sql_utf8 (id, val) VALUES (1, CAST(X'fffe' AS TEXT)) RETURNING val"}}, &payload);
        require(badWrite.ok(), "N6: invalid UTF-8 TEXT on write lane settles cleanly: " + why(badWrite));

        // Prove read lane and write scheduler are NOT stranded after invalid UTF-8 queries.
        require(ask(raw, "sql.exec", {{"sql", "INSERT INTO sql_utf8 (id, val) VALUES (2, 'healthy')"}}).ok(),
                "N6: subsequent write completes immediately");
        require(ask(raw, "sql.query", {{"sql", "SELECT COUNT(*) FROM sql_utf8"}}).ok(),
                "N6: subsequent read completes immediately");

        // N25: event that fits in sql.exec request header (< 1 MiB) but exceeds the 1 MiB event frame
        // header once stamped with ownerId/writerInstance/EventFrame envelope is refused with TooLarge before SQL runs.
        const std::string huge(1024U * 1024U - 205U, 'y');
        const auto bigEv = ask(raw, "sql.exec",
                               {{"sql", "INSERT INTO sql_utf8 VALUES(3,'x')"},
                                {"events", {{{"kind", "script"}, {"id", "s1"}, {"change", "updated"}, {"ops", {huge}}}}}});
        require(refusedWith(bigEv, ErrorCode::TooLarge), "N25: oversized sql.exec event refused with TooLarge: " + why(bigEv));
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql_utf8 WHERE id = 3") == "0", "N25: SQL did not run");

        close(keeper);
        finish(f);
    }

    // N5: file-bearing sql.tx.commit cancelled during file copy rolls back BOTH files and SQLite rows and emits NO events.
    {
        const Fixture f = makeFixture("sql-n5-file-cancel", 1);
        sql(f.database, "CREATE TABLE sql_n5 (id INTEGER PRIMARY KEY, body TEXT)");
        sql(f.database, "INSERT INTO sql_n5 VALUES (1, 'before')");
        const fs::path docFile = f.folder("1") / "n5-cancel.txt";
        {
            std::ofstream out(docFile, std::ios::binary);
            out << "file-before";
        }
        auto keeper = connect(f.database, "1", {"--sql-tx-idle-ms", "5000", "--sql-tx-max-ms", "250"});
        const auto staged = okValue(
            keeper->call("assets.stage",
                         {{"projectId", f.users.at("1").at("projectId")}, {"name", "n5.txt"}, {"contentType", "text/plain"}})
                .wait(),
            "assets.stage").result;
        {
            std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
            out << "file-after-must-rollback";
        }

        Watch watch;
        watch.attach(*keeper, "script", "");
        require(watch.waitCount(1), "watcher initial Resync");
        const std::size_t beforeEvents = watch.events->size();

        okValue(keeper->call("test.failFileBatchOp", {{"op", "delay_before_commit:500"}}).wait(), "arm delay_before_commit");

        Raw holder = Raw::open(f.database);
        Raw waiter = Raw::open(f.database);
        const auto began = ask(holder, "sql.tx.begin");
        require(began.ok(), "N5: begin tx");
        const std::string txId = began.result.at("txId").get<std::string>();
        require(ask(holder, "sql.exec", {{"txId", txId}, {"sql", "UPDATE sql_n5 SET body = 'after' WHERE id = 1"}}).ok(),
                "N5: update in tx");

        const auto commitId = holder.request(
            "sql.tx.commit",
            {{"txId", txId},
             {"files", {{{"publish", docFile.string()}, {"staged", staged.at("handle")}}}},
             {"events", {{{"kind", "script"}, {"id", "n5-ev"}, {"change", "updated"}}}}});
        const auto waiterId = waiter.request("sql.exec", {{"sql", "INSERT INTO sql_n5 VALUES (2, 'waiter_ok')"}});

        const auto commitResp = holder.response(commitId);
        require(!commitResp.ok(), "N5: file-bearing commit cancelled when lease expired during file step: " + why(commitResp));
        const auto waiterResp = waiter.response(waiterId);
        require(waiterResp.ok(), "N5: queued writer committed after rollback: " + why(waiterResp));

        require(sqlText(f.database, "SELECT body FROM sql_n5 WHERE id = 1") == "before", "N5: SQLite row rolled back");
        require(sqlText(f.database, "SELECT body FROM sql_n5 WHERE id = 2") == "waiter_ok", "N5: waiter row committed");
        require(readFile(docFile) == "file-before", "N5: published file rolled back to original bytes");
        require(watch.settle(milliseconds(200)) == beforeEvents, "N5: cancelled commit emitted no change events");

        close(keeper);
        finish(f);
    }
}

// 11. NEW1: Guarded mutations.v1 RPCs (standalone and in-tx) + N16 raw SQL still denied.
void mutationsRpcAndTxParity() {
    const Fixture f = makeFixture("sql-mutations-v1", 1);
    auto trusted = connect(f.database);
    require(trusted->supports("mutations.v1"), "NEW1: trusted session advertises mutations.v1");

    // Mini-app session does NOT advertise mutations.v1 and gets GrantDenied.
    const fs::path manifestPath = f.work / "mini-mutations.manifest.json";
    {
        std::ofstream out(manifestPath, std::ios::binary);
        out << Json{{"id", "mini-mut"}, {"capabilities", {{"data", {{"projects", "*"}}}}}}.dump(2);
    }
    wire::Hello miniHello;
    miniHello.client = {"tst-mini-mut", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
    miniHello.database = f.database.string();
    miniHello.instance = hex32();
    miniHello.userId = "1";
    miniHello.app.kind = wire::AppIdentity::Kind::Mini;
    miniHello.app.id = "mini-mut";
    miniHello.app.manifestPath = manifestPath.string();
    miniHello.app.manifestHash = wire::sha256Hex(readFile(manifestPath));
    {
        auto [mini, first] = Raw::openWith(f.database, miniHello);
        require(first.type == wire::FrameType::Welcome, "NEW1: mini session welcomed");
        const auto& mCaps = mini.welcome.capabilities;
        require(std::find(mCaps.begin(), mCaps.end(), "mutations.v1") == mCaps.end(),
                "NEW1: mini app does NOT advertise mutations.v1");
        require(refusedWith(ask(mini, "mutations.find", {{"kind", "script"}, {"documentId", "d1"}, {"mutationId", "m1"}}),
                            ErrorCode::GrantDenied),
                "NEW1: mini app refused mutations.find");
        require(refusedWith(ask(mini, "mutations.record",
                                {{"kind", "script"}, {"documentId", "d1"}, {"mutationId", "m1"}, {"updatedAt", "2026-01-01T00:00:00.000Z"}}),
                            ErrorCode::GrantDenied),
                "NEW1: mini app refused mutations.record");
    }

    Raw raw = Raw::open(f.database);

    // N16: raw SQL on document_mutations and recovery_copies remains 100% denied.
    require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT * FROM document_mutations"}}), ErrorCode::SqlError),
            "N16: raw SQL SELECT on document_mutations still denied");
    require(refusedWith(ask(raw, "sql.exec", {{"sql", "DELETE FROM document_mutations"}}), ErrorCode::SqlError),
            "N16: raw SQL DELETE on document_mutations still denied");
    require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT * FROM recovery_copies"}}), ErrorCode::SqlError),
            "N16: raw SQL SELECT on recovery_copies still denied");

    // Internal daemon kinds starting with "__" are rejected across all 4 RPCs.
    for (const std::string& internalKind : {std::string("__rows_write__"), std::string("__sql_file_batch__"), std::string("__internal")}) {
        require(refusedWith(ask(raw, "mutations.find", {{"kind", internalKind}, {"documentId", "d1"}, {"mutationId", "m1"}}),
                            ErrorCode::Validation),
                "NEW1: mutations.find rejects internal kind " + internalKind);
        require(refusedWith(ask(raw, "mutations.record",
                                {{"kind", internalKind}, {"documentId", "d1"}, {"mutationId", "m1"}, {"updatedAt", "2026-01-01T00:00:00.000Z"}}),
                            ErrorCode::Validation),
                "NEW1: mutations.record rejects internal kind " + internalKind);
        require(refusedWith(ask(raw, "mutations.removeDocument", {{"kind", internalKind}, {"documentId", "d1"}}),
                            ErrorCode::Validation),
                "NEW1: mutations.removeDocument rejects internal kind " + internalKind);
        require(refusedWith(ask(raw, "mutations.prune",
                                {{"kind", internalKind}, {"documentId", "d1"}, {"beforeIso", "2099-01-01T00:00:00.000Z"}}),
                            ErrorCode::Validation),
                "NEW1: mutations.prune rejects internal kind " + internalKind);
    }

    // Standalone find -> record -> find -> duplicate conflict -> prune -> removeDocument.
    const auto miss = ask(raw, "mutations.find", {{"kind", "script"}, {"documentId", "doc1"}, {"mutationId", "mut1"}});
    require(miss.ok() && miss.result.at("found") == false, "NEW1: absent mutation returns found=false");

    const Json leftFile = {{"project_id", "p1"}, {"file_path", "old.script.json"}, {"file_hash", "abc"}};
    const auto rec1 = ask(raw, "mutations.record",
                          {{"kind", "script"},
                           {"documentId", "doc1"},
                           {"mutationId", "mut1"},
                           {"updatedAt", "2026-01-02T00:00:00.000Z"},
                           {"schemaVersion", 3},
                           {"leftFile", leftFile},
                           {"createdAt", "2025-01-01T00:00:00.000Z"}});
    require(rec1.ok(), "NEW1: standalone mutations.record ok: " + why(rec1));

    const auto hit = ask(raw, "mutations.find", {{"kind", "script"}, {"documentId", "doc1"}, {"mutationId", "mut1"}});
    require(hit.ok() && hit.result.at("found") == true && hit.result.at("updatedAt") == "2026-01-02T00:00:00.000Z" &&
                hit.result.at("schemaVersion") == 3 && hit.result.at("leftFile") == leftFile,
            "NEW1: standalone mutations.find returns recorded row: " + hit.result.dump());

    // Duplicate (kind, documentId, mutationId) returns SqlError with SQLITE_CONSTRAINT (19).
    const auto dup = ask(raw, "mutations.record",
                         {{"kind", "script"}, {"documentId", "doc1"}, {"mutationId", "mut1"}, {"updatedAt", "2026-01-03T00:00:00.000Z"}});
    require(refusedWith(dup, ErrorCode::SqlError) && dup.error->data.value("errcode", 0) == 19,
            "NEW1: duplicate mutations.record returns SQLITE_CONSTRAINT: " + why(dup));

    // Seed an old internal __sql_file_batch__ row directly in SQLite and verify mutations.prune NEVER touches it,
    // while ALSO verifying an old record on a SECOND quiet document IS expired (P2-NEW4: literal '__' prefix, not LIKE wildcard).
    sql(f.database,
        "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) "
        "VALUES ('int1', '__sql_file_batch__', '__private__', 'pmut1', '2020-01-01T00:00:00.000Z', 0, '{}', NULL, '2020-01-01T00:00:00.000Z')");
    require(ask(raw, "mutations.record",
                {{"kind", "workflow"},
                 {"documentId", "quiet_doc"},
                 {"mutationId", "qmut1"},
                 {"updatedAt", "2024-01-01T00:00:00.000Z"},
                 {"createdAt", "2024-01-01T00:00:00.000Z"}})
                .ok(),
            "P2-NEW4: record old mutation on quiet second document");
    for (int i = 2; i <= 5; ++i) {
        const auto r = ask(raw, "mutations.record",
                           {{"kind", "script"},
                            {"documentId", "doc1"},
                            {"mutationId", "mut" + std::to_string(i)},
                            {"updatedAt", "2026-01-0" + std::to_string(i) + "T00:00:00.000Z"},
                            {"createdAt", "2026-06-0" + std::to_string(i) + "T00:00:00.000Z"}});
        require(r.ok(), "NEW1: record mut" + std::to_string(i));
    }
    const auto pruned = ask(raw, "mutations.prune",
                            {{"kind", "script"}, {"documentId", "doc1"}, {"beforeIso", "2026-01-01T00:00:00.000Z"}, {"limit", 2}});
    require(pruned.ok() && pruned.result.at("deleted").get<int>() == 4,
            "NEW1/P2-NEW4: mutations.prune deleted 2 expired (including quiet doc) + 2 excess rows: " + pruned.result.dump());
    require(sqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE kind = 'workflow' AND document_id = 'quiet_doc'") == "0",
            "P2-NEW4: expired mutation on second quiet document was pruned");
    require(sqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "1",
            "NEW1: mutations.prune NEVER deleted internal __sql_file_batch__ row");
    require(sqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE kind = 'script' AND document_id = 'doc1'") == "2",
            "NEW1: 2 newest script mutations retained");

    const auto removed = ask(raw, "mutations.removeDocument", {{"kind", "script"}, {"documentId", "doc1"}});
    require(removed.ok() && removed.result.at("deleted").get<int>() == 2,
            "NEW1: mutations.removeDocument removed remaining 2 rows: " + removed.result.dump());

    // Inside sql.tx: uncommitted read-your-writes + rollback discards + commit persists.
    const auto tx1 = ask(raw, "sql.tx.begin");
    require(tx1.ok(), "NEW1: sql.tx.begin #1");
    const std::string txId1 = tx1.result.at("txId").get<std::string>();
    require(ask(raw, "mutations.record",
                {{"txId", txId1}, {"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut1"}, {"updatedAt", "2026-07-01T00:00:00.000Z"}})
                .ok(),
            "NEW1: mutations.record inside tx1");
    const auto inTxHit = ask(raw, "mutations.find",
                             {{"txId", txId1}, {"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut1"}});
    require(inTxHit.ok() && inTxHit.result.at("found") == true, "NEW1: mutations.find with txId sees uncommitted write");
    const auto outsideMiss = ask(raw, "mutations.find", {{"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut1"}});
    require(outsideMiss.ok() && outsideMiss.result.at("found") == false, "NEW1: standalone mutations.find does not see uncommitted tx");
    require(ask(raw, "sql.tx.rollback", {{"txId", txId1}}).ok(), "NEW1: rollback tx1");
    const auto afterRb = ask(raw, "mutations.find", {{"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut1"}});
    require(afterRb.ok() && afterRb.result.at("found") == false, "NEW1: rolled-back mutation absent");
    require(refusedWith(ask(raw, "mutations.find",
                            {{"txId", txId1}, {"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut1"}}),
                        ErrorCode::NotFound),
            "NEW1: closed txId rejected with NotFound");

    const auto tx2 = ask(raw, "sql.tx.begin");
    require(tx2.ok(), "NEW1: sql.tx.begin #2");
    const std::string txId2 = tx2.result.at("txId").get<std::string>();
    require(ask(raw, "mutations.record",
                {{"txId", txId2}, {"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut2"}, {"updatedAt", "2026-07-02T00:00:00.000Z"}})
                .ok(),
            "NEW1: mutations.record inside tx2");
    require(ask(raw, "sql.tx.commit", {{"txId", txId2}}).ok(), "NEW1: commit tx2");
    const auto afterCommit = ask(raw, "mutations.find", {{"kind", "workflow"}, {"documentId", "wf1"}, {"mutationId", "wmut2"}});
    require(afterCommit.ok() && afterCommit.result.at("found") == true &&
                afterCommit.result.at("updatedAt") == "2026-07-02T00:00:00.000Z",
            "NEW1: committed tx2 mutation visible standalone");

    close(trusted);
    finish(f);
}

// 12. Q6: Local vector database (`sql.vectors.v1`, `database: "vectors"`, `sqlite-vec`).
void vectorDatabaseAndSqliteVec() {
    auto encodeF32Blob = [](std::initializer_list<float> vals) -> Json {
        std::vector<unsigned char> bytes(vals.size() * 4);
        std::size_t idx = 0;
        for (float v : vals) {
            std::memcpy(bytes.data() + idx * 4, &v, 4);
            ++idx;
        }
        static constexpr char kAlpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::string b64;
        for (std::size_t i = 0; i < bytes.size(); i += 3) {
            const unsigned a = bytes[i];
            const unsigned b = (i + 1 < bytes.size()) ? bytes[i + 1] : 0;
            const unsigned c = (i + 2 < bytes.size()) ? bytes[i + 2] : 0;
            const unsigned triple = (a << 16U) | (b << 8U) | c;
            b64.push_back(kAlpha[(triple >> 18U) & 0x3FU]);
            b64.push_back(kAlpha[(triple >> 12U) & 0x3FU]);
            b64.push_back(i + 1 < bytes.size() ? kAlpha[(triple >> 6U) & 0x3FU] : '=');
            b64.push_back(i + 2 < bytes.size() ? kAlpha[triple & 0x3FU] : '=');
        }
        return Json{{"$blob", b64}};
    };

    // (a) Default path `<dataDir>/vectorstore.db`: sqlite-vec vec0 CRUD, KNN search, tx pinning, isolation, and file rejection.
    {
        const Fixture f = makeFixture("sql-vectors-default", 1);
        auto keeper = connect(f.database);
        require(keeper->supports(wire::capability::kSqlVectors), "Q6: client supports sql.vectors.v1");
        require(status(*keeper).at("vectorsAvailable").get<bool>() == true, "Q6: status reports vectorsAvailable");
        require(fs::exists(f.dir / "vectorstore.db"), "Q6: default <dataDir>/vectorstore.db created");

        Raw raw = Raw::open(f.database);
        require(raw.welcome.vectorDatabase.has_value(), "W2-15: trusted welcome includes vectorDatabase");
        require(fs::weakly_canonical(wire::pathFromUtf8(*raw.welcome.vectorDatabase)) ==
                    fs::weakly_canonical(f.dir / "vectorstore.db"),
                "W2-15: welcome.vectorDatabase matches canonical default vectorstore.db");

        // W2-22: standalone mutations.* with database: "vectors" must be rejected with Validation.
        require(refusedWith(ask(raw, "mutations.find",
                                {{"database", "vectors"}, {"kind", "script"}, {"documentId", "d1"}, {"mutationId", "m1"}}),
                            ErrorCode::Validation),
                "W2-22: standalone mutations.find rejects database=vectors");
        require(refusedWith(ask(raw, "mutations.record",
                                {{"database", "vectors"}, {"kind", "script"}, {"documentId", "d1"}, {"mutationId", "m1"},
                                 {"updatedAt", "2026-01-01T00:00:00.000Z"}}),
                            ErrorCode::Validation),
                "W2-22: standalone mutations.record rejects database=vectors");

        // Verify sqlite-vec is registered on both read and write connections.
        std::string payload;
        const auto verRead = ask(raw, "sql.query", {{"database", "vectors"}, {"sql", "SELECT vec_version()"}}, &payload);
        require(verRead.ok(), "Q6: vec_version() on read lane: " + why(verRead));
        const Json verRows = Json::parse(payload);
        require(verRows.is_array() && verRows.size() == 1 && verRows[0][0].is_string() && !verRows[0][0].get<std::string>().empty(),
                "Q6: vec_version() returned version string: " + payload);

        // Create vec0 virtual table and metadata table on vectors DB.
        require(ask(raw, "sql.exec",
                    {{"database", "vectors"},
                     {"sql", "CREATE VIRTUAL TABLE vec_idx_1 USING vec0(embedding float[3])"}})
                    .ok(),
                "Q6: CREATE VIRTUAL TABLE vec0 on vectors DB");
        require(ask(raw, "sql.exec",
                    {{"database", "vectors"},
                     {"sql", "CREATE TABLE vec_docs_1 (id TEXT PRIMARY KEY, vec_rowid INTEGER)"}})
                    .ok(),
                "Q6: CREATE TABLE vec_docs_1 on vectors DB");

        // Confirm isolation: vec_docs_1 does NOT exist in main DB.
        require(refusedWith(ask(raw, "sql.query", {{"database", "main"}, {"sql", "SELECT * FROM vec_docs_1"}}), ErrorCode::SqlError),
                "Q6: vectors tables isolated from main DB");

        // Insert vectors via sql.batch on vectors DB.
        const auto batchRes = ask(raw, "sql.batch",
                                  {{"database", "vectors"},
                                   {"statements",
                                    {{{"sql", "INSERT INTO vec_idx_1 (rowid, embedding) VALUES (?, ?)"},
                                      {"params", {1, encodeF32Blob({1.0f, 0.0f, 0.0f})}}},
                                     {{"sql", "INSERT INTO vec_idx_1 (rowid, embedding) VALUES (?, ?)"},
                                      {"params", {2, encodeF32Blob({0.0f, 1.0f, 0.0f})}}},
                                     {{"sql", "INSERT INTO vec_docs_1 (id, vec_rowid) VALUES (?, ?)"},
                                      {"params", {"doc-x", 1}}},
                                     {{"sql", "INSERT INTO vec_docs_1 (id, vec_rowid) VALUES (?, ?)"},
                                      {"params", {"doc-y", 2}}}}}});
        require(batchRes.ok(), "Q6: sql.batch vector insert: " + why(batchRes));

        // KNN query on read lane (query_only = ON) returns closest neighbor first.
        payload.clear();
        const auto knn = ask(raw, "sql.query",
                             {{"database", "vectors"},
                              {"sql", "SELECT rowid, distance FROM vec_idx_1 WHERE embedding MATCH ? AND k = 2 ORDER BY distance"},
                              {"params", {encodeF32Blob({0.9f, 0.1f, 0.0f})}}},
                             &payload);
        require(knn.ok(), "Q6: vec0 KNN query on read lane: " + why(knn));
        const Json knnRows = Json::parse(payload);
        require(knnRows.size() == 2 && knnRows[0][0].get<int>() == 1 && knnRows[1][0].get<int>() == 2,
                "Q6: KNN returned rowid 1 closest then rowid 2: " + payload);

        // Files are rejected on database: "vectors" (batch and tx.commit).
        const fs::path dummyTarget = f.folder("1") / "vec-nope.txt";
        require(refusedWith(ask(raw, "sql.batch",
                                {{"database", "vectors"},
                                 {"statements", {{{"sql", "SELECT 1"}}}},
                                 {"files", {{{"remove", dummyTarget.string()}}}}}),
                            ErrorCode::Validation),
                "Q6: sql.batch rejects files on vectors database");

        // Interactive tx pinned to "vectors": savepoint, rollback/commit, cross-DB rejection, mutations rejection.
        const auto txBegin = ask(raw, "sql.tx.begin", {{"database", "vectors"}});
        require(txBegin.ok(), "Q6: sql.tx.begin on vectors: " + why(txBegin));
        const std::string txId = txBegin.result.at("txId").get<std::string>();

        // Mismatched database selector inside vectors tx rejected with Validation.
        require(refusedWith(ask(raw, "sql.query", {{"txId", txId}, {"database", "main"}, {"sql", "SELECT 1"}}), ErrorCode::Validation),
                "Q6: mismatched database=main on vectors txId refused");
        require(refusedWith(ask(raw, "sql.exec", {{"txId", txId}, {"database", "main"}, {"sql", "SELECT 1"}}), ErrorCode::Validation),
                "Q6: mismatched database=main on vectors exec refused");
        require(refusedWith(ask(raw, "mutations.find",
                                {{"txId", txId}, {"kind", "script"}, {"documentId", "d1"}, {"mutationId", "m1"}}),
                            ErrorCode::Validation),
                "Q6: mutations.find refused on vectors txId");
        require(refusedWith(ask(raw, "sql.tx.commit",
                                {{"txId", txId}, {"files", {{{"remove", dummyTarget.string()}}}}}),
                            ErrorCode::Validation),
                "Q6: sql.tx.commit rejects files on vectors txId");

        // Insert inside vectors tx with savepoint rollback + second insert committed.
        require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "create"}, {"name", "sp1"}}).ok(), "Q6: savepoint create");
        require(ask(raw, "sql.exec",
                    {{"txId", txId},
                     {"sql", "INSERT INTO vec_idx_1 (rowid, embedding) VALUES (?, ?)"},
                     {"params", {3, encodeF32Blob({0.0f, 0.0f, 1.0f})}}})
                    .ok(),
                "Q6: insert rowid 3 in savepoint");
        require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "rollback"}, {"name", "sp1"}}).ok(), "Q6: savepoint rollback");
        require(ask(raw, "sql.tx.savepoint", {{"txId", txId}, {"action", "release"}, {"name", "sp1"}}).ok(), "Q6: savepoint release");
        require(ask(raw, "sql.exec",
                    {{"txId", txId},
                     {"sql", "INSERT INTO vec_idx_1 (rowid, embedding) VALUES (?, ?)"},
                     {"params", {4, encodeF32Blob({0.0f, 0.0f, 1.0f})}}})
                    .ok(),
                "Q6: insert rowid 4 in tx");
        require(ask(raw, "sql.tx.commit", {{"txId", txId}}).ok(), "Q6: commit vectors tx");

        payload.clear();
        const auto afterTx = ask(raw, "sql.query",
                                 {{"database", "vectors"}, {"sql", "SELECT rowid FROM vec_idx_1 ORDER BY rowid"}},
                                 &payload);
        require(afterTx.ok(), "Q6: query after vectors tx commit");
        require(Json::parse(payload) == Json::array({Json::array({1}), Json::array({2}), Json::array({4})}),
                "Q6: rowid 3 rolled back and rowid 4 committed: " + payload);

        close(keeper);
        finish(f);
    }

    // (b) `--vector-db <custom>` override creates & uses custom file path.
    {
        const Fixture f = makeFixture("sql-vectors-override", 1);
        const fs::path customVec = f.work / "custom-vectors" / "alt-vec.db";
        auto keeper = connect(f.database, "1", {"--vector-db", customVec.string()});
        require(keeper->supports(wire::capability::kSqlVectors), "Q6 override: supports sql.vectors.v1");
        require(fs::exists(customVec), "Q6 override: custom vector db file created");
        require(!fs::exists(f.dir / "vectorstore.db"), "Q6 override: default vectorstore.db not created");

        Raw raw = Raw::open(f.database);
        require(raw.welcome.vectorDatabase.has_value() &&
                    fs::weakly_canonical(wire::pathFromUtf8(*raw.welcome.vectorDatabase)) == fs::weakly_canonical(customVec),
                "W2-15: welcome.vectorDatabase matches canonical --vector-db override");
        require(ask(raw, "sql.exec", {{"database", "vectors"}, {"sql", "CREATE TABLE custom_v (k TEXT)"}}).ok(),
                "Q6 override: create table in custom vector db");
        close(keeper);
        finish(f);
    }

    // (c) Unopenable `--vector-db` path degrades gracefully: hides `sql.vectors.v1` and returns Unsupported.
    {
        const Fixture f = makeFixture("sql-vectors-unavail", 1);
        const fs::path blockingFile = f.work / "not-a-dir";
        {
            std::ofstream out(blockingFile, std::ios::binary);
            out << "block";
        }
        const fs::path impossibleVec = blockingFile / "vectorstore.db";
        auto keeper = connect(f.database, "1", {"--vector-db", impossibleVec.string()});
        require(!keeper->supports(wire::capability::kSqlVectors), "Q6 unavailable: sql.vectors.v1 hidden");
        require(status(*keeper).at("vectorsAvailable").get<bool>() == false, "Q6 unavailable: status vectorsAvailable false");

        Raw raw = Raw::open(f.database);
        require(!raw.welcome.vectorDatabase.has_value(), "W2-15: unavailable vector DB omits welcome.vectorDatabase");
        require(refusedWith(ask(raw, "sql.query", {{"database", "vectors"}, {"sql", "SELECT 1"}}), ErrorCode::Unsupported),
                "Q6 unavailable: sql.query database=vectors returns Unsupported");
        require(refusedWith(ask(raw, "sql.tx.begin", {{"database", "vectors"}}), ErrorCode::Unsupported),
                "Q6 unavailable: sql.tx.begin database=vectors returns Unsupported");
        close(keeper);
        finish(f);
    }
}

// Minimal v1 SQLite VFS used by SQL-3 tests to force rollback-journal mode and inject
// deterministic ROLLBACK I/O and reopen failures without affecting WAL tests.
struct RollbackFaultState {
    std::atomic<bool> failJournalRead{false};
    std::atomic<int> failJournalGen{0};
    std::atomic<int> nextMainGen{0};
    std::atomic<bool> failMainOpen{false};
};

struct FaultFile {
    sqlite3_file base;
    RollbackFaultState* state;
    bool isMainDb;
    bool isJournal;
    int gen;
};

constexpr std::size_t kFaultInnerOffset =
    (sizeof(FaultFile) + alignof(std::max_align_t) - 1U) & ~(alignof(std::max_align_t) - 1U);

sqlite3_file* faultInner(sqlite3_file* f) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite VFS subclassing layout
    return reinterpret_cast<sqlite3_file*>(reinterpret_cast<unsigned char*>(f) + kFaultInnerOffset);
}

FaultFile* faultSelf(sqlite3_file* f) noexcept {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite VFS subclassing layout
    return reinterpret_cast<FaultFile*>(f);
}

bool shouldFaultFile(const FaultFile* ff) noexcept {
    return ff->state != nullptr &&
           ff->state->failJournalRead.load(std::memory_order_acquire) &&
           ff->gen == ff->state->failJournalGen.load(std::memory_order_acquire);
}

int ffClose(sqlite3_file* f) {
    sqlite3_file* inner = faultInner(f);
    return (inner->pMethods != nullptr) ? inner->pMethods->xClose(inner) : SQLITE_OK;
}
int ffRead(sqlite3_file* f, void* buf, int amt, sqlite3_int64 off) {
    FaultFile* ff = faultSelf(f);
    if (ff->isJournal && shouldFaultFile(ff)) return SQLITE_IOERR_READ;
    return faultInner(f)->pMethods->xRead(faultInner(f), buf, amt, off);
}
int ffWrite(sqlite3_file* f, const void* buf, int amt, sqlite3_int64 off) {
    FaultFile* ff = faultSelf(f);
    if (ff->isMainDb && shouldFaultFile(ff)) return SQLITE_IOERR_WRITE;
    return faultInner(f)->pMethods->xWrite(faultInner(f), buf, amt, off);
}
int ffTruncate(sqlite3_file* f, sqlite3_int64 size) {
    FaultFile* ff = faultSelf(f);
    if (ff->isMainDb && shouldFaultFile(ff)) return SQLITE_IOERR_TRUNCATE;
    return faultInner(f)->pMethods->xTruncate(faultInner(f), size);
}
int ffSync(sqlite3_file* f, int flags) { return faultInner(f)->pMethods->xSync(faultInner(f), flags); }
int ffFileSize(sqlite3_file* f, sqlite3_int64* out) { return faultInner(f)->pMethods->xFileSize(faultInner(f), out); }
int ffLock(sqlite3_file* f, int level) { return faultInner(f)->pMethods->xLock(faultInner(f), level); }
int ffUnlock(sqlite3_file* f, int level) { return faultInner(f)->pMethods->xUnlock(faultInner(f), level); }
int ffCheckReservedLock(sqlite3_file* f, int* out) { return faultInner(f)->pMethods->xCheckReservedLock(faultInner(f), out); }
int ffFileControl(sqlite3_file* f, int op, void* arg) { return faultInner(f)->pMethods->xFileControl(faultInner(f), op, arg); }
int ffSectorSize(sqlite3_file* f) { return faultInner(f)->pMethods->xSectorSize(faultInner(f)); }
int ffDeviceCharacteristics(sqlite3_file* f) { return faultInner(f)->pMethods->xDeviceCharacteristics(faultInner(f)); }

const sqlite3_io_methods kFaultIoV1 = {
    1, ffClose, ffRead, ffWrite, ffTruncate, ffSync, ffFileSize, ffLock, ffUnlock, ffCheckReservedLock,
    ffFileControl, ffSectorSize, ffDeviceCharacteristics, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
};

struct FaultVfsCtx {
    sqlite3_vfs* base = nullptr;
    RollbackFaultState* state = nullptr;
};

FaultVfsCtx* faultVfsCtx(sqlite3_vfs* vfs) noexcept { return static_cast<FaultVfsCtx*>(vfs->pAppData); }

int fvOpen(sqlite3_vfs* vfs, const char* zName, sqlite3_file* pFile, int flags, int* pOutFlags) {
    FaultVfsCtx* ctx = faultVfsCtx(vfs);
    FaultFile* ff = faultSelf(pFile);
    ff->base.pMethods = nullptr;
    ff->state = ctx->state;
    ff->isMainDb = ((flags & SQLITE_OPEN_MAIN_DB) != 0);
    ff->isJournal = ((flags & SQLITE_OPEN_MAIN_JOURNAL) != 0) ||
                    (zName != nullptr && std::string_view(zName).ends_with("-journal"));
    if (ff->isMainDb) {
        if (ctx->state->failMainOpen.load(std::memory_order_acquire)) {
            return SQLITE_CANTOPEN;
        }
        ff->gen = ctx->state->nextMainGen.fetch_add(1, std::memory_order_acq_rel) + 1;
    } else {
        ff->gen = ctx->state->nextMainGen.load(std::memory_order_acquire);
    }
    sqlite3_file* inner = faultInner(pFile);
    inner->pMethods = nullptr;
    const int rc = ctx->base->xOpen(ctx->base, zName, inner, flags, pOutFlags);
    if (rc == SQLITE_OK && inner->pMethods != nullptr) {
        ff->base.pMethods = &kFaultIoV1;
    }
    return rc;
}
int fvDelete(sqlite3_vfs* vfs, const char* zName, int syncDir) {
    FaultVfsCtx* ctx = faultVfsCtx(vfs);
    if (zName != nullptr && std::string_view(zName).ends_with("-journal") &&
        ctx->state->failJournalRead.load(std::memory_order_acquire) &&
        ctx->state->nextMainGen.load(std::memory_order_acquire) ==
            ctx->state->failJournalGen.load(std::memory_order_acquire)) {
        return SQLITE_IOERR_DELETE;
    }
    return ctx->base->xDelete(ctx->base, zName, syncDir);
}
int fvAccess(sqlite3_vfs* vfs, const char* zName, int flags, int* pResOut) {
    return faultVfsCtx(vfs)->base->xAccess(faultVfsCtx(vfs)->base, zName, flags, pResOut);
}
int fvFullPathname(sqlite3_vfs* vfs, const char* zName, int nOut, char* zOut) {
    return faultVfsCtx(vfs)->base->xFullPathname(faultVfsCtx(vfs)->base, zName, nOut, zOut);
}
void* fvDlOpen(sqlite3_vfs* vfs, const char* zFilename) { return faultVfsCtx(vfs)->base->xDlOpen(faultVfsCtx(vfs)->base, zFilename); }
void fvDlError(sqlite3_vfs* vfs, int nByte, char* zErrMsg) { faultVfsCtx(vfs)->base->xDlError(faultVfsCtx(vfs)->base, nByte, zErrMsg); }
void (*fvDlSym(sqlite3_vfs* vfs, void* p, const char* zSymbol))(void) {
    return faultVfsCtx(vfs)->base->xDlSym(faultVfsCtx(vfs)->base, p, zSymbol);
}
void fvDlClose(sqlite3_vfs* vfs, void* p) { faultVfsCtx(vfs)->base->xDlClose(faultVfsCtx(vfs)->base, p); }
int fvRandomness(sqlite3_vfs* vfs, int nByte, char* zOut) {
    return faultVfsCtx(vfs)->base->xRandomness(faultVfsCtx(vfs)->base, nByte, zOut);
}
int fvSleep(sqlite3_vfs* vfs, int microseconds) { return faultVfsCtx(vfs)->base->xSleep(faultVfsCtx(vfs)->base, microseconds); }
int fvCurrentTime(sqlite3_vfs* vfs, double* p) { return faultVfsCtx(vfs)->base->xCurrentTime(faultVfsCtx(vfs)->base, p); }
int fvGetLastError(sqlite3_vfs* vfs, int n, char* buf) {
    return faultVfsCtx(vfs)->base->xGetLastError(faultVfsCtx(vfs)->base, n, buf);
}

class ScopedRollbackFaultVfs {
public:
    ScopedRollbackFaultVfs(std::string name, RollbackFaultState& state)
        : m_name(std::move(name)), m_ctx(std::make_unique<FaultVfsCtx>(FaultVfsCtx{sqlite3_vfs_find(nullptr), &state})) {
        require(m_ctx->base != nullptr, "default SQLite VFS exists");
        m_vfs.iVersion = 1;
        m_vfs.szOsFile = static_cast<int>(kFaultInnerOffset) + m_ctx->base->szOsFile;
        m_vfs.mxPathname = m_ctx->base->mxPathname;
        m_vfs.zName = m_name.c_str();
        m_vfs.pAppData = m_ctx.get();
        m_vfs.xOpen = &fvOpen;
        m_vfs.xDelete = &fvDelete;
        m_vfs.xAccess = &fvAccess;
        m_vfs.xFullPathname = &fvFullPathname;
        m_vfs.xDlOpen = m_ctx->base->xDlOpen != nullptr ? &fvDlOpen : nullptr;
        m_vfs.xDlError = m_ctx->base->xDlError != nullptr ? &fvDlError : nullptr;
        m_vfs.xDlSym = m_ctx->base->xDlSym != nullptr ? &fvDlSym : nullptr;
        m_vfs.xDlClose = m_ctx->base->xDlClose != nullptr ? &fvDlClose : nullptr;
        m_vfs.xRandomness = &fvRandomness;
        m_vfs.xSleep = &fvSleep;
        m_vfs.xCurrentTime = &fvCurrentTime;
        m_vfs.xGetLastError = m_ctx->base->xGetLastError != nullptr ? &fvGetLastError : nullptr;
        m_registered = (sqlite3_vfs_register(&m_vfs, 0) == SQLITE_OK);
        require(m_registered, "register ScopedRollbackFaultVfs");
    }
    ScopedRollbackFaultVfs(const ScopedRollbackFaultVfs&) = delete;
    ScopedRollbackFaultVfs& operator=(const ScopedRollbackFaultVfs&) = delete;
    ~ScopedRollbackFaultVfs() {
        if (m_registered) (void)sqlite3_vfs_unregister(&m_vfs);
    }

    const char* name() const noexcept { return m_name.c_str(); }

private:
    std::string m_name;
    std::unique_ptr<FaultVfsCtx> m_ctx;
    sqlite3_vfs m_vfs{};
    bool m_registered = false;
};

server::SqlOutcome syncSql(const std::function<void(std::function<void(server::SqlOutcome)>)>& submit) {
    std::promise<server::SqlOutcome> p;
    auto f = p.get_future();
    submit([&](server::SqlOutcome outcome) { p.set_value(std::move(outcome)); });
    return f.get();
}

// Regression tests for SQL-1, SQL-2, SQL-3, SQL-5, SQL-8, and SQL-9.
void sqlHardeningRegressions() {
    // SQL-1: interactive sql.exec RETURNING write exceeding maxReplyBytes rolls back via savepoint while keeping tx open.
    {
        const Fixture f = makeFixture("sql-reg-1", 1);
        auto store = okValue(server::SqlStore::open(f.database), "open SqlStore for SQL-1");
        auto mk = syncSql([&](auto done) {
            store->execStandalone({{"sql", "CREATE TABLE sql1_t (id INTEGER PRIMARY KEY, val TEXT)"}}, 65536, std::move(done));
        });
        require(!mk.error.has_value(), "SQL-1: create table");
        require(!syncSql([&](auto done) { store->beginTx(1, std::move(done)); }).error.has_value(), "SQL-1: beginTx");
        require(!syncSql([&](auto done) {
                     store->execInTx(1, {{"sql", "INSERT INTO sql1_t VALUES (1, 'keep')"}}, 4096, std::move(done));
                 }).error.has_value(),
                "SQL-1: first insert ok");
        const auto tooBig = syncSql([&](auto done) {
            store->execInTx(1,
                            {{"sql", "INSERT INTO sql1_t VALUES (2, '0123456789012345678901234567890123456789') RETURNING id, val"}},
                            16, std::move(done));
        });
        require(tooBig.error.has_value() && tooBig.error->code == ErrorCode::TooLarge && !tooBig.transactionClosed,
                "SQL-1: oversized RETURNING returns TooLarge without closing tx");
        require(!syncSql([&](auto done) {
                     store->execInTx(1, {{"sql", "INSERT INTO sql1_t VALUES (3, 'also_keep')"}}, 4096, std::move(done));
                 }).error.has_value(),
                "SQL-1: tx remains open for subsequent writes");
        const auto committed = syncSql([&](auto done) { store->commitTx(1, {}, "1", std::move(done)); });
        require(!committed.error.has_value() && committed.committed, "SQL-1: commitTx succeeds");
        store.reset();
        require(sqlText(f.database, "SELECT group_concat(id, ',') FROM (SELECT id FROM sql1_t ORDER BY id)") == "1,3",
                "SQL-1: TooLarge RETURNING row rolled back while rows 1 and 3 committed");
        finish(f);
    }

    // SQL-2: sql.batch, execStandalone, execInTx, and runReadQuery reject >1 MiB response headers BEFORE committing.
    {
        const Fixture f = makeFixture("sql-reg-2", 1);
        auto store = okValue(server::SqlStore::open(f.database), "open SqlStore for SQL-2");
        require(!syncSql([&](auto done) {
                     store->execStandalone({{"sql", "CREATE TABLE sql2_t (id INTEGER PRIMARY KEY, val TEXT)"}}, 65536, std::move(done));
                 }).error.has_value(),
                "SQL-2: create table");

        const std::string bigAlias(wire::kMaxHeaderBytes + 4096, 'c');

        const auto batchRes = syncSql([&](auto done) {
            store->batch(
                {{"statements",
                  {{{"sql", "INSERT INTO sql2_t VALUES (1, 'no_batch')"}},
                   {{"sql", "SELECT 1 AS \"" + bigAlias + "\""}}}}},
                {}, "1", 16U * 1024U * 1024U, std::move(done));
        });
        require(batchRes.error.has_value() && batchRes.error->code == ErrorCode::TooLarge,
                "SQL-2: sql.batch refuses >1 MiB header with TooLarge");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql2_t") == "0",
                "SQL-2: sql.batch rolled back before commit on oversized header");

        const auto execRes = syncSql([&](auto done) {
            store->execStandalone(
                {{"sql", "INSERT INTO sql2_t VALUES (2, 'no_exec') RETURNING id AS \"" + bigAlias + "\""}},
                16U * 1024U * 1024U, std::move(done));
        });
        require(execRes.error.has_value() && execRes.error->code == ErrorCode::TooLarge,
                "SQL-2: execStandalone refuses >1 MiB header with TooLarge");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql2_t") == "0",
                "SQL-2: execStandalone rolled back before commit on oversized header");

        require(!syncSql([&](auto done) { store->beginTx(1, std::move(done)); }).error.has_value(), "SQL-2: beginTx");
        require(!syncSql([&](auto done) {
                     store->execInTx(1, {{"sql", "INSERT INTO sql2_t VALUES (3, 'keep')"}}, 65536, std::move(done));
                 }).error.has_value(),
                "SQL-2: insert row 3 in tx");
        const auto txExecRes = syncSql([&](auto done) {
            store->execInTx(1,
                            {{"sql", "INSERT INTO sql2_t VALUES (4, 'no_tx_exec') RETURNING id AS \"" + bigAlias + "\""}},
                            16U * 1024U * 1024U, std::move(done));
        });
        require(txExecRes.error.has_value() && txExecRes.error->code == ErrorCode::TooLarge && !txExecRes.transactionClosed,
                "SQL-2: execInTx refuses >1 MiB header with TooLarge and keeps tx open");
        require(syncSql([&](auto done) { store->commitTx(1, {}, "1", std::move(done)); }).committed, "SQL-2: commitTx");
        store.reset();
        require(sqlText(f.database, "SELECT group_concat(id, ',') FROM (SELECT id FROM sql2_t ORDER BY id)") == "3",
                "SQL-2: execInTx rolled back oversized-header write while preserving row 3");

        std::string openErr;
        auto roDb = server::store::openDb(f.database, true, &openErr);
        require(roDb != nullptr, "SQL-2: open read-only db: " + openErr);
        const auto readRes =
            server::sqlstore::runReadQuery(roDb.get(), {{"sql", "SELECT 1 AS \"" + bigAlias + "\""}}, 16U * 1024U * 1024U);
        require(readRes.error.has_value() && readRes.error->code == ErrorCode::TooLarge,
                "SQL-2: runReadQuery refuses >1 MiB header with TooLarge");
        roDb.reset();
        finish(f);
    }

    // SQL-3: rollbackTx and cancelLease detect ROLLBACK failure and reopen or retire the connection.
    {
        const Fixture f = makeFixture("sql-reg-3", 1);
        const fs::path sql3Db = f.work / "sql3-rollback-fault.db";
        RollbackFaultState faultState;
        const std::string vfsName = "sql3-fault-vfs-" + hex32();
        ScopedRollbackFaultVfs vfs(vfsName, faultState);

        {
            auto store = okValue(server::SqlStore::open(sql3Db, nullptr, {}, nullptr, vfs.name(), true),
                                 "open SqlStore for SQL-3");
            require(!syncSql([&](auto done) {
                         store->execStandalone({{"sql", "CREATE TABLE sql3_t (id INTEGER PRIMARY KEY, pad BLOB)"}}, 65536, std::move(done));
                     }).error.has_value(),
                    "SQL-3: create table");
            // Seed 5 MiB of existing pages before beginTx so UPDATE inside the tx MUST journal
            // original pages (pgno <= dbOrigSize) and spill dirty pages past the default cache.
            for (int i = 1; i <= 20; ++i) {
                const std::string q = "INSERT INTO sql3_t VALUES (" + std::to_string(i) + ", zeroblob(262144))";
                require(!syncSql([&](auto done) { store->execStandalone({{"sql", q}}, 65536, std::move(done)); }).error.has_value(),
                        "SQL-3: seed existing pages");
            }

            auto spillTx = [&](std::uint64_t gen) {
                require(!syncSql([&](auto done) { store->beginTx(gen, std::move(done)); }).error.has_value(), "SQL-3: beginTx");
                require(!syncSql([&](auto done) {
                             store->execInTx(gen, {{"sql", "UPDATE sql3_t SET pad = zeroblob(262144) WHERE id BETWEEN 1 AND 20"}},
                                             65536, std::move(done));
                         }).error.has_value(),
                        "SQL-3: modify existing pages to populate rollback journal");
            };

            // (a) rollbackTx failure reports error and recovers via reopen so later writes succeed.
            spillTx(1);
            faultState.failJournalGen.store(faultState.nextMainGen.load(std::memory_order_acquire), std::memory_order_release);
            faultState.failJournalRead.store(true, std::memory_order_release);
            const auto rb = syncSql([&](auto done) { store->rollbackTx(1, std::move(done)); });
            faultState.failJournalRead.store(false, std::memory_order_release);
            require(rb.error.has_value() && rb.transactionClosed,
                    "SQL-3(a): failed rollbackTx surfaces error instead of silent success");
            const auto afterRb = syncSql([&](auto done) {
                store->execStandalone({{"sql", "INSERT INTO sql3_t VALUES (99, zeroblob(16))"}}, 65536, std::move(done));
            });
            require(!afterRb.error.has_value(),
                    "SQL-3(a): reopened connection serves later writes: " + (afterRb.error ? afterRb.error->message : std::string("ok")));

            // (b) cancelLease failure recovers via reopen so later writes succeed.
            spillTx(2);
            faultState.failJournalGen.store(faultState.nextMainGen.load(std::memory_order_acquire), std::memory_order_release);
            faultState.failJournalRead.store(true, std::memory_order_release);
            std::promise<void> cleaned;
            store->cancelLease(2, [&] { cleaned.set_value(); });
            cleaned.get_future().get();
            faultState.failJournalRead.store(false, std::memory_order_release);
            const auto afterCancel = syncSql([&](auto done) {
                store->execStandalone({{"sql", "INSERT INTO sql3_t VALUES (100, zeroblob(16))"}}, 65536, std::move(done));
            });
            require(!afterCancel.error.has_value(),
                    "SQL-3(b): cancelLease recovery allows later writes: " +
                        (afterCancel.error ? afterCancel.error->message : std::string("ok")));

            // (c) rollbackTx failure + reopen failure retires connection cleanly.
            spillTx(3);
            faultState.failJournalGen.store(faultState.nextMainGen.load(std::memory_order_acquire), std::memory_order_release);
            faultState.failJournalRead.store(true, std::memory_order_release);
            faultState.failMainOpen.store(true, std::memory_order_release);
            const auto retiredRb = syncSql([&](auto done) { store->rollbackTx(3, std::move(done)); });
            faultState.failJournalRead.store(false, std::memory_order_release);
            faultState.failMainOpen.store(false, std::memory_order_release);
            require(retiredRb.error.has_value() && retiredRb.transactionClosed &&
                        retiredRb.error->message.find("retired") != std::string::npos,
                    "SQL-3(c): unrecoverable rollback retires connection");
            const auto afterRetire = syncSql([&](auto done) {
                store->execStandalone({{"sql", "SELECT 1"}}, 65536, std::move(done));
            });
            require(afterRetire.error.has_value() && afterRetire.error->code == ErrorCode::Internal,
                    "SQL-3(c): retired connection refuses subsequent writes with Internal");
        }
        finish(f);
    }

    // SQL-5: store::insideFolder rejects `..` final segments, symlink escapes, dangling symlinks, and loops.
    {
        const Fixture f = makeFixture("sql-reg-5", 1);
        const fs::path folder = f.work / "folder";
        const fs::path outside = f.work / "outside";
        fs::create_directories(folder / "sub");
        fs::create_directories(outside);
        {
            std::ofstream out(outside / "secret.txt", std::ios::binary);
            out << "secret";
        }
        {
            std::ofstream out(folder / "sub" / "ok.txt", std::ios::binary);
            out << "ok";
        }

        require(server::store::insideFolder(folder, folder / "new.txt"), "SQL-5: non-existent child inside folder allowed");
        require(server::store::insideFolder(folder, folder / "sub" / "deep" / "new.txt"), "SQL-5: nested non-existent child allowed");
        require(!server::store::insideFolder(folder, folder / ".."), "SQL-5: folder/.. rejected");
        require(!server::store::insideFolder(folder, folder / ".." / ""), "SQL-5: folder/../ rejected");
        require(!server::store::insideFolder(folder, folder / "sub" / ".."), "SQL-5: folder/sub/.. rejected");
        require(!server::store::insideFolder(folder, outside / "secret.txt"), "SQL-5: sibling outside folder rejected");

#if !defined(_WIN32)
        std::error_code ec;
        fs::create_symlink(outside / "secret.txt", folder / "escape_link", ec);
        require(!ec, "SQL-5: create escape symlink");
        fs::create_symlink(outside / "future.txt", folder / "dangling_link", ec);
        require(!ec, "SQL-5: create dangling symlink");
        fs::create_symlink(outside / "missing_dir", folder / "dangling_dir", ec);
        require(!ec, "SQL-5: create dangling dir symlink");
        fs::create_symlink("loop_b", folder / "loop_a", ec);
        require(!ec, "SQL-5: create loop_a");
        fs::create_symlink("loop_a", folder / "loop_b", ec);
        require(!ec, "SQL-5: create loop_b");
        fs::create_symlink("sub/ok.txt", folder / "ok_link", ec);
        require(!ec, "SQL-5: create in-folder symlink");

        require(!server::store::insideFolder(folder, folder / "escape_link"), "SQL-5: symlink to outside file rejected");
        require(!server::store::insideFolder(folder, folder / "dangling_link"), "SQL-5: dangling symlink to outside rejected");
        require(!server::store::insideFolder(folder, folder / "dangling_dir" / "x.txt"), "SQL-5: dangling dir symlink escape rejected");
        require(!server::store::insideFolder(folder, folder / "loop_a"), "SQL-5: symlink loop rejected");
        require(server::store::insideFolder(folder, folder / "ok_link"), "SQL-5: in-folder symlink allowed");
#endif
        finish(f);
    }

    // SQL-8: SqlStore::savepointInTx enforces savepoint name validation and exact action allowlist directly.
    {
        const Fixture f = makeFixture("sql-reg-8", 1);
        auto store = okValue(server::SqlStore::open(f.database), "open SqlStore for SQL-8");
        require(!syncSql([&](auto done) {
                     store->execStandalone({{"sql", "CREATE TABLE sql8_t (id INTEGER PRIMARY KEY)"}}, 65536, std::move(done));
                 }).error.has_value(),
                "SQL-8: create table");
        require(!syncSql([&](auto done) { store->beginTx(1, std::move(done)); }).error.has_value(), "SQL-8: beginTx");

        const auto inj = syncSql([&](auto done) {
            store->savepointInTx(1, "create", "bad\"; DROP TABLE sql8_t; --", std::move(done));
        });
        require(inj.error.has_value() && inj.error->code == ErrorCode::Validation && !inj.transactionClosed,
                "SQL-8: injected savepoint name rejected with Validation");

        const auto badAction = syncSql([&](auto done) {
            store->savepointInTx(1, "drop", "sp1", std::move(done));
        });
        require(badAction.error.has_value() && badAction.error->code == ErrorCode::Validation && !badAction.transactionClosed,
                "SQL-8: unknown savepoint action rejected with Validation");

        require(!syncSql([&](auto done) { store->savepointInTx(1, "create", "sp1", std::move(done)); }).error.has_value(),
                "SQL-8: valid savepoint create succeeds");
        require(!syncSql([&](auto done) {
                     store->execInTx(1, {{"sql", "INSERT INTO sql8_t VALUES (1)"}}, 65536, std::move(done));
                 }).error.has_value(),
                "SQL-8: insert inside savepoint");
        require(!syncSql([&](auto done) { store->savepointInTx(1, "rollback", "sp1", std::move(done)); }).error.has_value(),
                "SQL-8: valid savepoint rollback succeeds");
        require(!syncSql([&](auto done) { store->savepointInTx(1, "release", "sp1", std::move(done)); }).error.has_value(),
                "SQL-8: valid savepoint release succeeds");
        require(syncSql([&](auto done) { store->commitTx(1, {}, "1", std::move(done)); }).committed, "SQL-8: commitTx");
        store.reset();
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql8_t") == "0", "SQL-8: table survived and savepoint rolled back");
        finish(f);
    }

    // SQL-9: missing or extra SQL parameters return Validation instead of silently binding NULL.
    {
        const Fixture f = makeFixture("sql-reg-9", 1);
        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);

        require(ask(raw, "sql.exec", {{"sql", "CREATE TABLE sql9_t (id INTEGER PRIMARY KEY, name TEXT)"}}).ok(),
                "SQL-9: create table");
        require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT ?, ?"}, {"params", {1}}}), ErrorCode::Validation),
                "SQL-9: fewer params on sql.query rejected");
        require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT ?"}}), ErrorCode::Validation),
                "SQL-9: omitted params on sql.query with placeholder rejected");
        require(refusedWith(ask(raw, "sql.query", {{"sql", "SELECT 1"}, {"params", {1}}}), ErrorCode::Validation),
                "SQL-9: extra params on sql.query rejected");
        require(refusedWith(ask(raw, "sql.exec",
                                {{"sql", "INSERT INTO sql9_t (id, name) VALUES (?, ?)"}, {"params", {1}}}),
                            ErrorCode::Validation),
                "SQL-9: fewer params on sql.exec rejected without writing");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql9_t") == "0", "SQL-9: sql.exec wrote no NULL row");

        const auto badBatch = ask(raw, "sql.batch",
                                  {{"statements",
                                    {{{"sql", "INSERT INTO sql9_t (id, name) VALUES (?, ?)"}, {"params", {1, "ok"}}},
                                     {{"sql", "INSERT INTO sql9_t (id, name) VALUES (?, ?)"}, {"params", {2}}}}}});
        require(refusedWith(badBatch, ErrorCode::Validation), "SQL-9: sql.batch rejects missing params");
        require(sqlText(f.database, "SELECT COUNT(*) FROM sql9_t") == "0", "SQL-9: sql.batch rolled back on param mismatch");

        std::string payload;
        const auto repeated = ask(raw, "sql.query", {{"sql", "SELECT ?1, ?1"}, {"params", {"ok"}}}, &payload);
        require(repeated.ok() && Json::parse(payload) == Json::array({Json::array({"ok", "ok"})}),
                "SQL-9: repeated numbered placeholder ?1 binds cleanly with 1 param");

        close(keeper);
        finish(f);
    }
}

} // namespace

int main(int argc, char** argv) {
    return runTests(argc, argv, {
                                    {"capability-and-grants", capabilityAndGrants},
                                    {"read-lane-concurrency-and-query-only", readLaneConcurrencyAndQueryOnly},
                                    {"exec-returning-events-and-batch", execReturningEventsAndBatch},
                                    {"value-codec-and-blob-round-trip", valueCodecAndBlobRoundTrip},
                                    {"error-code-fidelity-and-authorizer", errorCodeFidelityAndAuthorizer},
                                    {"tx-commit-rollback-savepoint-and-events", txCommitRollbackSavepointAndEvents},
                                    {"tx-disconnect-and-idle-timeout", txDisconnectAndIdleTimeout},
                                    {"tx-max-duration-interrupts-running-query", txMaxDurationInterruptsRunningQuery},
                                    {"tx-autocommit-rollback-on-constraint", txAutocommitRollbackOnConstraint},
                                    {"sql-cancel-invalid-utf8-and-commit-error-fidelity", sqlCancelInvalidUtf8AndCommitErrorFidelity},
                                    {"mutations-rpc-and-tx-parity", mutationsRpcAndTxParity},
                                    {"vector-database-and-sqlite-vec", vectorDatabaseAndSqliteVec},
                                    {"sql-hardening-regressions", sqlHardeningRegressions},
                                });
}
