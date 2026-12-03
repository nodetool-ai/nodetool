#include <nodetool/host/server.h>
#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTcpServer>
#include <QTcpSocket>
#include <QThread>
#include <QTimer>
#include <QUrl>
#include <QUrlQuery>
#include <atomic>
#include <chrono>
#include <deque>
#include <future>
#include <thread>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
using namespace nodetool::host;
namespace fs = std::filesystem;
#include "loopback_server.h"
#include <QPointer>
#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string("line ") + std::to_string(__LINE__) + ": " #x); } while (false)
namespace {
constexpr std::uint64_t kBlock = cache::kBlockSize;
std::string pattern(std::size_t size, unsigned seed) {
    std::string value(size, '\0');
    std::uint32_t x = seed * 2654435761U + 1;
    for (auto& c : value) { x ^= x << 13U; x ^= x >> 17U; x ^= x << 5U; c = static_cast<char>(x); }
    return value;
}
// Thread-safe. mutex guards the served representation and the switches.
struct Origin {
    std::mutex mutex;
    std::string body;
    std::string etag = "\"v1\"";
    bool ranges = true;
    std::size_t cut = SIZE_MAX;
    int refuse = 0;
    unsigned requests = 0;
    std::vector<std::string> paths;
    std::vector<std::string> rangeHeaders;
    // ThrottledServer sends no body byte while hold is set.
    bool hold = false;
};
server::Response serve(Origin& origin, const server::Request& request) {
    std::lock_guard lock(origin.mutex);
    ++origin.requests;
    const auto path = QUrl(QString::fromStdString(request.url)).path().toStdString();
    origin.paths.push_back(path);
    server::Response response;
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
// One test thread. Members end in reverse order: entries before the transport they borrow.
struct Fixture {
    fs::path dir = fs::temp_directory_path() / ("host-partial-loopback-" + std::to_string(std::random_device{}()));
    std::shared_ptr<Origin> origin = std::make_shared<Origin>();
    LoopbackServer http{[origin = origin](const server::Request& request) { return serve(*origin, request); }, std::make_shared<TestSignals>()};
    std::unique_ptr<server::Transport> transport = server::makeTransport(6);
    std::shared_ptr<cache::RangeScheduler> scheduler = std::make_shared<cache::RangeScheduler>(6);
    Fixture() { fs::create_directories(dir); }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { std::error_code error; fs::remove_all(dir, error); }
    std::shared_ptr<cache::Partial> open(const std::string& path = "/media/a", std::function<Result<std::string>(std::stop_token)> refresh = {},
                                         std::function<void()> onSequential = {}) {
        cache::PartialOptions options;
        options.part = dir / "a.part";
        options.final = dir / "a.media";
        options.key = "a";
        options.fill = false;
        options.fetcher = server::makeRangeFetcher(*transport, http.base() + path, {}, std::move(refresh));
        options.scheduler = scheduler;
        options.onSequentialOrigin = std::move(onSequential);
        auto entry = cache::Partial::open(std::move(options));
        CHECK(entry);
        return entry.value();
    }
    unsigned requests() { std::lock_guard lock(origin->mutex); return origin->requests; }
};

void replace() {
    Fixture f;
    f.origin->body = pattern(4 * kBlock, 1);
    const auto old = f.origin->body;
    auto entry = f.open();
    auto reader = entry->lease().openReader();
    auto first = readAt(*reader, 0, 1000);
    CHECK(first && first.value() == old.substr(0, 1000));
    { std::lock_guard lock(f.origin->mutex); f.origin->body = pattern(old.size(), 2); f.origin->etag = "\"v2\""; }
    auto later = readAt(*reader, 3 * kBlock, 1000);
    CHECK(!later && later.error().code == Errc::Conflict);
    reader.reset();
    entry->stop();
    entry.reset();
    fs::remove(f.dir / "a.part");
    auto fresh = f.open();
    auto again = fresh->lease().openReader();
    auto value = readAt(*again, 3 * kBlock, 1000);
    CHECK(value && value.value() == f.origin->body.substr(3 * kBlock, 1000));
}
void noValidator() {
    Fixture f;
    f.origin->body = pattern(3 * kBlock + 17, 3);
    f.origin->etag.clear();
    auto entry = f.open();
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, kBlock + 5, 5000);
    CHECK(value && value.value() == f.origin->body.substr(kBlock + 5, 5000));
    CHECK(entry->stats().sequential);
    CHECK(f.requests() == 2);
}
void ignoresRange() {
    Fixture f;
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
}
void shortBody() {
    Fixture f;
    f.origin->body = pattern(2 * kBlock, 5);
    f.origin->cut = 100000;
    auto entry = f.open();
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, 0, kBlock);
    CHECK(value && value.value() == f.origin->body.substr(0, kBlock));
    CHECK(f.requests() >= 2);
}
void expired() {
    Fixture f;
    f.origin->body = pattern(4 * kBlock, 6);
    auto base = f.http.base();
    auto entry = f.open("/media/expired", [base](std::stop_token) { return Result<std::string>(base + "/media/fresh"); });
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, 0, 1000);
    CHECK(value && value.value() == f.origin->body.substr(0, 1000));
    CHECK(entry->stats().refreshed == 1);
}
using Clock = std::chrono::steady_clock;
double ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }
// Its own thread owns every socket. Writes share one link of `bandwidth` bytes per second, round robin.
// Paths under /trpc/assets.get answer for asset ids of the form <name>, with media at /media/<name>.
class ThrottledServer final : public QThread {
public:
    ThrottledServer(std::shared_ptr<Origin> origin, double bandwidth) : m_origin(std::move(origin)), m_bandwidth(bandwidth) {
        auto ready = m_ready.get_future(); start(); m_port = ready.get();
        if (!m_port) { wait(); throw std::runtime_error("LOOPBACK_UNAVAILABLE: listen denied by environment"); }
    }
    ThrottledServer(const ThrottledServer&) = delete;
    ThrottledServer& operator=(const ThrottledServer&) = delete;
    ~ThrottledServer() override { requestInterruption(); wait(); }
    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_port); }
    void run() override {
        QTcpServer server;
        // Server thread only: sockets with bytes still to send.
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
                    server::Request request;
                    request.url = base() + first[1].toStdString();
                    for (const auto& line : lines) {
                        const auto colon = line.indexOf(':');
                        if (colon > 0) request.headers[line.left(colon).trimmed().toLower().toStdString()] = line.mid(colon + 1).trimmed().toStdString();
                    }
                    const QUrl url(QString::fromStdString(request.url));
                    server::Response response;
                    if (url.path() == "/trpc/assets.get") {
                        const auto id = QJsonDocument::fromJson(QUrlQuery(url).queryItemValue("input", QUrl::FullyDecoded).toUtf8()).object().value("id").toString();
                        std::size_t size = 0;
                        { std::lock_guard lock(m_origin->mutex); size = m_origin->body.size(); }
                        const QJsonObject asset{{"id", id}, {"updated_at", "v1"}, {"size", double(size)}, {"get_url", "/media/" + id}, {"content_type", "video/mp4"}};
                        response.status = 200;
                        response.body = QJsonDocument(QJsonObject{{"result", QJsonObject{{"data", asset}}}}).toJson(QJsonDocument::Compact).toStdString();
                    } else if (url.path().startsWith("/media/")) response = serve(*m_origin, request);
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
    const std::shared_ptr<Origin> m_origin;
    const double m_bandwidth;
    std::promise<unsigned> m_ready;
    unsigned m_port = 0;
};
// One test thread. Owns the Host and the throttled origin. The Host ends before the origin.
struct HostFixture {
    fs::path dir = fs::temp_directory_path() / ("host-partial-host-" + std::to_string(std::random_device{}()));
    std::shared_ptr<Origin> origin = std::make_shared<Origin>();
    std::unique_ptr<ThrottledServer> http;
    std::unique_ptr<Host> host;
    explicit HostFixture(std::string body, double bandwidth) {
        fs::create_directories(dir);
        origin->body = std::move(body);
        http = std::make_unique<ThrottledServer>(origin, bandwidth);
        server::ServerOptions options;
        options.baseUrl = http->base();
        options.cacheRoot = dir / "cache";
        options.accountKey = "account";
        auto opened = server::open(std::move(options), Grants{"", "", true, true, {}});
        CHECK(opened);
        host = std::move(opened).value();
    }
    HostFixture(const HostFixture&) = delete;
    HostFixture& operator=(const HostFixture&) = delete;
    ~HostFixture() {
        if (host) (void)host->shutdown(Clock::now() + std::chrono::seconds(2));
        host.reset();
        http.reset();
        std::error_code error;
        fs::remove_all(dir, error);
    }
    MediaLease acquire(const std::string& id, MediaUse use = MediaUse::Picture) {
        auto lease = std::move(host->media().acquire({MediaRef::Kind::Asset, id}, {use, Priority::Interactive})).wait();
        CHECK(lease);
        return std::move(lease).value();
    }
    std::vector<std::string> ranges() { std::lock_guard lock(origin->mutex); return origin->rangeHeaders; }
    std::vector<fs::path> partFiles() {
        std::vector<fs::path> found;
        for (const auto& entry : fs::recursive_directory_iterator(dir / "cache"))
            if (entry.is_regular_file() && entry.path().filename().string().find(".part") != std::string::npos &&
                entry.path().filename().string().find(".lock") == std::string::npos) found.push_back(entry.path());
        return found;
    }
};
// Playback media reads ranges and serves bytes before the file completes. Export keeps the whole-file path.
void hostRanged() {
    HostFixture f(pattern(32 * kBlock, 7), 20'000'000);
    auto lease = f.acquire("clip");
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
    auto exported = f.acquire("export", MediaUse::Export);
    CHECK(std::move(exported.whenComplete()).wait());
    CHECK(f.ranges().back().empty());
}
// A stop wakes a read that waits for a missing block within T10.
void hostStop() {
    HostFixture f(pattern(64 * kBlock, 8), 400'000);
    auto lease = f.acquire("clip");
    auto reader = lease.openReader();
    CHECK(readAt(*reader, 0, 100));
    { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
    Clock::time_point stopped;
    std::jthread stopper([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); stopped = Clock::now(); server::requestStop(*f.host); });
    auto value = readAt(*reader, 60 * kBlock, 100);
    const auto woke = Clock::now();
    stopper.join();
    CHECK(!value && value.error().code == Errc::Cancelled);
    std::cout << "T10 host partial read after requestStop ms=" << ms(woke - stopped) << " budget=20\n";
    CHECK(woke - stopped < std::chrono::milliseconds(20));
}
// Sign-out wakes a waiting read with SignedOut and removes the account's part files.
void hostSignOut() {
    HostFixture f(pattern(64 * kBlock, 9), 400'000);
    auto lease = f.acquire("clip");
    auto reader = lease.openReader();
    CHECK(readAt(*reader, 0, 100));
    CHECK(!f.partFiles().empty());
    { std::lock_guard lock(f.origin->mutex); f.origin->hold = true; }
    std::jthread out([&] { std::this_thread::sleep_for(std::chrono::milliseconds(100)); server::signOut(*f.host); });
    auto value = readAt(*reader, 60 * kBlock, 100);
    out.join();
    CHECK(!value && value.error().code == Errc::SignedOut);
    const auto deadline = Clock::now() + std::chrono::seconds(2);
    while (!f.partFiles().empty() && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(5));
    CHECK(f.partFiles().empty());
}
// T11 on a 100 Mbit/s loopback link: 12 clips of 1080p (6 Mbit/s) through one Host. As SourcePool does,
// each clip pre-rolls at Default priority with a 2 MiB prefetch, then plays at Interactive priority.
// A frame is late because of a byte read when its bytes were absent at read time and the read ended after its frame time.
void t11Link() {
    constexpr std::size_t kFrame = 6'000'000 / 8 / 30;
    constexpr std::uint64_t kPreroll = 2 * 1024 * 1024;
    HostFixture f(pattern(12 * 6'000'000 / 8, 10), 12'500'000);
    std::vector<MediaLease> leases;
    std::vector<std::shared_ptr<ByteReader>> readers;
    for (int i = 0; i < 12; ++i) {
        leases.push_back(f.acquire("clip" + std::to_string(i)));
        readers.emplace_back(leases.back().openReader());
        readers.back()->setPriority(Priority::Default);
        readers.back()->prefetch(0, kPreroll);
    }
    const auto start = Clock::now();
    for (auto& reader : readers) {
        const auto deadline = Clock::now() + std::chrono::seconds(10);
        while (reader->available(0) < kPreroll && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(2));
        CHECK(reader->available(0) >= kPreroll);
    }
    const auto preroll = ms(Clock::now() - start);
    std::atomic<unsigned> late = 0, slow = 0;
    {
        std::vector<std::jthread> players;
        for (auto& reader : readers) players.emplace_back([&, reader] {
            setThreadRole(ThreadRole::Worker);
            reader->setPriority(Priority::Interactive);
            CHECK(readAt(*reader, 0, kFrame));
            const auto first = Clock::now();
            for (std::size_t i = 1; i < 8 * 30; ++i) {
                const auto due = first + std::chrono::microseconds(i * 33333);
                std::this_thread::sleep_until(due - std::chrono::milliseconds(20));
                const bool present = reader->available(i * kFrame) >= kFrame;
                CHECK(readAt(*reader, i * kFrame, kFrame));
                if (Clock::now() > due) { ++slow; if (!present) ++late; }
            }
        });
    }
    std::cout << "T11 loopback link=100Mbit/s clips=12 late-frames=" << late << " (any cause " << slow << ") preroll-12x2MiB ms=" << preroll << "\n";
    CHECK(late == 0);
}
} // namespace

int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    setThreadRole(ThreadRole::Worker);
    const std::map<std::string, void (*)()> cases{{"replace", replace}, {"no-validator", noValidator},
        {"ignores-range", ignoresRange}, {"short-body", shortBody}, {"expired", expired},
        {"host", hostRanged}, {"host-stop", hostStop}, {"host-signout", hostSignOut}, {"t11-link", t11Link}};
    try {
        if (argc != 2 || !cases.contains(argv[1])) throw std::runtime_error("unknown case");
        cases.at(argv[1])();
        std::cout << "PASS host_partial_loopback_" << argv[1] << "\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL host_partial_loopback_" << (argc > 1 ? argv[1] : "") << ": " << error.what() << "\n";
        return 1;
    }
}
