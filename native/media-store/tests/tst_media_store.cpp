#include <nodetool/media/fake.h>
#include <nodetool/media/local.h>
#include <nodetool/media/media.h>
#include <nodetool/media/remote.h>

#include <array>
#include <atomic>
#include <barrier>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <deque>
#include <fstream>
#include <future>
#include <iostream>
#include <random>
#include <stdexcept>
#include <thread>

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif

using namespace nodetool;
using namespace std::chrono_literals;
namespace fs = std::filesystem;

namespace {
void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

Bytes toBytes(std::string_view text) {
    auto span = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(span.begin(), span.end()));
}

// Main test thread only. Removes only its own temporary directory.
struct Directory {
    fs::path path = fs::temp_directory_path() / ("media-store-" + std::to_string(std::random_device{}()));
    Directory() { require(fs::create_directory(path), "cannot create scratch folder"); }
    Directory(const Directory&) = delete;
    Directory& operator=(const Directory&) = delete;
    ~Directory() { std::error_code ec; fs::remove_all(path, ec); }
};

// Thread-safe post queue, drained on the callback thread.
class Queue : public Receiver {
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

// ---------------- MediaLease / ByteReader tests ----------------

void replacement(const fs::path& path) {
    const auto fresh = path.parent_path() / "replacement";
    std::ofstream(path, std::ios::binary) << "old!";
    auto old = MediaLease::openLocal(path).value();
    auto reader = old.clone().openReader();
    std::ofstream(fresh, std::ios::binary) << "new!";
#ifdef _WIN32
    require(MoveFileExW(fresh.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING), "replace open file");
#else
    fs::rename(fresh, path);
#endif
    auto current = MediaLease::openLocal(path).value();
    require(current.cacheKey() != old.cacheKey(), "replacement reused cache key");
    auto currentReader = current.openReader();
    old = std::move(current);
    // The empty state is part of the moved-from lease contract.
    // NOLINTNEXTLINE(bugprone-use-after-move,clang-analyzer-cplusplus.Move)
    require(!current.openReader() && current.size() == 0 && current.cacheKey().empty(), "moved lease retained a file");
    std::array<char, 4> bytes{};
    auto into = std::as_writable_bytes(std::span(bytes));
    require(reader->read(0, into).value() == 4 && std::string_view(bytes.data(), 4) == "old!", "lost old descriptor");
    require(currentReader->read(0, into).value() == 4 && std::string_view(bytes.data(), 4) == "new!", "wrong replacement bytes");
    require(reader->read(1, into).value() == 3 && bytes[0] == 'l', "wrong positional read");
    require(reader->read(4, into).value() == 0, "missing EOF");
}

void independentReaders(const fs::path& path) {
    auto lease = MediaLease::openLocal(path).value();
    std::barrier start(2);
    auto checkByte = [&](std::unique_ptr<ByteReader> reader, std::uint64_t offset, char expected) {
        std::array<char, 1> byte{};
        std::stop_source stop;
        start.arrive_and_wait();
        for (int i = 0; i < 128; ++i) {
            auto n = reader->read(offset, std::as_writable_bytes(std::span(byte)), stop.get_token());
            if (!n || n.value() != 1 || byte[0] != expected) return false;
        }
        return true;
    };
    auto first = std::async(std::launch::async, checkByte, lease.openReader(), 0, 'n');
    require(checkByte(lease.openReader(), 2, 'w') && first.get(), "readers shared a file position");
}

void teardown(const fs::path& path, bool preStopped) {
    std::stop_source stop;
    std::promise<void> running;
    std::promise<void> release;
    auto ready = running.get_future();
    auto done = std::async(std::launch::async, [&, released = release.get_future()] {
        auto reader = MediaLease::openLocal(path, stop.get_token()).value().openReader();
        std::array<std::byte, 4> bytes{};
        const auto token = stop.get_token();
        if (!reader->read(0, bytes, token)) return false;
        running.set_value();
        if (preStopped) released.wait();
        const auto limit = std::chrono::steady_clock::now() + 2s;
        do {
            auto result = reader->read(0, bytes, token);
            if (!result) return result.error().code == Errc::Cancelled;
        } while (std::chrono::steady_clock::now() < limit);
        return false;
    });
    const bool started = ready.wait_for(1s) == std::future_status::ready;
    if (preStopped) stop.request_stop();
    const auto start = std::chrono::steady_clock::now();
    if (!preStopped) stop.request_stop();
    release.set_value();
    require(started, "worker did not start");
    require(done.wait_until(start + 100ms) == std::future_status::ready, "reader exceeded stalled-decoder grace");
    require(done.get(), "stop did not cancel read");
    const auto elapsed = std::chrono::steady_clock::now() - start;
    require(elapsed < 100ms, "stop and destruction exceeded 100 ms");
}

void leaseTests() {
    Directory dir;
    const auto path = dir.path / "asset";
    require(!MediaLease::openLocal(path), "opened missing file");
    require(MediaLease::openLocal(dir.path).error().code == Errc::Invalid, "directory error");
    replacement(path);
    independentReaders(path);
    teardown(path, false);
    teardown(path, true);
    std::array<std::byte, 1> byte{};
    auto active = MediaLease::openLocal(path).value().openReader();
    fs::resize_file(path, 0);
    auto shortened = active->read(0, byte);
    require(!shortened && shortened.error().code == Errc::Conflict, "truncation reported clean EOF");
    auto local = MediaLease::openLocal(__FILE__).value();
    require(local.complete() && bool(local.whenComplete().wait()) && local.openReader()->available(0) == local.size(), "local extension");
}

// ---------------- LocalMediaStore tests ----------------

void localStoreTests() {
    Directory dir;
    const auto allowed = dir.path / "allowed";
    const auto outside = dir.path / "outside";
    const auto extra = dir.path / "extra";
    fs::create_directories(allowed);
    fs::create_directories(outside);
    fs::create_directories(extra);
    const auto fileIn = allowed / "clip.mp4";
    const auto fileOut = outside / "secret.mp4";
    const auto fileExtra = extra / "other.wav";
    std::ofstream(fileIn, std::ios::binary) << "local-video";
    std::ofstream(fileOut, std::ios::binary) << "secret";
    std::ofstream(fileExtra, std::ios::binary) << "audio";
#ifndef _WIN32
    fs::create_symlink(fileOut, allowed / "escape.mp4");
#endif

    MediaGrants grants;
    grants.readAssetMedia = true;
    grants.readPackageMedia = true;
    grants.mediaRoots = {allowed};

    media::local::Options opts;
    opts.resolveAsset = [fileIn](const MediaRef& ref, MediaUse use, std::stop_token) -> Result<media::local::ResolvedFile> {
        if (ref.id == "missing") return Error{Errc::NotFound, "no such asset", ref.id};
        return media::local::ResolvedFile{fileIn, use == MediaUse::Picture ? MediaVariant::Proxy : MediaVariant::Original, "video/mp4"};
    };
    opts.resolvePackage = [fileExtra](const MediaRef& ref, std::stop_token) -> Result<media::local::ResolvedFile> {
        if (ref.id != "package://demo/audio.wav") return Error{Errc::NotFound, "no such package", ref.id};
        return media::local::ResolvedFile{fileExtra, MediaVariant::Package, "audio/wav"};
    };

    auto opened = media::local::open(std::move(opts), grants);
    require(bool(opened), "open local store");
    auto store = std::move(opened).value();

    auto receiver = std::make_shared<Queue>();
    std::vector<MediaProgress> progress;
    auto sub = store->watchProgress(receiver, [&](const MediaProgress& p) { progress.push_back(p); });

    // File inside granted root succeeds.
    const auto fileRef = MediaRef{MediaRef::Kind::File, fileIn.string()};
    auto lease = store->acquire(fileRef, {}).wait();
    require(bool(lease), "local file acquire");
    require(lease.value().complete() && lease.value().size() == 11, "local file metadata");
    require(store->compatibilityPath(lease.value()) == fs::canonical(fileIn), "local compatibility path");
    std::array<char, 11> buf{};
    require(lease.value().openReader()->read(0, std::as_writable_bytes(std::span(buf))).value() == 11, "local file read");
    require(std::string_view(buf.data(), 11) == "local-video", "local file bytes");
    receiver->drain();
    require(progress.size() == 1 && progress[0].present == 11 && progress[0].size == 11, "local progress");

    // Missing file under granted root reports NotFound (not NotGranted).
    auto missingFile = store->acquire({MediaRef::Kind::File, (allowed / "missing.mp4").string()}, {}).wait();
    require(!missingFile && missingFile.error().code == Errc::NotFound, "missing file under granted root");

    // File outside root and symlink escape report NotGranted.
    auto deniedOut = store->acquire({MediaRef::Kind::File, fileOut.string()}, {}).wait();
    require(!deniedOut && deniedOut.error().code == Errc::NotGranted && deniedOut.error().subject == "mediaRoots", "outside root denied");
#ifndef _WIN32
    auto deniedEscape = store->acquire({MediaRef::Kind::File, (allowed / "escape.mp4").string()}, {}).wait();
    require(!deniedEscape && deniedEscape.error().code == Errc::NotGranted, "symlink escape denied");
#endif

    // grantMediaRoot expands roots dynamically.
    require(!store->acquire({MediaRef::Kind::File, fileExtra.string()}, {}).wait(), "extra root initially denied");
    store->grantMediaRoot(extra);
    require(bool(store->acquire({MediaRef::Kind::File, fileExtra.string()}, {}).wait()), "extra root granted");

    // Asset and package resolution through resolvers.
    auto assetLease = store->acquire({MediaRef::Kind::Asset, "a1"}, {MediaUse::Picture, Priority::Interactive}).wait();
    require(bool(assetLease) && assetLease.value().variant() == MediaVariant::Proxy && assetLease.value().contentType() == "video/mp4", "local asset resolver");
    auto pkgLease = store->acquire({MediaRef::Kind::Package, "package://demo/audio.wav"}, {}).wait();
    require(bool(pkgLease) && pkgLease.value().variant() == MediaVariant::Package && pkgLease.value().contentType() == "audio/wav", "local package resolver");

    // Batch resolve does not fail on denied or missing refs.
    const std::array batch{fileRef, MediaRef{MediaRef::Kind::File, fileOut.string()}, MediaRef{MediaRef::Kind::Asset, "missing"}};
    require(bool(store->resolve(batch).wait()), "local resolve batch");
    store->prefetch(fileRef, {});

    // Empty grants deny everything without invoking resolvers.
    auto deniedStore = media::local::open({}, {}).value();
    require(deniedStore->acquire({MediaRef::Kind::Asset, "a1"}, {}).wait().error().code == Errc::NotGranted, "local asset grant");
    require(deniedStore->acquire({MediaRef::Kind::Package, "p1"}, {}).wait().error().code == Errc::NotGranted, "local package grant");
    require(deniedStore->acquire(fileRef, {}).wait().error().code == Errc::NotGranted, "local file grant");

    // Store without resolvers returns Unsupported when granted.
    auto fileOnly = media::local::open({}, grants).value();
    require(fileOnly->acquire({MediaRef::Kind::Asset, "a1"}, {}).wait().error().code == Errc::Unsupported, "unconfigured asset resolver");
    require(fileOnly->acquire({MediaRef::Kind::Package, "p1"}, {}).wait().error().code == Errc::Unsupported, "unconfigured package resolver");

    store->setProject("proj1");
    require(store->grants().projectId == "proj1", "local setProject");
    require(store->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "local shutdown");
    require(deniedStore->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "denied shutdown");
    require(fileOnly->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "fileOnly shutdown");
}

// A native game stores each asset at games/<id>/assets/<sha256> in its project folder.
// A File ref with the absolute path and the project folder as media root resolves it.
void localGameAsset() {
    const auto root = fs::temp_directory_path() / ("media-game-asset-" + std::to_string(std::random_device{}()));
    const auto project = root / "project";
    const auto assets = project / "games" / "0123456789abcdef0123456789abcdef" / "assets";
    fs::create_directories(assets);
    const auto file = assets / std::string(64, 'e');
    std::ofstream(file, std::ios::binary) << "glb";
    MediaGrants grants;
    grants.projectId = "p1";
    grants.mediaRoots = {project};
    auto store = media::local::open({}, grants).value();
    auto lease = store->acquire({MediaRef::Kind::File, file.string()}, {MediaUse::Export, Priority::Interactive}).wait();
    require(bool(lease), "game asset lease");
    std::array<std::byte, 8> buffer{};
    auto read = lease.value().openReader()->read(0, buffer);
    require(read && read.value() == 3, "game asset bytes");
    auto workspace = store->acquire({MediaRef::Kind::File, "workspace://" + std::string(32, 'a') + "/games/" + std::string(32, 'b') + "/assets/" + std::string(64, 'e')}, {}).wait();
    require(!workspace && workspace.error().code == Errc::Unsupported, "local store refuses workspace refs");
    require(store->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "game asset shutdown");
    std::error_code ec;
    fs::remove_all(root, ec);
}

// ---------------- FakeMediaStore tests ----------------

// Test-thread owner. Shutdown drains all workers before members are destroyed.
struct FakeFixture {
    std::shared_ptr<media::fake::Link> link = std::make_shared<media::fake::Link>();
    std::shared_ptr<Lane> lane = std::make_shared<Lane>(2);
    std::unique_ptr<MediaStore> store;
    FakeFixture() {
        MediaGrants grants;
        grants.readAssetMedia = grants.readPackageMedia = true;
        grants.mediaRoots = {"/allowed"};
        store = media::fake::make({link, lane}, grants);
    }
    FakeFixture(const FakeFixture&) = delete;
    FakeFixture& operator=(const FakeFixture&) = delete;
    ~FakeFixture() { if (store) (void)store->shutdown(std::chrono::steady_clock::now() + 1s); }
    void put(MediaRef ref, std::string revision, std::string_view data = {}) {
        link->put({std::move(ref), std::move(revision), 4, MediaVariant::Proxy, "video/test", toBytes(data), {}});
    }
};

MediaRef asset() { return {MediaRef::Kind::Asset, "asset"}; }

void fakeGrants() {
    FakeFixture f;
    const std::array<MediaRef, 3> refs{asset(), MediaRef{MediaRef::Kind::Package, "package://sample"}, MediaRef{MediaRef::Kind::File, "/allowed/movie"}};
    for (const auto& ref : refs) f.put(ref, ref.id, "data");
    for (const auto& ref : refs) require(bool(f.store->acquire(ref, {}).wait()), "granted acquire");
    const auto lookedUp = f.link->lookups();
    auto denied = media::fake::make({f.link, {}}, {});
    require(bool(denied->resolve(refs).wait()), "denial failed whole batch");
    for (const auto& ref : refs) {
        auto result = denied->acquire(ref, {}).wait();
        const auto subject = ref.kind == MediaRef::Kind::Asset ? "readAssetMedia" :
                             ref.kind == MediaRef::Kind::Package ? "readPackageMedia" : "mediaRoots";
        require(!result && result.error().code == Errc::NotGranted && result.error().subject == subject, "empty grants bypassed");
        denied->prefetch(ref, {});
    }
    require(denied->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "denied shutdown");
    require(f.link->lookups() == lookedUp, "denied lookup touched held entries");
    const MediaRef outside{MediaRef::Kind::File, "/allowed-other/movie"};
    require(f.store->acquire(outside, {}).wait().error().code == Errc::NotGranted, "root prefix bypass");
    f.store->grantMediaRoot("/other");
    f.store->setProject("project");
    f.put({MediaRef::Kind::File, "/other/movie"}, "other", "data");
    require(bool(f.store->acquire({MediaRef::Kind::File, "/other/movie"}, {}).wait()), "updated root ignored");
    require(f.store->grants().projectId == "project", "scope projectId");
}

void fakeErrors() {
    FakeFixture f;
    f.put(asset(), "revision", "data");
    const MediaRef offline{MediaRef::Kind::Asset, "offline"};
    f.link->put({offline, "offline-version", 0, MediaVariant::Original, {}, {}, Error{Errc::Offline, "offline", "offline"}});
    const std::array refs{asset(), offline, MediaRef{MediaRef::Kind::Asset, "missing"}};
    require(bool(f.store->resolve(refs).wait()), "per-asset error failed batch");
    const auto count = f.link->lookups();
    require(bool(f.store->acquire(asset(), {}).wait()), "good asset failed with batch peer");
    require(f.store->acquire(offline, {}).wait().error().code == Errc::Offline, "lost per-asset error");
    require(f.store->acquire(refs[2], {}).wait().error().code == Errc::NotFound, "lost missing error");
    require(f.link->lookups() == count, "resolved acquire looked up again");
    std::array mutableRefs{asset()};
    auto pending = f.store->resolve(mutableRefs);
    mutableRefs[0] = offline;
    require(bool(std::move(pending).wait()), "resolve did not copy refs");
}

void fakeChunks() {
    FakeFixture f;
    f.put(asset(), "v1", "a");
    auto receiver = std::make_shared<Queue>();
    std::vector<MediaProgress> progress;
    auto sub = f.store->watchProgress(receiver, [&](const MediaProgress& p) { progress.push_back(p); });
    auto lease = f.store->acquire(asset(), {}).wait().value();
    require(!lease.complete() && lease.size() == 4 && lease.variant() == MediaVariant::Proxy && lease.contentType() == "video/test", "lease metadata");
    auto reader = lease.clone().openReader();
    require(reader->available(0) == 1 && reader->available(1) == 0, "available chunk bytes");
    auto complete = lease.whenComplete();
    f.link->append(asset(), toBytes("bcd"));
    require(bool(std::move(complete).wait()) && lease.complete(), "completion did not finish");
    require(bool(lease.whenComplete().wait()), "already complete wait");
    receiver->drain();
    require(progress.size() == 2 && progress[0].present == 1 && progress[1].present == 4 && progress[1].cacheKey == lease.cacheKey(), "progress missing");
    sub = Subscription{};
    f.put({MediaRef::Kind::Asset, "unacquired"}, "hidden");
    f.link->append({MediaRef::Kind::Asset, "unacquired"}, toBytes("hide"));
    receiver->drain();
    require(progress.size() == 2, "unacquired or unsubscribed progress delivered");
    f.put(asset(), "v2", "new!");
    const std::array refresh{asset()};
    require(bool(f.store->resolve(refresh).wait()), "refresh failed");
    auto newer = f.store->acquire(asset(), {}).wait().value();
    require(newer.cacheKey() != lease.cacheKey(), "revision reused");
    lease = std::move(newer);
    std::array<std::byte, 4> data{};
    require(reader->read(0, data).value() == 4 && data[0] == std::byte{'a'}, "old lease changed revision");
    require(reader->read(4, data).value() == 0, "fake EOF");
}

void fakeProgressLifetime() {
    FakeFixture f;
    f.put(asset(), "v1");
    auto receiver = std::make_shared<Queue>();
    int calls = 0;
    auto sub = f.store->watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    auto lease = f.store->acquire(asset(), {}).wait().value();
    sub = Subscription{};
    receiver->drain();
    require(calls == 0, "posted progress after unsubscribe");
    auto observer = f.store->watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    f.put({MediaRef::Kind::Asset, "other"}, "v1");
    f.store->prefetch({MediaRef::Kind::Asset, "other"}, {});
    f.link->append({MediaRef::Kind::Asset, "other"}, toBytes("data"));
    receiver->drain();
    require(calls == 0, "progress leaked unacquired entry");
    receiver.reset();
    f.link->append(asset(), toBytes("data"));
    require(calls == 0, "progress receiver retained");
}

void fakeSubscriptionRace() {
    FakeFixture f;
    f.put(asset(), "v1");
    // Thread-safe post gate. drain stays on the receiver thread.
    class PausedQueue final : public Queue {
    public:
        std::atomic<bool> pause{false};
        std::promise<void> entered;
        std::promise<void> release;
        std::shared_future<void> released = release.get_future().share();
        void post(std::function<void()> fn) override {
            Queue::post(std::move(fn));
            if (pause) { entered.set_value(); released.wait(); }
        }
    };
    auto receiver = std::make_shared<PausedQueue>();
    int calls = 0;
    auto sub = f.store->watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    auto lease = f.store->acquire(asset(), {}).wait().value();
    receiver->drain();
    calls = 0;
    receiver->pause = true;
    auto sender = std::async(std::launch::async, [link = f.link] { link->append(asset(), toBytes("data")); });
    receiver->entered.get_future().wait();
    sub = Subscription{};
    receiver->drain();
    receiver->release.set_value();
    sender.get();
    require(calls == 0, "publisher prolonged subscription delivery");
}

void fakeReadStop(bool doShutdown) {
    FakeFixture f;
    f.put(asset(), "blocked");
    auto lease = f.store->acquire(asset(), {}).wait().value();
    auto complete = lease.whenComplete();
    std::stop_source stop;
    std::promise<void> entered;
    auto started = entered.get_future();
    auto worker = std::async(std::launch::async, [reader = lease.openReader(), &entered, token = stop.get_token()] {
        std::array<std::byte, 4> data{};
        entered.set_value();
        return reader->read(0, data, token);
    });
    started.wait();
    require(worker.wait_for(5ms) == std::future_status::timeout, "read did not block");
    auto start = std::chrono::steady_clock::now();
    if (doShutdown) {
        require(f.store->shutdown(start + 20ms) == ShutdownStatus::Complete, "shutdown deadline");
        f.store.reset();
    } else stop.request_stop();
    require(worker.wait_until(start + 20ms) == std::future_status::ready, "read stop exceeded 20 ms");
    auto result = worker.get();
    require(!result && result.error().code == Errc::Cancelled, "read stop result");
    if (doShutdown) require(std::move(complete).wait().error().code == Errc::Cancelled, "completion survived shutdown");
    else {
        require(f.store->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "stop cleanup");
        require(std::move(complete).wait().error().code == Errc::Cancelled, "completion stop cleanup");
    }
}

void fakeStuck() {
    FakeFixture f;
    f.put(asset(), "blocked");
    auto lease = f.store->acquire(asset(), {}).wait().value();
    auto reader = lease.openReader();
    std::promise<void> entered;
    std::promise<void> release;
    auto released = release.get_future().share();
    auto op = f.lane->submit<int>(Priority::Default,
        [pin = lease.clone(), &entered, released](std::stop_token) -> Result<int> {
            entered.set_value();
            released.wait();
            return static_cast<int>(pin.size());
        });
    entered.get_future().wait();
    auto start = std::chrono::steady_clock::now();
    const auto status = f.store->shutdown(start + 5ms);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    f.store.reset();
    require(status == ShutdownStatus::TimedOut && f.lane->liveThreads() >= 1, "stuck worker not retained");
    require(elapsed < 5ms, "stuck shutdown exceeded its deadline");
    require(std::move(op).wait().error().code == Errc::Cancelled, "stuck Op did not detach");
    std::array<std::byte, 4> data{};
    require(reader->read(0, data).error().code == Errc::Cancelled, "orphan reader did not stop");
    release.set_value();
    require(f.lane->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete && f.lane->liveThreads() == 0, "retained worker retry failed");
}

// ---------------- Qt-free RangeFetcher adapter test ----------------

void rangeFetcherAdapterTest() {
    std::string seenUrl;
    std::string seenRange;
    std::string seenIfMatch;
    media::remote::Send send = [&](media::remote::Request req, media::remote::Sink sink, media::remote::Reply reply, std::stop_token) {
        seenUrl = req.url;
        seenRange = req.headers["Range"];
        seenIfMatch = req.headers["If-Match"];
        const std::map<std::string, std::string> headers{{"etag", "\"v1\""}, {"content-range", "bytes 0-3/4"}, {"content-length", "4"}};
        if (req.accept && !req.accept(206, headers)) { reply(detail::cancelled()); return; }
        sink(toBytes("abcd"), [&](Result<void> ack) {
            if (!ack) { reply(ack.error()); return; }
            reply(media::remote::Response{206, headers, {}});
        });
    };
    auto fetcher = media::remote::makeRangeFetcher(send, "http://example.invalid/v1", {}, [](std::stop_token) -> Result<std::string> {
        return std::string("http://example.invalid/v2");
    });
    std::string received;
    bool doneCalled = false;
    media::cache::RangeHandlers handlers;
    handlers.head = [](const media::cache::RangeHead& head) { return head.status == 206; };
    handlers.data = [&](std::span<const std::byte> data) {
        received.append(reinterpret_cast<const char*>(data.data()), data.size()); // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): ASCII test bytes
        return true;
    };
    handlers.done = [&](Result<void> res) { require(bool(res), "range fetcher done"); doneCalled = true; };
    fetcher->fetch({0, 3, "\"v1\"", Priority::Interactive}, handlers, {});
    require(doneCalled && received == "abcd", "range fetcher received bytes");
    require(seenUrl == "http://example.invalid/v1" && seenRange == "bytes=0-3" && seenIfMatch == "\"v1\"", "range fetcher headers");
    require(bool(fetcher->refresh({})), "range fetcher refresh");
    fetcher->fetch({0, 3, {}, Priority::Default}, handlers, {});
    require(seenUrl == "http://example.invalid/v2", "range fetcher refreshed URL");
}

void localResolveCachesAndExternalLane() {
    Directory dir;
    const auto fileA = dir.path / "a.mp4";
    const auto fileP = dir.path / "p.wav";
    std::ofstream(fileA, std::ios::binary) << "asset-bytes";
    std::ofstream(fileP, std::ios::binary) << "pkg-bytes";

    MediaGrants grants;
    grants.readAssetMedia = true;
    grants.readPackageMedia = true;
    grants.mediaRoots = {dir.path};

    // N-26: local batch resolve() calls resolvers once and caches both resolved files and per-ref errors.
    std::atomic<int> assetCalls{0};
    std::atomic<int> pkgCalls{0};
    auto sharedLane = std::make_shared<Lane>(2);
    media::local::Options opts;
    opts.work = sharedLane;
    opts.resolveAsset = [&fileA, &assetCalls](const MediaRef& ref, MediaUse use, std::stop_token) -> Result<media::local::ResolvedFile> {
        assetCalls.fetch_add(1, std::memory_order_relaxed);
        if (ref.id == "missing") return Error{Errc::NotFound, "missing asset", ref.id};
        return media::local::ResolvedFile{fileA, use == MediaUse::Picture ? MediaVariant::Proxy : MediaVariant::Original, "video/mp4"};
    };
    opts.resolvePackage = [&fileP, &pkgCalls](const MediaRef& ref, std::stop_token) -> Result<media::local::ResolvedFile> {
        pkgCalls.fetch_add(1, std::memory_order_relaxed);
        if (ref.id == "package://missing") return Error{Errc::NotFound, "missing package", ref.id};
        return media::local::ResolvedFile{fileP, MediaVariant::Package, "audio/wav"};
    };
    auto storeA = media::local::open(opts, grants).value();
    auto storeB = media::local::open(opts, grants).value();

    const MediaRef goodAsset{MediaRef::Kind::Asset, "a1"};
    const MediaRef missingAsset{MediaRef::Kind::Asset, "missing"};
    const MediaRef goodPkg{MediaRef::Kind::Package, "package://ok"};
    const std::array batch{goodAsset, missingAsset, goodPkg};

    require(bool(storeA->resolve(batch).wait()), "N-26 batch resolve succeeds despite missing asset");
    require(assetCalls.load() == 2, "N-26 resolve called asset resolver once per asset");
    require(pkgCalls.load() == 1, "N-26 resolve called package resolver once");

    auto lease1 = storeA->acquire(goodAsset, {MediaUse::Picture, Priority::Default}).wait();
    require(bool(lease1) && lease1.value().variant() == MediaVariant::Proxy, "N-26 cached asset acquire succeeds");
    require(assetCalls.load() == 2, "N-26 acquire reused cached asset without calling resolver again");

    auto errLease = storeA->acquire(missingAsset, {MediaUse::Picture, Priority::Default}).wait();
    require(!errLease && errLease.error().code == Errc::NotFound, "N-26 cached per-ref error returned");
    require(assetCalls.load() == 2, "N-26 cached error did not re-invoke resolver");

    auto pkgLease = storeA->acquire(goodPkg, {MediaUse::Audio, Priority::Default}).wait();
    require(bool(pkgLease) && pkgLease.value().variant() == MediaVariant::Package, "N-26 cached package acquire succeeds");
    require(pkgCalls.load() == 1, "N-26 acquire reused cached package without calling resolver again");

    // N-18: destroying storeA must NOT shut down the caller-supplied external Lane shared with storeB.
    storeA.reset();
    require(sharedLane->liveThreads() > 0, "N-18 external lane stays alive after destroying storeA");
    auto leaseB = storeB->acquire({MediaRef::Kind::File, fileA.string()}, {}).wait();
    require(bool(leaseB) && leaseB.value().size() == 11, "N-18 storeB still works on shared external lane");
    storeB.reset();
    require(sharedLane->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "N-18 external lane cleanly shuts down");

    // FB-5: transient NotFound from acquire() is NOT cached, and a Picture error is NOT shared across other MediaUse values.
    {
        std::atomic<bool> assetReady{false};
        std::atomic<int> resolveCalls{0};
        media::local::Options retryOpts;
        retryOpts.resolveAsset = [&fileA, &assetReady, &resolveCalls](const MediaRef& ref, MediaUse use, std::stop_token) -> Result<media::local::ResolvedFile> {
            resolveCalls.fetch_add(1, std::memory_order_relaxed);
            if (ref.id == "transient") {
                if (!assetReady.load(std::memory_order_acquire)) {
                    return Error{Errc::NotFound, "not ready yet", ref.id};
                }
                return media::local::ResolvedFile{fileA, MediaVariant::Original, "video/mp4"};
            }
            if (ref.id == "audio-only") {
                if (use == MediaUse::Picture) return Error{Errc::NotFound, "no picture track", ref.id};
                return media::local::ResolvedFile{fileA, MediaVariant::Original, "audio/mp4"};
            }
            return Error{Errc::NotFound, "unknown", ref.id};
        };
        auto retryStore = media::local::open(retryOpts, grants).value();
        const MediaRef transientRef{MediaRef::Kind::Asset, "transient"};
        auto firstTry = retryStore->acquire(transientRef, {MediaUse::Picture, Priority::Default}).wait();
        require(!firstTry && firstTry.error().code == Errc::NotFound, "FB-5 initial transient NotFound");
        assetReady.store(true, std::memory_order_release);
        auto secondTry = retryStore->acquire(transientRef, {MediaUse::Picture, Priority::Default}).wait();
        require(bool(secondTry) && secondTry.value().size() == 11, "FB-5 acquire retries after transient NotFound");
        require(resolveCalls.load() == 2, "FB-5 resolver called again after transient NotFound");

        const MediaRef audioOnlyRef{MediaRef::Kind::Asset, "audio-only"};
        const std::array audioBatch{audioOnlyRef};
        require(bool(retryStore->resolve(audioBatch).wait()), "FB-5 batch resolve caches Picture NotFound");
        auto picTry = retryStore->acquire(audioOnlyRef, {MediaUse::Picture, Priority::Default}).wait();
        require(!picTry && picTry.error().code == Errc::NotFound, "FB-5 Picture returns cached batch error");
        auto audioTry = retryStore->acquire(audioOnlyRef, {MediaUse::Audio, Priority::Default}).wait();
        require(bool(audioTry) && audioTry.value().contentType() == "audio/mp4", "FB-5 Audio does not inherit Picture error");

        // R1: transient batch error (NotFound) is consumed on first acquire() so a subsequent acquire() retries.
        assetReady.store(false, std::memory_order_release);
        const std::array transientBatch{transientRef};
        const int callsBeforeBatch = resolveCalls.load();
        require(bool(retryStore->resolve(transientBatch).wait()), "R1 batch resolve caches transient NotFound");
        require(resolveCalls.load() == callsBeforeBatch + 1, "R1 batch resolve invoked resolver once");
        auto batchFirst = retryStore->acquire(transientRef, {MediaUse::Picture, Priority::Default}).wait();
        require(!batchFirst && batchFirst.error().code == Errc::NotFound, "R1 first acquire returns cached NotFound");
        require(resolveCalls.load() == callsBeforeBatch + 1, "R1 first acquire consumed cached error without re-invoking resolver");
        assetReady.store(true, std::memory_order_release);
        auto batchSecond = retryStore->acquire(transientRef, {MediaUse::Picture, Priority::Default}).wait();
        require(bool(batchSecond) && batchSecond.value().size() == 11, "R1 second acquire retries after transient batch error");
        require(resolveCalls.load() == callsBeforeBatch + 2, "R1 second acquire re-invoked resolver");

        // R3: grantMediaRoot() clears cached resolution errors (e.g. NotGranted) so subsequent acquire() retries.
        std::atomic<bool> rootGranted{false};
        media::local::Options rootOpts;
        rootOpts.resolveAsset = [&fileA, &rootGranted](const MediaRef& ref, MediaUse, std::stop_token) -> Result<media::local::ResolvedFile> {
            if (!rootGranted.load(std::memory_order_acquire)) {
                return Error{Errc::NotGranted, "root not granted yet", ref.id};
            }
            return media::local::ResolvedFile{fileA, MediaVariant::Original, "video/mp4"};
        };
        auto rootStore = media::local::open(rootOpts, grants).value();
        const MediaRef gatedRef{MediaRef::Kind::Asset, "gated"};
        auto deniedTry = rootStore->acquire(gatedRef, {MediaUse::Picture, Priority::Default}).wait();
        require(!deniedTry && deniedTry.error().code == Errc::NotGranted, "R3 initial NotGranted cached");
        rootGranted.store(true, std::memory_order_release);
        rootStore->grantMediaRoot(fileA.parent_path() / "extra");
        auto grantedTry = rootStore->acquire(gatedRef, {MediaUse::Picture, Priority::Default}).wait();
        require(bool(grantedTry) && grantedTry.value().size() == 11, "R3 grantMediaRoot clears stale NotGranted cache");
        require(rootStore->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "R3 store shutdown");

        require(retryStore->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "FB-5 store shutdown");
    }

    // FB-2: shutting down an external Lane with queued local acquire()/resolve() jobs finishes their Ops with Cancelled.
    {
        auto extLane = std::make_shared<Lane>(1);
        media::local::Options extOpts;
        extOpts.work = extLane;
        auto extStore = media::local::open(extOpts, grants).value();

        struct Blocker {
            std::mutex mutex;
            std::condition_variable cv;
            bool started = false;
            bool release = false;
        };
        auto blocker = std::make_shared<Blocker>();
        auto blocked = extLane->post(Priority::Interactive, [blocker](std::stop_token) {
            std::unique_lock lock(blocker->mutex);
            blocker->started = true;
            blocker->cv.notify_all();
            blocker->cv.wait(lock, [&] { return blocker->release; });
        });
        require(bool(blocked), "FB-2 blocker queued on external lane");
        {
            std::unique_lock lock(blocker->mutex);
            blocker->cv.wait(lock, [&] { return blocker->started; });
        }

        // Queue resolve() and acquire() behind the running blocker job.
        const std::array queuedRefs{MediaRef{MediaRef::Kind::File, fileA.string()}};
        auto queuedResolve = extStore->resolve(queuedRefs, Priority::Default);
        auto queuedAcquire = extStore->acquire(MediaRef{MediaRef::Kind::File, fileA.string()}, {MediaUse::Picture, Priority::Default});

        // Release blocker from another thread shortly after initiating lane shutdown so queued jobs are dropped without running.
        std::jthread releaser([blocker](std::stop_token) {
            std::this_thread::sleep_for(20ms);
            {
                std::lock_guard lock(blocker->mutex);
                blocker->release = true;
            }
            blocker->cv.notify_all();
        });
        require(extLane->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete, "FB-2 external lane shutdown");
        releaser.join();

        auto resolveRes = std::move(queuedResolve).wait();
        auto acquireRes = std::move(queuedAcquire).wait();
        require(!resolveRes && resolveRes.error().code == Errc::Cancelled, "FB-2 queued resolve cancelled on external lane shutdown");
        require(!acquireRes && acquireRes.error().code == Errc::Cancelled, "FB-2 queued acquire cancelled on external lane shutdown");
        require(extStore->shutdown(std::chrono::steady_clock::now() + 2s) == ShutdownStatus::Complete, "FB-2 store shutdown");
    }
}

void rangeFetcherBackpressureTest() {
    // N-25: RangeFetcher must acknowledge chunks only after Partial's disk write job completes.
    Directory dir;
    struct SlowDisk {
        std::mutex mutex;
        std::condition_variable_any cv;
        std::deque<std::function<void()>> jobs;
        bool open = false;
        std::jthread worker{[this](std::stop_token stop) {
            for (;;) {
                std::function<void()> fn;
                {
                    std::unique_lock lock(mutex);
                    if (!cv.wait(lock, stop, [&] { return open && !jobs.empty(); })) return;
                    fn = std::move(jobs.front());
                    jobs.pop_front();
                }
                fn();
            }
        }};
        void release() {
            { std::lock_guard lock(mutex); open = true; }
            cv.notify_all();
        }
    };
    SlowDisk disk;
    std::atomic<bool> ackCalled{false};
    std::atomic<bool> chunkSent{false};
    std::atomic<bool> releaseReply{false};
    std::mutex replyMutex;
    std::condition_variable replyCv;
    std::jthread netThread;

    media::remote::Send send = [&](media::remote::Request req, media::remote::Sink sink, media::remote::Reply reply, std::stop_token) {
        netThread = std::jthread([req = std::move(req), sink = std::move(sink), reply = std::move(reply), &ackCalled, &chunkSent, &releaseReply, &replyMutex, &replyCv](std::stop_token) mutable {
            auto headers = std::make_shared<std::map<std::string, std::string>>(std::map<std::string, std::string>{
                {"etag", "\"bp1\""},
                {"content-range", "bytes 0-3/4"},
                {"content-length", "4"},
            });
            if (req.accept && !req.accept(206, *headers)) { reply(detail::cancelled()); return; }
            chunkSent.store(true, std::memory_order_release);
            sink(toBytes("abcd"), [&ackCalled, &replyMutex, &replyCv, &releaseReply, reply = std::move(reply), headers](Result<void> ack) mutable {
                ackCalled.store(true, std::memory_order_release);
                {
                    std::lock_guard lock(replyMutex);
                    releaseReply.store(true, std::memory_order_release);
                }
                replyCv.notify_all();
                if (!ack) { reply(ack.error()); return; }
                reply(media::remote::Response{206, *headers, {}});
            });
        });
    };

    auto fetcher = media::remote::makeRangeFetcher(send, "http://example.invalid/bp");
    auto scheduler = std::make_shared<media::cache::RangeScheduler>(2);
    media::cache::PartialOptions pOpts;
    pOpts.part = dir.path / "bp.part";
    pOpts.final = dir.path / "bp.bin";
    pOpts.size = 4;
    pOpts.key = "bp-key";
    pOpts.fill = false;
    pOpts.fetcher = fetcher;
    pOpts.scheduler = scheduler;
    pOpts.post = [&disk](Priority, std::function<void()> fn) {
        { std::lock_guard lock(disk.mutex); disk.jobs.push_back(std::move(fn)); }
        disk.cv.notify_all();
    };
    auto partial = media::cache::Partial::open(std::move(pOpts)).value();
    auto reader = partial->lease().openReader();
    std::array<std::byte, 4> out{};
    auto readFuture = std::async(std::launch::async, [&] { return reader->read(0, out); });

    const auto waitDeadline = std::chrono::steady_clock::now() + 2s;
    while (!chunkSent.load(std::memory_order_acquire) && std::chrono::steady_clock::now() < waitDeadline) {
        std::this_thread::sleep_for(1ms);
    }
    require(chunkSent.load(std::memory_order_acquire), "N-25 chunk sent");
    std::this_thread::sleep_for(40ms);
    const bool ackBeforeDisk = ackCalled.load(std::memory_order_acquire);
    disk.release();
    {
        std::unique_lock lock(replyMutex);
        replyCv.wait_for(lock, 2s, [&] { return releaseReply.load(std::memory_order_acquire); });
    }
    auto readRes = readFuture.get();
    require(!ackBeforeDisk, "N-25 chunk must not be acknowledged before disk write completes");
    require(ackCalled.load(std::memory_order_acquire), "N-25 chunk acknowledged after disk write completes");
    require(readRes && readRes.value() == 4, "N-25 read succeeded after disk write");
    partial->stop();
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 2) {
            const std::string_view arg = argv[1];
            if (arg == "open" || arg == "read") {
                auto reader = MediaLease::openLocal(argv[0]).value().openReader();
                std::array<std::byte, 1> byte{};
                for (auto role : {ThreadRole::Ui, ThreadRole::Render, ThreadRole::Realtime, ThreadRole::HostLane}) {
                    setThreadRole(role);
#ifndef NDEBUG
                    std::signal(SIGABRT, [](int) { std::_Exit(EXIT_SUCCESS); });
#endif
                    const auto code = arg == "read"
                        ? reader->read(0, byte).error().code : MediaLease::openLocal(argv[0]).error().code;
                    require(code == Errc::WrongThread, "expected WrongThread");
#ifndef NDEBUG
                    throw std::runtime_error("missing wrong-thread assertion");
#endif
                }
                return 0;
            }
            for (auto [name, role] : {std::pair{"fake-Ui", ThreadRole::Ui}, {"fake-Render", ThreadRole::Render},
                                      {"fake-Realtime", ThreadRole::Realtime}, {"fake-HostLane", ThreadRole::HostLane}}) {
                if (arg != name) continue;
                FakeFixture f;
                f.put(asset(), "revision", "data");
                auto reader = f.store->acquire(asset(), {}).wait().value().openReader();
                std::array<std::byte, 1> data{};
                setThreadRole(role);
#ifndef NDEBUG
                std::signal(SIGABRT, [](int) { std::_Exit(EXIT_SUCCESS); });
#endif
                auto result = reader->read(0, data);
                setThreadRole(ThreadRole::Worker);
                require(!result && result.error().code == Errc::WrongThread, "fake read thread guard");
#ifndef NDEBUG
                throw std::runtime_error("missing read assertion");
#endif
                std::cout << "PASS media_store " << name << '\n';
                return 0;
            }
            throw std::runtime_error("unknown test argument");
        }
        leaseTests();
        localStoreTests();
        localResolveCachesAndExternalLane();
        localGameAsset();
        fakeGrants();
        fakeErrors();
        fakeChunks();
        fakeProgressLifetime();
        fakeSubscriptionRace();
        fakeReadStop(false);
        fakeReadStop(true);
        fakeStuck();
        rangeFetcherAdapterTest();
        rangeFetcherBackpressureTest();
        std::cout << "PASS media_store (lease, local, fake, range-fetcher)\n";
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << e.what() << '\n';
        return 1;
    }
}
