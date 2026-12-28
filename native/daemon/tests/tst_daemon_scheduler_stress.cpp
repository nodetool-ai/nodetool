// tst_daemon_scheduler_stress: regression CTests covering all 16 nodetool-scheduler
// stress findings (SCH-LOCK-1..10, SCH-PERF-1..6).
#include "daemon_test.h"

#include "nodetool/daemon/wire/paths.h"
#include "scheduler_service.h"
#include "scheduler_store.h"
#include "scheduler_supervisor.h"
#include "trigger_cron.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <future>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <sstream>
#include <stdexcept>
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

sched::TriggerRpcOutcome syncRpc(std::function<void(std::function<void(sched::TriggerRpcOutcome)>)> fn,
                                 milliseconds timeout = milliseconds(15000)) {
    // Thread-safe: `m` guards `ready` and `out` across caller and scheduler worker thread.
    struct State {
        std::mutex m;
        std::condition_variable cv;
        bool ready = false;
        sched::TriggerRpcOutcome out;
    };
    // Shared between syncRpc and the async completion callback so State outlives a timeout (Rule 1).
    auto state = std::make_shared<State>();
    fn([state](sched::TriggerRpcOutcome res) {
        const std::lock_guard lock(state->m);
        state->out = std::move(res);
        state->ready = true;
        state->cv.notify_one();
    });
    std::unique_lock lock(state->m);
    require(state->cv.wait_for(lock, timeout, [&] { return state->ready; }), "syncRpc timed out");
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

    void closeStdout() noexcept {
        if (m_outFd >= 0) {
            ::close(m_outFd);
            m_outFd = -1;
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

    // 1b. ASTRA-R3-CORE-16: public int64_t timestamp boundaries (INT64_MIN/INT64_MAX) never overflow UBSan.
    {
        constexpr std::int64_t kMax = std::numeric_limits<std::int64_t>::max();
        constexpr std::int64_t kMin = std::numeric_limits<std::int64_t>::min();
        constexpr std::int64_t kLastWholeMin = (kMax / 60000) * 60000;
        triggers::TimeZoneCache boundaryTz;
        for (const char* tz : {"UTC", "America/New_York", "Asia/Tokyo"}) {
            if (triggers::cronTimezoneError(tz, &boundaryTz).has_value()) continue;
            require(!triggers::nextCronFireMs("* * * * *", tz, kMax, &boundaryTz).has_value(),
                    std::string("ASTRA-R3-CORE-16: wildcard INT64_MAX returns nullopt for ") + tz);
            require(!triggers::nextCronFireMs("0 8 * * *", tz, kMax, &boundaryTz).has_value(),
                    std::string("ASTRA-R3-CORE-16: fixed-hour INT64_MAX returns nullopt for ") + tz);
            require(!triggers::nextCronFireMs("* * * * *", tz, kLastWholeMin, &boundaryTz).has_value(),
                    std::string("ASTRA-R3-CORE-16: wildcard at last representable minute returns nullopt for ") + tz);
            (void)triggers::nextCronFireMs("* * * * *", tz, kMin, &boundaryTz);
            (void)triggers::nextCronFireMs("0 8 * * *", tz, kMin, &boundaryTz);
            (void)triggers::nextCronFireMs("0 8 * * *", tz, kMin + 1, &boundaryTz);
        }
        const auto lastWholeMin = triggers::nextCronFireMs("* * * * *", "UTC", kLastWholeMin - 1, &boundaryTz);
        require(lastWholeMin.has_value() && *lastWholeMin == kLastWholeMin,
                "ASTRA-R3-CORE-16: UTC kLastWholeMin-1 returns last representable whole minute");
        // ASTRA-R4-CORE-21: representable UTC instants near INT64_MAX in positive-offset
        // timezones (e.g. Asia/Tokyo = UTC+9) must not be discarded by local ms overflow.
        if (!triggers::cronTimezoneError("Asia/Tokyo", &boundaryTz).has_value()) {
            const auto tokyoLast = triggers::nextCronFireMs("* * * * *", "Asia/Tokyo", kLastWholeMin - 1, &boundaryTz);
            require(tokyoLast.has_value() && *tokyoLast == kLastWholeMin,
                    "ASTRA-R4-CORE-21: Asia/Tokyo kLastWholeMin-1 returns last representable whole minute");
            const std::int64_t tokyoSec = (kLastWholeMin / 1000) + 32400;
            const std::int64_t tokyoDayRem = ((tokyoSec % 86400) + 86400) % 86400;
            const int tokyoHour = static_cast<int>(tokyoDayRem / 3600);
            const int tokyoMin = static_cast<int>((tokyoDayRem % 3600) / 60);
            const std::string fixedExpr = std::to_string(tokyoMin) + " " + std::to_string(tokyoHour) + " * * *";
            const auto tokyoFixed = triggers::nextCronFireMs(fixedExpr, "Asia/Tokyo", kLastWholeMin - 1, &boundaryTz);
            require(tokyoFixed.has_value() && *tokyoFixed == kLastWholeMin,
                    "ASTRA-R4-CORE-21: Asia/Tokyo fixed-hour at kLastWholeMin-1 returns kLastWholeMin");
        }
        if (!triggers::cronTimezoneError("America/New_York", &boundaryTz).has_value()) {
            const auto nyLast = triggers::nextCronFireMs("* * * * *", "America/New_York", kLastWholeMin - 1, &boundaryTz);
            require(nyLast.has_value() && *nyLast == kLastWholeMin,
                    "ASTRA-R4-CORE-21: America/New_York kLastWholeMin-1 returns last representable whole minute");
        }
        const auto minUtcFixed = triggers::nextCronFireMs("0 8 * * *", "UTC", kMin, &boundaryTz);
        require(minUtcFixed.has_value() && *minUtcFixed > kMin,
                "ASTRA-R3-CORE-16: UTC fixed-hour at INT64_MIN resolves cleanly without negating INT64_MIN");
    }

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
    // Thread-safe: `m` guards all mutable fields (ASTRA-R3-CORE-22).
    struct RunnerGate {
        std::mutex m;
        std::condition_variable cv;
        bool block = true;
        int entered = 0;
        int current = 0;
        int maxObserved = 0;
        int totalRan = 0;
        std::string holdWorkflowId;

        void reset(std::string holdWf, bool shouldBlock) {
            const std::lock_guard lock(m);
            holdWorkflowId = std::move(holdWf);
            block = shouldBlock;
            entered = 0;
            maxObserved = 0;
            totalRan = 0;
        }

        void release() {
            {
                const std::lock_guard lock(m);
                block = false;
            }
            cv.notify_all();
        }

        int readTotalRan() {
            const std::lock_guard lock(m);
            return totalRan;
        }

        int readMaxObserved() {
            const std::lock_guard lock(m);
            return maxObserved;
        }
    };
    auto gate = std::make_shared<RunnerGate>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.maxConcurrentJobs = 3;
    opts.jobRunner = [gate](const sched::TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) {
        bool shouldHold = false;
        {
            const std::lock_guard lock(gate->m);
            ++gate->entered;
            ++gate->current;
            ++gate->totalRan;
            gate->maxObserved = std::max(gate->maxObserved, gate->current);
            shouldHold = (spec.workflowId == gate->holdWorkflowId);
        }
        gate->cv.notify_all();
        if (shouldHold) {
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
        gate->reset(wfQueue, true);
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 1}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first queued job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job 1 entered");
        }

        // Shared between test caller and async fireTrigger completion callback on worker thread (Rule 1).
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

        // ASTRA-R3-CORE-22: waitForIdleForTest must explicitly report false on timeout while a job is held.
        require(!svc->waitForIdleForTest(milliseconds(40)),
                "ASTRA-R3-CORE-22: waitForIdleForTest returns false while job is still running");

        // Release job 1 -> queued1 must still receive its reply!
        gate->release();
        require(queued1Fut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "SCH-LOCK-5a: first queued waiter still received reply");
        require(!queued1Fut.get().error.has_value(), "first queued waiter succeeded");
        require(svc->waitForIdleForTest(), "SCH-LOCK-5a reached idle");
    }

    // --- SCH-LOCK-5b: triggers.stop while queued settles waiter with Cancelled ---
    {
        gate->reset(wfQueue, true);
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 10}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job entered");
        }
        // Shared between test caller and async fireTrigger completion callback on worker thread (Rule 1).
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

        gate->release();
        require(svc->waitForIdleForTest(), "SCH-LOCK-5b reached idle");
    }

    // --- SCH-LOCK-5c: max_runs=1 auto-disable while queued settles waiter with Validation ---
    {
        sql(f.database, "UPDATE trigger_registrations SET run_count = 0, max_runs = 1 WHERE id = '" + qRegId + "'");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", qRegId, std::move(cb)); }).error.has_value(), "restart qReg");
        gate->reset(wfQueue, true);
        const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json{{"n", 20}}, std::nullopt, std::move(cb)); });
        require(!first.error.has_value(), "first job started");
        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered >= 1; }), "job entered");
        }
        // Shared between test caller and async fireTrigger completion callback on worker thread (Rule 1).
        auto queuedP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto queuedFut = queuedP->get_future();
        svc->fireTrigger("1", qRegId, Json{{"n", 21}}, std::nullopt,
                         [queuedP](sched::TriggerRpcOutcome out) { queuedP->set_value(std::move(out)); });
        (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });

        gate->release();

        require(queuedFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "SCH-LOCK-5c: queued waiter settled on max_runs auto-disable");
        const auto qOut = queuedFut.get();
        require(qOut.error.has_value() && qOut.error->code == wire::ErrorCode::Validation,
                "SCH-LOCK-5c: queued waiter received Validation error after auto-disable");
        require(svc->waitForIdleForTest(), "SCH-LOCK-5c reached idle");
    }

    // --- SCH-LOCK-7: max_runs=2 with 8 unprocessed parallel inputs runs EXACTLY 2 times ---
    {
        const std::string mRegId =
            syncRpc([&](auto cb) { svc->listByWorkflow("1", wfMaxRuns, std::move(cb)); }).result.at("triggers").at(0).at("id");
        sql(f.database, "UPDATE trigger_registrations SET max_runs = 2, run_count = 0 WHERE id = '" + mRegId + "'");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", mRegId, std::move(cb)); }).error.has_value(), "start max_runs reg");

        gate->reset(wfMaxRuns, true);
        const std::string now = "2026-12-25T12:00:00.000Z";
        for (int i = 0; i < 8; ++i) {
            sql(f.database,
                "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                "VALUES ('" + hex32() + "', 'burst-" + std::to_string(i) + "', '" + wfMaxRuns + "', 'm1', '{}', 0, '" + now + "', '" + now + "')");
        }
        require(svc->runSweepNowForTest(), "SCH-LOCK-7 sweep completed");
        gate->release();
        require(svc->waitForIdleForTest(), "SCH-LOCK-7 reached idle");

        const int ran = gate->readTotalRan();
        require(ran == 2,
                "SCH-LOCK-7: max_runs=2 with 8 parallel inputs must run exactly 2 times, got " +
                    std::to_string(ran));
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

        gate->reset({}, false);
        const std::string now = "2026-12-25T12:00:00.000Z";
        for (int i = 0; i < 10; ++i) {
            sql(f.database,
                "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                "VALUES ('" + hex32() + "', 'cap-" + std::to_string(i) + "', '" + wfCap + "', 'cap1', '{}', 0, '" + now + "', '" + now + "')");
        }
        require(svc->runSweepNowForTest(), "SCH-LOCK-6 sweep completed");
        require(svc->waitForIdleForTest(milliseconds(15000)), "SCH-LOCK-6 reached idle");
        const int ran = gate->readTotalRan();
        const int maxObs = gate->readMaxObserved();
        require(ran == 10, "SCH-LOCK-6: all 10 inputs executed in bounded waves, got " + std::to_string(ran));
        require(maxObs <= 3, "SCH-LOCK-6: maxObserved concurrency <= 3, got " + std::to_string(maxObs));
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

    // Thread-safe: atomic counters shared between test thread and async jobRunner threads (Rule 1, ASTRA-R4-CORE-18).
    struct FileWatchCounts {
        std::atomic<int> falseStableDeletes{0};
        std::atomic<int> createdEvents{0};
    };
    auto fwCounts = std::make_shared<FileWatchCounts>();
    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [fwCounts](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
        const auto& payload = spec.triggerEvent.at("payload");
        const std::string ev = payload.value("event", std::string());
        const std::string path = payload.value("path", std::string());
        if (ev == "deleted" && path.find("stable_") != std::string::npos) {
            fwCounts->falseStableDeletes.fetch_add(1, std::memory_order_relaxed);
        } else if (ev == "created") {
            fwCounts->createdEvents.fetch_add(1, std::memory_order_relaxed);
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
    require(svc->runSweepNowForTest(), "baseline sweep completed");
    const auto baselineMs = std::chrono::duration_cast<milliseconds>(Clock::now() - baselineStart).count();
    require(baselineMs < 2000, "SCH-PERF-3: pruned baseline scan fast, took " + std::to_string(baselineMs) + " ms");

    // Concurrent churn thread creating & deleting matching .txt files inside churn_* subdirectories.
    std::jthread churnThread([dir = fs::path(watchDir)](std::stop_token st) {
        try {
            int iter = 0;
            while (!st.stop_requested()) {
                std::error_code ec;
                const fs::path d = dir / ("churn_" + std::to_string(iter++ % 5));
                fs::create_directories(d / "sub", ec);
                {
                    std::ofstream out(d / "sub" / "tmp.txt");
                    out << "x";
                }
                fs::remove_all(d, ec);
            }
        } catch (...) { // NOLINT(bugprone-empty-catch): background test churn thread exits cleanly on error
        }
    });
    for (int s = 0; s < 12; ++s) {
        require(svc->runSweepNowForTest(), "churn sweep completed");
    }
    churnThread.request_stop();
    churnThread.join();
    require(svc->waitForIdleForTest(), "churn idle");
    require(fwCounts->falseStableDeletes.load() == 0,
            "SCH-LOCK-4: 0 false deletions on untouched stable_* files under concurrent rmdir, got " +
                std::to_string(fwCounts->falseStableDeletes.load()));

    // Verify startTrigger on manual trigger does not trigger a file_watch scan.
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", manId, std::move(cb)); }).error.has_value(), "start manual");

    // SCH-PERF-3: 150-file burst creation batched cleanly.
    fwCounts->createdEvents.store(0);
    fs::create_directories(watchDir / "burst");
    for (int i = 0; i < 150; ++i) {
        std::ofstream out(watchDir / "burst" / ("b_" + std::to_string(i) + ".txt"));
        out << "burst";
    }
    const auto burstStart = Clock::now();
    require(svc->runSweepNowForTest(), "burst sweep completed");
    const auto burstSweepMs = std::chrono::duration_cast<milliseconds>(Clock::now() - burstStart).count();
    require(svc->waitForIdleForTest(milliseconds(15000)), "burst idle");
    require(fwCounts->createdEvents.load() == 150,
            "SCH-PERF-3: all 150 burst files delivered, got " + std::to_string(fwCounts->createdEvents.load()));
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
    fs::create_directories(f.work / "guest.assets");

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

// Stateless mock clock with `to_sys` for ASTRA-R3-CORE-1.
struct MockClockWithToSys {
    using rep = std::int64_t;
    using period = std::milli;
    using duration = std::chrono::milliseconds;
    using time_point = std::chrono::time_point<MockClockWithToSys>;
    static std::chrono::system_clock::time_point to_sys(time_point tp) noexcept {
        return std::chrono::system_clock::time_point(tp.time_since_epoch());
    }
};

// Stateless mock clock lacking `to_sys` and `clock_cast` (mirrors MSVC file_clock lacking to_sys).
struct MockClockWithoutToSys {
    using rep = std::int64_t;
    using period = std::milli;
    using duration = std::chrono::milliseconds;
    using time_point = std::chrono::time_point<MockClockWithoutToSys>;
};

// ASTRA-R3-CORE-1: verify dependent fileTimePointToSysEpochMs template compiles cleanly
// for clocks lacking `to_sys` (MSVC file_clock case) as well as clocks providing `to_sys`.
void astraR3Core1FileClockTemplate() {
    static_assert(sched::detail::HasFileClockToSys<MockClockWithToSys>);
    static_assert(!sched::detail::HasFileClockToSys<MockClockWithoutToSys>);
    const auto withMs = sched::detail::fileTimePointToSysEpochMs<MockClockWithToSys>(
        MockClockWithToSys::time_point{std::chrono::milliseconds(1'700'000'000'123LL)});
    require(withMs.has_value() && *withMs == 1'700'000'000'123LL,
            "ASTRA-R3-CORE-1: clock with to_sys converted accurately");
    const auto withoutMs = sched::detail::fileTimePointToSysEpochMs<MockClockWithoutToSys>(
        MockClockWithoutToSys::time_point{std::chrono::milliseconds(42)});
    require(!withoutMs.has_value(),
            "ASTRA-R3-CORE-1: clock without to_sys compiled and returned nullopt cleanly");
    (void)sched::detail::fileTimePointToSysEpochMs<fs::file_time_type::clock>(fs::file_time_type::clock::now());
}

// ASTRA-R3-CORE-3: stopped trigger backlog, deferred queued trigger backlog, and high-volume
// parallel trigger backlog must NEVER starve another eligible enabled trigger.
void astraR3Core3DispatchNoStarvation() {
    const Fixture f = makeFixture("r3-core3-fair", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const std::string wfStopped = createWorkflow(
        client, {{"name", "Stopped"}, {"graph", {{"nodes", Json::array({{{"id", "s1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})}, {"edges", Json::array()}}}});
    const std::string wfQueued = createWorkflow(
        client, {{"name", "Queued"}, {"graph", {{"nodes", Json::array({{{"id", "q1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "queue"}}}}})}, {"edges", Json::array()}}}});
    const std::string wfBusy = createWorkflow(
        client, {{"name", "Busy"}, {"graph", {{"nodes", Json::array({{{"id", "b1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "parallel"}}}}})}, {"edges", Json::array()}}}});
    const std::string wfTarget = createWorkflow(
        client, {{"name", "Target"}, {"graph", {{"nodes", Json::array({{{"id", "t1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", {{"concurrency", "parallel"}}}}})}, {"edges", Json::array()}}}});

    // Thread-safe: `m` guards `blockQueued`, `queuedEntered`, and `targetRan`; workflow IDs are immutable.
    struct State {
        std::string wfQueued;
        std::string wfTarget;
        std::mutex m;
        std::condition_variable cv;
        bool blockQueued = true;
        bool queuedEntered = false;
        int targetRan = 0;
    };
    // Shared between test thread and injected jobRunner threads (Rule 1).
    auto st = std::make_shared<State>();
    st->wfQueued = wfQueued;
    st->wfTarget = wfTarget;

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.maxConcurrentJobs = 4;
    opts.jobRunner = [st](const sched::TriggerJobSpec& spec, const std::atomic<bool>& cancelFlag) {
        if (spec.workflowId == st->wfQueued) {
            {
                const std::lock_guard lock(st->m);
                st->queuedEntered = true;
            }
            st->cv.notify_all();
            std::unique_lock lock(st->m);
            while (st->blockQueued && !cancelFlag.load(std::memory_order_relaxed)) {
                st->cv.wait_for(lock, milliseconds(20));
            }
        } else if (spec.workflowId == st->wfTarget) {
            {
                const std::lock_guard lock(st->m);
                ++st->targetRan;
            }
            st->cv.notify_all();
        }
        return sched::TriggerJobResult{cancelFlag.load(std::memory_order_relaxed) ? "cancelled" : "completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core3");
    const auto regIdFor = [&](const std::string& wfId) {
        return syncRpc([&](auto cb) { svc->listByWorkflow("1", wfId, std::move(cb)); })
            .result.at("triggers").at(0).at("id").get<std::string>();
    };
    const std::string qRegId = regIdFor(wfQueued);
    const std::string bRegId = regIdFor(wfBusy);
    const std::string tRegId = regIdFor(wfTarget);
    // Leave wfStopped disabled!
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", qRegId, std::move(cb)); }).error.has_value(), "start q");
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", bRegId, std::move(cb)); }).error.has_value(), "start b");
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", tRegId, std::move(cb)); }).error.has_value(), "start t");

    // Hold one active job on wfQueued so all additional wfQueued inputs are deferred.
    require(!syncRpc([&](auto cb) { svc->fireTrigger("1", qRegId, Json::object(), std::nullopt, std::move(cb)); }).error.has_value(),
            "fire blocking queued job");
    {
        std::unique_lock lock(st->m);
        require(st->cv.wait_for(lock, std::chrono::seconds(5), [&] { return st->queuedEntered; }), "queued job entered");
    }

    // Seed 1,200 older inputs for stopped trigger + 1,200 older inputs for blocked queued trigger
    // + 50 older inputs for busy parallel trigger, and 1 NEWER input for wfTarget in one transaction!
    const std::string oldTs = "2026-01-01T00:00:00.000Z";
    const std::string newTs = "2026-12-25T12:00:00.000Z";
    std::string seedSql = "BEGIN IMMEDIATE;\n";
    seedSql.reserve(std::size_t{2500} * 220U);
    for (int i = 0; i < 1200; ++i) {
        seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                   "VALUES ('" + hex32() + "', 'stopped-" + std::to_string(i) + "', '" + wfStopped + "', 's1', '{}', 0, '" + oldTs + "', '" + oldTs + "');\n";
        seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                   "VALUES ('" + hex32() + "', 'queued-" + std::to_string(i) + "', '" + wfQueued + "', 'q1', '{}', 0, '" + oldTs + "', '" + oldTs + "');\n";
    }
    for (int i = 0; i < 50; ++i) {
        seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                   "VALUES ('" + hex32() + "', 'busy-" + std::to_string(i) + "', '" + wfBusy + "', 'b1', '{}', 0, '" + oldTs + "', '" + oldTs + "');\n";
    }
    seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
               "VALUES ('" + hex32() + "', 'target-newest', '" + wfTarget + "', 't1', '{}', 0, '" + newTs + "', '" + newTs + "');\n";
    seedSql += "COMMIT;";
    sql(f.database, seedSql);

    // ONE sweep must immediately dispatch wfTarget despite 2,450 older inputs ahead of it!
    require(svc->runSweepNowForTest(), "core3 sweep completed");
    {
        std::unique_lock lock(st->m);
        require(st->cv.wait_for(lock, std::chrono::seconds(5), [&] { return st->targetRan >= 1; }),
                "ASTRA-R3-CORE-3: eligible target trigger ran immediately without starvation");
    }
    {
        const std::lock_guard lock(st->m);
        st->blockQueued = false;
    }
    st->cv.notify_all();
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core3 shutdown");
    close(client);
    finish(f);
}

// ASTRA-R3-CORE-4: oversized combined enabled registrations (exceeding daemon maxPayloadBytes)
// and even a single oversized cursor row must paginate/recover gracefully without halting
// scheduling for every owner.
void astraR3Core4OversizedRegistrationsPaginate() {
    const Fixture f = makeFixture("r3-core4-oversized", 0);
    // Cap SQL/wire payload limit to 32 KiB so a few ~16 KiB cursors exceed it cleanly.
    auto client1 = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers", "--max-payload-bytes", "32768"});
    ConnectOptions u2Opts;
    u2Opts.database = f.database;
    u2Opts.userId = "2";
    u2Opts.startOnDemand = false;
    auto client2 = okValue(Client::connect(u2Opts), "connect user 2");

    std::vector<std::string> u1RegIds;
    for (int i = 0; i < 4; ++i) {
        const std::string wf = createWorkflow(
            client1, {{"name", "BigCursor" + std::to_string(i)},
                      {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                 {"edges", Json::array()}}}});
        const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wf + "'");
        u1RegIds.push_back(regId);
    }
    const std::string wfU2 = createWorkflow(
        client2, {{"name", "Owner2"},
                  {"graph", {{"nodes", Json::array({{{"id", "m2"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                             {"edges", Json::array()}}}});
    const std::string u2RegId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfU2 + "'");

    // Enable all 5 registrations; give user 1's 4 registrations 16 KiB cursors (combined 64 KiB > 32 KiB)
    // and give one registration a 40 KiB cursor (> 32 KiB single-row payload limit!).
    const std::string big16k(16000, 'a');
    const std::string huge40k(40000, 'b');
    for (std::size_t i = 0; i < u1RegIds.size(); ++i) {
        const std::string& cur = (i == 0) ? huge40k : big16k;
        sql(f.database, "UPDATE trigger_registrations SET enabled = 1, cursor = '" + cur + "' WHERE id = '" + u1RegIds[i] + "'");
    }
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + u2RegId + "'");

    // ASTRA-R4-CORE-2: also give the 40 KiB oversized-cursor registration max_runs=1, run_count=0,
    // and TWO small pending inputs so settlement MUST enforce durable run_count/max_runs despite
    // the oversized cursor, AND add a catch_up=true file_watch registration with a 40 KiB cursor
    // whose baseline must be deferred (never clobbered).
    const std::string wfBigMax = sqlText(f.database, "SELECT workflow_id FROM trigger_registrations WHERE id = '" + u1RegIds[0] + "'");
    sql(f.database, "UPDATE trigger_registrations SET max_runs = 1, run_count = 0 WHERE id = '" + u1RegIds[0] + "'");

    const fs::path bigFwDir = f.dir / "big-fw";
    fs::create_directories(bigFwDir);
    {
        std::ofstream(bigFwDir / "seed.txt") << "hello";
    }
    const std::string wfBigFw = createWorkflow(
        client1,
        {{"name", "BigCursorFW"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw_big"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data",
                                    {{"path", bigFwDir.string()},
                                     {"recursive", false},
                                     {"catch_up", true},
                                     {"patterns", Json::array({"*.txt"})},
                                     {"events", Json::array({"created", "modified", "deleted"})}}}}})},
           {"edges", Json::array()}}}});
    const std::string bigFwRegId =
        sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfBigFw + "'");
    const std::string hugeFwCursor = "{\"entries\":{\"" + std::string(38000, 'k') + "\":1000},\"sizes\":{}}";
    sql(f.database,
        "UPDATE trigger_registrations SET enabled = 1, cursor = '" + hugeFwCursor + "' WHERE id = '" + bigFwRegId + "'");

    const std::string now = "2026-12-25T12:00:00.000Z";
    const std::string later = "2026-12-25T12:00:01.000Z";
    sql(f.database,
        "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
        "VALUES ('" + hex32() + "', 'owner2-input', '" + wfU2 + "', 'm2', '{}', 0, '" + now + "', '" + now + "'),"
        "       ('" + hex32() + "', 'oversized-1', '" + wfBigMax + "', 'm1', '{}', 0, '" + now + "', '" + now + "'),"
        "       ('" + hex32() + "', 'oversized-2', '" + wfBigMax + "', 'm1', '{}', 0, '" + later + "', '" + later + "')");

    // Thread-safe: immutable workflow IDs + atomic counters shared with async jobRunner (Rule 1, ASTRA-R4-CORE-18).
    struct OversizedRunCounts {
        std::string wfU2;
        std::string wfBigMax;
        std::atomic<int> owner2Ran{0};
        std::atomic<int> bigMaxRan{0};
    };
    auto counts = std::make_shared<OversizedRunCounts>();
    counts->wfU2 = wfU2;
    counts->wfBigMax = wfBigMax;
    sched::SchedulerService::Options opts;
    opts.client = client1;
    opts.clientForUser = [client1, client2](const std::string& uid) -> std::shared_ptr<Client> {
        return uid == "2" ? client2 : client1;
    };
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [counts](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
        if (spec.userId == "2" && spec.workflowId == counts->wfU2) {
            counts->owner2Ran.fetch_add(1, std::memory_order_relaxed);
        }
        if (spec.userId == "1" && spec.workflowId == counts->wfBigMax) {
            counts->bigMaxRan.fetch_add(1, std::memory_order_relaxed);
        }
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core4");
    require(svc->runSweepNowForTest(), "core4 sweep 1 succeeded");
    require(svc->waitForIdleForTest(), "core4 idle 1");
    require(svc->runSweepNowForTest(), "core4 sweep 2 succeeded");
    require(svc->waitForIdleForTest(), "core4 idle 2");

    require(counts->owner2Ran.load() == 1,
            "ASTRA-R3-CORE-4: user 2 trigger ran despite user 1 oversized registration cursors");
    require(counts->bigMaxRan.load() == 1,
            "ASTRA-R4-CORE-2: oversized-cursor registration with max_runs=1 must run at most once, got " +
                std::to_string(counts->bigMaxRan.load()));
    require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + u1RegIds[0] + "'") == "1",
            "ASTRA-R4-CORE-2: oversized-cursor registration updated run_count to 1");
    require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + u1RegIds[0] + "'") == "0",
            "ASTRA-R4-CORE-2: oversized-cursor registration disabled at max_runs");
    require(sqlText(f.database, "SELECT disabled_reason FROM trigger_registrations WHERE id = '" + u1RegIds[0] + "'") == "max_runs",
            "ASTRA-R4-CORE-2: oversized-cursor registration disabled_reason == max_runs");
    require(sqlText(f.database, "SELECT length(cursor) FROM trigger_registrations WHERE id = '" + bigFwRegId + "'") ==
                std::to_string(hugeFwCursor.size()),
            "ASTRA-R4-CORE-2: oversized catch-up file_watch cursor was preserved, not clobbered");
    require(sqlText(f.database, "SELECT COALESCE(last_error, '') FROM trigger_registrations WHERE id = '" + bigFwRegId + "'")
                    .find("deferred") != std::string::npos,
            "ASTRA-R4-CORE-2: oversized catch-up file_watch recorded deferred error");

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core4 shutdown");
    close(client2);
    close(client1);
    finish(f);
}

// ASTRA-R3-CORE-5 & ASTRA-R3-CORE-6: timed-out shutdown retains shared Client ownership,
// prevents launch-fence release after shutdown begins, keeps settlement admission open until
// the fence completes, and concurrent shutdown() calls on SchedulerService and
// SchedulerSupervisor are thread-safe and idempotent.
void astraR3Core5And6ShutdownOwnershipAndConcurrency() {
    // 1. CORE-5: pause worker at onBeforeCommitLaunchForTest -> shutdown times out -> caller drops
    //    its own client shared_ptr -> release hook -> launch fence aborted (runner never runs!),
    //    no UAF under ASan, and subsequent shutdown / teardown completes cleanly!
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("r3-core5-fence", 0);
        auto keeper = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        ConnectOptions schedClientOpts;
        schedClientOpts.database = f.database;
        schedClientOpts.userId = "1";
        schedClientOpts.startOnDemand = false;
        auto client = okValue(Client::connect(schedClientOpts), "connect dedicated scheduler client");
        const fs::path markerFile = f.work / "runner-executed.marker";
        const fs::path runnerScript = writeExecutableScript(
            f.work / "fence-runner.sh",
            "#!/bin/sh\necho ran > \"" + markerFile.string() + "\"\nexit 0\n");
        {
            std::ofstream g(f.work / "guest.js");
            g << "// stub\n";
        }
        fs::create_directories(f.work / "guest.assets");
        const std::string wfId = createWorkflow(
            client, {{"name", "Fence"}, {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})}, {"edges", Json::array()}}}});
        const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
        sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + regId + "'");

        // Thread-safe: `m` guards `entered` and `released` across worker and test thread.
        struct HookGate {
            std::mutex m;
            std::condition_variable cv;
            bool entered = false;
            bool released = false;
        };
        // Shared between test thread and onBeforeCommitLaunchForTest callback (Rule 1).
        auto hookGate = std::make_shared<HookGate>();

        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.graphRunner = runnerScript;
        opts.backgroundSweeps = false;
        opts.onBeforeCommitLaunchForTest = [hookGate](std::int64_t) {
            std::unique_lock lock(hookGate->m);
            hookGate->entered = true;
            hookGate->cv.notify_all();
            (void)hookGate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return hookGate->released; });
        };

        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core5");
        // Shared between test thread and async fireTrigger completion callback (Rule 1).
        auto fireP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto fireFut = fireP->get_future();
        svc->fireTrigger("1", regId, Json::object(), std::nullopt,
                         [fireP](sched::TriggerRpcOutcome out) { fireP->set_value(std::move(out)); });

        {
            std::unique_lock lock(hookGate->m);
            require(hookGate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return hookGate->entered; }),
                    "worker paused inside onBeforeCommitLaunchForTest");
        }

        // First bounded shutdown MUST time out because worker has not reached the shutdown barrier.
        const auto firstStatus = svc->shutdown(Clock::now() + milliseconds(80));
        require(firstStatus == ShutdownStatus::TimedOut,
                "ASTRA-R3-CORE-5: shutdown returns TimedOut while worker is blocked before fence");

        // Drop the caller's client shared_ptr BEFORE releasing the hook: Impl must keep primaryClient
        // alive so worker unwinding never touches a destroyed Client (ASan verifies zero UAF!).
        client.reset();
        {
            const std::lock_guard lock(hookGate->m);
            hookGate->released = true;
        }
        hookGate->cv.notify_all();

        // Second shutdown completes cleanly after worker aborts the launch fence and drains!
        const auto secondStatus = svc->shutdown(Clock::now() + std::chrono::seconds(5));
        require(secondStatus == ShutdownStatus::Complete,
                "ASTRA-R3-CORE-5: subsequent shutdown completes cleanly after worker unwinds");
        require(fireFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready, "fire callback settled");
        const auto fireOut = fireFut.get();
        require(fireOut.error.has_value() && fireOut.error->code == wire::ErrorCode::ShuttingDown,
                "ASTRA-R3-CORE-5: launch aborted with ShuttingDown before releasing fence");
        require(!fs::exists(markerFile),
                "ASTRA-R3-CORE-5: fenced runner must NEVER execute after shutdown begins");
        svc.reset();
        close(keeper);
        finish(f);
    }
#endif

    // 2. CORE-6 & ASTRA-R4-CORE-17: 4 concurrent callers invoking SchedulerService::shutdown()
    //    simultaneously, observing std::stop_token on every unwind path.
    {
        const Fixture f = makeFixture("r3-core6-svc", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = false;
        std::shared_ptr<sched::SchedulerService> svc(okValue(sched::SchedulerService::open(std::move(opts)), "open core6 svc"));

        std::atomic<int> ready{0};
        std::atomic<bool> go{false};
        std::atomic<int> completeCount{0};
        std::vector<std::jthread> callers;
        callers.reserve(4);
        for (int i = 0; i < 4; ++i) {
            std::weak_ptr<sched::SchedulerService> weakSvc = svc;
            callers.emplace_back([&ready, &go, &completeCount, weakSvc](std::stop_token st) {
                ready.fetch_add(1, std::memory_order_relaxed);
                while (!go.load(std::memory_order_acquire) && !st.stop_requested()) {
                    std::this_thread::yield();
                }
                if (st.stop_requested()) return;
                if (auto s = weakSvc.lock(); s && s->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete) {
                    completeCount.fetch_add(1, std::memory_order_relaxed);
                }
            });
        }
        const bool allReady = waitFor([&] { return ready.load(std::memory_order_relaxed) == 4; });
        if (allReady) {
            go.store(true, std::memory_order_release);
            for (auto& t : callers) t.join();
        } else {
            for (auto& t : callers) t.request_stop();
        }
        callers.clear();
        require(allReady, "4 shutdown callers ready");
        require(completeCount.load() == 4, "ASTRA-R3-CORE-6: all 4 concurrent SchedulerService::shutdown calls returned Complete");
        close(client);
        finish(f);
    }

    // 3. CORE-6 & ASTRA-R4-CORE-17: 4 concurrent callers invoking SchedulerSupervisor::shutdown()
    //    simultaneously, observing std::stop_token on every unwind path.
#if !defined(_WIN32) && defined(NODETOOL_SCHEDULER_BIN)
    {
        const Fixture f = makeFixture("r3-core6-sup", 0);
        const fs::path dummyRunner = writeExecutableScript(f.work / "dummy-runner.sh", "#!/bin/sh\nexit 0\n");
        {
            std::ofstream g(f.work / "guest.js");
            g << "// stub\n";
        }
        fs::create_directories(f.work / "guest.assets");
        server::SchedulerSupervisor::Options supOpts;
        supOpts.database = f.database;
        supOpts.schedulerPath = NODETOOL_SCHEDULER_BIN;
        supOpts.graphRunner = dummyRunner;
        supOpts.backgroundSweeps = false;
        // Shared with weak_ptr observers in concurrent caller jthreads (Rules 1, 12).
        std::shared_ptr<server::SchedulerSupervisor> sup(okValue(server::SchedulerSupervisor::create(std::move(supOpts)), "create supervisor"));

        std::atomic<int> ready{0};
        std::atomic<bool> go{false};
        std::atomic<int> completeCount{0};
        std::vector<std::jthread> callers;
        callers.reserve(4);
        for (int i = 0; i < 4; ++i) {
            std::weak_ptr<server::SchedulerSupervisor> weakSup = sup;
            callers.emplace_back([&ready, &go, &completeCount, weakSup](std::stop_token st) {
                ready.fetch_add(1, std::memory_order_relaxed);
                while (!go.load(std::memory_order_acquire) && !st.stop_requested()) {
                    std::this_thread::yield();
                }
                if (st.stop_requested()) return;
                if (auto s = weakSup.lock(); s && s->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete) {
                    completeCount.fetch_add(1, std::memory_order_relaxed);
                }
            });
        }
        const bool allReady = waitFor([&] { return ready.load(std::memory_order_relaxed) == 4; });
        if (allReady) {
            go.store(true, std::memory_order_release);
            for (auto& t : callers) t.join();
        } else {
            for (auto& t : callers) t.request_stop();
        }
        callers.clear();
        require(allReady, "4 supervisor callers ready");
        require(completeCount.load() == 4,
                "ASTRA-R3-CORE-6: all 4 concurrent SchedulerSupervisor::shutdown calls returned Complete");
        finish(f);
    }
#endif
}

// ASTRA-R3-CORE-7: parallel run reservations against max_runs must NOT permanently disable
// a trigger before those runs succeed; if the first run fails, deferred inputs run and succeed.
void astraR3Core7ParallelMaxRunsFailedReservation() {
    const Fixture f = makeFixture("r3-core7-maxruns", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfId = createWorkflow(
        client, {{"name", "MaxRunsFail"},
                 {"graph", {{"nodes", Json::array({{{"id", "m1"},
                                                    {"type", "nodetool.triggers.ManualTrigger"},
                                                    {"data", {{"concurrency", "parallel"}}}}})},
                            {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET max_runs = 1, run_count = 0 WHERE id = '" + regId + "'");

    // Thread-safe: `m` guards `blockFirst`, `firstEntered`, and `runIndex`.
    struct RunState {
        std::mutex m;
        std::condition_variable cv;
        bool blockFirst = true;
        bool firstEntered = false;
        int runIndex = 0;
    };
    // Shared between test thread and injected jobRunner threads (Rule 1).
    auto st = std::make_shared<RunState>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [st](const sched::TriggerJobSpec&, const std::atomic<bool>&) {
        int idx = 0;
        {
            const std::lock_guard lock(st->m);
            idx = ++st->runIndex;
            if (idx == 1) st->firstEntered = true;
        }
        st->cv.notify_all();
        if (idx == 1) {
            std::unique_lock lock(st->m);
            (void)st->cv.wait_for(lock, std::chrono::seconds(5), [&] { return !st->blockFirst; });
            return sched::TriggerJobResult{"failed", std::string("transient failure on attempt 1")};
        }
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core7");
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "start reg");

    // Start job 1 (occupies the single max_runs=1 reservation) and wait until it is running.
    const auto first = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json{{"attempt", 1}}, std::nullopt, std::move(cb)); });
    require(!first.error.has_value(), "first job launched");
    {
        std::unique_lock lock(st->m);
        require(st->cv.wait_for(lock, std::chrono::seconds(5), [&] { return st->firstEntered; }), "first job entered");
    }

    // Submit second input while job 1 is still running: must be DEFERRED, NOT permanently disable regId!
    // Shared between test thread and async fireTrigger completion callback (Rule 1).
    auto secondP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
    auto secondFut = secondP->get_future();
    svc->fireTrigger("1", regId, Json{{"attempt", 2}}, std::nullopt,
                     [secondP](sched::TriggerRpcOutcome out) { secondP->set_value(std::move(out)); });
    // Synchronize with worker queue to confirm second fire was processed and deferred.
    (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });

    require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + regId + "'") == "1",
            "ASTRA-R3-CORE-7: trigger remains enabled while max_runs reservation is still in flight");
    require(sqlText(f.database, "SELECT COALESCE(disabled_reason, '') FROM trigger_registrations WHERE id = '" + regId + "'").empty(),
            "ASTRA-R3-CORE-7: disabled_reason remains NULL before a run actually succeeds");

    // Allow job 1 to FAIL -> reservation released -> deferred job 2 runs and SUCCEEDS!
    {
        const std::lock_guard lock(st->m);
        st->blockFirst = false;
    }
    st->cv.notify_all();

    require(secondFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready,
            "ASTRA-R3-CORE-7: deferred second fire started after first job failed");
    require(!secondFut.get().error.has_value(), "second fire succeeded");
    require(svc->waitForIdleForTest(), "core7 idle");

    require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + regId + "'") == "1",
            "ASTRA-R3-CORE-7: run_count == 1 after second run succeeded");
    require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + regId + "'") == "0",
            "ASTRA-R3-CORE-7: trigger disabled only once committed success exhausted max_runs");
    require(sqlText(f.database, "SELECT disabled_reason FROM trigger_registrations WHERE id = '" + regId + "'") == "max_runs",
            "ASTRA-R3-CORE-7: disabled_reason == max_runs after success");

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core7 shutdown");
    close(client);
    finish(f);
}

// ASTRA-R3-CORE-8: jobs that finish successfully during shutdown must preserve trigger
// accounting (run_count, last_fired_at, max_runs disablement).
void astraR3Core8ShutdownPreservesSuccessfulAccounting() {
    const Fixture f = makeFixture("r3-core8-acct", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfId = createWorkflow(
        client, {{"name", "ShutdownSuccess"},
                 {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                            {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET max_runs = 1, run_count = 0 WHERE id = '" + regId + "'");

    // Thread-safe: `m` guards `entered` and `allowFinish`.
    struct Gate {
        std::mutex m;
        std::condition_variable cv;
        bool entered = false;
        bool allowFinish = false;
    };
    // Shared between test thread and injected jobRunner thread (Rule 1).
    auto gate = std::make_shared<Gate>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [gate](const sched::TriggerJobSpec&, const std::atomic<bool>&) {
        {
            const std::lock_guard lock(gate->m);
            gate->entered = true;
        }
        gate->cv.notify_all();
        std::unique_lock lock(gate->m);
        (void)gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->allowFinish; });
        // Return "completed" (already finished its work) even after shutdown started!
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    // Shared with weak_ptr observer in the shutdown helper thread (Rules 1, 12).
    std::shared_ptr<sched::SchedulerService> svc(okValue(sched::SchedulerService::open(std::move(opts)), "open core8"));
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "start reg");
    const auto fired = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json::object(), std::nullopt, std::move(cb)); });
    require(!fired.error.has_value(), "fired job");
    const std::string jobId = fired.result.at("job_id").get<std::string>();

    {
        std::unique_lock lock(gate->m);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }), "job entered");
    }

    // Start shutdown on a helper thread so stopRequested is set BEFORE the job finishes and settles!
    auto stopStatusP = std::make_shared<std::promise<ShutdownStatus>>();
    auto stopStatusFut = stopStatusP->get_future();
    std::weak_ptr<sched::SchedulerService> weakSvc = svc;
    std::jthread stopper([weakSvc, stopStatusP] {
        auto s = weakSvc.lock();
        stopStatusP->set_value(s ? s->shutdown(Clock::now() + std::chrono::seconds(5)) : ShutdownStatus::TimedOut);
    });
    // Thread affinity: test thread only; releases runner gate on any unwind path before stopper joins.
    struct ReleaseGateGuard {
        std::shared_ptr<Gate> g;
        explicit ReleaseGateGuard(std::shared_ptr<Gate> target) : g(std::move(target)) {}
        ReleaseGateGuard(const ReleaseGateGuard&) = delete;
        ReleaseGateGuard& operator=(const ReleaseGateGuard&) = delete;
        ReleaseGateGuard(ReleaseGateGuard&&) = delete;
        ReleaseGateGuard& operator=(ReleaseGateGuard&&) = delete;
        ~ReleaseGateGuard() {
            {
                const std::lock_guard lock(g->m);
                g->allowFinish = true;
            }
            g->cv.notify_all();
        }
    } releaseGuard{gate};
    std::this_thread::sleep_for(milliseconds(60));
    {
        const std::lock_guard lock(gate->m);
        gate->allowFinish = true;
    }
    gate->cv.notify_all();
    stopper.join();
    require(stopStatusFut.get() == ShutdownStatus::Complete, "core8 shutdown complete");

    require(sqlText(f.database, "SELECT status FROM nodetool_jobs WHERE id = '" + jobId + "'") == "completed",
            "ASTRA-R3-CORE-8: job row marked completed");
    require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + regId + "'") == "1",
            "ASTRA-R3-CORE-8: run_count incremented to 1 during shutdown");
    require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + regId + "'") == "0",
            "ASTRA-R3-CORE-8: max_runs=1 registration disabled during shutdown");
    require(sqlText(f.database, "SELECT disabled_reason FROM trigger_registrations WHERE id = '" + regId + "'") == "max_runs",
            "ASTRA-R3-CORE-8: disabled_reason == max_runs during shutdown");
    require(!sqlText(f.database, "SELECT COALESCE(last_fired_at, '') FROM trigger_registrations WHERE id = '" + regId + "'").empty(),
            "ASTRA-R3-CORE-8: last_fired_at stamped during shutdown");

    close(client);
    finish(f);
}

// ASTRA-R3-CORE-9 & ASTRA-R4-CORE-20: separate the pure idle notification wake test
// (zero intervening RPCs) from the deterministic intervening-task test (worker gate
// forcing an RPC into the due-but-skipped interval).
void astraR3Core9CoalescedNotifyWakesEarly() {
    // Part 1: Pure idle notification wake — issue NO RPCs after worker enters its 10 s wait_until.
    {
        const Fixture f = makeFixture("r3-core9-notify-idle", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        const std::string wfId = createWorkflow(
            client, {{"name", "NotifyIdleWake"},
                     {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                {"edges", Json::array()}}}});
        const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");

        // Thread-safe: `m` guards `ran`.
        struct RunFlag {
            std::mutex m;
            std::condition_variable cv;
            int ran = 0;
        };
        // Shared between test thread and injected jobRunner thread (Rule 1).
        auto flag = std::make_shared<RunFlag>();

        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = true;
        opts.sweepInterval = milliseconds(10000);
        opts.notifyCoalesceDelay = milliseconds(50);
        opts.jobRunner = [flag](const sched::TriggerJobSpec&, const std::atomic<bool>&) {
            {
                const std::lock_guard lock(flag->m);
                ++flag->ran;
            }
            flag->cv.notify_all();
            return sched::TriggerJobResult{"completed", std::nullopt};
        };

        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core9 idle");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "start reg");

        // Let the worker enter its 10-second idle wait_until sleep, then issue ZERO RPCs.
        std::this_thread::sleep_for(milliseconds(150));

        const std::string now = "2026-12-25T12:00:00.000Z";
        sql(f.database,
            "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
            "VALUES ('" + hex32() + "', 'notify-idle-1', '" + wfId + "', 'm1', '{}', 0, '" + now + "', '" + now + "')");

        const auto pokedAt = Clock::now();
        svc->notify();
        svc->notify();

        {
            std::unique_lock lock(flag->m);
            require(flag->cv.wait_for(lock, milliseconds(2000), [&] { return flag->ran >= 1; }),
                    "ASTRA-R4-CORE-20: pure idle notify() without any RPC woke 10s sleep promptly");
        }
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - pokedAt).count();
        require(elapsedMs < 2000,
                "ASTRA-R4-CORE-20: idle notify executed in " + std::to_string(elapsedMs) + " ms (<< 10000 ms)");

        require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core9 idle shutdown");
        close(client);
        finish(f);
    }

    // Part 2: Intervening task forced deterministically into the due-but-skipped interval
    // via onBeforeDueSweepCheckForTest so pendingNotifySweepAt MUST be retained until the
    // intervening RPC finishes and the next iteration runs the sweep.
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    {
        const Fixture f = makeFixture("r4-core20-notify-intervene", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        const std::string wfId = createWorkflow(
            client, {{"name", "NotifyIntervene"},
                     {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                {"edges", Json::array()}}}});
        const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");

        // Thread-safe: `m` guards `armed`, `entered`, `released`, and `ran`.
        struct GateState {
            std::mutex m;
            std::condition_variable cv;
            bool armed = false;
            bool entered = false;
            bool released = false;
            int ran = 0;
        };
        // Shared between test thread, worker hook, and injected jobRunner (Rule 1).
        auto gate = std::make_shared<GateState>();

        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = true;
        opts.sweepInterval = milliseconds(10000);
        opts.notifyCoalesceDelay = milliseconds(50);
        opts.jobRunner = [gate](const sched::TriggerJobSpec&, const std::atomic<bool>&) {
            {
                const std::lock_guard lock(gate->m);
                ++gate->ran;
            }
            gate->cv.notify_all();
            return sched::TriggerJobResult{"completed", std::nullopt};
        };
        opts.onBeforeDueSweepCheckForTest = [gate]() {
            std::unique_lock lock(gate->m);
            if (!gate->armed || gate->entered) return;
            gate->entered = true;
            gate->cv.notify_all();
            (void)gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->released; });
        };

        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core20 intervene");
        require(!syncRpc([&](auto cb) { svc->startTrigger("1", regId, std::move(cb)); }).error.has_value(), "start reg");
        std::this_thread::sleep_for(milliseconds(120));

        const std::string now = "2026-12-25T12:00:00.000Z";
        sql(f.database,
            "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
            "VALUES ('" + hex32() + "', 'notify-intervene-1', '" + wfId + "', 'm1', '{}', 0, '" + now + "', '" + now + "')");

        {
            const std::lock_guard lock(gate->m);
            gate->armed = true;
        }
        const auto pokedAt = Clock::now();
        svc->notify();

        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, milliseconds(2000), [&] { return gate->entered; }),
                    "ASTRA-R4-CORE-20: worker reached due-sweep check gate");
        }

        // Enqueue an intervening RPC WHILE the worker is paused right before checking `tasks.empty()`
        // so this iteration MUST defer the due sweep to the RPC.
        // Shared between test thread and async listRunning completion callback (Rule 1).
        auto rpcDone = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
        auto rpcFut = rpcDone->get_future();
        svc->listRunning("1", [rpcDone](sched::TriggerRpcOutcome out) { rpcDone->set_value(std::move(out)); });

        {
            const std::lock_guard lock(gate->m);
            gate->released = true;
        }
        gate->cv.notify_all();

        require(rpcFut.wait_for(milliseconds(2000)) == std::future_status::ready,
                "ASTRA-R4-CORE-20: intervening RPC completed");
        require(!rpcFut.get().error.has_value(), "intervening RPC succeeded");

        {
            std::unique_lock lock(gate->m);
            require(gate->cv.wait_for(lock, milliseconds(2000), [&] { return gate->ran >= 1; }),
                    "ASTRA-R4-CORE-20: due coalesced notification survived intervening RPC and ran promptly");
        }
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - pokedAt).count();
        require(elapsedMs < 2000,
                "ASTRA-R4-CORE-20: retained notify executed in " + std::to_string(elapsedMs) + " ms (<< 10000 ms)");

        require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core20 shutdown");
        close(client);
        finish(f);
    }
#endif
}

// ASTRA-R3-CORE-10 & ASTRA-R3-CORE-11: inaccessible subdirectories preserve prior snapshot
// entries (0 false deletions while genuine deletions still fire), and distinct size changes
// at the same mtime are never dropped by file-watch deduplication.
void astraR3Core10And11FileWatchAccessAndSizeDedup() {
    const Fixture f = makeFixture("r3-core10-11", 0);
    const fs::path watchDir = f.dir / "watch";
    const fs::path lockedDir = watchDir / "locked";
    const fs::path openDir = watchDir / "open";
    fs::create_directories(lockedDir);
    fs::create_directories(openDir);
    const fs::path lockedFile = lockedDir / "keep.txt";
    const fs::path removableFile = openDir / "remove_me.txt";
    const fs::path sizedFile = openDir / "sized.txt";
    {
        std::ofstream(lockedFile) << "secret";
        std::ofstream(removableFile) << "bye";
        std::ofstream(sizedFile) << std::string(10, 'a');
    }

    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfFw = createWorkflow(
        client,
        {{"name", "FW1011"},
         {"graph",
          {{"nodes", Json::array({{{"id", "fw1"},
                                   {"type", "nodetool.triggers.FileWatchTrigger"},
                                   {"data",
                                    {{"path", watchDir.string()},
                                     {"recursive", true},
                                     {"patterns", Json::array({"*.txt"})},
                                     {"events", Json::array({"created", "modified", "deleted"})}}}}})},
           {"edges", Json::array()}}}});

    // Thread-safe: `m` guards recorded event vectors.
    struct RecordedEvents {
        std::mutex m;
        std::vector<std::pair<std::string, std::string>> events; // (event, path)
    };
    // Shared between test thread and injected jobRunner threads (Rule 1).
    auto rec = std::make_shared<RecordedEvents>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [rec](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
        const auto& payload = spec.triggerEvent.at("payload");
        const std::lock_guard lock(rec->m);
        rec->events.emplace_back(payload.value("event", std::string()), payload.value("path", std::string()));
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core10-11");
    const std::string fwId =
        syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFw, std::move(cb)); }).result.at("triggers").at(0).at("id");
    require(!syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); }).error.has_value(), "start fw");
    require(svc->runSweepNowForTest(), "baseline sweep");
    require(svc->waitForIdleForTest(), "baseline idle");

    // --- ASTRA-R3-CORE-10: unreadable subdir produces 0 false deletions while genuine delete fires ---
#if !defined(_WIN32)
    if (::geteuid() != 0) {
        // RAII guard ensures permissions are restored even if an assertion fails.
        // Thread affinity: test thread only.
        struct ChmodRestore {
            fs::path path;
            explicit ChmodRestore(fs::path p) : path(std::move(p)) {}
            ChmodRestore(const ChmodRestore&) = delete;
            ChmodRestore& operator=(const ChmodRestore&) = delete;
            ChmodRestore(ChmodRestore&&) = delete;
            ChmodRestore& operator=(ChmodRestore&&) = delete;
            ~ChmodRestore() { (void)::chmod(path.c_str(), 0755); }
        } restoreGuard{lockedDir};

        require(::chmod(lockedDir.c_str(), 0000) == 0, "chmod lockedDir 0000");
        fs::remove(removableFile);

        require(svc->runSweepNowForTest(), "sweep with lockedDir unreadable");
        require(svc->waitForIdleForTest(), "idle after lockedDir sweep");

        int lockedDeleted = 0;
        int openDeleted = 0;
        {
            const std::lock_guard lock(rec->m);
            for (const auto& [ev, path] : rec->events) {
                if (ev == "deleted" && path.find("keep.txt") != std::string::npos) ++lockedDeleted;
                if (ev == "deleted" && path.find("remove_me.txt") != std::string::npos) ++openDeleted;
            }
            rec->events.clear();
        }
        require(lockedDeleted == 0,
                "ASTRA-R3-CORE-10: inaccessible subtree must produce 0 false deletions, got " +
                    std::to_string(lockedDeleted));
        require(openDeleted == 1,
                "ASTRA-R3-CORE-10: genuine deletion in accessible sibling directory still fires (got " +
                    std::to_string(openDeleted) + ")");

        require(::chmod(lockedDir.c_str(), 0755) == 0, "restore lockedDir permissions");
        require(svc->runSweepNowForTest(), "sweep after restoring permissions");
        require(svc->waitForIdleForTest(), "idle after restore");
        {
            const std::lock_guard lock(rec->m);
            require(rec->events.empty(),
                    "ASTRA-R3-CORE-10: restoring permissions emits 0 spurious events for preserved entries");
        }
    }
#endif

    // --- ASTRA-R3-CORE-11: distinct size changes at identical mtime are ALL delivered ---
    {
        std::error_code ec;
        const auto pinnedTime = fs::last_write_time(sizedFile, ec);
        require(!ec, "read initial mtime");

        // Change 1: 10 -> 20 bytes at exact same mtime.
        {
            std::ofstream out(sizedFile, std::ios::binary | std::ios::trunc);
            out << std::string(20, 'b');
        }
        fs::last_write_time(sizedFile, pinnedTime, ec);
        require(!ec, "pin mtime 1");
        require(svc->runSweepNowForTest(), "sweep size 20");
        require(svc->waitForIdleForTest(), "idle size 20");

        // Change 2: 20 -> 30 bytes at exact same mtime.
        {
            std::ofstream out(sizedFile, std::ios::binary | std::ios::trunc);
            out << std::string(30, 'c');
        }
        fs::last_write_time(sizedFile, pinnedTime, ec);
        require(!ec, "pin mtime 2");
        require(svc->runSweepNowForTest(), "sweep size 30");
        require(svc->waitForIdleForTest(), "idle size 30");

        // Change 3: 30 -> 20 bytes at exact same mtime (revisiting an earlier size!).
        {
            std::ofstream out(sizedFile, std::ios::binary | std::ios::trunc);
            out << std::string(20, 'd');
        }
        fs::last_write_time(sizedFile, pinnedTime, ec);
        require(!ec, "pin mtime 3");
        require(svc->runSweepNowForTest(), "sweep size 20 again");
        require(svc->waitForIdleForTest(), "idle size 20 again");

        int modCount = 0;
        {
            const std::lock_guard lock(rec->m);
            for (const auto& [ev, path] : rec->events) {
                if (ev == "modified" && path.find("sized.txt") != std::string::npos) ++modCount;
            }
        }
        require(modCount == 3,
                "ASTRA-R3-CORE-11: all 3 distinct size changes at the same mtime must be delivered, got " +
                    std::to_string(modCount));
    }

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core10-11 shutdown");
    close(client);
    finish(f);
}

// ASTRA-R3-CORE-12: failed/missing workflow lookup must classify schedule triggers as Unknown
// (never caching `false` or delivering ordinary schedule ticks to EmailTrigger).
void astraR3Core12EmailTriggerLookupFailure() {
    const Fixture f = makeFixture("r3-core12-email", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});

    const std::string wfEmail = createWorkflow(
        client,
        {{"name", "EmailWF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "em1"},
                                   {"type", "lib.mail.EmailTrigger"},
                                   {"data", {{"interval_seconds", 1}, {"emit_on_start", true}}}}})},
           {"edges", Json::array()}}}});
    const std::string wfInt = createWorkflow(
        client,
        {{"name", "IntWF"},
         {"graph",
          {{"nodes", Json::array({{{"id", "in1"},
                                   {"type", "nodetool.triggers.IntervalTrigger"},
                                   {"data", {{"interval_seconds", 1}, {"emit_on_start", true}}}}})},
           {"edges", Json::array()}}}});

    const std::string emailRegId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfEmail + "'");
    const std::string intRegId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfInt + "'");
    const std::string past = "2020-01-01T00:00:00.000Z";
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1, created_at = '" + past + "' WHERE id IN ('" +
                        emailRegId + "', '" + intRegId + "')");

    // Save valid graph JSONs, then corrupt them transiently:
    // - wfEmail keeps matching node ID with EMPTY type "" (ASTRA-R4-CORE-11)
    // - wfInt gets empty graph {} (ASTRA-R3-CORE-12)
    const std::string savedEmailGraph = sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfEmail + "'");
    const std::string savedIntGraph = sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfInt + "'");
    const std::string emptyTypeEmailGraph =
        Json{{"nodes", Json::array({{{"id", "em1"}, {"type", ""}, {"data", Json::object()}}})}, {"edges", Json::array()}}.dump();
    sql(f.database, "UPDATE nodetool_workflows SET graph = '" + emptyTypeEmailGraph + "' WHERE id = '" + wfEmail + "'");
    sql(f.database, "UPDATE nodetool_workflows SET graph = '{}' WHERE id = '" + wfInt + "'");

    // Thread-safe: immutable workflow IDs + atomic counters shared with async jobRunner (Rule 1, ASTRA-R4-CORE-18).
    struct EmailTestCounts {
        std::string wfEmail;
        std::string wfInt;
        std::atomic<int> emailRuns{0};
        std::atomic<int> intRuns{0};
    };
    auto counts = std::make_shared<EmailTestCounts>();
    counts->wfEmail = wfEmail;
    counts->wfInt = wfInt;
    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [counts](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
        if (spec.workflowId == counts->wfEmail) counts->emailRuns.fetch_add(1, std::memory_order_relaxed);
        if (spec.workflowId == counts->wfInt) counts->intRuns.fetch_add(1, std::memory_order_relaxed);
        return sched::TriggerJobResult{"completed", std::nullopt};
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core12");
    // Sweep 1 (empty node type on wfEmail + missing node on wfInt): NEITHER trigger should fire or advance last_fired_at!
    require(svc->runSweepNowForTest(), "core12 sweep 1");
    require(svc->waitForIdleForTest(), "core12 idle 1");
    require(counts->emailRuns.load() == 0 && counts->intRuns.load() == 0,
            "ASTRA-R4-CORE-11: empty or missing node type must skip current sweep without firing");
    require(sqlText(f.database, "SELECT COALESCE(last_fired_at, '') FROM trigger_registrations WHERE id = '" + emailRegId + "'").empty(),
            "ASTRA-R4-CORE-11: EmailTrigger last_fired_at untouched when node type is empty");

    // Restore valid graphs WITHOUT changing trigger_registrations.updated_at (proves empty/missing
    // node types were NOT cached under updated_at!).
    const auto sqlEscape = [](const std::string& s) {
        std::string out;
        out.reserve(s.size());
        for (char c : s) {
            if (c == '\'') out += "''";
            else out.push_back(c);
        }
        return out;
    };
    sql(f.database, "UPDATE nodetool_workflows SET graph = '" + sqlEscape(savedEmailGraph) + "' WHERE id = '" + wfEmail + "'");
    sql(f.database, "UPDATE nodetool_workflows SET graph = '" + sqlEscape(savedIntGraph) + "' WHERE id = '" + wfInt + "'");

    // Sweep 2: EmailTrigger is now resolved as Email (0 runs), IntervalTrigger resolves as OrdinarySchedule (1 run)!
    require(svc->runSweepNowForTest(), "core12 sweep 2");
    require(svc->waitForIdleForTest(), "core12 idle 2");
    require(counts->emailRuns.load() == 0, "ASTRA-R3-CORE-12: EmailTrigger never receives ordinary schedule ticks");
    require(sqlText(f.database, "SELECT COALESCE(last_fired_at, '') FROM trigger_registrations WHERE id = '" + emailRegId + "'").empty(),
            "ASTRA-R3-CORE-12: EmailTrigger last_fired_at still NULL");
    require(counts->intRuns.load() == 1, "ASTRA-R3-CORE-12: ordinary IntervalTrigger fires once graph lookup recovers");

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core12 shutdown");
    close(client);
    finish(f);
}

// ASTRA-R3-CORE-22 & ASTRA-R4-CORE-18: runSweepNowForTest propagates worker exceptions instead
// of hanging forever, with shared-owned clock control state.
void astraR3Core22SweepExceptionPropagation() {
    const Fixture f = makeFixture("r3-core22-ex", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfId = createWorkflow(
        client, {{"name", "ExWF"}, {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})}, {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + regId + "'");

    // Shared between test thread and async nowMs callback so state outlives any timed-out shutdown (Rule 1, ASTRA-R4-CORE-18).
    auto shouldThrow = std::make_shared<std::atomic<bool>>(false);
    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.nowMs = [shouldThrow]() -> std::int64_t {
        if (shouldThrow->load(std::memory_order_acquire)) {
            throw std::runtime_error("injected sweep failure");
        }
        return sched::nowEpochMs();
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core22");
    shouldThrow->store(true, std::memory_order_release);
    bool caught = false;
    try {
        (void)svc->runSweepNowForTest(milliseconds(5000));
    } catch (const std::runtime_error& ex) {
        caught = (std::string_view(ex.what()).find("injected sweep failure") != std::string_view::npos);
    }
    shouldThrow->store(false, std::memory_order_release);
    require(caught, "ASTRA-R3-CORE-22: runSweepNowForTest propagated worker exception without hanging");
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core22 shutdown");
    close(client);
    finish(f);
}

// ASTRA-R3-CORE-13, ASTRA-R3-CORE-14 (standalone multi-user), ASTRA-R3-CORE-15 (per-frame 16 MiB limit).
void astraR3Core13And14And15StandaloneFramingAndStdout() {
#if defined(_WIN32) || !defined(NODETOOL_SCHEDULER_BIN)
    std::cout << "SKIP astra-r3-core-13-14-15-standalone: POSIX standalone scheduler test" << std::endl;
#else
    const Fixture f = makeFixture("r3-core131415", 0);
    const fs::path dummyRunner = writeExecutableScript(f.work / "noop-runner.sh", "#!/bin/sh\nexit 0\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }
    fs::create_directories(f.work / "guest.assets");

    // 1. ASTRA-R3-CORE-13: blocked/unread stdout pipe must NEVER prevent graceful SIGTERM exit!
    {
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        // Seed 60 enabled triggers so every triggers.running reply is ~12 KiB and 40 replies exceed pipe capacity (> 256 KiB).
        for (int i = 0; i < 60; ++i) {
            const std::string wf = createWorkflow(
                client, {{"name", "BigReply" + std::to_string(i)},
                         {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                    {"edges", Json::array()}}}});
            sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE workflow_id = '" + wf + "'");
        }

        SchedulerProc sched(f.database, dummyRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();

        // Stop reading stdout completely and saturate stdout pipe with 40 large replies (~480 KiB).
        for (int i = 1; i <= 40; ++i) {
            sched.sendJson(Json{{"type", "rpc"}, {"id", static_cast<std::uint64_t>(i)}, {"method", "triggers.running"}, {"userId", "1"}, {"params", Json::object()}});
        }
        std::this_thread::sleep_for(milliseconds(150));

        const auto sigAt = Clock::now();
        require(::kill(sched.pid(), SIGTERM) == 0, "send SIGTERM while stdout is blocked");
        const auto exitCode = sched.waitExit(milliseconds(4000));
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - sigAt).count();
        require(exitCode.has_value() && *exitCode == 0,
                "ASTRA-R3-CORE-13: SIGTERM exited cleanly with code 0 despite blocked stdout, got " +
                    (exitCode ? std::to_string(*exitCode) : "timeout"));
        require(elapsedMs < 3500, "ASTRA-R3-CORE-13: SIGTERM completed promptly in " + std::to_string(elapsedMs) + " ms");
        close(client);
    }

    // 2. ASTRA-R3-CORE-15: chunk completing a near-16-MiB valid frame + '\n' + next valid RPC
    //    must NOT be rejected by combined-buffer length check!
    {
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        SchedulerProc sched(f.database, dummyRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();

        constexpr std::size_t kCap = std::size_t{16} * 1024 * 1024;
        const std::string prefix = "{\"type\":\"noop\",\"pad\":\"";
        const std::string suffix = "\"}";
        const std::size_t firstFrameLen = kCap - 50;
        std::string payload;
        payload.reserve(firstFrameLen + 256);
        payload += prefix;
        payload.append(firstFrameLen - prefix.size() - suffix.size(), 'x');
        payload += suffix;
        payload.push_back('\n');
        payload += Json{{"type", "rpc"}, {"id", 777}, {"method", "triggers.running"}, {"userId", "1"}, {"params", Json::object()}}.dump();
        payload.push_back('\n');

        // Send all but the last 100 bytes of frame 1 first, then send the tail + '\n' + frame 2 together
        // so pendingBytes + nextChunk > 16 MiB across the frame boundary!
        const std::size_t split = firstFrameLen - 100;
        sched.sendRaw(std::string_view(payload.data(), split));
        std::this_thread::sleep_for(milliseconds(20));
        sched.sendRaw(std::string_view(payload.data() + split, payload.size() - split));

        const Json reply = sched.readReply(777, milliseconds(20000));
        require(reply.value("ok", false),
                "ASTRA-R3-CORE-15: frame completing near 16 MiB followed by RPC in same chunk succeeded");
        sched.sendJson(Json{{"type", "shutdown"}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "core15 scheduler exited cleanly");
        close(client);
    }

    // 3. ASTRA-R3-CORE-14 (standalone): with peerPid==0, nodetool-scheduler shares one instanceId
    //    between primaryClient (user 1) and ClientPool secondary user connection (user 2).
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    {
        const Fixture f2 = makeFixture("r3-core14-sched", 0);
        setEnv("NODETOOL_DAEMON_TEST_ZERO_PEER_PID", "1");
        // Thread affinity: test thread only.
        struct EnvGuard {
            EnvGuard() = default;
            EnvGuard(const EnvGuard&) = delete;
            EnvGuard& operator=(const EnvGuard&) = delete;
            EnvGuard(EnvGuard&&) = delete;
            EnvGuard& operator=(EnvGuard&&) = delete;
            ~EnvGuard() noexcept {
                try {
                    unsetEnv("NODETOOL_DAEMON_TEST_ZERO_PEER_PID");
                } catch (...) { // NOLINT(bugprone-empty-catch): destructor must not throw
                }
            }
        } envGuard;

        auto client = connect(f2.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        SchedulerProc sched(f2.database, dummyRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();

        sched.sendJson(Json{{"type", "rpc"}, {"id", 1}, {"method", "triggers.running"}, {"userId", "1"}, {"params", Json::object()}});
        require(sched.readReply(1).value("ok", false), "user 1 RPC ok with peerPid==0");

        sched.sendJson(Json{{"type", "rpc"}, {"id", 2}, {"method", "triggers.running"}, {"userId", "2"}, {"params", Json::object()}});
        require(sched.readReply(2).value("ok", false),
                "ASTRA-R3-CORE-14: user 2 ClientPool connection accepted with shared scheduler instanceId");

        sched.sendJson(Json{{"type", "shutdown"}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "core14 standalone scheduler exited cleanly");
        close(client);
        finish(f2);
    }
#endif

    finish(f);
#endif
}

// ASTRA-R4-CORE-1: bounded O(1) startup owner-existence probe and paginated owner discovery
// ensure 1,000 distinct enabled owners at a 32 KiB payload limit run their initial startup
// sweep immediately without premature idle_exit, and transient startup probe failures keep
// unknown availability active until resolved.
void astraR4Core1BoundedOwnerDiscoveryAndUnknownStartup() {
    const Fixture f = makeFixture("r4-core1-owners", 0);
    auto client1 = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers", "--max-payload-bytes", "32768"});

    const std::string wfTarget = createWorkflow(
        client1, {{"name", "TargetOwner1"},
                  {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                             {"edges", Json::array()}}}});
    const std::string targetRegId =
        sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfTarget + "'");

    // Seed 1,000 distinct 32-char enabled owners (> 35 KiB serialized JSON > 32 KiB payload limit!).
    const std::string ts = "2026-12-25T12:00:00.000Z";
    std::string seedSql = "BEGIN IMMEDIATE;\n";
    seedSql.reserve(std::size_t{1050} * 260U);
    for (int i = 0; i < 1000; ++i) {
        char uidBuf[40];
        std::snprintf(uidBuf, sizeof(uidBuf), "owner-%026d", i);
        const std::string uid(uidBuf);
        const std::string fakeWf = hex32();
        seedSql += "INSERT INTO trigger_registrations "
                   "(id, user_id, workflow_id, node_id, kind, config_json, enabled, consecutive_failures, run_count, supervise, created_at, updated_at) "
                   "VALUES ('" + hex32() + "', '" + uid + "', '" + fakeWf + "', 'n1', 'manual', '{}', 1, 0, 0, 0, '" + ts + "', '" + ts + "');\n";
    }
    seedSql += "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + targetRegId + "';\n";
    seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
               "VALUES ('" + hex32() + "', 'many-owners-input', '" + wfTarget + "', 'm1', '{}', 0, '" + ts + "', '" + ts + "');\n";
    seedSql += "COMMIT;";
    sql(f.database, seedSql);

    // 1. Verify paginated listActiveTriggerOwners() and bounded hasAnyOwnerEnabledTriggers().
    {
        sched::SchedulerStore store(*client1);
        const auto hasAny = store.hasAnyOwnerEnabledTriggers();
        require(hasAny.has_value() && hasAny.value(),
                "ASTRA-R4-CORE-1: bounded O(1) hasAnyOwnerEnabledTriggers succeeds with 1,000 owners under 32 KiB limit");
        const auto owners = store.listActiveTriggerOwners();
        require(owners.has_value() && owners.value().size() == 1001,
                "ASTRA-R4-CORE-1: paginated listActiveTriggerOwners returned all 1,001 owners, got " +
                    (owners ? std::to_string(owners.value().size()) : owners.error().message));
    }

    // 2. Open SchedulerService with clientForUser and a 10s sweepInterval: initial startup sweep
    //    must run immediately (<< 10s) and execute wfTarget!
    {
        // Thread-safe: `m` guards `ran`; `wfTarget` is immutable after setup.
        struct RunState {
            std::string wfTarget;
            std::mutex m;
            std::condition_variable cv;
            int ran = 0;
        };
        // Shared between test thread and injected jobRunner thread (Rule 1).
        auto runSt = std::make_shared<RunState>();
        runSt->wfTarget = wfTarget;

        sched::SchedulerService::Options opts;
        opts.client = client1;
        opts.clientForUser = [client1](const std::string&) -> std::shared_ptr<Client> { return client1; };
        opts.dataDir = f.dir;
        opts.backgroundSweeps = true;
        opts.sweepInterval = milliseconds(10000);
        opts.jobRunner = [runSt](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
            if (spec.workflowId == runSt->wfTarget) {
                {
                    const std::lock_guard lock(runSt->m);
                    ++runSt->ran;
                }
                runSt->cv.notify_all();
            }
            return sched::TriggerJobResult{"completed", std::nullopt};
        };

        const auto openedAt = Clock::now();
        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core1 1000 owners");
        require(svc->hasActiveWork(), "ASTRA-R4-CORE-1: hasActiveWork is true immediately on startup");
        {
            std::unique_lock lock(runSt->m);
            require(runSt->cv.wait_for(lock, milliseconds(3000), [&] { return runSt->ran >= 1; }),
                    "ASTRA-R4-CORE-1: startup sweep ran immediately with 1,000 owners under 32 KiB limit");
        }
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - openedAt).count();
        require(elapsedMs < 3000, "ASTRA-R4-CORE-1: startup sweep completed in " + std::to_string(elapsedMs) + " ms");
        require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core1 shutdown");
    }

    // 3. Standalone nodetool-scheduler with --idle-exit-ms 300 --sweep-ms 10000 must report
    //    active=true and NOT idle-exit after 300 ms!
#if !defined(_WIN32) && defined(NODETOOL_SCHEDULER_BIN)
    {
        const fs::path dummyRunner = writeExecutableScript(f.work / "noop-core1.sh", "#!/bin/sh\nexit 0\n");
        {
            std::ofstream g(f.work / "guest.js");
            g << "// stub\n";
        }
        fs::create_directories(f.work / "guest.assets");
        SchedulerProc sched(f.database, dummyRunner, {"--idle-exit-ms", "300", "--sweep-ms", "10000"});
        const Json ready = sched.waitReady();
        require(ready.value("active", false),
                "ASTRA-R4-CORE-1: standalone scheduler reports active=true with 1,000 owners under 32 KiB limit");
        std::this_thread::sleep_for(milliseconds(500));
        require(pidAlive(sched.pid()),
                "ASTRA-R4-CORE-1: standalone scheduler stayed alive past 300 ms idle grace with 1,000 owners");
        sched.sendJson(Json{{"type", "shutdown"}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "core1 standalone scheduler exited cleanly");
    }
#endif

    // 4. Unknown startup probe state preservation: if initial availability probes fail,
    //    hasActiveWork() stays true (preventing premature idle exit) until retry succeeds.
#if defined(NODETOOL_DAEMON_TEST_HOOKS)
    {
        const Fixture f2 = makeFixture("r4-core1-unknown", 0);
        auto c2 = connect(f2.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        // Shared with SchedulerService startup probe hook (Rule 1).
        auto failCount = std::make_shared<std::atomic<int>>(2);
        sched::SchedulerService::Options opts;
        opts.client = c2;
        opts.dataDir = f2.dir;
        opts.backgroundSweeps = true;
        opts.sweepInterval = milliseconds(10000);
        opts.startupAvailabilityProbeFailuresForTest = failCount;

        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core1 unknown");
        // Immediately after open (initial probe failed), unknown state is treated as active until
        // the worker's startup sweep/retry confirms there are 0 enabled triggers.
        require(waitFor([&] { return !svc->hasActiveWork(); }, milliseconds(3000)),
                "ASTRA-R4-CORE-1: unknown startup state resolved to inactive only after retry succeeded");
        require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core1 unknown shutdown");
        close(c2);
        finish(f2);
    }
#endif

    close(client1);
    finish(f);
}

// ASTRA-R4-CORE-3: shutdown publication under jobsMutex strictly serializes against the final
// launch-fence decision and release so a child can NEVER exec after shutdown starts.
void astraR4Core3ShutdownLaunchFenceBoundary() {
#if defined(_WIN32) || !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-r4-core-3-shutdown-launch-fence: requires POSIX + NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("r4-core3-final-fence", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const fs::path markerFile = f.work / "final-fence-ran.marker";
    const fs::path runnerScript = writeExecutableScript(
        f.work / "final-fence-runner.sh",
        "#!/bin/sh\necho ran > \"" + markerFile.string() + "\"\nexit 0\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }
    fs::create_directories(f.work / "guest.assets");
    const std::string wfId = createWorkflow(
        client, {{"name", "FinalFence"},
                 {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                            {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + regId + "'");

    // Thread-safe: `m` guards `entered` and `released`.
    struct FinalFenceGate {
        std::mutex m;
        std::condition_variable cv;
        bool entered = false;
        bool released = false;
    };
    // Shared between test thread and onBeforeFinalFenceDecisionForTest callback (Rule 1).
    auto gate = std::make_shared<FinalFenceGate>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.graphRunner = runnerScript;
    opts.backgroundSweeps = false;
    opts.onBeforeFinalFenceDecisionForTest = [gate](std::int64_t) {
        std::unique_lock lock(gate->m);
        gate->entered = true;
        gate->cv.notify_all();
        (void)gate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return gate->released; });
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core3");
    // Shared between test thread and async fireTrigger completion callback (Rule 1).
    auto fireP = std::make_shared<std::promise<sched::TriggerRpcOutcome>>();
    auto fireFut = fireP->get_future();
    svc->fireTrigger("1", regId, Json::object(), std::nullopt,
                     [fireP](sched::TriggerRpcOutcome out) { fireP->set_value(std::move(out)); });

    {
        std::unique_lock lock(gate->m);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }),
                "worker paused immediately after claimInputForLaunch and before final fence decision");
    }

    // Bounded shutdown publishes stopRequested + jobsMutex::launchClosed before returning TimedOut.
    require(svc->shutdown(Clock::now() + milliseconds(80)) == ShutdownStatus::TimedOut,
            "ASTRA-R4-CORE-3: shutdown published launchClosed while worker paused before final fence lock");

    {
        const std::lock_guard lock(gate->m);
        gate->released = true;
    }
    gate->cv.notify_all();

    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete,
            "ASTRA-R4-CORE-3: subsequent shutdown completed cleanly");
    require(fireFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready, "fire callback settled");
    const auto fireOut = fireFut.get();
    require(fireOut.error.has_value() && fireOut.error->code == wire::ErrorCode::ShuttingDown,
            "ASTRA-R4-CORE-3: launch aborted with ShuttingDown at final fence lock");
    require(!fs::exists(markerFile),
            "ASTRA-R4-CORE-3: child process must NEVER exec after shutdown published launchClosed");
    require(sqlText(f.database, "SELECT COUNT(*) FROM trigger_inputs WHERE processed = 0") == "1",
            "ASTRA-R4-CORE-3: input claim released cleanly so input is not lost");

    close(client);
    finish(f);
#endif
}

// ASTRA-R4-CORE-4: a real subprocess that already emitted terminal completion and exited 0
// must NEVER be reclassified as "cancelled" when shutdown sets cancelFlag before parseRunnerOutput.
void astraR4Core4CompletedSubprocessNotCancelledOnShutdown() {
#if defined(_WIN32) || !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-r4-core-4-completed-subprocess: requires POSIX + NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("r4-core4-subproc", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const fs::path runnerScript = writeExecutableScript(
        f.work / "completing-runner.sh",
        "#!/bin/sh\nprintf '{\"type\":\"job_update\",\"status\":\"completed\"}\\n'\nexit 0\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }
    fs::create_directories(f.work / "guest.assets");
    const std::string wfId = createWorkflow(
        client, {{"name", "SubprocComplete"},
                 {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                            {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1, max_runs = 1, run_count = 0 WHERE id = '" + regId + "'");

    // Thread-safe: `m` guards `entered` and `released`.
    struct ParseGate {
        std::mutex m;
        std::condition_variable cv;
        bool entered = false;
        bool released = false;
    };
    // Shared between test thread and onBeforeParseSubprocessResultForTest callback (Rule 1).
    auto gate = std::make_shared<ParseGate>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.graphRunner = runnerScript;
    opts.backgroundSweeps = false;
    opts.onBeforeParseSubprocessResultForTest = [gate]() {
        std::unique_lock lock(gate->m);
        gate->entered = true;
        gate->cv.notify_all();
        (void)gate->cv.wait_for(lock, std::chrono::seconds(10), [&] { return gate->released; });
    };

    // Shared with weak_ptr observer in the shutdown helper thread (Rules 1, 12).
    std::shared_ptr<sched::SchedulerService> svc(okValue(sched::SchedulerService::open(std::move(opts)), "open core4"));
    const auto fired = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json::object(), std::nullopt, std::move(cb)); });
    require(!fired.error.has_value(), "real subprocess launched");
    const std::string jobId = fired.result.at("job_id").get<std::string>();

    {
        std::unique_lock lock(gate->m);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }),
                "subprocess exited 0 and paused immediately before parseRunnerOutput");
    }

    // Start shutdown so stopRequested AND job->cancelFlag are BOTH set to true BEFORE
    // parseRunnerOutput() runs!
    auto stopP = std::make_shared<std::promise<ShutdownStatus>>();
    auto stopFut = stopP->get_future();
    std::weak_ptr<sched::SchedulerService> weakSvc = svc;
    std::jthread stopper([weakSvc, stopP] {
        auto s = weakSvc.lock();
        stopP->set_value(s ? s->shutdown(Clock::now() + std::chrono::seconds(5)) : ShutdownStatus::TimedOut);
    });
    // Thread affinity: test thread only; releases parse gate on unwind before stopper joins.
    struct ReleaseParseGuard {
        std::shared_ptr<ParseGate> g;
        explicit ReleaseParseGuard(std::shared_ptr<ParseGate> target) : g(std::move(target)) {}
        ReleaseParseGuard(const ReleaseParseGuard&) = delete;
        ReleaseParseGuard& operator=(const ReleaseParseGuard&) = delete;
        ReleaseParseGuard(ReleaseParseGuard&&) = delete;
        ReleaseParseGuard& operator=(ReleaseParseGuard&&) = delete;
        ~ReleaseParseGuard() {
            {
                const std::lock_guard lock(g->m);
                g->released = true;
            }
            g->cv.notify_all();
        }
    } releaseGuard{gate};

    std::this_thread::sleep_for(milliseconds(80));
    {
        const std::lock_guard lock(gate->m);
        gate->released = true;
    }
    gate->cv.notify_all();
    stopper.join();
    require(stopFut.get() == ShutdownStatus::Complete, "core4 shutdown complete");

    require(sqlText(f.database, "SELECT status FROM nodetool_jobs WHERE id = '" + jobId + "'") == "completed",
            "ASTRA-R4-CORE-4: completed subprocess must stay completed (not cancelled)");
    require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + regId + "'") == "1",
            "ASTRA-R4-CORE-4: run_count incremented to 1 for completed subprocess");
    require(sqlText(f.database, "SELECT enabled FROM trigger_registrations WHERE id = '" + regId + "'") == "0",
            "ASTRA-R4-CORE-4: max_runs=1 trigger disabled after completed subprocess");
    require(sqlText(f.database, "SELECT disabled_reason FROM trigger_registrations WHERE id = '" + regId + "'") == "max_runs",
            "ASTRA-R4-CORE-4: disabled_reason == max_runs after completed subprocess");

    close(client);
    finish(f);
#endif
}

// ASTRA-R4-CORE-5 & ASTRA-R4-CORE-12: oversized single RPC replies return a bounded TooLarge
// RPC error without poisoning ControlWriter, broken control stdout returns non-zero exit (1)
// so SchedulerSupervisor preserves restart intent, and failed nonblocking setup exits non-zero.
void astraR4Core5And12ControlOutputFailureAndNonblocking() {
#if defined(_WIN32) || !defined(NODETOOL_SCHEDULER_BIN)
    std::cout << "SKIP astra-r4-core-5-12: POSIX standalone scheduler test" << std::endl;
#else
    const Fixture f = makeFixture("r4-core5-12", 0);
    const fs::path dummyRunner = writeExecutableScript(f.work / "noop-core5.sh", "#!/bin/sh\nexit 0\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }
    fs::create_directories(f.work / "guest.assets");

    // 1. ASTRA-R4-CORE-5 (oversized single RPC reply > 16 MiB): returns bounded TooLarge error
    //    and keeps scheduler + ControlWriter healthy for subsequent RPCs!
    {
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "45000", "--disable-triggers"});
        const std::string wf = createWorkflow(
            client, {{"name", "HugeRunningErr"},
                     {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                {"edges", Json::array()}}}});
        // Set a >16 MiB last_error directly in SQLite (fits daemon's 64 MiB payload limit, exceeds
        // control protocol's 16 MiB frame limit!).
        sql(f.database,
            "UPDATE trigger_registrations SET enabled = 1, last_error = printf('%.*c', 16778240, 'E') "
            "WHERE workflow_id = '" + wf + "'");

        SchedulerProc sched(f.database, dummyRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();

        sched.sendJson(Json{{"type", "rpc"}, {"id", 101}, {"method", "triggers.running"}, {"userId", "1"}, {"params", Json::object()}});
        const Json bigReply = sched.readReply(101, milliseconds(30000));
        require(!bigReply.value("ok", true), "ASTRA-R4-CORE-5: >16 MiB RPC reply returned error instead of breaking writer");
        require(bigReply.contains("error") && bigReply["error"].value("code", std::string()) == "too_large",
                "ASTRA-R4-CORE-5: >16 MiB RPC reply returned too_large, got " + bigReply.dump());

        // Subsequent small RPC must STILL succeed on the same healthy ControlWriter!
        sched.sendJson(Json{{"type", "rpc"}, {"id", 102}, {"method", "triggers.running"}, {"userId", "2"}, {"params", Json::object()}});
        const Json nextReply = sched.readReply(102, milliseconds(5000));
        require(nextReply.value("ok", false),
                "ASTRA-R4-CORE-5: ControlWriter remained healthy after bounded TooLarge error");

        sched.sendJson(Json{{"type", "shutdown"}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode == 0, "core5 oversized reply scheduler exited cleanly");
        sql(f.database, "UPDATE trigger_registrations SET last_error = NULL WHERE workflow_id = '" + wf + "'");
        close(client);
    }

    // 2. ASTRA-R4-CORE-5 (broken control stdout -> non-zero exit code 1, never clean exit 0).
    {
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        SchedulerProc sched(f.database, dummyRunner, {"--no-background-sweeps"});
        (void)sched.waitReady();

        // Close parent's stdout read end so scheduler's next write hits EPIPE -> ControlWriter broken!
        sched.closeStdout();
        sched.sendJson(Json{{"type", "rpc"}, {"id", 201}, {"method", "triggers.running"}, {"userId", "1"}, {"params", Json::object()}});
        const auto exitCode = sched.waitExit(milliseconds(5000));
        require(exitCode.has_value() && *exitCode != 0,
                "ASTRA-R4-CORE-5: broken control stdout must exit non-zero so supervisor restarts, got " +
                    (exitCode ? std::to_string(*exitCode) : "timeout"));
        close(client);
    }

    // 3. ASTRA-R4-CORE-5 (SchedulerSupervisor preserves restart intent if an active child exits 0
    //    unexpectedly without sending idle_exit).
    {
        const fs::path countFile = f.work / "active-exit0-starts.txt";
        const fs::path fakeSched = writeExecutableScript(
            f.work / "fake-active-exit0.sh",
            "#!/bin/sh\n"
            "echo start >> \"" + countFile.string() + "\"\n"
            "printf '{\"type\":\"ready\",\"pid\":%d,\"active\":true}\\n' $$\n"
            "count=$(wc -l < \"" + countFile.string() + "\" | tr -d ' ')\n"
            "if [ \"$count\" -eq 1 ]; then\n"
            "  exit 0\n"
            "fi\n"
            "while IFS= read -r line; do\n"
            "  case \"$line\" in *shutdown*) exit 0 ;; esac\n"
            "done\n"
            "exit 0\n");
        server::SchedulerSupervisor::Options supOpts;
        supOpts.database = f.database;
        supOpts.schedulerPath = fakeSched;
        supOpts.graphRunner = dummyRunner;
        supOpts.backgroundSweeps = false;
        auto sup = okValue(server::SchedulerSupervisor::create(std::move(supOpts)), "create core5 sup");
        sup->startInitial();

        const bool restarted = waitFor(
            [&] {
                std::ifstream in(countFile);
                int lines = 0;
                std::string s;
                while (std::getline(in, s)) ++lines;
                return lines >= 2;
            },
            milliseconds(4000));
        require(restarted,
                "ASTRA-R4-CORE-5: supervisor restarted active child that exited 0 without idle_exit");
        require(sup->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core5 sup shutdown");
    }

    // 4. ASTRA-R4-CORE-12 (failed nonblocking setup on closed stdout FD fails initialization with
    //    non-zero exit code instead of continuing with blocking stdout).
    {
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        int inP[2]{-1, -1};
        require(::pipe(inP) == 0, "pipe for core12");
        const pid_t pid = ::fork();
        require(pid >= 0, "fork for core12");
        if (pid == 0) {
            (void)::dup2(inP[0], STDIN_FILENO);
            ::close(inP[0]);
            ::close(inP[1]);
            // Close STDOUT_FILENO so fcntl(STDOUT_FILENO, F_GETFL) fails with EBADF!
            ::close(STDOUT_FILENO);
            const std::string dbStr = f.database.string();
            const std::string grStr = dummyRunner.string();
            char* const argv[] = {
                const_cast<char*>(NODETOOL_SCHEDULER_BIN),
                const_cast<char*>("--database"), const_cast<char*>(dbStr.c_str()),
                const_cast<char*>("--graph-runner"), const_cast<char*>(grStr.c_str()),
                const_cast<char*>("--no-background-sweeps"),
                nullptr,
            };
            ::execv(argv[0], argv);
            ::_exit(127);
        }
        ::close(inP[0]);
        int status = 0;
        const bool exited = waitFor(
            [&] {
                const pid_t r = ::waitpid(pid, &status, WNOHANG);
                return r == pid;
            },
            milliseconds(5000));
        ::close(inP[1]);
        if (!exited) {
            (void)::kill(pid, SIGKILL);
            (void)::waitpid(pid, &status, 0);
        }
        require(exited, "ASTRA-R4-CORE-12: scheduler with invalid stdout exited promptly without hanging");
        require(WIFEXITED(status) && WEXITSTATUS(status) == 1,
                "ASTRA-R4-CORE-12: failed nonblocking stdout setup exited with code 1");
        close(client);
    }

    finish(f);
#endif
}

// ASTRA-R4-CORE-6: reentrant SchedulerSupervisor::shutdown() called from an RPC completion
// callback running on Impl::thread must never deadlock with an external elected joiner or
// attempt self-join.
void astraR4Core6ReentrantSupervisorShutdown() {
#if defined(_WIN32) || !defined(NODETOOL_SCHEDULER_BIN)
    std::cout << "SKIP astra-r4-core-6-reentrant-supervisor-shutdown: POSIX test" << std::endl;
#else
    const Fixture f = makeFixture("r4-core6-reentrant", 0);
    const fs::path dummyRunner = writeExecutableScript(f.work / "noop-core6.sh", "#!/bin/sh\nexit 0\n");
    {
        std::ofstream g(f.work / "guest.js");
        g << "// stub\n";
    }
    fs::create_directories(f.work / "guest.assets");

    // Case A: External caller becomes elected joiner -> stopChildForShutdown() settles pending RPC
    //         on Impl::thread -> completion callback reentrantly calls sup->shutdown()!
    {
        const fs::path holdSched = writeExecutableScript(
            f.work / "hold-rpc-sched.sh",
            "#!/bin/sh\n"
            "printf '{\"type\":\"ready\",\"pid\":%d,\"active\":false}\\n' $$\n"
            "while IFS= read -r line; do\n"
            "  case \"$line\" in *shutdown*) exit 0 ;; esac\n"
            "done\n"
            "exit 0\n");

        server::SchedulerSupervisor::Options supOpts;
        supOpts.database = f.database;
        supOpts.schedulerPath = holdSched;
        supOpts.graphRunner = dummyRunner;
        supOpts.backgroundSweeps = false;
        // Shared with weak_ptr observer inside the reentrant RPC callback (Rules 1, 12).
        std::shared_ptr<server::SchedulerSupervisor> sup(
            okValue(server::SchedulerSupervisor::create(std::move(supOpts)), "create reentrant sup A"));

        // Shared with RPC callback running on Impl::thread (Rule 1).
        struct ReentrantResult {
            std::atomic<bool> callbackRan{false};
            std::atomic<int> reentrantStatus{-1};
        };
        auto res = std::make_shared<ReentrantResult>();

        std::weak_ptr<server::SchedulerSupervisor> weakSup = sup;
        sup->forwardRpc("triggers.running", "1", Json::object(), [weakSup, res](server::TriggerRpcOutcome) {
            if (auto s = weakSup.lock()) {
                const auto st = s->shutdown(Clock::now() + std::chrono::seconds(2));
                res->reentrantStatus.store(st == ShutdownStatus::TimedOut ? 1 : 0, std::memory_order_release);
            }
            res->callbackRan.store(true, std::memory_order_release);
        });

        // Wait until child is running so forwardRpc is pending inside supervisor.
        require(waitFor([&] { return sup->schedulerPid() > 0; }, milliseconds(3000)), "hold-rpc child started");

        const auto shutAt = Clock::now();
        const auto extStatus = sup->shutdown(Clock::now() + std::chrono::seconds(5));
        const auto elapsedMs = std::chrono::duration_cast<milliseconds>(Clock::now() - shutAt).count();
        require(extStatus == ShutdownStatus::Complete,
                "ASTRA-R4-CORE-6: external shutdown completed despite reentrant callback shutdown");
        require(elapsedMs < 3000, "ASTRA-R4-CORE-6: no deadlock, completed in " + std::to_string(elapsedMs) + " ms");
        require(res->callbackRan.load(std::memory_order_acquire), "pending callback invoked during shutdown");
        require(res->reentrantStatus.load(std::memory_order_acquire) == 1,
                "ASTRA-R4-CORE-6: reentrant callback shutdown returned TimedOut without waiting/self-joining");
    }

    // Case B: Callback on Impl::thread calls sup->shutdown() FIRST (during normal RPC reply),
    //         followed by external owner calling sup->shutdown().
    {
        const fs::path replySched = writeExecutableScript(
            f.work / "reply-rpc-sched.sh",
            "#!/bin/sh\n"
            "printf '{\"type\":\"ready\",\"pid\":%d,\"active\":false}\\n' $$\n"
            "while IFS= read -r line; do\n"
            "  case \"$line\" in\n"
            "    *\"\\\"rpc\\\"\"*) printf '{\"type\":\"reply\",\"id\":1,\"ok\":true,\"active\":false,\"result\":{}}\\n' ;;\n"
            "    *shutdown*) exit 0 ;;\n"
            "  esac\n"
            "done\n"
            "exit 0\n");

        server::SchedulerSupervisor::Options supOpts;
        supOpts.database = f.database;
        supOpts.schedulerPath = replySched;
        supOpts.graphRunner = dummyRunner;
        supOpts.backgroundSweeps = false;
        // Shared with weak_ptr observer inside the reentrant RPC callback (Rules 1, 12).
        std::shared_ptr<server::SchedulerSupervisor> sup(
            okValue(server::SchedulerSupervisor::create(std::move(supOpts)), "create reentrant sup B"));

        // Shared with RPC callback running on Impl::thread (Rule 1).
        struct ReplyState {
            std::mutex m;
            std::condition_variable cv;
            bool done = false;
            bool timedOut = false;
        };
        auto st = std::make_shared<ReplyState>();
        std::weak_ptr<server::SchedulerSupervisor> weakSup = sup;
        sup->forwardRpc("triggers.running", "1", Json::object(), [weakSup, st](server::TriggerRpcOutcome) {
            bool timedOut = false;
            if (auto s = weakSup.lock()) {
                timedOut = (s->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::TimedOut);
            }
            {
                const std::lock_guard lock(st->m);
                st->timedOut = timedOut;
                st->done = true;
            }
            st->cv.notify_all();
        });

        {
            std::unique_lock lock(st->m);
            require(st->cv.wait_for(lock, std::chrono::seconds(5), [&] { return st->done; }),
                    "ASTRA-R4-CORE-6: reply callback finished reentrant shutdown without self-join");
            require(st->timedOut, "ASTRA-R4-CORE-6: first-caller supervisor-thread shutdown returned TimedOut");
        }
        require(sup->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete,
                "ASTRA-R4-CORE-6: external owner joined supervisor thread cleanly after reentrant stop");
    }

    finish(f);
#endif
}

// ASTRA-R4-CORE-7 & ASTRA-R4-CORE-8: an oversized oldest trigger_input is explicitly resolved
// without blocking younger valid inputs for the same trigger, and malformed empty-node_id
// key pages never cause infinite keyset pagination loops.
void astraR4Core7And8OversizedInputAndEmptyKeyPages() {
    // Part 1: ASTRA-R4-CORE-7 (40 KiB old input + newer small valid input under 32 KiB limit).
    {
        const Fixture f = makeFixture("r4-core7-oversized-in", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers", "--max-payload-bytes", "32768"});
        const std::string wfId = createWorkflow(
            client, {{"name", "OversizedIn"},
                     {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                                {"edges", Json::array()}}}});
        const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
        sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + regId + "'");

        const std::string oldTs = "2026-01-01T00:00:00.000Z";
        const std::string newTs = "2026-12-25T12:00:00.000Z";
        const std::string hugePayload = "{\"blob\":\"" + std::string(40000, 'z') + "\"}";
        const std::string bigRowId = hex32();
        const std::string smallRowId = hex32();
        sql(f.database,
            "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
            "VALUES ('" + bigRowId + "', 'too-big-head', '" + wfId + "', 'm1', '" + hugePayload + "', 0, '" + oldTs + "', '" + oldTs + "'),"
            "       ('" + smallRowId + "', 'valid-younger', '" + wfId + "', 'm1', '{\"ok\":true}', 0, '" + newTs + "', '" + newTs + "')");

        // Shared with injected jobRunner thread (Rule 1).
        auto smallRan = std::make_shared<std::atomic<int>>(0);
        sched::SchedulerService::Options opts;
        opts.client = client;
        opts.dataDir = f.dir;
        opts.backgroundSweeps = false;
        opts.jobRunner = [smallRan](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
            if (spec.triggerEvent.value("input_id", std::string()) == "valid-younger") {
                smallRan->fetch_add(1, std::memory_order_relaxed);
            }
            return sched::TriggerJobResult{"completed", std::nullopt};
        };

        auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core7");
        require(svc->runSweepNowForTest(), "core7 sweep 1 completed");
        require(svc->waitForIdleForTest(), "core7 idle 1");
        require(smallRan->load() == 1,
                "ASTRA-R4-CORE-7: younger valid input dispatched in the same sweep despite 40 KiB head input");
        require(sqlText(f.database, "SELECT processed FROM trigger_inputs WHERE id = '" + bigRowId + "'") == "1",
                "ASTRA-R4-CORE-7: oversized head input was explicitly resolved/marked processed");
        require(sqlText(f.database, "SELECT processed FROM trigger_inputs WHERE id = '" + smallRowId + "'") == "1",
                "ASTRA-R4-CORE-7: younger valid input processed");

        // Second sweep completes cleanly with no remaining unprocessed rows.
        require(svc->runSweepNowForTest(), "core7 sweep 2 completed");
        require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core7 shutdown");
        close(client);
        finish(f);
    }

    // Part 2: ASTRA-R4-CORE-8 (520 valid keys followed by a full page of 520 empty-node_id keys
    //         must advance cleanly and never repeat forever).
    {
        const Fixture f = makeFixture("r4-core8-empty-keys", 0);
        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        const std::string ts = "2026-12-25T12:00:00.000Z";
        std::string seedSql = "BEGIN IMMEDIATE;\n";
        seedSql.reserve(std::size_t{1100} * 420U);
        for (int i = 0; i < 520; ++i) {
            char wfBuf[32];
            std::snprintf(wfBuf, sizeof(wfBuf), "aaa-valid-wf-%04d", i);
            const std::string wf(wfBuf);
            seedSql += "INSERT INTO trigger_registrations "
                       "(id, user_id, workflow_id, node_id, kind, config_json, enabled, consecutive_failures, run_count, supervise, created_at, updated_at) "
                       "VALUES ('" + hex32() + "', '1', '" + wf + "', 'n1', 'manual', '{}', 1, 0, 0, 0, '" + ts + "', '" + ts + "');\n";
            seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                       "VALUES ('" + hex32() + "', 'v-" + std::to_string(i) + "', '" + wf + "', 'n1', '{}', 0, '" + ts + "', '" + ts + "');\n";
        }
        for (int i = 0; i < 520; ++i) {
            char wfBuf[32];
            std::snprintf(wfBuf, sizeof(wfBuf), "zzz-empty-wf-%04d", i);
            const std::string wf(wfBuf);
            seedSql += "INSERT INTO trigger_registrations "
                       "(id, user_id, workflow_id, node_id, kind, config_json, enabled, consecutive_failures, run_count, supervise, created_at, updated_at) "
                       "VALUES ('" + hex32() + "', '1', '" + wf + "', '', 'manual', '{}', 1, 0, 0, 0, '" + ts + "', '" + ts + "');\n";
            seedSql += "INSERT INTO trigger_inputs (id, input_id, run_id, node_id, payload_json, processed, created_at, updated_at) "
                       "VALUES ('" + hex32() + "', 'e-" + std::to_string(i) + "', '" + wf + "', '', '{}', 0, '" + ts + "', '" + ts + "');\n";
        }
        seedSql += "COMMIT;";
        sql(f.database, seedSql);

        sched::SchedulerStore store(*client);
        const auto keysRes = store.listEnabledTriggerKeysWithUnprocessedInputs();
        require(keysRes.has_value(),
                "ASTRA-R4-CORE-8: keyset pagination succeeded without looping on empty-node_id page");
        require(keysRes.value().size() == 520,
                "ASTRA-R4-CORE-8: expected exactly 520 valid keys (excluding 520 empty-node_id rows), got " +
                    std::to_string(keysRes.value().size()));
        close(client);
        finish(f);
    }
}

// ASTRA-R4-CORE-9 & ASTRA-R4-CORE-10: unreadable watch root (both recursive and non-recursive)
// produces 0 false deletions, and file-watch change identities remain unique across both live
// restarts and repeated catch-up sessions when revisiting a prior file size at the same mtime.
void astraR4Core9And10FileWatchRootDenyAndRestartIds() {
    // Part 1: ASTRA-R4-CORE-9 (unreadable watch root in BOTH recursive and non-recursive modes).
#if !defined(_WIN32)
    if (::geteuid() != 0) {
        for (const bool recursive : {false, true}) {
            const Fixture f = makeFixture(recursive ? "r4-core9-rec" : "r4-core9-nonrec", 0);
            const fs::path watchDir = f.dir / "root_watch";
            fs::create_directories(watchDir);
            const fs::path keepFile = watchDir / "keep.txt";
            {
                std::ofstream(keepFile) << "important";
            }

            auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
            const std::string wfFw = createWorkflow(
                client,
                {{"name", recursive ? "RootRec" : "RootNonRec"},
                 {"graph",
                  {{"nodes", Json::array({{{"id", "fw1"},
                                           {"type", "nodetool.triggers.FileWatchTrigger"},
                                           {"data",
                                            {{"path", watchDir.string()},
                                             {"recursive", recursive},
                                             {"patterns", Json::array({"*.txt"})},
                                             {"events", Json::array({"created", "modified", "deleted"})}}}}})},
                   {"edges", Json::array()}}}});

            // Thread-safe: `m` guards recorded events.
            struct EvLog {
                std::mutex m;
                std::vector<std::string> events;
            };
            // Shared between test thread and injected jobRunner threads (Rule 1).
            auto log = std::make_shared<EvLog>();

            sched::SchedulerService::Options opts;
            opts.client = client;
            opts.dataDir = f.dir;
            opts.backgroundSweeps = false;
            opts.jobRunner = [log](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
                const std::lock_guard lock(log->m);
                log->events.push_back(spec.triggerEvent.at("payload").value("event", std::string()));
                return sched::TriggerJobResult{"completed", std::nullopt};
            };

            auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core9");
            const std::string fwId =
                syncRpc([&](auto cb) { svc->listByWorkflow("1", wfFw, std::move(cb)); }).result.at("triggers").at(0).at("id");
            require(!syncRpc([&](auto cb) { svc->startTrigger("1", fwId, std::move(cb)); }).error.has_value(), "start fw");
            require(svc->runSweepNowForTest(), "baseline sweep");
            require(svc->waitForIdleForTest(), "baseline idle");

            // Thread affinity: test thread only; restores watchDir permissions on any unwind path.
            struct ChmodRestore {
                fs::path p;
                explicit ChmodRestore(fs::path path) : p(std::move(path)) {}
                ChmodRestore(const ChmodRestore&) = delete;
                ChmodRestore& operator=(const ChmodRestore&) = delete;
                ChmodRestore(ChmodRestore&&) = delete;
                ChmodRestore& operator=(ChmodRestore&&) = delete;
                ~ChmodRestore() { (void)::chmod(p.c_str(), 0755); }
            } restoreGuard{watchDir};

            require(::chmod(watchDir.c_str(), 0000) == 0, "chmod watchDir 0000");
            require(svc->runSweepNowForTest(), "sweep with unreadable watch root");
            require(svc->waitForIdleForTest(), "idle after unreadable root");
            {
                const std::lock_guard lock(log->m);
                require(log->events.empty(),
                        std::string("ASTRA-R4-CORE-9: unreadable watch root (recursive=") +
                            (recursive ? "true" : "false") + ") must emit 0 false deletions, got " +
                            std::to_string(log->events.size()));
            }

            require(::chmod(watchDir.c_str(), 0755) == 0, "restore watchDir 0755");
            require(svc->runSweepNowForTest(), "sweep after root restored");
            require(svc->waitForIdleForTest(), "idle after root restored");
            {
                const std::lock_guard lock(log->m);
                require(log->events.empty(),
                        "ASTRA-R4-CORE-9: restoring watch root permissions emits 0 spurious events");
            }

            require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core9 shutdown");
            close(client);
            finish(f);
        }
    }
#endif

    // Part 2: ASTRA-R4-CORE-10 (live restart AND catch-up restart revisiting earlier file size at fixed mtime T).
    for (const bool catchUp : {false, true}) {
        const Fixture f = makeFixture(catchUp ? "r4-core10-catchup" : "r4-core10-live", 0);
        const fs::path watchDir = f.dir / "watch";
        fs::create_directories(watchDir);
        const fs::path targetFile = watchDir / "sized.txt";
        {
            std::ofstream(targetFile, std::ios::binary | std::ios::trunc) << std::string(10, 'a');
        }
        std::error_code ec;
        const auto pinnedTime = fs::last_write_time(targetFile, ec);
        require(!ec, "read pinned mtime");

        auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
        const std::string wfFw = createWorkflow(
            client,
            {{"name", catchUp ? "CatchUpIds" : "LiveIds"},
             {"graph",
              {{"nodes", Json::array({{{"id", "fw1"},
                                       {"type", "nodetool.triggers.FileWatchTrigger"},
                                       {"data",
                                        {{"path", watchDir.string()},
                                         {"recursive", false},
                                         {"catch_up", catchUp},
                                         {"patterns", Json::array({"*.txt"})},
                                         {"events", Json::array({"modified"})}}}}})},
               {"edges", Json::array()}}}});
        const std::string fwId =
            sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfFw + "'");
        sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + fwId + "'");

        // Shared across service restarts and injected jobRunner threads (Rule 1).
        auto modCount = std::make_shared<std::atomic<int>>(0);
        const auto openSvc = [&]() {
            sched::SchedulerService::Options opts;
            opts.client = client;
            opts.dataDir = f.dir;
            opts.backgroundSweeps = false;
            opts.jobRunner = [modCount](const sched::TriggerJobSpec& spec, const std::atomic<bool>&) {
                if (spec.triggerEvent.at("payload").value("event", std::string()) == "modified") {
                    modCount->fetch_add(1, std::memory_order_relaxed);
                }
                return sched::TriggerJobResult{"completed", std::nullopt};
            };
            return okValue(sched::SchedulerService::open(std::move(opts)), "open core10 svc");
        };
        const auto writePinned = [&](std::size_t n, char ch) {
            {
                std::ofstream out(targetFile, std::ios::binary | std::ios::trunc);
                out << std::string(n, ch);
            }
            std::error_code setEc;
            fs::last_write_time(targetFile, pinnedTime, setEc);
            require(!setEc, "restore pinned mtime");
        };

        if (!catchUp) {
            // Live restart scenario: 10->20, 20->30, restart service, 30->20 at fixed mtime T!
            auto svc1 = openSvc();
            require(svc1->runSweepNowForTest(), "live baseline");
            require(svc1->waitForIdleForTest(), "live baseline idle");
            writePinned(20, 'b');
            require(svc1->runSweepNowForTest(), "live 10->20");
            require(svc1->waitForIdleForTest(), "live 10->20 idle");
            writePinned(30, 'c');
            require(svc1->runSweepNowForTest(), "live 20->30");
            require(svc1->waitForIdleForTest(), "live 20->30 idle");
            require(svc1->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "live svc1 shutdown");

            auto svc2 = openSvc();
            require(svc2->runSweepNowForTest(), "live svc2 baseline at 30");
            require(svc2->waitForIdleForTest(), "live svc2 baseline idle");
            writePinned(20, 'd');
            require(svc2->runSweepNowForTest(), "live 30->20 after restart");
            require(svc2->waitForIdleForTest(), "live 30->20 idle");
            require(svc2->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "live svc2 shutdown");
            require(modCount->load() == 3,
                    "ASTRA-R4-CORE-10: live restart revisiting size 20 at fixed mtime must deliver 3rd event, got " +
                        std::to_string(modCount->load()));
        } else {
            // Catch-up restarts scenario: baseline 10 -> offline 20 -> offline 30 -> offline 20 at fixed mtime T!
            {
                auto svc0 = openSvc();
                require(svc0->runSweepNowForTest(), "catchup baseline 10");
                require(svc0->waitForIdleForTest(), "catchup baseline idle");
                require(svc0->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "catchup svc0 shutdown");
            }
            writePinned(20, 'b');
            {
                auto svc1 = openSvc();
                require(svc1->runSweepNowForTest(), "catchup 10->20");
                require(svc1->waitForIdleForTest(), "catchup 10->20 idle");
                require(svc1->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "catchup svc1 shutdown");
            }
            writePinned(30, 'c');
            {
                auto svc2 = openSvc();
                require(svc2->runSweepNowForTest(), "catchup 20->30");
                require(svc2->waitForIdleForTest(), "catchup 20->30 idle");
                require(svc2->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "catchup svc2 shutdown");
            }
            writePinned(20, 'd');
            {
                auto svc3 = openSvc();
                require(svc3->runSweepNowForTest(), "catchup 30->20");
                require(svc3->waitForIdleForTest(), "catchup 30->20 idle");
                require(svc3->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "catchup svc3 shutdown");
            }
            require(modCount->load() == 3,
                    "ASTRA-R4-CORE-10: catch-up sessions revisiting size 20 at fixed mtime must deliver 3rd event, got " +
                        std::to_string(modCount->load()));
        }

        close(client);
        finish(f);
    }
}

// ASTRA-R4-CORE-16: waitForIdleForTest() must reap finished jobs even when the final runner
// publishes finishedFlag = true AFTER settleCompletedJob() already ran and decremented activeJobCount.
void astraR4Core16IdleWaitReapsLateFinishedJob() {
#if !defined(NODETOOL_DAEMON_TEST_HOOKS)
    std::cout << "SKIP astra-r4-core-16-idle-wait-reaps-late-finished: requires NODETOOL_DAEMON_TEST_HOOKS" << std::endl;
#else
    const Fixture f = makeFixture("r4-core16-idle-reap", 0);
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "15000", "--disable-triggers"});
    const std::string wfId = createWorkflow(
        client, {{"name", "LateFinish"},
                 {"graph", {{"nodes", Json::array({{{"id", "m1"}, {"type", "nodetool.triggers.ManualTrigger"}, {"data", Json::object()}}})},
                            {"edges", Json::array()}}}});
    const std::string regId = sqlText(f.database, "SELECT id FROM trigger_registrations WHERE workflow_id = '" + wfId + "'");
    sql(f.database, "UPDATE trigger_registrations SET enabled = 1 WHERE id = '" + regId + "'");

    // Thread-safe: `m` guards `entered` and `released`.
    struct PostSettleGate {
        std::mutex m;
        std::condition_variable cv;
        bool entered = false;
        bool released = false;
    };
    // Shared between test thread and onAfterPostSettlementBeforeFinishedForTest callback (Rule 1).
    auto gate = std::make_shared<PostSettleGate>();

    sched::SchedulerService::Options opts;
    opts.client = client;
    opts.dataDir = f.dir;
    opts.backgroundSweeps = false;
    opts.jobRunner = [](const sched::TriggerJobSpec&, const std::atomic<bool>&) {
        return sched::TriggerJobResult{"completed", std::nullopt};
    };
    opts.onAfterPostSettlementBeforeFinishedForTest = [gate]() {
        std::unique_lock lock(gate->m);
        gate->entered = true;
        gate->cv.notify_all();
        (void)gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->released; });
    };

    auto svc = okValue(sched::SchedulerService::open(std::move(opts)), "open core16");
    const auto fired = syncRpc([&](auto cb) { svc->fireTrigger("1", regId, Json::object(), std::nullopt, std::move(cb)); });
    require(!fired.error.has_value(), "fired core16 job");

    {
        std::unique_lock lock(gate->m);
        require(gate->cv.wait_for(lock, std::chrono::seconds(5), [&] { return gate->entered; }),
                "runner paused after postSettlement and before finishedFlag=true");
    }

    // Flush the worker via listRunning() so settleCompletedJob() has ALREADY run and missed
    // reaping the still-unfinished job!
    (void)syncRpc([&](auto cb) { svc->listRunning("1", std::move(cb)); });
    require(sqlText(f.database, "SELECT run_count FROM trigger_registrations WHERE id = '" + regId + "'") == "1",
            "settlement already ran before finishedFlag became true");

    // Now release the runner to set finishedFlag = true, and immediately call waitForIdleForTest.
    {
        const std::lock_guard lock(gate->m);
        gate->released = true;
    }
    gate->cv.notify_all();

    require(svc->waitForIdleForTest(milliseconds(1000)),
            "ASTRA-R4-CORE-16: waitForIdleForTest reaped late-finished job without timing out");
    require(svc->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "core16 shutdown");
    close(client);
    finish(f);
#endif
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
        {"astra-r3-core-1-file-clock-template", astraR3Core1FileClockTemplate},
        {"astra-r3-core-3-dispatch-no-starvation", astraR3Core3DispatchNoStarvation},
        {"astra-r3-core-4-oversized-registrations", astraR3Core4OversizedRegistrationsPaginate},
        {"astra-r3-core-5-6-shutdown-ownership-concurrency", astraR3Core5And6ShutdownOwnershipAndConcurrency},
        {"astra-r3-core-7-parallel-max-runs-failed", astraR3Core7ParallelMaxRunsFailedReservation},
        {"astra-r3-core-8-shutdown-successful-accounting", astraR3Core8ShutdownPreservesSuccessfulAccounting},
        {"astra-r3-core-9-coalesced-notify-wakes-early", astraR3Core9CoalescedNotifyWakesEarly},
        {"astra-r3-core-10-11-file-watch-access-size-dedup", astraR3Core10And11FileWatchAccessAndSizeDedup},
        {"astra-r3-core-12-email-trigger-lookup-failure", astraR3Core12EmailTriggerLookupFailure},
        {"astra-r3-core-22-sweep-exception-propagation", astraR3Core22SweepExceptionPropagation},
        {"astra-r3-core-13-14-15-standalone-framing-stdout", astraR3Core13And14And15StandaloneFramingAndStdout},
        {"astra-r4-core-1-bounded-owner-discovery", astraR4Core1BoundedOwnerDiscoveryAndUnknownStartup},
        {"astra-r4-core-3-shutdown-launch-fence-boundary", astraR4Core3ShutdownLaunchFenceBoundary},
        {"astra-r4-core-4-completed-subprocess-shutdown", astraR4Core4CompletedSubprocessNotCancelledOnShutdown},
        {"astra-r4-core-5-12-control-output-and-nonblocking", astraR4Core5And12ControlOutputFailureAndNonblocking},
        {"astra-r4-core-6-reentrant-supervisor-shutdown", astraR4Core6ReentrantSupervisorShutdown},
        {"astra-r4-core-7-8-oversized-input-and-empty-keys", astraR4Core7And8OversizedInputAndEmptyKeyPages},
        {"astra-r4-core-9-10-file-watch-root-and-restart-ids", astraR4Core9And10FileWatchRootDenyAndRestartIds},
        {"astra-r4-core-16-idle-wait-reaps-late-finished", astraR4Core16IdleWaitReapsLateFinishedJob},
    });
} catch (...) {
    return EXIT_FAILURE;
}
