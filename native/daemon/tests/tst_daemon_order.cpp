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
    const auto held = holder.request("documents.save", saveParams(f.timeline("1", 0), f.updatedAt("1", 0), hex32()), timelineBody("held"));
    std::this_thread::sleep_for(milliseconds(150));
    const std::string doc = f.timeline("1", 1);
    const auto first = writer.request("documents.save", saveParams(doc, f.updatedAt("1", 1), hex32()), timelineBody("first"), Priority::Background);
    const auto second = writer.request("documents.save", saveParams(doc, f.updatedAt("1", 1), hex32()), timelineBody("second"), Priority::Interactive);
    const auto other = writer.request("documents.save", saveParams(f.timeline("1", 2), f.updatedAt("1", 2), hex32()), timelineBody("other"), Priority::Interactive);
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
    const auto id = writer.request("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), timelineBody("ordered"));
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
    const auto a = first.request("documents.save", saveParams(f.timeline("1", 0), f.updatedAt("1", 0), hex32()), timelineBody("a"));
    std::this_thread::sleep_for(milliseconds(100));
    const auto b = second.request("documents.save", saveParams(f.timeline("1", 1), f.updatedAt("1", 1), hex32()), timelineBody("b"));
    require(second.response(b).ok(), "the second write succeeds");
    const auto elapsed = std::chrono::duration_cast<milliseconds>(Clock::now() - started).count();
    require(elapsed >= 750, "the second write waited for the first to settle, took " + std::to_string(elapsed) + " ms");
    require(first.response(a).ok(), "the first write succeeds");
    close(keeper);
    finish(f);
}

// settings.list takes the token with the key `setting`: between two writes it sees the first only.
void settingsListBetweenWrites() {
    const Fixture f = makeFixture("order-settings");
    auto keeper = connect(f.database);  // starts the daemon
    Raw raw = Raw::open(f.database);
    const auto one = raw.request("settings.update", Json::object(), R"({"settings":{"FONT_PATH":"/order/one"}})");
    const auto list = raw.request("settings.list", Json::object(), "{}");
    const auto two = raw.request("settings.update", Json::object(), R"({"settings":{"FONT_PATH":"/order/two"}})");
    std::string listed;
    require(raw.response(one).ok(), "first settings write");
    require(raw.response(list, nullptr, &listed).ok(), "settings.list");
    require(raw.response(two).ok(), "second settings write");
    require(listed.find("/order/one") != std::string::npos && listed.find("/order/two") == std::string::npos,
            "settings.list between two writes sees the first only");
    std::string after;
    require(raw.response(raw.request("settings.list", Json::object(), "{}"), nullptr, &after).ok() &&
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
    const auto save = saver.request("documents.save", saveParams(f.timeline("1", 0), f.updatedAt("1", 0), hex32()), timelineBody("a"));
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

// D12 step 1 costs one lane read for each save. The run records its time.
void foldersReadTime() {
    const Fixture f = makeFixture("order-folders");
    auto client = connect(f.database);
    std::string base = f.updatedAt();
    for (int i = 0; i < 5; ++i) base = updatedAtOf(okValue(save(*client, f.timeline(), base, "n" + std::to_string(i)), "save"));
    const Json state = status(*client);
    require(state.at("foldersReads").get<int>() == 5, "one workspaces.folders read for each save");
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
