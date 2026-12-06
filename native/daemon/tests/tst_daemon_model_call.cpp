// tst_daemon_model_call (daemon.md section 10 and section 12, row S7): the
// model service of a graph run over the daemon connection. Run under ASan+UBSan.
#include "daemon_test.h"

#include "nodetool/daemon/model_call.h"

#include <future>
#include <cstdlib>

using namespace dt;

namespace {

struct Answer {
    bool ok = false;
    Json body;
};

// One model call, waited for on the test thread.
Answer ask(const ModelCall& call, const std::string& method, const Json& params, const std::string& payload = {}) {
    auto done = std::make_shared<std::promise<Answer>>();
    auto future = done->get_future();
    call(method, params.dump(), payload, [done](bool ok, std::string body) { done->set_value({ok, Json::parse(body)}); });
    require(future.wait_for(std::chrono::seconds(30)) == std::future_status::ready, method + " answers");
    return future.get();
}

// The reads and the row writes a guest model method makes.
void rowsThroughTheModelCall() {
    const Fixture f = makeFixture("model-call-rows");
    auto client = connect(f.database);
    const ModelCall call = modelCall(client);

    const Answer thread = ask(call, "threads.create", {{"title", "Run thread"}});
    require(thread.ok && thread.body.at("payload").at("title") == "Run thread", "threads.create answers the row: " + thread.body.dump());
    const std::string threadId = thread.body.at("payload").at("id").get<std::string>();
    const Answer message = ask(call, "messages.create", Json::object(),
                               Json{{"thread_id", threadId}, {"role", "user"}, {"content", "from a node"}}.dump());
    require(message.ok && message.body.at("payload").at("thread_id") == threadId, "a payload carries the row input: " + message.body.dump());
    const Answer read = ask(call, "rows.get", {{"kind", "thread"}, {"id", threadId}});
    require(read.ok && read.body.at("payload").at("id") == threadId && read.body.at("result").contains("cursor"),
            "a read answers the row and the cursor: " + read.body.dump());

    const Answer unknown = ask(call, "models.unknown", Json::object());
    require(!unknown.ok && unknown.body.at("code") == "unsupported", "an unknown method is unsupported: " + unknown.body.dump());
    const Answer missing = ask(call, "threads.update", {{"id", hex32()}, {"title", "x"}});
    require(!missing.ok && missing.body.at("code") == "not_found", "a missing row is not_found: " + missing.body.dump());
    const Answer invalid = ask(call, "rows.get", Json::array());
    require(!invalid.ok && invalid.body.at("code") == "validation", "params that are no object are refused: " + invalid.body.dump());

    close(client);
    client.reset();
    const Answer gone = ask(call, "rows.get", {{"kind", "thread"}, {"id", threadId}});
    require(!gone.ok && gone.body.at("code") == "cancelled", "a call after the client is gone is cancelled: " + gone.body.dump());
    finish(f);
}

// A run that saves a timeline through the daemon gets the save rules: a stale
// base is a conflict, and the stored document does not change.
void staleTimelineSaveConflicts() {
    const Fixture f = makeFixture("model-call-save");
    auto client = connect(f.database);
    const ModelCall call = modelCall(client);
    const std::string id = f.timeline();

    const Answer loaded = ask(call, "documents.load", {{"kind", "timeline"}, {"id", id}});
    require(loaded.ok, "documents.load answers: " + loaded.body.dump());
    const std::string base = loaded.body.at("result").at("revision").at("updatedAt").get<std::string>();
    require(base == f.updatedAt() && loaded.body.at("payload").at("id") == id, "the load carries the row and its revision");

    const Answer saved = ask(call, "documents.save", saveParams(id, base, hex32()), timelineBody("first"));
    require(saved.ok, "a save on the current base commits: " + saved.body.dump());
    const std::string next = saved.body.at("result").at("revision").at("updatedAt").get<std::string>();
    require(next != base, "the save moved the revision");

    const Answer stale = ask(call, "documents.save", saveParams(id, base, hex32()), timelineBody("stale"));
    require(!stale.ok && stale.body.at("code") == "conflict", "a save on a stale base is a conflict: " + stale.body.dump());
    const Answer after = ask(call, "documents.load", {{"kind", "timeline"}, {"id", id}});
    require(after.ok && after.body.at("result").at("revision").at("updatedAt") == next, "the refused save wrote nothing");
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"rows-through-the-model-call", rowsThroughTheModelCall},
        {"stale-timeline-save-conflicts", staleTimelineSaveConflicts},
    });
} catch (...) {
    return EXIT_FAILURE;
}
