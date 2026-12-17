// S5 of daemon.md: the gap operations. documents.lifecycle.v1, assets.write.v1
// and projects.write.v1 against the real nodetool-daemon: the metadata
// compare-and-set, the import handoff of 4.8 with its crash points and its copy
// path, the reconnect classes of 4.10 and the one event of documents.rename.
#include "daemon_test.h"

#include "gap_files.h"
#include "gap_store.h"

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
    require(client->supports("assets.discard.v1"), "assets.discard.v1");
    require(client->supports("assets.localPath.v1"), "assets.localPath.v1");
    require(client->supports("assets.manage.v1"), "assets.manage.v1");
    require(client->supports("projects.create.v1"), "projects.create.v1");
    require(!client->supports("projects.write.v1"), "legacy projects.write.v1 removed in v2");
    require(!client->supports("documents.lifecycle.v1"), "legacy documents.lifecycle.v1 removed in v2");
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
    // F3: a 12-character short ID prefix resolves and actually updates the full asset row.
    const std::string shortId = id.substr(0, 12);
    const Json curMeta = assetRow(*a, id).at("metadata");
    const auto shortUpdated = okValue(updateMetadata(*a, shortId, curMeta, {{"note", "via-short-id"}}), "updateMetadata via 12-char prefix");
    const Json shortRow = payloadOf(shortUpdated);
    require(shortRow.at("id") == id, "short-id updateMetadata returns full id: " + shortRow.dump());
    require(shortRow.at("metadata").at("note") == "via-short-id", "short-id updateMetadata payload reflects update");
    require(assetRow(*b, id).at("metadata").at("note") == "via-short-id", "short-id updateMetadata persisted to sqlite");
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

// F11: startup recovery never deletes files outside the project folder, even
// if a staging journal names an absolute path, a traversal path, or a symlink.
void recoveryRefusesEscapingTarget() {
    const Fixture f = makeFixture("gaps-recovery-escape");
    const fs::path outsideAbs = f.dir / "outside-abs.txt";
    const fs::path outsideRel = f.dir / "outside-rel.txt";
    const fs::path outsideSym = f.dir / "outside-sym.txt";
    writeFile(outsideAbs, "");
    writeFile(outsideRel, "");
    writeFile(outsideSym, "");
    const fs::path staging = f.folder() / ".nodetool" / "staging";
    fs::create_directories(staging);
    fs::create_directories(f.folder() / "Imported");
    const fs::path linkPath = f.folder() / "Imported" / "escape-link.txt";
#if !defined(_WIN32)
    fs::create_symlink(outsideSym, linkPath);
#endif
    const auto writeJournal = [&](const std::string& id, const std::string& target) {
        const Json entry = {{"handle", id}, {"assetId", id}, {"state", "copying"}, {"target", target}};
        writeFile(staging / (id + ".json"), entry.dump());
    };
    writeJournal(hex32(), outsideAbs.string());
    writeJournal(hex32(), "../" + outsideRel.filename().string());
#if !defined(_WIN32)
    writeJournal(hex32(), "Imported/escape-link.txt");
#endif
    auto client = connect(f.database);
    require(fs::exists(outsideAbs), "recovery kept absolute outside file");
    require(fs::exists(outsideRel), "recovery kept relative traversal outside file");
    require(fs::exists(outsideSym), "recovery kept symlinked outside file");
    require(stagingEmpty(f), "recovery cleaned up the staging journals");
    close(client);
    finish(f);
}

// F11: assets.replaceBytes refuses workspace_path values that escape the project folder.
void replaceBytesRefusesEscapingTarget() {
    const Fixture f = makeFixture("gaps-replace-escape");
    auto client = connect(f.database);
    const Json staged = stage(*client, f, "Safe.txt", "initial");
    const std::string id = staged.at("handle");
    (void)okValue(client->call("assets.import", {{"handle", id}}).wait(), "import");
    const fs::path outside = f.dir / "outside-victim.txt";
    writeFile(outside, "untouched");

    sql(f.database, "UPDATE nodetool_assets SET workspace_path = '../outside-victim.txt' WHERE id = '" + id + "'");
    const Json nextRel = stage(*client, f, "Safe.txt", "overwrite");
    const auto relRes = client->call("assets.replaceBytes", {{"id", id}, {"handle", nextRel.at("handle")}}).wait();
    require(!relRes && relRes.error().code == Errc::Invalid, "traversal workspace_path rejected");
    require(readFile(outside) == "untouched", "outside file untouched after traversal attempt");

#if !defined(_WIN32)
    const fs::path sym = f.folder() / "Imported" / "sym-victim.txt";
    fs::create_symlink(outside, sym);
    sql(f.database, "UPDATE nodetool_assets SET workspace_path = 'Imported/sym-victim.txt' WHERE id = '" + id + "'");
    const Json nextSym = stage(*client, f, "Safe.txt", "overwrite-sym");
    const auto symRes = client->call("assets.replaceBytes", {{"id", id}, {"handle", nextSym.at("handle")}}).wait();
    require(!symRes && symRes.error().code == Errc::Invalid, "symlink workspace_path rejected");
    require(readFile(outside) == "untouched", "outside file untouched after symlink attempt");
#endif
    close(client);
    finish(f);
}

// F42 & F43: assets.rescan skips unchanged files via workspace_mtime, and
// rows.list content_type LIKE escapes '_' and '%' with ESCAPE '\'.
void rescanAndLikeEscape() {
    const Fixture f = makeFixture("gaps-rescan-like");
    auto client = connect(f.database);
    const std::string project = f.users.at("1").at("projectId");
    const Json staged = stage(*client, f, "Stable.txt", "stable-content");
    const std::string id = staged.at("handle");
    (void)okValue(client->call("assets.import", {{"handle", id}}).wait(), "import");

    const Json scan1 = okValue(client->call("assets.rescan", {{"projectId", project}}).wait(), "rescan 1").result;
    require(scan1.at("total").get<int>() >= 1 && scan1.at("updated").get<int>() == 0,
            "unchanged file is not re-written on rescan: " + scan1.dump());

    writeFile(imported(f, "Stable.txt"), "modified-content-longer");
    const Json scan2 = okValue(client->call("assets.rescan", {{"projectId", project}}).wait(), "rescan 2").result;
    require(scan2.at("updated").get<int>() == 1, "modified file is updated on rescan: " + scan2.dump());

    const Json scan3 = okValue(client->call("assets.rescan", {{"projectId", project}}).wait(), "rescan 3").result;
    require(scan3.at("updated").get<int>() == 0, "rescan after update skips unchanged file: " + scan3.dump());

    // F43: '_' in content_type filter must match literal '_', not any single character.
    const Reply wildcard = okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"content_type", "text/p_ain"}}}}).wait(),
        "list with underscore");
    require(payloadOf(wildcard).at("assets").empty(), "escaped underscore does not match text/plain");
    const Reply literal = okValue(
        client->call("rows.list", {{"kind", "asset"}, {"query", {{"project_id", project}, {"content_type", "text/plain"}}}}).wait(),
        "list literal");
    require(!payloadOf(literal).at("assets").empty(), "literal content_type matches text/plain");

    close(client);
    finish(f);
}

// 7.6: projects.create makes the folder and workspace manifest, and loose entities update metadata.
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

    // T13-7: projects.disposeFolder trashes created folders, keeps adopted folders (removing only .nodetool),
    // refuses Personal and missing/foreign projects, and resolves 12-char short IDs.
    {
        // (1) Created folder via projects.create (also works after tombstoning deleted_at).
        sql(f.database, "UPDATE projects SET deleted_at = '2026-01-02T00:00:00.000Z' WHERE id = '" + projectId + "'");
        const Reply disposedCreated = okValue(
            client->call("projects.disposeFolder", {{"id", projectId.substr(0, 12)}}).wait(),
            "projects.disposeFolder on created project (12-char prefix)");
        const Json fInfo = disposedCreated.result.at("folder");
        const std::string action = fInfo.at("action").get<std::string>();
        require(action == "trashed" || action == "moved_aside",
                "created project folder trashed or moved_aside, got: " + fInfo.dump());
        require(!fs::exists(folder), "original created project folder moved away");
        // T13P2-7: tombstoned project's nodetool_workspaces row is deleted and workspace_id cleared after disposal.
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE project_id = '" + projectId + "'") == "0",
                "T13P2-7: tombstoned project workspace row cleaned up by projects.disposeFolder");
        require(sqlText(f.database, "SELECT COALESCE(workspace_id, '') FROM projects WHERE id = '" + projectId + "'").empty(),
                "T13P2-7: tombstoned project workspace_id cleared");
        // Idempotent retry returns action: "none".
        const Reply retryDisposed = okValue(
            client->call("projects.disposeFolder", {{"id", projectId}}).wait(),
            "projects.disposeFolder idempotent retry");
        require(retryDisposed.result.at("folder").at("action") == "none",
                "T13P2-7: retry returns action none: " + retryDisposed.result.dump());
        if (fInfo.contains("path") && fInfo.at("path").is_string()) {
            const fs::path movedPath = wire::pathFromUtf8(fInfo.at("path").get<std::string>());
            std::error_code ec;
            fs::remove_all(movedPath, ec);
        }

        // (2) Adopted folder: keeps user files, removes only .nodetool.
        const fs::path adoptedDir = f.work / "adopted-project";
        fs::create_directories(adoptedDir / ".nodetool" / "nested");
        writeFile(adoptedDir / "keep.txt", "user-data");
        writeFile(adoptedDir / ".nodetool" / "project.json", R"({"format":"nodetool.project"})");
        writeFile(adoptedDir / ".nodetool" / "nested" / "state.txt", "nested");
        const std::string adoptedProj = hex32();
        const std::string adoptedWs = hex32();
        sql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                        "VALUES ('" + adoptedWs + "', '1', 'Adopted', '" + adoptedDir.string() +
                        "', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '" + adoptedProj + "', 'adopted')");
        sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, created_at, updated_at) "
                        "VALUES ('" + adoptedProj + "', '1', 'Adopted', '', '" + adoptedWs +
                        "', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        const Reply disposedAdopted = okValue(
            client->call("projects.disposeFolder", {{"id", adoptedProj}}).wait(),
            "projects.disposeFolder on adopted project");
        require(disposedAdopted.result.at("folder").at("action") == "kept",
                "adopted folder kept: " + disposedAdopted.result.dump());
        require(readFile(adoptedDir / "keep.txt") == "user-data", "adopted user file preserved");
        require(!fs::exists(adoptedDir / ".nodetool"), "adopted .nodetool removed");

#if !defined(_WIN32)
        // (2b) T13P2-6: symlinked ancestor component MUST NOT redirect .nodetool deletion.
        const fs::path realOutside = f.work / "outside-target";
        fs::create_directories(realOutside / "inner" / ".nodetool");
        writeFile(realOutside / "inner" / ".nodetool" / "sentinel.txt", "must-stay");
        const fs::path symParent = f.work / "sym-parent";
        fs::create_directory_symlink(realOutside, symParent);
        const fs::path viaSym = symParent / "inner";
        const std::string symProj = hex32();
        const std::string symWs = hex32();
        sql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                        "VALUES ('" + symWs + "', '1', 'SymParent', '" + viaSym.string() +
                        "', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '" + symProj + "', 'adopted')");
        sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, deleted_at, created_at, updated_at) "
                        "VALUES ('" + symProj + "', '1', 'SymParent', '', '" + symWs +
                        "', '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        const Reply disposedSym = okValue(
            client->call("projects.disposeFolder", {{"id", symProj}}).wait(),
            "projects.disposeFolder with symlinked ancestor");
        require(disposedSym.result.at("folder").at("action") == "kept",
                "T13P2-6: symlinked ancestor kept: " + disposedSym.result.dump());
        require(readFile(realOutside / "inner" / ".nodetool" / "sentinel.txt") == "must-stay",
                "T13P2-6: symlinked ancestor did NOT redirect .nodetool deletion");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE project_id = '" + symProj + "'") == "0",
                "T13P2-7: tombstoned workspace row still cleaned up");

        // (2c) T13P2-6: `symlink/..` traversal path MUST NOT be collapsed by lexically_normal() before O_NOFOLLOW.
        const fs::path dotDotViaSym = symParent / ".." / "outside-target" / "inner";
        const std::string dotDotProj = hex32();
        const std::string dotDotWs = hex32();
        sql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                        "VALUES ('" + dotDotWs + "', '1', 'DotDotSym', '" + dotDotViaSym.string() +
                        "', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '" + dotDotProj + "', 'adopted')");
        sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, deleted_at, created_at, updated_at) "
                        "VALUES ('" + dotDotProj + "', '1', 'DotDotSym', '', '" + dotDotWs +
                        "', '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        const Reply disposedDotDot = okValue(
            client->call("projects.disposeFolder", {{"id", dotDotProj}}).wait(),
            "projects.disposeFolder with symlink/.. path");
        require(disposedDotDot.result.at("folder").at("action") == "kept",
                "T13P2-6: symlink/.. path kept: " + disposedDotDot.result.dump());
        require(readFile(realOutside / "inner" / ".nodetool" / "sentinel.txt") == "must-stay",
                "T13P2-6: symlink/.. did NOT redirect .nodetool deletion");

        // (2d) T13P2-7: when .nodetool removal fails (e.g. symlinked .nodetool), nodetool_workspaces row
        // and projects.workspace_id MUST be retained so a retry can still dispose once fixed.
        const fs::path retryDir = f.work / "adopted-retry-fail";
        const fs::path fakeMetaTarget = f.work / "fake-meta-target";
        fs::create_directories(retryDir);
        fs::create_directories(fakeMetaTarget);
        writeFile(fakeMetaTarget / "keep-meta.txt", "safe");
        fs::create_directory_symlink(fakeMetaTarget, retryDir / ".nodetool");
        const std::string retryProj = hex32();
        const std::string retryWs = hex32();
        sql(f.database, "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                        "VALUES ('" + retryWs + "', '1', 'RetryAdopted', '" + retryDir.string() +
                        "', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '" + retryProj + "', 'adopted')");
        sql(f.database, "INSERT INTO projects (id, user_id, name, kind, workspace_id, deleted_at, created_at, updated_at) "
                        "VALUES ('" + retryProj + "', '1', 'RetryAdopted', '', '" + retryWs +
                        "', '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        const Reply failedMetaDispose = okValue(
            client->call("projects.disposeFolder", {{"id", retryProj}}).wait(),
            "projects.disposeFolder when .nodetool removal fails");
        require(failedMetaDispose.result.at("folder").at("action") == "kept",
                "T13P2-7: failed .nodetool cleanup returns kept");
        require(readFile(fakeMetaTarget / "keep-meta.txt") == "safe",
                "T13P2-6: symlinked .nodetool target untouched");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE project_id = '" + retryProj + "'") == "1",
                "T13P2-7: nodetool_workspaces retained on failed .nodetool removal for retry");
        require(sqlText(f.database, "SELECT workspace_id FROM projects WHERE id = '" + retryProj + "'") == retryWs,
                "T13P2-7: projects.workspace_id retained on failed .nodetool removal for retry");
        // Replace symlink with real .nodetool and retry -> now succeeds and cleans DB row!
        fs::remove(retryDir / ".nodetool");
        fs::create_directories(retryDir / ".nodetool");
        writeFile(retryDir / ".nodetool" / "real.txt", "cleanme");
        const Reply retriedMetaDispose = okValue(
            client->call("projects.disposeFolder", {{"id", retryProj}}).wait(),
            "projects.disposeFolder retry after fixing .nodetool");
        require(retriedMetaDispose.result.at("folder").at("action") == "kept",
                "T13P2-7: retried adopted dispose returns kept");
        require(!fs::exists(retryDir / ".nodetool"), "T13P2-7: real .nodetool removed on retry");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_workspaces WHERE project_id = '" + retryProj + "'") == "0",
                "T13P2-7: nodetool_workspaces deleted once disposal succeeds");
        require(sqlText(f.database, "SELECT COALESCE(workspace_id, '') FROM projects WHERE id = '" + retryProj + "'").empty(),
                "T13P2-7: projects.workspace_id cleared once disposal succeeds");
#endif

        // (3) Personal project (both alias and kind='personal' row) refused with Invalid; unknown/foreign refused with NotFound.
        (void)okValue(client->call("rows.list", {{"kind", "project"}}).wait(), "ensure Personal project exists");
        const std::string personalRowId =
            sqlText(f.database, "SELECT id FROM projects WHERE user_id = '1' AND kind = 'personal' LIMIT 1");
        require(!personalRowId.empty(), "Personal project row exists");
        const auto persAliasRes = client->call("projects.disposeFolder", {{"id", "personal:1"}}).wait();
        require(!persAliasRes && persAliasRes.error().code == Errc::Invalid, "Personal alias refused with Invalid");
        const auto persRes = client->call("projects.disposeFolder", {{"id", personalRowId}}).wait();
        require(!persRes && persRes.error().code == Errc::Invalid, "Personal project row refused with Invalid");
        const auto missRes = client->call("projects.disposeFolder", {{"id", hex32()}}).wait();
        require(!missRes && missRes.error().code == Errc::NotFound, "missing project refused with NotFound");
        const std::string foreignId = f.users.at("2").at("projectId");
        const auto foreignRes = client->call("projects.disposeFolder", {{"id", foreignId}}).wait();
        require(!foreignRes && foreignRes.error().code == Errc::NotFound, "other owner project refused with NotFound");
    }

    close(client);
    finish(f);
}

// Row S5: the daemon and the real Node server run the same asset operations on two
// copies of one folder. The rows and the imported file must be equal.
void nodeOracle() {
    const Fixture f = makeFixture("gaps-oracle");
    const std::string asset = f.users.at("1").at("assetId");
    const std::string project = f.users.at("1").at("projectId");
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
    const Json staged = stage(*client, f, "Notes.txt", content);
    record(client->call("assets.import", {{"handle", staged.at("handle")}, {"metadata", importMetadata}}).wait());
    close(client);
    stopDaemon(f.database);

    // The server.
    const Json ops = Json::array({{{"op", "updateMetadata"}, {"id", asset}, {"expectedMetadata", nullptr}, {"metadata", metadata}},
                                  {{"op", "updateMetadata"}, {"id", asset}, {"expectedMetadata", nullptr}, {"metadata", {{"note", "stale"}}}},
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
    require(mine == Json::array({true, false, true}), "the expected outcomes: " + mine.dump());

    const auto same = [&](const std::string& what, const std::string& query) {
        const std::string a = sqlText(f.database, query);
        const std::string b = sqlText(copyDb, query);
        require(a == b && !a.empty(), what + ": daemon " + a + ", server " + b);
    };
    const std::string columns = "name || '|' || content_type || '|' || coalesce(workspace_path, '') || '|' || coalesce(size, '') || '|' || "
                                "coalesce(parent_id, '') || '|' || project_id || '|' || coalesce(content_hash, '') || '|' || favorite || '|' || "
                                "coalesce(json_remove(metadata, '$.workspace_mtime'), '')";
    same("the row after assets.updateMetadata", "SELECT " + columns + " FROM nodetool_assets WHERE id = '" + asset + "'");
    same("the imported row", "SELECT " + columns + " FROM nodetool_assets WHERE name = 'Notes.txt' AND user_id = '1'");
    same("the mtime key", "SELECT json_type(metadata, '$.workspace_mtime') FROM nodetool_assets WHERE name = 'Notes.txt' AND user_id = '1'");
    same("the asset count", "SELECT count(*) FROM nodetool_assets");
    require(readFile(imported(f, "Notes.txt")) == readFile(copyWork / "project-1" / "Imported" / "Notes.txt"), "the imported file");
    std::error_code ec;
    fs::remove_all(copy, ec);
    fs::remove_all(copyWork, ec);
    finish(f);
}

// ---- assets.manage.v1 -------------------------------------------------------

// A text file of the project of user 1, imported by the daemon. Returns its row.
Json importText(Client& client, const Fixture& f, const std::string& name, const std::string& content) {
    const Json staged = stage(client, f, name, content);
    return payloadOf(okValue(client.call("assets.import", {{"handle", staged.at("handle")}}).wait(), "import " + name));
}

Result<Reply> call(Client& client, const std::string& method, const Json& params) { return client.call(method, params).wait(); }

void refused(const Result<Reply>& reply, Errc code, const std::string& part, const std::string& what) {
    require(!reply, what + " is refused");
    require(reply.error().code == code, what + ": " + describe(reply.error()));
    require(reply.error().message.find(part) != std::string::npos, what + ": " + reply.error().message);
}

// The writes of the Library on a real daemon, as the server's assets router
// makes them: a folder of a project is a directory, a rename or a move takes
// the file along, and a delete takes the file and the derived files.
void manageWrites() {
    const Fixture f = makeFixture("gaps-manage");
    auto client = connect(f.database);
    require(client->supports("assets.manage.v1"), "assets.manage.v1");
    const std::string project = f.users.at("1").at("projectId");
    const fs::path folder = f.folder();
    const std::string shots = "dir:" + project + ":Shots";

    // A folder of a project is a directory, with no row.
    const Json made = okValue(call(*client, "assets.createFolder", {{"name", "Shots"}, {"projectId", project}, {"parentId", "1"}}), "createFolder").result;
    require(made.at("id") == shots && made.at("name") == "Shots" && made.at("parent_id") == "1" && made.at("content_type") == "folder" &&
                made.at("project_id") == project,
            "the directory entry: " + made.dump());
    require(fs::is_directory(folder / "Shots"), "the directory");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_assets WHERE content_type = 'folder'") == "0", "no folder row");
    refused(call(*client, "assets.createFolder", {{"name", "Shots"}, {"projectId", project}, {"parentId", "1"}}), Errc::Invalid,
            "A folder or file named \"Shots\" already exists here", "a folder name in use");
    refused(call(*client, "assets.createFolder", {{"name", ".cache"}, {"projectId", project}, {"parentId", "1"}}), Errc::Invalid,
            "is a hidden name", "a hidden folder name");

    // A rename renames the file in its directory, with its extension.
    const std::string kick = importText(*client, f, "Kick.txt", "kick").at("id");
    Watch watch;
    watch.attach(*client, "asset", kick);
    const Json renamed = payloadOf(okValue(call(*client, "assets.updateMetadata", {{"id", kick}, {"name", "Kick Drum"}}), "rename"));
    require(renamed.at("name") == "Kick Drum" && renamed.at("workspace_path") == "Imported/Kick-Drum.txt", "the renamed row: " + renamed.dump());
    require(!fs::exists(folder / "Imported" / "Kick.txt") && readFile(folder / "Imported" / "Kick-Drum.txt") == "kick", "the file was renamed");
    require(waitChange(watch, wire::Change::Updated, 1), "an updated event: " + watch.dump());

    // A move into a directory moves the file there. The stored parent stays the home folder; the read answers the directory id (responseParentId).
    const Json moved = payloadOf(okValue(call(*client, "assets.updateMetadata", {{"id", kick}, {"parentId", shots}}), "move"));
    require(moved.at("workspace_path") == "Shots/Kick-Drum.txt" && moved.at("parent_id") == shots, "the moved row: " + moved.dump());
    require(sqlText(f.database, "SELECT parent_id FROM nodetool_assets WHERE id = '" + kick + "'") == "1", "stored parent stays home");
    require(readFile(folder / "Shots" / "Kick-Drum.txt") == "kick" && !fs::exists(folder / "Imported" / "Kick-Drum.txt"), "the file moved");
    const Json starred = payloadOf(okValue(call(*client, "assets.updateMetadata", {{"id", kick}, {"favorite", true}}), "favorite"));
    require(starred.at("favorite") == true, "the favorite: " + starred.dump());

    // A rename onto a file name in use takes the next free name, as claimFile does.
    const std::string ride = importText(*client, f, "Ride.txt", "ride").at("id");
    const std::string hat = importText(*client, f, "Hat.txt", "hat").at("id");
    const Json onto = payloadOf(okValue(call(*client, "assets.updateMetadata", {{"id", ride}, {"name", "Hat"}}), "rename onto a used name"));
    require(onto.at("workspace_path") == "Imported/Hat-2.txt" && readFile(folder / "Imported" / "Hat-2.txt") == "ride", "the free name: " + onto.dump());

    // A directory rename renames the directory and rewrites the rows under it.
    const Json takes = okValue(call(*client, "assets.updateMetadata", {{"id", shots}, {"name", "Takes"}}), "rename a directory").result;
    require(takes.at("id") == "dir:" + project + ":Takes" && takes.at("name") == "Takes", "the new directory entry: " + takes.dump());
    require(fs::is_directory(folder / "Takes") && !fs::exists(folder / "Shots"), "the directory was renamed");
    require(assetRow(*client, kick).at("workspace_path") == "Takes/Kick-Drum.txt", "the row under the directory");
    (void)okValue(call(*client, "assets.createFolder", {{"name", "Extra"}, {"projectId", project}, {"parentId", "1"}}), "createFolder Extra");
    refused(call(*client, "assets.updateMetadata", {{"id", "dir:" + project + ":Extra"}, {"name", "Takes"}}), Errc::Invalid,
            "A folder or file named \"Takes\" already exists there", "a directory rename onto a used name");

    // A relink to a file outside the folder copies it next to the old file, which stays.
    const fs::path outside = f.work / "outside";
    fs::create_directories(outside);
    writeFile(outside / "Hat v2.txt", "hat two");
    const Json relinked =
        payloadOf(okValue(call(*client, "assets.relinkExternal", {{"id", hat}, {"path", (outside / "Hat v2.txt").string()}}), "relink"));
    require(relinked.at("workspace_path") == "Imported/Hat v2.txt" && relinked.at("size") == 7, "the relinked row: " + relinked.dump());
    require(readFile(folder / "Imported" / "Hat v2.txt") == "hat two" && readFile(folder / "Imported" / "Hat.txt") == "hat",
            "the copy, and the old file stays");
    require(relinked.at("metadata").at("workspace_size") == 7, "the fingerprint of the new file: " + relinked.dump());
    refused(call(*client, "assets.relinkExternal", {{"id", hat}, {"path", "Imported/gone.txt"}}), Errc::Invalid,
            "No file at Imported/gone.txt in the project folder", "a relink to a missing file");
    refused(call(*client, "assets.relinkExternal", {{"id", hat}, {"path", "Imported/Hat-2.txt"}}), Errc::Invalid,
            "The file Imported/Hat-2.txt already belongs to another asset", "a relink to the file of another asset");
    writeFile(outside / "clip.mp4", "x");
    refused(call(*client, "assets.relinkExternal", {{"id", hat}, {"path", (outside / "clip.mp4").string()}}), Errc::Invalid,
            "The new file is video/mp4, but this asset is text/plain", "a relink to another media kind");
    // A relink to a file in the folder uses it in place.
    const Json inPlace = payloadOf(okValue(call(*client, "assets.relinkExternal", {{"id", hat}, {"path", "Imported/Hat.txt"}}), "relink in place"));
    require(inPlace.at("workspace_path") == "Imported/Hat.txt" && inPlace.at("size") == 3, "the file in place: " + inPlace.dump());

    // A directory delete takes every asset under it with its file. A file with no row keeps the directory.
    writeFile(folder / "Takes" / "notes.md", "keep");
    const Json deleted = okValue(call(*client, "assets.delete", {{"id", "dir:" + project + ":Takes"}}), "delete a directory").result;
    require(deleted.at("deleted_asset_ids") == Json::array({kick, "dir:" + project + ":Takes"}), "the deleted ids: " + deleted.dump());
    require(rowCount(f, kick) == "0" && !fs::exists(folder / "Takes" / "Kick-Drum.txt"), "the asset and its file are gone");
    require(readFile(folder / "Takes" / "notes.md") == "keep", "the file with no row stays, with its directory");
    require(waitChange(watch, wire::Change::Deleted, 1), "a deleted event: " + watch.dump());
    (void)okValue(call(*client, "assets.delete", {{"id", "dir:" + project + ":Extra"}}), "delete an empty directory");
    require(!fs::exists(folder / "Extra"), "the empty directory left");

    // An asset leaves with its file and the files derived from it under <data>/assets.
    const fs::path thumb = f.dir / "assets" / "1" / (ride + "_thumb.jpg");
    fs::create_directories(thumb.parent_path());
    writeFile(thumb, "jpg");
    const Json one = okValue(call(*client, "assets.delete", {{"id", ride}}), "delete an asset").result;
    require(one.at("deleted_asset_ids") == Json::array({ride}), "the deleted id: " + one.dump());
    require(rowCount(f, ride) == "0" && !fs::exists(folder / "Imported" / "Hat-2.txt") && !fs::exists(thumb), "the row, the file and the thumbnail");

    // Outside a project a folder is a row, and its delete takes its children.
    const Reply looseReply = okValue(call(*client, "assets.createFolder", {{"name", "Loose"}, {"projectId", ""}, {"parentId", "1"}}), "a folder row");
    const Json loose = payloadOf(looseReply);
    const std::string looseId = loose.at("id");
    require(loose.at("content_type") == "folder" && loose.at("parent_id") == "1" && loose.at("name") == "Loose", "the folder row: " + loose.dump());
    require(sqlText(f.database, "SELECT project_id FROM nodetool_assets WHERE id = '" + looseId + "'") == "default", "a loose folder row");
    const std::string child = hex32();
    sql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, created_at, updated_at, favorite) VALUES ('" +
                        child + "', '1', 'default', '" + looseId + "', 'child.png', 'image/png', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)");
    const Json renamedRow = payloadOf(okValue(call(*client, "assets.updateMetadata", {{"id", looseId}, {"name", "Kept"}}), "rename a folder row"));
    require(renamedRow.at("name") == "Kept", "the folder row was renamed: " + renamedRow.dump());
    const Json gone = okValue(call(*client, "assets.delete", {{"id", looseId}}), "delete a folder row").result;
    require(gone.at("deleted_asset_ids") == Json::array({child, looseId}), "the folder and its child: " + gone.dump());
    require(rowCount(f, child) == "0" && rowCount(f, looseId) == "0", "both rows are gone");
    close(client);
    finish(f);
}

// The refusals of assets.manage.v1, with the server's messages.
void manageRefusals() {
    const Fixture f = makeFixture("gaps-manage-refusals");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const std::string project = f.users.at("1").at("projectId");
    const std::string asset = f.users.at("1").at("assetId");
    const std::string unknown = hex32();

    refused(call(*client, "assets.updateMetadata", {{"id", unknown}, {"name", "x"}}), Errc::NotFound, "Asset not found", "a rename of a missing asset");
    refused(call(*client, "assets.delete", {{"id", unknown}}), Errc::NotFound, "Asset not found", "a delete of a missing asset");
    refused(call(*client, "assets.relinkExternal", {{"id", unknown}, {"path", "a.png"}}), Errc::NotFound, "Asset not found", "a relink of a missing asset");
    refused(call(*client, "assets.updateMetadata", {{"id", asset}}), Errc::Invalid, "assets.updateMetadata", "an update with no field");

    // Another user's asset, directory and project are not found.
    refused(call(*other, "assets.updateMetadata", {{"id", asset}, {"name", "x"}}), Errc::NotFound, "Asset not found", "a rename by another user");
    refused(call(*other, "assets.delete", {{"id", asset}}), Errc::NotFound, "Asset not found", "a delete by another user");
    refused(call(*other, "assets.delete", {{"id", "dir:" + project + ":Imported"}}), Errc::NotFound, "Folder not found",
            "a directory delete by another user");
    refused(call(*other, "assets.createFolder", {{"name", "Mine"}, {"projectId", project}, {"parentId", "2"}}), Errc::Invalid, "Project not found",
            "a folder in the project of another user");
    require(sqlText(f.database, "SELECT name FROM nodetool_assets WHERE id = '" + asset + "'") == "pixel.png", "the refused writes changed nothing");

    // A shipped style preset is never changed.
    const std::string preset = hex32();
    sql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, metadata, created_at, updated_at, favorite) "
                    "VALUES ('" + preset + "', '1', 'default', '1', 'Noir', 'image/png', '{\"system\":true}', '2026-01-01T00:00:00.000Z', "
                    "'2026-01-01T00:00:00.000Z', 0)");
    refused(call(*client, "assets.updateMetadata", {{"id", preset}, {"name", "Mine"}}), Errc::Invalid, "is a shipped style preset", "a preset rename");
    refused(call(*client, "assets.delete", {{"id", preset}}), Errc::Invalid, "is a shipped style preset", "a preset delete");

    // The tree of folder rows: no folder in itself, in its own descendant, or in a file.
    const std::string outer = payloadOf(okValue(call(*client, "assets.createFolder", {{"name", "Outer"}, {"parentId", "1"}}), "Outer")).at("id");
    const std::string inner = payloadOf(okValue(call(*client, "assets.createFolder", {{"name", "Inner"}, {"parentId", outer}}), "Inner")).at("id");
    refused(call(*client, "assets.updateMetadata", {{"id", outer}, {"parentId", inner}}), Errc::Invalid,
            "Cannot move an asset into one of its own descendants", "a folder into its descendant");
    refused(call(*client, "assets.updateMetadata", {{"id", outer}, {"parentId", outer}}), Errc::Invalid, "An asset cannot be its own parent",
            "a folder into itself");
    refused(call(*client, "assets.updateMetadata", {{"id", outer}, {"parentId", preset}}), Errc::Invalid, "Parent must be a folder", "a folder into a file");
    refused(call(*client, "assets.updateMetadata", {{"id", outer}, {"parentId", unknown}}), Errc::Invalid, "Parent folder not found",
            "a folder into a missing folder");
    refused(call(*client, "assets.updateMetadata", {{"id", asset}, {"parentId", "dir:" + f.users.at("2").at("projectId").get<std::string>() + ":X"}}),
            Errc::Invalid, "That folder belongs to another project", "a move into the directory of another project");
    refused(call(*client, "assets.relinkExternal", {{"id", outer}, {"path", "a.png"}}), Errc::Invalid,
            "Only an asset that references a file in place can be relinked", "a relink of a folder");

    // A folder that cannot be reached keeps the row of its asset: the delete answers unavailable.
    const fs::path away = f.work / "away";
    fs::rename(f.folder(), away);
    refused(call(*client, "assets.delete", {{"id", asset}}), Errc::Offline, "cannot be reached", "a delete in a folder that is away");
    refused(call(*client, "assets.createFolder", {{"name", "Late"}, {"projectId", project}, {"parentId", "1"}}), Errc::Offline, "cannot be reached",
            "a folder in a folder that is away");
    require(rowCount(f, asset) == "1", "the row stays");
    fs::rename(away, f.folder());
    close(other);
    close(client);
    finish(f);
}

// The parity of assets.manage.v1: the daemon and the real Node server run the
// same Library writes on two copies of one folder. The outcomes, the rows and
// the files of the project folder must be equal.
void manageOracle() {
    const Fixture f = makeFixture("gaps-manage-oracle");
    const std::string project = f.users.at("1").at("projectId");
    const fs::path folder = f.folder();
    // Files outside both copies, which a relink reads and never changes.
    const fs::path outside = freshDir("gaps-manage-outside");
    writeFile(outside / "Hat v2.txt", "hat two");
    writeFile(outside / "ext.txt", "ext");
    writeFile(outside / "ext2.txt", "ext two");
    std::map<std::string, std::string> ids;
    const auto row = [&](const std::string& key, const std::string& name, const std::string& contentType, const std::string& projectId,
                         const std::string& parentId, const std::string& file, const std::string& content, const std::string& external) {
        const std::string id = hex32();
        ids[key] = id;
        if (!file.empty()) {
            fs::create_directories((folder / file).parent_path());
            writeFile(folder / file, content);
        }
        const auto text = [](const std::string& value) { return value.empty() ? std::string("NULL") : "'" + value + "'"; };
        sql(f.database, "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, external_path, size, "
                        "created_at, updated_at, favorite) VALUES ('" + id + "', '1', '" + projectId + "', '" + parentId + "', '" + name + "', '" +
                            contentType + "', " + text(file) + ", " + text(external) + ", " +
                            (content.empty() ? std::string("NULL") : std::to_string(content.size())) +
                            ", '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)");
    };
    row("kick", "Kick.txt", "text/plain", project, "1", "Imported/Kick.txt", "kick", "");
    row("ride", "Ride.txt", "text/plain", project, "1", "Imported/Ride.txt", "ride", "");
    row("hat", "Hat.txt", "text/plain", project, "1", "Imported/Hat.txt", "hat", "");
    row("snare", "Snare.txt", "text/plain", project, "1", "Snare.txt", "snare", "");
    row("plan", "Plan.txt", "text/plain", project, "1", "Docs/Plan.txt", "plan", "");
    row("ext", "ext.txt", "text/plain", project, "1", "", "", (outside / "ext.txt").string());
    row("old", "Old", "folder", "default", "1", "", "", "");
    row("child", "child.png", "image/png", "default", ids.at("old"), "", "", "");

    const fs::path copy = freshDir("gaps-manage-oracle-node");
    const fs::path copyWork = freshDir("gaps-manage-oracle-node-work");
    fs::copy(f.dir, copy, fs::copy_options::recursive);
    fs::copy(f.work, copyWork, fs::copy_options::recursive);
    const fs::path copyDb = copy / f.database.filename();
    sql(copyDb, "UPDATE nodetool_workspaces SET path = replace(path, '" + f.work.string() + "', '" + copyWork.string() + "')");

    const std::string shots = "dir:" + project + ":Shots";
    const std::string importedDir = "dir:" + project + ":Imported";
    const Json ops = Json::array({
        {{"op", "createFolder"}, {"name", "Shots"}, {"projectId", project}, {"parentId", "1"}},
        {{"op", "createFolder"}, {"name", "Shots"}, {"projectId", project}, {"parentId", "1"}},
        {{"op", "createFolder"}, {"name", ".cache"}, {"projectId", project}, {"parentId", "1"}},
        {{"op", "list"}, {"query", {{"project_id", project}, {"parent_id", "1"}}}},
        {{"op", "list"}, {"query", {{"project_id", project}, {"parent_id", importedDir}}}},
        {{"op", "get"}, {"id", shots}},
        {{"op", "update"}, {"id", ids.at("kick")}, {"name", "Kick Drum"}},
        {{"op", "update"}, {"id", ids.at("kick")}, {"parentId", shots}},
        {{"op", "update"}, {"id", ids.at("snare")}, {"favorite", true}},
        {{"op", "update"}, {"id", ids.at("ride")}, {"name", "Hat"}},
        {{"op", "update"}, {"id", "dir:" + project + ":Docs"}, {"name", "Notes"}},
        {{"op", "update"}, {"id", "dir:" + project + ":Notes"}, {"parentId", shots}},
        {{"op", "list"}, {"query", {{"project_id", project}, {"content_type", "folder"}}}},
        {{"op", "list"}, {"query", {{"project_id", project}, {"parent_id", shots}}}},
        {{"op", "list"}, {"query", {{"project_id", project}, {"content_type", "text"}}}},
        {{"op", "createFolder"}, {"name", "Extra"}, {"projectId", project}, {"parentId", "1"}},
        {{"op", "update"}, {"id", "dir:" + project + ":Extra"}, {"name", "Shots"}},
        {{"op", "update"}, {"id", ids.at("plan")}, {"parentId", ids.at("snare")}},
        {{"op", "relink"}, {"id", ids.at("hat")}, {"path", (outside / "Hat v2.txt").string()}},
        {{"op", "relink"}, {"id", ids.at("ext")}, {"path", (outside / "ext2.txt").string()}},
        {{"op", "relink"}, {"id", ids.at("hat")}, {"path", "Imported/gone.txt"}},
        {{"op", "relink"}, {"id", ids.at("hat")}, {"path", "Imported/Hat-2.txt"}},
        {{"op", "delete"}, {"id", ids.at("old")}},
        {{"op", "delete"}, {"id", shots}},
        {{"op", "delete"}, {"id", ids.at("ride")}},
        {{"op", "delete"}, {"id", hex32()}},
    });

    // The daemon, through the methods the Library calls.
    auto client = connect(f.database);
    Json mine = Json::array();
    for (const Json& op : ops) {
        const std::string kind = op.at("op");
        Result<Reply> reply = std::invoke([&]() -> Result<Reply> {
            if (kind == "createFolder") {
                return call(*client, "assets.createFolder", {{"name", op.at("name")}, {"projectId", op.at("projectId")}, {"parentId", op.at("parentId")}});
            }
            if (kind == "delete") return call(*client, "assets.delete", {{"id", op.at("id")}});
            if (kind == "relink") return call(*client, "assets.relinkExternal", {{"id", op.at("id")}, {"path", op.at("path")}});
            if (kind == "list") return call(*client, "rows.list", {{"kind", "asset"}, {"query", op.at("query")}});
            if (kind == "get") return call(*client, "rows.get", {{"kind", "asset"}, {"id", op.at("id")}});
            Json params = {{"id", op.at("id")}};
            for (const char* key : {"name", "parentId", "favorite"}) {
                if (op.contains(key)) params[key] = op.at(key);
            }
            return call(*client, "assets.updateMetadata", params);
        });
        if (!reply) {
            mine.push_back({{"ok", false}, {"error", reply.error().message}});
            continue;
        }
        const Reply& answer = reply.value();
        mine.push_back({{"ok", true}, {"data", answer.payload.empty() ? answer.result : payloadOf(answer)}});
    }
    close(client);
    stopDaemon(f.database);

    // The server.
    writeFile(copy / "ops.json", ops.dump());
    const fs::path out = copy / "oracle.json";
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_GAPS_ORACLE_SCRIPT, NODETOOL_DAEMON_REPO_ROOT, copyDb.string(),
                               (copy / "ops.json").string()}, out);
    require(rc == 0, "the oracle script failed with " + std::to_string(rc));
    const Json theirs = Json::parse(readFile(out));
    require(theirs.size() == ops.size(), "one answer for each operation: " + theirs.dump());
    for (std::size_t i = 0; i < ops.size(); ++i) {
        const std::string what = "operation " + std::to_string(i) + " " + ops[i].dump();
        require(mine[i].at("ok") == theirs[i].at("ok"), what + ": daemon " + mine[i].dump() + ", server " + theirs[i].dump());
        if (!mine[i].at("ok").get<bool>()) continue;
        const Json& a = mine[i].at("data");
        const Json& b = theirs[i].at("data");
        if (b.contains("deleted_asset_ids")) {
            require(a.at("deleted_asset_ids") == b.at("deleted_asset_ids"), what + ": daemon " + a.dump() + ", server " + b.dump());
            continue;
        }
        if (b.contains("assets")) {
            require(a.at("next") == b.at("next"), what + " next: daemon " + a.dump() + ", server " + b.dump());
            const auto summarize = [](const Json& list) {
                std::vector<std::string> items;
                for (const Json& entry : list) {
                    const std::string ws = entry.contains("workspace_path") && entry["workspace_path"].is_string()
                                               ? entry["workspace_path"].get<std::string>()
                                               : std::string();
                    const std::string parent = entry.contains("parent_id") && entry["parent_id"].is_string()
                                                   ? entry["parent_id"].get<std::string>()
                                                   : std::string();
                    items.push_back(entry.at("id").get<std::string>() + "|" + entry.at("name").get<std::string>() + "|" +
                                    entry.at("content_type").get<std::string>() + "|" + parent + "|" + ws);
                }
                std::sort(items.begin(), items.end());
                return Json(items).dump();
            };
            require(summarize(a.at("assets")) == summarize(b.at("assets")), what + ": daemon " + a.dump() + ", server " + b.dump());
            continue;
        }
        for (const char* key : {"id", "name", "content_type", "parent_id", "workspace_path", "favorite", "size"}) {
            require(a.value(key, Json()) == b.value(key, Json()), what + " " + key + ": daemon " + a.dump() + ", server " + b.dump());
        }
    }
    const Json expected = Json::array({true, false, false, true, true, true, true, true, true, true, true, true, true, true, true, true, false, false,
                                       true, true, false, false, true, true, true, false});
    Json outcomes = Json::array();
    for (const Json& item : mine) outcomes.push_back(item.at("ok"));
    require(outcomes == expected, "the expected outcomes: " + outcomes.dump());

    const std::string columns = "id || '|' || name || '|' || content_type || '|' || coalesce(workspace_path, '') || '|' || "
                                "coalesce(external_path, '') || '|' || coalesce(size, '') || '|' || coalesce(parent_id, '') || '|' || project_id || "
                                "'|' || coalesce(content_hash, '') || '|' || favorite || '|' || "
                                "coalesce(json_remove(metadata, '$.workspace_mtime', '$.external_mtime'), '')";
    const std::string query = "SELECT group_concat(line, char(10)) FROM (SELECT " + columns + " AS line FROM nodetool_assets ORDER BY id)";
    const auto mapped = [&](std::string text) {
        for (std::size_t at = text.find(f.work.string()); at != std::string::npos; at = text.find(f.work.string(), at)) text.replace(at, f.work.string().size(), "<work>");
        return text;
    };
    const auto mappedCopy = [&](std::string text) {
        for (std::size_t at = text.find(copyWork.string()); at != std::string::npos; at = text.find(copyWork.string(), at)) text.replace(at, copyWork.string().size(), "<work>");
        return text;
    };
    const std::string rowsMine = mapped(sqlText(f.database, query));
    const std::string rowsTheirs = mappedCopy(sqlText(copyDb, query));
    require(!rowsMine.empty() && rowsMine == rowsTheirs, "the rows:\ndaemon\n" + rowsMine + "\nserver\n" + rowsTheirs);
    // The files and directories of the project folder, NodeTool's own directory aside.
    const auto tree = [](const fs::path& root) {
        std::vector<std::string> out;
        for (auto it = fs::recursive_directory_iterator(root); it != fs::recursive_directory_iterator(); ++it) {
            const std::string rel = it->path().lexically_relative(root).generic_string();
            if (rel == ".nodetool" || rel.starts_with(".nodetool/")) continue;
            out.push_back(rel + (it->is_directory() ? "/" : "=" + readFile(it->path())));
        }
        std::sort(out.begin(), out.end());
        return Json(out).dump();
    };
    const std::string filesMine = tree(folder);
    const std::string filesTheirs = tree(copyWork / folder.filename());
    require(filesMine == filesTheirs && filesMine.find("Imported/Hat v2.txt=hat two") != std::string::npos,
            "the files: daemon " + filesMine + ", server " + filesTheirs);
    std::error_code ec;
    fs::remove_all(copy, ec);
    fs::remove_all(copyWork, ec);
    fs::remove_all(outside, ec);
    finish(f);
}

// F36: real macOS / Qt audio MIME types map to their real extensions, never .bin.
void importAudioTypes() {
    const Fixture f = makeFixture("gaps-audio-types");
    auto client = connect(f.database);
    const std::string project = f.users.at("1").at("projectId");
    struct Case {
        const char* name;
        const char* contentType;
        const char* expectedPath;
    };
    const std::vector<Case> cases{
        {"tone.wav", "audio/vnd.wave", "Imported/tone.wav"},
        {"tone2.wav", "Audio/VND.Wave; codecs=1", "Imported/tone2.wav"},
        {"harp.aiff", "audio/aiff", "Imported/harp.aiff"},
        {"harp2.aif", "audio/x-aiff", "Imported/harp2.aiff"},
        {"voice.m4a", "audio/mp4", "Imported/voice.m4a"},
        {"voice2.m4a", "audio/mp4a-latm", "Imported/voice2.m4a"},
        {"beat.mp3", "audio/mpeg", "Imported/beat.mp3"},
        {"master.flac", "audio/flac", "Imported/master.flac"},
        {"talk.opus", "audio/opus", "Imported/talk.opus"},
    };
    for (const Case& c : cases) {
        const Json staged = okValue(
            client->call("assets.stage", {{"projectId", project}, {"name", c.name}, {"contentType", c.contentType}}).wait(),
            std::string("stage ") + c.name).result;
        writeFile(staged.at("path").get<std::string>(), "audio-bytes");
        const Json row = payloadOf(okValue(client->call("assets.import", {{"handle", staged.at("handle")}}).wait(),
                                           std::string("import ") + c.name));
        require(row.at("workspace_path") == c.expectedPath,
                std::string(c.name) + " (" + c.contentType + "): " + row.dump());
        require(row.at("parent_id") == "dir:" + project + ":Imported", "imported parent_id: " + row.dump());
        require(fs::is_regular_file(f.folder() / c.expectedPath), std::string("file on disk: ") + c.expectedPath);
    }
    close(client);
    finish(f);
}

// FS-11, FS-12, FS-14, FS-15, FS-16 regression tests.
void fsHardeningRegressions() {
    // FS-11: startup recovery must NOT follow symlinked .nodetool or .nodetool/staging.
#if !defined(_WIN32)
    {
        const Fixture f = makeFixture("gaps-fs11-symlink-staging");
        const fs::path outsideA = f.dir / "fs11-outside-nodetool";
        fs::create_directories(outsideA / "staging");
        writeFile(outsideA / "staging" / "keep.json", R"({"state":"staged"})");
        writeFile(outsideA / "staging" / "keep.part", "part");
        writeFile(outsideA / "staging" / "keep.tmp", "tmp");
        fs::create_directory_symlink(outsideA, f.folder() / ".nodetool");
        {
            auto client = connect(f.database);
            close(client);
            stopDaemon(f.database);
        }
        require(fs::exists(outsideA / "staging" / "keep.json"), "FS-11: symlinked .nodetool kept outside .json");
        require(fs::exists(outsideA / "staging" / "keep.part"), "FS-11: symlinked .nodetool kept outside .part");
        require(fs::exists(outsideA / "staging" / "keep.tmp"), "FS-11: symlinked .nodetool kept outside .tmp");
        fs::remove(f.folder() / ".nodetool");

        const fs::path outsideB = f.dir / "fs11-outside-staging";
        fs::create_directories(outsideB);
        writeFile(outsideB / "keep.json", R"({"state":"staged"})");
        writeFile(outsideB / "keep.part", "part");
        writeFile(outsideB / "keep.tmp", "tmp");
        fs::create_directories(f.folder() / ".nodetool");
        fs::create_directory_symlink(outsideB, f.folder() / ".nodetool" / "staging");
        {
            auto client = connect(f.database);
            close(client);
            stopDaemon(f.database);
        }
        require(fs::exists(outsideB / "keep.json"), "FS-11: symlinked staging kept outside .json");
        require(fs::exists(outsideB / "keep.part"), "FS-11: symlinked staging kept outside .part");
        require(fs::exists(outsideB / "keep.tmp"), "FS-11: symlinked staging kept outside .tmp");
        fs::remove(f.folder() / ".nodetool" / "staging");
        finish(f);
    }

    // FS-12: assets.delete must NOT follow a symlinked parent directory inside the project folder.
    {
        const Fixture f = makeFixture("gaps-fs12-delete-symlink-parent");
        const std::string project = f.users.at("1").at("projectId");
        const fs::path outsideDir = f.dir / "fs12-outside";
        fs::create_directories(outsideDir);
        const fs::path outsideFile = outsideDir / "secret.txt";
        writeFile(outsideFile, "do-not-delete");
        fs::create_directory_symlink(outsideDir, f.folder() / "LinkedParent");

        const std::string assetId = hex32();
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + assetId + "', '1', '" + project + "', '1', 'secret.txt', 'text/plain', 'LinkedParent/secret.txt', 13, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");

        auto client = connect(f.database);
        (void)okValue(client->call("assets.delete", {{"id", assetId}}).wait(), "FS-12 assets.delete");
        require(fs::exists(outsideFile) && readFile(outsideFile) == "do-not-delete",
                "FS-12: symlinked parent did not redirect asset deletion outside project folder");
        require(rowCount(f, assetId) == "0", "FS-12: asset row removed");
        close(client);
        finish(f);
    }
#endif

    // FS-14: failed assets.replaceBytes preserves previous bytes on DB failure and crash recovery.
    {
        const Fixture f = makeFixture("gaps-fs14-replace-rollback");
        auto client = connect(f.database);
        const Json staged = stage(*client, f, "KeepMe.txt", "original-bytes");
        const std::string id = staged.at("handle");
        (void)okValue(client->call("assets.import", {{"handle", id}}).wait(), "FS-14 import");
        require(readFile(imported(f, "KeepMe.txt")) == "original-bytes", "FS-14 initial bytes");

        // (a) SQLite UPDATE failure restores original bytes on disk and cleans staging.
        sql(f.database,
            "CREATE TRIGGER test_fs14_fail_update BEFORE UPDATE ON nodetool_assets "
            "BEGIN SELECT RAISE(ABORT, 'fs14-boom'); END");
        const Json next = stage(*client, f, "KeepMe.txt", "corrupted-new-bytes");
        const auto failRes = client->call("assets.replaceBytes", {{"id", id}, {"handle", next.at("handle")}}).wait();
        require(!failRes && failRes.error().code == Errc::Internal,
                "FS-14: DB failure returns Internal: " + (failRes ? std::string("ok") : describe(failRes.error())));
        require(readFile(imported(f, "KeepMe.txt")) == "original-bytes",
                "FS-14: failed replaceBytes restored original asset bytes on disk");
        require(stagingEmpty(f), "FS-14: staging cleaned after rollback");
        sql(f.database, "DROP TRIGGER test_fs14_fail_update");
        close(client);
        stopDaemon(f.database);

        // (b) Crash after disk replacement before DB commit restores original bytes on restart.
        const std::string recHandle = hex32();
        const fs::path stagingDir = f.folder() / ".nodetool" / "staging";
        fs::create_directories(stagingDir);
        writeFile(imported(f, "KeepMe.txt"), "crashed-new-bytes");
        writeFile(stagingDir / (recHandle + ".bak"), "original-bytes");
        const Json recEntry = {
            {"handle", recHandle},
            {"assetId", id},
            {"target", "Imported/KeepMe.txt"},
            {"state", "replaced"},
            {"existedBefore", true},
            {"backup", recHandle + ".bak"},
            {"nextUpdatedAt", "2099-01-01T00:00:00.000Z"},
            {"newSha256", wire::sha256Hex("crashed-new-bytes")},
            {"origSha256", wire::sha256Hex("original-bytes")},
        };
        writeFile(stagingDir / (recHandle + ".json"), recEntry.dump());

        auto reopened = connect(f.database);
        require(readFile(imported(f, "KeepMe.txt")) == "original-bytes",
                "FS-14: startup recovery restored original asset bytes from backup");
        require(stagingEmpty(f), "FS-14: startup recovery cleaned staging backup and journal");
        close(reopened);
        stopDaemon(f.database);

        // (c) Closure F4: an external in-place edit sharing the same inode must NOT be
        //     overwritten by recovery, and the journal + backup must be retained.
        const std::string recHandleInPlace = hex32();
        fs::create_directories(stagingDir);
        writeFile(imported(f, "KeepMe.txt"), "crashed-new-bytes");
        const auto placedFacts = server::gapfiles::factsOf(imported(f, "KeepMe.txt"));
        require(placedFacts.has_value() && placedFacts->regular, "F4: stat placed target");
        writeFile(stagingDir / (recHandleInPlace + ".bak"), "original-bytes");
        const Json inPlaceEntry = {
            {"handle", recHandleInPlace},
            {"assetId", id},
            {"target", "Imported/KeepMe.txt"},
            {"state", "replaced"},
            {"existedBefore", true},
            {"backup", recHandleInPlace + ".bak"},
            {"nextUpdatedAt", "2099-01-01T00:00:00.000Z"},
            {"newSha256", wire::sha256Hex("crashed-new-bytes")},
            {"origSha256", wire::sha256Hex("original-bytes")},
            {"device", placedFacts->device},
            {"inode", placedFacts->inode},
        };
        writeFile(stagingDir / (recHandleInPlace + ".json"), inPlaceEntry.dump());
        // Overwrite in-place (truncating the existing inode) with external user edits.
        writeFile(imported(f, "KeepMe.txt"), "external-in-place-edit");
        const auto editedFacts = server::gapfiles::factsOf(imported(f, "KeepMe.txt"));
        require(editedFacts.has_value() && editedFacts->device == placedFacts->device &&
                    editedFacts->inode == placedFacts->inode,
                "F4: in-place edit kept the same inode");
        {
            auto store = okValue(server::GapStore::open({f.database, "test-f4"}), "F4 GapStore::open");
            store.reset();
        }
        require(readFile(imported(f, "KeepMe.txt")) == "external-in-place-edit",
                "F4: recovery preserved external in-place edit despite identical inode");
        require(fs::exists(stagingDir / (recHandleInPlace + ".json")) &&
                    fs::exists(stagingDir / (recHandleInPlace + ".bak")),
                "F4: recovery retained journal and backup on target divergence");
        fs::remove(stagingDir / (recHandleInPlace + ".json"));
        fs::remove(stagingDir / (recHandleInPlace + ".bak"));

        // (d) Closure F3: a SQLite error checking commit status during recover() must NOT
        //     roll back committed bytes with a stale backup; it retains the journal until retry.
        const std::string recHandleDbErr = hex32();
        sql(f.database, "UPDATE nodetool_assets SET updated_at = '2099-01-01T00:00:00.000Z' WHERE id = '" + id + "'");
        writeFile(imported(f, "KeepMe.txt"), "committed-new-bytes");
        writeFile(stagingDir / (recHandleDbErr + ".bak"), "stale-backup-bytes");
        const Json dbErrEntry = {
            {"handle", recHandleDbErr},
            {"assetId", id},
            {"target", "Imported/KeepMe.txt"},
            {"state", "replaced"},
            {"existedBefore", true},
            {"backup", recHandleDbErr + ".bak"},
            {"nextUpdatedAt", "2099-01-01T00:00:00.000Z"},
            {"newSha256", wire::sha256Hex("committed-new-bytes")},
            {"origSha256", wire::sha256Hex("stale-backup-bytes")},
        };
        writeFile(stagingDir / (recHandleDbErr + ".json"), dbErrEntry.dump());
        sql(f.database, "ALTER TABLE nodetool_assets RENAME TO nodetool_assets_hidden");
        try {
            auto store = okValue(server::GapStore::open({f.database, "test-f3-err"}), "F3 GapStore::open under DB error");
            store.reset();
        } catch (...) {
            sql(f.database, "ALTER TABLE nodetool_assets_hidden RENAME TO nodetool_assets");
            throw;
        }
        require(readFile(imported(f, "KeepMe.txt")) == "committed-new-bytes",
                "F3: DB error during recover() did not overwrite committed bytes with stale backup");
        require(fs::exists(stagingDir / (recHandleDbErr + ".json")) &&
                    fs::exists(stagingDir / (recHandleDbErr + ".bak")),
                "F3: DB error during recover() retained journal and backup");
        sql(f.database, "ALTER TABLE nodetool_assets_hidden RENAME TO nodetool_assets");
        {
            auto store = okValue(server::GapStore::open({f.database, "test-f3-ok"}), "F3 GapStore::open after DB restored");
            store.reset();
        }
        require(readFile(imported(f, "KeepMe.txt")) == "committed-new-bytes",
                "F3: committed bytes preserved after successful retry recovery");
        require(stagingEmpty(f), "F3: staging cleaned once DB commit status confirmed");
        finish(f);
    }

    // FS-15: assets.rescan with pruneMissing=true must NOT delete rows on EACCES,
    // while still pruning confirmed ENOENT rows.
#if !defined(_WIN32)
    if (::geteuid() != 0) {
        const Fixture f = makeFixture("gaps-fs15-rescan-eacces");
        const std::string project = f.users.at("1").at("projectId");
        const fs::path lockedDir = f.folder() / "LockedDir";
        const fs::path goneDir = f.folder() / "GoneDir";
        fs::create_directories(lockedDir);
        fs::create_directories(goneDir);
        writeFile(lockedDir / "protected.txt", "keep-me");
        const std::string lockedId = hex32();
        const std::string goneId = hex32();
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + lockedId + "', '1', '" + project + "', '1', 'protected.txt', 'text/plain', 'LockedDir/protected.txt', 7, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + goneId + "', '1', '" + project + "', '1', 'removed.txt', 'text/plain', 'GoneDir/removed.txt', 4, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");

        auto client = connect(f.database);
        fs::permissions(lockedDir, fs::perms::none, fs::perm_options::replace);
        try {
            const Json scan = okValue(
                client->call("assets.rescan", {{"projectId", project}, {"pruneMissing", true}}).wait(),
                "FS-15 rescan with pruneMissing").result;
            require(rowCount(f, lockedId) == "1", "FS-15: EACCES asset row was NOT pruned: " + scan.dump());
            require(rowCount(f, goneId) == "0", "FS-15: confirmed ENOENT asset row WAS pruned: " + scan.dump());
            require(scan.at("pruned").get<int>() >= 1 && scan.at("pruned").get<int>() == scan.at("missing").get<int>(),
                    "FS-15: only confirmed missing rows were pruned: " + scan.dump());
            require(scan.at("errors").get<int>() == 1, "FS-15: exactly one indeterminate EACCES error counted: " + scan.dump());
        } catch (...) {
            fs::permissions(lockedDir, fs::perms::owner_all, fs::perm_options::replace);
            throw;
        }
        fs::permissions(lockedDir, fs::perms::owner_all, fs::perm_options::replace);
        close(client);
        finish(f);
    }
#endif

    // FS-16: Unicode folder renames must update descendant asset rows (multibyte UTF-8 length != char count).
    {
        const Fixture f = makeFixture("gaps-fs16-unicode-rename");
        const std::string project = f.users.at("1").at("projectId");
        auto client = connect(f.database);
        const Json created = okValue(
            client->call("assets.createFolder", {{"name", "Caf\xC3\xA9"}, {"projectId", project}, {"parentId", "1"}}).wait(),
            "FS-16 createFolder Cafe").result;
        const std::string cafeId = created.at("id").get<std::string>();
        const fs::path cafeDir = f.folder() / wire::pathFromUtf8("Caf\xC3\xA9");
        writeFile(cafeDir / "clip.txt", "cafe-bytes");
        const std::string assetId = hex32();
        sql(f.database,
            "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, favorite, created_at, updated_at) "
            "VALUES ('" + assetId + "', '1', '" + project + "', '" + cafeId + "', 'clip.txt', 'text/plain', 'Caf\xC3\xA9/clip.txt', 10, 0, "
            "'2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");

        const Json renamed1 = okValue(
            client->call("assets.updateMetadata", {{"id", cafeId}, {"name", "\xE9\x9F\xB3\xE6\xA5\xBD"}}).wait(),
            "FS-16 rename Cafe -> Ongaku").result;
        const std::string ongakuId = renamed1.at("id").get<std::string>();
        require(fs::exists(f.folder() / wire::pathFromUtf8("\xE9\x9F\xB3\xE6\xA5\xBD") / "clip.txt"),
                "FS-16: file moved on disk to Unicode folder");
        require(sqlText(f.database, "SELECT workspace_path FROM nodetool_assets WHERE id = '" + assetId + "'") ==
                    "\xE9\x9F\xB3\xE6\xA5\xBD/clip.txt",
                "FS-16: descendant asset row rewritten after 2-byte UTF-8 folder rename");

        (void)okValue(
            client->call("assets.updateMetadata", {{"id", ongakuId}, {"name", "ASCII"}}).wait(),
            "FS-16 rename Ongaku -> ASCII");
        require(fs::exists(f.folder() / "ASCII" / "clip.txt"), "FS-16: file moved on disk to ASCII folder");
        require(sqlText(f.database, "SELECT workspace_path FROM nodetool_assets WHERE id = '" + assetId + "'") == "ASCII/clip.txt",
                "FS-16: descendant asset row rewritten after 3-byte UTF-8 folder rename");
        close(client);
        finish(f);
    }
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv,
                    {{"capabilities", capabilities},
                     {"metadataRace", metadataRace},
                     {"importHappyPath", importHappyPath},
                     {"importAudioTypes", importAudioTypes},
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
                     {"recoveryRefusesEscapingTarget", recoveryRefusesEscapingTarget},
                     {"replaceBytesRefusesEscapingTarget", replaceBytesRefusesEscapingTarget},
                     {"rescanAndLikeEscape", rescanAndLikeEscape},
                     {"projects", projects},
                     {"nodeOracle", nodeOracle},
                     {"manageWrites", manageWrites},
                     {"manageRefusals", manageRefusals},
                     {"manageOracle", manageOracle},
                     {"fsHardeningRegressions", fsHardeningRegressions}});
} catch (...) {
    return EXIT_FAILURE;
}
