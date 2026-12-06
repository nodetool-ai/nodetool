// The standalone Providers (design section 7.9): one QuickJS provider guest
// on its own thread (the Provider lane), nodetool::net::Client on its worker
// thread, and a Work lane that reads keys from the SecretSource.
//
// Ownership and threads:
// - ProviderHostImpl is thread-safe. It owns the Work lane and the Guest.
// - Guest owns the nodetool::net::Client and the guest thread. The guest
//   thread owns the QuickJS runtime and context, the Web APIs, and the fetch
//   bridge, shuts down the net client and destroys them in reverse order
//   before it ends. Guest's destructor joins the guest thread before
//   destroying the net client.
// - Inbox is the only state shared with the guest thread: a mutex-guarded
//   queue of commands and fetch events. FetchBridge's net callbacks hold it
//   by weak_ptr; the Work lane holds it by shared_ptr/weak_ptr.
// - detail::ChatState is shared by the ChatStream, the guest thread and a
//   Receiver's queued delivery. Its mutex guards every field.
// - CodeAct of an agent turn runs in the graph runner's sandbox sessions, on
//   a js::Engine per turn that GuestThread owns and destroys when the turn
//   ends. The turn's cancel flag is an atomic shared with the ChatState's
//   cancel hook, so a cancel interrupts a running action from any thread.
#include "nodetool/providers/providers.h"

#include "nodetool/core/detail/thread_role.h"
#include "nodetool/core/lane.h"
#include "nodetool/net/client.h"
#include "nodetool/net/egress.h"
#include "host/sandbox_session.h"
#include "js/engine.h"
#include "web/qjs_util.h"
#include "web/web_abort.h"
#include "web/web_crypto.h"
#include "web/web_fetch.h"
#include "web/web_streams.h"
#include "web/web_text_encoding.h"
#include "web/web_url.h"

#include <nlohmann/json.hpp>
#include <quickjs.h>

#include <algorithm>
#include <atomic>
#include <cassert>
#include <cmath>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <iostream>
#include <sstream>
#include <thread>
#include <unordered_map>

#if defined(__APPLE__)
#include <malloc/malloc.h>
#elif defined(__linux__)
#include <malloc.h>
#endif

namespace nodetool {

using Json = nlohmann::json;
using Clock = std::chrono::steady_clock;

// ---------------------------------------------------------------- ChatState

namespace detail {

// Thread-safe: mutex guards every field.
struct ChatState : std::enable_shared_from_this<ChatState> {
    std::mutex mutex;
    std::condition_variable_any changed;
    std::deque<ChatChunk> queued;
    std::optional<Result<ChatEnd>> end;
    std::function<void()> cancelGuest; // posts a cancel to the guest thread
    std::weak_ptr<Receiver> receiver;
    std::thread::id callbackThread;
    std::function<void(std::span<const ChatChunk>)> onChunks;
    std::function<void(Result<ChatEnd>)> onEnd;
    bool attached = false, posted = false, silenced = false, delivered = false;

    void push(ChatChunk chunk) {
        {
            std::lock_guard lock(mutex);
            if (end) return;
            queued.push_back(std::move(chunk));
        }
        changed.notify_all();
        schedule();
    }
    void finish(Result<ChatEnd> value) {
        {
            std::lock_guard lock(mutex);
            if (end) return;
            end.emplace(std::move(value));
            cancelGuest = {};
        }
        changed.notify_all();
        schedule();
    }
    void cancel() {
        std::function<void()> hook;
        {
            std::lock_guard lock(mutex);
            if (end) return;
            end.emplace(cancelled());
            queued.clear();
            hook = std::move(cancelGuest);
        }
        changed.notify_all();
        schedule();
        if (hook) hook();
    }
    void silence() {
        std::lock_guard lock(mutex);
        silenced = true;
        onChunks = {};
        onEnd = {};
    }
    void schedule() {
        std::shared_ptr<Receiver> on;
        {
            std::lock_guard lock(mutex);
            if (!attached || posted || silenced || delivered) return;
            if (queued.empty() && !end) return;
            on = receiver.lock();
            if (!on) return;
            posted = true;
        }
        on->post([state = shared_from_this()] {
            std::vector<ChatChunk> batch;
            std::optional<Result<ChatEnd>> last;
            std::function<void(std::span<const ChatChunk>)> chunks;
            std::function<void(Result<ChatEnd>)> ended;
            {
                std::lock_guard lock(state->mutex);
                state->posted = false;
                if (state->silenced || state->delivered) return;
                batch.assign(std::make_move_iterator(state->queued.begin()), std::make_move_iterator(state->queued.end()));
                state->queued.clear();
                chunks = state->onChunks;
                if (state->end) {
                    state->delivered = true;
                    last.emplace(*state->end);
                    ended = std::move(state->onEnd);
                }
            }
            if (!batch.empty() && chunks) chunks(batch);
            if (!last || !ended) return;
            {
                // The chunk callback can destroy the Task, which silences the end.
                std::lock_guard lock(state->mutex);
                if (state->silenced) return;
            }
            ended(std::move(*last));
        });
    }
};

namespace {
// Thread-safe through ChatState's mutex.
class ChatTaskState final : public TaskState {
public:
    explicit ChatTaskState(std::shared_ptr<ChatState> s) : m_state(std::move(s)) {}
    void cancel(bool silence) override {
        if (silence) m_state->silence();
        m_state->cancel();
    }
    void fail(Error error) override { m_state->finish(std::move(error)); }
    bool pending() const override {
        std::lock_guard lock(m_state->mutex);
        return !m_state->delivered && !m_state->silenced;
    }
    void assertReceiverThread() const override {
        std::lock_guard lock(m_state->mutex);
        assert(m_state->callbackThread == std::this_thread::get_id());
    }
private:
    std::shared_ptr<ChatState> m_state;
};
} // namespace
} // namespace detail

ChatStream::ChatStream(std::shared_ptr<detail::ChatState> state) : m_state(std::move(state)) {}
ChatStream::ChatStream(ChatStream&&) noexcept = default;
namespace {
// Locking a std::mutex throws only on a broken mutex; ending the stream then
// has nothing left to do.
void endQuietly(detail::ChatState& state) noexcept {
    try { state.silence(); state.cancel(); }
    catch (...) { std::cerr << "chat stream: cancel failed\n"; }
}
} // namespace

ChatStream& ChatStream::operator=(ChatStream&& other) noexcept {
    if (this != &other) {
        if (m_state) endQuietly(*m_state);
        m_state = std::move(other.m_state);
        m_batch = std::move(other.m_batch);
    }
    return *this;
}
ChatStream::~ChatStream() {
    if (m_state) endQuietly(*m_state);
}

Result<std::span<const ChatChunk>> ChatStream::next(std::stop_token stop) {
    assert(detail::threadRole() == ThreadRole::Worker);
    if (detail::threadRole() != ThreadRole::Worker) {
        return Error{Errc::WrongThread, "next requires a worker thread", {}};
    }
    m_batch.clear();
    auto& s = *m_state;
    std::unique_lock lock(s.mutex);
    (void)s.changed.wait(lock, stop, [&] { return !s.queued.empty() || s.end.has_value(); });
    if (!s.queued.empty()) {
        m_batch.assign(std::make_move_iterator(s.queued.begin()), std::make_move_iterator(s.queued.end()));
        s.queued.clear();
        return std::span<const ChatChunk>(m_batch);
    }
    if (!s.end) {
        lock.unlock();
        s.cancel();
        return detail::cancelled();
    }
    if (!s.end->has_value()) return s.end->error();
    return std::span<const ChatChunk>();
}

Result<ChatEnd> ChatStream::end() const {
    std::lock_guard lock(m_state->mutex);
    const auto& end = m_state->end;
    if (!end) return Error{Errc::Invalid, "the chat turn has not ended", {}};
    return *end;
}

Task ChatStream::then(std::shared_ptr<Receiver> on, std::function<void(std::span<const ChatChunk>)> chunks,
                      std::function<void(Result<ChatEnd>)> end) && {
    auto state = std::move(m_state);
    {
        std::lock_guard lock(state->mutex);
        state->receiver = on;
        state->callbackThread = on ? on->callbackThread() : std::this_thread::get_id();
        state->onChunks = std::move(chunks);
        state->onEnd = std::move(end);
        state->attached = true;
    }
    state->schedule();
    return Task(std::make_shared<detail::ChatTaskState>(std::move(state)));
}

void ChatStream::cancel() {
    if (m_state) m_state->cancel();
}

// ---------------------------------------------------------------- the guest

namespace {

class GuestThread;
// `fail` runs instead of `run` when the guest stops before the command runs,
// so a waiter on the command's result is never left waiting.
struct Command {
    std::function<void(GuestThread&)> run;
    std::function<void()> fail;
};

// Thread-safe: mutex guards commands, fetches and stopping. halt is atomic.
struct Inbox {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<Command> commands;
    std::deque<web::FetchEvent> fetches;
    bool stopping = false;
    std::atomic<bool> halt{false}; // set on destruction: interrupts every CodeAct action

    bool post(std::function<void(GuestThread&)> run, std::function<void()> fail = {}) {
        {
            std::lock_guard lock(mutex);
            if (stopping) return false;
            commands.push_back({std::move(run), std::move(fail)});
        }
        wake.notify_one();
        return true;
    }
    // After the guest thread stops: fails what it never ran.
    void failQueued() {
        std::deque<Command> left;
        {
            std::lock_guard lock(mutex);
            stopping = true;
            left.swap(commands);
        }
        for (auto& c : left) {
            if (c.fail) c.fail();
        }
    }
};

// Guest thread only, except the atomic counters.
struct GuestHeap {
    std::atomic<std::uint64_t> bytes{0};
    bool track = false;
    std::unordered_map<void*, std::size_t> live;

    static std::size_t usable(const void* p) noexcept {
        if (!p) return 0;
#if defined(__APPLE__)
        return malloc_size(p);
#elif defined(__linux__)
        return malloc_usable_size(const_cast<void*>(p));
#else
        return 0;
#endif
    }
    void added(void* p) {
        const auto n = usable(p);
        bytes.fetch_add(n, std::memory_order_relaxed);
        if (track) live[p] = n;
    }
    void removed(void* p) {
        if (!p) return;
        bytes.fetch_sub(usable(p), std::memory_order_relaxed);
        if (track) live.erase(p);
    }
    static void* jsCalloc(void* o, size_t count, size_t size) {
        void* p = std::calloc(count, size); // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
        if (p) static_cast<GuestHeap*>(o)->added(p);
        return p;
    }
    static void* jsMalloc(void* o, size_t size) {
        void* p = std::malloc(size); // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
        if (p) static_cast<GuestHeap*>(o)->added(p);
        return p;
    }
    static void jsFree(void* o, void* p) {
        static_cast<GuestHeap*>(o)->removed(p);
        std::free(p); // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
    }
    static void* jsRealloc(void* o, void* p, size_t size) {
        auto* heap = static_cast<GuestHeap*>(o);
        const auto old = usable(p);
        void* next = std::realloc(p, size); // NOLINT(cppcoreguidelines-no-malloc,cppcoreguidelines-owning-memory): QuickJS allocator hook
        if (next || size == 0) {
            heap->bytes.fetch_sub(old, std::memory_order_relaxed);
            if (heap->track && p) heap->live.erase(p);
            if (next) heap->added(next);
        }
        return next;
    }
};

struct RuntimeDeleter { void operator()(JSRuntime* rt) const noexcept { if (rt) JS_FreeRuntime(rt); } };
struct ContextDeleter { void operator()(JSContext* c) const noexcept { if (c) JS_FreeContext(c); } };

// Guest thread only.
struct Handler {
    std::function<void(Json)> emit;
    std::function<void(Json)> end;
};

std::string exceptionText(JSContext* ctx, JSValueConst ex) {
    std::string msg = web::jsToString(ctx, ex);
    if (JS_IsError(ex)) {
        web::ScopedValue stack(ctx, JS_GetPropertyStr(ctx, ex, "stack"));
        if (JS_IsString(stack.get())) msg += "\n" + web::jsToString(ctx, stack.get());
    }
    return msg;
}

// Guest thread only. Lives on the guest thread's stack.
class GuestThread final : public web::HostServices {
    // The CodeAct sandbox of one agent turn.
    struct TurnSandbox {
        std::shared_ptr<std::atomic<bool>> cancel; // shared with the ChatState cancel hook
        std::unique_ptr<gr::js::Engine> engine;
        gr::js::Value api;                         // declared after engine: freed first
    };
    struct SessionRef { std::uint64_t turn = 0; double inner = 0; };

public:
    GuestThread(std::shared_ptr<Inbox> inbox, net::Client& netClient, bool trackHeap, GuestHeap& heap)
        : m_inbox(std::move(inbox)), m_heap(heap), m_net(netClient) {
        m_heap.track = trackHeap;
        JSMallocFunctions mf{&GuestHeap::jsCalloc, &GuestHeap::jsMalloc, &GuestHeap::jsFree,
                             &GuestHeap::jsRealloc, &GuestHeap::usable};
        m_rt.reset(JS_NewRuntime2(&mf, &m_heap));
        if (!m_rt) throw std::runtime_error("JS_NewRuntime2 failed");
        JS_SetMaxStackSize(m_rt.get(), std::size_t{16} * 1024 * 1024);
        JS_SetMemoryLimit(m_rt.get(), std::size_t{512} * 1024 * 1024);
        m_ctx.reset(JS_NewContext(m_rt.get()));
        if (!m_ctx) throw std::runtime_error("JS_NewContext failed");
        JS_SetContextOpaque(m_ctx.get(), static_cast<web::HostServices*>(this));
        std::weak_ptr<Inbox> weak = m_inbox;
        m_bridge = std::make_unique<web::FetchBridge>(m_net, [weak](web::FetchEvent ev) {
            auto inbox = weak.lock();
            if (!inbox) return;
            {
                std::lock_guard lock(inbox->mutex);
                inbox->fetches.push_back(std::move(ev));
            }
            inbox->wake.notify_one();
        });
        installGlobals();
    }

    ~GuestThread() override {
        try { teardown(); }
        catch (...) { std::cerr << "provider guest: teardown failed\n"; }
    }
    void teardown() {
        (void)m_net.shutdown();
        for (auto& [id, h] : m_handlers) h.end(Json{{"ok", false}, {"cancelled", true}});
        m_handlers.clear();
        m_sessions.clear();
        m_sandboxes.clear();
        m_bridge->clearAll(m_rt.get());
        m_timers.clear();
        m_ctx.reset();
        m_rt.reset();
    }

    GuestThread(const GuestThread&) = delete;
    GuestThread& operator=(const GuestThread&) = delete;

    JSContext* ctx() const noexcept { return m_ctx.get(); }
    GuestHeap& heap() noexcept { return m_heap; }

    // Evaluates the bundle. Returns an error message, or empty.
    std::string load(const std::string& source, const std::string& name) {
        JSContext* c = m_ctx.get();
        web::ScopedValue res(c, JS_Eval(c, source.data(), source.size(), name.c_str(), JS_EVAL_TYPE_MODULE)); // NOLINT(bugprone-signed-bitwise): QuickJS flag macro
        if (JS_IsException(res.get())) {
            web::ScopedValue ex(c, JS_GetException(c));
            return exceptionText(c, ex.get());
        }
        drainJobs();
        if (JS_PromiseState(c, res.get()) == JS_PROMISE_REJECTED) {
            web::ScopedValue why(c, JS_PromiseResult(c, res.get()));
            return exceptionText(c, why.get());
        }
        return {};
    }

    // Calls globalThis.__providers[method](id, arg).
    void markBroken(std::string reason) { m_broken = std::move(reason); }

    void call(const char* method, std::uint64_t id, const std::string& arg, Handler handler) {
        if (!m_broken.empty()) {
            if (handler.end) handler.end(Json{{"ok", false}, {"error", Json{{"name", "Error"}, {"message", "the provider guest failed to start: " + m_broken}, {"status", 0}}.dump()}});
            return;
        }
        if (handler.end) m_handlers.emplace(id, std::move(handler));
        JSContext* c = m_ctx.get();
        web::ScopedValue global(c, JS_GetGlobalObject(c));
        web::ScopedValue api(c, JS_GetPropertyStr(c, global.get(), "__providers"));
        web::ScopedValue fn(c, JS_GetPropertyStr(c, api.get(), method));
        web::ScopedValue idVal(c, JS_NewFloat64(c, double(id)));
        web::ScopedValue argVal(c, JS_NewStringLen(c, arg.data(), arg.size()));
        JSValue argv[2] = {idVal.get(), argVal.get()};
        web::ScopedValue r(c, JS_Call(c, fn.get(), api.get(), 2, argv));
        if (JS_IsException(r.get())) {
            web::ScopedValue ex(c, JS_GetException(c));
            finishHandler(id, Json{{"ok", false}, {"error", Json{{"name", "Error"}, {"message", exceptionText(c, ex.get())}, {"status", 0}}.dump()}});
        }
        drainJobs();
    }

    // Calls __providers.cancel(id) from inside a running JS call.
    void abortTurn(std::uint64_t id) {
        JSContext* c = m_ctx.get();
        web::ScopedValue global(c, JS_GetGlobalObject(c));
        web::ScopedValue api(c, JS_GetPropertyStr(c, global.get(), "__providers"));
        web::ScopedValue fn(c, JS_GetPropertyStr(c, api.get(), "cancel"));
        web::ScopedValue idVal(c, JS_NewFloat64(c, double(id)));
        JSValue argv[1] = {idVal.get()};
        web::ScopedValue r(c, JS_Call(c, fn.get(), api.get(), 1, argv));
        if (JS_IsException(r.get())) web::ScopedValue ex(c, JS_GetException(c));
    }

    void dropHandler(std::uint64_t id) {
        m_handlers.erase(id);
        endTurn(id);
    }

    // Registers the cancel flag of agent turn `id` before the turn starts.
    void beginTurn(std::uint64_t id, std::shared_ptr<std::atomic<bool>> cancel) {
        m_sandboxes[id].cancel = std::move(cancel);
    }

    // Runs until the inbox stops.
    void loop() {
        for (;;) {
            std::deque<Command> commands;
            std::deque<web::FetchEvent> fetches;
            {
                std::unique_lock lock(m_inbox->mutex);
                auto ready = [&] { return m_inbox->stopping || !m_inbox->commands.empty() || !m_inbox->fetches.empty(); };
                if (auto due = nextDue()) m_inbox->wake.wait_until(lock, *due, ready);
                else m_inbox->wake.wait(lock, ready);
                if (m_inbox->stopping) return;
                commands.swap(m_inbox->commands);
                fetches.swap(m_inbox->fetches);
            }
            for (auto& ev : fetches) {
                m_bridge->handleFetchEvent(m_ctx.get(), std::move(ev));
                drainJobs();
            }
            for (auto& cmd : commands) {
                cmd.run(*this);
                drainJobs();
            }
            fireTimers();
        }
    }

    // web::HostServices
    std::uint64_t scheduleTimer(std::chrono::milliseconds delay, std::function<void()> fn) override {
        const auto id = m_nextTimer++;
        m_timers.emplace(id, Timer{Clock::now() + delay, {}, false, {}, {}, std::move(fn)});
        return id;
    }
    void cancelTimer(std::uint64_t id) override { m_timers.erase(id); }
    void logLine(const std::string& line) override {
        if (std::getenv("NODETOOL_PROVIDER_GUEST_LOG")) std::cerr << "[provider guest] " << line << "\n";
    }

private:
    struct Timer {
        Clock::time_point due;
        std::chrono::milliseconds interval{0};
        bool repeating = false;
        web::ScopedValue callback;
        std::vector<web::ScopedValue> args;
        std::function<void()> native;
    };

    static GuestThread& self(JSContext* c) {
        return static_cast<GuestThread&>(*static_cast<web::HostServices*>(JS_GetContextOpaque(c)));
    }

    void drainJobs() {
        JSContext* c = nullptr;
        while (JS_IsJobPending(m_rt.get())) {
            if (JS_ExecutePendingJob(m_rt.get(), &c) < 0 && c) {
                web::ScopedValue ex(c, JS_GetException(c));
                logLine("job error: " + exceptionText(c, ex.get()));
            }
        }
    }

    std::optional<Clock::time_point> nextDue() const {
        std::optional<Clock::time_point> due;
        for (const auto& [id, t] : m_timers) {
            if (!due || t.due < *due) due = t.due;
        }
        return due;
    }

    void fireTimers() {
        const auto now = Clock::now();
        std::vector<std::uint64_t> ids;
        for (const auto& [id, t] : m_timers) {
            if (t.due <= now) ids.push_back(id);
        }
        for (auto id : ids) {
            auto it = m_timers.find(id);
            if (it == m_timers.end()) continue;
            Timer t = std::move(it->second);
            m_timers.erase(it);
            if (t.native) {
                t.native();
            } else {
                std::vector<JSValue> argv;
                for (const auto& a : t.args) argv.push_back(a.get());
                web::ScopedValue r(m_ctx.get(), JS_Call(m_ctx.get(), t.callback.get(), JS_UNDEFINED, int(argv.size()),
                                                        argv.empty() ? nullptr : argv.data()));
                if (JS_IsException(r.get())) {
                    web::ScopedValue ex(m_ctx.get(), JS_GetException(m_ctx.get()));
                    logLine("timer error: " + exceptionText(m_ctx.get(), ex.get()));
                }
                if (t.repeating) {
                    t.due = Clock::now() + t.interval;
                    m_timers.emplace(id, std::move(t));
                }
            }
            drainJobs();
        }
    }

    void finishHandler(std::uint64_t id, Json value) {
        endTurn(id);
        auto it = m_handlers.find(id);
        if (it == m_handlers.end()) return;
        auto end = std::move(it->second.end);
        m_handlers.erase(it);
        end(std::move(value));
    }

    // Destroys the turn's sandbox engine and the sessions on it.
    void endTurn(std::uint64_t turn) {
        std::erase_if(m_sessions, [turn](const auto& kv) { return kv.second.turn == turn; });
        m_sandboxes.erase(turn);
    }

    // The sandbox engine of `turn`, created on first use. Throws on failure.
    TurnSandbox& sandboxFor(std::uint64_t turn) {
        auto& box = m_sandboxes[turn];
        if (!box.cancel) box.cancel = std::make_shared<std::atomic<bool>>(false);
        if (!box.engine) {
            box.engine = gr::js::createQuickJsEngine();
            box.api = box.engine->object();
            gr::host::installSandboxSessions(*box.engine, box.api, [flag = box.cancel, inbox = m_inbox] {
                return flag->load() || inbox->halt.load();
            });
        }
        return box;
    }

    // __host.sandbox.<op>: string calls forwarded to the turn's engine.
    static JSValue jsSandbox(JSContext* c, JSValueConst, int argc, JSValueConst* argv, int magic) {
        auto& g = self(c);
        try {
            if (magic == 0) { // start(turn, optionsJson) -> id
                if (argc < 2) return JS_ThrowTypeError(c, "start(turn, options)");
                double turn = 0;
                JS_ToFloat64(c, &turn, argv[0]);
                auto& box = g.sandboxFor(std::uint64_t(turn));
                auto& e = *box.engine;
                auto inner = e.call(e.get(box.api, "start"), box.api, {e.string(web::jsToString(c, argv[1]))});
                const auto id = g.m_nextSession++;
                g.m_sessions[id] = {std::uint64_t(turn), e.toNumber(inner)};
                return JS_NewFloat64(c, double(id));
            }
            double id = 0;
            if (argc < 1 || JS_ToFloat64(c, &id, argv[0]) != 0) return JS_ThrowTypeError(c, "sandbox id expected");
            auto it = g.m_sessions.find(std::uint64_t(id));
            if (it == g.m_sessions.end()) {
                if (magic == 3) return JS_UNDEFINED;
                return JS_ThrowInternalError(c, "the sandbox session has ended");
            }
            auto box = g.m_sandboxes.find(it->second.turn);
            if (box == g.m_sandboxes.end() || !box->second.engine) return JS_ThrowInternalError(c, "the sandbox session has ended");
            auto& e = *box->second.engine;
            const auto& api = box->second.api;
            const auto inner = e.number(it->second.inner);
            if (magic == 1) { // step(id) -> json
                const auto turn = it->second.turn;
                const auto cancel = box->second.cancel;
                const auto json = e.toString(e.call(e.get(api, "step"), api, {inner}));
                // A cancel interrupted the action. Abort the turn now, before the
                // queued cancel command, so the turn sees an aborted signal and
                // starts no further model call.
                if (cancel && cancel->load()) g.abortTurn(turn);
                return JS_NewString(c, json.c_str());
            }
            if (magic == 2) { // resume(id, token, valueJson, isError)
                if (argc < 4) return JS_ThrowTypeError(c, "resume(id, token, value, isError)");
                double token = 0;
                JS_ToFloat64(c, &token, argv[1]);
                e.call(e.get(api, "resume"), api,
                       {inner, e.number(token), e.string(web::jsToString(c, argv[2])), e.boolean(JS_ToBool(c, argv[3]) != 0)});
                return JS_UNDEFINED;
            }
            e.call(e.get(api, "close"), api, {inner}); // close(id)
            g.m_sessions.erase(it);
            return JS_UNDEFINED;
        } catch (const std::exception& ex) {
            return JS_ThrowInternalError(c, "%s", ex.what());
        }
    }

    static JSValue jsTimer(JSContext* c, int argc, JSValueConst* argv, bool repeating) {
        if (argc < 1 || !JS_IsFunction(c, argv[0])) return JS_ThrowTypeError(c, "timer callback must be a function");
        double ms = 0;
        if (argc >= 2 && !JS_IsUndefined(argv[1])) JS_ToFloat64(c, &ms, argv[1]);
        if (!(ms >= 0) || !std::isfinite(ms)) ms = 0;
        auto& g = self(c);
        const auto id = g.m_nextTimer++;
        Timer t{Clock::now() + std::chrono::milliseconds(std::int64_t(ms)), std::chrono::milliseconds(std::int64_t(ms)),
                repeating, web::ScopedValue(c, JS_DupValue(c, argv[0])), {}, {}};
        for (int i = 2; i < argc; ++i) t.args.emplace_back(c, JS_DupValue(c, argv[i]));
        g.m_timers.emplace(id, std::move(t));
        return JS_NewFloat64(c, double(id));
    }
    static JSValue jsSetTimeout(JSContext* c, JSValueConst, int argc, JSValueConst* argv) { return jsTimer(c, argc, argv, false); }
    static JSValue jsSetInterval(JSContext* c, JSValueConst, int argc, JSValueConst* argv) { return jsTimer(c, argc, argv, true); }
    static JSValue jsClearTimer(JSContext* c, JSValueConst, int argc, JSValueConst* argv) {
        double id = 0;
        if (argc >= 1 && JS_IsNumber(argv[0]) && JS_ToFloat64(c, &id, argv[0]) == 0) self(c).m_timers.erase(std::uint64_t(id));
        return JS_UNDEFINED;
    }
    static Json parseArg(JSContext* c, JSValueConst v) {
        try { return Json::parse(web::jsToString(c, v)); }
        catch (const Json::exception&) { return Json{{"ok", false}, {"error", "malformed guest message"}}; }
    }
    static JSValue jsEmit(JSContext* c, JSValueConst, int argc, JSValueConst* argv) {
        if (argc < 2) return JS_UNDEFINED;
        double id = 0;
        JS_ToFloat64(c, &id, argv[0]);
        auto& g = self(c);
        if (auto it = g.m_handlers.find(std::uint64_t(id)); it != g.m_handlers.end() && it->second.emit) {
            it->second.emit(parseArg(c, argv[1]));
        }
        return JS_UNDEFINED;
    }
    static JSValue jsEnd(JSContext* c, JSValueConst, int argc, JSValueConst* argv) {
        if (argc < 2) return JS_UNDEFINED;
        double id = 0;
        JS_ToFloat64(c, &id, argv[0]);
        self(c).finishHandler(std::uint64_t(id), parseArg(c, argv[1]));
        return JS_UNDEFINED;
    }

    void installGlobals() {
        JSContext* c = m_ctx.get();
        web::installTextEncoding(c);
        web::installUrl(c);
        web::installAbort(c);
        web::installStreams(c);
        web::installFormDataAndConsole(c);
        web::installCrypto(c);
        m_bridge->install(c);
        web::ScopedValue global(c, JS_GetGlobalObject(c));
        JS_SetPropertyStr(c, global.get(), "setTimeout", JS_NewCFunction(c, jsSetTimeout, "setTimeout", 2));
        JS_SetPropertyStr(c, global.get(), "setInterval", JS_NewCFunction(c, jsSetInterval, "setInterval", 2));
        JS_SetPropertyStr(c, global.get(), "clearTimeout", JS_NewCFunction(c, jsClearTimer, "clearTimeout", 1));
        JS_SetPropertyStr(c, global.get(), "clearInterval", JS_NewCFunction(c, jsClearTimer, "clearInterval", 1));
        web::ScopedValue host(c, JS_NewObject(c));
        JS_SetPropertyStr(c, host.get(), "emit", JS_NewCFunction(c, jsEmit, "emit", 2));
        JS_SetPropertyStr(c, host.get(), "end", JS_NewCFunction(c, jsEnd, "end", 2));
        web::ScopedValue sandbox(c, JS_NewObject(c));
        JS_SetPropertyStr(c, sandbox.get(), "start", JS_NewCFunctionMagic(c, jsSandbox, "start", 2, JS_CFUNC_generic_magic, 0));
        JS_SetPropertyStr(c, sandbox.get(), "step", JS_NewCFunctionMagic(c, jsSandbox, "step", 1, JS_CFUNC_generic_magic, 1));
        JS_SetPropertyStr(c, sandbox.get(), "resume", JS_NewCFunctionMagic(c, jsSandbox, "resume", 4, JS_CFUNC_generic_magic, 2));
        JS_SetPropertyStr(c, sandbox.get(), "close", JS_NewCFunctionMagic(c, jsSandbox, "close", 1, JS_CFUNC_generic_magic, 3));
        JS_SetPropertyStr(c, host.get(), "sandbox", sandbox.release());
        JS_SetPropertyStr(c, global.get(), "__host", host.release());
    }

    std::shared_ptr<Inbox> m_inbox;
    GuestHeap& m_heap;
    net::Client& m_net; // non-owning; Guest owns m_net and joins the guest thread first
    std::unique_ptr<JSRuntime, RuntimeDeleter> m_rt;
    std::unique_ptr<JSContext, ContextDeleter> m_ctx;
    std::unique_ptr<web::FetchBridge> m_bridge;
    std::map<std::uint64_t, Timer> m_timers;
    std::uint64_t m_nextTimer = 1;
    std::unordered_map<std::uint64_t, Handler> m_handlers;
    std::string m_broken;
    std::unordered_map<std::uint64_t, TurnSandbox> m_sandboxes;
    std::map<std::uint64_t, SessionRef> m_sessions;
    std::uint64_t m_nextSession = 1;
};

// Thread-safe. Owns the net client and the guest thread through shared worker
// state so the worker thread never captures raw `this` (native-rules #12).
// Joins the guest thread on destruction before destroying the net client.
class Guest {
public:
    Guest(std::filesystem::path bundle, std::shared_ptr<const net::EgressPolicy> policy, bool trackHeap)
        : m_state(std::make_shared<GuestState>()) {
        m_state->inbox = std::make_shared<Inbox>();
        net::ClientOptions netOpts;
        netOpts.maxConcurrent = 64;
        netOpts.useSystemProxy = false;
        netOpts.egress = std::move(policy);
        m_state->net = std::make_unique<net::Client>(std::move(netOpts));
        m_thread = std::thread([state = m_state, bundle = std::move(bundle), trackHeap] {
            setThreadRole(ThreadRole::HostLane);
            run(state, bundle, trackHeap);
        });
    }
    ~Guest() {
        {
            std::lock_guard lock(m_state->inbox->mutex);
            m_state->inbox->stopping = true;
        }
        m_state->inbox->halt.store(true);
        m_state->inbox->wake.notify_one();
        if (m_thread.joinable()) m_thread.join();
    }
    Guest(const Guest&) = delete;
    Guest& operator=(const Guest&) = delete;

    std::shared_ptr<Inbox> inbox() const { return m_state->inbox; }
    double startMs() const { return m_state->startMs.load(); }
    std::uint64_t heapBytes() const { return m_state->heap.bytes.load(std::memory_order_relaxed); }
    net::NetStats netStats() const { return m_state->net->stats(); }

private:
    // Thread-safe: inbox, net, startMs, and heap's atomic counters are
    // internally synchronized. Shared with the guest worker thread.
    struct GuestState {
        std::shared_ptr<Inbox> inbox;
        GuestHeap heap;
        std::atomic<double> startMs{0};
        std::unique_ptr<net::Client> net;
    };

    static void run(const std::shared_ptr<GuestState>& state,
                    const std::filesystem::path& bundle,
                    bool trackHeap) {
        std::string failure;
        std::optional<GuestThread> guest;
        try {
            guest.emplace(state->inbox, *state->net, trackHeap, state->heap);
            std::ifstream in(bundle, std::ios::binary);
            if (!in) {
                failure = "cannot read the provider guest bundle: " + bundle.string();
            } else {
                std::ostringstream ss;
                ss << in.rdbuf();
                const auto t0 = Clock::now();
                failure = guest->load(ss.str(), bundle.filename().string());
                state->startMs.store(std::chrono::duration<double, std::milli>(Clock::now() - t0).count());
            }
        } catch (const std::exception& e) {
            failure = e.what();
        }
        if (!failure.empty()) {
            std::cerr << "provider guest failed to start: " << failure << "\n";
            if (!guest) { state->inbox->failQueued(); return; }
            guest->markBroken(failure);
        }
        guest->loop();
        guest.reset();
        state->inbox->failQueued();
    }

    // Shared with the guest worker thread (native-rules #1, #12).
    std::shared_ptr<GuestState> m_state;
    std::thread m_thread;
};

// ---------------------------------------------------------------- ProviderHost

struct Offered {
    const char* id;
    const char* name;
    const char* keyName;
    std::vector<std::string> origins;
    std::vector<std::string> authHeaders; // the headers the vendor SDK puts the key in
};

// The providers of this slice and their fixed origins. The first origin is
// the one a user-set base URL replaces.
std::vector<Offered> offeredProviders() {
    return {
        {"openai", "OpenAI", "OPENAI_API_KEY", {"https://api.openai.com"}, {"authorization"}},
        {"anthropic", "Anthropic", "ANTHROPIC_API_KEY", {"https://api.anthropic.com"}, {"x-api-key"}},
        {"gemini", "Gemini", "GEMINI_API_KEY", {"https://generativelanguage.googleapis.com"}, {"x-goog-api-key"}},
        {"groq", "Groq", "GROQ_API_KEY", {"https://api.groq.com"}, {"authorization"}},
    };
}

Error guestError(const Json& end) {
    if (end.value("cancelled", false)) return detail::cancelled();
    Json err;
    try {
        const auto& raw = end.at("error");
        err = raw.is_string() ? Json::parse(raw.get<std::string>()) : raw;
    } catch (const Json::exception&) {
        err = Json{{"message", end.dump()}};
    }
    const int status = err.value("status", 0);
    std::string message = err.value("message", std::string("provider error"));
    if (status == 401 || status == 403) return {Errc::Unauthorized, message, {}};
    if (status == 429) return {Errc::Busy, message, {}, true};
    if (message.find("Refusing ") != std::string::npos) return {Errc::NotGranted, message, {}};
    if (status == 0) return {Errc::Offline, message, {}, true};
    return {Errc::Internal, message, {}};
}

const char* roleName(ChatMessage::Role role) {
    switch (role) {
    case ChatMessage::Role::System: return "system";
    case ChatMessage::Role::User: return "user";
    case ChatMessage::Role::Assistant: return "assistant";
    case ChatMessage::Role::Tool: return "tool";
    }
    return "user";
}

Json messagesJson(const std::vector<ChatMessage>& list) {
    Json messages = Json::array();
    for (const auto& m : list) {
        Json j{{"role", roleName(m.role)}, {"content", m.text}};
        if (!m.toolCallId.empty()) j["toolCallId"] = m.toolCallId;
        if (!m.toolCalls.empty()) {
            Json calls = Json::array();
            for (const auto& c : m.toolCalls) calls.push_back({{"id", c.id}, {"name", c.name}, {"args", c.argsJson}});
            j["toolCalls"] = std::move(calls);
        }
        messages.push_back(std::move(j));
    }
    return messages;
}

std::string requestJson(const ChatRequest& r) {
    Json messages = messagesJson(r.messages);
    Json tools = Json::array();
    for (const auto& t : r.tools) {
        tools.push_back({{"name", t.name}, {"description", t.description}, {"inputSchema", t.inputSchemaJson}});
    }
    Json out{{"providerId", r.providerId}, {"model", r.model}, {"messages", messages}, {"tools", tools}};
    if (r.maxTokens) out["maxTokens"] = *r.maxTokens;
    return out.dump();
}

std::string turnJson(const TurnRequest& r) {
    const auto names = [](const std::vector<GuestTool>& list) {
        Json out = Json::array();
        for (auto t : list) out.push_back(t == GuestTool::CodeAct ? "execute_code" : "web_fetch");
        return out;
    };
    Json hostTools = Json::array();
    for (const auto& t : r.hostTools) {
        hostTools.push_back({{"name", t.name}, {"description", t.description}, {"inputSchema", t.inputSchemaJson}});
    }
    return Json{{"providerId", r.providerId}, {"model", r.model}, {"system", r.system},
                {"history", messagesJson(r.history)}, {"userInput", r.userInput},
                {"tools", names(r.tools)}, {"needsApproval", names(r.needsApproval)},
                {"hostTools", std::move(hostTools)},
                {"maxIterations", r.maxIterations}, {"codeActTimeoutMs", r.codeActTimeoutMs}}.dump();
}

ChatMessage::Role roleFrom(const std::string& role) {
    if (role == "system") return ChatMessage::Role::System;
    if (role == "assistant") return ChatMessage::Role::Assistant;
    if (role == "tool") return ChatMessage::Role::Tool;
    return ChatMessage::Role::User;
}

std::vector<ChatMessage> messagesFrom(const Json& list) {
    std::vector<ChatMessage> out;
    if (!list.is_array()) return out;
    for (const auto& m : list) {
        ChatMessage msg{roleFrom(m.value("role", std::string("user"))), m.value("content", std::string()), {}, m.value("toolCallId", std::string())};
        if (auto calls = m.find("toolCalls"); calls != m.end() && calls->is_array()) {
            for (const auto& c : *calls) {
                msg.toolCalls.push_back({c.value("id", std::string()), c.value("name", std::string()), c.value("args", std::string("{}"))});
            }
        }
        out.push_back(std::move(msg));
    }
    return out;
}

ChatEnd endFrom(const Json& end) {
    ChatEnd e{end.value("inputTokens", std::uint64_t(0)), end.value("outputTokens", std::uint64_t(0)), std::nullopt, {}};
    if (end.contains("costUsd") && end["costUsd"].is_number()) e.costUsd = end["costUsd"].get<double>();
    if (end.contains("added")) e.added = messagesFrom(end["added"]);
    return e;
}

ChatChunk chunkFrom(const Json& j, std::uint64_t turnId) {
    ChatChunk c;
    const auto kind = j.value("kind", std::string("text"));
    if (kind == "approvalRequest") {
        c.kind = ChatChunk::Kind::ApprovalRequest;
        c.approval = {turnId, j.value("approvalId", std::string()), j.value("name", std::string()),
                      j.value("args", std::string("{}"))};
    } else if (kind == "hostToolCall") {
        c.kind = ChatChunk::Kind::HostToolCall;
        c.hostCall = {turnId, j.value("callId", std::string()), j.value("name", std::string()),
                      j.value("args", std::string("{}"))};
    } else if (kind == "toolResult") {
        c.kind = ChatChunk::Kind::ToolResult;
        c.toolResult = {j.value("id", std::string()), j.value("name", std::string()), j.value("result", std::string("null")),
                        j.value("isError", false)};
    } else if (kind == "toolCall") {
        c.kind = ChatChunk::Kind::ToolCall;
        c.toolCall = {j.value("id", std::string()), j.value("name", std::string()), j.value("args", std::string("{}"))};
    } else {
        c.kind = kind == "thinking" ? ChatChunk::Kind::Thinking : ChatChunk::Kind::Text;
        c.text = j.value("text", std::string());
    }
    return c;
}

// Immutable after open, except the policy's secrets (mutex-guarded). Shared by
// the Work lane jobs, which can run after a call returns.
struct Shared {
    std::shared_ptr<SecretSource> secrets;
    std::shared_ptr<net::EgressPolicy> policy;
    ProviderGrants grants;

    bool granted(std::string_view id) const {
        return std::ranges::find(grants.providerIds, id) != grants.providerIds.end();
    }
    // Work lane only. Reads the key into the egress policy.
    bool readKey(const Offered& p) const {
        std::optional<std::string> key = secrets ? secrets->read(p.keyName) : std::nullopt;
        const bool present = key && !key->empty();
        policy->setSecret(p.keyName, std::move(key));
        return present;
    }
};

std::vector<std::string> splitProtocols(const char* protocols) {
    std::vector<std::string> out;
    if (protocols == nullptr) return out;
    std::string_view sv(protocols);
    std::size_t pos = 0;
    while (pos < sv.size()) {
        const auto comma = sv.find(',', pos);
        const auto token = sv.substr(pos, comma == std::string_view::npos ? std::string_view::npos : comma - pos);
        if (!token.empty()) out.emplace_back(token);
        if (comma == std::string_view::npos) break;
        pos = comma + 1;
    }
    return out;
}

// Thread-safe. The Work lane and the guest are internally synchronized; the
// rest is immutable after construction.
class ProviderHostImpl final : public ProviderHost {
public:
    ProviderHostImpl(ProviderOptions options, ProviderGrants grants)
        : m_options(std::move(options)), m_grants(std::move(grants)), m_work(1) {
        net::EgressConfig cfg;
        cfg.publicMode = net::PublicEgressMode::PublicHttpsOnly;
        for (const auto& p : offeredProviders()) {
            // An ungranted provider gets no origin, base URL or key (D22).
            if (std::ranges::find(m_grants.providerIds, p.id) == m_grants.providerIds.end()) continue;
            net::OriginRule rule;
            rule.id = p.id;
            rule.origins = p.origins;
            if (auto it = m_options.baseUrls.find(p.id); it != m_options.baseUrls.end()) {
                rule.baseUrl = it->second;
            }
            rule.secretName = p.keyName;
            rule.authHeaders = p.authHeaders;
            rule.keyPlaceholder = std::string(net::kKeyPlaceholder);
            cfg.rules.push_back(std::move(rule));
        }
        const auto& pp = m_options.publicPolicy;
        cfg.allowedSchemes = splitProtocols(pp.protocols);
        if (pp.urlAllowed != nullptr) {
            cfg.urlAllowed = [fn = pp.urlAllowed](std::string_view url) {
                return fn(std::string(url));
            };
        }
        if (pp.addressAllowed != nullptr) {
            cfg.addressAllowed = [fn = pp.addressAllowed](const sockaddr* address) {
                return fn(address);
            };
        }
        auto policy = std::make_shared<net::EgressPolicy>(std::move(cfg));
        m_shared = std::make_shared<const Shared>(Shared{m_options.secrets, policy, m_grants});
        m_guest = std::make_unique<Guest>(m_options.guestBundle, std::move(policy), m_options.trackGuestHeap);
    }

    ProviderHostImpl(const ProviderHostImpl&) = delete;
    ProviderHostImpl& operator=(const ProviderHostImpl&) = delete;
    ~ProviderHostImpl() override {
        m_work.shutdown(Clock::now() + std::chrono::seconds(5));
        m_guest.reset();
    }

    Op<std::vector<ProviderInfo>> listProviders() override {
        return m_work.submit<std::vector<ProviderInfo>>(Priority::Interactive, [shared = m_shared](std::stop_token) {
            std::vector<ProviderInfo> out;
            for (const auto& p : offeredProviders()) {
                if (!shared->granted(p.id)) continue;
                const bool configured = shared->readKey(p);
                out.push_back({p.id, p.name, {Capability::Chat}, configured, configured ? "" : "no key", p.keyName});
            }
            return Result<std::vector<ProviderInfo>>(std::move(out));
        });
    }

    Op<std::vector<ModelInfo>> listModels(Capability capability) override {
        Completion<std::vector<ModelInfo>> done;
        auto op = done.operation();
        if (capability != Capability::Chat || !m_grants.providerChat) {
            done.complete(Error{Errc::NotGranted, "no provider grant for this capability", {}});
            return op;
        }
        auto inbox = m_guest->inbox();
        const auto id = m_nextId.fetch_add(1);
        auto posted = m_work.post(Priority::Interactive, [shared = m_shared, done, inbox, id](std::stop_token) {
            Json ids = Json::array();
            for (const auto& p : offeredProviders()) {
                if (shared->granted(p.id) && shared->readKey(p)) ids.push_back(p.id);
            }
            const bool ok = inbox->post([done, id, ids](GuestThread& g) {
                g.call("listModels", id, ids.dump(), Handler{{}, [done](Json end) {
                    if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                    std::vector<ModelInfo> models;
                    for (const auto& m : end["models"]) {
                        models.push_back({m.value("providerId", std::string()), m.value("id", std::string()),
                                          m.value("name", std::string()), {Capability::Chat}});
                    }
                    done.complete(std::move(models));
                }});
            }, [done] { done.complete(Error{Errc::Internal, "the provider guest is not running", {}}); });
            if (!ok) done.complete(Error{Errc::Internal, "the provider guest is not running", {}});
        });
        if (!posted) done.complete(posted.error());
        return op;
    }

    Op<void> checkKey(std::string keyName) override {
        Completion<void> done;
        auto op = done.operation();
        std::optional<Offered> offered;
        for (auto& p : offeredProviders()) {
            if (p.keyName == keyName && m_shared->granted(p.id)) offered = std::move(p);
        }
        if (!offered) {
            done.complete(Error{Errc::NotFound, "no granted provider uses the key " + keyName, keyName});
            return op;
        }
        auto inbox = m_guest->inbox();
        const auto id = m_nextId.fetch_add(1);
        auto posted = m_work.post(Priority::Interactive, [shared = m_shared, done, inbox, id, p = *offered](std::stop_token) {
            if (!shared->readKey(p)) {
                done.complete(Error{Errc::NotFound, std::string("no key stored for ") + p.keyName, p.keyName});
                return;
            }
            const auto notRunning = [done] { done.complete(Error{Errc::Internal, "the provider guest is not running", {}}); };
            const bool ok = inbox->post([done, id, providerId = std::string(p.id)](GuestThread& g) {
                g.call("checkKey", id, Json{{"providerId", providerId}}.dump(), Handler{{}, [done](Json end) {
                    if (!end.value("ok", false)) { done.complete(guestError(end)); return; }
                    const int status = end.value("status", 0);
                    if (status >= 200 && status < 300) done.complete(Result<void>());
                    else if (status == 401 || status == 403) done.complete(Error{Errc::Unauthorized, "the vendor refused the key", {}});
                    else if (status == 429) done.complete(Error{Errc::Busy, "the vendor limits requests", {}, true});
                    else done.complete(Error{Errc::Internal, "the vendor answered status " + std::to_string(status), {}});
                }});
            }, notRunning);
            if (!ok) notRunning();
        });
        if (!posted) done.complete(posted.error());
        return op;
    }

    ChatStream chat(ChatRequest request) override {
        auto json = requestJson(request);
        return start("chat", request.providerId, request.priority, std::move(json), nullptr);
    }

    ChatStream runTurn(TurnRequest request) override {
        auto json = turnJson(request);
        return start("turn", request.providerId, request.priority, std::move(json),
                     std::make_shared<std::atomic<bool>>(false));
    }

private:
    // Starts a streamed guest call. `sandboxCancel` non-null: an agent turn,
    // whose flag a cancel sets at once to stop a running CodeAct action.
    ChatStream start(const char* method, const std::string& providerId, Priority priority, std::string json,
                     std::shared_ptr<std::atomic<bool>> sandboxCancel) {
        auto state = std::make_shared<detail::ChatState>();
        ChatStream stream(state);
        if (!m_grants.providerChat || !m_shared->granted(providerId)) {
            state->finish(Error{Errc::NotGranted, "no chat grant for provider " + providerId, providerId});
            return stream;
        }
        const auto offered = find(providerId);
        if (!offered) {
            state->finish(Error{Errc::Unsupported, "provider not offered: " + providerId, providerId});
            return stream;
        }
        const auto id = m_nextId.fetch_add(1);
        std::weak_ptr<Inbox> weakInbox = m_guest->inbox();
        {
            std::lock_guard lock(state->mutex);
            state->cancelGuest = [weakInbox, id, sandboxCancel] {
                if (sandboxCancel) sandboxCancel->store(true);
                if (auto inbox = weakInbox.lock()) {
                    inbox->post([id](GuestThread& g) {
                        g.dropHandler(id);
                        g.call("cancel", id, {}, {});
                    });
                }
            };
        }
        std::weak_ptr<detail::ChatState> weak = state;
        auto posted = m_work.post(priority, [shared = m_shared, weak, weakInbox, id, p = *offered, json = std::move(json), method, sandboxCancel](std::stop_token) {
            auto s = weak.lock();
            if (!s) return;
            if (!shared->readKey(p)) {
                s->finish(Error{Errc::Unauthorized, std::string("no key for provider ") + p.id, p.id});
                return;
            }
            auto inbox = weakInbox.lock();
            const bool ok = inbox && inbox->post([weak, id, json, method, sandboxCancel](GuestThread& g) {
                auto live = weak.lock();
                if (!live) return;
                {
                    std::lock_guard lock(live->mutex);
                    if (live->end) return;
                }
                if (sandboxCancel) g.beginTurn(id, sandboxCancel);
                g.call(method, id, json, Handler{
                    [weak, id](Json chunk) { if (auto st = weak.lock()) st->push(chunkFrom(chunk, id)); },
                    [weak](Json end) {
                        auto st = weak.lock();
                        if (!st) return;
                        if (!end.value("ok", false)) { st->finish(guestError(end)); return; }
                        st->finish(endFrom(end));
                    }});
            }, [weak] {
                if (auto st = weak.lock()) st->finish(Error{Errc::Internal, "the provider guest is not running", {}});
            });
            if (!ok) s->finish(Error{Errc::Internal, "the provider guest is not running", {}});
        });
        if (!posted) state->finish(posted.error());
        return stream;
    }

public:
    Result<void> answerApproval(std::uint64_t turnId, std::string approvalId, bool approved) override {
        auto json = Json{{"approvalId", std::move(approvalId)}, {"approved", approved}}.dump();
        const bool posted = m_guest->inbox()->post([turnId, json = std::move(json)](GuestThread& g) {
            g.call("approve", turnId, json, {});
        });
        if (!posted) return Error{Errc::Internal, "the provider guest is not running", {}};
        return {};
    }

    Result<void> answerHostTool(std::uint64_t turnId, std::string callId, std::string resultJson,
                                bool isError) override {
        auto json = Json{{"callId", std::move(callId)}, {"result", std::move(resultJson)}, {"isError", isError}}.dump();
        const bool posted = m_guest->inbox()->post([turnId, json = std::move(json)](GuestThread& g) {
            g.call("toolResult", turnId, json, {});
        });
        if (!posted) return Error{Errc::Internal, "the provider guest is not running", {}};
        return {};
    }

    Op<Embeddings> embed(EmbeddingRequest) override {
        Completion<Embeddings> done;
        done.complete(Error{Errc::Unsupported, "embed is not in this version", {}});
        return done.operation();
    }

    ProviderGuestStats stats() override {
        const net::NetStats n = m_guest->netStats();
        return {m_guest->startMs(), m_guest->heapBytes(), n.requests, n.refused, n.socketsClosed, n.pausedCount};
    }

    Result<bool> guestHeapContains(std::string needle) override {
        Completion<bool> done;
        auto op = done.operation();
        const bool live = m_guest->inbox()->post([done, needle = std::move(needle)](GuestThread& g) {
            JS_RunGC(JS_GetRuntime(g.ctx()));
            if (!g.heap().track) { done.complete(Error{Errc::Invalid, "trackGuestHeap is off", {}}); return; }
            for (const auto& [p, n] : g.heap().live) {
                std::string_view block(static_cast<const char*>(p), n);
                if (block.find(needle) != std::string_view::npos) { done.complete(true); return; }
            }
            done.complete(false);
        }, [done] { done.complete(Error{Errc::Internal, "the provider guest is not running", {}}); });
        if (!live) return Error{Errc::Internal, "the provider guest is not running", {}};
        return std::move(op).wait();
    }

private:
    static std::optional<Offered> find(std::string_view id) {
        for (auto& p : offeredProviders()) {
            if (p.id == id) return p;
        }
        return std::nullopt;
    }
    const ProviderOptions m_options;
    const ProviderGrants m_grants;
    std::shared_ptr<const Shared> m_shared;
    Lane m_work;
    std::unique_ptr<Guest> m_guest;
    std::atomic<std::uint64_t> m_nextId{1};
};

} // namespace

namespace web {
HostServices& hostServices(JSContext* ctx) { return *static_cast<HostServices*>(JS_GetContextOpaque(ctx)); }
}

namespace providers {
Result<std::unique_ptr<ProviderHost>> open(ProviderOptions options, ProviderGrants grants) {
    if (options.guestBundle.empty()) return Error{Errc::Invalid, "ProviderOptions::guestBundle is empty", {}};
    try {
        return std::unique_ptr<ProviderHost>(std::make_unique<ProviderHostImpl>(std::move(options), std::move(grants)));
    } catch (const std::exception& e) {
        return Error{Errc::Internal, e.what(), {}};
    }
}
}

} // namespace nodetool
