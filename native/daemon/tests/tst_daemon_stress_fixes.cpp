// tst_daemon_stress_fixes: regression tests for all 10 nodetool-daemon stress
// findings (D-LOCK-1..5, D-PERF-1..5) and Astra R2 daemon fixes
// (ASTRA-R2-SVC-1, 4, 13, 17, 18, 19).
#include "daemon_test.h"

#include "descriptor_registry.h"
#include "file_batch.h"
#include "generic_write.h"
#include "generic_write_store.h"
#include "read_store.h"
#include "row_generic.h"
#include "scheduler.h"
#include "secrets_service.h"
#include "secrets_store.h"
#include "start.h"

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <fstream>
#include <future>
#include <mutex>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

using namespace dt;
using wire::ErrorCode;

namespace {

wire::Response ask(Raw& raw, const std::string& method, Json params = Json::object(), std::string* payload = nullptr) {
    return raw.response(raw.request(method, std::move(params)), nullptr, payload);
}

std::vector<std::byte> rawPrefix(std::uint32_t frameLen, std::uint32_t headerLen, std::uint8_t type = 3) {
    std::vector<std::byte> out(12, std::byte{0});
    for (unsigned i = 0; i < 4; ++i) out[i] = static_cast<std::byte>((frameLen >> (8U * i)) & 0xFFU);
    out[4] = static_cast<std::byte>(type);
    for (unsigned i = 0; i < 4; ++i) out[8 + i] = static_cast<std::byte>((headerLen >> (8U * i)) & 0xFFU);
    return out;
}

// D-LOCK-1: one stalled reader above globalSmallBytes (while !m_globalHold) must
// NOT throttle healthy clients' pipelined reads or block a healthy client's write
// behind an in-flight read on the same connection.
void dLock1NoCrossClientHolThrottle() {
    const Fixture f = makeFixture("sf-dlock1", 2);
    auto keeper = connect(f.database, "1", {"--stall-timeout-ms", "60000"});
    const std::size_t big = 1U << 20U;
    (void)okValue(save(*keeper, f.timeline("1", 0), f.updatedAt("1", 0), "big", {}, Priority::Default, big), "big save");

    // Park 1 stalled reader holding > 2 MiB (> globalSmallBytes = 1 MiB, << globalCapBytes = 512 MiB).
    Raw stalled = Raw::open(f.database);
    for (int i = 0; i < 4; ++i) {
        (void)stalled.request("documents.load", {{"kind", "timeline"}, {"id", f.timeline("1", 0)}});
    }
    require(waitFor([&] { return status(*keeper).at("queuedBytes").get<std::uint64_t>() > (2ULL << 20U); }),
            "stalled reader holds > 2 MiB queued");

    // On a healthy connection, start a slow recursive CTE read and immediately issue a fast write.
    // The write must NOT wait behind the slow read while this connection's own queuedBytes == 0.
    Raw healthy = Raw::open(f.database);
    const auto slowReadId = healthy.request(
        "sql.query",
        {{"sql", "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT sum(x) FROM c"}});
    std::this_thread::sleep_for(milliseconds(20));
    const std::string now = "2026-12-25T12:00:00.000Z";
    const std::string writeBody =
        Json{{"ops", {{{"put", "setting"},
                       {"values",
                        {{"id", hex32()}, {"key", "dlock1.fast"}, {"value", "v"}, {"created_at", now}, {"updated_at", now}}}}}}}
            .dump();
    const auto writeId = healthy.request("rows.write", Json::object(), writeBody);

    std::vector<std::uint64_t> arrivalOrder;
    while (arrivalOrder.size() < 2) {
        const wire::Frame frame = need(healthy.read(milliseconds(30000)), "healthy read/write response");
        if (frame.type != wire::FrameType::Response) continue;
        const auto resp = okValue(wire::parseResponse(frame.header), "parse response");
        require(resp.ok(), "healthy op succeeded");
        arrivalOrder.push_back(resp.id);
    }
    require(arrivalOrder.front() == writeId,
            "D-LOCK-1: fast write on healthy connection must finish before slow in-flight read even with stalled peer");
    require(arrivalOrder.back() == slowReadId, "slow read finished second");

    stalled.closeNow();
    close(keeper);
    finish(f);
}

// D-PERF-1 + ASTRA-R2-SVC-17: partial inbound frames are accounted in inboundBufferedBytes,
// reaped after stallTimeout, and rejected with Goodbye{TooLarge} when exceeding
// globalInboundCapBytes (tested with a 60 s stall timeout so stall reaping cannot satisfy it).
void dPerf1InboundCapAndStallReap() {
    // 1. Stalled 12-byte prefix claiming a 32 MiB frame is visible in inboundBufferedBytes and reaped after stallTimeout.
    {
        const Fixture f = makeFixture("sf-dperf1-stall", 0);
        auto keeper = connect(f.database, "1", {"--stall-timeout-ms", "400", "--global-inbound-cap-bytes", "1048576"});
        Raw partial = Raw::open(f.database);
        require(transport::writeAll(partial.fd(), rawPrefix(32U * 1024U * 1024U, 64)).has_value(), "send 12b prefix");
        require(waitFor([&] {
                    const Json st = status(*keeper);
                    return st.at("inboundBufferedBytes").get<std::uint64_t>() == 12;
                }),
                "daemon.status exposes inboundBufferedBytes == 12");
        require(waitFor([&] {
                    const Json st = status(*keeper);
                    return st.at("connections").size() == 1 && st.at("inboundBufferedBytes").get<std::uint64_t>() == 0;
                }, milliseconds(5000)),
                "D-PERF-1: stalled partial inbound frame reaped after stallTimeout");
        partial.closeNow();
        close(keeper);
        finish(f);
    }

    // 2. Global inbound cap (1 MiB) with 60 s stall timeout (ASTRA-R2-SVC-17): stall reaping
    // cannot fire within the 2 s assertion window, so only cap enforcement can send TooLarge.
    {
        const Fixture f = makeFixture("sf-dperf1-cap", 0);
        auto keeper = connect(f.database, "1", {"--stall-timeout-ms", "60000", "--global-inbound-cap-bytes", "1048576"});

        const std::string hdrText = Json{{"id", 1}, {"method", "rows.write"}, {"priority", 1}, {"params", Json::object()}}.dump();
        const std::uint32_t frameLen = static_cast<std::uint32_t>(8 + hdrText.size() + (2U << 20U));
        std::vector<std::byte> chunk = rawPrefix(frameLen, static_cast<std::uint32_t>(hdrText.size()));
        for (const char c : hdrText) chunk.push_back(static_cast<std::byte>(c));
        constexpr std::size_t kChunkBytes = std::size_t{600} * 1024U;
        chunk.resize(chunk.size() + kChunkBytes, std::byte{'Z'});

        Raw first = Raw::open(f.database);
        Raw second = Raw::open(f.database);
        require(transport::writeAll(first.fd(), chunk).has_value(), "first partial 600 KiB");
        require(waitFor([&] { return status(*keeper).at("inboundBufferedBytes").get<std::uint64_t>() >= kChunkBytes; }),
                "first partial accounted in inboundBufferedBytes");

        // Second 600 KiB pushes global inbound buffered bytes over 1 MiB -> Goodbye { too_large } promptly.
        const auto started = Clock::now();
        (void)transport::writeAll(second.fd(), chunk);
        bool sawTooLarge = false;
        while (auto frame = second.read(milliseconds(2000))) {
            if (frame->type == wire::FrameType::Goodbye) {
                const auto bye = okValue(wire::parseGoodbye(frame->header), "parse goodbye");
                sawTooLarge = bye.error.has_value() && bye.error->code == ErrorCode::TooLarge;
                break;
            }
        }
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
        require(sawTooLarge,
                "D-PERF-1 / ASTRA-R2-SVC-17: exceeding globalInboundCapBytes must return Goodbye{TooLarge}");
        require(elapsedMs < 3000, "cap rejection was prompt, took " + std::to_string(elapsedMs) + " ms");

        // Verify the first partial connection is STILL open and accounted for (not stall-reaped!).
        const Json stAfter = status(*keeper);
        require(stAfter.at("inboundBufferedBytes").get<std::uint64_t>() >= kChunkBytes,
                "first partial connection remains accounted in inboundBufferedBytes");
        require(stAfter.at("connections").size() == 2,
                "keeper and first partial connection remain alive while offending second was closed");

        second.closeNow();
        first.closeNow();
        require(waitFor([&] { return status(*keeper).at("inboundBufferedBytes").get<std::uint64_t>() == 0; }),
                "inboundBufferedBytes returns to 0 after close");
        close(keeper);
        finish(f);
    }
}

// D-PERF-2 + ASTRA-R2-SVC-13: document_mutations prunes on the first successful mutation
// per user in a new store and every 64 writes thereafter, stays bounded across repeated
// store reopenings, and preserves pending file-batch journal exclusions.
void dPerf2MutationPruneThrottledAndInTx() {
    const Fixture f = makeFixture("sf-dperf2", 0);
    const auto registry = okValue(server::DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_DESCRIPTORS_JSON), "load descriptors");
    std::string dbErr;
    server::store::Db db = server::store::openDb(f.database, false, &dbErr);
    require(db != nullptr, "open db: " + dbErr);
    (void)server::savesql::exec(db.get(), "PRAGMA synchronous = OFF");

    server::genericwrite::PruneState pruneState;
    const FolderRoots roots;
    std::string lastMut;
    std::string lastPayload;
    std::string lastBody;
    for (int i = 0; i < 325; ++i) {
        const std::string mut = hex32();
        const std::string now = "2026-12-25T12:00:00.000Z";
        const std::string body =
            Json{{"mutationId", mut},
                 {"ops", {{{"put", "setting"},
                           {"values", {{"id", hex32()}, {"key", "p2." + std::to_string(i)}, {"value", "v"},
                                       {"created_at", now}, {"updated_at", now}}}}}}}
                .dump();
        const auto out = server::genericwrite::run(
            db.get(), f.database, registry, roots,
            server::genericwrite::Request{"1", hex32(), body, wire::Limits{}.maxPayloadBytes, nullptr},
            {}, nullptr, &pruneState);
        require(!out.error.has_value(), "write " + std::to_string(i) + " ok");
        if (i == 324) {
            lastMut = mut;
            lastPayload = out.payload;
            lastBody = body;
        }
    }
    require(pruneState.writesByUser.at("1") == 325, "prune counter incremented on committed mutation writes");
    // Prunes on priorWrites = 0, 64, 128, 192, 256, 320 (write #321 -> 256 rows), plus 4 writes (#322..#325) => 260 rows.
    const int count = std::stoi(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__rows_write__'"));
    require(count == 260, "D-PERF-2: throttled in-tx prune kept 256 + 4 = 260 rows, got " + std::to_string(count));

    // Verify exact idempotent replay semantics on lastMut.
    const auto replay = server::genericwrite::run(
        db.get(), f.database, registry, roots,
        server::genericwrite::Request{"1", hex32(), lastBody, wire::Limits{}.maxPayloadBytes, nullptr},
        {}, nullptr, &pruneState);
    require(!replay.error.has_value() && replay.replayed && replay.payload == lastPayload,
            "D-PERF-2: mutation replay returns exact payload");
    require(pruneState.writesByUser.at("1") == 325, "replay does not increment prune counter");
    db.reset();

    // ASTRA-R2-SVC-13: Repeated store reopenings with 50 writes/session (< 64) must NOT grow
    // document_mutations unboundedly, AND must preserve pending file-batch journal exclusions.
    {
        const Fixture f2 = makeFixture("sf-svc13-reopen", 0);
        const auto regPtr = std::make_shared<const server::DescriptorRegistry>(registry);
        const auto rootsPtr = std::make_shared<FolderRoots>();

        std::string pinnedMutId;
        int writeIdx = 0;
        for (int session = 0; session < 10; ++session) {
            auto store = okValue(server::GenericWriteStore::open(f2.database, regPtr, rootsPtr), "GenericWriteStore::open");
            for (int w = 0; w < 50; ++w) {
                const std::string mut = hex32();
                if (session == 0 && w == 0) {
                    pinnedMutId = mut;
                }
                const std::string now = "2026-12-25T12:00:00.000Z";
                const std::string body =
                    Json{{"mutationId", mut},
                         {"ops", {{{"put", "setting"},
                                   {"values", {{"id", hex32()}, {"key", "reopen." + std::to_string(writeIdx++)}, {"value", "v"},
                                               {"created_at", now}, {"updated_at", now}}}}}}}
                        .dump();
                std::promise<server::RowWriteOutcome> doneP;
                store->submit(
                    server::RowWriteRequest{"rows.write", "1", body, wire::Limits{}.maxPayloadBytes, hex32(), nullptr},
                    [&doneP](server::RowWriteOutcome out) { doneP.set_value(std::move(out)); });
                const auto out = doneP.get_future().get();
                require(!out.error.has_value(), "reopen session write ok");
            }
            require(store->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "store shutdown");

            if (session == 0) {
                // Plant a pending file-batch journal referencing pinnedMutId (the oldest row)
                // in the exact directory & schema read by filebatch::pendingJournalMutations()
                // so subsequent initial-write prunes across restarts must preserve it.
                const fs::path journalDir =
                    f2.dir / std::string(server::filebatch::kJournalDirName) / pinnedMutId;
                fs::create_directories(journalDir);
                std::ofstream jf(journalDir / "journal.json", std::ios::binary | std::ios::trunc);
                jf << Json{{"database", wire::pathUtf8(f2.database)},
                           {"mutationKind", std::string(server::filebatch::kRowsWriteMutationKind)},
                           {"mutationDocId", "1"},
                           {"mutationId", pinnedMutId}}
                          .dump();
            }
        }
        // 10 sessions x 50 writes = 500 writes. Session 10's first write prunes to 256 + 1 pinned,
        // followed by 49 more writes => 306 rows (well below 500!).
        const int finalCount =
            std::stoi(sqlText(f2.database, "SELECT count(*) FROM document_mutations WHERE kind = '__rows_write__'"));
        require(finalCount == 306,
                "ASTRA-R2-SVC-13: repeated store reopenings bounded mutations to 256+1(pinned)+49=306, got " +
                    std::to_string(finalCount));
        const int pinnedPresent = std::stoi(
            sqlText(f2.database, "SELECT count(*) FROM document_mutations WHERE mutation_id = '" + pinnedMutId + "'"));
        require(pinnedPresent == 1, "ASTRA-R2-SVC-13: pending-journal mutation row preserved during first-write prune");
        finish(f2);
    }

    finish(f);
}

// D-LOCK-2: holding a `main` sql.tx.begin lease must NOT stall `vectorstore.db` writes
// or interactive `vectors` transactions.
void dLock2IndependentVectorWriteLane() {
    const Fixture f = makeFixture("sf-dlock2", 0);
    auto keeper = connect(f.database);
    Raw mainTx = Raw::open(f.database);
    Raw vecWriter = Raw::open(f.database);
    require(ask(vecWriter, "sql.exec", {{"database", "vectors"}, {"sql", "CREATE TABLE vec_lane (id TEXT PRIMARY KEY)"}}).ok(),
            "create vector table");

    // Hold main write lane open via interactive sql.tx.begin.
    const auto beganMain = ask(mainTx, "sql.tx.begin", {{"database", "main"}});
    require(beganMain.ok(), "begin main tx");
    const std::string mainTxId = beganMain.result.at("txId").get<std::string>();

    // While main tx is held open, both standalone sql.exec AND a full sql.tx on vectors must complete immediately!
    const auto started = Clock::now();
    require(ask(vecWriter, "sql.exec",
                {{"database", "vectors"}, {"sql", "INSERT INTO vec_lane (id) VALUES ('standalone')"}})
                .ok(),
            "D-LOCK-2: vectors sql.exec succeeds while main tx is held");
    const auto beganVec = ask(vecWriter, "sql.tx.begin", {{"database", "vectors"}});
    require(beganVec.ok(), "D-LOCK-2: vectors sql.tx.begin succeeds while main tx is held");
    const std::string vecTxId = beganVec.result.at("txId").get<std::string>();
    require(ask(vecWriter, "sql.exec",
                {{"database", "vectors"}, {"txId", vecTxId}, {"sql", "INSERT INTO vec_lane (id) VALUES ('in_tx')"}})
                .ok(),
            "vectors sql.exec in tx");
    require(ask(vecWriter, "sql.tx.commit", {{"database", "vectors"}, {"txId", vecTxId}}).ok(), "vectors commit");
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(elapsedMs < 3000, "vectors writes did not block on main lease: " + std::to_string(elapsedMs) + " ms");

    // Roll back main tx and confirm vectors rows persisted.
    require(ask(mainTx, "sql.tx.rollback", {{"database", "main"}, {"txId", mainTxId}}).ok(), "rollback main tx");
    std::string payload;
    require(ask(vecWriter, "sql.query", {{"database", "vectors"}, {"sql", "SELECT count(*) FROM vec_lane"}}, &payload).ok(),
            "query vectors count");
    require(Json::parse(payload)[0][0] == 2, "both vectors writes persisted: " + payload);

    close(keeper);
    finish(f);
}

// D-PERF-3 + ASTRA-R2-SVC-19: ReadStore concurrency >= 4 with shared queue proven via a
// deterministic gate that holds one read worker in progress until independent fast reads
// complete, plus worker-computed revision/nextCursor and fast rows.write validation.
void dPerf3ReadPoolAndWorkerMetadata() {
    require(server::ReadStore::defaultConcurrency() >= 4 && server::ReadStore::defaultConcurrency() <= 8,
            "D-PERF-3: defaultConcurrency in [4, 8]");

    const Fixture f = makeFixture("sf-dperf3", 2);
    const auto registry = std::make_shared<const server::DescriptorRegistry>(
        okValue(server::DescriptorRegistry::loadFromFile(NODETOOL_DAEMON_DESCRIPTORS_JSON), "load descriptors"));

    // 1. Deterministic ReadStore overlap test (ASTRA-R2-SVC-19): hold worker #1 at a gate
    // and require 3 independent reads to complete BEFORE releasing the gate.
    {
        auto readStore = okValue(server::ReadStore::open(f.database, 0, registry), "ReadStore::open");
        require(readStore->concurrency() >= 4, "ReadStore opened with >= 4 workers");

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // Shared between test thread and ReadStore worker hook so gate survives unwind (Rule 1).
        // Thread-safe: mutex guards entered/released flags.
        struct Gate {
            std::mutex mutex;
            std::condition_variable cv;
            bool entered = false;
            bool released = false;
        };
        auto gate = std::make_shared<Gate>();
        readStore->setBeforeRunHookForTest([gate](const server::ReadRequest& req) {
            if (req.input.find("gate_slow") == std::string::npos) return;
            std::unique_lock lock(gate->mutex);
            gate->entered = true;
            gate->cv.notify_all();
            (void)gate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return gate->released; });
        });

        // Shared between test thread and ReadStore worker completion callback (Rule 1).
        auto slowDone = std::make_shared<std::promise<server::ReadOutcome>>();
        auto slowFut = slowDone->get_future();
        readStore->submit(
            server::ReadRequest{"1", "sql.query", Json{{"sql", "SELECT 1 /* gate_slow */"}}.dump(),
                                wire::Limits{}.maxPayloadBytes, {}},
            [slowDone](server::ReadOutcome out) { slowDone->set_value(std::move(out)); });

        {
            std::unique_lock lock(gate->mutex);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }),
                    "slow read entered worker gate");
        }
#endif

        // Submit 3 independent fast reads (while worker #1 is gated when test hooks are enabled).
        // Shared between test thread and ReadStore worker completion callbacks (Rule 1).
        auto docP = std::make_shared<std::promise<server::ReadOutcome>>();
        auto listP = std::make_shared<std::promise<server::ReadOutcome>>();
        auto sqlP = std::make_shared<std::promise<server::ReadOutcome>>();
        auto docFut = docP->get_future();
        auto listFut = listP->get_future();
        auto sqlFut = sqlP->get_future();

        readStore->submit(
            server::ReadRequest{"1", "documents.load", Json{{"kind", "timeline"}, {"id", f.timeline("1", 0)}}.dump(),
                                wire::Limits{}.maxPayloadBytes, {}},
            [docP](server::ReadOutcome out) { docP->set_value(std::move(out)); });
        readStore->submit(
            server::ReadRequest{"1", std::string(server::rowgeneric::kListProcedure),
                                Json{{"kind", "timeline"}, {"limit", 1}}.dump(),
                                wire::Limits{}.maxPayloadBytes, "timeline"},
            [listP](server::ReadOutcome out) { listP->set_value(std::move(out)); });
        readStore->submit(
            server::ReadRequest{"1", "sql.query", Json{{"sql", "SELECT 42"}}.dump(),
                                wire::Limits{}.maxPayloadBytes, {}},
            [sqlP](server::ReadOutcome out) { sqlP->set_value(std::move(out)); });

        const bool docReady = docFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready;
        const bool listReady = listFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready;
        const bool sqlReady = sqlFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready;
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        // Release the gate before asserting so shutdown never stalls on failure.
        const bool slowStillBlocked = (slowFut.wait_for(milliseconds(0)) == std::future_status::timeout);
        {
            const std::lock_guard lock(gate->mutex);
            gate->released = true;
        }
        gate->cv.notify_all();

        require(docReady && listReady && sqlReady && slowStillBlocked,
                "D-PERF-3 / ASTRA-R2-SVC-19: fast reads must complete while slow read is still gated on worker #1");
#else
        require(docReady && listReady && sqlReady, "D-PERF-3: fast reads completed");
#endif

        const auto docOut = docFut.get();
        require(!docOut.error && !docOut.resultJson.empty(), "documents.load succeeded");
        const Json docRes = Json::parse(docOut.resultJson);
        require(docRes.at("revision").at("updatedAt") == f.updatedAt("1", 0),
                "D-PERF-3: documents.load returns worker-computed revision");

        const auto listOut = listFut.get();
        require(!listOut.error && !listOut.resultJson.empty(),
                "generic.list succeeded" + (listOut.error ? ": " + listOut.error->message : ""));
        const Json listRes = Json::parse(listOut.resultJson);
        require(listRes.contains("hasMore") && listRes.contains("nextCursor"),
                "D-PERF-3: rows.list returns worker-computed pagination metadata");

        const auto sqlOut = sqlFut.get();
        require(!sqlOut.error && Json::parse(sqlOut.body)[0][0] == 42, "fast sql.query returned 42");

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
        require(slowFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready, "slow read finished after gate release");
        require(!slowFut.get().error.has_value(), "slow read succeeded");
#endif
        require(readStore->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "ReadStore shutdown");
    }

    // 2. End-to-end daemon rows.write fast event validation check.
    {
        auto keeper = connect(f.database);
        Raw fast = Raw::open(f.database);
        const std::string now = "2026-12-25T12:00:00.000Z";
        const auto badEvents = ask(fast, "rows.write", Json::object(), nullptr);
        require(refusedWith(badEvents, ErrorCode::Validation), "empty rows.write refused");
        const std::string badEvBody =
            Json{{"ops", {{{"put", "setting"},
                           {"values", {{"id", hex32()}, {"key", "badev"}, {"value", "v"}, {"created_at", now}, {"updated_at", now}}}}}},
                 {"events", {{{"kind", ""}, {"id", "x"}, {"change", "created"}}}}}
                .dump();
        const auto badEvReply = fast.response(fast.request("rows.write", Json::object(), badEvBody));
        require(refusedWith(badEvReply, ErrorCode::Validation), "D-PERF-3: invalid rows.write events still refused");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_settings WHERE key = 'badev'") == "0",
                "invalid events wrote nothing");
        close(keeper);
    }

    finish(f);
}

// ASTRA-R2-SVC-4: partial ReadStore::open failure (e.g. thread creation throwing after
// earlier workers started) must wake and join started workers instead of hanging startup.
void astraSvc4ReadStorePartialOpenExceptionSafety() {
#if !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-svc-4-read-store-partial-open: requires NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("sf-svc4-readstore", 0);
    const auto started = Clock::now();
    bool caughtSystemError = false;
    try {
        (void)server::ReadStore::openWithInjectedWorkerFailureForTest(f.database, 4, 2);
    } catch (const std::system_error&) {
        caughtSystemError = true;
    }
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(caughtSystemError, "ASTRA-R2-SVC-4: injected worker startup failure propagated std::system_error");
    require(elapsedMs < 3000,
            "ASTRA-R2-SVC-4: partial ReadStore::open unwound cleanly without hanging, took " +
                std::to_string(elapsedMs) + " ms");
    finish(f);
#endif
}

// ASTRA-R3-CORE-17: if SecretStore::open throws after all worker threads have started
// (e.g. during owner allocation), workers must be woken and joined on the opening thread
// and must never destroy/self-join their own jthread handles on a worker thread.
void astraCore17SecretStoreOpenUnwindSafety() {
#if !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-core-17-secret-store-open-unwind: requires NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("sf-core17-secrets", 0);
    server::SecretStoreOptions opts;
    opts.database = f.database;
    opts.envKey = "core17-unwind-master-key-0123456789abcdef";
    opts.readThreads = 4;
    opts.onBeforeCommitOpenForTest = []() { throw std::bad_alloc(); };

    const auto started = Clock::now();
    bool caughtBadAlloc = false;
    try {
        (void)server::SecretStore::open(std::move(opts));
    } catch (const std::bad_alloc&) {
        caughtBadAlloc = true;
    }
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(caughtBadAlloc, "ASTRA-R3-CORE-17: injected post-spawn failure propagated std::bad_alloc");
    require(elapsedMs < 3000,
            "ASTRA-R3-CORE-17: SecretStore::open unwound cleanly on opening thread without self-join, took " +
                std::to_string(elapsedMs) + " ms");
    finish(f);
#endif
}

// ASTRA-R3-CORE-14: when peerPid returns 0, daemon's scheduler lease fallback must compare
// against the parsed incoming hello.instance (allowing same-process multi-user connections
// sharing one instanceId while rejecting competing schedulers with distinct instanceIds).
void astraCore14SchedulerLeaseFallbackIdentity() {
#if !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-core-14-scheduler-lease-fallback: requires NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("sf-core14-lease", 0);
    setEnv("NODETOOL_DAEMON_TEST_ZERO_PEER_PID", "1");
    // Ensure env var is always cleared on scope exit.
    // Thread affinity: test thread only.
    struct EnvResetGuard {
        EnvResetGuard() = default;
        EnvResetGuard(const EnvResetGuard&) = delete;
        EnvResetGuard& operator=(const EnvResetGuard&) = delete;
        EnvResetGuard(EnvResetGuard&&) = delete;
        EnvResetGuard& operator=(EnvResetGuard&&) = delete;
        ~EnvResetGuard() noexcept {
            try {
                unsetEnv("NODETOOL_DAEMON_TEST_ZERO_PEER_PID");
            } catch (...) { // NOLINT(bugprone-empty-catch): destructor must not throw
            }
        }
    } envGuard;

    auto keeper = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string sharedInstance = hex32();

    ConnectOptions sched1Opts;
    sched1Opts.database = f.database;
    sched1Opts.userId = "1";
    sched1Opts.appName = "nodetool-scheduler";
    sched1Opts.instanceId = sharedInstance;
    sched1Opts.startOnDemand = false;
    auto sched1 = okValue(Client::connect(sched1Opts), "primary scheduler connected with peerPid==0");

    ConnectOptions sched2Opts = sched1Opts;
    sched2Opts.userId = "2";
    auto sched2 = okValue(Client::connect(sched2Opts),
                          "ASTRA-R3-CORE-14: same-instance secondary user scheduler connection accepted when peerPid==0");

    ConnectOptions rivalOpts = sched1Opts;
    rivalOpts.userId = "1";
    rivalOpts.instanceId = hex32();
    auto rival = Client::connect(rivalOpts);
    require(!rival.has_value() && rival.error().code == Errc::Conflict,
            "ASTRA-R3-CORE-14: distinct-instance competing scheduler rejected with Conflict when peerPid==0");

    close(sched2);
    close(sched1);
    close(keeper);
    finish(f);
#endif
}

// D-LOCK-3 + ASTRA-R2-SVC-18: slow-trickle reader must NOT hang daemon.stop for 10 seconds,
// and worker thread observes std::stop_token and captures exceptions safely.
void dLock3TrickleReaderBoundedShutdown() {
    const Fixture f = makeFixture("sf-dlock3", 1);
    auto keeper = connect(f.database);
    const std::size_t big = 1U << 20U;
    (void)okValue(save(*keeper, f.timeline(), f.updatedAt(), "big", {}, Priority::Default, big), "big save");

    Raw trickle = Raw::open(f.database);
    for (int i = 0; i < 16; ++i) {
        (void)trickle.request("documents.load", {{"kind", "timeline"}, {"id", f.timeline()}});
    }
    require(waitFor([&] { return status(*keeper).at("queuedBytes").get<std::uint64_t>() > (4ULL << 20U); }),
            "trickle reader queued > 4 MiB");

    // Read small chunks every 100 ms (previously reset the 500 ms progress timer for 10 full seconds).
    std::jthread readerThread([fd = trickle.fd()](std::stop_token st) {
        try {
            std::array<std::byte, 4096> buf{};
            while (!st.stop_requested()) {
                const std::ptrdiff_t n = transport::recvSome(fd, buf);
                if (n == 0 || n == transport::kIoBroken) break;
                for (int slice = 0; slice < 5 && !st.stop_requested(); ++slice) {
                    std::this_thread::sleep_for(milliseconds(20));
                }
            }
        } catch (...) { // NOLINT(bugprone-empty-catch): trickle reader exits cleanly on stop or socket close
        }
    });

    const auto started = Clock::now();
    (void)keeper->call("daemon.stop").wait();
    close(keeper);
    const bool lockFreed = waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000));
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    readerThread.request_stop();
    readerThread.join();
    trickle.closeNow();

    require(lockFreed, "daemon exited");
    require(elapsedMs < 5000,
            "D-LOCK-3: daemon.stop with trickle reader completed inside hard flush budget, took " +
                std::to_string(elapsedMs) + " ms");
    finish(f);
}

// D-LOCK-4 + ASTRA-R2-SVC-18: active clients hammering requests during `retire` must receive
// clean Goodbye { reason: "upgrade" } rather than BrokenPipe / ECONNRESET, with stop-token
// aware workers that capture exceptions from their entire body (including Raw::open).
void dLock4RetireCleanGoodbyeUnderTraffic() {
    const Fixture f = makeFixture("sf-dlock4", 1);
    auto keeper = connect(f.database);
    const std::string tlId = f.timeline();

    constexpr int kClients = 8;
    std::atomic<int> readyCount{0};
    std::atomic<int> cleanGoodbye{0};
    std::atomic<int> brokenCount{0};
    std::mutex errMutex;
    std::vector<std::string> workerErrors;
    std::vector<std::jthread> workers;
    workers.reserve(kClients);
    for (int i = 0; i < kClients; ++i) {
        workers.emplace_back([&, i](std::stop_token st) {
            try {
                Raw client = Raw::open(f.database);
                readyCount.fetch_add(1, std::memory_order_relaxed);
                while (!st.stop_requested()) {
                    const auto id = client.request("rows.get", {{"kind", "timeline"}, {"id", tlId}});
                    const auto replyDeadline = Clock::now() + milliseconds(10000);
                    while (!st.stop_requested()) {
                        auto frame = client.read(milliseconds(200));
                        if (!frame) {
                            if (client.closed() || Clock::now() >= replyDeadline) {
                                brokenCount.fetch_add(1, std::memory_order_relaxed);
                                return;
                            }
                            continue;
                        }
                        if (frame->type == wire::FrameType::Goodbye) {
                            const auto bye = okValue(wire::parseGoodbye(frame->header), "parse goodbye");
                            if (bye.reason == std::optional<std::string>("upgrade") &&
                                bye.successorVersion == std::optional<std::string>("0.3.0")) {
                                cleanGoodbye.fetch_add(1, std::memory_order_relaxed);
                            } else {
                                brokenCount.fetch_add(1, std::memory_order_relaxed);
                            }
                            return;
                        }
                        if (frame->type == wire::FrameType::Response) {
                            const auto resp = okValue(wire::parseResponse(frame->header), "parse response");
                            if (resp.id == id) break;
                        }
                    }
                }
            } catch (const std::exception& ex) {
                brokenCount.fetch_add(1, std::memory_order_relaxed);
                const std::lock_guard lock(errMutex);
                workerErrors.push_back("worker " + std::to_string(i) + ": " + ex.what());
            } catch (...) {
                brokenCount.fetch_add(1, std::memory_order_relaxed);
                const std::lock_guard lock(errMutex);
                workerErrors.push_back("worker " + std::to_string(i) + ": unknown exception");
            }
        });
    }

    const bool allReady = waitFor([&] {
        return readyCount.load(std::memory_order_relaxed) == kClients ||
               brokenCount.load(std::memory_order_relaxed) > 0;
    });
    if (!allReady || readyCount.load(std::memory_order_relaxed) != kClients) {
        for (auto& w : workers) w.request_stop();
        workers.clear();
        std::string details;
        for (const auto& e : workerErrors) details += e + "; ";
        require(false, "all active clients connected: " + details);
    }

    close(keeper);
    std::this_thread::sleep_for(milliseconds(100));

    const auto ep = okValue(transport::endpointFor(f.database), "endpoint");
    auto retiringFd = okValue(transport::connectEndpoint(ep), "connect retiring");
    const auto retireEnc =
        wire::encodeFrame(wire::FrameType::Retire, wire::toJson(wire::Retire{"upgrade", "0.3.0"}), {},
                          wire::FrameBounds::beforeWelcome());
    require(retireEnc.has_value(), "encode retire");
    require(transport::writeAll(retiringFd.get(), retireEnc.value()).has_value(), "send retire");

    // Wait for retiring EOF.
    const auto eofDeadline = Clock::now() + milliseconds(20000);
    while (Clock::now() < eofDeadline) {
        std::array<std::byte, 64> buf{};
        const std::ptrdiff_t n = transport::recvSome(retiringFd.get(), buf);
        if (n == 0 || n == transport::kIoBroken) break;
        std::this_thread::sleep_for(milliseconds(10));
    }
    retiringFd.reset();
    for (auto& w : workers) w.request_stop();
    workers.clear();

    std::string details;
    for (const auto& e : workerErrors) details += e + "; ";
    require(cleanGoodbye.load() == kClients && brokenCount.load() == 0,
            "D-LOCK-4: expected " + std::to_string(kClients) + " clean upgrade Goodbyes, got clean=" +
                std::to_string(cleanGoodbye.load()) + " broken=" + std::to_string(brokenCount.load()) +
                (details.empty() ? "" : " errors=" + details));
    require(!lockHeld(f.dir), "writer.lock released");
    finish(f);
}

// Helper harness driving SecretsService + WriteScheduler on the test thread with a
// shared thread-safe posted-callback mailbox matching Daemon's IO-thread contract
// (no raw `this` captures in stored or worker-invoked callbacks; Rules 1, 9, 12).
// Thread affinity: test thread only; cross-thread worker posts land in `mailbox`.
struct InProcessSecretsHarness {
    // Immutable reply record appended on the test thread.
    struct ReplyRecord {
        std::uint64_t connection = 0;
        std::uint64_t requestId = 0;
        bool ok = false;
        Json result = nullptr;
        std::optional<wire::WireError> error;
    };

    // Thread-safe: `mutex` guards `posted` callback queue shared with SecretStore worker threads.
    struct Mailbox {
        std::mutex mutex;
        std::condition_variable cv;
        std::deque<std::function<void(server::SecretsService&)>> posted;
    };

    // Thread affinity: test thread only; observed via weak_ptr by stored Host callbacks (Rules 1, 12).
    struct LocalState {
        server::WriteScheduler scheduler;
        std::vector<std::string> executedMethods;
        std::vector<ReplyRecord> replies;
        bool runningSecret = false;
    };

    // Shared between the harness and worker-invoked Host::post closures (Rule 1).
    std::shared_ptr<Mailbox> mailbox = std::make_shared<Mailbox>();
    // Shared ownership solely so stored Host callbacks hold a checked weak_ptr instead of raw `this` (Rules 1, 12).
    std::shared_ptr<LocalState> state = std::make_shared<LocalState>();
    std::unique_ptr<server::SecretsService> service;

    void init(std::unique_ptr<server::SecretStore> store) {
        server::SecretsService::Host host;
        std::weak_ptr<LocalState> weakState = state;
        std::shared_ptr<Mailbox> mb = mailbox;
        host.respond = [weakState](std::uint64_t conn, std::uint64_t reqId, Json res) {
            if (auto st = weakState.lock()) {
                st->replies.push_back(ReplyRecord{conn, reqId, true, std::move(res), std::nullopt});
            }
        };
        host.refuse = [weakState](std::uint64_t conn, std::uint64_t reqId, wire::WireError err) {
            if (auto st = weakState.lock()) {
                st->replies.push_back(ReplyRecord{conn, reqId, false, nullptr, std::move(err)});
            }
        };
        host.enqueue = [weakState](server::WriteJob job) -> std::uint64_t {
            if (auto st = weakState.lock()) return st->scheduler.enqueue(std::move(job));
            return 0;
        };
        host.markWriteReady = [weakState](std::uint64_t seq) -> bool {
            if (auto st = weakState.lock()) return st->scheduler.markReady(seq);
            return false;
        };
        host.cancelWrite = [weakState](std::uint64_t seq) -> bool {
            if (auto st = weakState.lock()) return st->scheduler.remove(seq).has_value();
            return false;
        };
        host.writeSettled = [weakState]() {
            if (auto st = weakState.lock()) {
                st->runningSecret = false;
                st->scheduler.settled();
            }
        };
        host.post = [mb](std::function<void(server::SecretsService&)> fn) {
            {
                const std::lock_guard lock(mb->mutex);
                mb->posted.push_back(std::move(fn));
            }
            mb->cv.notify_all();
        };
        host.log = [](std::string_view, std::string_view) {};
        service = std::make_unique<server::SecretsService>(std::move(store), std::move(host));
    }

    void drainPosted() {
        std::deque<std::function<void(server::SecretsService&)>> batch;
        {
            const std::lock_guard lock(mailbox->mutex);
            batch.swap(mailbox->posted);
        }
        for (auto& fn : batch) fn(*service);
    }

    void pumpScheduler() {
        while (auto job = state->scheduler.take({})) {
            state->executedMethods.push_back(job->method + ":" + job->key);
            if (job->method.starts_with("secrets.")) {
                state->runningSecret = true;
                service->startWrite(*job);
                return;
            }
            // Simulated non-secret write (e.g. rows.write) completes synchronously on its own key.
            state->replies.push_back(ReplyRecord{job->connection, job->requestId, true, Json::object(), std::nullopt});
            state->scheduler.settled();
        }
    }

    bool waitForReplies(std::size_t expectedCount, milliseconds timeout = milliseconds(5000)) {
        const auto deadline = Clock::now() + timeout;
        while (state->replies.size() < expectedCount && Clock::now() < deadline) {
            drainPosted();
            pumpScheduler();
            if (state->replies.size() >= expectedCount) return true;
            std::unique_lock lock(mailbox->mutex);
            (void)mailbox->cv.wait_for(lock, milliseconds(20), [&] { return !mailbox->posted.empty(); });
        }
        drainPosted();
        pumpScheduler();
        return state->replies.size() >= expectedCount;
    }
};

// D-LOCK-5 + ASTRA-R2-SVC-19 + ASTRA-R2-SVC-18: deterministic gate proving cold-user PBKDF2
// derivation runs outside the global write token while an unrelated write completes, plus
// exception-safe multi-user end-to-end daemon test.
void dLock5SecretsDerivationOffWriteToken() {
    const Fixture f = makeFixture("sf-dlock5", 0);
    const std::string masterKey = "dlock5-stress-fix-master-key-0123456789abcdef";
    setEnv("SECRETS_MASTER_KEY", masterKey);

#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    // 1. Deterministic overlap gate (ASTRA-R2-SVC-19): hold cold-user PBKDF2 derivation in progress
    // and require an unrelated WriteScheduler write to execute & complete BEFORE releasing the gate.
    {
        // Shared between test thread and SecretStore derivation worker (Rule 1).
        // Thread-safe: mutex guards entered/released flags.
        struct DeriveGate {
            std::mutex mutex;
            std::condition_variable cv;
            bool entered = false;
            bool released = false;
        };
        auto gate = std::make_shared<DeriveGate>();

        server::SecretStoreOptions opts;
        opts.database = f.database;
        opts.envKey = masterKey;
        opts.onBeforeDerive = [gate](std::string_view userId) {
            if (userId != "cold-overlap-user") return;
            std::unique_lock lock(gate->mutex);
            gate->entered = true;
            gate->cv.notify_all();
            (void)gate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return gate->released; });
        };
        auto store = okValue(server::SecretStore::open(std::move(opts)), "SecretStore::open");

        InProcessSecretsHarness h;
        h.init(std::move(store));

        // Warm master key first with a harmless get so only per-user derivation is gated below.
        h.service->accept(1, "warm-init", hex32(),
                          wire::Request{1, "secrets.get", Priority::Default, Json{{"name", "NONE"}}});
        require(h.waitForReplies(1), "master key loaded");
        h.state->replies.clear();

        // Start cold-user secrets.set -> reserves ready=false slot and begins PBKDF2 on read worker.
        h.service->accept(1, "cold-overlap-user", hex32(),
                          wire::Request{2, "secrets.set", Priority::Default, Json{{"name", "K"}, {"value", "v1"}}});
        {
            std::unique_lock lock(gate->mutex);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }),
                    "cold user entered derivation gate");
        }

        // While cold derivation is HELD at the gate, enqueue an unrelated write on another key
        // and verify it runs and settles immediately WITHOUT waiting for derivation!
        server::WriteJob unrelated;
        unrelated.connection = 2;
        unrelated.requestId = 10;
        unrelated.key = "setting:other";
        unrelated.method = "rows.write";
        require(h.state->scheduler.enqueue(std::move(unrelated)) != 0, "enqueue unrelated write");
        h.pumpScheduler();

        const bool unrelatedFinishedWhileGated =
            h.state->replies.size() == 1 && h.state->replies[0].requestId == 10 && h.state->replies[0].ok &&
            !h.state->runningSecret;

        // Release derivation gate before asserting so teardown cannot stall on failure.
        {
            const std::lock_guard lock(gate->mutex);
            gate->released = true;
        }
        gate->cv.notify_all();

        require(unrelatedFinishedWhileGated,
                "D-LOCK-5 / ASTRA-R2-SVC-19: unrelated write must complete while cold user derivation is in progress");
        require(h.waitForReplies(2), "cold user secrets.set completed after gate release");
        require(h.state->replies[1].requestId == 2 && h.state->replies[1].ok, "cold user secrets.set succeeded");
        require(h.service->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "shutdown");
    }
#endif

    // 2. End-to-end daemon test with stop_token & full exception capture (ASTRA-R2-SVC-18).
    {
        auto keeper = connect(f.database);
        constexpr int kUsers = 4;
        std::atomic<int> okCount{0};
        std::mutex errMutex;
        std::vector<std::string> errors;
        std::vector<std::jthread> threads;
        threads.reserve(kUsers);
        for (int i = 0; i < kUsers; ++i) {
            threads.emplace_back([&, i](std::stop_token st) {
                try {
                    if (st.stop_requested()) return;
                    Raw c = Raw::open(f.database, "cold-u-" + std::to_string(i));
                    if (st.stop_requested()) return;
                    if (ask(c, "secrets.set", {{"name", "K"}, {"value", "val-" + std::to_string(i)}}).ok()) {
                        const auto got = ask(c, "secrets.get", {{"name", "K"}});
                        if (got.ok() && got.result.at("value") == "val-" + std::to_string(i)) {
                            okCount.fetch_add(1, std::memory_order_relaxed);
                        }
                    }
                } catch (const std::exception& ex) {
                    const std::lock_guard lock(errMutex);
                    errors.push_back("user " + std::to_string(i) + ": " + ex.what());
                } catch (...) {
                    const std::lock_guard lock(errMutex);
                    errors.push_back("user " + std::to_string(i) + ": unknown exception");
                }
            });
        }
        for (auto& t : threads) t.join();
        std::string details;
        for (const auto& e : errors) details += e + "; ";
        require(okCount.load() == kUsers && errors.empty(),
                "D-LOCK-5: all cold-user secrets.set/get succeeded" + (details.empty() ? "" : ": " + details));
        close(keeper);
    }

    unsetEnv("SECRETS_MASTER_KEY");
    finish(f);
}

// ASTRA-R2-SVC-1: cold-key derivation MUST preserve per-key acceptance ordering against
// subsequent secrets.remove / secrets.set on the same key (and unblock later same-key
// writes if the cold set is cancelled while deriving).
void astraSvc1SecretsSameKeyOrdering() {
#if !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-svc-1-secrets-same-key-ordering: requires NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("sf-svc1-order", 0);
    const std::string masterKey = "svc1-same-key-order-master-key-0123456789abcdef";

    // Seed an existing secret K="initial" for "cold-u1" and "K3"="keep" for "cold-u3" in a prior store
    // so both users' derived keys are cold when the main test store opens.
    {
        server::SecretStoreOptions seedOpts;
        seedOpts.database = f.database;
        seedOpts.envKey = masterKey;
        auto seedStore = okValue(server::SecretStore::open(std::move(seedOpts)), "seed open");
        InProcessSecretsHarness seed;
        seed.init(std::move(seedStore));
        seed.service->accept(1, "cold-u1", hex32(),
                             wire::Request{1, "secrets.set", Priority::Default, Json{{"name", "K"}, {"value", "initial"}}});
        seed.service->accept(1, "cold-u3", hex32(),
                             wire::Request{2, "secrets.set", Priority::Default, Json{{"name", "K3"}, {"value", "initial3"}}});
        require(seed.waitForReplies(2), "seed writes completed");
        require(seed.state->replies[0].ok && seed.state->replies[1].ok, "seed writes succeeded");
        require(seed.service->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "seed shutdown");
    }

    // Shared between test thread and SecretStore derivation worker (Rule 1).
    // Thread-safe: mutex guards enteredUsers and releasedUsers sets.
    struct DeriveGate {
        std::mutex mutex;
        std::condition_variable cv;
        std::set<std::string> gatedUsers{"cold-u1", "cold-u2", "cold-u3"};
        std::set<std::string> enteredUsers;
        std::set<std::string> releasedUsers;
    };
    auto gate = std::make_shared<DeriveGate>();

    server::SecretStoreOptions opts;
    opts.database = f.database;
    opts.envKey = masterKey;
    opts.onBeforeDerive = [gate](std::string_view userId) {
        const std::string uid(userId);
        std::unique_lock lock(gate->mutex);
        if (!gate->gatedUsers.contains(uid)) return;
        gate->enteredUsers.insert(uid);
        gate->cv.notify_all();
        (void)gate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return gate->releasedUsers.contains(uid); });
    };
    auto store = okValue(server::SecretStore::open(std::move(opts)), "test SecretStore::open");

    InProcessSecretsHarness h;
    h.init(std::move(store));

    // Pre-load master key so cold-u1 triggers user-key derivation directly (exact ASTRA-R2-SVC-1 scenario).
    h.service->accept(1, "warm-probe", hex32(),
                      wire::Request{1, "secrets.get", Priority::Default, Json{{"name", "NOPE"}}});
    require(h.waitForReplies(1), "master key loaded");
    h.state->replies.clear();
    h.state->executedMethods.clear();

    // Case 1: Pipeline cold secrets.set(K, "newValue") followed by secrets.remove(K).
    // remove MUST NOT jump ahead of set; final DB state must have NO secret K!
    h.service->accept(1, "cold-u1", hex32(),
                      wire::Request{10, "secrets.set", Priority::Default, Json{{"name", "K"}, {"value", "newValue"}}});
    {
        std::unique_lock lock(gate->mutex);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->enteredUsers.contains("cold-u1"); }),
                "cold-u1 entered derivation");
    }
    h.service->accept(1, "cold-u1", hex32(),
                      wire::Request{11, "secrets.remove", Priority::Interactive, Json{{"name", "K"}}});

    // Pump scheduler while cold-u1 is STILL deriving: remove(K) must remain blocked behind set(K)!
    h.pumpScheduler();
    const bool removeStayedBlocked = h.state->executedMethods.empty() && h.state->replies.empty();

    // Release cold-u1 derivation.
    {
        const std::lock_guard lock(gate->mutex);
        gate->releasedUsers.insert("cold-u1");
    }
    gate->cv.notify_all();

    require(removeStayedBlocked, "ASTRA-R2-SVC-1: secrets.remove(K) must wait behind cold secrets.set(K)");
    require(h.waitForReplies(2), "set(K) and remove(K) both completed");
    require(h.state->executedMethods.size() == 2 &&
                h.state->executedMethods[0] == "secrets.set:secret:K" &&
                h.state->executedMethods[1] == "secrets.remove:secret:K",
            "ASTRA-R2-SVC-1: exact execution order must be secrets.set then secrets.remove");
    require(h.state->replies[0].requestId == 10 && h.state->replies[0].ok && h.state->replies[1].requestId == 11 &&
                h.state->replies[1].ok,
            "both set and remove succeeded in acceptance order");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets WHERE user_id = 'cold-u1' AND key = 'K'") == "0",
            "ASTRA-R2-SVC-1: final state has K removed (set did not recreate deleted secret)");

    // Case 2: Cold secrets.set(K2, "v1") followed by secrets.set(K2, "v2") -> final value is "v2".
    h.state->replies.clear();
    h.state->executedMethods.clear();
    h.service->accept(1, "cold-u2", hex32(),
                      wire::Request{20, "secrets.set", Priority::Default, Json{{"name", "K2"}, {"value", "v1"}}});
    {
        std::unique_lock lock(gate->mutex);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->enteredUsers.contains("cold-u2"); }),
                "cold-u2 entered derivation");
    }
    h.service->accept(1, "cold-u2", hex32(),
                      wire::Request{21, "secrets.set", Priority::Default, Json{{"name", "K2"}, {"value", "v2"}}});
    {
        const std::lock_guard lock(gate->mutex);
        gate->releasedUsers.insert("cold-u2");
    }
    gate->cv.notify_all();
    require(h.waitForReplies(2), "both cold-u2 sets completed");
    require(h.state->replies[0].requestId == 20 && h.state->replies[1].requestId == 21 && h.state->replies[0].ok &&
                h.state->replies[1].ok,
            "cold-u2 sets completed in acceptance order");
    h.state->replies.clear();
    h.service->accept(1, "cold-u2", hex32(),
                      wire::Request{22, "secrets.get", Priority::Default, Json{{"name", "K2"}}});
    require(h.waitForReplies(1) && h.state->replies[0].ok && h.state->replies[0].result.at("value") == "v2",
            "final value of K2 is v2");

    // Case 3: Cancelling a cold secrets.set(K3) while deriving immediately unblocks subsequent remove(K3).
    h.state->replies.clear();
    h.state->executedMethods.clear();
    h.service->accept(1, "cold-u3", hex32(),
                      wire::Request{30, "secrets.set", Priority::Default, Json{{"name", "K3"}, {"value", "cancelled-val"}}});
    {
        std::unique_lock lock(gate->mutex);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->enteredUsers.contains("cold-u3"); }),
                "cold-u3 entered derivation");
    }
    h.service->accept(1, "cold-u3", hex32(),
                      wire::Request{31, "secrets.remove", Priority::Default, Json{{"name", "K3"}}});
    // Cancel req 30 in WriteScheduler + SecretsService while cold-u3 is STILL at the gate!
    require(h.state->scheduler.cancel(1, 30).has_value(), "req 30 removed from WriteScheduler");
    (void)h.service->cancelWaiting(1, 30);

    // Now req 31 (remove K3) must run IMMEDIATELY even before cold-u3 derivation finishes!
    const bool removeUnblocked = h.waitForReplies(1);
    {
        const std::lock_guard lock(gate->mutex);
        gate->releasedUsers.insert("cold-u3");
    }
    gate->cv.notify_all();

    require(removeUnblocked && h.state->replies[0].requestId == 31 && h.state->replies[0].ok,
            "cancelling deriving set(K3) immediately unblocked remove(K3)");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets WHERE user_id = 'cold-u3' AND key = 'K3'") == "0",
            "K3 removed cleanly and cancelled set never ran");

    require(h.service->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "shutdown");
    finish(f);
#endif
}

// D-PERF-4: permanent writer.lock errors (symlink / ELOOP) fail immediately instead of
// burning 20 x 100 ms retries.
void dPerf4SymlinkLockFailsFast() {
#if defined(_WIN32)
    std::cout << "SKIP d-perf-4-symlink-lock-fails-fast: POSIX symlink test" << std::endl;
#else
    const fs::path dir = freshDir("sf-dperf4");
    const fs::path target = dir / "dummy";
    {
        std::ofstream out(target);
        out << "x";
    }
    fs::create_symlink(target, dir / "writer.lock");
    const auto started = Clock::now();
    const int rc = runProcess({NODETOOL_DAEMON_BIN, "serve", "--database", (dir / "nodetool.sqlite3").string()});
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    fs::remove_all(dir);
    require(rc == server::kExitStartFailed, "symlink writer.lock exits with kExitStartFailed (6), got " + std::to_string(rc));
    require(elapsedMs < 1500, "D-PERF-4: symlink writer.lock failed fast without 2s retry loop, took " +
                                  std::to_string(elapsedMs) + " ms");
#endif
}

// D-PERF-5: Log buffers hot info lines while flushing warn/error, sync=true, and destructor.
void dPerf5BufferedLog() {
    const fs::path dir = freshDir("sf-dperf5");
    const fs::path logPath = wire::daemonLogPath(dir);
    {
        server::Log log(dir);
        log.line("info", "buffered-session-line");
        log.line("warn", "immediate-warn-line");
        const std::string afterWarn = readFile(logPath);
        require(afterWarn.find("buffered-session-line") != std::string::npos &&
                    afterWarn.find("immediate-warn-line") != std::string::npos,
                "warn flushes buffered info line and itself");
        log.line("info", "flushed-on-dtor");
    }
    const std::string afterDtor = readFile(logPath);
    require(afterDtor.find("flushed-on-dtor") != std::string::npos, "destructor flushes pending info line");
    fs::remove_all(dir);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"d-lock-1-no-cross-client-hol", dLock1NoCrossClientHolThrottle},
        {"d-perf-1-inbound-cap-and-stall-reap", dPerf1InboundCapAndStallReap},
        {"d-perf-2-mutation-prune-throttled-and-in-tx", dPerf2MutationPruneThrottledAndInTx},
        {"d-lock-2-independent-vector-write-lane", dLock2IndependentVectorWriteLane},
        {"d-perf-3-read-pool-and-worker-metadata", dPerf3ReadPoolAndWorkerMetadata},
        {"astra-svc-4-read-store-partial-open", astraSvc4ReadStorePartialOpenExceptionSafety},
        {"astra-core-17-secret-store-open-unwind", astraCore17SecretStoreOpenUnwindSafety},
        {"astra-core-14-scheduler-lease-fallback", astraCore14SchedulerLeaseFallbackIdentity},
        {"d-lock-3-trickle-reader-bounded-shutdown", dLock3TrickleReaderBoundedShutdown},
        {"d-lock-4-retire-clean-goodbye", dLock4RetireCleanGoodbyeUnderTraffic},
        {"d-lock-5-secrets-derivation-off-write-token", dLock5SecretsDerivationOffWriteToken},
        {"astra-svc-1-secrets-same-key-ordering", astraSvc1SecretsSameKeyOrdering},
        {"d-perf-4-symlink-lock-fails-fast", dPerf4SymlinkLockFailsFast},
        {"d-perf-5-buffered-log", dPerf5BufferedLog},
    });
} catch (...) {
    return EXIT_FAILURE;
}
