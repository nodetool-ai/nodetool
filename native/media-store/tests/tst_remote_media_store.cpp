#include <nodetool/media/remote.h>
#include <nodetool/core/detail/thread_role.h>

#include <QCoreApplication>
#include <QHostAddress>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMessageAuthenticationCode>
#include <QNetworkProxy>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <deque>
#include <fstream>
#include <future>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
#include <stdexcept>
#include <thread>
#include <vector>

#ifndef _WIN32
#include <sys/stat.h>
#endif

using namespace nodetool;
namespace cache = nodetool::media::cache;
namespace remote = nodetool::media::remote;
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;

#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string("line ") + std::to_string(__LINE__) + ": " #x); } while (false)

namespace {

constexpr std::uint64_t kBlock = cache::kBlockSize;

std::string envelope(QJsonValue value) {
    return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", value}}}}).toJson(QJsonDocument::Compact).toStdString();
}

std::string pattern(std::size_t size, unsigned seed) {
    std::string value(size, '\0');
    std::uint32_t x = seed * 2654435761U + 1;
    for (auto& c : value) { x ^= x << 13U; x ^= x >> 17U; x ^= x << 5U; c = static_cast<char>(x); }
    return value;
}

double ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }

Result<std::string> readAt(ByteReader& reader, std::uint64_t offset, std::size_t length) {
    std::string out(length, '\0');
    std::size_t got = 0;
    while (got < length) {
        auto n = reader.read(offset + got, std::as_writable_bytes(std::span(out.data() + got, length - got)));
        if (!n) return n.error();
        if (n.value() == 0) break;
        got += n.value();
    }
    out.resize(got);
    return out;
}

// Thread-safe post queue. Only the test thread drains and invokes callbacks.
class ProgressQueue final : public Receiver {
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

// Thread-safe flags shared by fixture, server and response timers.
struct TestSignals { std::atomic<bool> hold = false, entered = false, signedOut = false; };

// Its Net thread owns every socket. The test owns and joins this thread.
class LoopbackServer final : public QThread {
public:
    LoopbackServer(std::function<remote::Response(const remote::Request&)> handler, std::shared_ptr<TestSignals> flags)
        : m_handler(std::move(handler)), m_signals(std::move(flags)) {
        auto ready = m_ready.get_future();
        start();
        m_port = ready.get();
        if (!m_port) { wait(); throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment"); }
    }
    LoopbackServer(const LoopbackServer&) = delete;
    LoopbackServer& operator=(const LoopbackServer&) = delete;
    ~LoopbackServer() override { requestInterruption(); wait(); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    void run() override {
        QTcpServer server;
        QTimer stop;
        QObject::connect(&stop, &QTimer::timeout, &server, [] {
            if (QThread::currentThread()->isInterruptionRequested()) QThread::currentThread()->quit();
        });
        stop.start(1);
        QObject::connect(&server, &QTcpServer::newConnection, &server,
            [handler = m_handler, flags = m_signals, &server] {
                while (auto* socket = server.nextPendingConnection()) {
                    QPointer<QTcpSocket> peer(socket);
                    auto buffer = std::make_shared<QByteArray>();
                    QObject::connect(socket, &QTcpSocket::readyRead, &server, [peer, buffer, handler, flags] {
                        if (!peer) return;
                        buffer->append(peer->readAll());
                        const auto end = buffer->indexOf("\r\n\r\n");
                        if (end < 0) return;
                        const auto lines = buffer->left(end).split('\n');
                        buffer->clear();
                        const auto first = lines.front().trimmed().split(' ');
                        if (first.size() != 3) { peer->abort(); return; }
                        remote::Request request;
                        request.head = first[0] == "HEAD";
                        request.url = "http://127.0.0.1:" + std::to_string(peer->localPort()) + first[1].toStdString();
                        for (const auto& line : lines) {
                            const auto colon = line.indexOf(':');
                            if (colon > 0) request.headers[line.left(colon).trimmed().toLower().toStdString()] = line.mid(colon + 1).trimmed().toStdString();
                        }
                        auto response = handler(request);
                        const bool media = QUrl(QString::fromStdString(request.url)).path().startsWith("/media/") ||
                            QUrl(QString::fromStdString(request.url)).path().startsWith("/api/assets/packages/");
                        QByteArray headers = "HTTP/1.1 " + QByteArray::number(response.status) + " Response\r\nConnection: close\r\n";
                        const auto framing = response.headers.contains("x-test-framing") ? response.headers.at("x-test-framing") : std::string{};
                        response.headers.erase("x-test-framing");
                        if (framing == "chunked") {
                            response.headers["transfer-encoding"] = "chunked";
                            response.body = QByteArray::number(qsizetype(response.body.size()), 16).toStdString() + "\r\n" + response.body + "\r\n0\r\n\r\n";
                        } else if (framing.empty() && !response.headers.contains("content-length")) {
                            response.headers["content-length"] = std::to_string(response.body.size());
                        }
                        for (const auto& [key, value] : response.headers) headers += QByteArray::fromStdString(key + ": " + value + "\r\n");
                        peer->write(headers + "\r\n");
                        if (request.head) { peer->disconnectFromHost(); return; }
                        if (!media || !flags->hold.load()) {
                            peer->write(QByteArray::fromStdString(response.body));
                            peer->disconnectFromHost();
                            return;
                        }
                        flags->entered.store(true);
                        auto* timer = new QTimer(peer); // NOLINT(cppcoreguidelines-owning-memory): parented to socket
                        QObject::connect(timer, &QTimer::timeout, peer, [peer, timer = QPointer<QTimer>(timer), flags, body = QByteArray::fromStdString(response.body)] {
                            if (!peer || !timer) return;
                            if (flags->signedOut.load()) { timer->stop(); peer->abort(); return; }
                            if (flags->hold.load()) return;
                            timer->stop(); peer->write(body); peer->disconnectFromHost();
                        });
                        timer->start(1);
                    });
                    QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
                }
            });
        if (!server.listen(QHostAddress::LocalHost, 0)) { m_ready.set_value(0); return; }
        m_ready.set_value(server.serverPort());
        exec();
    }
private:
    const std::function<remote::Response(const remote::Request&)> m_handler;
    std::shared_ptr<TestSignals> m_signals;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};

// Main test thread owns fixtures. Script calls serialize through mutex.
struct Fixture : std::enable_shared_from_this<Fixture> {
    fs::path root = fs::temp_directory_path() / ("media-remote-" + std::to_string(std::random_device{}()));
    std::mutex mutex;
    std::vector<remote::Request> requests;
    std::string mode;
    std::shared_ptr<TestSignals> flags = std::make_shared<TestSignals>();
    std::atomic<bool>& signedOut = flags->signedOut;
    std::atomic<bool>& hold = flags->hold;
    std::atomic<bool>& entered = flags->entered;
    std::string path;
    double modified = 0;
    std::string secret = std::string(64, 'a');
    std::unique_ptr<LoopbackServer> network;
    std::string base = "http://127.0.0.1:7777";
    std::atomic<bool> holdQuery = false, queryEntered = false, down = false;
    int assetLookups = 0;

    Fixture() {
        fs::create_directories(root / "data");
        fs::create_directories(root / "project");
        root = fs::canonical(root);
        path = (root / "project" / "file.media").string();
        std::ofstream(path) << "media";
        auto opened = detail::openFile(path); CHECK(opened);
        modified = std::trunc(opened.value().modifiedAt);
        std::ofstream(root / "data" / "server.instance.json") << "{\"secret\":\"" << secret << "\",\"schema_version\":\"test\"}";
#ifndef _WIN32
        ::chmod((root / "data" / "server.instance.json").c_str(), 0600);
#endif
    }
    void startNetwork() {
        network = std::make_unique<LoopbackServer>([weak = weak_from_this()](const remote::Request& request) {
            if (auto fixture = weak.lock()) return fixture->serve(request);
            return remote::Response{500, {}, {}};
        }, flags);
        base = network->base();
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { network.reset(); std::error_code ec; fs::remove_all(root, ec); }

    remote::Response serve(const remote::Request& request) {
        std::lock_guard lock(mutex);
        requests.push_back(request);
        const QUrl url(QString::fromStdString(request.url));
        remote::Response response{200, {}, {}};
        if (url.path() == "/ready") {
            const auto folder = mode == "different" ? (root / "other").string() : fs::canonical(root / "data").string();
            const auto nonce = QByteArray::fromStdString(request.headers.at("x-nodetool-folder-nonce"));
            const auto folderKey = QMessageAuthenticationCode::hash("folder-v1", QByteArray::fromStdString(secret), QCryptographicHash::Sha256);
            auto proof = QMessageAuthenticationCode::hash(nonce + "\n" + QByteArray::fromStdString(folder), folderKey, QCryptographicHash::Sha256).toHex();
            if (mode == "forged") proof[0] = proof[0] == '0' ? '1' : '0';
            if (mode == "replay") proof = QMessageAuthenticationCode::hash("old-nonce\n" + QByteArray::fromStdString(folder), folderKey, QCryptographicHash::Sha256).toHex();
            if (mode != "forwarded") {
                response.headers["x-nodetool-folder-path"] = QUrl::toPercentEncoding(QString::fromStdString(folder)).toStdString();
                response.headers["x-nodetool-folder-proof"] = "v1 " + proof.toStdString();
            }
        } else if (url.path() == "/trpc/assets.get") {
            auto id = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object().value("id").toString();
            ++assetLookups;
            if (mode == "offline-once" && assetLookups == 1) response = {503, {}, {}};
            else if (mode == "wrong-server") response = {409, {}, "{\"error\":{\"message\":\"other server\",\"data\":{\"code\":\"WRONG_SERVER\"}}}"};
            else if (id == "missing") response = {404, {}, "{\"error\":{\"message\":\"missing\",\"data\":{\"code\":\"NOT_FOUND\"}}}"};
            else response.body = envelope(QJsonObject{{"id", id}, {"updated_at", "v1"}, {"size", 5}, {"get_url", "/media/" + id}, {"content_type", "video/mp4"},
                {"proxy_status", "ready"}, {"proxy_url", "/media/proxy?v=p1"}, {"thumb_url", "/media/thumb"}});
        } else if (url.path() == "/trpc/storage.localPaths") {
            auto input = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object().value("uris").toArray();
            CHECK(input.size() <= 200);
            QJsonArray rows;
            for (const auto& uri : input) rows.push_back(QJsonObject{{"uri", uri}, {"path", QString::fromStdString(path)}, {"size", 5}, {"modified_at", modified}});
            response.body = envelope(QJsonObject{{"uris", rows}, {"asset_ids", QJsonArray{}}});
        } else if (request.head) response.headers = {{"etag", "package-v1"}, {"content-length", "5"}};
        else {
            response.body = mode == "truncated" ? "med" : mode == "wrong-size" ? "toolong" : "media";
            response.headers["content-length"] = mode == "wrong-size" ? std::to_string(response.body.size()) : "5";
            if (mode == "failed") response.status = 404;
            if ((mode == "unframed" || mode == "chunked") && url.path() == "/media/thumb") {
                response.headers.erase("content-length");
                response.headers["x-test-framing"] = mode;
            }
            if (mode == "retry" && std::count_if(requests.begin(), requests.end(), [](const auto& seen) {
                    return QUrl(QString::fromStdString(seen.url)).path().startsWith("/media/");
                }) == 1) response.status = 503;
        }
        return response;
    }

    std::size_t count(const std::string& prefix) {
        std::lock_guard lock(mutex);
        return static_cast<std::size_t>(std::count_if(requests.begin(), requests.end(), [&](const auto& request) {
            return !request.head && QUrl(QString::fromStdString(request.url)).path().toStdString().starts_with(prefix);
        }));
    }

    std::uint64_t cached() {
        std::uint64_t total = 0;
        if (fs::exists(root / "cache")) {
            for (const auto& entry : fs::recursive_directory_iterator(root / "cache")) {
                if (entry.is_regular_file() && entry.path().extension() == ".media") total += entry.file_size();
            }
        }
        return total;
    }
};

// Thread-safe admission. Dedicated test lane acts as the socket-free Net surface.
class InProcess final : public remote::Transport {
public:
    explicit InProcess(Fixture& fixture) : m_fixture(fixture.shared_from_this()) {}
    void send(remote::Request request, remote::Sink sink, remote::Reply reply, std::stop_token stop) override {
        auto fixture = m_fixture;
        const auto priority = request.priority;
        (void)m_lane.post(priority, [fixture, request = std::move(request), sink = std::move(sink), reply = std::move(reply), stop](std::stop_token laneStop) {
            if (fixture->down) { reply(Error{Errc::Offline, "connection refused", {}, true}); return; }
            if (request.url.find("/trpc/") != std::string::npos && fixture->holdQuery) {
                fixture->queryEntered = true;
                while (fixture->holdQuery && !stop.stop_requested() && !laneStop.stop_requested()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            auto response = fixture->serve(request);
            if (request.accept && response.status >= 200 && response.status < 300) {
                if (!request.accept(response.status, response.headers)) {
                    reply(detail::cancelled());
                    return;
                }
            }
            if (sink && response.status == 200) {
                fixture->entered = true;
                while (fixture->hold && !stop.stop_requested() && !laneStop.stop_requested() && !fixture->signedOut) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                if (stop.stop_requested() || laneStop.stop_requested()) { reply(detail::cancelled()); return; }
                if (fixture->signedOut) { reply(Error{Errc::SignedOut, "signed out", {}}); return; }
                auto body = std::move(response.body);
                response.body.clear();
                std::vector<std::byte> bytes(body.size());
                std::memcpy(bytes.data(), body.data(), body.size());
                sink(Bytes(std::move(bytes)), [reply, response = std::move(response)](Result<void> written) {
                    reply(written ? Result<remote::Response>(response) : Result<remote::Response>(written.error()));
                });
            } else reply(std::move(response));
        });
    }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override { return m_lane.shutdown(deadline); }
private:
    std::shared_ptr<Fixture> m_fixture;
    Lane m_lane{2};
};

std::unique_ptr<MediaStore> makeStore(Fixture& fixture, MediaGrants grants = MediaGrants{"", "", true, true, {}}, bool proof = false,
                                      remote::Authorizer auth = {}, unsigned workThreads = 0) {
    remote::Options options;
    options.baseUrl = fixture.base;
    options.cacheRoot = fixture.root / "cache";
    options.sharedFolders = {proof ? fixture.root / "data" : fixture.root / "missing"};
    if (!fixture.network) options.transport = std::make_unique<InProcess>(fixture);
    options.authorizer = std::move(auth);
    options.accountKey = "stable-account";
    options.workThreads = workThreads;
    auto opened = remote::open(std::move(options), std::move(grants));
    CHECK(opened);
    return std::move(opened).value();
}

MediaRef asset(std::string id = "asset") { return {MediaRef::Kind::Asset, std::move(id)}; }
MediaRequest original() { return {MediaUse::Export, Priority::Interactive}; }

MediaLease acquire(MediaStore& store, MediaRef ref = asset(), MediaRequest request = original()) {
    auto result = std::move(store.acquire(std::move(ref), request)).wait();
    CHECK(result);
    return std::move(result).value();
}

void complete(MediaLease& lease) { CHECK(std::move(lease.whenComplete()).wait()); }

std::string readBytes(MediaLease& lease) {
    auto reader = lease.openReader();
    std::array<std::byte, 8> buffer{};
    auto result = reader->read(0, buffer);
    CHECK(result);
    return {reinterpret_cast<const char*>(buffer.data()), result.value()}; // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): ASCII test bytes
}

void waitEntered(Fixture& fixture) {
    const auto deadline = Clock::now() + std::chrono::seconds(3);
    while (!fixture.entered && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    CHECK(fixture.entered);
}

void runProtocol(const std::string& test, bool loopback) {
    auto owner = std::make_shared<Fixture>();
    auto& fixture = *owner;
    if (loopback) fixture.startNetwork();
    if (test == "grants") {
        auto allowed = makeStore(fixture, {"", "", true, true, {fixture.root}});
        for (const auto& ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto warm = acquire(*allowed, ref); complete(warm);
        }
        CHECK(allowed->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto denied = makeStore(fixture, {});
        const auto before = fixture.requests.size();
        for (auto ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto acquired = std::move(denied->acquire(ref, original())).wait(); CHECK(!acquired && acquired.error().code == Errc::NotGranted);
            auto resolved = std::move(denied->resolve(std::span(&ref, 1))).wait(); CHECK(resolved);
            denied->prefetch(ref, original());
        }
        CHECK(denied->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(fixture.requests.size() == before);
    } else if (test == "file") {
        std::atomic<unsigned> authorizations = 0;
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}}, true,
            [&](std::stop_token) -> Result<remote::Authorization> {
                ++authorizations;
                return Error{Errc::Offline, "server is offline", {}};
            });
        const auto ref = MediaRef{MediaRef::Kind::File, fixture.path};
        CHECK(std::move(opened->resolve(std::span(&ref, 1))).wait());
        auto lease = acquire(*opened, ref); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 0);
        CHECK(opened->compatibilityPath(lease) == fixture.path);
        CHECK(authorizations == 0); CHECK(fixture.count("/") == 0);
    } else if (test == "file-alias") {
        fs::create_directory_symlink(fixture.root / "project", fixture.root / "alias");
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto lease = acquire(*opened, MediaRef{MediaRef::Kind::File, (fixture.root / "alias" / "file.media").string()}); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 0);
    } else if (test == "file-missing") {
        auto opened = makeStore(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto missing = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone.media").string()}, original())).wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto outside = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "other" / "gone.media").string()}, original())).wait();
        CHECK(!outside && outside.error().code == Errc::NotGranted);
        auto escape = std::move(opened->acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone" / ".." / ".." / "data" / "server.instance.json").string()}, original())).wait();
        CHECK(!escape && escape.error().code == Errc::NotGranted);
    } else if (test == "grant-batch") {
        auto opened = makeStore(fixture, {"", "", true, false, {}});
        const std::vector<MediaRef> refs{asset("allowed"), MediaRef{MediaRef::Kind::File, fixture.path}, MediaRef{MediaRef::Kind::Package, "package://base/file"}};
        CHECK(std::move(opened->resolve(refs)).wait());
        auto file = std::move(opened->acquire(refs[1], original())).wait();
        CHECK(!file && file.error().code == Errc::NotGranted && file.error().subject == "mediaRoots");
        auto package = std::move(opened->acquire(refs[2], original())).wait();
        CHECK(!package && package.error().code == Errc::NotGranted && package.error().subject == "readPackageMedia");
        auto lease = acquire(*opened, refs[0]); complete(lease);
        CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "transient") {
        fixture.mode = "offline-once";
        auto opened = makeStore(fixture);
        auto first = std::move(opened->acquire(asset(), original())).wait(); CHECK(!first && first.error().code == Errc::Offline);
        auto lease = acquire(*opened); complete(lease); CHECK(readBytes(lease) == "media");
        for (int i = 0; i != 2; ++i) { auto missing = std::move(opened->acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound); }
        CHECK(fixture.count("/trpc/assets.get") == 3);
    } else if (test == "reprove") {
        for (const std::string trigger : {"down", "wrong-server"}) {
            fixture.mode.clear();
            auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
            const auto proofs = fixture.count("/ready"); const auto bytes = fixture.cached();
            auto local = acquire(*opened, asset(trigger + "-local")); complete(local);
            CHECK(fixture.count("/ready") == proofs + 1); CHECK(fixture.cached() == bytes);
            if (trigger == "down") fixture.down = true; else fixture.mode = trigger;
            auto failed = std::move(opened->acquire(asset(trigger + "-failed"), original())).wait(); CHECK(!failed);
            fixture.down = false; fixture.mode = "different";
            auto moved = acquire(*opened, asset(trigger + "-moved")); complete(moved); CHECK(readBytes(moved) == "media");
            CHECK(fixture.count("/ready") == proofs + 2); CHECK(fixture.cached() == bytes + 5);
            CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        }
    } else if (test == "shed") {
        struct Gate { std::mutex mutex; std::condition_variable changed; bool closed = false; unsigned blocked = 0; };
        auto gate = std::make_shared<Gate>();
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [gate](std::stop_token) -> Result<remote::Authorization> {
            return remote::Authorization{"token", [gate] {
                std::unique_lock lock(gate->mutex);
                if (!gate->closed || detail::threadRole() != ThreadRole::HostLane) return false;
                ++gate->blocked; gate->changed.notify_all();
                gate->changed.wait(lock, [&] { return !gate->closed; });
                --gate->blocked;
                return false;
            }};
        });
        auto open = [&] { { std::lock_guard lock(gate->mutex); gate->closed = false; } gate->changed.notify_all(); };
        auto warm = acquire(*opened, asset("warm")); complete(warm);
        fixture.holdQuery = true;
        auto pending = opened->acquire(asset("held"), original());
        const auto deadline = Clock::now() + std::chrono::seconds(3);
        while (!fixture.queryEntered && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        CHECK(fixture.queryEntered);
        { std::lock_guard lock(gate->mutex); gate->closed = true; }
        std::vector<Op<MediaLease>> flood;
        const auto threads = Lane::workThreads();
        for (unsigned i = 0; i != threads; ++i) {
            flood.push_back(opened->acquire(asset("warm"), original()));
            std::unique_lock lock(gate->mutex);
            CHECK(gate->changed.wait_for(lock, std::chrono::seconds(3), [&] { return gate->blocked == i + 1; }));
        }
        for (int i = 0; i != 1024; ++i) flood.push_back(opened->acquire(asset("warm"), original()));
        auto shed = std::move(opened->acquire(asset("warm"), original())).wait();
        fixture.holdQuery = false;
        auto held = std::async(std::launch::async, [pending = std::move(pending)]() mutable { return std::move(pending).wait(); });
        const bool answered = held.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
        open();
        if (!answered) (void)opened->shutdown(Clock::now() + std::chrono::seconds(1));
        CHECK(!shed && shed.error().code == Errc::Busy);
        CHECK(answered);
        auto lost = held.get(); CHECK(!lost && lost.error().code == Errc::Busy);
        for (auto& op : flood) (void)std::move(op).wait();
        auto retried = acquire(*opened, asset("held")); complete(retried); CHECK(readBytes(retried) == "media");
    } else if (test == "disk-errors") {
        auto opened = makeStore(fixture);
        auto warm = acquire(*opened, asset("warm")); complete(warm);
        fs::path account;
        for (const auto& entry : fs::recursive_directory_iterator(fixture.root / "cache")) if (entry.path().filename() == ".parts") account = entry.path().parent_path();
        CHECK(!account.empty()); std::ofstream(account / "asset") << "blocking-directory";
        auto result = std::move(opened->acquire(asset(), original())).wait();
        CHECK(!result && result.error().code == Errc::Internal);
        fs::create_directories(fixture.root / "cache" / "locked" / "inner");
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::none);
        auto other = acquire(*opened, asset("other")); auto published = std::move(other.whenComplete()).wait();
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::owner_all);
        CHECK(published); CHECK(readBytes(other) == "media"); CHECK(readBytes(warm) == "media");
    } else if (test == "errors" || test == "batch") {
        auto opened = makeStore(fixture, {"", "", true, true, {}}, test == "batch"); std::vector<MediaRef> refs;
        for (int i = 0; i != 205; ++i) refs.push_back(asset(std::to_string(i)));
        refs.push_back(asset("missing")); CHECK(std::move(opened->resolve(refs)).wait());
        CHECK(fixture.count("/media/") == 0);
        auto missing = std::move(opened->acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound);
        auto lease = acquire(*opened); complete(lease); CHECK(readBytes(lease) == "media");
    } else if (test == "forwarded" || test == "different" || test == "forged" || test == "replay") {
        fixture.mode = test;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
        auto lease = acquire(*opened, asset(test)); complete(lease); CHECK(readBytes(lease) == "media");
        CHECK(fixture.count("/media/") >= 1);
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(fixture.cached() == 5);
    } else if (test == "project" || test == "linked" || test == "proxy" || test == "symlink" || test == "swapped") {
        if (test == "linked") { fixture.path = (fixture.root / "linked.media").string(); std::ofstream(fixture.path) << "media"; fixture.modified = std::trunc(detail::openFile(fixture.path).value().modifiedAt); }
#ifndef _WIN32
        if (test == "symlink") { fs::create_symlink(fixture.path, fixture.root / "data" / "escape"); fixture.path = (fixture.root / "data" / "escape").string(); }
#endif
        auto opened = makeStore(fixture, {"", "", true, true, {}}, true);
        auto ref = asset(); CHECK(std::move(opened->resolve(std::span(&ref, 1))).wait());
        if (test == "swapped") { fs::rename(fixture.path, fixture.path + ".old"); std::ofstream(fixture.path) << "other"; fs::last_write_time(fixture.path, fs::last_write_time(fixture.path) + std::chrono::seconds(2)); }
        auto lease = acquire(*opened, asset(), test == "proxy" ? MediaRequest{} : original()); complete(lease);
        CHECK(readBytes(lease) == "media");
        CHECK(fixture.cached() == ((test == "symlink" || test == "swapped") ? 5 : 0));
        if (test == "proxy") CHECK(lease.variant() == MediaVariant::Proxy);
    } else if (test == "truncated" || test == "wrong-size" || test == "failed") {
        fixture.mode = test;
        auto opened = makeStore(fixture); auto lease = acquire(*opened, asset(test));
        CHECK(!std::move(lease.whenComplete()).wait());
        CHECK(fixture.cached() == 0);
    } else if (test == "dedup") {
        fixture.hold = true; auto opened = makeStore(fixture);
        auto one = opened->acquire(asset(), original()); auto two = opened->acquire(asset(), original());
        auto first = std::move(one).wait(); auto second = std::move(two).wait(); CHECK(first && second);
        waitEntered(fixture); CHECK(!first.value().complete());
        fixture.hold = false; complete(first.value()); complete(second.value());
        CHECK(fixture.count("/media/") == 1); CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "cancel" || test == "shutdown" || test == "request-stop-read") {
        fixture.hold = true; auto opened = makeStore(fixture); auto lease = acquire(*opened); waitEntered(fixture);
        auto reader = lease.openReader(); std::promise<void> entered; std::stop_source stop;
        auto blocked = std::async(std::launch::async, [&] { std::array<std::byte, 5> bytes{}; entered.set_value(); return reader->read(0, bytes, stop.get_token()); });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = Clock::now();
        if (test == "request-stop-read") opened->requestStop();
        else if (test == "cancel") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        auto result = blocked.get(); CHECK(!result); CHECK(Clock::now() - start < std::chrono::milliseconds(20));
        fixture.hold = false;
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto pending = std::move(opened->acquire(asset(), original())).wait(); CHECK(!pending);
    } else if (test == "wait" || test == "shutdown-wait" || test == "request-stop-wait") {
        std::promise<void> authorizing;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            authorizing.set_value();
            std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
            (void)wake.wait(lock, stop, [] { return false; });
            return detail::cancelled();
        });
        auto pending = opened->acquire(asset(), original());
        authorizing.get_future().wait();
        std::stop_source stop;
        std::promise<void> entered;
        auto blocked = std::async(std::launch::async, [pending = std::move(pending), &stop, &entered]() mutable {
            entered.set_value(); return std::move(pending).wait(stop.get_token());
        });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = Clock::now();
        if (test == "request-stop-wait") opened->requestStop();
        else if (test == "wait") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        CHECK(!blocked.get());
        CHECK(Clock::now() - start < std::chrono::milliseconds(20));
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "refresh-background") {
        std::atomic<bool> trigger = false; std::promise<void> refreshing;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return remote::Authorization{"token", {}};
        }, 2);
        fixture.hold = true; auto lease = acquire(*opened, asset(), {MediaUse::Export, Priority::Background}); waitEntered(fixture);
        trigger = true; auto other = opened->acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = Clock::now(); fixture.hold = false; complete(lease);
        CHECK(Clock::now() - start < std::chrono::milliseconds(300));
        CHECK(std::move(other).wait());
    } else if (test == "unframed" || test == "chunked") {
        fixture.mode = test;
        auto opened = makeStore(fixture); auto lease = acquire(*opened, asset(), {MediaUse::Thumbnail, Priority::Interactive});
        auto done = std::move(lease.whenComplete()).wait();
        if (test == "chunked") { CHECK(done); CHECK(readBytes(lease) == "media"); CHECK(fixture.cached() == 5); }
        else { CHECK(!done); CHECK(fixture.cached() == 0); }
    } else if (test == "refresh") {
        std::atomic<int> calls = 0;
        std::promise<void> refreshing; std::atomic<bool> trigger = false;
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<remote::Authorization> {
            CHECK(detail::threadRole() == ThreadRole::HostLane); ++calls;
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return remote::Authorization{"rotated-" + std::to_string(calls.load()), [&] { return fixture.signedOut.load(); }};
        });
        fixture.hold = true; auto lease = acquire(*opened); waitEntered(fixture);
        trigger = true; auto other = opened->acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = Clock::now(); fixture.hold = false; complete(lease);
        CHECK(Clock::now() - start < std::chrono::milliseconds(300));
        const auto before = std::string(lease.cacheKey()); auto next = std::move(other).wait(); CHECK(next); complete(next.value());
        CHECK(before.substr(0, before.find("/asset/")) == std::string(next.value().cacheKey()).substr(0, std::string(next.value().cacheKey()).find("/other/")));
        CHECK(calls >= 3);
    } else if (test == "signout") {
        auto opened = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<remote::Authorization> { return remote::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto lease = acquire(*opened); complete(lease); CHECK(fixture.cached() == 5);
        fixture.signedOut = true;
        auto denied = std::move(opened->acquire(asset(), original())).wait(); CHECK(!denied && denied.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0); CHECK(!lease.openReader()->read(0, std::span<std::byte>{}));
        CHECK(opened->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        fixture.signedOut = false; fixture.entered = false; fixture.hold = true;
        auto running = makeStore(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<remote::Authorization> { return remote::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto pending = acquire(*running); waitEntered(fixture); fixture.signedOut = true;
        auto failed = std::move(pending.whenComplete()).wait(); CHECK(!failed && failed.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0);
    } else if (test == "priority") {
        auto transport = remote::makeQtTransport(1);
        std::promise<void> initial, background, normal, interactive;
        fixture.hold = true;
        transport->send({fixture.base + "/media/first", {}, Priority::Default}, {}, [&](Result<remote::Response> result) { CHECK(result); initial.set_value(); }, {});
        waitEntered(fixture);
        transport->send({fixture.base + "/media/background", {}, Priority::Background}, {}, [&](Result<remote::Response> result) { CHECK(result); background.set_value(); }, {});
        transport->send({fixture.base + "/media/default", {}, Priority::Default}, {}, [&](Result<remote::Response> result) { CHECK(result); normal.set_value(); }, {});
        transport->send({fixture.base + "/media/interactive", {}, Priority::Interactive}, {}, [&](Result<remote::Response> result) { CHECK(result); interactive.set_value(); }, {});
        fixture.hold = false;
        initial.get_future().wait(); interactive.get_future().wait(); normal.get_future().wait(); background.get_future().wait();
        CHECK(fixture.requests.size() == 4);
        CHECK(fixture.requests[1].url.ends_with("/interactive")); CHECK(fixture.requests[2].url.ends_with("/default")); CHECK(fixture.requests[3].url.ends_with("/background"));
        CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "retry") {
        fixture.mode = "retry";
        auto opened = makeStore(fixture); auto lease = acquire(*opened); complete(lease);
        CHECK(readBytes(lease) == "media"); CHECK(fixture.count("/media/") == 2);
        CHECK(fixture.cached() == 5);
    } else if (test == "progress") {
        auto opened = makeStore(fixture);
        auto receiver = std::make_shared<ProgressQueue>();
        std::vector<MediaProgress> updates;
        auto watch = opened->watchProgress(receiver, [&](const MediaProgress& progress) {
            CHECK(receiver->isCurrentThread()); updates.push_back(progress);
        });
        auto lease = acquire(*opened); complete(lease); receiver->drain();
        CHECK(!updates.empty()); CHECK(updates.back().cacheKey == lease.cacheKey());
        CHECK(updates.back().present == 5 && updates.back().size == 5);
        updates.clear(); auto hit = acquire(*opened); complete(hit);
        watch = Subscription{}; receiver->drain(); CHECK(updates.empty());
    } else if (test == "variants" || test == "transfer") {
        auto opened = makeStore(fixture);
        auto picture = acquire(*opened, asset(), {}); complete(picture); CHECK(picture.variant() == MediaVariant::Proxy);
        auto audio = acquire(*opened, asset(), {MediaUse::Audio}); complete(audio); CHECK(audio.variant() == MediaVariant::Original);
        auto thumbnail = acquire(*opened, asset(), {MediaUse::Thumbnail}); complete(thumbnail); CHECK(thumbnail.variant() == MediaVariant::Thumbnail);
        CHECK(audio.contentType() == "video/mp4"); CHECK(picture.contentType().empty()); CHECK(thumbnail.contentType().empty());
        auto package = acquire(*opened, {MediaRef::Kind::Package, "package://base/folder/file name"}); complete(package); CHECK(package.variant() == MediaVariant::Package);
        CHECK(fixture.cached() == 20);
    } else if (test == "net-closed") {
        auto transport = remote::makeQtTransport(1);
        CHECK(transport->shutdown(Clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        std::promise<Result<remote::Response>> replied;
        transport->send({fixture.base + "/media/closed", {}, Priority::Default}, {}, [&](Result<remote::Response> result) { replied.set_value(std::move(result)); }, {});
        auto result = replied.get_future().get();
        CHECK(!result && result.error().code == Errc::Cancelled && !result.error().retryable);
    } else throw std::runtime_error("unknown protocol case");
}

// ---------------- Ranged partial loopback tests ----------------

struct RangeOrigin {
    std::mutex mutex;
    std::string body;
    std::string etag = "\"v1\"";
    bool ranges = true;
    std::size_t cut = SIZE_MAX;
    int refuse = 0;
    unsigned requests = 0;
    std::vector<std::string> rangeHeaders;
    bool hold = false;
};

remote::Response serveRange(RangeOrigin& origin, const remote::Request& request) {
    std::lock_guard lock(origin.mutex);
    ++origin.requests;
    const auto path = QUrl(QString::fromStdString(request.url)).path().toStdString();
    remote::Response response;
    if (path == "/media/expired" || (origin.refuse > 0 && origin.refuse--)) { response.status = 403; return response; }
    if (!origin.etag.empty()) response.headers["etag"] = origin.etag;
    const auto match = request.headers.find("if-match");
    if (match != request.headers.end() && match->second != origin.etag) { response.status = 412; return response; }
    std::size_t first = 0, last = origin.body.size() - 1;
    const auto range = request.headers.find("range");
    origin.rangeHeaders.push_back(range == request.headers.end() ? std::string{} : range->second);
    if (origin.ranges && range != request.headers.end()) {
        const auto& text = range->second;
        const auto dash = text.find('-');
        first = std::stoull(text.substr(6, dash - 6));
        last = std::min<std::size_t>(std::stoull(text.substr(dash + 1)), origin.body.size() - 1);
        response.status = 206;
        response.headers["content-range"] = "bytes " + std::to_string(first) + "-" + std::to_string(last) + "/" + std::to_string(origin.body.size());
    } else response.status = 200;
    response.body = origin.body.substr(first, last - first + 1);
    response.headers["content-length"] = std::to_string(response.body.size());
    if (origin.cut < response.body.size()) response.body.resize(std::exchange(origin.cut, SIZE_MAX));
    return response;
}

struct RangeFixture {
    fs::path dir = fs::temp_directory_path() / ("media-range-loopback-" + std::to_string(std::random_device{}()));
    std::shared_ptr<RangeOrigin> origin = std::make_shared<RangeOrigin>();
    LoopbackServer http{[origin = origin](const remote::Request& request) { return serveRange(*origin, request); }, std::make_shared<TestSignals>()};
    std::unique_ptr<remote::Transport> transport = remote::makeQtTransport(6);
    std::shared_ptr<cache::RangeScheduler> scheduler = std::make_shared<cache::RangeScheduler>(6);
    RangeFixture() { fs::create_directories(dir); }
    RangeFixture(const RangeFixture&) = delete;
    RangeFixture& operator=(const RangeFixture&) = delete;
    ~RangeFixture() { std::error_code error; fs::remove_all(dir, error); }
    std::shared_ptr<cache::Partial> open(const std::string& path = "/media/a", std::function<Result<std::string>(std::stop_token)> refresh = {},
                                         std::function<void()> onSequential = {}) {
        cache::PartialOptions options;
        options.part = dir / "a.part";
        options.final = dir / "a.media";
        options.key = "a";
        options.fill = false;
        options.fetcher = remote::makeRangeFetcher(*transport, http.base() + path, {}, std::move(refresh));
        options.scheduler = scheduler;
        options.onSequentialOrigin = std::move(onSequential);
        auto entry = cache::Partial::open(std::move(options));
        CHECK(entry);
        return entry.value();
    }
    unsigned requests() { std::lock_guard lock(origin->mutex); return origin->requests; }
};

class ThrottledServer final : public QThread {
public:
    ThrottledServer(std::shared_ptr<RangeOrigin> origin, double bandwidth) : m_origin(std::move(origin)), m_bandwidth(bandwidth) {
        auto ready = m_ready.get_future(); start(); m_port = ready.get();
        if (!m_port) { wait(); throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment"); }
    }
    ThrottledServer(const ThrottledServer&) = delete;
    ThrottledServer& operator=(const ThrottledServer&) = delete;
    ~ThrottledServer() override { requestInterruption(); wait(); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    void run() override {
        QTcpServer server;
        struct Pending { QPointer<QTcpSocket> socket; QByteArray data; qsizetype sent = 0; };
        std::deque<std::shared_ptr<Pending>> sending;
        QTimer tick;
        auto last = Clock::now();
        QObject::connect(&tick, &QTimer::timeout, &server, [&] {
            if (isInterruptionRequested()) { quit(); return; }
            const auto now = Clock::now();
            auto budget = static_cast<qsizetype>(m_bandwidth * std::chrono::duration<double>(now - last).count());
            last = now;
            { std::lock_guard lock(m_origin->mutex); if (m_origin->hold) return; }
            while (budget > 0 && !sending.empty()) {
                const auto share = std::max<qsizetype>(1, budget / static_cast<qsizetype>(sending.size()));
                for (auto it = sending.begin(); it != sending.end() && budget > 0;) {
                    auto& item = **it;
                    if (!item.socket) { it = sending.erase(it); continue; }
                    const auto size = std::min({share, budget, item.data.size() - item.sent});
                    item.socket->write(item.data.constData() + item.sent, size);
                    item.sent += size; budget -= size;
                    if (item.sent == item.data.size()) { item.socket->disconnectFromHost(); it = sending.erase(it); }
                    else ++it;
                }
            }
        });
        tick.start(2);
        QObject::connect(&server, &QTcpServer::newConnection, &server, [&] {
            while (auto* socket = server.nextPendingConnection()) {
                QPointer<QTcpSocket> peer(socket);
                auto buffer = std::make_shared<QByteArray>();
                QObject::connect(socket, &QTcpSocket::readyRead, &server, [&, peer, buffer] {
                    if (!peer) return;
                    buffer->append(peer->readAll());
                    const auto end = buffer->indexOf("\r\n\r\n");
                    if (end < 0) return;
                    const auto lines = buffer->left(end).split('\n');
                    buffer->clear();
                    const auto first = lines.front().trimmed().split(' ');
                    if (first.size() != 3) { peer->abort(); return; }
                    remote::Request request;
                    request.url = base() + first[1].toStdString();
                    for (const auto& line : lines) {
                        const auto colon = line.indexOf(':');
                        if (colon > 0) request.headers[line.left(colon).trimmed().toLower().toStdString()] = line.mid(colon + 1).trimmed().toStdString();
                    }
                    const QUrl url(QString::fromStdString(request.url));
                    remote::Response response;
                    if (url.path() == "/trpc/assets.get") {
                        const auto id = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object().value("id").toString();
                        std::size_t size = 0;
                        { std::lock_guard lock(m_origin->mutex); size = m_origin->body.size(); }
                        const QJsonObject assetObj{{"id", id}, {"updated_at", "v1"}, {"size", double(size)}, {"get_url", "/media/" + id}, {"content_type", "video/mp4"}};
                        response.status = 200;
                        response.body = QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", assetObj}}}}).toJson(QJsonDocument::Compact).toStdString();
                    } else if (url.path().startsWith("/media/")) response = serveRange(*m_origin, request);
                    else response.status = 404;
                    QByteArray head = "HTTP/1.1 " + QByteArray::number(response.status) + " Response\r\nConnection: close\r\n";
                    if (!response.headers.contains("content-length")) response.headers["content-length"] = std::to_string(response.body.size());
                    for (const auto& [key, value] : response.headers) head += QByteArray::fromStdString(key + ": " + value + "\r\n");
                    peer->write(head + "\r\n");
                    if (m_bandwidth <= 0 || !url.path().startsWith("/media/")) { peer->write(QByteArray::fromStdString(response.body)); peer->disconnectFromHost(); return; }
                    sending.push_back(std::make_shared<Pending>(Pending{peer, QByteArray::fromStdString(response.body)}));
                });
                QObject::connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
            }
        });
        if (!server.listen(QHostAddress::LocalHost, 0)) { m_ready.set_value(0); return; }
        m_ready.set_value(server.serverPort());
        exec();
    }
private:
    const std::shared_ptr<RangeOrigin> m_origin;
    const double m_bandwidth;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};

struct RemoteRangeStoreFixture {
    fs::path dir = fs::temp_directory_path() / ("media-remote-range-" + std::to_string(std::random_device{}()));
    std::shared_ptr<RangeOrigin> origin = std::make_shared<RangeOrigin>();
    std::unique_ptr<ThrottledServer> http;
    std::unique_ptr<MediaStore> store;
    RemoteRangeStoreFixture(std::string body, double bandwidth) {
        fs::create_directories(dir);
        origin->body = std::move(body);
        http = std::make_unique<ThrottledServer>(origin, bandwidth);
        remote::Options options;
        options.baseUrl = http->base();
        options.cacheRoot = dir / "cache";
        options.accountKey = "account";
        auto opened = remote::open(std::move(options), MediaGrants{"", "", true, true, {}});
        CHECK(opened);
        store = std::move(opened).value();
    }
    RemoteRangeStoreFixture(const RemoteRangeStoreFixture&) = delete;
    RemoteRangeStoreFixture& operator=(const RemoteRangeStoreFixture&) = delete;
    ~RemoteRangeStoreFixture() {
        if (store) (void)store->shutdown(Clock::now() + std::chrono::seconds(2));
        store.reset();
        http.reset();
        std::error_code error;
        fs::remove_all(dir, error);
    }
    MediaLease acquireClip(const std::string& id, MediaUse use = MediaUse::Picture) {
        auto lease = std::move(store->acquire({MediaRef::Kind::Asset, id}, {use, Priority::Interactive})).wait();
        CHECK(lease);
        return std::move(lease).value();
    }
    std::vector<std::string> ranges() { std::lock_guard lock(origin->mutex); return origin->rangeHeaders; }
    std::vector<fs::path> partFiles() {
        std::vector<fs::path> found;
        for (const auto& entry : fs::recursive_directory_iterator(dir / "cache")) {
            if (entry.is_regular_file() && entry.path().filename().string().find(".part") != std::string::npos &&
                entry.path().filename().string().find(".lock") == std::string::npos) found.push_back(entry.path());
        }
        return found;
    }
};

void runRangeLoopback(const std::string& test) {
    if (test == "loopback-range-replace") {
        RangeFixture f;
        f.origin->body = pattern(4 * kBlock, 1);
        const auto old = f.origin->body;
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto first = readAt(*reader, 0, 1000);
        CHECK(first && first.value() == old.substr(0, 1000));
        { std::lock_guard lock(f.origin->mutex); f.origin->body = pattern(old.size(), 2); f.origin->etag = "\"v2\""; }
        auto later = readAt(*reader, 3 * kBlock, 1000);
        CHECK(!later && later.error().code == Errc::Conflict);
        reader.reset(); entry->stop(); entry.reset();
        fs::remove(f.dir / "a.part");
        auto fresh = f.open();
        auto again = fresh->lease().openReader();
        auto value = readAt(*again, 3 * kBlock, 1000);
        CHECK(value && value.value() == f.origin->body.substr(3 * kBlock, 1000));
    } else if (test == "loopback-range-no-validator") {
        RangeFixture f;
        f.origin->body = pattern(3 * kBlock + 17, 3);
        f.origin->etag.clear();
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, kBlock + 5, 5000);
        CHECK(value && value.value() == f.origin->body.substr(kBlock + 5, 5000));
        CHECK(entry->stats().sequential);
        CHECK(f.requests() == 2);
    } else if (test == "loopback-range-ignores-range") {
        RangeFixture f;
        f.origin->body = pattern(5 * kBlock, 4);
        f.origin->ranges = false;
        std::atomic<int> marked = 0;
        auto entry = f.open("/media/a", {}, [&] { ++marked; });
        auto lease = entry->lease();
        auto reader = lease.openReader();
        auto value = readAt(*reader, 4 * kBlock, 4096);
        CHECK(value && value.value() == f.origin->body.substr(4 * kBlock, 4096));
        CHECK(lease.whenComplete().wait());
        CHECK(f.requests() == 1);
        CHECK(marked == 1);
    } else if (test == "loopback-range-short-body") {
        RangeFixture f;
        f.origin->body = pattern(2 * kBlock, 5);
        f.origin->cut = 100000;
        auto entry = f.open();
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, 0, kBlock);
        CHECK(value && value.value() == f.origin->body.substr(0, kBlock));
        CHECK(f.requests() >= 2);
    } else if (test == "loopback-range-expired") {
        RangeFixture f;
        f.origin->body = pattern(4 * kBlock, 6);
        auto base = f.http.base();
        auto entry = f.open("/media/expired", [base](std::stop_token) { return Result<std::string>(base + "/media/fresh"); });
        auto reader = entry->lease().openReader();
        auto value = readAt(*reader, 0, 1000);
        CHECK(value && value.value() == f.origin->body.substr(0, 1000));
        CHECK(entry->stats().refreshed == 1);
    } else if (test == "loopback-range-host") {
        RemoteRangeStoreFixture f(pattern(32 * kBlock, 7), 20'000'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        auto head = readAt(*reader, 0, 1000);
        CHECK(head && head.value() == f.origin->body.substr(0, 1000));
        CHECK(!lease.complete());
        auto ranges = f.ranges();
        CHECK(!ranges.empty() && ranges.front().starts_with("bytes=0-"));
        auto far = readAt(*reader, 30 * kBlock, 1000);
        CHECK(far && far.value() == f.origin->body.substr(30 * kBlock, 1000));
        CHECK(std::move(lease.whenComplete()).wait());
        CHECK(f.partFiles().empty());
        auto exported = f.acquireClip("export", MediaUse::Export);
        CHECK(std::move(exported.whenComplete()).wait());
        CHECK(f.ranges().back().empty());
    } else if (test == "loopback-range-stop") {
        RemoteRangeStoreFixture f(pattern(64 * kBlock, 8), 400'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        CHECK(readAt(*reader, 0, 100));
        { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
        Clock::time_point stopped;
        std::jthread stopper([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); stopped = Clock::now(); f.store->requestStop(); });
        auto value = readAt(*reader, 60 * kBlock, 100);
        const auto woke = Clock::now();
        stopper.join();
        CHECK(!value && value.error().code == Errc::Cancelled);
        std::cout << "T10 remote partial read after requestStop ms=" << ms(woke - stopped) << " budget=20\n";
        CHECK(woke - stopped < std::chrono::milliseconds(20));
    } else if (test == "loopback-range-signout") {
        RemoteRangeStoreFixture f(pattern(64 * kBlock, 9), 400'000);
        auto lease = f.acquireClip("clip");
        auto reader = lease.openReader();
        CHECK(readAt(*reader, 0, 100));
        CHECK(!f.partFiles().empty());
        { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
        std::jthread out([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); f.store->signOut(); });
        auto value = readAt(*reader, 60 * kBlock, 100);
        out.join();
        CHECK(!value && value.error().code == Errc::SignedOut);
        const auto deadline = Clock::now() + std::chrono::seconds(2);
        while (!f.partFiles().empty() && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(5));
        CHECK(f.partFiles().empty());
    } else throw std::runtime_error("unknown range loopback case");
}

} // namespace

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    setThreadRole(ThreadRole::Worker);
    try {
        CHECK(argc == 2);
        const std::string test = argv[1];
        if (test.starts_with("loopback-range-")) {
            runRangeLoopback(test);
        } else if (test.starts_with("loopback-")) {
            runProtocol(test.substr(9), true);
        } else {
            runProtocol(test, false);
        }
        std::cout << "PASS media_remote_" << test << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL media_remote_" << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
