// Verify header compiles cleanly when Qt's `emit` macro is active (N-4).
#define emit
#include <nodetool/rows/fake.h>
#include <nodetool/rows/typed.h>
#undef emit

#include <chrono>
#include <condition_variable>
#include <functional>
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
        grants.readDocuments = {DocumentKind::Workflow, DocumentKind::JsScript, DocumentKind::Application};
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

bool waitFor(const std::function<bool()>& predicate) {
    const auto deadline = std::chrono::steady_clock::now() + 5s;
    while (!predicate()) {
        if (std::chrono::steady_clock::now() > deadline) return false;
        std::this_thread::sleep_for(1ms);
    }
    return true;
}

void dropCase() {
    Fixture f;
    f.server->hold(true);
    for (int i = 0; i < 20; ++i) {
        {
            auto dropped = f.rows->get(Kind::Asset, "a1");
            require(waitFor([&] { return f.server->reading(); }), "held read parks on the lane");
        }
        require(waitFor([&] { return !f.server->reading(); }), "dropping the op stops the parked read");
    }
    f.server->hold(false);
    auto found = f.rows->get(Kind::Asset, "a1").wait();
    require(found && text(found.value()).find("one.png") != std::string::npos, "rows work after drops");
}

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

    // A JS script and a mini app with the same id are two documents.
    require(documentKindName(DocumentKind::JsScript) == "jsscript" &&
                documentKindName(DocumentKind::Application) == "application",
            "wire names of the two kinds");
    require(documentTrpcRouterName(DocumentKind::JsScript) == "jsScripts" &&
                documentTrpcRouterName(DocumentKind::Application) == "applications",
            "routers of the two kinds");
    f.server->putDocument(DocumentKind::JsScript, "d1", R"({"id":"d1","name":"A script"})");
    f.server->putDocument(DocumentKind::Application, "d1", R"({"id":"d1","name":"An app"})");
    auto script = f.rows->loadDocument(DocumentKind::JsScript, "d1").wait();
    require(script && text(script.value()).find("A script") != std::string::npos, "loadDocument returns the JS script");
    auto app = f.rows->loadDocument(DocumentKind::Application, "d1").wait();
    require(app && text(app.value()).find("An app") != std::string::npos, "loadDocument returns the mini app");
    auto noScript = f.rows->loadDocument(DocumentKind::JsScript, "w1").wait();
    require(!noScript && noScript.error().code == Errc::NotFound, "a workflow id is no JS script");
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

void typedCase() {
    auto server = std::make_shared<fake::RowServer>();
    RowGrants grants;
    grants.ownerId = "u1";
    grants.projectId = "p1";
    grants.readRows = {Kind::Asset, Kind::Project, Kind::Job, Kind::Thread, Kind::Message, Kind::Workflow};
    auto rows = fake::make({std::make_shared<Lane>(2), "fake-typed", server}, grants);

    server->put(Kind::Asset, "a1",
                R"({"id":"a1","user_id":"u1","name":"clip.mp4","content_type":"video/mp4","created_at":"2026-12-01T00:00:00Z","project_id":"p1","proxy_status":"ready"})",
                "p1");
    server->put(Kind::Asset, "a2",
                R"({"id":"a2","user_id":"u1","name":"still.png","content_type":"image/png","created_at":"2026-12-01T00:00:01Z","project_id":"p1"})",
                "p1");
    server->put(Kind::Project, "p1",
                R"({"id":"p1","name":"Launch Spot","kind":"spot","isPersonal":false,"archivedAt":null,"threadId":null,"folder":null,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-01T00:00:02Z"})",
                "p1");
    server->put(Kind::Job, "j1",
                R"({"id":"j1","user_id":"u1","project_id":"p1","job_type":"workflow","status":"completed","workflow_id":"wf1","name":"Render"})",
                "p1");
    server->put(Kind::Thread, "th1",
                R"({"id":"th1","user_id":"u1","project_id":"p1","title":"Main chat","kind":"chat","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:03Z"})",
                "p1");
    server->put(Kind::Message, "m1",
                R"({"type":"message","id":"m1","user_id":"u1","thread_id":"th1","role":"assistant","content":"Hello from fake","created_at":"2026-12-01T00:00:00Z","updated_at":"2026-12-01T00:00:04Z"})",
                "p1");

    // Asset & AssetPage (FakeRows {"items":[...],"next_cursor":"1"})
    auto rawAsset = rows->get(Kind::Asset, "a1").wait();
    require(bool(rawAsset), "get asset succeeds");
    auto asset = decodeAsset(rawAsset.value());
    require(asset && asset.value().id == "a1" && asset.value().name == "clip.mp4" &&
                asset.value().proxy_status == protocol::assets::VideoProxyStatus::Ready,
            "decodeAsset decodes FakeRows payload");

    ListOptions assetOpts;
    assetOpts.projectId = "p1";
    assetOpts.limit = 1;
    auto rawAssetPage = rows->listPage(Kind::Asset, assetOpts).wait();
    require(bool(rawAssetPage), "listPage asset succeeds");
    auto assetPage = decodeAssetPage(rawAssetPage.value());
    require(assetPage && assetPage.value().assets.size() == 1 && assetPage.value().assets[0].id == "a1" &&
                assetPage.value().next == std::optional<std::string>{"1"},
            "decodeAssetPage decodes FakeRows page and cursor");

    // Project & ProjectPage
    auto rawProject = rows->get(Kind::Project, "p1").wait();
    require(bool(rawProject), "get project succeeds");
    auto project = decodeProject(rawProject.value());
    require(project && project.value().id == "p1" && project.value().name == "Launch Spot" &&
                !project.value().isPersonal,
            "decodeProject decodes FakeRows payload");

    auto rawProjectPage = rows->listPage(Kind::Project, {}).wait();
    require(bool(rawProjectPage), "listPage project succeeds");
    auto projectPage = decodeProjectPage(rawProjectPage.value());
    require(projectPage && projectPage.value().projects.size() == 1 && projectPage.value().projects[0].id == "p1",
            "decodeProjectPage decodes FakeRows page");

    // Job & JobPage
    auto rawJob = rows->get(Kind::Job, "j1").wait();
    require(bool(rawJob), "get job succeeds");
    auto job = decodeJob(rawJob.value());
    require(job && job.value().id == "j1" && job.value().status == "completed" && job.value().workflow_id == "wf1",
            "decodeJob decodes FakeRows payload");

    auto rawJobPage = rows->listPage(Kind::Job, {}).wait();
    require(bool(rawJobPage), "listPage job succeeds");
    auto jobPage = decodeJobPage(rawJobPage.value());
    require(jobPage && jobPage.value().jobs.size() == 1 && jobPage.value().jobs[0].id == "j1",
            "decodeJobPage decodes FakeRows page");

    // Thread & ThreadPage
    auto rawThread = rows->get(Kind::Thread, "th1").wait();
    require(bool(rawThread), "get thread succeeds");
    auto thread = decodeThread(rawThread.value());
    require(thread && thread.value().id == "th1" && thread.value().title == std::optional<std::string>{"Main chat"} &&
                thread.value().kind == protocol::threads::ThreadKind::Chat,
            "decodeThread decodes FakeRows payload");

    auto rawThreadPage = rows->listPage(Kind::Thread, {}).wait();
    require(bool(rawThreadPage), "listPage thread succeeds");
    auto threadPage = decodeThreadPage(rawThreadPage.value());
    require(threadPage && threadPage.value().threads.size() == 1 && threadPage.value().threads[0].id == "th1",
            "decodeThreadPage decodes FakeRows page");

    // Message & MessagePage
    auto rawMsg = rows->get(Kind::Message, "m1").wait();
    require(bool(rawMsg), "get message succeeds");
    auto msg = decodeMessage(rawMsg.value());
    require(bool(msg) && msg.value().id == "m1" && msg.value().role == "assistant",
            "decodeMessage decodes FakeRows metadata");
    const auto& msgContent = msg.value().content;
    require(msgContent.has_value(), "decodeMessage decodes FakeRows content");
    if (msgContent.has_value()) {
        require(std::holds_alternative<std::string>(*msgContent) &&
                    std::get<std::string>(*msgContent) == "Hello from fake",
                "decodeMessage decodes FakeRows payload");
    }

    auto rawMsgPage = rows->listPage(Kind::Message, {}).wait();
    require(bool(rawMsgPage), "listPage message succeeds");
    auto msgPage = decodeMessagePage(rawMsgPage.value());
    require(msgPage && msgPage.value().messages.size() == 1 && msgPage.value().messages[0].id == "m1",
            "decodeMessagePage decodes FakeRows page");

    // Workflow & WorkflowPage
    server->put(Kind::Workflow, "wf1",
                R"({"id":"wf1","access":"private","name":"Upscale","project_id":"p1","updated_at":"2026-12-01T00:00:05Z","tags":["image"]})",
                "p1");
    auto rawWorkflow = rows->get(Kind::Workflow, "wf1").wait();
    require(bool(rawWorkflow), "get workflow succeeds");
    auto workflow = decodeWorkflow(rawWorkflow.value());
    require(workflow && workflow.value().id == "wf1" && workflow.value().name == "Upscale" &&
                workflow.value().project_id == std::optional<std::string>{"p1"},
            "decodeWorkflow decodes FakeRows payload");
    ListOptions workflowOpts;
    workflowOpts.limit = 1;
    auto rawWorkflowPage = rows->listPage(Kind::Workflow, workflowOpts).wait();
    require(bool(rawWorkflowPage), "listPage workflow succeeds");
    auto workflowPage = decodeWorkflowPage(rawWorkflowPage.value());
    require(workflowPage && workflowPage.value().workflows.size() == 1 &&
                workflowPage.value().workflows[0].id == "wf1",
            "decodeWorkflowPage decodes FakeRows page");
    auto serverWorkflowPage = decodeWorkflowPage(R"({"workflows":[{"id":"wf2","access":"public","name":"B"}],"next":"c2"})");
    require(serverWorkflowPage && serverWorkflowPage.value().next == std::optional<std::string>{"c2"},
            "decodeWorkflowPage decodes the server ListOutput");
    auto badWorkflow = decodeWorkflowPage(R"({"workflows":[1]})");
    require(!badWorkflow && badWorkflow.error().code == Errc::Corrupt, "non-object workflow entry decodes as Corrupt");

    // Missing row ("null") -> NotFound; malformed / wrong type -> Corrupt
    auto missing = rows->get(Kind::Asset, "absent").wait();
    require(bool(missing), "missing get returns null bytes");
    auto decodedMissing = decodeAsset(missing.value());
    require(!decodedMissing && decodedMissing.error().code == Errc::NotFound, "null decodes as NotFound");

    auto corruptJson = decodeAsset("{not-json");
    require(!corruptJson && corruptJson.error().code == Errc::Corrupt, "invalid JSON decodes as Corrupt");

    auto wrongRoot = decodeAssetPage(R"({"wrongKey":[]})");
    require(!wrongRoot && wrongRoot.error().code == Errc::Corrupt, "missing items array decodes as Corrupt");

    require(rows->shutdown(std::chrono::steady_clock::now() + 1s) == ShutdownStatus::Complete, "shutdown completes");
}

} // namespace

int main(int argc, char** argv) {
    try {
        const std::string_view name = argc > 1 ? argv[1] : "";
        if (name == "drop") dropCase();
        else if (name == "get") getCase();
        else if (name == "getmany") getManyCase();
        else if (name == "list") listCase();
        else if (name == "listpage") listPageCase();
        else if (name == "document") documentCase();
        else if (name == "grants") grantsCase();
        else if (name == "watch") watchCase();
        else if (name == "shutdown") shutdownCase();
        else if (name == "typed") typedCase();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS rows_fake_" << name << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
