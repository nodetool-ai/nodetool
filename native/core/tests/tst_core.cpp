#include "nodetool/core/lane.h"
#include "nodetool/core/stop_link.h"
#include "nodetool/core/detail/thread_role.h"
#include "nodetool/core/detail/tsan.h"

#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <deque>
#include <future>
#include <iostream>
#include <stdexcept>
#include <thread>

using namespace nodetool;
using namespace std::chrono_literals;
namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }

// Thread-safe post queue. drain and destruction run on its constructing thread.
class Queue final : public Receiver {
public:
    void post(std::function<void()> fn) override { std::lock_guard lock(m_mutex); m_queue.push_back(std::move(fn)); }
    void drain() {
        std::deque<std::function<void()>> queue;
        { std::lock_guard lock(m_mutex); queue.swap(m_queue); }
        for (auto& fn : queue) fn();
    }
private:
    std::mutex m_mutex;
    std::deque<std::function<void()>> m_queue;
};

// Thread-safe gate. Signals arrival and blocks until the test releases it.
struct Gate {
    std::promise<void> entered;
    std::promise<void> release;
    std::shared_future<void> released = release.get_future().share();
    Result<int> run(std::stop_token) { entered.set_value(); released.wait(); return 1; }
};

void callbacks() {
    auto receiver = std::make_shared<Queue>();
    Completion<int> producer;
    int count = 0;
    auto task = producer.operation().then(receiver, [&](Result<int> result) {
        require(result && result.value() == 42, "wrong callback value"); ++count;
    });
    producer.complete(42);
    producer.complete(7);
    receiver->drain();
    receiver->drain();
    require(count == 1 && !task.pending(), "callback must run once");
    Completion<void> unit;
    int unitCalls = 0;
    auto unitTask = unit.operation().then(receiver, [&](Result<void> result) { require(bool(result), "void result"); ++unitCalls; });
    unit.complete({});
    receiver->drain();
    require(unitCalls == 1, "void completion");
    Completion<int> failed;
    auto failedTask = failed.operation().then(receiver, [&](Result<int> result) {
        require(!result && result.error().code == Errc::Offline, "callback lost error"); ++count;
    });
    failed.complete(Error{Errc::Offline, "offline", {}});
    receiver->drain();
    require(count == 2, "error completion missing");
}

void silence() {
    auto receiver = std::make_shared<Queue>();
    Completion<int> producer;
    int count = 0;
    {
        auto task = producer.operation().then(receiver, [&](Result<int>) { ++count; });
        producer.complete(42);
    }
    receiver->drain();
    require(count == 0 && producer.stopToken().stop_requested(), "destroyed Task delivered");
}

void cancel() {
    auto receiver = std::make_shared<Queue>();
    for (bool ready : {false, true}) {
        Completion<int> producer;
        int count = 0;
        auto task = producer.operation().then(receiver, [&](Result<int> result) {
            require(!result && result.error().code == Errc::Cancelled, "cancel must deliver Cancelled"); ++count;
        });
        if (ready) producer.complete(42);
        task.cancel();
        task.cancel();
        producer.complete(42);
        receiver->drain();
        require(count == 1, "cancel callback once");
    }
}

void receiverGone() {
    Completion<int> producer;
    int count = 0;
    // Transfer a posted thunk out of the receiver to simulate a destination dying.
    std::function<void()> posted;
    // Test-thread only, copies the thunk into storage owned by this test.
    class Capture final : public Receiver {
    public:
        explicit Capture(std::function<void()>& slot) : m_slot(slot) {}
        void post(std::function<void()> fn) override { m_slot = std::move(fn); }
    private:
        std::function<void()>& m_slot;
    };
    auto receiver = std::make_shared<Capture>(posted);
    auto task = producer.operation().then(receiver, [&](Result<int>) { ++count; });
    producer.complete(42);
    require(bool(posted), "callback not posted");
    receiver.reset();
    posted();
    require(count == 0 && !task.pending(), "dead receiver delivered");
}

void waitStop() {
    Completion<int> producer;
    std::stop_source stop;
    std::promise<void> waiting;
    auto started = waiting.get_future();
    auto worker = std::async(std::launch::async, [op = producer.operation(), &waiting, token = stop.get_token()]() mutable {
        waiting.set_value();
        return std::move(op).wait(token);
    });
    started.wait();
    require(worker.wait_for(5ms) == std::future_status::timeout, "wait did not block");
    auto start = std::chrono::steady_clock::now();
    stop.request_stop();
    require(worker.wait_until(start + 20ms) == std::future_status::ready, "wait stop exceeded 20 ms");
    auto result = worker.get();
    require(!result && result.error().code == Errc::Cancelled, "wait stop result");
    std::cout << "wait stop us=" << std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - start).count() << '\n';
    producer.complete(42);
}

void priority() {
    Lane lane(1);
    auto gate = std::make_shared<Gate>();
    auto running = lane.submit<int>(Priority::Default, [gate](auto stop) { return gate->run(stop); });
    gate->entered.get_future().wait();
    std::vector<int> order;
    std::vector<Op<int>> ops;
    for (auto [priority, value] : {std::pair{Priority::Background, 5}, {Priority::Default, 3},
                                  {Priority::Interactive, 1}, {Priority::Default, 4}, {Priority::Interactive, 2}}) {
        ops.push_back(lane.submit<int>(priority, [&, value](auto) -> Result<int> { order.push_back(value); return value; }));
    }
    gate->release.set_value();
    require(bool(std::move(running).wait()), "gate result");
    for (auto& op : ops) require(bool(std::move(op).wait()), "priority result");
    require(order == std::vector<int>({1, 2, 3, 4, 5}), "priority or FIFO order");
    require(lane.shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "priority shutdown");
}

void reserved() {
    Lane lane(2);
    auto gate = std::make_shared<Gate>();
    auto running = lane.submit<int>(Priority::Background, [gate](auto stop) { return gate->run(stop); });
    gate->entered.get_future().wait();
    std::atomic<bool> backgroundStarted{false};
    auto queued = lane.submit<int>(Priority::Background, [&](auto) -> Result<int> { backgroundStarted = true; return 2; });
    auto interactive = lane.submit<int>(Priority::Interactive, [](auto) -> Result<int> {
        require(detail::threadRole() == ThreadRole::HostLane, "lane role missing"); return 3;
    });
    require(std::move(interactive).wait().value() == 3, "reserved worker unavailable");
    std::this_thread::sleep_for(5ms);
    const bool reserved = !backgroundStarted.load();
    gate->release.set_value();
    (void)std::move(running).wait();
    (void)std::move(queued).wait();
    require(lane.shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "reserved shutdown");
    require(reserved, "background took last free thread");
    require(Lane::workThreads(1) == 2 && Lane::workThreads(6) == 3 && Lane::workThreads(128) == 4, "work thread sizing");
}

void busy() {
    Lane lane(1);
    auto gate = std::make_shared<Gate>();
    auto running = lane.submit<int>(Priority::Default, [gate](auto stop) { return gate->run(stop); });
    gate->entered.get_future().wait();
    std::vector<Op<int>> ops;
    for (int i = 0; i < 256; ++i) ops.push_back(lane.submit<int>(Priority::Background, [](auto) -> Result<int> { return 1; }));
    auto background = lane.submit<int>(Priority::Background, [](auto) -> Result<int> { return 1; });
    require(std::move(background).wait().error().code == Errc::Busy, "background limit");
    for (int i = 256; i < 1024; ++i) ops.push_back(lane.submit<int>(Priority::Default, [](auto) -> Result<int> { return 1; }));
    for (auto priority : {Priority::Default, Priority::Interactive}) {
        auto rejected = lane.submit<int>(priority, [](auto) -> Result<int> { return 1; });
        require(std::move(rejected).wait().error().code == Errc::Busy, "hard queue limit");
    }
    lane.stop();
    for (auto& op : ops) require(std::move(op).wait().error().code == Errc::Cancelled, "queued stop");
    gate->release.set_value();
    require(std::move(running).wait().error().code == Errc::Cancelled, "running stop");
    require(lane.shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "busy shutdown");
    require(lane.submit<int>(Priority::Interactive, [](auto) -> Result<int> { return 0; }).wait().error().code == Errc::Cancelled, "admitted after stop");
}

void uiSubmit() {
    Lane lane(2);
    auto receiver = std::make_shared<Queue>();
    setThreadRole(ThreadRole::Ui);
    const auto start = std::chrono::steady_clock::now();
    auto task = lane.submit<int>(Priority::Interactive, [](auto) -> Result<int> { return 1; })
        .then(receiver, [](Result<int> result) { require(bool(result), "UI delivery failed"); });
    const auto elapsed = std::chrono::steady_clock::now() - start;
    setThreadRole(ThreadRole::Worker);
    require(lane.shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "UI shutdown");
    // Shutdown may cancel the operation. Silence it before draining.
    task = Task{};
    receiver->drain();
    std::cout << "UI submit+then us=" << std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() << '\n';
    require(elapsed <= 200us, "T6 UI submission exceeded 0.2 ms");
}

void bytes() {
    auto storage = std::make_shared<const std::vector<std::byte>>(3, std::byte{7});
    auto bytes = Bytes::adopt(storage, *storage);
    storage.reset();
    auto copy = bytes;
    require(copy.size() == 3 && copy.view()[1] == std::byte{7}, "adopted bytes lifetime");
    Bytes owned(std::vector<std::byte>(2, std::byte{3}));
    require(owned.size() == 2 && !owned.empty() && Bytes{}.empty(), "owned bytes");
    Completion<int> abandoned;
    { auto op = abandoned.operation(); }
    require(abandoned.stopToken().stop_requested(), "unconsumed Op did not cancel");
    int marker = 0;
    NT_TSAN_RELEASE(&marker);
    NT_TSAN_ACQUIRE(&marker);
}

// Records the exit of the lane worker that ran the probe job.
struct ExitProbe {
    std::shared_ptr<std::atomic<int>> exited;
    ExitProbe() = default;
    ExitProbe(const ExitProbe&) = delete;
    ExitProbe& operator=(const ExitProbe&) = delete;
    ~ExitProbe() { if (exited) ++*exited; }
};

// A Lane destroyed without shutdown joins its idle worker before the destructor returns.
void laneDrop() {
    // The test and the worker's exit probe both read the count.
    auto exited = std::make_shared<std::atomic<int>>(0);
    {
        Lane lane(1);
        std::promise<void> ran;
        require(bool(lane.post(Priority::Default, [&ran, exited](std::stop_token) {
            thread_local ExitProbe probe;
            probe.exited = exited;
            ran.set_value();
        })), "lane accepts the probe job");
        ran.get_future().wait();
    }
    require(*exited == 1, "lane worker joined by the destructor");
}
// A downstream stop callback may destroy the StopLink while its forwarded stop is still running.
// Under ASan this reads freed memory unless ForwardStop stops a copy of the source.
void stopLinkDestroyedMidStop() {
    for (int which = 0; which < 3; ++which) {
        std::stop_source a, b, c;
        auto link = std::make_shared<StopLink>(a.get_token(), b.get_token(), c.get_token());
        bool destroyed = false;
        // The downstream waiter owns the only other reference and drops it with the link, as the
        // session auth waiter does when a cancelled callback runs.
        std::unique_ptr<std::stop_callback<std::function<void()>>> downstream;
        downstream = std::make_unique<std::stop_callback<std::function<void()>>>(
            link->source.get_token(), std::function<void()>([&] {
                destroyed = true;
                link.reset();
                downstream.reset();  // Frees this callable: touch no capture after this line.
            }));
        if (which == 0) a.request_stop();
        else if (which == 1) b.request_stop();
        else c.request_stop();
        require(destroyed && !link, "downstream callback destroyed the link during the forwarded stop");
    }
}
// Two threads: a forwarded stop runs on one thread while a second thread drops the last reference
// to the link, and two linked tokens fire at once. The destructor waits for the running forward,
// so the downstream callback finishes before the link is gone, and the source stops exactly once.
void stopLinkThreads() {
    for (int round = 0; round < 50; ++round) {
        std::stop_source a, b;
        auto link = std::make_shared<StopLink>(a.get_token(), b.get_token());
        std::promise<void> entered;
        std::atomic<bool> release{false};
        std::atomic<bool> finished{false};
        std::stop_callback<std::function<void()>> downstream(link->source.get_token(), std::function<void()>([&] {
            entered.set_value();
            while (!release.load()) std::this_thread::yield();
            finished = true;
        }));
        std::jthread stopper([&] { a.request_stop(); });
        entered.get_future().wait();
        std::atomic<bool> destroyed{false};
        std::jthread dropper([&, held = std::move(link)]() mutable {
            held.reset();
            destroyed = true;
        });
        std::this_thread::sleep_for(std::chrono::microseconds(200));
        require(!destroyed.load(), "the destructor waits for the running forwarded stop");
        release = true;
        dropper.join();
        stopper.join();
        require(finished.load() && destroyed.load(), "the forwarded stop finished before the link was destroyed");
    }
    for (int round = 0; round < 200; ++round) {
        std::stop_source a, b;
        StopLink link(a.get_token(), b.get_token());
        std::atomic<int> stops{0};
        std::stop_callback<std::function<void()>> downstream(link.source.get_token(), std::function<void()>([&] { ++stops; }));
        std::atomic<bool> go{false};
        std::jthread first([&] { while (!go.load()) std::this_thread::yield(); a.request_stop(); });
        std::jthread second([&] { while (!go.load()) std::this_thread::yield(); b.request_stop(); });
        go = true;
        first.join();
        second.join();
        require(stops.load() == 1 && link.source.stop_requested(), "two tokens firing at once stop the source once");
    }
}

// NET-2: A throwing Lane::post callable must not terminate the worker thread.
void postThrows() {
    Lane lane(1);
    require(bool(lane.post(Priority::Default, [](std::stop_token) {
        throw std::runtime_error("boom");
    })), "post std::exception job");
    require(bool(lane.post(Priority::Default, [](std::stop_token) {
        throw 42;
    })), "post unknown exception job");
    auto followUp = lane.submit<int>(Priority::Default, [](std::stop_token) -> Result<int> { return 99; });
    auto result = std::move(followUp).wait();
    require(result && result.value() == 99, "worker survived throwing posted jobs");
    require(lane.shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "postThrows shutdown");
}

// NET-8 (core): A throwing Receiver::post must not escape complete()/then() or leave pending stuck true.
void throwingReceiverPost() {
    // Thread-safe: throws from post() to verify OpState::postReady() recovery.
    class ThrowingReceiver final : public Receiver {
    public:
        void post(std::function<void()>) override {
            ++calls;
            throw std::runtime_error("receiver post failed");
        }
        std::atomic<int> calls{0};
    };

    auto receiver = std::make_shared<ThrowingReceiver>();
    auto captured = std::make_shared<int>(7);
    std::weak_ptr<int> weakCaptured = captured;
    Completion<int> producer;
    auto task = producer.operation().then(receiver, [held = std::move(captured)](Result<int>) {
        (void)held;
    });
    producer.complete(123);
    require(receiver->calls.load() == 1, "throwing receiver post called once");
    require(!task.pending(), "task must not remain pending after Receiver::post throws");
    require(weakCaptured.expired(), "callback captures must be released after Receiver::post throws");

    // Also verify when complete() precedes then().
    auto receiver2 = std::make_shared<ThrowingReceiver>();
    Completion<int> producer2;
    producer2.complete(456);
    auto task2 = producer2.operation().then(receiver2, [](Result<int>) {});
    require(receiver2->calls.load() == 1, "throwing receiver post called on pre-completed op");
    require(!task2.pending(), "pre-completed task must not remain pending after Receiver::post throws");
}

// NET-9: A blocking std::stop_callback must not push Lane::shutdown past its deadline.
void shutdownDeadlineWithBlockingCancel() {
    Lane lane(1);
    std::promise<void> callbackRegistered;
    std::promise<void> callbackEntered;
    std::promise<void> releaseCallback;
    auto releaseFuture = releaseCallback.get_future().share();
    std::promise<void> releaseJob;
    auto jobFuture = releaseJob.get_future().share();

    require(bool(lane.post(Priority::Default, [&](std::stop_token stop) {
        std::stop_callback cb(stop, [&] {
            callbackEntered.set_value();
            releaseFuture.wait();
        });
        callbackRegistered.set_value();
        jobFuture.wait();
    })), "post job with blocking stop_callback");

    callbackRegistered.get_future().wait();
    const auto start = std::chrono::steady_clock::now();
    const auto status = lane.shutdown(start + 30ms);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    require(status == ShutdownStatus::TimedOut, "shutdown must time out when stop_callback blocks");
    require(elapsed < 250ms, "shutdown exceeded deadline while waiting on synchronous cancel");

    // Wait for the async cancel thread to actually enter the callback, then release everything cleanly.
    require(callbackEntered.get_future().wait_for(1s) == std::future_status::ready, "async cancel did not invoke stop_callback");
    releaseCallback.set_value();
    releaseJob.set_value();
    require(lane.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete,
            "retry shutdown must complete after callback unblocks");
}

// NET-10: Partial Lane construction failure must stop and join already-spawned workers before rethrowing.
void partialConstructionCleanup() {
    auto exited = std::make_shared<std::atomic<int>>(0);
    auto started = std::make_shared<std::promise<void>>();
    auto startedFuture = started->get_future();
    unsigned spawned = 0;
    bool threw = false;
    try {
        (void)detail::makeLaneWithSpawner(3, [&](std::function<void()> body) -> std::jthread {
            if (spawned == 0) {
                ++spawned;
                return std::jthread([body = std::move(body), started, exited] {
                    thread_local ExitProbe probe;
                    probe.exited = exited;
                    started->set_value();
                    body();
                });
            }
            // Ensure worker 0 is live and waiting before simulating spawn failure on worker 1.
            startedFuture.wait();
            throw std::runtime_error("simulated thread spawn failure");
        });
    } catch (const std::runtime_error&) {
        threw = true;
    }
    require(threw, "Lane constructor must rethrow spawn failure");
    require(exited->load() == 1, "already-spawned worker must be stopped and joined before rethrowing");
}

// ASTRA-NAT-RT-7: Final-owner Lane destruction timeout must not retain a permanent
// shared_ptr cycle; once delayed work finishes, worker exits and State + captures are freed.
void finalShutdownTimeoutReleasesState() {
    auto exited = std::make_shared<std::atomic<int>>(0);
    auto token = std::make_shared<int>(42);
    std::weak_ptr<int> weakToken = token;
    std::promise<void> entered;
    std::promise<void> release;
    auto releaseFuture = release.get_future().share();

    const auto start = std::chrono::steady_clock::now();
    {
        Lane lane(1);
        require(bool(lane.post(Priority::Default, [entered = &entered, releaseFuture, exited,
                                                   held = std::move(token)](std::stop_token) {
            thread_local ExitProbe probe;
            probe.exited = exited;
            (void)held;
            entered->set_value();
            releaseFuture.wait();
        })), "post blocking job");
        entered.get_future().wait();
    }
    const auto dtorElapsed = std::chrono::steady_clock::now() - start;
    require(dtorElapsed < 500ms, "Lane destructor exceeded timeout bound");

    // Release the delayed worker and verify both worker exit and full capture/state release.
    release.set_value();
    const auto waitEnd = std::chrono::steady_clock::now() + 2s;
    while (std::chrono::steady_clock::now() < waitEnd && (!weakToken.expired() || exited->load() < 1)) {
        std::this_thread::sleep_for(5ms);
    }
    require(exited->load() == 1, "delayed worker exited and was joined after final-owner timeout");
    require(weakToken.expired(), "delayed job capture and lane state released without cycle");
}

// ASTRA-R2-NAT-5: Lane::shutdown(deadline) must not treat a worker or cancel thread as exited
// until its thread_local destructors have finished, and must remain bounded by deadline while
// a thread_local destructor blocks.
void shutdownWaitsForThreadLocalDestructor() {
    struct BlockingTls {
        std::shared_ptr<std::promise<void>> entered;
        std::shared_future<void> release;
        std::shared_ptr<std::atomic<int>> finished;
        BlockingTls() = default;
        BlockingTls(const BlockingTls&) = delete;
        BlockingTls& operator=(const BlockingTls&) = delete;
        ~BlockingTls() {
            if (entered) entered->set_value();
            if (release.valid()) release.wait();
            if (finished) ++*finished;
        }
    };

    // Case A: worker thread blocked inside a user thread_local destructor.
    {
        auto tlsEntered = std::make_shared<std::promise<void>>();
        std::promise<void> tlsRelease;
        auto tlsReleaseFuture = tlsRelease.get_future().share();
        auto tlsFinished = std::make_shared<std::atomic<int>>(0);

        Lane lane(1);
        std::promise<void> jobRan;
        require(bool(lane.post(Priority::Default, [&](std::stop_token) {
            thread_local BlockingTls tls;
            tls.entered = tlsEntered;
            tls.release = tlsReleaseFuture;
            tls.finished = tlsFinished;
            jobRan.set_value();
        })), "post job installing blocking worker TLS");
        jobRan.get_future().wait();

        const auto start = std::chrono::steady_clock::now();
        const auto status = lane.shutdown(start + 40ms);
        const auto elapsed = std::chrono::steady_clock::now() - start;
        require(status == ShutdownStatus::TimedOut, "shutdown must time out while worker TLS destructor blocks");
        require(elapsed < 300ms, "shutdown exceeded deadline while worker TLS destructor blocked");
        require(tlsEntered->get_future().wait_for(1s) == std::future_status::ready,
                "worker did not enter TLS destructor");
        require(tlsFinished->load() == 0, "worker TLS destructor should still be blocked");

        tlsRelease.set_value();
        require(lane.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete,
                "shutdown must complete after worker TLS destructor finishes");
        require(tlsFinished->load() == 1, "worker TLS destructor finished before shutdown returned Complete");
    }

    // Case B: cancel thread blocked inside a stop_callback's thread_local destructor.
    {
        auto tlsEntered = std::make_shared<std::promise<void>>();
        std::promise<void> tlsRelease;
        auto tlsReleaseFuture = tlsRelease.get_future().share();
        auto tlsFinished = std::make_shared<std::atomic<int>>(0);
        std::promise<void> cbRegistered;
        std::promise<void> jobRelease;
        auto jobReleaseFuture = jobRelease.get_future().share();

        Lane lane(1);
        require(bool(lane.post(Priority::Default, [&](std::stop_token stop) {
            std::stop_callback cb(stop, [&] {
                thread_local BlockingTls cancelTls;
                cancelTls.entered = tlsEntered;
                cancelTls.release = tlsReleaseFuture;
                cancelTls.finished = tlsFinished;
                // Unblock the worker job once cancelThread has invoked this stop_callback,
                // so the worker exits cleanly while cancelThread blocks in its TLS dtor.
                jobRelease.set_value();
            });
            cbRegistered.set_value();
            jobReleaseFuture.wait();
        })), "post job installing blocking cancel-thread TLS");
        cbRegistered.get_future().wait();

        const auto start = std::chrono::steady_clock::now();
        const auto status = lane.shutdown(start + 40ms);
        const auto elapsed = std::chrono::steady_clock::now() - start;
        require(status == ShutdownStatus::TimedOut,
                "shutdown must time out while cancelThread TLS destructor blocks");
        require(elapsed < 300ms, "shutdown exceeded deadline while cancelThread TLS destructor blocked");
        require(tlsEntered->get_future().wait_for(1s) == std::future_status::ready,
                "cancelThread did not enter TLS destructor");
        require(tlsFinished->load() == 0, "cancelThread TLS destructor should still be blocked");

        tlsRelease.set_value();
        require(lane.shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete,
                "shutdown must complete after cancelThread TLS destructor finishes");
        require(tlsFinished->load() == 1, "cancelThread TLS destructor finished before shutdown returned Complete");
    }
}

// ASTRA-R2-NAT-6: If creating the destructor's cleanup thread throws after timeout, ~Lane()
// must still detach joinable handles and return within the destructor bound instead of
// blocking in ~jthread().
void cleanupThreadSpawnFailureDetachesWithoutBlocking() {
    auto exited = std::make_shared<std::atomic<int>>(0);
    auto cleanupAttempts = std::make_shared<std::atomic<int>>(0);
    std::promise<void> entered;
    std::promise<void> release;
    auto releaseFuture = release.get_future().share();

    const auto start = std::chrono::steady_clock::now();
    {
        auto lane = detail::makeLaneWithSpawner(
            1, {}, [cleanupAttempts](std::function<void()>) {
                ++*cleanupAttempts;
                throw std::runtime_error("simulated cleanup thread spawn failure");
            });
        require(bool(lane->post(Priority::Default, [entered = &entered, releaseFuture, exited](std::stop_token) {
            thread_local ExitProbe probe;
            probe.exited = exited;
            entered->set_value();
            releaseFuture.wait();
        })), "post blocking job for cleanup failure fallback");
        entered.get_future().wait();
    }
    const auto dtorElapsed = std::chrono::steady_clock::now() - start;
    require(cleanupAttempts->load() == 1, "cleanup thread spawner must be attempted once");
    require(dtorElapsed < 300ms, "Lane destructor blocked after cleanup-thread spawn failure");
    require(exited->load() == 0, "blocked worker is still running after detached fallback");

    // Unblock the detached worker and wait for it to finish cleanly before process exit.
    release.set_value();
    const auto waitEnd = std::chrono::steady_clock::now() + 2s;
    while (std::chrono::steady_clock::now() < waitEnd && exited->load() < 1) {
        std::this_thread::sleep_for(5ms);
    }
    require(exited->load() == 1, "detached worker finished cleanly after unblock");
}
} // namespace

int main(int argc, char** argv) {
    try {
        const std::string test = argc == 2 ? argv[1] : "all";
        const std::vector<std::pair<std::string, std::function<void()>>> tests = {
            {"callbacks", callbacks}, {"silence", silence}, {"cancel", cancel}, {"receiver", receiverGone},
            {"wait-stop", waitStop}, {"priority", priority}, {"reserved", reserved}, {"busy", busy}, {"ui", uiSubmit}, {"bytes", bytes}, {"lane-drop", laneDrop}, {"stop-link", stopLinkDestroyedMidStop}, {"stop-link-threads", stopLinkThreads},
            {"post-throws", postThrows}, {"throwing-receiver", throwingReceiverPost},
            {"shutdown-cancel-deadline", shutdownDeadlineWithBlockingCancel},
            {"partial-construct", partialConstructionCleanup},
            {"final-shutdown-timeout-releases-state", finalShutdownTimeoutReleasesState},
            {"shutdown-waits-for-tls-dtor", shutdownWaitsForThreadLocalDestructor},
            {"cleanup-spawn-failure-fallback", cleanupThreadSpawnFailureDetachesWithoutBlocking}};
        for (const auto& [name, run] : tests) if (test == "all" || test == name) { run(); std::cout << "PASS " << name << '\n'; }
        if (test == "task-thread") {
#ifndef NDEBUG
            auto receiver = std::make_shared<Queue>();
            Completion<int> completion;
            auto task = completion.operation().then(receiver, [](Result<int>) {});
            std::signal(SIGABRT, [](int) { std::_Exit(EXIT_SUCCESS); });
            std::jthread worker([task = std::move(task)]() mutable { task = Task{}; });
            worker.join();
            throw std::runtime_error("missing Task affinity assertion");
#else
            std::cout << "PASS Task affinity assertion is debug-only\n";
#endif
        }
        for (auto [name, role] : {std::pair{"Ui", ThreadRole::Ui}, {"Render", ThreadRole::Render},
                                 {"Realtime", ThreadRole::Realtime}, {"HostLane", ThreadRole::HostLane}}) {
            if (test != name) continue;
            Completion<int> completion;
            completion.complete(1);
            setThreadRole(role);
#ifndef NDEBUG
            std::signal(SIGABRT, [](int) { std::_Exit(EXIT_SUCCESS); });
#endif
            auto result = completion.operation().wait();
            require(!result && result.error().code == Errc::WrongThread, "wait thread guard");
#ifndef NDEBUG
            throw std::runtime_error("missing wait assertion");
#endif
            std::cout << "PASS WrongThread " << name << '\n';
        }
    } catch (const std::exception& e) { std::cerr << "FAIL " << e.what() << '\n'; return 1; }
}
