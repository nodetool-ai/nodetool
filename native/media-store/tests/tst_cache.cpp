#include <nodetool/media/cache.h>

#include <array>
#include <atomic>
#include <chrono>
#include <fstream>
#include <future>
#include <iostream>
#include <random>
#include <stdexcept>
#include <thread>
#ifndef _WIN32
#include <sys/wait.h>
#include <unistd.h>
#endif

using namespace nodetool;
namespace cache = nodetool::media::cache;
namespace fs = std::filesystem;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {
// Main test thread only. Removes only its own temporary directory.
struct Directory {
    fs::path path = fs::temp_directory_path() / ("media-cache-" + std::to_string(std::random_device{}()));
    Directory() { fs::create_directory(path); }
    Directory(const Directory&) = delete;
    Directory& operator=(const Directory&) = delete;
    ~Directory() { fs::remove_all(path); }
};

std::span<const std::byte> bytes(std::string_view text) { return std::as_bytes(std::span(text)); }
cache::Key key(std::string id = "asset", std::string revision = "v1") { return {std::move(id), MediaVariant::Original, std::move(revision), "video/mp4", 5}; }

std::string read(MediaLease& lease) {
    std::array<std::byte, 5> buffer{};
    auto reader = lease.openReader();
    auto result = reader->read(0, buffer);
    CHECK(result && result.value() == 5);
    return std::string(reinterpret_cast<const char*>(buffer.data()), buffer.size()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): ASCII test bytes
}

void publish(cache::Admission& admission) {
    CHECK(admission.writer);
    CHECK(admission.writer->append(bytes("media")));
    CHECK(admission.writer->publish());
}

void cacheRules() {
    Directory directory;
    cache::Cache store({directory.path, "server", "user", 5});
    CHECK(cache::digest("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    CHECK(cache::digest("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    CHECK(store.pathFor(key()).string().ends_with("/server/user/asset/original/v1.media"));
    auto variant = key(); variant.variant = MediaVariant::Proxy;
    CHECK(store.pathFor(variant) != store.pathFor(key()));
    auto unsafe = key("../asset", "../revision");
    CHECK(store.pathFor(unsafe).string().find("/../") == std::string::npos);
    auto first = store.acquire(key()); CHECK(first);
    auto second = store.acquire(key()); CHECK(second && !second.value().writer);
    CHECK(!first.value().lease.complete());
    publish(first.value());
    CHECK(first.value().lease.complete());
    CHECK(read(second.value().lease) == "media");
    auto reader = first.value().lease.openReader();
    auto clone = first.value().lease.clone();
    auto newer = store.acquire(key("asset", "v2")); CHECK(newer); publish(newer.value());
    CHECK(fs::exists(store.pathFor(key())));
    store.evict();
    CHECK(store.bytes() == 10);
    first = Error{}; second = Error{}; clone = newer.value().lease.clone();
    store.evict(); CHECK(fs::exists(store.pathFor(key())));
    reader.reset(); store.evict(); CHECK(!fs::exists(store.pathFor(key())));
    CHECK(store.bytes() == 5);
    auto hit = store.acquire(key("asset", "v2")); CHECK(hit && !hit.value().writer);
    const auto modified = fs::last_write_time(store.pathFor(key("asset", "v2")));
    CHECK(read(hit.value().lease) == "media");
    CHECK(fs::last_write_time(store.pathFor(key("asset", "v2"))) == modified);
    CHECK(std::move(hit.value().lease.whenComplete()).wait());
    CHECK(!fs::exists(store.pathFor(key("asset", "v3"))));
    auto shortFile = store.acquire(key("short")); CHECK(shortFile);
    CHECK(shortFile.value().writer->append(bytes("bad")));
    CHECK(!shortFile.value().writer->publish());
    shortFile.value().writer->fail({Errc::Corrupt, "short", {}});
    CHECK(!std::move(shortFile.value().lease.whenComplete()).wait());
    CHECK(!fs::exists(store.pathFor(key("short"))));
    auto longFile = store.acquire(key("long")); CHECK(longFile);
    CHECK(!longFile.value().writer->append(bytes("too long")));
    CHECK(!fs::exists(store.pathFor(key("long"))));
}

void cancelRules() {
    Directory directory;
    cache::Cache store({directory.path, "server", "user"});
    auto pending = store.acquire(key()); CHECK(pending);
    auto reader = pending.value().lease.openReader();
    std::promise<void> entered;
    std::stop_source stop;
    auto thread = std::async(std::launch::async, [&] {
        std::array<std::byte, 5> buffer{};
        entered.set_value();
        return reader->read(0, buffer, stop.get_token());
    });
    entered.get_future().wait();
    const auto start = std::chrono::steady_clock::now(); stop.request_stop();
    auto result = thread.get(); CHECK(!result && result.error().code == Errc::Cancelled);
    CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(20));
    auto complete = pending.value().lease.whenComplete();
    store.stop(); CHECK(!std::move(complete).wait());
    CHECK(!store.acquire(key("other")));
}

void signout() {
    Directory directory;
    cache::Cache store({directory.path, "server", "account-stable"});
    auto held = store.acquire(key()); CHECK(held); publish(held.value());
    CHECK(store.bytes() == 5);
    store.signOut(); CHECK(store.bytes() == 0);
    CHECK(!store.acquire(key()));
    auto reader = held.value().lease.openReader();
    std::array<std::byte, 5> buffer{};
    CHECK(!reader->read(0, buffer));
}

void recovery() {
    Directory directory;
#ifndef _WIN32
    auto interrupted = key("interrupted");
    interrupted.size = 128 * 1024;
    const auto pid = ::fork(); CHECK(pid >= 0);
    if (!pid) {
        cache::Cache crashed({directory.path, "server", "user"});
        auto entry = crashed.acquire(interrupted);
        const std::string body(*interrupted.size, 'c');
        if (!entry || !entry.value().writer->append(bytes(body))) ::_exit(1);
        bool written = false;
        for (const auto& file : fs::recursive_directory_iterator(crashed.folder() / ".parts")) {
            if (file.path().extension() == ".part" && file.file_size() > 0) written = true;
        }
        if (!written || fs::exists(crashed.pathFor(interrupted))) ::_exit(2);
        ::_exit(0);
    }
    int status = 0; CHECK(::waitpid(pid, &status, 0) == pid && status == 0);
    bool abandoned = false;
    for (const auto& file : fs::recursive_directory_iterator(directory.path)) {
        if (file.path().extension() == ".part" && file.file_size() > 0) abandoned = true;
    }
    CHECK(abandoned);
#endif
    cache::Cache recovered({directory.path, "server", "user"});
    CHECK(recovered.bytes() == 0);
    auto entry = recovered.acquire(key()); CHECK(entry && entry.value().writer);
    publish(entry.value()); CHECK(read(entry.value().lease) == "media");
    CHECK(std::distance(fs::directory_iterator(recovered.folder() / ".parts"), fs::directory_iterator{}) == 1);
}

void lru() {
    Directory directory;
    cache::Cache store({directory.path, "server", "user", 0});
    for (const auto* id : {"old", "recent", "new"}) {
        auto entry = store.acquire(key(id)); CHECK(entry); publish(entry.value());
    }
    auto recent = store.acquire(key("recent")); CHECK(recent && !recent.value().writer);
    recent = Error{};
    cache::Cache bounded({directory.path, "server", "user", 10});
    bounded.evict();
    CHECK(!fs::exists(store.pathFor(key("old"))));
    CHECK(fs::exists(store.pathFor(key("recent"))));
    CHECK(fs::exists(store.pathFor(key("new"))));
    CHECK(bounded.bytes() == 10);
}

void crossCache() {
    Directory directory;
    cache::Cache first({directory.path / "real", "server", "user", 1});
#ifndef _WIN32
    fs::create_directory_symlink(directory.path / "real", directory.path / "alias");
    cache::Cache other({directory.path / "alias", "server", "user", 1});
#else
    cache::Cache other({directory.path / "real", "server", "user", 1});
#endif
    auto held = first.acquire(key()); CHECK(held); publish(held.value());
    auto copy = other.acquire(key()); CHECK(copy && !copy.value().writer);
    held = Error{}; other.evict(); CHECK(first.bytes() == 5);
    copy = Error{}; other.evict(); CHECK(first.bytes() == 0);
}

// A lease query on the model thread must not wait for the sync and rename of a publication.
void publishLock() {
    Directory directory;
    std::promise<void> synced;
    std::promise<void> release;
    auto released = release.get_future().share();
    cache::Options options{directory.path, "server", "user", 0};
    options.afterSync = [&] { synced.set_value(); released.wait(); };
    cache::Cache store(options);
    const std::vector<std::byte> chunk(1024, std::byte{1});
    auto admission = store.acquire({"large", MediaVariant::Original, "v1", "video/mp4", std::uint64_t{chunk.size()}});
    CHECK(admission && admission.value().writer);
    CHECK(admission.value().writer->append(chunk));
    auto lease = admission.value().lease.clone();
    auto publishing = std::async(std::launch::async, [&] { return admission.value().writer->publish(); });
    synced.get_future().wait();
    // The publisher holds between sync and rename. A lease query must not wait for it.
    auto query = std::async(std::launch::async, [&] { return lease.complete(); });
    const bool answered = query.wait_for(std::chrono::seconds(2)) == std::future_status::ready;
    release.set_value();
    CHECK(answered);
    CHECK(!query.get());
    CHECK(publishing.get());
    CHECK(lease.complete());
}

// A failed download removes its part file on the writer's thread, not on the
// thread that drops the last lease.
void failedPartLeavesWithWriter() {
    Directory directory;
    cache::Cache store({directory.path, "server", "user", 0});
    auto admission = store.acquire(key("failed")); CHECK(admission && admission.value().writer);
    CHECK(admission.value().writer->append(bytes("me")));
    const auto parts = [&] {
        std::size_t count = 0;
        for (const auto& entry : fs::recursive_directory_iterator(directory.path)) count += entry.path().extension() == ".part";
        return count;
    };
    CHECK(parts() == 1);
    admission.value().writer->fail({Errc::Offline, "dropped", {}});
    admission.value().writer.reset();
    CHECK(!admission.value().lease.complete());
    CHECK(parts() == 0);
}

// STOR-2: concurrent file access/removal during evict() must not violate strict weak ordering.
void evictConcurrent() {
    Directory directory;
    cache::Cache unlimited({directory.path, "server", "user", 0});
    constexpr int kFiles = 64;
    std::vector<fs::path> paths;
    paths.reserve(kFiles);
    for (int i = 0; i < kFiles; ++i) {
        auto admission = unlimited.acquire(key("item-" + std::to_string(i), "v1"));
        CHECK(admission);
        publish(admission.value());
        paths.push_back(unlimited.pathFor(key("item-" + std::to_string(i), "v1")));
    }
    std::atomic<bool> stop = false;
    std::jthread mutator([&] {
        int tick = 0;
        while (!stop.load(std::memory_order_relaxed)) {
            const auto& path = paths[static_cast<std::size_t>(tick++) % paths.size()];
            std::error_code ec;
            fs::last_write_time(path, fs::file_time_type::clock::now(), ec);
            if ((tick % 17) == 0) {
                fs::remove(path, ec);
            }
        }
    });
    cache::Cache bounded({directory.path, "server", "user", 50});
    for (int i = 0; i < 40; ++i) bounded.evict();
    stop.store(true, std::memory_order_relaxed);
    mutator.join();
    CHECK(bounded.bytes() <= 50);
}
} // namespace

int main(int argc, char** argv) {
    try {
        CHECK(argc == 2);
        const std::string test = argv[1];
        if (test == "layout") cacheRules();
        else if (test == "cancel") cancelRules();
        else if (test == "signout") signout();
        else if (test == "recovery") recovery();
        else if (test == "cross-cache") crossCache();
        else if (test == "lru") lru();
        else if (test == "publish-lock") publishLock();
        else if (test == "failed-part") failedPartLeavesWithWriter();
        else if (test == "evict-concurrent") evictConcurrent();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS media_cache_" << test << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL media_cache: " << error.what() << '\n';
        return 1;
    }
}
