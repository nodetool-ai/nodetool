// tst_daemon_client (daemon.md section 12, 11.2): the IO thread rules of the
// client library. Run under ASan+UBSan and under TSan.
#include "daemon_test.h"

#include "nodetool/daemon/document_versions.h"
#include "nodetool/daemon/generic_ops.h"
#include "nodetool/daemon/text_documents.h"

#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/sketch_file.h>

#include <array>
#include <atomic>
#include <cstdio>
#include <deque>
#include <functional>
#include <future>

#if !defined(_WIN32)
#if defined(__APPLE__)
#include <crt_externs.h>
#endif
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#if !defined(__APPLE__)
extern char** environ;
#endif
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

    static std::vector<std::byte> encode(wire::FrameType type, const Json& header, std::vector<std::byte> payload = {}) {
        auto encoded = wire::encodeFrame({type, header, std::move(payload)}, wire::FrameBounds::afterWelcome());
        require(encoded.has_value(), "the fake daemon cannot encode a frame");
        return std::move(encoded).value();
    }

    static std::vector<std::byte> payloadOf(std::string_view text) {
        std::vector<std::byte> out(text.size());
        if (!text.empty()) std::memcpy(out.data(), text.data(), text.size());
        return out;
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
    wire::Request request(std::string* payloadOut = nullptr) {
        const wire::Frame frame = need(read(), "no request");
        require(frame.type == wire::FrameType::Request, "the frame is a request");
        wire::Request parsed = okValue(wire::parseRequest(frame.header), "request");
        seen.push_back(parsed.method);
        if (payloadOut != nullptr) {
            payloadOut->assign(reinterpret_cast<const char*>(frame.payload.data()), frame.payload.size());
        }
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

    FakeDaemon(const fs::path& database, std::vector<Script> scripts, bool releaseListenerOnLastAccept = false) {
        const transport::Endpoint endpoint = okValue(transport::endpointFor(database), "endpoint");
        transport::Fd listener = okValue(transport::listenEndpoint(endpoint), "listen");
        std::packaged_task<Serve> task(&FakeDaemon::serve);
        m_outcome = task.get_future();
        m_thread = std::thread(std::move(task), endpoint, std::move(listener), std::move(scripts), m_stop,
                               releaseListenerOnLastAccept);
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
    using Serve = FakeOutcome(const transport::Endpoint&, transport::Fd, std::vector<Script>,
                              const std::shared_ptr<std::atomic<bool>>&, bool);
    static FakeOutcome serve(const transport::Endpoint& endpoint, transport::Fd listener, std::vector<Script> scripts,
                             const std::shared_ptr<std::atomic<bool>>& stop, bool releaseListenerOnLastAccept) {
        FakeOutcome outcome;
        bool endpointRemoved = false;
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
            if (releaseListenerOnLastAccept && i + 1 == scripts.size()) {
                listener.reset();
                transport::removeEndpoint(endpoint);
                endpointRemoved = true;
            }
            FakeSession session(std::move(stream), stop);
            try {
                scripts[i](session);
            } catch (const std::exception& e) {
                outcome.failure = "connection " + std::to_string(i + 1) + ": " + e.what();
            }
            outcome.seen.push_back(session.seen);
        }
        if (!endpointRemoved) transport::removeEndpoint(endpoint);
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

void connectionGenerationPinning() {
    const fs::path dir = freshDir("client-conn-generation");
    const fs::path database = dir / "nodetool.sqlite3";
    FakeDaemon fake(database, {
        [](FakeSession& session) {
            session.welcome();
            require(session.request().method == "rows.write", "a pinned save goes out on the original connection");
            session.close();
        },
        [](FakeSession& session) {
            session.welcome();
            const auto status = session.request();
            require(status.method == "daemon.status", "an unpinned status request can reopen the connection");
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                wire::toJson(wire::Response{status.id, Json::object(), std::nullopt})));
            const auto pinned = session.request();
            require(pinned.method == "daemon.status", "pinned request on current generation reaches the daemon");
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                wire::toJson(wire::Response{pinned.id, Json::object(), std::nullopt})));
            session.waitClosed();
        },
    });
    auto client = okValue(Client::connect(fakeOptions(database)), "connect for generation pinning");
    const auto original = client->connectionGeneration();
    require(original > 0, "connected client has non-zero generation");
    CallOptions options;
    options.connectionGeneration = original;
    const auto save = client->call("rows.write", Json::object(),
                                   bytes(Json{{"mutationId", hex32()}, {"ops", Json::array()}}.dump()), options).wait();
    require(!save && save.error().code == Errc::Offline && save.error().subject == "outcome_unknown",
            "a sent pinned write retains an unknown outcome and cannot be replayed");
    okValue(client->call("daemon.status").wait(), "reopen connection");
    require(client->connectionGeneration() > original, "client reconnects with a new generation");
    const auto staleCall = client->call("daemon.status", Json::object(), {}, options).wait();
    require(!staleCall && staleCall.error().subject == "connection_changed", "stale generation call fails locally");
    CallOptions currentOptions;
    currentOptions.connectionGeneration = client->connectionGeneration();
    okValue(client->call("daemon.status", Json::object(), {}, currentOptions).wait(), "current generation call succeeds");
    close(client);
    const auto outcome = fake.finish();
    require(outcome.failure.empty() && outcome.seen == std::vector<std::vector<std::string>>{
                {"rows.write"}, {"daemon.status", "daemon.status"}},
            "only calls on their pinned connection reached the daemon");
    fs::remove_all(dir);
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
        auto first = client->call("rows.list", {{"kind", "setting"}});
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
        const std::vector<std::vector<std::string>> expected{{"rows.list"}, {"daemon.status"}};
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

// 4.3 & T13 (v2): the welcome's protocol is the highest version in both ranges.
// A version that hello did not offer (including v1 = 1) refuses the connection,
// and an incompatible v1 handshake returns `Errc::Unsupported` before any request/write.
void welcomeProtocolRange() {
    require(wire::kWireVersion == 2, "T13 wire protocol version is 2");
    for (const std::uint32_t version : {0U, 1U, wire::kWireVersion + 1}) {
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

    // T13: v2 client connecting to a v1 daemon receiving `goodbye { code: "incompatible" }` fails
    // with `Errc::Unsupported` before any request/write is ever sent.
    {
        const fs::path dir = freshDir("client-incompatible-v1-daemon");
        const fs::path database = dir / "nodetool.sqlite3";
        FakeDaemon fake(database, {[](FakeSession& session) {
            const wire::Frame first = need(session.read(), "no hello");
            require(first.type == wire::FrameType::Hello, "first frame is hello");
            const wire::Hello hello = okValue(wire::parseHello(first.header), "hello");
            require(hello.protocol.min == 2 && hello.protocol.max == 2, "v2 client offers protocol {2, 2}");
            wire::Goodbye gb;
            gb.reason = "incompatible";
            gb.error = wire::WireError::make(wire::ErrorCode::Incompatible,
                                             "protocol 2 is incompatible with v1 daemon");
            session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(gb)));
            session.waitClosed();
        }});
        auto refused = Client::connect(fakeOptions(database));
        require(!refused && refused.error().code == Errc::Unsupported,
                "v1 daemon goodbye incompatible maps to Errc::Unsupported: " +
                    (refused ? std::string("connected") : describe(refused.error())));
        const FakeOutcome outcome = fake.finish();
        require(outcome.failure.empty(), outcome.failure);
        require(outcome.seen.size() == 1 && outcome.seen[0].empty(), "no request/write sent on incompatible handshake");
        fs::remove_all(dir);
    }

    // T13: v1 client `{ min: 1, max: 1 }` connecting to the real v2 `nodetool-daemon` receives
    // `goodbye { error: { code: "incompatible" } }` -> `Errc::Unsupported` before any request.
    {
        const Fixture f = makeFixture("client-v1-rejected-by-v2", 0);
        auto keeper = connect(f.database);
        require(keeper->welcome().protocol == 2, "real daemon welcomes on protocol v2");
        wire::Hello v1Hello;
        v1Hello.protocol = {1, 1};
        v1Hello.client = {"tst-v1-client", "0", static_cast<std::int64_t>(transport::selfPid()), ""};
        v1Hello.database = f.database.string();
        v1Hello.instance = hex32();
        v1Hello.userId = "1";
        v1Hello.app.name = "tst-v1-client";
        auto [raw, first] = Raw::openWith(f.database, std::move(v1Hello));
        require(first.type == wire::FrameType::Goodbye, "v2 daemon answers v1 hello with goodbye");
        const wire::Goodbye gb = okValue(wire::parseGoodbye(first.header), "parse v2 goodbye");
        require(gb.error.has_value() && gb.error->code == wire::ErrorCode::Incompatible,
                "v2 daemon goodbye error code is incompatible");
        require(wire::toCoreError(*gb.error).code == Errc::Unsupported, "incompatible maps to Errc::Unsupported");
        close(keeper);
        finish(f);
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
    const std::string mutId = hex32();
    const std::string now = "2026-12-10T10:00:00.000Z";
    const Json writeBody = {
        {"mutationId", mutId},
        {"ops", Json::array({{{"put", "setting"},
                              {"values",
                               {{"id", hex32()},
                                {"user_id", "1"},
                                {"key", "DRAIN_TEST"},
                                {"value", "ok"},
                                {"description", ""},
                                {"created_at", now},
                                {"updated_at", now}}}}})},
    };
    const auto held = holder.request("rows.write", {{"mutationId", mutId}}, writeBody.dump());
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
    o.saveTimeout = milliseconds(300);
    auto client = okValue(Client::connect(o), "connect");
    Raw holder = Raw::open(f.database);
    (void)holder.call("test.holdAfterCommit", {{"ms", 1200}});
    const std::string mutHold = hex32();
    const std::string now = "2026-12-10T10:00:00.000Z";
    const Json holdBody = {
        {"mutationId", mutHold},
        {"ops", Json::array({{{"put", "setting"},
                              {"values",
                               {{"id", hex32()},
                                {"user_id", "1"},
                                {"key", "HOLD_DEADLINE"},
                                {"value", "1"},
                                {"description", ""},
                                {"created_at", now},
                                {"updated_at", now}}}}})},
    };
    const auto held = holder.request("rows.write", {{"mutationId", mutHold}}, holdBody.dump());
    std::this_thread::sleep_for(milliseconds(150));
    const auto started = Clock::now();
    // Another write waits for the write token, so it meets the default deadline of the client.
    const std::string mutLate = hex32();
    const Json lateBody = {
        {"mutationId", mutLate},
        {"ops", Json::array({{{"put", "setting"},
                              {"values",
                               {{"id", hex32()},
                                {"user_id", "1"},
                                {"key", "LATE_DEADLINE"},
                                {"value", "1"},
                                {"description", ""},
                                {"created_at", now},
                                {"updated_at", now}}}}})},
    };
    auto late = client->call("rows.write", {{"mutationId", mutLate}}, bytes(lateBody.dump())).wait();
    const auto took = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(!late && late.error().code == Errc::Timeout, "the default deadline ends the call");
    require(took >= 250 && took < 1100, "the deadline is the configured one, took " + std::to_string(took) + " ms");
    // A longer deadline for one call passes.
    const std::string mutPatient = hex32();
    const Json patientBody = {
        {"mutationId", mutPatient},
        {"ops", Json::array({{{"put", "setting"},
                              {"values",
                               {{"id", hex32()},
                                {"user_id", "1"},
                                {"key", "PATIENT_DEADLINE"},
                                {"value", "1"},
                                {"description", ""},
                                {"created_at", now},
                                {"updated_at", now}}}}})},
    };
    auto patient = client->call("rows.write", {{"mutationId", mutPatient}}, bytes(patientBody.dump()),
                                {Priority::Default, milliseconds(20000)})
                       .wait();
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
    const fs::path tlFile = timelineFile(f);
    const bool hadFile = fs::exists(tlFile);
    const std::string origBytes = hadFile ? readFile(tlFile) : std::string();
    const Json expectHash = hadFile ? Json(wire::sha256Hex(origBytes)) : Json(nullptr);
    const Json doc = Json::parse(timelineBody("left-behind")).at("document");
    Json diskJson = hadFile ? Json::parse(origBytes)
                            : Json{{"format", "nodetool.timeline"}, {"version", 1}, {"id", f.timeline()}};
    diskJson["document"] = doc;
    const std::string stagedBytes = diskJson.dump(2) + "\n";
    const Reply staged = okValue(
        client->call("assets.stage",
                     {{"projectId", f.users.at("1").at("projectId")},
                      {"name", wire::pathUtf8(tlFile.filename())},
                      {"contentType", "application/json"}})
            .wait(),
        "stage timeline for lastClientLeavesDuringWrite");
    const std::string handle = staged.result.at("handle").get<std::string>();
    {
        std::ofstream out(wire::pathFromUtf8(staged.result.at("path").get<std::string>()),
                          std::ios::binary | std::ios::trunc);
        out << stagedBytes;
    }
    (void)okValue(client->call("test.holdAfterCommit", {{"ms", 900}}).wait(), "hook");
    const std::string nextAt = [&] {
        using namespace std::chrono;
        const auto tp = system_clock::now() + seconds(2);
        const auto day = floor<days>(tp);
        const year_month_day ymd{day};
        const hh_mm_ss<milliseconds> hms{duration_cast<milliseconds>(tp - day)};
        std::array<char, 40> buf{};
        (void)std::snprintf(buf.data(), buf.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ",
                            static_cast<int>(ymd.year()), static_cast<unsigned>(ymd.month()),
                            static_cast<unsigned>(ymd.day()), static_cast<int>(hms.hours().count()),
                            static_cast<int>(hms.minutes().count()), static_cast<int>(hms.seconds().count()),
                            static_cast<int>(hms.subseconds().count()));
        return std::string(buf.data());
    }();
    RowsWriteRequest req;
    req.mutationId = hex32();
    req.ops = Json::array({{{"patch", "timeline"},
                            {"id", f.timeline()},
                            {"expect", {{"updated_at", f.updatedAt()}}},
                            {"set",
                             {{"document", doc.dump()},
                              {"file_hash", wire::sha256Hex(stagedBytes)},
                              {"updated_at", nextAt}}}}});
    req.files = Json::array({{{"publish", wire::pathUtf8(tlFile)}, {"staged", handle}, {"expectHash", expectHash}}});
    auto pending = rowsWrite(*client, std::move(req));
    std::this_thread::sleep_for(milliseconds(200));
    require(client->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete, "shutdown with a write in flight completes");
    auto ended = std::move(pending).wait();
    require(!ended && ended.error().code == Errc::Cancelled,
            "the pending save ends with Cancelled, got: " + (ended ? std::string("ok") : describe(ended.error())));
    client.reset();
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "the daemon settled the write and left when idle");
    require(sqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + f.timeline() + "'").find("left-behind") != std::string::npos,
            "the write committed");
    require(readFile(tlFile).find("left-behind") != std::string::npos, "the work after the commit ran");
    finish(f);
}

// Calls, watchers and stats from several threads at once (the TSan case).
void manyThreads() {
    const Fixture f = makeFixture("client-threads");
    auto client = connect(f.database);
    documents::DocumentGrants grants;
    grants.ownerId = "1";
    grants.projectId = f.users.at("1").at("projectId").get<std::string>();
    grants.readDocuments = {documents::DocumentKind::Timeline};
    grants.writeDocuments = {documents::DocumentKind::Timeline};
    auto docs = openDocuments(client, grants, client->workLane());
    std::atomic<int> failures{0};
    std::vector<std::jthread> threads;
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
    documents::Revision base{f.updatedAt(), 1};
    for (int i = 0; i < 5; ++i) {
        const documents::SaveResult saved = okValue(
            docs->save(documents::SaveRequest{documents::DocumentKind::Timeline, f.timeline(), hex32(), base,
                                              bytes(timelineBody("t" + std::to_string(i))), {}, {}})
                .wait(),
            "save");
        base = saved.revision;
    }
    threads.clear();
    (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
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

// T4 (daemon-generic-store.md): `openDocuments(...)` saves `script` documents over
// `rows.write` when the daemon advertises `store.generic.v1` (client-side validation,
// optimistic concurrency conflict, mutationId replay, atomic `.script.json` publish +
// `file_changed` protection, and live watcher delivery), and falls back to legacy
// `documents.save` when connected to a daemon without `store.generic.v1`.
void scriptSaveViaRowsWriteAndFallback() {
    using namespace documents;

    // Part A: Real daemon advertising `store.generic.v1`.
    {
        const Fixture f = makeFixture("client-script-t4", 1);
        const std::string projectId = f.users.at("1").at("projectId");
        const fs::path folder = f.folder("1");
        const std::string scriptId = hex32();
        const std::string relPath = "Scripts/Pilot.script.json";
        const fs::path absPath = folder / "Scripts" / "Pilot.script.json";
        const std::string initDoc = R"({"cast":[],"sections":[]})";
        const std::string initFileText =
            "{\n  \"format\": \"nodetool.script\",\n  \"version\": 1,\n  \"id\": \"" + scriptId +
            "\",\n  \"document\": {\n    \"cast\": [],\n    \"sections\": []\n  }\n}\n";
        fs::create_directories(absPath.parent_path());
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << initFileText;
            require(out.good(), "write initial script file");
        }
        const std::string initHash = wire::sha256Hex(initFileText);
        const std::string initUpdated = "2026-12-10T10:00:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + scriptId + "', '1', '" + projectId + "', 'Pilot', '" + initDoc + "', '" + relPath + "', '" +
                            initHash + "', '" + initUpdated + "', '" + initUpdated + "')");

        auto writerClient = connect(f.database);
        auto watcherClient = connect(f.database);
        require(writerClient->supports(wire::capability::kStoreGeneric), "daemon advertises store.generic.v1");

        DocumentGrants grants;
        grants.ownerId = "1";
        grants.readDocuments = {DocumentKind::Script};
        grants.writeDocuments = {DocumentKind::Script};
        auto writerDocs = openDocuments(writerClient, grants);
        auto watcherDocs = openDocuments(watcherClient, grants);

        auto receiver = std::make_shared<QueueReceiver>();
        auto events = std::make_shared<std::vector<DocumentEvent>>();
        Subscription sub = watcherDocs->watch(DocumentKind::Script, scriptId, receiver, [events](const DocumentEvent& ev) {
            events->push_back(ev);
        });
        require(waitFor([&] {
            receiver->drain();
            return !events->empty();
        }), "script watcher received initial Resync");
        const std::size_t before = events->size();

        // 1. Client-side protocol validation rejects undeclared document fields BEFORE hitting the daemon.
        {
            SaveRequest bad;
            bad.kind = DocumentKind::Script;
            bad.id = scriptId;
            bad.mutationId = hex32();
            bad.base = Revision{initUpdated, 0};
            bad.body = bytes(R"({"name":"Bad","document":{"cast":[],"sections":[],"undeclaredExtra":123}})");
            const auto res = writerDocs->save(std::move(bad)).wait();
            require(!res && res.error().code == Errc::Invalid, "undeclared document field rejected client-side");
            require(!res.error().unknownFields.empty(), "unknownFields populated");
            require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Pilot",
                    "rejected save did not modify DB");
        }

        // 2. Valid script save over rows.write: updates SQLite, publishes `.script.json` atomically, delivers live event.
        const std::string mutId = hex32();
        const std::string updatedBody =
            R"({"name":"Pilot v2","document":{"cast":[{"id":"c1","name":"Narrator"}],"sections":[]}})";
        auto makeSaveReq = [&](const std::string& mut, const std::string& baseAt, const std::string& body) {
            SaveRequest req;
            req.kind = DocumentKind::Script;
            req.id = scriptId;
            req.mutationId = mut;
            req.base = Revision{baseAt, 0};
            req.body = bytes(body);
            return req;
        };
        const SaveResult saved = okValue(writerDocs->save(makeSaveReq(mutId, initUpdated, updatedBody)).wait(), "script save via rows.write");
        require(!saved.replayed, "first script save is not a replay");
        require(!saved.revision.updatedAt.empty() && saved.revision.updatedAt > initUpdated, "updatedAt advanced");
        require(saved.projectId == projectId, "projectId returned");
        require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Pilot v2", "DB name updated");
        const std::string diskAfter = readFile(absPath);
        require(diskAfter.find("\"Narrator\"") != std::string::npos, "project .script.json published: " + diskAfter);
        require(sqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + scriptId + "'") == wire::sha256Hex(diskAfter),
                "DB file_hash matches published file bytes");

        require(waitFor([&] {
            receiver->drain();
            return events->size() >= before + 1;
        }), "watcher received script Updated event");
        require(events->at(before).event == documents::ChangeEvent::Updated && events->at(before).id == scriptId &&
                    events->at(before).revision.updatedAt == saved.revision.updatedAt &&
                    events->at(before).writerInstance == writerClient->instanceId(),
                "script watcher event matches saved revision & writerInstance");

        // 3. Replay with the same mutationId: returns replayed=true + identical updatedAt and emits NO new event.
        const SaveResult replayed =
            okValue(writerDocs->save(makeSaveReq(mutId, initUpdated, updatedBody)).wait(), "replayed script save");
        require(replayed.replayed, "replayed flag set");
        require(replayed.revision.updatedAt == saved.revision.updatedAt && replayed.projectId == saved.projectId,
                "replay returned original revision and projectId");
        std::this_thread::sleep_for(milliseconds(200));
        receiver->drain();
        require(events->size() == before + 1, "replay emitted no duplicate event");

        // 4. Optimistic concurrency conflict returns Errc::Conflict with current updatedAt in Error.subject.
        const auto conflict =
            writerDocs->save(makeSaveReq(hex32(), initUpdated, R"({"name":"Stale"})")).wait();
        require(!conflict && conflict.error().code == Errc::Conflict && conflict.error().subject == saved.revision.updatedAt,
                "stale base returns Conflict with currentUpdatedAt: " + (conflict ? std::string("ok") : describe(conflict.error())));

        // 5. External edit on disk triggers `file_changed` (Errc::Conflict) without overwriting the file or DB.
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << "external-edit-on-disk";
            require(out.good(), "write external edit");
        }
        const auto fileChanged =
            writerDocs->save(makeSaveReq(hex32(), saved.revision.updatedAt, R"({"name":"Overwrite Attempt"})")).wait();
        require(!fileChanged && fileChanged.error().code == Errc::Conflict, "external file edit refused with Conflict");
        require(readFile(absPath) == "external-edit-on-disk", "external file edit preserved");
        require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + scriptId + "'") == "Pilot v2",
                "DB row untouched after file_changed");

        sub = {};
        (void)writerDocs->shutdown(Clock::now() + std::chrono::seconds(2));
        (void)watcherDocs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(writerClient);
        close(watcherClient);
        finish(f);
    }

    // Part B (T13 v2): Without `store.generic.v1` or `rows.replace_refs.v1`, `Documents::save`
    // refuses cleanly with `Errc::Unsupported` and never calls removed legacy `documents.save`.
    for (const bool withGenericOnly : {false, true}) {
        const fs::path dir = freshDir(withGenericOnly ? "client-script-no-replace-refs" : "client-script-no-generic");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon daemon(db, {[withGenericOnly](FakeSession& session) {
            session.welcome([withGenericOnly](wire::Welcome& w) {
                w.capabilities = withGenericOnly ? std::vector<std::string>{"store.generic.v1"}
                                                 : std::vector<std::string>{"rows.read.v1"};
            });
            session.waitClosed();
        }});
        ConnectOptions o = options(db);
        o.startOnDemand = false;
        auto client = okValue(Client::connect(o), "connect to limited fake daemon");
        DocumentGrants grants;
        grants.ownerId = "1";
        grants.readDocuments = {DocumentKind::Script};
        grants.writeDocuments = {DocumentKind::Script};
        auto docs = openDocuments(client, grants);
        SaveRequest req;
        req.kind = DocumentKind::Script;
        req.id = hex32();
        req.mutationId = hex32();
        req.base = Revision{"2026-12-10T10:00:00.000Z", 0};
        req.body = bytes(R"({"name":"V2 Refused"})");
        const auto saved = docs->save(std::move(req)).wait();
        require(!saved && saved.error().code == Errc::Unsupported,
                "T13 save without generic capabilities returns Unsupported");
        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        const FakeOutcome outcome = daemon.finish();
        require(outcome.failure.empty(), "limited fake daemon failed: " + outcome.failure);
        require(outcome.seen.size() == 1 && outcome.seen[0].empty(), "T13 never sent deleted documents.save or rows.write");
        fs::remove_all(dir);
    }

    // Part C (T13 reconnect downgrade):
    // 1. If the daemon drops during staging and reconnects WITHOUT `rows.replace_refs.v1`,
    //    `rows.write` is NEVER sent on the wire and `Documents::save` fails cleanly with `Errc::Unsupported`.
    // 2. If `rows.write` WAS already transmitted on connection 1 before the drop and connection 2
    //    lacks `rows.replace_refs.v1`, it is NOT retried; it fails with `Offline ("outcome_unknown")`.
    {
        const fs::path dir = freshDir("client-script-reconnect-downgrade");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path folder = dir / "project";
        const fs::path stageFile = dir / "staged.tmp";
        fs::create_directories(folder);
        const std::string sid = hex32();
        const std::string pid = hex32();
        const std::string baseAt = "2026-12-10T10:00:00.000Z";
        const Json scriptRow = {{"id", sid}, {"project_id", pid}, {"name", "S"}, {"document", R"({"cast":[],"sections":[]})"},
                                {"file_path", "Scripts/S.script.json"}, {"file_hash", nullptr}, {"updated_at", baseAt}};
        const Json projRow = {{"id", pid},
                              {"workspace_id", "ws1"},
                              {"folder", {{"workspace_id", "ws1"}, {"path", wire::pathUtf8(folder)}, {"is_accessible", true}}}};

        // Subcase 1: Drop right after `assets.stage` while workLane is staging, before `rows.write` is transmitted.
        {
            auto conn1Closed = std::make_shared<std::promise<void>>();
            FakeDaemon daemon(db, {
                [scriptRow, projRow, stageFile, conn1Closed](FakeSession& session) {
                    session.welcome([](wire::Welcome& w) {
                        w.capabilities = {"store.generic.v1", "rows.replace_refs.v1"};
                    });
                    const wire::Request r1 = session.request();
                    require(r1.method == "rows.get" && r1.params.at("kind") == "script", "conn1 script get");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                        FakeSession::payloadOf(scriptRow.dump())));

                    const wire::Request r2 = session.request();
                    require(r2.method == "rows.get" && r2.params.at("kind") == "project", "conn1 project get");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                        FakeSession::payloadOf(projRow.dump())));

                    const wire::Request r3 = session.request();
                    require(r3.method == "assets.stage", "conn1 assets.stage");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r3.id, {{"handle", "h1"}, {"path", wire::pathUtf8(stageFile)}}, std::nullopt})));
                    session.close();
                    conn1Closed->set_value();
                },
                [](FakeSession& session) {
                    session.welcome([](wire::Welcome& w) {
                        w.capabilities = {"store.generic.v1"};
                    });
                    const auto until = Clock::now() + milliseconds(15000);
                    while (Clock::now() < until) {
                        auto frame = session.read(milliseconds(1000));
                        if (!frame) break;
                        if (frame->type != wire::FrameType::Request) continue;
                        const wire::Request parsed = okValue(wire::parseRequest(frame->header), "sub1 conn2 request");
                        session.seen.push_back(parsed.method);
                    }
                },
            });

            auto client = okValue(Client::connect(fakeOptions(db)), "connect T13 downgrade-during-staging");
            auto workLane = std::make_shared<Lane>(1);
            auto entered = std::make_shared<std::promise<void>>();
            auto release = std::make_shared<std::promise<void>>();
            std::shared_future<void> releaseFut = release->get_future().share();
            require(workLane->post(Priority::Interactive, [entered, releaseFut](std::stop_token) {
                        entered->set_value();
                        (void)releaseFut.wait_for(std::chrono::seconds(10));
                    }).has_value(),
                    "post workLane gate");
            require(entered->get_future().wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                    "workLane entered gate");

            DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
            auto docs = openDocuments(client, grants, workLane);
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{baseAt, 0}, bytes(R"({"name":"Downgraded"})"), {}, {}};
            auto saveOp = docs->save(std::move(req));
            require(conn1Closed->get_future().wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                    "conn1 closed after assets.stage");
            std::this_thread::sleep_for(milliseconds(100));
            release->set_value();
            const auto saved = std::move(saveOp).wait();
            require(!saved && saved.error().code == Errc::Unsupported &&
                        saved.error().subject == wire::capability::kRowsReplaceRefs,
                    "T13 staging downgrade fails cleanly with Unsupported/rows.replace_refs.v1");
            (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
            (void)workLane->shutdown(Clock::now() + std::chrono::seconds(2));
            close(client);
            const FakeOutcome outcome = daemon.finish();
            require(outcome.failure.empty(), "T13 subcase 1 fake daemon failed: " + outcome.failure);
            require(outcome.seen.size() == 2, "T13 subcase 1 used 2 connections");
            for (const auto& method : outcome.seen[1]) {
                require(method != "rows.write" && method != "documents.save",
                        "T13 conn2 never sent rows.write or deleted documents.save");
            }
        }

        // Subcase 2: `rows.write` IS transmitted on connection 1, connection drops, connection 2 lacks `rows.replace_refs.v1`.
        {
            const fs::path db2 = dir / "nodetool2.sqlite3";
            FakeDaemon daemon(db2, {
                [scriptRow, projRow, stageFile](FakeSession& session) {
                    session.welcome([](wire::Welcome& w) {
                        w.capabilities = {"store.generic.v1", "rows.replace_refs.v1"};
                    });
                    const wire::Request r1 = session.request();
                    require(r1.method == "rows.get", "sub2 conn1 script get");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                        FakeSession::payloadOf(scriptRow.dump())));
                    const wire::Request r2 = session.request();
                    require(r2.method == "rows.get", "sub2 conn1 project get");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                        FakeSession::payloadOf(projRow.dump())));
                    const wire::Request r3 = session.request();
                    require(r3.method == "assets.stage", "sub2 conn1 assets.stage");
                    session.sendBytes(FakeSession::encode(
                        wire::FrameType::Response,
                        wire::toJson(wire::Response{r3.id, {{"handle", "h2"}, {"path", wire::pathUtf8(stageFile)}}, std::nullopt})));
                    const wire::Request r4 = session.request();
                    require(r4.method == "rows.write", "sub2 conn1 received rows.write");
                    session.close();
                },
                [](FakeSession& session) {
                    session.welcome([](wire::Welcome& w) {
                        w.capabilities = {"store.generic.v1"};
                    });
                    const auto until = Clock::now() + milliseconds(15000);
                    while (Clock::now() < until) {
                        auto frame = session.read(milliseconds(1000));
                        if (!frame) break;
                        if (frame->type != wire::FrameType::Request) continue;
                        const wire::Request parsed = okValue(wire::parseRequest(frame->header), "sub2 conn2 request");
                        session.seen.push_back(parsed.method);
                    }
                },
            });

            auto client = okValue(Client::connect(fakeOptions(db2)), "connect T13 downgrade-after-send");
            DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
            auto docs = openDocuments(client, grants);
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{baseAt, 0}, bytes(R"({"name":"Sent Before Drop"})"), {}, {}};
            const auto res = docs->save(std::move(req)).wait();
            require(!res && res.error().code == Errc::Offline && res.error().subject == "outcome_unknown",
                    "T13 already-sent rows.write reports outcome_unknown on downgraded reconnect: " +
                        (res ? std::string("ok") : describe(res.error())));
            (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
            close(client);
            const FakeOutcome outcome = daemon.finish();
            require(outcome.failure.empty(), "T13 subcase 2 fake daemon failed: " + outcome.failure);
            require(outcome.seen.size() == 2, "T13 subcase 2 used 2 connections");
            for (const auto& method : outcome.seen[1]) {
                require(method != "rows.write" && method != "documents.save",
                        "T13 conn2 neither retried rows.write nor called deleted documents.save, saw: " + method);
            }
        }
        fs::remove_all(dir);
    }
}

// N24: `rows.write` retryability follows daemon.cpp payload precedence (non-empty
// payload is the entire write body), and inconsistent header vs payload mutationId
// is rejected locally before hitting the wire.
void rowsWriteRetryability() {
    const fs::path dir = freshDir("client-rows-write-retry");
    const fs::path db = dir / "nodetool.sqlite3";
    const std::string mut1 = hex32();
    const std::string mut2 = hex32();
    const std::string mut3 = hex32();
    const std::string mut4 = hex32();

    FakeDaemon daemon(db, {
        // Connection 1: receives a non-idempotent rows.write (payload omits mutationId) and drops.
        [](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1"}; });
            std::string body;
            const wire::Request req = session.request(&body);
            require(req.method == "rows.write", "conn1 expected rows.write");
            require(body.find("mutationId") == std::string::npos, "conn1 payload has no mutationId");
            session.close();
        },
        // Connection 2: receives a payload-only mutationId rows.write and drops (client must retry!).
        [mut1](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1"}; });
            std::string body;
            const wire::Request req = session.request(&body);
            require(req.method == "rows.write", "conn2 expected rows.write");
            require(body.find(mut1) != std::string::npos, "conn2 payload carries mut1");
            session.close();
        },
        // Connection 3: answers retried mut1, then receives empty-payload header-only mut2 and drops.
        [mut1, mut2](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1"}; });
            std::string body1;
            const wire::Request r1 = session.request(&body1);
            require(r1.method == "rows.write" && body1.find(mut1) != std::string::npos, "conn3 got retried mut1");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r1.id, {{"replayed", true}}, std::nullopt}),
                FakeSession::payloadOf(R"({"results":[]})")));

            std::string body2;
            const wire::Request r2 = session.request(&body2);
            require(r2.method == "rows.write" && body2.empty() && r2.params.value("mutationId", "") == mut2,
                    "conn3 got header-only mut2");
            session.close();
        },
        // Connection 4: answers retried mut2, then receives typed rowsWrite(mut3) and drops.
        [mut2, mut3](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1"}; });
            const wire::Request r2 = session.request();
            require(r2.method == "rows.write" && r2.params.value("mutationId", "") == mut2, "conn4 got retried mut2");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r2.id, {{"replayed", false}}, std::nullopt}),
                FakeSession::payloadOf(R"({"results":[]})")));

            std::string body3;
            const wire::Request r3 = session.request(&body3);
            require(r3.method == "rows.write" && r3.params.value("mutationId", "") == mut3 &&
                        body3.find(mut3) != std::string::npos,
                    "conn4 got rowsWrite mut3");
            session.close();
        },
        // Connection 5: answers retried mut3, then waits for close.
        [mut3](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1"}; });
            std::string body3;
            const wire::Request r3 = session.request(&body3);
            require(r3.method == "rows.write" && body3.find(mut3) != std::string::npos, "conn5 got retried mut3");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r3.id, {{"replayed", true}}, std::nullopt}),
                FakeSession::payloadOf(R"({"results":[]})")));
            session.waitClosed();
        },
    });

    auto client = okValue(Client::connect(fakeOptions(db)), "connect fake daemon for N24");

    // 1. Inconsistent header vs payload mutationId is rejected locally without touching the wire.
    {
        const auto missingInPayload =
            client->call("rows.write", {{"mutationId", mut4}}, bytes(R"({"ops":[]})")).wait();
        require(!missingInPayload && missingInPayload.error().code == Errc::Invalid &&
                    missingInPayload.error().subject == "mutationId",
                "header mutationId without payload mutationId rejected locally");

        const auto mismatched =
            client->call("rows.write", {{"mutationId", mut1}}, bytes(Json{{"mutationId", mut2}, {"ops", Json::array()}}.dump())).wait();
        require(!mismatched && mismatched.error().code == Errc::Invalid &&
                    mismatched.error().subject == "mutationId",
                "mismatched header vs payload mutationId rejected locally");

        const auto nullHeader =
            client->call("rows.write", {{"mutationId", nullptr}}, bytes(Json{{"mutationId", mut1}, {"ops", Json::array()}}.dump())).wait();
        require(!nullHeader && nullHeader.error().code == Errc::Invalid &&
                    nullHeader.error().subject == "mutationId",
                "null header mutationId with non-null payload mutationId rejected locally");

        const auto badPayload =
            client->call("rows.write", {{"mutationId", mut1}}, bytes("not-json")).wait();
        require(!badPayload && badPayload.error().code == Errc::Invalid &&
                    badPayload.error().subject == "mutationId",
                "header mutationId with non-object payload rejected locally");
    }

    // 2. Non-idempotent payload (no mutationId) is NOT retried after connection loss.
    {
        const auto lost = client->call("rows.write", Json::object(), bytes(R"({"ops":[]})")).wait();
        require(!lost && lost.error().code == Errc::Offline && lost.error().subject == "outcome_unknown",
                "rows.write without mutationId ends with outcome_unknown");
    }

    // 3. Payload-only mutationId (header omits it) IS retried on reconnect.
    {
        const Reply ok = okValue(
            client->call("rows.write", Json::object(), bytes(Json{{"mutationId", mut1}, {"ops", Json::array()}}.dump())).wait(),
            "payload-only mutationId retried on reconnect");
        require(ok.result.value("replayed", false), "retried mut1 answered replayed=true");
    }

    // 4. Empty payload with header mutationId IS retried on reconnect.
    {
        const Reply ok = okValue(
            client->call("rows.write", {{"mutationId", mut2}, {"ops", Json::array()}}, {}).wait(),
            "empty-payload header mutationId retried on reconnect");
        require(ok.result.is_object(), "retried mut2 succeeded");
    }

    // 5. Typed rowsWrite helper with mutationId IS retried on reconnect.
    {
        RowsWriteRequest req;
        req.mutationId = mut3;
        const RowsWriteReply ok = okValue(rowsWrite(*client, std::move(req)).wait(), "typed rowsWrite retried");
        require(ok.replayed, "typed rowsWrite replay flag preserved");
    }

    close(client);
    const FakeOutcome outcome = daemon.finish();
    require(outcome.failure.empty(), "N24 fake daemon failed: " + outcome.failure);
    fs::remove_all(dir);
}

// N31: Typed C++ `Client::sqlQuery` / `sqlQuery(...)` helper covering column
// metadata, typed row decoding (int, text, real, null, blob), wire errors,
// corrupt payload detection, and reconnect retryability.
void typedSqlQuery() {
    // Part A: Real daemon integration (columns, types, empty set, wire errors).
    {
        const Fixture f = makeFixture("client-sql-query", 0);
        sql(f.database, "CREATE TABLE client_sql_items (id INTEGER PRIMARY KEY, label TEXT, score REAL, note TEXT, raw BLOB)");
        sql(f.database, "INSERT INTO client_sql_items (id, label, score, note, raw) VALUES (1, 'alpha', 2.5, NULL, X'0102FF')");
        sql(f.database, "INSERT INTO client_sql_items (id, label, score, note, raw) VALUES (2, 'beta', -0.25, 'ok', X'')");

        auto client = connect(f.database);
        require(client->supports(wire::capability::kSql), "daemon advertises sql.v1");

        // 1. Parameterized query: verifies columns + all SQLite value types.
        SqlQueryRequest q1;
        q1.sql = "SELECT id, label, score, note, raw FROM client_sql_items WHERE id >= ? ORDER BY id";
        q1.params = Json::array({1});
        const SqlQueryResult r1 = okValue(client->sqlQuery(std::move(q1)).wait(), "typed sqlQuery");
        const std::vector<std::string> expectedCols{"id", "label", "score", "note", "raw"};
        require(r1.columns == expectedCols, "sqlQuery columns match");
        require(r1.rows.size() == 2, "sqlQuery returned 2 rows");
        require(r1.rows[0].size() == 5 && r1.rows[0][0] == 1 && r1.rows[0][1] == "alpha" &&
                    r1.rows[0][2] == 2.5 && r1.rows[0][3].is_null() &&
                    r1.rows[0][4].is_object() && r1.rows[0][4].at("$blob") == "AQL/",
                "row 0 decoded accurately: " + Json(r1.rows[0]).dump());
        require(r1.rows[1].size() == 5 && r1.rows[1][0] == 2 && r1.rows[1][1] == "beta" &&
                    r1.rows[1][2] == -0.25 && r1.rows[1][3] == "ok" &&
                    r1.rows[1][4].is_object() && r1.rows[1][4].at("$blob") == "",
                "row 1 decoded accurately");

        // 2. Empty result still carries column metadata (using free-function wrapper).
        SqlQueryRequest qEmpty;
        qEmpty.sql = "SELECT id, label FROM client_sql_items WHERE id = ?";
        qEmpty.params = Json::array({999});
        const SqlQueryResult rEmpty = okValue(sqlQuery(*client, std::move(qEmpty)).wait(), "empty sqlQuery");
        require(rEmpty.columns == std::vector<std::string>({"id", "label"}) && rEmpty.rows.empty(),
                "empty result preserves columns");

        // 3. Wire SQL errors: read-only write refusal, syntax/missing table, authorizer refusal.
        {
            const auto ro = client->sqlQuery({.sql = "INSERT INTO client_sql_items (id, label) VALUES (3, 'x')"}).wait();
            require(!ro && ro.error().code == Errc::Invalid, "write via sqlQuery refused");
            const Json data = Json::parse(ro.error().subject, nullptr, false);
            require(data.is_object() && data.value("errcode", 0) == 8, "SQLITE_READONLY propagated: " + ro.error().subject);
        }
        {
            const auto badSql = client->sqlQuery({.sql = "SELECT * FROM nonexistent_table_xyz"}).wait();
            require(!badSql && badSql.error().code == Errc::Invalid, "missing table refused");
            const Json data = Json::parse(badSql.error().subject, nullptr, false);
            require(data.is_object() && data.value("errcode", 0) == 1, "SQLITE_ERROR propagated: " + badSql.error().subject);
        }
        {
            const auto auth = client->sqlQuery({.sql = "SELECT * FROM nodetool_secrets"}).wait();
            require(!auth && auth.error().code == Errc::Invalid, "nodetool_secrets refused by authorizer");
            const Json data = Json::parse(auth.error().subject, nullptr, false);
            require(data.is_object() && data.value("errcode", 0) == 23, "SQLITE_AUTH propagated: " + auth.error().subject);
        }

        close(client);
        finish(f);
    }

    // Part B: Reconnect retryability (read-lane retries; txId does not) & corrupt reply detection.
    {
        const fs::path dir = freshDir("client-sql-query-fake");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon daemon(db, {
            [](FakeSession& session) {
                session.welcome([](wire::Welcome& w) { w.capabilities = {"sql.v1"}; });
                const wire::Request r = session.request();
                require(r.method == "sql.query" && !r.params.contains("txId"), "conn1 read-lane sql.query");
                session.close();
            },
            [](FakeSession& session) {
                session.welcome([](wire::Welcome& w) { w.capabilities = {"sql.v1"}; });
                const wire::Request r1 = session.request();
                require(r1.method == "sql.query" && !r1.params.contains("txId"), "conn2 retried read-lane sql.query");
                session.sendBytes(FakeSession::encode(
                    wire::FrameType::Response,
                    wire::toJson(wire::Response{r1.id, {{"columns", Json::array({"n"})}}, std::nullopt}),
                    FakeSession::payloadOf("[[42]]")));

                const wire::Request r2 = session.request();
                require(r2.method == "sql.query" && r2.params.value("txId", "") == "tx-1", "conn2 tx sql.query");
                session.close();
            },
            [](FakeSession& session) {
                session.welcome([](wire::Welcome& w) { w.capabilities = {"sql.v1"}; });
                const wire::Request r3 = session.request();
                require(r3.method == "sql.query" && r3.params.value("sql", "") == "SELECT bad", "conn3 corrupt test");
                session.sendBytes(FakeSession::encode(
                    wire::FrameType::Response,
                    wire::toJson(wire::Response{r3.id, {{"columns", Json::array({"x"})}}, std::nullopt}),
                    FakeSession::payloadOf(R"({"not":"an-array"})")));
                session.waitClosed();
            },
        });

        auto client = okValue(Client::connect(fakeOptions(db)), "connect fake daemon for N31");
        const SqlQueryResult retried = okValue(client->sqlQuery({.sql = "SELECT 42 AS n"}).wait(), "read-lane sqlQuery retried");
        require(retried.columns == std::vector<std::string>({"n"}) && retried.rows.size() == 1 && retried.rows[0][0] == 42,
                "retried sqlQuery decoded");

        SqlQueryRequest txReq;
        txReq.sql = "SELECT 1";
        txReq.txId = "tx-1";
        const auto txLost = client->sqlQuery(std::move(txReq)).wait();
        require(!txLost && txLost.error().code == Errc::Offline && txLost.error().subject == "outcome_unknown",
                "tx sqlQuery is not retried on reconnect");

        const auto corrupt = client->sqlQuery({.sql = "SELECT bad"}).wait();
        require(!corrupt && corrupt.error().code == Errc::Corrupt, "non-array sql.query payload returns Corrupt");

        close(client);
        const FakeOutcome outcome = daemon.finish();
        require(outcome.failure.empty(), "N31 fake daemon failed: " + outcome.failure);
        fs::remove_all(dir);
    }
}

// N21, N22, N23, N27: First publication path allocation & project lookup error
// propagation, `file_changed` reload/validate/3-way merge/retry, atomic asset
// reference updates in `rows.write`, and off-IO-thread staging with cancellation.
void scriptGenericWriterDefects() {
    using namespace documents;

    // Part A: N21 first publication (safe stem, collision suffix, Windows reserved, row-only project)
    //       + N23 asset-reference extraction & atomic replacement in `rows.write`.
    {
        const Fixture f = makeFixture("client-script-n21-n23", 1);
        const std::string projectId = f.users.at("1").at("projectId");
        const fs::path folder = f.folder("1");
        auto client = connect(f.database);
        DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
        auto docs = openDocuments(client, grants);

        const std::string initUpdated = "2026-12-10T10:00:00.000Z";
        const std::string assetA = hex32();
        const std::string assetB = hex32();
        const std::string assetC = hex32();
        const std::string staleAsset = hex32();

        // 1. Script with file_path = NULL in folder-backed project + unsafe characters in name.
        const std::string s1 = hex32();
        const std::string doc1 = R"({"cast":[],"sections":[{"id":"sec1","lines":[{"id":"l1","text":"hi","takes":[{"id":"t1","assetId":")" +
                                 assetA + R"(","durationMs":1000,"words":[],"textSnapshot":"hi","voiceSnapshot":null,"createdAt":"2026-12-10T10:00:00.000Z"}]}]}]})";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + s1 + "', '1', '" + projectId + "', 'My: Script / 1?', '" + doc1 + "', NULL, NULL, '" +
                            initUpdated + "', '" + initUpdated + "')");
        // Seed stale legacy ref rows (version_id = '') that N23 must clear atomically.
        sql(f.database, "INSERT INTO nodetool_document_ref_sets (id, document_type, document_id, version_id, content_hash, written_at) "
                        "VALUES ('" + hex32() + "', 'script', '" + s1 + "', '', 'stalehash', '" + initUpdated + "')");
        sql(f.database, "INSERT INTO nodetool_document_refs (id, document_type, document_id, scope, version_id, file) "
                        "VALUES ('" + hex32() + "', 'script', '" + s1 + "', 'viewer', '', '" + staleAsset + "')");

        const std::string updatedDoc1 =
            R"({"cast":[{"id":"c1","name":"Hero","entityId":")" + assetC +
            R"("}],"sections":[{"id":"sec1","lines":[{"id":"l1","speakerId":"c1","text":"hi v2","takes":[{"id":"t2","assetId":")" +
            assetB + R"(","durationMs":1200,"words":[],"textSnapshot":"hi v2","voiceSnapshot":null,"createdAt":"2026-12-10T10:01:00.000Z"}]}]}]})";
        SaveRequest r1{DocumentKind::Script, s1, hex32(), Revision{initUpdated, 0},
                       bytes(R"({"document":)" + updatedDoc1 + "}"), {}, {}};
        const SaveResult saved1 = okValue(docs->save(std::move(r1)).wait(), "N21 first publish save");
        const std::string expectedRel1 = "Scripts/My Script 1.script.json";
        require(sqlText(f.database, "SELECT file_path FROM scripts WHERE id = '" + s1 + "'") == expectedRel1,
                "N21 allocated safe relative path");
        const fs::path abs1 = folder / "Scripts" / "My Script 1.script.json";
        require(fs::exists(abs1), "N21 published project file on disk");
        const std::string disk1 = readFile(abs1);
        require(disk1.find(assetB) != std::string::npos, "N21 published updated script body");
        require(sqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + s1 + "'") == wire::sha256Hex(disk1),
                "N21 recorded matching file_hash");

        // Verify N23 asset refs updated atomically and stale legacy set removed.
        const std::string storedDoc1 = sqlText(f.database, "SELECT document FROM scripts WHERE id = '" + s1 + "'");
        const std::string expectedHash1 = wire::sha256Hex(storedDoc1);
        const std::string expectedVer1 = "current:" + expectedHash1;
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") == "1",
                "N23 exactly one ref set row");
        require(sqlText(f.database, "SELECT version_id || '|' || content_hash FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") ==
                    expectedVer1 + "|" + expectedHash1,
                "N23 ref set keyed by content hash");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 + "' AND file='" + staleAsset + "'") == "0",
                "N23 stale ref removed");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 + "' AND file='" + assetA + "'") == "0",
                "N23 replaced take ref absent");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                        "' AND version_id='" + expectedVer1 + "' AND file='" + assetB + "'") == "2",
                "N23 new take asset has viewer+editor refs");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                        "' AND version_id='" + expectedVer1 + "' AND file='" + assetC + "'") == "2",
                "N23 speaker entityId has viewer+editor refs");

        // Stale-base conflict must NOT alter existing ref rows.
        SaveRequest staleReq{DocumentKind::Script, s1, hex32(), Revision{initUpdated, 0},
                             bytes(R"({"document":{"cast":[],"sections":[]}})"), {}, {}};
        const auto staleRes = docs->save(std::move(staleReq)).wait();
        require(!staleRes && staleRes.error().code == Errc::Conflict, "stale save refused");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 + "'") == "4",
                "N23 refs untouched on failed save");

        // Clearing refs removes all nodetool_document_refs rows for the script.
        SaveRequest clearReq{DocumentKind::Script, s1, hex32(), Revision{saved1.revision.updatedAt, 0},
                             bytes(R"({"document":{"cast":[],"sections":[]}})"), {}, {}};
        const SaveResult cleared1 = okValue(docs->save(std::move(clearReq)).wait(), "clear script refs");
        require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 + "'") == "0",
                "N23 clearing document clears ref rows");

        // N23 (>126 refs): 150 distinct asset refs materialize completely in one atomic `rows.write` (`replaceRefs`).
        {
            Json takes = Json::array();
            std::vector<std::string> manyAssets;
            manyAssets.reserve(150);
            for (int i = 0; i < 150; ++i) {
                std::string aid = hex32();
                manyAssets.push_back(aid);
                takes.push_back({{"id", "t" + std::to_string(i)},
                                 {"assetId", std::move(aid)},
                                 {"durationMs", 500},
                                 {"words", Json::array()},
                                 {"textSnapshot", "line"},
                                 {"voiceSnapshot", nullptr},
                                 {"createdAt", "2026-12-10T10:02:00.000Z"}});
            }
            const Json bigDoc = {
                {"cast", Json::array()},
                {"sections", Json::array({{{"id", "sec1"},
                                           {"lines", Json::array({{{"id", "l1"}, {"text", "line"}, {"takes", std::move(takes)}}})}}})},
            };
            SaveRequest bigReq{DocumentKind::Script, s1, hex32(), Revision{cleared1.revision.updatedAt, 0},
                               bytes(Json{{"document", bigDoc}}.dump()), {}, {}};
            const SaveResult bigSaved = okValue(docs->save(std::move(bigReq)).wait(), "N23 save script with 150 distinct asset refs");
            const std::string storedBigDoc = sqlText(f.database, "SELECT document FROM scripts WHERE id = '" + s1 + "'");
            const std::string bigHash = wire::sha256Hex(storedBigDoc);
            const std::string bigVer = "current:" + bigHash;
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") == "1",
                    "N23 150-ref save writes exactly one ref set");
            require(sqlText(f.database, "SELECT version_id || '|' || content_hash FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") ==
                        bigVer + "|" + bigHash,
                    "N23 150-ref set keyed by content hash");
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                            "' AND version_id='" + bigVer + "'") == "300",
                    "N23 150 distinct asset refs x 2 scopes (viewer+editor) = 300 rows materialized");
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                            "' AND version_id='" + bigVer + "' AND file='" + manyAssets.front() + "'") == "2" &&
                        sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                                "' AND version_id='" + bigVer + "' AND file='" + manyAssets.back() + "'") == "2",
                    "N23 first and last of 150 refs both present in viewer+editor scopes");

            // N23 (>10,000 refs): 10,050 distinct asset refs commit atomically in one `rows.write` (`replaceRefs`).
            constexpr int kHugeRefCount = 10050;
            Json hugeCast = Json::array();
            std::string firstHugeAsset;
            std::string lastHugeAsset;
            for (int i = 0; i < kHugeRefCount; ++i) {
                std::array<char, 33> buf{};
                (void)std::snprintf(buf.data(), buf.size(), "a00000000000000000000000%08x", static_cast<unsigned>(i));
                std::string aid(buf.data(), 32);
                if (i == 0) firstHugeAsset = aid;
                if (i == kHugeRefCount - 1) lastHugeAsset = aid;
                hugeCast.push_back({{"id", "c" + std::to_string(i)}, {"name", "S"}, {"entityId", std::move(aid)}});
            }
            const Json hugeDoc = {{"cast", std::move(hugeCast)}, {"sections", Json::array()}};
            SaveRequest hugeReq{DocumentKind::Script, s1, hex32(), Revision{bigSaved.revision.updatedAt, 0},
                                bytes(Json{{"document", hugeDoc}}.dump()), {}, {}};
            (void)okValue(docs->save(std::move(hugeReq)).wait(), "N23 save script with 10,050 distinct asset refs");
            const std::string storedHugeDoc = sqlText(f.database, "SELECT document FROM scripts WHERE id = '" + s1 + "'");
            const std::string hugeHash = wire::sha256Hex(storedHugeDoc);
            const std::string hugeVer = "current:" + hugeHash;
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") == "1",
                    "N23 10,050-ref save writes exactly one ref set");
            require(sqlText(f.database, "SELECT version_id || '|' || content_hash FROM nodetool_document_ref_sets WHERE document_type='script' AND document_id='" + s1 + "'") ==
                        hugeVer + "|" + hugeHash,
                    "N23 10,050-ref set keyed by content hash");
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                            "' AND version_id='" + hugeVer + "'") == std::to_string(kHugeRefCount * 2),
                    "N23 all 10,050 distinct refs x 2 scopes = 20,100 rows materialized");
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                            "' AND version_id='" + hugeVer + "' AND file='" + firstHugeAsset + "'") == "2" &&
                        sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + s1 +
                                                "' AND version_id='" + hugeVer + "' AND file='" + lastHugeAsset + "'") == "2",
                    "N23 first and last of 10,050 refs present in viewer+editor scopes");
        }

        // 2. Collision suffix: second script with same name & file_path = NULL gets `-2`.
        const std::string s2 = hex32();
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + s2 + "', '1', '" + projectId + "', 'My: Script / 1?', '{\"cast\":[],\"sections\":[]}', NULL, NULL, '" +
                            initUpdated + "', '" + initUpdated + "')");
        SaveRequest r2{DocumentKind::Script, s2, hex32(), Revision{initUpdated, 0}, bytes(R"({"name":"My: Script / 1?"})"), {}, {}};
        (void)okValue(docs->save(std::move(r2)).wait(), "N21 collision suffix save");
        require(sqlText(f.database, "SELECT file_path FROM scripts WHERE id = '" + s2 + "'") == "Scripts/My Script 1-2.script.json",
                "N21 allocated non-colliding -2 suffix");
        require(fs::exists(folder / "Scripts" / "My Script 1-2.script.json"), "N21 published -2 file");

        // 3. Windows reserved stem (`CON`) becomes `CON-file.script.json`.
        const std::string s3 = hex32();
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + s3 + "', '1', '" + projectId + "', 'CON', '{\"cast\":[],\"sections\":[]}', NULL, NULL, '" +
                            initUpdated + "', '" + initUpdated + "')");
        SaveRequest r3{DocumentKind::Script, s3, hex32(), Revision{initUpdated, 0}, bytes(R"({"name":"CON"})"), {}, {}};
        (void)okValue(docs->save(std::move(r3)).wait(), "N21 windows reserved save");
        require(sqlText(f.database, "SELECT file_path FROM scripts WHERE id = '" + s3 + "'") == "Scripts/CON-file.script.json",
                "N21 avoided Windows reserved filename");

        // 4. Confirmed row-only project (workspace_id = NULL) succeeds without writing a file.
        const std::string rowOnlyProj = hex32();
        sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) "
                        "VALUES ('" + rowOnlyProj + "', '1', 'No Folder', 'standard', NULL, '" + initUpdated + "', '" + initUpdated + "')");
        const std::string s4 = hex32();
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + s4 + "', '1', '" + rowOnlyProj + "', 'Cloud Script', '{\"cast\":[],\"sections\":[]}', NULL, NULL, '" +
                            initUpdated + "', '" + initUpdated + "')");
        SaveRequest r4{DocumentKind::Script, s4, hex32(), Revision{initUpdated, 0}, bytes(R"({"name":"Cloud Script v2"})"), {}, {}};
        (void)okValue(docs->save(std::move(r4)).wait(), "N21 confirmed row-only project save");
        require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + s4 + "'") == "Cloud Script v2", "row-only script updated");
        require(sqlText(f.database, "SELECT COALESCE(file_path, '') FROM scripts WHERE id = '" + s4 + "'").empty(), "row-only script has no file_path");

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }

    // Part B: N21 project lookup failure & inaccessible folder MUST propagate (never fall through to row-only save).
    {
        const fs::path dir = freshDir("client-script-n21-errors");
        const fs::path db = dir / "nodetool.sqlite3";
        const std::string sid = hex32();
        const std::string pid = hex32();
        const std::string baseAt = "2026-12-10T10:00:00.000Z";
        const Json scriptRow = {{"id", sid}, {"project_id", pid}, {"name", "S"}, {"document", R"({"cast":[],"sections":[]})"},
                                {"file_path", nullptr}, {"file_hash", nullptr}, {"updated_at", baseAt}};

        FakeDaemon daemon(db, {[sid, pid, scriptRow](FakeSession& session) {
            session.welcome([](wire::Welcome& w) { w.capabilities = {"store.generic.v1", "rows.replace_refs.v1"}; });
            // Attempt 1: project rows.get fails with Internal -> must propagate without calling rows.write.
            const wire::Request g1 = session.request();
            require(g1.method == "rows.get" && g1.params.at("kind") == "script", "attempt1 script get");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{g1.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(scriptRow.dump())));
            const wire::Request p1 = session.request();
            require(p1.method == "rows.get" && p1.params.at("kind") == "project", "attempt1 project get");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{p1.id, Json(), wire::WireError::make(wire::ErrorCode::Internal, "project db error")})));

            // Attempt 2: project folder exists in metadata but is_accessible == false -> must fail without rows.write.
            const wire::Request g2 = session.request();
            require(g2.method == "rows.get" && g2.params.at("kind") == "script", "attempt2 script get");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{g2.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(scriptRow.dump())));
            const wire::Request p2 = session.request();
            require(p2.method == "rows.get" && p2.params.at("kind") == "project", "attempt2 project get");
            const Json unavailProj = {{"id", pid},
                                      {"workspace_id", "ws1"},
                                      {"folder", {{"workspace_id", "ws1"}, {"path", "/nonexistent/offline/folder"}, {"is_accessible", false}}}};
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{p2.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(unavailProj.dump())));
            session.waitClosed();
        }});

        auto client = okValue(Client::connect(fakeOptions(db)), "connect fake daemon for N21 errors");
        DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
        auto docs = openDocuments(client, grants);

        SaveRequest req1{DocumentKind::Script, sid, hex32(), Revision{baseAt, 0}, bytes(R"({"name":"Should Fail"})"), {}, {}};
        const auto res1 = docs->save(std::move(req1)).wait();
        require(!res1 && res1.error().code == Errc::Internal, "N21 project lookup error propagated");

        SaveRequest req2{DocumentKind::Script, sid, hex32(), Revision{baseAt, 0}, bytes(R"({"name":"Should Fail 2"})"), {}, {}};
        const auto res2 = docs->save(std::move(req2)).wait();
        require(!res2 && res2.error().code == Errc::NotFound && res2.error().subject == "folder",
                "N21 inaccessible project folder refused");

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        const FakeOutcome outcome = daemon.finish();
        require(outcome.failure.empty(), "N21 error fake daemon failed: " + outcome.failure);
        const std::vector<std::string> expected{"rows.get", "rows.get", "rows.get", "rows.get"};
        require(outcome.seen.size() == 1 && outcome.seen[0] == expected,
                "N21 never fell through to rows.write on lookup/folder failure");
        fs::remove_all(dir);
    }

    // Part C: N22 `file_changed` reload, validate, 3-way merge, retry against observed hash,
    //       and actionable conflict on unmergeable or invalid external edits.
    {
        const Fixture f = makeFixture("client-script-n22", 1);
        const std::string projectId = f.users.at("1").at("projectId");
        const fs::path folder = f.folder("1");
        const std::string sid = hex32();
        const std::string relPath = "Scripts/Merge.script.json";
        const fs::path absPath = folder / "Scripts" / "Merge.script.json";
        const std::string assetDisk = hex32();
        const std::string initDoc =
            R"({"cast":[{"id":"c1","name":"Alice"}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"Hello","takes":[]}]}]})";
        const std::string initFile =
            "{\n  \"format\": \"nodetool.script\",\n  \"version\": 1,\n  \"id\": \"" + sid + "\",\n  \"document\": " + initDoc + "\n}\n";
        fs::create_directories(absPath.parent_path());
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << initFile;
            require(out.good(), "write initial merge file");
        }
        std::string curUpdated = "2026-12-10T10:00:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + sid + "', '1', '" + projectId + "', 'Merge', '" + initDoc + "', '" + relPath + "', '" +
                            wire::sha256Hex(initFile) + "', '" + curUpdated + "', '" + curUpdated + "')");

        auto client = connect(f.database);
        DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
        auto docs = openDocuments(client, grants);

        // 1. Formatting-only external edit (different whitespace, identical JSON document) merges cleanly.
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << R"({"format":"nodetool.script","version":1,"id":")" << sid << R"(","document":)" << initDoc << "}";
            require(out.good(), "write reformatted script file");
        }
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{curUpdated, 0}, bytes(R"({"name":"Merge Formatted"})"), {}, {}};
            const SaveResult res = okValue(docs->save(std::move(req)).wait(), "N22 formatting-only edit merged");
            curUpdated = res.revision.updatedAt;
            require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + sid + "'") == "Merge Formatted", "name updated");
            require(sqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + sid + "'") == wire::sha256Hex(readFile(absPath)),
                    "file_hash updated after formatting merge");
        }

        // 2. Valid external edit on disk + rename-only save adopts external document + updates asset refs.
        const std::string extDoc1 =
            R"({"cast":[{"id":"c1","name":"Alice","entityId":")" + assetDisk +
            R"("}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"Edited on disk","takes":[]}]}]})";
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << R"({"format":"nodetool.script","version":1,"id":")" << sid << R"(","document":)" << extDoc1 << "}\n";
            require(out.good(), "write valid external edit 1");
        }
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{curUpdated, 0}, bytes(R"({"name":"Merge Adopted"})"), {}, {}};
            const SaveResult res = okValue(docs->save(std::move(req)).wait(), "N22 metadata save adopted valid external edit");
            curUpdated = res.revision.updatedAt;
            const std::string dbDoc = sqlText(f.database, "SELECT document FROM scripts WHERE id = '" + sid + "'");
            require(dbDoc.find("Edited on disk") != std::string::npos, "N22 adopted disk text into DB: " + dbDoc);
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type='script' AND document_id='" + sid +
                                            "' AND file='" + assetDisk + "'") == "2",
                    "N22+N23 adopted disk asset ref materialized");
        }

        // 3. Valid external edit + compatible concurrent document edit -> 3-way merge!
        // Disk adds speaker c2 and edits l1.direction; app adds line l2 in section s1.
        const std::string extDoc2 =
            R"({"cast":[{"id":"c1","name":"Alice","entityId":")" + assetDisk +
            R"("},{"id":"c2","name":"Bob"}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"Edited on disk","direction":"whisper","takes":[]}]}]})";
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << R"({"format":"nodetool.script","version":1,"id":")" << sid << R"(","document":)" << extDoc2 << "}\n";
            require(out.good(), "write valid external edit 2");
        }
        const std::string appDoc2 =
            R"({"cast":[{"id":"c1","name":"Alice","entityId":")" + assetDisk +
            R"("}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"Edited on disk","takes":[]},{"id":"l2","speakerId":"c1","text":"App line 2","takes":[]}]}]})";
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{curUpdated, 0},
                            bytes(R"({"document":)" + appDoc2 + "}"), {}, {}};
            const SaveResult res = okValue(docs->save(std::move(req)).wait(), "N22 3-way compatible merge succeeded");
            curUpdated = res.revision.updatedAt;
            const std::string mergedDb = sqlText(f.database, "SELECT document FROM scripts WHERE id = '" + sid + "'");
            require(mergedDb.find("\"Bob\"") != std::string::npos &&
                        mergedDb.find("\"whisper\"") != std::string::npos &&
                        mergedDb.find("\"App line 2\"") != std::string::npos,
                    "N22 3-way merge kept both disk and app edits: " + mergedDb);
            const std::string mergedDisk = readFile(absPath);
            require(mergedDisk.find("\"Bob\"") != std::string::npos &&
                        mergedDisk.find("\"App line 2\"") != std::string::npos,
                    "N22 merged document published to disk");
            require(sqlText(f.database, "SELECT file_hash FROM scripts WHERE id = '" + sid + "'") == wire::sha256Hex(mergedDisk),
                    "N22 file_hash matches merged disk file");
        }

        // 4. Conflicting external edit on same field (`l1.text`) -> actionable Conflict, disk & DB preserved.
        const std::string conflictDiskDoc =
            R"({"cast":[{"id":"c1","name":"Alice","entityId":")" + assetDisk +
            R"("},{"id":"c2","name":"Bob"}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"Disk conflict text","direction":"whisper","takes":[]},{"id":"l2","speakerId":"c1","text":"App line 2","takes":[]}]}]})";
        const std::string conflictDiskFile =
            R"({"format":"nodetool.script","version":1,"id":")" + sid + R"(","document":)" + conflictDiskDoc + "}\n";
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << conflictDiskFile;
            require(out.good(), "write conflicting external edit");
        }
        const std::string conflictAppDoc =
            R"({"cast":[{"id":"c1","name":"Alice","entityId":")" + assetDisk +
            R"("},{"id":"c2","name":"Bob"}],"sections":[{"id":"s1","title":"Intro","lines":[{"id":"l1","speakerId":"c1","text":"App conflict text","direction":"whisper","takes":[]},{"id":"l2","speakerId":"c1","text":"App line 2","takes":[]}]}]})";
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{curUpdated, 0},
                            bytes(R"({"document":)" + conflictAppDoc + "}"), {}, {}};
            const auto res = docs->save(std::move(req)).wait();
            require(!res && res.error().code == Errc::Conflict, "N22 overlapping edit refused with Conflict");
            require(res.error().message.find("document.sections[s1].lines[l1].text") != std::string::npos,
                    "N22 conflict message names conflicting field: " + res.error().message);
            require(readFile(absPath) == conflictDiskFile, "N22 conflicting disk file preserved");
            require(sqlText(f.database, "SELECT updated_at FROM scripts WHERE id = '" + sid + "'") == curUpdated,
                    "N22 DB untouched on merge conflict");
        }

        // 5. Valid JSON on disk that violates script schema -> refused with Conflict, file preserved.
        const std::string invalidSchemaFile =
            R"({"format":"nodetool.script","version":1,"id":")" + sid + R"(","document":{"cast":"not-an-array","sections":[]}})";
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << invalidSchemaFile;
            require(out.good(), "write schema-invalid script file");
        }
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{curUpdated, 0}, bytes(R"({"name":"Should Refuse"})"), {}, {}};
            const auto res = docs->save(std::move(req)).wait();
            require(!res && res.error().code == Errc::Conflict, "N22 schema-invalid disk file refused");
            require(readFile(absPath) == invalidSchemaFile, "N22 schema-invalid disk file preserved");
        }

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }

    // Part D: N27 staging I/O runs on the document work lane (never blocking the IO thread)
    //       and cancellation before `rows.write` aborts without committing.
    {
        const Fixture f = makeFixture("client-script-n27", 1);
        const std::string projectId = f.users.at("1").at("projectId");
        const fs::path folder = f.folder("1");
        const std::string sid = hex32();
        const std::string relPath = "Scripts/WorkLane.script.json";
        const fs::path absPath = folder / "Scripts" / "WorkLane.script.json";
        const std::string initDoc = R"({"cast":[],"sections":[]})";
        const std::string initFile =
            "{\n  \"format\": \"nodetool.script\",\n  \"version\": 1,\n  \"id\": \"" + sid +
            "\",\n  \"document\": {\n    \"cast\": [],\n    \"sections\": []\n  }\n}\n";
        fs::create_directories(absPath.parent_path());
        {
            std::ofstream out(absPath, std::ios::binary | std::ios::trunc);
            out << initFile;
            require(out.good(), "write initial work-lane script file");
        }
        const std::string initUpdated = "2026-12-10T10:00:00.000Z";
        sql(f.database, "INSERT INTO scripts (id, user_id, project_id, name, document, file_path, file_hash, created_at, updated_at) "
                        "VALUES ('" + sid + "', '1', '" + projectId + "', 'Original', '" + initDoc + "', '" + relPath + "', '" +
                            wire::sha256Hex(initFile) + "', '" + initUpdated + "', '" + initUpdated + "')");

        auto client = connect(f.database);
        auto workLane = std::make_shared<Lane>(1);
        DocumentGrants grants{"1", "", {DocumentKind::Script}, {DocumentKind::Script}};
        auto docs = openDocuments(client, grants, workLane);

        // Hold the single-threaded document work lane open with a gate.
        auto entered = std::make_shared<std::promise<void>>();
        auto release = std::make_shared<std::promise<void>>();
        std::shared_future<void> releaseFut = release->get_future().share();
        require(workLane->post(Priority::Interactive, [entered, releaseFut](std::stop_token) {
                    entered->set_value();
                    (void)releaseFut.wait_for(std::chrono::seconds(10));
                }).has_value(),
                "post gate job to work lane");
        require(entered->get_future().wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "work lane entered gate");

        // Start a script save; rows.get + rows.get(project) + assets.stage finish on the IO thread,
        // then staging file write queues onto the blocked workLane.
        {
            SaveRequest req{DocumentKind::Script, sid, hex32(), Revision{initUpdated, 0},
                            bytes(R"({"name":"Cancelled Before Write"})"), {}, {}};
            auto pendingSave = docs->save(std::move(req));
            // Give the IO thread a moment to reach assets.stage and queue staging onto workLane.
            std::this_thread::sleep_for(milliseconds(150));
            // Prove the client transport/IO thread is completely responsive while workLane is blocked!
            const auto ping = client->call("daemon.status", Json::object(), {}, {Priority::Interactive, milliseconds(2000)}).wait();
            require(ping.has_value(), "N27 client IO thread remains responsive while staging lane is blocked");
            // Cancel by dropping pendingSave BEFORE releasing the work lane.
        }
        release->set_value();
        // Wait for the cancelled staging job to drain on the work lane.
        auto drained = std::make_shared<std::promise<void>>();
        require(workLane->post(Priority::Background, [drained](std::stop_token) { drained->set_value(); }).has_value(),
                "post drain marker");
        require(drained->get_future().wait_for(std::chrono::seconds(5)) == std::future_status::ready,
                "work lane drained");
        std::this_thread::sleep_for(milliseconds(100));

        require(sqlText(f.database, "SELECT name FROM scripts WHERE id = '" + sid + "'") == "Original",
                "N27 cancelled staging did not submit rows.write");
        require(readFile(absPath) == initFile, "N27 cancelled staging left project file untouched");

        // NEW3: Shutting down and destroying Documents must NOT shut down a caller-injected Lane.
        require(docs->shutdown(Clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete,
                "NEW3 Documents::shutdown returns Complete for injected Lane");
        docs.reset();
        auto stillAlive = std::make_shared<std::promise<int>>();
        require(workLane->post(Priority::Interactive, [stillAlive](std::stop_token) {
                    stillAlive->set_value(42);
                }).has_value(),
                "NEW3 injected Lane still accepts work after Documents destruction");
        auto stillAliveFut = stillAlive->get_future();
        require(stillAliveFut.wait_for(std::chrono::seconds(5)) == std::future_status::ready && stillAliveFut.get() == 42,
                "NEW3 injected Lane executes work after Documents destruction");

        (void)workLane->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }
}

void t5RemainingKindsRowsWrite() {
    using namespace documents;

    // Part A: Real daemon advertising `store.generic.v1` + `rows.replace_refs.v1`.
    // Exercises Storyboard, JsScript, Application, Timeline, and Workflow end-to-end:
    // client-side validation, first-publish project files, replaceRefs, domain rules
    // (revision increment, application recipe guard, timeline merge/duration/ops/keepPrevious/schemaVersion,
    // workflow JsonText columns/checkpoint version/project move with atomic old-file removal),
    // file_changed 3-way merge & conflict refusal, mutationId replay, and optimistic conflict.
    {
        const Fixture f = makeFixture("client-t5-kinds", 1);
        const std::string projA = f.users.at("1").at("projectId");
        const fs::path folderA = f.folder("1");
        const std::string now = "2026-12-10T10:00:00.000Z";

        // Create a second folder-backed project B for testing Workflow project moves.
        const std::string wsB = hex32();
        const std::string projB = hex32();
        const fs::path folderB = f.work / "project-b";
        fs::create_directories(folderB);
        sql(f.database,
            "INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) "
            "VALUES ('" + wsB + "', '1', 'Project B', '" + wire::pathUtf8(folderB) + "', '" + now + "', '" + now + "')");
        sql(f.database,
            "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) "
            "VALUES ('" + projB + "', '1', 'Project B', 'project', '" + wsB + "', '" + now + "', '" + now + "')");

        auto writerClient = connect(f.database);
        auto watcherClient = connect(f.database);
        require(writerClient->supports(wire::capability::kStoreGeneric) &&
                    writerClient->supports(wire::capability::kRowsReplaceRefs),
                "T5 daemon advertises store.generic.v1 and rows.replace_refs.v1");

        DocumentGrants grants;
        grants.ownerId = "1";
        grants.readDocuments = {DocumentKind::Storyboard, DocumentKind::JsScript, DocumentKind::Application,
                                DocumentKind::Timeline, DocumentKind::Workflow, DocumentKind::ImageDocument};
        grants.writeDocuments = grants.readDocuments;
        auto docs = openDocuments(writerClient, grants);
        auto watcherDocs = openDocuments(watcherClient, grants);

        const auto countRefs = [&](const std::string& docType, const std::string& docId, const std::string& assetId) {
            return sqlText(f.database,
                           "SELECT COUNT(*) FROM nodetool_document_refs WHERE document_type = '" + docType +
                               "' AND document_id = '" + docId + "' AND file = '" + assetId +
                               "' AND version_id LIKE 'current:%'");
        };
        const auto countRefSets = [&](const std::string& docType, const std::string& docId) {
            return sqlText(f.database,
                           "SELECT COUNT(*) FROM nodetool_document_ref_sets WHERE document_type = '" + docType +
                               "' AND document_id = '" + docId + "' AND version_id LIKE 'current:%'");
        };

        // ---- 1. Storyboard ----
        {
            const std::string sbId = hex32();
            const std::string asset1 = "11111111111111111111111111111111";
            const std::string asset2 = "22222222222222222222222222222222";
            const std::string initDoc =
                R"({"screenplay":null,"shots":[],"brief":"initial","style":"noir","entityIds":[],"aspectRatio":"16:9","setupStage":"done","genre":"","directorModel":null,"imageModel":null,"videoModel":null})";
            sql(f.database,
                "INSERT INTO storyboards (id, user_id, project_id, name, document, revision, created_at, updated_at) "
                "VALUES ('" + sbId + "', '1', '" + projA + "', 'Board One', '" + initDoc + "', 1, '" + now + "', '" +
                    now + "')");

            // Client-side validation rejects undeclared field before hitting daemon.
            {
                SaveRequest bad{DocumentKind::Storyboard, sbId, hex32(), Revision{now, 0},
                                bytes(R"({"document":{"screenplay":null,"shots":[],"brief":"x","style":"","entityIds":[],"aspectRatio":"16:9","setupStage":"done","genre":"","directorModel":null,"imageModel":null,"videoModel":null,"bogusField":1}})"),
                                {}, {}};
                const auto res = docs->save(std::move(bad)).wait();
                require(!res && res.error().code == Errc::Invalid && !res.error().unknownFields.empty(),
                        "T5 storyboard unknown field rejected client-side");
            }

            // First-publish + revision increment + replaceRefs.
            const std::string sbMut = hex32();
            const std::string sbBody =
                R"({"name":"Board One","document":{"screenplay":null,"shots":[],"brief":"initial","style":"noir","entityIds":[")" +
                asset1 +
                R"("],"aspectRatio":"16:9","setupStage":"done","genre":"","directorModel":null,"imageModel":null,"videoModel":null}})";
            const SaveResult saved =
                okValue(docs->save(SaveRequest{DocumentKind::Storyboard, sbId, sbMut, Revision{now, 0}, bytes(sbBody), {}, {}})
                            .wait(),
                        "T5 storyboard first publish");
            require(!saved.replayed && saved.projectId == projA, "T5 storyboard saved");
            require(sqlText(f.database, "SELECT revision FROM storyboards WHERE id = '" + sbId + "'") == "2",
                    "T5 storyboard revision incremented 1 -> 2");
            const std::string sbPath = sqlText(f.database, "SELECT file_path FROM storyboards WHERE id = '" + sbId + "'");
            require(sbPath == "Storyboards/Board One.storyboard.json", "T5 storyboard allocated path: " + sbPath);
            const fs::path absSb = folderA / wire::pathFromUtf8(sbPath);
            require(fs::exists(absSb) && readFile(absSb).find("\"nodetool.storyboard\"") != std::string::npos,
                    "T5 storyboard project file published");
            require(countRefs("storyboard", sbId, asset1) == "2" && countRefSets("storyboard", sbId) == "1",
                    "T5 storyboard replaceRefs materialized viewer+editor refs");

            // Replay returns replayed=true with identical updatedAt.
            const SaveResult replay =
                okValue(docs->save(SaveRequest{DocumentKind::Storyboard, sbId, sbMut, Revision{now, 0}, bytes(sbBody), {}, {}})
                            .wait(),
                        "T5 storyboard replay");
            require(replay.replayed && replay.revision.updatedAt == saved.revision.updatedAt, "T5 storyboard replayed");

            // External disjoint edit on disk (`style` changed on disk, `genre` changed by client) -> merges cleanly!
            {
                Json diskJson = Json::parse(readFile(absSb));
                diskJson["document"]["style"] = "watercolor";
                std::ofstream out(absSb, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write external storyboard edit");
            }
            const std::string sbMergeBody =
                R"({"document":{"screenplay":null,"shots":[],"brief":"initial","style":"noir","entityIds":[")" + asset2 +
                R"("],"aspectRatio":"16:9","setupStage":"done","genre":"sci-fi","directorModel":null,"imageModel":null,"videoModel":null}})";
            const SaveResult merged =
                okValue(docs->save(SaveRequest{DocumentKind::Storyboard, sbId, hex32(), saved.revision, bytes(sbMergeBody), {}, {}})
                            .wait(),
                        "T5 storyboard file_changed disjoint merge");
            const Json mergedDoc = Json::parse(sqlText(f.database, "SELECT document FROM storyboards WHERE id = '" + sbId + "'"));
            require(mergedDoc.at("style") == "watercolor" && mergedDoc.at("genre") == "sci-fi",
                    "T5 storyboard merged disk style + client genre: " + mergedDoc.dump());
            require(countRefs("storyboard", sbId, asset1) == "0" && countRefs("storyboard", sbId, asset2) == "2",
                    "T5 storyboard replaceRefs swapped asset1 -> asset2");

            // Conflicting external edit on same field (`style`) -> refused with Errc::Conflict.
            {
                Json diskJson = Json::parse(readFile(absSb));
                diskJson["document"]["style"] = "disk-conflict";
                std::ofstream out(absSb, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write conflicting storyboard edit");
            }
            const std::string sbConflictBody =
                R"({"document":{"screenplay":null,"shots":[],"brief":"initial","style":"client-conflict","entityIds":[")" +
                asset2 +
                R"("],"aspectRatio":"16:9","setupStage":"done","genre":"sci-fi","directorModel":null,"imageModel":null,"videoModel":null}})";
            const auto sbConflict =
                docs->save(SaveRequest{DocumentKind::Storyboard, sbId, hex32(), merged.revision, bytes(sbConflictBody), {}, {}})
                    .wait();
            require(!sbConflict && sbConflict.error().code == Errc::Conflict &&
                        sbConflict.error().message.find("document.style") != std::string::npos,
                    "T5 storyboard conflicting edit refused with field path");
        }

        // ---- 2. JsScript ----
        {
            const std::string jsId = hex32();
            const std::string assetJs = "33333333333333333333333333333333";
            const std::string initJs =
                R"({"schemaVersion":1,"description":"v1","code":"return 1;","inputs":[],"outputs":[],"secrets":[],"timeoutSeconds":30,"tests":[]})";
            sql(f.database,
                "INSERT INTO js_scripts (id, user_id, project_id, name, document, created_at, updated_at) "
                "VALUES ('" + jsId + "', '1', '" + projA + "', 'Helper', '" + initJs + "', '" + now + "', '" + now + "')");

            // Client-side validation rejects unknown field.
            {
                SaveRequest bad{DocumentKind::JsScript, jsId, hex32(), Revision{now, 0},
                                bytes(R"({"document":{"schemaVersion":1,"description":"","code":"","inputs":[],"outputs":[],"secrets":[],"timeoutSeconds":30,"tests":[],"extraKey":true}})"),
                                {}, {}};
                const auto res = docs->save(std::move(bad)).wait();
                require(!res && res.error().code == Errc::Invalid && !res.error().unknownFields.empty(),
                        "T5 jsscript unknown field rejected client-side");
            }

            const std::string jsBody =
                R"({"name":"Helper","document":{"schemaVersion":1,"description":"asset://)" + assetJs +
                R"(","code":"emit('a', 1);","inputs":[],"outputs":[],"secrets":[],"timeoutSeconds":30,"tests":[]}})";
            const SaveResult saved =
                okValue(docs->save(SaveRequest{DocumentKind::JsScript, jsId, hex32(), Revision{now, 0}, bytes(jsBody), {}, {}})
                            .wait(),
                        "T5 jsscript first publish");
            const std::string jsPath = sqlText(f.database, "SELECT file_path FROM js_scripts WHERE id = '" + jsId + "'");
            require(jsPath == "JsScripts/Helper.jsscript.json", "T5 jsscript allocated path: " + jsPath);
            require(fs::exists(folderA / wire::pathFromUtf8(jsPath)), "T5 jsscript file exists");
            require(countRefs("jsscript", jsId, assetJs) == "2" && countRefSets("jsscript", jsId) == "1",
                    "T5 jsscript replaceRefs materialized");

            // External edit on disk (`timeoutSeconds`) + client edit (`description`) -> merges cleanly!
            const fs::path absJs = folderA / wire::pathFromUtf8(jsPath);
            {
                Json diskJson = Json::parse(readFile(absJs));
                diskJson["document"]["timeoutSeconds"] = 60;
                std::ofstream out(absJs, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write external jsscript edit");
            }
            const std::string jsMergeBody =
                R"({"document":{"schemaVersion":1,"description":"asset://)" + assetJs +
                R"(","code":"emit('a', 2);","inputs":[],"outputs":[],"secrets":[],"timeoutSeconds":30,"tests":[]}})";
            const SaveResult merged =
                okValue(docs->save(SaveRequest{DocumentKind::JsScript, jsId, hex32(), saved.revision, bytes(jsMergeBody), {}, {}})
                            .wait(),
                        "T5 jsscript file_changed merge");
            (void)merged;
            const Json jsDoc = Json::parse(sqlText(f.database, "SELECT document FROM js_scripts WHERE id = '" + jsId + "'"));
            require(jsDoc.at("timeoutSeconds") == 60 && jsDoc.at("code") == "emit('a', 2);",
                    "T5 jsscript merged disk timeoutSeconds + client code");
        }

        // ---- 3. Application ----
        {
            const std::string appId = hex32();
            const std::string assetApp = "44444444444444444444444444444444";
            const std::string initApp =
                R"({"schemaVersion":5,"ui":{"root":{"props":{}},"content":[]},"operations":[],"resources":[],"variables":[]})";
            sql(f.database,
                "INSERT INTO applications (id, user_id, project_id, name, description, document, created_at, updated_at) "
                "VALUES ('" + appId + "', '1', '" + projA + "', 'Mini App', 'initial desc', '" + initApp + "', '" +
                    now + "', '" + now + "')");

            // First-publish includes description + document, plus replaceRefs.
            const std::string appBody =
                R"({"name":"Mini App","description":"v2 desc","document":{"schemaVersion":5,"ui":{"root":{"props":{"bg":"asset://)" +
                assetApp + R"("}},"content":[]},"operations":[],"resources":[],"variables":[]}})";
            const SaveResult saved =
                okValue(docs->save(SaveRequest{DocumentKind::Application, appId, hex32(), Revision{now, 0}, bytes(appBody), {}, {}})
                            .wait(),
                        "T5 application first publish");
            const std::string appPath = sqlText(f.database, "SELECT file_path FROM applications WHERE id = '" + appId + "'");
            require(appPath == "Apps/Mini App.app.json", "T5 application allocated path: " + appPath);
            const fs::path absApp = folderA / wire::pathFromUtf8(appPath);
            const Json appFile = Json::parse(readFile(absApp));
            require(appFile.at("format") == "nodetool.app" && appFile.at("description") == "v2 desc",
                    "T5 application file format and description");
            require(countRefs("application", appId, assetApp) == "2" && countRefSets("application", appId) == "1",
                    "T5 application replaceRefs materialized");

            // External disk edit to `description` merges with client rename/document edit.
            {
                Json diskJson = appFile;
                diskJson["description"] = "disk desc";
                std::ofstream out(absApp, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write external app edit");
            }
            const SaveResult merged =
                okValue(docs->save(SaveRequest{DocumentKind::Application, appId, hex32(), saved.revision,
                                               bytes(R"({"name":"Mini App Renamed"})"), {}, {}})
                            .wait(),
                        "T5 application file_changed merge");
            require(sqlText(f.database, "SELECT description FROM applications WHERE id = '" + appId + "'") == "disk desc",
                    "T5 application adopted external disk description");

            // Recipe metadata preservation guard: ordinary update cannot drop `"recipe"`.
            const std::string recipeDoc =
                R"({"schemaVersion":5,"recipe":{"id":"rec-1"},"ui":{"root":{"props":{}},"content":[]},"operations":[],"resources":[],"variables":[]})";
            sql(f.database, "UPDATE applications SET document = '" + recipeDoc + "' WHERE id = '" + appId + "'");
            const auto droppedRecipe =
                docs->save(SaveRequest{DocumentKind::Application, appId, hex32(), merged.revision,
                                       bytes(R"({"document":{"schemaVersion":5,"ui":{"root":{"props":{}},"content":[]},"operations":[],"resources":[],"variables":[]}})"),
                                       {}, {}})
                    .wait();
            require(!droppedRecipe && droppedRecipe.error().code == Errc::Invalid &&
                        droppedRecipe.error().message.find("Recipe metadata") != std::string::npos,
                    "T5 application refuses dropping recipe metadata");
        }

        // ---- 4. Timeline ----
        {
            const std::string tlId = hex32();
            const std::string assetTl = "55555555555555555555555555555555";
            const std::string initTlDoc =
                R"({"tracks":[{"id":"t1","name":"V1","type":"video","index":0,"visible":true,"locked":false}],"clips":[],"markers":[],"camera2d":{"zoom":2},"templateId":"tpl-keep","source":{"lang":"js","code":"// src","bakedAt":"2026-12-10T10:00:00.000Z","scenes":{}}})";
            sql(f.database,
                "INSERT INTO timeline_sequences (id, user_id, project_id, name, fps, width, height, duration_ms, document, revision, last_writer_instance, schema_version, created_at, updated_at) "
                "VALUES ('" + tlId + "', '1', '" + projA + "', 'Cut One', 24, 1920, 1080, 0, '" + initTlDoc +
                    "', 1, '1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1, '" + now + "', '" + now + "')");

            // Watch timeline events to verify `ops` passthrough and revision.schemaVersion.
            auto tlReceiver = std::make_shared<QueueReceiver>();
            auto tlEvents = std::make_shared<std::vector<DocumentEvent>>();
            Subscription tlSub =
                watcherDocs->watch(DocumentKind::Timeline, tlId, tlReceiver, [tlEvents](const DocumentEvent& ev) {
                    tlEvents->push_back(ev);
                });
            require(waitFor([&] {
                tlReceiver->drain();
                return !tlEvents->empty();
            }),
                    "T5 timeline watcher received initial Resync");
            const std::size_t beforeTl = tlEvents->size();

            // Client-side validation rejects malformed `ops` and schemaVersion > 1.
            {
                const auto badOps =
                    docs->save(SaveRequest{DocumentKind::Timeline, tlId, hex32(), Revision{now, 1},
                                           bytes(R"({"name":"Cut","ops":[{"tool":"","input":{}}]})"), {}, {}})
                        .wait();
                require(!badOps && badOps.error().code == Errc::Invalid, "T5 timeline malformed ops rejected");

                const auto futureSchema =
                    docs->save(SaveRequest{DocumentKind::Timeline, tlId, hex32(), Revision{now, 1},
                                           bytes(R"({"name":"Cut","schemaVersion":99})"), {}, {}})
                        .wait();
                require(!futureSchema && futureSchema.error().code == Errc::Invalid,
                        "T5 timeline schemaVersion > 1 rejected");
            }

            // Save with document patch (camera2d: null clears camera2d, preserves templateId & source,
            // computes duration_ms = 1000 + 2500 = 3500, increments revision 1 -> 2, snapshots previous
            // writer's revision via keepPrevious: "other_writer", passes ops on ChangeEvent, runs replaceRefs).
            const std::string tlBody =
                R"({"name":"Cut One","document":{"tracks":[{"id":"t1","name":"V1","type":"video","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"t1","name":"Clip 1","startMs":1000,"durationMs":2500,"mediaType":"video","sourceType":"imported","status":"generated","locked":false,"versions":[],"currentAssetId":")" +
                assetTl + R"("}],"markers":[],"camera2d":null},"ops":[{"tool":"clip.add","input":{"id":"c1"}}]})";
            const SaveResult saved =
                okValue(docs->save(SaveRequest{DocumentKind::Timeline, tlId, hex32(), Revision{now, 1}, bytes(tlBody),
                                               "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {}})
                            .wait(),
                        "T5 timeline first publish");
            require(saved.revision.schemaVersion == 1, "T5 timeline returned schemaVersion 1");
            require(sqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "3500",
                    "T5 timeline derived duration_ms = 3500");
            require(sqlText(f.database, "SELECT revision FROM timeline_sequences WHERE id = '" + tlId + "'") == "2",
                    "T5 timeline incremented revision 1 -> 2");
            require(sqlText(f.database, "SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = '" + tlId + "'") ==
                        "1",
                    "T5 timeline keepPrevious snapshotted other writer revision");
            const Json storedTlDoc =
                Json::parse(sqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + tlId + "'"));
            require(storedTlDoc.value("templateId", std::string()) == "tpl-keep" && storedTlDoc.contains("source") &&
                        storedTlDoc.at("camera2d").is_null(),
                    "T5 timeline mergedTimelineDocument preserved templateId/source and cleared camera2d");
            const std::string tlPath = sqlText(f.database, "SELECT file_path FROM timeline_sequences WHERE id = '" + tlId + "'");
            require(tlPath == "Timelines/Cut One.timeline.json", "T5 timeline allocated path: " + tlPath);
            require(countRefs("timeline", tlId, assetTl) == "2" && countRefSets("timeline", tlId) == "1",
                    "T5 timeline replaceRefs materialized");

            require(waitFor([&] {
                tlReceiver->drain();
                return tlEvents->size() >= beforeTl + 1;
            }),
                    "T5 timeline watcher received Updated event");
            const DocumentEvent& tlEv = tlEvents->at(beforeTl);
            require(tlEv.event == documents::ChangeEvent::Updated && tlEv.revision.schemaVersion == 1 && !tlEv.ops.empty(),
                    "T5 timeline ChangeEvent carried schemaVersion and ops");
            const Json receivedOps = Json::parse(text(tlEv.ops.view()));
            require(receivedOps.is_array() && receivedOps.size() == 1 && receivedOps[0].at("tool") == "clip.add",
                    "T5 timeline event ops matched");

            // External edit on disk adds a marker while client adds a second clip -> 3-way merge & recomputed duration_ms!
            const fs::path absTl = folderA / wire::pathFromUtf8(tlPath);
            {
                Json diskJson = Json::parse(readFile(absTl));
                diskJson["document"]["markers"].push_back({{"id", "m1"}, {"timeMs", 500}, {"label", "Disk Marker"}});
                std::ofstream out(absTl, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write external timeline edit");
            }
            const std::string tlMergeBody =
                R"({"document":{"tracks":[{"id":"t1","name":"V1","type":"video","index":0,"visible":true,"locked":false}],"clips":[{"id":"c1","trackId":"t1","name":"Clip 1","startMs":1000,"durationMs":2500,"mediaType":"video","sourceType":"imported","status":"generated","locked":false,"versions":[],"currentAssetId":")" +
                assetTl +
                R"("},{"id":"c2","trackId":"t1","name":"Clip 2","startMs":4000,"durationMs":1000,"mediaType":"video","sourceType":"imported","status":"generated","locked":false,"versions":[]}],"markers":[],"camera2d":null}})";
            const SaveResult tlMerged =
                okValue(docs->save(SaveRequest{DocumentKind::Timeline, tlId, hex32(), saved.revision, bytes(tlMergeBody),
                                               "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {}})
                            .wait(),
                        "T5 timeline file_changed disjoint merge");
            const Json mergedTlDoc =
                Json::parse(sqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + tlId + "'"));
            require(mergedTlDoc.at("markers").size() == 1 && mergedTlDoc.at("clips").size() == 2,
                    "T5 timeline merged disk marker + client clip");
            require(sqlText(f.database, "SELECT duration_ms FROM timeline_sequences WHERE id = '" + tlId + "'") == "5000",
                    "T5 timeline recomputed duration_ms = 5000 after merge");

            // Schema downgrade guard (stored schema_version bumped to 2 -> client version 1 refused with SchemaMismatch).
            sql(f.database, "UPDATE timeline_sequences SET schema_version = 2 WHERE id = '" + tlId + "'");
            const auto downgraded =
                docs->save(SaveRequest{DocumentKind::Timeline, tlId, hex32(), tlMerged.revision, bytes(tlMergeBody),
                                       "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {}})
                    .wait();
            require(!downgraded && downgraded.error().code == Errc::SchemaMismatch,
                    "T5 timeline schema downgrade refused with SchemaMismatch");
            tlSub = {};
        }

        // ---- 5. Workflow ----
        {
            const std::string wfId = hex32();
            const std::string assetWf = "66666666666666666666666666666666";
            const std::string initGraph =
                R"({"nodes":[{"id":"n1","type":"nodetool.constant.String","data":{"value":"hello"}}],"edges":[]})";
            sql(f.database,
                "INSERT INTO nodetool_workflows (id, user_id, project_id, name, description, tags, graph, access, schema_version, created_at, updated_at) "
                "VALUES ('" + wfId + "', '1', '" + projA + "', 'Flow One', 'desc1', '[\"a\"]', '" + initGraph +
                    "', 'private', 1, '" + now + "', '" + now + "')");

            // Client-side validation rejects malformed graph and bad saveType.
            {
                const auto badGraph =
                    docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), Revision{now, 1},
                                           bytes(R"({"graph":{"nodes":"nope","edges":[]}})"), {}, {}})
                        .wait();
                require(!badGraph && badGraph.error().code == Errc::Invalid, "T5 workflow invalid graph rejected");

                SaveOptions badOpt;
                badOpt.saveType = "bogus";
                const auto badSaveType =
                    docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), Revision{now, 1},
                                           bytes(R"({"name":"Flow"})"), {}, badOpt})
                        .wait();
                require(!badSaveType && badSaveType.error().code == Errc::Invalid, "T5 workflow bad saveType rejected");
            }

            // First-publish + JsonText columns (NOT double-encoded!) + replaceRefs + checkpoint version snapshot!
            SaveOptions cpOpt;
            cpOpt.saveType = "checkpoint";
            cpOpt.description = "Initial checkpoint";
            const std::string wfMut = hex32();
            const std::string wfBody =
                R"({"name":"Flow One","description":"desc2","tags":["a","b"],"settings":{"mode":"fast"},"receive_clipboard":true,"graph":{"nodes":[{"id":"n1","type":"nodetool.constant.String","data":{"value":"asset://)" +
                assetWf + R"("}}],"edges":[]}})";
            const SaveResult saved =
                okValue(docs->save(SaveRequest{DocumentKind::Workflow, wfId, wfMut, Revision{now, 1}, bytes(wfBody), {}, cpOpt})
                            .wait(),
                        "T5 workflow first publish");
            require(!saved.replayed && saved.projectId == projA && saved.revision.schemaVersion == 1, "T5 workflow saved");
            // Verify JsonText columns stored as proper JSON (not double-quoted strings).
            const Json storedGraph = Json::parse(sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfId + "'"));
            require(storedGraph.is_object() && storedGraph.at("nodes").size() == 1, "T5 workflow graph stored as JSON object");
            const Json storedTags = Json::parse(sqlText(f.database, "SELECT tags FROM nodetool_workflows WHERE id = '" + wfId + "'"));
            require(storedTags.is_array() && storedTags.size() == 2, "T5 workflow tags stored as JSON array");
            require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "'") ==
                        "1",
                    "T5 workflow checkpoint created version snapshot");
            // W2-7: Checkpoint must snapshot the NEWLY WRITTEN graph (not the previous stored graph).
            const Json cpGraph = Json::parse(sqlText(
                f.database,
                "SELECT graph FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' ORDER BY version DESC LIMIT 1"));
            require(cpGraph.is_object() && cpGraph.at("nodes").size() == 1 &&
                        cpGraph.at("nodes")[0].at("data").at("value") == "asset://" + assetWf,
                    "W2-7 workflow checkpoint snapshotted the written graph, got: " + cpGraph.dump());
            require(sqlText(f.database,
                            "SELECT name FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId +
                                "' ORDER BY version DESC LIMIT 1") == "Initial checkpoint",
                    "W2-7 workflow checkpoint stored label");
            const std::string wfPathA = sqlText(f.database, "SELECT file_path FROM nodetool_workflows WHERE id = '" + wfId + "'");
            require(wfPathA == "Workflows/Flow One.workflow.json", "T5 workflow allocated path: " + wfPathA);
            const fs::path absWfA = folderA / wire::pathFromUtf8(wfPathA);
            require(fs::exists(absWfA), "T5 workflow project file published in project A");
            require(countRefs("workflow", wfId, assetWf) == "2" && countRefSets("workflow", wfId) == "1",
                    "T5 workflow replaceRefs materialized from graph");

            // Replay returns replayed=true.
            const SaveResult wfReplay =
                okValue(docs->save(SaveRequest{DocumentKind::Workflow, wfId, wfMut, Revision{now, 1}, bytes(wfBody), {}, cpOpt})
                            .wait(),
                        "T5 workflow replay");
            require(wfReplay.replayed && wfReplay.revision.updatedAt == saved.revision.updatedAt, "T5 workflow replayed");

            // External disk edit adds node n2 while client adds node n3 -> 3-way merge on graph.nodes!
            {
                Json diskJson = Json::parse(readFile(absWfA));
                diskJson["graph"]["nodes"].push_back(
                    {{"id", "n2"}, {"type", "nodetool.constant.String"}, {"data", {{"value", "from-disk"}}}});
                std::ofstream out(absWfA, std::ios::binary | std::ios::trunc);
                out << diskJson.dump(2) << "\n";
                require(out.good(), "write external workflow edit");
            }
            const std::string wfMergeBody =
                R"({"graph":{"nodes":[{"id":"n1","type":"nodetool.constant.String","data":{"value":"asset://)" +
                assetWf + R"("}},{"id":"n3","type":"nodetool.constant.String","data":{"value":"from-client"}}],"edges":[]}})";
            const SaveResult wfMerged =
                okValue(docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), saved.revision, bytes(wfMergeBody), {}, {}})
                            .wait(),
                        "T5 workflow file_changed merge");
            const Json mergedGraph =
                Json::parse(sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfId + "'"));
            require(mergedGraph.at("nodes").size() == 3, "T5 workflow merged n1 + disk n2 + client n3");

            // Moving workflow to nonexistent project fails with NotFound.
            const auto badMove =
                docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), wfMerged.revision,
                                       bytes(R"({"project_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"})"), {}, {}})
                    .wait();
            require(!badMove && badMove.error().code == Errc::NotFound, "T5 workflow move to missing project fails NotFound");

            // Moving workflow from Project A -> Project B atomically removes Project A file and publishes in Project B!
            const SaveResult wfMoved =
                okValue(docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), wfMerged.revision,
                                               bytes(R"({"name":"Flow Moved","project_id":")" + projB + R"("})"), {}, {}})
                            .wait(),
                        "T5 workflow project move A -> B");
            require(wfMoved.projectId == projB, "T5 workflow moved projectId to B");
            require(!fs::exists(absWfA), "T5 workflow old file in project A removed atomically");
            const std::string wfPathB = sqlText(f.database, "SELECT file_path FROM nodetool_workflows WHERE id = '" + wfId + "'");
            require(wfPathB == "Workflows/Flow Moved.workflow.json", "T5 workflow new path in project B: " + wfPathB);
            require(fs::exists(folderB / wire::pathFromUtf8(wfPathB)), "T5 workflow published in project B");

            // W2-7: Verify keepPrevious (other_writer) + keepWritten (checkpoint) coexist on a cross-writer checkpoint save.
            {
                SaveOptions cp2Opt;
                cp2Opt.saveType = "checkpoint";
                cp2Opt.description = "Cross-writer checkpoint";
                const std::string wfCrossBody =
                    R"({"name":"Flow Moved","graph":{"nodes":[{"id":"n1","type":"nodetool.constant.String","data":{"value":"after-cross-writer"}}],"edges":[]}})";
                sql(f.database,
                    "UPDATE nodetool_workflows SET last_writer_instance = '1:cccccccccccccccccccccccccccccccc' WHERE id = '" +
                        wfId + "'");
                const SaveResult crossSaved =
                    okValue(docs->save(SaveRequest{DocumentKind::Workflow, wfId, hex32(), wfMoved.revision,
                                                   bytes(wfCrossBody), "dddddddddddddddddddddddddddddddd", cp2Opt})
                                .wait(),
                            "W2-7 cross-writer workflow checkpoint save");
                (void)crossSaved;
                require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "'") ==
                            "3",
                        "W2-7 cross-writer checkpoint preserved previous writer (v2) and snapshotted written row (v3)");
                const Json prevSnap = Json::parse(sqlText(
                    f.database, "SELECT graph FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' AND version = 2"));
                const Json writtenSnap = Json::parse(sqlText(
                    f.database, "SELECT graph FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' AND version = 3"));
                require(prevSnap.at("nodes").size() == 3,
                        "W2-7 keepPrevious stored prior writer's 3-node graph in v2");
                require(writtenSnap.at("nodes").size() == 1 &&
                            writtenSnap.at("nodes")[0].at("data").at("value") == "after-cross-writer",
                        "W2-7 keepWritten stored newly written graph in v3");
                require(sqlText(f.database,
                                "SELECT name FROM nodetool_workflow_versions WHERE workflow_id = '" + wfId + "' AND version = 3") ==
                            "Cross-writer checkpoint",
                        "W2-7 keepWritten stored checkpoint label on v3");
            }
        }

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        (void)watcherDocs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(writerClient);
        close(watcherClient);
        finish(f);
    }

    // Part B (T13 v2): Without `rows.replace_refs.v1`, all 5 T5 kinds and `ImageDocument` (`sketch`)
    // fail cleanly with `Errc::Unsupported` instead of calling removed legacy `documents.save`.
    {
        require(documents::hasNativeSketchCodec(), "native sketch OpenRaster codec enabled in build");
        const fs::path dir = freshDir("client-t5-unsupported-no-refs");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon daemon(db, {[](FakeSession& session) {
            session.welcome([](wire::Welcome& w) {
                w.capabilities = {"store.generic.v1"};
            });
            session.waitClosed();
        }});
        ConnectOptions o = options(db);
        o.startOnDemand = false;
        auto client = okValue(Client::connect(o), "connect T13 no-replace-refs fake daemon");
        DocumentGrants grants;
        grants.ownerId = "1";
        grants.readDocuments = {DocumentKind::Storyboard, DocumentKind::JsScript, DocumentKind::Application,
                                DocumentKind::Timeline, DocumentKind::Workflow, DocumentKind::ImageDocument};
        grants.writeDocuments = grants.readDocuments;
        auto docs = openDocuments(client, grants);
        for (const DocumentKind k : grants.writeDocuments) {
            SaveRequest req{k, hex32(), hex32(), Revision{"2026-12-10T10:00:00.000Z", 0},
                            bytes(R"({"name":"V2Unsupported"})"), {}, {}};
            const auto saved = docs->save(std::move(req)).wait();
            require(!saved && saved.error().code == Errc::Unsupported &&
                        saved.error().subject == wire::capability::kRowsReplaceRefs,
                    "T13 kind refused cleanly without rows.replace_refs.v1");
        }
        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        const FakeOutcome outcome = daemon.finish();
        require(outcome.failure.empty(), "T13 T5 fake daemon failed: " + outcome.failure);
        require(outcome.seen.size() == 1 && outcome.seen[0].empty(), "T13 never sent deleted documents.save");
        fs::remove_all(dir);
    }
}

void sketchRowsWriteAndOraRecovery() {
    using namespace nodetool::documents;
    require(documents::hasNativeSketchCodec(), "native sketch codec must be enabled");
    const Fixture f = makeFixture("client-sketch-ora-rows-write");
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const fs::path projFolder = wire::pathFromUtf8(f.users.at("1").at("folder").get<std::string>());
    auto client = connect(f.database);
    require(client->supports(wire::capability::kStoreGeneric) && client->supports(wire::capability::kRowsReplaceRefs),
            "daemon advertises store.generic.v1 and rows.replace_refs.v1");

    DocumentGrants grants;
    grants.ownerId = "1";
    grants.projectId = projId;
    grants.readDocuments = {DocumentKind::ImageDocument};
    grants.writeDocuments = {DocumentKind::ImageDocument};
    auto docs = openDocuments(client, grants);

    const std::string now = "2026-12-10T10:00:00.000Z";
    const std::string layer1 = hex32();
    const std::string assetDoc = hex32();
    const std::string assetThumb = hex32();
    const auto makeSketchDoc = [&](double opacity, const std::string& extraLayerId = {}) {
        Json layers = Json::array({{
            {"id", layer1},
            {"name", "Layer 1"},
            {"type", "raster"},
            {"visible", true},
            {"opacity", opacity},
            {"locked", false},
            {"alphaLock", false},
            {"blendMode", "normal"},
            {"data", nullptr},
            {"transform", {{"x", 0}, {"y", 0}}},
            {"contentBounds", {{"x", 0}, {"y", 0}, {"width", 64}, {"height", 64}}},
            {"effects", Json::array()},
        }});
        if (!extraLayerId.empty()) {
            layers.push_back({
                {"id", extraLayerId},
                {"name", "External Layer"},
                {"type", "raster"},
                {"visible", true},
                {"opacity", 0.5},
                {"locked", false},
                {"alphaLock", false},
                {"blendMode", "multiply"},
                {"data", nullptr},
                {"transform", {{"x", 0}, {"y", 0}}},
                {"contentBounds", {{"x", 0}, {"y", 0}, {"width", 64}, {"height", 64}}},
                {"effects", Json::array()},
            });
        }
        return Json{
            {"sketch",
             {{"version", 3},
              {"canvas", {{"width", 64}, {"height", 64}, {"backgroundColor", "#ffffff"}}},
              {"layers", std::move(layers)},
              {"activeLayerId", layer1},
              {"maskLayerId", nullptr},
              {"activeTool", "brush"},
              {"viewport", {{"zoom", 1}, {"pan", {{"x", 0}, {"y", 0}}}}},
              {"history", Json::array()},
              {"historyIndex", -1},
              {"metadata", {{"createdAt", now}, {"updatedAt", now}}}}},
            {"layerBindings",
             Json::array({{{"layerId", layer1},
                           {"status", "generated"},
                           {"sourceAssetId", assetDoc},
                           {"versions", Json::array()}}})},
        };
    };

    // 1. Create sketch via generic rows.write + initial .sketch.ora publish.
    const Json createBody = {
        {"name", "Canvas One"},
        {"width", 64},
        {"height", 64},
        {"backgroundColor", "#ffffff"},
        {"document", makeSketchDoc(1.0)},
    };
    const DocumentEnvelope created =
        okValue(docs->create(DocumentKind::ImageDocument, bytes(createBody.dump())).wait(), "create sketch");
    const std::string sketchId = created.id;
    require(!sketchId.empty() && !created.revision.updatedAt.empty(), "created sketch has id and revision");

    const auto readSketchFilePath = [&]() {
        const auto qr = okValue(
            client->sqlQuery({"SELECT file_path, file_hash, revision, background_color, document FROM image_documents WHERE id = ?",
                              Json::array({sketchId}), {}, {}})
                .wait(),
            "query sketch row");
        require(qr.rows.size() == 1, "sketch row exists");
        return qr.rows[0];
    };

    const auto row0 = readSketchFilePath();
    const std::string relPath = row0[0].get<std::string>();
    require(relPath.starts_with("Sketches/") && relPath.ends_with(".sketch.ora"), "sketch file_path is Sketches/*.sketch.ora");
    const fs::path absOra = projFolder / wire::pathFromUtf8(relPath);
    require(fs::exists(absOra), "initial .sketch.ora file exists on disk");
    {
        std::ifstream in(absOra, std::ios::binary);
        std::ostringstream ss;
        ss << in.rdbuf();
        const std::string oraBytes = ss.str();
        require(oraBytes.size() > 4 && oraBytes[0] == 'P' && oraBytes[1] == 'K', "initial .sketch.ora has ZIP magic");
        require(wire::sha256Hex(oraBytes) == row0[1].get<std::string>(), "initial .sketch.ora hash matches DB");
        auto decoded = documents::decodeSketchProjectFile(oraBytes);
        require(decoded.has_value(), "decodeSketchProjectFile parses initial .sketch.ora");
        const Json parsed = Json::parse(decoded.value());
        require(parsed.at("id") == sketchId && parsed.at("width") == 64 && parsed.at("height") == 64,
                "decoded initial .sketch.ora matches metadata");
    }

    // 2. Client-side validation rejects invalid sketch update (negative width).
    {
        const auto bad = docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, hex32(), created.revision,
                                                bytes(R"({"width":-10})"), {}, {}})
                             .wait();
        require(!bad && bad.error().code == Errc::Invalid, "negative sketch width rejected client-side");
    }

    // 3. Save sketch via rows.write with document refs + thumbnailAssetId + keepWritten autosave + replay.
    const std::string saveMut = hex32();
    const Json saveBody = {
        {"name", "Canvas One"},
        {"width", 64},
        {"height", 64},
        {"backgroundColor", "#ffffff"},
        {"thumbnailAssetId", assetThumb},
        {"document", makeSketchDoc(0.75)},
    };
    const SaveResult saved1 =
        okValue(docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, saveMut, created.revision,
                                       bytes(saveBody.dump()), {}, {}})
                    .wait(),
                "save sketch via rows.write");
    require(!saved1.replayed && saved1.revision.updatedAt != created.revision.updatedAt, "sketch save committed");

    // Verify revision incremented (0 -> 1), keepWritten created a version row, and replaceRefs recorded BOTH refs.
    const auto row1 = readSketchFilePath();
    require(row1[2].get<std::int64_t>() == 1, "sketch revision incremented to 1");
    {
        const auto verQ = okValue(
            client->sqlQuery({"SELECT COUNT(*) FROM image_document_versions WHERE image_document_id = ?",
                              Json::array({sketchId}), {}, {}})
                .wait(),
            "query sketch versions");
        require(verQ.rows.size() == 1 && verQ.rows[0][0].get<std::int64_t>() >= 1,
                "sketch keepWritten autosave created version row");
        const auto refQ = okValue(
            client->sqlQuery({"SELECT file FROM nodetool_document_refs WHERE document_type = 'sketch' AND document_id = ? ORDER BY file",
                              Json::array({sketchId}), {}, {}})
                .wait(),
            "query sketch refs");
        std::vector<std::string> foundRefs;
        for (const auto& r : refQ.rows) foundRefs.push_back(r[0].get<std::string>());
        require(std::find(foundRefs.begin(), foundRefs.end(), assetDoc) != foundRefs.end() &&
                    std::find(foundRefs.begin(), foundRefs.end(), assetThumb) != foundRefs.end(),
                "sketch replaceRefs recorded both document asset ref and thumbnailAssetId");
    }

    // Replay same mutationId -> replayed == true.
    const SaveResult replayed =
        okValue(docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, saveMut, created.revision,
                                       bytes(saveBody.dump()), {}, {}})
                    .wait(),
                "replay sketch save");
    require(replayed.replayed && replayed.revision.updatedAt == saved1.revision.updatedAt, "sketch mutationId replayed");

    // 4. External .sketch.ora modification -> file_changed decode + 3-way merge + re-encode + retry.
    const std::string extLayer = hex32();
    {
        documents::ProjectFileData extData;
        extData.id = sketchId;
        extData.width = 64;
        extData.height = 64;
        extData.backgroundColor = "#ffffff";
        extData.documentJson = makeSketchDoc(0.75, extLayer).dump();
        const std::string extOra =
            okValue(documents::formatDocumentProjectFile(DocumentKind::ImageDocument, extData), "encode external ora");
        std::ofstream out(absOra, std::ios::binary | std::ios::trunc);
        out.write(extOra.data(), static_cast<std::streamsize>(extOra.size()));
        out.flush();
        require(out.good(), "wrote external .sketch.ora edit");
    }
    const Json nonConflictingEdit = {
        {"backgroundColor", "#112233"},
        {"document", makeSketchDoc(0.25)},
    };
    const SaveResult mergedSave =
        okValue(docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, hex32(), saved1.revision,
                                       bytes(nonConflictingEdit.dump()), {}, {}})
                    .wait(),
                "sketch file_changed 3-way merge save");
    require(!mergedSave.replayed, "merged sketch save committed");
    const auto row2 = readSketchFilePath();
    require(row2[3].get<std::string>() == "#112233", "merged sketch kept client backgroundColor");
    const Json mergedDoc = Json::parse(row2[4].get<std::string>());
    const auto& mergedLayers = mergedDoc.at("sketch").at("layers");
    require(mergedLayers.size() == 2, "merged sketch preserved external layer alongside client edit");
    bool sawExt = false;
    bool sawEditedOpacity = false;
    for (const auto& l : mergedLayers) {
        if (l.at("id") == extLayer) sawExt = true;
        if (l.at("id") == layer1 && std::abs(l.at("opacity").get<double>() - 0.25) < 1e-6) sawEditedOpacity = true;
    }
    require(sawExt && sawEditedOpacity, "merged sketch preserved both external layer and client layer edit");

    // 5. Conflicting external .sketch.ora edit on backgroundColor -> Errc::Conflict.
    {
        documents::ProjectFileData conflictData;
        conflictData.id = sketchId;
        conflictData.width = 64;
        conflictData.height = 64;
        conflictData.backgroundColor = "#445566";
        conflictData.documentJson = row2[4].get<std::string>();
        const std::string conflictOra = okValue(
            documents::formatDocumentProjectFile(DocumentKind::ImageDocument, conflictData), "encode conflict ora");
        std::ofstream out(absOra, std::ios::binary | std::ios::trunc);
        out.write(conflictOra.data(), static_cast<std::streamsize>(conflictOra.size()));
        out.flush();
        require(out.good(), "wrote conflicting .sketch.ora");
    }
    const auto conflictRes =
        docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, hex32(), mergedSave.revision,
                               bytes(R"({"backgroundColor":"#778899"})"), {}, {}})
            .wait();
    require(!conflictRes && conflictRes.error().code == Errc::Conflict,
            "conflicting external .sketch.ora edit returns Errc::Conflict");

    (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
    close(client);
    finish(f);
}

void t6GenericClientOps() {
    using namespace nodetool::documents;
    {
        const std::string doc = R"({"markers":[],"clips":[{"z":9007199254740993,"a":1}],"tracks":[]})";
        const auto timeline = shapeLoadedDocumentRow(DocumentKind::Timeline, "1", Json{{"document", doc}});
        require(timeline.has_value() && timeline.value().dump().find(doc.substr(1, doc.size() - 2)) != std::string::npos,
                "rows.get must preserve timeline field order and nested integer values");
        const auto story = shapeLoadedDocumentRow(DocumentKind::Storyboard, "1",
            Json{{"document", R"({"shots":[{"z":9007199254740993,"a":1}],"screenplay":{}})"}});
        require(story.has_value() && story.value().at("document").at("screenplay").at("shots").dump() ==
                    R"([{"z":9007199254740993,"a":1}])",
                "rows.get must preserve storyboard shot order and nested integer values");
    }
    const Fixture f = makeFixture("client-t6-generic-ops");
    const std::string projId = f.users.at("1").at("projectId").get<std::string>();
    const fs::path projFolder = wire::pathFromUtf8(f.users.at("1").at("folder").get<std::string>());
    auto client = connect(f.database);
    require(client->supports(wire::capability::kStoreGeneric) && client->supports(wire::capability::kRowsReplaceRefs),
            "daemon supports T6 generic capabilities");
    for (const char* method :
         {"documents.create", "documents.remove", "documents.rename", "projects.create", "projects.update",
          "projects.remove", "projects.assignDocument", "assets.createFolder", "assets.updateMetadata",
          "assets.delete", "settings.list", "settings.get", "settings.update", "settings.delete",
          "settings.toolRules", "settings.setToolRule"}) {
        require(supportsGenericMethod(*client, method), std::string("supportsGenericMethod true for ") + method);
    }

    auto work = std::make_shared<Lane>(1);
    DocumentGrants docGrants;
    docGrants.ownerId = "1";
    docGrants.projectId = projId;
    docGrants.readDocuments = {DocumentKind::Script, DocumentKind::Timeline, DocumentKind::Workflow};
    docGrants.writeDocuments = docGrants.readDocuments;
    auto docs = openDocuments(client, docGrants, work);

    rows::RowGrants rowGrants;
    rowGrants.ownerId = "1";
    rowGrants.readDocuments = {rows::DocumentKind::Script, rows::DocumentKind::Timeline, rows::DocumentKind::Workflow};
    auto rowFacade = openRows(client, rowGrants);

    // 1. Documents create / load / Rows::loadDocument / rename / remove (with file + ref cleanup).
    {
        const std::string refAsset = hex32();
        const Json scriptBody = {
            {"name", "T6 Script"},
            {"document",
             {{"cast", Json::array({{{"id", "c1"}, {"name", "Hero"}, {"avatar", "asset://" + refAsset}}})},
              {"sections", Json::array()}}},
        };
        const DocumentEnvelope made =
            okValue(docs->create(DocumentKind::Script, bytes(scriptBody.dump())).wait(), "T6 script create");
        const DocumentEnvelope loaded =
            okValue(docs->load(DocumentKind::Script, made.id, Priority::Interactive).wait(), "T6 script load");
        require(Json::parse(text(loaded.body)).at("name") == "T6 Script", "T6 script load name");
        const Bytes rowDoc =
            okValue(rowFacade->loadDocument(rows::DocumentKind::Script, made.id, Priority::Interactive).wait(),
                    "T6 Rows::loadDocument");
        require(Json::parse(text(rowDoc)).at("id") == made.id, "T6 Rows::loadDocument id");

        // Rename via callGenericOrLegacy.
        const Reply renamed = okValue(
            callGenericOrLegacy(client, work, "documents.rename",
                                {{"kind", "script"}, {"id", made.id}, {"name", "T6 Script Renamed"}})
                .wait(),
            "T6 documents.rename");
        require(renamed.result.at("name") == "T6 Script Renamed", "T6 rename reply");
        const DocumentEnvelope afterRename =
            okValue(docs->load(DocumentKind::Script, made.id, Priority::Interactive).wait(), "T6 load after rename");
        require(Json::parse(text(afterRename.body)).at("name") == "T6 Script Renamed", "T6 rename persisted");

        const auto pathQ = okValue(
            client->sqlQuery({"SELECT file_path FROM scripts WHERE id = ?", Json::array({made.id}), {}, {}}).wait(),
            "script file_path");
        require(pathQ.rows.size() == 1 && pathQ.rows[0][0].is_string(), "script created project file");
        const fs::path scriptFile = projFolder / wire::pathFromUtf8(pathQ.rows[0][0].get<std::string>());
        require(fs::exists(scriptFile), "script project file on disk");

        okValue(docs->remove(DocumentKind::Script, made.id).wait(), "T6 script remove");
        const auto gone = docs->load(DocumentKind::Script, made.id, Priority::Interactive).wait();
        require(!gone && gone.error().code == Errc::NotFound, "T6 removed script not found");
        require(!fs::exists(scriptFile), "T6 removed script project file deleted");
        const auto refsLeft = okValue(
            client->sqlQuery({"SELECT COUNT(*) FROM nodetool_document_refs WHERE document_id = ?",
                              Json::array({made.id}), {}, {}})
                .wait(),
            "refs cascade check");
        require(refsLeft.rows[0][0].get<std::int64_t>() == 0, "T6 script remove cascaded document refs");
    }

    // 2. Document versions (create, list, get, rename, restore + keepPrevious, delete) + workflowVersions.
    {
        const Json wfBody = {
            {"name", "T6 Workflow"},
            {"graph", {{"nodes", Json::array({{{"id", "n1"}, {"type", "noop"}}})}, {"edges", Json::array()}}},
        };
        const DocumentEnvelope wf =
            okValue(docs->create(DocumentKind::Workflow, bytes(wfBody.dump())).wait(), "T6 workflow create");
        const Reply createdVer =
            okValue(createDocumentVersion(*client, DocumentKind::Workflow, wf.id, "V1 Snapshot").wait(),
                    "createDocumentVersion");
        require(createdVer.result.at("version").at("version") == 1 &&
                    createdVer.result.at("version").at("name") == "V1 Snapshot",
                "created workflow version 1");
        const Bytes listed = okValue(documentVersions(*client, DocumentKind::Workflow, wf.id).wait(), "documentVersions");
        const Json listJson = Json::parse(text(listed));
        require(listJson.at("versions").size() == 1 && !listJson.at("versions")[0].contains("graph"),
                "documentVersions omits graph");
        const Bytes gotVer =
            okValue(documentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait(), "documentVersion");
        require(Json::parse(text(gotVer)).at("graph").at("nodes").size() == 1, "documentVersion includes graph");

        const Reply renamedVer =
            okValue(renameDocumentVersion(*client, DocumentKind::Workflow, wf.id, 1, "  Milestone 1  ").wait(),
                    "renameDocumentVersion");
        require(renamedVer.result.at("version").at("name") == "Milestone 1", "renameDocumentVersion trimmed name");

        // Save v2 with 2 nodes, then restore v1 and verify graph + "Before restore to v1" version.
        const Json wfV2 = {
            {"graph",
             {{"nodes", Json::array({{{"id", "n1"}, {"type", "noop"}}, {{"id", "n2"}, {"type", "noop"}}})},
              {"edges", Json::array()}}},
        };
        (void)okValue(
            docs->save(SaveRequest{DocumentKind::Workflow, wf.id, hex32(), wf.revision, bytes(wfV2.dump()), {}, {}})
                .wait(),
            "save workflow v2");
        const Reply restored =
            okValue(restoreDocumentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait(), "restoreDocumentVersion");
        require(restored.result.at("restoredVersion") == 1, "restoredVersion == 1");
        const DocumentEnvelope afterRestore =
            okValue(docs->load(DocumentKind::Workflow, wf.id, Priority::Interactive).wait(), "load restored workflow");
        require(Json::parse(text(afterRestore.body)).at("graph").at("nodes").size() == 1, "workflow graph restored to v1");

        const Bytes wfVersions =
            okValue(docs->workflowVersions(VersionCall::List, bytes(Json{{"id", wf.id}}.dump())).wait(),
                    "workflowVersions(List)");
        const Json wfVerList = Json::parse(text(wfVersions)).at("versions");
        require(wfVerList.size() >= 2, "restore recorded Before restore version");
        require(wfVerList[0].contains("graph"), "workflowVersions(List) includes graph");

        const Reply deletedVer =
            okValue(deleteDocumentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait(), "deleteDocumentVersion");
        require(deletedVer.result.at("deletedVersion") == 1, "deletedVersion == 1");
        const auto missingVer = documentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait();
        require(!missingVer && missingVer.error().code == Errc::NotFound, "deleted version returns NotFound");
    }

    // 3. Text documents (createTextVersion, writeTextDocument + CAS + cause, list/get/rename/restore/delete).
    {
        const std::string mdId = hex32();
        const fs::path mdRel = fs::path("Imported") / "t6-notes.md";
        const fs::path mdAbs = projFolder / mdRel;
        fs::create_directories(mdAbs.parent_path());
        {
            std::ofstream out(mdAbs, std::ios::binary | std::ios::trunc);
            out << "# Initial\n";
        }
        const std::string initAt = "2026-12-10T10:00:00.000Z";
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, workspace_path, "
            "favorite, created_at, updated_at) VALUES ('" +
                mdId + "', '1', '1', 't6-notes.md', 'text/markdown', '" + projId +
                "', 'Imported/t6-notes.md', 0, '" + initAt + "', '" + initAt + "')");

        const Reply v1 =
            okValue(createTextDocumentVersion(*client, mdId, "manual", "Initial").wait(), "createTextDocumentVersion");
        require(v1.result.at("version").at("version") == 1 && v1.result.at("version").at("name") == "Initial",
                "text v1 created");

        const Reply wrote = okValue(
            writeTextDocument(*client, TextWrite{mdId, "# Updated\n", TextCause{"manual", "cause-1"}, initAt}).wait(),
            "writeTextDocument");
        require(wrote.result.at("revision").at("updatedAt") != initAt, "writeTextDocument advanced revision");
        {
            std::ifstream in(mdAbs, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            require(ss.str() == "# Updated\n", "markdown file updated on disk");
        }
        // Stale expectedUpdatedAt must fail with Conflict.
        const auto stale =
            writeTextDocument(*client, TextWrite{mdId, "# Stale\n", std::nullopt, initAt}).wait();
        require(!stale && stale.error().code == Errc::Conflict, "stale writeTextDocument rejected with Conflict");

        const Bytes tList = okValue(textDocumentVersions(*client, mdId).wait(), "textDocumentVersions");
        require(Json::parse(text(tList)).at("versions").size() >= 2, "textDocumentVersions lists snapshots");
        const Bytes tV1 = okValue(textDocumentVersion(*client, mdId, 1).wait(), "textDocumentVersion");
        require(Json::parse(text(tV1)).at("content") == "# Initial\n", "textDocumentVersion returns content");

        const Reply tRenamed =
            okValue(renameTextDocumentVersion(*client, mdId, 1, "  Draft 1 ").wait(), "renameTextDocumentVersion");
        require(tRenamed.result.at("version").at("name") == "Draft 1", "renameTextDocumentVersion trimmed");

        const Reply tRestored = okValue(restoreTextDocumentVersion(*client, mdId, 1).wait(), "restoreTextDocumentVersion");
        require(tRestored.result.at("changed") == true && tRestored.result.at("restoredVersion") == 1,
                "restoreTextDocumentVersion restored");
        {
            std::ifstream in(mdAbs, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            require(ss.str() == "# Initial\n", "markdown file restored on disk");
        }
        const Reply tDel = okValue(deleteTextDocumentVersion(*client, mdId, 1).wait(), "deleteTextDocumentVersion");
        require(tDel.result.at("deletedVersion") == 1, "deleteTextDocumentVersion deleted");
    }

    // 4. Settings via Client::moduleCall() (generic `setting` rows).
    {
        auto modCall = client->moduleCall();
        const Bytes upd = okValue(
            modCall("settings.update", R"({"settings":{"T6_TEST_KEY":"hello-t6"}})", Priority::Interactive).wait(),
            "settings.update generic");
        require(Json::parse(text(upd)).at("updated").size() == 1, "settings.update returned updated key");
        const Bytes got =
            okValue(modCall("settings.get", R"({"keys":["T6_TEST_KEY"]})", Priority::Interactive).wait(),
                    "settings.get generic");
        require(Json::parse(text(got)).at("settings").at("T6_TEST_KEY") == "hello-t6", "settings.get returned value");
        const Bytes ruleSet = okValue(
            modCall("settings.setToolRule", R"({"name":"run_workflow","rule":"always_allow"})", Priority::Interactive)
                .wait(),
            "settings.setToolRule generic");
        require(Json::parse(text(ruleSet)).at("alwaysAllow") == Json::array({"run_workflow"}), "tool rule added");
        const Bytes ruleList =
            okValue(modCall("settings.toolRules", "{}", Priority::Interactive).wait(), "settings.toolRules generic");
        require(Json::parse(text(ruleList)).at("alwaysAllow") == Json::array({"run_workflow"}), "toolRules persisted");
        const Bytes del = okValue(
            modCall("settings.delete", R"({"key":"T6_TEST_KEY"})", Priority::Interactive).wait(),
            "settings.delete generic");
        require(Json::parse(text(del)).at("deleted") == true, "settings.delete deleted row");
    }

    // 5. Projects + Assets + AssignDocument via callGenericOrLegacy.
    {
        const Reply pCreated = okValue(
            callGenericOrLegacy(client, work, "projects.create", {{"name", "T6 Project"}}).wait(), "projects.create");
        const Json pRow = Json::parse(text(pCreated.payload));
        const std::string newProjId = pRow.at("id").get<std::string>();
        require(pRow.at("name") == "T6 Project", "projects.create name");
        require(pRow.contains("folder") && pRow["folder"].is_object() && pRow["folder"]["path"].is_string(),
                "T13-7: projects.create without location creates a managed project folder");
        const fs::path managedFolder = wire::pathFromUtf8(pRow["folder"]["path"].get<std::string>());
        require(fs::exists(managedFolder / ".nodetool" / "project.json"), "T13-7: managed project.json written");

        const Reply pUpdated = okValue(
            callGenericOrLegacy(client, work, "projects.update",
                                {{"id", newProjId}, {"patch", {{"name", "T6 Project Updated"}}}})
                .wait(),
            "projects.update");
        require(Json::parse(text(pUpdated.payload)).at("name") == "T6 Project Updated", "projects.update name");

        // Folder creation inside the folder-backed project creates a real directory on disk (`dir:...`).
        const Reply dirCreated = okValue(
            callGenericOrLegacy(client, work, "assets.createFolder",
                                {{"name", "Shots"}, {"parentId", "1"}, {"projectId", newProjId}})
                .wait(),
            "assets.createFolder");
        const Json dirObj = dirCreated.payload.empty() ? dirCreated.result : Json::parse(text(dirCreated.payload));
        require(dirObj.at("id").get<std::string>().starts_with("dir:"),
                "assets.createFolder in managed project creates dir:... folder");

        // DB-backed asset metadata CAS + entity assignDocument + delete.
        const std::string assetId = hex32();
        const std::string ts = "2026-12-10T10:00:00.000Z";
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
            "created_at, updated_at) VALUES ('" +
                assetId + "', '1', '1', 'Shots', 'image/png', '" + newProjId + "', 0, '" + ts + "', '" + ts + "')");

        const Reply metaUpdated = okValue(
            callGenericOrLegacy(client, work, "assets.updateMetadata",
                                {{"id", assetId},
                                 {"name", "Hero Shots"},
                                 {"favorite", true},
                                 {"expectedMetadata", nullptr},
                                 {"metadata", {{"nodetool_entity", {{"kind", "character"}, {"name", "Hero"}}}}}})
                .wait(),
            "assets.updateMetadata");
        const Json metaRow = Json::parse(text(metaUpdated.payload));
        require(metaRow.at("name") == "Hero Shots" && metaRow.at("favorite") == true, "asset rename + favorite");

        // CAS mismatch on expectedMetadata must return Conflict.
        const auto metaConflict = callGenericOrLegacy(client, work, "assets.updateMetadata",
                                                      {{"id", assetId},
                                                       {"expectedMetadata", {{"wrong", true}}},
                                                       {"metadata", {{"updated", true}}}})
                                      .wait();
        require(!metaConflict && metaConflict.error().code == Errc::Conflict, "asset metadata CAS conflict");

        // Assign entity asset to projId.
        okValue(callGenericOrLegacy(client, work, "projects.assignDocument",
                                    {{"projectId", projId}, {"type", "entity"}, {"ref", assetId}})
                    .wait(),
                "projects.assignDocument entity");

        // Delete asset + delete project (verifying T13-7 folder disposal).
        okValue(callGenericOrLegacy(client, work, "assets.delete", {{"id", assetId}}).wait(), "assets.delete");
        const Reply pRemoved = okValue(
            callGenericOrLegacy(client, work, "projects.remove", {{"id", newProjId}}).wait(), "projects.remove");
        const std::string disposeAction = pRemoved.result.at("folder").at("action").get<std::string>();
        require(disposeAction == "trashed" || disposeAction == "moved_aside",
                "T13-7: projects.remove disposed managed folder, got " + disposeAction);
        require(!fs::exists(managedFolder), "T13-7: managed folder removed from original path");
    }

    (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
    (void)work->shutdown(Clock::now() + std::chrono::seconds(2));
    close(client);
    finish(f);
}

// Minimal uncompressed (store method 0) ZIP builder for testing ORA decode memory budgets (W3-6).
std::string makeStoredZip(const std::vector<std::pair<std::string, std::string>>& entries) {
    auto crc32Of = [](std::string_view data) -> std::uint32_t {
        std::uint32_t crc = 0xFFFFFFFFU;
        for (const unsigned char b : data) {
            crc ^= b;
            for (int bit = 0; bit < 8; ++bit) {
                crc = (crc & 1U) != 0U ? ((crc >> 1U) ^ 0xEDB88320U) : (crc >> 1U);
            }
        }
        return ~crc;
    };
    auto put16 = [](std::string& out, std::uint16_t v) {
        out.push_back(static_cast<char>(v & 0xFFU));
        out.push_back(static_cast<char>((v >> 8U) & 0xFFU));
    };
    auto put32 = [](std::string& out, std::uint32_t v) {
        for (int i = 0; i < 4; ++i) out.push_back(static_cast<char>((v >> (i * 8)) & 0xFFU));
    };

    std::string out;
    std::string central;
    for (const auto& [name, data] : entries) {
        const std::uint32_t offset = static_cast<std::uint32_t>(out.size());
        const std::uint32_t crc = crc32Of(data);
        const std::uint32_t sz = static_cast<std::uint32_t>(data.size());
        const std::uint16_t nlen = static_cast<std::uint16_t>(name.size());

        // Local file header
        put32(out, 0x04034B50U);
        put16(out, 20);
        put16(out, 0);
        put16(out, 0);  // stored
        put16(out, 0);
        put16(out, 0);
        put32(out, crc);
        put32(out, sz);
        put32(out, sz);
        put16(out, nlen);
        put16(out, 0);
        out.append(name);
        out.append(data);

        // Central directory entry
        put32(central, 0x02014B50U);
        put16(central, 20);
        put16(central, 20);
        put16(central, 0);
        put16(central, 0);
        put16(central, 0);
        put16(central, 0);
        put32(central, crc);
        put32(central, sz);
        put32(central, sz);
        put16(central, nlen);
        put16(central, 0);
        put16(central, 0);
        put16(central, 0);
        put16(central, 0);
        put32(central, 0);
        put32(central, offset);
        central.append(name);
    }
    const std::uint32_t cdOffset = static_cast<std::uint32_t>(out.size());
    const std::uint32_t cdSize = static_cast<std::uint32_t>(central.size());
    out.append(central);

    // End of central directory
    put32(out, 0x06054B50U);
    put16(out, 0);
    put16(out, 0);
    put16(out, static_cast<std::uint16_t>(entries.size()));
    put16(out, static_cast<std::uint16_t>(entries.size()));
    put32(out, cdSize);
    put32(out, cdOffset);
    put16(out, 0);
    return out;
}

void wave3Pass2Fixes() {
    using namespace nodetool::documents;

    // W3-6: ORA reconstruction enforces cumulative decoded memory budget before base64 allocation.
    {
        require(documents::hasNativeSketchCodec(), "native sketch codec enabled");
        // 2 MiB single archive image referenced 200 times => ~533 MiB base64 expansion (> 256 MiB budget).
        const std::string bigPng(2ULL * 1024 * 1024, '\0');
        Json layers = Json::array();
        for (int i = 0; i < 200; ++i) {
            layers.push_back({{"id", "l-" + std::to_string(i)}, {"name", "L"}, {"type", "raster"}, {"data", "data/big.png"}});
        }
        const Json docJson = {
            {"format", "nodetool.sketch"},
            {"version", 1},
            {"id", hex32()},
            {"width", 64},
            {"height", 64},
            {"backgroundColor", "#ffffff"},
            {"document", {{"sketch", {{"layers", std::move(layers)}}}, {"layerBindings", Json::array()}}},
        };
        const std::string zipBytes = makeStoredZip({
            {"mimetype", "image/openraster"},
            {"data/big.png", bigPng},
            {"nodetool/sketch.json", docJson.dump()},
        });
        const auto decoded = documents::decodeSketchProjectFile(zipBytes);
        require(!decoded.has_value() && decoded.error().message.find("memory budget") != std::string::npos,
                "W3-6: repeated large raster references rejected before base64 expansion");
    }

    // Real-daemon tests for W3-2, W3-7, W3-8, W3-9, W3-10, W3-11, W3-13.
    {
        const Fixture f = makeFixture("client-w3-pass2-real");
        const std::string projId = f.users.at("1").at("projectId").get<std::string>();
        const fs::path projFolder = wire::pathFromUtf8(f.users.at("1").at("folder").get<std::string>());
        auto client = connect(f.database);
        auto work = client->workLane();
        require(work != nullptr, "Client::workLane returns live worker");

        DocumentGrants docGrants;
        docGrants.ownerId = "1";
        docGrants.projectId = projId;
        docGrants.readDocuments = {DocumentKind::Script, DocumentKind::Workflow};
        docGrants.writeDocuments = docGrants.readDocuments;
        auto docs = openDocuments(client, docGrants, work);

        // W3-2: Document deletion verifies envelope format + ID ownership and never unlinks another document's file.
        {
            const DocumentEnvelope s1 =
                okValue(docs->create(DocumentKind::Script, bytes(R"({"name":"Owned Delete"})")).wait(), "W3-2 create s1");
            const auto q1 = okValue(
                client->sqlQuery({"SELECT file_path FROM scripts WHERE id = ?", Json::array({s1.id}), {}, {}}).wait(),
                "W3-2 s1 file_path");
            const fs::path f1 = projFolder / wire::pathFromUtf8(q1.rows[0][0].get<std::string>());
            require(fs::exists(f1), "W3-2 s1 file exists");

            // Overwrite f1 on disk with a valid script envelope owned by a DIFFERENT document id.
            const std::string otherId = hex32();
            const std::string alienContent =
                Json{{"format", "nodetool.script"},
                     {"version", 1},
                     {"id", otherId},
                     {"document", {{"cast", Json::array()}, {"sections", Json::array()}}}}
                    .dump(2);
            {
                std::ofstream out(f1, std::ios::binary | std::ios::trunc);
                out << alienContent;
            }
            okValue(docs->remove(DocumentKind::Script, s1.id).wait(), "W3-2 remove s1 with alien file");
            require(fs::exists(f1), "W3-2 replacement file belonging to another document was NOT unlinked");
            {
                std::ifstream in(f1, std::ios::binary);
                std::ostringstream ss;
                ss << in.rdbuf();
                require(ss.str() == alienContent, "W3-2 alien file contents preserved intact");
            }
        }

        // W3-7 / T13: Folder-backed create with null work lane refuses cleanly (`Errc::Internal`/`"work"`,
        // never silently row-only), while create with `client->workLane()` writes the project file.
        {
            const auto refusedNoLane =
                createDocumentGenericOrLegacy(client, nullptr, DocumentKind::Script, projId,
                                              bytes(R"({"name":"Null Lane Refused"})"))
                    .wait();
            require(!refusedNoLane && refusedNoLane.error().code == Errc::Internal &&
                        refusedNoLane.error().subject == "work",
                    "W3-7/T13 null work lane refuses folder-backed create instead of committing row-only");
            const DocumentEnvelope withLane =
                okValue(createDocumentGenericOrLegacy(client, client->workLane(), DocumentKind::Script, projId,
                                                      bytes(R"({"name":"With Client Work Lane"})"))
                            .wait(),
                        "W3-7 create with client->workLane()");
            const auto q = okValue(
                client->sqlQuery({"SELECT file_path FROM scripts WHERE id = ?", Json::array({withLane.id}), {}, {}})
                    .wait(),
                "W3-7 workLane file_path");
            require(q.rows.size() == 1 && q.rows[0][0].is_string() && !q.rows[0][0].get<std::string>().empty(),
                    "W3-7 client->workLane() wrote project file");
            require(fs::exists(projFolder / wire::pathFromUtf8(q.rows[0][0].get<std::string>())),
                    "W3-7 project file exists on disk");
        }

        // W3-8: Generic version restore stages & publishes the restored project file atomically under CAS.
        {
            const Json wfV1 = {
                {"name", "Restore Disk Sync"},
                {"graph", {{"nodes", Json::array({{{"id", "n1"}, {"type", "noop"}}})}, {"edges", Json::array()}}},
            };
            const DocumentEnvelope wf =
                okValue(docs->create(DocumentKind::Workflow, bytes(wfV1.dump())).wait(), "W3-8 create workflow");
            const auto qPath = okValue(
                client->sqlQuery({"SELECT file_path FROM nodetool_workflows WHERE id = ?",
                                  Json::array({wf.id}), {}, {}})
                    .wait(),
                "W3-8 workflow file_path");
            const fs::path wfFile = projFolder / wire::pathFromUtf8(qPath.rows[0][0].get<std::string>());
            require(fs::exists(wfFile), "W3-8 initial workflow file on disk");

            (void)okValue(createDocumentVersion(*client, DocumentKind::Workflow, wf.id, "V1").wait(), "W3-8 snapshot v1");
            const Json wfV2 = {
                {"graph",
                 {{"nodes", Json::array({{{"id", "n1"}, {"type", "noop"}}, {{"id", "n2"}, {"type", "noop"}}})},
                  {"edges", Json::array()}}},
            };
            (void)okValue(
                docs->save(SaveRequest{DocumentKind::Workflow, wf.id, hex32(), wf.revision, bytes(wfV2.dump()), {}, {}})
                    .wait(),
                "W3-8 save workflow v2");
            {
                std::ifstream in(wfFile, std::ios::binary);
                std::ostringstream ss;
                ss << in.rdbuf();
                require(Json::parse(ss.str()).at("graph").at("nodes").size() == 2, "W3-8 disk file has 2 nodes at v2");
            }

            (void)okValue(restoreDocumentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait(), "W3-8 restore v1");
            std::string diskAfterRestore;
            {
                std::ifstream in(wfFile, std::ios::binary);
                std::ostringstream ss;
                ss << in.rdbuf();
                diskAfterRestore = ss.str();
            }
            const Json diskJson = Json::parse(diskAfterRestore);
            require(diskJson.at("graph").at("nodes").size() == 1 && diskJson.at("graph").at("nodes")[0].at("id") == "n1",
                    "W3-8 restored project file on disk matches v1");
            const auto qHash = okValue(
                client->sqlQuery({"SELECT file_hash FROM nodetool_workflows WHERE id = ?",
                                  Json::array({wf.id}), {}, {}})
                    .wait(),
                "W3-8 workflow file_hash");
            require(qHash.rows[0][0].get<std::string>() == wire::sha256Hex(diskAfterRestore),
                    "W3-8 DB file_hash matches restored project file SHA-256");
        }

        // W3-9 / T13-7: `projects.remove` disposes managed folder via `projects.disposeFolder`
        // and runs full atomic DB cleanup (tombstone, access_epochs, child row cleanup).
        {
            const Reply pMade = okValue(
                callGenericOrLegacy(client, work, "projects.create", {{"name", "W3-9 Disposable"}}).wait(),
                "W3-9 projects.create");
            const Json pJson = Json::parse(text(pMade.payload));
            const std::string pId = pJson.at("id").get<std::string>();
            const fs::path pFolder = wire::pathFromUtf8(pJson.at("folder").at("path").get<std::string>());
            require(fs::exists(pFolder / ".nodetool" / "created.json"), "W3-9 managed folder created");
            const std::string childAssetId = hex32();
            const std::string ts = "2026-12-10T10:00:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    childAssetId + "', '1', '1', 'ChildAsset', 'image/png', '" + pId + "', 0, '" + ts + "', '" + ts +
                    "')");

            const Reply pRemoved =
                okValue(callGenericOrLegacy(client, work, "projects.remove", {{"id", pId}}).wait(), "W3-9 projects.remove");
            const std::string action = pRemoved.result.at("folder").at("action").get<std::string>();
            require(action == "trashed" || action == "moved_aside", "W3-9/T13-7 disposed managed folder: " + action);
            require(!fs::exists(pFolder), "W3-9/T13-7 managed folder removed from original path");
            const auto tomb = okValue(
                client->sqlQuery({"SELECT deleted_at FROM projects WHERE id = ?", Json::array({pId}), {}, {}}).wait(),
                "W3-9 tombstone check");
            require(tomb.rows.size() == 1 && tomb.rows[0][0].is_string() && !tomb.rows[0][0].get<std::string>().empty(),
                    "W3-9 projects.remove left tombstone deleted_at");
            const auto ep = okValue(
                client->sqlQuery({"SELECT epoch FROM access_epochs WHERE id = ?",
                                  Json::array({"project:" + pId}), {}, {}})
                    .wait(),
                "W3-9 access_epochs check");
            require(ep.rows.size() == 1 && ep.rows[0][0].get<std::int64_t>() >= 1,
                    "W3-9 projects.remove bumped access_epochs");
            const auto childLeft = okValue(
                client->sqlQuery({"SELECT COUNT(*) FROM nodetool_assets WHERE id = ?",
                                  Json::array({childAssetId}), {}, {}})
                    .wait(),
                "W3-9 child asset cleanup check");
            require(childLeft.rows[0][0].get<std::int64_t>() == 0,
                    "W3-9 projects.remove cleaned up project-owned asset rows");
        }

        // W3-10 + W3-11: Restoring a retained manual text version older than the latest 100 versions.
        {
            const std::string mdId = hex32();
            const fs::path mdAbs = projFolder / "Imported" / "w3-11-old-ver.md";
            fs::create_directories(mdAbs.parent_path());
            {
                std::ofstream out(mdAbs, std::ios::binary | std::ios::trunc);
                out << "# Current v106\n";
            }
            const std::string ts = "2026-12-10T10:00:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, workspace_path, "
                "favorite, created_at, updated_at) VALUES ('" +
                    mdId + "', '1', '1', 'w3-11-old-ver.md', 'text/markdown', '" + projId +
                    "', 'Imported/w3-11-old-ver.md', 0, '" + ts + "', '" + ts + "')");
            sql(f.database,
                "INSERT INTO text_document_versions (id, asset_id, user_id, name, version, save_type, cause_id, "
                "content, content_hash, created_at) VALUES ('" +
                    hex32() + "', '" + mdId + "', '1', 'Ancient V1', 1, 'manual', NULL, '# Ancient V1\n', '" +
                    wire::sha256Hex("# Ancient V1\n") + "', '" + ts + "')");
            for (int v = 2; v <= 106; ++v) {
                const std::string body = "# Version " + std::to_string(v) + "\n";
                sql(f.database,
                    "INSERT INTO text_document_versions (id, asset_id, user_id, name, version, save_type, cause_id, "
                    "content, content_hash, created_at) VALUES ('" +
                        hex32() + "', '" + mdId + "', '1', NULL, " + std::to_string(v) + ", 'manual', NULL, '" +
                        body + "', '" + wire::sha256Hex(body) + "', '" + ts + "')");
            }
            const Reply restored =
                okValue(restoreTextDocumentVersion(*client, mdId, 1).wait(), "W3-11 restore text v1 past 100 versions");
            require(restored.result.at("restoredVersion") == 1 && restored.result.at("changed") == true &&
                        restored.result.at("latestVersion").get<int>() >= 107,
                    "W3-11 restore returned v1 and advanced latestVersion");
            std::ifstream in(mdAbs, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            require(ss.str() == "# Ancient V1\n", "W3-11 restored ancient v1 bytes to disk");
        }

        // W3-13: 12-char short-ID resolution for projects.update, assets.updateMetadata, assets.delete + ambiguity check.
        {
            const Reply pMade = okValue(
                callGenericOrLegacy(client, work, "projects.create", {{"name", "ShortID Proj"}}).wait(),
                "W3-13 projects.create");
            const std::string pFull = Json::parse(text(pMade.payload)).at("id").get<std::string>();
            const Reply pUpd = okValue(
                callGenericOrLegacy(client, work, "projects.update",
                                    {{"id", pFull.substr(0, 12)}, {"patch", {{"name", "ShortID Proj Renamed"}}}})
                    .wait(),
                "W3-13 projects.update by short ID");
            require(Json::parse(text(pUpd.payload)).at("id") == pFull &&
                        Json::parse(text(pUpd.payload)).at("name") == "ShortID Proj Renamed",
                    "W3-13 projects.update resolved full ID");

            const std::string aFull = hex32();
            const std::string aTs = "2026-12-10T10:00:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    aFull + "', '1', '1', 'ShortID Asset', 'image/png', '" + pFull + "', 0, '" + aTs + "', '" + aTs +
                    "')");
            const Reply aUpd = okValue(
                callGenericOrLegacy(client, work, "assets.updateMetadata",
                                    {{"id", aFull.substr(0, 12)}, {"name", "ShortID Asset Renamed"}, {"favorite", true}})
                    .wait(),
                "W3-13 assets.updateMetadata by short ID");
            require(Json::parse(text(aUpd.payload)).at("id") == aFull &&
                        Json::parse(text(aUpd.payload)).at("name") == "ShortID Asset Renamed",
                    "W3-13 assets.updateMetadata resolved full ID");

            okValue(callGenericOrLegacy(client, work, "assets.delete", {{"id", aFull.substr(0, 12)}}).wait(),
                    "W3-13 assets.delete by short ID");
            const auto gone = okValue(
                client->sqlQuery({"SELECT COUNT(*) FROM nodetool_assets WHERE id = ?", Json::array({aFull}), {}, {}})
                    .wait(),
                "W3-13 verify asset deleted");
            require(gone.rows[0][0].get<std::int64_t>() == 0, "W3-13 asset deleted via short ID");

            // Ambiguous 12-char prefix must fail with Errc::Invalid.
            const std::string sharedPrefix = "abcdef012345";
            const std::string ts = "2026-12-10T10:00:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    sharedPrefix + "00000000000000000001', '1', '1', 'Amb1', 'folder', '" + pFull + "', 0, '" + ts +
                    "', '" + ts + "')");
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    sharedPrefix + "00000000000000000002', '1', '1', 'Amb2', 'folder', '" + pFull + "', 0, '" + ts +
                    "', '" + ts + "')");
            const auto amb = callGenericOrLegacy(client, work, "assets.updateMetadata",
                                                 {{"id", sharedPrefix}, {"name", "Nope"}})
                                 .wait();
            require(!amb && amb.error().code == Errc::Invalid, "W3-13 ambiguous 12-char prefix rejected with Invalid");
        }

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }

    // FakeDaemon tests for W3-7 (no work lane + no legacy lifecycle -> refuses, never row-only)
    // and W3-12 (text write pre-send capability downgrade falls back to legacy; sent disconnect preserves Offline).
    {
        const fs::path dir = freshDir("client-w3-pass2-fake");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path folder = dir / "proj-folder";
        fs::create_directories(folder / "Imported");

        // W3-7: Folder-backed create without work lane on generic-only daemon refuses cleanly (never sends rows.write).
        {
            FakeDaemon daemon(db, {[folder](FakeSession& session) {
                session.welcome([](wire::Welcome& w) {
                    w.capabilities = {"store.generic.v1", "rows.replace_refs.v1"};
                });
                const wire::Request projReq = session.request();
                require(projReq.method == "rows.get" && projReq.params.at("kind") == "project",
                        "W3-7 fake daemon expects project rows.get");
                const Json projRow = {
                    {"id", "p1"},
                    {"folder", {{"path", wire::pathUtf8(folder)}, {"is_accessible", true}}},
                };
                session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                      wire::toJson(wire::Response{projReq.id, Json::object(), std::nullopt}),
                                                      FakeSession::payloadOf(projRow.dump())));
                session.waitClosed();
            }});
            ConnectOptions o = options(db);
            o.startOnDemand = false;
            auto client = okValue(Client::connect(o), "W3-7 connect fake daemon");
            const auto created =
                createDocumentGenericOrLegacy(client, nullptr, DocumentKind::Script, "p1", bytes(R"({"name":"NoLane"})"))
                    .wait();
            require(!created && created.error().code == Errc::Internal && created.error().subject == "work",
                    "W3-7 generic-only daemon without work lane refuses folder-backed create");
            close(client);
            const FakeOutcome out = daemon.finish();
            require(out.failure.empty(), "W3-7 fake daemon failed: " + out.failure);
            require(out.seen.size() == 1 && out.seen[0].size() == 1 && out.seen[0][0] == "rows.get",
                    "W3-7 never sent row-only rows.write");
        }

        // W3-12 / T13: Reconnect capability downgrade before `rows.write` is transmitted -> discards stage
        // and fails cleanly with `Errc::Unsupported` (`store.generic.v1`), never calling deleted `assets.writeText`.
        {
            const std::string assetId = hex32();
            const fs::path mdFile = folder / "Imported" / "downgrade.md";
            const fs::path stageFile = dir / "staged.md";
            {
                std::ofstream out(mdFile, std::ios::binary | std::ios::trunc);
                out << "# Before\n";
            }
            FakeDaemon daemon(
                db,
                {[assetId, folder, stageFile](FakeSession& session) {
                     session.welcome([](wire::Welcome& w) {
                         w.capabilities = {"store.generic.v1", "assets.write.v1", "assets.discard.v1"};
                     });
                     const wire::Request r1 = session.request();
                     require(r1.method == "rows.get" && r1.params.at("kind") == "asset", "W3-12 asset rows.get");
                     const Json assetRow = {{"id", assetId},
                                            {"user_id", "1"},
                                            {"project_id", "p1"},
                                            {"name", "downgrade.md"},
                                            {"content_type", "text/markdown"},
                                            {"workspace_path", "Imported/downgrade.md"},
                                            {"metadata", Json::object()},
                                            {"updated_at", "2026-12-10T10:00:00.000Z"}};
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response, wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                         FakeSession::payloadOf(assetRow.dump())));

                     const wire::Request r2 = session.request();
                     require(r2.method == "rows.get" && r2.params.at("kind") == "project", "W3-12 project rows.get");
                     const Json projRow = {
                         {"id", "p1"},
                         {"folder", {{"path", wire::pathUtf8(folder)}, {"is_accessible", true}}},
                     };
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response, wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                         FakeSession::payloadOf(projRow.dump())));

                     const wire::Request r3 = session.request();
                     require(r3.method == "assets.stage", "W3-12 assets.stage");
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response,
                         wire::toJson(wire::Response{r3.id, {{"handle", "h-stage"}, {"path", wire::pathUtf8(stageFile)}},
                                                     std::nullopt})));
                     session.close();
                 },
                 [](FakeSession& session) {
                     session.welcome([](wire::Welcome& w) {
                         w.capabilities = {"assets.discard.v1"};
                     });
                     const auto until = Clock::now() + milliseconds(15000);
                     while (Clock::now() < until) {
                         auto frame = session.read(milliseconds(1000));
                         if (!frame) break;
                         if (frame->type != wire::FrameType::Request) continue;
                         const wire::Request parsed = okValue(wire::parseRequest(frame->header), "W3-12 conn2 req");
                         session.seen.push_back(parsed.method);
                     }
                 }});
            ConnectOptions o = options(db);
            o.startOnDemand = false;
            auto client = okValue(Client::connect(o), "W3-12 connect fake daemon");
            const auto res =
                writeTextDocument(*client, TextWrite{assetId, "# After\n", std::nullopt, "2026-12-10T10:00:00.000Z"})
                    .wait();
            require(!res && res.error().code == Errc::Unsupported &&
                        res.error().subject == wire::capability::kStoreGeneric,
                    "W3-12/T13 pre-send downgrade returns Unsupported/store.generic.v1");
            close(client);
            const FakeOutcome out = daemon.finish();
            require(out.failure.empty(), "W3-12 downgrade fake daemon failed: " + out.failure);
            if (out.seen.size() > 1) {
                for (const auto& m : out.seen[1]) {
                    require(m != "rows.write" && m != "assets.writeText",
                            "W3-12/T13 never sent rows.write or deleted assets.writeText after downgrade");
                }
            }
        }

        // W3-12 Subcase 2: Disconnect AFTER `rows.write` was transmitted -> reconnected downgraded daemon
        // must preserve `Errc::Offline` (`outcome_unknown`) and NEVER double-write via legacy `assets.writeText`.
        {
            const std::string assetId = hex32();
            const fs::path mdFile = folder / "Imported" / "inflight.md";
            const fs::path stageFile = dir / "staged2.md";
            {
                std::ofstream out(mdFile, std::ios::binary | std::ios::trunc);
                out << "# Before 2\n";
            }
            FakeDaemon daemon(
                db,
                {[assetId, folder, stageFile](FakeSession& session) {
                     session.welcome([](wire::Welcome& w) {
                         w.capabilities = {"store.generic.v1", "assets.text_versions.v1", "assets.write.v1",
                                           "assets.discard.v1"};
                     });
                     const wire::Request r1 = session.request();
                     const Json assetRow = {{"id", assetId},
                                            {"user_id", "1"},
                                            {"project_id", "p1"},
                                            {"name", "inflight.md"},
                                            {"content_type", "text/markdown"},
                                            {"workspace_path", "Imported/inflight.md"},
                                            {"metadata", Json::object()},
                                            {"updated_at", "2026-12-10T10:00:00.000Z"}};
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response, wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                         FakeSession::payloadOf(assetRow.dump())));
                     const wire::Request r2 = session.request();
                     const Json projRow = {
                         {"id", "p1"},
                         {"folder", {{"path", wire::pathUtf8(folder)}, {"is_accessible", true}}},
                     };
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response, wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                         FakeSession::payloadOf(projRow.dump())));
                     const wire::Request r3 = session.request();
                     session.sendBytes(FakeSession::encode(
                         wire::FrameType::Response,
                         wire::toJson(wire::Response{r3.id, {{"handle", "h-stage2"}, {"path", wire::pathUtf8(stageFile)}},
                                                     std::nullopt})));
                     // Wait until `rows.write` is actually transmitted on the wire, then drop the connection!
                     const wire::Request r4 = session.request();
                     require(r4.method == "rows.write", "W3-12 subcase 2 received rows.write");
                     session.close();
                 },
                 [](FakeSession& session) {
                     session.welcome([](wire::Welcome& w) {
                         w.capabilities = {"assets.text_versions.v1", "assets.discard.v1"};
                     });
                     session.waitClosed();
                 }});
            ConnectOptions o = options(db);
            o.startOnDemand = false;
            auto client = okValue(Client::connect(o), "W3-12 subcase 2 connect");
            const auto res =
                writeTextDocument(*client, TextWrite{assetId, "# After 2\n", std::nullopt, "2026-12-10T10:00:00.000Z"})
                    .wait();
            require(!res && res.error().code == Errc::Offline && res.error().subject == "outcome_unknown",
                    "W3-12 sent rows.write disconnect preserves Offline/outcome_unknown");
            close(client);
            const FakeOutcome out = daemon.finish();
            require(out.failure.empty(), "W3-12 subcase 2 fake daemon failed: " + out.failure);
            if (out.seen.size() > 1) {
                for (const auto& m : out.seen[1]) {
                    require(m != "assets.writeText", "W3-12 never double-wrote via legacy assets.writeText");
                }
            }
        }

        fs::remove_all(dir);
    }
}

void wave3Pass3Fixes() {
    using namespace nodetool::documents;
    // Real-daemon tests covering W3P2-2, W3P2-4, W3P2-6, W3P2-10.
    {
        const Fixture f = makeFixture("client-w3-pass3-fixes");
        const std::string projId = f.users.at("1").at("projectId").get<std::string>();
        const fs::path projFolder = wire::pathFromUtf8(f.users.at("1").at("folder").get<std::string>());
        auto client = connect(f.database);
        auto work = client->workLane();
        require(work != nullptr, "W3P2 Client::workLane available");

        DocumentGrants grants;
        grants.ownerId = "1";
        grants.projectId = projId;
        grants.readDocuments = {DocumentKind::Script, DocumentKind::Workflow, DocumentKind::ImageDocument};
        grants.writeDocuments = grants.readDocuments;
        auto docs = openDocuments(client, grants, work);

        // W3P2-2: Generic document delete requires exact string `id == resolvedId` (or legacy
        // ID-less file matching recorded `file_hash`); never unlinks an imported plain ORA or
        // external ID-less replacement dropped over a tracked document file.
        {
            // Subcase 2a: Plain imported OpenRaster `.ora` (decoded without `id`) dropped over tracked sketch.
            const std::string layerId = hex32();
            const std::string now = "2026-12-10T10:00:00.000Z";
            const Json sketchBody = {
                {"name", "Tracked Sketch"},
                {"width", 64},
                {"height", 64},
                {"backgroundColor", "#ffffff"},
                {"document",
                 {{"sketch",
                   {{"version", 3},
                    {"canvas", {{"width", 64}, {"height", 64}, {"backgroundColor", "#ffffff"}}},
                    {"layers",
                     Json::array({{{"id", layerId},
                                   {"name", "Layer 1"},
                                   {"type", "raster"},
                                   {"visible", true},
                                   {"opacity", 1.0},
                                   {"locked", false},
                                   {"alphaLock", false},
                                   {"blendMode", "normal"},
                                   {"data", nullptr},
                                   {"transform", {{"x", 0}, {"y", 0}}},
                                   {"contentBounds", {{"x", 0}, {"y", 0}, {"width", 64}, {"height", 64}}},
                                   {"effects", Json::array()}}})},
                    {"activeLayerId", layerId},
                    {"maskLayerId", nullptr},
                    {"activeTool", "brush"},
                    {"viewport", {{"zoom", 1}, {"pan", {{"x", 0}, {"y", 0}}}}},
                    {"history", Json::array()},
                    {"historyIndex", -1},
                    {"metadata", {{"createdAt", now}, {"updatedAt", now}}}}},
                  {"layerBindings", Json::array()}}},
            };
            const DocumentEnvelope sk = okValue(
                docs->create(DocumentKind::ImageDocument, bytes(sketchBody.dump())).wait(), "W3P2-2 create sketch");
            const auto skRow = okValue(
                client->sqlQuery({"SELECT file_path FROM image_documents WHERE id = ?", Json::array({sk.id}), {}, {}})
                    .wait(),
                "W3P2-2 sketch file_path");
            const fs::path absOra = projFolder / wire::pathFromUtf8(skRow.rows[0][0].get<std::string>());
            require(fs::exists(absOra), "W3P2-2 initial .sketch.ora exists");

            // Overwrite with a plain OpenRaster archive from another app (no `nodetool-sketch.json`, no `id`).
            const std::string plainOra = makeStoredZip({
                {"mimetype", "image/openraster"},
                {"stack.xml",
                 R"(<image w="16" h="16"><stack><layer name="External" src="data/ext.png" x="0" y="0" opacity="1.0" visibility="visible"/></stack></image>)"},
                {"data/ext.png", std::string("\x89PNG\r\n\x1a\nPLAIN-EXTERNAL-ORA", 26)},
            });
            require(documents::decodeSketchProjectFile(plainOra).has_value(), "W3P2-2 plain ORA decodes cleanly");
            {
                std::ofstream out(absOra, std::ios::binary | std::ios::trunc);
                out.write(plainOra.data(), static_cast<std::streamsize>(plainOra.size()));
            }
            okValue(docs->remove(DocumentKind::ImageDocument, sk.id).wait(), "W3P2-2 remove tracked sketch");
            require(fs::exists(absOra), "W3P2-2 plain imported ORA replacement was NOT unlinked");
            {
                std::ifstream in(absOra, std::ios::binary);
                std::ostringstream ss;
                ss << in.rdbuf();
                require(ss.str() == plainOra, "W3P2-2 plain imported ORA bytes preserved intact");
            }

            // Subcase 2b: ID-less replacement JSON script preserved, while legacy ID-less file matching
            // recorded `file_hash` IS cleanly unlinked.
            const DocumentEnvelope scForeign = okValue(
                docs->create(DocumentKind::Script, bytes(R"({"name":"W3P2-2 IDLess Foreign"})")).wait(),
                "W3P2-2 create script foreign");
            const auto scForeignRow = okValue(
                client->sqlQuery({"SELECT file_path FROM scripts WHERE id = ?", Json::array({scForeign.id}), {}, {}})
                    .wait(),
                "W3P2-2 script foreign file_path");
            const fs::path absScForeign = projFolder / wire::pathFromUtf8(scForeignRow.rows[0][0].get<std::string>());
            const std::string idLessReplacement =
                R"({"format":"nodetool.script","version":1,"name":"Dropped External","document":{"cast":[],"sections":[]}})";
            {
                std::ofstream out(absScForeign, std::ios::binary | std::ios::trunc);
                out << idLessReplacement;
            }
            okValue(docs->remove(DocumentKind::Script, scForeign.id).wait(), "W3P2-2 remove script with ID-less replacement");
            require(fs::exists(absScForeign), "W3P2-2 ID-less replacement with mismatched hash was NOT unlinked");

            const DocumentEnvelope scLegacy = okValue(
                docs->create(DocumentKind::Script, bytes(R"({"name":"W3P2-2 Legacy IDLess"})")).wait(),
                "W3P2-2 create legacy script");
            const auto scLegacyRow = okValue(
                client->sqlQuery({"SELECT file_path FROM scripts WHERE id = ?", Json::array({scLegacy.id}), {}, {}})
                    .wait(),
                "W3P2-2 legacy script file_path");
            const fs::path absScLegacy = projFolder / wire::pathFromUtf8(scLegacyRow.rows[0][0].get<std::string>());
            const std::string legacyBytes =
                R"({"format":"nodetool.script","version":1,"name":"Legacy No ID","document":{"cast":[],"sections":[]}})";
            {
                std::ofstream out(absScLegacy, std::ios::binary | std::ios::trunc);
                out << legacyBytes;
            }
            sql(f.database, "UPDATE scripts SET file_hash = '" + wire::sha256Hex(legacyBytes) + "' WHERE id = '" +
                                scLegacy.id + "'");
            okValue(docs->remove(DocumentKind::Script, scLegacy.id).wait(), "W3P2-2 remove legacy ID-less script");
            require(!fs::exists(absScLegacy), "W3P2-2 legacy ID-less file matching recorded file_hash WAS unlinked");
        }

        // W3P2-4: `restoreDocumentVersion` returns `Conflict` on `file_changed` and preserves
        // unincorporated edits on disk instead of blindly retrying with `actualHash`.
        {
            const Json wfV1 = {{"name", "W3P2-4 Restore Guard"},
                               {"description", "Version One"},
                               {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}};
            const DocumentEnvelope wf =
                okValue(docs->create(DocumentKind::Workflow, bytes(wfV1.dump())).wait(), "W3P2-4 create workflow");
            okValue(createDocumentVersion(*client, DocumentKind::Workflow, wf.id, "v1").wait(), "W3P2-4 create v1");
            const Json wfV2 = {{"name", "W3P2-4 Restore Guard"},
                               {"description", "Version Two"},
                               {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}};
            const SaveResult saved2 = okValue(
                docs->save(SaveRequest{DocumentKind::Workflow, wf.id, hex32(), wf.revision, bytes(wfV2.dump()), {}, {}})
                    .wait(),
                "W3P2-4 save v2");
            (void)saved2;

            const auto wfRow = okValue(
                client->sqlQuery({"SELECT file_path FROM nodetool_workflows WHERE id = ?", Json::array({wf.id}), {}, {}})
                    .wait(),
                "W3P2-4 workflow file_path");
            const fs::path absWf = projFolder / wire::pathFromUtf8(wfRow.rows[0][0].get<std::string>());
            require(fs::exists(absWf), "W3P2-4 workflow project file exists");

            // Simulate an unincorporated edit directly on disk.
            Json diskEdited = Json::parse([&] {
                std::ifstream in(absWf, std::ios::binary);
                std::ostringstream ss;
                ss << in.rdbuf();
                return ss.str();
            }());
            diskEdited["description"] = "Unincorporated Disk Edit";
            const std::string diskEditedBytes = diskEdited.dump(2) + "\n";
            {
                std::ofstream out(absWf, std::ios::binary | std::ios::trunc);
                out << diskEditedBytes;
            }

            const auto restored = restoreDocumentVersion(*client, DocumentKind::Workflow, wf.id, 1).wait();
            require(!restored && restored.error().code == Errc::Conflict,
                    "W3P2-4 restore fails with Conflict when project file changed on disk");
            std::ifstream inAfter(absWf, std::ios::binary);
            std::ostringstream ssAfter;
            ssAfter << inAfter.rdbuf();
            require(ssAfter.str() == diskEditedBytes, "W3P2-4 unincorporated disk edit preserved untouched");
            const auto dbDesc = okValue(
                client->sqlQuery({"SELECT description FROM nodetool_workflows WHERE id = ?", Json::array({wf.id}), {}, {}})
                    .wait(),
                "W3P2-4 DB description check");
            require(dbDesc.rows[0][0] == "Version Two", "W3P2-4 DB row was not overwritten on Conflict");
        }

        // W3P2-6: Exact 12-char lowercase hex legacy ID resolves directly before prefix scan,
        // and prefix range covers suffixes beyond `'g'` (e.g. `z-legacy`) with ambiguity rejection.
        {
            const Reply pMade = okValue(
                callGenericOrLegacy(client, work, "projects.create", {{"name", "W3P2-6 Proj"}}).wait(),
                "W3P2-6 projects.create");
            const std::string pId = Json::parse(text(pMade.payload)).at("id").get<std::string>();
            const std::string ts = "2026-12-10T10:00:00.000Z";

            // Subcase 6a: Exact 12-char legacy ID wins even when a longer ID shares the same prefix.
            const std::string exact12 = "0123456789af";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    exact12 + "', '1', '1', 'ExactLegacy', 'folder', '" + pId + "', 0, '" + ts + "', '" + ts + "')");
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    exact12 + "00000000000000000001', '1', '1', 'LongerSibling', 'folder', '" + pId + "', 0, '" + ts +
                    "', '" + ts + "')");
            const Reply exactUpd = okValue(
                callGenericOrLegacy(client, work, "assets.updateMetadata",
                                    {{"id", exact12}, {"name", "ExactLegacyRenamed"}})
                    .wait(),
                "W3P2-6 exact 12-char legacy ID update");
            const Json exactRow = Json::parse(text(exactUpd.payload));
            require(exactRow.at("id") == exact12 && exactRow.at("name") == "ExactLegacyRenamed",
                    "W3P2-6 exact 12-char legacy ID won over longer prefix match");

            // Subcase 6b: Ambiguity across hex + `z-legacy` suffix (prefix ending in `'f'`).
            const std::string prefixF = "fedcba98765f";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    prefixF + "00000000000000000001', '1', '1', 'HexChild', 'folder', '" + pId + "', 0, '" + ts +
                    "', '" + ts + "')");
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    prefixF + "z-legacy', '1', '1', 'ZLegacyChild', 'folder', '" + pId + "', 0, '" + ts + "', '" + ts +
                    "')");
            const auto ambZ = callGenericOrLegacy(client, work, "assets.updateMetadata",
                                                  {{"id", prefixF}, {"name", "MustReject"}})
                                  .wait();
            require(!ambZ && ambZ.error().code == Errc::Invalid,
                    "W3P2-6 hex + z-legacy sharing 12-char prefix rejected as ambiguous");

            // Subcase 6c: Unique `z-legacy` row resolves via 12-char prefix (prefix ending in `'9'` -> `':'`).
            const std::string prefix9 = "123456789019";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, favorite, "
                "created_at, updated_at) VALUES ('" +
                    prefix9 + "z-legacy', '1', '1', 'UniqueZLegacy', 'folder', '" + pId + "', 0, '" + ts + "', '" + ts +
                    "')");
            const Reply zUpd = okValue(
                callGenericOrLegacy(client, work, "assets.updateMetadata",
                                    {{"id", prefix9}, {"name", "UniqueZLegacyRenamed"}})
                    .wait(),
                "W3P2-6 unique z-legacy short-ID update");
            const Json zRow = Json::parse(text(zUpd.payload));
            require(zRow.at("id") == prefix9 + "z-legacy" && zRow.at("name") == "UniqueZLegacyRenamed",
                    "W3P2-6 unique z-legacy ID resolved via 12-char prefix");
        }

        // W3P2-10: `dir:...` directory IDs and folder-backed asset rename/move/delete move files on disk
        // and preserve full asset lifecycle behavior (with 12-char short-ID resolution).
        {
            const Reply dirMade = okValue(
                callGenericOrLegacy(client, work, "assets.createFolder",
                                    {{"name", "Takes"}, {"parentId", "1"}, {"projectId", projId}})
                    .wait(),
                "W3P2-10 assets.createFolder in folder-backed project");
            const std::string dirId = dirMade.result.at("id").get<std::string>();
            require(dirId == "dir:" + projId + ":Takes", "W3P2-10 created dir:... ID");
            require(fs::is_directory(projFolder / "Takes"), "W3P2-10 directory created on disk");

            // Seed a folder-backed file asset in Imported/.
            const std::string fileAssetId = hex32();
            const fs::path origFile = projFolder / "Imported" / "clip.txt";
            fs::create_directories(origFile.parent_path());
            {
                std::ofstream out(origFile, std::ios::binary | std::ios::trunc);
                out << "hello folder-backed asset\n";
            }
            const std::string ts = "2026-12-10T10:00:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, workspace_path, "
                "favorite, created_at, updated_at) VALUES ('" +
                    fileAssetId + "', '1', '1', 'clip.txt', 'text/plain', '" + projId +
                    "', 'Imported/clip.txt', 0, '" + ts + "', '" + ts + "')");

            // Rename folder-backed asset using its 12-char short ID -> file must move on disk.
            const Reply renamed = okValue(
                callGenericOrLegacy(client, work, "assets.updateMetadata",
                                    {{"id", fileAssetId.substr(0, 12)}, {"name", "hero-clip"}})
                    .wait(),
                "W3P2-10 rename folder-backed asset via short ID");
            const Json renamedRow = Json::parse(text(renamed.payload));
            require(renamedRow.at("id") == fileAssetId, "W3P2-10 rename resolved full asset ID");
            require(!fs::exists(origFile), "W3P2-10 old file path moved away");
            const fs::path renamedFile = projFolder / "Imported" / "hero-clip.txt";
            require(fs::exists(renamedFile), "W3P2-10 renamed file exists on disk");
            const auto qWs1 = okValue(
                client->sqlQuery({"SELECT workspace_path FROM nodetool_assets WHERE id = ?",
                                  Json::array({fileAssetId}), {}, {}})
                    .wait(),
                "W3P2-10 workspace_path after rename");
            require(qWs1.rows[0][0] == "Imported/hero-clip.txt", "W3P2-10 DB workspace_path updated on rename");

            // Move folder-backed asset into `dir:<projId>:Takes` -> file moves into Takes/.
            okValue(callGenericOrLegacy(client, work, "assets.updateMetadata",
                                        {{"id", fileAssetId.substr(0, 12)}, {"parentId", dirId}})
                        .wait(),
                    "W3P2-10 move folder-backed asset into dir:...");
            require(!fs::exists(renamedFile), "W3P2-10 file moved out of Imported/");
            require(fs::exists(projFolder / "Takes" / "hero-clip.txt"), "W3P2-10 file exists in Takes/");

            // Rename directory `dir:<projId>:Takes` -> `Finals` moves directory and updates asset workspace_path.
            const Reply dirRenamed = okValue(
                callGenericOrLegacy(client, work, "assets.updateMetadata", {{"id", dirId}, {"name", "Finals"}}).wait(),
                "W3P2-10 rename dir:... directory");
            require(dirRenamed.result.at("id") == "dir:" + projId + ":Finals", "W3P2-10 directory ID updated");
            require(!fs::exists(projFolder / "Takes") && fs::exists(projFolder / "Finals" / "hero-clip.txt"),
                    "W3P2-10 directory and child file moved on disk");
            const auto qWs2 = okValue(
                client->sqlQuery({"SELECT workspace_path FROM nodetool_assets WHERE id = ?",
                                  Json::array({fileAssetId}), {}, {}})
                    .wait(),
                "W3P2-10 workspace_path after dir rename");
            require(qWs2.rows[0][0] == "Finals/hero-clip.txt", "W3P2-10 child asset workspace_path updated");

            // Delete folder-backed asset by short ID -> removes both DB row and file on disk.
            okValue(callGenericOrLegacy(client, work, "assets.delete", {{"id", fileAssetId.substr(0, 12)}}).wait(),
                    "W3P2-10 delete folder-backed asset by short ID");
            require(!fs::exists(projFolder / "Finals" / "hero-clip.txt"), "W3P2-10 asset file deleted from disk");
            const auto qGone = okValue(
                client->sqlQuery({"SELECT COUNT(*) FROM nodetool_assets WHERE id = ?",
                                  Json::array({fileAssetId}), {}, {}})
                    .wait(),
                "W3P2-10 asset row deleted");
            require(qGone.rows[0][0].get<std::int64_t>() == 0, "W3P2-10 asset DB row gone");

            // Delete directory `dir:<projId>:Finals` -> removes directory from disk.
            okValue(callGenericOrLegacy(client, work, "assets.delete", {{"id", "dir:" + projId + ":Finals"}}).wait(),
                    "W3P2-10 delete dir:... directory");
            require(!fs::exists(projFolder / "Finals"), "W3P2-10 directory removed from disk");
        }

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }

    // FakeDaemon check for W3P2-10, W3P3-5, and W3P3-8: generic-only daemon without `assets.manage.v1`
    // refuses `dir:...`, folder-backed rename/delete, and folder-row delete with `Errc::Unsupported`
    // without querying direct children (`rows.list`) or sending partial `rows.write`, while plain DB-only
    // non-folder asset delete succeeds via `rows.write` and 12-char short-ID lookup sends non-empty `rows.get` args.
    {
        const fs::path dir = freshDir("client-w3-pass3-fake");
        const fs::path db = dir / "nodetool.sqlite3";
        const std::string assetId = hex32();
        const std::string folderId = hex32();
        const std::string dbOnlyId = hex32();
        FakeDaemon daemon(db, {[assetId, folderId, dbOnlyId](FakeSession& session) {
            session.welcome([](wire::Welcome& w) {
                w.capabilities = {"store.generic.v1", "rows.replace_refs.v1"};
            });
            // 1. Folder-backed asset rename lookup -> refused without rows.write.
            const wire::Request r1 = session.request();
            require(r1.method == "rows.get" && r1.params.at("kind") == "asset" && r1.params.at("id") == assetId,
                    "W3P2-10 fake daemon asset rows.get");
            const Json assetRow = {{"id", assetId},
                                   {"project_id", "p1"},
                                   {"name", "clip.txt"},
                                   {"content_type", "text/plain"},
                                   {"workspace_path", "Imported/clip.txt"},
                                   {"updated_at", "2026-12-10T10:00:00.000Z"}};
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                  wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                                                  FakeSession::payloadOf(assetRow.dump())));

            // 2. W3P3-8: Folder-backed asset delete via 12-char short ID -> exact rows.get (W3P3-5 check) ->
            //    prefix rows.list -> returns folder-backed row -> refused immediately with Unsupported.
            const wire::Request r2 = session.request();
            require(r2.method == "rows.get" && r2.params.at("kind") == "asset" &&
                        r2.params.at("id") == assetId.substr(0, 12),
                    "W3P3-5 exact rows.get sends non-empty kind and 12-char id");
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                  wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                                                  FakeSession::payloadOf("null")));
            const wire::Request r3 = session.request();
            require(r3.method == "rows.list" && r3.params.at("kind") == "asset", "W3P3-5 prefix rows.list");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response, wire::toJson(wire::Response{r3.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(Json{{"rows", Json::array({assetRow})}}.dump())));

            // 3. W3P3-8: Folder-row delete without assets.manage.v1 -> refused immediately without rows.list or rows.write.
            const wire::Request r4 = session.request();
            require(r4.method == "rows.get" && r4.params.at("kind") == "asset" && r4.params.at("id") == folderId,
                    "W3P3-8 folder rows.get");
            const Json folderRow = {{"id", folderId},
                                    {"project_id", "p1"},
                                    {"name", "Subfolder"},
                                    {"content_type", "folder"},
                                    {"workspace_path", nullptr},
                                    {"updated_at", "2026-12-10T10:00:00.000Z"}};
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                  wire::toJson(wire::Response{r4.id, Json::object(), std::nullopt}),
                                                  FakeSession::payloadOf(folderRow.dump())));

            // 4. Plain DB-only non-folder asset delete -> succeeds via single-row generic rows.write.
            const wire::Request r5 = session.request();
            require(r5.method == "rows.get" && r5.params.at("kind") == "asset" && r5.params.at("id") == dbOnlyId,
                    "W3P3-8 db-only asset rows.get");
            const Json dbOnlyRow = {{"id", dbOnlyId},
                                    {"project_id", "p1"},
                                    {"name", "note.png"},
                                    {"content_type", "image/png"},
                                    {"workspace_path", nullptr},
                                    {"updated_at", "2026-12-10T10:00:00.000Z"}};
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                  wire::toJson(wire::Response{r5.id, Json::object(), std::nullopt}),
                                                  FakeSession::payloadOf(dbOnlyRow.dump())));
            const wire::Request r6 = session.request();
            require(r6.method == "rows.write", "W3P3-8 db-only non-folder delete uses rows.write");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r6.id, {{"replayed", false}}, std::nullopt}),
                FakeSession::payloadOf(R"({"results":[null]})")));

            session.waitClosed();
        }});
        ConnectOptions o = options(db);
        o.startOnDemand = false;
        auto client = okValue(Client::connect(o), "W3P2-10 connect fake daemon");
        const auto dirUpd =
            callGenericOrLegacy(client, client->workLane(), "assets.updateMetadata", {{"id", "dir:p1:Shots"}, {"name", "X"}})
                .wait();
        require(!dirUpd && dirUpd.error().code == Errc::Unsupported, "W3P2-10 dir:... update unsupported without assets.manage.v1");
        const auto dirDel =
            callGenericOrLegacy(client, client->workLane(), "assets.delete", {{"id", "dir:p1:Shots"}}).wait();
        require(!dirDel && dirDel.error().code == Errc::Unsupported, "W3P2-10 dir:... delete unsupported without assets.manage.v1");
        const auto fileRen =
            callGenericOrLegacy(client, client->workLane(), "assets.updateMetadata", {{"id", assetId}, {"name", "renamed"}})
                .wait();
        require(!fileRen && fileRen.error().code == Errc::Unsupported,
                "W3P2-10 folder-backed rename refuses without assets.manage.v1 instead of DB-only rename");
        const auto fileDel =
            callGenericOrLegacy(client, client->workLane(), "assets.delete", {{"id", assetId.substr(0, 12)}}).wait();
        require(!fileDel && fileDel.error().code == Errc::Unsupported,
                "W3P3-8 folder-backed asset delete refuses immediately without assets.manage.v1");
        const auto folderDel =
            callGenericOrLegacy(client, client->workLane(), "assets.delete", {{"id", folderId}}).wait();
        require(!folderDel && folderDel.error().code == Errc::Unsupported,
                "W3P3-8 folder-row delete refuses immediately without assets.manage.v1 (no partial child query)");
        const Reply dbOnlyDel =
            okValue(callGenericOrLegacy(client, client->workLane(), "assets.delete", {{"id", dbOnlyId}}).wait(),
                    "W3P3-8 plain db-only non-folder asset delete succeeds via rows.write");
        require(dbOnlyDel.result.at("deleted") == true, "W3P3-8 db-only delete returned deleted=true");
        close(client);
        const FakeOutcome out = daemon.finish();
        require(out.failure.empty(), "W3P2-10/W3P3-8 fake daemon failed: " + out.failure);
        const std::vector<std::string> expectedSeen = {"rows.get", "rows.get", "rows.list", "rows.get", "rows.get", "rows.write"};
        require(out.seen.size() == 1 && out.seen[0] == expectedSeen,
                "W3P2-10/W3P3-8 exact RPC sequence (no child rows.list or partial rows.write on unsupported deletes)");
        fs::remove_all(dir);
    }
}

void wave4Pass2Fixes() {
    // 1. T13-1 (A): Incompatible v1 daemon -> client opens retirement connection, sends `retire`
    //    before `hello`, waits for EOF, then spawns & connects to real v2 (`0.2.2`) daemon.
    {
        const Fixture f = makeFixture("client-t13-1-incompat-upgrade");
        std::atomic<bool> sawRetire{false};
        FakeDaemon fake(
            f.database,
            {
                [](FakeSession& session) {
                    const wire::Frame first = need(session.read(), "T13-1(A) hello");
                    require(first.type == wire::FrameType::Hello, "T13-1(A) expects hello first");
                    const wire::Goodbye bye{std::nullopt,
                                            wire::WireError::make(wire::ErrorCode::Incompatible,
                                                                  "wire version 1 only",
                                                                  {{"daemonVersion", "0.1.0"}})};
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                    session.close();
                },
                [&sawRetire](FakeSession& session) {
                    const wire::Frame frame = need(session.read(), "T13-1(A) retire");
                    require(frame.type == wire::FrameType::Retire, "T13-1(A) expects retire on 2nd connection");
                    const wire::Retire r = okValue(wire::parseRetire(frame.header), "T13-1(A) parse retire");
                    require(r.reason == "upgrade" && r.successorVersion == "0.2.2",
                            "T13-1(A) retire carries upgrade + 0.2.2");
                    sawRetire.store(true);
                    // Close retiring connection LAST (listener already removed by FakeDaemon).
                    session.close();
                },
            },
            /*releaseListenerOnLastAccept=*/true);

        ConnectOptions o = options(f.database);
        o.startOnDemand = true;
        o.daemonVersion = "0.2.2";
        auto client = okValue(Client::connect(o), "T13-1(A) upgraded to real v2 daemon");
        const FakeOutcome fakeOut = fake.finish();
        require(fakeOut.failure.empty(), "T13-1(A) fake daemon failed: " + fakeOut.failure);
        require(sawRetire.load(), "T13-1(A) client sent retire frame");
        require(client->welcome().protocol == wire::kWireVersion, "T13-1(A) connected on wire v2");
        require(client->welcome().daemon.version == "0.2.2", "T13-1(A) connected to 0.2.2 daemon");
        require(client->stats().launches == 1, "T13-1(A) launched new daemon once");
        close(client);
        finish(f);
    }

    // 2. T13-1 (B): Older compatible daemon (`0.2.0` speaking v2) -> client sends `retire` on
    //    the welcomed session, waits for EOF, then spawns & connects to real v2 (`0.2.2`) daemon.
    {
        const Fixture f = makeFixture("client-t13-1-compat-upgrade");
        std::atomic<bool> sawRetire{false};
        FakeDaemon fake(
            f.database,
            {
                [&sawRetire](FakeSession& session) {
                    session.welcome([](wire::Welcome& w) { w.daemon.version = "0.2.0"; });
                    const wire::Frame frame = need(session.read(), "T13-1(B) retire on welcomed session");
                    require(frame.type == wire::FrameType::Retire, "T13-1(B) expects retire frame");
                    const wire::Retire r = okValue(wire::parseRetire(frame.header), "T13-1(B) parse retire");
                    require(r.reason == "upgrade" && r.successorVersion == "0.2.2",
                            "T13-1(B) retire carries upgrade + 0.2.2");
                    sawRetire.store(true);
                    session.close();
                },
            },
            /*releaseListenerOnLastAccept=*/true);

        ConnectOptions o = options(f.database);
        o.startOnDemand = true;
        auto client = okValue(Client::connect(o), "T13-1(B) retired older compatible daemon and launched v2");
        const FakeOutcome fakeOut = fake.finish();
        require(fakeOut.failure.empty(), "T13-1(B) fake daemon failed: " + fakeOut.failure);
        require(sawRetire.load(), "T13-1(B) client sent retire frame");
        require(client->welcome().daemon.version == "0.2.2", "T13-1(B) now on 0.2.2 daemon");
        require(client->stats().launches == 1, "T13-1(B) launched 0.2.2 daemon once");
        close(client);
        finish(f);
    }

    // 2b. TS-21: Older daemon refusing hello due to missing capability (`assets.unified.v1`) ->
    //     client sends `retire`, waits for EOF, and spawns upgraded real v2 (`0.2.2`) daemon.
    {
        const Fixture f = makeFixture("client-ts21-missing-cap-upgrade");
        std::atomic<bool> sawRetire{false};
        FakeDaemon fake(
            f.database,
            {
                [](FakeSession& session) {
                    const wire::Frame first = need(session.read(), "TS-21 hello");
                    require(first.type == wire::FrameType::Hello, "TS-21 expects hello first");
                    const wire::Goodbye bye{std::nullopt,
                                            wire::WireError::make(wire::ErrorCode::Unsupported,
                                                                  "this daemon lacks assets.unified.v1",
                                                                  {{"capability", "assets.unified.v1"}})};
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                    session.close();
                },
                [&sawRetire](FakeSession& session) {
                    const wire::Frame frame = need(session.read(), "TS-21 retire");
                    require(frame.type == wire::FrameType::Retire, "TS-21 expects retire on 2nd connection");
                    const wire::Retire r = okValue(wire::parseRetire(frame.header), "TS-21 parse retire");
                    require(r.reason == "upgrade" && r.successorVersion == "0.2.2",
                            "TS-21 retire carries upgrade + 0.2.2");
                    sawRetire.store(true);
                    session.close();
                },
            },
            /*releaseListenerOnLastAccept=*/true);

        ConnectOptions o = options(f.database);
        o.startOnDemand = true;
        o.want = {std::string(wire::capability::kAssetsUnified)};
        auto client = okValue(Client::connect(o), "TS-21 retired older daemon and upgraded for assets.unified.v1");
        const FakeOutcome fakeOut = fake.finish();
        require(fakeOut.failure.empty(), "TS-21 fake daemon failed: " + fakeOut.failure);
        require(sawRetire.load(), "TS-21 client sent retire frame");
        require(client->supports(wire::capability::kAssetsUnified), "TS-21 connected daemon supports assets.unified.v1");
        require(client->welcome().daemon.version == "0.2.2", "TS-21 upgraded to 0.2.2");
        close(client);
        finish(f);
    }

    // 3. T13-1 (C): Incompatible daemon handling (F17 / SOL-13):
    //    (C1) Unknown-version or newer incompatible daemon sends zero `retire` frames -> `Errc::Unsupported`.
    //    (C2) Known-older incompatible daemon that refuses `retire` with `Goodbye(Incompatible)` -> `Errc::Unsupported`.
    {
        for (const Json& data : {Json(nullptr), Json{{"daemonVersion", "0.9.0"}}}) {
            const fs::path dir = freshDir("client-t13-1-no-retire");
            const fs::path db = dir / "nodetool.sqlite3";
            FakeDaemon fake(db, {
                                    [data](FakeSession& session) {
                                        (void)need(session.read(), "T13-1(C1) hello");
                                        const wire::Goodbye bye{
                                            std::nullopt,
                                            wire::WireError::make(wire::ErrorCode::Incompatible, "requires wire v3",
                                                                  data)};
                                        session.sendBytes(
                                            FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                                        session.close();
                                    },
                                });
            ConnectOptions o = options(db);
            o.startOnDemand = true;
            o.daemonVersion = "0.2.1";
            const auto refused = Client::connect(o);
            require(!refused && refused.error().code == Errc::Unsupported,
                    "T13-1(C1) unknown/newer incompatible fails with Unsupported without retire");
            const FakeOutcome fakeOut = fake.finish();
            require(fakeOut.failure.empty(), "T13-1(C1) fake daemon failed: " + fakeOut.failure);
            fs::remove_all(dir);
        }

        const fs::path dir = freshDir("client-t13-1-reject");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon fake(db, {
                                [](FakeSession& session) {
                                    (void)need(session.read(), "T13-1(C2) hello");
                                    const wire::Goodbye bye{
                                        std::nullopt,
                                        wire::WireError::make(wire::ErrorCode::Incompatible, "requires wire v1",
                                                              {{"daemonVersion", "0.1.0"}})};
                                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                                    session.close();
                                },
                                [](FakeSession& session) {
                                    const wire::Frame frame = need(session.read(), "T13-1(C2) retire");
                                    require(frame.type == wire::FrameType::Retire, "T13-1(C2) expects retire");
                                    const wire::Goodbye reject{std::nullopt,
                                                               wire::WireError::make(wire::ErrorCode::Incompatible,
                                                                                     "successorVersion is not newer",
                                                                                     {{"daemonVersion", "0.9.0"}})};
                                    session.sendBytes(
                                        FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(reject)));
                                    session.close();
                                },
                            });
        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonVersion = "0.2.2";
        const auto refused = Client::connect(o);
        require(!refused && refused.error().code == Errc::Unsupported,
                "T13-1(C2) rejected retire fails with Unsupported");
        const FakeOutcome fakeOut = fake.finish();
        require(fakeOut.failure.empty(), "T13-1(C2) fake daemon failed: " + fakeOut.failure);
        fs::remove_all(dir);
    }

    // 4. T13-1 (D) + T13-2 (chat moduleCall): Live `0.2.2` daemon retirement + 2-attempt overlapping cap
    //    AND `Client::moduleCall()` chat generic ops (`threads.create/update/remove`, `messages.create`).
    {
        const Fixture f = makeFixture("client-t13-live-retire-and-chat");
        auto first = connect(f.database);
        const std::string firstInstance = first->welcome().daemon.instanceId;
        require(first->welcome().daemon.version == "0.2.2", "T13-1(D) initial live daemon is 0.2.2");

        // Second client claims daemonVersion "0.3.0": retires running 0.2.2 daemon, relaunches 0.2.2,
        // hits the 2-attempt cap, and falls back to using the compatible running daemon.
        ConnectOptions up = options(f.database);
        up.startOnDemand = true;
        up.daemonVersion = "0.3.0";
        auto upgraded = okValue(Client::connect(up), "T13-1(D) overlapping 2-attempt cap falls back to running daemon");
        require(upgraded->welcome().daemon.instanceId != firstInstance,
                "T13-1(D) running 0.2.2 daemon actually retired and relaunched with a new instanceId");
        require(upgraded->stats().launches >= 1 && upgraded->stats().launches <= 2,
                "T13-1(D) bounded retirement launches");

        // Exercise T13-2 `Client::moduleCall()` chat generic ops on the live v2 daemon.
        const ModuleCall modCall = upgraded->moduleCall();
        const Bytes createdThread =
            okValue(modCall("threads.create", R"({"title":"Chat Thread"})", Priority::Interactive).wait(),
                    "T13-2 threads.create via moduleCall");
        const Json threadRow = Json::parse(text(createdThread));
        const std::string threadId = threadRow.at("id").get<std::string>();
        require(threadRow.at("title") == "Chat Thread", "T13-2 thread title");

        const Bytes updatedThread = okValue(
            modCall("threads.update", Json{{"id", threadId}, {"title", "Renamed Thread"}}.dump(), Priority::Interactive)
                .wait(),
            "T13-2 threads.update via moduleCall");
        require(Json::parse(text(updatedThread)).at("title") == "Renamed Thread", "T13-2 thread renamed");

        const Bytes createdMsg = okValue(
            modCall("messages.create",
                    Json{{"thread_id", threadId}, {"role", "user"}, {"content", "Hello v2"}}.dump(),
                    Priority::Interactive)
                .wait(),
            "T13-2 messages.create via moduleCall");
        const Json msgRow = Json::parse(text(createdMsg));
        require(msgRow.at("type") == "message" && msgRow.at("thread_id") == threadId && msgRow.at("role") == "user",
                "T13-2 message created");

        // Also exercise `ensure_thread: true` for a brand-new thread id.
        const std::string ensuredThreadId = hex32();
        const Bytes ensuredMsg = okValue(
            modCall("messages.create",
                    Json{{"thread_id", ensuredThreadId},
                         {"ensure_thread", true},
                         {"role", "user"},
                         {"content", "First message"}}
                        .dump(),
                    Priority::Interactive)
                .wait(),
            "T13-2 messages.create ensure_thread via moduleCall");
        require(Json::parse(text(ensuredMsg)).at("thread_id") == ensuredThreadId, "T13-2 ensure_thread created thread");

        // Concurrent back-to-back `messages.create` calls on the same thread must still receive
        // strictly increasing `created_at` timestamps even when their `rows.list` lookups overlap.
        constexpr std::size_t kBurstCount = 20;
        std::vector<Op<Bytes>> burstOps;
        burstOps.reserve(kBurstCount);
        for (std::size_t i = 0; i < kBurstCount; ++i) {
            burstOps.push_back(modCall("messages.create",
                                       Json{{"thread_id", ensuredThreadId},
                                            {"role", (i % 2 == 0) ? "assistant" : "tool"},
                                            {"content", "burst-" + std::to_string(i)}}
                                           .dump(),
                                       Priority::Default));
        }
        std::string prevCreatedAt = Json::parse(text(ensuredMsg)).at("created_at").get<std::string>();
        for (std::size_t i = 0; i < kBurstCount; ++i) {
            const Bytes rowBytes = okValue(std::move(burstOps[i]).wait(),
                                           "T13-2 concurrent messages.create #" + std::to_string(i));
            const std::string createdAt = Json::parse(text(rowBytes)).at("created_at").get<std::string>();
            require(createdAt > prevCreatedAt,
                    "T13-2 concurrent messages.create timestamps must strictly advance: " + prevCreatedAt + " vs " +
                        createdAt);
            prevCreatedAt = createdAt;
        }
        const auto orderedMsgs = okValue(
            upgraded
                ->sqlQuery(
                    {"SELECT role, content FROM nodetool_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
                     Json::array({ensuredThreadId}),
                     {},
                     {}})
                .wait(),
            "T13-2 query ordered burst messages");
        require(orderedMsgs.rows.size() == kBurstCount + 1,
                "T13-2 expected all burst messages stored");
        require(orderedMsgs.rows[0][0].get<std::string>() == "user" &&
                    Json::parse(orderedMsgs.rows[0][1].get<std::string>()) == "First message",
                "T13-2 first message ordered first");
        for (std::size_t i = 0; i < kBurstCount; ++i) {
            const auto& row = orderedMsgs.rows[i + 1];
            require(row[0].get<std::string>() == ((i % 2 == 0) ? "assistant" : "tool") &&
                        Json::parse(row[1].get<std::string>()) == ("burst-" + std::to_string(i)),
                    "T13-2 concurrent burst message out of order at index " + std::to_string(i));
        }

        okValue(modCall("threads.remove", Json{{"id", threadId}}.dump(), Priority::Interactive).wait(),
                "T13-2 threads.remove via moduleCall");
        const auto leftThreads = okValue(
            upgraded->sqlQuery({"SELECT COUNT(*) FROM nodetool_threads WHERE id = ?", Json::array({threadId}), {}, {}})
                .wait(),
            "T13-2 verify thread deleted");
        require(leftThreads.rows[0][0].get<std::int64_t>() == 0, "T13-2 thread deleted");

        close(first);
        close(upgraded);
        finish(f);
    }

#if !defined(_WIN32)
    // 5. T13P2-1: `lost_race` winner is an incompatible older daemon (`0.1.0`) -> routed back
    //    through the section 6.5 retirement loop, retired via `retire`, and replaced by real v2 (`0.2.1`).
    {
        const Fixture f = makeFixture("client-t13p2-1-lost-race-retire");
        const fs::path workDir = f.database.parent_path();
        const fs::path marker = workDir / "lost-race-marker";
        const fs::path ready = workDir / "fake-winner-ready";
        const fs::path wrapper = workDir / "lost-race-wrapper.sh";
        const fs::path realDaemon = options(f.database).daemonPath;
        require(!realDaemon.empty(), "T13P2-1 real daemon path present");
        {
            std::ofstream sh(wrapper, std::ios::binary | std::ios::trunc);
            sh << "#!/bin/sh\n"
               << "if [ ! -f \"" << marker.string() << "\" ]; then\n"
               << "  touch \"" << marker.string() << "\"\n"
               << "  while [ ! -f \"" << ready.string() << "\" ]; do sleep 0.01; done\n"
               << "  fd=\"\"\n"
               << "  prev=\"\"\n"
               << "  for a in \"$@\"; do\n"
               << "    if [ \"$prev\" = \"--status\" ]; then fd=\"$a\"; break; fi\n"
               << "    prev=\"$a\"\n"
               << "  done\n"
               << "  printf '{\"result\":\"lost_race\",\"draining\":false,\"instanceId\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}\\n' >&\"$fd\"\n"
               << "  exit 0\n"
               << "fi\n"
               << "exec \"" << realDaemon.string() << "\" \"$@\"\n";
        }
        fs::permissions(wrapper, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec |
                                     fs::perms::others_read | fs::perms::others_exec);
        fs::create_directories(workDir / "modules");
        {
            std::ofstream(workDir / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
            std::ofstream(workDir / "modules" / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
            std::ofstream(workDir / "nodetool-migrate", std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
        }
        fs::permissions(workDir / "nodetool-migrate",
                        fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec |
                            fs::perms::others_read | fs::perms::others_exec);

        std::atomic<bool> sawRetire{false};
        std::atomic<bool> abortWatch{false};
        std::unique_ptr<FakeDaemon> winnerDaemon;
        std::thread spawnWinner([&] {
            const auto until = Clock::now() + std::chrono::seconds(15);
            while (!abortWatch.load() && !fs::exists(marker) && Clock::now() < until) {
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }
            if (abortWatch.load() || !fs::exists(marker)) return;
            winnerDaemon = std::make_unique<FakeDaemon>(
                f.database,
                std::vector<FakeDaemon::Script>{
                    [](FakeSession& session) {
                        const wire::Frame first = need(session.read(), "T13P2-1 hello");
                        require(first.type == wire::FrameType::Hello, "T13P2-1 hello first");
                        const wire::Goodbye bye{std::nullopt,
                                                wire::WireError::make(wire::ErrorCode::Incompatible,
                                                                      "wire v1 winner",
                                                                      {{"daemonVersion", "0.1.0"}})};
                        session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                        session.close();
                    },
                    [&sawRetire](FakeSession& session) {
                        const wire::Frame frame = need(session.read(), "T13P2-1 retire");
                        require(frame.type == wire::FrameType::Retire, "T13P2-1 retire frame on 2nd conn");
                        const wire::Retire r = okValue(wire::parseRetire(frame.header), "T13P2-1 parse retire");
                        require(r.reason == "upgrade" && r.successorVersion == "0.2.2", "T13P2-1 upgrade 0.2.2");
                        sawRetire.store(true);
                        session.close();
                    },
                },
                /*releaseListenerOnLastAccept=*/true);
            std::ofstream touch(ready);
        });

        ConnectOptions o = options(f.database);
        o.startOnDemand = true;
        o.daemonPath = wrapper;
        o.daemonVersion = "0.2.2";
        auto connected = Client::connect(o);
        abortWatch.store(true);
        spawnWinner.join();
        if (winnerDaemon) {
            const FakeOutcome fakeOut = winnerDaemon->finish();
            require(fakeOut.failure.empty(), "T13P2-1 fake winner failed: " + fakeOut.failure);
        }
        auto client = okValue(std::move(connected), "T13P2-1 retired lost_race winner and started v2");
        require(sawRetire.load(), "T13P2-1 sent retire to lost_race winner");
        require(client->welcome().protocol == wire::kWireVersion && client->welcome().daemon.version == "0.2.2",
                "T13P2-1 connected to v2 0.2.2 daemon after lost_race upgrade");
        close(client);
        finish(f);
    }
#endif

    // 6. T13P2-7 (A): If `sql.batch` fails during `projects.remove`, `projects.disposeFolder`
    //    must NEVER be called (no live project with a disposed folder).
    {
        const fs::path dir = freshDir("client-t13p2-7-db-fail-no-dispose");
        const fs::path db = dir / "nodetool.sqlite3";
        const std::string projId = hex32();
        FakeDaemon fake(db, {[projId](FakeSession& session) {
            session.welcome([](wire::Welcome& w) {
                w.capabilities = {"store.generic.v1", "sql.v1", "projects.create.v1"};
            });
            const wire::Request r1 = session.request();
            require(r1.method == "rows.get" && r1.params.at("kind") == "project", "T13P2-7(A) project rows.get");
            const Json projRow = {{"id", projId}, {"kind", "project"}, {"deleted_at", nullptr}};
            session.sendBytes(FakeSession::encode(wire::FrameType::Response,
                                                  wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                                                  FakeSession::payloadOf(projRow.dump())));
            const wire::Request r2 = session.request();
            require(r2.method == "sql.query", "T13P2-7(A) sqlite_master query");
            const Json tables = Json::array({Json::array({"projects"}), Json::array({"nodetool_workspaces"})});
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r2.id, {{"columns", Json::array({"name"})}}, std::nullopt}),
                FakeSession::payloadOf(tables.dump())));
            const wire::Request r3 = session.request();
            require(r3.method == "sql.batch", "T13P2-7(A) sql.batch runs BEFORE projects.disposeFolder");
            // Verify `nodetool_workspaces` was omitted from sql.batch so disposeFolder can read & delete it.
            const std::string batchDump = r3.params.dump();
            require(batchDump.find("nodetool_workspaces") == std::string::npos,
                    "T13P2-7(A) sql.batch leaves nodetool_workspaces intact for disposeFolder");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r3.id, nullptr,
                                            wire::WireError::make(wire::ErrorCode::Internal, "simulated db failure")})));
            session.waitClosed();
        }});
        ConnectOptions o = fakeOptions(db);
        auto client = okValue(Client::connect(o), "T13P2-7(A) connect fake");
        const auto removed = callGenericOrLegacy(client, client->workLane(), "projects.remove", {{"id", projId}}).wait();
        require(!removed && removed.error().code == Errc::Internal, "T13P2-7(A) propagates sql.batch failure");
        close(client);
        const FakeOutcome fakeOut = fake.finish();
        require(fakeOut.failure.empty(), "T13P2-7(A) fake daemon failed: " + fakeOut.failure);
        const std::vector<std::string> expected = {"rows.get", "sql.query", "sql.batch"};
        require(fakeOut.seen.size() == 1 && fakeOut.seen[0] == expected,
                "T13P2-7(A) projects.disposeFolder was NOT called after sql.batch failure");
        fs::remove_all(dir);
    }

    // 7. T13P2-7 (B): Real v2 daemon `projects.remove` commits DB cascade (including
    //    `timeline_sequence_versions`), then calls `projects.disposeFolder` which disposes the
    //    managed folder, deletes `nodetool_workspaces`, and clears `projects.workspace_id`.
    {
        const Fixture f = makeFixture("client-t13p2-7-real-dispose");
        auto client = connect(f.database);
        auto work = client->workLane();
        const Reply pMade = okValue(
            callGenericOrLegacy(client, work, "projects.create", {{"name", "T13P2-7 Managed"}}).wait(),
            "T13P2-7(B) projects.create");
        const Json pJson = Json::parse(text(pMade.payload));
        const std::string pId = pJson.at("id").get<std::string>();
        const fs::path pFolder = wire::pathFromUtf8(pJson.at("folder").at("path").get<std::string>());
        require(fs::exists(pFolder / ".nodetool" / "created.json"), "T13P2-7(B) managed folder exists");

        // Create a versioned timeline in the project via generic ops to verify `timeline_sequence_versions` cascade.
        const auto tl = okValue(
            createDocumentGenericOrLegacy(client, work, nodetool::documents::DocumentKind::Timeline, pId,
                                          bytes(R"({"name":"TL","document":{"fps":30,"tracks":[],"clips":[],"markers":[]}})"))
                .wait(),
            "T13P2-7(B) create timeline");
        const std::string tlId = tl.id;
        (void)okValue(
            createDocumentVersion(*client, nodetool::documents::DocumentKind::Timeline, tlId, "v1").wait(),
            "T13P2-7(B) create timeline version");
        const auto verBefore = okValue(
            client->sqlQuery({"SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = ?",
                              Json::array({tlId}), {}, {}})
                .wait(),
            "T13P2-7(B) timeline version exists before remove");
        require(verBefore.rows[0][0].get<std::int64_t>() >= 1, "T13P2-7(B) timeline version seeded");

        const Reply removed = okValue(
            callGenericOrLegacy(client, work, "projects.remove", {{"id", pId}}).wait(), "T13P2-7(B) projects.remove");
        const std::string action = removed.result.at("folder").at("action").get<std::string>();
        require(action == "trashed" || action == "moved_aside", "T13P2-7(B) disposed folder: " + action);
        require(!fs::exists(pFolder), "T13P2-7(B) folder gone from original path");

        const auto projCheck = okValue(
            client->sqlQuery({"SELECT deleted_at, workspace_id FROM projects WHERE id = ?", Json::array({pId}), {}, {}})
                .wait(),
            "T13P2-7(B) project tombstone + workspace_id check");
        require(projCheck.rows.size() == 1 && projCheck.rows[0][0].is_string() &&
                    !projCheck.rows[0][0].get<std::string>().empty() && projCheck.rows[0][1].is_null(),
                "T13P2-7(B) deleted_at set and workspace_id cleared to NULL");

        const auto wsLeft = okValue(
            client->sqlQuery({"SELECT COUNT(*) FROM nodetool_workspaces WHERE project_id = ?", Json::array({pId}), {}, {}})
                .wait(),
            "T13P2-7(B) nodetool_workspaces cleanup check");
        require(wsLeft.rows[0][0].get<std::int64_t>() == 0, "T13P2-7(B) nodetool_workspaces deleted by disposeFolder");

        const auto verLeft = okValue(
            client->sqlQuery(
                      {"SELECT COUNT(*) FROM timeline_sequence_versions WHERE timeline_id = ?", Json::array({tlId}), {}, {}})
                .wait(),
            "T13P2-7(B) timeline_sequence_versions cleanup check");
        require(verLeft.rows[0][0].get<std::int64_t>() == 0, "T13P2-7(B) timeline_sequence_versions deleted");

        close(client);
        finish(f);
    }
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

// FS-17, FS-18, FS-19, FS-20 regression tests.
void fs17To20ClientHardening() {
    // FS-17: destroying a Subscription whose watcher callback owns another Subscription
    // on the same Client must NOT self-deadlock Client::State::mutex.
    {
        const fs::path dir = freshDir("client-fs17-unwatch-deadlock");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon daemon(db, {[](FakeSession& s) {
            s.welcome();
            s.serveUntilClosed();
        }});
        auto client = okValue(Client::connect(fakeOptions(db)), "FS-17 connect");
        auto receiver = std::make_shared<QueueReceiver>();
        auto inner = std::make_shared<Subscription>(
            client->watch("asset", "inner", receiver, [](const wire::ChangeEvent&) {}));
        {
            Subscription outer = client->watch(
                "asset", "outer", receiver, [owned = std::move(inner)](const wire::ChangeEvent&) { (void)owned; });
            (void)outer;
            // Dropping `outer` calls unwatch(), which destroys the watcher callback owning
            // the last reference to `inner`, re-entering unwatch() on the same Client.
        }
        (void)okValue(client->call("daemon.status").wait(), "FS-17 client responsive after nested unwatch");
        close(client);
        const FakeOutcome out = daemon.finish();
        require(out.failure.empty(), "FS-17 fake daemon: " + out.failure);
        fs::remove_all(dir);
    }

    // FS-18: reconnecting after a slow handshake must NOT dispatch already-expired writes.
    {
        const fs::path dir = freshDir("client-fs18-expired-reconnect");
        const fs::path db = dir / "nodetool.sqlite3";
        std::atomic<bool> conn2Accepted{false};
        std::atomic<bool> allowConn2Welcome{false};
        FakeDaemon daemon(db, {
            [&](FakeSession& s) {
                s.welcome();
                // Wait for the watcher subscribe request so the client definitely has a filter
                // keeping wantsConnection() true, then drop connection 1 to trigger reconnect.
                (void)s.request();
                s.close();
            },
            [&](FakeSession& s) {
                conn2Accepted.store(true);
                // Hold handshake until the queued write's deadline has definitely elapsed.
                (void)waitFor([&] { return allowConn2Welcome.load(); }, milliseconds(5000));
                std::this_thread::sleep_for(milliseconds(250));
                s.welcome();
                s.serveUntilClosed();
            },
        });
        auto client = okValue(Client::connect(fakeOptions(db)), "FS-18 connect");
        auto receiver = std::make_shared<QueueReceiver>();
        Subscription keepAlive = client->watch("asset", "fs18", receiver, [](const wire::ChangeEvent&) {});
        require(waitFor([&] { return conn2Accepted.load(); }, milliseconds(5000)),
                "FS-18 client entered reconnect handshake on conn2");

        // Queue a write with a short 100ms timeout while discover()/handshake is blocked on conn2.
        CallOptions shortOpts;
        shortOpts.timeout = milliseconds(100);
        const std::string mutId = hex32();
        auto expiredWrite = client->call("rows.write", {{"mutationId", mutId}},
                                         bytes(Json{{"mutationId", mutId}, {"ops", Json::array()}}.dump()), shortOpts);
        allowConn2Welcome.store(true);

        const auto writeRes = std::move(expiredWrite).wait();
        require(!writeRes && writeRes.error().code == Errc::Timeout,
                "FS-18: expired write failed with Timeout: " + (writeRes ? std::string("ok") : describe(writeRes.error())));
        (void)okValue(client->call("daemon.status").wait(), "FS-18 subsequent request succeeds after reconnect");
        close(client);
        const FakeOutcome out = daemon.finish();
        require(out.failure.empty(), "FS-18 fake daemon: " + out.failure);
        require(out.seen.size() == 2, "FS-18 saw 2 connections");
        for (const std::string& method : out.seen[1]) {
            require(method != "rows.write", "FS-18: expired rows.write must NOT be dispatched on reconnect");
        }
        fs::remove_all(dir);
    }

    // FS-19: frame encoding failure must fail the Pending entry immediately without leaking
    // request credits or stalling the client.
    {
        const fs::path dir = freshDir("client-fs19-encode-credit-leak");
        const fs::path db = dir / "nodetool.sqlite3";
        FakeDaemon daemon(db, {[](FakeSession& s) {
            s.welcome([](wire::Welcome& w) { w.limits.maxRequests = 2; });
            s.serveUntilClosed();
        }});
        auto client = okValue(Client::connect(fakeOptions(db)), "FS-19 connect");

        const Json oversizedParams = {{"blob", std::string(wire::kMaxHeaderBytes + 4096U, 'a')}};
        for (int i = 0; i < 4; ++i) {
            const auto res = client->call("daemon.status", oversizedParams).wait();
            require(!res && res.error().code == Errc::Invalid,
                    "FS-19: oversized header rejected with Invalid on attempt " + std::to_string(i));
        }
        require(client->stats().openIds == 0,
                "FS-19: no request credits leaked after encoding failures");
        (void)okValue(client->call("daemon.status").wait(), "FS-19: normal request succeeds without stalling");
        close(client);
        const FakeOutcome out = daemon.finish();
        require(out.failure.empty(), "FS-19 fake daemon: " + out.failure);
        fs::remove_all(dir);
    }

    // FS-20: non-blocking Unix socket connect() times out cleanly on a stalled listener with
    // a full backlog instead of blocking indefinitely.
#if !defined(_WIN32)
    {
        const fs::path base = fs::path("/tmp") / ("nt-fs20-backlog-" + std::to_string(transport::selfPid()));
        fs::remove_all(base);
        const fs::path rt = base / "rt";
        const fs::path sockDir = rt / "nodetool-daemon";
        fs::create_directories(sockDir);
        fs::permissions(base, fs::perms::owner_all);
        fs::permissions(rt, fs::perms::owner_all);
        fs::permissions(sockDir, fs::perms::owner_all);

        transport::Endpoint ep;
        ep.socketDir = sockDir;
        ep.socket = sockDir / "stalled.sock";

        transport::Fd listener(::socket(AF_UNIX, SOCK_STREAM, 0));
        require(listener.valid(), "FS-20 listener socket");
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        const std::string sockStr = ep.socket.native();
        require(sockStr.size() < sizeof(addr.sun_path), "FS-20 socket path fits sun_path");
        std::memcpy(addr.sun_path, sockStr.data(), sockStr.size());
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): sockaddr idiom
        require(::bind(listener.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) == 0, "FS-20 bind");
        require(::listen(listener.get(), 1) == 0, "FS-20 listen(1)");

        // Saturate the accept queue without ever calling accept().
        std::vector<transport::Fd> fillers;
        bool saturated = false;
        for (int i = 0; i < 512; ++i) {
            transport::Fd c(::socket(AF_UNIX, SOCK_STREAM, 0));
            if (!c.valid()) break;
            (void)transport::setNonBlocking(c.get());
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): sockaddr idiom
            const int rc = ::connect(c.get(), reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
            if (rc != 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS)) {
                saturated = true;
                break;
            }
            if (rc == 0) fillers.push_back(std::move(c));
        }
        if (saturated) {
            const auto t0 = Clock::now();
            const auto res = transport::connectEndpoint(ep);
            const auto elapsed = std::chrono::duration_cast<milliseconds>(Clock::now() - t0);
            require(!res && res.error().code == Errc::Offline && res.error().retryable,
                    "FS-20: full backlog returns retryable Offline timeout: " +
                        (res ? std::string("connected") : describe(res.error())));
            require(elapsed < milliseconds(5000),
                    "FS-20: connectEndpoint returned within bounded timeout (" + std::to_string(elapsed.count()) + " ms)");
        }
        fillers.clear();
        listener.reset();
        fs::remove_all(base);
    }
#endif
}

void messageCreateGateHardening() {
    const Fixture f = makeFixture("client-message-create-gate");
    auto client = connect(f.database);
    auto raw = makeRawAdapter(*client);
    require(static_cast<bool>(raw.enqueueMessageCreate), "makeRawAdapter exposes enqueueMessageCreate");

    // 1. B1a: MessageCreateGate must not strand queued tasks on pre-release or post-release throws.
    {
        std::atomic<int> ranAfterPreThrow{0};
        raw.enqueueMessageCreate([](std::function<void()>) { throw std::runtime_error("pre-release boom"); });
        raw.enqueueMessageCreate([&](std::function<void()> release) {
            ranAfterPreThrow.fetch_add(1);
            release();
        });
        require(ranAfterPreThrow.load() == 1, "B1a: queued task ran after pre-release throw");

        // Hold gate asynchronously so two tasks queue up; then task #1 calls release() synchronously
        // while pumpLocked is pumping and throws afterward (post-release throw).
        std::function<void()> heldRelease;
        std::atomic<int> order{0};
        int seenAfterPostThrow = 0;
        raw.enqueueMessageCreate([&](std::function<void()> release) { heldRelease = std::move(release); });
        raw.enqueueMessageCreate([&](std::function<void()> release) {
            order.fetch_add(1);
            release();
            throw std::runtime_error("post-release boom");
        });
        raw.enqueueMessageCreate([&](std::function<void()> release) {
            seenAfterPostThrow = order.fetch_add(1) + 1;
            release();
        });
        require(static_cast<bool>(heldRelease), "B1a: gate held before release");
        heldRelease();
        require(seenAfterPostThrow == 2, "B1a: queued task ran after post-release throw");
    }

    // Helper fake adapter using the real Client::State::MessageCreateGate for deterministic B1/B2 races.
    struct FakeStoreState {
        std::mutex mutex;
        std::string threadId;
        std::string latestCreatedAt;
        int getCount = 0;
        int listCount = 0;
        int writeCount = 0;
        bool throwOnNextCall = false;
        bool holdNextList = false;
        bool holdNextWrite = false;
        std::optional<Completion<Reply>> heldList;
        std::optional<Completion<Reply>> heldWrite;
        std::string pendingWriteCreatedAt;
        Json pendingWriteValues;
    };

    auto makeFakeAdapter = [&](const std::shared_ptr<FakeStoreState>& store) {
        RawClientAdapter fake;
        fake.userId = "1";
        fake.instanceId = "fake-inst";
        fake.supports = [](std::string_view cap) { return cap == wire::capability::kStoreGeneric; };
        fake.enqueueMessageCreate = raw.enqueueMessageCreate;
        fake.messageCreatedAtFloor = raw.messageCreatedAtFloor;
        fake.call = [store](std::string method, Json, Bytes payload, CallOptions) -> Op<Reply> {
            std::unique_lock lock(store->mutex);
            if (store->throwOnNextCall) {
                store->throwOnNextCall = false;
                throw std::runtime_error("injected adapter.call failure");
            }
            if (method == "rows.get") {
                ++store->getCount;
                Completion<Reply> c;
                auto op = c.operation();
                Reply r;
                r.payload = bytes(Json{{"id", store->threadId}, {"project_id", "default"}}.dump());
                lock.unlock();
                c.complete(std::move(r));
                return op;
            }
            if (method == "rows.list") {
                ++store->listCount;
                Completion<Reply> c;
                auto op = c.operation();
                if (store->holdNextList) {
                    store->holdNextList = false;
                    store->heldList = c;
                    return op;
                }
                Json rows = Json::array();
                if (!store->latestCreatedAt.empty()) {
                    rows.push_back({{"created_at", store->latestCreatedAt}});
                }
                Reply r;
                r.payload = bytes(Json{{"rows", std::move(rows)}}.dump());
                lock.unlock();
                c.complete(std::move(r));
                return op;
            }
            if (method == "rows.write") {
                ++store->writeCount;
                const Json body = Json::parse(text(payload));
                const Json values = body.at("ops").back().at("values");
                const std::string createdAt = values.at("created_at").get<std::string>();
                Completion<Reply> c;
                auto op = c.operation();
                if (store->holdNextWrite) {
                    store->holdNextWrite = false;
                    store->heldWrite = c;
                    store->pendingWriteCreatedAt = createdAt;
                    store->pendingWriteValues = values;
                    return op;
                }
                store->latestCreatedAt = createdAt;
                Reply r;
                r.payload = bytes(Json{{"results", Json::array({values})}}.dump());
                lock.unlock();
                c.complete(std::move(r));
                return op;
            }
            Completion<Reply> c;
            auto op = c.operation();
            lock.unlock();
            c.complete(Error{Errc::Unsupported, "unexpected method " + method, {}});
            return op;
        };
        return fake;
    };

    // 2. B1b: Throw inside queued messages.create settles Op<Bytes> with Errc::Internal and never strands next item.
    {
        auto store = std::make_shared<FakeStoreState>();
        store->threadId = hex32();
        store->latestCreatedAt = "2026-12-12T10:00:00.000Z";
        store->throwOnNextCall = true;
        auto fake = makeFakeAdapter(store);

        auto firstOp = need(
            tryCallChatGeneric(fake, "messages.create",
                               Json{{"thread_id", store->threadId}, {"role", "user"}, {"content", "will-throw"}}.dump(),
                               Priority::Default),
            "B1b: first messages.create handled");
        auto secondOp = need(tryCallChatGeneric(fake, "messages.create",
                                                Json{{"thread_id", store->threadId},
                                                     {"role", "assistant"},
                                                     {"content", "after-throw"}}
                                                    .dump(),
                                                Priority::Default),
                             "B1b: second messages.create handled");

        const auto firstRes = std::move(firstOp).wait();
        require(!firstRes && firstRes.error().code == Errc::Internal,
                "B1b: throwing task settles Op<Bytes> with Errc::Internal");
        const Bytes secondBytes = okValue(std::move(secondOp).wait(), "B1b: queued messages.create runs after throw");
        const std::string secondAt = Json::parse(text(secondBytes)).at("created_at").get<std::string>();
        require(secondAt > "2026-12-12T10:00:00.000Z", "B1b: second message received strictly greater created_at");
    }

    // 3. B2a + B2b: Cancelling an in-flight rows.write MUST NOT release the gate until rows.write settles;
    // cancelling a queued messages.create before dispatch MUST NOT dispatch any RPC and MUST NOT strand later calls.
    {
        auto store = std::make_shared<FakeStoreState>();
        store->threadId = hex32();
        store->latestCreatedAt = "2026-12-12T10:00:00.000Z";
        store->holdNextWrite = true;
        auto fake = makeFakeAdapter(store);

        auto op1Opt = tryCallChatGeneric(
            fake, "messages.create",
            Json{{"thread_id", store->threadId}, {"role", "assistant"}, {"content", "in-flight-write"}}.dump(),
            Priority::Default);
        require(op1Opt.has_value(), "B2: op1 handled");
        {
            std::lock_guard lock(store->mutex);
            require(store->heldWrite.has_value() && store->writeCount == 1, "B2: op1 reached in-flight rows.write");
        }

        // Queue op2 (will be cancelled before dispatch) and op3 (surviving).
        auto op2Opt = tryCallChatGeneric(
            fake, "messages.create",
            Json{{"thread_id", store->threadId}, {"role", "user"}, {"content", "cancelled-while-queued"}}.dump(),
            Priority::Default);
        auto op3Opt = tryCallChatGeneric(
            fake, "messages.create",
            Json{{"thread_id", store->threadId}, {"role", "tool"}, {"content", "after-in-flight-cancel"}}.dump(),
            Priority::Default);
        require(op2Opt.has_value() && op3Opt.has_value(), "B2: op2 and op3 queued");

        // Cancel op2 while queued (before dispatch) by dropping its Op, and cancel op1 WHILE rows.write is in-flight!
        op2Opt.reset();
        op1Opt.reset();

        // Gate MUST still be held: op3 must NOT have started rows.get/rows.list yet!
        {
            std::lock_guard lock(store->mutex);
            require(store->getCount == 1 && store->listCount == 1 && store->writeCount == 1,
                    "B2b: cancelling op1 during in-flight rows.write must not release gate early");
        }

        // Now settle op1's rows.write (daemon committed op1!).
        std::string committedFirstAt;
        {
            std::optional<Completion<Reply>> writeComp;
            Json committedValues;
            {
                std::lock_guard lock(store->mutex);
                committedFirstAt = store->pendingWriteCreatedAt;
                store->latestCreatedAt = committedFirstAt;
                committedValues = store->pendingWriteValues;
                writeComp = std::move(store->heldWrite);
                store->heldWrite.reset();
            }
            Reply r;
            r.payload = bytes(Json{{"results", Json::array({committedValues})}}.dump());
            need(std::move(writeComp), "B2: heldWrite completion").complete(std::move(r));
        }

        // Only now should op3 have dispatched (op2 was skipped without dispatching) and observed committedFirstAt.
        const Bytes op3Bytes =
            okValue(need(std::move(op3Opt), "B2: op3 optional").wait(), "B2: op3 completes after op1 write settles");
        const std::string op3At = Json::parse(text(op3Bytes)).at("created_at").get<std::string>();
        require(op3At > committedFirstAt,
                "B2b: op3 timestamp strictly greater than cancelled-but-committed op1: " + committedFirstAt + " vs " +
                    op3At);
        {
            std::lock_guard lock(store->mutex);
            require(store->getCount == 2 && store->listCount == 2 && store->writeCount == 2,
                    "B2a: cancelled queued op2 dispatched zero RPCs (only op1 and op3 ran)");
        }
    }

    // 4. B2c: Cancelling during rows.list (before rows.write is dispatched) releases gate immediately
    // without dispatching rows.write.
    {
        auto store = std::make_shared<FakeStoreState>();
        store->threadId = hex32();
        store->latestCreatedAt = "2026-12-12T10:00:00.000Z";
        store->holdNextList = true;
        auto fake = makeFakeAdapter(store);

        auto op1Opt = tryCallChatGeneric(
            fake, "messages.create",
            Json{{"thread_id", store->threadId}, {"role", "user"}, {"content", "cancel-during-list"}}.dump(),
            Priority::Default);
        auto op2Opt = tryCallChatGeneric(
            fake, "messages.create",
            Json{{"thread_id", store->threadId}, {"role", "assistant"}, {"content", "after-list-cancel"}}.dump(),
            Priority::Default);
        require(op1Opt.has_value() && op2Opt.has_value(), "B2c: ops created");
        {
            std::lock_guard lock(store->mutex);
            require(store->heldList.has_value() && store->writeCount == 0, "B2c: op1 paused in rows.list");
        }

        // Cancel op1 during rows.list -> must release gate immediately so op2 completes without waiting for heldList.
        op1Opt.reset();
        const Bytes op2Bytes = okValue(need(std::move(op2Opt), "B2c: op2 optional").wait(),
                                       "B2c: op2 runs immediately after op1 list cancel");
        const std::string op2At = Json::parse(text(op2Bytes)).at("created_at").get<std::string>();
        require(op2At > "2026-12-12T10:00:00.000Z", "B2c: op2 timestamp advanced");
        {
            std::lock_guard lock(store->mutex);
            require(store->writeCount == 1, "B2c: cancelled op1 never dispatched rows.write");
        }
    }

    // 4b. B2d: Client-side rows.write timeout while the daemon still commits late must still keep
    // the next queued messages.create strictly greater than the timed-out write's created_at.
    {
        auto store = std::make_shared<FakeStoreState>();
        store->threadId = hex32();
        store->latestCreatedAt = "2026-12-12T10:00:00.000Z";
        store->holdNextWrite = true;
        auto fake = makeFakeAdapter(store);

        auto op1 = need(
            tryCallChatGeneric(fake, "messages.create",
                               Json{{"thread_id", store->threadId}, {"role", "assistant"}, {"content", "timed-out"}}
                                   .dump(),
                               Priority::Default),
            "B2d: op1 created");
        auto op2 = need(
            tryCallChatGeneric(fake, "messages.create",
                               Json{{"thread_id", store->threadId}, {"role", "tool"}, {"content", "after-timeout"}}
                                   .dump(),
                               Priority::Default),
            "B2d: op2 created");

        std::string timedOutCreatedAt;
        std::optional<Completion<Reply>> writeComp;
        {
            std::lock_guard lock(store->mutex);
            require(store->heldWrite.has_value(), "B2d: op1 paused in rows.write");
            timedOutCreatedAt = store->pendingWriteCreatedAt;
            writeComp = std::move(store->heldWrite);
            store->heldWrite.reset();
            // Intentionally leave store->latestCreatedAt stale to simulate op1 still committing on the daemon.
        }
        need(std::move(writeComp), "B2d: heldWrite completion")
            .complete(Error{Errc::Timeout, "the daemon did not answer in time", {}});

        const auto op1Res = std::move(op1).wait();
        require(!op1Res && op1Res.error().code == Errc::Timeout, "B2d: op1 returned Timeout");
        const Bytes op2Bytes = okValue(std::move(op2).wait(), "B2d: op2 completes after op1 timeout");
        const std::string op2At = Json::parse(text(op2Bytes)).at("created_at").get<std::string>();
        require(op2At > timedOutCreatedAt,
                "B2d: op2 timestamp strictly greater than timed-out op1 despite stale rows.list: " +
                    timedOutCreatedAt + " vs " + op2At);
    }

    // 5. End-to-end real daemon check: cancelling mixed queued/in-flight messages.create calls leaves
    // subsequent calls unstranded with strictly increasing persisted created_at timestamps.
    {
        auto modCall = client->moduleCall();
        const Bytes createdThread =
            okValue(modCall("threads.create", R"({"title":"Cancel Gate Thread"})", Priority::Interactive).wait(),
                    "E2E threads.create");
        const std::string threadId = Json::parse(text(createdThread)).at("id").get<std::string>();

        constexpr std::size_t kTotal = 12;
        std::vector<std::optional<Op<Bytes>>> ops;
        ops.reserve(kTotal);
        for (std::size_t i = 0; i < kTotal; ++i) {
            ops.push_back(modCall("messages.create",
                                  Json{{"thread_id", threadId},
                                       {"role", (i % 2 == 0) ? "assistant" : "tool"},
                                       {"content", "msg-" + std::to_string(i)}}
                                      .dump(),
                                  Priority::Default));
        }
        // Cancel an early in-flight/queued call and several queued calls mid-burst.
        ops[0].reset();
        ops[3].reset();
        ops[6].reset();
        ops[9].reset();

        std::string prevAt;
        std::size_t survived = 0;
        for (std::size_t i = 0; i < kTotal; ++i) {
            if (!ops[i].has_value()) continue;
            auto survivingOp = std::move(ops[i]);
            const Bytes rowBytes = okValue(need(std::move(survivingOp), "E2E surviving op").wait(),
                                           "E2E surviving messages.create #" + std::to_string(i));
            const std::string createdAt = Json::parse(text(rowBytes)).at("created_at").get<std::string>();
            if (!prevAt.empty()) {
                require(createdAt > prevAt,
                        "E2E surviving messages.create timestamps strictly advance: " + prevAt + " vs " + createdAt);
            }
            prevAt = createdAt;
            ++survived;
        }
        require(survived == kTotal - 4, "E2E all non-cancelled messages completed");

        const auto stored = okValue(
            client
                ->sqlQuery({"SELECT created_at FROM nodetool_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
                            Json::array({threadId}),
                            {},
                            {}})
                .wait(),
            "E2E query persisted messages");
        require(stored.rows.size() >= survived, "E2E at least all surviving messages persisted");
        for (std::size_t i = 1; i < stored.rows.size(); ++i) {
            const std::string prev = stored.rows[i - 1][0].get<std::string>();
            const std::string curr = stored.rows[i][0].get<std::string>();
            require(curr > prev, "E2E all persisted rows have strictly increasing created_at: " + prev + " vs " + curr);
        }
    }

    close(client);
    finish(f);
}

// Regression suite for ASTRA-NAT-RT-2, RT-4, RT-5, RT-6, RT-9, RT-11.
void astraNatRtClientRegressions() {
    using namespace nodetool::documents;
    namespace rows = nodetool::rows;

    // ---- RT-2, RT-4, RT-5, RT-9, RT-11 against the real daemon ----
    {
        const Fixture f = makeFixture("astra-nat-rt-client");
        const std::string projId = f.users.at("1").at("projectId").get<std::string>();
        const fs::path projFolder = wire::pathFromUtf8(f.users.at("1").at("folder").get<std::string>());

        auto client = connect(f.database);
        DocumentGrants docGrants;
        docGrants.ownerId = "1";
        docGrants.readDocuments = {DocumentKind::Workflow, DocumentKind::ImageDocument};
        docGrants.writeDocuments = {DocumentKind::Workflow, DocumentKind::ImageDocument};
        auto docs = openDocuments(client, docGrants);

        rows::RowGrants rowGrants;
        rowGrants.ownerId = "1";
        rowGrants.readRows = {rows::Kind::Project, rows::Kind::ImageDocument};
        auto rowFacade = openRows(client, rowGrants);

        // ---- ASTRA-NAT-RT-2: Live workflow edit followed immediately by metadata-only generic save ----
        {
            const std::string wfId = hex32();
            const std::string initAt = "2026-12-27T10:00:00.000Z";
            const fs::path wfPath = projFolder / "Workflows" / "Rt2Flow.workflow.json";
            fs::create_directories(wfPath.parent_path());
            const std::string wfA =
                R"({"format":"nodetool.workflow","version":1,"id":")" + wfId +
                R"(","description":"A","tags":[],"run_mode":"workflow","settings":{},"graph":{"nodes":[],"edges":[]}})" +
                "\n";
            { std::ofstream(wfPath, std::ios::binary | std::ios::trunc) << wfA; }
            sql(f.database,
                "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, "
                "project_id, file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                    wfId + "', '1', 'Rt2Flow', 'A', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" + projId +
                    "', 'Workflows/Rt2Flow.workflow.json', '" + wire::sha256Hex(wfA) + "', 1, 0, '" + initAt + "', '" +
                    initAt + "')");

            // Commit a live graph edit (rev 0 -> 1, file_hash = NULL, disk still has graph A).
            const Json contracts = {
                {"nodetool.constant.String",
                 {{"properties", Json::array({{{"name", "value"}, {"type", {{"type", "str"}}}, {"default", ""}}})},
                  {"outputs", Json::array({{{"name", "output"}, {"type", {{"type", "str"}}}}})},
                  {"inline_fields", Json::array({"value"})},
                  {"input_fields", Json::array()},
                  {"supports_dynamic_inputs", false},
                  {"supports_dynamic_outputs", false}}},
            };
            const Reply opReply = okValue(
                client
                    ->call("documents.applyOp",
                           {{"kind", "workflow"},
                            {"id", wfId},
                            {"op",
                             {{"op", "addNode"},
                              {"node",
                               {{"type", "nodetool.constant.String"},
                                {"ui_properties", {{"position", {{"x", 1}, {"y", 2}}}}},
                                {"data", {{"value", "live-edit-B"}}}}}}},
                            {"expectedRevision", 0},
                            {"mutationId", hex32()},
                            {"nodeTypeContracts", contracts}})
                    .wait(),
                "RT-2 live addNode");
            const Json opBody = Json::parse(text(opReply.payload));
            const std::string rev1UpdatedAt = opBody.at("updatedAt").get<std::string>();

            // Immediately submit a metadata-only generic save BEFORE background flush runs.
            SaveRequest metaSave{DocumentKind::Workflow,
                                 wfId,
                                 hex32(),
                                 Revision{rev1UpdatedAt, 1},
                                 bytes(R"({"name":"Rt2Flow Renamed"})"),
                                 {},
                                 {}};
            const auto metaRes = docs->save(std::move(metaSave)).wait();
            require(!metaRes && metaRes.error().code == Errc::Conflict && metaRes.error().retryable,
                    "ASTRA-NAT-RT-2: generic save on dirty live workflow returns retryable Conflict");
            const std::string graphAfterConflict =
                sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfId + "'");
            require(graphAfterConflict.find("live-edit-B") != std::string::npos,
                    "ASTRA-NAT-RT-2: committed live graph edit was NOT reverted by stale disk file");

            // Once background flush finishes (sets file_hash and writes B), retrying metadata-only save succeeds.
            require(waitFor([&] {
                        return !sqlText(f.database, "SELECT COALESCE(file_hash, '') FROM nodetool_workflows WHERE id = '" +
                                                        wfId + "'")
                                    .empty();
                    }, milliseconds(5000)),
                    "RT-2 background flush completed");
            SaveRequest retrySave{DocumentKind::Workflow,
                                  wfId,
                                  hex32(),
                                  Revision{rev1UpdatedAt, 1},
                                  bytes(R"({"name":"Rt2Flow Renamed"})"),
                                  {},
                                  {}};
            (void)okValue(docs->save(std::move(retrySave)).wait(), "RT-2 retried metadata save after flush");
            const std::string graphAfterRetry =
                sqlText(f.database, "SELECT graph FROM nodetool_workflows WHERE id = '" + wfId + "'");
            require(graphAfterRetry.find("live-edit-B") != std::string::npos,
                    "ASTRA-NAT-RT-2: retried save preserved live graph edit");
        }

        // ---- ASTRA-NAT-RT-4: Moving workflow with missing file_hash must not delete externally modified source ----
        {
            const std::string initAt = "2026-12-27T10:10:00.000Z";
            const fs::path folderB = f.dir / "rt4-project-b";
            fs::create_directories(folderB);
            const std::string wsB = hex32();
            const std::string projB = hex32();
            const std::string projNoFolder = hex32();
            sql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, created_at, updated_at) VALUES ('" +
                                wsB + "', '1', 'RT4 B', '" + wire::pathUtf8(folderB) + "', '" + initAt + "', '" + initAt +
                                "')");
            sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) VALUES ('" +
                                projB + "', '1', 'RT4 Folder B', 'standard', '" + wsB + "', '" + initAt + "', '" + initAt +
                                "')");
            sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) VALUES ('" +
                                projNoFolder + "', '1', 'RT4 Folderless', 'standard', NULL, '" + initAt + "', '" + initAt +
                                "')");

            const std::string wfMove = hex32();
            const fs::path srcPath = projFolder / "Workflows" / "Rt4Move.workflow.json";
            fs::create_directories(srcPath.parent_path());
            const std::string extSource = "external-unreconciled-workflow-content";
            { std::ofstream(srcPath, std::ios::binary | std::ios::trunc) << extSource; }
            sql(f.database,
                "INSERT INTO nodetool_workflows (id, user_id, name, description, tags, graph, settings, access, "
                "project_id, file_path, file_hash, schema_version, revision, created_at, updated_at) VALUES ('" +
                    wfMove + "', '1', 'Rt4Move', '', '[]', '{\"nodes\":[],\"edges\":[]}', '{}', 'private', '" + projId +
                    "', 'Workflows/Rt4Move.workflow.json', NULL, 1, 0, '" + initAt + "', '" + initAt + "')");

            // Move to folder-backed project B must refuse and leave source file untouched.
            const auto moveToB =
                docs->save(SaveRequest{DocumentKind::Workflow, wfMove, hex32(), Revision{initAt, 1},
                                       bytes(Json{{"project_id", projB}}.dump()), {}, {}})
                    .wait();
            require(!moveToB && moveToB.error().code == Errc::Conflict,
                    "ASTRA-NAT-RT-4: move to folder-backed project without file_hash baseline returns Conflict");
            require(fs::exists(srcPath) && readFile(srcPath) == extSource,
                    "ASTRA-NAT-RT-4: source file untouched after refused move to folder-backed project");

            // Move to folderless project must also refuse and leave source file untouched.
            const auto moveToNone =
                docs->save(SaveRequest{DocumentKind::Workflow, wfMove, hex32(), Revision{initAt, 1},
                                       bytes(Json{{"project_id", projNoFolder}}.dump()), {}, {}})
                    .wait();
            require(!moveToNone && moveToNone.error().code == Errc::Conflict,
                    "ASTRA-NAT-RT-4: move to folderless project without file_hash baseline returns Conflict");
            require(fs::exists(srcPath) && readFile(srcPath) == extSource,
                    "ASTRA-NAT-RT-4: source file untouched after refused move to folderless project");
        }

        // ---- ASTRA-NAT-RT-5: Markdown writes detect external file edits despite matching updated_at ----
        {
            const std::string mdId = hex32();
            const fs::path mdAbs = projFolder / "Imported" / "rt5-guard.md";
            fs::create_directories(mdAbs.parent_path());
            { std::ofstream(mdAbs, std::ios::binary | std::ios::trunc) << "# V1\n"; }
            const std::string initAt = "2026-12-27T10:20:00.000Z";
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, workspace_path, "
                "favorite, created_at, updated_at) VALUES ('" +
                    mdId + "', '1', '1', 'rt5-guard.md', 'text/markdown', '" + projId +
                    "', 'Imported/rt5-guard.md', 0, '" + initAt + "', '" + initAt + "')");

            const Reply wroteV2 = okValue(
                writeTextDocument(*client, TextWrite{mdId, "# V2\n", std::nullopt, initAt}).wait(),
                "RT-5 initial writeTextDocument");
            const std::string v2At = wroteV2.result.at("revision").at("updatedAt").get<std::string>();
            const std::string v2Hash = wroteV2.result.at("revision").at("contentHash").get<std::string>();
            require(v2Hash == wire::sha256Hex("# V2\n"), "ASTRA-NAT-RT-5: revision returns exact contentHash");

            // External app modifies Markdown file on disk while DB updated_at stays v2At.
            const std::string extMd = "# External Disk Edit\n";
            { std::ofstream(mdAbs, std::ios::binary | std::ios::trunc) << extMd; }

            // (a) Caller with expectedContentHash = v2Hash is rejected with Conflict.
            const auto conflictWithHash =
                writeTextDocument(*client, TextWrite{mdId, "# Overwrite A\n", std::nullopt, v2At, v2Hash}).wait();
            require(!conflictWithHash && conflictWithHash.error().code == Errc::Conflict,
                    "ASTRA-NAT-RT-5: write with stale expectedContentHash rejected");
            require(readFile(mdAbs) == extMd, "ASTRA-NAT-RT-5: external Markdown preserved (hash check)");

            // (b) Legacy caller passing only expectedUpdatedAt (no expectedContentHash) is ALSO rejected via metadata.
            const auto conflictNoHash =
                writeTextDocument(*client, TextWrite{mdId, "# Overwrite B\n", std::nullopt, v2At}).wait();
            require(!conflictNoHash && conflictNoHash.error().code == Errc::Conflict,
                    "ASTRA-NAT-RT-5: write without expectedContentHash rejected via recorded workspace metadata");
            require(readFile(mdAbs) == extMd, "ASTRA-NAT-RT-5: external Markdown preserved (metadata check)");

            // (c) Caller re-reads file and passes the observed hash -> succeeds!
            const Reply mergedWrite = okValue(
                writeTextDocument(*client,
                                  TextWrite{mdId, "# Reconciled V3\n", std::nullopt, v2At, wire::sha256Hex(extMd)})
                    .wait(),
                "RT-5 reconciled write");
            require(mergedWrite.result.at("revision").at("contentHash") == wire::sha256Hex("# Reconciled V3\n") &&
                        readFile(mdAbs) == "# Reconciled V3\n",
                    "ASTRA-NAT-RT-5: reconciled Markdown write succeeded");

            // ASTRA-R2-NAT-3: External edit BEFORE the first save of a legacy/imported Markdown asset
            // with no recorded content_hash or workspace metadata is detected when expectedContentHash is supplied.
            const std::string legacyMdId = hex32();
            const fs::path legacyMdAbs = projFolder / "Imported" / "r2-nat3-first-save.md";
            const std::string initialBytes = "# Legacy V1\n";
            { std::ofstream(legacyMdAbs, std::ios::binary | std::ios::trunc) << initialBytes; }
            sql(f.database,
                "INSERT INTO nodetool_assets (id, user_id, parent_id, name, content_type, project_id, workspace_path, "
                "favorite, created_at, updated_at) VALUES ('" +
                    legacyMdId + "', '1', '1', 'r2-nat3-first-save.md', 'text/markdown', '" + projId +
                    "', 'Imported/r2-nat3-first-save.md', 0, '" + initAt + "', '" + initAt + "')");
            const std::string observedHash = wire::sha256Hex(initialBytes);

            // External editor changes file on disk before any daemon write has recorded metadata.
            const std::string externalBeforeFirst = "# External Edit Before First Save\n";
            { std::ofstream(legacyMdAbs, std::ios::binary | std::ios::trunc) << externalBeforeFirst; }

            const auto firstSaveConflict =
                writeTextDocument(*client, TextWrite{legacyMdId, "# Stale First Save\n", std::nullopt, initAt, observedHash})
                    .wait();
            require(!firstSaveConflict && firstSaveConflict.error().code == Errc::Conflict,
                    "ASTRA-R2-NAT-3: first save with stale expectedContentHash detects external edit without metadata");
            require(readFile(legacyMdAbs) == externalBeforeFirst,
                    "ASTRA-R2-NAT-3: external edit before first save preserved on disk");

            // After reloading and passing the updated hash, the reconciled first save succeeds.
            const Reply firstSaveReconciled = okValue(
                writeTextDocument(*client,
                                  TextWrite{legacyMdId, "# Reconciled First Save\n", std::nullopt, initAt,
                                            wire::sha256Hex(externalBeforeFirst)})
                    .wait(),
                "ASTRA-R2-NAT-3 reconciled first save");
            require(firstSaveReconciled.result.at("revision").at("contentHash") ==
                            wire::sha256Hex("# Reconciled First Save\n") &&
                        readFile(legacyMdAbs) == "# Reconciled First Save\n",
                    "ASTRA-R2-NAT-3: reconciled first save updated disk and returned new contentHash");
        }

        // ---- ASTRA-NAT-RT-9: Project listing paginates deterministically beyond 100 projects ----
        {
            std::set<std::string> insertedIds;
            for (int i = 0; i < 105; ++i) {
                const std::string pid = hex32();
                insertedIds.insert(pid);
                // Include tied updated_at timestamps (10 per second) to exercise (updated_at DESC, id DESC) ordering.
                const int sec = i / 10;
                char ts[32];
                std::snprintf(ts, sizeof(ts), "2026-12-20T10:00:%02d.000Z", sec);
                sql(f.database,
                    "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) VALUES ('" +
                        pid + "', '1', 'PageProj-" + std::to_string(i) + "', 'standard', NULL, '" + ts + "', '" + ts +
                        "')");
            }
            std::set<std::string> seenIds;
            std::string cursor;
            int pages = 0;
            do {
                rows::ListOptions opts;
                opts.cursor = cursor;
                const rows::RowPage page = okValue(rowFacade->listPage(rows::Kind::Project, opts).wait(), "RT-9 project listPage");
                const Json items = Json::parse(text(page.body));
                require(items.is_array(), "ASTRA-NAT-RT-9: project page body stays a JSON array");
                ++pages;
                if (pages == 1) {
                    require(items.size() == 100 && page.hasMore && !page.nextCursor.empty(),
                            "ASTRA-NAT-RT-9: first page returns 100 projects with hasMore and nextCursor");
                }
                for (const auto& p : items) {
                    const std::string id = p.at("id").get<std::string>();
                    require(seenIds.insert(id).second, "ASTRA-NAT-RT-9: duplicate project across pages: " + id);
                }
                if (!page.hasMore) break;
                cursor = page.nextCursor;
            } while (pages < 10);
            require(pages >= 2, "ASTRA-NAT-RT-9: iterated across multiple project pages");
            for (const std::string& pid : insertedIds) {
                require(seenIds.contains(pid), "ASTRA-NAT-RT-9: paginated listing missed project " + pid);
            }
        }

        // ---- ASTRA-NAT-RT-11: Sketch external workflow_id merge syncs SQLite and .sketch.ora ----
        {
            const std::string sketchId = hex32();
            const std::string initAt = "2026-12-27T10:30:00.000Z";
            const std::string baseDoc =
                R"({"sketch":{"version":3,"canvas":{"width":64,"height":64,"backgroundColor":"#ffffff"},"layers":[],"activeLayerId":"","maskLayerId":null},"layerBindings":[]})";
            ProjectFileData initData;
            initData.id = sketchId;
            initData.width = 64;
            initData.height = 64;
            initData.backgroundColor = "#ffffff";
            initData.workflowId = "wf-alpha";
            initData.documentJson = baseDoc;
            const std::string initOra =
                okValue(formatDocumentProjectFile(DocumentKind::ImageDocument, initData), "RT-11 format init ora");
            const fs::path oraAbs = projFolder / "Sketches" / "Rt11Sketch.sketch.ora";
            fs::create_directories(oraAbs.parent_path());
            { std::ofstream(oraAbs, std::ios::binary | std::ios::trunc) << initOra; }
            sql(f.database,
                "INSERT INTO image_documents (id, user_id, project_id, workflow_id, name, width, height, "
                "background_color, document, revision, file_path, file_hash, created_at, updated_at) VALUES ('" +
                    sketchId + "', '1', '" + projId + "', 'wf-alpha', 'Rt11Sketch', 64, 64, '#ffffff', '" + baseDoc +
                    "', 1, 'Sketches/Rt11Sketch.sketch.ora', '" + wire::sha256Hex(initOra) + "', '" + initAt + "', '" +
                    initAt + "')");

            // External edit changes workflow_id from wf-alpha -> wf-beta in .sketch.ora.
            ProjectFileData extData = initData;
            extData.workflowId = "wf-beta";
            const std::string extOra =
                okValue(formatDocumentProjectFile(DocumentKind::ImageDocument, extData), "RT-11 format wf-beta ora");
            { std::ofstream(oraAbs, std::ios::binary | std::ios::trunc) << extOra; }

            const SaveResult saved1 = okValue(
                docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, hex32(), Revision{initAt, 0},
                                       bytes(R"({"name":"Rt11Sketch Merged"})"), {}, {}})
                    .wait(),
                "RT-11 merge external wf-beta");
            require(sqlText(f.database, "SELECT COALESCE(workflow_id, '') FROM image_documents WHERE id = '" + sketchId +
                                            "'") == "wf-beta",
                    "ASTRA-NAT-RT-11: SQLite workflow_id updated to merged wf-beta");
            const Bytes reloaded1 = okValue(rowFacade->get(rows::Kind::ImageDocument, sketchId).wait(), "RT-11 reload 1");
            require(Json::parse(text(reloaded1)).value("workflowId", std::string()) == "wf-beta",
                    "ASTRA-NAT-RT-11: sketchOf() reload exposes merged wf-beta");
            const std::string decoded1 =
                okValue(decodeSketchProjectFile(readFile(oraAbs)), "RT-11 decode republished ora 1");
            require(Json::parse(decoded1).value("workflow_id", std::string()) == "wf-beta",
                    "ASTRA-NAT-RT-11: republished .sketch.ora holds wf-beta");

            // External edit explicitly clears workflow_id to null in NodeTool .sketch.ora.
            ProjectFileData clearedData = extData;
            clearedData.workflowId = std::nullopt;
            const std::string clearedOra =
                okValue(formatDocumentProjectFile(DocumentKind::ImageDocument, clearedData),
                        "RT-11 format cleared workflow_id ora");
            { std::ofstream(oraAbs, std::ios::binary | std::ios::trunc) << clearedOra; }

            (void)okValue(docs->save(SaveRequest{DocumentKind::ImageDocument, sketchId, hex32(), saved1.revision,
                                                 bytes(R"({"name":"Rt11Sketch Cleared"})"), {}, {}})
                              .wait(),
                          "RT-11 merge cleared workflow_id");
            require(sqlText(f.database, "SELECT COALESCE(workflow_id, '<NULL>') FROM image_documents WHERE id = '" +
                                            sketchId + "'") == "<NULL>",
                    "ASTRA-NAT-RT-11: SQLite workflow_id cleared to NULL on explicit external removal");
            const std::string decoded2 =
                okValue(decodeSketchProjectFile(readFile(oraAbs)), "RT-11 decode republished ora 2");
            require(Json::parse(decoded2).at("workflow_id").is_null(),
                    "ASTRA-NAT-RT-11: republished .sketch.ora keeps workflow_id null");
        }

        (void)docs->shutdown(Clock::now() + std::chrono::seconds(2));
        close(client);
        finish(f);
    }

    // ---- ASTRA-NAT-RT-6: Lane shutdown completes queued save and discards staged handle ----
    {
        const fs::path dir = freshDir("astra-nat-rt6-lane-shutdown");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path folder = dir / "project";
        const fs::path stageFile = dir / "staged-queued.tmp";
        fs::create_directories(folder);

        const std::string sid = hex32();
        const std::string pid = hex32();
        const std::string baseAt = "2026-12-27T11:00:00.000Z";
        const Json scriptRow = {{"id", sid},
                                {"project_id", pid},
                                {"name", "QueuedScript"},
                                {"document", R"({"cast":[],"sections":[]})"},
                                {"file_path", "Scripts/QueuedScript.script.json"},
                                {"file_hash", nullptr},
                                {"updated_at", baseAt}};
        const Json projRow = {{"id", pid},
                              {"workspace_id", "ws1"},
                              {"folder",
                               {{"workspace_id", "ws1"}, {"path", wire::pathUtf8(folder)}, {"is_accessible", true}}}};

        auto stageAnswered = std::make_shared<std::promise<void>>();
        auto discardReceived = std::make_shared<std::promise<std::string>>();
        auto discardFuture = discardReceived->get_future();

        FakeDaemon daemon(db, {[scriptRow, projRow, stageFile, stageAnswered, discardReceived](FakeSession& session) {
            session.welcome([](wire::Welcome& w) {
                w.capabilities = {"store.generic.v1", "rows.replace_refs.v1", "assets.discard.v1"};
            });
            const wire::Request r1 = session.request();
            require(r1.method == "rows.get" && r1.params.at("kind") == "script", "RT-6 script get");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r1.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(scriptRow.dump())));

            const wire::Request r2 = session.request();
            require(r2.method == "rows.get" && r2.params.at("kind") == "project", "RT-6 project get");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r2.id, Json::object(), std::nullopt}),
                FakeSession::payloadOf(projRow.dump())));

            const wire::Request r3 = session.request();
            require(r3.method == "assets.stage", "RT-6 assets.stage");
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r3.id, {{"handle", "h-rt6-queued"}, {"path", wire::pathUtf8(stageFile)}},
                                            std::nullopt})));
            stageAnswered->set_value();

            const wire::Request r4 = session.request();
            require(r4.method == "assets.discard", "RT-6 assets.discard received");
            const std::string discarded = r4.params.value("handle", std::string());
            session.sendBytes(FakeSession::encode(
                wire::FrameType::Response,
                wire::toJson(wire::Response{r4.id, Json::object(), std::nullopt})));
            discardReceived->set_value(discarded);
            session.waitClosed();
        }});

        ConnectOptions o = options(db);
        o.startOnDemand = false;
        auto client = okValue(Client::connect(o), "RT-6 connect fake daemon");

        // Single-worker lane occupied by a blocking job so the save's staging lambda stays queued.
        auto workLane = std::make_shared<Lane>(1);
        auto blockerEntered = std::make_shared<std::promise<void>>();
        auto releaseBlocker = std::make_shared<std::promise<void>>();
        auto releaseFuture = releaseBlocker->get_future().share();
        require(bool(workLane->post(Priority::Interactive, [blockerEntered, releaseFuture](std::stop_token) {
            blockerEntered->set_value();
            releaseFuture.wait();
        })), "RT-6 post blocker");
        blockerEntered->get_future().wait();

        DocumentGrants grants;
        grants.ownerId = "1";
        grants.readDocuments = {DocumentKind::Script};
        grants.writeDocuments = {DocumentKind::Script};
        auto docs = openDocuments(client, grants, workLane);

        auto saveOp = docs->save(SaveRequest{DocumentKind::Script, sid, hex32(), Revision{baseAt, 0},
                                             bytes(R"({"name":"QueuedScript Updated"})"), {}, {}});
        // Wait until assets.stage has returned and the IO thread has enqueued the formatting lambda onto workLane.
        require(stageAnswered->get_future().wait_for(milliseconds(5000)) == std::future_status::ready, "RT-6 stage answered");
        std::this_thread::sleep_for(milliseconds(50));

        // Stop/shutdown the work lane while the formatting lambda is still sitting in the queue!
        // Release the blocker on another thread right after shutdown cancels queued jobs.
        std::jthread releaser([releaseBlocker] {
            std::this_thread::sleep_for(milliseconds(30));
            releaseBlocker->set_value();
        });
        require(workLane->shutdown(Clock::now() + milliseconds(5000)) == ShutdownStatus::Complete, "RT-6 lane shutdown");
        releaser.join();

        // The queued save operation must complete promptly with Cancelled (never hang) and discard its stage handle!
        const auto saveRes = std::move(saveOp).wait();
        require(!saveRes && saveRes.error().code == Errc::Cancelled,
                "ASTRA-NAT-RT-6: queued save completed with Cancelled on lane shutdown");
        require(discardFuture.wait_for(milliseconds(5000)) == std::future_status::ready &&
                    discardFuture.get() == "h-rt6-queued",
                "ASTRA-NAT-RT-6: queued save discarded its allocated stage handle on lane shutdown");

        close(client);
        const FakeOutcome out = daemon.finish();
        require(out.failure.empty(), "RT-6 fake daemon failed: " + out.failure);
        fs::remove_all(dir);
    }
}

void stageFakeDaemonCompanions(const fs::path& binaryPath) {
    const fs::path dir = binaryPath.parent_path();
    fs::create_directories(dir / "modules");
    {
        std::ofstream(dir / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
        std::ofstream(dir / "modules" / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
    }
#if defined(_WIN32)
    const fs::path migrateExe = dir / "nodetool-migrate.exe";
    {
        std::ofstream(migrateExe, std::ios::binary | std::ios::trunc) << "@exit /b 0\r\n";
    }
#else
    const fs::path migrateExe = dir / "nodetool-migrate";
    {
        std::ofstream(migrateExe, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
    }
    fs::permissions(migrateExe, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec |
                                    fs::perms::others_read | fs::perms::others_exec);
#endif
}

#if !defined(_WIN32)
// Self-exec probe daemon entrypoint for POSIX cold-start env parity tests.
// Avoids /bin/sh so macOS SIP cannot strip DYLD_* variables between execve
// and reading the child's inherited environment.
int envProbeDaemonMain(int argc, char** argv) {
    fs::path outPath;
    int statusFd = -1;
    for (int i = 1; i + 1 < argc; ++i) {
        const std::string arg(argv[i]);
        if (arg == "--env-out") outPath = fs::path(argv[i + 1]);
        else if (arg == "--status") statusFd = std::atoi(argv[i + 1]);
    }
    if (!outPath.empty()) {
        Json observed = Json::object();
#if defined(__APPLE__)
        char* const* env = *_NSGetEnviron();
#else
        char* const* env = environ;
#endif
        if (env != nullptr) {
            for (char* const* p = env; *p != nullptr; ++p) {
                const std::string_view entry(*p);
                const std::size_t eq = entry.find('=');
                if (eq == std::string_view::npos || eq == 0) continue;
                observed[std::string(entry.substr(0, eq))] = std::string(entry.substr(eq + 1));
            }
        }
        std::ofstream out(outPath, std::ios::binary | std::ios::trunc);
        out << observed.dump();
    }
    if (statusFd >= 0) {
        const std::string line = R"({"result":"busy","holder":"env-probe","pid":1})" "\n";
        (void)::write(statusFd, line.data(), line.size());
    }
    return 0;
}
#endif

// ASTRA2-6: Native C++ successor validation before retirement and launch.
// Verifies that missing binaries, directories, non-executable files, missing
// migration companion assets, relative overrides (even with CWD decoy), and
// whitespace-padded overrides send 0 `retire` frames on BOTH compatible-older
// and incompatible-older daemons and fail closed on cold start.
void nativeSuccessorValidation() {
    const fs::path root = freshDir("client-astra2-6-successor");

    // Create a complete valid successor installation for decoy & partial-asset tests.
    const fs::path validDir = root / "valid";
    fs::create_directories(validDir);
#if defined(_WIN32)
    const std::string exeName = "nodetool-daemon.exe";
#else
    const std::string exeName = "nodetool-daemon";
#endif
    const fs::path validBin = validDir / exeName;
    {
        std::ofstream(validBin, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
    }
#if !defined(_WIN32)
    fs::permissions(validBin, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec |
                                  fs::perms::others_read | fs::perms::others_exec);
#endif
    stageFakeDaemonCompanions(validBin);

    const auto makeIncompleteDir = [&](const std::string& tag, bool createBinary, bool execBinary,
                                       bool createDescriptors, bool createMigrateBin, bool createMigrateExe,
                                       bool execMigrateExe) -> fs::path {
        const fs::path sub = root / tag;
        fs::create_directories(sub / "modules");
        const fs::path bin = sub / exeName;
        if (createBinary) {
            std::ofstream(bin, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
#if !defined(_WIN32)
            fs::permissions(bin, execBinary
                                     ? (fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec)
                                     : (fs::perms::owner_read | fs::perms::owner_write));
#else
            (void)execBinary;
#endif
        }
        if (createDescriptors) {
            std::ofstream(sub / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
        }
        if (createMigrateBin) {
            std::ofstream(sub / "modules" / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
        }
        if (createMigrateExe) {
#if defined(_WIN32)
            const fs::path mig = sub / "nodetool-migrate.exe";
            std::ofstream(mig, std::ios::binary | std::ios::trunc) << "@exit /b 0\r\n";
            (void)execMigrateExe;
#else
            const fs::path mig = sub / "nodetool-migrate";
            std::ofstream(mig, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
            fs::permissions(mig, execMigrateExe
                                     ? (fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec)
                                     : (fs::perms::owner_read | fs::perms::owner_write));
#endif
        }
        return bin;
    };

    const fs::path dirTarget = root / "directory-as-binary";
    fs::create_directories(dirTarget);

    struct BadSuccessorCase {
        std::string label;
        fs::path path;
        bool useEnv = false;
    };

    std::vector<BadSuccessorCase> cases{
        {"missing-binary", root / "does-not-exist" / exeName, false},
        {"directory-path", dirTarget, false},
        {"missing-descriptors", makeIncompleteDir("no-desc", true, true, false, true, true, true), false},
        {"missing-migrate-bin", makeIncompleteDir("no-mig-bin", true, true, true, false, true, true), false},
        {"missing-migrate-exe", makeIncompleteDir("no-mig-exe", true, true, true, true, false, false), false},
        {"relative-dot-slash", fs::path("./" + exeName), false},
        {"relative-bare", fs::path(exeName), false},
        {"leading-whitespace", wire::pathFromUtf8(" " + wire::pathUtf8(validBin)), false},
        {"trailing-whitespace", wire::pathFromUtf8(wire::pathUtf8(validBin) + " "), false},
        {"env-relative-override", fs::path("./" + exeName), true},
        {"env-missing-migrate-bin", makeIncompleteDir("env-no-mig", true, true, true, false, true, true), true},
        {"env-whitespace-override", wire::pathFromUtf8(" " + wire::pathUtf8(validBin)), true},
    };
#if !defined(_WIN32)
    cases.push_back({"non-executable-daemon", makeIncompleteDir("nonexec-daemon", true, false, true, true, true, true), false});
    cases.push_back({"non-executable-migrate", makeIncompleteDir("nonexec-mig", true, true, true, true, true, false), false});
#endif

    // chdir into validDir so relative paths ("./nodetool-daemon", "nodetool-daemon") WOULD exist in CWD!
    struct CwdGuard {
        fs::path prev = fs::current_path();
        bool active = true;
        void restore() {
            if (!active) return;
            active = false;
            std::error_code ec;
            fs::current_path(prev, ec);
        }
        ~CwdGuard() { restore(); }
    } cwdGuard;
    fs::current_path(validDir);

    struct EnvRestore {
        std::optional<std::string> prev;
        EnvRestore() {
            const char* raw = std::getenv("NODETOOL_DAEMON_PATH");  // NOLINT(concurrency-mt-unsafe): test thread
            if (raw != nullptr) prev = raw;
        }
        ~EnvRestore() {
            if (prev.has_value()) setEnv("NODETOOL_DAEMON_PATH", *prev);
            else unsetEnv("NODETOOL_DAEMON_PATH");
        }
    } envRestore;

    for (const auto& tc : cases) {
        if (tc.useEnv) setEnv("NODETOOL_DAEMON_PATH", wire::pathUtf8(tc.path));
        else unsetEnv("NODETOOL_DAEMON_PATH");

        // 1. Compatible older running daemon (0.2.0 vs client 0.9.0) -> MUST keep using it with 0 retire frames.
        {
            const fs::path dir = freshDir("client-astra2-6-compat");
            const fs::path db = dir / "nodetool.sqlite3";
            std::atomic<int> retires{0};
            FakeDaemon fake(db, {[&](FakeSession& session) {
                session.welcome([](wire::Welcome& w) { w.daemon.version = "0.2.0"; });
                while (auto frame = session.read(milliseconds(1500))) {
                    if (frame->type == wire::FrameType::Retire) {
                        retires.fetch_add(1);
                        break;
                    }
                    if (frame->type == wire::FrameType::Goodbye) break;
                }
                session.close();
            }});
            ConnectOptions o = options(db);
            o.startOnDemand = true;
            o.daemonVersion = "0.9.0";
            o.daemonPath = tc.useEnv ? fs::path() : tc.path;
            auto client = okValue(Client::connect(o), "ASTRA2-6 compat (" + tc.label + ") should stay connected");
            require(client->welcome().daemon.version == "0.2.0", "ASTRA2-6 compat (" + tc.label + ") stayed on 0.2.0");
            close(client);
            const FakeOutcome out = fake.finish();
            require(out.failure.empty(), "ASTRA2-6 compat (" + tc.label + ") fake failed: " + out.failure);
            require(retires.load() == 0, "ASTRA2-6 compat (" + tc.label + ") must send 0 retire frames");
            fs::remove_all(dir);
        }

        // 2. Incompatible older running daemon (0.1.0 vs client 0.9.0) -> MUST fail Unsupported with 0 retire frames.
        {
            const fs::path dir = freshDir("client-astra2-6-incompat");
            const fs::path db = dir / "nodetool.sqlite3";
            FakeDaemon fake(db, {[](FakeSession& session) {
                (void)need(session.read(), "ASTRA2-6 incompat hello");
                const wire::Goodbye bye{
                    std::nullopt,
                    wire::WireError::make(wire::ErrorCode::Incompatible, "wire v1", {{"daemonVersion", "0.1.0"}})};
                session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                session.close();
            }});
            ConnectOptions o = options(db);
            o.startOnDemand = true;
            o.daemonVersion = "0.9.0";
            o.daemonPath = tc.useEnv ? fs::path() : tc.path;
            const auto res = Client::connect(o);
            require(!res && res.error().code == Errc::Unsupported,
                    "ASTRA2-6 incompat (" + tc.label + ") must fail Unsupported without retiring");
            const FakeOutcome out = fake.finish();
            require(out.failure.empty(), "ASTRA2-6 incompat (" + tc.label + ") fake failed: " + out.failure);
            fs::remove_all(dir);
        }

        // 3. Cold-start launch with no daemon running -> fails closed with Errc::NotFound without spawning.
        {
            const fs::path dir = freshDir("client-astra2-6-launch");
            const fs::path db = dir / "nodetool.sqlite3";
            ConnectOptions o = options(db);
            o.startOnDemand = true;
            o.maxLaunches = 1;
            o.daemonPath = tc.useEnv ? fs::path() : tc.path;
            const auto res = Client::connect(o);
            require(!res && res.error().code == Errc::NotFound,
                    "ASTRA2-6 launch (" + tc.label + ") must fail closed with NotFound, got: " +
                        (res ? std::string("connected") : describe(res.error())));
            fs::remove_all(dir);
        }
    }

#if defined(__APPLE__)
    // 4. macOS bundle layout: Contents/Helpers/nodetool-daemon + Contents/Helpers/nodetool-migrate +
    //    Contents/Resources/modules/{descriptors.json,migrate.bin} IS accepted as a valid successor.
    {
        unsetEnv("NODETOOL_DAEMON_PATH");
        const fs::path bundleContents = root / "Nodetool.app" / "Contents";
        const fs::path helpersDir = bundleContents / "Helpers";
        const fs::path resModDir = bundleContents / "Resources" / "modules";
        fs::create_directories(helpersDir);
        fs::create_directories(resModDir);
        const fs::path macDaemon = helpersDir / "nodetool-daemon";
        const fs::path macMigrate = helpersDir / "nodetool-migrate";
        {
            std::ofstream(macDaemon, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
            std::ofstream(macMigrate, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
            std::ofstream(resModDir / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
            std::ofstream(resModDir / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
        }
        fs::permissions(macDaemon, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
        fs::permissions(macMigrate, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);

        const fs::path dir = freshDir("client-astra2-6-macos-bundle");
        const fs::path db = dir / "nodetool.sqlite3";
        std::atomic<int> retires{0};
        FakeDaemon fake(db, {
                                [&](FakeSession& session) {
                                    session.welcome([](wire::Welcome& w) { w.daemon.version = "0.2.0"; });
                                    const wire::Frame frame = need(session.read(), "macOS bundle successor sends retire");
                                    require(frame.type == wire::FrameType::Retire, "expected retire frame");
                                    retires.fetch_add(1);
                                    const wire::Goodbye reject{
                                        std::nullopt,
                                        wire::WireError::make(wire::ErrorCode::Incompatible, "probe done")};
                                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(reject)));
                                    session.close();
                                },
                                [](FakeSession& session) {
                                    session.welcome([](wire::Welcome& w) { w.daemon.version = "0.2.0"; });
                                    session.waitClosed();
                                },
                            });
        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonVersion = "0.9.0";
        o.daemonPath = macDaemon;
        auto client = okValue(Client::connect(o), "macOS bundle layout validated for retirement");
        close(client);
        const FakeOutcome out = fake.finish();
        require(out.failure.empty(), "macOS bundle layout fake failed: " + out.failure);
        require(retires.load() == 1, "macOS bundle layout must pass validateDaemonSuccessor and send retire");
        fs::remove_all(dir);
    }
#endif

    cwdGuard.restore();
    fs::remove_all(root);
}

// PR4 cross-language JSON fixtures (D3, D4, F16, F17, ASTRA2-17, ASTRA2-18):
// executes the shared native/daemon/tests/fixtures/wire/retirement-drain-cases.json
// cases directly against C++ discovery, retirement handoff, real server
// incompatible greetings, drain-race handling, and POSIX cold-start env filtering.
void retirementDrainAndEnvFixtures() {
    fs::path source(__FILE__);
    if (source.is_relative()) source = fs::current_path() / source;
    const fs::path fixturePath = source.parent_path() / "fixtures" / "wire" / "retirement-drain-cases.json";
    const Json fixture = Json::parse(readFile(fixturePath));
    require(fixture.at("maxRetireAttempts").get<int>() == 2, "fixture maxRetireAttempts == 2");

    // 1. Strictly-newer-only SemVer 2.0.0 version ordering via real C++ discovery::discover() path.
    for (const auto& tc : fixture.at("versionOrdering")) {
        const std::string name = tc.at("name").get<std::string>();
        const std::string candidate = tc.at("candidate").get<std::string>();
        const std::string current = tc.at("current").get<std::string>();
        const bool expectedNewer = tc.at("expectedNewer").get<bool>();
        // C++ treats empty daemonVersion as default ("0.2.1"), so skip empty-candidate here
        // (empty-candidate default behavior is covered separately); test all non-empty candidates.
        if (candidate.empty()) continue;

        const fs::path dir = freshDir("client-ver-order");
        const fs::path db = dir / "nodetool.sqlite3";
        std::atomic<int> retireCount{0};
        std::vector<FakeDaemon::Script> scripts;
        if (expectedNewer) {
            scripts.push_back([current, candidate, &retireCount](FakeSession& session) {
                session.welcome([&](wire::Welcome& w) { w.daemon.version = current; });
                const wire::Frame frame = need(session.read(), "expected retire on strictly newer candidate");
                require(frame.type == wire::FrameType::Retire, "frame must be retire");
                const wire::Retire parsed = okValue(wire::parseRetire(frame.header), "parse retire");
                require(parsed.successorVersion == candidate, "retire carries candidate version");
                retireCount.fetch_add(1);
                const wire::Goodbye reject{
                    std::nullopt,
                    wire::WireError::make(wire::ErrorCode::Incompatible, "abort retire for ordering probe")};
                session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(reject)));
                session.close();
            });
            scripts.push_back([current](FakeSession& session) {
                session.welcome([&](wire::Welcome& w) { w.daemon.version = current; });
                session.waitClosed();
            });
        } else {
            scripts.push_back([current](FakeSession& session) {
                session.welcome([&](wire::Welcome& w) { w.daemon.version = current; });
                session.waitClosed();
            });
        }

        FakeDaemon fake(db, std::move(scripts));
        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonVersion = candidate;
        auto client = okValue(Client::connect(o), "versionOrdering " + name);
        close(client);
        const FakeOutcome out = fake.finish();
        require(out.failure.empty(), "versionOrdering " + name + " fake failed: " + out.failure);
        require(retireCount.load() == (expectedNewer ? 1 : 0),
                "versionOrdering " + name + ": expected retireCount " + std::to_string(expectedNewer ? 1 : 0) +
                    ", got " + std::to_string(retireCount.load()));
        fs::remove_all(dir);
    }

    // 2. Shared cross-language retireHandoff scenarios (OP-ARCH-3, F17 / SOL-13, ASTRA2-17).
    for (const auto& tc : fixture.at("retireHandoff")) {
        const std::string name = tc.at("name").get<std::string>();
        const std::string clientVersion = tc.at("clientDaemonVersion").get<std::string>();
        const bool startOnDemand = tc.at("startOnDemand").get<bool>();
        const Json& running = tc.at("running");
        const std::string runningMode = running.at("mode").get<std::string>();
        const std::string retireBehavior = tc.at("retireBehavior").get<std::string>();
        const Json& expected = tc.at("expected");
        const int expectedRetireCount = expected.at("retireCount").get<int>();
        const std::string expectedCppConn = expected.at("cppRetireConnection").get<std::string>();
        const std::string expectedOutcome = expected.at("outcome").get<std::string>();

        const bool launchesRealReplacement =
            retireBehavior == "accept_and_replace" || retireBehavior == "shutting_down_then_eof";
        std::optional<Fixture> liveFixture;
        fs::path dir;
        fs::path db;
        if (launchesRealReplacement) {
            liveFixture.emplace(makeFixture("client-retire-fx-" + name, 0));
            dir = liveFixture->dir;
            db = liveFixture->database;
        } else {
            dir = freshDir("client-retire-fx");
            db = dir / "nodetool.sqlite3";
        }

        std::atomic<int> retireCount{0};
        std::atomic<bool> sawSameConnRetire{false};
        std::atomic<bool> sawNewConnRetire{false};

        auto makeIncompatGoodbye = [&]() -> wire::Goodbye {
            Json data = Json::object();
            if (running.contains("daemonVersion") && running.at("daemonVersion").is_string()) {
                data["daemonVersion"] = running.at("daemonVersion");
            }
            if (running.contains("daemonProtocol")) {
                data["daemon"] = running.at("daemonProtocol");
            }
            return wire::Goodbye{
                std::nullopt,
                wire::WireError::make(wire::ErrorCode::Incompatible,
                                      running.value("message", std::string("no common protocol version")),
                                      std::move(data))};
        };

        std::vector<FakeDaemon::Script> scripts;
        const std::string runningVer = running.value("daemonVersion", std::string("0.2.0"));
        const std::string runningInst = running.value("instanceId", hex32());

        auto pushCompatibleRetireScript = [&](bool sendShuttingDownFirst) {
            scripts.push_back([runningVer, runningInst, clientVersion, sendShuttingDownFirst, &retireCount,
                               &sawSameConnRetire](FakeSession& session) {
                session.welcome([&](wire::Welcome& w) {
                    w.daemon.version = runningVer;
                    w.daemon.instanceId = runningInst;
                });
                const wire::Frame frame = need(session.read(), "compatible retire on open connection");
                require(frame.type == wire::FrameType::Retire, "expected retire on open welcomed connection");
                const wire::Retire r = okValue(wire::parseRetire(frame.header), "parse retire");
                require(r.reason == "upgrade" && r.successorVersion == clientVersion, "retire header mismatch");
                retireCount.fetch_add(1);
                sawSameConnRetire.store(true);
                if (sendShuttingDownFirst) {
                    const wire::Goodbye draining{
                        std::nullopt,
                        wire::WireError::make(wire::ErrorCode::ShuttingDown, "the daemon is shutting down",
                                              {{"reason", "upgrade"}})};
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(draining)));
                }
                session.close();
            });
        };

        auto pushIncompatibleAndRetireScripts = [&](bool refuseRetire) {
            scripts.push_back([bye = makeIncompatGoodbye()](FakeSession& session) {
                const wire::Frame first = need(session.read(), "hello before incompatible goodbye");
                require(first.type == wire::FrameType::Hello, "expected hello");
                session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                session.close();
            });
            scripts.push_back([clientVersion, refuseRetire, &retireCount, &sawNewConnRetire](FakeSession& session) {
                const wire::Frame frame = need(session.read(), "retire on new connection");
                require(frame.type == wire::FrameType::Retire, "expected retire on new connection");
                const wire::Retire r = okValue(wire::parseRetire(frame.header), "parse retire");
                require(r.reason == "upgrade" && r.successorVersion == clientVersion, "retire header mismatch");
                retireCount.fetch_add(1);
                sawNewConnRetire.store(true);
                if (refuseRetire) {
                    const wire::Goodbye reject{
                        std::nullopt,
                        wire::WireError::make(wire::ErrorCode::Incompatible, "successorVersion is not newer",
                                              {{"daemonVersion", "0.9.0"}})};
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(reject)));
                }
                session.close();
            });
        };

        if (retireBehavior == "none") {
            if (runningMode == "compatible") {
                scripts.push_back([runningVer, runningInst](FakeSession& session) {
                    session.welcome([&](wire::Welcome& w) {
                        w.daemon.version = runningVer;
                        w.daemon.instanceId = runningInst;
                    });
                    session.waitClosed();
                });
            } else {
                scripts.push_back([bye = makeIncompatGoodbye()](FakeSession& session) {
                    const wire::Frame first = need(session.read(), "hello");
                    require(first.type == wire::FrameType::Hello, "expected hello");
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                    session.close();
                });
            }
        } else if (retireBehavior == "accept_and_replace" || retireBehavior == "shutting_down_then_eof") {
            if (runningMode == "compatible") {
                pushCompatibleRetireScript(retireBehavior == "shutting_down_then_eof");
            } else {
                pushIncompatibleAndRetireScripts(false);
            }
        } else if (retireBehavior == "refuse_incompatible") {
            pushIncompatibleAndRetireScripts(true);
        } else if (retireBehavior == "accept_repeating_old") {
            if (runningMode == "compatible") {
                for (int i = 0; i < expectedRetireCount; ++i) {
                    pushCompatibleRetireScript(false);
                }
                scripts.push_back([runningVer, runningInst](FakeSession& session) {
                    session.welcome([&](wire::Welcome& w) {
                        w.daemon.version = runningVer;
                        w.daemon.instanceId = runningInst;
                    });
                    session.waitClosed();
                });
            } else {
                for (int i = 0; i < expectedRetireCount; ++i) {
                    pushIncompatibleAndRetireScripts(false);
                }
                scripts.push_back([bye = makeIncompatGoodbye()](FakeSession& session) {
                    const wire::Frame first = need(session.read(), "final hello after cap");
                    require(first.type == wire::FrameType::Hello, "expected hello");
                    session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
                    session.close();
                });
            }
        }

        FakeDaemon fake(db, std::move(scripts), /*releaseListenerOnLastAccept=*/launchesRealReplacement);
        ConnectOptions o = options(db);
        o.startOnDemand = startOnDemand;
        o.daemonVersion = clientVersion;

        auto result = Client::connect(o);
        if (expectedOutcome == "connected") {
            auto connected = okValue(std::move(result), "retireHandoff " + name);
            if (expected.contains("finalDaemonVersion")) {
                require(connected->welcome().daemon.version == expected.at("finalDaemonVersion").get<std::string>(),
                        "retireHandoff " + name + " final version mismatch: " + connected->welcome().daemon.version);
            }
            if (expected.contains("finalInstanceId")) {
                require(connected->welcome().daemon.instanceId == expected.at("finalInstanceId").get<std::string>(),
                        "retireHandoff " + name + " final instanceId mismatch");
            }
            close(connected);
        } else {
            require(!result && result.error().code == Errc::Unsupported,
                    "retireHandoff " + name + " expected Unsupported, got: " +
                        (result ? std::string("connected") : describe(result.error())));
        }

        const FakeOutcome out = fake.finish();
        require(out.failure.empty(), "retireHandoff " + name + " fake failed: " + out.failure);
        require(retireCount.load() == expectedRetireCount,
                "retireHandoff " + name + " retireCount expected " + std::to_string(expectedRetireCount) + ", got " +
                    std::to_string(retireCount.load()));
        if (expectedCppConn == "same_open_connection") {
            require(sawSameConnRetire.load() && !sawNewConnRetire.load(),
                    "retireHandoff " + name + " must retire on open welcomed connection in C++");
        } else if (expectedCppConn == "new_connection") {
            require(sawNewConnRetire.load() && !sawSameConnRetire.load(),
                    "retireHandoff " + name + " must retire on new connection in C++");
        } else {
            require(!sawSameConnRetire.load() && !sawNewConnRetire.load(),
                    "retireHandoff " + name + " must never send retire");
        }

        if (liveFixture.has_value()) {
            finish(*liveFixture);
        } else {
            fs::remove_all(dir);
        }
    }

    // 2b. Live real-server incompatible protocol test (F17 / D4 / SOL-13):
    //     verifies the REAL nodetool-daemon's `incompatible` goodbye includes `daemonVersion`
    //     alongside `daemon.{min,max}`, and keeps serving after refusing incompatible clients.
    {
        const Fixture f = makeFixture("client-live-incompat-ver", 0);
        auto live = connect(f.database);
        const std::string liveVersion = live->welcome().daemon.version;
        const std::string liveInstance = live->welcome().daemon.instanceId;
        require(!liveVersion.empty(), "live daemon welcome carries non-empty daemon version");

        for (const std::uint32_t badProto : {1U, 99U}) {
            wire::Hello badHello;
            badHello.protocol = {badProto, badProto};
            badHello.client = {"incompat-probe", "0.0.1", static_cast<std::int64_t>(transport::selfPid()), "0.0.1"};
            badHello.database = wire::pathUtf8(f.database);
            badHello.instance = hex32();
            badHello.userId = "1";
            badHello.app.name = "incompat-probe";
            auto [raw, first] = Raw::openWith(f.database, badHello);
            require(first.type == wire::FrameType::Goodbye,
                    "live server answers incompatible hello with goodbye: " + first.header.dump());
            const auto bye = okValue(wire::parseGoodbye(first.header), "parse live incompatible goodbye");
            require(bye.error.has_value() && bye.error->code == wire::ErrorCode::Incompatible,
                    "live goodbye error code is incompatible: " + first.header.dump());
            require(bye.error->data.is_object(), "live incompatible goodbye carries data object");
            require(bye.error->data.at("daemon").at("min") == wire::kWireVersion &&
                        bye.error->data.at("daemon").at("max") == wire::kWireVersion,
                    "live incompatible goodbye carries daemon protocol bounds");
            require(bye.error->data.value("daemonVersion", std::string()) == liveVersion,
                    "live incompatible goodbye must include running daemonVersion (" + liveVersion + "), got: " +
                        bye.error->data.dump());
            while (raw.read(milliseconds(2000))) {}
            require(raw.closed(), "live server closed incompatible connection");
        }

        const auto statusReply = okValue(live->call("daemon.status").wait(), "daemon.status after incompatible probes");
        require(statusReply.result.at("instanceId") == liveInstance,
                "live daemon stayed alive after incompatible probes");
        close(live);
        finish(f);
    }

#if !defined(_WIN32)
    // 3. Shared drain-race fixture: lost_race draining does not consume maxLaunches or startTimeoutMs.
    {
        const Json& race = fixture.at("drainRaces").at("lostRaceDraining");
        const fs::path dir = freshDir("client-drain-race-fx");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path launchedMarker = dir / "launched";
        const fs::path wrapper = dir / "fake-drain-daemon.sh";
        {
            std::ofstream sh(wrapper, std::ios::binary | std::ios::trunc);
            sh << "#!/bin/sh\n"
               << "fd=\"\"; prev=\"\"\n"
               << "for a in \"$@\"; do\n"
               << "  if [ \"$prev\" = \"--status\" ]; then fd=\"$a\"; break; fi\n"
               << "  prev=\"$a\"\n"
               << "done\n"
               << "if [ -e \"" << launchedMarker.string() << "\" ]; then\n"
               << "  printf '%s\\n' '" << race.at("secondLaunchLine").dump() << "' >&\"$fd\"\n"
               << "else\n"
               << "  touch \"" << launchedMarker.string() << "\"\n"
               << "  printf '%s\\n' '" << race.at("firstLaunchLine").dump() << "' >&\"$fd\"\n"
               << "fi\n";
        }
        fs::permissions(wrapper, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec |
                                     fs::perms::others_read | fs::perms::others_exec);
        stageFakeDaemonCompanions(wrapper);
        const fs::path lockPath = dir / "writer.lock";
        {
            std::ofstream lockFile(lockPath, std::ios::binary | std::ios::trunc);
            lockFile << Json{{"pid", transport::selfPid()}, {"instanceId", race.at("holderInstanceId")}}.dump();
        }
        const int releaseMs = race.at("releaseLockAfterMs").get<int>();
        std::thread releaser([lockPath, releaseMs] {
            std::this_thread::sleep_for(milliseconds(releaseMs));
            std::error_code ec;
            fs::remove(lockPath, ec);
        });

        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonPath = wrapper;
        o.startTimeout = milliseconds(race.at("startTimeoutMs").get<int>());
        o.maxLaunches = race.at("maxLaunches").get<int>();
        const auto res = Client::connect(o);
        releaser.join();
        require(!res && res.error().code == Errc::Busy &&
                    res.error().subject == race.at("expectedCppErrorSubject").get<std::string>(),
                "lostRaceDraining expected Busy/writer_locked, got: " +
                    (res ? std::string("connected") : describe(res.error())));
        fs::remove_all(dir);
    }

    // 4. Shared cold-start daemon env filtering matrix on POSIX (D3 / F16 / ASTRA-10 / ASTRA2-18):
    //    exercises BOTH default production mode (NODETOOL_DAEMON_ALLOW_DEV_ENV unset:
    //    strips LD_LIBRARY_PATH, DYLD_*, sanitizers, NODETOOL_DAEMON_TEST_*, relative/bare/
    //    whitespace-padded runtime overrides, NODETOOL_SIDECAR_*, provider keys) AND explicit
    //    dev-loader opt-in mode (NODETOOL_DAEMON_ALLOW_DEV_ENV=1).
    {
        const Json& envFx = fixture.at("coldStartEnv");
        const std::string devModeVar = envFx.at("devModeEnvVar").get<std::string>();
        const fs::path dir = freshDir("client-cold-env-fx");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path probeDir = dir / "probe-install";
        fs::create_directories(probeDir);
        const fs::path probeBinary = probeDir / "nodetool-daemon";
        fs::create_symlink(transport::selfExecutable(), probeBinary);
        stageFakeDaemonCompanions(probeBinary);

        const auto runEnvMode = [&](const std::string& label, bool enableDevMode, const Json& expectedPreserved,
                                    const Json& expectedStripped) {
            const fs::path envDump = dir / ("daemon-env-" + label + ".json");
            struct EnvGuard {
                std::vector<std::pair<std::string, std::optional<std::string>>> saved;
                ~EnvGuard() {
                    for (auto it = saved.rbegin(); it != saved.rend(); ++it) {
                        if (it->second.has_value()) setEnv(it->first.c_str(), *it->second);
                        else unsetEnv(it->first.c_str());
                    }
                }
                void record(const std::string& k) {
                    const char* prev = std::getenv(k.c_str());  // NOLINT(concurrency-mt-unsafe): test thread
                    saved.emplace_back(k, prev != nullptr ? std::optional<std::string>(prev) : std::nullopt);
                }
            } guard;

            guard.record(devModeVar);
            if (enableDevMode) setEnv(devModeVar.c_str(), "1");
            else unsetEnv(devModeVar.c_str());

            for (const auto& [k, v] : envFx.at("sampleEnv").items()) {
                guard.record(k);
                setEnv(k.c_str(), v.get<std::string>());
            }

            ConnectOptions o = options(db);
            o.startOnDemand = true;
            o.daemonPath = probeBinary;
            o.daemonArgs = {"--env-probe-daemon", "--env-out", envDump.string()};
            o.maxLaunches = 1;
            const auto res = Client::connect(o);
            require(!res && res.error().subject == "writer_locked",
                    "POSIX env probe (" + label + ") completed");

            const Json observed = Json::parse(readFile(envDump));
            for (const auto& keyJson : expectedPreserved) {
                const std::string key = keyJson.get<std::string>();
                require(observed.contains(key) && observed.at(key) == envFx.at("sampleEnv").at(key),
                        "POSIX cold-start env (" + label + ") must preserve " + key);
            }
            for (const auto& keyJson : expectedStripped) {
                const std::string key = keyJson.get<std::string>();
                require(!observed.contains(key),
                        "POSIX cold-start env (" + label + ") must strip " + key);
            }
        };

        runEnvMode("production", false, envFx.at("expectedPreserved"), envFx.at("expectedStripped"));
        runEnvMode("dev-loader", true, envFx.at("devModeExpectedPreserved"), envFx.at("devModeExpectedStripped"));
        fs::remove_all(dir);
    }
#endif
}

// OPUS-9: When a client retires an older daemon and relaunches its resolved
// binary, if the relaunched daemon's version did not increase compared to the
// retired daemon's version (for example NODETOOL_DAEMON_PATH points to an older
// binary), accept the compatible session (or fail incompatible) immediately
// without retiring a second time.
void opus9RetireRelaunchNoVersionIncrease() {
    // 1. Real nodetool-daemon binary (same version on relaunch): client claims
    //    daemonVersion "9.9.9", retires once, relaunches once (stats.launches == 1),
    //    and accepts the new instance immediately without a second retire/relaunch.
    {
        const Fixture f = makeFixture("client-opus9-real", 0);
        auto first = connect(f.database);
        const std::string firstInstance = first->welcome().daemon.instanceId;
        const std::string liveVersion = first->welcome().daemon.version;
        close(first);

        ConnectOptions o = options(f.database);
        o.daemonVersion = "9.9.9";
        auto upgraded = okValue(Client::connect(o), "OPUS-9 real daemon retire+relaunch");
        require(upgraded->welcome().daemon.instanceId != firstInstance,
                "OPUS-9 real daemon must have retired first instance and started successor");
        require(upgraded->welcome().daemon.version == liveVersion, "OPUS-9 real daemon version matches binary");
        require(upgraded->stats().launches == 1,
                "OPUS-9 real daemon must launch only once (not twice), got: " +
                    std::to_string(upgraded->stats().launches));
        close(upgraded);
        finish(f);
    }

#if !defined(_WIN32)
    // 2. Incompatible same-version relaunch: retires once and fails Unsupported
    //    immediately without retiring a second time.
    {
        const fs::path dir = freshDir("client-opus9-incompat");
        const fs::path db = dir / "nodetool.sqlite3";
        const fs::path launchCountFile = dir / "launches.txt";
        const fs::path reqFile = dir / "launch-req";
        const fs::path readyFile = dir / "launch-ready";
        const fs::path launcherBin = dir / "nodetool-daemon";
        {
            std::ofstream sh(launcherBin, std::ios::binary | std::ios::trunc);
            sh << "#!/bin/sh\n"
               << "fd=\"\"; prev=\"\"\n"
               << "for a in \"$@\"; do\n"
               << "  if [ \"$prev\" = \"--status\" ]; then fd=\"$a\"; break; fi\n"
               << "  prev=\"$a\"\n"
               << "done\n"
               << "echo 1 >> \"" << launchCountFile.string() << "\"\n"
               << "touch \"" << reqFile.string() << "\"\n"
               << "i=0\n"
               << "while [ ! -f \"" << readyFile.string() << "\" ] && [ \"$i\" -lt 250 ]; do\n"
               << "  sleep 0.02\n"
               << "  i=$((i + 1))\n"
               << "done\n"
               << "printf '{\"result\":\"serving\"}\\n' >&\"$fd\"\n";
        }
        fs::permissions(launcherBin, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
        stageFakeDaemonCompanions(launcherBin);

        std::atomic<int> retireCount{0};
        auto sendIncompatGoodbye = [](FakeSession& session) {
            const wire::Frame first = need(session.read(), "OPUS-9 incompat hello");
            require(first.type == wire::FrameType::Hello, "expected hello");
            const wire::Goodbye bye{
                std::nullopt,
                wire::WireError::make(wire::ErrorCode::Incompatible, "daemon supports protocol 1..1",
                                      {{"daemonVersion", "0.1.0"}, {"daemon", {{"min", 1}, {"max", 1}}}})};
            session.sendBytes(FakeSession::encode(wire::FrameType::Goodbye, wire::toJson(bye)));
            session.close();
        };

        FakeDaemon initial(
            db,
            {
                sendIncompatGoodbye,
                [&retireCount](FakeSession& session) {
                    const wire::Frame frame = need(session.read(), "OPUS-9 incompat retire");
                    require(frame.type == wire::FrameType::Retire, "expected retire frame");
                    retireCount.fetch_add(1);
                    session.close();
                },
            },
            /*releaseListenerOnLastAccept=*/true);

        std::unique_ptr<FakeDaemon> replacement;
        std::atomic<bool> stopWatcher{false};
        std::thread watcher([&] {
            while (!stopWatcher.load()) {
                if (fs::exists(reqFile)) {
                    std::error_code ec;
                    fs::remove(reqFile, ec);
                    replacement = std::make_unique<FakeDaemon>(
                        db,
                        std::vector<FakeDaemon::Script>{
                            sendIncompatGoodbye,
                        },
                        /*releaseListenerOnLastAccept=*/false);
                    std::ofstream(readyFile, std::ios::binary | std::ios::trunc) << "ok";
                    break;
                }
                std::this_thread::sleep_for(milliseconds(10));
            }
        });

        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonPath = launcherBin;
        o.daemonVersion = "0.9.0";
        const auto res = Client::connect(o);
        stopWatcher.store(true);
        watcher.join();

        require(!res && res.error().code == Errc::Unsupported,
                "OPUS-9 incompatible same-version relaunch must fail Unsupported, got: " +
                    (res ? std::string("connected") : describe(res.error())));
        const FakeOutcome initialOut = initial.finish();
        require(initialOut.failure.empty(), "OPUS-9 initial fake failed: " + initialOut.failure);
        require(replacement != nullptr, "OPUS-9 replacement fake was started");
        const FakeOutcome repOut = replacement->finish();
        require(repOut.failure.empty(), "OPUS-9 replacement fake failed: " + repOut.failure);
        require(retireCount.load() == 1,
                "OPUS-9 incompatible relaunch must retire once (not twice), got: " +
                    std::to_string(retireCount.load()));
        const std::string launchesText = readFile(launchCountFile);
        const std::size_t launchCount =
            static_cast<std::size_t>(std::count(launchesText.begin(), launchesText.end(), '\n'));
        require(launchCount == 1,
                "OPUS-9 incompatible relaunch must launch once (not twice), got: " + std::to_string(launchCount));
        fs::remove_all(dir);
    }
#endif
}

// Helper entrypoint for OPUS-10 child probe: invokes Client::connect with no
// explicit daemonPath and NODETOOL_DAEMON_PATH unset, recording the exact
// Error code/subject/message returned by adjacent/Helpers discovery.
int adjacentConnectProbeMain(const fs::path& dbPath, const fs::path& outPath) {
    unsetEnv("NODETOOL_DAEMON_PATH");
    ConnectOptions o;
    o.database = dbPath;
    o.userId = "1";
    o.appName = "opus10-probe";
    o.startOnDemand = true;
    o.maxLaunches = 1;
    o.startTimeout = milliseconds(5000);
    const auto res = Client::connect(o);
    Json report;
    if (res) {
        report["ok"] = true;
        close(res.value());
    } else {
        report["ok"] = false;
        report["code"] = static_cast<int>(res.error().code);
        report["subject"] = res.error().subject;
        report["message"] = res.error().message;
    }
    std::ofstream out(outPath, std::ios::binary | std::ios::trunc);
    out << report.dump();
    return 0;
}

// OPUS-10: When `nodetool-daemon` exists beside the executable (or in macOS
// `../Helpers/`) as a regular file, daemonBinary() must return the exact
// validateDaemonSuccessor() failure (`missing_asset` / `not_executable`)
// directly instead of dropping it and falling through to "was not found".
void opus10BrokenAdjacentDaemonError() {
    const fs::path root = freshDir("client-opus10-adjacent");
    const fs::path appContents = root / "Probe.app" / "Contents";
    const fs::path macosDir = appContents / "MacOS";
    const fs::path helpersDir = appContents / "Helpers";
    fs::create_directories(macosDir);
    const fs::path selfSrc = transport::selfExecutable();
    require(!selfSrc.empty(), "OPUS-10 selfExecutable must be non-empty");
    const fs::path copiedSelf = macosDir / selfSrc.filename();
    fs::copy_file(selfSrc, copiedSelf, fs::copy_options::overwrite_existing);
#if !defined(_WIN32)
    fs::permissions(copiedSelf, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
    const std::string daemonExeName = "nodetool-daemon";
#else
    const std::string daemonExeName = "nodetool-daemon.exe";
#endif

    const auto runProbe = [&](const std::string& tag) -> Json {
        const fs::path dbDir = root / ("db-" + tag);
        fs::create_directories(dbDir);
        const fs::path db = dbDir / "nodetool.sqlite3";
        const fs::path out = root / ("probe-" + tag + ".json");
        const int rc = runProcess({wire::pathUtf8(copiedSelf), "--probe-adjacent-connect", wire::pathUtf8(db),
                                   wire::pathUtf8(out)});
        require(rc == 0, "OPUS-10 probe (" + tag + ") exited with " + std::to_string(rc));
        return Json::parse(readFile(out));
    };

    const fs::path beside = macosDir / daemonExeName;
    const fs::path helper = helpersDir / daemonExeName;

#if defined(__APPLE__)
    // Stage a VALID ../Helpers/nodetool-daemon alongside a BROKEN beside file to
    // prove broken `beside` returns its own error instead of falling through.
    fs::create_directories(helpersDir);
    fs::create_directories(appContents / "Resources" / "modules");
    {
        std::ofstream(helper, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
        std::ofstream(helpersDir / "nodetool-migrate", std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
        std::ofstream(appContents / "Resources" / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc)
            << "{}";
        std::ofstream(appContents / "Resources" / "modules" / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
    }
    fs::permissions(helper, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
    fs::permissions(helpersDir / "nodetool-migrate",
                    fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
#endif

    // 1. Broken `beside` regular file missing companion migrate.bin -> missing_asset (NOT "was not found")
    {
        {
            std::ofstream(beside, std::ios::binary | std::ios::trunc) << "#!/bin/sh\nexit 0\n";
        }
#if !defined(_WIN32)
        fs::permissions(beside, fs::perms::owner_all | fs::perms::group_read | fs::perms::group_exec);
#endif
        fs::create_directories(macosDir / "modules");
        {
            std::ofstream(macosDir / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
        }
        const Json report = runProbe("beside-missing-asset");
        require(!report.at("ok").get<bool>(), "OPUS-10 beside-missing-asset must fail");
        require(report.at("code").get<int>() == static_cast<int>(Errc::NotFound), "OPUS-10 code NotFound");
        require(report.at("subject").get<std::string>() == "missing_asset",
                "OPUS-10 broken beside must surface missing_asset, got: " + report.dump());
        require(report.at("message").get<std::string>().find("was not found") == std::string::npos,
                "OPUS-10 broken beside must not fall through to 'was not found': " + report.dump());
    }

#if !defined(_WIN32)
    // 2. Non-executable `beside` regular file -> not_executable (NOT "was not found")
    {
        fs::permissions(beside, fs::perms::owner_read | fs::perms::owner_write);
        const Json report = runProbe("beside-not-exec");
        require(!report.at("ok").get<bool>(), "OPUS-10 beside-not-exec must fail");
        require(report.at("code").get<int>() == static_cast<int>(Errc::NotFound), "OPUS-10 code NotFound");
        require(report.at("subject").get<std::string>() == "not_executable",
                "OPUS-10 non-executable beside must surface not_executable, got: " + report.dump());
        require(report.at("message").get<std::string>().find("was not found") == std::string::npos,
                "OPUS-10 non-executable beside must not fall through to 'was not found': " + report.dump());
    }
#endif

    // Remove `beside` for remaining probes.
    fs::remove(beside);
    fs::remove_all(macosDir / "modules");

#if defined(__APPLE__)
    // 3. No `beside`, broken `../Helpers/nodetool-daemon` regular file (missing migrate.bin) -> missing_asset
    {
        fs::remove(appContents / "Resources" / "modules" / "migrate.bin");
        const Json report = runProbe("helper-missing-asset");
        require(!report.at("ok").get<bool>(), "OPUS-10 helper-missing-asset must fail");
        require(report.at("code").get<int>() == static_cast<int>(Errc::NotFound), "OPUS-10 code NotFound");
        require(report.at("subject").get<std::string>() == "missing_asset",
                "OPUS-10 broken helper must surface missing_asset, got: " + report.dump());
        require(report.at("message").get<std::string>().find("was not found") == std::string::npos,
                "OPUS-10 broken helper must not fall through to 'was not found': " + report.dump());
    }

    // 4. Non-executable `../Helpers/nodetool-daemon` regular file -> not_executable
    {
        fs::permissions(helper, fs::perms::owner_read | fs::perms::owner_write);
        const Json report = runProbe("helper-not-exec");
        require(!report.at("ok").get<bool>(), "OPUS-10 helper-not-exec must fail");
        require(report.at("subject").get<std::string>() == "not_executable",
                "OPUS-10 non-executable helper must surface not_executable, got: " + report.dump());
    }

    fs::remove(helper);
#endif

    // 5. Neither `beside` nor `helper` exists -> standard "daemon_path" / "was not found"
    {
        const Json report = runProbe("absent");
        require(!report.at("ok").get<bool>(), "OPUS-10 absent must fail");
        require(report.at("subject").get<std::string>() == "daemon_path",
                "OPUS-10 absent must report daemon_path, got: " + report.dump());
        require(report.at("message").get<std::string>().find("was not found") != std::string::npos,
                "OPUS-10 absent must report 'was not found': " + report.dump());
    }

    fs::remove_all(root);
}

} // namespace

int main(int argc, char** argv) try {
    if (argc == 4 && std::string(argv[1]) == "--probe-adjacent-connect") {
        return adjacentConnectProbeMain(wire::pathFromUtf8(argv[2]), wire::pathFromUtf8(argv[3]));
    }
#if !defined(_WIN32)
    if (argc >= 2 && std::string(argv[1]) == "serve") {
        for (int i = 2; i < argc; ++i) {
            if (std::string(argv[i]) == "--env-probe-daemon") {
                return envProbeDaemonMain(argc, argv);
            }
        }
    }
#endif
    return runTests(argc, argv, {{"callback-calls-client", callbackCallsClient}, {"shutdown-from-io-callback", shutdownFromIoCallback},
                                 {"last-reference-released-in-callback", lastReferenceReleasedInCallback}, {"deadlines", deadlines},
                                 {"last-client-leaves-during-write", lastClientLeavesDuringWrite}, {"many-threads", manyThreads},
                                 {"row-write-not-repeated", rowWriteNotRepeated}, {"protocol-violation", protocolViolation},
                                 {"last-credit-for-interactive", lastCreditForInteractive},
                                 {"connection-generation-pinning", connectionGenerationPinning},
                                 {"welcome-protocol-range", welcomeProtocolRange},
                                 {"drain-extends-start-deadline", drainExtendsStartDeadline},
                                 {"script-save-rows-write-fallback", scriptSaveViaRowsWriteAndFallback},
                                 {"rows-write-retryability", rowsWriteRetryability},
                                 {"typed-sql-query", typedSqlQuery},
                                 {"script-generic-writer-defects", scriptGenericWriterDefects},
                                 {"t5-remaining-kinds-rows-write", t5RemainingKindsRowsWrite},
                                 {"sketch-rows-write-ora", sketchRowsWriteAndOraRecovery},
                                 {"t6-generic-client-ops", t6GenericClientOps},
                                 {"wave3-pass2-fixes", wave3Pass2Fixes},
                                 {"wave3-pass3-fixes", wave3Pass3Fixes},
                                 {"wave4-pass2-fixes", wave4Pass2Fixes},
                                 {"fs17-to-20-client-hardening", fs17To20ClientHardening},
                                 {"message-create-gate-hardening", messageCreateGateHardening},
                                 {"astra-nat-rt-client-regressions", astraNatRtClientRegressions},
                                 {"native-successor-validation", nativeSuccessorValidation},
                                 {"retirement-drain-and-env-fixtures", retirementDrainAndEnvFixtures},
                                 {"opus9-retire-relaunch-no-version-increase", opus9RetireRelaunchNoVersionIncrease},
                                 {"opus10-broken-adjacent-daemon-error", opus10BrokenAdjacentDaemonError},
#if !defined(_WIN32)
                                 {"runtime-folder-rules", runtimeFolderRules},
#endif
                                });
} catch (...) {
    return EXIT_FAILURE;
}
