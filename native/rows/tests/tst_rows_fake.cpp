// Verify header compiles cleanly when Qt's `emit` macro is active (N-4).
#define emit
#include <nodetool/rows/fake.h>
#undef emit

#include <chrono>
#include <condition_variable>
#include <future>
#include <iostream>
#include <mutex>
#include <queue>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

using namespace nodetool;
using namespace nodetool::rows;
using namespace std::chrono_literals;

namespace {

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

std::string text(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

// Thread-safe queue receiver driven from the test thread.
class ManualReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override {
        {
            std::lock_guard lock(m_mutex);
            m_queue.push(std::move(fn));
        }
        m_cv.notify_all();
    }
    bool waitAndDrainOne(std::chrono::milliseconds timeout) {
        std::function<void()> fn;
        {
            std::unique_lock lock(m_mutex);
            if (!m_cv.wait_for(lock, timeout, [this] { return !m_queue.empty(); })) return false;
            fn = std::move(m_queue.front());
            m_queue.pop();
        }
        fn();
        return true;
    }
    std::size_t drainAll() {
        std::size_t count = 0;
        for (;;) {
            std::function<void()> fn;
            {
                std::lock_guard lock(m_mutex);
                if (m_queue.empty()) break;
                fn = std::move(m_queue.front());
                m_queue.pop();
            }
            fn();
            ++count;
        }
        return count;
    }

private:
    std::mutex m_mutex;
    std::condition_variable m_cv;
    std::queue<std::function<void()>> m_queue;
};

struct Fixture {
    std::shared_ptr<fake::RowServer> server = std::make_shared<fake::RowServer>();
    std::unique_ptr<Rows> rows;
    Fixture() {
        RowGrants grants;
        grants.ownerId = "u1";
        grants.projectId = "p1";
        grants.readRows = {Kind::Asset, Kind::Workflow};
        grants.readDocuments = {DocumentKind::Workflow};
        rows = fake::make({std::make_shared<Lane>(2), "fake-rows", server}, grants);
        server->put(Kind::Asset, "a1", R"({"id":"a1","name":"one.png"})", "p1");
        server->put(Kind::Asset, "a2", R"({"id":"a2","name":"two.png"})", "p1");
        server->put(Kind::Asset, "a3", R"({"id":"a3","name":"three.png"})", "p2");
        server->putDocument(DocumentKind::Workflow, "w1", R"({"id":"w1","name":"Flow"})");
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { (void)rows->shutdown(std::chrono::steady_clock::now() + 1s); }
};

void getCase() {
    Fixture f;
    require(f.rows->backend() == "fake", "backend is fake");
    require(f.rows->instanceId() == "fake-rows", "instanceId matches");
    auto found = f.rows->get(Kind::Asset, "a1").wait();
    require(found && text(found.value()).find("one.png") != std::string::npos, "get returns row");
    auto missing = f.rows->get(Kind::Asset, "missing").wait();
    require(missing && text(missing.value()) == "null", "missing row returns null");
    f.server->failNext(Errc::Offline);
    auto failed = f.rows->get(Kind::Asset, "a1").wait();
    require(!failed && failed.error().code == Errc::Offline, "failNext triggers error");
}

void getManyCase() {
    Fixture f;
    const std::vector<std::string> ids = {"a2", "missing", "a1"};
    auto many = f.rows->getMany(Kind::Asset, ids).wait();
    require(bool(many), "getMany succeeds");
    const std::string body = text(many.value());
    require(body.find("two.png") < body.find("one.png"), "getMany preserves caller order");
}

void listCase() {
    Fixture f;
    auto all = f.rows->list(Kind::Asset, "{}").wait();
    require(all && text(all.value()).find("three.png") != std::string::npos, "unfiltered list includes p2");
    auto filtered = f.rows->list(Kind::Asset, R"({"project_id":"p1"})").wait();
    require(bool(filtered), "filtered list succeeds");
    const std::string body = text(filtered.value());
    require(body.find("one.png") != std::string::npos && body.find("two.png") != std::string::npos &&
                body.find("three.png") == std::string::npos,
            "filtered list respects project_id");
}

void listPageCase() {
    Fixture f;
    ListOptions opts;
    opts.projectId = "p1";
    opts.limit = 1;
    auto page1 = f.rows->listPage(Kind::Asset, opts).wait();
    require(page1 && page1.value().hasMore && page1.value().nextCursor == "1", "page1 has cursor 1");
    require(text(page1.value().body).find("one.png") != std::string::npos, "page1 contains one.png");
    opts.cursor = page1.value().nextCursor;
    auto page2 = f.rows->listPage(Kind::Asset, opts).wait();
    require(page2 && !page2.value().hasMore && page2.value().nextCursor.empty(), "page2 is final");
    require(text(page2.value().body).find("two.png") != std::string::npos, "page2 contains two.png");
}

void documentCase() {
    Fixture f;
    auto doc = f.rows->loadDocument(DocumentKind::Workflow, "w1").wait();
    require(doc && text(doc.value()).find("Flow") != std::string::npos, "loadDocument returns doc");
    auto missing = f.rows->loadDocument(DocumentKind::Workflow, "none").wait();
    require(!missing && missing.error().code == Errc::NotFound, "missing doc returns NotFound");
}

void grantsCase() {
    Fixture f;
    f.rows->setProject("p9");
    require(f.rows->grants().projectId == "p9", "setProject updates grants");
    auto deniedRow = f.rows->list(Kind::Job, "{}").wait();
    require(!deniedRow && deniedRow.error().code == Errc::NotGranted && deniedRow.error().subject == "readRows",
            "ungranted row kind fails NotGranted");
    auto deniedDoc = f.rows->loadDocument(DocumentKind::Timeline, "t1").wait();
    require(!deniedDoc && deniedDoc.error().code == Errc::NotGranted && deniedDoc.error().subject == "readDocuments",
            "ungranted document kind fails NotGranted");
}

void watchCase() {
    Fixture f;
    auto receiver = std::make_shared<ManualReceiver>();
    std::vector<std::string> seen;
    {
        auto sub = f.rows->watch(Kind::Asset, receiver, [&seen](const RowEvent& ev) { seen.push_back(ev.id); });
        f.server->publish({Kind::Asset, "a1", ChangeEvent::Updated, {"r1", 1}, "other"});
        f.server->publish({Kind::Workflow, "w1", ChangeEvent::Updated, {"r1", 1}, "other"});
        require(receiver->waitAndDrainOne(500ms), "asset event delivered");
        require(receiver->drainAll() == 0, "workflow event ignored");
        require(seen.size() == 1 && seen[0] == "a1", "saw a1");
    }
    f.server->publish({Kind::Asset, "a2", ChangeEvent::Updated, {"r2", 1}, "other"});
    receiver->drainAll();
    require(seen.size() == 1, "unsubscribed event silenced");
}

void shutdownCase() {
    Fixture f;
    f.server->hold(true);
    auto pending = std::async(std::launch::async, [&f] { return f.rows->get(Kind::Asset, "a1").wait(); });
    while (!f.server->reading()) std::this_thread::sleep_for(1ms);
    const auto status = f.rows->shutdown(std::chrono::steady_clock::now() + 200ms);
    const auto result = pending.get();
    require(status == ShutdownStatus::Complete, "shutdown completes");
    require(!result && result.error().code == Errc::Cancelled, "held read is Cancelled");
}

} // namespace

int main(int argc, char** argv) {
    try {
        const std::string_view name = argc > 1 ? argv[1] : "";
        if (name == "get") getCase();
        else if (name == "getmany") getManyCase();
        else if (name == "list") listCase();
        else if (name == "listpage") listPageCase();
        else if (name == "document") documentCase();
        else if (name == "grants") grantsCase();
        else if (name == "watch") watchCase();
        else if (name == "shutdown") shutdownCase();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS rows_fake_" << name << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
