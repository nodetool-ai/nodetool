// tst_daemon_client (daemon.md section 12, 11.2): the IO thread rules of the
// client library. Run under ASan+UBSan and under TSan.
#include "daemon_test.h"

#include <array>
#include <atomic>
#include <deque>
#include <functional>
#include <future>

#if !defined(_WIN32)
#include <sys/stat.h>
#endif

using namespace dt;

namespace {

// One accepted connection of FakeDaemon. The server thread only.
class FakeSession {
public:
    FakeSession(transport::Fd fd, std::shared_ptr<const std::atomic<bool>> stop) : m_fd(std::move(fd)), m_stop(std::move(stop)) {}

    // The next frame. Nullopt at EOF (then closed() is true), at the stop or after `limit`.
    std::optional<wire::Frame> read(milliseconds limit = milliseconds(15000)) {
        const auto until = Clock::now() + limit;
        while (m_frames.empty() && !m_closed && !m_stop->load() && Clock::now() < until) {
            transport::PollItem item{m_fd.get(), transport::kPollIn, 0};
            if (transport::pollStreams(std::span(&item, 1), 50) <= 0) continue;
            std::array<std::byte, 65536> buffer{};
            const std::ptrdiff_t n = transport::recvSome(m_fd.get(), buffer);
            if (n == transport::kIoWouldBlock) continue;
            if (n <= 0) {
                m_closed = true;
                break;
            }
            auto frames = m_decoder.feed(std::span(buffer.data(), static_cast<std::size_t>(n)));
            require(frames.has_value(), "the client sent a bad frame");
            for (auto& frame : frames.value()) m_frames.push_back(std::move(frame));
        }
        if (m_frames.empty()) return std::nullopt;
        wire::Frame frame = std::move(m_frames.front());
        m_frames.pop_front();
        return frame;
    }

    void sendBytes(std::span<const std::byte> bytes) { require(transport::writeAll(m_fd.get(), bytes).has_value(), "the fake daemon cannot send"); }

    static std::vector<std::byte> encode(wire::FrameType type, const Json& header) {
        auto encoded = wire::encodeFrame({type, header, {}}, wire::FrameBounds::afterWelcome());
        require(encoded.has_value(), "the fake daemon cannot encode a frame");
        return std::move(encoded).value();
    }

    // Reads hello and answers a welcome for its database. `edit` changes the welcome first.
    void welcome(const std::function<void(wire::Welcome&)>& edit = {}) {
        const wire::Frame first = need(read(), "no hello");
        require(first.type == wire::FrameType::Hello, "the first frame is hello");
        const wire::Hello hello = okValue(wire::parseHello(first.header), "hello");
        wire::Welcome answer;
        answer.daemon = {"0.1.0", transport::selfPid(), hex32()};
        answer.database = hello.database;
        answer.dataDir = wire::pathUtf8(wire::pathFromUtf8(hello.database).parent_path());
        answer.session = 1;
        if (edit) edit(answer);
        sendBytes(encode(wire::FrameType::Welcome, wire::toJson(answer)));
        m_decoder.setBounds(wire::FrameBounds::afterWelcome(answer.limits.maxPayloadBytes));
    }

    // The next request. Its method joins `seen`.
    wire::Request request() {
        const wire::Frame frame = need(read(), "no request");
        require(frame.type == wire::FrameType::Request, "the frame is a request");
        wire::Request parsed = okValue(wire::parseRequest(frame.header), "request");
        seen.push_back(parsed.method);
        return parsed;
    }

    // Answers each request with an empty result until the client closes the stream.
    void serveUntilClosed(milliseconds limit = milliseconds(20000)) {
        const auto until = Clock::now() + limit;
        while (!m_closed && Clock::now() < until) {
            auto frame = read(std::chrono::duration_cast<milliseconds>(until - Clock::now()));
            if (!frame || frame->type != wire::FrameType::Request) continue;
            const wire::Request parsed = okValue(wire::parseRequest(frame->header), "request");
            seen.push_back(parsed.method);
            sendBytes(encode(wire::FrameType::Response, wire::toJson(wire::Response{parsed.id, Json::object(), std::nullopt})));
        }
        require(m_closed, "the client closed the connection");
    }

    // Waits for the client to close the stream.
    void waitClosed(milliseconds limit = milliseconds(15000)) {
        const auto until = Clock::now() + limit;
        while (!m_closed && Clock::now() < until) (void)read(std::chrono::duration_cast<milliseconds>(until - Clock::now()));
        require(m_closed, "the client closed the connection");
    }

    void close() noexcept { m_fd.reset(); }

    std::vector<std::string> seen;  // the methods of the requests, in order

private:
    transport::Fd m_fd;
    // The stop flag of the FakeDaemon, which the test thread sets.
    std::shared_ptr<const std::atomic<bool>> m_stop;
    wire::FrameDecoder m_decoder;
    std::deque<wire::Frame> m_frames;
    bool m_closed = false;
};

// What the scripts of a FakeDaemon saw. A value, handed over by the join.
struct FakeOutcome {
    std::vector<std::vector<std::string>> seen;  // the request methods of each connection
    std::string failure;                         // empty: every script passed
};

// A scripted daemon for the client cases that the real daemon never produces:
// a bad frame, a bad response header, EOF inside a frame, a welcome outside
// the protocol range. It listens on the endpoint of `database` and runs one
// script for each connection it accepts, in order. The test thread owns this
// object. The server thread owns the listener and every stream, and its
// result passes back through a future.
class FakeDaemon {
public:
    using Script = std::function<void(FakeSession&)>;

    FakeDaemon(const fs::path& database, std::vector<Script> scripts) {
        const transport::Endpoint endpoint = okValue(transport::endpointFor(database), "endpoint");
        transport::Fd listener = okValue(transport::listenEndpoint(endpoint), "listen");
        std::packaged_task<Serve> task(&FakeDaemon::serve);
        m_outcome = task.get_future();
        m_thread = std::thread(std::move(task), endpoint, std::move(listener), std::move(scripts), m_stop);
    }
    FakeDaemon(const FakeDaemon&) = delete;
    FakeDaemon& operator=(const FakeDaemon&) = delete;
    ~FakeDaemon() {
        m_stop->store(true);
        if (m_thread.joinable()) m_thread.join();
    }

    // Waits for the scripts to end.
    FakeOutcome finish() {
        m_thread.join();
        return m_outcome.get();
    }

private:
    using Serve = FakeOutcome(const transport::Endpoint&, transport::Fd, std::vector<Script>, const std::shared_ptr<std::atomic<bool>>&);
    static FakeOutcome serve(const transport::Endpoint& endpoint, transport::Fd listener, std::vector<Script> scripts,
                             const std::shared_ptr<std::atomic<bool>>& stop) {
        FakeOutcome outcome;
        for (std::size_t i = 0; i < scripts.size() && outcome.failure.empty(); ++i) {
            transport::Fd stream;
            const auto until = Clock::now() + std::chrono::seconds(30);
            while (!stream.valid() && !stop->load() && Clock::now() < until) {
                transport::PollItem item{listener.get(), transport::kPollIn, 0};
                if (transport::pollStreams(std::span(&item, 1), 50) > 0) stream = transport::acceptStream(listener.get());
            }
            if (!stream.valid()) {
                outcome.failure = "connection " + std::to_string(i + 1) + " did not arrive";
                break;
            }
            FakeSession session(std::move(stream), stop);
            try {
                scripts[i](session);
            } catch (const std::exception& e) {
                outcome.failure = "connection " + std::to_string(i + 1) + ": " + e.what();
            }
            outcome.seen.push_back(session.seen);
        }
        transport::removeEndpoint(endpoint);
        return outcome;
    }

    // Shared with the server thread, which reads it until the join.
    std::shared_ptr<std::atomic<bool>> m_stop = std::make_shared<std::atomic<bool>>(false);
    std::future<FakeOutcome> m_outcome;
    std::thread m_thread;
};

// Options for a client of a FakeDaemon: no daemon starts.
ConnectOptions fakeOptions(const fs::path& database) {
    auto o = options(database);
    o.startOnDemand = false;
    return o;
}

enum class Fault : std::uint8_t { BadFrame, BadHeader, Truncated };

// 4.2: a bad frame, a response header that does not parse and EOF inside a
// frame are violations of the daemon, not a lost connection. The sent request
// fails with `protocol` and is not sent again. The request that waited for
// credit goes out on the next connection.
void protocolViolation() {
    for (const auto& [fault, name] : {std::pair{Fault::BadFrame, "a bad frame"}, std::pair{Fault::BadHeader, "a bad response header"},
                                      std::pair{Fault::Truncated, "EOF inside a frame"}}) {
        const fs::path dir = freshDir("client-violation");
        const fs::path database = dir / "nodetool.sqlite3";
        std::promise<void> queued;
        std::shared_future<void> go = queued.get_future().share();
        FakeDaemon fake(database, {
            [go, fault = fault](FakeSession& session) {
                // One credit: the second request waits while the first is open.
                session.welcome([](wire::Welcome& welcome) { welcome.limits.maxRequests = 1; });
                const wire::Request sent = session.request();
                require(go.wait_for(std::chrono::seconds(15)) == std::future_status::ready, "the test queued the second request");
                const Json answer = wire::toJson(wire::Response{sent.id, Json::object(), std::nullopt});
                if (fault == Fault::BadHeader) {
                    session.sendBytes(FakeSession::encode(wire::FrameType::Response, {{"id", sent.id}, {"ok", "yes"}}));
                    session.waitClosed();
                    return;
                }
                std::vector<std::byte> frame = FakeSession::encode(wire::FrameType::Response, answer);
                if (fault == Fault::BadFrame) {
                    frame[5] = std::byte{1};  // flags must be 0
                    session.sendBytes(frame);
                    session.waitClosed();
                    return;
                }
                session.sendBytes(std::span(frame).first(frame.size() / 2));
                session.close();
            },
            [](FakeSession& session) {
                session.welcome();
                session.serveUntilClosed();
            },
        });
        auto o = fakeOptions(database);
        o.requestTimeout = milliseconds(8000);
        auto client = okValue(Client::connect(o), "connect");
        // Both are reads, which a lost connection would send again.
        auto first = client->call("settings.list");
        auto second = client->call("daemon.status");
        require(waitFor([&] { const auto stats = client->stats(); return stats.openIds == 1 && stats.waiting == 1; }),
                "one request is sent and one waits for credit");
        queued.set_value();
        const auto failed = std::move(first).wait();
        require(!failed && failed.error().code == Errc::Internal && failed.error().subject == "protocol",
                std::string("after ") + name + " the sent request fails with protocol: " + (failed ? std::string("ok") : describe(failed.error())));
        const auto later = std::move(second).wait();
        require(later.has_value(), std::string("after ") + name + " the waiting request goes out on the next connection: " +
                                       (later ? std::string() : describe(later.error())));
        close(client);
        const FakeOutcome outcome = fake.finish();
        require(outcome.failure.empty(), outcome.failure);
        const std::vector<std::vector<std::string>> expected{{"settings.list"}, {"daemon.status"}};
        require(outcome.seen == expected, std::string("after ") + name + " the failed request is not sent again");
        fs::remove_all(dir);
    }
}

// 4.7: requests that wait in the daemon, such as secrets.get while the master
// key waits for a keychain prompt, must not hold every credit. When the daemon
// allows more than one request, the last credit is kept for an Interactive
// request, and requests of a lower priority wait for one of the others.
void lastCreditForInteractive() {
    const fs::path dir = freshDir("client-last-credit");
    const fs::path database = dir / "nodetool.sqlite3";
    FakeDaemon fake(database, {
        [](FakeSession& session) {
            session.welcome([](wire::Welcome& welcome) { welcome.limits.maxRequests = 4; });
            for (int i = 0; i < 3; ++i) require(session.request().method == "secrets.get", "a Default request takes a free credit");
            const wire::Request status = session.request();
            require(status.method == "daemon.status", "the Interactive request takes the kept credit, before the waiting secrets.get");
            session.sendBytes(FakeSession::encode(wire::FrameType::Response, wire::toJson(wire::Response{status.id, Json("up"), std::nullopt})));
            session.waitClosed();
        },
    });
    auto client = okValue(Client::connect(fakeOptions(database)), "connect");
    std::vector<Op<Reply>> secrets;
    for (int i = 0; i < 6; ++i) secrets.push_back(client->call("secrets.get", {{"name", "KEY_" + std::to_string(i)}}));
    require(waitFor([&] { const auto stats = client->stats(); return stats.openIds == 3 && stats.waiting == 3; }, milliseconds(5000)),
            "three Default requests go out and the last credit stays free");
    const auto status = client->call("daemon.status", Json::object(), {}, {Priority::Interactive, {}}).wait();
    require(status && status.value().result == "up", "the Interactive request is answered: " + (status ? std::string() : describe(status.error())));
    close(client);
    const FakeOutcome outcome = fake.finish();
    require(outcome.failure.empty(), outcome.failure);
    fs::remove_all(dir);
}

// 4.3: the welcome's protocol is the highest version in both ranges. A
// version that hello did not offer refuses the connection.
void welcomeProtocolRange() {
    for (const std::uint32_t version : {0U, wire::kWireVersion + 1}) {
        const fs::path dir = freshDir("client-welcome-protocol");
        const fs::path database = dir / "nodetool.sqlite3";
        FakeDaemon fake(database, {[version](FakeSession& session) {
            session.welcome([version](wire::Welcome& welcome) { welcome.protocol = version; });
            session.waitClosed();
        }});
        auto refused = Client::connect(fakeOptions(database));
        require(!refused && refused.error().code == Errc::Invalid && refused.error().subject == "welcome_protocol",
                "a welcome with protocol " + std::to_string(version) + " is refused: " + (refused ? std::string("connected") : describe(refused.error())));
        const FakeOutcome outcome = fake.finish();
        require(outcome.failure.empty(), outcome.failure);
        fs::remove_all(dir);
    }
}

// 6.2: the wait for a draining daemon moves the start deadline by its length.
// The late client's start time is shorter than the drain, and it still gets
// the new daemon.
void drainExtendsStartDeadline() {
    const Fixture f = makeFixture("client-drain");
    auto keeper = connect(f.database);
    const std::string old = keeper->welcome().daemon.instanceId;
    Raw holder = Raw::open(f.database);
    Raw stopper = Raw::open(f.database);
    close(keeper);
    (void)holder.call("test.holdAfterCommit", {{"ms", 6000}});
    const auto held = holder.request("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), timelineBody("drained"));
    std::this_thread::sleep_for(milliseconds(300));
    (void)stopper.call("daemon.stop");
    require(waitFor([&] {
                auto record = datastore::WriterLock::readHolder(f.dir);
                return record && record.value().draining;
            }),
            "the holder record says draining");
    auto o = options(f.database);
    o.startTimeout = milliseconds(3000);
    const auto started = Clock::now();
    auto late = okValue(Client::connect(o), "a connect whose start time is shorter than the drain");
    const auto waited = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(waited >= 3000, "the connect waited past its start time for the drain, " + std::to_string(waited) + " ms");
    require(late->welcome().daemon.instanceId != old, "the late client gets a new daemon");
    require(holder.response(held).ok(), "the held write answered");
    close(late);
    finish(f);
}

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
                                 {"row-write-not-repeated", rowWriteNotRepeated}, {"protocol-violation", protocolViolation},
                                 {"last-credit-for-interactive", lastCreditForInteractive},
                                 {"welcome-protocol-range", welcomeProtocolRange},
                                 {"drain-extends-start-deadline", drainExtendsStartDeadline},
#if !defined(_WIN32)
                                 {"runtime-folder-rules", runtimeFolderRules},
#endif
                                });
} catch (...) {
    return EXIT_FAILURE;
}
