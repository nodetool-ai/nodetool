#include "nodetool/mcp/code.h"

#include "js/engine.h"

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <iterator>
#include <map>
#include <mutex>
#include <optional>
#include <span>
#include <stdexcept>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include <process.h>
#include <windows.h>
#else
#include <pthread.h>
#endif

namespace nodetool::mcp {

using Clock = std::chrono::steady_clock;

namespace detail {

// The handoff between the owner thread and the worker thread.
struct CodeShared {
    CodeShared(CommandCatalog c, CodeSurface s, CodeRunner::Dispatch d, CodeRunner::Post p, CodeLimits l)
        : catalog(std::move(c)), surface(std::move(s)), dispatch(std::move(d)), post(std::move(p)), limits(l) {}

    // Immutable after construction: any thread reads them.
    const CommandCatalog catalog;
    const CodeSurface surface;
    const CodeRunner::Dispatch dispatch;  // owner thread only
    const CodeRunner::Post post;          // thread-safe
    const CodeLimits limits;

    // Set by the runner's destructor. The interrupt check reads it without the mutex.
    std::atomic<bool> stop{false};
    // Set by cancel() for the running call, cleared by run(). Read like `stop`.
    std::atomic<bool> cancelled{false};

    struct Job {
        std::string code;
        Json target;
        CodeRunner::Done done;
    };
    // Guards job, replies, closed, busy, endedRun and cancelReason.
    std::mutex mutex;
    // Wakes the worker for a job, a reply or the stop.
    std::condition_variable wake;
    std::optional<Job> job;
    // Command replies by call id, oldest first.
    std::deque<std::pair<std::uint64_t, Json>> replies;
    // The runner is gone: posted tasks and replies do nothing.
    bool closed = false;
    // A call runs, from run() until its result task on the owner thread.
    bool busy = false;
    // The last call that stopped: a command it posted and the owner thread
    // has not run yet is skipped.
    std::uint64_t endedRun = 0;
    std::string cancelReason;
};

// The reply of a command that a stopped call posted and the owner thread skipped.
constexpr const char* kSkipped = "nodetool_mcp_skipped";

// The worker thread, with the stack the engine's JS stack limit needs
// (gr::js::kWorkerStackBytes). Owned by the runner. The destructor joins it,
// so the body it reads lives until the thread ends.
class CodeWorker {
public:
    explicit CodeWorker(std::shared_ptr<CodeShared> shared)
        : m_body(std::make_unique<std::function<void()>>([shared = std::move(shared)] { loop(shared); })) {
#if defined(_WIN32)
        const auto handle = ::_beginthreadex(nullptr, static_cast<unsigned>(gr::js::kWorkerStackBytes), &entry, m_body.get(),
                                             STACK_SIZE_PARAM_IS_A_RESERVATION, nullptr);
        if (handle == 0) throw std::runtime_error("cannot start the code thread");
        // NOLINTNEXTLINE(performance-no-int-to-ptr): _beginthreadex returns the handle as an integer
        m_thread = reinterpret_cast<HANDLE>(handle);
#else
        pthread_attr_t attributes;
        ::pthread_attr_init(&attributes);
        ::pthread_attr_setstacksize(&attributes, gr::js::kWorkerStackBytes);
        const int status = ::pthread_create(&m_thread, &attributes, &entry, m_body.get());
        ::pthread_attr_destroy(&attributes);
        if (status != 0) throw std::runtime_error("cannot start the code thread");
#endif
    }
    ~CodeWorker() {
#if defined(_WIN32)
        ::WaitForSingleObject(m_thread, INFINITE);
        ::CloseHandle(m_thread);
#else
        ::pthread_join(m_thread, nullptr);
#endif
    }
    CodeWorker(const CodeWorker&) = delete;
    CodeWorker& operator=(const CodeWorker&) = delete;
    CodeWorker(CodeWorker&&) = delete;
    CodeWorker& operator=(CodeWorker&&) = delete;

private:
#if defined(_WIN32)
    static unsigned __stdcall entry(void* body) {
        (*static_cast<std::function<void()>*>(body))();
        return 0;
    }
#else
    static void* entry(void* body) {
        (*static_cast<std::function<void()>*>(body))();
        return nullptr;
    }
#endif
    static void loop(const std::shared_ptr<CodeShared>& shared);

    std::unique_ptr<std::function<void()>> m_body;
#if defined(_WIN32)
    HANDLE m_thread = nullptr;
#else
    pthread_t m_thread{};
#endif
};

}  // namespace detail

namespace {

using detail::CodeShared;
using detail::kSkipped;
using gr::js::Value;
using Values = std::vector<Value>;

// One execute_code call. Worker thread only. Destroyed before its engine, so
// every Value it holds is released while the engine lives. The engine's host
// functions point at it: they run only inside execute(), while it lives.
class Run {
public:
    Run(std::shared_ptr<CodeShared> shared, gr::js::Engine& engine, std::uint64_t runId, Json target, std::uint64_t& nextCall)
        : m_shared(std::move(shared)),
          m_engine(engine),
          m_limits(m_shared->limits),
          m_runId(runId),
          m_target(std::move(target)),
          m_nextCall(nextCall) {}
    Run(const Run&) = delete;
    Run& operator=(const Run&) = delete;
    Run(Run&&) = delete;
    Run& operator=(Run&&) = delete;
    ~Run() = default;

    Json execute(const std::string& code) {
        m_deadline = Clock::now() + m_limits.deadline;
        m_engine.setMemoryLimit(m_limits.memoryBytes);
        m_engine.setInterruptHandler([this] {
            if (m_shared->stop.load() || m_shared->cancelled.load() || Clock::now() >= m_deadline) {
                m_interrupted = true;
                return true;
            }
            return false;
        });
        try {
            install();
            // An indirect eval inside a try turns a syntax error into a
            // rejected promise, so it reports its line like any other error.
            // The code starts on line 1 of its own source.
            const Value start = m_engine.evaluateScript(
                "(source) => { try { return (0, eval)('(async () => {' + source + '\\n})()'); }"
                " catch (error) { return Promise.reject(error); } }",
                "execute_code-runner.js");
            const Value promise = m_engine.call(start, m_engine.undefined(), {m_engine.string(code)});
            gr::js::then(
                m_engine, promise, [this](gr::js::Engine&, const Value& value) { returned(value); },
                [this](gr::js::Engine&, const Value& thrown) { m_thrown = describe(thrown); });
            wait();
        } catch (const gr::js::JsError& error) {
            if (!m_interrupted) m_thrown = error.what();
        } catch (const std::exception& error) {
            m_thrown = std::string("The code runner failed: ") + error.what();
        }
        if (!m_pending.empty()) drainAfterStop();
        return finish();
    }

private:
    void install() {
        const Value global = m_engine.global();
        const Value json = m_engine.get(global, "JSON");
        m_parse = m_engine.get(json, "parse");
        m_stringify = m_engine.get(json, "stringify");
        m_errorType = m_engine.get(global, "Error");
        const CommandCatalog& catalog = m_shared->catalog;
        for (const std::string& name : catalog.objects()) {
            const Value object = m_engine.object();
            for (std::size_t i = 0; i < catalog.commands().size(); ++i) {
                const Command& command = catalog.commands()[i];
                if (command.object != name) continue;
                m_engine.define(object, command.name,
                                m_engine.function(command.name, 1, [this, i](gr::js::Engine&, const Values& args) { return call(i, args); }));
            }
            // The name lives in the catalog, which outlives this run.
            const std::string* objectName = &name;
            m_engine.define(object, "help", m_engine.function("help", 1, [this, objectName](gr::js::Engine&, const Values& args) {
                                return help(*objectName, args);
                            }));
            m_engine.define(global, name, object);
        }
        const Value console = m_engine.object();
        for (const char* level : {"log", "info", "warn", "error", "debug"}) {
            m_engine.define(console, level, m_engine.function(level, 1, [this](gr::js::Engine&, const Values& args) { return log(args); }));
        }
        m_engine.define(global, "console", console);
    }

    // The JSON text of a value, or empty for undefined and functions.
    std::string stringify(const Value& value) {
        const Value text = m_engine.call(m_stringify, m_engine.undefined(), {value});
        return m_engine.isUndefined(text) ? std::string() : m_engine.toString(text);
    }
    Value parse(const Json& value) { return m_engine.call(m_parse, m_engine.undefined(), {m_engine.string(dumpJson(value))}); }
    Value error(const std::string& message) { return m_engine.call(m_errorType, m_engine.undefined(), {m_engine.string(message)}); }

    Value call(std::size_t index, const Values& args) {
        const Command& command = m_shared->catalog.commands()[index];
        const std::string label = command.object + "." + command.name;
        Json arguments = Json::object();
        if (!args.empty() && !m_engine.isUndefined(args[0]) && !m_engine.isNull(args[0])) {
            const Value& first = args[0];
            const bool plainObject = m_engine.isObject(first) && !m_engine.isArray(first) && !m_engine.isFunction(first);
            if (!plainObject && !command.positional.empty() && (m_engine.isString(first) || m_engine.isNumber(first))) {
                arguments = Json::parse(stringify(first), nullptr, false);
                arguments = Json{{command.positional, std::move(arguments)}};
                if (args.size() > 1 && m_engine.isObject(args[1]) && !m_engine.isArray(args[1])) {
                    Json more = Json::parse(stringify(args[1]), nullptr, false);
                    if (more.is_object()) {
                        more.update(arguments);
                        arguments = std::move(more);
                    }
                }
            } else if (plainObject) {
                arguments = Json::parse(stringify(first), nullptr, false);
            } else {
                arguments = nullptr;
            }
            if (!arguments.is_object()) {
                const std::string shape = command.positional.empty() ? "({ ... })" : "(" + command.positional + ") or " + label + "({ ... })";
                throw gr::js::JsError(label + " takes " + label + shape + ".", "TypeError");
            }
        }
        // The one check of every guest command: the declared names, and the
        // timeline_id the host fills, which the call may still pass.
        const std::string_view defaulted = command.defaulted;
        const std::span<const std::string_view> routing = defaulted.empty() ? std::span<const std::string_view>() : std::span(&defaulted, 1);
        auto conformed = conformArguments(label, command.parameters, std::move(arguments), routing);
        if (const auto* refusal = std::get_if<std::string>(&conformed)) throw gr::js::JsError(*refusal, "TypeError");
        arguments = std::get<Json>(std::move(conformed));
        if (m_pending.size() >= m_limits.callsInFlight) {
            throw gr::js::JsError("More than " + std::to_string(m_limits.callsInFlight) + " commands wait at once. Await some before you start more.",
                                  "RangeError");
        }
        gr::js::PromiseCapability capability = m_engine.newPromise();
        const std::uint64_t id = m_nextCall++;
        m_pending.emplace(id, Pending{capability, index});
        m_shared->post([weak = std::weak_ptr<CodeShared>(m_shared), id, index, run = m_runId, target = m_target,
                        arguments = std::move(arguments)]() mutable {
            const auto owner = weak.lock();
            if (!owner) return;
            bool skip = false;
            {
                const std::lock_guard lock(owner->mutex);
                if (owner->closed) return;
                if (owner->endedRun >= run) {
                    owner->replies.emplace_back(id, Json{{kSkipped, true}});
                    skip = true;
                }
            }
            if (skip) {
                owner->wake.notify_all();
                return;
            }
            CodeRunner::Reply reply = [weak, id](Json value) {
                const auto target = weak.lock();
                if (!target) return;
                {
                    const std::lock_guard lock(target->mutex);
                    if (target->closed) return;
                    target->replies.emplace_back(id, std::move(value));
                }
                target->wake.notify_all();
            };
            try {
                owner->dispatch(owner->catalog.commands()[index], std::move(arguments), target, reply);
            } catch (const std::exception& failure) {
                reply(Json{{"ok", false}, {"error", failure.what()}});
            }
        });
        return capability.promise;
    }

    Value help(const std::string& object, const Values& args) {
        const CommandCatalog& catalog = m_shared->catalog;
        if (args.empty() || m_engine.isUndefined(args[0])) {
            Json objects = Json::object();
            for (const auto& name : catalog.objects()) objects[name] = catalog.summary(name);
            return parse(Json{{"call", "await <object>.<command>({ ...arguments }); a refused command throws"},
                              {"marks", "readOnly: true changes nothing. Each write is one undo step in the app."},
                              {"arguments", "Argument names are snake_case, as help(\"<command>\") shows them. The camelCase spelling of a "
                                            "name works too. An unknown argument throws and names the accepted ones."},
                              {"details", "<object>.help(\"<command>\") gives the arguments of one command"},
                              {"objects", std::move(objects)}});
        }
        std::string name = m_engine.toString(args[0]);
        std::string owner = object;
        if (const auto dot = name.find('.'); dot != std::string::npos) {
            owner = name.substr(0, dot);
            name = name.substr(dot + 1);
        }
        Json one = catalog.describe(owner, name);
        if (one.is_null()) throw gr::js::JsError("Unknown command: " + owner + "." + name + ". Call " + object + ".help() for the list.", "TypeError");
        return parse(one);
    }

    Value log(const Values& args) {
        std::string line;
        for (const auto& arg : args) {
            if (!line.empty()) line.push_back(' ');
            if (m_engine.isString(arg)) {
                line += m_engine.toString(arg);
            } else {
                const std::string text = stringify(arg);
                line += text.empty() ? m_engine.toString(arg) : text;
            }
        }
        if (m_logs.size() + line.size() + 1 > m_limits.logBytes) {
            m_logsCut = true;
        } else {
            m_logs += line;
            m_logs.push_back('\n');
        }
        return m_engine.undefined();
    }

    void returned(const Value& value) {
        try {
            const std::string text = stringify(value);
            m_returned = text.empty() ? std::string("null") : text;
        } catch (const gr::js::JsError& failure) {
            m_thrown = std::string("The returned value is not JSON: ") + failure.what();
        }
    }

    std::string describe(const Value& thrown) {
        std::string text;
        try {
            text = m_engine.toString(thrown);
            if (m_engine.isObject(thrown)) {
                const Value stack = m_engine.get(thrown, "stack");
                if (m_engine.isString(stack)) {
                    const std::string lines = m_engine.toString(stack);
                    if (!lines.empty()) text += "\n" + lines;
                }
            }
        } catch (const gr::js::JsError& failure) {
            text = failure.what();
        }
        constexpr std::size_t kMaxErrorBytes = 4096;
        if (text.size() > kMaxErrorBytes) text.resize(kMaxErrorBytes);
        return text;
    }

    // Runs the guest's jobs, and hands it each command reply, until its
    // promise settles and every command it started has replied.
    void wait() {
        while (true) {
            m_engine.drainJobs();
            if (m_interrupted) return;
            if ((m_returned || m_thrown) && m_pending.empty()) return;
            if (m_pending.empty()) {
                m_thrown = "The code waits on a promise that nothing settles. Only the commands of the guest objects settle "
                           "promises here: there are no timers.";
                return;
            }
            std::deque<std::pair<std::uint64_t, Json>> replies;
            {
                std::unique_lock lock(m_shared->mutex);
                m_shared->wake.wait_until(lock, m_deadline, [this] {
                    return m_shared->stop.load() || m_shared->cancelled.load() || !m_shared->replies.empty();
                });
                replies.swap(m_shared->replies);
            }
            if (m_shared->stop.load() || m_shared->cancelled.load() || Clock::now() >= m_deadline) {
                // drainAfterStop counts these replies without running JavaScript.
                const std::lock_guard lock(m_shared->mutex);
                m_shared->replies.insert(m_shared->replies.begin(), std::make_move_iterator(replies.begin()),
                                         std::make_move_iterator(replies.end()));
                m_interrupted = true;
                return;
            }
            for (auto& [id, reply] : replies) settle(id, reply);
        }
    }

    // After a stop: skips the commands the owner thread has not run yet, and
    // waits a short time for those it runs, counting the edits that land.
    // Never runs JavaScript: the engine stays interrupted.
    void drainAfterStop() {
        {
            const std::lock_guard lock(m_shared->mutex);
            m_shared->endedRun = m_runId;
        }
        const auto end = Clock::now() + m_limits.stopGrace;
        while (!m_pending.empty() && !m_shared->stop.load()) {
            std::deque<std::pair<std::uint64_t, Json>> replies;
            {
                std::unique_lock lock(m_shared->mutex);
                if (!m_shared->wake.wait_until(lock, end, [this] { return m_shared->stop.load() || !m_shared->replies.empty(); })) break;
                replies.swap(m_shared->replies);
            }
            for (auto& [id, reply] : replies) {
                const auto it = m_pending.find(id);
                if (it == m_pending.end()) continue;
                const std::size_t index = it->second.index;
                m_pending.erase(it);
                if (reply.is_object() && reply.contains(kSkipped)) continue;
                if (!refusalOf(reply) && !m_shared->catalog.commands()[index].hints.readOnly) ++m_landed;
            }
        }
    }

    void settle(std::uint64_t id, const Json& reply) {
        const auto it = m_pending.find(id);
        if (it == m_pending.end()) return;
        const Pending pending = std::move(it->second);
        m_pending.erase(it);
        if (reply.is_object() && reply.contains(kSkipped)) {
            m_engine.call(pending.capability.reject, m_engine.undefined(), {error("The call stopped before this command ran.")});
        } else if (const auto refusal = refusalOf(reply)) {
            m_engine.call(pending.capability.reject, m_engine.undefined(), {error(*refusal)});
        } else {
            if (!m_shared->catalog.commands()[pending.index].hints.readOnly) ++m_landed;
            m_engine.call(pending.capability.resolve, m_engine.undefined(), {parse(reply)});
        }
    }

    // What landed in the app, for a call that did not end with a result.
    std::string landedText(const char* when) const {
        std::string text = m_landed == 0 ? std::string("No edit landed ") + when + "."
                                         : std::to_string(m_landed) + (m_landed == 1 ? " edit" : " edits") + " landed " + when +
                                               ", as one undo step.";
        if (!m_pending.empty()) {
            text += " " + std::to_string(m_pending.size()) + (m_pending.size() == 1 ? " command" : " commands") +
                    " still ran in the app when this answer went out, and can still land.";
        }
        return text;
    }

    // The call's target and its edits, the last block of every result.
    Json targetBlock() const {
        return Json{{"type", "text"}, {"text", dumpJson(Json{{"target", m_target}, {"edits", m_landed}})}};
    }
    Json withTarget(Json result) const {
        result["content"].push_back(targetBlock());
        return result;
    }

    std::string logsText() const {
        if (m_logs.empty() && !m_logsCut) return {};
        return "console:\n" + m_logs + (m_logsCut ? "(later lines were cut)\n" : "");
    }

    Json finish() {
        const std::string logs = logsText();
        const std::string logsSuffix = logs.empty() ? std::string() : "\n\n" + logs;
        if (m_returned && !m_interrupted) {
            Json value = Json::parse(*m_returned, nullptr, false);
            Json images = takeImages(value, m_limits.images);
            std::string text = dumpJson(value);
            if (text.size() > m_limits.resultBytes) {
                return withTarget(errorResult("The returned value has " + std::to_string(text.size()) + " bytes of JSON, more than the limit of " +
                                              std::to_string(m_limits.resultBytes) + ". Return a smaller summary. " +
                                              landedText("before the result") + logsSuffix));
            }
            Json content = Json::array({Json{{"type", "text"}, {"text", std::move(text)}}});
            for (auto& image : images) content.push_back(std::move(image));
            if (!logs.empty()) content.push_back(Json{{"type", "text"}, {"text", logs}});
            return withTarget(Json{{"content", std::move(content)}, {"isError", false}});
        }
        if (m_shared->stop.load()) return withTarget(errorResult("The app stopped the code. " + landedText("before it stopped")));
        if (m_shared->cancelled.load()) {
            std::string reason;
            {
                const std::lock_guard lock(m_shared->mutex);
                reason = m_shared->cancelReason;
            }
            return withTarget(errorResult((reason.empty() ? std::string("The user stopped the code") : reason) + ". " +
                                          landedText("before it stopped") + logsSuffix));
        }
        if (m_interrupted) {
            const auto seconds = std::chrono::duration_cast<std::chrono::seconds>(m_limits.deadline).count();
            return withTarget(errorResult("The code ran past the limit of " + std::to_string(seconds) + " s and stopped. " +
                                          landedText("before it stopped") + logsSuffix));
        }
        std::string message = m_thrown.value_or("The code ended without a result.");
        if (m_landed > 0) message += "\n\n" + landedText("before the error");
        return withTarget(errorResult(message + logsSuffix));
    }

    std::shared_ptr<CodeShared> m_shared;
    gr::js::Engine& m_engine;
    const CodeLimits& m_limits;
    std::uint64_t m_runId;
    Json m_target;
    std::uint64_t& m_nextCall;
    Clock::time_point m_deadline;
    bool m_interrupted = false;
    // A command the guest awaits, and its catalog index.
    struct Pending {
        gr::js::PromiseCapability capability;
        std::size_t index = 0;
    };
    std::map<std::uint64_t, Pending> m_pending;
    std::size_t m_landed = 0;
    std::optional<std::string> m_returned;
    std::optional<std::string> m_thrown;
    std::string m_logs;
    bool m_logsCut = false;
    Value m_parse;
    Value m_stringify;
    Value m_errorType;
};

Json runCode(const std::shared_ptr<CodeShared>& shared, CodeShared::Job& job, std::uint64_t runId, std::uint64_t& nextCall) {
    std::unique_ptr<gr::js::Engine> engine;
    try {
        engine = gr::js::createQuickJsEngine();
    } catch (const std::exception& failure) {
        return errorResult(std::string("The code runner could not start: ") + failure.what());
    }
    // Declared after the engine, so it is destroyed first.
    Run run(shared, *engine, runId, std::move(job.target), nextCall);
    return run.execute(job.code);
}

}  // namespace

void detail::CodeWorker::loop(const std::shared_ptr<CodeShared>& shared) {
    std::uint64_t nextCall = 1;
    std::uint64_t runId = 0;
    while (true) {
        CodeShared::Job job;
        {
            std::unique_lock lock(shared->mutex);
            shared->wake.wait(lock, [&] { return shared->stop.load() || shared->job.has_value(); });
            if (shared->stop.load()) return;
            if (!shared->job) continue;
            job = std::move(shared->job).value();
            shared->job.reset();
            shared->replies.clear();
        }
        Json result = runCode(shared, job, ++runId, nextCall);
        if (shared->stop.load()) return;
        shared->post([weak = std::weak_ptr<CodeShared>(shared), result = std::move(result), done = std::move(job.done)]() mutable {
            const auto owner = weak.lock();
            if (!owner) return;
            {
                const std::lock_guard lock(owner->mutex);
                if (owner->closed) return;
                owner->busy = false;
            }
            done(std::move(result));
        });
    }
}

CodeRunner::CodeRunner(CommandCatalog catalog, CodeSurface surface, Dispatch dispatch, Post post, CodeLimits limits)
    : m_shared(std::make_shared<detail::CodeShared>(std::move(catalog), std::move(surface), std::move(dispatch), std::move(post), limits)),
      m_worker(std::make_unique<detail::CodeWorker>(m_shared)) {}

CodeRunner::~CodeRunner() {
    {
        const std::lock_guard lock(m_shared->mutex);
        m_shared->closed = true;
        m_shared->job.reset();
    }
    m_shared->stop.store(true);
    m_shared->wake.notify_all();
    m_worker.reset();
}

bool CodeRunner::run(std::string code, Json target, Done done) {
    {
        const std::lock_guard lock(m_shared->mutex);
        if (m_shared->busy) return false;
        m_shared->busy = true;
        m_shared->cancelled.store(false);
        m_shared->cancelReason.clear();
        m_shared->job = detail::CodeShared::Job{std::move(code), std::move(target), std::move(done)};
    }
    m_shared->wake.notify_all();
    return true;
}

void CodeRunner::cancel(std::string reason) {
    {
        const std::lock_guard lock(m_shared->mutex);
        if (!m_shared->busy) return;
        m_shared->cancelReason = std::move(reason);
        m_shared->cancelled.store(true);
    }
    m_shared->wake.notify_all();
}

bool CodeRunner::busy() const {
    const std::lock_guard lock(m_shared->mutex);
    return m_shared->busy;
}

const CommandCatalog& CodeRunner::catalog() const { return m_shared->catalog; }
const CodeSurface& CodeRunner::surface() const { return m_shared->surface; }
const CodeLimits& CodeRunner::limits() const { return m_shared->limits; }

CodeTools::CodeTools(const CommandCatalog& catalog, CodeSurface surface, CodeLimits limits, CodeRunner* runner, Json directTools,
                     DirectCall direct, std::string offline, Hooks hooks)
    : m_catalog(catalog),
      m_surface(std::move(surface)),
      m_limits(limits),
      m_runner(runner),
      m_directTools(directTools.is_array() ? std::move(directTools) : Json::array()),
      m_direct(std::move(direct)),
      m_offline(std::move(offline)),
      m_hooks(std::move(hooks)) {}

void CodeTools::listTools(ToolsDone done) {
    Json tools = Json::array({executeCodeTool(m_surface, m_catalog, m_limits)});
    for (const auto& tool : m_directTools) tools.push_back(tool);
    done(std::move(tools));
}

bool CodeTools::isDirect(const std::string& name) const {
    return std::ranges::any_of(m_directTools, [&](const Json& tool) { return tool.value("name", std::string()) == name; });
}

void CodeTools::callTool(const std::string& name, Json arguments, CallDone done) {
    if (isDirect(name)) {
        if (!m_direct) {
            done(errorResult(m_offline));
            return;
        }
        m_direct(name, std::move(arguments), std::move(done));
        return;
    }
    if (name != kExecuteCodeTool) {
        done(RpcError{rpc::kInvalidParams, "Unknown tool: " + name + "."});
        return;
    }
    const auto code = arguments.find("code");
    if (code == arguments.end() || !code->is_string() || code->get_ref<const std::string&>().empty()) {
        done(errorResult("execute_code needs `code`: the JavaScript text to run."));
        return;
    }
    const std::string& text = code->get_ref<const std::string&>();
    if (text.size() > m_limits.codeBytes) {
        done(errorResult("The code has " + std::to_string(text.size()) + " bytes, more than the limit of " + std::to_string(m_limits.codeBytes) + "."));
        return;
    }
    if (m_runner == nullptr) {
        done(errorResult(m_offline));
        return;
    }
    const std::string busy = "Another agent call is running in " + m_surface.appTitle + "; retry in a few seconds.";
    if (m_runner->busy()) {
        done(errorResult(busy));
        return;
    }
    Json target = nullptr;
    if (m_hooks.begin) {
        auto bound = m_hooks.begin(arguments);
        if (const auto* refusal = std::get_if<std::string>(&bound)) {
            done(errorResult(*refusal));
            return;
        }
        target = std::get<Json>(std::move(bound));
    }
    const auto end = m_hooks.end;
    if (!m_runner->run(text, target, [done, end, target](Json result) {
            if (end) end(target);
            done(std::move(result));
        })) {
        if (end) end(target);
        done(errorResult(busy));
    }
}

Json CodeTools::resources() const {
    return Json::array({Json{{"uri", commandsResourceUri(m_surface)},
                             {"name", "commands"},
                             {"title", m_surface.appTitle + " commands"},
                             {"description", "Every command of the execute_code guest objects, with its arguments and its read-only or write mark."},
                             {"mimeType", "application/json"}}});
}

Json CodeTools::cache() {
    Json tools;
    listTools([&tools](std::variant<Json, RpcError> listed) {
        if (auto* value = std::get_if<Json>(&listed)) tools = std::move(*value);
    });
    Json contents = Json::object();
    for (const auto& resource : resources()) {
        const std::string uri = resource.value("uri", std::string());
        contents[uri] = readResource(uri);
    }
    return Json{{"tools", std::move(tools)}, {"resources", resources()}, {"contents", std::move(contents)}};
}

Json CodeTools::readResource(const std::string& uri) const {
    if (uri != commandsResourceUri(m_surface)) return nullptr;
    return Json::array(
        {Json{{"uri", uri}, {"mimeType", "application/json"}, {"text", m_catalog.full().dump(2, ' ', false, Json::error_handler_t::replace)}}});
}

}  // namespace nodetool::mcp
