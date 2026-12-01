#pragma once
// A blocking call that its caller can stop waiting for (RT-R1). An occluded
// Wayland Fifo surface can block wgpuSurfaceGetCurrentTexture indefinitely,
// so the presenter runs that call here and times out instead.
#include <chrono>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <utility>

namespace nt::realtime {

// Thread affinity: `tryRun`, `waitIdle`, `busy` and the destructor run on one
// owner thread (the render thread). A helper thread runs `call`, and runs
// `discard` for a result that arrives after the owner left. The two share
// `State` through a shared_ptr, guarded by `State::mutex`: a call that never
// returns cannot outlive what it touches, because `State` owns `call` and
// `discard` and their captures. The helper thread is detached. The
// destructor never waits for it, so dropping a BoundedCall whose call blocks
// returns at once, and the helper ends when the call returns.
template <typename Result>
class BoundedCall {
public:
    using Call = std::function<Result()>;
    using Discard = std::function<void(Result&)>;

    BoundedCall(Call call, Discard discard) : m_state(std::make_shared<State>()) {
        m_state->call = std::move(call);
        m_state->discard = std::move(discard);
        std::thread([state = m_state] { run(*state); }).detach();
    }
    ~BoundedCall() {
        std::optional<Result> dropped;
        {
            const std::lock_guard lock(m_state->mutex);
            m_state->stop = true;
            dropped = std::exchange(m_state->result, std::nullopt);
        }
        m_state->cv.notify_all();
        if (dropped) { m_state->discard(*dropped); }
    }
    BoundedCall(const BoundedCall&) = delete;
    BoundedCall& operator=(const BoundedCall&) = delete;
    BoundedCall(BoundedCall&&) = delete;
    BoundedCall& operator=(BoundedCall&&) = delete;

    // Hands out a result that arrived after an earlier timeout, or starts the
    // call when none runs, and waits up to `timeout` for it. True with `out`
    // set when a result arrived.
    bool tryRun(std::chrono::milliseconds timeout, Result& out) {
        std::unique_lock lock(m_state->mutex);
        if (!m_state->result && !m_state->requested) {
            m_state->requested = true;
            m_state->cv.notify_all();
        }
        m_state->cv.wait_for(lock, timeout, [this] { return m_state->result.has_value(); });
        std::optional<Result> ready = std::exchange(m_state->result, std::nullopt);
        if (!ready) { return false; }
        out = std::move(*ready);
        return true;
    }
    // Waits up to `timeout` for a running call to return, and discards a
    // result that was not handed out. True when no call runs.
    bool waitIdle(std::chrono::milliseconds timeout) {
        std::optional<Result> dropped;
        bool idle = false;
        {
            std::unique_lock lock(m_state->mutex);
            idle = m_state->cv.wait_for(lock, timeout, [this] { return !m_state->requested; });
            dropped = std::exchange(m_state->result, std::nullopt);
        }
        if (dropped) { m_state->discard(*dropped); }
        return idle;
    }
    // True while a call runs.
    bool busy() const {
        const std::lock_guard lock(m_state->mutex);
        return m_state->requested;
    }

private:
    struct State {
        mutable std::mutex mutex;
        std::condition_variable cv;
        bool requested = false; // a call runs or waits to run
        bool stop = false;
        std::optional<Result> result;
        Call call;
        Discard discard;
    };

    // Helper thread.
    static void run(State& state) {
        for (;;) {
            {
                std::unique_lock lock(state.mutex);
                state.cv.wait(lock, [&state] { return state.stop || state.requested; });
                if (state.stop) { return; }
            }
            Result result = state.call();
            {
                std::unique_lock lock(state.mutex);
                state.requested = false;
                if (!state.stop) {
                    state.result = std::move(result);
                    lock.unlock();
                    state.cv.notify_all();
                    continue;
                }
            }
            state.discard(result);
            return;
        }
    }

    std::shared_ptr<State> m_state;
};

} // namespace nt::realtime
