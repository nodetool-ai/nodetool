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

// The reads and the generic row writes a guest model method makes on v2.
void rowsThroughTheModelCall() {
    const Fixture f = makeFixture("model-call-rows");
    auto client = connect(f.database);
    const ModelCall call = modelCall(client);

    const std::string threadId = hex32();
    const std::string msgId = hex32();
    const std::string now = "2026-01-01T00:00:00.000Z";
    const Answer thread = ask(
        call, "rows.write", Json::object(),
        Json{{"ops", Json::array({{{"put", "thread"},
                                   {"values", {{"id", threadId}, {"project_id", "default"}, {"title", "Run thread"},
                                               {"kind", "chat"}, {"created_at", now}, {"updated_at", now}}}}})}}.dump());
    require(thread.ok && thread.body.at("payload").at("results").at(0).at("title") == "Run thread",
            "rows.write thread answers the row: " + thread.body.dump());
    const Answer message = ask(
        call, "rows.write", Json::object(),
        Json{{"ops", Json::array({{{"put", "message"},
                                   {"values", {{"id", msgId}, {"thread_id", threadId}, {"role", "user"},
                                               {"content", "\"from a node\""}, {"created_at", now}}}}})}}.dump());
    require(message.ok && message.body.at("payload").at("results").at(0).at("thread_id") == threadId,
            "a payload carries the row input: " + message.body.dump());
    const Answer read = ask(call, "rows.get", {{"kind", "thread"}, {"id", threadId}});
    require(read.ok && read.body.at("payload").at("id") == threadId && read.body.at("result").contains("cursor"),
            "a read answers the row and the cursor: " + read.body.dump());

    const Answer unknown = ask(call, "models.unknown", Json::object());
    require(!unknown.ok && unknown.body.at("code") == "unsupported", "an unknown method is unsupported: " + unknown.body.dump());
    const Answer missing = ask(
        call, "rows.write", Json::object(),
        Json{{"ops", Json::array({{{"patch", "thread"}, {"id", hex32()}, {"expect", {{"updated_at", now}}}, {"set", {{"title", "x"}}}}})}}.dump());
    require(!missing.ok && missing.body.at("code") == "not_found", "a missing row is not_found: " + missing.body.dump());
    const Answer invalid = ask(call, "rows.get", Json::array());
    require(!invalid.ok && invalid.body.at("code") == "validation", "params that are no object are refused: " + invalid.body.dump());

    // updateProject and deleteProject via callGenericOrLegacy on v2.
    const std::string projectId = hex32();
    sql(f.database, "INSERT INTO projects (id, user_id, name, kind, created_at, updated_at) VALUES ('" + projectId +
                        "', '1', 'Run project', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    const Answer renamed = ask(call, "projects.update", {{"id", projectId}, {"patch", {{"name", "Renamed by a run"}}}});
    require(renamed.ok && renamed.body.at("payload").at("name") == "Renamed by a run", "projects.update answers the row: " + renamed.body.dump());
    const Answer removed = ask(call, "projects.remove", {{"id", projectId}});
    require(removed.ok && removed.body.at("result").at("ok") == true,
            "projects.remove answers ok: " + removed.body.dump());
    const Answer again = ask(call, "projects.update", {{"id", projectId}, {"patch", {{"name", "x"}}}});
    require(!again.ok && again.body.at("code") == "not_found", "a removed project is not_found: " + again.body.dump());

    close(client);
    client.reset();
    const Answer gone = ask(call, "rows.get", {{"kind", "thread"}, {"id", threadId}});
    require(!gone.ok && gone.body.at("code") == "cancelled", "a call after the client is gone is cancelled: " + gone.body.dump());
    finish(f);
}

// A run that saves a timeline through rows.write gets optimistic concurrency: a stale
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

    const std::string mut1 = hex32();
    const Answer saved = ask(call, "rows.write", {{"mutationId", mut1}}, saveWriteBody(id, base, "first", mut1));
    require(saved.ok, "a save on the current base commits: " + saved.body.dump());
    const std::string next = saved.body.at("payload").at("results").at(0).at("updated_at").get<std::string>();
    require(next != base, "the save moved the revision");

    const std::string mut2 = hex32();
    const Answer stale = ask(call, "rows.write", {{"mutationId", mut2}}, saveWriteBody(id, base, "stale", mut2));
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
