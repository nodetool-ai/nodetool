// tst_daemon_order (daemon.md section 12, D12): the settled order of writes.
#include "daemon_test.h"

using namespace dt;

namespace {

// While one write holds the token, later writes queue. Two writes to one
// document keep their accept order whatever their priority. Another document's
// interactive write passes them.
void mixedPriorityKeepsOrder() {
    const Fixture f = makeFixture("order-priority", 3);
    auto keeper = connect(f.database);  // starts the daemon
    Raw holder = Raw::open(f.database);
    Raw writer = Raw::open(f.database);
    (void)holder.call("test.holdAfterCommit", {{"ms", 700}});
    const std::string heldMut = hex32();
    const auto held = holder.request("rows.write", {{"mutationId", heldMut}}, saveWriteBody(f.timeline("1", 0), f.updatedAt("1", 0), "held", heldMut));
    std::this_thread::sleep_for(milliseconds(150));
    const std::string doc = f.timeline("1", 1);
    const std::string firstMut = hex32();
    const std::string secondMut = hex32();
    const std::string otherMut = hex32();
    const auto first = writer.request("rows.write", {{"mutationId", firstMut}}, saveWriteBody(doc, f.updatedAt("1", 1), "first", firstMut), Priority::Background);
    const auto second = writer.request("rows.write", {{"mutationId", secondMut}}, saveWriteBody(doc, f.updatedAt("1", 1), "second", secondMut), Priority::Interactive);
    const auto other = writer.request("rows.write", {{"mutationId", otherMut}}, saveWriteBody(f.timeline("1", 2), f.updatedAt("1", 2), "other", otherMut), Priority::Interactive);
    std::vector<std::uint64_t> order;
    std::map<std::uint64_t, wire::Response> replies;
    while (order.size() < 3) {
        const wire::Frame frame = need(writer.read(), "the writer's responses arrive");
        if (frame.type != wire::FrameType::Response) continue;
        auto reply = okValue(wire::parseResponse(frame.header), "response");
        order.push_back(reply.id);
        replies.emplace(reply.id, std::move(reply));
    }
    require((order == std::vector<std::uint64_t>{other, first, second}), "interactive write of another key first, then the accept order of one key");
    require(replies.at(first).ok(), "the first accepted write of the document won");
    require(refusedWith(replies.at(second), wire::ErrorCode::Conflict),
            "the interactive write did not pass the earlier write of its document");
    require(holder.response(held).ok(), "the held write settled");
    Raw reader = Raw::open(f.database);
    std::string payload;
    const auto id = reader.request("documents.load", {{"kind", "timeline"}, {"id", doc}});
    require(reader.response(id, nullptr, &payload).ok() && payload.find("\"first\"") != std::string::npos, "the document holds the first write");
    close(keeper);
    finish(f);
}

// On the writer's connection the response precedes the event. The project
// file holds the new bytes when the response arrives. A second client sees the event.
void responseBeforeEvent() {
    const Fixture f = makeFixture("order-response");
    auto keeper = connect(f.database);  // starts the daemon
    const std::string writerInstance = hex32();
    Raw writer = Raw::open(f.database, "1", writerInstance);
    Raw watcher = Raw::open(f.database);
    (void)writer.call("changes.subscribe", {{"kinds", {"timeline"}}});
    const Json watching = watcher.call("changes.subscribe", {{"kinds", {"timeline"}}});
    const Json staged = writer.call("assets.stage", {{"projectId", f.users["1"]["projectId"]}, {"name", "ordered.json"}, {"contentType", "application/json"}});
    const std::string fileBytes = Json{{"format", "nodetool.timeline"}, {"version", 1}, {"id", f.timeline()}, {"label", "ordered"}}.dump();
    {
        std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
        out << fileBytes;
    }
    const std::string mut = hex32();
    Json writeBody = Json::parse(saveWriteBody(f.timeline(), f.updatedAt(), "ordered", mut));
    writeBody["files"] = Json::array({{{"publish", timelineFile(f).string()}, {"staged", staged.at("handle")}}});
    const auto id = writer.request("rows.write", {{"mutationId", mut}}, writeBody.dump());
    std::vector<std::string> seen;
    std::string fileAtResponse;
    while (seen.size() < 2) {
        const wire::Frame frame = need(writer.read(), "frames arrive on the writer's connection");
        if (frame.type == wire::FrameType::Response) {
            fileAtResponse = readFile(timelineFile(f));
            seen.emplace_back("response");
        } else if (frame.type == wire::FrameType::Event && frame.header.contains("event")) {
            seen.emplace_back("event");
        }
    }
    (void)id;
    require((seen == std::vector<std::string>{"response", "event"}), "response before event on the writer's connection");
    require(fileAtResponse.find("ordered") != std::string::npos, "the project file holds the new bytes at the response");
    const wire::Frame frame = need(watcher.read(), "the second client gets a frame");
    require(frame.type == wire::FrameType::Event, "the second client gets the event");
    const auto event = okValue(wire::parseEventFrame(frame.header), "event frame");
    const wire::ChangeEvent change = need(event.event, "the frame carries an event");
    require(change.kind == "timeline" && change.id == f.timeline(), "event names the document");
    require(change.writerInstance == writerInstance && change.ownerId == "1", "event is stamped with the writer");
    require(event.prev == watching.at("head").get<std::uint64_t>() && event.seq == event.prev + 1, "seq follows the head of the subscribe");
    require(!revisionOf(change).empty(), "event carries the revision");
    close(keeper);
    finish(f);
}

// The token is held until the write has settled: a second write starts after it.
void secondStartsAfterSettle() {
    const Fixture f = makeFixture("order-settle");
    auto keeper = connect(f.database);  // starts the daemon
    Raw first = Raw::open(f.database);
    Raw second = Raw::open(f.database);
    (void)first.call("test.holdAfterCommit", {{"ms", 800}});
    const auto started = Clock::now();
    const std::string mutA = hex32();
    const std::string mutB = hex32();
    const auto a = first.request("rows.write", {{"mutationId", mutA}}, saveWriteBody(f.timeline("1", 0), f.updatedAt("1", 0), "a", mutA));
    std::this_thread::sleep_for(milliseconds(100));
    const auto b = second.request("rows.write", {{"mutationId", mutB}}, saveWriteBody(f.timeline("1", 1), f.updatedAt("1", 1), "b", mutB));
    require(second.response(b).ok(), "the second write succeeds");
    const auto elapsed = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(elapsed >= 750, "the second write waited for the first to settle, took " + std::to_string(elapsed) + " ms");
    require(first.response(a).ok(), "the first write succeeds");
    close(keeper);
    finish(f);
}

// Two sequential writes to one setting key keep accept order on the write lane.
void settingsListBetweenWrites() {
    const Fixture f = makeFixture("order-settings");
    auto keeper = connect(f.database);  // starts the daemon
    Raw raw = Raw::open(f.database);
    const std::string settingId = hex32();
    const std::string t1 = nextTimestamp("2026-01-01T00:00:00.000Z");
    const std::string putOne =
        Json{{"ops", Json::array({{{"put", "setting"},
                                   {"values", {{"id", settingId}, {"key", "FONT_PATH"}, {"value", "/order/one"},
                                               {"created_at", "2026-01-01T00:00:00.000Z"},
                                               {"updated_at", t1}}}}})}}.dump();
    const auto one = raw.request("rows.write", Json::object(), putOne);
    require(raw.response(one).ok(), "first setting write");
    std::string mid;
    require(raw.response(raw.request("rows.get", {{"kind", "setting"}, {"id", settingId}}), nullptr, &mid).ok() &&
            mid.find("/order/one") != std::string::npos, "first write visible before second");
    const std::string patchBody =
        Json{{"ops", Json::array({{{"patch", "setting"},
                                   {"id", settingId},
                                   {"expect", {{"updated_at", t1}, {"value", "/order/one"}}},
                                   {"set", {{"value", "/order/two"}, {"updated_at", nextTimestamp(t1)}}}}})}}.dump();
    const auto two = raw.request("rows.write", Json::object(), patchBody);
    require(raw.response(two).ok(), "second setting write");
    std::string after;
    require(raw.response(raw.request("rows.get", {{"kind", "setting"}, {"id", settingId}}), nullptr, &after).ok() &&
            after.find("/order/two") != std::string::npos, "the second write is visible after it");
    close(keeper);
    finish(f);
}

// Both backends share the token: a secret write of the C++ store never starts
// while a save's phase 3 runs on the write lane, and a save waits for a secret write.
void secretWriteWaitsForSave() {
    setEnv("SECRETS_MASTER_KEY", "order-suite-master-key");
    const Fixture f = makeFixture("order-secret");
    auto keeper = connect(f.database);  // starts the daemon
    unsetEnv("SECRETS_MASTER_KEY");
    Raw saver = Raw::open(f.database);
    Raw secrets = Raw::open(f.database);
    // The key loads first, so the wait below is the token's and not the loader's.
    require(secrets.response(secrets.request("secrets.get", {{"name", "ORDER_KEY"}})).ok(), "the master key is loaded");
    (void)saver.call("test.holdAfterCommit", {{"ms", 800}});
    const auto started = Clock::now();
    const std::string mut = hex32();
    const auto save = saver.request("rows.write", {{"mutationId", mut}}, saveWriteBody(f.timeline("1", 0), f.updatedAt("1", 0), "a", mut));
    std::this_thread::sleep_for(milliseconds(100));
    const auto set = secrets.request("secrets.set", {{"name", "ORDER_KEY"}, {"value", "order-value"}}, {}, Priority::Interactive);
    const auto list = secrets.request("secrets.list");
    // The read does not take the token: it answers while phase 3 runs, and the write has not started.
    const auto listed = secrets.response(list);
    require(listed.ok() && listed.result.at("secrets").empty(), "no secret row exists while the save's phase 3 runs");
    require(Clock::now() - started < milliseconds(700), "secrets.list did not wait for the token");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets") == "0", "the secret write has not started");
    require(secrets.response(set).ok(), "the secret write succeeds");
    const auto elapsed = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(elapsed >= 750, "the secret write waited for the save to settle, took " + std::to_string(elapsed) + " ms");
    require(saver.response(save).ok(), "the save succeeds");
    // Two writes of one name keep their accept order, and the remove sees the row.
    const auto second = secrets.request("secrets.set", {{"name", "ORDER_KEY"}, {"value", "order-value-2"}}, {}, Priority::Background);
    const auto remove = secrets.request("secrets.remove", {{"name", "ORDER_KEY"}}, {}, Priority::Interactive);
    require(secrets.response(second).ok() && secrets.response(remove).ok(), "the remove ran after the set of its name");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets") == "0", "the row is gone");
    close(keeper);
    finish(f);
}

// D12 step 1 costs one workspaces.folders read for each file-bearing rows.write.
void foldersReadTime() {
    const Fixture f = makeFixture("order-folders");
    auto client = connect(f.database);
    std::string base = f.updatedAt();
    for (int i = 0; i < 5; ++i) {
        const auto staged = okValue(
            client->call("assets.stage", {{"projectId", f.users["1"]["projectId"]}, {"name", "f" + std::to_string(i) + ".json"}, {"contentType", "application/json"}}).wait(),
            "assets.stage").result;
        {
            std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
            out << "{\"n\":" << i << "}";
        }
        const std::string mut = hex32();
        Json body = Json::parse(saveWriteBody(f.timeline(), base, "n" + std::to_string(i), mut));
        body["files"] = Json::array({{{"publish", timelineFile(f).string()}, {"staged", staged.at("handle")}}});
        base = updatedAtOf(okValue(client->call("rows.write", {{"mutationId", mut}}, bytes(body.dump())).wait(), "save"));
    }
    const Json state = status(*client);
    require(state.at("foldersReads").get<int>() == 5, "one workspaces.folders read for each file-bearing save");
    require(state.at("foldersReadMs").get<double>() > 0.0, "the read time is recorded");
    std::cout << "workspaces.folders: last read " << state.at("foldersReadMs").get<double>() << " ms" << std::endl;
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"mixed-priority-keeps-order", mixedPriorityKeepsOrder}, {"response-before-event", responseBeforeEvent},
                                 {"second-starts-after-settle", secondStartsAfterSettle},
                                 {"settings-list-between-writes", settingsListBetweenWrites},
                                 {"secret-write-waits-for-save", secretWriteWaitsForSave}, {"folders-read-time", foldersReadTime}});
} catch (...) {
    return EXIT_FAILURE;
}
