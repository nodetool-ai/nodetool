// tst_daemon_client (daemon.md section 12, 11.2): the IO thread rules of the
// client library. Run under ASan+UBSan and under TSan.
#include "daemon_test.h"

#include <atomic>
#include <future>

#if !defined(_WIN32)
#include <sys/stat.h>
#endif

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

// 4.10: a row write that the daemon did not answer ends with outcome_unknown.
// It is not sent again: a second rows.put of the committed id would answer conflict.
void rowWriteNotRepeated() {
    const Fixture f = makeFixture("client-row-write", 0);
    auto client = connect(f.database);
    const std::string id = hex32();
    const Json row = {{"id", id},          {"provider", "fal_ai"}, {"model", "fal-ai/video-edit"}, {"lifecycle_owner", "durable"},
                      {"status", "running"}, {"created_at", "2026-12-06T10:00:00.000Z"}, {"parameters", {{"prompt", "a clip"}}}};
    (void)okValue(client->call("test.dropNextReply", {{"method", "rows.put"}}).wait(), "hook");
    const auto lost = client->call("rows.put", {{"kind", "prediction"}, {"row", row}}).wait();
    require(!lost && lost.error().code == Errc::Offline && lost.error().subject == "outcome_unknown",
            "a lost rows.put ends with outcome_unknown: " + (lost ? std::string("ok") : describe(lost.error())));
    require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_predictions WHERE id = '" + id + "'") == "1", "the first delivery committed once");
    // A read after a lost connection is still sent again.
    (void)okValue(client->call("test.dropNextReply", {{"method", "rows.list"}}).wait(), "hook");
    const Reply read = okValue(client->call("rows.list", {{"kind", "prediction"}}).wait(), "a lost rows.list is sent again");
    const Json rows = Json::parse(text(read.payload)).at("rows");
    require(rows.size() == 1 && rows.at(0).at("id") == id, "the repeated read answers the row: " + rows.dump());
    require(client->stats().connects == 3, "the client connected again after each lost reply");
    close(client);
    finish(f);
}

#if !defined(_WIN32)
// F1 of the T1 review: no other user may rename or replace <rt> or a folder
// above it, up to the first folder of root.
void runtimeFolderRules() {
    // Under /tmp, a folder of root, so the folders above the test's own decide nothing.
    const fs::path base = fs::path("/tmp") / ("nt-daemon-client-runtime-" + std::to_string(transport::selfPid()));
    fs::remove_all(base);
    fs::create_directory(base);
    const auto layout = [](const fs::path& rt, fs::perms mode) {
        fs::create_directories(rt / "nodetool-daemon");
        fs::permissions(rt / "nodetool-daemon", fs::perms::owner_all);
        fs::permissions(rt, mode);
        return rt / "nodetool-daemon";
    };
    const auto refused = [](const fs::path& dir, const std::string& part) {
        const auto checked = transport::checkEndpointDir(dir, false);
        return !checked && checked.error().code == Errc::Unauthorized && checked.error().subject == "endpoint_dir" &&
               checked.error().message.find(part) != std::string::npos;
    };
    fs::permissions(base, fs::perms::owner_all);
    require(transport::checkEndpointDir(layout(base / "good", fs::perms::owner_all), false).has_value(), "a 0700 runtime folder of this user");
    require(refused(layout(base / "open", fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec | fs::perms::others_read |
                                              fs::perms::others_exec),
                    "mode 0700"),
            "a runtime folder with mode 0755 is refused");
    fs::create_directory(base / "shared");
    const fs::path inShared = layout(base / "shared" / "rt", fs::perms::owner_all);
    fs::permissions(base / "shared", fs::perms::all);
    require(refused(inShared, "writable by other users"), "a parent of the runtime folder that others can write is refused");
    fs::create_directory_symlink(base / "good", base / "link");
    require(refused(base / "link" / "nodetool-daemon", "symlink"), "a runtime folder that is a symlink is refused");
    // The daemon creates a missing runtime folder with mode 0700, as the /tmp/nodetool-<uid> fallback needs.
    const fs::path fresh = base / "fresh" / "nodetool-daemon";
    fs::create_directory(base / "fresh-parent");
    fs::permissions(base / "fresh-parent", fs::perms::owner_all);
    const fs::path nested = base / "fresh-parent" / "rt" / "nodetool-daemon";
    require(transport::checkEndpointDir(nested, true).has_value(), "create makes the runtime and endpoint folders");
    struct stat st {};
    require(::stat((base / "fresh-parent" / "rt").c_str(), &st) == 0 && (st.st_mode & 0777U) == 0700U, "the new runtime folder has mode 0700");
    require(!transport::checkEndpointDir(fresh, false) && transport::checkEndpointDir(fresh, false).error().code == Errc::NotFound,
            "a missing runtime folder means that no daemon listens");
    fs::permissions(base / "shared", fs::perms::owner_all);
    fs::remove_all(base);
}
#endif

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"callback-calls-client", callbackCallsClient}, {"shutdown-from-io-callback", shutdownFromIoCallback},
                                 {"last-reference-released-in-callback", lastReferenceReleasedInCallback}, {"deadlines", deadlines},
                                 {"last-client-leaves-during-write", lastClientLeavesDuringWrite}, {"many-threads", manyThreads},
                                 {"row-write-not-repeated", rowWriteNotRepeated},
#if !defined(_WIN32)
                                 {"runtime-folder-rules", runtimeFolderRules},
#endif
                                });
} catch (...) {
    return EXIT_FAILURE;
}
