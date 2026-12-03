#include "nodetool/host/fake.h"

#include <chrono>
#include <future>
#include <iostream>
#include <stdexcept>
#include <string_view>

using namespace nodetool::host;
using namespace std::chrono_literals;
namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }
Bytes bytes(std::string_view text) {
    auto span = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(span.begin(), span.end()));
}
constexpr std::string_view kA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
// Test-thread owner of the Host and its scripted rows.
struct Fixture {
    std::shared_ptr<fake::DocumentServer> rows = std::make_shared<fake::DocumentServer>();
    std::unique_ptr<Host> host;
    Fixture() {
        Grants grants;
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        host = fake::make({{}, std::make_shared<Lane>(2), "test", rows}, grants);
        rows->put(DocumentKind::Timeline, "t", "{}");
    }
    Fixture(const Fixture&) = delete;
    Fixture& operator=(const Fixture&) = delete;
    ~Fixture() { (void)host->shutdown(std::chrono::steady_clock::now() + 1s); }
    Result<SaveResult> save(std::string_view mutation, const std::string& base, std::string_view body) {
        return host->documents().save({DocumentKind::Timeline, "t", std::string(mutation), {base, 0}, bytes(body), {}}).wait();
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
    require(next && !next.value().replayed && next.value().revision.updatedAt == "r2", "the next edit commits on the returned base");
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
    const auto status = f.host->shutdown(start + 20ms);
    const auto result = waited.get();
    const auto took = std::chrono::steady_clock::now() - start;
    std::cout << "shutdown-during-save ms=" << std::chrono::duration<double, std::milli>(took).count() << '\n';
    require(status == ShutdownStatus::Complete, "shutdown completes");
    require(took <= 20ms, "shutdown and the wait return within T10");
    require(!result && result.error().code == Errc::Cancelled, "the held save is Cancelled");
}
}

int main(int argc, char** argv) {
    try {
        const std::string_view name = argc > 1 ? argv[1] : "";
        if (name == "replay") replay();
        else if (name == "conflict") conflict();
        else if (name == "invalid") invalid();
        else if (name == "shutdown") shutdownDuringSave();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS host_documents_" << name << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
