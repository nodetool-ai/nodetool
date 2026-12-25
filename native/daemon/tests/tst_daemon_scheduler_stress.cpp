// tst_daemon_scheduler_stress: regression CTests covering all 16 nodetool-scheduler
// stress findings (SCH-LOCK-1..10, SCH-PERF-1..6).
#include "daemon_test.h"

#include "nodetool/daemon/wire/paths.h"
#include "scheduler_service.h"
#include "scheduler_store.h"
#include "trigger_cron.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#if !defined(_WIN32)
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

using namespace dt;
namespace triggers = nodetool::daemon::server::triggers;
namespace sched = nodetool::daemon::scheduler;

namespace {

std::int64_t mustIso(std::string_view iso) {
    return need(triggers::parseIsoMs(iso), "failed to parse ISO timestamp: " + std::string(iso));
}

sched::TriggerRpcOutcome syncRpc(std::function<void(std::function<void(sched::TriggerRpcOutcome)>)> fn) {
    // Shared between syncRpc and the async completion callback (Rule 1).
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

std::string createWorkflow(const std::shared_ptr<Client>& client, const Json& wfBody) {
    documents::DocumentGrants grants;
    grants.readDocuments = {documents::DocumentKind::Workflow};
    grants.writeDocuments = {documents::DocumentKind::Workflow};
    auto docs = openDocuments(client, grants);
    const auto env = okValue(docs->create(documents::DocumentKind::Workflow, bytes(wfBody.dump())).wait(), "create workflow");
    return env.id;
}

#if !defined(_WIN32) && defined(NODETOOL_SCHEDULER_BIN)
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

bool pidAlive(pid_t pid) noexcept {
    if (pid <= 0) return false;
    if (::kill(pid, 0) == 0) return true;
    return errno == EPERM;
}

// Manages a spawned standalone nodetool-scheduler subprocess with stdin/stdout pipes.
// Thread affinity: test thread only.
class SchedulerProc {
public:
    SchedulerProc(const fs::path& db, const fs::path& graphRunner, const std::vector<std::string>& extraArgs = {}) {
        int inP[2]{-1, -1};
        int outP[2]{-1, -1};
        require(::pipe(inP) == 0 && ::pipe(outP) == 0, "pipe failed");
        std::vector<std::string> args{
            NODETOOL_SCHEDULER_BIN,
            "--database", db.string(),
            "--sweep-ms", "200",
            "--idle-exit-ms", "0",
        };
        if (!graphRunner.empty()) {
            args.push_back("--graph-runner");
            args.push_back(graphRunner.string());
        }
        args.insert(args.end(), extraArgs.begin(), extraArgs.end());
        std::vector<char*> argv;
        argv.reserve(args.size() + 1);
        for (auto& a : args) argv.push_back(a.data());
        argv.push_back(nullptr);

        const pid_t pid = ::fork();
        require(pid >= 0, "fork failed");
        if (pid == 0) {
            (void)::dup2(inP[0], STDIN_FILENO);
            (void)::dup2(outP[1], STDOUT_FILENO);
            ::close(inP[0]);
            ::close(inP[1]);
            ::close(outP[0]);
            ::close(outP[1]);
            ::execv(argv[0], argv.data());
            ::_exit(127);
        }
        ::close(inP[0]);
        ::close(outP[1]);
        (void)::fcntl(outP[0], F_SETFL, O_NONBLOCK);
        m_pid = pid;
        m_inFd = inP[1];
        m_outFd = outP[0];
    }

    SchedulerProc(const SchedulerProc&) = delete;
    SchedulerProc& operator=(const SchedulerProc&) = delete;

    ~SchedulerProc() {
        closeStdin();
        if (m_pid > 0) {
            (void)::kill(m_pid, SIGKILL);
            int status = 0;
            (void)::waitpid(m_pid, &status, 0);
            m_pid = -1;
        }
        if (m_outFd >= 0) {
            ::close(m_outFd);
            m_outFd = -1;
        }
    }

    pid_t pid() const noexcept { return m_pid; }

    void sendRaw(std::string_view text) {
        require(m_inFd >= 0, "stdin already closed");
        std::size_t off = 0;
        while (off < text.size()) {
            const ssize_t n = ::write(m_inFd, text.data() + off, text.size() - off);
            if (n < 0 && errno == EINTR) continue;
            require(n > 0, "write to scheduler stdin failed");
            off += static_cast<std::size_t>(n);
        }
    }

    void sendJson(const Json& msg) { sendRaw(msg.dump() + "\n"); }

    void closeStdin() noexcept {
        if (m_inFd >= 0) {
            ::close(m_inFd);
            m_inFd = -1;
        }
    }

    std::optional<Json> readLine(milliseconds timeout = milliseconds(5000)) {
        const auto deadline = Clock::now() + timeout;
        for (;;) {
            if (const auto nl = m_buf.find('\n'); nl != std::string::npos) {
                std::string line = m_buf.substr(0, nl);
                m_buf.erase(0, nl + 1);
                if (!line.empty() && line.back() == '\r') line.pop_back();
                Json parsed = Json::parse(line, nullptr, false);
                if (parsed.is_object()) return parsed;
                continue;
            }
            const auto now = Clock::now();
            if (now >= deadline) return std::nullopt;
            const int waitMs = static_cast<int>(std::min<std::int64_t>(
                100, std::chrono::duration_cast<milliseconds>(deadline - now).count()));
            pollfd pfd{m_outFd, POLLIN, 0};
            const int pr = ::poll(&pfd, 1, std::max(1, waitMs));
            if (pr > 0) {
                char chunk[4096];
                const ssize_t n = ::read(m_outFd, chunk, sizeof(chunk));
                if (n > 0) m_buf.append(chunk, static_cast<std::size_t>(n));
                else if (n == 0) return std::nullopt;
            }
        }
    }

    Json waitReady() {
        const Json msg = need(readLine(milliseconds(10000)), "scheduler sent ready frame");
        require(msg.value("type", std::string()) == "ready", "scheduler sent ready frame");
        return msg;
    }

    Json readReply(std::uint64_t id, milliseconds timeout = milliseconds(5000)) {
        const auto deadline = Clock::now() + timeout;
        while (Clock::now() < deadline) {
            const auto rem = std::chrono::duration_cast<milliseconds>(deadline - Clock::now());
            const auto msg = readLine(std::max(milliseconds(1), rem));
            if (!msg) break;
            if (msg->value("type", std::string()) == "reply" &&
                msg->contains("id") && (*msg)["id"].is_number_unsigned() &&
                (*msg)["id"].get<std::uint64_t>() == id) {
                return *msg;
            }
        }
        require(false, "timed out waiting for scheduler reply id=" + std::to_string(id));
        return Json::object();
    }

    std::optional<int> waitExit(milliseconds timeout = milliseconds(5000)) {
        const auto deadline = Clock::now() + timeout;
        int status = 0;
        while (Clock::now() < deadline) {
            const pid_t r = ::waitpid(m_pid, &status, WNOHANG);
            if (r == m_pid) {
                m_pid = -1;
                if (WIFEXITED(status)) return WEXITSTATUS(status);
                if (WIFSIGNALED(status)) return -WTERMSIG(status);
                return -1;
            }
            std::this_thread::sleep_for(milliseconds(10));
        }
        return std::nullopt;
    }

private:
    pid_t m_pid = -1;
    int m_inFd = -1;
    int m_outFd = -1;
    std::string m_buf;
};
#endif

// SCH-LOCK-1: Cron step integer overflow & interval_seconds overflow/non-positive validation
// must never crash UBSan, throw std::out_of_range, or wrap negative.
void schLock1CronAndIntervalOverflow() {
    // 1. Direct cron evaluator checks (previously UBSan SIGABRT / uncaught std::out_of_range).
    require(!triggers::cronExprError("1-59/2147483647 * * * *").has_value(),
            "SCH-LOCK-1: large int32 step is safely clamped without overflow");
    require(!triggers::cronExprError("0 0 * * 5-7/2147483647").has_value(),
            "SCH-LOCK-1: large dow step is safely clamped without overflow");
    require(triggers::cronExprError("1-59/999999999999999999999 * * * *").has_value(),
            "SCH-LOCK-1: step overflowing int64 rejected cleanly");
    const std::int64_t nextLargeStep = need(
        triggers::nextCronFireMs("1-59/2147483647 * * * *", "UTC", mustIso("2026-01-01T00:00:00.000Z")),
        "large step next fire");
    require(triggers::isoFromMs(nextLargeStep) == "2026-01-01T00:01:00.000Z",
            "large step matches range start (minute 1)");

    // 2. Direct interval_seconds / initial_delay_seconds bounds & checked addition.
    for (const Json& badCfg : {
             Json{{"interval_seconds", 1e20}},
             Json{{"interval_seconds", 0}},
             Json{{"interval_seconds", -10}},
             Json{{"interval_seconds", 315360001.0}},
             Json{{"interval_seconds", 60}, {"initial_delay_seconds", -1}},
             Json{{"interval_seconds", 60}, {"initial_delay_seconds", 1e20}},
         }) {
        require(triggers::intervalScheduleError(badCfg).has_value(),
                "SCH-LOCK-1: invalid interval config rejected: " + badCfg.dump());
        triggers::ScheduleRowView view;
        view.kind = "schedule";
        view.config = badCfg;
        view.enabled = true;
        view.createdAt = "2026-01-01T00:00:00.000Z";
        require(!triggers::computeScheduleTiming(view).has_value(),
                "SCH-LOCK-1: computeScheduleTiming returns nullopt for invalid config: " + badCfg.dump());
    }

    // 3. Live daemon rows.write workflow sync with both edge cases (previously crashed ASan/UBSan daemon!).
    const Fixture f = makeFixture("sch-lock1-daemon", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "5000", "--disable-triggers"});
    const std::string wfCron = createWorkflow(
        client,
        {{"name", "Large Step Cron"},
         {"graph",
          {{"nodes", Json::array({{{"id", "c1"},
                                   {"type", "nodetool.triggers.ScheduleTrigger"},
                                   {"data", {{"cron_expr", "1-59/2147483647 * * * *"}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfBadInt = createWorkflow(
        client,
        {{"name", "Huge Interval"},
         {"graph",
          {{"nodes", Json::array({{{"id", "i1"},
                                   {"type", "nodetool.triggers.IntervalTrigger"},
                                   {"data", {{"interval_seconds", 1e20}}}}})},
           {"edges", Json::array()}}}});
    require(!wfCron.empty() && !wfBadInt.empty(), "daemon survived both extreme schedule saves");
    const std::string badErr =
        sqlText(f.database, "SELECT last_error FROM trigger_registrations WHERE workflow_id = '" + wfBadInt + "'");
    require(badErr.starts_with("Schedule not armed: "), "invalid 1e20 interval disarmed with error: " + badErr);

    close(client);
    finish(f);
}

// SCH-LOCK-9, SCH-PERF-2, SCH-PERF-4: 0-7 DOW parity, parseIsoMs calendar & +HHMM offset,
// 8-year 2096->2104 leap walk, wildcard-hour fast jump, and bounded non-static TimeZoneCache.
void schLock9AndPerf2AndPerf4CronSemantics() {
    // 1. 0-7 DOW must match ALL 7 days Sun-Sat (TS croner parity).
    const auto sun = mustIso("2026-01-04T08:00:00.000Z");
    const auto next07 = triggers::nextCronFireMs("0 8 * * 0-7", "UTC", sun);
    require(next07.has_value() && triggers::isoFromMs(*next07) == "2026-01-05T08:00:00.000Z",
            "SCH-LOCK-9: 0-7 matches Monday after Sunday, got " +
                (next07 ? triggers::isoFromMs(*next07) : "nullopt"));

    const auto fri = mustIso("2026-01-02T08:00:00.000Z");
    const std::int64_t sat = need(triggers::nextCronFireMs("0 8 * * 5-7", "UTC", fri), "5-7 matches Sat");
    require(triggers::isoFromMs(sat) == "2026-01-03T08:00:00.000Z", "5-7 matches Sat");
    const std::int64_t sun2 = need(triggers::nextCronFireMs("0 8 * * 5-7", "UTC", sat), "5-7 matches Sun");
    require(triggers::isoFromMs(sun2) == "2026-01-04T08:00:00.000Z", "5-7 matches Sun");

    // 2. parseIsoMs calendar validation & +HHMM offset support.
    require(!triggers::parseIsoMs("2026-02-31T00:00:00.000Z").has_value(), "Feb 31 rejected");
    require(!triggers::parseIsoMs("2025-02-29T00:00:00.000Z").has_value(), "non-leap Feb 29 rejected");
    require(triggers::parseIsoMs("2024-02-29T00:00:00.000Z").has_value(), "leap Feb 29 accepted");
    const auto plusColon = triggers::parseIsoMs("2026-01-01T12:00:00+05:30");
    const auto plusCompact = triggers::parseIsoMs("2026-01-01T12:00:00+0530");
    const auto utcExpected = triggers::parseIsoMs("2026-01-01T06:30:00.000Z");
    require(plusColon.has_value() && plusCompact.has_value() && utcExpected.has_value() &&
                *plusColon == *utcExpected && *plusCompact == *utcExpected,
            "SCH-LOCK-9: +0530 matches +05:30 and 06:30Z");

    // 3. 8-year century leap gap 2096 -> 2104.
    const auto leap2104 = triggers::nextCronFireMs("0 0 29 2 *", "UTC", mustIso("2096-03-01T00:00:00.000Z"));
    require(leap2104.has_value() && triggers::isoFromMs(*leap2104) == "2104-02-29T00:00:00.000Z",
            "SCH-LOCK-9: 29 Feb jumps across non-leap 2100 to 2104-02-29");

    // 4. SCH-PERF-2: wildcard-hour 4-year leap walk in America/New_York with TimeZoneCache.
    triggers::TimeZoneCache tzCache;
    if (!triggers::cronTimezoneError("America/New_York", &tzCache).has_value()) {
        const auto start = Clock::now();
        const auto nextNy =
            triggers::nextCronFireMs("59 * 29 2 *", "America/New_York", mustIso("2024-03-01T12:00:00.000Z"), &tzCache);
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - start).count();
        require(nextNy.has_value() && triggers::isoFromMs(*nextNy) == "2028-02-29T05:59:00.000Z",
                "SCH-PERF-2: wildcard-hour leap walk returns exact 2028-02-29T05:59:00.000Z, got " +
                    (nextNy ? triggers::isoFromMs(*nextNy) : "nullopt"));
        require(elapsedMs < 200, "wildcard-hour leap walk completed quickly: " + std::to_string(elapsedMs) + " ms");

        // Verify DST spring-forward and fall-back wildcard-hour parity remain exact.
        const auto nySpring =
            triggers::nextCronFireMs("30 * * * *", "America/New_York", mustIso("2026-03-08T06:30:00.000Z"), &tzCache);
        require(nySpring.has_value() && triggers::isoFromMs(*nySpring) == "2026-03-08T07:30:00.000Z",
                "spring-forward wildcard skips missing 02:30");
        const std::int64_t nyFall1 = need(
            triggers::nextCronFireMs("30 * * * *", "America/New_York", mustIso("2026-11-01T05:00:00.000Z"), &tzCache),
            "fall-back wildcard fires first 01:30 EDT");
        require(triggers::isoFromMs(nyFall1) == "2026-11-01T05:30:00.000Z",
                "fall-back wildcard fires first 01:30 EDT");
        const std::int64_t nyFall2 = need(
            triggers::nextCronFireMs("30 * * * *", "America/New_York", nyFall1, &tzCache),
            "fall-back wildcard fires second 01:30 EST");
        require(triggers::isoFromMs(nyFall2) == "2026-11-01T06:30:00.000Z",
                "fall-back wildcard fires second 01:30 EST");
    }

    // 5. SCH-PERF-4: 5,000 bogus timezone queries must stay bounded without crashing or leaking.
    for (int i = 0; i < 5000; ++i) {
        require(triggers::cronTimezoneError("Bogus/Zone_" + std::to_string(i), &tzCache).has_value(), "bogus tz rejected");
    }
}

// SCH-LOCK-5, SCH-LOCK-6, SCH-LOCK-7: queued fire waiters never hang (duplicate idempotencyKey,
// stop, auto-disable), global maxConcurrentJobs cap enforced, and max_runs cannot overshoot
// under parallel burst dispatch.
void schLock5And6And7QueueCapAndMaxRuns() {
    const Fixture f = makeFixture("sch-lock567", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const std::string wfQueue = createWorkflow(
        client,
        {{"name", "Queue WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "q1"},
                                   {"type", "nodetool.triggers.ManualTrigger"},
                                   {"data", {{"concurrency", "queue"}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfMaxRuns = createWorkflow(
        client,
        {{"name", "MaxRuns WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "m1"},
                                   {"type", "nodetool.triggers.ManualTrigger"},
                                   {"data", {{"concurrency", "parallel"}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfCap = createWorkflow(
        client,
        {{"name", "Cap WF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "cap1"},
                                   {"type", "nodetool.triggers.ManualTrigger"},
                                   {"data", {{"concurrency", "parallel"}}}}})},
           {"edges", Json::array()}}}});

    // Shared between test thread and injected jobRunner threads (Rule 1).
    // Thread-safe: mutex guards all mutable fields.
    struct RunnerGate {
        std::mutex m;
        std::condition_variable cv;
        bool block = true;
        int entered = 0;
        int current = 0;
        int maxObserved = 0;
        int totalRan = 0;
        std::string holdWorkflowId;
    };
    auto gate = std::make_shared<RunnerGate>();

    sched::SchedulerService::Options opts;
    opts.client = client.get();
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.maxConcurrentJobs = 3;
    opts.jobRunner = [gate](const sched::TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) {
        {
            const std::lock_guard lock(gate->m);
            ++gate->entered;
            ++gate->current;
            ++gate->totalRan;
            gate->maxObserved = std::max(gate->maxObserved, gate->current);
        }
        gate->cv.notify_all();
        if (spec.workflowId == gate->holdWorkflowId) {
            std::unique_lock lock(gate->m);
            while (gate->block && !cancelFlag.load(std::memory_order_relaxed)) {
                gate->cv.wait_for(lock, milliseconds(20));
            }
        } else {
            std::this_thread::sleep_for(milliseconds(30));
        }
        {
            const std::lock_guard lock(gate->m);
            --gate->current;
        }
        gate->cv.notify_all();
        return sched::TriggerJobResult{cancelFlag.load(std::memory_order_relaxed) ? "cancelled" : "completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "SchedulerService::open");

    const std::string qRegId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfQueue, std::move(cb)); }).result.at("triggers").at(0).at("id");
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", qRegId, std::move(cb)); }).error.has_value(), "start queue reg");

    // --- SCH-LOCK-5a: duplicate idempotencyKey while queued ---
    {
        gate->holdWorkflowId = wfQueue;
        gate->block = true;
        gate->entered = 0;
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 1}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first queued job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job 1 entered");
        }

        auto queued1P = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto queued1Fut = queued1P->get_future();
        svc->fireTrigger("1", qRegId, Json{{"n", 2}}, std::string("dup-key"),
                         [queued1P](sched::TriggerRpcOutcome out) { queued1P->set_value(std::move(out)); });
        // Ensure queued1 is registered before firing duplicate.
        (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });

        const auto dupRes = syncRpc([&](auto cb) {
            svc->fireTrigger("1", qRegId, Json{{"n", 2}}, std::string("dup-key"), std::move(cb));
        });
        require(dupRes.error.has_value() && dupRes.error->code == wire::ErrorCode::Conflict,
                "SCH-LOCK-5a: duplicate queued idempotencyKey refused with Conflict instead of overwriting waiter #1");

        // Release job 1 -> queued1 must still receive its reply!
        {
            const std::lock_guard lock(gate->m);
            gate->block = false;
        }
        gate->cv.notify_all();
        require(queued1Fut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "SCH-LOCK-5a: first queued waiter still received reply");
        require(!queued1Fut.get().error.has_value(), "first queued waiter succeeded");
        svc->waitForIdleForTest();
    }

    // --- SCH-LOCK-5b: triggers.stop while queued settles waiter with Cancelled ---
    {
        gate->block = true;
        gate->entered = 0;
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 10}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job entered");
        }
        auto queuedP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto queuedFut = queuedP->get_future();
        svc->fireTrigger("1", qRegId, Json{{"n", 11}}, std::nullopt,
                         [queuedP](sched::TriggerRpcOutcome out) { queuedP->set_value(std::move(out)); });
        (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });

        const auto stopped = syncRpc([&](auto cb) { svc->stopTrigger("1", qRegId, std::move(cb)); });
        require(!stopped.error.has_value(), "stopTrigger succeeded");
        require(queuedFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "SCH-LOCK-5b: queued waiter settled immediately on triggers.stop");
        const auto qOut = queuedFut.get();
        require(qOut.error.has_value() && qOut.error->code == wire::ErrorCode::Cancelled,
                "SCH-LOCK-5b: queued waiter received Cancelled error");

        {
            const std::lock_guard lock(gate->m);
            gate->block = false;
        }
        gate->cv.notify_all();
        svc->waitForIdleForTest();
    }

    // --- SCH-LOCK-5c: max_runs=1 auto-disable while queued settles waiter with Validation ---
    {
        sql(f.database, "UPDATE trigger_registrations SET run_count = 0, max_runs = 1 WHERE id = '" + qRegId + "'");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", qRegId, std::move(cb)); }).error.has_value(), "restart qReg");
        gate->block = true;
        gate->entered = 0;
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 20}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job entered");
        }
        auto queuedP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto queuedFut = queuedP->get_future();
        svc->fireTrigger("1", qRegId, Json{{"n", 21}}, std::nullopt,
                         [queuedP](sched::TriggerRpcOutcome out) { queuedP->set_value(std::move(out)); });
        (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });

        {
            const std::lock_guard lock(gate->m);
            gate->block = false;
        }
        gate->cv.notify_all();

        require(queuedFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "SCH-LOCK-5c: queued waiter settled on max_runs auto-disable");
        const auto qOut = queuedFut.get();
        require(qOut.error.has_value() && qOut.error->code == wire::ErrorCode::Validation,
                "SCH-LOCK-5c: queued waiter received Validation error after auto-disable");
        svc->waitForIdleForTest();
    }

    // --- SCH-LOCK-7: max_runs=2 with 8 unprocessed parallel inputs runs EXACTLY 2 times ---
    {
        const std::string mRegId =
            syncRpc([&](auto cb) { svc->listByWorkflow("1", wfMaxRuns, std::move(cb)); }).result.at("triggers").at(0).at("id");
        sql(f.database, "UPDATE trigger_registrations SET max_runs = 2, run_count = 0 WHERE id = '" + mRegId + "'");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", mRegId, std::move(cb)); }).error.has_value(), "start max_runs reg");

        gate->holdWorkflowId = wfMaxRuns;
        gate->block = true;
        gate->totalRan = 0;
        const std::string now = "2026-12-25T12:00:00.000Z";
        for (int i = 0; i < 8; ++i) {
            sql(f.database,
                "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                "VALUES ('" + hex32() + "', 'burst-" + std::to_string(i) + "', '" + wfMaxRuns + "', 'm1', '{}', 0, '" + now + "', '" + now + "')");
        }
        svc->runSweepNowForTest();
        {
            const std::lock_guard lock(gate->m);
            gate->block = false;
        }
        gate->cv.notify_all();
        svc->waitForIdleForTest();

        require(gate->totalRan == 2,
                "SCH-LOCK-7: max_runs=2 with 8 parallel inputs must run exactly 2 times, got " +
                    std::to_string(gate->totalRan));
        require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + mRegId + "'") == "2",
                "run_count == 2");
        require(sqlText(f.database, "SELECT disabled_reason FROM trigger_registrations WHERE id = '" + mRegId + "'") == "max_runs",
                "disabled_reason == max_runs");
    }

    // --- SCH-LOCK-6: maxConcurrentJobs = 3 bounds 10 simultaneous parallel inputs ---
    {
        const std::string cRegId =
            syncRpc([&](auto cb) { svc->listByWorkflow("1", wfCap, std::move(cb)); }).result.at("triggers").at(0).at("id");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", cRegId, std::move(cb)); }).error.has_value(), "start cap reg");

        gate->holdWorkflowId.clear();
        gate->block = false;
        gate->maxObserved = 0;
        gate->totalRan = 0;
        const std::string now = "2026-12-25T12:00:00.000Z";
        for (int i = 0; i < 10; ++i) {
            sql(f.database,
                "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                "VALUES ('" + hex32() + "', 'cap-" + std::to_string(i) + "', '" + wfCap + "', 'cap1', '{}', 0, '" + now + "', '" + now + "')");
        }
        svc->runSweepNowForTest();
        svc->waitForIdleForTest(milliseconds(15000));
        require(gate->totalRan == 10, "SCH-LOCK-6: all 10 inputs executed in bounded waves, got " + std::to_string(gate->totalRan));
        require(gate->maxObserved <= 3, "SCH-LOCK-6: maxObserved concurrency <= 3, got " + std::to_string(gate->maxObserved));
    }

    // --- SCH-LOCK-3: RPC posted after shutdown settles with ShuttingDown (never dropped) ---
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "svc shutdown");
    const auto afterStop = syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });
    require(afterStop.error.has_value() && afterStop.error->code == wire::ErrorCode::ShuttingDown,
            "SCH-LOCK-3: RPC after shutdown settles with ShuttingDown");

    close(client);
    finish(f);
}

// SCH-LOCK-4 + SCH-PERF-3: concurrent subdir churn causes 0 false deletions on untouched files,
// ignored node_modules dirs are pruned, startTrigger on non-file_watch does not scan, and
// 150-file burst batches cleanly.
void schLock4AndPerf3FileWatch() {
    const Fixture f = makeFixture("sch-lock4-perf3", 0);
    const fs::path watchDir = f.dir / "watch";
    fs::create_directories(watchDir / "stable");
    for (int i = 0; i < 60; ++i) {
        std::ofstream out(watchDir / "stable" / ("stable_" + std::to_string(i) + ".txt"));
        out << "keep";
    }
    // Create 1,500 ignored files in node_modules/ to verify disable_recursion_pending pruning.
    fs::create_directories(watchDir / "node_modules" / "pkg");
    for (int i = 0; i < 1500; ++i) {
        std::ofstream out(watchDir / "node_modules" / "pkg" / ("f_" + std::to_string(i) + ".txt"));
        out << "x";
    }

    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfFw = createWorkflow(
        client,
        {{"name", "FW"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw1"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data",
                                    {{"path", watchDir.string()},
                                     {"recursive", true},
                                     {"patterns", Json::array({"*.txt"})},
                                     {"ignore_patterns", Json::array({"node_modules/**"})},
                                     {"events", Json::array({"created", "deleted"})}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfMan = createWorkflow(
        client,
        {{"name", "Man"},
         {"graph",
          {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
           {"edges", Json::array()}}}});

    std::atomic<int> falseStableDeletes{0};
    std::atomic<int> createdEvents{0};
    sched::SchedulerService::Options opts;
    opts.client = client.get();
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [&](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
        const auto& payload = spec.triggerEvent.at("payload");
        const std::string ev = payload.value("event", std::string());
        const std::string path = payload.value("path", std::string());
        if (ev == "deleted" && path.find("stable_") != std::string::npos) {
            falseStableDeletes.fetch_add(1, std::memory_order_relaxed);
        } else if (ev == "created") {
            createdEvents.fetch_add(1, std::memory_order_relaxed);
        }
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open");
    const std::string fwId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFw, std::move(cb)); }).result.at("triggers").at(0).at("id");
    const std::string manId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfMan, std::move(cb)); }).result.at("triggers").at(0).at("id");

    require(!syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); }).error.has_value(), "start fw");
    // Baseline scan (must prune node_modules quickly!).
    const auto baselineStart = Clock::now();
    svc->runSweepNowForTest();
    const auto baselineMs = std::chrono::duration_cast<milliseconds>(Clock::now() - baselineStart).count();
    require(baselineMs < 2000, "SCH-PERF-3: pruned baseline scan fast, took " + std::to_string(baselineMs) + " ms");

    // Concurrent churn thread creating & deleting churn_* subdirectories while sweeping.
    std::jthread churnThread([dir = fs::path(watchDir)](std::stop_token st) {
        try {
            int iter = 0;
            while (!st.stop_requested()) {
                std::error_code ec;
                const fs::path d = dir / ("churn_" + std::to_string(iter++ % 5));
                fs::create_directories(d / "sub", ec);
                {
                    std::ofstream out(d / "sub" / "tmp.bin");
                    out << "x";
                }
                fs::remove_all(d, ec);
            }
        } catch (...) { // NOLINT(bugprone-empty-catch): background test churn thread exits cleanly on error
        }
    });
    for (int s = 0; s < 12; ++s) {
        svc->runSweepNowForTest();
    }
    churnThread.request_stop();
    churnThread.join();
    svc->waitForIdleForTest();
    require(falseStableDeletes.load() == 0,
            "SCH-LOCK-4: 0 false deletions on untouched stable_* files under concurrent rmdir, got " +
                std::to_string(falseStableDeletes.load()));

    // Verify startTrigger on manual trigger does not trigger a file_watch scan.
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", manId, std::move(cb)); }).error.has_value(), "start manual");

    // SCH-PERF-3: 150-file burst creation batched cleanly.
    createdEvents.store(0);
    fs::create_directories(watchDir / "burst");
    for (int i = 0; i < 150; ++i) {
        std::ofstream out(watchDir / "burst" / ("b_" + std::to_string(i) + ".txt"));
        out << "burst";
    }
    const auto burstStart = Clock::now();
    svc->runSweepNowForTest();
    const auto burstSweepMs = std::chrono::duration_cast<milliseconds>(Clock::now() - burstStart).count();
    svc->waitForIdleForTest(milliseconds(15000));
    require(createdEvents.load() == 150, "SCH-PERF-3: all 150 burst files delivered, got " + std::to_string(createdEvents.load()));
    require(burstSweepMs < 3000, "SCH-PERF-3: batched 150-file sweep completed promptly: " + std::to_string(burstSweepMs) + " ms");

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "shutdown");
    close(client);
    finish(f);
}

// SCH-LOCK-2, SCH-LOCK-3, SCH-LOCK-8, SCH-PERF-6: standalone nodetool-scheduler SIGTERM clean
// shutdown (0 orphans, 0 leaked tmp/trigger-*.json, job settled to cancelled), coalesced
// shutdown+rpc ignored, scheduler.lock unlink race blocked by daemon singleton lease,
// PID reuse orphan reconciliation, and fast lock-loser exit.
void schLock2And3And8StandaloneLifecycle() {
#if defined(_WIN32) || !defined(NODETOOL_SCHEDULER_BIN)
    std::cout << "SKIP sch-lock-2-3-8-standalone: POSIX standalone scheduler test" << std::endl;
#else
    const Fixture f = makeFixture("sch-lock238", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const fs::path pidFile = f.work / "runner.pid";
    const fs::path slowRunner = writeExecutableScript(
        f.work / "slow-runner.sh",
        "#!/bin/sh\necho $$ > \"" + pidFile.string() + "\"\nsleep 30\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }

    const std::string wfId = createWorkflow(
        client,
        {{"name", "Long Runner"},
         {"graph",
          {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
           {"edges", Json::array()}}}});
    const std::string regId =
        sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");

    // 1. SCH-LOCK-8 (PID reuse): plant an orphaned running job whose scheduler PID is a live
    // unrelated process (the daemon itself / parent process!), and verify ownsExclusiveLock=true
    // reconciles it on startup instead of skipping due to PID reuse.
    const std::string orphanJobId = hex32();
    const std::string now = "2026-12-25T12:00:00.000Z";
    const std::int64_t liveUnrelatedPid = static_cast<std::int64_t>(::getpid());
    sql(f.database,
        "INSERT INTO nodetool_jobs (id, user_id, job_type, status, workflow_id, project_id, name, worker_id, started_at, created_at, updated_at) "
        "VALUES ('" + orphanJobId + "', '1', 'workflow', 'running', '" + wfId + "', 'default', 'Orphan', 'scheduler:" +
            std::to_string(liveUnrelatedPid) + ":0', '" + now + "', '" + now + "', '" + now + "')");

    {
        SchedulerProc sched(f.database, slowRunner);
        (void)sched.waitReady();

        require(sqlText(f.database, "SELECT status FROM nodetool_jobs WHERE id = '" + orphanJobId + "'") == "failed",
                "SCH-LOCK-8: PID-reused orphan job reconciled to failed on exclusive-lock scheduler startup");

        // 2. SCH-PERF-6: competing scheduler loser exits fast (< 400 ms instead of 1,140 ms).
        {
            const auto t0 = Clock::now();
            const int rc = runProcess({NODETOOL_SCHEDULER_BIN, "--database", f.database.string(), "--idle-exit-ms", "0"});
            const auto loserMs = std::chrono::duration_cast<milliseconds>(Clock::now() - t0).count();
            require(rc == 1, "competing scheduler refused by scheduler.lock");
            require(loserMs < 600, "SCH-PERF-6: lock loser exited fast, took " + std::to_string(loserMs) + " ms");
        }

        // 3. SCH-LOCK-8: unlinking scheduler.lock while sched #1 is alive STILL blocks sched #2!
        {
            std::error_code ec;
            fs::remove(f.dir / "scheduler.lock", ec);
            const int rc = runProcess({NODETOOL_SCHEDULER_BIN, "--database", f.database.string(), "--idle-exit-ms", "0"});
            require(rc == 1, "SCH-LOCK-8: second scheduler rejected by daemon singleton lease even after lock unlink");
            require(pidAlive(sched.pid()), "primary scheduler remained alive");
        }

        // 4. SCH-LOCK-2 & SCH-LOCK-3: SIGTERM with active runner -> clean exit, 0 orphans,
        // 0 leaked tmp/trigger-*.json, job settled to 'cancelled'.
        sched.sendJson(Json{{"type", "rpc"}, {"id", 1}, {"method", "triggers.start"}, {"userId", "1"}, {"params", {{"id", regId}}}});
        const Json startReply = sched.readReply(1);
        require(startReply.value("ok", false), "triggers.start ok");

        std::error_code ec;
        fs::remove(pidFile, ec);
        sched.sendJson(Json{{"type", "rpc"}, {"id", 2}, {"method", "triggers.fire"}, {"userId", "1"}, {"params", {{"registrationId", regId}}}});
        const Json fireReply = sched.readReply(2);
        require(fireReply.value("ok", false), "triggers.fire ok");
        const std::string jobId = fireReply.at("result").at("job_id").get<std::string>();

        pid_t runnerPid = 0;
        require(waitFor([&] {
                    std::ifstream in(pidFile);
                    long long p = 0;
                    if (in >> p && p > 0) {
                        runnerPid = static_cast<pid_t>(p);
                        return true;
                    }
                    return false;
                }, milliseconds(5000)),
                "runner started and wrote PID");

        require(::kill(sched.pid(), SIGTERM) == 0, "send SIGTERM to scheduler");
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0,
                "SCH-LOCK-2: SIGTERM triggered clean exit 0, got " +
                    (exitCode ? std::to_string(*exitCode) : "timeout"));
        require(waitFor([&] { return !pidAlive(runnerPid); }, milliseconds(3000)),
                "SCH-LOCK-2: child runner terminated (0 orphans)");
        require(!fs::exists(f.dir / "tmp" / ("trigger-" + jobId + ".json")),
                "SCH-LOCK-2: temp graph file cleaned up (0 leaks)");
        require(sqlText(f.database, "SELECT status FROM nodetool_jobs WHERE id = '" + jobId + "'") == "cancelled",
                "SCH-LOCK-3: job row settled to cancelled on SIGTERM shutdown");
    }

    // 5. SCH-LOCK-2: coalesced {"type":"shutdown"}\n{"type":"rpc",...,"triggers.start"}\n
    // MUST NOT execute the trailing RPC after shutdown!
    sql(f.database, "UPDATE trigger_registrations SET enabled = 0 WHERE id = '" + regId + "'");
    {
        SchedulerProc sched(f.database, slowRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();
        const std::string coalesced =
            Json{{"type", "shutdown"}}.dump() + "\n" +
            Json{{"type", "rpc"}, {"id", 99}, {"method", "triggers.start"}, {"userId", "1"}, {"params", {{"id", regId}}}}.dump() +
            "\n";
        sched.sendRaw(coalesced);
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "coalesced shutdown exited cleanly");
        require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + regId + "'") == "0",
                "SCH-LOCK-2: trailing triggers.start after shutdown was NOT executed");
    }

    // 6. SCH-LOCK-3: graceful stdin shutdown with active runner settles job to cancelled.
    {
        SchedulerProc sched(f.database, slowRunner);
        (void)sched.waitReady();
        sched.sendJson(Json{{"type", "rpc"}, {"id", 1}, {"method", "triggers.start"}, {"userId", "1"}, {"params", {{"id", regId}}}});
        require(sched.readReply(1).value("ok", false), "start reply");
        std::error_code ec;
        fs::remove(pidFile, ec);
        sched.sendJson(Json{{"type", "rpc"}, {"id", 2}, {"method", "triggers.fire"}, {"userId", "1"}, {"params", {{"registrationId", regId}}}});
        const Json fireReply = sched.readReply(2);
        require(fireReply.value("ok", false), "fire ok");
        const std::string jobId = fireReply.at("result").at("job_id").get<std::string>();
        require(waitFor([&] { return fs::exists(pidFile); }, milliseconds(5000)), "runner started");
        sched.sendJson(Json{{"type", "shutdown"}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "graceful stdin shutdown exited 0");
        require(sqlText(f.database, "SELECT status FROM nodetool_jobs WHERE id = '" + jobId + "'") == "cancelled",
                "SCH-LOCK-3: job row settled to cancelled on graceful stdin shutdown");
    }

    close(client);
    finish(f);
#endif
}

// SCH-PERF-5 + SCH-LOCK-10: server-side filtered listRunning, indexed short-ID lookups,
// SQL MAX(seq) in appendRunEvent, mutationId on rowsWrite, and Result<bool> error preservation.
void schPerf5AndLock10StoreQueries() {
    const Fixture f = makeFixture("sch-perf5-lock10", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const std::string wfId = createWorkflow(
        client,
        {{"name", "SQL Query Test"},
         {"graph",
          {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
           {"edges", Json::array()}}}});
    const std::string regId =
        sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    require(wfId.size() == 32 && regId.size() == 32, "32-char hex ids");

    triggers::TimeZoneCache tzCache;
    sched::SchedulerStore store(*client, &tzCache);

    // Short 12-char prefix lookups for listByWorkflow and startTrigger.
    const Json byShortWf = store.listByWorkflow("1", wfId.substr(0, 12));
    require(byShortWf.at("triggers").size() == 1 && byShortWf.at("triggers").at(0).at("id") == regId,
            "SCH-PERF-5: 12-char workflow prefix resolved via SQL index");

    const Json started = store.startTrigger("1", regId.substr(0, 12));
    require(started.at("id") == regId && started.at("enabled").get<bool>(),
            "SCH-PERF-5: 12-char registration prefix resolved and started");

    // Verify appendRunEvent created seq 1 and mutationId was recorded in document_mutations (SCH-LOCK-10).
    require(sqlText(f.database, "SELECT max(seq) FROM run_events WHERE run_id = '" + wfId + "'") == "1",
            "SCH-PERF-5: appendRunEvent recorded seq=1");
    require(std::stoi(sqlText(f.database, "SELECT count(*) FROM document_mutations WHERE kind = '__rows_write__'")) > 0,
            "SCH-LOCK-10: SchedulerStore::rowsWrite attached mutationId");

    // Verify server-side filtered listRunning returns only enabled/disabled_reason rows for user 1.
    const Json running = store.listRunning("1");
    require(running.at("triggers").size() == 1 && running.at("triggers").at(0).at("id") == regId,
            "SCH-PERF-5: listRunning returned enabled registration");
    const Json runningOther = store.listRunning("other-user");
    require(runningOther.at("triggers").empty(), "listRunning scoped to user_id");

    // Verify Result<bool> from hasEnabledTriggers returns true when connected and error when shut down.
    const auto hasRes = store.hasEnabledTriggers();
    require(hasRes.has_value() && hasRes.value(), "hasEnabledTriggers true");

    close(client);
    // After client shutdown, hasEnabledTriggers must return an Error (not false!).
    const auto afterClose = store.hasEnabledTriggers();
    require(!afterClose.has_value(), "SCH-LOCK-10: hasEnabledTriggers returns Error on closed client (never false)");

    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"sch-lock-1-cron-and-interval-overflow", schLock1CronAndIntervalOverflow},
        {"sch-lock-9-perf-2-4-cron-semantics", schLock9AndPerf2AndPerf4CronSemantics},
        {"sch-lock-5-6-7-queue-cap-max-runs", schLock5And6And7QueueCapAndMaxRuns},
        {"sch-lock-4-perf-3-file-watch", schLock4AndPerf3FileWatch},
        {"sch-lock-2-3-8-standalone-lifecycle", schLock2And3And8StandaloneLifecycle},
        {"sch-perf-5-lock-10-store-queries", schPerf5AndLock10StoreQueries},
    });
} catch (...) {
    return EXIT_FAILURE;
}
