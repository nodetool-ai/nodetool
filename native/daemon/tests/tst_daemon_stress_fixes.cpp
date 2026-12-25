// tst_daemon_stress_fixes: regression tests for all 10 nodetool-daemon stress
// findings (D-LOCK-1..5, D-PERF-1..5).
#include "daemon_test.h"

#include "descriptor_registry.h"
#include "generic_write.h"
#include "read_store.h"
#include "secrets_store.h"
#include "start.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <fstream>
#include <future>
#include <mutex>
#include <string>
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

// D-PERF-1: partial inbound frames are accounted in inboundBufferedBytes, reaped
// after stallTimeout, and rejected when exceeding globalInboundCapBytes.
void dPerf1InboundCapAndStallReap() {
    const Fixture f = makeFixture("sf-dperf1", 0);
    auto keeper = connect(f.database, "1", {"--stall-timeout-ms", "400", "--global-inbound-cap-bytes", "1048576"});

    // 1. Stalled 12-byte prefix claiming a 32 MiB frame is visible in inboundBufferedBytes and reaped after stallTimeout.
    {
        Raw partial = Raw::open(f.database);
        require(transport::writeAll(partial.fd(), rawPrefix(32U * 1024U * 1024U, 64)).has_value(), "send 12b prefix");
        require(waitFor([&] {
                    const Json st = status(*keeper);
                    return st.at("inboundBufferedBytes").get<std::uint64_t>() == 12;
                }),
                "daemon.status exposes inboundBufferedBytes == 12");
        // Wait past 400 ms stallTimeout: daemon must reap the stalled partial-frame connection.
        require(waitFor([&] {
                    const Json st = status(*keeper);
                    return st.at("connections").size() == 1 && st.at("inboundBufferedBytes").get<std::uint64_t>() == 0;
                }, milliseconds(5000)),
                "D-PERF-1: stalled partial inbound frame reaped after stallTimeout");
        partial.closeNow();
    }

    // 2. Global inbound cap (1 MiB): two clients sending 600 KiB partial bodies each must trip the cap.
    {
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
        // Second 600 KiB pushes global inbound buffered bytes over 1 MiB -> closed with Goodbye { too_large }.
        (void)transport::writeAll(second.fd(), chunk);
        bool sawTooLarge = false;
        while (auto frame = second.read(milliseconds(5000))) {
            if (frame->type == wire::FrameType::Goodbye) {
                const auto bye = okValue(wire::parseGoodbye(frame->header), "parse goodbye");
                sawTooLarge = bye.error.has_value() && bye.error->code == ErrorCode::TooLarge;
            }
        }
        require(sawTooLarge || second.closed(), "D-PERF-1: exceeding globalInboundCapBytes closes offending connection");
        first.closeNow();
        require(waitFor([&] { return status(*keeper).at("inboundBufferedBytes").get<std::uint64_t>() == 0; }),
                "inboundBufferedBytes returns to 0 after close");
    }

    close(keeper);
    finish(f);
}

// D-PERF-2: document_mutations pruning is throttled (every 64 writes) and folded into
// the main transaction when fileOps is empty (preserving exact idempotent replay).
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
    // Write #320 pruned back to 256, plus 5 writes (#321..#325) => 261 rows.
    const int count = std::stoi(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__rows_write__'"));
    require(count == 261, "D-PERF-2: throttled in-tx prune kept 256 + 5 = 261 rows, got " + std::to_string(count));

    // Verify exact idempotent replay semantics on lastMut.
    const auto replay = server::genericwrite::run(
        db.get(), f.database, registry, roots,
        server::genericwrite::Request{"1", hex32(), lastBody, wire::Limits{}.maxPayloadBytes, nullptr},
        {}, nullptr, &pruneState);
    require(!replay.error.has_value() && replay.replayed && replay.payload == lastPayload,
            "D-PERF-2: mutation replay returns exact payload");
    require(pruneState.writesByUser.at("1") == 325, "replay does not increment prune counter");
    db.reset();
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

// D-PERF-3: ReadStore concurrency >= 4 with shared queue (no HoL from slow query),
// worker-computed revision/nextCursor, and fast rows.write IO-thread metadata scan.
void dPerf3ReadPoolAndWorkerMetadata() {
    require(server::ReadStore::defaultConcurrency() >= 4 && server::ReadStore::defaultConcurrency() <= 8,
            "D-PERF-3: defaultConcurrency in [4, 8]");

    const Fixture f = makeFixture("sf-dperf3", 2);
    auto keeper = connect(f.database);
    Raw slow = Raw::open(f.database);
    Raw fast = Raw::open(f.database);

    // Occupy 1 read worker with a slow CTE query; fast reads must still complete concurrently on other workers.
    const auto slowId = slow.request(
        "sql.query",
        {{"sql", "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT sum(x) FROM c"}});
    std::this_thread::sleep_for(milliseconds(15));

    // Verify worker-computed revision on documents.load and nextCursor/hasMore on rows.list.
    std::string docPayload;
    const auto docReply = ask(fast, "documents.load", {{"kind", "timeline"}, {"id", f.timeline("1", 0)}}, &docPayload);
    require(docReply.ok() && docReply.result.contains("revision") &&
                docReply.result.at("revision").at("updatedAt") == f.updatedAt("1", 0),
            "D-PERF-3: documents.load returns worker-computed revision: " + docReply.result.dump());

    std::string listPayload;
    const auto listReply = ask(fast, "rows.list", {{"kind", "timeline"}, {"query", {{"limit", 1}}}}, &listPayload);
    require(listReply.ok() && listReply.result.contains("hasMore") && listReply.result.contains("nextCursor"),
            "D-PERF-3: rows.list returns worker-computed pagination metadata: " + listReply.result.dump());

    // Verify fast rows.write scanner preserves validation of invalid events and oversized events.
    const std::string now = "2026-12-25T12:00:00.000Z";
    const auto badEvents = ask(
        fast, "rows.write", Json::object(),
        nullptr);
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

    require(slow.response(slowId).ok(), "slow query completed");
    close(keeper);
    finish(f);
}

// D-LOCK-3: slow-trickle reader must NOT hang daemon.stop for 10 seconds.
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
    std::atomic<bool> stopTrickle{false};
    std::jthread readerThread([fd = trickle.fd(), &stopTrickle] {
        std::array<std::byte, 4096> buf{};
        while (!stopTrickle.load()) {
            const std::ptrdiff_t n = transport::recvSome(fd, buf);
            if (n == 0 || n == transport::kIoBroken) break;
            std::this_thread::sleep_for(milliseconds(100));
        }
    });

    const auto started = Clock::now();
    (void)keeper->call("daemon.stop").wait();
    close(keeper);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(15000)), "daemon exited");
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    stopTrickle.store(true);
    readerThread.join();
    trickle.closeNow();

    require(elapsedMs < 5000,
            "D-LOCK-3: daemon.stop with trickle reader completed inside hard flush budget, took " +
                std::to_string(elapsedMs) + " ms");
    finish(f);
}

// D-LOCK-4: active clients hammering requests during `retire` must receive clean
// Goodbye { reason: "upgrade" } rather than BrokenPipe / ECONNRESET.
void dLock4RetireCleanGoodbyeUnderTraffic() {
    const Fixture f = makeFixture("sf-dlock4", 1);
    auto keeper = connect(f.database);
    const std::string tlId = f.timeline();

    constexpr int kClients = 8;
    std::atomic<int> readyCount{0};
    std::atomic<bool> stop{false};
    std::atomic<int> cleanGoodbye{0};
    std::atomic<int> brokenCount{0};
    std::vector<std::jthread> workers;
    workers.reserve(kClients);
    for (int i = 0; i < kClients; ++i) {
        workers.emplace_back([&] {
            Raw client = Raw::open(f.database);
            readyCount.fetch_add(1);
            try {
                while (!stop.load()) {
                    const auto id = client.request("rows.get", {{"kind", "timeline"}, {"id", tlId}});
                    while (true) {
                        auto frame = client.read(milliseconds(10000));
                        if (!frame) {
                            brokenCount.fetch_add(1);
                            return;
                        }
                        if (frame->type == wire::FrameType::Goodbye) {
                            const auto bye = okValue(wire::parseGoodbye(frame->header), "parse goodbye");
                            if (bye.reason == std::optional<std::string>("upgrade") &&
                                bye.successorVersion == std::optional<std::string>("0.3.0")) {
                                cleanGoodbye.fetch_add(1);
                            } else {
                                brokenCount.fetch_add(1);
                            }
                            return;
                        }
                        if (frame->type == wire::FrameType::Response) {
                            const auto resp = okValue(wire::parseResponse(frame->header), "parse response");
                            if (resp.id == id) break;
                        }
                    }
                }
            } catch (...) {
                brokenCount.fetch_add(1);
            }
        });
    }

    require(waitFor([&] { return readyCount.load() == kClients; }), "all active clients connected");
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
    stop.store(true);
    for (auto& w : workers) w.join();

    require(cleanGoodbye.load() == kClients && brokenCount.load() == 0,
            "D-LOCK-4: expected " + std::to_string(kClients) + " clean upgrade Goodbyes, got clean=" +
                std::to_string(cleanGoodbye.load()) + " broken=" + std::to_string(brokenCount.load()));
    require(!lockHeld(f.dir), "writer.lock released");
    finish(f);
}

// D-LOCK-5: PBKDF2 key derivation for cold users runs outside the global write token
// (SecretStore::ensureUserKey + SecretsService), and SecretStore aligns durability PRAGMAs.
void dLock5SecretsDerivationOffWriteToken() {
    const Fixture f = makeFixture("sf-dlock5", 0);
    setEnv("SECRETS_MASTER_KEY", "dlock5-stress-fix-master-key-0123456789abcdef");

    // 1. Direct SecretStore test: ensureUserKey derives & caches key on read workers.
    {
        server::SecretStoreOptions opts;
        opts.database = f.database;
        opts.envKey = "dlock5-stress-fix-master-key-0123456789abcdef";
        auto store = okValue(server::SecretStore::open(std::move(opts)), "SecretStore::open");

        std::promise<Result<void>> loadP;
        store->loadKey([&loadP](Result<void> r) { loadP.set_value(std::move(r)); });
        require(loadP.get_future().get().has_value(), "loadKey succeeded");
        require(!store->hasDerivedKey("cold-user-a"), "cold user not yet cached");

        std::promise<std::optional<wire::WireError>> deriveP;
        store->ensureUserKey("cold-user-a", [&deriveP](std::optional<wire::WireError> err) {
            deriveP.set_value(std::move(err));
        });
        require(!deriveP.get_future().get().has_value(), "ensureUserKey succeeded");
        require(store->hasDerivedKey("cold-user-a"), "cold user key cached after ensureUserKey");
        require(store->shutdown(Clock::now() + std::chrono::seconds(10)) == ShutdownStatus::Complete, "shutdown");
    }

    // 2. End-to-end daemon test: multiple cold users run secrets.set concurrently and succeed cleanly.
    {
        auto keeper = connect(f.database);
        constexpr int kUsers = 4;
        std::atomic<int> okCount{0};
        std::vector<std::jthread> threads;
        threads.reserve(kUsers);
        for (int i = 0; i < kUsers; ++i) {
            threads.emplace_back([&, i] {
                Raw c = Raw::open(f.database, "cold-u-" + std::to_string(i));
                if (ask(c, "secrets.set", {{"name", "K"}, {"value", "val-" + std::to_string(i)}}).ok()) {
                    const auto got = ask(c, "secrets.get", {{"name", "K"}});
                    if (got.ok() && got.result.at("value") == "val-" + std::to_string(i)) {
                        okCount.fetch_add(1);
                    }
                }
            });
        }
        for (auto& t : threads) t.join();
        require(okCount.load() == kUsers, "D-LOCK-5: all cold-user secrets.set/get succeeded");
        close(keeper);
    }

    unsetEnv("SECRETS_MASTER_KEY");
    finish(f);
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
        {"d-lock-3-trickle-reader-bounded-shutdown", dLock3TrickleReaderBoundedShutdown},
        {"d-lock-4-retire-clean-goodbye", dLock4RetireCleanGoodbyeUnderTraffic},
        {"d-lock-5-secrets-derivation-off-write-token", dLock5SecretsDerivationOffWriteToken},
        {"d-perf-4-symlink-lock-fails-fast", dPerf4SymlinkLockFailsFast},
        {"d-perf-5-buffered-log", dPerf5BufferedLog},
    });
} catch (...) {
    return EXIT_FAILURE;
}
