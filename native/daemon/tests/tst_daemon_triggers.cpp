#include "daemon_test.h"

#include "folder_lock.h"
#include "nodetool/daemon/wire/paths.h"
#include "save_sql.h"
#include "scheduler_service.h"
#include "scheduler_store.h"
#include "store_common.h"
#include "trigger_cron.h"
#include "trigger_store.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#if !defined(_WIN32)
#include <csignal>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

using namespace dt;
namespace triggers = nodetool::daemon::server::triggers;
namespace sched = nodetool::daemon::scheduler;

namespace {

std::string gSelfExe;

#if !defined(_WIN32)
std::int64_t readLockPid(const fs::path& lockPath) {
    std::ifstream in(lockPath);
    std::int64_t pid = 0;
    if (in >> pid && pid > 0) return pid;
    return 0;
}

// Ensures a directly forked child daemon is stopped and reaped if an assertion throws,
// preventing orphaned daemons from holding CTest stdout/stderr pipes open until timeout.
class ChildProcessReaper {
public:
    explicit ChildProcessReaper(pid_t pid) noexcept : m_pid(pid) {}
    ChildProcessReaper(const ChildProcessReaper&) = delete;
    ChildProcessReaper& operator=(const ChildProcessReaper&) = delete;
    ~ChildProcessReaper() {
        if (m_pid > 0) {
            (void)::kill(m_pid, SIGTERM);
            for (int i = 0; i < 40; ++i) {
                int status = 0;
                if (::waitpid(m_pid, &status, WNOHANG) == m_pid) {
                    m_pid = -1;
                    return;
                }
                std::this_thread::sleep_for(milliseconds(25));
            }
            (void)::kill(m_pid, SIGKILL);
            int status = 0;
            (void)::waitpid(m_pid, &status, 0);
            m_pid = -1;
        }
    }

    void waitCleanly() noexcept {
        if (m_pid > 0) {
            int status = 0;
            (void)::waitpid(m_pid, &status, 0);
            m_pid = -1;
        }
    }

private:
    pid_t m_pid = -1;
};
#endif

std::int64_t mustIso(std::string_view iso) {
    const auto parsed = triggers::parseIsoMs(iso);
    require(parsed.has_value(), "failed to parse ISO timestamp: " + std::string(iso));
    return *parsed;
}

sched::TriggerRpcOutcome syncRpc(std::function<void(std::function<void(sched::TriggerRpcOutcome)>)> fn) {
    // Shared between syncRpc and the async completion callback so the mutex and
    // condition variable stay alive until notify_one() completes (native rules #1, #12).
    struct State {
        std::mutex m;
        std::condition_variable cv;
        bool ready = false;
        sched::TriggerRpcOutcome out;
    };
    auto state = std::make_shared<State>();
    fn([state](sched::TriggerRpcOutcome res) {
        const std::lock_guard lock(state->m);
        state->out = std::move(res);
        state->ready = true;
        state->cv.notify_one();
    });
    std::unique_lock lock(state->m);
    state->cv.wait(lock, [&] { return state->ready; });
    return std::move(state->out);
}

std::size_t countLines(const fs::path& file) {
    std::ifstream in(file);
    if (!in) return 0;
    std::size_t count = 0;
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty()) ++count;
    }
    return count;
}

#if !defined(_WIN32)
fs::path writeExecutableScript(const fs::path& path, const std::string& content) {
    {
        std::ofstream out(path, std::ios::binary | std::ios::trunc);
        require(static_cast<bool>(out), "failed to write script " + path.string());
        out << content;
        out.flush();
        require(static_cast<bool>(out), "failed to flush script " + path.string());
    }
    require(::chmod(path.c_str(), 0755) == 0, "chmod 0755 failed for " + path.string());
    return path;
}
#endif

fs::path makeDummyGraphRunner(const fs::path& dir, const std::string& baseName) {
    fs::create_directories(dir);
#if !defined(_WIN32)
    const fs::path runner = writeExecutableScript(dir / (baseName + ".sh"), "#!/bin/sh\nexit 0\n");
#else
    const fs::path runner = dir / (baseName + ".cmd");
    {
        std::ofstream out(runner, std::ios::binary | std::ios::trunc);
        require(static_cast<bool>(out), "failed to write runner " + runner.string());
        out << "@exit /b 0\r\n";
    }
#endif
    {
        std::ofstream out(dir / "guest.js", std::ios::binary | std::ios::trunc);
        require(static_cast<bool>(out), "failed to write guest.js in " + dir.string());
        out << "// dummy guest bundle for trigger tests\n";
    }
    fs::create_directories(dir / "guest.assets");
    return runner;
}

void testCronAndTimezones() {
    require(!triggers::cronExprError("0 8 * * 1-5").has_value(), "valid weekday cron");
    require(triggers::cronExprError("0 8 * *").has_value(), "4-field cron rejected");
    require(triggers::cronExprError("60 8 * * *").has_value(), "minute 60 rejected");
    require(triggers::cronExprError("*/0 * * * *").has_value(), "zero step rejected");
    require(!triggers::cronTimezoneError("UTC").has_value(), "UTC tz valid");
    require(!triggers::cronTimezoneError("Z").has_value(), "Z tz valid");
    require(triggers::cronTimezoneError("Mars/Olympus_Mons").has_value(), "bogus tz rejected");

    // Invalid timezone names must never accumulate in the static timezone cache (u09-04).
    const std::size_t cacheBeforeInvalid = triggers::detail::cachedTimeZoneCountForTest();
    for (int i = 0; i < 2000; ++i) {
        const std::string bogus = "Invalid/Zone_" + std::to_string(i);
        require(triggers::cronTimezoneError(bogus).has_value(), "bogus tz rejected in loop");
    }
    require(triggers::detail::cachedTimeZoneCountForTest() == cacheBeforeInvalid,
            "invalid timezones must not grow timezone cache");

    const auto fri = mustIso("2026-01-02T08:00:00.000Z");
    const auto mon = triggers::nextCronFireMs("0 8 * * 1-5", "UTC", fri);
    require(mon.has_value(), "weekday cron next fire");
    require(triggers::isoFromMs(*mon) == "2026-01-05T08:00:00.000Z", "expected Monday 08:00Z, got " + triggers::isoFromMs(*mon));

#if defined(_WIN32)
    require(!triggers::cronTimezoneError("Europe/Berlin").has_value(), "Windows tzdb resolves Europe/Berlin");
    require(!triggers::cronTimezoneError("America/New_York").has_value(), "Windows tzdb resolves America/New_York");
#endif
    if (!triggers::cronTimezoneError("Europe/Berlin").has_value()) {
        const auto janAfter = mustIso("2026-01-10T06:00:00.000Z");
        const auto janFire = triggers::nextCronFireMs("0 8 * * *", "Europe/Berlin", janAfter);
        require(janFire.has_value() && triggers::isoFromMs(*janFire) == "2026-01-10T07:00:00.000Z",
                "Berlin winter 08:00 CET = 07:00Z, got " + (janFire ? triggers::isoFromMs(*janFire) : "nullopt"));

        const auto julAfter = mustIso("2026-07-10T05:00:00.000Z");
        const auto julFire = triggers::nextCronFireMs("0 8 * * *", "Europe/Berlin", julAfter);
        require(julFire.has_value() && triggers::isoFromMs(*julFire) == "2026-07-10T06:00:00.000Z",
                "Berlin summer 08:00 CEST = 06:00Z, got " + (julFire ? triggers::isoFromMs(*julFire) : "nullopt"));

        if (!triggers::cronTimezoneError("America/New_York").has_value()) {
            const auto nyBefore = mustIso("2026-03-08T06:30:00.000Z");
            const auto nyFixed = triggers::nextCronFireMs("30 2 * * *", "America/New_York", nyBefore);
            require(nyFixed.has_value() && triggers::isoFromMs(*nyFixed) == "2026-03-08T07:00:00.000Z",
                    "NY spring-forward fixed 02:30 runs at 03:00 EDT (07:00Z), got " + (nyFixed ? triggers::isoFromMs(*nyFixed) : "nullopt"));

            const auto nyWild = triggers::nextCronFireMs("30 * * * *", "America/New_York", nyBefore);
            require(nyWild.has_value() && triggers::isoFromMs(*nyWild) == "2026-03-08T07:30:00.000Z",
                    "NY spring-forward wildcard :30 skips missing 02:30 to 03:30 EDT (07:30Z), got " +
                        (nyWild ? triggers::isoFromMs(*nyWild) : "nullopt"));
        }

        if (!triggers::cronTimezoneError("Asia/Tokyo").has_value()) {
            const auto tokyoAfter = mustIso("2026-05-01T22:00:00.000Z");
            const auto tokyoFire = triggers::nextCronFireMs("0 8 * * *", "Asia/Tokyo", tokyoAfter);
            require(tokyoFire.has_value() && triggers::isoFromMs(*tokyoFire) == "2026-05-01T23:00:00.000Z",
                    "Tokyo 08:00 JST = 23:00Z prior day, got " + (tokyoFire ? triggers::isoFromMs(*tokyoFire) : "nullopt"));
        }
    }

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

std::shared_ptr<documents::Documents> workflowDocs(const std::shared_ptr<Client>& client) {
    documents::DocumentGrants grants;
    grants.readDocuments = {documents::DocumentKind::Workflow};
    grants.writeDocuments = {documents::DocumentKind::Workflow};
    return openDocuments(client, grants);
}

std::string createWorkflow(const std::shared_ptr<Client>& client, const Json& wfBody) {
    auto docs = workflowDocs(client);
    const auto env = okValue(docs->create(documents::DocumentKind::Workflow, bytes(wfBody.dump())).wait(), "create workflow");
    return env.id;
}

std::string saveWorkflow(const std::shared_ptr<Client>& client, const std::string& wfId, const std::string& baseRev, const Json& wfBody) {
    auto docs = workflowDocs(client);
    documents::SaveRequest req;
    req.kind = documents::DocumentKind::Workflow;
    req.id = wfId;
    req.base = {baseRev, 1};
    req.mutationId = hex32();
    req.body = bytes(wfBody.dump());
    const auto saved = okValue(docs->save(std::move(req)).wait(), "save workflow");
    return saved.revision.updatedAt;
}

void testRegistrationSync() {
    const Fixture f = makeFixture("triggers-sync", 0);
    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-sync");
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "5000", "--trigger-sweep-ms", "200", "--graph-runner", fakeRunner.string()});

    const Json graph{
        {"nodes",
         Json::array({
             {{"id", "n-cron"}, {"type", "nodetool.triggers.ScheduleTrigger"}, {"data", Json::object()}},
             {{"id", "n-int"}, {"type", "nodetool.triggers.IntervalTrigger"}, {"data", {{"interval_seconds", 30}}}},
             {{"id", "n-fw"}, {"type", "nodetool.triggers.FileWatchTrigger"}, {"data", {{"path", f.dir.string()}}}},
             {{"id", "n-man"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}},
             {{"id", "n-wh"}, {"type", "nodetool.triggers.WebhookTrigger"}, {"data", Json::object()}},
         })},
        {"edges", Json::array()},
    };
    const Json wfBody{{"name", "Multi Trigger"}, {"graph", graph}};
    const std::string wfId = createWorkflow(client, wfBody);

    const Json listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "listByWorkflow").result;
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

    // Arm cron trigger via forwarding path, then re-sync via generic save: enabled persists & webhook secrets do NOT rotate.
    (void)okValue(client->call("triggers.start", {{"id", cronId}}).wait(), "start cron");
    const auto loaded = okValue(client->call("documents.load", {{"kind", "workflow"}, {"id", wfId}}).wait(), "load workflow");
    const std::string baseRev = loaded.result.at("revision").at("updatedAt").get<std::string>();
    const Json wfBody2{{"name", "Multi Trigger 2"}, {"graph", graph}};
    const std::string rev2 = saveWorkflow(client, wfId, baseRev, wfBody2);

    const Json listed2 = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "listByWorkflow 2").result;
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
    const Json wfBody3{{"name", "Multi Trigger 3"}, {"graph", badGraph}};
    (void)saveWorkflow(client, wfId, rev2, wfBody3);
    const Json listed3 = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "listByWorkflow 3").result;
    require(listed3.at("triggers").size() == 1, "removed trigger nodes deleted");
    require(!listed3.at("triggers").at(0).at("enabled").get<bool>(), "invalid cron disarmed");
    require(listed3.at("triggers").at(0).at("last_error").get<std::string>().starts_with("Schedule not armed: "), "invalid cron error recorded");

    close(client);
    finish(f);
}

void testSchedulerFileWatchAndDispatcher() {
    const Fixture f = makeFixture("triggers-service", 0);
    const fs::path watchDir = f.dir / "watched";
    fs::create_directories(watchDir);

    // Start daemon with --disable-triggers so our in-process SchedulerService (backed 100% by
    // nodetool::daemon::Client generic ops!) can drive deterministic fake-clock sweeps & injectable jobRunner.
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    require(!client->supports(wire::capability::kTriggers), "--disable-triggers hides triggers.v1");

    std::atomic<std::int64_t> fakeNow{mustIso("2026-06-01T12:00:00.000Z")};

    auto createWf = [&](const std::string& name, const Json& graph) -> std::string {
        return createWorkflow(client, {{"name", name}, {"graph", graph}});
    };

    const std::string wfInt = createWf(
        "Interval WF",
        {{"nodes", Json::array({{{"id", "int-1"},
                                 {"type", "nodetool.triggers.IntervalTrigger"},
                                 {"data", {{"interval_seconds", 10}, {"emit_on_start", false}}}}})},
         {"edges", Json::array()}});
    const std::string wfMan = createWf(
        "Manual WF",
        {{"nodes", Json::array({{{"id", "man-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
         {"edges", Json::array()}});
    const std::string wfFw = createWf(
        "FileWatch WF",
        {{"nodes", Json::array({{{"id", "fw-1"},
                                 {"type", "nodetool.triggers.FileWatchTrigger"},
                                 {"data",
                                  {{"path", watchDir.string()},
                                   {"patterns", Json::array({"*.txt"})},
                                   {"ignore_patterns", Json::array({"skip.txt"})},
                                   {"catch_up", true}}}}})},
         {"edges", Json::array()}});
    const std::string wfSkip = createWf(
        "Skip WF",
        {{"nodes", Json::array({{{"id", "skip-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "skip"}}}}})},
         {"edges", Json::array()}});
    const std::string wfQueue = createWf(
        "Queue WF",
        {{"nodes", Json::array({{{"id", "q-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "queue"}}}}})},
         {"edges", Json::array()}});

    // Anchor interval registration created_at to fakeNow so fake clock tests are 100% deterministic.
    const std::string anchorIso = triggers::isoFromMs(fakeNow.load());
    sql(f.database, "UPDATE trigger_registrations SET created_at = '" + anchorIso + "', updated_at = '" + anchorIso + "'");

    struct RunnerState {
        std::mutex mutex;
        std::condition_variable cv;
        std::vector<sched::TriggerJobSpec> ran;
        bool failNext = false;
        bool blockNext = false;
        bool jobEntered = false;
        int concurrent = 0;
        int maxConcurrent = 0;
    };
    auto runnerState = std::make_shared<RunnerState>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.nowMs = [&] { return fakeNow.load(); };
    opts.jobRunner = [runnerState](const sched::TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) -> sched::TriggerJobResult {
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

        if (cancelFlag.load(std::memory_order_relaxed)) return sched::TriggerJobResult{"cancelled", std::nullopt};
        if (shouldFail) return sched::TriggerJobResult{"failed", "simulated workflow failure"};
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svcRes = sched::SchedulerService::open(std::move(opts));
    require(svcRes.has_value(), "SchedulerService::open failed");
    auto svc = std::move(svcRes).value();
    require(!svc->hasActiveWork(), "no active work initially");

    // --- 1) Interval schedule ---
    const Json intList = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfInt, std::move(cb)); }).result;
    const std::string intId = intList.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", intId, std::move(cb)); }).error.has_value(), "start interval trigger");
    require(svc->hasActiveWork(), "hasActiveWork true when trigger armed");

    fakeNow.fetch_add(5000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.empty(), "no tick before interval elapses");

    fakeNow.fetch_add(6000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 1, "interval fired once");
    require(runnerState->ran[0].params.at("is_first_run").get<bool>() == true, "first run flag");
    require(runnerState->ran[0].triggerEvent.at("payload").at("source") == "schedule", "schedule payload");

    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 1, "idempotent sweep");

    fakeNow.fetch_add(11000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    require(runnerState->ran.size() == 2, "interval fired twice");
    require(runnerState->ran[1].params.at("is_first_run").get<bool>() == false, "second run is_first_run false");
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", intId, std::move(cb)); });

    // --- 2) Manual fire + idempotency + disabled refusal ---
    const Json manList = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfMan, std::move(cb)); }).result;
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
        const auto fireRes = syncRpc([&](auto cb) { svc->fireTrigger("1", manId, Json::object(), std::nullopt, std::move(cb)); });
        require(!fireRes.error.has_value(), "failure run " + std::to_string(i));
        svc->waitForIdleForTest();
    }
    const Json afterFails = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfMan, std::move(cb)); }).result;
    const auto& manReg = afterFails.at("triggers").at(0);
    require(!manReg.at("enabled").get<bool>(), "auto-disabled after 5 failures");
    require(manReg.at("disabled_reason") == "failures", "disabled_reason == failures");
    require(manReg.at("consecutive_failures").get<int>() == 5, "consecutive_failures == 5");
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->failNext = false;
    }

    // --- 4) File watch + patterns + ignore + catch-up cursor ---
    const Json fwList = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFw, std::move(cb)); }).result;
    const std::string fwId = fwList.at("triggers").at(0).at("id").get<std::string>();
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); });
    const std::size_t beforeFw = runnerState->ran.size();
    svc->runSweepNowForTest();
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
    const Json skipList = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfSkip, std::move(cb)); }).result;
    const std::string skipId = skipList.at("triggers").at(0).at("id").get<std::string>();
    (void)syncRpc([&](auto cb) { svc->startTrigger("1", skipId, std::move(cb)); });
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = true;
        runnerState->jobEntered = false;
    }
    const auto firstSkip = syncRpc([&](auto cb) { svc->fireTrigger("1", skipId, Json{{"n", 1}}, std::nullopt, std::move(cb)); });
    require(!firstSkip.error.has_value(), "first skip fire ok");
    const std::string runningJobId = firstSkip.result.at("job_id").get<std::string>();
    {
        std::unique_lock lock(runnerState->mutex);
        require(runnerState->cv.wait_for(lock, milliseconds(3000), [&] { return runnerState->jobEntered; }), "job entered");
    }
    const auto secondSkip = syncRpc([&](auto cb) { svc->fireTrigger("1", skipId, Json{{"n", 2}}, std::nullopt, std::move(cb)); });
    require(secondSkip.error.has_value() && secondSkip.error->code == wire::ErrorCode::Conflict, "skip policy dropped overlapping run");

    const auto cancelled = syncRpc([&](auto cb) { svc->cancelJob("1", runningJobId, std::move(cb)); });
    require(!cancelled.error.has_value(), "cancelJob succeeded");
    require(cancelled.result.at("status") == "cancelled", "job status cancelled");
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(runnerState->mutex);
        runnerState->blockNext = false;
    }
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", skipId, std::move(cb)); });

    // --- 6) Concurrency: queue ---
    const Json qList = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfQueue, std::move(cb)); }).result;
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
    std::mutex q2m;
    std::condition_variable q2cv;
    bool q2Done = false;
    sched::TriggerRpcOutcome q2Outcome;
    svc->fireTrigger("1", qId, Json{{"seq", 2}}, std::nullopt, [&](sched::TriggerRpcOutcome res) {
        {
            const std::lock_guard lock(q2m);
            q2Outcome = std::move(res);
            q2Done = true;
        }
        q2cv.notify_one();
    });
    std::this_thread::sleep_for(milliseconds(80));
    require(runnerState->ran.size() == beforeQ + 1, "queue job 2 waits while job 1 runs");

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
    close(client);
    finish(f);
}

void testDaemonEndToEndAndIdleInhibit() {
    const Fixture f = makeFixture("triggers-e2e", 0);
    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-e2e");
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "800", "--trigger-sweep-ms", "100", "--graph-runner", fakeRunner.string()});

    require(client->supports(wire::capability::kTriggers), "daemon advertises triggers.v1");

    const Json wfBody{
        {"name", "Triggered E2E Workflow"},
        {"graph",
         {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(client, wfBody);

    const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow");
    require(listed.result.at("triggers").size() == 1, "1 trigger synced on workflow create");
    const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
    require(!listed.result.at("triggers").at(0).at("enabled").get<bool>(), "trigger starts disabled");

    const auto started = okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "jobs.triggerStart");
    require(started.result.at("enabled").get<bool>(), "trigger started");

    const auto running = okValue(client->call("jobs.triggersRunning").wait(), "jobs.triggersRunning");
    require(running.result.at("triggers").size() == 1, "jobs.triggersRunning reports armed trigger");
    const Json st1 = status(*client);
    require(st1.at("triggersActive").get<bool>() == true, "status reports triggersActive == true");
    require(st1.at("schedulerPid").get<std::int64_t>() > 0, "status reports live schedulerPid");
    const std::string instance1 = st1.at("instanceId").get<std::string>();

    // Disconnect client and wait longer than 800ms idle timeout -> scheduler keeps daemon alive!
    close(client);
    std::this_thread::sleep_for(milliseconds(1400));
    require(lockHeld(f.dir), "daemon stayed alive with armed trigger");

    auto optNoStart = options(f.database, "1");
    optNoStart.startOnDemand = false;
    auto client2 = okValue(Client::connect(optNoStart), "reconnect to kept-alive daemon");
    const Json st2 = status(*client2);
    require(st2.at("instanceId").get<std::string>() == instance1, "same daemon instance stayed alive");

    // Stop the trigger and disconnect -> scheduler exits cleanly on idle -> daemon idle-exits cleanly!
    (void)okValue(client2->call("jobs.triggerStop", {{"id", regId}}).wait(), "jobs.triggerStop");
    const Json st3 = status(*client2);
    require(st3.at("triggersActive").get<bool>() == false, "status reports triggersActive == false");
    close(client2);

    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "daemon idle-exited after trigger stopped");
    finish(f);
}

void testRestartAndCrashRecoveryNoEditor() {
#if !defined(_WIN32)
    // (a) Missing scheduler binary, missing graph-runner, or missing guest bundle hides triggers.v1 cleanly (T13-6).
    {
        const Fixture f = makeFixture("triggers-missing-sched", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "2000", "--scheduler", "/nonexistent/nodetool-scheduler"});
        require(!client->supports(wire::capability::kTriggers), "missing scheduler hides triggers.v1");
        close(client);
        finish(f);
    }
    {
        const Fixture f = makeFixture("triggers-missing-runner", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "2000", "--graph-runner", "/nonexistent/nodetool-graph-runner"});
        require(!client->supports(wire::capability::kTriggers), "T13-6: missing graph-runner hides triggers.v1");
        close(client);
        finish(f);
    }
    {
        const Fixture f = makeFixture("triggers-missing-bundle", 0);
        const fs::path bareRunner = writeExecutableScript(f.work / "bare-runner.sh", "#!/bin/sh\nexit 0\n");
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "2000", "--graph-runner", bareRunner.string()});
        require(!client->supports(wire::capability::kTriggers), "T13-6: graph-runner without guest bundle hides triggers.v1");
        close(client);
        finish(f);
    }
    {
        const Fixture f = makeFixture("triggers-with-bundle", 0);
        const fs::path bundledRunner = writeExecutableScript(f.work / "bundled-runner.sh", "#!/bin/sh\nexit 0\n");
        {
            std::ofstream out(f.work / "guest.js", std::ios::binary | std::ios::trunc);
            out << "// test guest bundle\n";
        }
        // ASTRA2-7: guest.js without sibling guest.assets/ directory must still hide triggers.v1.
        {
            auto incomplete = connect(f.database, "1", {"--idle-timeout-ms", "2000", "--graph-runner", bundledRunner.string()});
            require(!incomplete->supports(wire::capability::kTriggers),
                    "ASTRA2-7: graph-runner with guest.js missing guest.assets/ hides triggers.v1");
            close(incomplete);
            stopDaemon(f.database);
        }
        fs::create_directories(f.work / "guest.assets");
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "2000", "--graph-runner", bundledRunner.string()});
        require(client->supports(wire::capability::kTriggers),
                "T13-6/ASTRA2-7: graph-runner with sibling guest.js and guest.assets/ advertises triggers.v1");
        close(client);
        finish(f);
    }

    // (b) Pending forwarded RPC settles with an error if the scheduler exits before replying.
    {
        const Fixture f = makeFixture("triggers-crash-rpc", 0);
        const fs::path badSched = writeExecutableScript(
            f.work / "crash-scheduler.sh",
            "#!/bin/sh\n"
            "printf '{\"type\":\"ready\",\"pid\":'$$',\"active\":false}\\n'\n"
            "read line\n"
            "exit 1\n");
        const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-crash-rpc");
        auto client = connect(f.database, "1",
                              {"--idle-timeout-ms", "5000", "--scheduler", badSched.string(), "--graph-runner", fakeRunner.string()});
        require(client->supports(wire::capability::kTriggers), "custom scheduler advertises triggers.v1");
        const auto res = client->call("triggers.running").wait();
        require(!res.has_value(), "forwarded RPC settled with error when scheduler exited before replying");
        close(client);
        finish(f);
    }

    // (c) Restart daemon with enabled registration and NO editor connected;
    //     kill scheduler while daemon is serving; verify schedule resumes in BOTH cases
    //     without two active schedulers; verify list/start/stop/fire/cancel forwarding RPCs!
    {
        const Fixture f = makeFixture("triggers-restart-crash", 0);
        const fs::path runLog = f.work / "runner.log";
        const fs::path holdFlag = f.work / "hold-runner";
        const fs::path fakeRunner = writeExecutableScript(
            f.work / "fake-runner.sh",
            "#!/bin/sh\n"
            "echo \"run $$ $*\" >> \"" + runLog.string() + "\"\n"
            "while [ -f \"" + holdFlag.string() + "\" ]; do sleep 0.05; done\n"
            "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
            "exit 0\n");
        {
            std::ofstream out(f.work / "guest.js", std::ios::binary | std::ios::trunc);
            out << "// test guest bundle\n";
        }
        fs::create_directories(f.work / "guest.assets");

        auto client = connect(f.database, "1",
                              {"--idle-timeout-ms", "5000", "--trigger-sweep-ms", "150", "--graph-runner", fakeRunner.string()});

        // Create interval workflow (1s) and manual workflow (for fire + cancel through forwarding).
        const Json intWf{
            {"name", "Interval Restart WF"},
            {"graph",
             {{"nodes", Json::array({{{"id", "int-1"},
                                      {"type", "nodetool.triggers.IntervalTrigger"},
                                      {"data", {{"interval_seconds", 1}, {"emit_on_start", true}}}}})},
              {"edges", Json::array()}}},
        };
        const Json manWf{
            {"name", "Manual Cancel WF"},
            {"graph",
             {{"nodes", Json::array({{{"id", "man-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
              {"edges", Json::array()}}},
        };
        const std::string intWfId = createWorkflow(client, intWf);
        const std::string manWfId = createWorkflow(client, manWf);

        // Verify list/start/fire/cancel through the forwarding path.
        const std::string manRegId =
            okValue(client->call("triggers.listByWorkflow", {{"workflowId", manWfId}}).wait(), "list man")
                .result.at("triggers")
                .at(0)
                .at("id")
                .get<std::string>();
        (void)okValue(client->call("triggers.start", {{"id", manRegId}}).wait(), "start man");
        {
            std::ofstream(holdFlag) << "hold";
        }
        const std::string firedJobId =
            okValue(client->call("triggers.fire", {{"registrationId", manRegId}, {"payload", {{"k", "v"}}}}).wait(), "fire man")
                .result.at("job_id")
                .get<std::string>();
        require(!firedJobId.empty(), "forwarded triggers.fire returned job_id");
        require(waitFor([&] { return countLines(runLog) >= 1; }, milliseconds(5000)), "fake runner invoked by manual fire");
        const auto cancelRes = okValue(client->call("jobs.cancel", {{"id", firedJobId}}).wait(), "forwarded jobs.cancel");
        require(cancelRes.result.at("status") == "cancelled", "forwarded jobs.cancel transitioned job to cancelled");
        fs::remove(holdFlag);
        (void)okValue(client->call("triggers.stop", {{"id", manRegId}}).wait(), "stop man");

        // Arm the 1s interval trigger and wait for its first fire.
        const std::string intRegId =
            okValue(client->call("triggers.listByWorkflow", {{"workflowId", intWfId}}).wait(), "list int")
                .result.at("triggers")
                .at(0)
                .at("id")
                .get<std::string>();
        (void)okValue(client->call("triggers.start", {{"id", intRegId}}).wait(), "start int");
        const std::size_t beforeInt = countLines(runLog);
        require(waitFor([&] { return countLines(runLog) > beforeInt; }, milliseconds(6000)),
                "interval trigger fired initially");

        // Stop the daemon completely while the interval registration remains enabled in SQLite.
        (void)client->call("daemon.stop").wait();
        close(client);
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(8000)), "daemon stopped cleanly before restart");

        const std::size_t runsBeforeRestart = countLines(runLog);

        // Restart nodetool-daemon directly with NO editor/client connected!
        const pid_t daemonPid = ::fork();
        require(daemonPid >= 0, "fork daemon failed");
        if (daemonPid == 0) {
            std::vector<std::string> argvStr{
                NODETOOL_DAEMON_BIN,
                "serve",
                "--database",
                f.database.string(),
                "--idle-timeout-ms",
                "1200",
                "--trigger-sweep-ms",
                "150",
                "--graph-runner",
                fakeRunner.string(),
            };
            std::vector<char*> argv;
            for (auto& s : argvStr) argv.push_back(s.data());
            argv.push_back(nullptr);
            ::execv(NODETOOL_DAEMON_BIN, argv.data());
            ::_exit(127);
        }
        ChildProcessReaper daemonGuard(daemonPid);

        // Wait for restarted daemon to resume the schedule with ZERO editors connected!
        require(waitFor([&] { return countLines(runLog) > runsBeforeRestart; }, milliseconds(10000)),
                "restarted daemon resumed enabled schedule with no editor connected");

        // Connect briefly to read schedulerPid, disconnect, then SIGKILL the scheduler while daemon serves!
        std::int64_t schedPid1 = 0;
        {
            auto opt = options(f.database, "1");
            opt.startOnDemand = false;
            auto probe = okValue(Client::connect(opt), "probe restarted daemon");
            const Json st = status(*probe);
            schedPid1 = st.at("schedulerPid").get<std::int64_t>();
            require(schedPid1 > 0, "restarted daemon has live schedulerPid");
            require(st.at("triggersActive").get<bool>(), "restarted daemon reports triggersActive");
            close(probe);
        }

        // Verify a second competing nodetool-scheduler cannot acquire scheduler.lock while schedPid1 is alive!
#if defined(NODETOOL_SCHEDULER_BIN)
        {
            const pid_t dupPid = ::fork();
            require(dupPid >= 0, "fork dup scheduler");
            if (dupPid == 0) {
                std::vector<std::string> argvStr{
                    NODETOOL_SCHEDULER_BIN,
                    "--database",
                    f.database.string(),
                    "--sweep-ms",
                    "500",
                };
                std::vector<char*> argv;
                for (auto& s : argvStr) argv.push_back(s.data());
                argv.push_back(nullptr);
                ::execv(NODETOOL_SCHEDULER_BIN, argv.data());
                ::_exit(127);
            }
            int dupStatus = 0;
            require(::waitpid(dupPid, &dupStatus, 0) == dupPid, "waitpid dup scheduler");
            require(!WIFEXITED(dupStatus) || WEXITSTATUS(dupStatus) != 0,
                    "second competing nodetool-scheduler refused by scheduler.lock");
        }
#endif

        // SIGKILL the active scheduler while daemon is serving with NO editor connected!
        require(::kill(static_cast<pid_t>(schedPid1), SIGKILL) == 0, "SIGKILL scheduler");

        // Wait (with zero clients connected) until the killed scheduler is gone and the daemon
        // supervisor has respawned a replacement scheduler holding scheduler.lock. Waiting for
        // respawn BEFORE sampling runLog prevents an in-flight fake-runner from schedPid1 from
        // satisfying the runLog check while schedulerPid is still 0 in backoff (e.g. under TSan).
        const fs::path schedLock = f.dir / "scheduler.lock";
        std::int64_t respawnedLockPid = 0;
        require(waitFor([&] {
                    if (::kill(static_cast<pid_t>(schedPid1), 0) == 0) return false;
                    const std::int64_t pid = readLockPid(schedLock);
                    if (pid > 0 && pid != schedPid1) {
                        respawnedLockPid = pid;
                        return true;
                    }
                    return false;
                }, milliseconds(15000)),
                "daemon supervisor respawned a replacement scheduler after SIGKILL with no editor connected");

        const std::size_t runsAfterRespawn = countLines(runLog);

        // Wait for the replacement scheduler to resume firing without an editor connected!
        require(waitFor([&] { return countLines(runLog) > runsAfterRespawn; }, milliseconds(15000)),
                "schedule resumed after SIGKILL of nodetool-scheduler with no editor connected");

        // Verify a single new scheduler PID replaced the killed one and schedPid1 is dead.
        {
            auto opt = options(f.database, "1");
            opt.startOnDemand = false;
            auto probe2 = okValue(Client::connect(opt), "probe after scheduler kill");
            const Json st = status(*probe2);
            const std::int64_t schedPid2 = st.at("schedulerPid").get<std::int64_t>();
            require(schedPid2 > 0 && schedPid2 != schedPid1 && schedPid2 == respawnedLockPid,
                    "new scheduler pid (" + std::to_string(schedPid2) + ", lock " + std::to_string(respawnedLockPid) +
                        ") replaced killed pid (" + std::to_string(schedPid1) + ")");
            require(::kill(static_cast<pid_t>(schedPid1), 0) != 0, "killed scheduler pid1 is gone (not two active schedulers)");

            // Disarm trigger and stop daemon cleanly.
            (void)okValue(probe2->call("triggers.stop", {{"id", intRegId}}).wait(), "stop int after recovery");
            (void)probe2->call("daemon.stop").wait();
            close(probe2);
        }

        daemonGuard.waitCleanly();
        require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "daemon exited cleanly");
        finish(f);
    }
#endif
}

void testRealGraphRunnerSubprocess() {
    const fs::path runner = sched::SchedulerService::discoverGraphRunner();
    if (runner.empty()) {
        std::cout << "SKIP testRealGraphRunnerSubprocess (nodetool-graph-runner not found)\n";
        return;
    }
#if !defined(_WIN32)
    // Skip if the discovered local graph-runner binary predates --trigger-event support.
    {
        const std::string cmd = "\"" + runner.string() + "\" --help 2>&1";
        FILE* pipe = ::popen(cmd.c_str(), "r");
        std::string helpOut;
        if (pipe != nullptr) {
            char buf[512];
            while (std::fgets(buf, sizeof(buf), pipe) != nullptr) helpOut += buf;
            (void)::pclose(pipe);
        }
        if (helpOut.find("--trigger-event") == std::string::npos) {
            std::cout << "SKIP testRealGraphRunnerSubprocess (nodetool-graph-runner predates --trigger-event)\n";
            return;
        }
    }
#endif

    const Fixture f = makeFixture("triggers-real-runner", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "5000", "--trigger-sweep-ms", "200", "--graph-runner", runner.string()});

    const Json wfBody{
        {"name", "Real Runner Trigger Workflow"},
        {"graph",
         {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(client, wfBody);

    const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow");
    const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
    (void)okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "jobs.triggerStart");

    const auto fired = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"ping", "pong"}}}}).wait(), "triggers.fire");
    const std::string jobId = fired.result.at("job_id").get<std::string>();
    require(!jobId.empty(), "triggers.fire returned job_id");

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

    const auto after = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "triggers.listByWorkflow after");
    require(after.result.at("triggers").at(0).at("run_count").get<int>() == 1, "run_count incremented to 1");
    require(after.result.at("triggers").at(0).at("last_error").is_null(), "last_error cleared");

    (void)okValue(client->call("jobs.triggerStop", {{"id", regId}}).wait(), "jobs.triggerStop");
    close(client);
    finish(f);
}

#if !defined(_WIN32)
void testOrphanRunnerCrashReconciliation() {
    const Fixture f = makeFixture("triggers-w2-2-orphan", 0);
    const fs::path pidFile = f.dir / "runner.pid";
    const fs::path fastFlag = f.dir / "runner.fast";
    const fs::path fakeRunner = writeExecutableScript(
        f.dir / "orphan-runner.sh",
        "#!/bin/sh\n"
        "echo $$ > \"" + pidFile.string() + "\"\n"
        "if [ -f \"" + fastFlag.string() + "\" ]; then\n"
        "  printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
        "  exit 0\n"
        "fi\n"
        "sleep 30\n"
        "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
        "exit 0\n");
    {
        std::ofstream out(f.dir / "guest.js", std::ios::binary | std::ios::trunc);
        out << "// test guest bundle\n";
    }
    fs::create_directories(f.dir / "guest.assets");

    auto client = connect(f.database, "1",
                          {"--idle-timeout-ms", "15000", "--trigger-sweep-ms", "200", "--graph-runner", fakeRunner.string()});

    const Json wfBody{
        {"name", "Orphan Recovery WF"},
        {"graph",
         {{"nodes", Json::array({{{"id", "man-orphan"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(client, wfBody);
    const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "list triggers");
    const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
    (void)okValue(client->call("triggers.start", {{"id", regId}}).wait(), "start manual trigger");

    const std::int64_t schedPid1 = status(*client).at("schedulerPid").get<std::int64_t>();
    require(schedPid1 > 0, "scheduler pid1 running");

    const auto fired = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"phase", 1}}}}).wait(), "fire 1");
    const std::string jobId1 = fired.result.at("job_id").get<std::string>();

    // Wait for the fake runner to record its PID and for the job row to record scheduler:<schedPid1>:<runnerPid>.
    std::int64_t runnerPid = 0;
    require(waitFor([&] {
        std::ifstream in(pidFile);
        if (!in) return false;
        std::int64_t p = 0;
        if (!(in >> p) || p <= 0) return false;
        runnerPid = p;
        return ::kill(static_cast<pid_t>(runnerPid), 0) == 0;
    }, milliseconds(5000)),
            "fake runner started and wrote pid");

    std::string recordedWorkerId;
    require(waitFor([&] {
        const auto jobReply = client->call("rows.get", {{"kind", "job"},
                                                        {"id", jobId1},
                                                        {"columns", Json::array({"id", "status", "worker_id", "error"})}})
                                  .wait();
        if (!jobReply) return false;
        const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
        if (!row.is_object()) return false;
        if (row.value("status", std::string()) != "running") return false;
        if (row.contains("worker_id") && row["worker_id"].is_string()) {
            recordedWorkerId = row["worker_id"].get<std::string>();
        }
        return recordedWorkerId == ("scheduler:" + std::to_string(schedPid1) + ":" + std::to_string(runnerPid));
    }, milliseconds(5000)),
            "job row recorded scheduler:<schedPid>:<runnerPid> (got " + recordedWorkerId + ")");

    // Switch runner to fast mode for post-recovery runs, then SIGKILL the scheduler while runnerPid is alive!
    {
        std::ofstream flag(fastFlag);
        flag << "fast\n";
    }
    require(::kill(static_cast<pid_t>(schedPid1), SIGKILL) == 0, "SIGKILL scheduler pid1");

    // Wait for supervisor to respawn a new scheduler and for startup reconciliation to kill runnerPid and fail jobId1.
    require(waitFor([&] {
        const Json st = status(*client);
        const std::int64_t p2 = st.at("schedulerPid").get<std::int64_t>();
        return p2 > 0 && p2 != schedPid1;
    }, milliseconds(8000)),
            "new scheduler spawned after SIGKILL");

    require(waitFor([&] { return ::kill(static_cast<pid_t>(runnerPid), 0) != 0; }, milliseconds(5000)),
            "orphaned runner process was terminated by scheduler startup reconciliation");

    std::string reconciledStatus;
    std::string reconciledError;
    require(waitFor([&] {
        const auto jobReply = client->call("rows.get", {{"kind", "job"},
                                                        {"id", jobId1},
                                                        {"columns", Json::array({"id", "status", "worker_id", "error"})}})
                                  .wait();
        if (!jobReply) return false;
        const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
        if (!row.is_object()) return false;
        reconciledStatus = row.value("status", std::string());
        if (row.contains("error") && row["error"].is_string()) {
            reconciledError = row["error"].get<std::string>();
        }
        return reconciledStatus == "failed";
    }, milliseconds(5000)),
            "interrupted job row reconciled to failed (got status=" + reconciledStatus + ")");
    require(reconciledError.find("Interrupted") != std::string::npos,
            "interrupted job error explains restart reconciliation: " + reconciledError);

    // Subsequent fire succeeds cleanly on the new scheduler.
    const auto fired2 = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"phase", 2}}}}).wait(), "fire 2");
    const std::string jobId2 = fired2.result.at("job_id").get<std::string>();
    require(waitFor([&] {
        const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", jobId2}}).wait();
        if (!jobReply) return false;
        const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
        return row.is_object() && row.value("status", std::string()) == "completed";
    }, milliseconds(5000)),
            "post-recovery fire completed cleanly");

    (void)okValue(client->call("triggers.stop", {{"id", regId}}).wait(), "stop trigger");
    close(client);
    finish(f);
}

void testMultiOwnerTriggers() {
    const Fixture f = makeFixture("triggers-w2-12-multiowner", 0);
    const fs::path runLog = f.dir / "multiowner-runs.log";
    const fs::path fakeRunner = writeExecutableScript(
        f.dir / "multiowner-runner.sh",
        "#!/bin/sh\n"
        "user=\"\"\n"
        "job=\"\"\n"
        "while [ \"$#\" -gt 0 ]; do\n"
        "  case \"$1\" in\n"
        "    --user) shift; user=\"$1\" ;;\n"
        "    --job-id) shift; job=\"$1\" ;;\n"
        "  esac\n"
        "  shift\n"
        "done\n"
        "echo \"$user $job\" >> \"" + runLog.string() + "\"\n"
        "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
        "exit 0\n");
    {
        std::ofstream out(f.dir / "guest.js", std::ios::binary | std::ios::trunc);
        out << "// test guest bundle\n";
    }
    fs::create_directories(f.dir / "guest.assets");

    auto alice = connect(f.database, "alice",
                         {"--idle-timeout-ms", "15000", "--trigger-sweep-ms", "150", "--graph-runner", fakeRunner.string()});
    auto user1 = connect(f.database, "1", {});

    const Json wfBody{
        {"name", "Alice Multi Trigger"},
        {"graph",
         {{"nodes",
           Json::array({
               {{"id", "alice-man"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}},
               {{"id", "alice-int"},
                {"type", "nodetool.triggers.IntervalTrigger"},
                {"data", {{"interval_seconds", 1}, {"emit_on_start", true}}}},
           })},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(alice, wfBody);

    const auto listed = okValue(alice->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "alice listByWorkflow");
    require(listed.result.at("triggers").size() == 2, "alice sees 2 synced triggers");
    std::string manRegId;
    std::string intRegId;
    for (const auto& t : listed.result.at("triggers")) {
        if (t.at("node_id") == "alice-man") manRegId = t.at("id").get<std::string>();
        if (t.at("node_id") == "alice-int") intRegId = t.at("id").get<std::string>();
    }
    require(!manRegId.empty() && !intRegId.empty(), "found both alice trigger ids");

    (void)okValue(alice->call("triggers.start", {{"id", manRegId}}).wait(), "alice start manual");
    (void)okValue(alice->call("triggers.start", {{"id", intRegId}}).wait(), "alice start interval");

    // Verify owner scoping: alice sees 2 running triggers, user "1" sees 0!
    const auto aliceRunning = okValue(alice->call("triggers.running").wait(), "alice triggers.running");
    require(aliceRunning.result.at("triggers").size() == 2, "alice has 2 running triggers");
    const auto user1Running = okValue(user1->call("triggers.running").wait(), "user 1 triggers.running");
    require(user1Running.result.at("triggers").empty(), "user 1 must not see alice's triggers");

    // Manual fire runs under alice's user_id and creates a job owned by alice.
    const auto fired = okValue(alice->call("triggers.fire", {{"registrationId", manRegId}, {"payload", {{"who", "alice"}}}}).wait(),
                               "alice fire manual");
    const std::string jobId = fired.result.at("job_id").get<std::string>();
    require(waitFor([&] {
        const auto jobReply = alice->call("rows.get", {{"kind", "job"}, {"id", jobId}}).wait();
        if (!jobReply) return false;
        const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
        return row.is_object() && row.value("status", std::string()) == "completed" &&
               row.value("user_id", std::string()) == "alice";
    }, milliseconds(5000)),
            "alice manual fire job completed under user_id=alice");

    // Stop daemon, restart with NO editor connected, and verify alice's interval trigger resumes!
    const std::size_t runsBeforeRestart = countLines(runLog);
    (void)alice->call("daemon.stop").wait();
    close(alice);
    close(user1);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "daemon exited before multi-owner restart");

    const pid_t daemonPid = ::fork();
    require(daemonPid >= 0, "fork daemon for multi-owner restart");
    if (daemonPid == 0) {
        std::vector<std::string> argvStr{
            NODETOOL_DAEMON_BIN, "serve",          "--database",         f.database.string(), "--idle-timeout-ms", "1500",
            "--trigger-sweep-ms", "150",           "--graph-runner",     fakeRunner.string(),
        };
        std::vector<char*> argv;
        for (auto& s : argvStr) argv.push_back(s.data());
        argv.push_back(nullptr);
        ::execv(NODETOOL_DAEMON_BIN, argv.data());
        ::_exit(127);
    }
    ChildProcessReaper daemonGuard(daemonPid);

    require(waitFor([&] { return countLines(runLog) > runsBeforeRestart; }, milliseconds(10000)),
            "alice interval trigger resumed after daemon restart with no editor connected");

    // Verify logged lines recorded `--user alice`.
    {
        std::ifstream in(runLog);
        std::string line;
        bool sawAlice = false;
        while (std::getline(in, line)) {
            if (line.starts_with("alice ")) sawAlice = true;
        }
        require(sawAlice, "fake runner received --user alice");
    }

    {
        auto opt = options(f.database, "alice");
        opt.startOnDemand = false;
        auto probe = okValue(Client::connect(opt), "probe multi-owner daemon");
        (void)okValue(probe->call("triggers.stop", {{"id", manRegId}}).wait(), "alice stop manual");
        (void)okValue(probe->call("triggers.stop", {{"id", intRegId}}).wait(), "alice stop interval");
        (void)probe->call("daemon.stop").wait();
        close(probe);
    }

    daemonGuard.waitCleanly();
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "multi-owner daemon exited cleanly");
    finish(f);
}

void testWedgedSchedulerNonBlockingShutdown() {
    const Fixture f = makeFixture("triggers-w2-3-wedged", 0);
    const fs::path wedgedPidFile = f.dir / "wedged.pid";
    const fs::path wedgedSched = writeExecutableScript(
        f.dir / "wedged-scheduler.sh",
        "#!/bin/sh\n"
        "trap '' TERM\n"
        "echo $$ > \"" + wedgedPidFile.string() + "\"\n"
        "printf '{\"type\":\"ready\",\"pid\":%s,\"active\":true}\\n' \"$$\"\n"
        "sleep 30\n");

    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-wedged");
    auto client = connect(f.database, "1",
                          {"--idle-timeout-ms", "15000", "--scheduler", wedgedSched.string(), "--graph-runner", fakeRunner.string()});

    std::int64_t wedgedPid = 0;
    require(waitFor([&] {
        std::ifstream in(wedgedPidFile);
        if (!in) return false;
        std::int64_t p = 0;
        if (!(in >> p) || p <= 0) return false;
        wedgedPid = p;
        return status(*client).at("schedulerPid").get<std::int64_t>() > 0;
    }, milliseconds(5000)),
            "wedged scheduler started and announced ready");

    // Blast >256 KiB of queued RPCs to overflow the kernel stdin pipe buffer of the non-reading child.
    const std::string bigBlob(32 * 1024, 'x');
    std::vector<decltype(client->call("triggers.fire", Json::object()))> inflight;
    inflight.reserve(16);
    for (int i = 0; i < 16; ++i) {
        inflight.push_back(client->call("triggers.fire", {{"registrationId", "nonexistent"}, {"payload", {{"pad", bigBlob}}}}));
    }

    // Request daemon shutdown immediately while stdin pipe is backed up — must NOT deadlock!
    const auto t0 = std::chrono::steady_clock::now();
    (void)client->call("daemon.stop").wait();

    // Every queued RPC must settle with an error promptly instead of hanging.
    for (auto& fut : inflight) {
        const auto res = std::move(fut).wait();
        require(!res.has_value(), "queued RPC against wedged scheduler settled with error on shutdown");
    }
    close(client);

    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)),
            "daemon exited within deadline despite wedged scheduler and full stdin pipe");
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(std::chrono::steady_clock::now() - t0).count();
    require(elapsedMs < 6000, "wedged scheduler shutdown took too long: " + std::to_string(elapsedMs) + "ms");
    require(waitFor([&] { return ::kill(static_cast<pid_t>(wedgedPid), 0) != 0; }, milliseconds(2000)),
            "wedged scheduler process was terminated on daemon shutdown");
    finish(f);
}

void testFailingSchedulerLaunchSettledAndBackedOff() {
    const Fixture f = makeFixture("triggers-w2-14-backoff", 0);
    const fs::path spawnLog = f.dir / "spawn-attempts.log";
    const fs::path failingSched = writeExecutableScript(
        f.dir / "failing-scheduler.sh",
        "#!/bin/sh\n"
        "echo attempt >> \"" + spawnLog.string() + "\"\n"
        "exit 1\n");

    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-backoff");
    auto client = connect(f.database, "1",
                          {"--idle-timeout-ms", "15000", "--scheduler", failingSched.string(), "--graph-runner", fakeRunner.string()});

    // Wait for initial startInitial() attempt to fail and record backoff.
    require(waitFor([&] { return countLines(spawnLog) >= 1; }, milliseconds(5000)),
            "initial failing scheduler spawn attempted");

    // Issue 3 consecutive RPCs; each must settle promptly with an error (never hang)
    // and respect exponential backoff (at least 100ms + 200ms = 300ms, no fork storm).
    const auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < 3; ++i) {
        const auto res = client->call("triggers.running").wait();
        require(!res.has_value(), "triggers.running against failing scheduler settled with error");
    }
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(std::chrono::steady_clock::now() - t0).count();
    require(elapsedMs >= 250, "backoff prevented tight spin on failing scheduler (elapsedMs=" + std::to_string(elapsedMs) + ")");
    require(elapsedMs < 6000, "failing scheduler RPCs settled promptly (elapsedMs=" + std::to_string(elapsedMs) + ")");
    const std::size_t attempts = countLines(spawnLog);
    require(attempts >= 3 && attempts <= 5, "bounded spawn attempts under backoff: " + std::to_string(attempts));

    // W2P2-NEW7: once idle with no restart intent, waiting past backoff does NOT trigger extra spawns
    // and daemon does NOT report triggersActive.
    std::this_thread::sleep_for(milliseconds(600));
    require(countLines(spawnLog) == attempts, "no idle respawn storm after backoff expired");
    require(!status(*client).at("triggersActive").get<bool>(), "failed never-ready scheduler does not pin triggersActive");

    close(client);
    finish(f);
}

void testLaunchFencePreventsOrphanOnCrashBeforeCommit() {
    const Fixture f = makeFixture("triggers-w2-2-fence", 0);
    const fs::path runLog = f.dir / "fenced-runs.log";
    const fs::path pidFile = f.dir / "fenced-runner.pid";
    const fs::path fakeRunner = writeExecutableScript(
        f.dir / "fenced-runner.sh",
        "#!/bin/sh\n"
        "echo RAN >> \"" + runLog.string() + "\"\n"
        "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
        "exit 0\n");

    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const Json wfBody{
        {"name", "Fence WF"},
        {"graph",
         {{"nodes", Json::array({{{"id", "man-fence"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(client, wfBody);

    // Open a temporary service just to arm the registration cleanly.
    std::string regId;
    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open setup service");
        const auto listed = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfId, std::move(cb)); });
        require(!listed.error.has_value(), "listByWorkflow fence");
        regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
        const auto started = syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); });
        require(!started.error.has_value(), "startTrigger fence");
        (void)svc->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }

    // Spawn a fresh child process (via fork+execv of ourselves so TSan is 100% happy)
    // that crashes immediately AFTER spawning the fenced runner and BEFORE markJobRunning /
    // markInputProcessed can commit!
    std::vector<std::string> childArgs{
        gSelfExe,
        "--crash-before-launch-commit",
        f.database.string(),
        regId,
        fakeRunner.string(),
        pidFile.string(),
    };
    std::vector<char*> childArgv;
    childArgv.reserve(childArgs.size() + 1);
    for (auto& s : childArgs) childArgv.push_back(s.data());
    childArgv.push_back(nullptr);
    const char* selfPath = childArgv[0];
    std::cout.flush();
    std::cerr.flush();

    const pid_t crashingChild = ::fork();
    require(crashingChild >= 0, "fork crashing scheduler child");
    if (crashingChild == 0) {
        ::execv(selfPath, childArgv.data());
        ::_exit(127);
    }

    int childStatus = 0;
    require(::waitpid(crashingChild, &childStatus, 0) == crashingChild, "waitpid crashing scheduler child");
    require(WIFEXITED(childStatus) && WEXITSTATUS(childStatus) == 99, "crashing scheduler exited inside pre-commit hook");

    std::int64_t fencedRunnerPid = 0;
    {
        std::ifstream in(pidFile);
        require(static_cast<bool>(in) && (in >> fencedRunnerPid) && fencedRunnerPid > 0, "recorded fenced runner pid");
    }

    // The fenced runner must exit immediately on parent crash WITHOUT executing fakeRunner!
    require(waitFor([&] { return ::kill(static_cast<pid_t>(fencedRunnerPid), 0) != 0; }, milliseconds(3000)),
            "fenced runner exited immediately when scheduler died before commit");
    std::this_thread::sleep_for(milliseconds(150));
    require(countLines(runLog) == 0, "fenced runner never executed fakeRunner before commit");

    // Verify the "scheduled" job row exists and the trigger_input is still unprocessed.
    const auto preJobs = okValue(
        client->call("sql.query", {{"sql", "SELECT id, status, worker_id FROM nodetool_jobs WHERE workflow_id = ?"},
                                   {"params", Json::array({wfId})}})
            .wait(),
        "query pre-recovery jobs");
    const Json preJobRows = Json::parse(text(preJobs.payload));
    require(preJobRows.size() == 1, "one scheduled job row before recovery");
    const std::string crashedJobId = preJobRows.at(0).at(0).get<std::string>();
    require(preJobRows.at(0).at(1).get<std::string>() == "scheduled", "crashed job stayed scheduled");

    // Start a fresh SchedulerService: startup reconciliation fails the crashed "scheduled" job,
    // and the initial sweep dispatches the still-unprocessed trigger_input exactly ONCE!
    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open recovery service");

        // Startup reconciliation already failed the interrupted "scheduled" job BEFORE any sweep!
        const auto crashedJob = okValue(
            client->call("rows.get", {{"kind", "job"}, {"id", crashedJobId}, {"columns", Json::array({"id", "status", "error"})}}).wait(),
            "get crashed job after open");
        const Json crashedRow = Json::parse(text(crashedJob.payload));
        require(crashedRow.at("status").get<std::string>() == "failed", "startup reconciliation failed interrupted scheduled job");

        svc->runSweepNowForTest();
        svc->waitForIdleForTest(milliseconds(5000));
        require(countLines(runLog) == 1, "unprocessed input ran exactly once after recovery (got " + std::to_string(countLines(runLog)) + ")");
        (void)svc->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }

    // F1: Now test crashing AFTER markJobRunning persists scheduler:<pid>:<runnerPid> and
    // BEFORE releasing the launch fence. The input must STILL remain unprocessed (not lost!)
    // and execute once on recovery while the fenced child never runs fakeRunner.
    const fs::path pidFile2 = f.dir / "fenced-runner-2.pid";
    std::vector<std::string> childArgs2{
        gSelfExe,
        "--crash-before-release-fence",
        f.database.string(),
        regId,
        fakeRunner.string(),
        pidFile2.string(),
    };
    std::vector<char*> childArgv2;
    childArgv2.reserve(childArgs2.size() + 1);
    for (auto& s : childArgs2) childArgv2.push_back(s.data());
    childArgv2.push_back(nullptr);
    std::cout.flush();
    std::cerr.flush();

    const pid_t crashingChild2 = ::fork();
    require(crashingChild2 >= 0, "fork post-pid pre-fence crashing child");
    if (crashingChild2 == 0) {
        ::execv(childArgv2[0], childArgv2.data());
        ::_exit(127);
    }

    int childStatus2 = 0;
    require(::waitpid(crashingChild2, &childStatus2, 0) == crashingChild2, "waitpid post-pid crashing child");
    require(WIFEXITED(childStatus2) && WEXITSTATUS(childStatus2) == 98, "post-pid crashing child exited inside pre-fence hook");

    std::int64_t fencedRunnerPid2 = 0;
    {
        std::ifstream in(pidFile2);
        require(static_cast<bool>(in) && (in >> fencedRunnerPid2) && fencedRunnerPid2 > 0, "recorded fenced runner pid 2");
    }
    require(waitFor([&] { return ::kill(static_cast<pid_t>(fencedRunnerPid2), 0) != 0; }, milliseconds(3000)),
            "fenced runner 2 exited immediately on pre-fence crash");
    std::this_thread::sleep_for(milliseconds(150));
    require(countLines(runLog) == 1, "fenced runner 2 never executed fakeRunner before fence release");

    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open recovery service 2");
        svc->runSweepNowForTest();
        svc->waitForIdleForTest(milliseconds(5000));
        require(countLines(runLog) == 2,
                "F1: input from post-PID pre-fence crash was NOT lost and executed once (got " + std::to_string(countLines(runLog)) + ")");
        (void)svc->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }

    close(client);
    finish(f);
}

void testTransientRespawnFailurePreservesRestartIntent() {
    const Fixture f = makeFixture("triggers-w2-14-transient", 0);
    const fs::path countFile = f.dir / "respawn-count.txt";
    const fs::path readyLog = f.dir / "ready.log";
    const fs::path failLog = f.dir / "fail.log";
    const fs::path flakySched = writeExecutableScript(
        f.dir / "flaky-respawn-scheduler.sh",
        "#!/bin/sh\n"
        "n=0\n"
        "if [ -f \"" + countFile.string() + "\" ]; then n=$(cat \"" + countFile.string() + "\"); fi\n"
        "n=$((n + 1))\n"
        "echo \"$n\" > \"" + countFile.string() + "\"\n"
        "if [ \"$n\" -eq 2 ]; then\n"
        "  echo fail >> \"" + failLog.string() + "\"\n"
        "  exit 1\n"
        "fi\n"
        "echo \"$n $$\" >> \"" + readyLog.string() + "\"\n"
        "printf '{\"type\":\"ready\",\"pid\":%s,\"active\":true}\\n' \"$$\"\n"
        "while IFS= read -r line; do\n"
        "  case \"$line\" in\n"
        "    *shutdown*) exit 0 ;;\n"
        "  esac\n"
        "done\n"
        "exit 0\n");

    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-transient");
    auto client = connect(f.database, "1",
                          {"--idle-timeout-ms", "15000", "--scheduler", flakySched.string(), "--graph-runner", fakeRunner.string()});

    // Wait for attempt #1 to become ready and active.
    std::int64_t pid1 = 0;
    require(waitFor([&] {
        const Json st = status(*client);
        pid1 = st.at("schedulerPid").get<std::int64_t>();
        return pid1 > 0 && st.at("triggersActive").get<bool>() && countLines(readyLog) >= 1;
    }, milliseconds(5000)),
            "flaky scheduler attempt 1 became ready");

    // SIGKILL attempt #1. Attempt #2 exits 1 BEFORE ready (transient failure).
    // With ZERO RPCs issued, supervisor MUST preserve restart intent and auto-recover on attempt #3!
    require(::kill(static_cast<pid_t>(pid1), SIGKILL) == 0, "SIGKILL flaky scheduler attempt 1");

    require(waitFor([&] { return countLines(failLog) >= 1; }, milliseconds(5000)),
            "transient respawn failure (attempt 2) occurred");
    require(waitFor([&] {
        const Json st = status(*client);
        const std::int64_t pid3 = st.at("schedulerPid").get<std::int64_t>();
        return pid3 > 0 && pid3 != pid1 && countLines(readyLog) >= 2;
    }, milliseconds(8000)),
            "supervisor preserved restart intent across transient respawn failure and recovered on attempt 3");

    (void)client->call("daemon.stop").wait();
    close(client);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "daemon exited cleanly after transient recovery");
    finish(f);
}

void testPostFenceCrashAndFailedFenceRelease() {
    const Fixture f = makeFixture("triggers-fs3-fs4", 0);
    const fs::path runLog = f.dir / "fs3-fs4-runs.log";
    const fs::path pidFile = f.dir / "fs3-runner.pid";
    const fs::path fakeRunner = writeExecutableScript(
        f.dir / "fs3-runner.sh",
        "#!/bin/sh\n"
        "echo RAN >> \"" + runLog.string() + "\"\n"
        "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
        "exit 0\n");

    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const Json wfBody{
        {"name", "FS3 FS4 WF"},
        {"graph",
         {{"nodes", Json::array({{{"id", "man-fs3"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
          {"edges", Json::array()}}},
    };
    const std::string wfId = createWorkflow(client, wfBody);

    std::string regId;
    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open setup service fs3");
        const auto listed = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfId, std::move(cb)); });
        require(!listed.error.has_value(), "listByWorkflow fs3");
        regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "startTrigger fs3");
        (void)svc->shutdown(Clock::now() + std::chrono::seconds(5));
    }

    // FS-3: crash AFTER releaseLaunchFence() and BEFORE finalizing the claim.
    // The trigger_input was already durably claimed (processed=1) before releasing the fence,
    // so recovery must NOT re-dispatch and duplicate-execute the workflow.
    std::vector<std::string> childArgs{
        gSelfExe,
        "--crash-after-release-fence",
        f.database.string(),
        regId,
        fakeRunner.string(),
        pidFile.string(),
    };
    std::vector<char*> childArgv;
    childArgv.reserve(childArgs.size() + 1);
    for (auto& s : childArgs) childArgv.push_back(s.data());
    childArgv.push_back(nullptr);
    std::cout.flush();
    std::cerr.flush();

    const pid_t crashingChild = ::fork();
    require(crashingChild >= 0, "fork post-fence crashing child");
    if (crashingChild == 0) {
        ::execv(childArgv[0], childArgv.data());
        ::_exit(127);
    }
    int childStatus = 0;
    require(::waitpid(crashingChild, &childStatus, 0) == crashingChild, "waitpid post-fence crashing child");
    require(WIFEXITED(childStatus) && WEXITSTATUS(childStatus) == 97, "post-fence crashing child exited inside post-fence hook");

    // Wait briefly for the already-released runner to complete (or be terminated by reconciliation).
    (void)waitFor([&] { return countLines(runLog) >= 1; }, milliseconds(2000));

    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open recovery service fs3");
        svc->runSweepNowForTest();
        svc->waitForIdleForTest(milliseconds(5000));
        require(countLines(runLog) <= 1,
                "FS-3: post-fence crash must never duplicate workflow execution (got " + std::to_string(countLines(runLog)) + ")");
        require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_inputs WHERE processed = 0") == "0",
                "FS-3: input claimed before launch fence stays processed after recovery");
        require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_inputs WHERE cursor IS NOT NULL") == "0",
                "FS-3: launch_claim cursor finalized by startup reconciliation");
        (void)svc->shutdown(Clock::now() + std::chrono::seconds(5));
    }

    // FS-4: failed releaseLaunchFence() aborts the child cleanly and leaves trigger_input unprocessed.
    const std::size_t runsBeforeFs4 = countLines(runLog);
    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        opts.forceReleaseFenceFailureForTest = true;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open fs4 failing fence service");
        const auto fireRes = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json{{"attempt", "fs4"}}, std::nullopt, std::move(cb)); });
        require(fireRes.error.has_value(), "FS-4: fireTrigger fails when releaseLaunchFence() fails");
        svc->waitForIdleForTest(milliseconds(5000));
        (void)svc->shutdown(Clock::now() + std::chrono::seconds(5));
    }
    std::this_thread::sleep_for(milliseconds(100));
    require(countLines(runLog) == runsBeforeFs4, "FS-4: aborted child did not execute runner on fence failure");
    require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_inputs WHERE processed = 0") == "1",
            "FS-4: trigger_input remained unprocessed after failed releaseLaunchFence()");

    // Recovery run with healthy fence dispatches that preserved input once.
    {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open fs4 recovery service");
        svc->runSweepNowForTest();
        svc->waitForIdleForTest(milliseconds(5000));
        require(countLines(runLog) == runsBeforeFs4 + 1, "FS-4: unprocessed input ran once after fence recovered");
        require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_inputs WHERE processed = 0") == "0",
                "FS-4: input marked processed after successful launch");
        (void)svc->shutdown(Clock::now() + std::chrono::seconds(5));
    }

    close(client);
    finish(f);
}

void testInitialStartupFailureRetriesAutomatically() {
    const Fixture f = makeFixture("triggers-fs9-initial-retry", 0);
    const fs::path countFile = f.dir / "init-count.txt";
    const fs::path failLog = f.dir / "init-fail.log";
    const fs::path readyLog = f.dir / "init-ready.log";
    const fs::path flakyInitialSched = writeExecutableScript(
        f.dir / "flaky-initial-scheduler.sh",
        "#!/bin/sh\n"
        "n=0\n"
        "if [ -f \"" + countFile.string() + "\" ]; then n=$(cat \"" + countFile.string() + "\"); fi\n"
        "n=$((n + 1))\n"
        "echo \"$n\" > \"" + countFile.string() + "\"\n"
        "if [ \"$n\" -eq 1 ]; then\n"
        "  echo fail >> \"" + failLog.string() + "\"\n"
        "  exit 1\n"
        "fi\n"
        "echo \"$n $$\" >> \"" + readyLog.string() + "\"\n"
        "printf '{\"type\":\"ready\",\"pid\":%s,\"active\":true}\\n' \"$$\"\n"
        "while IFS= read -r line; do\n"
        "  case \"$line\" in\n"
        "    *shutdown*) exit 0 ;;\n"
        "  esac\n"
        "done\n"
        "exit 0\n");

    const fs::path fakeRunner = makeDummyGraphRunner(f.work / "fake-runner", "fake-runner-fs9");
    auto client = connect(f.database, "1",
                          {"--idle-timeout-ms", "15000", "--scheduler", flakyInitialSched.string(), "--graph-runner", fakeRunner.string()});

    // With ZERO trigger RPCs issued, supervisor must automatically retry after transient initial failure!
    require(waitFor([&] { return countLines(failLog) >= 1; }, milliseconds(5000)),
            "FS-9: initial transient startup failure occurred");
    require(waitFor([&] {
        const Json st = status(*client);
        return countLines(readyLog) >= 1 && st.at("triggersActive").get<bool>() && st.at("schedulerPid").get<std::int64_t>() > 0;
    }, milliseconds(5000)),
            "FS-9: supervisor retried initial startup automatically without any trigger RPC");

    (void)client->call("daemon.stop").wait();
    close(client);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(6000)), "FS-9: daemon exited cleanly");
    finish(f);
}
#endif

void testShutdownStopsDispatchBeforeJoiningJobs() {
    const Fixture f = makeFixture("triggers-fs1-shutdown", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const std::string wfQueue = createWorkflow(
        client,
        {{"name", "FS1 Queue WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "q-fs1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "queue"}}}}})},
           {"edges", Json::array()}}}});

    std::atomic<int> started{0};
    std::mutex m;
    std::condition_variable cv;
    bool firstEntered = false;

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = true;
    opts.sweepInterval = milliseconds(50);
    opts.jobRunner = [&](const sched::TriggerJobSpec&, const std::atomic<bool>& cancelFlag) -> sched::TriggerJobResult {
        started.fetch_add(1, std::memory_order_relaxed);
        {
            const std::lock_guard lock(m);
            firstEntered = true;
        }
        cv.notify_all();
        const auto until = Clock::now() + std::chrono::seconds(5);
        while (!cancelFlag.load(std::memory_order_relaxed) && Clock::now() < until) {
            std::this_thread::sleep_for(milliseconds(10));
        }
        return sched::TriggerJobResult{cancelFlag.load(std::memory_order_relaxed) ? "cancelled" : "completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open fs1 service");
    const std::string regId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfQueue, std::move(cb)); }).result.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "start fs1 trigger");

    // Fire 1 running job + 3 queued jobs so settleCompletedJob -> runDispatchPass would keep launching
    // new runners if shutdown() did not fence dispatch and stop workerThread first.
    const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json{{"n", 0}}, std::nullopt, std::move(cb)); });
    require(!first.error.has_value(), "FS-1: first job started");
    {
        std::unique_lock lock(m);
        require(cv.wait_for(lock, milliseconds(3000), [&] { return firstEntered; }), "FS-1: first job entered");
    }
    std::atomic<int> queuedSettled{0};
    for (int i = 1; i <= 3; ++i) {
        svc->fireTrigger("1", regId, Json{{"n", i}}, std::nullopt, [&queuedSettled](sched::TriggerRpcOutcome) {
            queuedSettled.fetch_add(1, std::memory_order_relaxed);
        });
    }
    std::this_thread::sleep_for(milliseconds(60));

    // Must stop workerThread before final cancel/join and never leave unjoined threads.
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete,
            "FS-1: shutdown completed cleanly with all job threads joined");
    require(queuedSettled.load(std::memory_order_relaxed) == 3, "FS-1: queued waiters settled during shutdown");
    require(started.load(std::memory_order_relaxed) == 1, "FS-1: no new queued jobs launched after shutdown began");
    svc.reset();
    close(client);
    finish(f);
}

void testFolderLockUndeletableStaleLockRespectsDeadline() {
    const fs::path dir = freshDir("folder-lock-fs2");
    const fs::path dbPath = dir / "nodetool.sqlite3";
    fs::path lockDir = dbPath;
    lockDir += ".locks";
    fs::create_directories(lockDir);

    std::string key = "1";
    key.push_back('\0');
    key += "proj-undeletable";
    const fs::path staleDirLock = lockDir / (wire::sha256Hex(key).substr(0, 40) + ".lock");
    fs::create_directories(staleDirLock);
    fs::last_write_time(staleDirLock, fs::file_time_type::clock::now() - std::chrono::seconds(60));

    // FS-2: an undeletable stale lock (directory at m_file) must back off and exit at deadline, not spin forever.
    const auto t0 = Clock::now();
    {
        nodetool::daemon::server::savefiles::FolderLock lock(dbPath, "1", "proj-undeletable", t0 + milliseconds(120));
        require(!lock.held(), "FS-2: undeletable stale lock must not report held()");
    }
    const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - t0).count();
    require(elapsedMs >= 80 && elapsedMs < 2000,
            "FS-2: undeletable stale lock exited near deadline with backoff (elapsedMs=" + std::to_string(elapsedMs) + ")");

    // Verify a normal stale regular lock file IS reclaimed promptly.
    std::string key2 = "1";
    key2.push_back('\0');
    key2 += "proj-reclaimable";
    const fs::path staleFileLock = lockDir / (wire::sha256Hex(key2).substr(0, 40) + ".lock");
    {
        std::ofstream out(staleFileLock, std::ios::binary | std::ios::trunc);
        out << "99999\nstale\n";
    }
    fs::last_write_time(staleFileLock, fs::file_time_type::clock::now() - std::chrono::seconds(60));
    {
        nodetool::daemon::server::savefiles::FolderLock lock(dbPath, "1", "proj-reclaimable", Clock::now() + milliseconds(2000));
        require(lock.held(), "FS-2: normal stale regular lock file reclaimed");
    }

    std::error_code ec;
    fs::remove_all(dir, ec);
}

void testFolderLockProtocolAndRecovery() {
    namespace savefiles = nodetool::daemon::server::savefiles;
    const fs::path dir = freshDir("folder-lock-protocol");
    const fs::path dbPath = dir / "nodetool.sqlite3";
    fs::path lockDir = dbPath;
    lockDir += ".locks";
    fs::create_directories(lockDir);

    const auto lockPathFor = [&](const std::string& projectId) {
        std::string key = "1";
        key.push_back('\0');
        key += projectId;
        return lockDir / (wire::sha256Hex(key).substr(0, 40) + ".lock");
    };
    const auto splitLines = [](const std::string& text) {
        std::vector<std::string> out;
        std::size_t pos = 0;
        while (true) {
            const std::size_t nl = text.find('\n', pos);
            if (nl == std::string::npos) {
                out.push_back(text.substr(pos));
                break;
            }
            out.push_back(text.substr(pos, nl - pos));
            pos = nl + 1;
        }
        return out;
    };
    const auto readText = [](const fs::path& p) {
        std::ifstream in(p, std::ios::binary);
        require(static_cast<bool>(in), "readText open failed: " + p.string());
        std::ostringstream ss;
        ss << in.rdbuf();
        return ss.str();
    };
    const auto writeText = [](const fs::path& p, const std::string& data) {
        std::ofstream out(p, std::ios::binary | std::ios::trunc);
        require(static_cast<bool>(out), "writeText open failed: " + p.string());
        out << data;
    };

    // (c) Written <hash>.lock matches Node.js folder-lock-file.ts 5-line format.
    std::string myHost;
    std::string myScope;
    std::string myStarted;
    {
        const auto lockFile = lockPathFor("proj-format");
        const auto tConstruct = Clock::now();
        {
            savefiles::FolderLock lock(dbPath, "1", "proj-format", tConstruct + milliseconds(2000));
            require(lock.held(), "F2: FolderLock acquired for format verification");
            require(lock.lockFile() == lockFile, "F2: lockFile() matches expected path");
            const auto lines = splitLines(readText(lockFile));
            require(lines.size() == 6 && lines[5].empty(),
                    "F2: lock file has exact 5 newline-terminated lines, got " + std::to_string(lines.size()));
            require(lines[0] == std::to_string(nodetool::daemon::transport::selfPid()),
                    "F2: line 0 is current PID");
            myHost = lines[1];
            require(!myHost.empty() && myHost != "daemon", "F2: line 1 is real hostname, got " + myHost);
#if !defined(_WIN32)
            char hostBuf[1024]{};
            if (::gethostname(hostBuf, sizeof(hostBuf) - 1) == 0) {
                require(myHost == std::string(hostBuf), "F2: hostname matches gethostname()");
            }
#endif
            require(lines[2].size() == 32, "F2: line 2 is 32-char hex token");
            for (const char c : lines[2]) {
                require((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'), "F2: token is lowercase hex");
            }
            myScope = lines[3];
            require(!myScope.empty() && myScope != "daemon", "F2: line 3 is non-empty platform/boot scope");
#if defined(__APPLE__)
            require(myScope.rfind("darwin:", 0) == 0, "F2: macOS scope starts with darwin:, got " + myScope);
            require(lines[4].empty(), "F2: macOS started field is empty");
#elif defined(__linux__)
            require(myScope.rfind("linux:", 0) == 0, "F2: Linux scope starts with linux:, got " + myScope);
            require(myScope.find(':', 6) != std::string::npos, "F2: Linux scope includes boot_id and pid ns");
            require(!lines[4].empty(), "F2: Linux started field is non-empty");
#elif defined(_WIN32)
            require(myScope.rfind("win32:", 0) == 0, "F2: Windows scope starts with win32:, got " + myScope);
            require(lines[4].empty(), "F2: Windows started field is empty");
#endif
            myStarted = lines[4];
        }
        // Destructor with default 2000ms heartbeat must wake and join immediately with zero delay.
        const auto totalMs = std::chrono::duration_cast<milliseconds>(Clock::now() - tConstruct).count();
        require(totalMs < 500, "F3: short lock construct+destroy completed without heartbeat sleep (ms=" +
                                   std::to_string(totalMs) + ")");
        require(!fs::exists(lockFile), "F3: lock file removed on release");
        fs::path guardFile = lockFile;
        guardFile += ".guard";
        require(!fs::exists(guardFile), "F3: guard file removed after release");
    }

    // Obtain a guaranteed-dead local PID.
    std::int64_t deadPid = 999999;
#if !defined(_WIN32)
    {
        const pid_t child = ::fork();
        require(child >= 0, "F1: fork helper for dead PID");
        if (child == 0) ::_exit(0);
        int status = 0;
        require(::waitpid(child, &status, 0) == child, "F1: waitpid for dead PID");
        deadPid = static_cast<std::int64_t>(child);
    }
#endif

    // (a) Dead local PID lock file is reclaimed immediately (< 1s, not 15s) even when mtime is fresh.
    {
        const auto lockFile = lockPathFor("proj-dead-pid");
        writeText(lockFile,
                  std::to_string(deadPid) + "\n" + myHost + "\n" + "deadbeef0123456789abcdef01234567\n" + myScope + "\n" +
                      myStarted + "\n");
        const auto t0 = Clock::now();
        savefiles::FolderLock lock(dbPath, "1", "proj-dead-pid", t0 + milliseconds(3000),
                                   savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - t0).count();
        require(lock.held(), "F1: dead local PID lock reclaimed");
        require(elapsedMs < 1000, "F1: dead local PID lock reclaimed immediately (ms=" + std::to_string(elapsedMs) + ")");
    }

    // Dead PID with foreign host or legacy 3-line (no scope) is NOT reclaimed while fresh.
    {
        const auto lockFile = lockPathFor("proj-other-scope");
        const std::string foreignText = std::to_string(deadPid) + "\n" + myHost + "\nlegacytoken\n";
        writeText(lockFile, foreignText);
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-other-scope", Clock::now() + milliseconds(120),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(!lock.held(), "F1: legacy 3-line lock without scope is not reclaimed while fresh");
        }
        require(readText(lockFile) == foreignText, "F1: legacy 3-line lock preserved while fresh");
        fs::last_write_time(lockFile, fs::file_time_type::clock::now() - std::chrono::seconds(120));
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-other-scope", Clock::now() + milliseconds(2000),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(lock.held(), "F1: legacy 3-line lock reclaimed once stale");
        }
    }

    // (b) Live local PID lock file is NOT reclaimed prematurely.
    {
        const auto lockFile = lockPathFor("proj-live-pid");
        const std::string liveText = std::to_string(nodetool::daemon::transport::selfPid()) + "\n" + myHost + "\n" +
                                     "11111111222222223333333344444444\n" + myScope + "\n" + myStarted + "\n";
        writeText(lockFile, liveText);
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-live-pid", Clock::now() + milliseconds(150),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(!lock.held(), "F1: live local PID lock must not be reclaimed prematurely");
        }
        require(readText(lockFile) == liveText, "F1: live local PID lock file left untouched");
#if defined(__linux__)
        // On Linux, a live local process with matching starttime is never stale even when mtime > staleMs.
        fs::last_write_time(lockFile, fs::file_time_type::clock::now() - std::chrono::seconds(120));
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-live-pid", Clock::now() + milliseconds(150),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(50), milliseconds(5000)});
            require(!lock.held(), "F1: Linux live PID with matching starttime is kept even past staleMs");
        }
        require(readText(lockFile) == liveText, "F1: Linux live PID lock file still untouched");
#endif
        fs::remove(lockFile);
    }

    // Truncated / mid-write lock file waits while fresh, then reclaims once stale.
    {
        const auto lockFile = lockPathFor("proj-truncated");
        writeText(lockFile, "123\n");
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-truncated", Clock::now() + milliseconds(100),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(!lock.held(), "F1: fresh truncated lock file is not reclaimed immediately");
        }
        require(fs::exists(lockFile), "F1: fresh truncated lock file preserved while writer may be mid-write");
        fs::last_write_time(lockFile, fs::file_time_type::clock::now() - std::chrono::seconds(120));
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-truncated", Clock::now() + milliseconds(2000),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(lock.held(), "F1: stale truncated lock file reclaimed");
        }

        // Oversized (> 64 KiB) corrupt lock file and guard file recover once stale.
        writeText(lockFile, std::string(70U * 1024U, 'x'));
        fs::path guardFile = lockFile;
        guardFile += ".guard";
        writeText(guardFile, std::string(70U * 1024U, 'g'));
        const auto oldTime = fs::file_time_type::clock::now() - std::chrono::seconds(120);
        fs::last_write_time(lockFile, oldTime);
        fs::last_write_time(guardFile, oldTime);
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-truncated", Clock::now() + milliseconds(2000),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            require(lock.held(), "F1/F3: stale oversized (>64 KiB) lock and guard files reclaimed");
        }
        require(!fs::exists(guardFile), "F3: oversized stale guard removed");
    }

    // (d) Heartbeat refreshes m_file mtime while held, and release preserves foreign lock file.
    {
        const auto lockFile = lockPathFor("proj-heartbeat");
        const auto tStart = Clock::now();
        {
            savefiles::FolderLock lock(
                dbPath, "1", "proj-heartbeat", tStart + milliseconds(2000),
                savefiles::FolderLockOptions{milliseconds(40), milliseconds(15000), milliseconds(5000)});
            require(lock.held(), "F3: acquired lock for heartbeat test");
            const auto backdated = fs::file_time_type::clock::now() - std::chrono::seconds(10);
            fs::last_write_time(lockFile, backdated);
            const bool refreshed = waitFor(
                [&] {
                    std::error_code ec2;
                    const auto mtime = fs::last_write_time(lockFile, ec2);
                    return !ec2 && mtime > backdated + std::chrono::seconds(5);
                },
                milliseconds(1500));
            require(refreshed, "F3: heartbeat refreshed m_file mtime while held");
        }
        require(!fs::exists(lockFile), "F3: lock file removed cleanly on destruction");

        // Destructor must not remove a lock file whose contents belong to another owner.
        const std::string foreignOwned = std::to_string(nodetool::daemon::transport::selfPid()) + "\n" + myHost +
                                         "\nffffffffffffffffffffffffffffffff\n" + myScope + "\n" + myStarted + "\n";
        {
            savefiles::FolderLock lock(dbPath, "1", "proj-heartbeat", Clock::now() + milliseconds(2000));
            require(lock.held(), "F3: acquired lock for foreign-overwrite release check");
            writeText(lockFile, foreignOwned);
        }
        require(fs::exists(lockFile) && readText(lockFile) == foreignOwned,
                "F3: release left foreign-owned lock file intact");
        fs::remove(lockFile);
    }

    // (e) Stale guard file (> 5s) is safely recovered without removing a freshly acquired lock.
    {
        const auto lockFile = lockPathFor("proj-stale-guard");
        fs::path guardFile = lockFile;
        guardFile += ".guard";

        // Stale regular guard file + dead PID lock file -> recovered promptly.
        writeText(lockFile,
                  std::to_string(deadPid) + "\n" + myHost + "\n" + "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n" + myScope + "\n" +
                      myStarted + "\n");
        writeText(guardFile, "stale-guard-token");
        fs::last_write_time(guardFile, fs::file_time_type::clock::now() - std::chrono::seconds(30));
        {
            const auto t0 = Clock::now();
            savefiles::FolderLock lock(dbPath, "1", "proj-stale-guard", t0 + milliseconds(2000));
            const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - t0).count();
            require(lock.held(), "F3: stale guard file recovered and lock acquired");
            require(elapsedMs < 1000, "F3: stale guard recovery was fast (ms=" + std::to_string(elapsedMs) + ")");
        }
        require(!fs::exists(guardFile), "F3: guard cleaned up after release");

        // Stale legacy guard directory -> recovered promptly.
        writeText(lockFile,
                  std::to_string(deadPid) + "\n" + myHost + "\n" + "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n" + myScope + "\n" +
                      myStarted + "\n");
        fs::create_directories(guardFile);
        fs::last_write_time(guardFile, fs::file_time_type::clock::now() - std::chrono::seconds(30));
        {
            savefiles::FolderLock lock(dbPath, "1", "proj-stale-guard", Clock::now() + milliseconds(2000));
            require(lock.held(), "F3: stale legacy guard directory recovered");
        }
        require(!fs::exists(guardFile), "F3: legacy guard directory removed");

        // Fresh guard held while another owner replaces a dead lock with a freshly acquired live lock:
        // FolderLock re-checks under guard and MUST NOT remove the newly acquired live lock.
        writeText(lockFile,
                  std::to_string(deadPid) + "\n" + myHost + "\n" + "cccccccccccccccccccccccccccccccc\n" + myScope + "\n" +
                      myStarted + "\n");
        writeText(guardFile, "peer-fresh-guard");
        const std::string freshLiveLock = std::to_string(nodetool::daemon::transport::selfPid()) + "\n" + myHost + "\n" +
                                          "dddddddddddddddddddddddddddddddd\n" + myScope + "\n" + myStarted + "\n";
        std::atomic<bool> peerWriteOk{false};
        std::atomic<bool> peerGuardRemoved{false};
        bool contenderHeld = false;
        {
            std::jthread peer([&] {
                std::this_thread::sleep_for(milliseconds(60));
                std::ofstream out(lockFile, std::ios::binary | std::ios::trunc);
                if (out) {
                    out << freshLiveLock;
                    out.flush();
                    peerWriteOk.store(static_cast<bool>(out));
                }
                std::error_code ec2;
                peerGuardRemoved.store(fs::remove(guardFile, ec2) && !ec2);
            });
            savefiles::FolderLock lock(
                dbPath, "1", "proj-stale-guard", Clock::now() + milliseconds(250),
                savefiles::FolderLockOptions{milliseconds(2000), milliseconds(60000), milliseconds(5000)});
            contenderHeld = lock.held();
        }
        require(peerWriteOk.load(), "F3: peer wrote freshly acquired live lock");
        require(peerGuardRemoved.load(), "F3: peer released guard before contender deadline");
        require(!contenderHeld, "F3: contender did not steal freshly acquired live lock after guard release");
        require(fs::exists(lockFile) && readText(lockFile) == freshLiveLock,
                "F3: re-read under guard preserved freshly acquired live lock");
        fs::remove(lockFile);
    }

    std::error_code ec;
    fs::remove_all(dir, ec);
}

void testDeliveryFailuresTruncationAndDebounceShutdown() {
    const Fixture f = makeFixture("triggers-fs5-fs8", 0);
    const fs::path watchDir = f.dir / "watched";
    const fs::path truncDir = f.dir / "truncated";
    const fs::path debounceDir = f.dir / "debounced";
    fs::create_directories(watchDir);
    fs::create_directories(truncDir);
    fs::create_directories(debounceDir);

    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    std::atomic<std::int64_t> fakeNow{mustIso("2026-07-01T12:00:00.000Z")};

    const std::string wfSched = createWorkflow(
        client,
        {{"name", "FS5 Schedule WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "int-fs5"},
                                   {"type", "nodetool.triggers.IntervalTrigger"},
                                   {"data", {{"interval_seconds", 10}, {"emit_on_start", false}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfFwRetry = createWorkflow(
        client,
        {{"name", "FS7 FileWatch Retry WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw-fs7"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data", {{"path", watchDir.string()}, {"patterns", Json::array({"*.txt"})}, {"debounce_seconds", 1}, {"catch_up", true}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfTrunc = createWorkflow(
        client,
        {{"name", "FS6 Truncated FileWatch WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw-fs6"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data", {{"path", truncDir.string()}, {"patterns", Json::array({"*.txt"})}, {"catch_up", true}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfDebounce = createWorkflow(
        client,
        {{"name", "FS8 Debounce Shutdown WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw-fs8"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data", {{"path", debounceDir.string()}, {"patterns", Json::array({"*.txt"})}, {"debounce_seconds", 5}, {"catch_up", true}}}}})},
           {"edges", Json::array()}}}});

    const std::string anchorIso = triggers::isoFromMs(fakeNow.load());
    sql(f.database, "UPDATE trigger_registrations SET created_at = '" + anchorIso + "', updated_at = '" + anchorIso + "'");

    std::mutex ranMutex;
    std::vector<sched::TriggerJobSpec> ran;
    auto makeOpts = [&](std::size_t snapCap = 10000) {
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = false;
        opts.fileWatchSnapshotCap = snapCap;
        opts.nowMs = [&] { return fakeNow.load(); };
        opts.jobRunner = [&](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) -> sched::TriggerJobResult {
            const std::lock_guard lock(ranMutex);
            ran.push_back(spec);
            return sched::TriggerJobResult{"completed", std::nullopt};
        };
        return opts;
    };

    auto svc = okValue(sched::SchedulerService::open(makeOpts(10000)), "open fs5-fs8 service");

    // --- FS-5: scheduled tick delivery failure must not advance last_fired_at ---
    const std::string schedId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfSched, std::move(cb)); }).result.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", schedId, std::move(cb)); }).error.has_value(), "start fs5 schedule");

    sql(f.database, "CREATE TRIGGER tst_fail_ti BEFORE INSERT ON trigger_inputs BEGIN SELECT RAISE(ABORT, 'simulated db error'); END;");
    fakeNow.fetch_add(11000);
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        require(ran.empty(), "FS-5: no run when deliverTriggerInput failed");
    }
    const Json schedAfterFail = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfSched, std::move(cb)); }).result.at("triggers").at(0);
    require(schedAfterFail.at("last_fired_at").is_null(), "FS-5: last_fired_at not advanced on delivery failure");
    require(!schedAfterFail.at("last_error").is_null(), "FS-5: last_error recorded on delivery failure");

    sql(f.database, "DROP TRIGGER tst_fail_ti;");
    // Re-sweep WITHOUT advancing fakeNow: the failed tick must now deliver and run!
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        require(ran.size() == 1, "FS-5: failed scheduled tick retried and ran after DB recovered");
    }
    const Json schedAfterOk = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfSched, std::move(cb)); }).result.at("triggers").at(0);
    require(!schedAfterOk.at("last_fired_at").is_null(), "FS-5: last_fired_at set after successful delivery");
    require(schedAfterOk.at("last_error").is_null(), "FS-5: last_error cleared after successful delivery");
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", schedId, std::move(cb)); });

    // --- FS-7: file-watch event delivery failure retained and retried ---
    const std::string fwRetryId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFwRetry, std::move(cb)); }).result.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", fwRetryId, std::move(cb)); }).error.has_value(), "start fs7 watch");
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();

    {
        std::ofstream(watchDir / "retry.txt") << "hello";
    }
    svc->runSweepNowForTest(); // queued in pending (debounce=1s)
    fakeNow.fetch_add(2000);   // past debounce
    sql(f.database, "CREATE TRIGGER tst_fail_ti BEFORE INSERT ON trigger_inputs BEGIN SELECT RAISE(ABORT, 'simulated fw error'); END;");
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        require(ran.size() == 1, "FS-7: no file-watch run when deliverTriggerInput failed");
    }
    const Json fwAfterFail = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFwRetry, std::move(cb)); }).result.at("triggers").at(0);
    require(!fwAfterFail.at("last_error").is_null(), "FS-7: last_error recorded on file-watch delivery failure");

    sql(f.database, "DROP TRIGGER tst_fail_ti;");
    svc->runSweepNowForTest();
    svc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        require(ran.size() == 2, "FS-7: failed file-watch event retained and delivered on next sweep");
        require(ran.back().triggerEvent.at("payload").at("event") == "created", "FS-7: retried event is created");
    }
    const Json fwAfterOk = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFwRetry, std::move(cb)); }).result.at("triggers").at(0);
    require(fwAfterOk.at("last_error").is_null(), "FS-7: last_error cleared after successful retry");
    (void)syncRpc([&](auto cb) { svc->stopTrigger("1", fwRetryId, std::move(cb)); });

    // --- FS-6: truncated directory scans suppress false deletion events & record last_error ---
    // Baseline 3 files with full cap (10000) so cursor records all 3; then reopen with cap=2 so
    // BOTH catch-up AND steady-state scans are guaranteed truncated with >= 1 existing file omitted.
    {
        std::ofstream(truncDir / "a.txt") << "a";
        std::ofstream(truncDir / "b.txt") << "b";
        std::ofstream(truncDir / "c.txt") << "c";
    }
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete, "shutdown before fs6 baseline");
    svc.reset();

    std::string truncId;
    {
        auto svcBase = okValue(sched::SchedulerService::open(makeOpts(10000)), "open fs6 baseline service");
        truncId = syncRpc([&](auto cb) { svcBase->listByWorkflow("1", wfTrunc, std::move(cb)); })
                      .result.at("triggers")
                      .at(0)
                      .at("id")
                      .get<std::string>();
        require(!syncRpc([&](auto cb) { svcBase->startTrigger("1", truncId, std::move(cb)); }).error.has_value(), "start fs6 watch");
        svcBase->runSweepNowForTest(); // baseline captures all 3 files
        svcBase->waitForIdleForTest();
        require(svcBase->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete,
                "shutdown fs6 baseline (persists 3-entry cursor)");
    }

    auto svcTrunc = okValue(sched::SchedulerService::open(makeOpts(2)), "reopen for fs6 truncated catchup+steady");
    const std::size_t beforeTrunc = ran.size();
    svcTrunc->runSweepNowForTest(); // catch-up scan hits cap=2 -> truncated!
    svcTrunc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        for (std::size_t i = beforeTrunc; i < ran.size(); ++i) {
            require(ran[i].triggerEvent.at("payload").at("event") != "deleted",
                    "FS-6: catch-up truncated scan must not emit bogus deleted events");
        }
    }
    const Json truncAfterCatchup =
        syncRpc([&](auto cb) { svcTrunc->listByWorkflow("1", wfTrunc, std::move(cb)); }).result.at("triggers").at(0);
    require(truncAfterCatchup.at("last_error").is_string() &&
                truncAfterCatchup.at("last_error").get<std::string>().find("truncated") != std::string::npos,
            "FS-6: catch-up truncated scan records last_error");

    // Second sweep exercises steady-state truncation against the preserved 3-entry snapshot.
    svcTrunc->runSweepNowForTest();
    svcTrunc->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        for (std::size_t i = beforeTrunc; i < ran.size(); ++i) {
            require(ran[i].triggerEvent.at("payload").at("event") != "deleted",
                    "FS-6: steady-state truncated scan must not emit bogus deleted events");
        }
    }
    const Json truncAfterSteady =
        syncRpc([&](auto cb) { svcTrunc->listByWorkflow("1", wfTrunc, std::move(cb)); }).result.at("triggers").at(0);
    require(truncAfterSteady.at("last_error").is_string() &&
                truncAfterSteady.at("last_error").get<std::string>().find("truncated") != std::string::npos,
            "FS-6: steady-state truncated scan records last_error");
    (void)syncRpc([&](auto cb) { svcTrunc->stopTrigger("1", truncId, std::move(cb)); });
    require(svcTrunc->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete, "shutdown fs6 truncated");
    svcTrunc.reset();

    // --- FS-8: shutdown while debounced events are pending preserves them for restart catch-up ---
    {
        std::ofstream(debounceDir / "existing.txt") << "initial";
    }
    auto svcDeb1 = okValue(sched::SchedulerService::open(makeOpts(10000)), "open fs8 service 1");
    const std::string debId =
        syncRpc([&](auto cb) { svcDeb1->listByWorkflow("1", wfDebounce, std::move(cb)); }).result.at("triggers").at(0).at("id").get<std::string>();
    require(!syncRpc([&](auto cb) { svcDeb1->startTrigger("1", debId, std::move(cb)); }).error.has_value(), "start fs8 watch");
    svcDeb1->runSweepNowForTest(); // baseline: existing.txt
    svcDeb1->waitForIdleForTest();
    const std::size_t beforeDeb = ran.size();

    {
        std::ofstream(debounceDir / "pending_new.txt") << "new";
        fs::remove(debounceDir / "existing.txt");
    }
    svcDeb1->runSweepNowForTest(); // queued in pending (debounce=5s not elapsed)
    svcDeb1->waitForIdleForTest();
    {
        const std::lock_guard lock(ranMutex);
        require(ran.size() == beforeDeb, "FS-8: debounced events not yet delivered before debounce elapses");
    }
    // Shut down immediately while events are still pending in memory!
    require(svcDeb1->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete, "shutdown fs8 service 1");
    svcDeb1.reset();

    // Restart and sweep: catch-up must deliver both the pending created and pending deleted events!
    auto svcDeb2 = okValue(sched::SchedulerService::open(makeOpts(10000)), "open fs8 service 2");
    svcDeb2->runSweepNowForTest();
    svcDeb2->waitForIdleForTest();
    bool sawPendingCreated = false;
    bool sawPendingDeleted = false;
    {
        const std::lock_guard lock(ranMutex);
        for (std::size_t i = beforeDeb; i < ran.size(); ++i) {
            const auto& pl = ran[i].triggerEvent.at("payload");
            const std::string ev = pl.at("event").get<std::string>();
            const std::string p = pl.at("path").get<std::string>();
            if (ev == "created" && p.find("pending_new.txt") != std::string::npos) sawPendingCreated = true;
            if (ev == "deleted" && p.find("existing.txt") != std::string::npos) sawPendingDeleted = true;
        }
    }
    require(sawPendingCreated, "FS-8: pending debounced created event preserved across shutdown");
    require(sawPendingDeleted, "FS-8: pending debounced deleted event preserved across shutdown");
    (void)syncRpc([&](auto cb) { svcDeb2->stopTrigger("1", debId, std::move(cb)); });
    require(svcDeb2->shutdown(Clock::now() + std::chrono::seconds(5)) == nodetool::ShutdownStatus::Complete, "shutdown fs8 service 2");
    svcDeb2.reset();

    close(client);
    finish(f);
}

void testStartupReconciliationFailureBlocksOpen() {
    const Fixture f = makeFixture("triggers-fs10-reconcile-fail", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    // Shut down client so sql.query fails during startup orphan reconciliation.
    close(client);

    sched::SchedulerStore store(*client);
    const auto listed = store.listInterruptedSchedulerJobs();
    require(!listed.has_value(), "FS-10: listInterruptedSchedulerJobs returns error on query failure");

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    const auto opened = sched::SchedulerService::open(std::move(opts));
    require(!opened.has_value(), "FS-10: SchedulerService::open fails when orphan reconciliation fails");

    finish(f);
}

#if !defined(_WIN32)
class ScopedEnvVarGuard {
public:
    ScopedEnvVarGuard(std::string name, std::optional<std::string> value) : m_name(std::move(name)) {
        // NOLINTNEXTLINE(concurrency-mt-unsafe): test-local process env isolation
        if (const char* prev = std::getenv(m_name.c_str()); prev != nullptr) {
            m_prev = std::string(prev);
        }
        apply(value);
    }
    ~ScopedEnvVarGuard() { apply(m_prev); }
    ScopedEnvVarGuard(const ScopedEnvVarGuard&) = delete;
    ScopedEnvVarGuard& operator=(const ScopedEnvVarGuard&) = delete;

private:
    void apply(const std::optional<std::string>& v) {
        if (v) {
            // NOLINTNEXTLINE(concurrency-mt-unsafe): test-local process env isolation
            (void)::setenv(m_name.c_str(), v->c_str(), 1);
        } else {
            // NOLINTNEXTLINE(concurrency-mt-unsafe): test-local process env isolation
            (void)::unsetenv(m_name.c_str());
        }
    }

    std::string m_name;
    std::optional<std::string> m_prev;
};

void testPythonWorkerFlagForwardingAndTokenRedaction() {
    // Part 1: Daemon CLI flags -> SchedulerSupervisor -> nodetool-scheduler -> nodetool-graph-runner run,
    // verifying token travels via NODETOOL_PYTHON_WORKER_TOKEN env (NEVER in argv, ASTRA-F-CPP-2),
    // plus boundary-spanning stderr redaction across 512 B and 2 MiB truncation points (ASTRA-F-CPP-5).
    {
        const Fixture f = makeFixture("triggers-f2-python-cli", 0);
        const fs::path argsFile = f.dir / "captured-args.txt";
        const fs::path envTokenFile = f.dir / "captured-env-token.txt";
        const fs::path failModeFile = f.dir / "fail.mode";
        const std::string secretToken = "super-secret-daemon-py-token-777";
        const fs::path fakeRunner = writeExecutableScript(
            f.dir / "capture-python-runner.sh",
            "#!/bin/sh\n"
            ": > \"" + argsFile.string() + "\"\n"
            "for arg in \"$@\"; do\n"
            "  printf '%s\\n' \"$arg\" >> \"" + argsFile.string() + "\"\n"
            "done\n"
            "printf '%s' \"${NODETOOL_PYTHON_WORKER_TOKEN:-}\" > \"" + envTokenFile.string() + "\"\n"
            "if [ -f \"" + failModeFile.string() + "\" ]; then\n"
            "  MODE=$(cat \"" + failModeFile.string() + "\")\n"
            "  if [ \"$MODE\" = \"json\" ]; then\n"
            "    printf 'auth failure for token=%s\\n' \"" + secretToken + "\" >&2\n"
            "    printf '{\"type\":\"job_update\",\"status\":\"failed\",\"error\":\"rejected token=%s\"}\\n' \"" + secretToken + "\"\n"
            "    exit 1\n"
            "  elif [ \"$MODE\" = \"stderr512\" ]; then\n"
            "    awk -v tok=\"" + secretToken + "\" 'BEGIN { s=\"\"; for(i=0;i<500;i++) s=s \"x\"; printf \"%s%s-tail\\n\", s, tok }' >&2\n"
            "    exit 1\n"
            "  elif [ \"$MODE\" = \"stderr2m\" ]; then\n"
            "    awk -v tok=\"" + secretToken + "\" 'BEGIN { p=\"\"; for(i=0;i<1024;i++) p=p \"a\"; "
            "      for(i=0;i<1024;i++) printf \"%s\", p; "
            "      printf \"MID-%s-END\\n\", tok; "
            "      for(i=0;i<1100;i++) printf \"%s\", p; }' >&2\n"
            "    exit 1\n"
            "  fi\n"
            "fi\n"
            "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
            "exit 0\n");
        {
            std::ofstream out(f.dir / "guest.js", std::ios::binary | std::ios::trunc);
            require(static_cast<bool>(out), "write guest.js for f2 cli test");
            out << "// test guest bundle\n";
        }
        fs::create_directories(f.dir / "guest.assets");

        auto client = connect(f.database, "1",
                              {"--idle-timeout-ms", "15000",
                               "--trigger-sweep-ms", "200",
                               "--graph-runner", fakeRunner.string(),
                               "--python-worker-url", "wss://worker.local.test/ws",
                               "--python-worker-token", secretToken,
                               "--python-worker-cmd", "/opt/venv/bin/python"});

        const Json wfBody{
            {"name", "F2 Python CLI Forwarding WF"},
            {"graph",
             {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
              {"edges", Json::array()}}},
        };
        const std::string wfId = createWorkflow(client, wfBody);
        const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "list f2 cli trigger");
        const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
        (void)okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "start f2 cli trigger");

        const auto firedOk = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"k", 1}}}}).wait(), "fire f2 ok");
        const std::string okJobId = firedOk.result.at("job_id").get<std::string>();

        std::string okStatus;
        require(waitFor([&] {
            const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", okJobId}}).wait();
            if (!jobReply) return false;
            const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
            if (!row.is_object()) return false;
            okStatus = row.value("status", std::string());
            return okStatus == "completed" || okStatus == "failed" || okStatus == "cancelled";
        }, milliseconds(15000)), "f2 ok job settled");
        require(okStatus == "completed", "expected completed status, got " + okStatus);

        std::vector<std::string> capturedArgs;
        {
            std::ifstream in(argsFile);
            std::string line;
            while (std::getline(in, line)) capturedArgs.push_back(line);
        }
        std::string capturedEnvToken;
        {
            std::ifstream in(envTokenFile);
            std::getline(in, capturedEnvToken);
        }
        auto flagValue = [&](const std::string& flag) -> std::optional<std::string> {
            for (std::size_t i = 0; i + 1 < capturedArgs.size(); ++i) {
                if (capturedArgs[i] == flag) return capturedArgs[i + 1];
            }
            return std::nullopt;
        };
        require(flagValue("--python-worker-url") == std::optional<std::string>("wss://worker.local.test/ws"),
                "expected --python-worker-url forwarded to graph-runner");
        require(!flagValue("--python-worker-token").has_value(),
                "ASTRA-F-CPP-2: --python-worker-token must NOT be passed on graph-runner argv");
        for (const auto& arg : capturedArgs) {
            require(arg.find(secretToken) == std::string::npos,
                    "ASTRA-F-CPP-2: raw bearer token leaked in graph-runner argv");
        }
        require(capturedEnvToken == secretToken,
                "ASTRA-F-CPP-2: expected NODETOOL_PYTHON_WORKER_TOKEN in graph-runner env, got: " + capturedEnvToken);
        require(flagValue("--python-worker-cmd") == std::optional<std::string>("/opt/venv/bin/python"),
                "expected --python-worker-cmd forwarded to graph-runner");

        // Trigger failing runs across JSON error, 512-byte stderr boundary, and >2 MiB stderr boundary.
        const std::string tokenPrefix = secretToken.substr(0, 12);
        const std::string tokenSuffix = secretToken.substr(secretToken.size() - 12);
        int payloadSeq = 2;
        for (const std::string mode : {"json", "stderr512", "stderr2m"}) {
            {
                std::ofstream marker(failModeFile, std::ios::trunc);
                marker << mode;
            }
            const auto firedFail = okValue(
                client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"k", payloadSeq++}}}}).wait(),
                "fire f2 fail " + mode);
            const std::string failJobId = firedFail.result.at("job_id").get<std::string>();

            std::string failStatus;
            std::string failError;
            require(waitFor([&] {
                const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", failJobId}}).wait();
                if (!jobReply) return false;
                const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
                if (!row.is_object()) return false;
                failStatus = row.value("status", std::string());
                if (row.contains("error") && row["error"].is_string()) failError = row["error"].get<std::string>();
                return failStatus == "completed" || failStatus == "failed" || failStatus == "cancelled";
            }, milliseconds(15000)), "f2 failing job settled (" + mode + ")");
            require(failStatus == "failed", "expected failed status for " + mode + ", got " + failStatus);
            require(failError.find(secretToken) == std::string::npos, "raw token leaked in job error (" + mode + ")");
            require(failError.find(tokenPrefix) == std::string::npos, "token prefix leaked in job error (" + mode + "): " + failError);
            require(failError.find(tokenSuffix) == std::string::npos, "token suffix leaked in job error (" + mode + "): " + failError);
            if (mode == "json" || mode == "stderr512") {
                require(failError.find("[REDACTED]") != std::string::npos,
                        "expected [REDACTED] in job error (" + mode + "), got: " + failError);
            }

            const auto afterFail = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "list after fail " + mode);
            const std::string lastError = afterFail.result.at("triggers").at(0).at("last_error").get<std::string>();
            require(lastError.find(secretToken) == std::string::npos, "raw token leaked into trigger last_error (" + mode + ")");
            require(lastError.find(tokenPrefix) == std::string::npos, "token prefix leaked into trigger last_error (" + mode + ")");
            require(lastError.find(tokenSuffix) == std::string::npos, "token suffix leaked into trigger last_error (" + mode + ")");
        }

        (void)okValue(client->call("jobs.triggerStop", {{"id", regId}}).wait(), "stop f2 cli trigger");
        close(client);
        finish(f);
    }

    // Part 2: Settings-backed Python worker configuration (`nodetool_settings`: python_worker_url,
    // python_worker_token, python_worker_cmd) plumbed when daemon CLI/env flags are absent.
    // ASTRA-F-CPP-18: isolate from all supported worker env variable aliases via RAII scope guards.
    {
        ScopedEnvVarGuard clearPyUrl("NODETOOL_PYTHON_WORKER_URL", std::nullopt);
        ScopedEnvVarGuard clearUrl("NODETOOL_WORKER_URL", std::nullopt);
        ScopedEnvVarGuard clearPyTok("NODETOOL_PYTHON_WORKER_TOKEN", std::nullopt);
        ScopedEnvVarGuard clearTok("NODETOOL_WORKER_TOKEN", std::nullopt);
        ScopedEnvVarGuard clearCmd("NODETOOL_PYTHON_BRIDGE_CMD", std::nullopt);

        const Fixture f = makeFixture("triggers-f2-python-settings", 0);
        const fs::path argsFile = f.dir / "captured-settings-args.txt";
        const fs::path envTokenFile = f.dir / "captured-settings-env-token.txt";
        const std::string settingsToken = "settings-secret-py-token-444";
        const fs::path fakeRunner = writeExecutableScript(
            f.dir / "capture-settings-runner.sh",
            "#!/bin/sh\n"
            ": > \"" + argsFile.string() + "\"\n"
            "for arg in \"$@\"; do\n"
            "  printf '%s\\n' \"$arg\" >> \"" + argsFile.string() + "\"\n"
            "done\n"
            "printf '%s' \"${NODETOOL_PYTHON_WORKER_TOKEN:-}\" > \"" + envTokenFile.string() + "\"\n"
            "printf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\n"
            "exit 0\n");
        {
            std::ofstream out(f.dir / "guest.js", std::ios::binary | std::ios::trunc);
            require(static_cast<bool>(out), "write guest.js for f2 settings test");
            out << "// test guest bundle\n";
        }
        fs::create_directories(f.dir / "guest.assets");

        auto client = connect(f.database, "1",
                              {"--idle-timeout-ms", "15000",
                               "--trigger-sweep-ms", "200",
                               "--graph-runner", fakeRunner.string()});

        const std::string now = "2026-01-01T00:00:00.000Z";
        const auto putSetting = [&](const std::string& key, const std::string& val) {
            const Json body{
                {"mutationId", hex32()},
                {"ops", Json::array({{
                    {"put", "setting"},
                    {"values", {
                        {"id", hex32()},
                        {"user_id", "1"},
                        {"key", key},
                        {"value", val},
                        {"created_at", now},
                        {"updated_at", now},
                    }},
                }})},
            };
            (void)okValue(client->call("rows.write", Json::object(), bytes(body.dump())).wait(), "put setting " + key);
        };
        putSetting("python_worker_url", "ws://127.0.0.1:9123/ws");
        putSetting("python_worker_token", settingsToken);
        putSetting("python_worker_cmd", "/usr/local/bin/python3");

        const Json wfBody{
            {"name", "F2 Python Settings WF"},
            {"graph",
             {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
              {"edges", Json::array()}}},
        };
        const std::string wfId = createWorkflow(client, wfBody);
        const auto listed = okValue(client->call("triggers.listByWorkflow", {{"workflowId", wfId}}).wait(), "list f2 settings trigger");
        const std::string regId = listed.result.at("triggers").at(0).at("id").get<std::string>();
        (void)okValue(client->call("jobs.triggerStart", {{"id", regId}}).wait(), "start f2 settings trigger");

        const auto fired = okValue(client->call("triggers.fire", {{"registrationId", regId}, {"payload", {{"s", 1}}}}).wait(), "fire f2 settings");
        const std::string jobId = fired.result.at("job_id").get<std::string>();

        std::string status;
        require(waitFor([&] {
            const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", jobId}}).wait();
            if (!jobReply) return false;
            const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
            if (!row.is_object()) return false;
            status = row.value("status", std::string());
            return status == "completed" || status == "failed" || status == "cancelled";
        }, milliseconds(15000)), "f2 settings job settled");
        require(status == "completed", "expected completed status for settings test, got " + status);

        std::vector<std::string> capturedArgs;
        {
            std::ifstream in(argsFile);
            std::string line;
            while (std::getline(in, line)) capturedArgs.push_back(line);
        }
        std::string capturedEnvToken;
        {
            std::ifstream in(envTokenFile);
            std::getline(in, capturedEnvToken);
        }
        auto flagValue = [&](const std::string& flag) -> std::optional<std::string> {
            for (std::size_t i = 0; i + 1 < capturedArgs.size(); ++i) {
                if (capturedArgs[i] == flag) return capturedArgs[i + 1];
            }
            return std::nullopt;
        };
        require(flagValue("--python-worker-url") == std::optional<std::string>("ws://127.0.0.1:9123/ws"),
                "expected settings python_worker_url forwarded to graph-runner");
        require(!flagValue("--python-worker-token").has_value(),
                "ASTRA-F-CPP-2: settings --python-worker-token must NOT be passed on graph-runner argv");
        for (const auto& arg : capturedArgs) {
            require(arg.find(settingsToken) == std::string::npos,
                    "ASTRA-F-CPP-2: raw settings bearer token leaked in graph-runner argv");
        }
        require(capturedEnvToken == settingsToken,
                "ASTRA-F-CPP-2: expected settings token in NODETOOL_PYTHON_WORKER_TOKEN env");
        require(flagValue("--python-worker-cmd") == std::optional<std::string>("/usr/local/bin/python3"),
                "expected settings python_worker_cmd forwarded to graph-runner");

        (void)okValue(client->call("jobs.triggerStop", {{"id", regId}}).wait(), "stop f2 settings trigger");
        close(client);
        finish(f);
    }
}
#endif

// ASTRA-F-CPP-6 & ASTRA-F-CPP-7:
//   - Normally returned errors from an injected JobRunnerFn are redacted before settlement.
//   - SchedulerStore::loadPythonWorkerSettings distinguishes empty settings from query errors.
void testInjectedRunnerRedactionAndSettingsErrorPropagation() {
    const Fixture f = makeFixture("triggers-f2-injected-redaction", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000"});

    // 1. Empty settings returns ok with empty fields.
    {
        sched::SchedulerStore store(*client);
        const auto emptyRes = store.loadPythonWorkerSettings("1");
        require(emptyRes.has_value(), "ASTRA-F-CPP-7: empty settings query must succeed");
        require(emptyRes.value().url.empty() && emptyRes.value().token.empty() && emptyRes.value().cmd.empty(),
                "ASTRA-F-CPP-7: empty settings must have empty fields");
    }

    // 2. Injected JobRunnerFn returning a failed TriggerJobResult with the secret token gets redacted.
    {
        const std::string injectedToken = "injected-runner-secret-token-999";
        const Json wfBody{
            {"name", "Injected Runner Redaction WF"},
            {"graph",
             {{"nodes", Json::array({{{"id", "manual-1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
              {"edges", Json::array()}}},
        };
        const std::string wfId = createWorkflow(client, wfBody);

        sched::SchedulerService::Options svcOpts;
        svcOpts.client = client;
        svcOpts.dataDir = f.dir;
        svcOpts.backgroundSweeps = false;
        svcOpts.pythonWorkerToken = injectedToken;
        svcOpts.jobRunner = [](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) -> sched::TriggerJobResult {
            return sched::TriggerJobResult{"failed", "injected runner failed with token=" + spec.pythonWorkerToken};
        };
        auto svcRes = sched::SchedulerService::open(std::move(svcOpts));
        require(svcRes.has_value(), "open SchedulerService for injected redaction test");
        auto svc = std::move(svcRes).value();

        const Json listed = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfId, std::move(cb)); }).result;
        const std::string regId = listed.at("triggers").at(0).at("id").get<std::string>();
        (void)syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); });
        const Json fired = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json{{"x", 1}}, std::nullopt, std::move(cb)); }).result;
        const std::string jobId = fired.at("job_id").get<std::string>();

        std::string status;
        std::string errMsg;
        require(waitFor([&] {
            const auto jobReply = client->call("rows.get", {{"kind", "job"}, {"id", jobId}}).wait();
            if (!jobReply) return false;
            const Json row = Json::parse(text(jobReply.value().payload), nullptr, false);
            if (!row.is_object()) return false;
            status = row.value("status", std::string());
            if (row.contains("error") && row["error"].is_string()) errMsg = row["error"].get<std::string>();
            return status == "completed" || status == "failed" || status == "cancelled";
        }, milliseconds(15000)), "injected job settled");
        require(status == "failed", "expected failed status from injected runner");
        require(errMsg.find("[REDACTED]") != std::string::npos,
                "ASTRA-F-CPP-6: expected [REDACTED] in injected job error, got: " + errMsg);
        require(errMsg.find(injectedToken) == std::string::npos,
                "ASTRA-F-CPP-6: raw token leaked in injected job error");

        const Json after = syncRpc([&](auto cb) { svc->listByWorkflow("1", wfId, std::move(cb)); }).result;
        const std::string lastError = after.at("triggers").at(0).at("last_error").get<std::string>();
        require(lastError.find("[REDACTED]") != std::string::npos,
                "ASTRA-F-CPP-6: expected [REDACTED] in trigger last_error");
        require(lastError.find(injectedToken) == std::string::npos,
                "ASTRA-F-CPP-6: raw token leaked into trigger last_error");

        svc->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    }

    // 3. Failed lookup (disconnected client) returns an error instead of empty settings.
    close(client);
    {
        sched::SchedulerStore store(*client);
        const auto failRes = store.loadPythonWorkerSettings("1");
        require(!failRes.has_value(), "ASTRA-F-CPP-7: failed settings query must return an error, not empty settings");
    }
    finish(f);
}

} // namespace

int main(int argc, char** argv) {
    if (argc > 0 && argv[0] != nullptr) {
        gSelfExe = argv[0];
    }
#if !defined(_WIN32)
    if (argc == 6 && (std::string_view(argv[1]) == "--crash-before-launch-commit" ||
                      std::string_view(argv[1]) == "--crash-before-release-fence" ||
                      std::string_view(argv[1]) == "--crash-after-release-fence")) {
        const bool beforeRelease = std::string_view(argv[1]) == "--crash-before-release-fence";
        const bool afterRelease = std::string_view(argv[1]) == "--crash-after-release-fence";
        const fs::path db(argv[2]);
        const std::string regId(argv[3]);
        const fs::path fakeRunner(argv[4]);
        const fs::path pidFile(argv[5]);
        auto opt = options(db, "1");
        opt.startOnDemand = false;
        auto childClient = Client::connect(opt);
        if (!childClient) ::_exit(91);
        sched::SchedulerService::Options opts;
        opts.client = childClient.value();
        opts.dataDir = db.parent_path();
        opts.graphRunner = fakeRunner;
        opts.backgroundSweeps = false;
        const int exitCode = afterRelease ? 97 : (beforeRelease ? 98 : 99);
        auto crashHook = [pidFile, exitCode](std::int64_t runnerPid) {
            std::ofstream out(pidFile, std::ios::binary | std::ios::trunc);
            out << runnerPid << "\n";
            out.flush();
            ::_exit(exitCode);
        };
        if (afterRelease) {
            opts.onAfterReleaseFenceForTest = std::move(crashHook);
        } else if (beforeRelease) {
            opts.onBeforeReleaseFenceForTest = std::move(crashHook);
        } else {
            opts.onBeforeCommitLaunchForTest = std::move(crashHook);
        }
        auto svc = sched::SchedulerService::open(std::move(opts));
        if (!svc) ::_exit(92);
        (void)syncRpc([&](auto cb) { svc.value()->fireTrigger("1", regId, Json{{"attempt", 1}}, std::nullopt, std::move(cb)); });
        ::_exit(93);
    }
#endif
    try {
        testCronAndTimezones();
        std::cout << "PASS testCronAndTimezones" << std::endl;
        testRegistrationSync();
        std::cout << "PASS testRegistrationSync" << std::endl;
        testSchedulerFileWatchAndDispatcher();
        std::cout << "PASS testSchedulerFileWatchAndDispatcher" << std::endl;
        testDaemonEndToEndAndIdleInhibit();
        std::cout << "PASS testDaemonEndToEndAndIdleInhibit" << std::endl;
        testRestartAndCrashRecoveryNoEditor();
        std::cout << "PASS testRestartAndCrashRecoveryNoEditor" << std::endl;
        testRealGraphRunnerSubprocess();
        std::cout << "PASS testRealGraphRunnerSubprocess" << std::endl;
#if !defined(_WIN32)
        testOrphanRunnerCrashReconciliation();
        std::cout << "PASS testOrphanRunnerCrashReconciliation" << std::endl;
        testMultiOwnerTriggers();
        std::cout << "PASS testMultiOwnerTriggers" << std::endl;
        testWedgedSchedulerNonBlockingShutdown();
        std::cout << "PASS testWedgedSchedulerNonBlockingShutdown" << std::endl;
        testFailingSchedulerLaunchSettledAndBackedOff();
        std::cout << "PASS testFailingSchedulerLaunchSettledAndBackedOff" << std::endl;
        testLaunchFencePreventsOrphanOnCrashBeforeCommit();
        std::cout << "PASS testLaunchFencePreventsOrphanOnCrashBeforeCommit" << std::endl;
        testTransientRespawnFailurePreservesRestartIntent();
        std::cout << "PASS testTransientRespawnFailurePreservesRestartIntent" << std::endl;
        testPostFenceCrashAndFailedFenceRelease();
        std::cout << "PASS testPostFenceCrashAndFailedFenceRelease" << std::endl;
        testInitialStartupFailureRetriesAutomatically();
        std::cout << "PASS testInitialStartupFailureRetriesAutomatically" << std::endl;
#endif
        testShutdownStopsDispatchBeforeJoiningJobs();
        std::cout << "PASS testShutdownStopsDispatchBeforeJoiningJobs" << std::endl;
        testFolderLockUndeletableStaleLockRespectsDeadline();
        std::cout << "PASS testFolderLockUndeletableStaleLockRespectsDeadline" << std::endl;
        testFolderLockProtocolAndRecovery();
        std::cout << "PASS testFolderLockProtocolAndRecovery" << std::endl;
        testDeliveryFailuresTruncationAndDebounceShutdown();
        std::cout << "PASS testDeliveryFailuresTruncationAndDebounceShutdown" << std::endl;
        testStartupReconciliationFailureBlocksOpen();
        std::cout << "PASS testStartupReconciliationFailureBlocksOpen" << std::endl;
#if !defined(_WIN32)
        testPythonWorkerFlagForwardingAndTokenRedaction();
        std::cout << "PASS testPythonWorkerFlagForwardingAndTokenRedaction" << std::endl;
#endif
        testInjectedRunnerRedactionAndSettingsErrorPropagation();
        std::cout << "PASS testInjectedRunnerRedactionAndSettingsErrorPropagation" << std::endl;
    } catch (const std::exception& ex) {
        std::cerr << "FAIL: " << ex.what() << '\n';
        return 1;
    }
    return 0;
}
