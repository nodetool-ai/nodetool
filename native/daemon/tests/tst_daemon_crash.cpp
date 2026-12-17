// tst_daemon_crash (daemon.md section 12, 6.4 and 9.3): a daemon that dies
// around COMMIT and a reply that is lost, each retried with one mutationId.
#include "daemon_test.h"

using namespace dt;

namespace {

std::string labelOf(Client& client, const std::string& id) {
    return Json::parse(text(load(client, id).payload)).at("markers").at(0).at("label").get<std::string>();
}

std::string storedDocument(const Fixture& f) {
    return sqlText(f.database, "SELECT document FROM timeline_sequences WHERE id = '" + f.timeline() + "'");
}

// The daemon dies before COMMIT. The client connects to a new daemon and
// repeats the save with the same mutationId: it runs once.
void killBeforeCommit() {
    const Fixture f = makeFixture("crash-before");
    auto client = connect(f.database);
    const std::string old = client->welcome().daemon.instanceId;
    const std::string mutation = hex32();
    (void)okValue(client->call("test.crashBeforeCommit", {{"mutationId", mutation}}).wait(), "hook");
    const Reply saved = okValue(save(*client, f.timeline(), f.updatedAt(), "before", mutation), "save across the crash");
    require(!saved.result.at("replayed").get<bool>(), "the save did not commit before the crash, so the retry is the first run");
    require(client->welcome().daemon.instanceId != old && client->stats().connects == 2, "the client reached a new daemon");
    require(labelOf(*client, f.timeline()) == "before", "the document holds the save");
    close(client);
    finish(f);
}

// The daemon dies after COMMIT and before the reply is sent. The
// client's retry is a replay: it answers the committed revision.
void killAfterCommit() {
    const Fixture f = makeFixture("crash-after");
    auto client = connect(f.database);
    const std::string mutation = hex32();
    (void)okValue(client->call("test.crashAfterCommit", {{"mutationId", mutation}}).wait(), "hook");
    const Reply saved = okValue(save(*client, f.timeline(), f.updatedAt(), "after", mutation), "save across the crash");
    require(saved.result.at("replayed").get<bool>(), "the retry of a committed save is a replay");
    require(client->stats().connects == 2, "the client reached a new daemon");
    require(labelOf(*client, f.timeline()) == "after", "the document holds the save once");
    require(Json::parse(text(load(*client, f.timeline()).payload)).at("updatedAt") == updatedAtOf(saved), "the replay answers the committed revision");
    close(client);
    finish(f);
}

// The same crash with a client that never returns: the row is committed,
// a later replay with the same mutationId answers replayed=true with no duplicate events.
void crashAfterCommitClientGone() {
    const Fixture f = makeFixture("crash-gone");
    auto keeper = connect(f.database);
    const std::int64_t crashedPid = keeper->welcome().daemon.pid;
    const std::string mutation = hex32();
    const std::string body = saveWriteBody(f.timeline(), f.updatedAt(), "gone", mutation);
    {
        Raw raw = Raw::open(f.database);
        close(keeper);
        (void)raw.call("test.crashAfterCommit", {{"mutationId", mutation}});
        (void)raw.request("rows.write", {{"mutationId", mutation}}, body);
        while (raw.read(milliseconds(20000))) {}
        require(raw.closed(), "the daemon died");
    }
    // Wait for both writer.lock release AND full process teardown: on Windows ASan, writer.lock
    // can close before the dying process finishes unmapping SQLite's -wal/-shm handles.
    require(waitFor([&] { return !lockHeld(f.dir) && transport::processGone(crashedPid); }),
            "the crashed daemon exited and released its lock");
    require(storedDocument(f).find("gone") != std::string::npos, "the row committed before the crash");
    auto client = connect(f.database);
    Watch watch;
    (void)load(*client, f.timeline());
    watch.attach(*client, "timeline", f.timeline());
    const Reply replay = okValue(client->call("rows.write", {{"mutationId", mutation}}, bytes(body)).wait(), "replay");
    require(replay.result.at("replayed").get<bool>(), "the same mutationId replays");
    require(watch.settle() == 0, "replay emits no duplicate events");
    require(Json::parse(text(load(*client, f.timeline()).payload)).at("updatedAt") == updatedAtOf(replay), "replay returns committed revision");
    close(client);
    finish(f);
}

// A's reply is lost after its save committed. B writes. A's second delivery
// of the same save is a replay and does not undo B's write.
void lostReplySave() {
    const Fixture f = makeFixture("crash-lost-save");
    auto b = connect(f.database);
    const std::string mutation = hex32();
    const std::string bodyA = saveWriteBody(f.timeline(), f.updatedAt(), "from-a", mutation);
    {
        Raw a = Raw::open(f.database);
        (void)a.call("test.dropNextReply", {{"method", "rows.write"}});
        (void)a.request("rows.write", {{"mutationId", mutation}}, bodyA);
        while (a.read(milliseconds(20000))) {}
        require(a.closed(), "the daemon closed A's connection in place of the reply");
    }
    const std::string afterA = Json::parse(text(load(*b, f.timeline()).payload)).at("updatedAt");
    require(afterA != f.updatedAt() && labelOf(*b, f.timeline()) == "from-a", "A's save committed");
    const Reply fromB = okValue(save(*b, f.timeline(), afterA, "from-b"), "B's save");
    Raw again = Raw::open(f.database);
    std::string replayPayload;
    const auto reply = again.response(again.request("rows.write", {{"mutationId", mutation}}, bodyA), nullptr, &replayPayload);
    require(reply.ok(), "A's second delivery is not a conflict: " + (reply.error ? reply.error->message : std::string()));
    require(reply.result.at("replayed").get<bool>(), "A's second delivery is a replay");
    require(Json::parse(replayPayload).at("results").at(0).at("updated_at") == afterA, "the replay answers A's own revision");
    require(labelOf(*b, f.timeline()) == "from-b", "B's write is not undone");
    require(Json::parse(text(load(*b, f.timeline()).payload)).at("updatedAt") == updatedAtOf(fromB), "the document is at B's revision");
    close(b);
    finish(f);
}

// A non-idempotent write (rows.write without mutationId) is NOT repeated after a lost reply:
// the client reports outcome_unknown, and B's later write stays.
void lostReplySetting() {
    const Fixture f = makeFixture("crash-lost-setting", 0);
    auto a = connect(f.database);
    auto b = connect(f.database);
    const std::string settingId = hex32();
    const std::string t1 = nextTimestamp("2026-01-01T00:00:00.000Z");
    const std::string putA =
        Json{{"ops", Json::array({{{"put", "setting"},
                                   {"values", {{"id", settingId}, {"key", "FONT_PATH"}, {"value", "/from/a"},
                                               {"created_at", "2026-01-01T00:00:00.000Z"},
                                               {"updated_at", t1}}}}})}}.dump();
    (void)okValue(a->call("test.dropNextReply", {{"method", "rows.write"}}).wait(), "hook");
    auto lost = a->call("rows.write", Json::object(), bytes(putA)).wait();
    require(!lost && lost.error().code == Errc::Offline && lost.error().subject == "outcome_unknown",
            "a write without mutationId ends with outcome_unknown: " + (lost ? std::string() : describe(lost.error())));
    const std::string patchB =
        Json{{"ops", Json::array({{{"patch", "setting"},
                                   {"id", settingId},
                                   {"expect", {{"updated_at", t1}, {"value", "/from/a"}}},
                                   {"set", {{"value", "/from/b"}, {"updated_at", nextTimestamp(t1)}}}}})}}.dump();
    (void)okValue(b->call("rows.write", Json::object(), bytes(patchB)).wait(), "B's write");
    const std::string got = text(okValue(a->call("rows.get", {{"kind", "setting"}, {"id", settingId}}).wait(), "rows.get").payload);
    require(got.find("/from/b") != std::string::npos && got.find("/from/a") == std::string::npos,
            "A's write ran once, before B's, and was not delivered again");
    require(a->stats().connects == 2, "A connected again for its next call");
    close(a); close(b);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"kill-before-commit", killBeforeCommit}, {"kill-after-commit", killAfterCommit},
                                 {"crash-after-commit-client-gone", crashAfterCommitClientGone},
                                 {"lost-reply-save", lostReplySave}, {"lost-reply-setting", lostReplySetting}});
} catch (...) {
    return EXIT_FAILURE;
}
