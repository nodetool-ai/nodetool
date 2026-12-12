#include <nodetool/media/cache.h>
#include <nodetool/media/partial.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
#include <stdexcept>
#include <thread>
#include <vector>

using namespace nodetool;
namespace cache = nodetool::media::cache;
using namespace std::chrono_literals;
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(std::string("line ") + std::to_string(__LINE__) + ": " #x); } while (false)

namespace {
// Main test thread only. Removes only its own temporary directory.
struct Directory {
    fs::path path = fs::temp_directory_path() / ("media-partial-" + std::to_string(std::random_device{}()));
    Directory() { fs::create_directory(path); }
    Directory(const Directory&) = delete;
    Directory& operator=(const Directory&) = delete;
    ~Directory() { fs::remove_all(path); }
};

std::string pattern(std::size_t size, unsigned seed) {
    std::string value(size, '\0');
    std::uint32_t x = seed * 2654435761U + 1;
    for (auto& c : value) { x ^= x << 13U; x ^= x >> 17U; x ^= x << 5U; c = static_cast<char>(x); }
    return value;
}

// Thread-safe. mutex guards the representation, the behavior switches and the shared link clock.
struct Origin {
    std::mutex mutex;
    std::string body;
    std::string etag = "\"v1\"";
    bool ranges = true;
    bool weak = false;
    bool omitContentLength = false;
    bool chunkedHeader = false;
    std::size_t cutAfter = SIZE_MAX;  // the next body ends after this many bytes
    int refuse = 0;                   // next requests answer 403
    double bandwidth = 0;             // bytes per second on one shared link, 0 for no limit
    Clock::duration rtt = 0ms;
    std::uint64_t rttFrom = 0;        // rtt applies to calls that start at or after this offset
    Clock::time_point linkFree{};
    std::vector<cache::RangeCall> log;
};

// Thread-safe. Each call runs on its own thread, joined by the destructor.
class Fetcher final : public cache::RangeFetcher {
public:
    explicit Fetcher(std::shared_ptr<Origin> origin) : m_origin(std::move(origin)) {}
    ~Fetcher() override {
        std::lock_guard lock(m_mutex);
        // The last entry can release the fetcher from one of its own call threads.
        for (auto& thread : m_threads) if (thread.get_id() == std::this_thread::get_id()) thread.detach();
        m_threads.clear();
    }
    Fetcher(const Fetcher&) = delete;
    Fetcher& operator=(const Fetcher&) = delete;
    std::function<Result<void>()> onRefresh = [] { return Result<void>{}; };
    Result<void> refresh(std::stop_token) override { return onRefresh(); }
    void fetch(cache::RangeCall call, cache::RangeHandlers handlers, std::stop_token stop) override {
        std::lock_guard lock(m_mutex);
        m_threads.emplace_back([origin = m_origin, call, handlers, stop] {
            // The call's bytes only. A copy of the whole body for each call costs more than the read under test.
            std::string body, etag;
            bool weak = false;
            bool omitLength = false;
            bool chunked = false;
            std::size_t cut = SIZE_MAX;
            int status = 0;
            Clock::duration rtt{};
            {
                std::lock_guard lock(origin->mutex);
                origin->log.push_back(call);
                if (call.start >= origin->rttFrom) rtt = origin->rtt;
            }
            std::this_thread::sleep_for(rtt);
            cache::RangeHead head;
            std::size_t first = 0, last = 0;
            {
                std::lock_guard lock(origin->mutex);
                const std::size_t total = origin->body.size();
                etag = origin->etag; weak = origin->weak;
                omitLength = origin->omitContentLength;
                chunked = origin->chunkedHeader;
                cut = std::exchange(origin->cutAfter, SIZE_MAX);
                if (origin->refuse > 0) { --origin->refuse; status = 403; }
                last = total > 0 ? total - 1 : 0;
                if (status == 0 && !call.ifMatch.empty() && call.ifMatch != etag) status = 412;
                if (status == 0 && call.last && origin->ranges) {
                    first = call.start; last = total > 0 ? std::min<std::size_t>(*call.last, total - 1) : 0;
                    if (first >= total) status = 416;
                    else {
                        status = 206;
                        head.headers["content-range"] = "bytes " + std::to_string(first) + "-" + std::to_string(last) + "/" + std::to_string(total);
                    }
                } else if (status == 0) status = 200;
                if ((status == 200 || status == 206) && total > 0 && first <= last && last < total) body = origin->body.substr(first, last - first + 1);
            }
            if (!etag.empty()) head.headers["etag"] = weak ? "W/" + etag : etag;
            head.status = status;
            if (status == 200 && omitLength) {
                if (chunked) head.headers["transfer-encoding"] = "chunked";
            } else if (status == 200 || status == 206) {
                head.headers["content-length"] = std::to_string(body.size());
            }
            if (!handlers.head(head) || (status != 200 && status != 206)) { handlers.done({}); return; }
            std::size_t sent = 0;
            for (std::size_t at = 0; at < body.size(); at += 65536) {
                if (stop.stop_requested()) { handlers.done(Error{Errc::Cancelled, "stopped", {}}); return; }
                const auto size = std::min<std::size_t>(65536, body.size() - at);
                if (sent + size > cut) { handlers.done(Error{Errc::Offline, "connection closed", {}, true}); return; }
                Clock::time_point due{};
                {
                    std::lock_guard lock(origin->mutex);
                    if (origin->bandwidth > 0) {
                        const auto wire = std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(double(size) / origin->bandwidth));
                        origin->linkFree = std::max(Clock::now(), origin->linkFree) + wire;
                        due = origin->linkFree;
                    }
                }
                std::this_thread::sleep_until(due);
                if (!handlers.data(std::as_bytes(std::span(body.data() + at, size)))) { handlers.done({}); return; }
                sent += size;
            }
            handlers.done({});
        });
    }
private:
    std::shared_ptr<Origin> m_origin;
    std::mutex m_mutex;
    std::vector<std::jthread> m_threads;
};

// One test thread. Owns the fetcher and scheduler of one store.
struct Store {
    Directory dir;
    std::shared_ptr<Origin> origin = std::make_shared<Origin>();
    std::shared_ptr<Fetcher> fetcher = std::make_shared<Fetcher>(origin);
    std::shared_ptr<cache::RangeScheduler> scheduler = std::make_shared<cache::RangeScheduler>(6);
    // File jobs run on a Work lane as in production stores.
    std::shared_ptr<Lane> work = std::make_shared<Lane>(Lane::workThreads());
    Store() = default;
    Store(const Store&) = delete;
    Store& operator=(const Store&) = delete;
    ~Store() {
        if (work) (void)work->shutdown(Clock::now() + 5s);
    }
    std::function<void(Priority, std::function<void()>)> post() {
        return [weak = std::weak_ptr<Lane>(work)](Priority priority, std::function<void()> job) {
            auto shared = std::make_shared<std::function<void()>>(std::move(job));
            auto lane = weak.lock();
            if (!lane || !lane->post(priority, [shared](std::stop_token) { (*shared)(); })) (*shared)();
        };
    }
    cache::PartialOptions options(const std::string& name = "a") {
        cache::PartialOptions o;
        o.part = dir.path / (name + ".part");
        o.final = dir.path / (name + ".media");
        o.key = name;
        o.fetcher = fetcher;
        o.scheduler = scheduler;
        o.fill = false;
        o.post = post();
        return o;
    }
    std::shared_ptr<cache::Partial> open(cache::PartialOptions o) {
        auto entry = cache::Partial::open(std::move(o));
        CHECK(entry);
        return entry.value();
    }
    std::size_t requests() { std::lock_guard lock(origin->mutex); return origin->log.size(); }
};

Result<std::string> readAt(ByteReader& reader, std::uint64_t offset, std::size_t length, std::stop_token stop = {}) {
    std::string out(length, '\0');
    std::size_t got = 0;
    while (got < length) {
        auto n = reader.read(offset + got, std::as_writable_bytes(std::span(out.data() + got, length - got)), stop);
        if (!n) return n.error();
        if (n.value() == 0) break;
        got += n.value();
    }
    out.resize(got);
    return out;
}

double ms(Clock::duration d) { return std::chrono::duration<double, std::milli>(d).count(); }
constexpr std::size_t kMovieBytes = 60ULL * 6'000'000 / 8;  // 60 s at 6 Mbit/s

void throttle(Store& store) {
    store.origin->bandwidth = 2'500'000;
    store.origin->rtt = 50ms;
}

void replace() {
    Store store;
    store.origin->body = pattern(4 * cache::kBlockSize, 1);
    const auto old = store.origin->body;
    auto entry = store.open(store.options());
    auto lease = entry->lease();
    auto reader = lease.openReader();
    auto first = readAt(*reader, 0, 1000);
    CHECK(first && first.value() == old.substr(0, 1000));
    { std::lock_guard lock(store.origin->mutex); store.origin->body = pattern(old.size(), 2); store.origin->etag = "\"v2\""; }
    auto later = readAt(*reader, 3 * cache::kBlockSize, 1000);
    CHECK(!later && later.error().code == Errc::Conflict);
    CHECK(entry->stats().superseded);
    entry->stop();
    const auto kept = entry->present();
    CHECK(kept >= 1000 && kept <= cache::kBlockSize);
    std::ifstream part(store.dir.path / "a.part", std::ios::binary);
    std::string disk((std::istreambuf_iterator<char>(part)), {});
    CHECK(disk.substr(0, kept) == old.substr(0, kept));
    for (std::size_t i = kept; i < cache::kBlockSize; ++i) CHECK(disk[i] == old[i] || disk[i] == '\0');
    CHECK(disk.substr(cache::kBlockSize).find_first_not_of('\0') == std::string::npos);
    reader.reset();
    entry.reset();
    fs::remove(store.dir.path / "a.part");
    auto fresh = store.open(store.options());
    auto again = fresh->lease().openReader();
    auto value = readAt(*again, 3 * cache::kBlockSize, 1000);
    CHECK(value && value.value() == store.origin->body.substr(3 * cache::kBlockSize, 1000));
}

void noValidator() {
    Store store;
    store.origin->body = pattern(3 * cache::kBlockSize + 17, 3);
    store.origin->etag.clear();
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, cache::kBlockSize + 5, 5000);
    CHECK(value && value.value() == store.origin->body.substr(cache::kBlockSize + 5, 5000));
    CHECK(entry->stats().sequential);
    std::lock_guard lock(store.origin->mutex);
    CHECK(store.origin->log.size() == 2);
    CHECK(!store.origin->log[1].last);
}

void weakValidator() {
    Store store;
    store.origin->body = pattern(2 * cache::kBlockSize, 4);
    store.origin->weak = true;
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, 0, 2 * cache::kBlockSize);
    CHECK(value && value.value() == store.origin->body);
    CHECK(entry->stats().sequential);
}

void ignoresRange() {
    Store store;
    store.origin->body = pattern(5 * cache::kBlockSize, 5);
    store.origin->ranges = false;
    std::atomic<int> marked = 0;
    auto options = store.options();
    options.onSequentialOrigin = [&] { ++marked; };
    auto entry = store.open(std::move(options));
    auto lease = entry->lease();
    auto reader = lease.openReader();
    auto value = readAt(*reader, 0, 4096);
    CHECK(value && value.value() == store.origin->body.substr(0, 4096));
    auto seek = readAt(*reader, 4 * cache::kBlockSize, 4096);
    CHECK(seek && seek.value() == store.origin->body.substr(4 * cache::kBlockSize, 4096));
    CHECK(lease.whenComplete().wait());
    CHECK(store.requests() == 1);
    CHECK(marked == 1);
    CHECK(entry->stats().promoted);
    CHECK(fs::exists(store.dir.path / "a.media"));
}

void shortBody() {
    Store store;
    store.origin->body = pattern(2 * cache::kBlockSize, 6);
    store.origin->cutAfter = 100000;
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    auto value = readAt(*reader, 0, cache::kBlockSize);
    CHECK(value && value.value() == store.origin->body.substr(0, cache::kBlockSize));
    std::lock_guard lock(store.origin->mutex);
    CHECK(store.origin->log.size() >= 2);
    CHECK(store.origin->log[1].start == 65536);
    CHECK(store.origin->log[1].ifMatch == "\"v1\"");
}

void signedSame() {
    Store store;
    store.origin->body = pattern(4 * cache::kBlockSize, 7);
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    CHECK(readAt(*reader, 0, 10));
    store.origin->refuse = 1;
    auto value = readAt(*reader, 2 * cache::kBlockSize, 10);
    CHECK(value && value.value() == store.origin->body.substr(2 * cache::kBlockSize, 10));
    CHECK(entry->stats().refreshed == 1);
    CHECK(!entry->stats().superseded);
}

void signedChanged() {
    Store store;
    store.origin->body = pattern(4 * cache::kBlockSize, 8);
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    CHECK(readAt(*reader, 0, 10));
    store.origin->refuse = 1;
    store.fetcher->onRefresh = [&] {
        std::lock_guard lock(store.origin->mutex);
        store.origin->etag = "\"v9\"";
        return Result<void>{};
    };
    auto value = readAt(*reader, 2 * cache::kBlockSize, 10);
    CHECK(!value && value.error().code == Errc::Conflict);
}

void signedRefused() {
    Store store;
    store.origin->body = pattern(4 * cache::kBlockSize, 9);
    store.origin->refuse = 2;
    auto entry = store.open(store.options());
    auto lease = entry->lease();
    auto complete = lease.whenComplete();
    auto reader = lease.openReader();
    auto value = readAt(*reader, 0, 10);
    CHECK(!value && value.error().code == Errc::Unauthorized);
    auto done = std::move(complete).wait();
    CHECK(!done && done.error().code == Errc::Unauthorized);
}

void crash() {
    Store store;
    store.origin->body = pattern(12 * cache::kBlockSize, 10);
    std::atomic<bool> persistAllowed = true;
    auto options = store.options();
    options.beforePersist = [&] { return persistAllowed.load(); };
    {
        auto entry = store.open(options);
        auto reader = entry->lease().openReader();
        CHECK(readAt(*reader, 0, 1000));
        std::this_thread::sleep_for(1100ms);
        CHECK(readAt(*reader, 4 * cache::kBlockSize, 1000));
        persistAllowed = false;
        std::this_thread::sleep_for(1100ms);
        CHECK(readAt(*reader, 8 * cache::kBlockSize, 1000));
    }
    const auto before = store.requests();
    {
        auto entry = store.open(options);
        CHECK(entry->present() == cache::kBlockSize);
        auto reader = entry->lease().openReader();
        auto zero = readAt(*reader, 0, cache::kBlockSize);
        CHECK(zero && zero.value() == store.origin->body.substr(0, cache::kBlockSize));
        CHECK(store.requests() == before);
        auto eight = readAt(*reader, 8 * cache::kBlockSize, 100);
        CHECK(eight && eight.value() == store.origin->body.substr(8 * cache::kBlockSize, 100));
        CHECK(store.requests() == before + 1);
    }
    {
        std::fstream bitmap(store.dir.path / "a.part.bitmap", std::ios::binary | std::ios::in | std::ios::out);
        CHECK(bitmap);
        bitmap.seekp(-6, std::ios::end);
        bitmap.put('\xff');
        bitmap.put('\xff');
    }
    auto entry = store.open(options);
    CHECK(entry->present() == 0);
    auto reader = entry->lease().openReader();
    auto ten = readAt(*reader, 10 * cache::kBlockSize, 100);
    CHECK(ten && ten.value() == store.origin->body.substr(10 * cache::kBlockSize, 100));
}

void stopBlocked() {
    Store store;
    store.origin->body = pattern(cache::kBlockSize, 11);
    store.origin->rtt = 2s;
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    std::stop_source stop;
    std::jthread stopper([&] { std::this_thread::sleep_for(50ms); stop.request_stop(); });
    const auto start = Clock::now();
    auto value = readAt(*reader, 0, 10, stop.get_token());
    CHECK(!value && value.error().code == Errc::Cancelled);
    CHECK(Clock::now() - start < 1s);
    entry->stop();
}

void promote() {
    Store store;
    store.origin->body = pattern(9 * cache::kBlockSize + 3, 12);
    auto options = store.options();
    options.fill = true;
    auto entry = store.open(options);
    auto lease = entry->lease();
    CHECK(lease.whenComplete().wait());
    CHECK(fs::exists(store.dir.path / "a.media") && !fs::exists(store.dir.path / "a.part"));
    std::ifstream file(store.dir.path / "a.media", std::ios::binary);
    std::string disk((std::istreambuf_iterator<char>(file)), {});
    CHECK(disk == store.origin->body);
    auto reader = lease.openReader();
    auto tail = readAt(*reader, 9 * cache::kBlockSize, 10);
    CHECK(tail && tail.value() == store.origin->body.substr(9 * cache::kBlockSize));
}

void t5a(bool trailing) {
    Store store;
    throttle(store);
    store.origin->body = pattern(kMovieBytes, 13);
    auto options = store.options();
    options.size = kMovieBytes;
    auto entry = store.open(options);
    const auto start = Clock::now();
    auto reader = entry->lease().openReader();
    CHECK(readAt(*reader, 0, 65536));
    if (trailing) {
        CHECK(readAt(*reader, kMovieBytes - cache::kBlockSize, cache::kBlockSize));
        CHECK(readAt(*reader, 65536, 120000));
    } else {
        CHECK(readAt(*reader, 65536, 120000));
    }
    const auto elapsed = ms(Clock::now() - start);
    std::cout << "T5a " << (trailing ? "trailing-moov" : "faststart") << " bytes-ready ms=" << elapsed << " budget=800\n";
    CHECK(elapsed < 800);
}

void t5b() {
    Store store;
    throttle(store);
    store.origin->body = pattern(kMovieBytes, 14);
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    CHECK(readAt(*reader, 0, 65536));
    const auto at = static_cast<std::uint64_t>(kMovieBytes / 2);
    const auto start = Clock::now();
    CHECK(readAt(*reader, at, 120000));
    const auto elapsed = ms(Clock::now() - start);
    std::cout << "T5b seek-30s bytes-ready ms=" << elapsed << " budget=450\n";
    CHECK(elapsed < 450);
}

struct Played { unsigned late = 0, slow = 0; };

Played play(cache::Partial& entry, std::chrono::seconds length, std::size_t frame, Clock::time_point& firstPicture) {
    auto reader = entry.lease().openReader();
    CHECK(readAt(*reader, 0, frame));
    firstPicture = Clock::now();
    Played played;
    const auto frames = static_cast<std::size_t>(length.count()) * 30;
    for (std::size_t i = 1; i < frames; ++i) {
        const auto due = firstPicture + std::chrono::microseconds(i * 33333);
        std::this_thread::sleep_until(due - 20ms);
        const bool present = reader->available(i * frame) >= frame;
        CHECK(readAt(*reader, i * frame, frame));
        if (Clock::now() > due) { ++played.slow; if (!present) ++played.late; }
    }
    return played;
}

void t5c() {
    Store store;
    throttle(store);
    store.origin->body = pattern(kMovieBytes, 15);
    auto entry = store.open(store.options());
    Clock::time_point first;
    const auto played = play(*entry, 15s, 6'000'000 / 8 / 30, first);
    std::cout << "T5c late-frames=" << played.late << " (any cause " << played.slow << ") over 15 s, requests=" << store.requests() << "\n";
    CHECK(played.late == 0);
}

void t11() {
    Store store;
    store.origin->rtt = 2ms;
    store.origin->body = pattern(20 * 6'000'000 / 8, 16);
    std::vector<std::shared_ptr<cache::Partial>> entries;
    for (int i = 0; i < 12; ++i) entries.push_back(store.open(store.options("clip" + std::to_string(i))));
    std::atomic<unsigned> late = 0, slow = 0;
    {
        std::vector<std::jthread> players;
        for (auto& entry : entries) players.emplace_back([&late, &slow, entry] {
            Clock::time_point first;
            const auto played = play(*entry, 10s, 6'000'000 / 8 / 30, first);
            late += played.late;
            slow += played.slow;
        });
    }
    std::cout << "T11 clips=12 late-frames=" << late << " (any cause " << slow << ") scheduler-peak=" << store.scheduler->peak() << "\n";
    CHECK(late == 0);
    CHECK(store.scheduler->peak() <= 6);
}

// Thread-safe executor that holds jobs until released, so a test can see what runs off the fetch thread.
struct Gate {
    std::mutex mutex;
    std::condition_variable_any changed;
    std::deque<std::function<void()>> jobs;
    bool open = false;
    std::atomic<unsigned> ran = 0;
    std::jthread worker{[this](std::stop_token stop) {
        for (;;) {
            std::function<void()> job;
            {
                std::unique_lock lock(mutex);
                if (!changed.wait(lock, stop, [&] { return open && !jobs.empty(); })) return;
                job = std::move(jobs.front());
                jobs.pop_front();
            }
            job();
            ++ran;
        }
    }};
    std::function<void(Priority, std::function<void()>)> post() {
        return [this](Priority, std::function<void()> job) { { std::lock_guard lock(mutex); jobs.push_back(std::move(job)); } changed.notify_all(); };
    }
    void release() { { std::lock_guard lock(mutex); open = true; } changed.notify_all(); }
};

void workLane() {
    Store store;
    store.origin->body = pattern(cache::kBlockSize, 20);
    Gate gate;
    auto options = store.options();
    options.post = gate.post();
    auto entry = store.open(options);
    auto reader = entry->lease().openReader();
    std::atomic<bool> done = false;
    std::jthread read([&] { CHECK(readAt(*reader, 0, 100)); done = true; });
    const auto deadline = Clock::now() + 2s;
    while (Clock::now() < deadline) {
        std::lock_guard lock(gate.mutex);
        if (gate.jobs.size() >= 4) break;
    }
    std::this_thread::sleep_for(50ms);
    CHECK(!done && entry->present() == 0 && gate.ran == 0);
    gate.release();
    read.join();
    CHECK(done);
    entry->stop();
}

void prefetch() {
    Store store;
    store.origin->body = pattern(16 * cache::kBlockSize, 21);
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    reader->prefetch(4 * cache::kBlockSize, 3 * cache::kBlockSize);
    const auto deadline = Clock::now() + 2s;
    while (reader->available(4 * cache::kBlockSize) < 3 * cache::kBlockSize && Clock::now() < deadline) std::this_thread::sleep_for(1ms);
    CHECK(reader->available(4 * cache::kBlockSize) >= 3 * cache::kBlockSize);
    CHECK(reader->available(0) == 0);
    auto value = readAt(*reader, 5 * cache::kBlockSize, 100);
    CHECK(value && value.value() == store.origin->body.substr(5 * cache::kBlockSize, 100));
    const auto before = store.requests();
    reader->prefetch(4 * cache::kBlockSize, 3 * cache::kBlockSize);
    std::this_thread::sleep_for(20ms);
    CHECK(store.requests() == before);
    entry->stop();
}

void priority() {
    Store store;
    store.origin->body = pattern(8 * cache::kBlockSize, 22);
    auto entry = store.open(store.options());
    auto reader = entry->lease().openReader();
    reader->setPriority(Priority::Default);
    CHECK(readAt(*reader, 0, 100));
    reader->setPriority(Priority::Interactive);
    CHECK(readAt(*reader, 5 * cache::kBlockSize, 100));
    std::lock_guard lock(store.origin->mutex);
    CHECK(store.origin->log.size() >= 2);
    CHECK(store.origin->log[0].priority == Priority::Default);
    CHECK(store.origin->log.back().priority == Priority::Interactive && store.origin->log.back().start == 5 * cache::kBlockSize);
}

cache::RangeSource rangeSource(Store& store) { return cache::RangeSource{store.fetcher, false, {}}; }

cache::Options cacheOptions(Store& store, Gate* gate = nullptr) {
    cache::Options options;
    options.root = store.dir.path / "cache";
    options.serverKey = "server";
    options.userKey = "user";
    options.post = gate ? gate->post() : store.post();
    return options;
}

void cacheRanged() {
    Store store;
    store.origin->body = pattern(24 * cache::kBlockSize + 5, 23);
    store.origin->bandwidth = 20'000'000;
    Gate gate;
    gate.release();
    cache::Cache cache(cacheOptions(store, &gate));
    const cache::Key key{"asset", MediaVariant::Original, "r1", "video/mp4", store.origin->body.size()};
    auto first = cache.acquireRanged(key, rangeSource(store));
    CHECK(first);
    auto reader = first.value().openReader();
    auto head = readAt(*reader, 0, 100);
    CHECK(head && head.value() == store.origin->body.substr(0, 100));
    CHECK(!first.value().complete());
    auto second = cache.acquireRanged(key, rangeSource(store));
    CHECK(second && second.value().cacheKey() == first.value().cacheKey());
    CHECK(first.value().whenComplete().wait());
    CHECK(gate.ran > 0);
    std::ifstream file(cache.pathFor(key), std::ios::binary);
    std::string disk((std::istreambuf_iterator<char>(file)), {});
    CHECK(disk == store.origin->body);
    const auto requests = store.requests();
    auto third = cache.acquireRanged(key, rangeSource(store));
    CHECK(third && third.value().complete());
    auto tail = readAt(*third.value().openReader(), 24 * cache::kBlockSize, 5);
    CHECK(tail && tail.value() == store.origin->body.substr(24 * cache::kBlockSize));
    CHECK(store.requests() == requests);
}

void cacheStop() {
    Store store;
    store.origin->body = pattern(cache::kBlockSize, 24);
    store.origin->rtt = 2s;
    cache::Cache cache(cacheOptions(store));
    auto lease = cache.acquireRanged({"asset", MediaVariant::Original, "r1", {}, cache::kBlockSize}, rangeSource(store));
    CHECK(lease);
    auto reader = lease.value().openReader();
    Clock::time_point stopped;
    std::jthread stopper([&] { std::this_thread::sleep_for(50ms); stopped = Clock::now(); cache.stop(); });
    auto value = readAt(*reader, 0, 10);
    const auto woke = Clock::now();
    stopper.join();
    CHECK(!value && value.error().code == Errc::Cancelled);
    std::cout << "T10 partial read after stop ms=" << ms(woke - stopped) << " budget=20\n";
    CHECK(woke - stopped < 20ms);
}

void cacheSignOut() {
    Store store;
    store.origin->body = pattern(8 * cache::kBlockSize, 25);
    cache::Cache cache(cacheOptions(store));
    const cache::Key key{"asset", MediaVariant::Original, "r1", {}, store.origin->body.size()};
    auto lease = cache.acquireRanged(key, rangeSource(store));
    CHECK(lease);
    auto reader = lease.value().openReader();
    // Set before the first read: a fill call that starts early must not bring block 6 before the sign-out.
    { std::lock_guard lock(store.origin->mutex); store.origin->rtt = 2s; store.origin->rttFrom = cache::kBlockSize; }
    CHECK(readAt(*reader, 0, 100));
    std::jthread out([&] { std::this_thread::sleep_for(50ms); cache.signOut(); });
    auto value = readAt(*reader, 6 * cache::kBlockSize, 10);
    out.join();
    CHECK(!value && value.error().code == Errc::SignedOut);
    std::vector<fs::path> left;
    for (const auto& entry : fs::recursive_directory_iterator(cache.folder()))
        if (entry.is_regular_file() && entry.path().filename().string().find(".part") != std::string::npos) left.push_back(entry.path());
    CHECK(left.empty());
    CHECK(!cache.acquireRanged(key, rangeSource(store)));
}

// STOR-1: unknown-length sequential HTTP 200 (chunked, no Content-Length, no options.size)
// must establish total on clean framed EOF, complete once, and wake EOF readers.
void unknownLengthSequential() {
    {
        Store store;
        store.origin->body = pattern(2 * cache::kBlockSize + 13, 31);
        store.origin->ranges = false;
        store.origin->omitContentLength = true;
        store.origin->chunkedHeader = true;
        auto entry = store.open(store.options());
        auto lease = entry->lease();
        auto reader = lease.openReader();
        auto body = readAt(*reader, 0, store.origin->body.size() + 1024);
        CHECK(body && body.value() == store.origin->body);
        CHECK(lease.whenComplete().wait());
        CHECK(store.requests() == 1);
        CHECK(entry->stats().promoted);
        CHECK(fs::exists(store.dir.path / "a.media"));
        std::ifstream file(store.dir.path / "a.media", std::ios::binary);
        std::string disk((std::istreambuf_iterator<char>(file)), {});
        CHECK(disk == store.origin->body);
    }
    {
        Store store;
        store.origin->body.clear();
        store.origin->ranges = false;
        store.origin->omitContentLength = true;
        store.origin->chunkedHeader = true;
        auto opts = store.options("empty");
        opts.fill = true;
        auto entry = store.open(std::move(opts));
        auto lease = entry->lease();
        CHECK(lease.whenComplete().wait());
        CHECK(store.requests() == 1);
        CHECK(entry->stats().promoted);
        CHECK(fs::exists(store.dir.path / "empty.media") && fs::file_size(store.dir.path / "empty.media") == 0);
    }
}

// STOR-3: failed promotion must clear promoting, record error, fail current waiters,
// and settle subsequent whenComplete() waiters with the error instead of stranding.
void promoteFailure() {
    // Part A: direct rename failure (parent path of final is an existing regular file).
    {
        Store store;
        store.origin->body = pattern(cache::kBlockSize, 32);
        {
            std::ofstream blocker(store.dir.path / "blocker", std::ios::binary);
            blocker << "file";
        }
        auto options = store.options("direct");
        options.fill = true;
        options.final = store.dir.path / "blocker" / "direct.media";
        auto entry = store.open(std::move(options));
        auto lease = entry->lease();
        auto first = lease.whenComplete().wait();
        CHECK(!first && first.error().code == Errc::Internal);
        CHECK(!entry->stats().promoted && entry->stats().failed);
        // Subsequent waiter must settle immediately with the recorded error.
        auto second = lease.whenComplete().wait();
        CHECK(!second && second.error().code == Errc::Internal);
    }
    // Part B: publish callback failure.
    {
        Store store;
        store.origin->body = pattern(cache::kBlockSize, 33);
        auto options = store.options("hook");
        options.fill = true;
        options.publish = [](const fs::path&, const fs::path&, std::uint64_t) -> Result<std::shared_ptr<const void>> {
            return Error{Errc::Busy, "simulated publish failure", {}};
        };
        auto entry = store.open(std::move(options));
        auto lease = entry->lease();
        auto first = lease.whenComplete().wait();
        CHECK(!first && first.error().code == Errc::Busy);
        CHECK(!entry->stats().promoted && entry->stats().failed);
        auto second = lease.whenComplete().wait();
        CHECK(!second && second.error().code == Errc::Busy);
    }
    // Part C (F1): promote() observing a pre-existing error/stop after persist() must not
    // self-deadlock on state.mutex when invoking failPromote().
    {
        Store store;
        Gate gate;
        auto options = store.options("pre-stopped");
        options.size = 0;
        options.post = gate.post();
        auto entry = store.open(std::move(options));
        auto lease = entry->lease();
        auto op = lease.whenComplete();
        // promote() is now queued on `gate`; stop() sets state.error before promote() runs.
        entry->stop();
        gate.release();
        auto first = std::move(op).wait();
        CHECK(!first && first.error().code == Errc::Cancelled);
        // Wait for the queued promote() job to run and return (proves no self-deadlock on state.mutex).
        const auto deadline = Clock::now() + 2s;
        while (gate.ran.load() < 1 && Clock::now() < deadline) std::this_thread::sleep_for(1ms);
        CHECK(gate.ran.load() >= 1);
        entry->abort(Error{Errc::Cancelled, "drained", {}});
        CHECK(!entry->stats().promoted && entry->stats().failed);
        CHECK(!fs::exists(store.dir.path / "pre-stopped.media"));
        auto second = lease.whenComplete().wait();
        CHECK(!second && second.error().code == Errc::Cancelled);
    }
}

// STOR-4: zero-byte partial files and fully recovered partial files must schedule promote()
// when whenComplete() is called instead of stranding waiters.
void recoveredAndEmptyComplete() {
    // Part A: options.size == 0.
    {
        Store store;
        auto options = store.options("zero");
        options.size = 0;
        auto entry = store.open(std::move(options));
        auto lease = entry->lease();
        CHECK(lease.whenComplete().wait());
        CHECK(store.requests() == 0);
        CHECK(entry->stats().promoted);
        CHECK(fs::exists(store.dir.path / "zero.media") && fs::file_size(store.dir.path / "zero.media") == 0);
    }
    // Part B: crash between bitmap persist (all blocks durable) and final rename.
    {
        Store store;
        store.origin->body = pattern(2 * cache::kBlockSize, 34);
        auto options = store.options("recovered");
        options.fill = true;
        options.publish = [](const fs::path&, const fs::path&, std::uint64_t) -> Result<std::shared_ptr<const void>> {
            return Error{Errc::Internal, "simulated crash before rename", {}};
        };
        {
            auto crashed = store.open(options);
            auto res = crashed->lease().whenComplete().wait();
            CHECK(!res);
            CHECK(!fs::exists(store.dir.path / "recovered.media"));
            CHECK(fs::exists(store.dir.path / "recovered.part.bitmap"));
        }
        const auto requestsBefore = store.requests();
        options.publish = {};
        auto resumed = store.open(std::move(options));
        CHECK(resumed->present() == store.origin->body.size());
        auto lease = resumed->lease();
        CHECK(lease.whenComplete().wait());
        CHECK(store.requests() == requestsBefore);
        CHECK(resumed->stats().promoted);
        CHECK(fs::exists(store.dir.path / "recovered.media"));
        std::ifstream file(store.dir.path / "recovered.media", std::ios::binary);
        std::string disk((std::istreambuf_iterator<char>(file)), {});
        CHECK(disk == store.origin->body);
    }
}

// STOR-5: ranged promotion through Cache must hold cache locks, retain a shared .pin for
// live ranged leases, clean up unpinned old revisions, and enforce budget eviction.
void cacheRangedBudgetPin() {
    Store store;
    const std::uint64_t itemSize = 2 * cache::kBlockSize;
    store.origin->body = pattern(itemSize, 35);
    auto opts = cacheOptions(store);
    opts.budget = itemSize;
    cache::Cache cache(std::move(opts));

    const cache::Key keyA1{"assetA", MediaVariant::Original, "r1", "video/mp4", itemSize};
    const cache::Key keyA2{"assetA", MediaVariant::Original, "r2", "video/mp4", itemSize};
    const cache::Key keyB1{"assetB", MediaVariant::Original, "r1", "video/mp4", itemSize};

    // 1. Live promoted ranged lease holds a shared .pin, protecting its file from eviction.
    auto leaseA1 = cache.acquireRanged(keyA1, rangeSource(store));
    CHECK(leaseA1);
    CHECK(leaseA1.value().whenComplete().wait());
    CHECK(fs::exists(cache.pathFor(keyA1)));
    cache.evict();
    CHECK(fs::exists(cache.pathFor(keyA1)));

    // 2. While A1 is pinned, promoting A2 keeps A1 intact; once A1 is released, a new revision
    //    or budget eviction removes unpinned old revisions / entries.
    leaseA1 = Error{};
    auto leaseA2 = cache.acquireRanged(keyA2, rangeSource(store));
    CHECK(leaseA2);
    CHECK(leaseA2.value().whenComplete().wait());
    CHECK(fs::exists(cache.pathFor(keyA2)));
    // Old revision r1 of assetA was unpinned, so r2's publication cleaned it up automatically.
    CHECK(!fs::exists(cache.pathFor(keyA1)));

    // 3. Drop A2 lease, promote B1: budget eviction runs automatically during B1's promotion
    //    and evicts unpinned A2 so cache.bytes() stays within budget while live B1 stays pinned.
    leaseA2 = Error{};
    auto leaseB1 = cache.acquireRanged(keyB1, rangeSource(store));
    CHECK(leaseB1);
    CHECK(leaseB1.value().whenComplete().wait());
    CHECK(fs::exists(cache.pathFor(keyB1)));
    CHECK(!fs::exists(cache.pathFor(keyA2)));
    CHECK(cache.bytes() <= itemSize);

    // Explicit evict while B1 lease is still alive cannot delete B1.
    cache.evict();
    CHECK(fs::exists(cache.pathFor(keyB1)));
}
} // namespace

int main(int argc, char** argv) {
    setThreadRole(ThreadRole::Worker);
    const std::map<std::string, void (*)()> cases{
        {"replace", replace}, {"no-validator", noValidator}, {"weak-validator", weakValidator},
        {"ignores-range", ignoresRange}, {"short-body", shortBody}, {"signed-same", signedSame},
        {"signed-changed", signedChanged}, {"signed-refused", signedRefused}, {"crash", crash},
        {"stop", stopBlocked}, {"promote", promote}, {"t5a-faststart", [] { t5a(false); }},
        {"t5a-trailing", [] { t5a(true); }}, {"t5b", t5b}, {"t5c", t5c}, {"t11", t11},
        {"work-lane", workLane}, {"prefetch", prefetch}, {"priority", priority}, {"cache-ranged", cacheRanged},
        {"cache-stop", cacheStop}, {"cache-signout", cacheSignOut},
        {"unknown-length-sequential", unknownLengthSequential},
        {"promote-failure", promoteFailure},
        {"recovered-and-empty-complete", recoveredAndEmptyComplete},
        {"cache-ranged-budget-pin", cacheRangedBudgetPin}};
    try {
        if (argc != 2 || !cases.contains(argv[1])) throw std::runtime_error("unknown case");
        cases.at(argv[1])();
        std::cout << "PASS media_partial_" << argv[1] << "\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL media_partial_" << (argc > 1 ? argv[1] : "") << ": " << error.what() << "\n";
        return 1;
    }
}
