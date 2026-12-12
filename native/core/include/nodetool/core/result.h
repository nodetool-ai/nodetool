#pragma once

#include <cassert>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <thread>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool {

// Immutable values, safe to hand to another thread.
enum class Errc : std::uint8_t {
    NotFound, Conflict, NotGranted, Invalid, Cancelled, Timeout, Offline, Unauthorized,
    SignedOut, WrongServer, SchemaMismatch, Busy, Corrupt, Unsupported, WrongThread,
    ServerOwnsFolder, Internal,
    // The provider sidecar did not start or stopped. Error::subject holds the path of sidecar.log.
    SidecarFailed
};

// Immutable after handoff.
struct Error {
    Errc code = Errc::Internal;
    std::string message;
    std::string subject;
    bool retryable = false;
    // Invalid from a save the server refused for undeclared keys: those document paths.
    std::vector<std::string> unknownFields = {};
    // Busy from a rate limit: milliseconds until the call can succeed. 0 when unknown.
    std::int64_t retryAfterMs = 0;
};

// One owning thread until moved to another thread.
template<class T> class [[nodiscard]] Result {
public:
    Result(T value) : m_result(std::move(value)) {}
    Result(Error error) : m_result(std::move(error)) {}
    bool has_value() const noexcept { return std::holds_alternative<T>(m_result); }
    explicit operator bool() const noexcept { return has_value(); }
    T& value() & { return std::get<T>(m_result); }
    const T& value() const & { return std::get<T>(m_result); }
    T&& value() && { return std::get<T>(std::move(m_result)); }
    const Error& error() const { return std::get<Error>(m_result); }
private:
    std::variant<T, Error> m_result;
};

// One owning thread until handoff.
template<> class [[nodiscard]] Result<void> {
public:
    Result() = default;
    Result(Error error) : m_error(std::move(error)) {}
    bool has_value() const noexcept { return !m_error; }
    explicit operator bool() const noexcept { return has_value(); }
    void value() const { if (m_error) throw std::bad_variant_access(); }
    const Error& error() const {
        if (!m_error) throw std::bad_variant_access();
        return *m_error;
    }
private:
    std::optional<Error> m_error;
};

// Immutable shared storage: producers and consumers have independent lifetimes.
class Bytes {
public:
    Bytes() = default;
    explicit Bytes(std::vector<std::byte> owned) {
        auto bytes = std::make_shared<const std::vector<std::byte>>(std::move(owned));
        m_view = *bytes;
        m_owner = std::move(bytes);
    }
    static Bytes adopt(std::shared_ptr<const void> owner, std::span<const std::byte> view) noexcept {
        Bytes bytes;
        bytes.m_owner = std::move(owner);
        bytes.m_view = view;
        return bytes;
    }
    std::span<const std::byte> view() const noexcept { return m_view; }
    std::size_t size() const noexcept { return m_view.size(); }
    bool empty() const noexcept { return m_view.empty(); }
private:
    std::shared_ptr<const void> m_owner;
    std::span<const std::byte> m_view;
};

// Immutable scheduling and calling-thread tags.
enum class Priority : std::uint8_t { Interactive, Default, Background };
enum class ThreadRole : std::uint8_t { Worker, Ui, Render, Realtime, HostLane };
void setThreadRole(ThreadRole role) noexcept;
namespace detail { ThreadRole threadRole() noexcept; }

// Thread-safe post. Construct on the callback thread, or override callbackThread.
// A receiver must drop queued functions when its destination dies.
class Receiver {
public:
    virtual ~Receiver() = default;
    virtual void post(std::function<void()> fn) = 0;
    virtual std::thread::id callbackThread() const noexcept { return m_thread; }
    bool isCurrentThread() const noexcept { return callbackThread() == std::this_thread::get_id(); }
private:
    const std::thread::id m_thread = std::this_thread::get_id();
};

namespace detail {
inline Error cancelled() { return {Errc::Cancelled, "operation cancelled", {}}; }

// Thread-safe operation flags. mutex guards callback state and the result in State.
struct TaskState {
    virtual ~TaskState() = default;
    virtual void cancel(bool silence) = 0;
    virtual void fail(Error error) = 0;
    virtual bool pending() const = 0;
    virtual void assertReceiverThread() const = 0;
};
} // namespace detail

// One owning thread, the receiver's callback thread. Destruction silences delivery.
class [[nodiscard]] Task {
public:
    Task() = default;
    explicit Task(std::shared_ptr<detail::TaskState> state) : m_state(std::move(state)) {}
    Task(const Task&) = delete;
    Task& operator=(const Task&) = delete;
    Task(Task&&) noexcept = default;
    Task& operator=(Task&& other) noexcept {
        if (this != &other) { reset(); m_state = std::move(other.m_state); }
        return *this;
    }
    ~Task() { reset(); }
    void cancel() { if (m_state) m_state->cancel(false); }
    bool pending() const noexcept { return m_state && m_state->pending(); }
private:
    void reset() {
        if (m_state) { m_state->assertReceiverThread(); m_state->cancel(true); }
    }
    // Delivery and the Task independently keep cancellation state alive.
    std::shared_ptr<detail::TaskState> m_state;
};

// One owning thread, the receiver callback thread. Posted deliveries check a weak lifetime.
class [[nodiscard]] Subscription {
public:
    Subscription() = default;
    explicit Subscription(std::shared_ptr<void> lifetime) : m_lifetime(std::move(lifetime)) {}
    Subscription(const Subscription&) = delete;
    Subscription& operator=(const Subscription&) = delete;
    Subscription(Subscription&&) noexcept = default;
    Subscription& operator=(Subscription&&) noexcept = default;
    ~Subscription() = default;
private:
    // The store only holds weak references, so this is the delivery lifetime owner.
    std::shared_ptr<void> m_lifetime;
};

namespace detail {
// Thread-safe, mutex guards every field except the independently synchronized stop source.
// Completion, Op, Task and a queued thunk need independent lifetimes.
template<class T> struct OpState final : TaskState, std::enable_shared_from_this<OpState<T>> {
    mutable std::mutex mutex;
    std::condition_variable_any changed;
    std::stop_source stop;
    std::optional<Result<T>> result;
    std::weak_ptr<Receiver> receiver;
    std::thread::id callbackThread;
    std::function<void(Result<T>)> done;
    bool cancelRequested = false;
    bool silenced = false;
    bool posted = false;
    bool delivered = false;

    void postReady() {
        std::shared_ptr<Receiver> on;
        std::function<void(Result<T>)> dropped;
        {
            std::lock_guard lock(mutex);
            if (!result || !done || posted || silenced) return;
            posted = true;
            on = receiver.lock();
            if (!on) { dropped = std::exchange(done, {}); delivered = true; }
        }
        if (!on) return;
        auto state = this->shared_from_this();
        auto handlePostFailure = [&] {
            std::function<void(Result<T>)> failedDone;
            {
                std::lock_guard lock(mutex);
                posted = false;
                if (!delivered) {
                    silenced = true;
                    failedDone = std::exchange(done, {});
                }
            }
        };
        try {
            on->post([state] {
                std::function<void(Result<T>)> callback;
                std::optional<Result<T>> value;
                {
                    std::lock_guard lock(state->mutex);
                    auto receiver = state->receiver.lock();
                    if (state->silenced || !receiver || state->delivered) return;
                    assert(receiver->isCurrentThread());
                    state->delivered = true;
                    callback = std::move(state->done);
                    if (state->cancelRequested) value.emplace(cancelled());
                    else value.emplace(std::move(*state->result));
                }
                callback(std::move(*value));
            });
        } catch (const std::exception& error) {
            std::fprintf(stderr, "nodetool::core: receiver->post threw: %s\n", error.what());
            handlePostFailure();
        } catch (...) {
            std::fprintf(stderr, "nodetool::core: receiver->post threw an unknown exception\n");
            handlePostFailure();
        }
    }
    void complete(Result<T> value) {
        {
            std::lock_guard lock(mutex);
            if (result || silenced) return;
            result.emplace(std::move(value));
        }
        changed.notify_all();
        postReady();
    }
    void abandon() noexcept {
        // The callback and result end after the unlock: their captures, such as the last
        // media lease, may complete another operation or this one.
        std::function<void(Result<T>)> dropped;
        std::optional<Result<T>> value;
        {
            std::lock_guard lock(mutex);
            cancelRequested = true;
            silenced = true;
            dropped = std::exchange(done, {});
            value = std::exchange(result, std::nullopt);
        }
        stop.request_stop();
    }
    void cancel(bool silence) override {
        if (silence) { abandon(); return; }
        std::function<void(Result<T>)> dropped;
        {
            std::lock_guard lock(mutex);
            cancelRequested = true;
            silenced = silenced || silence;
            if (silenced) dropped = std::exchange(done, {});
        }
        complete(cancelled());
        stop.request_stop();
    }
    void fail(Error error) override { complete(std::move(error)); }
    bool pending() const override {
        std::lock_guard lock(mutex);
        return !delivered && !silenced && !receiver.expired();
    }
    void assertReceiverThread() const override {
#ifndef NDEBUG
        std::shared_ptr<Receiver> on;
        std::thread::id fallback;
        {
            std::lock_guard lock(mutex);
            on = receiver.lock();
            fallback = callbackThread;
        }
        const auto expected = on ? on->callbackThread() : fallback;
        assert(expected == std::this_thread::get_id());
#endif
    }
};
} // namespace detail

template<class T> class Completion;

// One owning thread. Consumed exactly once by wait or then.
template<class T> class [[nodiscard]] Op {
public:
    Op(const Op&) = delete;
    Op& operator=(const Op&) = delete;
    Op(Op&&) noexcept = default;
    Op& operator=(Op&& other) noexcept {
        if (this != &other) { if (m_state) m_state->abandon(); m_state = std::move(other.m_state); }
        return *this;
    }
    ~Op() { if (m_state) m_state->abandon(); }
    Result<T> wait(std::stop_token stop = {}) && {
        auto state = std::move(m_state);
        assert(detail::threadRole() == ThreadRole::Worker);
        if (detail::threadRole() != ThreadRole::Worker) {
            state->cancel(true);
            return Error{Errc::WrongThread, "wait requires a worker thread", {}};
        }
        std::unique_lock lock(state->mutex);
        (void)state->changed.wait(lock, stop, [&] { return state->result.has_value(); });
        if (auto& result = state->result) return std::move(*result);
        lock.unlock();
        state->abandon();
        return detail::cancelled();
    }
    Task then(std::shared_ptr<Receiver> on, std::function<void(Result<T>)> done) && {
        auto state = std::move(m_state);
        {
            std::lock_guard lock(state->mutex);
            state->receiver = on;
            state->callbackThread = on ? on->callbackThread() : std::this_thread::get_id();
            state->done = std::move(done);
        }
        state->postReady();
        return Task(std::move(state));
    }
    // For module internals: runs `done` on the thread that completes the operation.
    // `done` must not block. The returned state cancels the operation.
    std::weak_ptr<detail::TaskState> forward(std::function<void(Result<T>)> done) && {
        // Thread-safe: runs each function at once on the posting thread.
        class Inline final : public Receiver {
        public:
            void post(std::function<void()> fn) override { fn(); }
            std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
        };
        auto state = std::move(m_state);
        // The pending callback keeps the receiver alive, the state holds it weakly.
        auto on = std::make_shared<Inline>();
        {
            std::lock_guard lock(state->mutex);
            state->receiver = on;
            state->done = [on, done = std::move(done)](Result<T> value) { done(std::move(value)); };
        }
        std::weak_ptr<detail::TaskState> weak = state;
        state->postReady();
        return weak;
    }
private:
    friend class Completion<T>;
    explicit Op(std::shared_ptr<detail::OpState<T>> state) : m_state(std::move(state)) {}
    // Producer and consumer can end in either order.
    std::shared_ptr<detail::OpState<T>> m_state;
};

// Thread-safe producer endpoint. Copies share one mutex-guarded completion.
template<class T> class Completion {
public:
    Completion() : m_state(std::make_shared<detail::OpState<T>>()) {}
    Op<T> operation() const { return Op<T>(m_state); }
    void complete(Result<T> value) const { m_state->complete(std::move(value)); }
    void cancel() const { m_state->cancel(false); }
    std::stop_token stopToken() const noexcept { return m_state->stop.get_token(); }
    std::weak_ptr<detail::TaskState> weakState() const noexcept { return m_state; }
private:
    std::shared_ptr<detail::OpState<T>> m_state;
};

} // namespace nodetool
