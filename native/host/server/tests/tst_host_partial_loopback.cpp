#include <nodetool/host/server.h>
#include <QCoreApplication>
#include <QUrl>
#include <atomic>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
using namespace nodetool::host;
namespace fs = std::filesystem;
#include "loopback_server.h"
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
} // namespace

int main(int argc, char** argv) {
    QCoreApplication application(argc, argv);
    setThreadRole(ThreadRole::Worker);
    const std::map<std::string, void (*)()> cases{{"replace", replace}, {"no-validator", noValidator},
        {"ignores-range", ignoresRange}, {"short-body", shortBody}, {"expired", expired}};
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
