#pragma once
#include <nodetool/host/server.h>
#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMessageAuthenticationCode>
#include <QNetworkProxy>
#include <QUrl>
#include <QUrlQuery>
#include <array>
#include <atomic>
#include <fstream>
#include <future>
#include <iostream>
#include <random>
#include <cmath>
#include <cstring>
#include <deque>
#include <nodetool/host/detail/thread_role.h>
#ifndef _WIN32
#include <sys/stat.h>
#endif
using namespace nodetool::host;
namespace fs = std::filesystem;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)
#include "loopback_server.h"
namespace {
std::string envelope(QJsonValue value) { return QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", value}}}}).toJson(QJsonDocument::Compact).toStdString(); }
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
// Main test thread owns fixtures. Script calls serialize through mutex.
struct Fixture : std::enable_shared_from_this<Fixture> {
    fs::path root = fs::temp_directory_path() / ("host-server-" + std::to_string(std::random_device{}()));
    std::mutex mutex;
    std::vector<server::Request> requests;
    std::string mode;
    // The test, transport and delayed socket responses need independent flag lifetimes.
    std::shared_ptr<TestSignals> flags = std::make_shared<TestSignals>();
    std::atomic<bool>& signedOut = flags->signedOut;
    std::atomic<bool>& hold = flags->hold;
    std::atomic<bool>& entered = flags->entered;
    std::string path;
    double modified = 0;
    std::string secret = std::string(64, 'a');
    std::unique_ptr<LoopbackServer> network;
    std::string base = "http://127.0.0.1:7777";
    // The in-process transport holds tRPC requests while holdQuery is set, and fails every request while down.
    std::atomic<bool> holdQuery = false, queryEntered = false, down = false;
    int assetLookups = 0;
    // The in-process transport holds the first or second /ready request while its flag is set.
    std::atomic<int> readySeen = 0;
    std::atomic<bool> holdFirstReady = false, holdSecondReady = false;
    Fixture() {
        fs::create_directories(root / "data"); fs::create_directories(root / "project");
        root = fs::canonical(root);
        path = (root / "project" / "file.media").string();
        std::ofstream(path) << "media";
        auto opened = detail::openFile(path); CHECK(opened); modified = std::trunc(opened.value().modifiedAt);
        std::ofstream(root / "data" / "server.instance.json") << "{\"secret\":\"" << secret << "\",\"schema_version\":\"test\"}";
#ifndef _WIN32
        ::chmod((root / "data" / "server.instance.json").c_str(), 0600);
#endif
    }
    void startNetwork() {
        network = std::make_unique<LoopbackServer>([weak = weak_from_this()](const server::Request& request) {
            if (auto fixture = weak.lock()) return fixture->serve(request);
            return server::Response{500, {}, {}};
        }, flags);
        base = network->base();
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { network.reset(); fs::remove_all(root); }
    server::Response serve(const server::Request& request) {
        std::lock_guard lock(mutex);
        requests.push_back(request);
        const QUrl url(QString::fromStdString(request.url));
        server::Response response{200, {}, {}};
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
    std::size_t count(std::string prefix) {
        std::lock_guard lock(mutex);
        return std::count_if(requests.begin(), requests.end(), [&](const auto& request) {
            return !request.head && QUrl(QString::fromStdString(request.url)).path().toStdString().starts_with(prefix);
        });
    }
    std::uint64_t cached() {
        std::uint64_t total = 0;
        if (fs::exists(root / "cache")) for (const auto& entry : fs::recursive_directory_iterator(root / "cache"))
            if (entry.is_regular_file() && entry.path().extension() == ".media") total += entry.file_size();
        return total;
    }
};
// Thread-safe admission. Dedicated test lane acts as the socket-free Net surface.
class InProcess final : public server::Transport {
public:
    explicit InProcess(Fixture& fixture) : m_fixture(fixture.shared_from_this()) {}
    void send(server::Request request, server::Sink sink, server::Reply reply, std::stop_token stop) override {
        auto fixture = m_fixture;
        const auto priority = request.priority;
        (void)m_lane.post(priority, [fixture, request = std::move(request), sink = std::move(sink), reply = std::move(reply), stop](std::stop_token laneStop) {
            if (fixture->down) { reply(Error{Errc::Offline, "connection refused", {}, true}); return; }
            if (request.url.find("/ready") != std::string::npos) {
                const int seen = ++fixture->readySeen;
                while (((seen == 1 && fixture->holdFirstReady) || (seen == 2 && fixture->holdSecondReady)) &&
                       !stop.stop_requested() && !laneStop.stop_requested()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            if (request.url.find("/trpc/") != std::string::npos && fixture->holdQuery) {
                fixture->queryEntered = true;
                while (fixture->holdQuery && !stop.stop_requested() && !laneStop.stop_requested()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            auto response = fixture->serve(request);
            if (sink && response.status == 200) {
                fixture->entered = true;
                while (fixture->hold && !stop.stop_requested() && !laneStop.stop_requested() && !fixture->signedOut) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                if (stop.stop_requested() || laneStop.stop_requested()) { reply(detail::cancelled()); return; }
                if (fixture->signedOut) { reply(Error{Errc::SignedOut, "signed out", {}}); return; }
                auto body = std::move(response.body); response.body.clear();
                std::vector<std::byte> bytes(body.size()); std::memcpy(bytes.data(), body.data(), body.size());
                sink(Bytes(std::move(bytes)), [reply, response = std::move(response)](Result<void> written) {
                    reply(written ? Result<server::Response>(response) : Result<server::Response>(written.error()));
                });
            } else reply(std::move(response));
        });
    }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) override { return m_lane.shutdown(deadline); }
private:
    // Admitted requests can finish after the test starts transport shutdown.
    std::shared_ptr<Fixture> m_fixture;
    Lane m_lane{2};
};
std::unique_ptr<Host> host(Fixture& fixture, Grants grants = Grants{"", "", true, true, {}}, bool proof = false, server::Authorizer auth = {}, unsigned workThreads = 0) {
    server::ServerOptions options;
    options.baseUrl = fixture.base; options.cacheRoot = fixture.root / "cache";
    options.sharedFolders = {proof ? fixture.root / "data" : fixture.root / "missing"};
    if (!fixture.network) options.transport = std::make_unique<InProcess>(fixture);
    options.authorizer = std::move(auth); options.accountKey = "stable-account"; options.workThreads = workThreads;
    auto opened = server::open(std::move(options), std::move(grants)); CHECK(opened);
    return std::move(opened).value();
}
MediaRef asset(std::string id = "asset") { return {MediaRef::Kind::Asset, std::move(id)}; }
MediaRequest original() { return {MediaUse::Export, Priority::Interactive}; }
MediaLease acquire(Host& host, MediaRef ref = asset(), MediaRequest request = original()) {
    auto result = std::move(host.media().acquire(std::move(ref), request)).wait(); CHECK(result);
    return std::move(result).value();
}
void complete(MediaLease& lease) { CHECK(std::move(lease.whenComplete()).wait()); }
std::string read(MediaLease& lease) {
    auto reader = lease.openReader(); std::array<std::byte, 8> buffer{};
    auto result = reader->read(0, buffer); CHECK(result);
    return {reinterpret_cast<const char*>(buffer.data()), result.value()};
}
void waitEntered(Fixture& fixture) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    while (!fixture.entered && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    CHECK(fixture.entered);
}
void run(const std::string& test, bool loopback = false) {
    // Socket callbacks can retain fixtures while the main test waits for an operation.
    auto owner = std::make_shared<Fixture>();
    auto& fixture = *owner;
    if (loopback) fixture.startNetwork();
    if (test == "grants") {
        auto allowed = host(fixture, {"", "", true, true, {fixture.root}});
        for (const auto& ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto warm = acquire(*allowed, ref); complete(warm);
        }
        CHECK(allowed->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto denied = host(fixture, {});
        const auto before = fixture.requests.size();
        for (auto ref : {asset(), MediaRef{MediaRef::Kind::Package, "package://base/file"}, MediaRef{MediaRef::Kind::File, fixture.path}}) {
            auto acquired = std::move(denied->media().acquire(ref, original())).wait(); CHECK(!acquired && acquired.error().code == Errc::NotGranted);
            // A denied reference fails its own acquire, not the resolve batch (section 7.7).
            auto resolved = std::move(denied->media().resolve(std::span(&ref, 1))).wait(); CHECK(resolved);
            denied->media().prefetch(ref, original());
        }
        CHECK(denied->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(fixture.requests.size() == before);
    } else if (test == "file") {
        std::atomic<unsigned> authorizations = 0;
        auto opened = host(fixture, {"", "", false, false, {fixture.root / "project"}}, true,
            [&](std::stop_token) -> Result<server::Authorization> {
                ++authorizations;
                return Error{Errc::Offline, "server is offline", {}};
            });
        const auto ref = MediaRef{MediaRef::Kind::File, fixture.path};
        CHECK(std::move(opened->media().resolve(std::span(&ref, 1))).wait());
        auto lease = acquire(*opened, ref); complete(lease);
        CHECK(read(lease) == "media"); CHECK(fixture.cached() == 0);
        CHECK(server::compatibilityPath(*opened, lease) == fixture.path);
        CHECK(authorizations == 0); CHECK(fixture.count("/") == 0);
    } else if (test == "file-alias") {
        fs::create_directory_symlink(fixture.root / "project", fixture.root / "alias");
        auto opened = host(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto lease = acquire(*opened, MediaRef{MediaRef::Kind::File, (fixture.root / "alias" / "file.media").string()}); complete(lease);
        CHECK(read(lease) == "media"); CHECK(fixture.cached() == 0);
    } else if (test == "grant-batch") {
        auto opened = host(fixture, {"", "", true, false, {}});
        const std::vector<MediaRef> refs{asset("allowed"), MediaRef{MediaRef::Kind::File, fixture.path}, MediaRef{MediaRef::Kind::Package, "package://base/file"}};
        CHECK(std::move(opened->media().resolve(refs)).wait());
        auto file = std::move(opened->media().acquire(refs[1], original())).wait();
        CHECK(!file && file.error().code == Errc::NotGranted && file.error().subject == "mediaRoots");
        auto package = std::move(opened->media().acquire(refs[2], original())).wait();
        CHECK(!package && package.error().code == Errc::NotGranted && package.error().subject == "readPackageMedia");
        auto lease = acquire(*opened, refs[0]); complete(lease);
        CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "transient") {
        fixture.mode = "offline-once";
        auto opened = host(fixture);
        auto first = std::move(opened->media().acquire(asset(), original())).wait(); CHECK(!first && first.error().code == Errc::Offline);
        auto lease = acquire(*opened); complete(lease); CHECK(read(lease) == "media");
        for (int i = 0; i != 2; ++i) { auto missing = std::move(opened->media().acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound); }
        CHECK(fixture.count("/trpc/assets.get") == 3);
    } else if (test == "reprove") {
        for (const std::string trigger : {"down", "wrong-server"}) {
            fixture.mode.clear();
            auto opened = host(fixture, {"", "", true, true, {}}, true);
            const auto proofs = fixture.count("/ready"); const auto bytes = fixture.cached();
            auto local = acquire(*opened, asset(trigger + "-local")); complete(local);
            CHECK(fixture.count("/ready") == proofs + 1); CHECK(fixture.cached() == bytes);
            if (trigger == "down") fixture.down = true; else fixture.mode = trigger;
            auto failed = std::move(opened->media().acquire(asset(trigger + "-failed"), original())).wait(); CHECK(!failed);
            fixture.down = false; fixture.mode = "different";
            auto moved = acquire(*opened, asset(trigger + "-moved")); complete(moved); CHECK(read(moved) == "media");
            CHECK(fixture.count("/ready") == proofs + 2); CHECK(fixture.cached() == bytes + 5);
            CHECK(opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        }
    } else if (test == "shed") {
        // Gate guards the blocked Work thread count. Only lane threads stop at it.
        struct Gate { std::mutex mutex; std::condition_variable changed; bool closed = false; unsigned blocked = 0; };
        auto gate = std::make_shared<Gate>();
        auto opened = host(fixture, {"", "", true, true, {}}, false, [gate](std::stop_token) -> Result<server::Authorization> {
            return server::Authorization{"token", [gate] {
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
        auto pending = opened->media().acquire(asset("held"), original());
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
        while (!fixture.queryEntered && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        CHECK(fixture.queryEntered);
        { std::lock_guard lock(gate->mutex); gate->closed = true; }
        std::vector<Op<MediaLease>> flood;
        const auto threads = Lane::workThreads();
        for (unsigned i = 0; i != threads; ++i) {
            flood.push_back(opened->media().acquire(asset("warm"), original()));
            std::unique_lock lock(gate->mutex);
            CHECK(gate->changed.wait_for(lock, std::chrono::seconds(3), [&] { return gate->blocked == i + 1; }));
        }
        for (int i = 0; i != 1024; ++i) flood.push_back(opened->media().acquire(asset("warm"), original()));
        auto shed = std::move(opened->media().acquire(asset("warm"), original())).wait();
        fixture.holdQuery = false;
        auto held = std::async(std::launch::async, [pending = std::move(pending)]() mutable { return std::move(pending).wait(); });
        const bool answered = held.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
        open();
        if (!answered) (void)opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1));
        CHECK(!shed && shed.error().code == Errc::Busy);
        CHECK(answered);
        auto lost = held.get(); CHECK(!lost && lost.error().code == Errc::Busy);
        for (auto& op : flood) (void)std::move(op).wait();
        auto retried = acquire(*opened, asset("held")); complete(retried); CHECK(read(retried) == "media");
    } else if (test == "disk-errors") {
        auto opened = host(fixture);
        auto warm = acquire(*opened, asset("warm")); complete(warm);
        fs::path account;
        for (const auto& entry : fs::recursive_directory_iterator(fixture.root / "cache")) if (entry.path().filename() == ".parts") account = entry.path().parent_path();
        CHECK(!account.empty()); std::ofstream(account / "asset") << "blocking-directory";
        auto result = std::move(opened->media().acquire(asset(), original())).wait();
        CHECK(!result && result.error().code == Errc::Internal);
        // A folder that another process made unreadable stops no eviction walk.
        fs::create_directories(fixture.root / "cache" / "locked" / "inner");
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::none);
        auto other = acquire(*opened, asset("other")); auto published = std::move(other.whenComplete()).wait();
        fs::permissions(fixture.root / "cache" / "locked", fs::perms::owner_all);
        CHECK(published); CHECK(read(other) == "media"); CHECK(read(warm) == "media");
    } else if (test == "errors" || test == "batch") {
        auto opened = host(fixture, {"", "", true, true, {}}, test == "batch"); std::vector<MediaRef> refs;
        for (int i = 0; i != 205; ++i) refs.push_back(asset(std::to_string(i)));
        refs.push_back(asset("missing")); CHECK(std::move(opened->media().resolve(refs)).wait());
        CHECK(fixture.count("/media/") == 0);
        auto missing = std::move(opened->media().acquire(asset("missing"), original())).wait(); CHECK(!missing && missing.error().code == Errc::NotFound);
        auto lease = acquire(*opened); complete(lease); CHECK(read(lease) == "media");
    } else if (test == "proof" || test == "forwarded" || test == "different" || test == "forged" || test == "replay") {
        for (const auto* mode : {"forwarded", "different", "forged", "replay"}) {
            if (test != "proof" && test != mode) continue;
            fixture.mode = mode;
            auto opened = host(fixture, {"", "", true, true, {}}, true);
            auto lease = acquire(*opened, asset(mode)); complete(lease); CHECK(read(lease) == "media");
            CHECK(fixture.count("/media/") >= 1);
            CHECK(opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        }
        CHECK(fixture.cached() == (test == "proof" ? 20 : 5));
    } else if (test == "project" || test == "linked" || test == "proxy" || test == "symlink" || test == "swapped") {
        if (test == "linked") { fixture.path = (fixture.root / "linked.media").string(); std::ofstream(fixture.path) << "media"; fixture.modified = std::trunc(detail::openFile(fixture.path).value().modifiedAt); }
#ifndef _WIN32
        if (test == "symlink") { fs::create_symlink(fixture.path, fixture.root / "data" / "escape"); fixture.path = (fixture.root / "data" / "escape").string(); }
#endif
        auto opened = host(fixture, {"", "", true, true, {}}, true);
        auto ref = asset(); CHECK(std::move(opened->media().resolve(std::span(&ref, 1))).wait());
        if (test == "swapped") { fs::rename(fixture.path, fixture.path + ".old"); std::ofstream(fixture.path) << "other"; fs::last_write_time(fixture.path, fs::last_write_time(fixture.path) + std::chrono::seconds(2)); }
        auto lease = acquire(*opened, asset(), test == "proxy" ? MediaRequest{} : original()); complete(lease);
        CHECK(read(lease) == "media");
        CHECK(fixture.cached() == ((test == "symlink" || test == "swapped") ? 5 : 0));
        if (test == "proxy") CHECK(lease.variant() == MediaVariant::Proxy);
    } else if (test == "downloads" || test == "truncated" || test == "wrong-size" || test == "failed") {
        for (const auto* mode : {"truncated", "wrong-size", "failed"}) {
            if (test != "downloads" && test != mode) continue;
            fixture.mode = mode;
            auto opened = host(fixture); auto lease = acquire(*opened, asset(mode));
            CHECK(!std::move(lease.whenComplete()).wait());
            CHECK(fixture.cached() == 0);
        }
    } else if (test == "dedup") {
        fixture.hold = true; auto opened = host(fixture);
        auto one = opened->media().acquire(asset(), original()); auto two = opened->media().acquire(asset(), original());
        auto first = std::move(one).wait(); auto second = std::move(two).wait(); CHECK(first && second);
        waitEntered(fixture); CHECK(!first.value().complete());
        fixture.hold = false; complete(first.value()); complete(second.value());
        CHECK(fixture.count("/media/") == 1); CHECK(fixture.count("/trpc/assets.get") == 1);
    } else if (test == "cancel" || test == "shutdown" || test == "request-stop-read") {
        fixture.hold = true; auto opened = host(fixture); auto lease = acquire(*opened); waitEntered(fixture);
        auto reader = lease.openReader(); std::promise<void> entered; std::stop_source stop;
        auto blocked = std::async(std::launch::async, [&] { std::array<std::byte, 5> bytes{}; entered.set_value(); return reader->read(0, bytes, stop.get_token()); });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = std::chrono::steady_clock::now();
        if (test == "request-stop-read") server::requestStop(*opened);
        else if (test == "cancel") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        auto result = blocked.get(); CHECK(!result); CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(20));
        fixture.hold = false;
        CHECK(opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        auto pending = std::move(opened->media().acquire(asset(), original())).wait(); CHECK(!pending);
    } else if (test == "wait" || test == "shutdown-wait" || test == "request-stop-wait") {
        std::promise<void> authorizing;
        auto opened = host(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<server::Authorization> {
            authorizing.set_value();
            std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
            (void)wake.wait(lock, stop, [] { return false; });
            return detail::cancelled();
        });
        auto pending = opened->media().acquire(asset(), original());
        authorizing.get_future().wait();
        std::stop_source stop;
        std::promise<void> entered;
        auto blocked = std::async(std::launch::async, [pending = std::move(pending), &stop, &entered]() mutable {
            entered.set_value(); return std::move(pending).wait(stop.get_token());
        });
        entered.get_future().wait();
        CHECK(blocked.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout);
        const auto start = std::chrono::steady_clock::now();
        if (test == "request-stop-wait") server::requestStop(*opened);
        else if (test == "wait") stop.request_stop();
        else CHECK(opened->shutdown(start + std::chrono::milliseconds(20)) == ShutdownStatus::Complete);
        CHECK(!blocked.get());
        CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(20));
        CHECK(opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "refresh-background") {
        std::atomic<bool> trigger = false; std::promise<void> refreshing;
        auto opened = host(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<server::Authorization> {
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return server::Authorization{"token", {}};
        }, 2);
        fixture.hold = true; auto lease = acquire(*opened, asset(), {MediaUse::Export, Priority::Background}); waitEntered(fixture);
        trigger = true; auto other = opened->media().acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = std::chrono::steady_clock::now(); fixture.hold = false; complete(lease);
        CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(300));
        CHECK(std::move(other).wait());
    } else if (test == "unframed" || test == "chunked") {
        fixture.mode = test;
        auto opened = host(fixture); auto lease = acquire(*opened, asset(), {MediaUse::Thumbnail, Priority::Interactive});
        auto done = std::move(lease.whenComplete()).wait();
        if (test == "chunked") { CHECK(done); CHECK(read(lease) == "media"); CHECK(fixture.cached() == 5); }
        else { CHECK(!done); CHECK(fixture.cached() == 0); }
    } else if (test == "refresh") {
        std::atomic<int> calls = 0;
        std::promise<void> refreshing; std::atomic<bool> trigger = false;
        auto opened = host(fixture, {"", "", true, true, {}}, false, [&](std::stop_token stop) -> Result<server::Authorization> {
            CHECK(detail::threadRole() == ThreadRole::HostLane); ++calls;
            if (trigger.exchange(false)) {
                refreshing.set_value(); std::mutex mutex; std::condition_variable_any wake; std::unique_lock lock(mutex);
                (void)wake.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
            }
            return server::Authorization{"rotated-" + std::to_string(calls.load()), [&] { return fixture.signedOut.load(); }};
        });
        fixture.hold = true; auto lease = acquire(*opened); waitEntered(fixture);
        trigger = true; auto other = opened->media().acquire(asset("other"), original()); refreshing.get_future().wait();
        const auto start = std::chrono::steady_clock::now(); fixture.hold = false; complete(lease);
        CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(300));
        const auto before = std::string(lease.cacheKey()); auto next = std::move(other).wait(); CHECK(next); complete(next.value());
        CHECK(before.substr(0, before.find("/asset/")) == std::string(next.value().cacheKey()).substr(0, std::string(next.value().cacheKey()).find("/other/")));
        CHECK(calls >= 3);
    } else if (test == "signout") {
        auto opened = host(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<server::Authorization> { return server::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto lease = acquire(*opened); complete(lease); CHECK(fixture.cached() == 5);
        fixture.signedOut = true;
        auto denied = std::move(opened->media().acquire(asset(), original())).wait(); CHECK(!denied && denied.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0); CHECK(!lease.openReader()->read(0, std::span<std::byte>{}));
        CHECK(opened->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        fixture.signedOut = false; fixture.entered = false; fixture.hold = true;
        auto running = host(fixture, {"", "", true, true, {}}, false, [&](std::stop_token) -> Result<server::Authorization> { return server::Authorization{"token", [&] { return fixture.signedOut.load(); }}; });
        auto pending = acquire(*running); waitEntered(fixture); fixture.signedOut = true;
        auto failed = std::move(pending.whenComplete()).wait(); CHECK(!failed && failed.error().code == Errc::SignedOut);
        CHECK(fixture.cached() == 0);
    } else if (test == "priority") {
        auto transport = server::makeTransport(1);
        std::promise<void> initial, background, normal, interactive;
        fixture.hold = true;
        transport->send({fixture.base + "/media/first", {}, Priority::Default}, {}, [&](Result<server::Response> result) { CHECK(result); initial.set_value(); }, {});
        waitEntered(fixture);
        transport->send({fixture.base + "/media/background", {}, Priority::Background}, {}, [&](Result<server::Response> result) { CHECK(result); background.set_value(); }, {});
        transport->send({fixture.base + "/media/default", {}, Priority::Default}, {}, [&](Result<server::Response> result) { CHECK(result); normal.set_value(); }, {});
        transport->send({fixture.base + "/media/interactive", {}, Priority::Interactive}, {}, [&](Result<server::Response> result) { CHECK(result); interactive.set_value(); }, {});
        fixture.hold = false;
        initial.get_future().wait(); interactive.get_future().wait(); normal.get_future().wait(); background.get_future().wait();
        CHECK(fixture.requests.size() == 4);
        CHECK(fixture.requests[1].url.ends_with("/interactive")); CHECK(fixture.requests[2].url.ends_with("/default")); CHECK(fixture.requests[3].url.ends_with("/background"));
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
    } else if (test == "retry") {
        fixture.mode = "retry";
        auto opened = host(fixture); auto lease = acquire(*opened); complete(lease);
        CHECK(read(lease) == "media"); CHECK(fixture.count("/media/") == 2);
        CHECK(fixture.cached() == 5);
    } else if (test == "progress") {
        auto opened = host(fixture);
        // Receiver and subscription have independent ownership until queued delivery.
        auto receiver = std::make_shared<ProgressQueue>();
        std::vector<MediaProgress> updates;
        auto watch = opened->media().watchProgress(receiver, [&](const MediaProgress& progress) {
            CHECK(receiver->isCurrentThread()); updates.push_back(progress);
        });
        auto lease = acquire(*opened); complete(lease); receiver->drain();
        CHECK(!updates.empty()); CHECK(updates.back().cacheKey == lease.cacheKey());
        CHECK(updates.back().present == 5 && updates.back().size == 5);
        updates.clear(); auto hit = acquire(*opened); complete(hit);
        watch = Subscription{}; receiver->drain(); CHECK(updates.empty());
    } else if (test == "variants" || test == "transfer") {
        auto opened = host(fixture);
        auto picture = acquire(*opened, asset(), {}); complete(picture); CHECK(picture.variant() == MediaVariant::Proxy);
        auto audio = acquire(*opened, asset(), {MediaUse::Audio}); complete(audio); CHECK(audio.variant() == MediaVariant::Original);
        auto thumbnail = acquire(*opened, asset(), {MediaUse::Thumbnail}); complete(thumbnail); CHECK(thumbnail.variant() == MediaVariant::Thumbnail);
        // assets.get names the original's type only. A proxy or thumbnail type is unknown.
        CHECK(audio.contentType() == "video/mp4"); CHECK(picture.contentType().empty()); CHECK(thumbnail.contentType().empty());
        auto package = acquire(*opened, {MediaRef::Kind::Package, "package://base/folder/file name"}); complete(package); CHECK(package.variant() == MediaVariant::Package);
        CHECK(fixture.cached() == 20);
    } else if (test == "proof-epoch") {
        // A proof of an older epoch must not release a waiter of the newer proof without its folder.
        fixture.holdFirstReady = true; fixture.holdSecondReady = true;
        auto opened = host(fixture, {"", "", true, true, {}, {DocumentKind::Timeline}, {}}, true);
        const auto waitReady = [&](int count) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
            while (fixture.readySeen < count && std::chrono::steady_clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            CHECK(fixture.readySeen == count);
        };
        auto first = opened->media().acquire(asset("first"), original());
        waitReady(1);
        fixture.down = true;
        CHECK(!std::move(opened->documents().load(DocumentKind::Timeline, "timeline", Priority::Interactive)).wait());
        fixture.down = false;
        auto second = opened->media().acquire(asset("second"), original());
        waitReady(2);
        fixture.holdFirstReady = false;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        fixture.holdSecondReady = false;
        auto lease = std::move(second).wait(); CHECK(lease); complete(lease.value()); CHECK(read(lease.value()) == "media");
        CHECK(std::move(first).wait());
        CHECK(fixture.count("/media/second") == 0);
    } else if (test == "net-closed") {
        auto transport = server::makeTransport(1);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        std::promise<Result<server::Response>> replied;
        transport->send({fixture.base + "/media/closed", {}, Priority::Default}, {}, [&](Result<server::Response> result) { replied.set_value(std::move(result)); }, {});
        auto result = replied.get_future().get();
        CHECK(!result && result.error().code == Errc::Cancelled && !result.error().retryable);
    } else if (test == "file-missing") {
        auto opened = host(fixture, {"", "", false, false, {fixture.root / "project"}});
        auto missing = std::move(opened->media().acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone.media").string()}, original())).wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto outside = std::move(opened->media().acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "other" / "gone.media").string()}, original())).wait();
        CHECK(!outside && outside.error().code == Errc::NotGranted);
        auto escape = std::move(opened->media().acquire(MediaRef{MediaRef::Kind::File, (fixture.root / "project" / "gone" / ".." / ".." / "data" / "server.instance.json").string()}, original())).wait();
        CHECK(!escape && escape.error().code == Errc::NotGranted);
    } else if (test == "system-proxy") {
        // Remote requests use the application proxy. Loopback requests never do.
        const auto port = static_cast<quint16>(QUrl(QString::fromStdString(fixture.base)).port());
        auto transport = server::makeTransport(1);
        const auto fetch = [&](std::string url) {
            std::promise<Result<server::Response>> replied;
            transport->send({std::move(url), {}, Priority::Default}, {}, [&](Result<server::Response> result) { replied.set_value(std::move(result)); }, {});
            return replied.get_future().get();
        };
        QNetworkProxy::setApplicationProxy(QNetworkProxy(QNetworkProxy::HttpProxy, "127.0.0.1", port));
        auto remote = fetch("http://media.invalid/media/remote");
        QNetworkProxy::setApplicationProxy(QNetworkProxy(QNetworkProxy::HttpProxy, "127.0.0.1", 1));
        auto local = fetch(fixture.base + "/media/local");
        QNetworkProxy::setApplicationProxy(QNetworkProxy(QNetworkProxy::NoProxy));
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        CHECK(remote && remote.value().status == 200);
        CHECK(local && local.value().status == 200);
    } else throw std::runtime_error("unknown case");
}
}
