// tst_daemon_generic_write (daemon-generic-store.md T2, T3 & section 7.2):
// rows.write generic write engine (atomicity, mutationId replay, reconnect retry,
// keepPrevious in a savepoint, schemaVersion non-downgrade, children cascades,
// multi-column generation lease check, separate subscribers), combined staged
// file batches (publish + move + remove), file_changed expectHash checks,
// crash recovery at every boundary including during recovery with double reopen,
// durability sync-order verification, and sql.batch / sql.tx.commit file parity.
#include "daemon_test.h"

#include "descriptor_registry.h"
#include "file_batch.h"
#include "gap_files.h"
#include "generic_write.h"
#include "folder_lock.h"
#include "store_common.h"

#include <sqlite3.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <fstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#if !defined(_WIN32)
#include <unistd.h>
#endif

using namespace dt;
using wire::ErrorCode;

namespace {

void writeFile(const fs::path& path, const std::string& content) {
    fs::create_directories(path.parent_path());
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    out << content;
    require(out.good(), "write " + path.string());
}

// Holds an open writable handle to an existing file that permits concurrent rename/delete
// (matching POSIX open-fd semantics on Windows via FILE_SHARE_DELETE, which MSVC std::ofstream omits).
class OpenFileWriter {
public:
    explicit OpenFileWriter(const fs::path& path) {
#if defined(_WIN32)
        constexpr DWORD shareAll = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
        m_handle = transport::win::Win(CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE, shareAll,
                                                   nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
#else
        m_stream.open(path, std::ios::binary | std::ios::in | std::ios::out);
#endif
    }

    [[nodiscard]] bool isOpen() const {
#if defined(_WIN32)
        return m_handle.valid();
#else
        return m_stream.is_open();
#endif
    }

    void overwriteFromStart(std::string_view text) {
#if defined(_WIN32)
        require(m_handle.valid(), "OpenFileWriter handle closed");
        LARGE_INTEGER zero{};
        require(SetFilePointerEx(m_handle.get(), zero, nullptr, FILE_BEGIN) != 0, "OpenFileWriter seek failed");
        DWORD written = 0;
        require(WriteFile(m_handle.get(), text.data(), static_cast<DWORD>(text.size()), &written, nullptr) != 0 &&
                    written == static_cast<DWORD>(text.size()),
                "OpenFileWriter write failed");
        require(SetEndOfFile(m_handle.get()) != 0, "OpenFileWriter truncate failed");
        require(FlushFileBuffers(m_handle.get()) != 0, "OpenFileWriter flush failed");
#else
        m_stream.seekp(0);
        m_stream.write(text.data(), static_cast<std::streamsize>(text.size()));
        m_stream.flush();
        require(m_stream.good(), "OpenFileWriter write failed");
#endif
    }

    void close() {
#if defined(_WIN32)
        m_handle.reset();
#else
        m_stream.close();
#endif
    }

private:
#if defined(_WIN32)
    transport::win::Win m_handle;
#else
    std::ofstream m_stream;
#endif
};

std::string sha256Text(std::string_view content) {
    return wire::sha256Hex(content);
}

wire::Response ask(Raw& raw, const std::string& method, Json params = Json::object(), std::string* payload = nullptr) {
    return raw.response(raw.request(method, std::move(params)), nullptr, payload);
}

wire::Response askBody(Raw& raw, const std::string& method, const Json& body, std::string* payload = nullptr) {
    Json params = Json::object();
    if (body.contains("mutationId")) params["mutationId"] = body["mutationId"];
    return raw.response(raw.request(method, std::move(params), body.dump()), nullptr, payload);
}

std::string why(const wire::Response& reply) { return reply.error ? reply.error->message : std::string("ok"); }

Json stageFile(Client& client, const Fixture& f, const std::string& name, const std::string& content) {
    const auto staged = okValue(
        client.call("assets.stage", {{"projectId", f.users.at("1").at("projectId")}, {"name", name}, {"contentType", "text/plain"}}).wait(),
        "assets.stage").result;
    writeFile(staged.at("path").get<std::string>(), content);
    return staged;
}

bool journalDirClean(const Fixture& f) {
    const fs::path dir = f.dir / ".nodetool-file-journal" / server::filebatch::databaseJournalHash(f.database);
    std::error_code ec;
    return !fs::exists(dir, ec) || fs::is_empty(dir, ec);
}

std::size_t indexOf(const std::vector<std::string>& trace, const std::string& item) {
    const auto it = std::find(trace.begin(), trace.end(), item);
    require(it != trace.end(), "missing trace item '" + item + "' in " + Json(trace).dump());
    return static_cast<std::size_t>(std::distance(trace.begin(), it));
}

// 1. Atomicity, mutationId replay (no duplicate events), Client::rowsWrite helper, and reconnect retry classes.
void atomicityAndMutationReplay() {
    const Fixture f = makeFixture("gw-atomic", 1);
    const std::string tlId = f.timeline("1", 0);
    const std::string tlUpdated = f.updatedAt("1", 0);
    const std::string projectId = f.users.at("1").at("projectId");

    auto watcher = connect(f.database);
    Watch watch;
    watch.attach(*watcher, "timeline", "");
    require(watch.waitCount(1), "watcher initial Resync");
    const std::size_t before = watch.events->size();

    auto client = connect(f.database);
    require(client->supports("store.generic.v1"), "client advertises store.generic.v1");

    // Atomic batch with put + check + patch + delete, plus event.
    const std::string mutId = hex32();
    const std::string newScriptId = hex32();
    const std::string now = "2099-12-10T12:00:00.000Z";
    RowsWriteRequest req;
    req.mutationId = mutId;
    req.ops = Json::array({
        {{"put", "script"},
         {"values",
          {{"id", newScriptId},
           {"project_id", projectId},
           {"name", "Created Script"},
           {"document", "{\"blocks\":[]}"},
           {"created_at", now},
           {"updated_at", now}}}},
        {{"check", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlUpdated}}}},
        {{"patch", "timeline"},
         {"id", tlId},
         {"expect", {{"updated_at", tlUpdated}}},
         {"set", {{"name", "Renamed Atomically"}, {"updated_at", now}}}},
    });
    req.events = Json::array({
        {{"kind", "timeline"},
         {"id", tlId},
         {"projectId", projectId},
         {"change", "updated"},
         {"revision", {{"updatedAt", now}, {"schemaVersion", 1}}}},
    });

    const auto first = okValue(rowsWrite(*client, req).wait(), "first rows.write");
    require(!first.replayed, "first write is not a replay");
    require(first.results.size() == 3, "three op results");
    require(first.results[0].at("id") == newScriptId, "put returned script id");
    require(first.results[2].at("name") == "Renamed Atomically", "patch returned updated row");
    require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Renamed Atomically",
            "timeline patched in DB");
    require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + newScriptId + "'") == "Created Script",
            "script inserted in DB");
    require(watch.waitCount(before + 1), "watcher got one timeline event");
    require(watch.events->at(before).id == tlId && watch.events->at(before).writerInstance == client->instanceId(),
            "event stamped with writerInstance");

    // Replay with the same mutationId: returns replayed=true + identical results, emits NO new events.
    const auto replay = okValue(rowsWrite(*client, req).wait(), "replayed rows.write");
    require(replay.replayed, "replay flag set");
    require(replay.results == first.results, "replay returns identical results");
    require(watch.settle(milliseconds(200)) == before + 1, "replay emitted no duplicate events");

    // Mid-batch conflict rolls back op 0 and emits NO events.
    const std::string abortedScriptId = hex32();
    Raw raw = Raw::open(f.database);
    const auto conflictResp = askBody(raw, "rows.write",
                                      {{"ops",
                                        {{{"put", "script"},
                                          {"values",
                                           {{"id", abortedScriptId},
                                            {"project_id", projectId},
                                            {"name", "Should Rollback"},
                                            {"document", "{}"},
                                            {"created_at", now},
                                            {"updated_at", now}}}},
                                         {{"patch", "timeline"},
                                          {"id", tlId},
                                          {"expect", {{"updated_at", "1999-01-01T00:00:00.000Z"}}},
                                          {"set", {{"name", "Never Applied"}}}}}},
                                       {"events", {{{"kind", "timeline"}, {"id", tlId}, {"change", "updated"}}}}});
    require(refusedWith(conflictResp, ErrorCode::Conflict), "stale expect returns conflict: " + why(conflictResp));
    require(conflictResp.error->data.at("index") == 1, "conflict carries failing op index");
    require(conflictResp.error->data.at("current").at("updated_at") == now,
            "conflict carries current values: " + conflictResp.error->data.dump());
    require(sqlText(f.database, "SELECT count(*) FROM scripts WHERE id = '" + abortedScriptId + "'") == "0",
            "op 0 rolled back on op 1 conflict");
    require(watch.settle(milliseconds(200)) == before + 1, "conflict emitted no events");

    // Reconnect retry classification:
    // (a) rows.write WITH mutationId retries automatically after dropped reply and succeeds with replayed=true.
    okValue(client->call("test.dropNextReply", {{"method", "rows.write"}}).wait(), "arm dropNextReply rows.write");
    const std::string retryMut = hex32();
    RowsWriteRequest retryReq;
    retryReq.mutationId = retryMut;
    retryReq.ops = Json::array({
        {{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", now}}}, {"set", {{"name", "After Reconnect Retry"}}}},
    });
    const auto retried = okValue(rowsWrite(*client, retryReq).wait(), "rows.write with mutationId retries on drop");
    require(retried.replayed, "second attempt replayed committed mutationId");
    require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "After Reconnect Retry",
            "retry write persisted");

    // (b) rows.write WITHOUT mutationId fails Offline ("outcome_unknown") on dropped reply.
    okValue(client->call("test.dropNextReply", {{"method", "rows.write"}}).wait(), "arm dropNextReply rows.write no mut");
    RowsWriteRequest noMutReq;
    noMutReq.ops = Json::array({
        {{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", now}}}, {"set", {{"name", "No Mut"}}}},
    });
    const auto noMutRes = rowsWrite(*client, noMutReq).wait();
    require(!noMutRes && noMutRes.error().code == Errc::Offline && noMutRes.error().subject == "outcome_unknown",
            "rows.write without mutationId returns Offline/outcome_unknown");

    // (c) sql.exec fails Offline ("outcome_unknown") on dropped reply.
    okValue(client->call("test.dropNextReply", {{"method", "sql.exec"}}).wait(), "arm dropNextReply sql.exec");
    const auto sqlRes = client->call("sql.exec", {{"sql", "SELECT 1"}}).wait();
    require(!sqlRes && sqlRes.error().code == Errc::Offline && sqlRes.error().subject == "outcome_unknown",
            "sql.exec returns Offline/outcome_unknown");

    close(client);
    close(watcher);
    finish(f);
}

// 2. keepPrevious (other_writer, labeled, auto interval/prune, savepoint failure isolation), schemaVersion non-downgrade, children cascade.
void keepPreviousSchemaVersionAndCascades() {
    const Fixture f = makeFixture("gw-versions", 1);
    const std::string tlId = f.timeline("1", 0);

    // Customize descriptors.json so timeline has minIntervalMs=0 and maxKeep=2 for deterministic auto pruning.
    Json desc = Json::parse(readFile(NODETOOL_DAEMON_DESCRIPTORS_JSON));
    for (auto& tbl : desc.at("tables")) {
        if (tbl.at("kind") == "timeline") {
            tbl["versions"]["minIntervalMs"] = 0;
            tbl["versions"]["maxKeep"] = 2;
        }
    }
    const fs::path customDesc = f.work / "descriptors-prune.json";
    writeFile(customDesc, desc.dump(2));

    auto keeper = connect(f.database, "1", {"--descriptors", customDesc.string()});
    const std::string writerA = hex32();
    const std::string writerB = hex32();
    Raw raw = Raw::open(f.database, "1", writerA);

    std::string tlRev = f.updatedAt("1", 0);

    // Initial write from writerA stamps last_writer_instance = writerA (initial stored value was NULL -> no previous writer).
    const auto w1 = askBody(raw, "rows.write",
                            {{"writerId", writerA},
                             {"ops", {{{"patch", "timeline"},
                                       {"id", tlId},
                                       {"expect", {{"updated_at", tlRev}}},
                                       {"set", {{"name", "Rev 1"}, {"schema_version", 2}}},
                                       {"keepPrevious", "other_writer"}}}}});
    require(w1.ok(), "w1 ok: " + why(w1));
    const std::string prevTlRev = tlRev;
    tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    require(tlRev > prevTlRev, "N7: revisioned patch omitting updated_at auto-advanced monotonically: " + tlRev);

    // N7 (Pass 2): two patches with the SAME expect.updated_at MUST NOT both succeed, and set.updated_at <= current is refused.
    const auto staleRetry = askBody(raw, "rows.write",
                                    {{"writerId", writerB},
                                     {"ops", {{{"patch", "timeline"},
                                               {"id", tlId},
                                               {"expect", {{"updated_at", prevTlRev}}},
                                               {"set", {{"name", "Stale Must Conflict"}}}}}}});
    require(refusedWith(staleRetry, ErrorCode::Conflict), "N7: second patch with same expect.updated_at fails with Conflict: " + why(staleRetry));
    const auto nonAdvancing = askBody(raw, "rows.write",
                                      {{"writerId", writerB},
                                       {"ops", {{{"patch", "timeline"},
                                                 {"id", tlId},
                                                 {"expect", {{"updated_at", tlRev}}},
                                                 {"set", {{"name", "Same Rev"}, {"updated_at", tlRev}}}}}}});
    require(refusedWith(nonAdvancing, ErrorCode::Validation), "N7: explicit updated_at <= current refused: " + why(nonAdvancing));

    require(sqlText(f.database, "SELECT last_writer_instance FROM timeline_sequences WHERE id = '" + tlId + "'") == writerA,
            "w1 stamped last_writer_instance");
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'") == "0",
            "initial NULL writer skips other_writer version");

    // Same writer (writerA) with other_writer -> does NOT create a new version.
    const auto w2 = askBody(raw, "rows.write",
                            {{"writerId", writerA},
                             {"ops", {{{"patch", "timeline"},
                                       {"id", tlId},
                                       {"expect", {{"updated_at", tlRev}}},
                                       {"set", {{"name", "Rev 2"}}},
                                       {"keepPrevious", "other_writer"}}}}});
    require(w2.ok(), "w2 ok: " + why(w2));
    tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'") == "0",
            "same writer skips other_writer version");

    // Different writer (writerB) with other_writer -> creates a version with previous name "Rev 2".
    const auto w3 = askBody(raw, "rows.write",
                            {{"writerId", writerB},
                             {"ops", {{{"patch", "timeline"},
                                       {"id", tlId},
                                       {"expect", {{"updated_at", tlRev}}},
                                       {"set", {{"name", "Rev 3"}}},
                                       {"keepPrevious", "other_writer"}}}}});
    require(w3.ok(), "w3 ok: " + why(w3));
    tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'") == "1",
            "other writer creates version");
    require(sqlText(f.database, "SELECT name FROM timeline_sequence_versions WHERE timeline_id = '" + tlId +
                                    "' ORDER BY version DESC LIMIT 1") == "Rev 2",
            "other_writer copied previous row name");

    // Labeled version always creates a manual version with the requested label.
    const auto w4 = askBody(raw, "rows.write",
                            {{"writerId", writerB},
                             {"ops", {{{"patch", "timeline"},
                                       {"id", tlId},
                                       {"expect", {{"updated_at", tlRev}}},
                                       {"set", {{"name", "Rev 4"}}},
                                       {"keepPrevious", {{"label", "Before restore"}}}}}}});
    require(w4.ok(), "w4 labeled ok: " + why(w4));
    tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    require(sqlText(f.database, "SELECT save_type || ':' || name FROM timeline_sequence_versions WHERE timeline_id = '" + tlId +
                                    "' ORDER BY version DESC LIMIT 1") == "manual:Before restore",
            "labeled version saved as manual with label");

    // Auto pruning: maxKeep=2 keeps at most 2 autosave versions while keeping manual versions intact.
    for (int i = 5; i <= 7; ++i) {
        const auto wi = askBody(raw, "rows.write",
                                {{"writerId", writerB},
                                 {"ops", {{{"patch", "timeline"},
                                           {"id", tlId},
                                           {"expect", {{"updated_at", tlRev}}},
                                           {"set", {{"name", "Rev " + std::to_string(i)}}},
                                           {"keepPrevious", "auto"}}}}});
        require(wi.ok(), "auto version write ok: " + why(wi));
        tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    }
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId +
                                    "' AND save_type = 'autosave'") == "2",
            "autosave versions pruned to maxKeep=2");
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId +
                                    "' AND save_type = 'manual'") == "1",
            "manual version preserved during prune");

    // Savepoint isolation: trigger fails version insert with ABORT, main timeline patch MUST still commit!
    sql(f.database, "CREATE TRIGGER fail_version_insert BEFORE INSERT ON timeline_sequence_versions "
                    "BEGIN SELECT RAISE(ABORT, 'simulated version error'); END;");
    const auto w5 = askBody(raw, "rows.write",
                            {{"writerId", writerA},
                             {"ops", {{{"patch", "timeline"},
                                       {"id", tlId},
                                       {"expect", {{"updated_at", tlRev}}},
                                       {"set", {{"name", "Committed Despite Version Failure"}}},
                                       {"keepPrevious", {{"label", "Will Fail"}}}}}}});
    require(w5.ok(), "main write commits despite version savepoint error: " + why(w5));
    tlRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
    require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Committed Despite Version Failure",
            "main row committed");
    sql(f.database, "DROP TRIGGER fail_version_insert;");

    // N4: trigger that rolls back the outer transaction (RAISE(ROLLBACK)) MUST abort the batch and NOT autocommit the patch!
    {
        const std::string rollbackScriptId = hex32();
        const std::string projectId = f.users.at("1").at("projectId");
        sql(f.database, "CREATE TRIGGER rollback_version_insert BEFORE INSERT ON timeline_sequence_versions "
                        "BEGIN SELECT RAISE(ROLLBACK, 'simulated outer rollback'); END;");
        const auto wRb = askBody(raw, "rows.write",
                                 {{"writerId", writerB},
                                  {"ops",
                                   {{{"put", "script"},
                                     {"values",
                                      {{"id", rollbackScriptId},
                                       {"project_id", projectId},
                                       {"name", "Must Rollback"},
                                       {"document", "{}"},
                                       {"created_at", "2026-12-10T12:00:00.000Z"},
                                       {"updated_at", "2026-12-10T12:00:00.000Z"}}}},
                                    {{"patch", "timeline"},
                                     {"id", tlId},
                                     {"expect", {{"updated_at", tlRev}}},
                                     {"set", {{"name", "MUST NOT AUTOCOMMIT"}}},
                                     {"keepPrevious", {{"label", "Outer Rollback"}}}}}}});
        sql(f.database, "DROP TRIGGER rollback_version_insert;");
        require(!wRb.ok(), "N4: outer rollback during snapshot fails the batch");
        require(sqlText(f.database, "SELECT count(*) FROM scripts WHERE id = '" + rollbackScriptId + "'") == "0",
                "N4: op 0 did not persist");
        require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Committed Despite Version Failure",
                "N4: main timeline patch did NOT autocommit after outer rollback");
    }

    // N7: revisioned patches and deletes MUST require the base revision column in expect, and reject filtered delete by where.
    require(refusedWith(askBody(raw, "rows.write",
                                {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"set", {{"name", "No Expect"}}}}}}}),
                        ErrorCode::Validation),
            "N7: revisioned patch without expect refused");
    require(refusedWith(askBody(raw, "rows.write",
                                {{"ops", {{{"patch", "timeline"},
                                           {"id", tlId},
                                           {"expect", {{"name", "Committed Despite Version Failure"}}},
                                           {"set", {{"name", "Wrong Expect Col"}}}}}}}),
                        ErrorCode::Validation),
            "N7: revisioned patch missing revision column in expect refused");
    require(refusedWith(askBody(raw, "rows.write",
                                {{"ops", {{{"delete", "timeline"}, {"id", tlId}}}}}),
                        ErrorCode::Validation),
            "N7: revisioned delete by id without expect.updated_at refused");
    require(refusedWith(askBody(raw, "rows.write",
                                {{"ops", {{{"delete", "timeline"},
                                           {"where", {{{"column", "id"}, {"op", "="}, {"value", tlId}}}}}}}}),
                        ErrorCode::Validation),
            "N7: filtered delete by where on revisioned kind refused");

    // schemaVersion non-downgrade: stored schema_version is 2, writing 1 must be refused.
    const auto downgrade = askBody(raw, "rows.write",
                                   {{"ops", {{{"patch", "timeline"},
                                             {"id", tlId},
                                             {"expect", {{"updated_at", tlRev}}},
                                             {"set", {{"schema_version", 1}}}}}}});
    require(refusedWith(downgrade, ErrorCode::SchemaDowngrade), "schema downgrade refused: " + why(downgrade));

    // children cascade: deleting timeline with base revision removes all its timeline_sequence_versions rows.
    require(std::stoi(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'")) > 0,
            "versions exist before delete");
    const auto del = askBody(raw, "rows.write",
                             {{"ops", {{{"delete", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}}}}});
    require(del.ok(), "delete timeline ok: " + why(del));
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequences WHERE id = '" + tlId + "'") == "0", "timeline deleted");
    require(sqlText(f.database, "SELECT count(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'") == "0",
            "child versions cascaded on delete");

    close(keeper);
    finish(f);
}

// 3. Generation multi-column lease check + separate subscribers for document and asset changes.
void generationLeaseTakeoverAndSeparateSubscribers() {
    const Fixture f = makeFixture("gw-lease-subs", 1);
    const std::string projectId = f.users.at("1").at("projectId");
    const std::string now = "2026-12-10T12:10:00.000Z";

    auto watcher = connect(f.database);
    Watch scriptWatch;
    Watch assetWatch;
    scriptWatch.attach(*watcher, "script", "");
    assetWatch.attach(*watcher, "asset", "");
    require(scriptWatch.waitCount(1) && assetWatch.waitCount(1), "both watchers received initial Resync");
    const std::size_t scriptBefore = scriptWatch.events->size();
    const std::size_t assetBefore = assetWatch.events->size();

    Raw raw = Raw::open(f.database);

    // Seed prediction + generation_attempt owned by worker-a at lease_version=1.
    const std::string predId = hex32();
    const std::string attemptId = hex32();
    const auto seed = askBody(raw, "rows.write",
                              {{"ops",
                                {{{"put", "prediction"},
                                  {"values",
                                   {{"id", predId},
                                    {"project_id", projectId},
                                    {"node_id", "n1"},
                                    {"node_type", "image.generate"},
                                    {"provider", "test"},
                                    {"model", "m1"},
                                    {"status", "running"},
                                    {"created_at", now}}}},
                                 {{"put", "generation_attempt"},
                                  {"values",
                                   {{"id", attemptId},
                                    {"generation_id", predId},
                                    {"attempt_number", 1},
                                    {"provider", "test"},
                                    {"lease_owner", "worker-a"},
                                    {"lease_version", 1},
                                    {"created_at", now},
                                    {"updated_at", now}}}}}}});
    require(seed.ok(), "seed generation rows: " + why(seed));

    // Worker A writes an output guarded by multi-column check (lease_owner + lease_version).
    const std::string out1Id = hex32();
    const auto workerAOk = askBody(raw, "rows.write",
                                   {{"ops",
                                     {{{"check", "generation_attempt"},
                                       {"id", attemptId},
                                       {"expect", {{"lease_owner", "worker-a"}, {"lease_version", 1}}}},
                                      {{"put", "generation_output"},
                                       {"values",
                                        {{"id", out1Id},
                                         {"generation_id", predId},
                                         {"attempt_id", attemptId},
                                         {"output_key", "primary"},
                                         {"output_index", 0},
                                         {"output_type", "image"},
                                         {"status", "ready"},
                                         {"created_at", now},
                                         {"updated_at", now}}}}}}});
    require(workerAOk.ok(), "active lease holder succeeds: " + why(workerAOk));

    // Worker B takes over the lease (lease_owner="worker-b", lease_version=2).
    const auto takeover = askBody(raw, "rows.write",
                                  {{"ops",
                                    {{{"patch", "generation_attempt"},
                                      {"id", attemptId},
                                      {"expect", {{"lease_owner", "worker-a"}, {"lease_version", 1}}},
                                      {"set", {{"lease_owner", "worker-b"}, {"lease_version", 2}}}}}}});
    require(takeover.ok(), "lease takeover succeeds: " + why(takeover));

    // Former lease holder (Worker A) is refused with Conflict carrying current lease columns, and output is NOT written.
    const std::string out2Id = hex32();
    const auto staleWorker = askBody(raw, "rows.write",
                                     {{"ops",
                                       {{{"check", "generation_attempt"},
                                         {"id", attemptId},
                                         {"expect", {{"lease_owner", "worker-a"}, {"lease_version", 1}}}},
                                        {{"put", "generation_output"},
                                         {"values",
                                          {{"id", out2Id},
                                           {"generation_id", predId},
                                           {"attempt_id", attemptId},
                                           {"output_key", "secondary"},
                                           {"output_index", 1},
                                           {"output_type", "image"},
                                           {"status", "ready"},
                                           {"created_at", now},
                                           {"updated_at", now}}}}}}});
    require(refusedWith(staleWorker, ErrorCode::Conflict), "former lease holder refused: " + why(staleWorker));
    require(staleWorker.error->data.at("current").at("lease_owner") == "worker-b" &&
                staleWorker.error->data.at("current").at("lease_version") == 2,
            "conflict reports current multi-column lease: " + staleWorker.error->data.dump());
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_generation_outputs WHERE id = '" + out2Id + "'") == "0",
            "refused output was not inserted");

    // Combined document (script) + asset write publishes once to each separate subscriber.
    const std::string scriptId = hex32();
    const std::string assetId = hex32();
    const std::string comboMut = hex32();
    const Json comboBody = {
        {"mutationId", comboMut},
        {"ops",
         {{{"put", "script"},
           {"values",
            {{"id", scriptId},
             {"project_id", projectId},
             {"name", "Doc"},
             {"document", "{}"},
             {"created_at", now},
             {"updated_at", now}}}},
          {{"put", "asset"},
           {"values",
            {{"id", assetId},
             {"project_id", projectId},
             {"name", "Asset.txt"},
             {"content_type", "text/plain"},
             {"created_at", now},
             {"updated_at", now}}}}}},
        {"events",
         {{{"kind", "script"}, {"id", scriptId}, {"projectId", projectId}, {"change", "created"}},
          {{"kind", "asset"}, {"id", assetId}, {"projectId", projectId}, {"change", "created"}}}}};
    require(askBody(raw, "rows.write", comboBody).ok(), "combined script+asset write ok");
    require(scriptWatch.waitCount(scriptBefore + 1), "script watcher got 1 event");
    require(assetWatch.waitCount(assetBefore + 1), "asset watcher got 1 event");
    require(scriptWatch.events->at(scriptBefore).id == scriptId, "script watcher saw scriptId");
    require(assetWatch.events->at(assetBefore).id == assetId, "asset watcher saw assetId");

    // Replay publishes nothing to either watcher.
    const auto comboReplay = askBody(raw, "rows.write", comboBody);
    require(comboReplay.ok() && comboReplay.result.at("replayed") == true, "combined write replayed");
    require(scriptWatch.settle(milliseconds(200)) == scriptBefore + 1, "script watcher got no duplicate");
    require(assetWatch.settle(milliseconds(200)) == assetBefore + 1, "asset watcher got no duplicate");

    close(watcher);
    finish(f);
}

// 4. Combined file batch (publish + move + remove) + file_changed expectHash refusal + FolderRoots refusal.
void combinedFileBatchAndFileChanged() {
    const Fixture f = makeFixture("gw-files", 1);
    const std::string tlId = f.timeline("1", 0);
    const fs::path folder = f.folder("1");
    const fs::path docFile = folder / "doc.txt";
    const fs::path moveFrom = folder / "old-name.txt";
    const fs::path moveTo = folder / "moved" / "new-name.txt";
    const fs::path removeTarget = folder / "obsolete.txt";
    writeFile(docFile, "original-doc");
    writeFile(moveFrom, "moving-bytes");
    writeFile(removeTarget, "delete-me");

    auto client = connect(f.database);
    const Json staged = stageFile(*client, f, "doc-v2.txt", "replaced-doc-v2");
    const std::string handle = staged.at("handle");

    // Mismatched expectHash aborts BEFORE touching any file or SQLite row.
    const std::string tlRev = f.updatedAt("1", 0);
    Raw raw = Raw::open(f.database);
    const auto badHash = askBody(raw, "rows.write",
                                 {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "Should Not Commit"}}}}}},
                                  {"files",
                                   {{{"publish", docFile.string()}, {"staged", handle}, {"expectHash", sha256Text("wrong-content")}},
                                    {{"move", moveFrom.string()}, {"to", moveTo.string()}, {"expectHash", sha256Text("moving-bytes")}},
                                    {{"remove", removeTarget.string()}, {"expectHash", sha256Text("delete-me")}}}}});
    require(refusedWith(badHash, ErrorCode::FileChanged), "bad expectHash returns file_changed: " + why(badHash));
    require(badHash.error->data.at("actualHash") == sha256Text("original-doc"),
            "file_changed reports actualHash: " + badHash.error->data.dump());
    require(readFile(docFile) == "original-doc", "doc untouched after file_changed");
    require(fs::exists(moveFrom) && !fs::exists(moveTo), "move untouched after file_changed");
    require(fs::exists(removeTarget), "remove untouched after file_changed");
    require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") != "Should Not Commit",
            "SQLite untouched after file_changed");

    // Path outside FolderRoots is refused with GrantDenied before touching anything.
    const fs::path outsidePath = f.work / "outside-root.txt";
    const auto outsideResp = askBody(raw, "rows.write",
                                     {{"files", {{{"publish", outsidePath.string()}, {"staged", handle}}}}});
    require(refusedWith(outsideResp, ErrorCode::GrantDenied), "outside root refused with grant_denied: " + why(outsideResp));
    require(!fs::exists(outsidePath), "outside file not created");

    // Valid combined batch: publish (replace) + move + remove + row patch in one transaction.
    const auto okResp = askBody(raw, "rows.write",
                                {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "Batch Committed"}}}}}},
                                 {"files",
                                  {{{"publish", docFile.string()}, {"staged", handle}, {"expectHash", sha256Text("original-doc")}},
                                   {{"move", moveFrom.string()}, {"to", moveTo.string()}, {"expectHash", sha256Text("moving-bytes")}},
                                   {{"remove", removeTarget.string()}, {"expectHash", sha256Text("delete-me")}}}}});
    require(okResp.ok(), "combined file batch ok: " + why(okResp));
    require(readFile(docFile) == "replaced-doc-v2", "doc replaced atomically");
    require(!fs::exists(moveFrom) && readFile(moveTo) == "moving-bytes", "file moved with exact bytes");
    require(!fs::exists(removeTarget), "obsolete file removed");
    require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "Batch Committed",
            "SQLite row committed");
    require(journalDirClean(f), "file journal cleaned up after durable commit");

    close(client);
    finish(f);
}

// Helper for crash-recovery matrix on a combined publish + move + remove + row update batch.
void runCrashPointCase(const std::string& tag, const std::string& crashPoint, bool expectCommitted, bool crashDuringRecovery) {
    const Fixture f = makeFixture("gw-crash-" + tag, 1);
    const std::string tlId = f.timeline("1", 0);
    const std::string origName = sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'");
    const fs::path folder = f.folder("1");
    const fs::path docFile = folder / "doc.txt";
    const fs::path moveFrom = folder / "from.txt";
    const fs::path moveTo = folder / "sub" / "to.txt";
    const fs::path removeTarget = folder / "bye.txt";
    writeFile(docFile, "before-doc");
    writeFile(moveFrom, "before-move");
    writeFile(removeTarget, "before-remove");

    auto client = connect(f.database);
    const Json staged = stageFile(*client, f, "doc-new.txt", "after-doc");
    const std::string handle = staged.at("handle");

    okValue(client->call("test.crashFileBatch", {{"point", crashPoint}}).wait(), "arm crashFileBatch " + crashPoint);

    // Keep `client` connected until the daemon crashes so its staged file is not discarded on disconnect.
    Raw raw = Raw::open(f.database);
    const std::string tlRev = f.updatedAt("1", 0);
    const std::string mutId = hex32();
    (void)raw.request("rows.write", {{"mutationId", mutId}},
                      Json{{"mutationId", mutId},
                           {"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "After Crash Commit"}}}}}},
                           {"files",
                            {{{"publish", docFile.string()}, {"staged", handle}, {"expectHash", sha256Text("before-doc")}},
                             {{"move", moveFrom.string()}, {"to", moveTo.string()}, {"expectHash", sha256Text("before-move")}},
                             {{"remove", removeTarget.string()}, {"expectHash", sha256Text("before-remove")}}}}}.dump());
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "daemon exited at crash point " + crashPoint);
    close(client);

    // Optional crash DURING startup recovery: arm one-shot marker file so first restart crashes mid-recovery.
    if (crashDuringRecovery) {
        const fs::path marker = f.work / "crash-recovery.marker";
        writeFile(marker, "1");
        setEnv("NODETOOL_DAEMON_CRASH_RECOVERY_MARKER", marker.string());
        // Spawn a daemon directly; it should crash during recovery after consuming the marker file.
        auto firstRestart = Client::connect(options(f.database));
        unsetEnv("NODETOOL_DAEMON_CRASH_RECOVERY_MARKER");
        // Client::connect may retry after crash and succeed on the 2nd launch once the marker is consumed!
        require(firstRestart.has_value(), "daemon recovered after mid-recovery crash (" + tag + ")");
        require(!fs::exists(marker), "recovery crash marker was consumed");
        close(firstRestart.value());
        stopDaemon(f.database);
    }

    // Reopen TWICE and verify exact state both times (idempotent recovery).
    for (int reopen = 1; reopen <= 2; ++reopen) {
        auto reopened = connect(f.database);
        require(journalDirClean(f), tag + " reopen #" + std::to_string(reopen) + ": journal cleaned up");
        const std::string currentName = sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'");
        if (expectCommitted) {
            require(currentName == "After Crash Commit", tag + " reopen #" + std::to_string(reopen) + ": row committed");
            require(readFile(docFile) == "after-doc", tag + ": doc has committed bytes");
            require(!fs::exists(moveFrom) && readFile(moveTo) == "before-move", tag + ": move preserved");
            require(!fs::exists(removeTarget), tag + ": remove preserved");
        } else {
            require(currentName == origName, tag + " reopen #" + std::to_string(reopen) + ": row unchanged (" + currentName + ")");
            require(readFile(docFile) == "before-doc", tag + ": doc restored to original bytes");
            require(readFile(moveFrom) == "before-move" && !fs::exists(moveTo), tag + ": move undone");
            require(readFile(removeTarget) == "before-remove", tag + ": removed file restored");
        }
        close(reopened);
        stopDaemon(f.database);
    }
    finish(f);
}

// 5. Crash recovery matrix + external-edit conflict preservation + durability sync order & PRAGMA synchronous=FULL.
void crashRecoveryAndDurabilitySyncOrder() {
    runCrashPointCase("after-journal", "after_journal", false, false);
    runCrashPointCase("after-op0", "after_op:0", false, false);
    runCrashPointCase("after-op1", "after_op:1", false, false);
    runCrashPointCase("after-op2", "after_op:2", false, false);
    runCrashPointCase("before-commit", "before_commit", false, false);
    runCrashPointCase("after-commit", "after_commit", true, false);
    runCrashPointCase("during-recovery-uncommitted", "before_commit", false, true);
    runCrashPointCase("during-recovery-committed", "after_commit", true, true);

    // External edit preservation: if a user edits a file externally after an uncommitted crash, recovery does NOT overwrite it.
    {
        const Fixture f = makeFixture("gw-ext-conflict", 1);
        const fs::path docFile = f.folder("1") / "ext.txt";
        writeFile(docFile, "v1");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "ext-v2.txt", "v2-from-daemon");
        okValue(client->call("test.crashFileBatch", {{"point", "before_commit"}}).wait(), "arm before_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"publish", docFile.string()},
                                           {"staged", staged.at("handle")},
                                           {"expectHash", sha256Text("v1")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "daemon exited before commit");
        close(client);
        require(readFile(docFile) == "v2-from-daemon", "daemon applied v2 before crash");

        // External editor overwrites the file before daemon restarts.
        writeFile(docFile, "external-user-edit");

        auto reopened = connect(f.database);
        require(readFile(docFile) == "external-user-edit", "recovery preserved external edit instead of clobbering");
        const auto traceRes = okValue(reopened->call("test.fileBatchTrace").wait(), "fileBatchTrace").result;
        require(traceRes.at("conflicts").is_array() && !traceRes.at("conflicts").empty(),
                "recovery recorded external conflict: " + traceRes.dump());
        close(reopened);
        finish(f);
    }

    // Durability sync-order verification + PRAGMA synchronous = FULL check.
    {
        const Fixture f = makeFixture("gw-sync-order", 1);
        const fs::path folder = f.folder("1");
        const fs::path docFile = folder / "sync-doc.txt";
        const fs::path moveFrom = folder / "sync-from.txt";
        const fs::path moveTo = folder / "sync-to.txt";
        const fs::path remFile = folder / "sync-rem.txt";
        writeFile(docFile, "s1");
        writeFile(moveFrom, "m1");
        writeFile(remFile, "r1");

        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "sync-v2.txt", "s2");
        RowsWriteRequest req;
        req.mutationId = hex32();
        req.files = Json::array({
            {{"publish", docFile.string()}, {"staged", staged.at("handle")}, {"expectHash", sha256Text("s1")}},
            {{"move", moveFrom.string()}, {"to", moveTo.string()}, {"expectHash", sha256Text("m1")}},
            {{"remove", remFile.string()}, {"expectHash", sha256Text("r1")}},
        });
        okValue(rowsWrite(*client, req).wait(), "durable file batch");

        const auto traceJson = okValue(client->call("test.fileBatchTrace").wait(), "fileBatchTrace").result.at("trace");
        const auto trace = traceJson.get<std::vector<std::string>>();
        const std::size_t jWrite = indexOf(trace, "journal.write");
        const std::size_t jSync = indexOf(trace, "journal.sync");
        const std::size_t op0Write = indexOf(trace, "op.write:0");
        const std::size_t op0Sync = indexOf(trace, "op.sync:0");
        const std::size_t op1Write = indexOf(trace, "op.write:1");
        const std::size_t op1Sync = indexOf(trace, "op.sync:1");
        const std::size_t op2Write = indexOf(trace, "op.write:2");
        const std::size_t op2Sync = indexOf(trace, "op.sync:2");
        const std::size_t commitBegin = indexOf(trace, "sqlite.commit.begin");
        const std::size_t walSync = indexOf(trace, "sqlite.vfs.sync:wal");
        const std::size_t commitDurable = indexOf(trace, "sqlite.commit.durable");
        const std::size_t cleanBegin = indexOf(trace, "journal.cleanup.begin");
        const std::size_t cleanSync = indexOf(trace, "journal.cleanup.sync");
        require(jWrite < jSync && jSync < op0Write && op0Write < op0Sync && op0Sync < op1Write && op1Write < op1Sync &&
                    op1Sync < op2Write && op2Write < op2Sync && op2Sync < commitBegin && commitBegin < walSync &&
                    walSync < commitDurable && commitDurable < cleanBegin && cleanBegin < cleanSync,
                "N29: durability VFS WAL sync order violated: " + traceJson.dump());

        require(sqlText(f.database, "PRAGMA journal_mode") == "wal", "database is in WAL mode");
        close(client);
        finish(f);
    }

    // N29 negative control: disabling SQLite synchronous mode suppresses real VFS WAL sync, failing the check.
    {
        const Fixture f = makeFixture("gw-sync-negative", 1);
        const fs::path docFile = f.folder("1") / "nosync-doc.txt";
        writeFile(docFile, "before");
        setEnv("NODETOOL_DAEMON_TEST_SYNC_MODE", "off");
        auto client = connect(f.database);
        unsetEnv("NODETOOL_DAEMON_TEST_SYNC_MODE");
        const Json staged = stageFile(*client, f, "nosync-v2.txt", "after");
        RowsWriteRequest req;
        req.mutationId = hex32();
        req.files = Json::array({
            {{"publish", docFile.string()}, {"staged", staged.at("handle")}, {"expectHash", sha256Text("before")}},
        });
        okValue(rowsWrite(*client, req).wait(), "negative control file batch");
        const auto trace = okValue(client->call("test.fileBatchTrace").wait(), "fileBatchTrace")
                               .result.at("trace")
                               .get<std::vector<std::string>>();
        require(std::find(trace.begin(), trace.end(), "sqlite.vfs.sync:wal") == trace.end(),
                "N29: disabling synchronous=FULL must omit sqlite.vfs.sync:wal from trace");
        close(client);
        finish(f);
    }
}

// 6. File-bearing sql.batch and sql.tx.commit parity + crash recovery on both sides of SQLite commit.
void sqlFileBatchAndTxCommitCrashRecovery() {
    auto runSqlFileCrash = [](const std::string& mode, const std::string& crashPoint, bool expectCommitted) {
        const Fixture f = makeFixture("gw-sql-" + mode + "-" + crashPoint, 1);
        sql(f.database, "CREATE TABLE sql_file_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
        sql(f.database, "INSERT INTO sql_file_notes (id, body) VALUES ('n1', 'before')");

        const fs::path folder = f.folder("1");
        const fs::path targetFile = folder / "sql-doc.txt";
        const fs::path moveFrom = folder / "sql-a.txt";
        const fs::path moveTo = folder / "sql-b.txt";
        writeFile(targetFile, "sql-before");
        writeFile(moveFrom, "sql-move-bytes");

        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "sql-after.txt", "sql-after");
        const Json files = Json::array({
            {{"publish", targetFile.string()}, {"staged", staged.at("handle")}, {"expectHash", sha256Text("sql-before")}},
            {{"move", moveFrom.string()}, {"to", moveTo.string()}, {"expectHash", sha256Text("sql-move-bytes")}},
        });

        if (!crashPoint.empty()) {
            okValue(client->call("test.crashFileBatch", {{"point", crashPoint}}).wait(), "arm crash " + crashPoint);
        }

        Raw raw = Raw::open(f.database);
        if (mode == "batch") {
            const auto reqId = raw.request("sql.batch",
                                           {{"statements",
                                             {{{"sql", "UPDATE sql_file_notes SET body = ? WHERE id = ?"}, {"params", {"after", "n1"}}}}},
                                            {"files", files}});
            if (crashPoint.empty()) {
                const auto resp = raw.response(reqId);
                require(resp.ok(), "sql.batch with files ok: " + why(resp));
            }
        } else {
            const auto began = ask(raw, "sql.tx.begin");
            require(began.ok(), "sql.tx.begin: " + why(began));
            const std::string txId = began.result.at("txId").get<std::string>();
            require(ask(raw, "sql.exec", {{"txId", txId}, {"sql", "UPDATE sql_file_notes SET body = 'after' WHERE id = 'n1'"}}).ok(),
                    "sql.exec in tx");
            const auto reqId = raw.request("sql.tx.commit", {{"txId", txId}, {"files", files}});
            if (crashPoint.empty()) {
                const auto resp = raw.response(reqId);
                require(resp.ok(), "sql.tx.commit with files ok: " + why(resp));
            }
        }

        if (!crashPoint.empty()) {
            require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "daemon crashed at " + crashPoint);
            close(client);
        } else {
            close(client);
            stopDaemon(f.database);
        }

        // Reopen twice and verify exact SQLite rows, files, clean journal, and cleaned private mutation row.
        for (int reopen = 1; reopen <= 2; ++reopen) {
            auto reopened = connect(f.database);
            require(journalDirClean(f), mode + " " + crashPoint + " journal clean");
            const std::string body = sqlText(f.database, "SELECT body FROM sql_file_notes WHERE id = 'n1'");
            if (expectCommitted) {
                require(body == "after", mode + " " + crashPoint + " SQLite committed");
                require(readFile(targetFile) == "sql-after", mode + " " + crashPoint + " file published");
                require(!fs::exists(moveFrom) && readFile(moveTo) == "sql-move-bytes", mode + " " + crashPoint + " move persisted");
            } else {
                require(body == "before", mode + " " + crashPoint + " SQLite rolled back");
                require(readFile(targetFile) == "sql-before", mode + " " + crashPoint + " file restored");
                require(readFile(moveFrom) == "sql-move-bytes" && !fs::exists(moveTo), mode + " " + crashPoint + " move undone");
            }
            require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "0",
                    mode + " " + crashPoint + " private mutation row cleaned after durable journal cleanup");
            close(reopened);
            stopDaemon(f.database);
        }
        finish(f);
    };

    runSqlFileCrash("batch", "", true);
    runSqlFileCrash("batch", "before_commit", false);
    runSqlFileCrash("batch", "after_commit", true);
    runSqlFileCrash("tx", "", true);
    runSqlFileCrash("tx", "before_commit", false);
    runSqlFileCrash("tx", "after_commit", true);
}

// 7. Regression tests for N2, N3, N8, N9, N10, N11, N12, N13, N15, and N25.
void fileBatchSecurityLocksRecoveryAndEvents() {
    // N2: journal directory name is 64-hex hashed from full identity (namespace, owner, mutationId);
    // malformed mutationId cannot traverse outside journal root, and two users cannot collide.
    {
        const std::string nameA = server::filebatch::journalDirName("__rows_write__", "user1", "../escape");
        const std::string nameB = server::filebatch::journalDirName("__rows_write__", "user2", "../escape");
        require(nameA.size() == 64 && nameB.size() == 64 && nameA != nameB, "N2: distinct 64-hex dir names per user");
        require(nameA.find('/') == std::string::npos && nameA.find("..") == std::string::npos, "N2: no traversal chars");

        const Fixture f = makeFixture("gw-n2-journal", 1);
        const fs::path sentinel = f.dir / "sentinel-must-survive";
        writeFile(sentinel / "keep.txt", "safe");
        const fs::path docFile = f.folder("1") / "n2.txt";
        writeFile(docFile, "v1");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "n2-v2.txt", "v2");
        RowsWriteRequest req;
        req.mutationId = "../sentinel-must-survive";
        req.files = Json::array({{{"publish", docFile.string()}, {"staged", staged.at("handle")}, {"expectHash", sha256Text("v1")}}});
        okValue(rowsWrite(*client, req).wait(), "N2: traversal mutationId safely hashed");
        require(readFile(sentinel / "keep.txt") == "safe", "N2: outside directory untouched by journal cleanup");
        close(client);
        finish(f);
    }

    // N3: staging handles resolve through GapStore registry and reject symlinked staging directories.
    {
        const Fixture f = makeFixture("gw-n3-staging", 1);
        const fs::path outsideDir = f.work / "outside-secret-dir";
        const std::string forgedHandle = hex32();
        writeFile(outsideDir / (forgedHandle + ".part"), "SECRET_OUTSIDE_BYTES");
        writeFile(outsideDir / (forgedHandle + ".json"), R"({"state":"staged"})");

        const fs::path folder = f.folder("1");
        const fs::path dotNodetool = folder / ".nodetool";
        fs::create_directories(dotNodetool);
#if !defined(_WIN32)
        fs::create_directory_symlink(outsideDir, dotNodetool / "staging");
#endif
        const fs::path targetFile = folder / "stolen.txt";
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const auto stolen = askBody(raw, "rows.write",
                                    {{"files", {{{"publish", targetFile.string()}, {"staged", forgedHandle}}}}});
        require(!stolen.ok() && !fs::exists(targetFile), "N3: symlinked / forged staging handle refused");

        // Also test live staging refusal when .nodetool/staging is a symlink.
#if !defined(_WIN32)
        const auto stageRefused = client->call("assets.stage",
                                               {{"projectId", f.users.at("1").at("projectId")},
                                                {"name", "x.txt"},
                                                {"contentType", "text/plain"}}).wait();
        require(!stageRefused.has_value(), "N3: assets.stage refuses symlinked staging dir");
#endif
        close(client);
        finish(f);
    }

    // N8: file batch acquires savefiles::FolderLock before checking expectHash.
    {
        const Fixture f = makeFixture("gw-n8-lock", 1);
        const std::string projectId = f.users.at("1").at("projectId");
        const fs::path docFile = f.folder("1") / "locked.txt";
        writeFile(docFile, "initial");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "locked-v2.txt", "daemon-edit");
        const std::string handle = staged.at("handle");

        std::atomic<bool> lockAcquired{false};
        std::thread cooperatingWriter([&] {
            server::savefiles::FolderLock lock(f.database, "1", projectId,
                                               std::chrono::steady_clock::now() + std::chrono::seconds(10));
            require(lock.held(), "N8: test writer acquired FolderLock");
            lockAcquired.store(true);
            std::this_thread::sleep_for(milliseconds(200));
            writeFile(docFile, "cooperating-writer-edit");
        });
        while (!lockAcquired.load()) std::this_thread::sleep_for(milliseconds(5));

        Raw raw = Raw::open(f.database);
        const auto res = askBody(raw, "rows.write",
                                 {{"files",
                                   {{{"publish", docFile.string()},
                                     {"staged", handle},
                                     {"expectHash", sha256Text("initial")}}}}});
        cooperatingWriter.join();
        require(refusedWith(res, ErrorCode::FileChanged),
                "N8: file batch waited for FolderLock and saw cooperating writer edit: " + why(res));
        require(readFile(docFile) == "cooperating-writer-edit", "N8: cooperating writer edit was not overwritten");
        close(client);
        finish(f);
    }

    // N9, N10, N12, N13, N15, N25: unlink failure, post-rename sync failure rollback,
    // cleanup failure keeps commit marker, journal root sync failure, overlapping paths, oversized event.
    {
        const Fixture f = makeFixture("gw-n9-n15-n25", 1);
        const std::string tlId = f.timeline("1", 0);
        const std::string tlRev = f.updatedAt("1", 0);
        const fs::path folder = f.folder("1");
        const fs::path fileA = folder / "a.txt";
        const fs::path fileB = folder / "b.txt";
        const fs::path fileC = folder / "c.txt";
        writeFile(fileA, "bytes-A");
        writeFile(fileB, "bytes-B");

        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);

        // N15: overlapping move A->B and move B->C refused before touching disk.
        const auto overlap = askBody(raw, "rows.write",
                                     {{"files",
                                       {{{"move", fileA.string()}, {"to", fileB.string()}},
                                        {{"move", fileB.string()}, {"to", fileC.string()}}}}});
        require(refusedWith(overlap, ErrorCode::Validation), "N15: overlapping paths refused: " + why(overlap));
        require(readFile(fileA) == "bytes-A" && readFile(fileB) == "bytes-B" && !fs::exists(fileC), "N15: disk untouched");

        // N13: journal root sync failure aborts before touching project files.
        okValue(client->call("test.failFileBatchOp", {{"op", "journal_root_sync"}}).wait(), "arm journal_root_sync fail");
        const Json staged0 = stageFile(*client, f, "n13.txt", "v2");
        const auto n13Res = askBody(raw, "rows.write",
                                    {{"files", {{{"publish", fileA.string()}, {"staged", staged0.at("handle")}}}}});
        require(!n13Res.ok() && readFile(fileA) == "bytes-A", "N13: failed journal root sync aborts before mutating project files");

        // N9: failed unlink during move fails the batch and restores destination & source.
        okValue(client->call("test.failFileBatchOp", {{"op", "unlink"}}).wait(), "arm unlink fail");
        const auto n9Res = askBody(raw, "rows.write",
                                   {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "N9 Must Rollback"}}}}}},
                                    {"files", {{{"move", fileA.string()}, {"to", fileC.string()}}}}});
        require(!n9Res.ok(), "N9: failed unlink fails the batch");
        require(readFile(fileA) == "bytes-A" && !fs::exists(fileC), "N9: move destination undone and source preserved");
        require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") != "N9 Must Rollback",
                "N9: SQLite rolled back on unlink failure");

        // N10: post-rename sync failure rolls back the failing op itself (op 0).
        okValue(client->call("test.failFileBatchOp", {{"op", "sync_dir"}}).wait(), "arm sync_dir fail");
        const auto n10Res = askBody(raw, "rows.write",
                                    {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "N10 Must Rollback"}}}}}},
                                     {"files", {{{"publish", fileA.string()}, {"staged", staged0.at("handle")}, {"expectHash", sha256Text("bytes-A")}}}}});
        require(!n10Res.ok(), "N10: post-rename sync failure fails the batch");
        require(readFile(fileA) == "bytes-A", "N10: failing op 0 was rolled back to original bytes");
        require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") != "N10 Must Rollback",
                "N10: SQLite rolled back");

        // N12: cleanup failure after durable SQLite commit retains the private commit record so restart
        // treats the batch as COMMITTED and preserves published bytes.
        okValue(client->call("test.failFileBatchOp", {{"op", "cleanup"}}).wait(), "arm cleanup fail");
        const auto n12Res = askBody(raw, "rows.write",
                                    {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "N12 Committed"}}}}}},
                                     {"files", {{{"publish", fileA.string()}, {"staged", staged0.at("handle")}, {"expectHash", sha256Text("bytes-A")}}}}});
        require(n12Res.ok(), "N12: durable commit succeeds even when post-commit cleanup fails: " + why(n12Res));
        require(!journalDirClean(f), "N12: journal remains on disk after cleanup failure");
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "1",
                "N12: private commit record retained while journal is pending");
        close(client);
        stopDaemon(f.database);

        auto reopened = connect(f.database);
        require(journalDirClean(f), "N12: restart cleaned up committed journal");
        require(readFile(fileA) == "v2", "N12: restart kept committed bytes instead of undoing them");
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "0",
                "N12: private commit record removed only after restart durable cleanup");

        // N25: oversized change event (> 1 MiB header) is rejected with TooLarge BEFORE committing.
        Raw raw2 = Raw::open(f.database);
        const std::string huge(1024U * 1024U + 4096U, 'x');
        const auto bigEv = askBody(raw2, "rows.write",
                                   {{"ops", {{{"patch", "timeline"}, {"id", tlId}, {"expect", {{"updated_at", tlRev}}}, {"set", {{"name", "N25 Must Not Commit"}}}}}},
                                    {"events", {{{"kind", "timeline"}, {"id", tlId}, {"change", "updated"}, {"ops", {huge}}}}}});
        require(refusedWith(bigEv, ErrorCode::TooLarge), "N25: oversized change event refused with TooLarge: " + why(bigEv));
        require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "N12 Committed",
                "N25: row was NOT committed when event exceeded header bound");

        close(reopened);
        finish(f);
    }

    // N11: failed restore during startup recovery retains journal & backups so retry succeeds once writable.
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("gw-n11-retry", 1);
        const fs::path sub = f.folder("1") / "ro-dir";
        const fs::path docFile = sub / "doc.txt";
        writeFile(docFile, "original-n11");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "n11-v2.txt", "uncommitted-n11");
        okValue(client->call("test.crashFileBatch", {{"point", "before_commit"}}).wait(), "arm before_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"publish", docFile.string()},
                                           {"staged", staged.at("handle")},
                                           {"expectHash", sha256Text("original-n11")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N11: daemon exited before commit");
        close(client);
        require(readFile(docFile) == "uncommitted-n11", "N11: uncommitted bytes on disk before restart");

        // Make target directory read-only so restore fails during first restart (fatalError refuses startup!).
        fs::permissions(sub, fs::perms::owner_read | fs::perms::owner_exec, fs::perm_options::replace);
        try {
            const auto failedConnect = Client::connect(options(f.database));
            require(!failedConnect.has_value(), "N11: startup refused while recovery restore failed");
            require(!journalDirClean(f), "N11: journal and backups RETAINED after failed restore");
        } catch (...) {
            fs::permissions(sub, fs::perms::owner_all, fs::perm_options::replace);
            throw;
        }
        // Restore write permission; second restart MUST recover original bytes and clean journal!
        fs::permissions(sub, fs::perms::owner_all, fs::perm_options::replace);
        auto r2 = connect(f.database);
        require(journalDirClean(f), "N11: retry recovery cleaned journal after restore succeeded");
        require(readFile(docFile) == "original-n11", "N11: retry recovery restored original bytes from retained backup");
        close(r2);
        finish(f);
    }
#endif
}

// 8. Pass-2 hardening regression tests: N2 (2 DBs in same dir), N11 (move-leg recovery & SQL error),
// N12 (.cleanup-pending marker), N14 (probe_dir_sync), N15 (APFS case-insensitive overlap), N23 (replaceRefs).
void pass2HardeningAndReplaceRefs() {
    // N2: Two databases in the SAME directory must not recover or undo each other's journals.
    {
        const Fixture f = makeFixture("gw-n2-two-dbs", 1);
        const fs::path dbB = f.dir / "sibling-b.sqlite3";
        fs::copy_file(f.database, dbB, fs::copy_options::overwrite_existing);

        const fs::path docFile = f.folder("1") / "dbA-doc.txt";
        writeFile(docFile, "before-dbA");

        auto clientA = connect(f.database);
        const Json staged = stageFile(*clientA, f, "dbA-v2.txt", "committed-dbA");
        okValue(clientA->call("test.crashFileBatch", {{"point", "after_commit"}}).wait(), "N2: arm after_commit");
        Raw rawA = Raw::open(f.database);
        (void)rawA.request("rows.write", Json::object(),
                           Json{{"files", {{{"publish", docFile.string()},
                                            {"staged", staged.at("handle")},
                                            {"expectHash", sha256Text("before-dbA")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N2: dbA crashed after_commit");
        close(clientA);
        require(!journalDirClean(f), "N2: dbA journal pending before dbB runs recovery");

        // dbB runs recoverAll in the exact same directory f.dir -> must NOT touch dbA's journal or file!
        const auto reportB = server::filebatch::recoverAll(dbB, f.dir);
        require(reportB.committedCleaned == 0 && reportB.uncommittedUndone == 0 && reportB.conflicts.empty(),
                "N2: sibling DB B saw zero journals in its own namespace");
        require(!journalDirClean(f), "N2: dbA journal untouched by dbB recovery");
        require(readFile(docFile) == "committed-dbA", "N2: dbA committed file was NOT undone by dbB");

        // Now dbA restarts and cleans up its own committed journal cleanly.
        auto reopenedA = connect(f.database);
        require(journalDirClean(f), "N2: dbA cleaned up its own journal");
        require(readFile(docFile) == "committed-dbA", "N2: dbA committed file preserved");
        close(reopenedA);
        finish(f);
    }

    // N11 (a): Move recovery handles destination leg and source leg independently on partial failure.
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("gw-n11-move-legs", 1);
        const fs::path srcDir = f.folder("1") / "move-src";
        const fs::path dstDir = f.folder("1") / "move-dst";
        const fs::path srcFile = srcDir / "item.txt";
        const fs::path dstFile = dstDir / "item.txt";
        writeFile(srcFile, "move-payload-n11");
        fs::create_directories(dstDir);

        auto client = connect(f.database);
        okValue(client->call("test.crashFileBatch", {{"point", "before_commit"}}).wait(), "N11 move: arm before_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"move", srcFile.string()},
                                           {"to", dstFile.string()},
                                           {"expectHash", sha256Text("move-payload-n11")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N11 move: crashed before commit");
        close(client);
        require(!fs::exists(srcFile) && readFile(dstFile) == "move-payload-n11", "N11 move: file moved before crash");

        // Make srcDir read-only while dstDir stays writable: first restart unlinks dstFile, fails restoring srcFile, refuses startup & retains journal.
        fs::permissions(srcDir, fs::perms::owner_read | fs::perms::owner_exec, fs::perm_options::replace);
        try {
            const auto failedConnect = Client::connect(options(f.database));
            require(!failedConnect.has_value(), "N11 move: startup refused while source leg could not be restored");
            require(!journalDirClean(f), "N11 move: journal retained after source leg failed");
            require(!fs::exists(dstFile), "N11 move: destination leg was cleaned up");
            require(!fs::exists(srcFile), "N11 move: source leg could not be restored while read-only");
        } catch (...) {
            fs::permissions(srcDir, fs::perms::owner_all, fs::perm_options::replace);
            throw;
        }

        // Restore write permission on srcDir: second restart restores srcFile with NO false external-edit conflict!
        fs::permissions(srcDir, fs::perms::owner_all, fs::perm_options::replace);
        auto r2 = connect(f.database);
        require(journalDirClean(f), "N11 move: second restart cleaned journal cleanly");
        require(readFile(srcFile) == "move-payload-n11" && !fs::exists(dstFile),
                "N11 move: source restored cleanly and destination remains absent");
        const auto conflicts = okValue(r2->call("test.fileBatchTrace").wait(), "fileBatchTrace").result.at("conflicts");
        require(conflicts.is_array() && conflicts.empty(),
                "N11 move: no false external-edit conflict on retry: " + conflicts.dump());
        close(r2);
        finish(f);
    }
#endif

    // N11 (b): SQL error querying document_mutations during recovery MUST retain journal and NOT undo files.
    {
        const Fixture f = makeFixture("gw-n11-sql-err", 1);
        const fs::path docFile = f.folder("1") / "sqlerr-doc.txt";
        writeFile(docFile, "before-sqlerr");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "sqlerr-v2.txt", "committed-sqlerr");
        okValue(client->call("test.crashFileBatch", {{"point", "after_commit"}}).wait(), "N11 sqlerr: arm after_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"publish", docFile.string()},
                                           {"staged", staged.at("handle")},
                                           {"expectHash", sha256Text("before-sqlerr")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N11 sqlerr: crashed after_commit");
        close(client);

        // Temporarily rename document_mutations so commit lookup encounters a SQL error.
        sql(f.database, "ALTER TABLE document_mutations RENAME TO document_mutations_hidden");
        const auto errReport = server::filebatch::recoverAll(f.database, f.dir);
        require(!errReport.conflicts.empty(), "N11 sqlerr: SQL query error reported as recovery failure");
        require(errReport.uncommittedUndone == 0 && errReport.committedCleaned == 0,
                "N11 sqlerr: SQL query error did not treat committed batch as uncommitted");
        require(!journalDirClean(f), "N11 sqlerr: journal retained on SQL query error");
        require(readFile(docFile) == "committed-sqlerr", "N11 sqlerr: committed file was NOT undone");

        // Restore table and verify recovery now succeeds cleanly.
        sql(f.database, "ALTER TABLE document_mutations_hidden RENAME TO document_mutations");
        const auto okReport = server::filebatch::recoverAll(f.database, f.dir);
        require(okReport.committedCleaned == 1 && okReport.conflicts.empty(), "N11 sqlerr: recovery succeeded once table restored");
        require(journalDirClean(f), "N11 sqlerr: journal cleaned");
        require(readFile(docFile) == "committed-sqlerr", "N11 sqlerr: committed file preserved");
        finish(f);
    }

    // N12: cleanup_sync failure removes journal dir but keeps .cleanup-pending, protecting commit marker from pruning until restart syncs.
    {
        const Fixture f = makeFixture("gw-n12-cleanup-pending", 1);
        const fs::path docFile = f.folder("1") / "n12-pending.txt";
        writeFile(docFile, "before-n12");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "n12-pending-v2.txt", "after-n12");
        okValue(client->call("test.failFileBatchOp", {{"op", "cleanup_sync"}}).wait(), "N12: arm cleanup_sync fail");

        Raw raw = Raw::open(f.database);
        const auto res = askBody(raw, "rows.write",
                                 {{"files", {{{"publish", docFile.string()},
                                              {"staged", staged.at("handle")},
                                              {"expectHash", sha256Text("before-n12")}}}}});
        require(res.ok(), "N12: durable commit succeeds even when cleanup_sync fails: " + why(res));
        const auto pending = server::filebatch::pendingJournalMutations(f.database);
        require(pending.has_value() && pending->size() == 1,
                "N12: .cleanup-pending marker keeps mutation in pendingJournalMutations");
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "1",
                "N12: commit record retained while .cleanup-pending exists");
        // Calling mutations.prune must NOT touch the commit record!
        const auto pruneRes = ask(raw, "mutations.prune",
                                  {{"kind", "script"}, {"documentId", "any"}, {"beforeIso", "2099-01-01T00:00:00.000Z"}, {"limit", 0}});
        require(pruneRes.ok(), "N12: mutations.prune ok");
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "1",
                "N12: commit record survived mutations.prune while .cleanup-pending exists");

        close(client);
        stopDaemon(f.database);

        // Restart finalizes .cleanup-pending after checked syncDirectory(journalRoot).
        auto reopened = connect(f.database);
        require(journalDirClean(f), "N12: restart finalized and removed .cleanup-pending");
        require(readFile(docFile) == "after-n12", "N12: committed bytes preserved");
        require(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__sql_file_batch__'") == "0",
                "N12: private commit record deleted after durable .cleanup-pending sync");
        close(reopened);
        finish(f);
    }

    // N14: probe_dir_sync failure rejects file batch BEFORE modifying any project file or leaving a journal.
    {
        const Fixture f = makeFixture("gw-n14-probe-dir", 1);
        const fs::path docFile = f.folder("1") / "n14.txt";
        writeFile(docFile, "untouched-n14");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "n14-v2.txt", "should-not-write");
        okValue(client->call("test.failFileBatchOp", {{"op", "probe_dir_sync"}}).wait(), "N14: arm probe_dir_sync fail");
        Raw raw = Raw::open(f.database);
        const auto res = askBody(raw, "rows.write",
                                 {{"files", {{{"publish", docFile.string()},
                                              {"staged", staged.at("handle")},
                                              {"expectHash", sha256Text("untouched-n14")}}}}});
        require(refusedWith(res, ErrorCode::Unavailable), "N14: unsupported dir sync fails with Unavailable: " + why(res));
        require(readFile(docFile) == "untouched-n14", "N14: project file untouched before mutation");
        require(journalDirClean(f), "N14: no journal left behind");
        close(client);
        finish(f);
    }

    // N15: Case-insensitive filesystem overlap on non-existent leaves (Script.json vs script.json on APFS).
    {
        const Fixture f = makeFixture("gw-n15-case-overlap", 1);
        const fs::path folder = f.folder("1");
        bool isCaseInsensitive = false;
#if defined(_WIN32)
        isCaseInsensitive = true;
#elif defined(_PC_CASE_SENSITIVE)
        isCaseInsensitive = (::pathconf(folder.c_str(), _PC_CASE_SENSITIVE) == 0);
#endif
        if (isCaseInsensitive) {
            auto client = connect(f.database);
            const Json s1 = stageFile(*client, f, "s1.json", "{\"a\":1}");
            const Json s2 = stageFile(*client, f, "s2.json", "{\"a\":2}");
            const fs::path upper = folder / "Script.json";
            const fs::path lower = folder / "script.json";
            Raw raw = Raw::open(f.database);
            const auto res = askBody(raw, "rows.write",
                                     {{"files",
                                       {{{"publish", upper.string()}, {"staged", s1.at("handle")}},
                                        {{"publish", lower.string()}, {"staged", s2.at("handle")}}}}});
            require(refusedWith(res, ErrorCode::Validation),
                    "N15: case-insensitive non-existent leaf overlap refused: " + why(res));
            require(!fs::exists(upper) && !fs::exists(lower), "N15: neither colliding file created");
            close(client);
        }
        finish(f);
    }

    // N23: replaceRefs single bounded op replaces current document_ref_set + document_ref rows atomically (150 distinct refs).
    {
        const Fixture f = makeFixture("gw-n23-replace-refs", 1);
        const std::string docId = hex32();
        const std::string now = "2026-12-10T15:00:00.000Z";
        // Seed the owned script document row plus an old current ref and a saved-version ref that MUST survive.
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) VALUES "
                        "('" + docId + "', '1', 'personal:1', 'N23 Script', '{\"version\":1,\"scenes\":[]}', '" + now + "', '" + now + "')");
        sql(f.database, "INSERT INTO nodetool_document_refs "
                        "(id, document_type, document_id, scope, version_id, file) "
                        "VALUES ('old_cur', 'script', '" + docId + "', 'viewer', 'current:old', 'old_asset')");
        sql(f.database, "INSERT INTO nodetool_document_refs "
                        "(id, document_type, document_id, scope, version_id, file) "
                        "VALUES ('saved_v1', 'script', '" + docId + "', 'viewer', 'v1', 'saved_asset')");

        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);

        Json refs = Json::array();
        for (int i = 0; i < 150; ++i) {
            refs.push_back("asset_" + std::to_string(i));
        }
        // Include a duplicate to verify deduplication.
        refs.push_back("asset_0");

        const auto replaced = askBody(raw, "rows.write",
                                      {{"ops",
                                        {{{"replaceRefs", "script"},
                                          {"documentId", docId},
                                          {"versionId", "current:new"},
                                          {"contentHash", "hash150"},
                                          {"writtenAt", now},
                                          {"refs", refs}}}}});
        require(replaced.ok(), "N23: replaceRefs with 150 refs ok: " + why(replaced));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                                        docId + "' AND version_id = 'current:new'") == "300",
                "N23: 150 deduplicated refs x 2 default scopes (viewer, editor) = 300 rows");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE id = 'old_cur'") == "0",
                "N23: old current ref replaced");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE id = 'saved_v1'") == "1",
                "N23: saved version ref preserved");
        require(sqlText(f.database, "SELECT content_hash || ':' || written_at FROM nodetool_document_ref_sets WHERE document_type = 'script' "
                                    "AND document_id = '" + docId + "' AND version_id = 'current:new'") == ("hash150:" + now),
                "N23: document_ref_sets row updated");

        // Clearing current refs with empty array leaves saved version intact.
        const auto cleared = askBody(raw, "rows.write",
                                     {{"ops",
                                       {{{"replaceRefs", "script"},
                                         {"documentId", docId},
                                         {"versionId", "current:empty"},
                                         {"contentHash", "hash0"},
                                         {"writtenAt", now},
                                         {"refs", Json::array()}}}}});
        require(cleared.ok(), "N23: replaceRefs empty ok: " + why(cleared));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                                        docId + "' AND version_id LIKE 'current:%'") == "0",
                "N23: all current refs cleared");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE id = 'saved_v1'") == "1",
                "N23: saved version ref still preserved after clear");

        close(client);
        finish(f);
    }
}

// 9. Pass-3 hardening regression tests: P2-NEW2 (legacy pre-Pass-2 journals), N7 (future ISO without
// fractional seconds), N11 (always re-sync restored/absent legs on retry), N15 (Unicode case-folding &
// NFD/NFC overlap on APFS), P2-NEW5 (rows.replace_refs.v1 capability), and N23 (>10,000 & chunked replaceRefs).
void pass3HardeningAndCapabilities() {
    // P2-NEW2: Legacy pre-Pass-2 top-level journals (no databaseHash) recover on sole DB and fail-closed on multi-DB ambiguity.
    {
        const Fixture f = makeFixture("gw-p2new2-legacy", 1);
        const fs::path docFile = f.folder("1") / "legacy.txt";
        const fs::path legacyDir = f.dir / ".nodetool-file-journal" / server::filebatch::journalDirName("__sql_file_batch__", "__private__", "leg1");
        const fs::path backupFile = legacyDir / "backups" / "op_0_orig";
        writeFile(docFile, "uncommitted-new-bytes");
        writeFile(backupFile, "original-legacy-bytes");
        const Json legacyJournal = {
            {"version", 1},
            {"mutationKind", "__sql_file_batch__"},
            {"mutationDocId", "__private__"},
            {"mutationId", "leg1"},
            {"ops",
             {{{"op", "publish"},
               {"target", docFile.string()},
               {"existedBefore", true},
               {"origHash", sha256Text("original-legacy-bytes")},
               {"newHash", sha256Text("uncommitted-new-bytes")},
               {"backupPath", backupFile.string()}}}},
        };
        writeFile(legacyDir / "journal.json", legacyJournal.dump());

        // (a) Sole DB in f.dir: startup recovers the legacy uncommitted journal cleanly.
        auto client = connect(f.database);
        require(readFile(docFile) == "original-legacy-bytes", "P2-NEW2: sole DB recovered legacy journal");
        require(!fs::exists(legacyDir), "P2-NEW2: legacy journal cleaned after sole-DB recovery");
        close(client);
        stopDaemon(f.database);

        // (b) Multiple DBs in f.dir + legacy journal without databaseHash: ambiguous ownership -> fatalError!
        const fs::path siblingDb = f.dir / "sibling.sqlite3";
        fs::copy_file(f.database, siblingDb, fs::copy_options::overwrite_existing);
        writeFile(docFile, "ambiguous-uncommitted");
        writeFile(backupFile, "original-legacy-bytes");
        writeFile(legacyDir / "journal.json", legacyJournal.dump());
        const auto ambigReport = server::filebatch::recoverAll(f.database, f.dir);
        require(ambigReport.fatalError.has_value(), "P2-NEW2: multi-DB ambiguous legacy journal sets fatalError");
        require(fs::exists(legacyDir / "journal.json"), "P2-NEW2: ambiguous legacy journal retained untouched");
        require(readFile(docFile) == "ambiguous-uncommitted", "P2-NEW2: ambiguous legacy file not silently overwritten");
        finish(f);
    }

    // N7 (Pass 3): Future timestamp without fractional seconds ("2035-01-01T00:00:00Z") MUST advance
    // strictly BOTH chronologically and lexicographically so original revision cannot be reused.
    {
        const Fixture f = makeFixture("gw-n7-future-iso", 1);
        const std::string tlId = f.timeline("1", 0);
        const std::string futureRev = "2035-01-01T00:00:00Z";
        sql(f.database, "UPDATE timeline_sequences SET updated_at = '" + futureRev + "' WHERE id = '" + tlId + "'");

        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);

        const auto p1 = askBody(raw, "rows.write",
                                {{"ops", {{{"patch", "timeline"},
                                           {"id", tlId},
                                           {"expect", {{"updated_at", futureRev}}},
                                           {"set", {{"name", "After Future ISO"}}}}}}});
        require(p1.ok(), "N7 future ISO patch ok: " + why(p1));
        const std::string newRev = sqlText(f.database, "SELECT updated_at FROM timeline_sequences WHERE id = '" + tlId + "'");
        require(newRev > futureRev, "N7: newRev sorts lexicographically AFTER 2035-01-01T00:00:00Z, got " + newRev);
        const auto oldMs = server::store::parseIsoMs(futureRev);
        const auto newMs = server::store::parseIsoMs(newRev);
        require(oldMs && newMs && *newMs > *oldMs, "N7: newRev is strictly chronologically AFTER 2035-01-01T00:00:00Z");

        // Reusing original revision in expect fails Conflict; reusing it in set fails Validation.
        require(refusedWith(askBody(raw, "rows.write",
                                    {{"ops", {{{"patch", "timeline"},
                                               {"id", tlId},
                                               {"expect", {{"updated_at", futureRev}}},
                                               {"set", {{"name", "Stale"}}}}}}}),
                            ErrorCode::Conflict),
                "N7: stale expect on futureRev refused with Conflict");
        require(refusedWith(askBody(raw, "rows.write",
                                    {{"ops", {{{"patch", "timeline"},
                                               {"id", tlId},
                                               {"expect", {{"updated_at", newRev}}},
                                               {"set", {{"name", "Reuse"}, {"updated_at", futureRev}}}}}}}),
                            ErrorCode::Validation),
                "N7: explicit reuse of original futureRev refused with Validation");
        close(keeper);
        finish(f);
    }

    // N11 (Pass 3): Retry recovery ALWAYS re-syncs already-restored file + parent dir before deleting journal.
    {
        const Fixture f = makeFixture("gw-n11-resync", 1);
        const fs::path srcFile = f.folder("1") / "resync-src.txt";
        const fs::path dstFile = f.folder("1") / "resync-dst.txt";
        writeFile(srcFile, "resync-payload");

        auto client = connect(f.database);
        okValue(client->call("test.crashFileBatch", {{"point", "before_commit"}}).wait(), "N11 resync: arm before_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"move", srcFile.string()},
                                           {"to", dstFile.string()},
                                           {"expectHash", sha256Text("resync-payload")}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N11 resync: crashed before_commit");
        close(client);

        // Simulate rename succeeded restoring srcFile & unlinking dstFile before parent dir sync failed.
        writeFile(srcFile, "resync-payload");
        fs::remove(dstFile);

        // First recovery fails parent dir sync -> journal MUST be retained!
        auto failHooks = std::make_shared<server::filebatch::Hooks>();
        failHooks->setFailOp("recovery_sync_dir");
        const auto r1 = server::filebatch::recoverAll(f.database, f.dir, failHooks);
        require(!r1.conflicts.empty() && !journalDirClean(f), "N11 resync: sync failure on already-restored leg retained journal");

        // Second recovery succeeds -> MUST trace recovery.sync.file & recovery.sync.dir BEFORE journal.cleanup.begin!
        auto okHooks = std::make_shared<server::filebatch::Hooks>();
        const auto r2 = server::filebatch::recoverAll(f.database, f.dir, okHooks);
        require(r2.uncommittedUndone == 1 && r2.conflicts.empty() && journalDirClean(f), "N11 resync: second recovery succeeded");
        const std::vector<std::string> trace = okHooks->traceCopy();
        const std::size_t syncFileIdx = indexOf(trace, "recovery.sync.file");
        const std::size_t syncDirIdx = indexOf(trace, "recovery.sync.dir");
        const std::size_t cleanIdx = indexOf(trace, "recovery.cleanup.begin");
        require(syncFileIdx < cleanIdx && syncDirIdx < cleanIdx,
                "N11 resync: restored file and parent dir synced before journal cleanup: " + Json(trace).dump());
        finish(f);
    }

    // N15 (Pass 3): Unicode case-equivalent (Ä vs ä) and NFD/NFC-equivalent paths collide on case-insensitive APFS.
    {
        const Fixture f = makeFixture("gw-n15-unicode", 1);
        const fs::path folder = f.folder("1");
        bool isCaseInsensitive = false;
#if defined(_WIN32)
        isCaseInsensitive = true;
#elif defined(_PC_CASE_SENSITIVE)
        isCaseInsensitive = (::pathconf(folder.c_str(), _PC_CASE_SENSITIVE) == 0);
#endif
        if (isCaseInsensitive) {
            auto client = connect(f.database);
            const Json s1 = stageFile(*client, f, "u1.json", "{\"a\":1}");
            const Json s2 = stageFile(*client, f, "u2.json", "{\"a\":2}");
            const fs::path upperUmlaut = folder / wire::pathFromUtf8("\xC3\x84.script.json");  // Ä.script.json (NFC)
            const fs::path lowerUmlaut = folder / wire::pathFromUtf8("\xC3\xA4.script.json");  // ä.script.json (NFC)
            const fs::path nfdUmlaut = folder / wire::pathFromUtf8("A\xCC\x88.script.json");   // A + combining diaeresis (NFD)
            Raw raw = Raw::open(f.database);
            const auto r1 = askBody(raw, "rows.write",
                                    {{"files",
                                      {{{"publish", wire::pathUtf8(upperUmlaut)}, {"staged", s1.at("handle")}},
                                       {{"publish", wire::pathUtf8(lowerUmlaut)}, {"staged", s2.at("handle")}}}}});
            require(refusedWith(r1, ErrorCode::Validation), "N15: Ä.script.json vs ä.script.json refused: " + why(r1));
            require(!fs::exists(upperUmlaut) && !fs::exists(lowerUmlaut), "N15: neither Unicode case-colliding file created");
#if defined(__APPLE__)
            const auto r2 = askBody(raw, "rows.write",
                                    {{"files",
                                      {{{"publish", wire::pathUtf8(upperUmlaut)}, {"staged", s1.at("handle")}},
                                       {{"publish", wire::pathUtf8(nfdUmlaut)}, {"staged", s2.at("handle")}}}}});
            require(refusedWith(r2, ErrorCode::Validation), "N15: NFC Ä vs NFD A+diaeresis refused: " + why(r2));
            require(!fs::exists(upperUmlaut) && !fs::exists(nfdUmlaut), "N15: neither NFD/NFC colliding file created");
#endif
            close(client);
        }
        finish(f);
    }

    // P2-NEW5 & N23: rows.replace_refs.v1 capability + >10,000 distinct refs + chunked append:true.
    {
        const Fixture f = makeFixture("gw-p2new5-n23-large", 1);
        auto client = connect(f.database);
        require(client->supports("rows.replace_refs.v1"), "P2-NEW5: trusted session advertises rows.replace_refs.v1");

        const std::string docId = hex32();
        const std::string now = "2026-12-10T16:30:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) VALUES "
                        "('" + docId + "', '1', 'personal:1', 'N23 Large Script', '{\"version\":1,\"scenes\":[]}', '" + now + "', '" + now + "')");
        Raw raw = Raw::open(f.database);

        // Single replaceRefs op with 10,500 distinct asset refs (> old 10,000 cap).
        Json largeRefs = Json::array();
        for (int i = 0; i < 10500; ++i) {
            largeRefs.push_back("a" + std::to_string(i));
        }
        const auto big = askBody(raw, "rows.write",
                                 {{"ops",
                                   {{{"replaceRefs", "script"},
                                     {"documentId", docId},
                                     {"versionId", "current:big"},
                                     {"contentHash", "hash10500"},
                                     {"writtenAt", now},
                                     {"refs", largeRefs}}}}});
        require(big.ok(), "N23: single replaceRefs with 10,500 refs ok: " + why(big));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                                        docId + "' AND version_id = 'current:big'") == "21000",
                "N23: 10,500 refs x 2 scopes = 21,000 rows committed atomically");

        // Chunked replaceRefs (append: false + append: true) in one rows.write transaction.
        Json chunk1 = Json::array();
        Json chunk2 = Json::array();
        for (int i = 0; i < 200; ++i) chunk1.push_back("c1_" + std::to_string(i));
        for (int i = 0; i < 250; ++i) chunk2.push_back("c2_" + std::to_string(i));
        const auto chunked = askBody(raw, "rows.write",
                                     {{"ops",
                                       {{{"replaceRefs", "script"},
                                         {"documentId", docId},
                                         {"versionId", "current:chunked"},
                                         {"contentHash", "hash450"},
                                         {"writtenAt", now},
                                         {"refs", chunk1}},
                                        {{"replaceRefs", "script"},
                                         {"documentId", docId},
                                         {"versionId", "current:chunked"},
                                         {"append", true},
                                         {"refs", chunk2}}}}});
        require(chunked.ok(), "N23: chunked append replaceRefs ok: " + why(chunked));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                                        docId + "' AND version_id = 'current:chunked'") == "900",
                "N23: chunked 450 refs x 2 scopes = 900 rows");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type = 'script' AND document_id = '" +
                                        docId + "'") == "1",
                "N23: exactly 1 document_ref_sets row written for chunked replaceRefs");

        close(client);
        finish(f);
    }
}

// 10. Pass-4 surgical edge-case tests: P3-NEW1 (hash stability), P3-NEW3 (overlapping append chunks),
// N3 (replaced staging root directory at same path refused), N7 (9999-12-31T23:59:59.999Z overflow),
// N11 (chmod 000 unreadable file retained as IoError, not Absent), P2-NEW2 (other_store.dat magic header).
void pass4SurgicalEdgeCases() {
    // P3-NEW1 & F9: databaseJournalHash uses case-stable foldPathCaseInsensitive (identical for Änne and änne) and pins `.cleanup-pending`.
    {
        const Fixture f = makeFixture("gw-p4-hash-pin", 1);
        const std::string h1 = server::filebatch::databaseJournalHash(f.database);
        require(h1.size() == 64, "P3-NEW1: databaseJournalHash is 64-hex");
        const fs::path canon = fs::canonical(f.database);
        std::string expectedPath = wire::pathUtf8(canon);
        bool ci = false;
#if defined(_WIN32)
        ci = true;
#elif defined(_PC_CASE_SENSITIVE)
        ci = (::pathconf(canon.parent_path().c_str(), _PC_CASE_SENSITIVE) == 0);
#endif
        if (ci) {
            expectedPath = server::gapfiles::foldPathCaseInsensitive(expectedPath);
            const std::string hUpper = server::filebatch::databaseJournalHash(f.dir / wire::pathFromUtf8("\xC3\x84nne.sqlite3"));
            const std::string hLower = server::filebatch::databaseJournalHash(f.dir / wire::pathFromUtf8("\xC3\xA4nne.sqlite3"));
            require(hUpper == hLower, "F9: primary namespace hashes for Änne.sqlite3 and änne.sqlite3 are identical");
        }
        require(h1 == wire::sha256Hex(expectedPath), "F9: hash matches foldPathCaseInsensitive canonical path");
        const std::string stem = server::filebatch::journalDirName("__sql_file_batch__", "__private__", "m-pin-1");
        const fs::path marker = f.dir / ".nodetool-file-journal" / h1 / (stem + ".cleanup-pending");
        writeFile(marker, Json{{"mutationKind", "__sql_file_batch__"},
                               {"mutationDocId", "__private__"},
                               {"mutationId", "m-pin-1"}}.dump());
        const auto pinned = server::filebatch::pendingJournalMutations(f.database);
        require(pinned.has_value() && pinned->size() == 1, "P3-NEW1/N12: .cleanup-pending pinned in primary namespace");
        finish(f);
    }

    // P3-NEW3: overlapping replaceRefs chunks (append: true with shared asset ID) are idempotent.
    {
        const Fixture f = makeFixture("gw-p4-overlap-refs", 1);
        const std::string docId = hex32();
        const std::string now = "2026-12-10T17:00:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) VALUES "
                        "('" + docId + "', '1', 'personal:1', 'P3 Overlap Script', '{\"version\":1,\"scenes\":[]}', '" + now + "', '" + now + "')");
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const auto res = askBody(raw, "rows.write",
                                 {{"ops",
                                   {{{"replaceRefs", "script"},
                                     {"documentId", docId},
                                     {"versionId", "current:ov"},
                                     {"contentHash", "hash-ov"},
                                     {"writtenAt", now},
                                     {"refs", {"shared_asset", "chunk0_only"}}},
                                    {{"replaceRefs", "script"},
                                     {"documentId", docId},
                                     {"versionId", "current:ov"},
                                     {"append", true},
                                     {"refs", {"shared_asset", "chunk1_only"}}}}}});
        require(res.ok(), "P3-NEW3: overlapping append replaceRefs chunks succeed: " + why(res));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" +
                                        docId + "' AND version_id = 'current:ov'") == "6",
                "P3-NEW3: 3 distinct refs x 2 scopes = 6 rows without duplicate-key rollback");
        close(client);
        finish(f);
    }

    // N3: replacing a registered staging root directory with a different directory at the EXACT same path is refused.
    {
        const Fixture f = makeFixture("gw-p4-n3-root-swap", 1);
        const fs::path folder = f.folder("1");
        const fs::path savedAside = f.work / "original-folder-aside";
        const fs::path targetFile = folder / "dest.txt";

        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "orig.txt", "legitimate-bytes");
        const std::string handle = staged.at("handle");

        // Move the original adopted folder aside and create a brand-new directory at the exact same path!
        fs::rename(folder, savedAside);
        try {
            fs::create_directories(folder / ".nodetool" / "staging");
            writeFile(folder / ".nodetool" / "staging" / (handle + ".part"), "FORGED_REPLACEMENT_DIR_BYTES");
            writeFile(folder / ".nodetool" / "staging" / (handle + ".json"), R"({"state":"staged"})");
            const fs::path forgedRaw = folder / "forged-raw.txt";
            writeFile(forgedRaw, "FORGED_RAW_BYTES");

            Raw raw = Raw::open(f.database);
            const auto resHandle = askBody(raw, "rows.write",
                                           {{"files", {{{"publish", targetFile.string()}, {"staged", handle}}}}});
            require(!resHandle.ok() && !fs::exists(targetFile),
                    "N3: replaced staging root directory at same path refused for staged handle: " + why(resHandle));

            const auto resRaw = askBody(raw, "rows.write",
                                        {{"files", {{{"publish", targetFile.string()}, {"staged", forgedRaw.string()}}}}});
            require(!resRaw.ok() && !fs::exists(targetFile),
                    "N3: replaced adopted workspace root directory at same path refused for raw staged path: " + why(resRaw));
        } catch (...) {
            std::error_code ec;
            fs::remove_all(folder, ec);
            fs::rename(savedAside, folder, ec);
            throw;
        }
        std::error_code ec;
        fs::remove_all(folder, ec);
        fs::rename(savedAside, folder, ec);
        close(client);
        finish(f);
    }

    // N7: revision overflow at 9999-12-31T23:59:59.999Z and 9999-12-31T23:59:59Z rejected with Validation before writing.
    {
        const Fixture f = makeFixture("gw-p4-n7-overflow", 1);
        const std::string tlId = f.timeline("1", 0);
        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);

        for (const std::string& maxRev : {std::string("9999-12-31T23:59:59.999Z"), std::string("9999-12-31T23:59:59Z")}) {
            sql(f.database, "UPDATE timeline_sequences SET updated_at = '" + maxRev + "', name = 'BeforeMax' WHERE id = '" + tlId + "'");
            const auto imp = askBody(raw, "rows.write",
                                     {{"ops", {{{"patch", "timeline"},
                                                {"id", tlId},
                                                {"expect", {{"updated_at", maxRev}}},
                                                {"set", {{"name", "MustNotWrite"}}}}}}});
            require(refusedWith(imp, ErrorCode::Validation),
                    "N7: implicit patch from " + maxRev + " refused with Validation: " + why(imp));
            require(sqlText(f.database, "SELECT name FROM timeline_sequences WHERE id = '" + tlId + "'") == "BeforeMax",
                    "N7: row unchanged after overflow refusal");
            const auto exp = askBody(raw, "rows.write",
                                     {{"ops", {{{"patch", "timeline"},
                                                {"id", tlId},
                                                {"expect", {{"updated_at", maxRev}}},
                                                {"set", {{"name", "MustNotWrite"}, {"updated_at", "10000-01-01T00:00:00.000Z"}}}}}}});
            require(refusedWith(exp, ErrorCode::Validation),
                    "N7: explicit 5-digit year overflow refused with Validation: " + why(exp));
        }
        close(keeper);
        finish(f);
    }

    // N11: chmod 000 on newly published uncommitted file after crash MUST be treated as IoError (NOT Absent) and retain journal!
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("gw-p4-n11-chmod000", 1);
        const fs::path newFile = f.folder("1") / "new-uncommitted.txt";
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "new-uncommitted.txt", "uncommitted-new-file");
        okValue(client->call("test.crashFileBatch", {{"point", "before_commit"}}).wait(), "N11 chmod000: arm before_commit");
        Raw raw = Raw::open(f.database);
        (void)raw.request("rows.write", Json::object(),
                          Json{{"files", {{{"publish", newFile.string()},
                                           {"staged", staged.at("handle")},
                                           {"expectHash", nullptr}}}}}.dump());
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "N11 chmod000: crashed before_commit");
        close(client);
        require(fs::exists(newFile), "N11 chmod000: newly published file exists before recovery");

        fs::permissions(newFile, fs::perms::none, fs::perm_options::replace);
        try {
            const auto r1 = server::filebatch::recoverAll(f.database, f.dir);
            require(r1.fatalError.has_value(), "N11 chmod000: unreadable file sets RecoveryReport::fatalError");
            require(!r1.conflicts.empty(), "N11 chmod000: unreadable file reported recovery error");
            require(r1.uncommittedUndone == 0, "N11 chmod000: did NOT mark journal undone while file was unreadable");
            require(!journalDirClean(f), "N11 chmod000: journal RETAINED instead of treating EACCES as Absent");
            require(fs::exists(newFile), "N11 chmod000: uncommitted file still present awaiting retry");
            // Startup MUST also refuse to serve stale rows while chmod 000 blocks recovery!
            const auto failedConnect = Client::connect(options(f.database));
            require(!failedConnect.has_value(), "N11 chmod000: daemon refused startup while unreadable file blocked recovery");
        } catch (...) {
            fs::permissions(newFile, fs::perms::owner_read | fs::perms::owner_write, fs::perm_options::replace);
            throw;
        }
        fs::permissions(newFile, fs::perms::owner_read | fs::perms::owner_write, fs::perm_options::replace);
        const auto r2 = server::filebatch::recoverAll(f.database, f.dir);
        require(!r2.fatalError.has_value() && r2.uncommittedUndone == 1 && r2.conflicts.empty() && journalDirClean(f) && !fs::exists(newFile),
                "N11 chmod000: once readable, retry unlinked uncommitted file and cleaned journal");
        finish(f);
    }
#endif

    // P2-NEW2: sibling SQLite DB with non-SQLite suffix (`other_store.dat`) detected by 16-byte SQLite header magic!
    {
        const Fixture f = makeFixture("gw-p4-p2new2-magic", 1);
        const fs::path siblingDat = f.dir / "other_store.dat";
        fs::copy_file(f.database, siblingDat, fs::copy_options::overwrite_existing);

        const fs::path docFile = f.folder("1") / "magic-legacy.txt";
        const fs::path legacyDir = f.dir / ".nodetool-file-journal" / server::filebatch::journalDirName("__sql_file_batch__", "__private__", "leg-magic");
        const fs::path backupFile = legacyDir / "backups" / "op_0_orig";
        writeFile(docFile, "uncommitted-magic");
        writeFile(backupFile, "original-magic");
        const Json legacyJournal = {
            {"version", 1},
            {"mutationKind", "__sql_file_batch__"},
            {"mutationDocId", "__private__"},
            {"mutationId", "leg-magic"},
            {"ops",
             {{{"op", "publish"},
               {"target", docFile.string()},
               {"existedBefore", true},
               {"origHash", sha256Text("original-magic")},
               {"newHash", sha256Text("uncommitted-magic")},
               {"backupPath", backupFile.string()}}}},
        };
        writeFile(legacyDir / "journal.json", legacyJournal.dump());

        const auto report = server::filebatch::recoverAll(f.database, f.dir);
        require(report.fatalError.has_value(), "P2-NEW2: sibling SQLite DB named other_store.dat detected by magic header -> fatalError");
        require(fs::exists(legacyDir / "journal.json"), "P2-NEW2: ambiguous legacy journal retained untouched");
        require(readFile(docFile) == "uncommitted-magic", "P2-NEW2: file not silently overwritten");
        finish(f);
    }
}

// 11. Pass-5 final edge-case tests: N3 (PinnedRoots survives transient unavailability),
// N12 (top-level .cleanup-pending finalized & pinned), P3-NEW1 (Pass-2 ASCII-lower non-ASCII Windows hash),
// N15 (ancestor/descendant path prefix conflict new/item.json vs new), P2-NEW2 (sibling DB named other-wal).
void pass5FinalEdgeCases() {
    // N3: PinnedRoots retains existing pin across transient folder unavailability and refuses replacement dir.
    {
        const Fixture f = makeFixture("gw-p5-n3-pin-persist", 1);
        const fs::path folder = f.folder("1");
        const fs::path aside = f.work / "p5-aside";
        server::filebatch::PinnedRoots pins;
        pins.adopt({folder});
        const auto origId = pins.lookup(folder);
        require(origId.valid, "N3: initial root pin captured");

        // Folder transiently disappears and refresh runs with empty folder list.
        fs::rename(folder, aside);
        try {
            pins.adopt({});
            require(pins.lookup(folder) == origId, "N3: pin retained across transient unavailability");

            // Attacker creates a DIFFERENT directory at the same path and another refresh runs.
            fs::create_directories(folder);
            pins.adopt({folder});
            require(pins.lookup(folder) == origId, "N3: replacement directory at same path did NOT overwrite existing pin");

            const std::vector<server::gapfiles::AuthorizedRoot> authRoots{{folder, pins.lookup(folder)}};
            const auto opened = server::gapfiles::ConfinedRoot::openAuthorized(folder, authRoots);
            require(!opened.has_value(), "N3: ConfinedRoot refused replacement directory against retained pin");
        } catch (...) {
            std::error_code ec;
            fs::remove_all(folder, ec);
            fs::rename(aside, folder, ec);
            throw;
        }
        std::error_code ec;
        fs::remove_all(folder, ec);
        fs::rename(aside, folder, ec);
        finish(f);
    }

    // N12: top-level `.cleanup-pending` file directly under `.nodetool-file-journal/` is pinned & finalized.
    {
        const Fixture f = makeFixture("gw-p5-n12-toplevel-pending", 1);
        const std::string mutId = hex32();
        sql(f.database,
            "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) "
            "VALUES ('top1', '__sql_file_batch__', '__private__', '" + mutId + "', '2026-01-01T00:00:00.000Z', 0, '{}', NULL, '2026-01-01T00:00:00.000Z')");
        const std::string topStem = server::filebatch::journalDirName("__sql_file_batch__", "__private__", mutId);
        const fs::path topMarker = f.dir / ".nodetool-file-journal" / (topStem + ".cleanup-pending");
        writeFile(topMarker, Json{{"mutationKind", "__sql_file_batch__"},
                                  {"mutationDocId", "__private__"},
                                  {"mutationId", mutId}}.dump());

        const auto pending = server::filebatch::pendingJournalMutations(f.database);
        require(pending.has_value() && pending->size() == 1,
                "N12: top-level .cleanup-pending marker included in pendingJournalMutations");

        const auto report = server::filebatch::recoverAll(f.database, f.dir);
        require(!report.fatalError.has_value() && report.committedCleaned == 1 && !fs::exists(topMarker),
                "N12: recoverAll finalized and unlinked top-level .cleanup-pending marker");
        require(sqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE mutation_id = '" + mutId + "'") == "0",
                "N12: associated __sql_file_batch__ commit marker deleted after top-level sync");
        finish(f);
    }

    // P3-NEW1: historicalWindowsJournalHashes includes exact Pass-2 ASCII-lowercase hash for non-ASCII paths.
    {
        const std::string nonAsciiWin = "C:\\Users\\\xC3\x84nne\\nodetool.db"; // C:\Users\Änne\nodetool.db
        const std::string pass2Expected = wire::sha256Hex("c:\\users\\\xC3\x84nne\\nodetool.db");
        const auto hashes = server::filebatch::historicalWindowsJournalHashes(nonAsciiWin);
        require(std::find(hashes.begin(), hashes.end(), pass2Expected) != hashes.end(),
                "P3-NEW1: historicalWindowsJournalHashes contains exact Pass-2 ASCII-lowercase hash for non-ASCII path");
    }

    // N15: ancestor/descendant path prefix conflict (`new/item.json` + `new`, and reverse) rejected before touching disk.
    {
        const Fixture f = makeFixture("gw-p5-n15-prefix", 1);
        const fs::path folder = f.folder("1");
        const fs::path nested = folder / "newdir" / "item.json";
        const fs::path ancestor = folder / "newdir";
        auto client = connect(f.database);
        const Json s1 = stageFile(*client, f, "p1.json", "{\"a\":1}");
        const Json s2 = stageFile(*client, f, "p2.json", "{\"a\":2}");
        Raw raw = Raw::open(f.database);

        const auto r1 = askBody(raw, "rows.write",
                                {{"files",
                                  {{{"publish", nested.string()}, {"staged", s1.at("handle")}},
                                   {{"publish", ancestor.string()}, {"staged", s2.at("handle")}}}}});
        require(refusedWith(r1, ErrorCode::Validation), "N15: newdir/item.json + newdir refused with Validation: " + why(r1));
        require(!fs::exists(ancestor) && !fs::exists(nested), "N15: disk untouched on child-then-ancestor conflict");

        const auto r2 = askBody(raw, "rows.write",
                                {{"files",
                                  {{{"publish", ancestor.string()}, {"staged", s2.at("handle")}},
                                   {{"publish", nested.string()}, {"staged", s1.at("handle")}}}}});
        require(refusedWith(r2, ErrorCode::Validation), "N15: newdir + newdir/item.json refused with Validation: " + why(r2));
        require(!fs::exists(ancestor) && !fs::exists(nested), "N15: disk untouched on ancestor-then-child conflict");
        close(client);
        finish(f);
    }

    // P2-NEW2: sibling SQLite DB named `other-wal` detected by 16-byte header magic (only own exact sidecars excluded).
    {
        const Fixture f = makeFixture("gw-p5-p2new2-other-wal", 1);
        const fs::path siblingWalName = f.dir / "other-wal";
        fs::copy_file(f.database, siblingWalName, fs::copy_options::overwrite_existing);

        const fs::path docFile = f.folder("1") / "wal-legacy.txt";
        const fs::path legacyDir = f.dir / ".nodetool-file-journal" / server::filebatch::journalDirName("__sql_file_batch__", "__private__", "leg-wal");
        const fs::path backupFile = legacyDir / "backups" / "op_0_orig";
        writeFile(docFile, "uncommitted-wal");
        writeFile(backupFile, "original-wal");
        const Json legacyJournal = {
            {"version", 1},
            {"mutationKind", "__sql_file_batch__"},
            {"mutationDocId", "__private__"},
            {"mutationId", "leg-wal"},
            {"ops",
             {{{"op", "publish"},
               {"target", docFile.string()},
               {"existedBefore", true},
               {"origHash", sha256Text("original-wal")},
               {"newHash", sha256Text("uncommitted-wal")},
               {"backupPath", backupFile.string()}}}},
        };
        writeFile(legacyDir / "journal.json", legacyJournal.dump());

        const auto report = server::filebatch::recoverAll(f.database, f.dir);
        require(report.fatalError.has_value(), "P2-NEW2: sibling SQLite DB named other-wal detected by magic header -> fatalError");
        require(fs::exists(legacyDir / "journal.json"), "P2-NEW2: ambiguous legacy journal retained untouched");
        finish(f);
    }
}

// 12. Pass-6 final polish tests: F1 (chmod 000 journal namespace -> fatalError & pendingJournalMutations nullopt),
// F2 (handle-backed staged == publish target rejected), F6 (POSIX new + new\item.json allowed),
// F3 (Änne.sqlite3 vs änne.sqlite3 across historical ASCII-lower hash dir), F4 (reconcileRegistered unlink+relink),
// F5 (residual dir without journal.json + .cleanup-pending resumed and finalized).
void pass6FinalPolish() {
    // F1 / N11: unreadable (`chmod 000`) journal namespace dir fails closed in BOTH recoverAll and pendingJournalMutations.
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("gw-p6-f1-unreadable-ns", 1);
        const fs::path nsDir = f.dir / ".nodetool-file-journal" / server::filebatch::databaseJournalHash(f.database);
        fs::create_directories(nsDir);
        fs::permissions(nsDir, fs::perms::none, fs::perm_options::replace);
        try {
            const auto report = server::filebatch::recoverAll(f.database, f.dir);
            require(report.fatalError.has_value(), "F1: chmod 000 journal namespace sets RecoveryReport::fatalError");
            const auto pending = server::filebatch::pendingJournalMutations(f.database);
            require(!pending.has_value(), "F1: pendingJournalMutations fails closed (nullopt) on unreadable namespace dir");
        } catch (...) {
            fs::permissions(nsDir, fs::perms::owner_all, fs::perm_options::replace);
            throw;
        }
        fs::permissions(nsDir, fs::perms::owner_all, fs::perm_options::replace);
        const auto okReport = server::filebatch::recoverAll(f.database, f.dir);
        require(!okReport.fatalError.has_value(), "F1: recovery succeeds once namespace dir is readable");
        finish(f);
    }
#endif

    // F2 & F6 / N15: handle-backed staged == publish target rejected; POSIX `new` + `new\item.json` allowed.
    {
        const Fixture f = makeFixture("gw-p6-f2-f6", 1);
        const fs::path folder = f.folder("1");
        auto client = connect(f.database);
        const Json staged = stageFile(*client, f, "self.txt", "self-bytes");
        const std::string handle = staged.at("handle");
        const fs::path stagedPath = wire::pathFromUtf8(staged.at("path").get<std::string>());
        Raw raw = Raw::open(f.database);

        // F2: publishing directly onto the staged handle's own .part path MUST be refused before touching disk!
        const auto selfPub = askBody(raw, "rows.write",
                                     {{"files", {{{"publish", stagedPath.string()}, {"staged", handle}}}}});
        require(refusedWith(selfPub, ErrorCode::Validation),
                "F2: handle-backed staged file targeted as publish destination refused: " + why(selfPub));
        require(readFile(stagedPath) == "self-bytes", "F2: staged file untouched");

#if !defined(_WIN32)
        // F6: on POSIX, `new` and `new\item.json` are valid distinct sibling filenames (backslash is NOT a separator).
        const Json s1 = stageFile(*client, f, "f6a.txt", "file-a");
        const Json s2 = stageFile(*client, f, "f6b.txt", "file-b");
        const fs::path plainNew = folder / "new";
        const fs::path backslashSibling = folder / "new\\item.json";
        const auto okPosix = askBody(raw, "rows.write",
                                     {{"files",
                                       {{{"publish", plainNew.string()}, {"staged", s1.at("handle")}},
                                        {{"publish", backslashSibling.string()}, {"staged", s2.at("handle")}}}}});
        require(okPosix.ok(), "F6: POSIX sibling files 'new' and 'new\\item.json' allowed: " + why(okPosix));
        require(readFile(plainNew) == "file-a" && readFile(backslashSibling) == "file-b",
                "F6: both POSIX sibling files written cleanly");
#endif
        close(client);
        finish(f);
    }

    // F3 / P3-NEW1: Änne.sqlite3 vs änne.sqlite3 across historical Pass-2 ASCII-lower namespace dir.
    {
        const Fixture f = makeFixture("gw-p6-f3-unicode-db", 1);
        const fs::path folder = f.folder("1");
        bool isCaseInsensitive = false;
#if defined(_WIN32)
        isCaseInsensitive = true;
#elif defined(_PC_CASE_SENSITIVE)
        isCaseInsensitive = (::pathconf(f.dir.c_str(), _PC_CASE_SENSITIVE) == 0);
#endif
        if (isCaseInsensitive) {
            const fs::path upperDb = f.dir / wire::pathFromUtf8("\xC3\x84nne.sqlite3"); // Änne.sqlite3
            const fs::path lowerDb = f.dir / wire::pathFromUtf8("\xC3\xA4nne.sqlite3"); // änne.sqlite3
            fs::copy_file(f.database, upperDb, fs::copy_options::overwrite_existing);

            // Simulate a Pass-2 journal stored under a historical ASCII-only lowercase hash for Änne.sqlite3.
            const std::string rawUpperPath = wire::pathUtf8(fs::canonical(f.dir) / wire::pathFromUtf8("\xC3\x84nne.sqlite3"));
            std::string asciiLower = rawUpperPath;
            for (char& ch : asciiLower) {
                if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
            }
            const std::string histNsHash = wire::sha256Hex(asciiLower);
            const std::string mutId = hex32();
            const fs::path docFile = folder / "anne-doc.txt";
            const fs::path jDir = f.dir / ".nodetool-file-journal" / histNsHash /
                                  server::filebatch::journalDirName("__sql_file_batch__", "__private__", mutId);
            const fs::path backup = jDir / "backups" / "op_0_orig";
            writeFile(docFile, "uncommitted-anne");
            writeFile(backup, "original-anne");
            const Json journal = {
                {"version", 1},
                {"database", rawUpperPath},
                {"databaseHash", histNsHash},
                {"mutationKind", "__sql_file_batch__"},
                {"mutationDocId", "__private__"},
                {"mutationId", mutId},
                {"ops",
                 {{{"op", "publish"},
                   {"target", docFile.string()},
                   {"existedBefore", true},
                   {"origHash", sha256Text("original-anne")},
                   {"newHash", sha256Text("uncommitted-anne")},
                   {"backupPath", backup.string()}}}},
            };
            writeFile(jDir / "journal.json", journal.dump());

            // Open via the OTHER Unicode case spelling (`änne.sqlite3`)!
            const auto pending = server::filebatch::pendingJournalMutations(lowerDb);
            require(pending.has_value() && pending->size() == 1,
                    "F3: pendingJournalMutations via änne.sqlite3 found journal written under Änne.sqlite3 historical hash");
            const auto report = server::filebatch::recoverAll(lowerDb, f.dir);
            require(!report.fatalError.has_value() && report.uncommittedUndone == 1 && !fs::exists(jDir),
                    "F3: recoverAll via änne.sqlite3 recovered journal written under Änne.sqlite3 historical hash");
            require(readFile(docFile) == "original-anne", "F3: file restored cleanly across Unicode case spelling");
        }
        finish(f);
    }

    // F4 / N3: explicit unlink + relink (including with NO intervening refresh via changed workspace id!)
    // adopts the new directory, while transient unavailability without unlink rejects replacement.
    {
        const Fixture f = makeFixture("gw-p6-f4-reconcile", 1);
        const fs::path folder = f.folder("1");
        const fs::path aside = f.work / "f4-aside";
        server::filebatch::PinnedRoots pins;
        pins.reconcileRegistered({{"ws-1", folder}});
        const auto origId = pins.lookup(folder);
        require(origId.valid, "F4: initial pin recorded");

        // 1. Transient unavailability WITHOUT unlink (same workspace id stays registered): pin preserved!
        fs::rename(folder, aside);
        try {
            pins.reconcileRegistered({{"ws-1", folder}});
            require(pins.lookup(folder) == origId, "F4: pin preserved while same registration id active during transient outage");
            fs::create_directories(folder);
            pins.reconcileRegistered({{"ws-1", folder}});
            require(pins.lookup(folder) == origId, "F4: replacement dir NOT adopted while same registration id active");

            // 2. Explicit unlink + relink at SAME path with a NEW workspace id (no intervening empty refresh!):
            // old pin retired & new dir identity immediately adopted!
            pins.reconcileRegistered({{"ws-2", folder}});
            const auto newId = pins.lookup(folder);
            require(newId.valid && newId != origId, "F4: new registration id at same path retired old pin & adopted new dir");
            const std::vector<server::gapfiles::AuthorizedRoot> authRoots{{folder, newId}};
            require(server::gapfiles::ConfinedRoot::openAuthorized(folder, authRoots).has_value(),
                    "F4: ConfinedRoot authorizes explicitly relinked directory");
        } catch (...) {
            std::error_code ec;
            fs::remove_all(folder, ec);
            fs::rename(aside, folder, ec);
            throw;
        }
        std::error_code ec;
        fs::remove_all(folder, ec);
        fs::rename(aside, folder, ec);

        // End-to-end live daemon test: unlink + relink same path via SQL with NO intervening file batch!
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const std::string projectId = f.users.at("1").at("projectId");
        const std::string oldWsId = sqlText(f.database, "SELECT workspace_id FROM projects WHERE id = '" + projectId + "'");
        const std::string newWsId = hex32();

        fs::rename(folder, aside);
        try {
            fs::create_directories(folder);
            // Replace workspace row with a NEW id at the exact same path via sql.exec (zero file-batch refresh between!).
            const auto sqlRes = ask(raw, "sql.batch",
                                    {{"statements",
                                      {{{"sql", "INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) "
                                                "SELECT ?, user_id, name, path, created_at, updated_at FROM nodetool_workspaces WHERE id = ?"},
                                        {"params", {newWsId, oldWsId}}},
                                       {{"sql", "UPDATE projects SET workspace_id = ? WHERE id = ?"},
                                        {"params", {newWsId, projectId}}},
                                       {{"sql", "DELETE FROM nodetool_workspaces WHERE id = ?"},
                                        {"params", {oldWsId}}}}}});
            require(sqlRes.ok(), "F4 e2e: relink workspace via sql.batch ok: " + why(sqlRes));

            const Json staged = stageFile(*client, f, "relinked.txt", "relinked-bytes");
            const fs::path dest = folder / "relinked-out.txt";
            const auto writeRes = askBody(raw, "rows.write",
                                          {{"files", {{{"publish", dest.string()}, {"staged", staged.at("handle")}}}}});
            require(writeRes.ok(), "F4 e2e: file batch accepted newly relinked dir at same path: " + why(writeRes));
            require(readFile(dest) == "relinked-bytes", "F4 e2e: file published cleanly into relinked dir");
        } catch (...) {
            std::error_code ec2;
            fs::remove_all(folder, ec2);
            fs::rename(aside, folder, ec2);
            throw;
        }
        fs::remove_all(folder, ec);
        fs::rename(aside, folder, ec);
        close(client);
        finish(f);
    }

    // F5 & F8 / N12: crash mid-remove_all leaving residual dir (without journal.json) + .cleanup-pending resumes & finalizes,
    // AND malformed ".cleanup-pending" (empty stem) sets fatalError WITHOUT deleting nsRoot or its siblings!
    {
        const Fixture f = makeFixture("gw-p6-f5-residual", 1);
        const std::string nsHash = server::filebatch::databaseJournalHash(f.database);
        const std::string mutId = hex32();
        const std::string dirStem = server::filebatch::journalDirName("__sql_file_batch__", "__private__", mutId);
        sql(f.database,
            "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) "
            "VALUES ('res1', '__sql_file_batch__', '__private__', '" + mutId + "', '2026-01-01T00:00:00.000Z', 0, '{}', NULL, '2026-01-01T00:00:00.000Z')");

        const fs::path nsDir = f.dir / ".nodetool-file-journal" / nsHash;
        const fs::path residualDir = nsDir / dirStem;
        const fs::path markerPath = nsDir / (dirStem + ".cleanup-pending");
        writeFile(residualDir / "backups" / "op_0_orig", "leftover-backup");
        writeFile(markerPath, Json{{"database", wire::pathUtf8(fs::canonical(f.database))},
                                   {"databaseHash", nsHash},
                                   {"mutationKind", "__sql_file_batch__"},
                                   {"mutationDocId", "__private__"},
                                   {"mutationId", mutId}}.dump());

        const auto report = server::filebatch::recoverAll(f.database, f.dir);
        require(!report.fatalError.has_value() && report.committedCleaned == 1,
                "F5: recoverAll resumed residual dir removal and finalized .cleanup-pending");
        require(!fs::exists(residualDir) && !fs::exists(markerPath),
                "F5: both residual dir and .cleanup-pending marker removed cleanly");
        require(sqlText(f.database, "SELECT COUNT(*) FROM document_mutations WHERE mutation_id = '" + mutId + "'") == "0",
                "F5: associated commit marker deleted after resumed cleanup");

        // F8: malformed ".cleanup-pending" (empty stem) MUST fail closed and NEVER delete nsDir!
        const fs::path malformedMarker = nsDir / ".cleanup-pending";
        const fs::path siblingSentinel = nsDir / "keep-me.txt";
        writeFile(siblingSentinel, "must-survive");
        writeFile(malformedMarker, Json{{"database", wire::pathUtf8(fs::canonical(f.database))},
                                        {"databaseHash", nsHash},
                                        {"mutationKind", "__sql_file_batch__"},
                                        {"mutationDocId", "__private__"},
                                        {"mutationId", "bad-stem"}}.dump());
        const auto badReport = server::filebatch::recoverAll(f.database, f.dir);
        require(badReport.fatalError.has_value(), "F8: malformed '.cleanup-pending' (empty stem) sets fatalError");
        require(fs::is_directory(nsDir) && readFile(siblingSentinel) == "must-survive",
                "F8: nsRoot and sibling files NOT deleted by malformed '.cleanup-pending'");
        fs::remove(malformedMarker);

        // Pass-7 polish: wrong-typed JSON fields in .cleanup-pending must set fatalError without throwing,
        // AND non-regular journal.json inside a residual dir must set fatalError without deleting it!
        const std::string badTypeStem = server::filebatch::journalDirName("script", "doc-x", "mut-bad-type");
        const fs::path badTypeMarker = nsDir / (badTypeStem + ".cleanup-pending");
        writeFile(badTypeMarker, Json{{"database", 12345}, {"mutationKind", true}}.dump());
        const auto badTypeReport = server::filebatch::recoverAll(f.database, f.dir);
        require(badTypeReport.fatalError.has_value(), "Pass-7: wrong-typed .cleanup-pending sets fatalError");
        fs::remove(badTypeMarker);

        const std::string nonRegStem = server::filebatch::journalDirName("script", "doc-y", "mut-nonreg");
        const fs::path nonRegDir = nsDir / nonRegStem;
        const fs::path nonRegMarker = nsDir / (nonRegStem + ".cleanup-pending");
        fs::create_directories(nonRegDir / "journal.json"); // directory, not regular file!
        writeFile(nonRegMarker, Json{{"database", wire::pathUtf8(fs::canonical(f.database))},
                                     {"databaseHash", nsHash},
                                     {"mutationKind", "__sql_file_batch__"},
                                     {"mutationDocId", "__private__"},
                                     {"mutationId", "mut-nonreg"}}.dump());
        const auto nonRegReport = server::filebatch::recoverAll(f.database, f.dir);
        require(nonRegReport.fatalError.has_value(), "Pass-7/F8: non-regular journal.json inside residual dir sets fatalError");
        require(fs::is_directory(nonRegDir / "journal.json"), "Pass-7/F8: residual dir with non-regular journal.json preserved");
        fs::remove_all(nonRegDir);
        fs::remove(nonRegMarker);
        finish(f);
    }

    // W2-20: wrong-typed `.cleanup-pending` marker present during a `rows.write` commit with `mutationId`
    // must NOT throw inside `pendingJournalMutations()` or return Internal after commit!
    {
        const Fixture f = makeFixture("gw-w2-20-prune-guard", 1);
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const std::string nsHash = server::filebatch::databaseJournalHash(f.database);
        const fs::path nsDir = f.dir / ".nodetool-file-journal" / nsHash;
        const std::string badStem = server::filebatch::journalDirName("script", "d1", "m-bad");
        writeFile(nsDir / (badStem + ".cleanup-pending"), Json{{"database", 999}, {"mutationKind", 42}}.dump());

        const std::string scriptId = hex32();
        const std::string mutId = hex32();
        const auto putRes = askBody(raw, "rows.write",
                                    {{"mutationId", mutId},
                                     {"ops", {{{"put", "script"},
                                               {"values", {{"id", scriptId},
                                                           {"name", "Survives Bad Marker"},
                                                           {"project_id", "personal:1"},
                                                           {"document", Json{{"version", 1}, {"scenes", Json::array()}}.dump()},
                                                           {"created_at", "2026-01-01T00:00:00.000Z"},
                                                           {"updated_at", "2026-01-01T00:00:00.000Z"}}}}}}});
        require(putRes.ok(), "W2-20: rows.write with mutationId succeeded despite wrong-typed .cleanup-pending: " + why(putRes));
        fs::remove(nsDir / (badStem + ".cleanup-pending"));
        close(client);
        finish(f);
    }

    // W2-7: `keepWritten` on `rows.write` `patch` snapshots the *written* row into version history
    // (while `keepPrevious` continues snapshotting the pre-update row).
    {
        const Fixture f = makeFixture("gw-w2-7-keep-written", 1);
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const std::string wfId = hex32();
        const Json graph1{{"nodes", Json::array({{{"id", "n1"}, {"type", "old"}}})}, {"edges", Json::array()}};
        const Json graph2{{"nodes", Json::array({{{"id", "n2"}, {"type", "new"}}})}, {"edges", Json::array()}};

        require(askBody(raw, "rows.write",
                        {{"ops", {{{"put", "workflow"},
                                   {"values", {{"id", wfId},
                                               {"project_id", "personal:1"},
                                               {"name", "WF"},
                                               {"description", ""},
                                               {"graph", graph1},
                                               {"created_at", "2026-01-01T00:00:00.000Z"},
                                               {"updated_at", "2026-01-01T00:00:00.000Z"}}}}}}})
                    .ok(),
                "W2-7: put workflow");

        // Invalid keepWritten rejected with Validation without mutating row.
        require(refusedWith(askBody(raw, "rows.write",
                                    {{"ops", {{{"patch", "workflow"},
                                               {"id", wfId},
                                               {"expect", {{"updated_at", "2026-01-01T00:00:00.000Z"}}},
                                               {"set", {{"graph", graph2}}},
                                               {"keepWritten", 123}}}}}),
                            ErrorCode::Validation),
                "W2-7: invalid keepWritten type rejected");

        // Labeled keepWritten snapshots graph2 (the *written* graph) as a manual version.
        const auto patchRes = askBody(raw, "rows.write",
                                      {{"ops", {{{"patch", "workflow"},
                                                 {"id", wfId},
                                                 {"expect", {{"updated_at", "2026-01-01T00:00:00.000Z"}}},
                                                 {"set", {{"graph", graph2}}},
                                                 {"keepWritten", {{"label", "Checkpoint New"}}}}}}});
        require(patchRes.ok(), "W2-7: patch with keepWritten ok: " + why(patchRes));

        const std::string verGraph =
            sqlText(f.database, "SELECT graph FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' ORDER BY version DESC LIMIT 1");
        const std::string verName =
            sqlText(f.database, "SELECT name FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' ORDER BY version DESC LIMIT 1");
        const std::string verType =
            sqlText(f.database, "SELECT save_type FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' ORDER BY version DESC LIMIT 1");
        require(verName == "Checkpoint New" && verType == "manual", "W2-7: manual checkpoint metadata stored");
        require(Json::parse(verGraph) == graph2, "W2-7: keepWritten snapshotted the NEW written graph, got " + verGraph);

        close(client);
        finish(f);
    }

    // Wave-3 T6: generic CRUD on newly registered version/memory/skill/game tables plus asset & workflow cascades.
    {
        const Fixture f = makeFixture("gw-w3-t6-descriptors", 1);
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);
        const std::string stamp = "2026-01-01T00:00:00.000Z";

        // 1. memory + skill + game CRUD via rows.write + rows.list.
        const std::string memId = hex32();
        const std::string threadId = hex32();
        const std::string skillId = hex32();
        const std::string gameId = hex32();
        require(askBody(raw, "rows.write",
                        {{"ops",
                          {{{"put", "thread"},
                            {"values", {{"id", threadId}, {"title", "T"}, {"created_at", stamp}, {"updated_at", stamp}}}},
                           {{"put", "memory"},
                            {"values",
                             {{"id", memId},
                              {"thread_id", threadId},
                              {"kind", "fact"},
                              {"title", "Pref"},
                              {"content", "Dark mode"},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"put", "skill"},
                            {"values",
                             {{"id", skillId},
                              {"name", "lint-check"},
                              {"description", "Runs lint"},
                              {"content", "# Lint"},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"put", "game"},
                            {"values",
                             {{"id", gameId},
                              {"project_id", "personal:1"},
                              {"workspace_id", "ws-1"},
                              {"name", "Demo Game"},
                              {"source_root", "games/demo"},
                              {"current_revision", "r1"},
                              {"draft_updated_at", stamp},
                              {"draft_base_revision", "r1"},
                              {"draft_version_id", "v1"},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}}}}})
                    .ok(),
                "W3-T6: put thread, memory, skill, game");

        require(askBody(raw, "rows.write",
                        {{"ops", {{{"patch", "skill"},
                                   {"id", skillId},
                                   {"expect", {{"updated_at", stamp}}},
                                   {"set", {{"description", "Updated lint"}}}}}}})
                    .ok(),
                "W3-T6: patch skill with revision expect");

        // 2. asset + text_document_version CRUD and cascade delete.
        const std::string assetId = hex32();
        const std::string textVerId = hex32();
        require(askBody(raw, "rows.write",
                        {{"ops",
                          {{{"put", "asset"},
                            {"values",
                             {{"id", assetId},
                              {"project_id", "personal:1"},
                              {"name", "notes.md"},
                              {"content_type", "text/markdown"},
                              {"favorite", false},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"put", "text_document_version"},
                            {"values",
                             {{"id", textVerId},
                              {"asset_id", assetId},
                              {"name", "v1"},
                              {"version", 1},
                              {"save_type", "manual"},
                              {"content", "# Hello"},
                              {"content_hash", "abc"},
                              {"created_at", stamp}}}}}}})
                    .ok(),
                "W3-T6: put asset and text_document_version");
        require(sqlText(f.database, "SELECT COUNT(*) FROM text_document_versions WHERE asset_id = '" + assetId + "'") == "1",
                "W3-T6: text_document_version created");
        require(askBody(raw, "rows.write", {{"ops", {{{"delete", "asset"}, {"id", assetId}}}}})
                    .ok(),
                "W3-T6: delete asset cascades text_document_versions");
        require(sqlText(f.database, "SELECT COUNT(*) FROM text_document_versions WHERE asset_id = '" + assetId + "'") == "0",
                "W3-T6: asset delete cascaded text_document_versions");

        // 3. workflow + workflow_version + trigger_registration + document_refs cascade on workflow delete.
        const std::string wfId = hex32();
        const std::string wfVerId = hex32();
        const std::string trigId = hex32();
        require(askBody(raw, "rows.write",
                        {{"ops",
                          {{{"put", "workflow"},
                            {"values",
                             {{"id", wfId},
                              {"project_id", "personal:1"},
                              {"name", "Cascade WF"},
                              {"description", ""},
                              {"graph", Json{{"nodes", Json::array()}, {"edges", Json::array()}}},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"put", "workflow_version"},
                            {"values",
                             {{"id", wfVerId},
                              {"workflow_id", wfId},
                              {"name", "Initial"},
                              {"graph", Json{{"nodes", Json::array()}, {"edges", Json::array()}}},
                              {"version", 1},
                              {"save_type", "manual"},
                              {"created_at", stamp}}}},
                           {{"put", "trigger_registration"},
                            {"values",
                             {{"id", trigId},
                              {"workflow_id", wfId},
                              {"node_id", "n1"},
                              {"kind", "manual"},
                              {"config_json", Json::object()},
                              {"enabled", 0},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"replaceRefs", "workflow"},
                            {"documentId", wfId},
                            {"versionId", "current:1"},
                            {"contentHash", "h1"},
                            {"writtenAt", stamp},
                            {"refs", {hex32()}}}}}})
                    .ok(),
                "W3-T6: put workflow + version + trigger + refs");

        sql(f.database,
            "INSERT INTO nodetool_document_admitted_files (id, document_type, document_id, file, admitted_at) VALUES "
            "('" + hex32() + "', 'workflow', '" + wfId + "', 'wf-admitted.png', '" + stamp + "')");
        sql(f.database,
            "INSERT INTO nodetool_share_role_limits (id, document_type, document_id, user_id, role, set_by, created_at) VALUES "
            "('" + hex32() + "', 'workflow', '" + wfId + "', 'u2', 'viewer', '1', '" + stamp + "')");

        require(askBody(raw, "rows.write",
                        {{"ops", {{{"delete", "workflow"}, {"id", wfId}, {"expect", {{"updated_at", stamp}}}}}}})
                    .ok(),
                "W3-T6: delete workflow cascades dependents");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "'") == "0",
                "W3-T6: workflow delete cascaded versions");
        require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_registrations WHERE workflow_id = '" + wfId + "'") == "0",
                "W3-T6: workflow delete cascaded trigger_registrations");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_id = '" + wfId + "'") == "0",
                "W3-T6: workflow delete cascaded document_refs");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_id = '" + wfId + "'") == "0",
                "W3-T6: workflow delete cascaded document_ref_sets");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_admitted_files WHERE document_type = 'workflow' AND document_id = '" + wfId + "'") == "0",
                "W3P2-11: workflow delete cascaded document_admitted_files");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_share_role_limits WHERE document_type = 'workflow' AND document_id = '" + wfId + "'") == "0",
                "W3P2-11: workflow delete cascaded share_role_limits");

        // 4. W3-1 & W3P2-11: shared document child cascades must NOT delete another document kind's rows
        // with the same ID, and must clear admitted_files + share_role_limits so delete -> recreate with same ID works cleanly.
        const std::string sharedId = hex32();
        const std::string refAsset = hex32();
        require(askBody(raw, "rows.write",
                        {{"ops",
                          {{{"put", "script"},
                            {"values",
                             {{"id", sharedId},
                              {"project_id", "personal:1"},
                              {"name", "Shared Script"},
                              {"document", Json{{"version", 1}, {"scenes", Json::array()}}.dump()},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"put", "timeline"},
                            {"values",
                             {{"id", sharedId},
                              {"project_id", "personal:1"},
                              {"name", "Shared Timeline"},
                              {"fps", 30},
                              {"width", 1920},
                              {"height", 1080},
                              {"duration_ms", 1000},
                              {"document", Json{{"tracks", Json::array()}}.dump()},
                              {"created_at", stamp},
                              {"updated_at", stamp}}}},
                           {{"replaceRefs", "script"},
                            {"documentId", sharedId},
                            {"versionId", "current:s1"},
                            {"contentHash", "hs1"},
                            {"writtenAt", stamp},
                            {"refs", {refAsset}}},
                           {{"replaceRefs", "timeline"},
                            {"documentId", sharedId},
                            {"versionId", "current:t1"},
                            {"contentHash", "ht1"},
                            {"writtenAt", stamp},
                            {"refs", {refAsset}}}}}})
                    .ok(),
                "W3-1: seed same-ID script and timeline with refs");

        sql(f.database,
            "INSERT INTO nodetool_document_collaborators (id, document_type, document_id, user_id, role, invited_by, created_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', 'u2', 'viewer', '1', '" + stamp + "'),"
            "('" + hex32() + "', 'timeline', '" + sharedId + "', 'u2', 'viewer', '1', '" + stamp + "')");
        sql(f.database,
            "INSERT INTO nodetool_document_shares (id, document_type, document_id, token, role, created_by, created_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', '" + hex32() + "', 'viewer', '1', '" + stamp + "'),"
            "('" + hex32() + "', 'timeline', '" + sharedId + "', '" + hex32() + "', 'viewer', '1', '" + stamp + "')");
        sql(f.database,
            "INSERT INTO nodetool_document_admitted_files (id, document_type, document_id, file, admitted_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', 'admitted.png', '" + stamp + "'),"
            "('" + hex32() + "', 'timeline', '" + sharedId + "', 'admitted.png', '" + stamp + "')");
        sql(f.database,
            "INSERT INTO nodetool_share_role_limits (id, document_type, document_id, user_id, role, set_by, created_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', 'u2', 'viewer', '1', '" + stamp + "'),"
            "('" + hex32() + "', 'timeline', '" + sharedId + "', 'u2', 'viewer', '1', '" + stamp + "')");

        require(askBody(raw, "rows.write",
                        {{"ops", {{{"delete", "script"}, {"id", sharedId}, {"expect", {{"updated_at", stamp}}}}}}})
                    .ok(),
                "W3-1: delete script with sharedId");

        // Script's shared child rows are deleted.
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3-1: deleted script document_refs");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3-1: deleted script document_ref_sets");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_collaborators WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3-1: deleted script document_collaborators");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_shares WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3-1: deleted script document_shares");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_admitted_files WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3P2-11: deleted script document_admitted_files");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_share_role_limits WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "0",
                "W3P2-11: deleted script share_role_limits");

        // Same-ID timeline's shared child rows are completely untouched!
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "2",
                "W3-1: preserved same-ID timeline document_refs");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "1",
                "W3-1: preserved same-ID timeline document_ref_sets");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_collaborators WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "1",
                "W3-1: preserved same-ID timeline document_collaborators");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_shares WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "1",
                "W3-1: preserved same-ID timeline document_shares");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_admitted_files WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "1",
                "W3P2-11: preserved same-ID timeline document_admitted_files");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_share_role_limits WHERE document_type = 'timeline' AND document_id = '" + sharedId + "'") == "1",
                "W3P2-11: preserved same-ID timeline share_role_limits");

        // W3P2-11: Recreate script with the SAME ID and re-admit the same file + share role limit
        // (unique indexes on (document_type, document_id, file) and (document_type, document_id, user_id)
        // prove zero stale entries survived delete).
        const std::string stamp2 = "2026-01-02T00:00:00.000Z";
        require(askBody(raw, "rows.write",
                        {{"ops",
                          {{{"put", "script"},
                            {"values",
                             {{"id", sharedId},
                              {"project_id", "personal:1"},
                              {"name", "Recreated Script"},
                              {"document", Json{{"version", 1}, {"scenes", Json::array()}}.dump()},
                              {"created_at", stamp2},
                              {"updated_at", stamp2}}}}}}})
                    .ok(),
                "W3P2-11: recreate script with same ID after delete");
        sql(f.database,
            "INSERT INTO nodetool_document_admitted_files (id, document_type, document_id, file, admitted_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', 'admitted.png', '" + stamp2 + "')");
        sql(f.database,
            "INSERT INTO nodetool_share_role_limits (id, document_type, document_id, user_id, role, set_by, created_at) VALUES "
            "('" + hex32() + "', 'script', '" + sharedId + "', 'u2', 'editor', '1', '" + stamp2 + "')");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_admitted_files WHERE document_type = 'script' AND document_id = '" + sharedId + "'") == "1",
                "W3P2-11: recreated script admitted_files inserted cleanly");
        require(sqlText(f.database, "SELECT role FROM nodetool_share_role_limits WHERE document_type = 'script' AND document_id = '" + sharedId + "' AND user_id = 'u2'") == "editor",
                "W3P2-11: recreated script share_role_limits has fresh role");

        close(client);
        finish(f);
    }
}

// 13. W3P2-3 (Remove atomic capture TOCTOU & no-overwrite restore) + W3P2-5 (Move expectDestHash: null atomic no-clobber).
void wave3Pass3RemoveAndMoveAtomicity() {
    // A. parseFileOps validation for expectDestHash.
    {
        const auto okNull = server::filebatch::parseFileOps(
            Json::array({{{"move", "/proj/a.txt"}, {"to", "/proj/b.txt"}, {"expectDestHash", nullptr}}}));
        require(okNull.has_value() && okNull.value().size() == 1 && okNull.value()[0].checkExpectDestHash &&
                    !okNull.value()[0].expectDestHash.has_value(),
                "W3P2-5: parseFileOps accepts move with expectDestHash: null");

        const std::string h64(64, 'a');
        const auto okHex = server::filebatch::parseFileOps(
            Json::array({{{"move", "/proj/a.txt"}, {"to", "/proj/b.txt"}, {"expectDestHash", h64}}}));
        require(okHex.has_value() && okHex.value()[0].checkExpectDestHash && okHex.value()[0].expectDestHash == h64,
                "W3P2-5: parseFileOps accepts move with 64-hex expectDestHash");

        const auto badOp = server::filebatch::parseFileOps(
            Json::array({{{"remove", "/proj/a.txt"}, {"expectDestHash", nullptr}}}));
        require(!badOp.has_value(), "W3P2-5: parseFileOps rejects expectDestHash on remove");

        const auto badHex = server::filebatch::parseFileOps(
            Json::array({{{"move", "/proj/a.txt"}, {"to", "/proj/b.txt"}, {"expectDestHash", "not-a-hash"}}}));
        require(!badHex.has_value(), "W3P2-5: parseFileOps rejects malformed expectDestHash");
    }

    // B. W3P2-3 direct PreparedBatch TOCTOU tests on Remove:
    //    1) External replacement between prepare() and apply() is captured, rejected as FileChanged, and restored intact.
    //    2) Concurrent newer arrival arriving right before mismatch restore is NOT overwritten.
    //    3) Concurrent newer arrival arriving after capture before rollbackApplied() is NOT overwritten.
    //    4) Normal Remove + afterDurableCommit deletes file and cleans up captured copy & journal.
    {
        const Fixture f = makeFixture("gw-w3p2-remove", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        // B1: external replacement between prepare() and apply()
        {
            const fs::path target = folder / "w3p2_remove_toctou.txt";
            writeFile(target, "original-v1");
            const std::string hashV1 = sha256Text("original-v1");
            const std::string hashV2 = sha256Text("external-v2");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = hashV1;

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-rm-1", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P2-3 B1: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            // External replacement lands AFTER prepare() hash check and BEFORE apply().
            writeFile(target, "external-v2");

            const auto applyErr = batch.apply();
            require(applyErr.has_value() && applyErr->code == ErrorCode::FileChanged,
                    "W3P2-3 B1: apply refuses external replacement with FileChanged");
            require(applyErr->data.value("actualHash", std::string()) == hashV2,
                    "W3P2-3 B1: FileChanged reports captured external hash");
            require(fs::exists(target) && readFile(target) == "external-v2",
                    "W3P2-3 B1: external replacement restored intact and NOT deleted");
            require(journalDirClean(f), "W3P2-3 B1: journal cleaned after clean mismatch restore");
        }

        // B2: newer arrival lands right before mismatch restore -> MUST NOT overwrite newer arrival.
        {
            const fs::path target = folder / "w3p2_remove_race_restore.txt";
            writeFile(target, "v1");
            const std::string hashV1 = sha256Text("v1");
            const std::string hashV3 = sha256Text("v3-newer");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = hashV1;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
                if (event == "before_remove_mismatch_restore" && p == target) {
                    writeFile(target, "v3-newer");
                }
            });

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-rm-2", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P2-3 B2: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            writeFile(target, "v2-stale-replacement");

            const auto applyErr = batch.apply();
            require(applyErr.has_value() && applyErr->code == ErrorCode::FileChanged,
                    "W3P2-3 B2: apply returns FileChanged");
            require(applyErr->data.value("actualHash", std::string()) == hashV3,
                    "W3P2-3 B2: FileChanged reports newer arrival hash");
            require(fs::exists(target) && readFile(target) == "v3-newer",
                    "W3P2-3 B2: newer arrival NOT overwritten during mismatch restore");
            require(!hooks->conflictsCopy().empty(), "W3P2-3 B2: conflict recorded when newer arrival preserved");
        }

        // B3: rollbackApplied() after Remove capture MUST NOT overwrite a newer arrival at target.
        {
            const fs::path target = folder / "w3p2_remove_rollback_race.txt";
            writeFile(target, "orig-rb");
            const std::string hashOrig = sha256Text("orig-rb");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = hashOrig;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-rm-3", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P2-3 B3: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            const auto applyErr = batch.apply();
            require(!applyErr.has_value(), "W3P2-3 B3: apply captures matching file");
            require(!fs::exists(target), "W3P2-3 B3: target absent after capture");

            // Newer external arrival lands at target before rollback runs!
            writeFile(target, "newer-user-file");
            batch.rollbackApplied();

            require(fs::exists(target) && readFile(target) == "newer-user-file",
                    "W3P2-3 B3: rollbackApplied did NOT overwrite newer arrival");
            require(!hooks->conflictsCopy().empty(), "W3P2-3 B3: rollback conflict recorded");
        }

        // B4: normal Remove + afterDurableCommit removes target and cleans up captured copy & journal.
        {
            const Fixture fClean = makeFixture("gw-w3p2-remove-clean", 1);
            const fs::path cFolder = fClean.folder("1");
            nodetool::FolderRoots cRoots({cFolder});
            const fs::path target = cFolder / "w3p2_remove_ok.txt";
            writeFile(target, "delete-me");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("delete-me");

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, fClean.database, "__rows_write__", "doc1", "mut-rm-4", {op}, cRoots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P2-3 B4: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P2-3 B4: apply succeeds");
            require(!fs::exists(target), "W3P2-3 B4: target removed");
            require(batch.afterDurableCommit(nullptr, false), "W3P2-3 B4: afterDurableCommit cleans captured file & journal");
            require(journalDirClean(fClean), "W3P2-3 B4: journal clean after commit");
            finish(fClean);
        }

        // C. W3P2-5 direct PreparedBatch race test on Move with expectDestHash: null.
        //    Concurrent destination arrival between prepare() and apply() must NOT be overwritten
        //    or unlinked, and source must remain untouched, returning FileChanged.
        {
            const Fixture fMove = makeFixture("gw-w3p2-move-race", 1);
            const fs::path mFolder = fMove.folder("1");
            nodetool::FolderRoots mRoots({mFolder});

            const fs::path src = mFolder / "move_src.txt";
            const fs::path dst = mFolder / "move_dst.txt";
            writeFile(src, "source-bytes");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, fMove.database, "__rows_write__", "doc1", "mut-mv-race", {op}, mRoots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P2-5 C: prepare succeeds when dst absent");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            // Concurrent arrival appears at destination between prepare() and apply()!
            writeFile(dst, "concurrent-arrival");
            const std::string arrivalHash = sha256Text("concurrent-arrival");

            const auto applyErr = batch.apply();
            require(applyErr.has_value() && applyErr->code == ErrorCode::FileChanged,
                    "W3P2-5 C: concurrent arrival at destination returns FileChanged");
            require(applyErr->data.value("actualHash", std::string()) == arrivalHash,
                    "W3P2-5 C: FileChanged reports concurrent arrival hash");
            require(applyErr->data.value("operand", std::string()) == "destination",
                    "W3P3-7: FileChanged reports destination operand on concurrent arrival");
            require(fs::exists(dst) && readFile(dst) == "concurrent-arrival",
                    "W3P2-5 C: concurrent arrival NOT overwritten or unlinked");
            require(fs::exists(src) && readFile(src) == "source-bytes",
                    "W3P2-5 C: source NOT unlinked when destination occupied");
            require(journalDirClean(fMove), "W3P2-5 C: journal cleaned after no-op conflict");
            finish(fMove);
        }

        finish(f);
    }

    // D. W3P2-5 & W3P3-7 live daemon wire rows.write tests for Move expectDestHash: null + operand discriminator.
    {
        const Fixture f = makeFixture("gw-w3p2-move-wire", 1);
        const fs::path folder = f.folder("1");
        auto client = connect(f.database);
        Raw raw = Raw::open(f.database);

        const fs::path src = folder / "asset_a.txt";
        const fs::path occupied = folder / "asset_b.txt";
        const fs::path freeDst = folder / "asset_b-2.txt";
        writeFile(src, "asset-alpha");
        writeFile(occupied, "existing-beta");
        const std::string occupiedHash = sha256Text("existing-beta");

        const auto conflictReply = askBody(raw, "rows.write",
                                           {{"ops", Json::array()},
                                            {"files",
                                             {{{"move", wire::pathUtf8(src)},
                                               {"to", wire::pathUtf8(occupied)},
                                               {"expectDestHash", nullptr}}}}});
        require(conflictReply.error && conflictReply.error->code == ErrorCode::FileChanged,
                "W3P2-5 D: occupied destination refused with file_changed: " + why(conflictReply));
        require(conflictReply.error->data.value("actualHash", std::string()) == occupiedHash,
                "W3P2-5 D: refusal includes actualHash of existing destination");
        require(conflictReply.error->data.value("operand", std::string()) == "destination",
                "W3P3-7: refusal includes operand=destination");
        require(fs::exists(src) && readFile(src) == "asset-alpha", "W3P2-5 D: src untouched on refusal");
        require(fs::exists(occupied) && readFile(occupied) == "existing-beta", "W3P2-5 D: occupied untouched on refusal");

        // W3P3-7: source hash mismatch on Move reports operand="source".
        const auto srcConflictReply = askBody(raw, "rows.write",
                                              {{"ops", Json::array()},
                                               {"files",
                                                {{{"move", wire::pathUtf8(src)},
                                                  {"to", wire::pathUtf8(freeDst)},
                                                  {"expectHash", std::string(64, '0')}}}}});
        require(srcConflictReply.error && srcConflictReply.error->code == ErrorCode::FileChanged &&
                    srcConflictReply.error->data.value("operand", std::string()) == "source",
                "W3P3-7: Move source mismatch reports operand=source");

        // W3P3-7: Remove mismatch reports operand="target".
        const auto rmConflictReply = askBody(raw, "rows.write",
                                             {{"ops", Json::array()},
                                              {"files",
                                               {{{"remove", wire::pathUtf8(src)},
                                                 {"expectHash", std::string(64, '0')}}}}});
        require(rmConflictReply.error && rmConflictReply.error->code == ErrorCode::FileChanged &&
                    rmConflictReply.error->data.value("operand", std::string()) == "target",
                "W3P3-7: Remove mismatch reports operand=target");

        const auto okReply = askBody(raw, "rows.write",
                                     {{"ops", Json::array()},
                                      {"files",
                                       {{{"move", wire::pathUtf8(src)},
                                         {"to", wire::pathUtf8(freeDst)},
                                         {"expectDestHash", nullptr}}}}});
        require(okReply.ok(), "W3P2-5 D: free destination succeeds with expectDestHash: null: " + why(okReply));
        require(!fs::exists(src), "W3P2-5 D: src moved away");
        require(fs::exists(freeDst) && readFile(freeDst) == "asset-alpha", "W3P2-5 D: free destination has moved bytes");

        close(client);
        finish(f);
    }
}

// 14. W3P3-2 (SyncFailed + same-dir persisted capture path), W3P3-3 (Move recovery identity proof),
//     and W3P3-4 (unreadable destination check + string expectDestHash atomic capture).
void wave3Pass4FileBatchHardening() {
    // 1. W3P3-2(a) & (b): Remove capture SyncFailed treats op as touched; if rollback restore fails,
    //    journal is retained and recoverAll restores target from the persisted same-dir capture path.
    {
        const Fixture f = makeFixture("gw-w3p3-syncfailed", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        // 1a. SyncFailed on capture -> immediate undoRange(touchedCount) restores target cleanly.
        {
            const fs::path target = folder / "syncfail_rm_a.txt";
            writeFile(target, "keep-me-a");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("keep-me-a");

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setFailOp("capture_sync_dir");
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-sf-1", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-2 1a: prepare succeeds");

            // Verify persisted same-dir capture path in journal.json before apply().
            const fs::path jPath = f.dir / ".nodetool-file-journal" /
                server::filebatch::databaseJournalHash(f.database) /
                server::filebatch::journalDirName("__rows_write__", "doc1", "mut-sf-1") / "journal.json";
            const Json jDoc = Json::parse(readFile(jPath));
            const fs::path persistedCapture = wire::pathFromUtf8(jDoc.at("ops")[0].at("capturedPath").get<std::string>());
            require(persistedCapture.parent_path() == target.parent_path(),
                    "W3P3-2(b): persisted capture path is inside target's parent directory");

            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            const auto err = batch.apply();
            require(err.has_value() && err->code == ErrorCode::Internal, "W3P3-2 1a: capture SyncFailed returns Internal");
            require(fs::exists(target) && readFile(target) == "keep-me-a",
                    "W3P3-2 1a: SyncFailed treated op as touched and restored target");
            require(!fs::exists(persistedCapture), "W3P3-2 1a: capture file restored back to target");
            require(journalDirClean(f), "W3P3-2 1a: journal cleaned after clean rollback");
        }

        // 1b. SyncFailed on capture + rollback restore fails -> journal retained, recoverAll restores from persisted capture!
        {
            const fs::path target = folder / "syncfail_rm_b.txt";
            writeFile(target, "keep-me-b");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("keep-me-b");

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setFailOp("capture_sync_dir");
            hooks->setOnApplyStep(
                [weakHooks = std::weak_ptr<server::filebatch::Hooks>(hooks)](std::string_view event, const fs::path&) {
                    if (event == "before_remove_rollback_restore") {
                        if (auto locked = weakHooks.lock()) {
                            locked->setFailOp("rollback_restore_fail");
                        }
                    }
                });

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-sf-2", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-2 1b: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            const auto err = batch.apply();
            require(err.has_value() && err->code == ErrorCode::Internal, "W3P3-2 1b: apply returns Internal");
            require(!fs::exists(target), "W3P3-2 1b: target still in persisted capture after failed rollback");
            require(!journalDirClean(f), "W3P3-2 1b: journal RETAINED until recovered");

            const auto report = server::filebatch::recoverAll(f.database, f.dir);
            require(!report.fatalError.has_value() && report.conflicts.empty() && report.uncommittedUndone == 1,
                    "W3P3-2 1b: recoverAll cleanly restores from persisted capture path");
            require(fs::exists(target) && readFile(target) == "keep-me-b",
                    "W3P3-2 1b: target restored intact by recoverAll");
            require(journalDirClean(f), "W3P3-2 1b: journal cleaned after recovery");
        }

        // 1c. SyncFailed on Move placement -> undo removes our placed destination and keeps source intact.
        {
            const fs::path src = folder / "syncfail_mv_src.txt";
            const fs::path dst = folder / "syncfail_mv_dst.txt";
            writeFile(src, "move-syncfail");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setFailOp("move_place_sync_dir");
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-sf-3", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-2 1c: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            const auto err = batch.apply();
            require(err.has_value() && err->code == ErrorCode::Internal, "W3P3-2 1c: Move placement SyncFailed returns Internal");
            require(fs::exists(src) && readFile(src) == "move-syncfail", "W3P3-2 1c: source intact");
            require(!fs::exists(dst), "W3P3-2 1c: our placed destination rolled back cleanly");
            require(journalDirClean(f), "W3P3-2 1c: journal cleaned after rollback");
        }

        finish(f);
    }

    // 2. W3P3-3: Move recovery ONLY unlinks destination when placement is proven and (dev, ino) matches!
    {
        // 2a. Crash BEFORE apply() + independent external file at dst with IDENTICAL bytes as src -> PRESERVED!
        {
            const Fixture f = makeFixture("gw-w3p3-mv-id-ext", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path src = folder / "id_src.txt";
            const fs::path dst = folder / "id_dst.txt";
            writeFile(src, "identical-content");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            {
                auto prepared = server::filebatch::PreparedBatch::prepare(
                    nullptr, f.database, "__rows_write__", "doc1", "mut-id-1", {op}, roots, "1");
                require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-3 2a: prepare succeeds");
                // Drop batch WITHOUT calling apply() to simulate crash at after_journal.
            }

            // Independent external process creates dst with the EXACT SAME bytes as src!
            writeFile(dst, "identical-content");

            const auto report = server::filebatch::recoverAll(f.database, f.dir);
            require(!report.fatalError.has_value(), "W3P3-3 2a: external file is non-fatal conflict");
            require(!report.conflicts.empty(), "W3P3-3 2a: conflict recorded");
            require(fs::exists(dst) && readFile(dst) == "identical-content",
                    "W3P3-3 2a: independent external file with identical hash NOT unlinked");
            require(fs::exists(src) && readFile(src) == "identical-content",
                    "W3P3-3 2a: source preserved");
            finish(f);
        }

        // 2b. Crash AFTER apply() places dst -> placed_op_0.json proves (dev, ino) -> recoverAll unlinks dst & restores src!
        {
            const Fixture f = makeFixture("gw-w3p3-mv-id-ours", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path src = folder / "ours_src.txt";
            const fs::path dst = folder / "ours_dst.txt";
            writeFile(src, "ours-content");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            {
                auto prepared = server::filebatch::PreparedBatch::prepare(
                    nullptr, f.database, "__rows_write__", "doc1", "mut-id-2", {op}, roots, "1");
                require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-3 2b: prepare succeeds");
                auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
                require(!batch.apply().has_value(), "W3P3-3 2b: apply succeeds");
                require(!fs::exists(src) && fs::exists(dst), "W3P3-3 2b: src moved to dst before crash");
                // Drop batch without committing to simulate crash at before_commit.
            }

            const auto report = server::filebatch::recoverAll(f.database, f.dir);
            require(!report.fatalError.has_value() && report.conflicts.empty() && report.uncommittedUndone == 1,
                    "W3P3-3 2b: recoverAll cleanly undoes proven placed move");
            require(fs::exists(src) && readFile(src) == "ours-content", "W3P3-3 2b: src restored");
            require(!fs::exists(dst), "W3P3-3 2b: our proven placed dst unlinked");
            require(journalDirClean(f), "W3P3-3 2b: journal cleaned");
            finish(f);
        }
    }

    // 3. W3P3-4(a) & (b): Unreadable/directory destination never conflated with absent;
    //    Move with non-null string expectDestHash atomically captures & verifies destination before placement.
    {
        const Fixture f = makeFixture("gw-w3p3-dest-capture", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        // 3a. Directory at destination with expectDestHash: null -> refused as FileChanged (operand=destination), NEVER absent!
        {
            const fs::path src = folder / "dir_src.txt";
            const fs::path dstDir = folder / "existing_dir";
            writeFile(src, "src-bytes");
            fs::create_directories(dstDir);

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dstDir;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-dir-1", {op}, roots, "1");
            require(std::holds_alternative<wire::WireError>(prepared), "W3P3-4(a): directory at dst refused");
            const auto& err = std::get<wire::WireError>(prepared);
            require(err.code == ErrorCode::FileChanged && err.data.value("operand", std::string()) == "destination",
                    "W3P3-4(a): directory at dst returns FileChanged with operand=destination");
        }

#if !defined(_WIN32)
        // 3a-ii. Unreadable (chmod 000) file at destination with expectDestHash: null -> refused as FileChanged, never absent!
        if (::geteuid() != 0) {
            const fs::path src = folder / "unr_src.txt";
            const fs::path dstUnr = folder / "unreadable_dst.txt";
            writeFile(src, "src-bytes");
            writeFile(dstUnr, "secret-dst");
            fs::permissions(dstUnr, fs::perms::none);

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dstUnr;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-unr-1", {op}, roots, "1");
            fs::permissions(dstUnr, fs::perms::owner_read | fs::perms::owner_write);

            require(std::holds_alternative<wire::WireError>(prepared), "W3P3-4(a): unreadable file at dst refused");
            const auto& err = std::get<wire::WireError>(prepared);
            require(err.code == ErrorCode::FileChanged && err.data.value("operand", std::string()) == "destination",
                    "W3P3-4(a): unreadable file at dst returns FileChanged with operand=destination");
        }
#endif

        // 3b. Move with non-null string expectDestHash: external replacement between prepare() and apply()
        //     is captured, rejected with FileChanged (operand=destination), and restored intact!
        {
            const fs::path src = folder / "str_mv_src.txt";
            const fs::path dst = folder / "str_mv_dst.txt";
            writeFile(src, "new-payload");
            writeFile(dst, "old-v1");
            const std::string hashOld = sha256Text("old-v1");
            const std::string hashExt = sha256Text("external-v2");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = hashOld;

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-str-1", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-4(b): prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            // External replacement lands at destination AFTER prepare() and BEFORE apply()!
            writeFile(dst, "external-v2");

            const auto applyErr = batch.apply();
            require(applyErr.has_value() && applyErr->code == ErrorCode::FileChanged,
                    "W3P3-4(b): external replacement at destination returns FileChanged");
            require(applyErr->data.value("operand", std::string()) == "destination",
                    "W3P3-4(b) & W3P3-7: FileChanged reports operand=destination");
            require(applyErr->data.value("actualHash", std::string()) == hashExt,
                    "W3P3-4(b): FileChanged reports captured external hash");
            require(fs::exists(dst) && readFile(dst) == "external-v2",
                    "W3P3-4(b): external replacement preserved intact at destination");
            require(fs::exists(src) && readFile(src) == "new-payload",
                    "W3P3-4(b): source untouched");
            require(journalDirClean(f), "W3P3-4(b): journal cleaned after clean mismatch restore");
        }

        // 3c. Move with non-null string expectDestHash matching on disk succeeds & cleans up capture file.
        {
            const fs::path src = folder / "str_ok_src.txt";
            const fs::path dst = folder / "str_ok_dst.txt";
            writeFile(src, "incoming-bytes");
            writeFile(dst, "expected-old");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = sha256Text("expected-old");

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-str-2", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P3-4(b) 3c: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P3-4(b) 3c: apply succeeds");
            require(batch.afterDurableCommit(nullptr, false), "W3P3-4(b) 3c: afterDurableCommit cleans capture & journal");
            require(!fs::exists(src), "W3P3-4(b) 3c: source moved away");
            require(fs::exists(dst) && readFile(dst) == "incoming-bytes", "W3P3-4(b) 3c: destination updated");
            for (const auto& entry : fs::directory_iterator(folder)) {
                const std::string name = wire::pathUtf8(entry.path().filename());
                require(name.rfind(".nodetool-mvdest-", 0) != 0, "W3P3-4(b) 3c: no leftover capture file: " + name);
            }
            require(journalDirClean(f), "W3P3-4(b) 3c: journal clean");
        }

        finish(f);
    }
}

// 15. W3P4-1 (Move rollback/recovery atomic dest capture), W3P4-2 (divergent capture preserved),
//     W3P4-3 (Move atomic source capture), and W3P4-4 (deterministic journaled Move staging path cleanup).
void wave3Pass5ZeroToctouHardening() {
    // 1. W3P4-1: Move rollback & recovery atomically capture live destination BEFORE checking (dev, ino) + hash.
    {
        const Fixture f = makeFixture("gw-w3p4-1-undo-capture", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        // 1a. External replacement at dst before rollbackApplied (even with identical bytes, new inode!) is preserved.
        {
            const fs::path src = folder / "p4_1a_src.txt";
            const fs::path dst = folder / "p4_1a_dst.txt";
            writeFile(src, "same-bytes");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p4-1a", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-1 1a: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P4-1 1a: apply succeeds");

            // External process replaces dst with a fresh file (new inode!) with identical bytes.
            fs::remove(dst);
            writeFile(dst, "same-bytes");

            batch.rollbackApplied();
            require(fs::exists(dst) && readFile(dst) == "same-bytes",
                    "W3P4-1 1a: externally replaced dst with new inode preserved on rollback");
            require(fs::exists(src) && readFile(src) == "same-bytes", "W3P4-1 1a: src restored");
            require(!hooks->conflictsCopy().empty(), "W3P4-1 1a: conflict recorded");
            require(!journalDirClean(f), "W3P4-1 1a: journal retained on conflict");
        }

        // 1b. Newer arrival landing right before mismatch restore during rollback is NOT overwritten.
        {
            const Fixture f2 = makeFixture("gw-w3p4-1b-race", 1);
            const fs::path folder2 = f2.folder("1");
            nodetool::FolderRoots roots2({folder2});

            const fs::path src = folder2 / "p4_1b_src.txt";
            const fs::path dst = folder2 / "p4_1b_dst.txt";
            writeFile(src, "orig-1b");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = std::nullopt;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f2.database, "__rows_write__", "doc1", "mut-p4-1b", {op}, roots2, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-1 1b: prepare succeeds");

            const fs::path jPath = f2.dir / ".nodetool-file-journal" /
                server::filebatch::databaseJournalHash(f2.database) /
                server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p4-1b") / "journal.json";
            const Json jDoc = Json::parse(readFile(jPath));
            const fs::path undoCapture = wire::pathFromUtf8(jDoc.at("ops")[0].at("destUndoCapturePath").get<std::string>());

            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P4-1 1b: apply succeeds");

            // External replacement at dst; then during mismatch restore a STILL newer arrival lands at dst.
            writeFile(dst, "external-v2");
            hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
                if (event == "before_move_undo_mismatch_restore" && p == dst) {
                    writeFile(dst, "third-arrival");
                }
            });

            batch.rollbackApplied();
            require(fs::exists(dst) && readFile(dst) == "third-arrival",
                    "W3P4-1 1b: newer arrival NOT overwritten by mismatch restore");
            require(fs::exists(undoCapture) && readFile(undoCapture) == "external-v2",
                    "W3P4-1 1b: captured external-v2 preserved in destUndoCapturePath");
            require(!journalDirClean(f2), "W3P4-1 1b: journal retained");
            finish(f2);
        }

        finish(f);
    }

    // 2. W3P4-2: Divergent captured file is NEVER unlinked when live pathname holds original hash A.
    {
        // 2a. Remove SyncFailed after capturing external edit B, while live target holds orig A -> keep B + journal!
        {
            const Fixture f = makeFixture("gw-w3p4-2a-div-rm", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path target = folder / "div_rm.txt";
            writeFile(target, "orig-A");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Remove;
            op.path = target;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("orig-A");

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setFailOp("capture_sync_dir");
            hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
                if (event == "before_remove_rollback_restore" && p == target) {
                    writeFile(target, "orig-A");
                }
            });

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p4-2a", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-2 2a: prepare succeeds");

            const fs::path jPath = f.dir / ".nodetool-file-journal" /
                server::filebatch::databaseJournalHash(f.database) /
                server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p4-2a") / "journal.json";
            const Json jDoc = Json::parse(readFile(jPath));
            const fs::path capturedPath = wire::pathFromUtf8(jDoc.at("ops")[0].at("capturedPath").get<std::string>());

            // External edit B replaces target before apply(); capture_sync_dir triggers SyncFailed before hash check!
            writeFile(target, "external-edit-B");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            const auto err = batch.apply();
            require(err.has_value() && err->code == ErrorCode::Internal, "W3P4-2 2a: SyncFailed returns Internal");
            require(fs::exists(target) && readFile(target) == "orig-A", "W3P4-2 2a: live target holds orig-A");
            require(fs::exists(capturedPath) && readFile(capturedPath) == "external-edit-B",
                    "W3P4-2 2a: divergent captured external-edit-B preserved and NOT unlinked");
            require(!hooks->conflictsCopy().empty(), "W3P4-2 2a: divergent capture conflict recorded");
            require(!journalDirClean(f), "W3P4-2 2a: journal retained while divergent capture exists");

            // Running recoverAll also preserves divergent capturedPath + retains journal!
            const auto rep = server::filebatch::recoverAll(f.database, f.dir);
            require(!rep.fatalError.has_value() && !rep.conflicts.empty(), "W3P4-2 2a: recovery reports non-fatal conflict");
            require(fs::exists(capturedPath) && readFile(capturedPath) == "external-edit-B",
                    "W3P4-2 2a: recovery preserves divergent capture");
            require(!journalDirClean(f), "W3P4-2 2a: journal still retained after recovery");
            finish(f);
        }

        // 2b. Move recovery with divergent destCapturedPath (B) while live dest holds destOrigHash (A) -> keep B + journal!
        {
            const Fixture f = makeFixture("gw-w3p4-2b-div-mv", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path src = folder / "div_mv_src.txt";
            const fs::path dst = folder / "div_mv_dst.txt";
            writeFile(src, "src-bytes");
            writeFile(dst, "dest-A");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectDestHash = true;
            op.expectDestHash = sha256Text("dest-A");

            fs::path destCapturedPath;
            {
                auto prepared = server::filebatch::PreparedBatch::prepare(
                    nullptr, f.database, "__rows_write__", "doc1", "mut-p4-2b", {op}, roots, "1");
                require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-2 2b: prepare succeeds");
                const fs::path jPath = f.dir / ".nodetool-file-journal" /
                    server::filebatch::databaseJournalHash(f.database) /
                    server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p4-2b") / "journal.json";
                const Json jDoc = Json::parse(readFile(jPath));
                destCapturedPath = wire::pathFromUtf8(jDoc.at("ops")[0].at("destCapturedPath").get<std::string>());
            }

            // Simulate crash where destCapturedPath holds external edit B while dst holds dest-A.
            writeFile(destCapturedPath, "captured-external-B");
            const auto rep = server::filebatch::recoverAll(f.database, f.dir);
            require(!rep.fatalError.has_value() && !rep.conflicts.empty(), "W3P4-2 2b: recovery reports divergent conflict");
            require(fs::exists(destCapturedPath) && readFile(destCapturedPath) == "captured-external-B",
                    "W3P4-2 2b: divergent destCapturedPath preserved and NOT unlinked");
            require(fs::exists(dst) && readFile(dst) == "dest-A", "W3P4-2 2b: dst preserved");
            require(!journalDirClean(f), "W3P4-2 2b: journal retained");
            finish(f);
        }
    }

    // 3. W3P4-3: Move atomically captures source before staging/placing; external edits to source never
    //    commit stale bytes or get deleted by a trailing unlink.
    {
        const Fixture f = makeFixture("gw-w3p4-3-mv-src", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        // 3a. External replacement of source between prepare() and apply() -> refused with FileChanged (operand=source), preserved!
        {
            const fs::path src = folder / "p4_3a_src.txt";
            const fs::path dst = folder / "p4_3a_dst.txt";
            writeFile(src, "src-v1");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("src-v1");

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p4-3a", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-3 3a: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);

            writeFile(src, "src-external-v2");
            const std::string hashV2 = sha256Text("src-external-v2");

            const auto err = batch.apply();
            require(err.has_value() && err->code == ErrorCode::FileChanged, "W3P4-3 3a: returns FileChanged");
            require(err->data.value("operand", std::string()) == "source", "W3P4-3 3a: operand=source");
            require(err->data.value("actualHash", std::string()) == hashV2, "W3P4-3 3a: actualHash is external-v2");
            require(fs::exists(src) && readFile(src) == "src-external-v2", "W3P4-3 3a: external source restored intact");
            require(!fs::exists(dst), "W3P4-3 3a: destination not created");
            require(journalDirClean(f), "W3P4-3 3a: journal clean");
        }

        // 3b. Newer file arriving at original source pathname AFTER source capture & BEFORE commit is NEVER deleted!
        {
            const fs::path src = folder / "p4_3b_src.txt";
            const fs::path dst = folder / "p4_3b_dst.txt";
            writeFile(src, "src-original");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
                if (event == "before_move_place" && p == dst) {
                    // Brand-new file created at original source pathname after capture!
                    writeFile(src, "brand-new-at-src");
                }
            });

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p4-3b", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-3 3b: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P4-3 3b: apply succeeds");
            require(batch.afterDurableCommit(nullptr, false), "W3P4-3 3b: commit cleanup succeeds");
            require(fs::exists(dst) && readFile(dst) == "src-original", "W3P4-3 3b: dst got captured src-original");
            require(fs::exists(src) && readFile(src) == "brand-new-at-src",
                    "W3P4-3 3b: later arrival at original src pathname preserved intact (NOT unlinked!)");
            require(journalDirClean(f), "W3P4-3 3b: journal clean");
        }

        finish(f);
    }

    // 4. W3P4-4: Deterministic batch-owned destStagePath recorded in journal.json BEFORE staging copy;
    //    crash with partial staged file (before placed_op_0.json exists) is cleanly swept by recoverAll().
    {
        const Fixture f = makeFixture("gw-w3p4-4-stage-clean", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p4_4_src.txt";
        const fs::path dst = folder / "p4_4_dst.txt";
        writeFile(src, "stage-src");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;
        op.checkExpectDestHash = true;
        op.expectDestHash = std::nullopt;

        fs::path destStagePath;
        fs::path jDir;
        {
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p4-4", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P4-4: prepare succeeds");
            jDir = f.dir / ".nodetool-file-journal" /
                server::filebatch::databaseJournalHash(f.database) /
                server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p4-4");
            const Json jDoc = Json::parse(readFile(jDir / "journal.json"));
            destStagePath = wire::pathFromUtf8(jDoc.at("ops")[0].at("destStagePath").get<std::string>());
            const fs::path destStageDir = wire::pathFromUtf8(jDoc.at("ops")[0].at("destStageDir").get<std::string>());
            require(!destStagePath.empty() && destStagePath.parent_path() == destStageDir &&
                        destStageDir.parent_path() == dst.parent_path(),
                    "W3P4-4 & W3P6-1: deterministic destStagePath inside private destStageDir under dst parent");
        }

        // Simulate crash mid-stage AFTER O_EXCL creation + stage_op_0.json ownership record,
        // BEFORE placed_op_0.json was written!
        writeFile(destStagePath, "partial-staged-bytes");
        const auto stageFacts = server::gapfiles::factsOf(destStagePath);
        require(stageFacts.has_value(), "W3P4-4: partial stage exists before recovery");
        writeFile(jDir / "stage_op_0.json",
                  Json{{"device", stageFacts->device},
                       {"inode", stageFacts->inode},
                       {"stagePath", wire::pathUtf8(destStagePath)},
                       {"stageDir", wire::pathUtf8(destStagePath.parent_path())}}
                      .dump());

        const auto rep = server::filebatch::recoverAll(f.database, f.dir);
        require(!rep.fatalError.has_value() && rep.conflicts.empty() && rep.uncommittedUndone == 1,
                "W3P4-4: recoverAll succeeds cleanly");
        require(!fs::exists(destStagePath) && !fs::exists(destStagePath.parent_path()),
                "W3P4-4 & W3P6-1: partial staged file and private stage dir cleaned up by recoverAll");
        require(fs::exists(src) && readFile(src) == "stage-src", "W3P4-4: src intact");
        require(!fs::exists(dst), "W3P4-4: dst absent");
        require(journalDirClean(f), "W3P4-4: journal clean");
        finish(f);
    }
}

// 16. W3P5-1..W3P5-5: stage ownership proof, open-fd post-capture mutation guard, deterministic legacy
//     undo-capture path, divergent-capture restore retains journal+backup, and absence re-verification.
void wave3Pass6OwnershipAndVerification() {
    // 1. W3P5-1: Pre-existing file at destStagePath is NEVER unlinked by undoRange or recoverAll!
    {
        const Fixture f = makeFixture("gw-w3p5-1-stage-own", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p5_1_src.txt";
        const fs::path dst = folder / "p5_1_dst.txt";
        writeFile(src, "move-src-bytes");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;
        op.checkExpectDestHash = true;
        op.expectDestHash = std::nullopt;

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-p5-1", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-1: prepare succeeds");

        const fs::path jPath = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p5-1") / "journal.json";
        const Json jDoc = Json::parse(readFile(jPath));
        const fs::path stagePath = wire::pathFromUtf8(jDoc.at("ops")[0].at("destStagePath").get<std::string>());

        // Pre-existing foreign file occupies stagePath BEFORE apply()!
        writeFile(stagePath, "foreign-do-not-delete");

        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        require(err.has_value() && err->code == ErrorCode::Internal, "W3P5-1: stage collision fails apply");
        require(fs::exists(stagePath) && readFile(stagePath) == "foreign-do-not-delete",
                "W3P5-1: undoRange preserved pre-existing foreign file at destStagePath");
        require(fs::exists(src) && readFile(src) == "move-src-bytes", "W3P5-1: source restored");
        require(!fs::exists(dst), "W3P5-1: dst absent");
        require(!journalDirClean(f), "W3P5-1: journal retained on stage collision");

        const auto rep = server::filebatch::recoverAll(f.database, f.dir);
        require(!rep.fatalError.has_value() && !rep.conflicts.empty(), "W3P5-1: recoverAll reports non-fatal conflict");
        require(fs::exists(stagePath) && readFile(stagePath) == "foreign-do-not-delete",
                "W3P5-1: recoverAll preserved unowned foreign file at destStagePath");
        require(!journalDirClean(f), "W3P5-1: journal still retained");
        finish(f);
    }

    // 2. W3P5-2: Open-fd mutation of source inode after capture hash verification.
    {
        // 2a. Mutated via open fd BEFORE staging copy -> rejected as FileChanged (operand="source").
        {
            const Fixture f = makeFixture("gw-w3p5-2a-openfd-stage", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path src = folder / "p5_2a_src.txt";
            const fs::path dst = folder / "p5_2a_dst.txt";
            writeFile(src, "orig-src");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;
            op.checkExpectHash = true;
            op.expectHash = sha256Text("orig-src");

            // Keep an open write stream to the source inode across capture!
            OpenFileWriter openEditor(src);
            require(openEditor.isOpen(), "W3P5-2a: open fd to source inode");

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
                if (event == "before_move_place" && p == dst) {
                    // Mutate captured source inode via the already-open fd AFTER capture hash verification!
                    openEditor.overwriteFromStart("fd-edited-after-cap");
                }
            });

            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p5-2a", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-2a: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            const auto err = batch.apply();
            openEditor.close();

            require(err.has_value() && err->code == ErrorCode::FileChanged, "W3P5-2a: returns FileChanged");
            require(err->data.value("operand", std::string()) == "source", "W3P5-2a: operand=source");
            require(err->data.value("actualHash", std::string()) == sha256Text("fd-edited-after-cap"),
                    "W3P5-2a: actualHash reflects exact staged bytes written from mutated inode");
            require(fs::exists(src) && readFile(src) == "fd-edited-after-cap",
                    "W3P5-2a: mutated source restored to src intact");
            require(!fs::exists(dst), "W3P5-2a: destination not created");
            finish(f);
        }

        // 2b. Mutated via open fd AFTER placement, BEFORE afterDurableCommit() -> preserved & reported!
        {
            const Fixture f = makeFixture("gw-w3p5-2b-openfd-commit", 1);
            const fs::path folder = f.folder("1");
            nodetool::FolderRoots roots({folder});

            const fs::path src = folder / "p5_2b_src.txt";
            const fs::path dst = folder / "p5_2b_dst.txt";
            writeFile(src, "orig-commit");

            server::filebatch::FileOp op;
            op.kind = server::filebatch::FileOp::Kind::Move;
            op.path = src;
            op.destination = dst;

            OpenFileWriter openEditor(src);
            require(openEditor.isOpen(), "W3P5-2b: open fd to source inode");

            auto hooks = std::make_shared<server::filebatch::Hooks>();
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p5-2b", {op}, roots, "1", {}, hooks);
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-2b: prepare succeeds");

            const fs::path jPath = f.dir / ".nodetool-file-journal" /
                server::filebatch::databaseJournalHash(f.database) /
                server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p5-2b") / "journal.json";
            const Json jDoc = Json::parse(readFile(jPath));
            const fs::path srcCapPath = wire::pathFromUtf8(jDoc.at("ops")[0].at("srcCapturedPath").get<std::string>());

            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P5-2b: apply succeeds");

            // Mutate captured source inode via open fd right before commit cleanup!
            openEditor.overwriteFromStart("post-apply-fd-write");
            openEditor.close();

            const bool cleanOk = batch.afterDurableCommit(nullptr, false);
            require(!cleanOk, "W3P5-2b: afterDurableCommit refuses to unlink divergent source capture");
            require(fs::exists(srcCapPath) && readFile(srcCapPath) == "post-apply-fd-write",
                    "W3P5-2b: divergent source capture preserved on disk");
            require(!hooks->conflictsCopy().empty(), "W3P5-2b: conflict recorded");
            require(!journalDirClean(f), "W3P5-2b: journal retained");
            finish(f);
        }
    }

    // 3. W3P5-3: Legacy journal lacking destUndoCapturePath derives & reuses one deterministic path across crashes.
    {
        const Fixture f = makeFixture("gw-w3p5-3-legacy-undo", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p5_3_src.txt";
        const fs::path dst = folder / "p5_3_dst.txt";
        writeFile(src, "legacy-src");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;

        const fs::path jDir = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p5-3");
        {
            auto prepared = server::filebatch::PreparedBatch::prepare(
                nullptr, f.database, "__rows_write__", "doc1", "mut-p5-3", {op}, roots, "1");
            require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-3: prepare succeeds");
            auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
            require(!batch.apply().has_value(), "W3P5-3: apply succeeds");
        }

        // Strip destUndoCapturePath from journal.json to simulate a legacy journal.
        Json jDoc = Json::parse(readFile(jDir / "journal.json"));
        jDoc["ops"][0].erase("destUndoCapturePath");
        writeFile(jDir / "journal.json", jDoc.dump(2));

        // Put external file at dst and block restore with a newer arrival so capture stays in deterministic undo path.
        writeFile(dst, "ext-legacy");
        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
            if (event == "before_move_undo_mismatch_restore" && p == dst) {
                writeFile(dst, "newer-blocker");
            }
        });

        const fs::path expectedDetPath = folder / (".nodetool-mvundo-" + wire::pathUtf8(jDir.filename()) + "-0.tmp");
        const auto rep1 = server::filebatch::recoverAll(f.database, f.dir, hooks);
        require(!rep1.fatalError.has_value() && !rep1.conflicts.empty(), "W3P5-3: first recovery records conflict");
        require(fs::exists(expectedDetPath) && readFile(expectedDetPath) == "ext-legacy",
                "W3P5-3: deterministic undo capture path created & holds ext-legacy");

        // Second recovery attempt must reuse the EXACT same deterministic path (no second random file!).
        const auto rep2 = server::filebatch::recoverAll(f.database, f.dir);
        require(!rep2.fatalError.has_value() && !rep2.conflicts.empty(), "W3P5-3: second recovery records conflict");
        int undoFileCount = 0;
        for (const auto& entry : fs::directory_iterator(folder)) {
            const std::string name = wire::pathUtf8(entry.path().filename());
            if (name.rfind(".nodetool-mvundo-", 0) == 0) ++undoFileCount;
        }
        require(undoFileCount == 1, "W3P5-3: exactly 1 deterministic undo capture file across repeated recoveries");
        require(fs::exists(dst) && readFile(dst) == "newer-blocker", "W3P5-3: newer arrival preserved");
        finish(f);
    }

    // 4. W3P5-4: Restoring a divergent capture (B != A) into a vacant pathname retains journal + backup of A + conflict!
    {
        const Fixture f = makeFixture("gw-w3p5-4-div-vacant", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path target = folder / "p5_4_rm.txt";
        writeFile(target, "orig-A");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Remove;
        op.path = target;
        op.checkExpectHash = true;
        op.expectHash = sha256Text("orig-A");

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setFailOp("capture_sync_dir");
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-p5-4", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-4: prepare succeeds");

        const fs::path backupOrig = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", "mut-p5-4") / "backups" / "op_0_orig";

        // Replace target with divergent B before apply(); capture_sync_dir triggers SyncFailed -> undoRange restores B into vacant target!
        writeFile(target, "divergent-B");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        require(err.has_value() && err->code == ErrorCode::Internal, "W3P5-4: SyncFailed returns Internal");
        require(fs::exists(target) && readFile(target) == "divergent-B",
                "W3P5-4: divergent B restored exclusively into vacant target");
        require(!hooks->conflictsCopy().empty(), "W3P5-4: divergence conflict reported");
        require(!journalDirClean(f), "W3P5-4: journal RETAINED when restored capture diverged from orig-A");
        require(fs::exists(backupOrig) && readFile(backupOrig) == "orig-A",
                "W3P5-4: backup of orig-A preserved in retained journal");
        finish(f);
    }

    // 5. W3P5-5: Absent-destination rollback re-verifies live destination is still absent after disposing placed capture.
    {
        const Fixture f = makeFixture("gw-w3p5-5-absent-race", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p5_5_src.txt";
        const fs::path dst = folder / "p5_5_dst.txt";
        writeFile(src, "src-5");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;
        op.checkExpectDestHash = true;
        op.expectDestHash = std::nullopt;

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-p5-5", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P5-5: prepare succeeds");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        require(!batch.apply().has_value(), "W3P5-5: apply succeeds");

        // Concurrent arrival lands at dst AFTER rollback captured & unlinked our placed file, BEFORE absence check!
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
            if (event == "before_move_undo_absent_verify" && p == dst) {
                writeFile(dst, "concurrent-after-dispose");
            }
        });

        batch.rollbackApplied();
        require(fs::exists(dst) && readFile(dst) == "concurrent-after-dispose",
                "W3P5-5: concurrent arrival at dst preserved intact");
        require(fs::exists(src) && readFile(src) == "src-5", "W3P5-5: src restored");
        require(!hooks->conflictsCopy().empty(), "W3P5-5: conflict reported when dst not absent");
        require(!journalDirClean(f), "W3P5-5: journal retained");
        finish(f);
    }
}

// 17. W3P6-1..W3P6-7: committed undo-capture ownership guard, retain stage/placed sidecars on cleanup
//     failure, stage-hash mismatch retains journal+backup via restoreIntoVacantPath, live warning log sink,
//     and 0700 private stage directory cleanup.
void wave3Pass7FinalHardening() {
    // 1. W3P6-3 & W3P6-6: Unowned file at destUndoCapturePath is NEVER unlinked at afterDurableCommit()
    //    or committed recoverAll(), and live warning callback receives the conflict!
    {
        const Fixture f = makeFixture("gw-w3p6-3-commit-undo", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p6_3_src.txt";
        const fs::path dst = folder / "p6_3_dst.txt";
        writeFile(src, "move-bytes");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;

        std::vector<std::string> warnings;
        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnWarn([&](std::string msg) { warnings.push_back(std::move(msg)); });

        const std::string mutId = "mut-p6-3";
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", mutId, {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P6-3: prepare succeeds");

        const fs::path jDir = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", mutId);
        const Json jDoc = Json::parse(readFile(jDir / "journal.json"));
        const fs::path undoCapPath = wire::pathFromUtf8(jDoc.at("ops")[0].at("destUndoCapturePath").get<std::string>());

        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        require(!batch.apply().has_value(), "W3P6-3: apply succeeds");

        // Plant an unowned foreign file at destUndoCapturePath before afterDurableCommit()!
        writeFile(undoCapPath, "unowned-undo-occupant");

        const bool commitClean = batch.afterDurableCommit(nullptr, false);
        require(!commitClean, "W3P6-3: afterDurableCommit refuses to unlink unowned destUndoCapturePath");
        require(fs::exists(undoCapPath) && readFile(undoCapPath) == "unowned-undo-occupant",
                "W3P6-3: unowned file at destUndoCapturePath preserved on commit");
        require(!journalDirClean(f), "W3P6-3: journal retained");
        require(!warnings.empty(), "W3P6-6: live warning sink received commit conflict");

        // Mark mutation committed in SQLite and verify committed recoverAll() ALSO preserves it (non-fatal)!
        sql(f.database,
            "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, "
            "stripped_json, left_file_json, created_at) VALUES "
            "('id-p6-3', '__rows_write__', 'doc1', '" + mutId + "', '2026-01-01T00:00:00.000Z', 0, '{}', NULL, '2026-01-01T00:00:00.000Z')");
        const auto rep = server::filebatch::recoverAll(f.database, f.dir);
        require(!rep.fatalError.has_value() && !rep.conflicts.empty(),
                "W3P6-3: committed recoverAll preserves unowned undo capture as non-fatal conflict");
        require(fs::exists(undoCapPath) && readFile(undoCapPath) == "unowned-undo-occupant",
                "W3P6-3: unowned file at destUndoCapturePath preserved on committed recovery");
        require(!journalDirClean(f), "W3P6-3: journal still retained after committed recovery");
        finish(f);
    }

    // 2. W3P6-4: Do NOT remove stage_op_0.json or placed_op_0.json when stage cleanup fails;
    //    subsequent recoverAll() uses the retained ownership sidecar to clean up cleanly!
    {
        const Fixture f = makeFixture("gw-w3p6-4-keep-sidecar", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p6_4_src.txt";
        const fs::path dst = folder / "p6_4_dst.txt";
        writeFile(src, "src-p6-4");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;
        op.checkExpectDestHash = true;
        op.expectDestHash = std::nullopt;

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        const std::string mutId = "mut-p6-4";
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", mutId, {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P6-4: prepare succeeds");

        const fs::path jDir = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", mutId);
        const Json jDoc = Json::parse(readFile(jDir / "journal.json"));
        const fs::path stagePath = wire::pathFromUtf8(jDoc.at("ops")[0].at("destStagePath").get<std::string>());
        const fs::path stageDir = wire::pathFromUtf8(jDoc.at("ops")[0].at("destStageDir").get<std::string>());

        // After staging & before placement, plant concurrent arrival at dst AND arm stage_cleanup_fail!
        hooks->setOnApplyStep([&](std::string_view event, const fs::path&) {
            if (event == "after_move_stage_before_placed_record") {
                writeFile(dst, "concurrent-p6-4");
                hooks->setFailOp("stage_cleanup_fail");
            }
        });

        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        require(err.has_value() && err->code == ErrorCode::FileChanged, "W3P6-4: returns FileChanged on concurrent dst");
        require(fs::exists(stagePath), "W3P6-4: stage file still on disk after stage_cleanup_fail");
        require(fs::exists(jDir / "stage_op_0.json") && fs::exists(jDir / "placed_op_0.json"),
                "W3P6-4: stage_op_0.json and placed_op_0.json RETAINED when stage cleanup failed");
        require(!journalDirClean(f), "W3P6-4: journal retained");

        // Now remove the concurrent dst arrival and verify recoverAll() uses retained stage_op_0.json to clean up!
        fs::remove(dst);
        const auto rep = server::filebatch::recoverAll(f.database, f.dir);
        require(!rep.fatalError.has_value() && rep.conflicts.empty() && rep.uncommittedUndone == 1,
                "W3P6-4: recoverAll cleans up staged file using retained stage_op_0.json");
        require(!fs::exists(stagePath) && !fs::exists(stageDir), "W3P6-4: stage file and 0700 stage dir removed");
        require(fs::exists(src) && readFile(src) == "src-p6-4", "W3P6-4: src intact");
        require(journalDirClean(f), "W3P6-4: journal clean");
        finish(f);
    }

    // 3. W3P6-5: Stage-hash mismatch rollback uses restoreIntoVacantPath -> retains journal + backup of orig!
    {
        const Fixture f = makeFixture("gw-w3p6-5-mismatch-keep", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p6_5_src.txt";
        const fs::path dst = folder / "p6_5_dst.txt";
        writeFile(src, "orig-src-p6-5");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;
        op.checkExpectHash = true;
        op.expectHash = sha256Text("orig-src-p6-5");

        OpenFileWriter openEditor(src);
        require(openEditor.isOpen(), "W3P6-5: open fd to src");

        std::vector<std::string> warnings;
        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnWarn([&](std::string msg) { warnings.push_back(std::move(msg)); });
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
            if (event == "before_move_place" && p == dst) {
                openEditor.overwriteFromStart("divergent-fd-p6-5");
            }
        });

        const std::string mutId = "mut-p6-5";
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", mutId, {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P6-5: prepare succeeds");

        const fs::path backupOrig = f.dir / ".nodetool-file-journal" /
            server::filebatch::databaseJournalHash(f.database) /
            server::filebatch::journalDirName("__rows_write__", "doc1", mutId) / "backups" / "op_0_orig";

        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        openEditor.close();

        require(err.has_value() && err->code == ErrorCode::FileChanged &&
                    err->data.value("operand", std::string()) == "source",
                "W3P6-5: stage-hash mismatch returns FileChanged (operand=source)");
        require(fs::exists(src) && readFile(src) == "divergent-fd-p6-5",
                "W3P6-5: divergent bytes restored into vacant src");
        require(!journalDirClean(f), "W3P6-5: journal RETAINED on divergent restore");
        require(fs::exists(backupOrig) && readFile(backupOrig) == "orig-src-p6-5",
                "W3P6-5: original backup preserved in retained journal");
        require(!warnings.empty(), "W3P6-5 & W3P6-6: live warning emitted");
        finish(f);
    }

    // 4. W3P6-1: Private 0700 stage directory permissions verified on POSIX and cleaned up after commit.
    {
        const Fixture f = makeFixture("gw-w3p6-1-priv-dir", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});

        const fs::path src = folder / "p6_1_src.txt";
        const fs::path dst = folder / "p6_1_dst.txt";
        writeFile(src, "priv-stage-bytes");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Move;
        op.path = src;
        op.destination = dst;

        bool sawPrivateDir = false;
        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& stagePath) {
            if (event == "after_move_stage_before_placed_record") {
                const fs::path stageDir = stagePath.parent_path();
                const auto perms = fs::status(stageDir).permissions();
#if !defined(_WIN32)
                require((perms & (fs::perms::group_all | fs::perms::others_all)) == fs::perms::none,
                        "W3P6-1: private stage directory has 0700 permissions (no group/other access)");
#else
                (void)perms;
#endif
                sawPrivateDir = true;
            }
        });

        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-p6-1", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "W3P6-1: prepare succeeds");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        require(!batch.apply().has_value(), "W3P6-1: apply succeeds");
        require(sawPrivateDir, "W3P6-1: verified 0700 stage directory during apply");
        require(batch.afterDurableCommit(nullptr, false), "W3P6-1: afterDurableCommit succeeds");
        for (const auto& entry : fs::directory_iterator(folder)) {
            const std::string name = wire::pathUtf8(entry.path().filename());
            require(name.rfind(".nodetool-batch-", 0) != 0, "W3P6-1: no leftover private stage dir: " + name);
        }
        finish(f);
    }

    // T13-10: workflow trigger sync failures in rows.write (both put and patch) MUST propagate
    // an error and roll back the entire batch instead of silently committing unsynced workflows.
    {
        const Fixture f = makeFixture("gw-t13-10-trigger-sync", 1);
        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);

        const Json triggerGraph = Json{
            {"nodes", Json::array({{{"id", "trig-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
            {"edges", Json::array()},
        };
        const Json updatedTriggerGraph = Json{
            {"nodes", Json::array({{{"id", "trig-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"label", "v2"}}}}})},
            {"edges", Json::array()},
        };

        // (a) Abort on INSERT into trigger_registrations -> rows.write put + companion setting must roll back atomically.
        sql(f.database,
            "CREATE TRIGGER test_abort_trigger_ins BEFORE INSERT ON trigger_registrations "
            "BEGIN SELECT RAISE(ABORT, 'sync-ins-boom'); END");
        const std::string wf1 = hex32();
        const std::string now = "2026-01-01T00:00:00.000Z";
        const auto putFail = askBody(
            raw, "rows.write",
            {{"ops",
              {{{"put", "setting"},
                {"values",
                 {{"id", hex32()},
                  {"key", "T13_10_ROLLBACK"},
                  {"value", "must-not-commit"},
                  {"created_at", now},
                  {"updated_at", now}}}},
               {{"put", "workflow"},
                {"values",
                 {{"id", wf1}, {"name", "MustRollback"}, {"graph", triggerGraph}, {"created_at", now}, {"updated_at", now}}}}}}});
        require(refusedWith(putFail, ErrorCode::Internal),
                "T13-10: put with failing trigger sync refused with Internal: " + why(putFail));
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_workflows WHERE id = '" + wf1 + "'") == "0",
                "T13-10: workflow row rolled back on trigger sync failure");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_settings WHERE key = 'T13_10_ROLLBACK'") == "0",
                "T13-10: companion op in same batch rolled back on trigger sync failure");

        // (b) Drop INSERT abort trigger -> workflow put succeeds and creates trigger registration.
        sql(f.database, "DROP TRIGGER test_abort_trigger_ins");
        const auto putOk = askBody(
            raw, "rows.write",
            {{"ops",
              {{{"put", "workflow"},
                {"values",
                 {{"id", wf1}, {"name", "CommittedWF"}, {"graph", triggerGraph}, {"created_at", now}, {"updated_at", now}}}}}}});
        require(putOk.ok(), "T13-10: workflow put succeeds once trigger_registrations is writable: " + why(putOk));
        require(sqlText(f.database, "SELECT count(*) FROM trigger_registrations WHERE workflow_id = '" + wf1 + "'") == "1",
                "T13-10: trigger registration synced on put");
        const std::string wfRev = sqlText(f.database, "SELECT updated_at FROM nodetool_workflows WHERE id = '" + wf1 + "'");

        // (c) Abort on UPDATE to trigger_registrations -> rows.write patch must fail and roll back workflow changes.
        sql(f.database,
            "CREATE TRIGGER test_abort_trigger_upd BEFORE UPDATE ON trigger_registrations "
            "BEGIN SELECT RAISE(ABORT, 'sync-upd-boom'); END");
        const auto patchFail = askBody(
            raw, "rows.write",
            {{"ops",
              {{{"patch", "workflow"},
                {"id", wf1},
                {"expect", {{"updated_at", wfRev}}},
                {"set", {{"name", "MustNotUpdate"}, {"graph", updatedTriggerGraph}}}}}}});
        require(refusedWith(patchFail, ErrorCode::Internal),
                "T13-10: patch with failing trigger sync refused with Internal: " + why(patchFail));
        require(sqlText(f.database, "SELECT name FROM nodetool_workflows WHERE id = '" + wf1 + "'") == "CommittedWF",
                "T13-10: workflow row unchanged after patch trigger sync failure");
        sql(f.database, "DROP TRIGGER test_abort_trigger_upd");

        close(keeper);
        finish(f);
    }
}

// 18. SQL-6 (non-JSON std::exception handling + rollback) and SQL-7 (replaceRefs ownership & docType checks).
void sqlHardeningGenericWriteRegressions() {
    // SQL-7: replaceRefs validates docType and verifies ctx.userId ownership before modifying refs.
    {
        const Fixture f = makeFixture("gw-sql7-replace-refs", 2);
        auto keeper = connect(f.database);
        Raw user1 = Raw::open(f.database, "1");

        const std::string otherDocId = hex32();
        const std::string ownedSketchId = hex32();
        const std::string now = "2026-12-12T00:00:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at) VALUES "
                        "('" + otherDocId + "', '2', 'personal:2', 'Other User Script', '{\"version\":1,\"scenes\":[]}', '" + now + "', '" + now + "')");
        sql(f.database, "INSERT INTO nodetool_document_refs (id, document_type, document_id, scope, version_id, file) VALUES "
                        "('u2_ref', 'script', '" + otherDocId + "', 'viewer', 'current:orig', 'u2_asset')");
        sql(f.database, "INSERT INTO nodetool_document_ref_sets (id, document_type, document_id, version_id, content_hash, written_at) VALUES "
                        "('u2_set', 'script', '" + otherDocId + "', 'current:orig', 'orig_hash', '" + now + "')");
        sql(f.database, "INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, revision, created_at, updated_at) VALUES "
                        "('" + ownedSketchId + "', '1', 'personal:1', 'Owned Sketch', 512, 512, '#ffffff', '{\"layers\":[]}', 0, '" + now + "', '" + now + "')");

        const auto badType = askBody(user1, "rows.write",
                                     {{"ops",
                                       {{{"replaceRefs", "not_a_document"},
                                         {"documentId", otherDocId},
                                         {"versionId", "current:bad"},
                                         {"contentHash", "h"},
                                         {"writtenAt", now},
                                         {"refs", {"a1"}}}}}});
        require(refusedWith(badType, ErrorCode::Validation),
                "SQL-7: unknown replaceRefs docType rejected with Validation: " + why(badType));

        const auto missingDoc = askBody(user1, "rows.write",
                                        {{"ops",
                                          {{{"replaceRefs", "script"},
                                            {"documentId", hex32()},
                                            {"versionId", "current:miss"},
                                            {"contentHash", "h"},
                                            {"writtenAt", now},
                                            {"refs", {"a1"}}}}}});
        require(refusedWith(missingDoc, ErrorCode::NotFound),
                "SQL-7: non-existent documentId rejected with NotFound: " + why(missingDoc));

        const auto foreignDoc = askBody(user1, "rows.write",
                                        {{"ops",
                                          {{{"replaceRefs", "script"},
                                            {"documentId", otherDocId},
                                            {"versionId", "current:hijack"},
                                            {"contentHash", "hijack_hash"},
                                            {"writtenAt", now},
                                            {"refs", {"evil_asset"}}}}}});
        require(refusedWith(foreignDoc, ErrorCode::NotFound),
                "SQL-7: document owned by another user rejected with NotFound: " + why(foreignDoc));
        require(sqlText(f.database, "SELECT file FROM nodetool_document_refs WHERE id = 'u2_ref'") == "u2_asset",
                "SQL-7: foreign user's document_refs row untouched");
        require(sqlText(f.database, "SELECT content_hash FROM nodetool_document_ref_sets WHERE id = 'u2_set'") == "orig_hash",
                "SQL-7: foreign user's document_ref_sets row untouched");

        const auto ownedSketch = askBody(user1, "rows.write",
                                         {{"ops",
                                           {{{"replaceRefs", "sketch"},
                                             {"documentId", ownedSketchId},
                                             {"versionId", "current:sk1"},
                                             {"contentHash", "sk_hash"},
                                             {"writtenAt", now},
                                             {"refs", {"sk_asset"}}}}}});
        require(ownedSketch.ok(), "SQL-7: owned sketch alias succeeds: " + why(ownedSketch));
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = 'sketch' AND document_id = '" +
                                        ownedSketchId + "'") == "2",
                "SQL-7: owned sketch refs written");

        close(keeper);
        finish(f);
    }

    // SQL-6: non-JSON std::exception inside genericwrite::run is caught, rolls back SQLite tx, and returns Internal.
    {
        const Fixture f = makeFixture("gw-sql6-exception", 1);
        auto registry = okValue(server::DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_DESCRIPTORS_JSON),
                                "SQL-6: load descriptors.json");
        std::string openErr;
        auto db = server::store::openDb(f.database, false, &openErr);
        require(db != nullptr, "SQL-6: open db: " + openErr);

        const fs::path folder = f.folder("1");
        FolderRoots roots;
        (void)roots.replace({folder});

        server::filebatch::StagedRegistry throwingRegistry;
        throwingRegistry.lookup = [](std::string_view) -> std::optional<server::filebatch::StagedRef> {
            throw std::runtime_error("injected non-json std::exception");
        };

        const std::string scriptId = hex32();
        const std::string now = "2026-12-12T00:00:00.000Z";
        const Json body = {
            {"ops",
             {{{"put", "script"},
               {"values",
                {{"id", scriptId},
                 {"project_id", "personal:1"},
                 {"name", "MustRollbackOnStdException"},
                 {"document", Json{{"version", 1}, {"scenes", Json::array()}}.dump()},
                 {"created_at", now},
                 {"updated_at", now}}}}}},
            {"files",
             {{{"publish", (folder / "boom.txt").string()},
               {"staged", hex32()}}}},
        };

        server::genericwrite::Request req;
        req.userId = "1";
        req.defaultWriterId = hex32();
        req.input = body.dump();

        const server::RowWriteOutcome outcome =
            server::genericwrite::run(db.get(), f.database, registry, roots, req, std::move(throwingRegistry));
        require(outcome.error.has_value() && outcome.error->code == ErrorCode::Internal &&
                    outcome.error->message.find("injected non-json std::exception") != std::string::npos,
                "SQL-6: non-JSON std::exception converted to Internal error instead of escaping");
        require(sqlite3_get_autocommit(db.get()) != 0, "SQL-6: SQLite autocommit restored after std::exception");
        db.reset();
        require(sqlText(f.database, "SELECT COUNT(*) FROM scripts WHERE id = '" + scriptId + "'") == "0",
                "SQL-6: uncommitted SQL put rolled back when non-JSON std::exception fired");
        finish(f);
    }
}

// FS-13: Publish atomically captures/verifies expected target during apply and
// verifies placed (device, inode) + hash during rollback without clobbering concurrent edits.
void fs13PublishAtomicityAndRollback() {
    // 1. Concurrent edit between prepare() and apply() on Publish with expectHash returns
    //    FileChanged and preserves the concurrent edit without overwriting it.
    {
        const Fixture f = makeFixture("gw-fs13-pub-apply-race", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});
        const fs::path target = folder / "fs13_target.txt";
        const fs::path staged = folder / "fs13_staged.txt";
        writeFile(target, "v1-original");
        writeFile(staged, "v2-staged");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Publish;
        op.path = target;
        op.staged = wire::pathUtf8(staged);
        op.checkExpectHash = true;
        op.expectHash = sha256Text("v1-original");

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
            if (event == "before_publish_capture" && p == target) {
                writeFile(target, "concurrent-external-edit");
            }
        });

        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-fs13-1", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "FS-13(1): prepare succeeds");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        require(err.has_value() && err->code == ErrorCode::FileChanged,
                "FS-13(1): concurrent edit before publish capture returns FileChanged");
        require(readFile(target) == "concurrent-external-edit",
                "FS-13(1): concurrent edit preserved instead of overwritten");
        require(journalDirClean(f), "FS-13(1): journal cleaned after clean conflict restore");
        finish(f);
    }

    // 2. Concurrent arrival before placement on Publish with expectHash=null returns
    //    FileChanged and preserves the newly arrived file.
    {
        const Fixture f = makeFixture("gw-fs13-pub-absent-race", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});
        const fs::path target = folder / "fs13_new.txt";
        const fs::path staged = folder / "fs13_new_staged.txt";
        writeFile(staged, "v2-new");

        server::filebatch::FileOp op;
        op.kind = server::filebatch::FileOp::Kind::Publish;
        op.path = target;
        op.staged = wire::pathUtf8(staged);
        op.checkExpectHash = true;
        op.expectHash = std::nullopt;

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        hooks->setOnApplyStep([&](std::string_view event, const fs::path& p) {
            if (event == "before_publish_place" && p == target) {
                writeFile(target, "concurrent-arrival");
            }
        });

        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-fs13-2", {op}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "FS-13(2): prepare succeeds");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        const auto err = batch.apply();
        require(err.has_value() && err->code == ErrorCode::FileChanged,
                "FS-13(2): concurrent arrival on expectHash=null returns FileChanged");
        require(readFile(target) == "concurrent-arrival",
                "FS-13(2): concurrent arrival preserved instead of clobbered");
        require(journalDirClean(f), "FS-13(2): journal cleaned after exclusive placement refusal");
        finish(f);
    }

    // 3. Rollback (undoRange) preserves external edits made after apply() for both
    //    pre-existing and newly created Publish targets, and retains the journal.
    {
        const Fixture f = makeFixture("gw-fs13-pub-rollback-preserve", 1);
        const fs::path folder = f.folder("1");
        nodetool::FolderRoots roots({folder});
        const fs::path existingTarget = folder / "fs13_existing.txt";
        const fs::path newTarget = folder / "fs13_created.txt";
        const fs::path stagedA = folder / "fs13_staged_a.txt";
        const fs::path stagedB = folder / "fs13_staged_b.txt";
        writeFile(existingTarget, "orig-existing");
        writeFile(stagedA, "pub-existing");
        writeFile(stagedB, "pub-new");

        server::filebatch::FileOp opA;
        opA.kind = server::filebatch::FileOp::Kind::Publish;
        opA.path = existingTarget;
        opA.staged = wire::pathUtf8(stagedA);
        opA.checkExpectHash = true;
        opA.expectHash = sha256Text("orig-existing");

        server::filebatch::FileOp opB;
        opB.kind = server::filebatch::FileOp::Kind::Publish;
        opB.path = newTarget;
        opB.staged = wire::pathUtf8(stagedB);
        opB.checkExpectHash = true;
        opB.expectHash = std::nullopt;

        auto hooks = std::make_shared<server::filebatch::Hooks>();
        auto prepared = server::filebatch::PreparedBatch::prepare(
            nullptr, f.database, "__rows_write__", "doc1", "mut-fs13-3", {opA, opB}, roots, "1", {}, hooks);
        require(std::holds_alternative<server::filebatch::PreparedBatch>(prepared), "FS-13(3): prepare succeeds");
        auto& batch = std::get<server::filebatch::PreparedBatch>(prepared);
        require(!batch.apply().has_value(), "FS-13(3): apply succeeds");
        require(readFile(existingTarget) == "pub-existing" && readFile(newTarget) == "pub-new",
                "FS-13(3): both targets published");

        // External writer modifies both published targets before rollbackApplied() runs.
        writeFile(existingTarget, "user-edit-on-existing");
        writeFile(newTarget, "user-edit-on-new");

        batch.rollbackApplied();
        require(readFile(existingTarget) == "user-edit-on-existing",
                "FS-13(3): rollback preserved external edit on pre-existing target");
        require(fs::exists(newTarget) && readFile(newTarget) == "user-edit-on-new",
                "FS-13(3): rollback preserved external edit on newly created target instead of unlinking");
        require(!hooks->conflictsCopy().empty(), "FS-13(3): rollback recorded external-edit conflicts");
        require(!journalDirClean(f), "FS-13(3): journal retained when rollback encountered external edits");
        finish(f);
    }
}

} // namespace

int main(int argc, char** argv) {
    return runTests(argc, argv, {
        {"atomicityAndMutationReplay", atomicityAndMutationReplay},
        {"keepPreviousSchemaVersionAndCascades", keepPreviousSchemaVersionAndCascades},
        {"generationLeaseTakeoverAndSeparateSubscribers", generationLeaseTakeoverAndSeparateSubscribers},
        {"combinedFileBatchAndFileChanged", combinedFileBatchAndFileChanged},
        {"crashRecoveryAndDurabilitySyncOrder", crashRecoveryAndDurabilitySyncOrder},
        {"sqlFileBatchAndTxCommitCrashRecovery", sqlFileBatchAndTxCommitCrashRecovery},
        {"fileBatchSecurityLocksRecoveryAndEvents", fileBatchSecurityLocksRecoveryAndEvents},
        {"pass2HardeningAndReplaceRefs", pass2HardeningAndReplaceRefs},
        {"pass3HardeningAndCapabilities", pass3HardeningAndCapabilities},
        {"pass4SurgicalEdgeCases", pass4SurgicalEdgeCases},
        {"pass5FinalEdgeCases", pass5FinalEdgeCases},
        {"pass6FinalPolish", pass6FinalPolish},
        {"wave3Pass3RemoveAndMoveAtomicity", wave3Pass3RemoveAndMoveAtomicity},
        {"wave3Pass4FileBatchHardening", wave3Pass4FileBatchHardening},
        {"wave3Pass5ZeroToctouHardening", wave3Pass5ZeroToctouHardening},
        {"wave3Pass6OwnershipAndVerification", wave3Pass6OwnershipAndVerification},
        {"wave3Pass7FinalHardening", wave3Pass7FinalHardening},
        {"sqlHardeningGenericWriteRegressions", sqlHardeningGenericWriteRegressions},
        {"fs13PublishAtomicityAndRollback", fs13PublishAtomicityAndRollback},
    });
}
