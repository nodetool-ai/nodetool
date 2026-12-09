#include "daemon_test.h"

#include "save_sql.h"
#include "store_common.h"
#include "trigger_cron.h"
#include "trigger_service.h"
#include "trigger_store.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace dt;
namespace triggers = nodetool::daemon::server::triggers;
using nodetool::daemon::server::TriggerJobResult;
using nodetool::daemon::server::TriggerJobSpec;
using nodetool::daemon::server::TriggerRpcOutcome;
using nodetool::daemon::server::TriggerService;

namespace {

std::int64_t mustIso(std::string_view iso) {
    const auto parsed = triggers::parseIsoMs(iso);
    require(parsed.has_value(), "failed to parse ISO timestamp: " + std::string(iso));
    return *parsed;
}

void createEmptyDb(const fs::path& path) {
    sqlite3* raw = nullptr;
    require(sqlite3_open_v2(path.string().c_str(), &raw, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr) == SQLITE_OK,
            "sqlite3_open_v2 create failed");
    sqlite3_close(raw);
}

void createTriggerTables(sqlite3* db) {
    const char* ddl = R"SQL(
        CREATE TABLE IF NOT EXISTS nodetool_workflows (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL,
            project_id TEXT NOT NULL DEFAULT 'default',
            name TEXT NOT NULL DEFAULT '',
            graph TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS trigger_registrations (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL,
            workflow_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            config_json TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            cursor TEXT,
            last_fired_at TEXT,
            last_error TEXT,
            disabled_reason TEXT,
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            run_count INTEGER NOT NULL DEFAULT 0,
            expires_at TEXT,
            max_runs INTEGER,
            supervise INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_trigger_reg_workflow_node ON trigger_registrations(workflow_id, node_id);
        CREATE TABLE IF NOT EXISTS trigger_inputs (
            id TEXT PRIMARY KEY NOT NULL,
            input_id TEXT NOT NULL UNIQUE,
            run_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            payload_json TEXT,
            processed INTEGER NOT NULL DEFAULT 0,
            processed_at TEXT,
            cursor TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS nodetool_jobs (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL DEFAULT '',
            job_type TEXT DEFAULT 'workflow',
            status TEXT,
            workflow_id TEXT DEFAULT '',
            project_id TEXT NOT NULL DEFAULT 'default',
            name TEXT,
            started_at TEXT,
            finished_at TEXT,
            completed_at TEXT,
            failed_at TEXT,
            created_at TEXT,
            updated_at TEXT,
            graph TEXT,
            params TEXT,
            error TEXT,
            error_message TEXT
        );
        CREATE TABLE IF NOT EXISTS run_events (
            id TEXT PRIMARY KEY NOT NULL,
            run_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            event_type TEXT NOT NULL,
            event_time TEXT NOT NULL,
            node_id TEXT,
            payload TEXT
        );
    )SQL";
    require(nodetool::daemon::server::savesql::exec(db, ddl), std::string("DDL failed: ") + sqlite3_errmsg(db));
}

void insertWorkflowRow(sqlite3* db, const std::string& id, const std::string& userId, const std::string& name, const Json& graph) {
    nodetool::daemon::server::savesql::Statement ins(
        db, "INSERT INTO nodetool_workflows (id, user_id, project_id, name, graph, created_at, updated_at) VALUES (?, ?, 'default', ?, ?, ?, ?)");
    const std::string now = triggers::isoFromMs(mustIso("2026-01-01T00:00:00.000Z"));
    require(ins.text(id).text(userId).text(name).text(graph.dump()).text(now).text(now).done(), "insert workflow failed");
}

TriggerRpcOutcome syncRpc(std::function<void(std::function<void(TriggerRpcOutcome)>)> fn) {
    std::mutex m;
    std::condition_variable cv;
    bool ready = false;
    TriggerRpcOutcome out;
    fn([&](TriggerRpcOutcome res) {
        {
            const std::lock_guard lock(m);
            out = std::move(res);
            ready = true;
        }
        cv.notify_one();
    });
    std::unique_lock lock(m);
    cv.wait(lock, [&] { return ready; });
    return out;
}

void testCronAndTimezones() {
    require(!triggers::cronExprError("0 8 * * 1-5").has_value(), "valid weekday cron");
    require(triggers::cronExprError("0 8 * *").has_value(), "4-field cron rejected");
    require(triggers::cronExprError("60 8 * * *").has_value(), "minute 60 rejected");
    require(triggers::cronExprError("*/0 * * * *").has_value(), "zero step rejected");
    require(!triggers::cronTimezoneError("UTC").has_value(), "UTC tz valid");
    require(triggers::cronTimezoneError("Mars/Olympus_Mons").has_value(), "bogus tz rejected");

    // Weekday 08:00 UTC: Friday 2026-01-02T08:00:00Z -> Monday 2026-01-05T08:00:00Z.
    const auto fri = mustIso("2026-01-02T08:00:00.000Z");
    const auto mon = triggers::nextCronFireMs("0 8 * * 1-5", "UTC", fri);
    require(mon.has_value(), "weekday cron next fire");
    require(triggers::isoFromMs(*mon) == "2026-01-05T08:00:00.000Z", "expected Monday 08:00Z, got " + triggers::isoFromMs(*mon));

    // Named timezone Europe/Berlin (CET = UTC+1 in January, CEST = UTC+2 in July).
    if (!triggers::cronTimezoneError("Europe/Berlin").has_value()) {
        const auto janAfter = mustIso("2026-01-10T06:00:00.000Z");
        const auto janFire = triggers::nextCronFireMs("0 8 * * *", "Europe/Berlin", janAfter);
        require(janFire.has_value() && triggers::isoFromMs(*janFire) == "2026-01-10T07:00:00.000Z",
                "Berlin winter 08:00 CET = 07:00Z, got " + (janFire ? triggers::isoFromMs(*janFire) : "nullopt"));

        const auto julAfter = mustIso("2026-07-10T05:00:00.000Z");
        const auto julFire = triggers::nextCronFireMs("0 8 * * *", "Europe/Berlin", julAfter);
        require(julFire.has_value() && triggers::isoFromMs(*julFire) == "2026-07-10T06:00:00.000Z",
                "Berlin summer 08:00 CEST = 06:00Z, got " + (julFire ? triggers::isoFromMs(*julFire) : "nullopt"));

        // DST spring-forward in America/New_York on 2026-03-08 (02:00 jumps to 03:00 EDT = UTC-4).
        if (!triggers::cronTimezoneError("America/New_York").has_value()) {
            const auto nyBefore = mustIso("2026-03-08T06:30:00.000Z"); // 01:30 EST
            const auto nyFixed = triggers::nextCronFireMs("30 2 * * *", "America/New_York", nyBefore);
            require(nyFixed.has_value() && triggers::isoFromMs(*nyFixed) == "2026-03-08T07:00:00.000Z",
                    "NY spring-forward fixed 02:30 runs at 03:00 EDT (07:00Z), got " + (nyFixed ? triggers::isoFromMs(*nyFixed) : "nullopt"));

            const auto nyWild = triggers::nextCronFireMs("30 * * * *", "America/New_York", nyBefore);
            require(nyWild.has_value() && triggers::isoFromMs(*nyWild) == "2026-03-08T07:30:00.000Z",
                    "NY spring-forward wildcard :30 skips missing 02:30 to 03:30 EDT (07:30Z), got " +
                        (nyWild ? triggers::isoFromMs(*nyWild) : "nullopt"));
        }
    }

    // Interval timing (emit_on_start defaults to true -> immediate; emit_on_start=false -> +interval).
    triggers::ScheduleRowView reg;
    reg.kind = "schedule";
    reg.config = Json{{"interval_seconds", 60}, {"emit_on_start", false}};
    reg.enabled = true;
    reg.createdAt = "2026-01-01T00:00:00.000Z";
    const auto nextIso = triggers::nextFireAtIso(reg);
    require(nextIso.has_value() && *nextIso == "2026-01-01T00:01:00.000Z", "interval next fire");
    reg.enabled = false;
    require(!triggers::nextFireAtIso(reg).has_value(), "disabled schedule has no next fire");
}

void testRegistrationSync() {
    const fs::path dir = freshDir("triggers-sync");
    const fs::path dbPath = dir / "test.sqlite3";
    createEmptyDb(dbPath);
    std::string err;
    auto db = nodetool::daemon::server::store::openDb(dbPath, false, &err);
    require(db != nullptr, "openDb failed: " + err);
    createTriggerTables(db.get());

    const std::string wfId = hex32();
    const Json graph{
        {"nodes",
         Json::array({
             {{"id", "n-cron"}, {"type", "nodetool.triggers.ScheduleTrigger"}, {"data", Json::object()}},
             {{"id", "n-int"}, {"type", "nodetool.triggers.IntervalTrigger"}, {"data", {{"interval_seconds", 30}}}},
             {{"id", "n-fw"}, {"type", "nodetool.triggers.FileWatchTrigger"}, {"data", {{"path", dir.string()}}}},
             {{"id", "n-man"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}},
             {{"id", "n-wh"}, {"type", "nodetool.triggers.WebhookTrigger"}, {"data", Json::object()}},
         })},
        {"edges", Json::array()},
    };
    insertWorkflowRow(db.get(), wfId, "1", "Multi Trigger", graph);

    const auto t0 = mustIso("2026-05-01T10:00:00.000Z");
    require(triggers::syncWorkflowTriggers(db.get(), "1", wfId, graph.dump(), t0), "initial sync");

    const Json listed = triggers::listByWorkflow(db.get(), "1", wfId, t0);
    require(listed.at("triggers").size() == 5, "5 trigger rows synced");

    std::string cronId;
    std::string whToken;
    std::string whSecret;
    for (const auto& t : listed.at("triggers")) {
        require(!t.at("enabled").get<bool>(), "new trigger rows start disabled");
        if (t.at("node_id") == "n-cron") {
            cronId = t.at("id").get<std::string>();
            require(t.at("cron_expr") == "0 8 * * 1-5", "cron default expr");
            require(t.at("cron_tz") == "UTC", "cron default tz");
        } else if (t.at("node_id") == "n-wh") {
            whToken = t.at("webhook_token").get<std::string>();
            whSecret = t.at("webhook_secret").get<std::string>();
            require(whToken.size() == 48 && whSecret.size() == 64, "webhook token/secret sizes");
        }
    }

    // Arm cron trigger, then re-sync: enabled must persist & webhook secrets must NOT rotate.
    (void)triggers::startTrigger(db.get(), "1", cronId, t0);
    require(triggers::syncWorkflowTriggers(db.get(), "1", wfId, graph.dump(), t0 + 1000), "re-sync");
    const Json listed2 = triggers::listByWorkflow(db.get(), "1", wfId, t0 + 1000);
    for (const auto& t : listed2.at("triggers")) {
        if (t.at("node_id") == "n-cron") require(t.at("enabled").get<bool>(), "enabled preserved across save");
        if (t.at("node_id") == "n-wh") {
            require(t.at("webhook_token") == whToken, "webhook token not rotated");
            require(t.at("webhook_secret") == whSecret, "webhook secret not rotated");
        }
    }

    // Invalid cron disarms and sets last_error; removing a node deletes its row.
    const Json badGraph{
        {"nodes", Json::array({{{"id", "n-cron"}, {"type", "nodetool.triggers.ScheduleTrigger"}, {"data", {{"cron_expr", "99 * * * *"}}}}})},
        {"edges", Json::array()},
    };
    require(triggers::syncWorkflowTriggers(db.get(), "1", wfId, badGraph.dump(), t0 + 2000), "bad cron sync");
    const Json listed3 = triggers::listByWorkflow(db.get(), "1", wfId, t0 + 2000);
    require(listed3.at("triggers").size() == 1, "removed trigger nodes deleted");
    require(!listed3.at("triggers").at(0).at("enabled").get<bool>(), "invalid cron disarmed");
    require(listed3.at("triggers").at(0).at("last_error").get<std::string>().starts_with("Schedule not armed: "), "invalid cron error recorded");

    db.reset();
    fs::remove_all(dir);
}

void testSchedulerFileWatchAndDispatcher() {
    const fs::path dir = freshDir("triggers-service");
    const fs::path dbPath = dir / "test.sqlite3";
    createEmptyDb(dbPath);
    const fs::path watchDir = dir / "watched";
    fs::create_directories(watchDir);

    std::atomic<std::int64_t> fakeNow{mustIso("2026-06-01T12:00:00.000Z")};
    {
        std::string err;
        auto db = nodetool::daemon::server::store::openDb(dbPath, false, &err);
        require(db != nullptr, "openDb failed");
        createTriggerTables(db.get());

        // 1) Interval workflow
        const Json intGraph{
            {"nodes",
             Json::array({{{"id", "int-1"},
                           {"type", "nodetool.triggers.IntervalTrigger"},
                           {"data", {{"interval_seconds", 10}, {"emit_on_start", false}}}}})},
            {"edges", Json::array()},
        };
        insertWorkflowRow(db.get(), "wf-int", "1", "Interval WF", intGraph);
        require(triggers::syncWorkflowTriggers(db.get(), "1", "wf-int", intGraph.dump(), fakeNow.load()), "sync int");

        // 2) Manual workflow
        const Json manGraph{
            {"nodes", Json::array({{{"id", "man-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
            {"edges", Json::array()},
        };
        insertWorkflowRow(db.get(), "wf-man", "1", "Manual WF", manGraph);
        require(triggers::syncWorkflowTriggers(db.get(), "1", "wf-man", manGraph.dump(), fakeNow.load()), "sync man");

        // 3) FileWatch workflow with glob, ignore, catch_up
        const Json fwGraph{
            {"nodes",
             Json::array({{{"id", "fw-1"},
                           {"type", "nodetool.triggers.FileWatchTrigger"},
                           {"data",
                            {{"path", watchDir.string()},
                             {"patterns", Json::array({"*.txt"})},
                             {"ignore_patterns", Json::array({"skip.txt"})},
                             {"catch_up", true}}}}})},
            {"edges", Json::array()},
        };
        insertWorkflowRow(db.get(), "wf-fw", "1", "FileWatch WF", fwGraph);
        require(triggers::syncWorkflowTriggers(db.get(), "1", "wf-fw", fwGraph.dump(), fakeNow.load()), "sync fw");

        // 4) Concurrency & failure workflow
        const Json skipGraph{
            {"nodes", Json::array({{{"id", "skip-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "skip"}}}}})},
            {"edges", Json::array()},
        };
        insertWorkflowRow(db.get(), "wf-skip", "1", "Skip WF", skipGraph);
        require(triggers::syncWorkflowTriggers(db.get(), "1", "wf-skip", skipGraph.dump(), fakeNow.load()), "sync skip");

        const Json queueGraph{
            {"nodes", Json::array({{{"id", "q-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "queue"}}}}})},
            {"edges", Json::array()},
        };
        insertWorkflowRow(db.get(), "wf-queue", "1", "Queue WF", queueGraph);
        require(triggers::syncWorkflowTriggers(db.get(), "1", "wf-queue", queueGraph.dump(), fakeNow.load()), "sync queue");
    }

    // Injectable job runner with optional gating/failure control.
    struct RunnerState {
        std::mutex mutex;
        std::condition_variable cv;
        std::vector<TriggerJobSpec> ran;
        bool failNext = false;
        bool blockNext = false;
        bool jobEntered = false;
        int concurrent = 0;
        int maxConcurrent = 0;
    };
    auto runnerState = std::make_shared<RunnerState>();

    TriggerService::Options opts;
    opts.database = dbPath;
    opts.dataDir = dir;
    opts.backgroundSweeps = false;
    opts.nowMs = [&] { return fakeNow.load(); };
    opts.jobRunner = [runnerState](const TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) -> TriggerJobResult {
        bool shouldFail = false;
        bool shouldBlock = false;
        {
            const std::lock_guard lock(runnerState->mutex);
            runnerState->ran.push_back(spec);
            runnerState->concurrent += 1;
            runnerState->maxConcurrent = std::max(runnerState->maxConcurrent, runnerState->concurrent);
            shouldFail = runnerState->failNext;
            shouldBlock = runnerState->blockNext;
            runnerState->jobEntered = true;
        }
        runnerState->cv.notify_all();

        if (shouldBlock) {
            std::unique_lock lock(runnerState->mutex);
            while (runnerState->blockNext && !cancelFlag.load(std::memory_order_relaxed)) {
                runnerState->cv.wait_for(lock, milliseconds(20));
            }
        }

        {
            const std::lock_guard lock(runnerState->mutex);
            runnerState->concurrent -= 1;
        }
        runnerState->cv.notify_all();

        if (cancelFlag.load(std::memory_order_relaxed)) return TriggerJobResult{"cancelled", std::nullopt};
        if (shouldFail) return TriggerJobResult{"failed", "simulated workflow failure"};
        return TriggerJobResult{"completed", std::nullopt};
    };

    auto svcRes = TriggerService::open(std::move(opts));
    require(svcRes.has_value(), "TriggerService::open failed");
    auto svc = std::move(svcRes).value();
    require(!svc->hasActiveWork(), "no active work initially");

    // --- 1) Interval schedule ---
    const auto intList = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-int", std::move(cb)); }).payload);
    const std::string intId = intList.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", intId, std::move(cb)); }).error.has_value(), "start interval trigger");
    require(svc->hasActiveWork(), "hasActiveWork true when trigger armed");

    // Before 10s elapsed -> no tick.
    fakeNow.fetch_add(5000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.empty(), "no tick before interval elapses");

    // At +11s -> 1 tick fires with is_first_run = true.
    fakeNow.fetch_add(6000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 1, "interval fired once");
    require(runnerState->ran[0].params.at("is_first_run").get<bool>() == true, "first run flag");
    require(runnerState->ran[0].triggerEvent.at("payload").at("source") == "schedule", "schedule payload");

    // Second sweep at same timestamp -> idempotent (no duplicate tick).
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 1, "idempotent sweep");

    // Advance +11s -> 2nd tick with is_first_run = false.
    fakeNow.fetch_add(11000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 2, "interval fired twice");
    require(runnerState->ran[1].params.at("is_first_run").get<bool>() == false, "second run is_first_run false");
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", intId, std::move(cb)); });

    // --- 2) Manual fire + idempotency + disabled refusal ---
    const auto manList = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-man", std::move(cb)); }).payload);
    const std::string manId = manList.at("triggers").at(0).at("id").get<std::string>();
    const auto fireDisabled = syncRpc([&](auto cb) { svc->fireTrigger("1", manId, Json{{"k", 1}}, std::nullopt, std::move(cb)); });
    require(fireDisabled.error.has_value(), "firing disabled trigger refused");

    (void)syncRpc([&](auto cb) { svc->startTrigger("1", manId, std::move(cb)); });
    const auto fireOk = syncRpc([&](auto cb) { svc->fireTrigger("1", manId, Json{{"msg", "hi"}}, std::string("idem-1"), std::move(cb)); });
    require(!fireOk.error.has_value(), "manual fire ok");
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 3, "manual fire ran");
    require(runnerState->ran.back().triggerEvent.at("payload").at("msg") == "hi", "manual payload passed");

    const auto fireDup = syncRpc([&](auto cb) { svc->fireTrigger("1", manId, Json{{"msg", "hi"}}, std::string("idem-1"), std::move(cb)); });
    require(fireDup.error.has_value() && fireDup.error->code == wire::ErrorCode::Conflict, "duplicate idempotency key refused");

    // --- 3) Auto-disable after 5 consecutive failures ---
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->failNext = true;
    }
    for (int i = 0; i < 5; ++i) {
        const auto f = syncRpc([&](auto cb) { svc->fireTrigger("1", manId, Json::object(), std::nullopt, std::move(cb)); });
        require(!f.error.has_value(), "failure run " + std::to_string(i));
        svc->waitForIdleForTest();
    }
    const auto afterFails = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-man", std::move(cb)); }).payload);
    const auto& manReg = afterFails.at("triggers").at(0);
    require(!manReg.at("enabled").get<bool>(), "auto-disabled after 5 failures");
    require(manReg.at("disabled_reason") == "failures", "disabled_reason == failures");
    require(manReg.at("consecutive_failures").get<int>() == 5, "consecutive_failures == 5");
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->failNext = false;
    }

    // --- 4) File watch + patterns + ignore + catch-up cursor ---
    const auto fwList = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-fw", std::move(cb)); }).payload);
    const std::string fwId = fwList.at("triggers").at(0).at("id").get<std::string>();
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); });
    const std::size_t beforeFw = runnerState->ran.size();
    svc->runSweepNowForTest(); // baseline snapshot
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == beforeFw, "baseline does not fire");

    {
        std::ofstream(watchDir / "hello.txt") << "hello";
        std::ofstream(watchDir / "skip.txt") << "ignored";
        std::ofstream(watchDir / "other.bin") << "wrong ext";
    }
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == beforeFw + 1, "file watch fired only for hello.txt");
    require(runnerState->ran.back().triggerEvent.at("payload").at("event") == "created", "created event");

    // Stop persists catch_up cursor; create offline.txt while stopped; restart catches up!
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", fwId, std::move(cb)); });
    {
        std::ofstream(watchDir / "offline.txt") << "created while stopped";
    }
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); });
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == beforeFw + 2, "catch_up fired for offline.txt");
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", fwId, std::move(cb)); });

    // --- 5) Concurrency: skip + cancel active job ---
    const auto skipList = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-skip", std::move(cb)); }).payload);
    const std::string skipId = skipList.at("triggers").at(0).at("id").get<std::string>();
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", skipId, std::move(cb)); });
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = true;
        runnerState->jobEntered = false;
    }
    const auto firstSkip = syncRpc([&](auto cb) { svc->fireTrigger("1", skipId, Json{{"n", 1}}, std::nullopt, std::move(cb)); });
    require(!firstSkip.error.has_value(), "first skip fire ok");
    const std::string runningJobId = Json::parse(firstSkip.payload).at("job_id").get<std::string>();
    {
        std::unique_lock lock(runnerState->mutex);
        require(runnerState->cv.wait_for(lock, milliseconds(3000), [&] { return runnerState->jobEntered; }), "job entered");
    }
    // Second fire while first is running -> refused/skipped under `skip` policy.
    const auto secondSkip = syncRpc([&](auto cb) { svc->fireTrigger("1", skipId, Json{{"n", 2}}, std::nullopt, std::move(cb)); });
    require(secondSkip.error.has_value() && secondSkip.error->code == wire::ErrorCode::Conflict, "skip policy dropped overlapping run");

    // Cancel active job via cancelJob RPC!
    const auto cancelled = syncRpc([&](auto cb) { svc->cancelJob("1", runningJobId, std::move(cb)); });
    require(!cancelled.error.has_value(), "cancelJob succeeded");
    require(Json::parse(cancelled.payload).at("status") == "cancelled", "job status cancelled");
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = false;
    }
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", skipId, std::move(cb)); });

    // --- 6) Concurrency: queue ---
    const auto qList = Json::parse(syncRpc([&](auto cb) { svc->listByWorkflow("1", "wf-queue", std::move(cb)); }).payload);
    const std::string qId = qList.at("triggers").at(0).at("id").get<std::string>();
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", qId, std::move(cb)); });
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = true;
        runnerState->jobEntered = false;
        runnerState->maxConcurrent = 0;
    }
    const std::size_t beforeQ = runnerState->ran.size();
    const auto q1 = syncRpc([&](auto cb) { svc->fireTrigger("1", qId, Json{{"seq", 1}}, std::nullopt, std::move(cb)); });
    require(!q1.error.has_value(), "queue job 1 started");
    {
        std::unique_lock lock(runnerState->mutex);
        require(runnerState->cv.wait_for(lock, milliseconds(3000), [&] { return runnerState->jobEntered; }), "queue job 1 entered");
    }
    // Fire job 2 asynchronously while job 1 is blocked.
    std::mutex q2m;
    std::condition_variable q2cv;
    bool q2Done = false;
    TriggerRpcOutcome q2Outcome;
    svc->fireTrigger("1", qId, Json{{"seq", 2}}, std::nullopt, [&](TriggerRpcOutcome res) {
        {
            const std::lock_guard lock(q2m);
            q2Outcome = std::move(res);
            q2Done = true;
        }
        q2cv.notify_one();
    });
    std::this_thread::sleep_for(milliseconds(80));
    require(runnerState->ran.size() == beforeQ + 1, "queue job 2 waits while job 1 runs");

    // Release job 1 -> job 2 automatically drains and runs sequentially.
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = false;
    }
    runnerState->cv.notify_all();
    {
        std::unique_lock lock(q2m);
        require(q2cv.wait_for(lock, milliseconds(5000), [&] { return q2Done; }), "queue job 2 accepted");
        require(!q2Outcome.error.has_value(), "queue job 2 succeeded");
    }
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == beforeQ + 2, "both queued jobs ran");
    require(runnerState->maxConcurrent == 1, "queue never exceeded concurrency 1");

    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", qId, std::move(cb)); });
    require(!svc->hasActiveWork(), "no active work after stopping all triggers");
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete, "clean shutdown");
    svc.reset();
    fs::remove_all(dir);
}

void testDaemonEndToEndAndIdleInhibit() {
    const Fixture f = makeFixture("triggers-e2e", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "800", "--trigger-sweep-ms", "100"});

    // Confirm triggers.v1 capability is advertised.
    require(client->supports(wire::capability::kTriggers), "daemon advertises triggers.v1");

    // Create a workflow containing a ManualTrigger through documents.create.
    const Json wfBody{
        {"name", "Triggered E2E Workflow"},
        {"graph",
         {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const auto created = okValue(client->call("documents.create", {{"kind", "workflow"}}, bytes(wfBody.dump())).wait(), "create workflow");
    const std::string wfId = created.result.at("id").get<std::string>();

    // Trigger registration should be synced automatically on create.
    const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow");
    require(listed.result.at("triggers").size() == 1, "1 trigger synced on documents.create");
    const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
    require(!listed.result.at("triggers").at(0).at("enabled").get<bool>(), "trigger starts disabled");

    // Arm the trigger through jobs.triggerStart.
    const auto started = okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "jobs.triggerStart");
    require(started.result.at("enabled").get<bool>(), "trigger started");

    // Confirm jobs.triggersRunning lists it and daemon.status reports triggersActive: true.
    const auto running = okValue(client->call("jobs.triggersRunning").wait(), "jobs.triggersRunning");
    require(running.result.at("triggers").size() == 1, "jobs.triggersRunning reports armed trigger");
    const Json st1 = status(*client);
    require(st1.at("triggersActive").get<bool>() == true, "status reports triggersActive == true");
    const std::string instance1 = st1.at("instanceId").get<std::string>();

    // Disconnect client and wait longer than 800ms idle timeout -> daemon must stay alive!
    close(client);
    std::this_thread::sleep_for(milliseconds(1400));
    require(lockHeld(f.dir), "daemon stayed alive with armed trigger");

    auto optNoStart = options(f.database, "1");
    optNoStart.startOnDemand = false;
    auto client2 = okValue(Client::connect(optNoStart), "reconnect to kept-alive daemon");
    const Json st2 = status(*client2);
    require(st2.at("instanceId").get<std::string>() == instance1, "same daemon instance stayed alive");

    // Stop the trigger and disconnect -> daemon must idle-exit cleanly!
    (void)okValue(client2->call("jobs.triggerStop", {{"id", regId}}).wait(), "jobs.triggerStop");
    const Json st3 = status(*client2);
    require(st3.at("triggersActive").get<bool>() == false, "status reports triggersActive == false");
    close(client2);

    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "daemon idle-exited after trigger stopped");
    finish(f);
}

void testRealGraphRunnerSubprocess() {
    const fs::path runner = TriggerService::discoverGraphRunner();
    if (runner.empty()) {
        std::cout << "SKIP testRealGraphRunnerSubprocess (nodetool-graph-runner not found)\n";
        return;
    }

    const Fixture f = makeFixture("triggers-real-runner", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "5000", "--trigger-sweep-ms", "200", "--graph-runner", runner.string()});

    // Workflow with a ManualTrigger node (valid runnable graph).
    const Json wfBody{
        {"name", "Real Runner Trigger Workflow"},
        {"graph",
         {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const auto created = okValue(client->call("documents.create", {{"kind", "workflow"}}, bytes(wfBody.dump())).wait(), "create workflow");
    const std::string wfId = created.result.at("id").get<std::string>();

    const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow");
    const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
    (void)okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "jobs.triggerStart");

    const auto fired = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"ping", "pong"}}}}).wait(), "triggers.fire");
    const std::string jobId = fired.result.at("job_id").get<std::string>();
    require(!jobId.empty(), "triggers.fire returned job_id");

    // Wait for the real nodetool-graph-runner child process to finish and settle the job.
    std::string finalStatus;
    std::string finalError;
    const bool settled = waitFor([&] {
        const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", jobId}}).wait();
        if (!jobReply) return false;
        const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
        if (!row.is_object()) return false;
        finalStatus = row.value("status", std::string());
        if (row.contains("error") && row["error"].is_string()) finalError = row["error"].get<std::string>();
        return finalStatus == "completed" || finalStatus == "failed" || finalStatus == "cancelled";
    }, milliseconds(20000));
    require(settled, "real graph-runner job did not settle in time (last status=" + finalStatus + ")");
    require(finalStatus == "completed", "expected completed job, got status=" + finalStatus + " error=" + finalError);

    // Registration should have run_count == 1 and last_error == null.
    const auto after = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow after");
    require(after.result.at("triggers").at(0).at("run_count").get<int>() == 1, "run_count incremented to 1");
    require(after.result.at("triggers").at(0).at("last_error").is_null(), "last_error cleared");

    (void)okValue(client->call("jobs.triggerStop", {{"id", regId}}).wait(), "jobs.triggerStop");
    close(client);
    finish(f);
}

} // namespace

int main() {
    try {
        testCronAndTimezones();
        std::cout << "PASS testCronAndTimezones\n";
        testRegistrationSync();
        std::cout << "PASS testRegistrationSync\n";
        testSchedulerFileWatchAndDispatcher();
        std::cout << "PASS testSchedulerFileWatchAndDispatcher\n";
        testDaemonEndToEndAndIdleInhibit();
        std::cout << "PASS testDaemonEndToEndAndIdleInhibit\n";
        testRealGraphRunnerSubprocess();
        std::cout << "PASS testRealGraphRunnerSubprocess\n";
    } catch (const std::exception& ex) {
        std::cerr << "FAIL: " << ex.what() << '\n';
        return 1;
    }
    return 0;
}
