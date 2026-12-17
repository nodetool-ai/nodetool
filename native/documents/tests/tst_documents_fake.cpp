// Regression check for N-4: Qt defines `emit` to empty when <QObject> is included first.
#define emit
#include <nodetool/documents/fake.h>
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
using namespace nodetool::documents;
using namespace std::chrono_literals;

namespace {

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

Bytes bytes(std::string_view text) {
    auto span = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(span.begin(), span.end()));
}

std::string text(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

constexpr std::string_view kA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
constexpr std::string_view kC = "cccccccccccccccccccccccccccccccc";

struct SampleDoc {
    std::string payload;
};

} // namespace

template<> struct nodetool::documents::DocumentCodec<SampleDoc> {
    static constexpr DocumentKind kind = DocumentKind::Timeline;
    static Result<SampleDoc> decode(std::span<const std::byte> json) {
        return SampleDoc{std::string(reinterpret_cast<const char*>(json.data()), json.size())};
    }
    static Result<Bytes> encode(const SampleDoc& doc) { return bytes(doc.payload); }
};

namespace {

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

// Test-thread owner of FakeDocuments and its scripted rows.
struct Fixture {
    std::shared_ptr<fake::DocumentServer> rows = std::make_shared<fake::DocumentServer>();
    std::unique_ptr<Documents> docs;
    Fixture() {
        DocumentGrants grants;
        grants.ownerId = "u1";
        grants.projectId = "p0";
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        docs = fake::make({std::make_shared<Lane>(2), "test", rows}, grants);
        rows->put(DocumentKind::Timeline, "t", "{}", "p0");
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { (void)docs->shutdown(std::chrono::steady_clock::now() + 1s); }

    Result<SaveResult> save(std::string_view mutation, const std::string& base, std::string_view body) {
        return docs->save({DocumentKind::Timeline, "t", std::string(mutation), {base, 0}, bytes(body), {}}).wait();
    }
};

void replay() {
    Fixture f;
    f.rows->loseNextReply(Errc::Timeout);
    auto lost = f.save(kA, "r0", "{\"a\":1}");
    require(!lost && lost.error().code == Errc::Timeout, "lost reply is Timeout");
    require(f.rows->writes(DocumentKind::Timeline, "t") == 1, "the lost save committed once");
    auto again = f.save(kA, "r0", "{\"a\":1}");
    require(bool(again), "the repeat succeeds");
    require(again.value().replayed, "the repeat is replayed");
    require(again.value().revision.updatedAt == "r1", "the repeat returns the committed revision");
    require(f.rows->writes(DocumentKind::Timeline, "t") == 1, "the repeat writes nothing");
    auto next = f.save(kB, again.value().revision.updatedAt, "{\"b\":1}");
    require(next && !next.value().replayed && next.value().revision.updatedAt == "r2",
            "the next edit commits on the returned base");
}

// A native game revision is its integer document revision as a decimal string (R3).
void nativeGame() {
    auto rows = std::make_shared<fake::DocumentServer>();
    DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {DocumentKind::NativeGame};
    auto docs = fake::make({std::make_shared<Lane>(2), "test", rows}, grants);
    rows->put(DocumentKind::NativeGame, "g", "{\"revision\":0,\"workspaceId\":\"w0\"}", "p0");
    auto loaded = docs->load(DocumentKind::NativeGame, "g").wait();
    require(loaded && loaded.value().revision.updatedAt == "0", "a native game loads at revision 0");
    require(loaded.value().workspaceId == "w0", "a native game load carries its workspace");
    require(text(loaded.value().body) == "{\"revision\":0}", "the body is the document without the workspace");
    // The candidate carries the revision it writes, as on the local and server backends.
    const auto save = [&](std::string_view mutation, const std::string& base, int revision) {
        const auto body = "{\"document\":{\"revision\":" + std::to_string(revision) + "}}";
        return docs->save({DocumentKind::NativeGame, "g", std::string(mutation), {base, 0}, bytes(body), {}}).wait();
    };
    rows->loseNextReply(Errc::Timeout);
    auto lost = save(kA, "0", 1);
    require(!lost && lost.error().code == Errc::Timeout, "the reply is lost");
    auto again = save(kA, "0", 1);
    require(again && again.value().replayed && again.value().revision.updatedAt == "1", "the retry replays revision 1");
    require(again.value().projectId == "p0", "the replay names the project");
    require(rows->writes(DocumentKind::NativeGame, "g") == 1, "the retry writes nothing");
    require(rows->body(DocumentKind::NativeGame, "g") == "{\"revision\":1}", "the row stores the candidate, not the save input");
    auto stale = save(kB, "0", 2);
    require(!stale && stale.error().code == Errc::Conflict && stale.error().subject == "1", "a stale base conflicts at 1");
    // A candidate several edits ahead keeps its own revision.
    auto next = save(kB, "1", 4);
    require(next && !next.value().replayed && next.value().revision.updatedAt == "4", "the save keeps candidate revision 4");
    auto flat = save(kC, "4", 4);
    require(!flat && flat.error().code == Errc::Invalid, "a candidate that does not advance is invalid");
    require(documentKindName(DocumentKind::NativeGame) == "native_game" && saveKindName(DocumentKind::NativeGame) == "nativegame" &&
                trpcRouterName(DocumentKind::NativeGame) == "nativeGames", "native game wire names");
    (void)docs->shutdown(std::chrono::steady_clock::now() + 1s);
}

void autosave() {
    Fixture f;
    const auto save = [&](std::string_view mutation, const std::string& base, SaveOptions options) {
        SaveRequest request{DocumentKind::Timeline, "t", std::string(mutation), {base, 0}, bytes("{}"), {}};
        request.options = std::move(options);
        return f.docs->save(std::move(request)).wait();
    };
    f.rows->rateLimitNextAutosave(1500);
    auto manual = save(kA, "r0", {});
    require(bool(manual), "a manual save passes the rate limit");
    auto limited = save(kB, "r1", {"autosave", false, {}, 10});
    require(!limited && limited.error().code == Errc::Busy && limited.error().retryAfterMs == 1500,
            "a rate-limited autosave is Busy with the retry-after");
    require(f.rows->writes(DocumentKind::Timeline, "t") == 1, "the limited autosave writes nothing");
    auto again = save(kB, "r1", {"autosave", false, {}, 10});
    require(again && again.value().revision.updatedAt == "r2", "the retry commits");
    auto invalid = save("cccccccccccccccccccccccccccccccc", "r2", {"weekly", false, {}, 10});
    require(!invalid && invalid.error().code == Errc::Invalid, "an unknown saveType is Invalid");
    require((f.rows->saveTypes(DocumentKind::Timeline, "t") == std::vector<std::string>{"", "autosave"}),
            "the server records each save type");
}

void conflict() {
    Fixture f;
    f.rows->writeConcurrently(DocumentKind::Timeline, "t", "{\"other\":1}");
    auto saved = f.save(kA, "r0", "{\"a\":1}");
    require(!saved && saved.error().code == Errc::Conflict, "a stale base is a Conflict");
    require(saved.error().subject == "r1", "Conflict names the current revision");
    require(f.rows->body(DocumentKind::Timeline, "t") == "{\"other\":1}", "the other writer's edit stays");
}

void invalid() {
    Fixture f;
    require(f.save("", "r0", "{}").error().code == Errc::Invalid, "an empty mutation id is Invalid");
    require(f.save(kA, "", "{}").error().code == Errc::Invalid, "an empty base is Invalid");
    require(f.save("ABC", "r0", "{}").error().code == Errc::Invalid, "a malformed mutation id is Invalid");
}

void shutdownDuringSave() {
    Fixture f;
    f.rows->hold(true);
    auto waited = std::async(std::launch::async, [&f] { return f.save(kA, "r0", "{}"); });
    while (!f.rows->saving()) std::this_thread::sleep_for(1ms);
    const auto start = std::chrono::steady_clock::now();
    const auto status = f.docs->shutdown(start + 100ms);
    const auto result = waited.get();
    const auto took = std::chrono::steady_clock::now() - start;
    std::cout << "shutdown-during-save ms=" << std::chrono::duration<double, std::milli>(took).count() << '\n';
    require(status == ShutdownStatus::Complete, "shutdown completes");
    require(!result && result.error().code == Errc::Cancelled, "the held save is Cancelled");
}

void crud() {
    Fixture f;
    require(f.docs->backend() == "fake", "backend is fake");
    require(f.docs->instanceId() == "test", "instanceId is test");
    auto created = f.docs->create(DocumentKind::Timeline, bytes("{\"fresh\":true}")).wait();
    require(bool(created), "create succeeds");
    const std::string id = created.value().id;
    require(created.value().revision.updatedAt == "r0", "create starts at r0");
    auto loaded = f.docs->load(DocumentKind::Timeline, id).wait();
    require(loaded && text(loaded.value().body) == "{\"fresh\":true}", "load reads created doc");
    auto removed = f.docs->remove(DocumentKind::Timeline, id).wait();
    require(bool(removed), "remove succeeds");
    auto gone = f.docs->load(DocumentKind::Timeline, id).wait();
    require(!gone && gone.error().code == Errc::NotFound, "removed doc is NotFound");
}

void codec() {
    Fixture f;
    auto loaded = f.docs->loadAs<SampleDoc>("t").wait();
    require(loaded && loaded.value().document.payload == "{}" && loaded.value().revision.updatedAt == "r0",
            "loadAs decodes document");
    auto saved = f.docs->saveAs<SampleDoc>("t", std::string(kA), loaded.value().revision, SampleDoc{"{\"v\":2}"}).wait();
    require(saved && saved.value().revision.updatedAt == "r1", "saveAs encodes and saves");
    auto reloaded = f.docs->loadAs<SampleDoc>("t").wait();
    require(reloaded && reloaded.value().document.payload == "{\"v\":2}", "reloaded matches saved");
}

void watch() {
    Fixture f;
    auto receiver = std::make_shared<ManualReceiver>();
    std::vector<std::string> seen;
    {
        auto sub = f.docs->watch(DocumentKind::Timeline, "t", receiver,
                                 [&seen](const DocumentEvent& ev) { seen.push_back(ev.revision.updatedAt); });
        f.rows->publish({DocumentKind::Timeline, "t", ChangeEvent::Updated, {"r1", 1}, "other", {}});
        f.rows->publish({DocumentKind::Timeline, "other-id", ChangeEvent::Updated, {"r2", 1}, "other", {}});
        require(receiver->waitAndDrainOne(500ms), "matching event delivered");
        require(receiver->drainAll() == 0, "non-matching event ignored");
        require(seen.size() == 1 && seen[0] == "r1", "saw r1");
    }
    // Subscription dropped: subsequent events are silenced.
    f.rows->publish({DocumentKind::Timeline, "t", ChangeEvent::Updated, {"r3", 1}, "other", {}});
    receiver->drainAll();
    require(seen.size() == 1, "unsubscribed event silenced");
}

void grants() {
    Fixture f;
    f.docs->setProject("p9");
    require(f.docs->grants().projectId == "p9", "setProject updates grants");
    auto deniedRead = f.docs->load(DocumentKind::Workflow, "w1").wait();
    require(!deniedRead && deniedRead.error().code == Errc::NotGranted && deniedRead.error().subject == "readDocuments",
            "ungranted read rejected");
    auto deniedWrite = f.docs->save({DocumentKind::Workflow, "w1", std::string(kA), {"r0", 0}, bytes("{}"), {}}).wait();
    require(!deniedWrite && deniedWrite.error().code == Errc::NotGranted &&
                deniedWrite.error().subject == "writeDocuments",
            "ungranted write rejected");
}

// A JS script and a mini app go through every operation, and the wire names of all kinds stay distinct.
void kinds() {
    require(kDocumentKinds.size() == 8, "eight document kinds");
    require(documentKindName(DocumentKind::JsScript) == "jsscript", "jsscript wire name");
    require(documentKindName(DocumentKind::Application) == "application", "application wire name");
    require(saveKindName(DocumentKind::JsScript) == "jsscript", "jsscript save name");
    require(saveKindName(DocumentKind::Application) == "application", "application save name");
    require(trpcRouterName(DocumentKind::JsScript) == "jsScripts", "jsScripts router");
    require(trpcRouterName(DocumentKind::Application) == "applications", "applications router");
    for (const auto kind : kDocumentKinds) {
        require(!documentKindName(kind).empty() && !saveKindName(kind).empty() && !trpcRouterName(kind).empty(),
                "every kind has its three names");
        const auto back = documentKindFromName(documentKindName(kind));
        require(back.has_value() && *back == kind, "the wire name maps back to its kind");
    }
    require(!documentKindFromName("sketch").has_value() && !documentKindFromName("").has_value(),
            "an unknown name maps to no kind");

    for (const auto kind : {DocumentKind::JsScript, DocumentKind::Application}) {
        auto rows = std::make_shared<fake::DocumentServer>();
        DocumentGrants grants;
        grants.ownerId = "u1";
        grants.projectId = "p0";
        grants.readDocuments = grants.writeDocuments = {kind};
        auto docs = fake::make({std::make_shared<Lane>(2), "test", rows}, grants);

        auto created = docs->create(kind, bytes("{\"name\":\"New\"}")).wait();
        require(bool(created) && created.value().kind == kind, "create answers the kind");
        const std::string id = created.value().id;
        auto loaded = docs->load(kind, id).wait();
        require(loaded && loaded.value().kind == kind && text(loaded.value().body) == "{\"name\":\"New\"}",
                "load reads the created document");

        auto receiver = std::make_shared<ManualReceiver>();
        std::vector<DocumentEvent> seen;
        auto sub = docs->watch(kind, id, receiver, [&seen](const DocumentEvent& ev) { seen.push_back(ev); });

        auto saved = docs->save({kind, id, std::string(kA), {"r0", 0}, bytes("{\"name\":\"Renamed\"}"), {}}).wait();
        require(saved && saved.value().revision.updatedAt == "r1" && !saved.value().replayed, "save commits r1");
        auto again = docs->save({kind, id, std::string(kA), {"r0", 0}, bytes("{\"name\":\"Renamed\"}"), {}}).wait();
        require(again && again.value().replayed, "the same mutation replays");
        auto stale = docs->save({kind, id, std::string(kB), {"r0", 0}, bytes("{}"), {}}).wait();
        require(!stale && stale.error().code == Errc::Conflict && stale.error().subject == "r1", "a stale base conflicts");
        require(rows->body(kind, id) == "{\"name\":\"Renamed\"}" && rows->writes(kind, id) == 1, "one write is stored");

        rows->publish({kind, id, ChangeEvent::Updated, {"r2", 1}, "other", {}});
        // The other new kind with the same id must not reach this watcher.
        const auto other = kind == DocumentKind::JsScript ? DocumentKind::Application : DocumentKind::JsScript;
        rows->publish({other, id, ChangeEvent::Updated, {"r9", 1}, "other", {}});
        require(receiver->waitAndDrainOne(500ms), "the event of the kind is delivered");
        receiver->drainAll();
        bool sawPublished = false;
        for (const auto& ev : seen) {
            require(ev.kind == kind, "only events of the watched kind arrive");
            if (ev.revision.updatedAt == "r2") sawPublished = true;
        }
        require(sawPublished, "the published event arrived");

        auto denied = docs->load(other, id).wait();
        require(!denied && denied.error().code == Errc::NotGranted, "the other kind is not granted");
        require(bool(docs->remove(kind, id).wait()), "remove succeeds");
        auto gone = docs->load(kind, id).wait();
        require(!gone && gone.error().code == Errc::NotFound, "the removed document is NotFound");
        sub = {};
        (void)docs->shutdown(std::chrono::steady_clock::now() + 1s);
    }
}

} // namespace

// Scripted version replies: a scripted call answers its reply and records its
// input, an unscripted one fails with NotFound, and a timeline grant gives none.
void versions() {
    Fixture f;
    auto denied = f.docs->workflowVersions(VersionCall::List, bytes("{\"id\":\"w\"}")).wait();
    require(!denied && denied.error().code == Errc::NotGranted, "versions need a workflow grant");
    DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {DocumentKind::Workflow};
    auto docs = fake::make({std::make_shared<Lane>(1), "test", f.rows}, grants);
    f.rows->scriptVersions(VersionCall::List, "{\"versions\":[]}");
    auto listed = docs->workflowVersions(VersionCall::List, bytes("{\"id\":\"w\"}")).wait();
    require(listed && text(listed.value()) == "{\"versions\":[]}", "list answers the scripted reply");
    auto restored = docs->workflowVersions(VersionCall::Restore, bytes("{\"id\":\"w\",\"version\":1}")).wait();
    require(!restored && restored.error().code == Errc::NotFound, "an unscripted call is NotFound");
    const auto calls = f.rows->versionCalls();
    require(calls.size() == 2 && calls[0] == "list {\"id\":\"w\"}" && calls[1] == "restore {\"id\":\"w\",\"version\":1}",
            "calls are recorded in order");
    (void)docs->shutdown(std::chrono::steady_clock::now() + 1s);
}

int main(int argc, char** argv) {
    try {
        const std::string_view name = argc > 1 ? argv[1] : "";
        if (name == "replay") replay();
        else if (name == "conflict") conflict();
        else if (name == "native_game") nativeGame();
        else if (name == "invalid") invalid();
        else if (name == "shutdown") shutdownDuringSave();
        else if (name == "crud") crud();
        else if (name == "codec") codec();
        else if (name == "watch") watch();
        else if (name == "grants") grants();
        else if (name == "autosave") autosave();
        else if (name == "versions") versions();
        else if (name == "kinds") kinds();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS documents_fake_" << name << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
