#include "nodetool/host/fake.h"

#include <array>
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <deque>
#include <future>
#include <iostream>
#include <stdexcept>

using namespace nodetool::host;
using namespace std::chrono_literals;
namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
Bytes bytes(std::string_view text) {
    auto span = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(span.begin(), span.end()));
}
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
// Test-thread owner. Shutdown drains all workers before members are destroyed.
struct Fixture {
    std::shared_ptr<fake::Link> link = std::make_shared<fake::Link>();
    std::shared_ptr<Lane> lane = std::make_shared<Lane>(2);
    std::unique_ptr<Host> host;
    Fixture() {
        Grants grants;
        grants.readAssetMedia = grants.readPackageMedia = true;
        grants.mediaRoots = {"/allowed"};
        host = fake::make({link, lane, "test"}, grants);
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { if (host) (void)host->shutdown(std::chrono::steady_clock::now() + 1s); }
    void put(MediaRef ref, std::string revision, std::string_view data = {}) {
        link->put({std::move(ref), std::move(revision), 4, MediaVariant::Proxy, "video/test", bytes(data), {}});
    }
};
MediaRef asset() { return {MediaRef::Kind::Asset, "asset"}; }

void grants() {
    Fixture f;
    const std::array<MediaRef, 3> refs{asset(), MediaRef{MediaRef::Kind::Package, "package://sample"}, MediaRef{MediaRef::Kind::File, "/allowed/movie"}};
    for (const auto& ref : refs) f.put(ref, ref.id, "data");
    for (const auto& ref : refs) require(bool(f.host->media().acquire(ref, {}).wait()), "granted acquire");
    const auto lookedUp = f.link->lookups();
    auto denied = fake::make({f.link, {}, "denied"}, {});
    require(bool(denied->media().resolve(refs).wait()), "denial failed whole batch");
    for (const auto& ref : refs) {
        auto result = denied->media().acquire(ref, {}).wait();
        const auto subject = ref.kind == MediaRef::Kind::Asset ? "readAssetMedia" :
                             ref.kind == MediaRef::Kind::Package ? "readPackageMedia" : "mediaRoots";
        require(!result && result.error().code == Errc::NotGranted && result.error().subject == subject, "empty grants bypassed");
        denied->media().prefetch(ref, {});
    }
    require(denied->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "denied shutdown");
    require(f.link->lookups() == lookedUp, "denied lookup touched held entries");
    const MediaRef outside{MediaRef::Kind::File, "/allowed-other/movie"};
    require(f.host->media().acquire(outside, {}).wait().error().code == Errc::NotGranted, "root prefix bypass");
    f.host->grantMediaRoot("/other");
    f.host->setProject("project");
    f.put({MediaRef::Kind::File, "/other/movie"}, "other", "data");
    require(bool(f.host->media().acquire({MediaRef::Kind::File, "/other/movie"}, {}).wait()), "updated root ignored");
    require(f.host->grants().projectId == "project" && f.host->backend() == "fake" && f.host->instanceId() == "test", "scope or identity");
}
void errors() {
    Fixture f;
    f.put(asset(), "revision", "data");
    const MediaRef offline{MediaRef::Kind::Asset, "offline"};
    f.link->put({offline, "offline-version", 0, MediaVariant::Original, {}, {}, Error{Errc::Offline, "offline", "offline"}});
    const std::array refs{asset(), offline, MediaRef{MediaRef::Kind::Asset, "missing"}};
    require(bool(f.host->media().resolve(refs).wait()), "per-asset error failed batch");
    const auto count = f.link->lookups();
    require(bool(f.host->media().acquire(asset(), {}).wait()), "good asset failed with batch peer");
    require(f.host->media().acquire(offline, {}).wait().error().code == Errc::Offline, "lost per-asset error");
    require(f.host->media().acquire(refs[2], {}).wait().error().code == Errc::NotFound, "lost missing error");
    require(f.link->lookups() == count, "resolved acquire looked up again");
    std::array mutableRefs{asset()};
    auto pending = f.host->media().resolve(mutableRefs);
    mutableRefs[0] = offline;
    require(bool(std::move(pending).wait()), "resolve did not copy refs");
}
void chunks() {
    Fixture f;
    f.put(asset(), "v1", "a");
    auto receiver = std::make_shared<Queue>();
    std::vector<MediaProgress> progress;
    auto sub = f.host->media().watchProgress(receiver, [&](const MediaProgress& p) { progress.push_back(p); });
    auto lease = f.host->media().acquire(asset(), {}).wait().value();
    require(!lease.complete() && lease.size() == 4 && lease.variant() == MediaVariant::Proxy && lease.contentType() == "video/test", "lease metadata");
    auto reader = lease.clone().openReader();
    require(reader->available(0) == 1 && reader->available(1) == 0, "available chunk bytes");
    auto complete = lease.whenComplete();
    f.link->append(asset(), bytes("bcd"));
    require(bool(std::move(complete).wait()) && lease.complete(), "completion did not finish");
    require(bool(lease.whenComplete().wait()), "already complete wait");
    receiver->drain();
    require(progress.size() == 2 && progress[0].present == 1 && progress[1].present == 4 && progress[1].cacheKey == lease.cacheKey(), "progress missing");
    sub = Subscription{};
    f.put({MediaRef::Kind::Asset, "unacquired"}, "hidden");
    f.link->append({MediaRef::Kind::Asset, "unacquired"}, bytes("hide"));
    receiver->drain();
    require(progress.size() == 2, "unacquired or unsubscribed progress delivered");
    f.put(asset(), "v2", "new!");
    const std::array refresh{asset()};
    require(bool(f.host->media().resolve(refresh).wait()), "refresh failed");
    auto newer = f.host->media().acquire(asset(), {}).wait().value();
    require(newer.cacheKey() != lease.cacheKey(), "revision reused");
    lease = std::move(newer);
    std::array<std::byte, 4> data{};
    require(reader->read(0, data).value() == 4 && data[0] == std::byte{'a'}, "old lease changed revision");
    require(reader->read(4, data).value() == 0, "fake EOF");
    auto local = MediaLease::openLocal(__FILE__).value();
    require(local.complete() && bool(local.whenComplete().wait()) && local.openReader()->available(0) == local.size(), "local extension");
}
void progressLifetime() {
    Fixture f;
    f.put(asset(), "v1");
    auto receiver = std::make_shared<Queue>();
    int calls = 0;
    auto sub = f.host->media().watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    auto lease = f.host->media().acquire(asset(), {}).wait().value();
    sub = Subscription{};
    receiver->drain();
    require(calls == 0, "posted progress after unsubscribe");
    auto observer = f.host->media().watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    f.put({MediaRef::Kind::Asset, "other"}, "v1");
    f.host->media().prefetch({MediaRef::Kind::Asset, "other"}, {});
    f.link->append({MediaRef::Kind::Asset, "other"}, bytes("data"));
    receiver->drain();
    require(calls == 0, "progress leaked unacquired entry");
    receiver.reset();
    f.link->append(asset(), bytes("data"));
    require(calls == 0, "progress receiver retained");
}
void subscriptionRace() {
    Fixture f;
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
    auto sub = f.host->media().watchProgress(receiver, [&](const MediaProgress&) { ++calls; });
    auto lease = f.host->media().acquire(asset(), {}).wait().value();
    receiver->drain();
    calls = 0;
    receiver->pause = true;
    auto sender = std::async(std::launch::async, [link = f.link] { link->append(asset(), bytes("data")); });
    receiver->entered.get_future().wait();
    sub = Subscription{};
    receiver->drain();
    receiver->release.set_value();
    sender.get();
    require(calls == 0, "publisher prolonged subscription delivery");
}
void readStop(bool shutdown) {
    Fixture f;
    f.put(asset(), "blocked");
    auto lease = f.host->media().acquire(asset(), {}).wait().value();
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
    if (shutdown) {
        require(f.host->shutdown(start + 20ms) == ShutdownStatus::Complete, "shutdown deadline");
        f.host.reset();
    } else stop.request_stop();
    require(worker.wait_until(start + 20ms) == std::future_status::ready, "read stop exceeded 20 ms");
    auto result = worker.get();
    require(!result && result.error().code == Errc::Cancelled, "read stop result");
    if (shutdown) require(std::move(complete).wait().error().code == Errc::Cancelled, "completion survived shutdown");
    else {
        require(f.host->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "stop cleanup");
        require(std::move(complete).wait().error().code == Errc::Cancelled, "completion stop cleanup");
    }
    std::cout << (shutdown ? "shutdown" : "read stop") << " us=" << std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - start).count() << '\n';
}
void stuck() {
    Fixture f;
    f.put(asset(), "blocked");
    auto lease = f.host->media().acquire(asset(), {}).wait().value();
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
    const auto status = f.host->shutdown(start + 5ms);
    const auto elapsed = std::chrono::steady_clock::now() - start;
    f.host.reset();
    require(status == ShutdownStatus::TimedOut && f.lane->liveThreads() >= 1, "stuck worker not retained");
    require(elapsed < 5ms, "stuck shutdown exceeded its deadline");
    require(std::move(op).wait().error().code == Errc::Cancelled, "stuck Op did not detach");
    std::array<std::byte, 4> data{};
    require(reader->read(0, data).error().code == Errc::Cancelled, "orphan reader did not stop");
    release.set_value();
    require(f.lane->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete && f.lane->liveThreads() == 0, "retained worker retry failed");
    std::cout << "TimedOut us=" << std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() << ", Host destroyed before worker release\n";
}
}
int main(int argc, char** argv) {
    try {
        const std::string test = argc == 2 ? argv[1] : "all";
        for (auto [name, role] : {std::pair{"Ui", ThreadRole::Ui}, {"Render", ThreadRole::Render},
                                 {"Realtime", ThreadRole::Realtime}, {"HostLane", ThreadRole::HostLane}}) {
            if (test != name) continue;
            Fixture f;
            f.put(asset(), "revision", "data");
            auto reader = f.host->media().acquire(asset(), {}).wait().value().openReader();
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
            std::cout << "PASS fake WrongThread " << name << '\n';
        }
        const std::vector<std::pair<std::string, std::function<void()>>> tests = {
            {"grants", grants}, {"errors", errors}, {"chunks", chunks}, {"progress", progressLifetime},
            {"subscription-race", subscriptionRace}, {"read-stop", [] { readStop(false); }}, {"shutdown", [] { readStop(true); }}, {"stuck", stuck}};
        for (const auto& [name, run] : tests) if (test == "all" || test == name) { run(); std::cout << "PASS " << name << '\n'; }
    } catch (const std::exception& e) { std::cerr << "FAIL " << e.what() << '\n'; return 1; }
}
