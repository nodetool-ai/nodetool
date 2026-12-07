// S5 of daemon.md: the gap operations. documents.lifecycle.v1, assets.write.v1
// and projects.write.v1 against the real nodetool-daemon: the metadata
// compare-and-set, the import handoff of 4.8 with its crash points and its copy
// path, the reconnect classes of 4.10 and the one event of documents.rename.
#include "daemon_test.h"

#include "gap_files.h"

#include <fstream>

#if !defined(_WIN32)
#include <sys/resource.h>
#endif

using namespace dt;

namespace {

void writeFile(const fs::path& path, const std::string& content) {
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    out << content;
    require(out.good(), "write " + path.string());
}

Json assetRow(Client& client, const std::string& id) {
    const auto reply = okValue(client.call("rows.get", {{"kind", "asset"}, {"id", id}}).wait(), "rows.get asset");
    return Json::parse(text(reply.payload));
}

Json payloadOf(const Reply& reply) { return Json::parse(text(reply.payload)); }

Result<Reply> updateMetadata(Client& client, const std::string& id, const Json& expected, const Json& metadata) {
    return client.call("assets.updateMetadata", {{"id", id}, {"expectedMetadata", expected}, {"metadata", metadata}}).wait();
}

// A staged file with `content`. Returns the stage result: handle, assetId, path.
Json stage(Client& client, const Fixture& f, const std::string& name, const std::string& content) {
    const auto staged = okValue(
        client.call("assets.stage", {{"projectId", f.users.at("1").at("projectId")}, {"name", name}, {"contentType", "text/plain"}}).wait(),
        "assets.stage").result;
    writeFile(staged.at("path").get<std::string>(), content);
    return staged;
}

fs::path imported(const Fixture& f, const std::string& name) { return f.folder() / "Imported" / name; }

bool stagingEmpty(const Fixture& f) {
    const fs::path dir = f.folder() / ".nodetool" / "staging";
    std::error_code ec;
    return !fs::exists(dir, ec) || fs::is_empty(dir, ec);
}

std::string rowCount(const Fixture& f, const std::string& id) {
    return sqlText(f.database, "SELECT count(*) FROM nodetool_assets WHERE id = '" + id + "'");
}

// Waits for `count` events of one change. A watcher also gets `resync` marks, which do not count.
bool waitChange(Watch& watch, wire::Change change, std::size_t count) {
    return waitFor([&] { watch.receiver->drain(); return watch.count(change) >= count; }, milliseconds(15000));
}

void capabilities() {
    const Fixture f = makeFixture("gaps-caps");
    auto client = connect(f.database);
    require(client->supports("assets.write.v1"), "assets.write.v1");
    require(client->supports("projects.write.v1"), "projects.write.v1");
    require(client->supports("documents.lifecycle.v1"), "documents.lifecycle.v1");
    close(client);
    finish(f);
}

// 7.5: two clients race one compare-and-set. One wins, one gets `conflict`.
void metadataRace() {
    const Fixture f = makeFixture("gaps-meta");
    const std::string id = f.users.at("1").at("assetId");
    sql(f.database, "UPDATE nodetool_assets SET metadata = '{\"workspace_hash\":\"h1\",\"note\":\"a\"}' WHERE id = '" + id + "'");
    auto a = connect(f.database);
    auto b = connect(f.database);
    Watch watch;
    watch.attach(*a, "asset", id);
    const Json before = assetRow(*a, id).at("metadata");
    auto first = a->call("assets.updateMetadata", {{"id", id}, {"expectedMetadata", before}, {"metadata", {{"note", "from a"}}}});
    auto second = b->call("assets.updateMetadata", {{"id", id}, {"expectedMetadata", before}, {"metadata", {{"note", "from b"}}}});
    const auto ra = std::move(first).wait();
    const auto rb = std::move(second).wait();
    require(ra.has_value() != rb.has_value(), "exactly one write wins");
    const auto& lost = ra ? rb : ra;
    require(lost.error().code == Errc::Conflict, "the loser gets conflict: " + describe(lost.error()));
    const Json row = payloadOf(ra ? ra.value() : rb.value());
    require(row.at("metadata").at("note") == (ra ? "from a" : "from b"), "the payload is the written row");
    // The server-owned fingerprint stays, as keepFingerprint of the server keeps it.
    require(row.at("metadata").at("workspace_hash") == "h1", "workspace_hash is kept: " + row.dump());
    require(assetRow(*b, id).at("metadata") == row.at("metadata"), "rows.get shows the row");
    require(waitChange(watch, wire::Change::Updated, 1), "one event");
    (void)watch.settle();
    require(watch.count(wire::Change::Updated) == 1, "one updated event: " + watch.dump());
    // A stale base after the win.
    const auto stale = updateMetadata(*a, id, before, {{"note", "late"}});
    require(!stale && stale.error().code == Errc::Conflict, "a stale base is a conflict");
    const auto missing = updateMetadata(*a, hex32(), nullptr, Json::object());
    require(!missing && missing.error().code == Errc::NotFound, "an unknown asset is not_found");
    close(a);
    close(b);
    finish(f);
}

// 4.8: stage, fill, import. A repeat of the import returns the first row.
void importHappyPath() {
    const Fixture f = makeFixture("gaps-import");
    auto client = connect(f.database);
    Watch watch;
    const Json staged = stage(*client, f, "Notes.txt", "hello import");
    const std::string handle = staged.at("handle");
    watch.attach(*client, "asset", handle);
    require(staged.at("assetId") == handle, "the staged asset id is the handle");
    require(fs::path(staged.at("path").get<std::string>()).parent_path() == f.folder() / ".nodetool" / "staging", "the staging folder");
    const auto first = okValue(client->call("assets.import", {{"handle", handle}, {"metadata", {{"origin", "test"}}}}).wait(), "assets.import");
    require(first.result.at("replayed") == false, "the first import is not a replay");
    const Json row = payloadOf(first);
    require(row.at("id") == handle && row.at("name") == "Notes.txt", "the row: " + row.dump());
    require(row.at("workspace_path") == "Imported/Notes.txt", "the target name: " + row.dump());
    require(row.at("size") == 12, "the size");
    require(row.at("metadata").at("origin") == "test" && row.at("metadata").at("workspace_size") == 12 &&
                row.at("metadata").contains("workspace_hash") && row.at("metadata").contains("workspace_mtime"),
            "the fingerprint: " + row.dump());
    require(readFile(imported(f, "Notes.txt")) == "hello import", "the file is published");
    require(stagingEmpty(f), "no staging file and no journal entry stay");
    require(waitChange(watch, wire::Change::Created, 1), "one created event: " + watch.dump());

    const auto again = okValue(client->call("assets.import", {{"handle", handle}}).wait(), "the repeat");
    require(again.result.at("replayed") == true, "the repeat is a replay");
    require(payloadOf(again) == row, "the repeat returns the first row");
    require(rowCount(f, handle) == "1", "one row");

    const auto unknown = client->call("assets.import", {{"handle", hex32()}}).wait();
    require(!unknown && unknown.error().code == Errc::NotFound, "an unknown handle is not_found");

    // A second file with the same name takes the next free name.
    const Json next = stage(*client, f, "Notes.txt", "second");
    const Json nextRow = payloadOf(okValue(client->call("assets.import", {{"handle", next.at("handle")}}).wait(), "second import"));
    require(nextRow.at("workspace_path") == "Imported/Notes-2.txt", "the next name: " + nextRow.dump());

    // A `source` path: the daemon fills the staging file.
    const fs::path source = f.work / "source.txt";
    writeFile(source, "from a path");
    const auto bySource = okValue(
        client->call("assets.stage", {{"projectId", f.users.at("1").at("projectId")}, {"name", "Path.txt"}, {"contentType", "text/plain"}}).wait(),
        "stage").result;
    (void)okValue(client->call("assets.import", {{"handle", bySource.at("handle")}, {"source", source.string()}}).wait(), "import by source");
    require(readFile(imported(f, "Path.txt")) == "from a path" && fs::exists(source), "the source is copied and stays");
    close(client);
    finish(f);
}

// 4.8: a file that appears at the target name is never replaced.
void importInUse() {
    const Fixture f = makeFixture("gaps-inuse");
    auto client = connect(f.database);
    const Json staged = stage(*client, f, "Taken.txt", "mine");
    fs::create_directories(f.folder() / "Imported");
    writeFile(imported(f, "Taken.txt"), "theirs");
    for (const bool copyPath : {false, true}) {
        (void)okValue(client->call("test.refuseExclusiveRename", {{"refuse", copyPath}}).wait(), "hook");
        const auto refused = client->call("assets.import", {{"handle", staged.at("handle")}}).wait();
        require(!refused && refused.error().code == Errc::Conflict, "in_use: " + (refused ? std::string("ok") : describe(refused.error())));
        require(readFile(imported(f, "Taken.txt")) == "theirs", "the other file is not touched");
        require(rowCount(f, staged.at("handle")) == "0", "no row");
    }
    // The handle stays usable: after the other file leaves, the import goes through.
    fs::remove(imported(f, "Taken.txt"));
    (void)okValue(client->call("assets.import", {{"handle", staged.at("handle")}}).wait(), "import after the name is free");
    require(readFile(imported(f, "Taken.txt")) == "mine", "published by the copy path");
    require(stagingEmpty(f), "the staging folder is empty");
    close(client);
    finish(f);
}

// 4.8 and 4.10: the daemon dies at one point of an import. The client sends the
// import again once. Before the row: recovery removes what the import left and
// the client reports not_applied. After the row: the repeat returns the row.
void importCrash(const std::string& point, bool copyPath) {
    const Fixture f = makeFixture("gaps-crash-" + point + (copyPath ? "-copy" : ""));
    auto client = connect(f.database);
    const Json staged = stage(*client, f, "Crash.txt", "crash bytes");
    const std::string handle = staged.at("handle");
    if (copyPath) (void)okValue(client->call("test.refuseExclusiveRename", {{"refuse", true}}).wait(), "hook");
    (void)okValue(client->call("test.crashImport", {{"point", point}}).wait(), "hook");
    const auto result = client->call("assets.import", {{"handle", handle}}).wait();
    if (point == "afterRow") {
        require(result.has_value(), "the repeat finds the row: " + (result ? std::string() : describe(result.error())));
        require(result.value().result.at("replayed") == true, "the repeat is a replay");
        require(payloadOf(result.value()).at("workspace_path") == "Imported/Crash.txt", "the row of the first import");
        require(readFile(imported(f, "Crash.txt")) == "crash bytes", "the file stays");
        require(rowCount(f, handle) == "1", "one row");
    } else {
        require(!result && result.error().code == Errc::Offline && result.error().subject == "not_applied",
                "not_applied: " + (result ? std::string("ok") : describe(result.error())));
        require(!fs::exists(imported(f, "Crash.txt")), "recovery removed the target");
        require(rowCount(f, handle) == "0", "no row");
    }
    require(stagingEmpty(f), "recovery emptied the staging folder");
    close(client);
    finish(f);
}

// 4.8, copy path: recovery removes a target only when it is still the file the
// import made. A file that changed after the crash stays.
void recoveryKeepsReplacedTarget() {
    const Fixture f = makeFixture("gaps-replaced");
    std::string handle;
    {
        // Raw starts no daemon, and a Client would send the import again.
        auto starter = connect(f.database);
        close(starter);
        Raw raw = Raw::open(f.database);
        const Json staged = raw.call("assets.stage", {{"projectId", f.users.at("1").at("projectId")}, {"name", "Kept.txt"}, {"contentType", "text/plain"}});
        handle = staged.at("handle");
        writeFile(staged.at("path").get<std::string>(), "first bytes");
        (void)raw.call("test.refuseExclusiveRename", {{"refuse", true}});
        (void)raw.call("test.crashImport", {{"point", "afterPublish"}});
        (void)raw.request("assets.import", {{"handle", handle}});
        require(waitFor([&] { return !lockHeld(f.dir); }), "the crashed daemon's lock is free");
    }
    require(readFile(imported(f, "Kept.txt")) == "first bytes", "the copy was whole at the crash");
    writeFile(imported(f, "Kept.txt"), "someone else wrote this file");
    auto client = connect(f.database);
    require(readFile(imported(f, "Kept.txt")) == "someone else wrote this file", "recovery keeps a changed target");
    require(stagingEmpty(f), "recovery removed the entry");
    require(rowCount(f, handle) == "0", "no row");
    close(client);
    finish(f);
}

// 4.8, copy path: the daemon dies after the journal says `copying` and before
// the target exists. A file that another process then puts under the name is
// not empty, and recovery keeps it.
void recoveryKeepsForeignTarget() {
    const Fixture f = makeFixture("gaps-foreign");
    std::string handle;
    {
        auto starter = connect(f.database);
        close(starter);
        Raw raw = Raw::open(f.database);
        const Json staged = raw.call("assets.stage", {{"projectId", f.users.at("1").at("projectId")}, {"name", "Other.txt"}, {"contentType", "text/plain"}});
        handle = staged.at("handle");
        writeFile(staged.at("path").get<std::string>(), "staged bytes");
        (void)raw.call("test.refuseExclusiveRename", {{"refuse", true}});
        (void)raw.call("test.crashImport", {{"point", "beforeCopyTarget"}});
        (void)raw.request("assets.import", {{"handle", handle}});
        require(waitFor([&] { return !lockHeld(f.dir); }), "the crashed daemon's lock is free");
    }
    require(!fs::exists(imported(f, "Other.txt")), "the daemon died before it created the target");
    fs::create_directories(f.folder() / "Imported");
    writeFile(imported(f, "Other.txt"), "a file of another process");
    auto client = connect(f.database);
    require(readFile(imported(f, "Other.txt")) == "a file of another process", "recovery keeps a target it did not create");
    require(stagingEmpty(f), "recovery removed the entry");
    require(rowCount(f, handle) == "0", "no row");
    close(client);
    finish(f);
}

#if !defined(_WIN32)
// A copy whose writer fails is a failed copy. The file size limit of the
// process makes `write` fail past 4096 bytes, as a full disk does.
void copyFailsWhenTheWriteFails() {
    const fs::path dir = freshDir("gaps-copy-fail");
    const std::string content(std::size_t{1} << 20U, 'x');
    writeFile(dir / "from", content);
    writeFile(dir / "to", "");
    struct rlimit before {};
    require(::getrlimit(RLIMIT_FSIZE, &before) == 0, "getrlimit");
    // A write past the limit raises SIGXFSZ, which ends the process unless it is ignored.
    (void)::signal(SIGXFSZ, SIG_IGN);
    struct rlimit small = before;
    small.rlim_cur = 4096;
    require(::setrlimit(RLIMIT_FSIZE, &small) == 0, "setrlimit");
    const bool copied = server::gapfiles::copyBytes(dir / "from", dir / "to");
    require(::setrlimit(RLIMIT_FSIZE, &before) == 0, "setrlimit back");
    (void)::signal(SIGXFSZ, SIG_DFL);
    require(!copied, "a copy whose write failed reports the failure");
    require(fs::file_size(dir / "to") < content.size(), "the limit cut the target short");
    require(server::gapfiles::copyBytes(dir / "from", dir / "to") && readFile(dir / "to") == content, "without the limit the copy is whole");
    fs::remove_all(dir);
}
#endif

// 4.8, sweep: the handles of a closed connection leave.
void sweepOnClose() {
    const Fixture f = makeFixture("gaps-sweep");
    auto keep = connect(f.database);
    auto client = connect(f.database);
    (void)stage(*client, f, "Left.txt", "left");
    require(!stagingEmpty(f), "the staging file exists");
    close(client);
    require(waitFor([&] { return stagingEmpty(f); }), "the sweep removed the handle of the closed connection");
    close(keep);
    finish(f);
}

// G1, assets.discard: the staging file and the journal entry of a handle that
// reached no import leave. A handle whose import committed is a conflict, and
// an unknown handle or one of another user is not_found.
void discard() {
    const Fixture f = makeFixture("gaps-discard");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    require(client->supports("assets.discard.v1"), "assets.discard.v1");
    const Json staged = stage(*client, f, "Dropped.txt", "never imported");
    const std::string handle = staged.at("handle");
    require(fs::exists(staged.at("path").get<std::string>()) && !stagingEmpty(f), "the staging file exists");
    const auto foreign = other->call("assets.discard", {{"handle", handle}}).wait();
    require(!foreign && foreign.error().code == Errc::NotFound, "the handle of another user is not_found");
    require(!stagingEmpty(f), "a refused discard leaves the staging file");

    const auto dropped = okValue(client->call("assets.discard", {{"handle", handle}}).wait(), "assets.discard");
    require(dropped.result == Json::object() && dropped.payload.empty(), "a discard answers {}: " + dropped.result.dump());
    require(stagingEmpty(f), "no staging file and no journal entry stay");
    require(rowCount(f, handle) == "0" && !fs::exists(imported(f, "Dropped.txt")), "no row and no file");
    const auto twice = client->call("assets.discard", {{"handle", handle}}).wait();
    require(!twice && twice.error().code == Errc::NotFound, "a discarded handle is not_found");
    const auto late = client->call("assets.import", {{"handle", handle}}).wait();
    require(!late && late.error().code == Errc::NotFound, "a discarded handle has no import");

    const Json kept = stage(*client, f, "Kept.txt", "imported");
    (void)okValue(client->call("assets.import", {{"handle", kept.at("handle")}}).wait(), "import");
    const auto afterImport = client->call("assets.discard", {{"handle", kept.at("handle")}}).wait();
    require(!afterImport && afterImport.error().code == Errc::Conflict, "an imported handle is a conflict");
    require(readFile(imported(f, "Kept.txt")) == "imported" && rowCount(f, kept.at("handle")) == "1", "the import stays");
    const auto unknown = client->call("assets.discard", {{"handle", hex32()}}).wait();
    require(!unknown && unknown.error().code == Errc::NotFound, "an unknown handle is not_found");
    const auto empty = client->call("assets.discard", Json::object()).wait();
    require(!empty && empty.error().code == Errc::Invalid, "a discard without a handle is refused");
    close(other);
    close(client);
    finish(f);
}

// G5, assets.localPath: the absolute path of the file of an owned asset. A
// project asset's file is a regular file inside its project folder. An old
// server asset with no workspace path is stored by id under <data folder>/assets.
void localPath() {
    const Fixture f = makeFixture("gaps-local-path");
    const std::string pixel = f.users.at("1").at("assetId");
    const std::string legacy = f.users.at("2").at("assetId");
    // User 2's asset is an old server asset: no workspace path.
    sql(f.database, "UPDATE nodetool_assets SET workspace_path = NULL WHERE id = '" + legacy + "'");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    require(client->supports("assets.localPath.v1"), "assets.localPath.v1");
    const auto pathOf = [](Client& c, const std::string& id) { return c.call("assets.localPath", {{"id", id}}).wait(); };
    const auto notFound = [](const Result<Reply>& reply) { return !reply && reply.error().code == Errc::NotFound; };

    require(notFound(pathOf(*client, pixel)), "a row whose file is missing is not_found");
    writeFile(f.folder() / "pixel.png", "png");
    const auto found = okValue(pathOf(*client, pixel), "assets.localPath");
    require(found.result.at("path") == fs::canonical(f.folder() / "pixel.png").string(), "the path of the file: " + found.result.dump());
    require(notFound(pathOf(*other, pixel)), "the asset of another user is not_found");
    require(notFound(pathOf(*client, hex32())), "an unknown asset is not_found");
    const auto empty = client->call("assets.localPath", Json::object()).wait();
    require(!empty && empty.error().code == Errc::Invalid, "a call without an id is refused");

    // An imported file.
    const Json staged = stage(*client, f, "Clip.txt", "clip");
    (void)okValue(client->call("assets.import", {{"handle", staged.at("handle")}}).wait(), "import");
    require(okValue(pathOf(*client, staged.at("handle")), "imported").result.at("path") == fs::canonical(imported(f, "Clip.txt")).string(),
            "the path of an imported file");

#if !defined(_WIN32)
    // A link is another file, also one that points into the folder.
    const fs::path outside = f.work / "outside.png";
    writeFile(outside, "outside");
    fs::remove(f.folder() / "pixel.png");
    fs::create_symlink(outside, f.folder() / "pixel.png");
    require(notFound(pathOf(*client, pixel)), "a link to a file outside the folder is not_found");
#endif

    // The old server layout: the owner key first, then the flat key.
    const fs::path assets = f.dir / "assets";
    fs::create_directories(assets / "2");
    require(notFound(pathOf(*other, legacy)), "an old asset with no stored file is not_found");
    writeFile(assets / (legacy + ".png"), "flat");
    require(okValue(pathOf(*other, legacy), "flat key").result.at("path") == fs::canonical(assets / (legacy + ".png")).string(), "the flat key");
    writeFile(assets / "2" / (legacy + ".png"), "owner");
    require(okValue(pathOf(*other, legacy), "owner key").result.at("path") == fs::canonical(assets / "2" / (legacy + ".png")).string(),
            "the owner key comes first");

    // A content type that got its extension later was stored as `.bin` before,
    // as video/webm was. The name with the extension comes first.
    sql(f.database, "UPDATE nodetool_assets SET content_type = 'video/webm' WHERE id = '" + legacy + "'");
    fs::remove(assets / (legacy + ".png"));
    fs::remove(assets / "2" / (legacy + ".png"));
    require(notFound(pathOf(*other, legacy)), "an old webm with no stored file is not_found");
    writeFile(assets / (legacy + ".bin"), "bin");
    require(okValue(pathOf(*other, legacy), "bin name").result.at("path") == fs::canonical(assets / (legacy + ".bin")).string(),
            "the .bin name of an old file");
    writeFile(assets / (legacy + ".webm"), "webm");
    require(okValue(pathOf(*other, legacy), "webm name").result.at("path") == fs::canonical(assets / (legacy + ".webm")).string(),
            "the name with the extension comes before .bin");
    close(other);
    close(client);
    finish(f);
}

// 4.10: a write of the Write class that the daemon did not answer ends with outcome_unknown.
void outcomeUnknown() {
    const Fixture f = makeFixture("gaps-unknown");
    const std::string id = f.users.at("1").at("assetId");
    for (const std::string method : {"assets.updateMetadata", "assets.replaceBytes"}) {
        auto client = connect(f.database);
        const Json before = assetRow(*client, id).at("metadata");
        (void)okValue(client->call("test.crashAtGap", {{"method", method}}).wait(), "hook");
        const auto result = method == "assets.updateMetadata"
                                ? updateMetadata(*client, id, before, {{"note", "lost"}})
                                : client->call(method, {{"id", id}, {"handle", hex32()}}).wait();
        require(!result && result.error().code == Errc::Offline && result.error().subject == "outcome_unknown",
                method + " ends with outcome_unknown: " + (result ? std::string("ok") : describe(result.error())));
        // The caller reads the row to learn the outcome (row S5): here the write did not land.
        require(assetRow(*client, id).at("metadata") == before, "the row is unchanged");
        close(client);
        stopDaemon(f.database);
    }
    finish(f);
}

void replaceBytes() {
    const Fixture f = makeFixture("gaps-replace");
    auto client = connect(f.database);
    const Json staged = stage(*client, f, "Doc.txt", "old bytes");
    const std::string id = staged.at("handle");
    const Json row = payloadOf(okValue(client->call("assets.import", {{"handle", id}}).wait(), "import"));
    const Json next = stage(*client, f, "Doc.txt", "the new bytes");
    const Json replaced = payloadOf(okValue(client->call("assets.replaceBytes", {{"id", id}, {"handle", next.at("handle")}}).wait(), "replaceBytes"));
    require(readFile(imported(f, "Doc.txt")) == "the new bytes", "the bytes are replaced");
    require(replaced.at("size") == 13 && replaced.at("workspace_path") == row.at("workspace_path"), "the row: " + replaced.dump());
    require(replaced.at("metadata").at("workspace_hash") != row.at("metadata").at("workspace_hash"), "a new fingerprint");
    require(stagingEmpty(f), "the staging folder is empty");
    close(client);
    finish(f);
}

// 7.1: documents.rename gives one `updated` event, and create and remove their own.
void lifecycle() {
    const Fixture f = makeFixture("gaps-lifecycle");
    auto client = connect(f.database);
    const std::string id = f.timeline();
    Watch watch;
    watch.attach(*client, "timeline", id);
    const auto renamed = okValue(client->call("documents.rename", {{"kind", "timeline"}, {"id", id}, {"name", "Renamed"}}).wait(), "documents.rename");
    require(waitChange(watch, wire::Change::Updated, 1), "an event");
    (void)watch.settle();
    require(watch.count(wire::Change::Updated) == 1 && watch.count(wire::Change::Created) == 0 && watch.count(wire::Change::Deleted) == 0,
            "one updated event: " + watch.dump());
    const Reply loaded = load(*client, id);
    require(payloadOf(loaded).at("name") == "Renamed", "the name");
    require(renamed.result.at("revision") == loaded.result.at("revision"), "the revision of the rename");
    require(fs::exists(f.folder() / "Timelines" / "Renamed.timeline.json") || fs::exists(timelineFile(f)), "the project file exists");
    const auto missing = client->call("documents.rename", {{"kind", "timeline"}, {"id", hex32()}, {"name", "x"}}).wait();
    require(!missing && missing.error().code == Errc::NotFound, "an unknown document is not_found");

    const std::string newId = hex32();
    Watch created;
    created.attach(*client, "timeline", newId);
    const Json body = {{"id", newId}, {"name", "Made here"}};
    const auto made = okValue(
        client->call("documents.create", {{"kind", "timeline"}, {"projectId", f.users.at("1").at("projectId")}}, bytes(body.dump())).wait(),
        "documents.create");
    require(made.result.at("id") == newId, "the id");
    require(payloadOf(made).at("name") == "Made here", "the payload is the document");
    require(waitChange(created, wire::Change::Created, 1), "a created event: " + created.dump());
    require(payloadOf(load(*client, newId)).at("name") == "Made here", "the document loads");
    (void)okValue(client->call("documents.remove", {{"kind", "timeline"}, {"id", newId}}).wait(), "documents.remove");
    require(waitChange(created, wire::Change::Deleted, 1), "a deleted event: " + created.dump());
    const auto gone = client->call("documents.load", {{"kind", "timeline"}, {"id", newId}}).wait();
    require(!gone && gone.error().code == Errc::NotFound, "the removed document is gone");
    close(client);
    finish(f);
}

// 7.6: projects.create makes the folder, and projects.assignDocument files an entity.
void projects() {
    const Fixture f = makeFixture("gaps-projects");
    auto client = connect(f.database);
    const fs::path location = f.work / "made";
    fs::create_directories(location);
    const auto made = okValue(client->call("projects.create", {{"name", "Made: here"}, {"location", location.string()}}).wait(), "projects.create");
    const Json project = payloadOf(made);
    const std::string projectId = project.at("id");
    const std::string folder = sqlText(f.database, "SELECT w.path FROM nodetool_workspaces w JOIN projects p ON p.workspace_id = w.id WHERE p.id = '" + projectId + "'");
    require(!folder.empty() && fs::path(folder).parent_path() == location, "the folder is under the location: " + folder);
    const Json marker = Json::parse(readFile(fs::path(folder) / ".nodetool" / "project.json"));
    require(marker.at("format") == "nodetool.project" && marker.at("id") == projectId, "project.json: " + marker.dump());
    require(fs::exists(fs::path(folder) / ".nodetool" / "created.json"), "created.json");

    // An entity: an asset with the marker and no project file.
    const std::string entity = hex32();
    sql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, metadata, created_at, updated_at, favorite) VALUES ('" +
                        entity + "', '1', 'default', 'hero.png', 'image/png', '{\"nodetool_entity\":{\"kind\":\"character\",\"name\":\"Hero\"}}', "
                        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)");
    Watch watch;
    watch.attach(*client, "asset", entity);
    // The event of a loose row names the Personal project of its owner, the id a scope names (5.4).
    const Json marked = assetRow(*client, entity).at("metadata");
    Json noted = marked;
    noted["note"] = "loose";
    (void)okValue(updateMetadata(*client, entity, marked, noted), "updateMetadata on a loose entity");
    require(waitChange(watch, wire::Change::Updated, 1), "an event for the loose entity: " + watch.dump());
    // A watcher also gets `resync` marks, so the event is the last one.
    require(watch.events->back().projectId == std::optional<std::string>("personal:1"), "the event names personal:<owner>: " + watch.dump());
    // A workflow that names the entity is a dependent: in_use with data.referencedBy (4.5).
    const std::string workflow = hex32();
    sql(f.database, "INSERT INTO nodetool_workflows (id, user_id, graph, created_at, updated_at) VALUES ('" + workflow +
                        "', '1', '{\"nodes\":[{\"ref\":\"" + entity + "\"}],\"edges\":[]}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    {
        Raw raw = Raw::open(f.database);
        const auto inUse = raw.response(raw.request("projects.assignDocument", {{"projectId", projectId}, {"type", "entity"}, {"ref", entity}}));
        require(refusedWith(inUse, wire::ErrorCode::InUse), "a referenced entity answers in_use");
        const Json data = inUse.error.has_value() ? inUse.error->data : Json();
        require(data.is_object() && data.value("referencedBy", Json()) == Json::array({{{"kind", "workflow"}, {"id", workflow}}}),
                "data.referencedBy names the workflow: " + data.dump());
    }
    require(sqlText(f.database, "SELECT project_id FROM nodetool_assets WHERE id = '" + entity + "'") == "default", "the referenced entity did not move");
    sql(f.database, "DELETE FROM nodetool_workflows WHERE id = '" + workflow + "'");
    (void)okValue(client->call("projects.assignDocument", {{"projectId", projectId}, {"type", "entity"}, {"ref", entity}}).wait(), "assignDocument");
    require(sqlText(f.database, "SELECT project_id FROM nodetool_assets WHERE id = '" + entity + "'") == projectId, "the entity moved");
    require(sqlText(f.database, "SELECT count(*) FROM access_epochs WHERE id = 'entity:" + entity + "'") == "1", "the access epoch moved");
    require(waitChange(watch, wire::Change::Updated, 2), "an event for the entity: " + watch.dump());
    require(watch.events->back().projectId == std::optional<std::string>(projectId), "the event names the new project: " + watch.dump());
    const auto plain = client->call("projects.assignDocument", {{"projectId", projectId}, {"type", "entity"}, {"ref", f.users.at("1").at("assetId")}}).wait();
    require(!plain && plain.error().code == Errc::NotFound, "an asset without the marker is not an entity");
    const auto other = client->call("projects.assignDocument", {{"projectId", f.users.at("2").at("projectId")}, {"type", "entity"}, {"ref", entity}}).wait();
    require(!other && other.error().code == Errc::NotFound, "a project of another user is not_found");
    close(client);
    finish(f);
}

// Row S5: the daemon and the real Node server run the same operations on two
// copies of one folder. The rows and the imported file must be equal.
void nodeOracle() {
    const Fixture f = makeFixture("gaps-oracle");
    const std::string asset = f.users.at("1").at("assetId");
    const std::string project = f.users.at("1").at("projectId");
    const std::string entity = hex32();
    sql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, name, content_type, metadata, created_at, updated_at, favorite) VALUES ('" +
                        entity + "', '1', 'default', 'hero.png', 'image/png', '{\"nodetool_entity\":{\"kind\":\"character\",\"name\":\"Hero\"}}', "
                        "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)");
    // The copy for the server: the data folder and the project folders, with the folder rows pointed at the copy.
    const fs::path copy = freshDir("gaps-oracle-node");
    const fs::path copyWork = freshDir("gaps-oracle-node-work");
    fs::copy(f.dir, copy, fs::copy_options::recursive);
    fs::copy(f.work, copyWork, fs::copy_options::recursive);
    const fs::path copyDb = copy / f.database.filename();
    sql(copyDb, "UPDATE nodetool_workspaces SET path = replace(path, '" + f.work.string() + "', '" + copyWork.string() + "')");

    const Json metadata = {{"note", "x"}, {"count", 2}};
    const Json importMetadata = {{"origin", "test"}};
    const std::string content = "hello import";
    // The daemon.
    auto client = connect(f.database);
    Json mine = Json::array();
    const auto record = [&mine](const Result<Reply>& reply) { mine.push_back(reply.has_value()); };
    record(updateMetadata(*client, asset, nullptr, metadata));
    record(updateMetadata(*client, asset, nullptr, {{"note", "stale"}}));
    record(client->call("projects.assignDocument", {{"projectId", project}, {"type", "entity"}, {"ref", entity}}).wait());
    const Json staged = stage(*client, f, "Notes.txt", content);
    record(client->call("assets.import", {{"handle", staged.at("handle")}, {"metadata", importMetadata}}).wait());
    close(client);
    stopDaemon(f.database);

    // The server.
    const Json ops = Json::array({{{"op", "updateMetadata"}, {"id", asset}, {"expectedMetadata", nullptr}, {"metadata", metadata}},
                                  {{"op", "updateMetadata"}, {"id", asset}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "stale"}}}},
                                  {{"op", "assignEntity"}, {"projectId", project}, {"ref", entity}},
                                  {{"op", "import"}, {"projectId", project}, {"name", "Notes.txt"}, {"contentType", "text/plain"},
                                   {"content", content}, {"metadata", importMetadata}}});
    writeFile(copy / "ops.json", ops.dump());
    const fs::path out = copy / "oracle.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_GAPS_ORACLE_SCRIPT, NODETOOL_DAEMON_REPO_ROOT, copyDb.string(),
                               (copy / "ops.json").string()}, out);
    require(rc == 0, "the oracle script failed with " + std::to_string(rc));
    Json theirs = Json::array();
    for (const auto& item : Json::parse(readFile(out))) theirs.push_back(item.at("ok"));
    require(mine == theirs, "the outcome of each operation: daemon " + mine.dump() + ", server " + theirs.dump());
    require(mine == Json::array({true, false, true, true}), "the expected outcomes: " + mine.dump());

    const auto same = [&](const std::string& what, const std::string& query) {
        const std::string a = sqlText(f.database, query);
        const std::string b = sqlText(copyDb, query);
        require(a == b && !a.empty(), what + ": daemon " + a + ", server " + b);
    };
    const std::string columns = "name || '|' || content_type || '|' || coalesce(workspace_path, '') || '|' || coalesce(size, '') || '|' || "
                                "coalesce(parent_id, '') || '|' || project_id || '|' || coalesce(content_hash, '') || '|' || favorite || '|' || "
                                "coalesce(json_remove(metadata, '$.workspace_mtime'), '')";
    same("the row after assets.updateMetadata", "SELECT " + columns + " FROM nodetool_assets WHERE id = '" + asset + "'");
    same("the entity after projects.assignDocument", "SELECT " + columns + " FROM nodetool_assets WHERE id = '" + entity + "'");
    same("the access epoch", "SELECT kind || '|' || object_id || '|' || epoch FROM access_epochs WHERE id = 'entity:" + entity + "'");
    same("the imported row", "SELECT " + columns + " FROM nodetool_assets WHERE name = 'Notes.txt' AND user_id = '1'");
    same("the mtime key", "SELECT json_type(metadata, '$.workspace_mtime') FROM nodetool_assets WHERE name = 'Notes.txt' AND user_id = '1'");
    same("the asset count", "SELECT count(*) FROM nodetool_assets");
    require(readFile(imported(f, "Notes.txt")) == readFile(copyWork / "project-1" / "Imported" / "Notes.txt"), "the imported file");
    std::error_code ec;
    fs::remove_all(copy, ec);
    fs::remove_all(copyWork, ec);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv,
                    {{"capabilities", capabilities},
                     {"metadataRace", metadataRace},
                     {"importHappyPath", importHappyPath},
                     {"importInUse", importInUse},
                     {"importCrashBeforePublish", [] { importCrash("beforePublish", false); }},
                     {"importCrashAfterPublish", [] { importCrash("afterPublish", false); }},
                     {"importCrashAfterRow", [] { importCrash("afterRow", false); }},
                     {"importCrashAfterCopy", [] { importCrash("afterPublish", true); }},
                     {"importCrashBeforeCopyTarget", [] { importCrash("beforeCopyTarget", true); }},
                     {"importCrashAfterCopyTarget", [] { importCrash("afterCopyTarget", true); }},
                     {"recoveryKeepsReplacedTarget", recoveryKeepsReplacedTarget},
                     {"recoveryKeepsForeignTarget", recoveryKeepsForeignTarget},
#if !defined(_WIN32)
                     {"copyFailsWhenTheWriteFails", copyFailsWhenTheWriteFails},
#endif
                     {"sweepOnClose", sweepOnClose},
                     {"discard", discard},
                     {"localPath", localPath},
                     {"outcomeUnknown", outcomeUnknown},
                     {"replaceBytes", replaceBytes},
                     {"lifecycle", lifecycle},
                     {"projects", projects},
                     {"nodeOracle", nodeOracle}});
} catch (...) {
    return EXIT_FAILURE;
}
