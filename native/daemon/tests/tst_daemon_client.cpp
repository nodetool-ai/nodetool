// tst_daemon_client (daemon.md section 12, 11.2): the IO thread rules of the
// client library. Run under ASan+UBSan and under TSan.
#include "daemon_test.h"

#include <atomic>
#include <future>

using namespace dt;

namespace {

// A completion on the IO thread starts a second request and gets its answer.
void callbackCallsClient() {
    const Fixture f = makeFixture("client-callback", 0);
    auto client = connect(f.database);
    require(!client->onIoThread(), "the test thread is not the IO thread");
    auto done = std::make_shared<std::promise<Result<Reply>>>();
    auto onIo = std::make_shared<std::atomic<bool>>(false);
    std::weak_ptr<Client> weak = client;
    (void)client->call("daemon.status").forward([weak, done, onIo](Result<Reply> first) {
        auto self = weak.lock();
        if (!self || !first) { done->set_value(Error{Errc::Internal, "first call failed", {}}); return; }
        onIo->store(self->onIoThread());
        (void)self->call("daemon.status").forward([done](Result<Reply> second) { done->set_value(std::move(second)); });
    });
    auto future = done->get_future();
    require(future.wait_for(std::chrono::seconds(20)) == std::future_status::ready, "the nested call completes");
    require(future.get().has_value() && onIo->load(), "the nested call ran from the IO thread and succeeded");
    // A watcher callback that calls the client.
    auto fromWatch = std::make_shared<std::promise<bool>>();
    auto receiver = std::make_shared<QueueReceiver>();
    auto subscription = client->watch("setting", "", receiver, [weak, fromWatch](const wire::ChangeEvent&) {
        if (auto self = weak.lock()) fromWatch->set_value(self->call("daemon.status").wait().has_value());
    });
    require(waitFor([&] { return receiver->drain() > 0; }), "the watcher got its first Resync and called the client");
    require(fromWatch->get_future().get(), "a call from a watcher callback on the receiver's thread succeeds");
    subscription = {};
    close(client);
    finish(f);
}

// shutdown() from a completion does not join the thread it runs on.
void shutdownFromIoCallback() {
    const Fixture f = makeFixture("client-shutdown", 0);
    auto observer = connect(f.database);
    auto client = connect(f.database);
    auto done = std::make_shared<std::promise<ShutdownStatus>>();
    std::weak_ptr<Client> weak = client;
    (void)client->call("daemon.status").forward([weak, done](Result<Reply>) {
        auto self = weak.lock();
        done->set_value(self ? self->shutdown(Clock::now() + std::chrono::seconds(1)) : ShutdownStatus::Complete);
    });
    auto future = done->get_future();
    require(future.wait_for(std::chrono::seconds(20)) == std::future_status::ready, "shutdown on the IO thread returns");
    require(future.get() == ShutdownStatus::Complete, "shutdown on the IO thread reports Complete");
    auto after = client->call("daemon.status").wait();
    require(!after && after.error().code == Errc::Cancelled, "a call after shutdown is Cancelled: " + (after ? std::string() : describe(after.error())));
    require(client->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete, "a second shutdown is idempotent");
    client.reset();
    require(waitFor([&] { return status(*observer).at("connections").size() == 1; }), "the daemon saw the connection close");
    close(observer);
    finish(f);
}

// The last reference dies inside a completion on the IO thread.
void lastReferenceReleasedInCallback() {
    const Fixture f = makeFixture("client-last-ref", 0);
    auto observer = connect(f.database);
    auto done = std::make_shared<std::promise<void>>();
    {
        auto client = connect(f.database);
        auto op = client->call("daemon.status");
        // The callback owns the only reference after this block.
        (void)std::move(op).forward([owner = std::move(client), done](Result<Reply>) mutable {
            owner.reset();
            done->set_value();
        });
    }
    require(done->get_future().wait_for(std::chrono::seconds(20)) == std::future_status::ready, "the completion ran");
    require(waitFor([&] { return status(*observer).at("connections").size() == 1; }), "the released client closed its connection");
    close(observer);
    finish(f);
}

void deadlines() {
    const Fixture f = makeFixture("client-deadlines");
    auto o = options(f.database);
    o.requestTimeout = milliseconds(300);
    auto client = okValue(Client::connect(o), "connect");
    Raw holder = Raw::open(f.database);
    (void)holder.call("test.holdAfterCommit", {{"ms", 1200}});
    const auto held = holder.request("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), timelineBody("held"));
    std::this_thread::sleep_for(milliseconds(150));
    const auto started = Clock::now();
    // settings.list waits for the token, so it meets the default deadline of the client.
    auto late = client->call("settings.list", Json::object(), bytes("{}")).wait();
    const auto took = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(!late && late.error().code == Errc::Timeout, "the default deadline ends the call");
    require(took >= 250 && took < 1100, "the deadline is the configured one, took " + std::to_string(took) + " ms");
    // A longer deadline for one call passes.
    auto patient = client->call("settings.list", Json::object(), bytes("{}"), {Priority::Default, milliseconds(20000)}).wait();
    require(patient.has_value(), "a call with its own deadline succeeds");
    require(holder.response(held).ok(), "the held write settled");
    // No daemon and no start on demand: connect ends at once.
    const fs::path empty = freshDir("client-deadlines-empty");
    auto offline = options(empty / "nodetool.sqlite3");
    offline.startOnDemand = false;
    const auto connectStarted = Clock::now();
    auto none = Client::connect(offline);
    require(!none && none.error().code == Errc::Offline, "no daemon and no start on demand is Offline: " + (none ? std::string() : describe(none.error())));
    require(Clock::now() - connectStarted < std::chrono::seconds(5), "the connect did not wait for a daemon");
    fs::remove_all(empty);
    close(client);
    finish(f);
}

// The last client leaves while its write runs: the daemon finishes the write.
void lastClientLeavesDuringWrite() {
    const Fixture f = makeFixture("client-leaves");
    auto client = connect(f.database, "1", {"--idle-timeout-ms", "300"});
    (void)okValue(client->call("test.holdAfterCommit", {{"ms", 900}}).wait(), "hook");
    auto pending = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), bytes(timelineBody("left-behind")));
    std::this_thread::sleep_for(milliseconds(200));
    require(client->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "shutdown with a write in flight completes");
    auto ended = std::move(pending).wait();
    require(!ended && ended.error().code == Errc::Cancelled, "the pending save ends with Cancelled");
    client.reset();
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "the daemon settled the write and left when idle");
    require(sqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + f.timeline() + "'").find("left-behind") != std::string::npos,
            "the write committed");
    require(readFile(timelineFile(f)).find("left-behind") != std::string::npos, "the work after the commit ran");
    finish(f);
}

// Calls, watchers and stats from several threads at once (the TSan case).
void manyThreads() {
    const Fixture f = makeFixture("client-threads");
    auto client = connect(f.database);
    std::atomic<int> failures{0};
    std::vector<std::thread> threads;
    for (int t = 0; t < 4; ++t) {
        threads.emplace_back([&, t] {
            Watch watch;
            for (int i = 0; i < 15; ++i) {
                if (!client->call("documents.load", {{"kind", "timeline"}, {"id", f.timeline("1", t % 2)}}).wait()) failures.fetch_add(1);
                if (i % 5 == 0) watch.attach(*client, "timeline", f.timeline("1", t % 2));
                (void)client->stats();
                (void)client->welcome();
                watch.receiver->drain();
            }
        });
    }
    std::string base = f.updatedAt();
    for (int i = 0; i < 5; ++i) base = updatedAtOf(okValue(save(*client, f.timeline(), base, "t" + std::to_string(i)), "save"));
    for (auto& thread : threads) thread.join();
    require(failures.load() == 0, "every concurrent call succeeded");
    require(client->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "shutdown joins the IO thread");
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"callback-calls-client", callbackCallsClient}, {"shutdown-from-io-callback", shutdownFromIoCallback},
                                 {"last-reference-released-in-callback", lastReferenceReleasedInCallback}, {"deadlines", deadlines},
                                 {"last-client-leaves-during-write", lastClientLeavesDuringWrite}, {"many-threads", manyThreads}});
} catch (...) {
    return EXIT_FAILURE;
}
